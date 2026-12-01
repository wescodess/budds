import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import { isPilotScopedTable } from '../../convex/lib/learnV2PilotBoundary'

const root = fileURLToPath(new URL('../../', import.meta.url))
const builders = new Set(['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction'])
const alternateAuthority = {
  folders: ['deleteFolder', 'deletePilotFolderCourses', 'resolveScope'],
  learnAdaptive: ['requestThreadDeletion', 'submitResponse'],
  learnAdaptiveCommands: ['detachV2CanvasHistory', 'runThreadDeletionJob'],
  learnAdaptiveCanvas: ['attachReadySession', 'prepareCanvasSession', 'submitCanvasResponse', 'getCanvas', 'getCanvasDelivery', 'getCanvasSubmissionAuthority', 'recordCanvasSubmissionOutcome'],
  learnV2Assessments: ['getFeatureReadiness', 'grantAssessmentDelivery', 'getAssessment', 'getAssessmentState', 'getPostSealTeaching'],
  learnV2Assistance: ['admitHelp', 'deliverHelp', 'authorizePracticeAssistance'],
  learnV2Mastery: ['recordAssistanceUse', 'acceptMasterySubmission', 'getMasterySubmissionScoringState', 'scoreMasterySubmission', 'beginSealedMasteryScoring', 'getSealedMasteryScoringInput', 'registerSealedMasteryScoring', 'recordMasteryScoringReceipt', 'failSealedMasteryScoring', 'getSealedMasteryAttemptOutcome', 'commitSealedMasteryAttempt'],
  learnV2Measurement: ['enrollProspect'],
  learnV2MeasurementDueWork: ['sweepDelayedCheckEligibility', 'continueDelayedCheckSweep', 'processDelayedCheckWork', 'applyDelayedCheckWork', 'materializeDelayedCheckEligibility', 'listDelayedCheckFaults', 'requeueDelayedCheckWork'],
  learnV2MeasurementItems: ['beginFamilyGeneration', 'generateFamilyCandidates', 'validateFamily', 'publishFamily', 'invalidateFamily', 'getValidatedFamily', 'getUnusedReserve'],
  learnV2PilotSpaces: ['assertActionTarget', 'assertRouteTarget', 'create', 'get'],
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

function hasTypedScope(shape: unknown): boolean {
  if (!shape || typeof shape !== 'object') return false
  if ('type' in shape && shape.type === 'id' && 'tableName' in shape && typeof shape.tableName === 'string') {
    return isPilotScopedTable(shape.tableName)
  }
  return Object.values(shape).some(hasTypedScope)
}

const modules = import.meta.glob('../../convex/**/*.{ts,js,mjs}')

test('all registered Convex generators and reads use the shared boundary or a reviewed authority path', { timeout: 45_000 }, async () => {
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
      return [{ name, args: JSON.parse(value.exportArgs()) as unknown }]
    })
    expect(exports.map(({ name }) => name).sort(), module).toEqual([...registered].sort())
    for (const name of Object.keys(indirectAuthority[module] ?? {})) expect(guarded.has(name), `${module}.${name}`).toBe(true)
    const scoped: string[] = []
    const unscoped: string[] = []
    const indirect: string[] = []
    for (const { name, args } of exports) {
      if (!guarded.has(name)) continue
      const authority = indirectAuthority[module]?.[name]
      if (authority) indirect.push(`  ${name}: ${authority}`)
      else if (hasTypedScope(args)) scoped.push(name)
      else unscoped.push(name)
    }
    if (scoped.length || unscoped.length || indirect.length) guardedRegistrations.push([
      module,
      ...(scoped.length ? [`  Schema: ${scoped.sort().join(', ')}`] : []),
      ...(unscoped.length ? [`  No typed scope: ${unscoped.sort().join(', ')}`] : []),
      ...indirect.sort(),
    ].join('\n'))
  }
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

test('each Nitro API route has an audited scope boundary or a non-teaching purpose', () => {
  const server = resolve(root, 'server')
  const files = ts.sys.readDirectory(server, ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'], ['**/*.test.ts'], ['api/**/*', 'routes/**/*'])
  expect(files.map(path => relative(server, path)).sort()).toEqual(Object.keys(routes).sort())
  for (const [path, boundary] of Object.entries(routes)) {
    const source = readFileSync(resolve(server, path), 'utf8')
    expect(source, path).toContain(boundary)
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
