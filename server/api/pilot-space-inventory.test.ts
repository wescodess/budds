import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { jsonToConvex, type JSONValue, type Value } from 'convex/values'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { TableNames } from '../../convex/_generated/dataModel'
import { isPilotScopedTable, pilotScopeFields, pilotStringTargets, scopeFields } from '../../convex/lib/learnV2PilotReferences'
import { retirementTablePolicy } from '../../convex/learnV2PilotRetirement'
import schema from '../../convex/schema'

const root = fileURLToPath(new URL('../../', import.meta.url))
const builders = new Set(['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction'])
const alternateAuthority = {
  audioOverviews: ['deleteFolderOverviews'],
  folders: ['deleteFolder', 'resolveScope'],
  learnAdaptive: ['requestThreadDeletion', 'submitResponse'],
  learnAdaptiveCommands: ['detachV2CanvasHistory', 'runThreadDeletionJob'],
  learnAdaptiveCanvas: ['attachReadySession', 'prepareCanvasSession', 'submitCanvasResponse', 'getCanvas', 'getCanvasDelivery', 'getCanvasSubmissionAuthority', 'recordCanvasSubmissionOutcome'],
  learnV2Assessments: ['getFeatureReadiness', 'grantAssessmentDelivery', 'getAssessment', 'getAssessmentState', 'getPostSealTeaching'],
  learnV2Assistance: ['admitHelp', 'deliverHelp', 'authorizePracticeAssistance'],
  learnV2Mastery: ['recordAssistanceUse', 'acceptMasterySubmission', 'getMasterySubmissionScoringState', 'scoreMasterySubmission', 'beginSealedMasteryScoring', 'getSealedMasteryScoringInput', 'registerSealedMasteryScoring', 'recordMasteryScoringReceipt', 'failSealedMasteryScoring', 'getSealedMasteryAttemptOutcome', 'commitSealedMasteryAttempt'],
  learnV2Measurement: ['enrollProspect'],
  learnV2MeasurementDueWork: ['sweepDelayedCheckEligibility', 'continueDelayedCheckSweep', 'processDelayedCheckWork', 'applyDelayedCheckWork', 'materializeDelayedCheckEligibility', 'listDelayedCheckFaults', 'requeueDelayedCheckWork'],
  learnV2MeasurementItems: ['beginFamilyGeneration', 'generateFamilyCandidates', 'validateFamily', 'publishFamily', 'invalidateFamily', 'getValidatedFamily', 'getUnusedReserve'],
  learnV2MeasurementReports: ['readInventoryRecord'],
  learnV2PilotRetirement: ['deleteVoid', 'resumeStale', 'runBatch'],
  learnV2PilotSpaces: ['assertActionTarget', 'assertRouteTarget', 'closeWithdrawnChecks', 'create', 'get', 'resumeStaleWithdrawals', 'withdrawProof'],
  learnV2PostSealTeaching: ['getPostSealCitationSource', 'openPractice', 'publishFeedback', 'publishTeaching', 'purgeAccess'],
  learnV2Responses: ['acceptResponse', 'getResponseState', 'terminalizeResponse'],
  learnV2Retention: ['purgeResponseCopies', 'purgeLegacyObjectiveCopies', 'purgeLegacySourceCopies', 'purgeContentCopies', 'purgeScopedActivityCopies', 'purgeAdaptiveCopies', 'purgeExpiredResponseRejections', 'deleteFolderFoundation', 'purgeSourceEvidence', 'purgeFolderDocumentSources', 'purgeFolderDocumentManifestHeaders', 'purgeFolderManifestFolder'],
  learnV2SessionContent: ['commitSessionContentCandidate', 'publishPilotLesson', 'startStudySession', 'recordMeaningfulActivityStarted', 'getSessionContent', 'getSessionContentDelivery'],
}

