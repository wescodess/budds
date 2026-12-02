/// <reference types="vite/client" />
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { convexTest, type TestConvex } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { convexToJson, ConvexError, jsonToConvex, type JSONValue, type Value } from 'convex/values'
import { afterEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { seedMeasurementStorage } from '../../tests/fixtures/learn-v2-measurement-storage'
import { authorizeExport } from '../../tests/fixtures/learn-v2-personal-export'
import { seedTeachingReads } from '../../tests/fixtures/learn-v2-teaching-reads'
import registrations from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-registrations.json'
import golden from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072-registrations.json'
import fallbacks from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-scope-fallbacks.json'

const modules = import.meta.glob('../../convex/**/*.ts')
const userId = 'https://parity.example|ordinary-registration'
const now = 1_800_000_000_001
const endpoints = Object.entries(registrations).flatMap(([module, names]) => names.map(name => ({ module, name, endpoint: `${module}:${name}` })))
type Owner = ReturnType<TestConvex<typeof schema>['withIdentity']>
type Test = TestConvex<typeof schema>
type Setup = 'no pilot' | 'another owner' | 'same owner'
type Reads = { ranges: number, rows: number }
type Context = MutationCtx | QueryCtx
type Validator = { type: string, tableName?: string, value?: unknown, keys?: Validator, values?: Validator }
type Fields = Record<string, { fieldType: Validator, optional: boolean }>
type Registration = { isPublic: boolean, isQuery?: boolean, isMutation?: boolean, isAction?: boolean, exportArgs: () => string }
type ExpectedResult = { sha256: string, status: 'ok' | 'error' } & Reads
const setups: Setup[] = ['no pilot', 'another owner', 'same owner']
const pinned = golden.endpoints as Record<string, ExpectedResult>
const needsScope = new Set([...fallbacks.indexedSelection, ...fallbacks.legacyParent])
const earlyRefusals = new Set(fallbacks.earlyRefusal)

async function fixture(ctx: MutationCtx, audioFileId: Id<'_storage'>) {
  const f = await seedMeasurementStorage(ctx, userId)
  const { folderId, documentId, learningVoidId, scope } = f
  await ctx.db.patch(documentId, { contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' })
  const teaching = await seedTeachingReads(ctx, userId, folderId, documentId, audioFileId)
  const conversationId = await ctx.db.insert('conversations', { userId, folderId, title: 'Ordinary conversation' })
  const messageId = await ctx.db.insert('messages', { userId, conversationId, content: 'Ordinary message', role: 'user' })
  await ctx.db.insert('folders', { userId, parentId: folderId, name: 'Ordinary child', documentCount: 0 })
  const task = (await ctx.db.query('tasks').withIndex('by_userId_and_folderId', q => q.eq('userId', userId).eq('folderId', folderId)).first())!
  const review = (await ctx.db.query('reviewItems').withIndex('by_userId', q => q.eq('userId', userId)).first())!
  const card = (await ctx.db.query('flashcardRoomCards').withIndex('by_roomId', q => q.eq('roomId', teaching.roomId)).first())!
  const source = (await ctx.db.get(f.sourceSnapshotId))!
  await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: scope.blueprintRevisionId })
  await ctx.db.patch(scope.blueprintRevisionId, { status: 'accepted' })
  await ctx.db.patch(scope.contextPins.studyPlanId, { activeRevisionId: scope.contextPins.studyPlanRevisionId })
  const ids: Record<string, string> = { ...f.rows, folders: folderId, documents: documentId, learningVoids: learningVoidId,
    learnBlueprintRevisions: scope.blueprintRevisionId, learnObjectives: scope.objectiveId,
    studyPlans: scope.contextPins.studyPlanId, studyPlanRevisions: scope.contextPins.studyPlanRevisionId,
    studySessions: f.studySessionId, sessionContent: scope.contextPins.sessionContentId, learnSourceIdentities: source.sourceIdentityId,
    learnSourceSnapshots: f.sourceSnapshotId, learnSourceExcerpts: f.sourceExcerptId, tasks: task._id, conversations: conversationId,
    messages: messageId, courses: teaching.courseId, courseSections: teaching.sectionId, quizzes: teaching.quizId, quizQuestions: teaching.questionId,
    quizAttempts: teaching.attemptId, flashcardRooms: teaching.roomId, flashcardRoomVersions: teaching.versionId, flashcardRoomCards: card._id,
    reviewItems: review._id, audioOverviews: teaching.overviewId, audioOverviewAudioArtifacts: teaching.artifactId, audioOverviewJobs: teaching.jobId,
    audioOverviewInterjections: teaching.interjectionId, audioOverviewInterjectionsV2: teaching.interjectionV2Id }
  const common: Record<string, Value> = { tokenIdentifier: userId, userId, ownerId: userId, cursor: null, numItems: 8,
    timezone: 'UTC', filename: 'fixture.txt', name: 'Parity record', title: 'Parity record', idempotencyKey: 'ordinary_parity_fixture',
    sha256: 'b'.repeat(64), contentHash: 'a'.repeat(64), token: teaching.token, shareToken: teaching.token,
    collection: 'folders', pointerVersion: 'learn-v2.today-check-pointer.v1', courseId: teaching.courseId }
  return { ids, common }
}

async function setUpPilot(t: Test, setup: Setup) {
  await t.run(async ctx => {
    const separateOwner = 'https://parity.example|other-registration'
    if (setup === 'no pilot') {
      for (let index = 0; index < 5; index++) await ctx.db.insert('folders', { userId: separateOwner, name: 'Separate folder', documentCount: 0 })
      return
    }
    const owner = setup === 'same owner' ? userId : separateOwner
    const folderId = await ctx.db.insert('folders', { userId: owner, name: 'Pilot fixture', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: owner, folderId, pilotScoped: true,
      title: 'Pilot fixture', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId: owner, folderId, learningVoidId, creationKey: 'ordinary-parity' })
    for (const [table, rowId] of [['folders', folderId], ['learningVoids', learningVoidId]] as const) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
    }
    if (setup === 'same owner') {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', owner)).unique())!
      await ctx.db.patch(user._id, { hasPilotAuthority: true })
    }
  })
}