const storedBlocks = 'stored section.contentBlocks[].entityId via assertSectionTeaching'
const indirectAuthority: Record<string, Record<string, string>> = {
  courseSections: {
    updateTitle: storedBlocks,
    updateKnowledgeType: storedBlocks,
    remove: storedBlocks,
    updateOrder: storedBlocks,
    completeSection: storedBlocks,
    setOfflineAvailable: storedBlocks,
    reviewSection: storedBlocks,
    get: storedBlocks,
    getDelivery: storedBlocks,
    listByCourse: storedBlocks,
    listByCourseDelivery: storedBlocks,
    getNextSection: storedBlocks,
    getNextSectionDelivery: storedBlocks,
    getOfflineCachePayload: storedBlocks,
    getOfflineCachePayloadDelivery: storedBlocks,
    markReady: `${storedBlocks}; contentBlocks[].entityId via assertBlockInputs`,
    getForGeneration: `${storedBlocks}; stored courseSourceDocs.documentId via teachingDocuments`,
    finalizeSectionGeneration: `${storedBlocks}; audioEntityId via assertBlockInputs; quizData.questions[].sourceDocumentId via teachingDocuments`,
  },
  quizzes: {
    createWithQuestions: 'questions[].sourceDocumentId via teachingDocuments',
    createCourseScopedQuiz: 'questions[].sourceDocumentId via teachingDocuments',
  },
  audioOverviewJobs: {
    request: 'stored task.audioOverviewRequest.documents[].documentId via teachingDocuments',
    adoptLegacyRequest: 'stored task.audioOverviewRequest.documents[].documentId via teachingDocuments',
  },
}

function visit(node: ts.Node, inspect: (node: ts.Node) => void) {
  inspect(node)
  ts.forEachChild(node, child => visit(child, inspect))
}

type ArgValidator = { type: string, tableName?: string, value?: unknown, keys?: ArgValidator, values?: ArgValidator }

function* validatorPaths(shape: ArgValidator, path: string): Generator<{ path: string, target: string }> {
  const add = (target: string) => ({ path, target })
  if (shape.type === 'id' && shape.tableName && isPilotScopedTable(shape.tableName)) yield add(shape.tableName)
  if (shape.type === 'string') {
    const tables = pilotStringTargets(path)
    if (tables.length) for (const table of tables) yield add(table)
    else if (/(?:Ids?(?:Json)?|Keys?|Token|Reference|Locator)$/u.test(path)) yield add('identifier or key')
  }
  if (shape.type === 'any') yield add('opaque input')
  if (shape.type === 'array') yield* validatorPaths(shape.value as ArgValidator, path)
  if (shape.type === 'union') for (const field of shape.value as ArgValidator[]) yield* validatorPaths(field, path)
  if (shape.type === 'object') {
    const fields = shape.value as Record<string, { fieldType: ArgValidator }>
    for (const [key, field] of Object.entries(fields)) {
      const name = path ? `${path}.${key}` : key
      if (key === 'id' && field.fieldType.type === 'string' && fields.table?.fieldType.type === 'string')
        yield { path: name, target: 'table-discriminated scope' }
      else yield* validatorPaths(field.fieldType, name)
    }
  }
  if (shape.type === 'record' && shape.keys && shape.values) {
    yield* validatorPaths(shape.keys, `${path}.$key`)
    yield* validatorPaths(shape.values, `${path}.$value`)
  }
}

type Input = { path: string, target: string }
const fixtureId = (table: string, pilot = false) => `${pilot ? '2' : '1'}${table}`

function testArguments(validator: ArgValidator, selected: Input & { id?: string }, paths: Set<string>, path = ''): Value {
  switch (validator.type) {
    case 'object':
      return Object.fromEntries(Object.entries(validator.value as Record<string, { fieldType: ArgValidator }>).map(([name, field]) =>
        [name, testArguments(field.fieldType, selected, paths, path ? `${path}.${name}` : name)]))
    case 'union': {
      const values = validator.value as ArgValidator[]
      const branch = values.find(value => [...validatorPaths(value, path)].some(field =>
        field.path === selected.path && field.target === selected.target)) ?? values[0]!
      return testArguments(branch, selected, paths, path)
    }
    case 'array': return [testArguments(validator.value as ArgValidator, selected, paths, path)]
    case 'record': {
      const key = testArguments(validator.keys!, selected, paths, `${path}.$key`)
      return { [String(key)]: testArguments(validator.values!, selected, paths, `${path}.$value`) }
    }
    case 'literal': return jsonToConvex(validator.value as JSONValue)
    case 'boolean': return false
    case 'number': return 1
    case 'bigint': return 1n
    case 'bytes': return new ArrayBuffer(0)
    case 'id':
    case 'string': {
      const scoped = [...validatorPaths(validator, path)].filter(field => isPilotScopedTable(field.target) && field.target !== 'pendingCleanup')
      if (scoped.length) paths.add(path)
      const target = path === selected.path && scoped.some(field => field.target === selected.target) ? selected.target : null
      if (target) {
        const id = selected.id ?? fixtureId(target, true)
        return path.endsWith('IdsJson') ? JSON.stringify([id]) : id
      }
      return validator.type === 'id' ? fixtureId(validator.tableName!) : 'inventory-fixture'
    }
    default: return null
  }
}

test('schema scope references have a pilot retirement policy', () => {
  const policies: string[] = []
  for (const [table, definition] of Object.entries(schema.tables)) {
    const fields = [...new Set([...scopeFields(definition.validator)].flatMap(({ path, tables }) =>
      tables.filter(isPilotScopedTable).map(target => `${path} -> ${target}`)))].sort()
    if (!fields.length && !isPilotScopedTable(table)) continue
    const policy = retirementTablePolicy[table]
    expect(policy, table).toBeDefined()
    if (policy?.kind === 'owner') {
      const { indexes } = definition as unknown as { indexes: { indexDescriptor: string, fields: string[] }[] }
      expect(indexes.find(index => index.indexDescriptor === policy.index)?.fields[0], table).toBe('userId')
    }
    policies.push(`${table} [${policy?.kind}]${fields.length ? `\n  ${fields.join('\n  ')}` : ''}`)
  }
  expect(policies.sort().join('\n')).toMatchSnapshot()
})

const modules = import.meta.glob('../../convex/**/*.{ts,js,mjs}')
const registrations = Object.fromEntries(Object.entries(modules).map(([path, loader]) => [path.replace('../../convex/', './'), loader]))

test('registered retirement handles one owned row of every scoped kind', { timeout: 45_000 }, async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest(schema, registrations)
    const userId = 'https://inventory.example|retirement-owner'
    const { learningVoidId, markerId, rows, externalCleanup } = await t.run(async ctx => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot folder', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Pilot Void', status: 'draft', revision: 1, createdAt: Date.now(), updatedAt: Date.now(),
      })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId })
      const rows = new Map<string, string>([['folders', folderId], ['learningVoids', learningVoidId]])
      const outstanding = new Set(Object.entries(retirementTablePolicy).filter(([table, policy]) =>
        policy.kind !== 'authority' && !rows.has(table)).map(([table]) => table as TableNames))
      while (outstanding.size) {
        const count = outstanding.size
        for (const table of outstanding) {
          const inputs = (pilotScopeFields.get(table) ?? []).flatMap(({ path, tables }) =>
            tables.flatMap(target => rows.has(target) && target !== 'pendingCleanup' ? [{ path, target, id: rows.get(target)! }] : []))
          const selected = inputs.find(input => input.target === (table === 'attemptAnswers' ? 'quizAttempts' : 'folders')) ?? inputs[0]
          if (!selected) continue
          const row = testArguments(schema.tables[table].validator.json as ArgValidator, selected, new Set()) as Record<string, Value>
          if (table === 'attemptAnswers') row.questionId = rows.get('quizQuestions') ?? row.questionId!
          else row.userId = userId
          if (table === 'documents') {
            row.status = 'failed'
            delete row.r2Key
          }
          if (table === 'audioOverviewAudioArtifacts') row.status = 'deleted'
          if (table === 'pendingCleanup') {
            row.kind = 'convex-storage'
            row.fileId = await ctx.storage.store(new Blob(['retirement fixture']))
            row.attempts = 0
          }
          rows.set(table, await ctx.db.insert(table, row as never))
          outstanding.delete(table)
        }
        if (count === outstanding.size) throw new Error(`Retirement fixture cannot reach ${[...outstanding].join(', ')}`)
      }
      const externalCleanup = await ctx.db.insert('pendingCleanup', {
        userId, documentId: rows.get('documents')!, kind: 'r2', attempts: 0,
      })
      return { learningVoidId, markerId, rows: [...rows], externalCleanup }
    })
    await t.withIdentity({ tokenIdentifier: userId }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    for (let batch = 0; batch < 512; batch++) {
      const marker = await t.run(ctx => ctx.db.get(markerId))
      if (!marker) break
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId })
      if (marker.retirement?.phase === 'finish') await t.action(internal.accountDeletion.drainPendingCleanup, { userId })
    }
    await t.run(async ctx => {
      for (const [table, id] of rows) {
        const row = await ctx.db.get(ctx.db.normalizeId(table as TableNames, id)!)
        if (table === 'learnMeasurementReportFacts') {
          expect(row).toMatchObject({ fact: { kind: 'scope_retired' } })
          expect(row).not.toHaveProperty('learningVoidId')
        }
        else expect(row, table).toBeNull()
      }
      expect(await ctx.db.get(markerId)).toBeNull()
      expect(await ctx.db.get(externalCleanup)).toBeNull()
      expect(await ctx.db.query('learnPilotRetirementRows').first()).toBeNull()
    })
  }
  finally { vi.useRealTimers() }
})