function argumentsFor(validator: Validator, ids: Record<string, string>, common: Record<string, Value>, overrides: Record<string, Value>, path = ''): Value {
  if (Object.hasOwn(overrides, path)) return overrides[path]!
  switch (validator.type) {
    case 'object': return Object.fromEntries(Object.entries(validator.value as Fields).flatMap(([name, field]) => {
      const fieldPath = path ? `${path}.${name}` : name
      return field.optional && !Object.hasOwn(overrides, fieldPath) ? [] : [[name, argumentsFor(field.fieldType, ids, common, overrides, fieldPath)]]
    }))
    case 'union': return argumentsFor((validator.value as Validator[])[0]!, ids, common, overrides, path)
    case 'array': return [argumentsFor(validator.value as Validator, ids, common, overrides, path)]
    case 'record': return {}
    case 'literal': return jsonToConvex(validator.value as JSONValue)
    case 'id': return ids[validator.tableName!] ?? `1${validator.tableName}`
    case 'string': return common[path.split('.').at(-1)!] ?? 'ordinary_parity_fixture'
    case 'number': return common[path.split('.').at(-1)!] ?? 1
    case 'boolean': return false
    case 'bigint': return 1n
    case 'bytes': return new ArrayBuffer(0)
    default: return null
  }
}

async function addReads(ctx: Context, reads: Reads) {
  const metrics = await ctx.meta.getTransactionMetrics()
  reads.ranges += metrics.databaseQueries.used
  reads.rows += metrics.documentsRead.used
}

const actionTransaction = new AsyncLocalStorage<boolean>()

function actionModules(reads: Reads) {
  return Object.fromEntries(Object.entries(modules).map(([path, load]) => [path, async () => {
    const loaded = await load() as Record<string, unknown>
    return Object.fromEntries(Object.entries(loaded).map(([name, registration]) => {
      if (typeof registration !== 'function' || !(('isQuery' in registration && registration.isQuery) || ('isMutation' in registration && registration.isMutation)))
        return [name, registration]
      return [name, new Proxy(registration, { get(target, key) {
        const fn: unknown = Reflect.get(target, key)
        if (key !== '_handler' || typeof fn !== 'function') return fn
        return async (ctx: Context, args: Value) => {
          if (actionTransaction.getStore()) return await Reflect.apply(fn, target, [ctx, args])
          return await actionTransaction.run(true, async () => {
            try { return await Reflect.apply(fn, target, [ctx, args]) }
            finally { await addReads(ctx, reads) }
          })
        }
      } })]
    }))
  }]))
}