test('all registered Convex generators and reads use the shared boundary or a reviewed authority path', { timeout: 45_000 }, async () => {
  const t = convexTest(schema, registrations)
  const userId = 'https://inventory.example|owner'
  await t.run(async ctx => {
    const folderId = ctx.db.normalizeId('folders', fixtureId('folders', true))!
    const learningVoidId = ctx.db.normalizeId('learningVoids', fixtureId('learningVoids', true))!
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId,
      retirement: { phase: 'delete', table: 0, found: false, cursor: null } })
    for (const table of Object.keys(schema.tables).filter(isPilotScopedTable))
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId: fixtureId(table, true), deleted: true })
  })
  let secondaryProbes = 0
  const expected = Object.entries(alternateAuthority).flatMap(([module, names]) => names.map(name => `${module}.${name}`))
  const raw: string[] = []
  const convex = resolve(root, 'convex')
  const files = ts.sys.readDirectory(convex, ['.ts', '.js', '.mjs'], ['_generated', '**/*.test.ts'], ['**/*'])
  const guardedRegistrations: string[] = []
  for (const path of files) {
    const file = relative(convex, path)
    const module = file.replace(/\.(?:[jt]s|mjs)$/u, '')
    if (module === 'lib/pilotSpaceFunctions' || module === 'http' || module === 'convex.config') continue
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const imports = new Map<string, 'guarded' | 'raw'>()
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const name = statement.moduleSpecifier.text
      if (!name.endsWith('/pilotSpaceFunctions') && !name.endsWith('/_generated/server') && name !== 'convex/server') continue
      const bindings = statement.importClause?.namedBindings
      if (!bindings) continue
      expect(ts.isNamedImports(bindings), path).toBe(true)
      if (!ts.isNamedImports(bindings)) continue
      for (const specifier of bindings.elements) {
        const builder = (specifier.propertyName ?? specifier.name).text
        if (builders.has(builder) || /^(?:query|mutation|action|httpAction)Generic$/u.test(builder)) {
          imports.set(specifier.name.text, name.endsWith('/pilotSpaceFunctions') ? 'guarded' : 'raw')
        }
      }
    }
    const guarded = new Set<string>()
    const registered = new Set<string>()
    visit(source, node => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
      const policy = imports.get(node.expression.text)
      if (!policy) return
      if (!ts.isVariableDeclaration(node.parent) || !ts.isIdentifier(node.parent.name)) throw new Error(`Unclassified registration in ${module}`)
      const name = node.parent.name.text
      registered.add(name)
      if (policy === 'guarded') guarded.add(name)
      else raw.push(`${module}.${name}`)
    })
    const load = modules[`../../convex/${file}`]
    if (!load) throw new Error(`Registration inventory cannot load ${file}`)
    const runtime = await load() as Record<string, unknown>
    const exports = Object.entries(runtime).flatMap(([name, value]) => {
      if (typeof value !== 'function' || !('exportArgs' in value) || typeof value.exportArgs !== 'function') return []
      return [{ name, args: JSON.parse(value.exportArgs()) as ArgValidator, value }]
    })
    expect(exports.map(({ name }) => name).sort(), module).toEqual([...registered].sort())
    for (const name of Object.keys(indirectAuthority[module] ?? {})) expect(guarded.has(name), `${module}.${name}`).toBe(true)
    for (const { name, args, value } of exports) {
      if (!guarded.has(name)) continue
      const fields = [...new Map([...validatorPaths(args, '')].filter(field =>
        isPilotScopedTable(field.target) && field.target !== 'pendingCleanup').map(field => [`${field.path}:${field.target}`, field])).values()]
      for (const field of fields) {
        const paths = new Set<string>()
        const input = testArguments(args, field, paths)
        if (paths.size < 2 || !paths.has(field.path)) continue
        const invoke = 'isAction' in value ? t.action.bind(t) : 'isMutation' in value ? t.mutation.bind(t) : t.query.bind(t)
        await expect(invoke(makeFunctionReference(`${module}:${name}`) as never, input as never),
          `${module}.${name} ${field.path}`).rejects.toThrow('pilot_space_generation_off')
        secondaryProbes++
      }
    }
    if (exports.length) guardedRegistrations.push([module, ...exports.sort((left, right) => left.name.localeCompare(right.name)).map(({ name, args }) => {
      const fields = [...new Set([...validatorPaths(args as ArgValidator, '')].map(({ path, target }) => `${path} -> ${target}`))].sort()
      const stored = indirectAuthority[module]?.[name]
      const policy = guarded.has(name) ? 'shared guard' : 'specific authority'
      return `  ${name} [${policy}]${fields.length ? `: ${fields.join(', ')}` : ''}${stored ? ` (${stored})` : ''}`
    })].join('\n'))
  }
  expect(secondaryProbes).toBeGreaterThan(100)
  expect(raw.sort()).toEqual(expected.sort())
  expect(guardedRegistrations.sort().join('\n\n')).toMatchSnapshot()
})

const routes = {
  'api/audio-overview/generate.post.ts': 'createTeachingHelpGuard',
  'api/audio-overview/interject.post.ts': 'createHelpAdmissionGuard',
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': 'api.audioOverviewInterjectionsV2.getStatusForOwner',
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': 'api.audioOverviewInterjectionsV2.resolveMediaForOwnerPreparation',
  'api/audio-overview/jobs/step.post.ts': 'api.audioOverviewJobs.getStepContext',
  'api/audio-overview/media/[artifactId].get.ts': 'api.audioOverviewV2.resolveMediaForOwnerPreparation',
  'api/audio-overview/public/[token]/media.get.ts': 'api.audioOverviewV2.resolveMediaByShareToken',
  'api/calendar/callback.get.ts': 'api.calendarConnections',
  'api/calendar/connect.get.ts': 'GOOGLE_AUTH_URL',
  'api/calendar/disconnect.post.ts': 'api.calendarEvents.disconnectCalendar',
  'api/calendar/sync.post.ts': 'api.calendarEvents.syncCalendar',
  'api/chat/general.post.ts': 'createHelpAdmissionGuard',
  'api/course/generate-outline.post.ts': 'createTeachingHelpGuard',
  'api/course/generate-section.post.ts': 'createTeachingHelpGuard',
  'api/e2e/session.post.ts': 'session',
  'api/export/me.get.ts': 'api.dataExport.getUserDataPage',
  'api/flashcards/generate.post.ts': 'createTeachingHelpGuard',
  'api/learn-v2/calendar/callback.get.ts': 'api.calendarConnections.upsertConnection',
  'api/learn-v2/calendar/connect.get.ts': 'defineLearnV2Handler',
  'api/learn-v2/calendar/disconnect.post.ts': 'api.calendarEvents.disconnectCalendar',
  'api/learn/section-cache-payload.get.ts': 'api.courseSections.getOfflineCachePayloadDelivery',
  'api/quiz/assess-attempt.post.ts': 'api.quizAnswerAssessments.listPendingForAttempt',
  'api/quiz/generate.post.ts': 'createTeachingHelpGuard',
  'api/quiz/topics.post.ts': 'createTeachingHelpGuard',
  'api/rag/chat.post.ts': 'createHelpAdmissionGuard',
  'api/rag/search.post.ts': 'createHelpAdmissionGuard',
}