async function resultOf(run: () => Promise<Value>) {
  try {
    const value = await run()
    if (value && typeof value === 'object' && 'isDone' in value && value.isDone === true && 'continueCursor' in value)
      return { status: 'ok' as const, value: { ...value, continueCursor: null } }
    return { status: 'ok' as const, value }
  }
  catch (error) {
    const value = error instanceof ConvexError ? error.data : error instanceof Error ? error.message : String(error)
    return { status: 'error' as const, value }
  }
}

async function invoke(owner: Owner, endpoint: string, registered: Registration, args: Value, reads: Reads) {
  if (registered.isAction) return await resultOf(() => owner.action(makeFunctionReference<'action'>(endpoint), args as never))
  if (registered.isMutation) return await owner.mutation(async ctx => {
    const result = await resultOf(() => ctx.runMutation(makeFunctionReference<'mutation'>(endpoint), args as never))
    await addReads(ctx, reads)
    return result
  })
  return await owner.query(async ctx => {
    const result = await resultOf(() => ctx.runQuery(makeFunctionReference<'query'>(endpoint), args as never))
    await addReads(ctx, reads)
    return result
  })
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

test('the pinned results cover the ordinary registration inventory', () => {
  expect(endpoints.map(({ endpoint }) => endpoint).sort()).toEqual(Object.keys(pinned).sort())
  expect([...needsScope].every(endpoint => pinned[endpoint]?.status === 'ok')).toBe(true)
  expect([...earlyRefusals].every(endpoint => pinned[endpoint]?.status === 'error')).toBe(true)
})

test.each(endpoints)('$endpoint matches the pinned ordinary result', async ({ module, name, endpoint }) => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'ordinary-registration-fixture')
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', undefined)
  for (const flag of ['ADAPTIVE_ROUTING_EXPERIMENT_ENABLED', 'BUDDS_E2E_MODE', 'LEARN_V2_BLUEPRINT_PROVIDER_ENABLED',
    'LEARN_V2_CALENDAR_ENABLED', 'LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'LEARN_V2_TAVILY_SEARCH_ENABLED']) vi.stubEnv(flag, 'false')
  vi.stubGlobal('fetch', async () => { throw new Error('Fixture provider is offline') })
  const exports = await modules[`../../convex/${module}.ts`]?.() as Record<string, Registration> | undefined
  const registered = exports?.[name]
  if (!registered?.isPublic) throw new Error(`Missing public registration ${endpoint}`)
  const expected = pinned[endpoint]!
  const fallbackRanges = needsScope.has(endpoint) || earlyRefusals.has(endpoint) ? 1 : 0
  let ordinaryReads: Reads | undefined
  for (const setup of setups) {
    const reads: Reads = { ranges: 0, rows: 0 }
    const t = convexTest({ schema, modules: registered.isAction ? actionModules(reads) : modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: userId })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const { ids, common } = await t.run(async ctx => fixture(ctx, await ctx.storage.store(new Blob(['fixture']))))
    await setUpPilot(t, setup)
    const overrides: Record<string, Value> = { 'paginationOpts.cursor': null }
    if (module === 'learnV2Assistance' && (name === 'admitHelp' || name === 'deliverHelp'))
      overrides.scope = { references: [{ kind: 'folder', id: ids.folders! }] }
    if (module === 'dataExport' && name !== 'authorizePersonalExport') overrides.authorizationId = await authorizeExport(owner)
    const args = argumentsFor(JSON.parse(registered.exportArgs()) as Validator, ids, common, overrides)
    reads.ranges = 0
    reads.rows = 0
    const result = await invoke(owner, endpoint, registered, args, reads)
    const digest = createHash('sha256').update(JSON.stringify(convexToJson(result))).digest('hex')
    expect(result.status, setup).toBe(expected.status)
    expect(digest, setup).toBe(expected.sha256)
    if (setup === 'no pilot') ordinaryReads = reads
    if (setup === 'another owner') expect(reads, setup).toEqual(ordinaryReads)
    expect(reads.ranges, `${setup} ranges`).toBeLessThanOrEqual(expected.ranges + (setup === 'same owner' ? 18 : fallbackRanges))
    expect(reads.rows, `${setup} documents`).toBeLessThanOrEqual(expected.rows + (setup === 'same owner' ? 10 : 0))
  }
})