const nitroInputs: Record<string, Record<string, string>> = {
  'api/audio-overview/generate.post.ts': { folderId: 'teaching guard', taskId: 'pilot inputs and legacy adoption', roomId: 'pilot inputs', 'scope.documentIds': 'teaching scope and pilot inputs' },
  'api/audio-overview/interject.post.ts': { overviewId: 'help admission' },
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': { interjectionId: 'Convex query and mutation' },
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': { interjectionId: 'Convex owner media' },
  'api/audio-overview/jobs/step.post.ts': { jobId: 'getStepContext', 'artifact.sceneId': 'getStepContext secondary input' },
  'api/audio-overview/media/[artifactId].get.ts': { artifactId: 'Convex owner media' },
  'api/audio-overview/public/[token]/media.get.ts': { token: 'Convex share-token lookup and stored target' },
  'api/calendar/callback.get.ts': { code: 'OAuth code', state: 'OAuth state', error: 'OAuth error' },
  'api/chat/general.post.ts': { target: 'help admission' },
  'api/course/generate-outline.post.ts': { courseId: 'teaching guard', taskId: 'pilot inputs' },
  'api/course/generate-section.post.ts': { courseId: 'teaching guard', sectionId: 'pilot inputs', taskId: 'pilot inputs' },
  'api/flashcards/generate.post.ts': { folderId: 'teaching guard', roomId: 'pilot inputs', taskId: 'pilot inputs' },
  'api/learn-v2/calendar/callback.get.ts': { code: 'OAuth code', state: 'OAuth state', error: 'OAuth error' },
  'api/learn/section-cache-payload.get.ts': { sectionId: 'Convex replay scope', courseId: 'Convex replay scope', folderId: 'Convex replay scope' },
  'api/quiz/assess-attempt.post.ts': { attemptId: 'Convex attempt lookup' },
  'api/quiz/generate.post.ts': { folderId: 'teaching guard', resourceIds: 'teaching scope and pilot inputs', taskId: 'pilot inputs' },
  'api/quiz/topics.post.ts': { folderId: 'teaching guard', resourceIds: 'teaching scope and pilot inputs' },
  'api/rag/chat.post.ts': { folderId: 'help admission', 'scope.folderIds': 'help admission and folder scope', 'scope.fileIds': 'help admission and document scope' },
  'api/rag/search.post.ts': { folderId: 'help admission' },
}

function nitroInputFields(source: ts.SourceFile) {
  const aliases = new Map(source.statements.filter(ts.isTypeAliasDeclaration).map(statement => [statement.name.text, statement.type]))
  const fields = new Set<string>()
  const queries = new Set<string>()
  const field = (node: ts.TypeNode, path = '') => {
    if (ts.isTypeLiteralNode(node)) {
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) || !member.type) continue
        const name = path ? `${path}.${member.name.text}` : member.name.text
        if (pilotStringTargets(name).length || /(?:Id|Ids|Target|Reference|Token)$/u.test(name) || name === 'target') fields.add(name)
        else field(member.type, name)
      }
    }
    else if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const alias = aliases.get(node.typeName.text)
      if (alias) field(alias, path)
    }
    else if (ts.isUnionTypeNode(node)) for (const member of node.types) field(member, path)
    else if (ts.isArrayTypeNode(node)) field(node.elementType, path)
  }
  visit(source, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
    if (node.expression.text === 'readBody' && node.typeArguments?.[0]) field(node.typeArguments[0])
    if (node.expression.text === 'getRouterParam' && node.arguments[1] && ts.isStringLiteral(node.arguments[1])) fields.add(node.arguments[1].text)
    if (node.expression.text === 'getQuery' && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) queries.add(node.parent.name.text)
  })
  visit(source, node => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && queries.has(node.expression.text)) fields.add(node.name.text)
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      const input = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer
      if (ts.isIdentifier(input) && queries.has(input.text)) {
        for (const element of node.name.elements) fields.add((element.propertyName ?? element.name).getText(source))
      }
    }
  })
  fields.delete('idempotencyKey')
  fields.delete('artifact.audioProfileId')
  return [...fields].sort()
}

test('each Nitro API route has an audited scope boundary or a non-teaching purpose', () => {
  const server = resolve(root, 'server')
  const files = ts.sys.readDirectory(server, ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'], ['**/*.test.ts'], ['api/**/*', 'routes/**/*'])
  expect(files.map(path => relative(server, path)).sort()).toEqual(Object.keys(routes).sort())
  for (const [path, boundary] of Object.entries(routes)) {
    const source = readFileSync(resolve(server, path), 'utf8')
    expect(source, path).toContain(boundary)
    expect(nitroInputFields(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)), path).toEqual(Object.keys(nitroInputs[path] ?? {}).sort())
    if (!path.includes('/calendar/') && !path.startsWith('api/e2e/')) expect(source, path).toContain('export default definePilotRoute(')
  }
})

test('Convex HTTP registers only auth and the calendar webhook', async () => {
  vi.stubEnv('SITE_URL', 'https://inventory.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'inventory-test-secret-only-00000000')
  try {
    const { default: http } = await import('../../convex/http')
    expect(http.getRoutes().map(([path, method]) => `${method} ${path}`).sort()).toEqual([
      'GET /.well-known/openid-configuration',
      'GET /api/auth/*',
      'POST /api/auth/*',
      'POST /learn-v2/calendar/webhook',
    ])
  } finally {
    vi.unstubAllEnvs()
  }
})
