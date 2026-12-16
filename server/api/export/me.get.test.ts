import { privacyDigest } from '../../../convex/lib/learnV2ResponsePrivacy'
import { ConvexError } from 'convex/values'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { applyLearnMapEdit } from '../../../app/utils/learn-v2-map-editor'
import { vi, describe, test, expect, beforeEach, afterEach } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { convexTest } from 'convex-test'
import { api, internal } from '../../../convex/_generated/api'
import schema from '../../../convex/schema'
import { LINEAGE_EXPORT_FIELDS, seedMeasurementStorage, seedCompleteMeasurementStorage, STORAGE_CANARIES } from '../../../tests/fixtures/learn-v2-measurement-storage'
import { POST_SEAL_CANARIES } from '../../../tests/fixtures/learn-v2-post-seal-storage'
import { authorizeExport, folderBackedExportFixture } from '../../../tests/fixtures/learn-v2-personal-export'
import { ADAPTIVE_LEARN_EXPORT_COLLECTIONS } from '../../../shared/adaptive-learn-storage-manifest'
import { LEARN_MEASUREMENT_STORAGE_MANIFEST, LEARN_MEASUREMENT_COLLECTIONS, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, LEARN_V2_RESPONSE_TERMINALIZATION_VERSION } from '../../../shared/learn-v2-responses'
import { deriveLearnAssessmentResponseContext } from '../../../shared/learn-v2-measurement'
import { M2_DAILY_LOOP_EXPORT_FLAGS, M4_MULTIMODAL_EXPORT_FLAGS, M4_PHASE_F_EXPORT_FLAGS, M5_CAPSTONE_EXPORT_FLAGS, M5_CREATOR_TRACK_EXPORT_FLAGS, PERSONAL_EXPORT_COLLECTIONS, PERSONAL_EXPORT_CONTENT_COLLECTIONS, PHASE_E_EXPORT_FLAGS, PHASE_G_EXPORT_FLAGS, PHASE_G_FOLDERLESS_EXPORT_FLAGS, PILOT_EXPORT_FLAGS, PROGRESSION_EXPORT_FLAGS, TEACHING_BRIEF_EXPORT_FLAGS } from '../../../convex/lib/learnV2PersonalExportCollections'
import { recordLearnerBriefSnapshot } from '../../../convex/lib/learnV2LearnerBrief'
import { LEARN_TEACHING_BRIEF_STORAGE_VERSION } from '../../../shared/learn-v2-teaching-storage-manifest'
import { LEARN_CONCEPT_MAPPING_POLICY_VERSION, LEARN_PHASE_E_STORAGE_VERSION, LEARN_V2_EXPLICIT_PREFERENCES_VERSION } from '../../../shared/learn-phase-e-capabilities'
import { LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD, LEARN_PHASE_G_STORAGE_VERSION } from '../../../shared/learn-phase-g-capabilities'
import { PERSONAL_EXPORT_CONTENT_CASES, measurementExportFixture, seedExportContent } from '../../../tests/fixtures/learn-v2-export-content'
import { standaloneResponseFixture } from '../../../tests/fixtures/learn-v2-standalone-response'
import { BACKING_SOURCE_CASES, BACKING_SOURCE_KINDS, backingResponseFixture, replaceBackingDocument, purgeBackingResponse } from '../../../tests/fixtures/learn-v2-backing-response'
import { ACTIVITY_RESPONSE_CASES, LEGACY_ACTIVITY_CASES, activityResponseFixture, legacyActivityResponseFixture, exerciseActivityResponseLimit } from '../../../tests/fixtures/learn-v2-activity-responses'
import { privacyHistoryFixture, tracePrivacyReads, invokePrivacyQuery, addDistinctActivitySources } from '../../../tests/fixtures/learn-v2-privacy-reads'
import { LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION, LEARN_V2_REMEDIAL_CAUSE_VERSION } from '../../../shared/learn-v2-mastery-v2'
import { LEARN_V2_PREREQUISITE_READINESS_VERSION, LEARN_V2_READINESS_SNAPSHOT_VERSION } from '../../../shared/learn-v2-prerequisites'
import { recordReadinessAdmissionSnapshot } from '../../../convex/lib/learnV2RevisionReplacement'
import { getUserDataPage as publicExportPage } from '../../../convex/dataExport'
import * as privacyReads from '../../../convex/lib/learnV2PrivacyReadContext'

const capabilities = vi.hoisted(() => ({ reports: false, responses: true, phaseG: false }))
vi.mock('../../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return capabilities.responses }, get reports() { return capabilities.reports } } }
})
vi.mock('../../../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../../shared/learn-phase-g-capabilities')>()
  return {
    ...original,
    get HAS_PHASE_G_CAPABILITIES() { return capabilities.phaseG },
  }
})
afterEach(() => { capabilities.phaseG = false; vi.useRealTimers(); vi.unstubAllEnvs() })

const recordedHeaders: Record<string, string> = {}

vi.stubGlobal('createError', (opts: { statusCode: number; statusMessage?: string; message?: string }) =>
  Object.assign(new Error(opts.statusMessage || opts.message || 'error'), { statusCode: opts.statusCode }),
)
vi.stubGlobal('setResponseHeader', (_event: any, key: string, value: string) => {
  recordedHeaders[key.toLowerCase()] = value
})
vi.stubGlobal('setResponseStatus', vi.fn())
vi.stubGlobal('sendStream', async (_event: any, stream: ReadableStream) => {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
})
vi.stubGlobal('defineEventHandler', (handler: (...args: never[]) => unknown) => handler)

const authorizeExportMock = vi.fn()
const getExportMetadataMock = vi.fn()
const getUserDataPageMock = vi.fn()
const getResponseReceiptPageMock = vi.fn()
const getAttemptAnswersPageMock = vi.fn()
const getCourseSourceDocsPageMock = vi.fn()
const getDocumentDownloadUrlMock = vi.fn()

vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth(_token: string) {}
    mutation(fnRef: FunctionReference<'mutation'>, args: unknown) {
      if (getFunctionName(fnRef) === getFunctionName(api.dataExport.getResponseReceiptPage)) return getResponseReceiptPageMock(args)
      return authorizeExportMock(args)
    }
    query(_fnRef: unknown, args: unknown) {
      const queryArgs = args as Record<string, unknown>
      if ('collection' in queryArgs) return getUserDataPageMock(queryArgs)
      if ('attemptId' in queryArgs) return getAttemptAnswersPageMock(queryArgs)
      if ('courseId' in queryArgs) return getCourseSourceDocsPageMock(queryArgs)
      if ('documentId' in queryArgs) return getDocumentDownloadUrlMock(queryArgs)
      return getExportMetadataMock(queryArgs)
    }
  },
}))

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const { default: handler, EXPORT_COLLECTIONS } = await import('./me.get')

await Promise.all([import('../../../convex/documents'), import('../../../convex/documentActions')])

function mockExportData(data: Record<string, any>) {
  getExportMetadataMock.mockResolvedValue({ userId: data.userId, user: data.user, pilotCollections: data.pilotCollections })
  getUserDataPageMock.mockImplementation(({ collection }: { collection: string }) => ({
    page: data[collection] ?? [],
    isDone: true,
    continueCursor: '',
  }))
  getAttemptAnswersPageMock.mockResolvedValue({
    page: data.attemptAnswers ?? [],
    isDone: true,
    continueCursor: '',
  })
  getCourseSourceDocsPageMock.mockResolvedValue({
    page: data.courseSourceDocs ?? [],
    isDone: true,
    continueCursor: '',
  })
}

function makeEvent(token: string | undefined) {
  return { context: token ? { convexToken: token } : {} } as any
}

describe('GET /api/export/me', () => {
  beforeEach(() => {
    capabilities.reports = false
    capabilities.responses = true
    authorizeExportMock.mockReset().mockResolvedValue({ authorizationId: 'fixture-export-authorization', done: true, cursor: null })
    getExportMetadataMock.mockReset()
    getUserDataPageMock.mockReset()
    getResponseReceiptPageMock.mockReset().mockResolvedValue({ page: [], isDone: true, continueCursor: '' })
    getAttemptAnswersPageMock.mockReset()
    getCourseSourceDocsPageMock.mockReset()
    getDocumentDownloadUrlMock.mockReset()
    fetchMock.mockReset()
    for (const key of Object.keys(recordedHeaders)) Reflect.deleteProperty(recordedHeaders, key)
    process.env.CONVEX_URL = 'https://test.convex.cloud'
    vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-export-zip-cursor-secret')
  })

  test('the responses-off ZIP retains stimulus history and omits proofs', async () => {
    capabilities.responses = false
    const history = [{ _id: 'fixture-exposure', stimulusHash: 'a'.repeat(64) }]
    mockExportData({ userId: 'fixture-owner', user: null, pilotCollections: ['learnPilotStimulusExposures', 'learnSeparationProofs'],
      learnPilotStimulusExposures: history, learnSeparationProofs: [{ _id: 'fixture-proof' }] })
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(entries).not.toHaveProperty('learnSeparationProofs.json')
    expect(JSON.parse(strFromU8(entries['learnPilotStimulusExposures.json']!))).toEqual(history)
    expect(getUserDataPageMock.mock.calls.map(([args]) => args.collection)).not.toContain('learnSeparationProofs')
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))
    expect(manifest.counts.learnPilotStimulusExposures).toBe(1)
    expect(manifest.measurementStorage.policies).toContainEqual(expect.objectContaining({ collection: 'learnPilotStimulusExposures' }))
    expect(manifest.counts).not.toHaveProperty('learnSeparationProofs')
    expect(manifest.measurementStorage.policies).not.toContainEqual(expect.objectContaining({ collection: 'learnSeparationProofs' }))
  })

  test('the ZIP omits legacy course content scoped to a pilot folder', async () => {
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-pilot-folder')
    const folderId = (await f.t.run(ctx => ctx.db.get(f.documentId)))!.folderId
    const { courseId } = await f.owner.mutation(api.courses.create, { folderId, title: 'Private pilot course', sourceType: 'web-only' })
    await f.t.run(async ctx => {
      await ctx.db.insert('courseSections', { courseId, userId: f.userId, title: 'Private pilot section', order: 0, status: 'completed',
        knowledgeType: 'factual', masteryLevel: 'new', contentBlocks: [{ type: 'text', order: 0, content: 'Pilot-only export canary' }] })
      await ctx.db.patch(folderId, { pilotSpaceId: f.learningVoidId })
      await ctx.db.insert('learnPilotFolderTombstones', { userId: f.userId, folderId, learningVoidId: f.learningVoidId })
    })
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(JSON.parse(strFromU8(entries['courses.json']!))).toEqual([])
    expect(JSON.parse(strFromU8(entries['courseSections.json']!))).toEqual([])
  })

  test('the real map editor can clone and edit the server projection after contract purge', async () => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|editable-purged-contract')
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: f.userId, enabled: true })
    await f.owner.mutation(api.documents.deleteDocument, { id: f.documentId })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const mission = await f.owner.query(api.learnV2Journey.getMission, { learningVoidId: f.learningVoidId })
    expect(mission!.map!.objectives[0]).not.toHaveProperty('assessmentContract')
    const candidate = { version: 'learn-v2.blueprint-candidate.v1' as const, generatorVersion: 'map-editor.v1',
      milestones: [0, 1, 2].map(order => ({ key: `stage-${order}`, order, title: `Stage ${order}` })),
      objectives: [0, 1, 2, 3, 4, 5].map(order => ({ key: `objective-${order}`, milestoneKey: `stage-${Math.floor(order / 2)}`,
        order, title: 'Retained objective', capability: 'Apply the rule', estimatedMinutes: 25, depth: 'working' as const,
        coverage: 'gap' as const, sourceSnapshotIds: [], gapSourceSnapshotIds: [], prerequisiteObjectiveKeys: [] })) }
    const edited = applyLearnMapEdit(candidate, { kind: 'move_objective', objectiveKey: 'objective-0', direction: 'down' }, {})
    expect(edited.objectives.map(objective => objective.key).slice(0, 2)).toEqual(['objective-1', 'objective-0'])
    expect(edited.objectives.every(objective => !('assessmentContract' in objective))).toBe(true)
  })

  test('ZIP resumes the same cursor after unrelated content invalidates authorization without losing or repeating entries', async () => {
    vi.useFakeTimers()
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-changing-inventory')
    const ids = await f.t.run(async ctx => {
      const conversationId = await ctx.db.insert('conversations', { userId: f.userId, folderId: f.folderId, title: 'Own conversation' })
      const ids = []
      for (let index = 0; index < 17; index++) ids.push(await ctx.db.insert('messages', { userId: f.userId, conversationId, role: 'user', content: `Retained entry ${index}` }))
      return ids
    })
    const devPage = await f.t.run(ctx => ctx.db.query('messages').withIndex('by_userId', q => q.eq('userId', f.userId))
      .paginate({ cursor: null, numItems: 8 }))
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    let changed = false
    getUserDataPageMock.mockImplementation(async args => {
      if (args.collection === 'messages' && args.paginationOpts.cursor !== null && !changed) {
        changed = true
        await f.owner.mutation(api.folders.createFolder, { name: 'Created during export' })
      }
      return await f.owner.query(api.dataExport.getUserDataPage, args)
    })
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const messages = JSON.parse(strFromU8(entries['messages.json']!)) as Array<Record<string, unknown>>
    expect(messages.map(row => row._id)).toEqual(ids)
    expect(new Set(messages.map(row => row._id)).size).toBe(17)
    const calls = getUserDataPageMock.mock.calls.filter(([args]) => args.collection === 'messages').map(([args]) => args)
    expect(calls).toHaveLength(4)
    expect(calls.slice(1, 3).map(args => args.paginationOpts.cursor)).toEqual([devPage.continueCursor, devPage.continueCursor])
    expect(calls[1].authorizationId).not.toBe(calls[2].authorizationId)
    expect(authorizeExportMock).toHaveBeenCalledTimes(2)
  })

  test('ZIP restarts authorization after an incompatible continuation and covers the ninth opportunity', async () => {
    vi.useFakeTimers()
    const f = await measurementExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-cursor-restart')
    const ninth = await f.t.run(async ctx => {
      const { _id, _creationTime, ...fields } = (await ctx.db.get(f.assessmentOpportunityId))!
      for (let i = 0; i < 7; i++) await ctx.db.insert('learnAssessmentOpportunities', fields)
      return await ctx.db.insert('learnAssessmentOpportunities', fields)
    })
    let incompatible = true
    authorizeExportMock.mockImplementation(async args => {
      const result = await f.owner.mutation(api.dataExport.authorizePersonalExport, args)
      if (!incompatible || result.cursor === null) return result
      incompatible = false
      const cursor = `learn-export:v0:${result.cursor}`
      const hash = await privacyDigest(cursor)
      await f.t.run(ctx => ctx.db.patch(result.authorizationId, { deliveryReceiptHash: hash }))
      return { ...result, cursor }
    })
    mockExportData({ userId: f.tokenIdentifier })
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(entries['manifest.json']).toBeDefined()
    expect(authorizeExportMock.mock.calls.map(([args]) => args.cursor?.startsWith('learn-export:')
      ? args.cursor.split(':').slice(0, 2).join(':')
      : args.cursor ? 'native' : null))
      .toEqual([null, 'learn-export:v0', null, 'native'])
    const exposures = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q =>
      q.eq('userId', f.tokenIdentifier)).take(16))
    const recorded = exposures.filter(row => row.status === 'unknown').map(row => row.assessmentOpportunityId)
    expect(recorded).toHaveLength(9)
    expect(new Set(recorded).size).toBe(9)
    expect(recorded).toContain(ninth)
  })

  test('ZIP bounds authorization restarts before streaming', async () => {
    authorizeExportMock.mockImplementation(async args => {
      if (args.cursor) throw new ConvexError({ code: 'personal_export_cursor_restart' })
      return { authorizationId: 'fixture-export-authorization', done: false, cursor: 'old-cursor' }
    })
    await expect(handler(makeEvent('fixture-jwt'))).rejects.toThrow('personal_export_cursor_restart')
    expect(authorizeExportMock).toHaveBeenCalledTimes(8)
    expect(getExportMetadataMock).not.toHaveBeenCalled()
  })

  test.each(['tombstone', 'revoked_grant', 'continuous_inventory'] as const)('ZIP aborts safely for %s without an unbounded authorization retry', async mode => {
    vi.useFakeTimers()
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-authorization-failure')
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    let attempts = 0
    getUserDataPageMock.mockImplementation(async args => {
      if (args.collection === 'messages') {
        attempts++
        if (attempts > 8) throw new Error('Test retry ceiling exceeded')
        if (mode === 'tombstone') await f.t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, { userId: f.userId })
        else if (mode === 'revoked_grant') await f.t.run(ctx => ctx.db.patch(args.authorizationId, { status: 'requested_denied' }))
        else await f.owner.mutation(api.folders.createFolder, { name: `Concurrent folder ${attempts}` })
      }
      return await f.owner.query(api.dataExport.getUserDataPage, args)
    })
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    await expect(handler(makeEvent('fixture-jwt'))).rejects.toThrow(mode === 'tombstone' ? 'Account deletion is in progress' : /authorization/)
    expect(attempts).toBe(mode === 'continuous_inventory' ? 4 : 1)
    expect(authorizeExportMock).toHaveBeenCalledTimes(mode === 'continuous_inventory' ? 4 : 1)
  })

  test.each(['answers', 'course_sources', 'download'] as const)('ZIP reauthorizes inventory changes before retrying %s', async kind => {
    mockExportData({ userId: 'owner', quizAttempts: kind === 'answers' ? [{ _id: 'attempt' }] : [],
      courses: kind === 'course_sources' ? [{ _id: 'course' }] : [], documents: kind === 'download' ? [{ _id: 'doc', fileId: 'file', filename: 'own.txt' }] : [] })
    const query = kind === 'answers' ? getAttemptAnswersPageMock : kind === 'course_sources' ? getCourseSourceDocsPageMock : getDocumentDownloadUrlMock
    query.mockRejectedValueOnce(new ConvexError({ code: 'personal_export_inventory_changed' }))
      .mockResolvedValue(kind === 'download' ? { url: null, filename: 'own.txt' } : { page: [{ _id: 'child' }], isDone: true, continueCursor: '' })
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(query).toHaveBeenCalledTimes(2)
    expect(authorizeExportMock).toHaveBeenCalledTimes(2)
    if (kind !== 'download') expect(JSON.parse(strFromU8(entries[kind === 'answers' ? 'attemptAnswers.json' : 'courseSourceDocs.json']!))).toEqual([{ _id: 'child' }])
  })

  test.each([
    new ConvexError(null), new ConvexError('Authorization failed'), new ConvexError({ code: 'permission_denied' }),
    Object.assign(new Error('Untrusted inventory error'), { data: { code: 'personal_export_inventory_changed' } }),
  ])('ZIP does not renew an unrelated or untrusted authorization failure: %s', async error => {
    mockExportData({ userId: 'owner', documents: [] })
    getUserDataPageMock.mockRejectedValueOnce(error)
    await expect(handler(makeEvent('fixture-jwt'))).rejects.toBe(error)
    expect(authorizeExportMock).toHaveBeenCalledTimes(1)
  })

  test('ZIP aborts if renewing an inventory-lapsed authorization fails', async () => {
    mockExportData({ userId: 'owner', documents: [] })
    getUserDataPageMock.mockRejectedValueOnce(new ConvexError({ code: 'personal_export_inventory_changed' }))
    authorizeExportMock.mockReset().mockResolvedValueOnce({ authorizationId: 'initial-authorization', done: true, cursor: null })
      .mockRejectedValueOnce(new Error('Account deletion is in progress'))
    await expect(handler(makeEvent('fixture-jwt'))).rejects.toThrow('Account deletion is in progress')
    expect(authorizeExportMock).toHaveBeenCalledTimes(2)
  })

  test('ZIP and direct pages retain reflection decisions and artifact kinds without private receipt keys', async () => {
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-retained-metadata')
    const decision = { version: 'learn-adaptive.reflection-decision.v1' as const, outcome: 'accepted' as const,
      nextMove: 'Try the next activity', decisionRevision: 2, decidedAt: f.base.createdAt }
    await f.t.run(async ctx => {
      await ctx.db.patch(f.activityId, { reflectionDecision: { ...decision, idempotencyKeyHash: 'private-reflection-receipt-key' } })
      await ctx.db.insert('learningThreadArtifacts', { userId: f.userId, threadId: f.threadId, activityId: f.activityId,
        artifactKind: 'note', revision: 1, title: 'Own note', summary: 'Retained work', status: 'saved', createdAt: f.base.createdAt, updatedAt: f.base.createdAt })
    })
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const authorizationId = await authorizeExport(f.owner)
    for (const collection of ['learningThreadActivities', 'learningThreadArtifacts'] as const) {
      const rows = JSON.parse(strFromU8(entries[`${collection}.json`]!))
      const direct = await f.owner.query(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
      expect(rows).toEqual(direct.page)
      expect(rows).toMatchObject(collection === 'learningThreadActivities' ? [{ reflectionDecision: decision }] : [{ artifactKind: 'note' }])
      expect(JSON.stringify(rows)).not.toContain('private-reflection-receipt-key')
    }
  })

  test.each([false, true])('ZIP retains folder-backed canonical and legacy work with archived=%s, then denies real source loss', async archived => {
    vi.useFakeTimers()
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-retained-archive')
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: f.userId, enabled: true })
    if (archived) await f.owner.mutation(api.learnV2Lifecycle.transitionLearningVoid, { learningVoidId: f.learningVoidId, expectedRevision: 1, status: 'archived', idempotencyKey: 'archive-export' })
    const product = await f.owner.query(api.learnV2Responses.getResponseState, { version: 'learn-v2.public-api.v1',
      target: { assessmentOpportunityId: f.rows.learnAssessmentOpportunities } })
    expect(product).toMatchObject({ work: { body: { bodyAvailability: archived ? 'unavailable' : 'available' } } })
    if (archived) expect(JSON.stringify(product)).not.toContain(STORAGE_CANARIES.answer)
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    for (const revoked of [false, true]) {
      if (revoked) await f.owner.mutation(api.documents.deleteDocument, { id: f.documentId })
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      const attempts = JSON.parse(strFromU8(entries['masteryAttempts.json']!))
      expect(attempts[0]).toMatchObject({ _id: f.attemptId, confidence: 4, bodyAvailability: revoked ? 'unavailable' : 'available' })
      if (revoked) {
        for (const file of ['masteryAttempts.json', 'learnResponseBodies.json']) {
          expect(strFromU8(entries[file]!)).not.toContain(f.answer)
          expect(strFromU8(entries[file]!)).not.toContain(STORAGE_CANARIES.answer)
        }
      }
      else {
        expect(attempts[0]).toHaveProperty('response', f.answer)
        expect(strFromU8(entries['learnResponseBodies.json']!)).toContain(STORAGE_CANARIES.answer)
        expect(JSON.parse(strFromU8(entries['learnResponses.json']!))).toMatchObject([{ bodyAvailability: 'available', currentEligibility: 'eligible', evidenceStatus: 'available' }])
      }
    }
  })

  test.each((['live', 'revoked', 'purged'] as const).flatMap(state => [4, undefined].map(confidence => [state, confidence] as const)))(
    'decoded ZIP retains canonical confidence for %s responses with confidence=%s and no scored attempt', async (state, confidence) => {
      vi.useFakeTimers()
      vi.setSystemTime(1_800_000_000_001)
      vi.stubEnv('LEARN_V2_ENABLED', 'false')
      const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
      const identity = { tokenIdentifier: 'https://owner.example|zip-confidence' }
      const f = await t.run(ctx => seedMeasurementStorage(ctx, identity.tokenIdentifier))
      await t.run(async ctx => {
        await ctx.db.patch(f.rows.learnResponses, { confidence })
        await ctx.db.patch(f.rows.learnAssessmentOpportunities, { phase: 'scoring_pending' })
      })
      if (state !== 'live') await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: identity.tokenIdentifier, sourceIdentityId: f.sourceIdentityId })
      if (state === 'purged') await t.finishAllScheduledFunctions(vi.runAllTimers)
      const retained = await t.run(ctx => ctx.db.get(f.rows.learnResponses))
      expect(retained).toMatchObject({ bodyAvailability: state === 'purged' ? 'purged' : 'available' })
      const owner = t.withIdentity(identity)
      authorizeExportMock.mockImplementation(args => owner.mutation(api.dataExport.authorizePersonalExport, args))
      getExportMetadataMock.mockImplementation(() => owner.query(api.dataExport.getExportMetadata, {}))
      getUserDataPageMock.mockImplementation(args => owner.query(api.dataExport.getUserDataPage, args))
      getAttemptAnswersPageMock.mockImplementation(args => owner.query(api.dataExport.getAttemptAnswersPage, args))
      getCourseSourceDocsPageMock.mockImplementation(args => owner.query(api.dataExport.getCourseSourceDocsPage, args))
      getDocumentDownloadUrlMock.mockResolvedValue(null)
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      const rows = JSON.parse(strFromU8(entries['learnResponses.json']!)) as Array<Record<string, unknown>>
      expect(rows).toHaveLength(1)
      const row = rows[0]!
      expect(row).toMatchObject({ _id: f.rows.learnResponses, acceptedAt: f.base.createdAt,
        assistance: f.assistanceSnapshot, validity: f.validitySnapshot,
        bodyAvailability: state === 'live' ? 'available' : state === 'purged' ? 'purged' : 'unavailable',
        currentEligibility: state === 'live' ? 'eligible' : 'excluded' })
      if (confidence === undefined) expect(row).not.toHaveProperty('confidence')
      else expect(row).toHaveProperty('confidence', retained?.confidence)
      expect(JSON.parse(strFromU8(entries['masteryAttempts.json']!))).toEqual([])
      const authorizationId = await authorizeExport(owner)
      const direct = await owner.query(api.dataExport.getUserDataPage, { authorizationId, collection: 'learnResponses', paginationOpts: { cursor: null, numItems: 8 } })
      expect(rows).toEqual(direct.page)
      if (state === 'live') expect(strFromU8(entries['learnResponseBodies.json']!)).toContain(STORAGE_CANARIES.answer)
      else for (const [name, bytes] of Object.entries(entries)) if (name.endsWith('.json')) expect(strFromU8(bytes)).not.toContain(STORAGE_CANARIES.answer)
      if (state === 'purged') expect(await t.run(ctx => ctx.db.get(f.rows.learnResponseBodies))).toBeNull()
    },
  )

  test.each(['normal', 'reduced', 'dense'] as const)('decoded complete ZIP bounds every page and preserves row order with %s budget', async mode => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_001)
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const f = await privacyHistoryFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-read-budget', mode === 'dense' ? 16 : 7, mode === 'dense' ? 1 : 8)
    if (mode === 'dense') await addDistinctActivitySources(f, 64)
    const exhausted = mode === 'reduced'
    const create = privacyReads.createResponsePrivacyReadContext
    if (exhausted) vi.spyOn(privacyReads, 'createResponsePrivacyReadContext').mockImplementation((ctx, owner) => create(ctx, owner, 56))
    const calls: Array<{ collection: string, ranges: number }> = []
    try {
      authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
      getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
      getUserDataPageMock.mockImplementation(args => f.owner.run(async ctx => {
        const traced = tracePrivacyReads(ctx)
        const result = await invokePrivacyQuery(publicExportPage, traced.ctx, args)
        expect(traced.stats.calls).toBeLessThanOrEqual(privacyReads.RESPONSE_PRIVACY_READ_BUDGET)
        calls.push({ collection: args.collection, ranges: traced.stats.calls })
        return result
      }))
      getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
      getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
      getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
      getDocumentDownloadUrlMock.mockResolvedValue(null)
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      for (const [collection, ids] of [['masteryAttempts', f.attempts], ['learningThreadActivities', f.activities]] as const) {
        const rows = JSON.parse(strFromU8(entries[`${collection}.json`]!)) as Array<Record<string, unknown>>
        expect(rows.map(row => row._id)).toEqual(ids)
        expect(new Set(rows.map(row => row._id)).size).toBe(ids.length)
        if (mode !== 'normal') {
          expect(JSON.stringify(rows)).not.toContain(f.answer)
          for (const row of rows) expect(row).toMatchObject({ bodyAvailability: 'unavailable' })
        } else expect(JSON.stringify(rows)).toContain(f.answer)
      }
      for (const collection of ['learnResponses', 'learnResponseBodies'] as const) {
        const expected = await f.t.run(ctx => ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', f.userId)).take(8))
        const rows = JSON.parse(strFromU8(entries[`${collection}.json`]!)) as Array<Record<string, unknown>>
        expect(rows.map(row => row._id)).toEqual(expected.map(row => row._id))
        if (mode === 'reduced') expect(rows[0]).toMatchObject({ bodyAvailability: 'unavailable' })
        else expect(rows[0]).toMatchObject({ bodyAvailability: 'available' })
      }
      expect(new Set(calls.map(row => row.collection))).toEqual(new Set(PERSONAL_EXPORT_COLLECTIONS
        .filter(collection => collection !== 'learnResponseCommandReceipts'
          && !Object.hasOwn(PILOT_EXPORT_FLAGS, collection)
          && !Object.hasOwn(PROGRESSION_EXPORT_FLAGS, collection)
          && !Object.hasOwn(TEACHING_BRIEF_EXPORT_FLAGS, collection)
          && !Object.hasOwn(PHASE_E_EXPORT_FLAGS, collection)
          && !Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection)
          && !Object.hasOwn(PHASE_G_FOLDERLESS_EXPORT_FLAGS, collection)
          && !Object.hasOwn(M2_DAILY_LOOP_EXPORT_FLAGS, collection)
          && !Object.hasOwn(M4_MULTIMODAL_EXPORT_FLAGS, collection)
          && !Object.hasOwn(M4_PHASE_F_EXPORT_FLAGS, collection)
          && !Object.hasOwn(M5_CAPSTONE_EXPORT_FLAGS, collection)
          && !Object.hasOwn(M5_CREATOR_TRACK_EXPORT_FLAGS, collection))))
      expect(getResponseReceiptPageMock).toHaveBeenCalled()
    }
    finally { vi.restoreAllMocks() }
  }, 90_000)

  test.each(LEGACY_ACTIVITY_CASES)('decoded ZIP withholds legacy %s aliases through %s', async (kind, scenario) => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_001)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const f = await legacyActivityResponseFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-legacy-activity', kind)
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    await exerciseActivityResponseLimit(f, scenario, async disclosed => {
      vi.stubEnv('LEARN_V2_ENABLED', 'false')
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      const attempts = JSON.parse(strFromU8(entries['masteryAttempts.json']!)) as Array<Record<string, unknown>>
      const attempt = attempts.find(row => row._id === f.legacyAttemptId)
      expect(attempt).toMatchObject({ kind, serverScorePercent: 80, confidence: 4, attemptedAt: expect.any(Number),
        bodyAvailability: disclosed ? 'available' : 'unavailable' })
      if (disclosed) expect(attempt).toHaveProperty('response', f.answer)
      else {
        expect(attempt).not.toHaveProperty('response')
        for (const [name, bytes] of Object.entries(entries)) if (name.endsWith('.json')) expect(strFromU8(bytes)).not.toContain(f.answer)
      }
    })
  })

  test.each(ACTIVITY_RESPONSE_CASES)('decoded ZIP keeps %s activity bounds local through %s', async (kind, scenario) => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_001)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const f = await activityResponseFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-activity-limit', kind)
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    await exerciseActivityResponseLimit(f, scenario, async disclosed => {
      vi.stubEnv('LEARN_V2_ENABLED', 'false')
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      const activities = JSON.parse(strFromU8(entries['learningThreadActivities.json']!)) as Array<Record<string, unknown>>
      const activity = activities.find(row => row._id === f.activityId)
      expect(activity).toMatchObject({ threadId: f.threadId, status: 'submitted', updatedAt: expect.any(Number) })
      if (disclosed) expect(activity).toMatchObject({ submittedResponse: f.answer, diagnosticResponse: f.answer })
      else {
        expect(activity).toMatchObject({ bodyAvailability: 'unavailable' })
        expect(activity).not.toHaveProperty('submittedResponse')
        expect(activity).not.toHaveProperty('diagnosticResponse')
        for (const [name, bytes] of Object.entries(entries)) if (name.endsWith('.json')) expect(strFromU8(bytes)).not.toContain(f.answer)
      }
      if (f.submissionId) {
        const bodies = JSON.parse(strFromU8(entries['learnResponseBodies.json']!)) as Array<Record<string, unknown>>
        const body = bodies.find(row => row.submissionId === f.submissionId)
        expect(body).toMatchObject({ bodyAvailability: disclosed ? 'available' : 'unavailable' })
        if (disclosed) expect(body).toMatchObject({ payload: { text: f.answer } })
        else expect(body).not.toHaveProperty('payload')
        const responses = JSON.parse(strFromU8(entries['learnResponses.json']!)) as Array<Record<string, unknown>>
        expect(responses.find(row => row._id === f.submissionId)).toMatchObject({ acceptedAt: expect.any(Number), assistance: expect.any(Object) })
      }
    })
  })

  test.each(BACKING_SOURCE_KINDS.flatMap((kind, index) => BACKING_SOURCE_CASES.map(([change, ...allowed]) => [kind, change, allowed[index]!] as const)))(
    'decoded ZIP uses %s backing authority after %s with disclosure=%s', async (kind, change, allowed) => {
      vi.useFakeTimers()
      vi.setSystemTime(1_800_000_000_001)
      vi.stubEnv('LEARN_V2_ENABLED', 'true')
      const f = await backingResponseFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-backing-response', kind)
      authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
      getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
      getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
      getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
      getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
      getDocumentDownloadUrlMock.mockResolvedValue(null)
      vi.stubEnv('LEARN_V2_ENABLED', 'false')
      const assertDisclosure = async (disclosed: boolean, purged = false) => {
        const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
        const activities = JSON.parse(strFromU8(entries['learningThreadActivities.json']!)) as Array<Record<string, unknown>>
        const activity = activities.find(row => row._id === f.activityId)
        expect(activity).toMatchObject({ threadId: f.threadId, updatedAt: expect.any(Number), status: purged && kind === 'snapshot' ? 'blocked' : 'submitted' })
        if (disclosed) expect(activity).toMatchObject({ submittedResponse: f.answer, diagnosticResponse: f.answer })
        else {
          expect(activity).toMatchObject({ bodyAvailability: 'unavailable' })
          expect(activity).not.toHaveProperty('submittedResponse')
          expect(activity).not.toHaveProperty('diagnosticResponse')
          for (const [name, bytes] of Object.entries(entries)) if (name.endsWith('.json')) expect(strFromU8(bytes)).not.toContain(f.answer)
        }
        if (f.submissionId) {
          const bodies = JSON.parse(strFromU8(entries['learnResponseBodies.json']!)) as Array<Record<string, unknown>>
          const body = bodies.find(row => row.submissionId === f.submissionId)
          if (disclosed) expect(body).toMatchObject({ bodyAvailability: 'available', payload: { kind: 'text', text: f.answer } })
          else if (body) { expect(body).toMatchObject({ bodyAvailability: 'unavailable' }); expect(body).not.toHaveProperty('payload') }
          const responses = JSON.parse(strFromU8(entries['learnResponses.json']!)) as Array<Record<string, unknown>>
          expect(responses.find(row => row._id === f.submissionId)).toMatchObject({ acceptedAt: expect.any(Number), assistance: expect.any(Object) })
        }
      }
      await assertDisclosure(true)
      await replaceBackingDocument(f, change)
      await assertDisclosure(allowed)
      if (!allowed) {
        await purgeBackingResponse(f)
        await f.t.finishAllScheduledFunctions(vi.runAllTimers)
        await assertDisclosure(false, true)
        expect((await f.t.run(ctx => ctx.db.get(f.activityId)))?.submittedResponse).toBeUndefined()
        if (f.submissionId) expect(await f.t.run(ctx => ctx.db.get(f.submissionId!))).toMatchObject({ bodyAvailability: 'purged' })
      }
    },
  )

  test.each([[false, 'document_deleted'], [true, 'document_deleted'], [false, 'folder_deleted'], [true, 'body_purged']] as const)(
    'decoded ZIP withholds standalone aliases with canonical=%s after %s, before and after cleanup', async (canonical, revocation) => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_000)
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
    const f = await standaloneResponseFixture(t, 'https://owner.example|zip-standalone-privacy', revocation === 'folder_deleted' ? 'folder' : 'document', canonical)
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const live = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(JSON.parse(strFromU8(live['learningThreadActivities.json']!))).toMatchObject([{ submittedResponse: f.answer, diagnosticResponse: f.answer }])
    if (revocation === 'document_deleted') await f.owner.mutation(api.documents.deleteDocument, { id: f.documentId })
    if (revocation === 'folder_deleted') await f.owner.mutation(api.folders.deleteFolder, { id: f.folderId })
    if (revocation === 'body_purged') await t.mutation(internal.learnV2Retention.purgeResponseCopies, { userId: f.userId, submissionId: f.submissionId! })
    expect((await t.run(ctx => ctx.db.get(f.activityId)))?.submittedResponse).toBe(f.answer)
    for (const cleanup of [false, true]) {
      if (cleanup) await t.finishAllScheduledFunctions(vi.runAllTimers)
      const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
      const rows = JSON.parse(strFromU8(entries['learningThreadActivities.json']!))
      expect(rows).toMatchObject([{ _id: f.activityId, status: 'submitted', bodyAvailability: 'unavailable' }])
      expect(rows[0]).not.toHaveProperty('submittedResponse')
      expect(rows[0]).not.toHaveProperty('diagnosticResponse')
      for (const [name, bytes] of Object.entries(entries)) if (name.endsWith('.json')) expect(strFromU8(bytes)).not.toContain(f.answer)
    }
  })

  test('returns 401 when no Convex token is present on the event', async () => {
    const err = await handler(makeEvent(undefined)).catch((e: any) => e)
    expect(err.statusCode).toBe(401)
  })

  test('ZIP and Convex share the classified collection inventory and preserve permitted work and withhold copies without source authority', async () => {
    expect(EXPORT_COLLECTIONS).toBe(PERSONAL_EXPORT_COLLECTIONS)
    expect(EXPORT_COLLECTIONS).toHaveLength(185)
    expect(EXPORT_COLLECTIONS).toEqual(expect.arrayContaining(['learnMeasurementTodayLedgers', 'learnMeasurementTodayAuthorities', 'learnMeasurementTodayWindowEvents']))
    expect(EXPORT_COLLECTIONS).not.toContain('learnMeasurementTodayAvailability')
    expect(PERSONAL_EXPORT_CONTENT_COLLECTIONS).toHaveLength(39)
    expect(new Set(PERSONAL_EXPORT_CONTENT_CASES.map(([collection]) => collection))).toEqual(new Set(PERSONAL_EXPORT_CONTENT_COLLECTIONS))
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
    const fixture = await measurementExportFixture(t, 'https://owner.example|zip-content-inventory')
    const contents = []
    for (const entry of PERSONAL_EXPORT_CONTENT_CASES) contents.push(await seedExportContent(fixture, entry))
    const foreign = await t.run(ctx => ctx.db.insert('messages', { userId: 'https://foreign.example|zip-content-inventory',
      conversationId: '0conversations' as never, role: 'user', content: 'foreign-export-content-canary' }))
    const owner = fixture.owner
    authorizeExportMock.mockImplementation(args => owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => owner.query(api.dataExport.getUserDataPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    for (const content of contents) {
      const rows = JSON.parse(strFromU8(entries[`${content.collection}.json`]!)) as Array<Record<string, unknown>>
      const row = rows.find(row => row._id === content.id)
      if (row?.evidenceStatus === 'evidence_unavailable' && !['answers', 'learnerAnswerSnapshot'].includes(content.field)) expect(JSON.stringify(row)).not.toContain(content.canary)
      else expect(JSON.stringify(row?.[content.field])).toContain(content.canary)
    }
    expect(strFromU8(entries['messages.json']!)).not.toContain(foreign)
    expect(strFromU8(entries['messages.json']!)).not.toContain('foreign-export-content-canary')
    const exposure = await t.run(ctx => ctx.db.query('learnAssessmentExposures')
      .withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', fixture.tokenIdentifier).eq('assessmentOpportunityId', fixture.assessmentOpportunityId)).take(8))
    expect(exposure).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: 'imported', status: 'unknown' })]))
    vi.unstubAllEnvs()
  })

  test('ZIP re-reads the same authorized receipt page at the expiry boundary', async () => {
    vi.useFakeTimers()
    const expiresAt = 1_800_000_000_001
    vi.setSystemTime(expiresAt - 1)
    const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
    const userId = 'https://auth.example.com|zip-receipt-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId })
    const [due, live] = await t.run(ctx => Promise.all([expiresAt, expiresAt + 1].map(expiry => ctx.db.insert('learnResponseCommandReceipts', {
      userId, expiresAt: expiry, createdAt: expiry - 90 * 86_400_000, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION, idempotencyKeyHash: `key-${expiry}`, requestDigest: `request-${expiry}`,
      result: { kind: 'rejected', reasonCode: 'stale_revision' },
    }))))
    const authorizationId = await authorizeExport(owner)
    const args = { authorizationId, paginationOpts: { cursor: null, numItems: 8 } }
    expect((await owner.mutation(api.dataExport.getResponseReceiptPage, args)).page.map(row => row._id)).toEqual([due, live])

    vi.setSystemTime(expiresAt)
    mockExportData({ userId, user: null })
    authorizeExportMock.mockResolvedValue({ authorizationId, done: true, cursor: null })
    getResponseReceiptPageMock.mockImplementation(args => owner.mutation(api.dataExport.getResponseReceiptPage, args))
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(getResponseReceiptPageMock).toHaveBeenCalledWith(args)
    expect(JSON.parse(strFromU8(entries['learnResponseCommandReceipts.json']!))).toMatchObject([{ _id: live }])
    expect(await t.run(ctx => ctx.db.get(due!))).not.toBeNull()
  })

  test('pages the real owned Phase C records through ZIP with the same safe projections', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const identity = { tokenIdentifier: 'https://auth.example.com|zip-owner' }
    const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
    const f = await t.run(ctx => seedCompleteMeasurementStorage(ctx, identity.tokenIdentifier))
    const other = await t.run(ctx => seedCompleteMeasurementStorage(ctx, 'https://other.example.com|zip-owner'))
    await t.run(async ctx => {
      await ctx.db.insert('users', { tokenIdentifier: identity.tokenIdentifier, name: 'Pilot owner', hasPilotProofs: true, hasPilotStimulusHistory: true })
      await ctx.db.patch(f.rows.learnArtifactLineages, { nextId: f.rows.learnArtifactLineages, invalidatedAt: 0 })
      await ctx.db.patch(f.rows.learnArtifactValidations, { invalidatedAt: 0 })
      await ctx.db.patch(f.rows.learnArtifactSourceLinks, { invalidatedAt: 0 })
      const legacy = await ctx.db.get(f.rows.learnResponses)
      if (!legacy || !('baselineEpoch' in legacy)) throw new Error('Missing fixture response')
      const { _id: _id, _creationTime: _creationTime, baselineEpoch: _epoch, flow: _flow, ...fields } = legacy
      const context = deriveLearnAssessmentResponseContext({ contextPins: { ...f.scope.contextPins, contentInputDigest: 'a'.repeat(64) },
        assignment: { status: 'admitted', assignmentId: f.rows.learnMeasurementAssignments, epoch: 'fixture-epoch', flow: 'v2_today' } })
      await ctx.db.replace(f.rows.learnResponses, { ...fields, ...context })
      const { assessmentOpportunityId: _opportunity, assessmentPins: _pins, scoringBinding: _binding, deliveryGrantId: _grant, ...formativeFields } = fields
      const payload = { kind: 'text' as const, text: 'retained formative answer' }
      const payloadDigest = await privacyDigest(payload)
      const formativeId = await ctx.db.insert('learnResponses', { ...formativeFields, responseSlotId: f.rows.learnResponseSlots, payloadDigest,
        currentEligibility: 'excluded', validitySnapshot: { ...formativeFields.validitySnapshot, status: 'excluded', measurementEligible: false, masteryEligible: false, exclusionReasons: ['formative'] } })
      await ctx.db.insert('learnResponseBodies', { ...f.base, learningVoidId: f.learningVoidId, submissionId: formativeId,
        payload, payloadDigest, payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength })
      const evidence = (await ctx.db.get(f.rows.learnResponseEvidenceLinks))!
      const { _id: _linkId, _creationTime: _linkTime, ...linkFields } = evidence
      await ctx.db.insert('learnResponseEvidenceLinks', { ...linkFields, submissionId: formativeId })
      await ctx.db.patch(f.rows.learnResponseSlots, { status: 'accepted', submissionId: formativeId })
      await ctx.db.insert('masteryAttempts', { userId: identity.tokenIdentifier, objectiveId: f.scope.objectiveId, attemptedAt: 123,
        idempotencyKey: 'legacy-export-answer', activityContractVersion: 'learn-v2.mastery-attempt.v1', response: 'retained legacy answer', confidence: 4, usedHint: true, usedReveal: false,
        serverScorePercent: 80, result: 'passed', sourceSnapshotIdsJson: JSON.stringify([f.sourceSnapshotId]),
        rubricSnapshot: STORAGE_CANARIES.rubric, feedbackProjectionJson: STORAGE_CANARIES.key, contentRevisionPinsJson: STORAGE_CANARIES.locator })
      await ctx.db.patch(f.rows.learnResponseSlots, { confidenceRequested: false })
      await ctx.db.patch(f.rows.learnAssessmentOpportunities, { deliveryPins: { version: LEARN_V2_RESPONSE_DELIVERY_PINS_VERSION, confidenceRequested: true } })
      const target = { responseSlotId: f.rows.learnResponseSlots }
      await ctx.db.insert('learnResponseCommandReceipts', { ...f.base, learningVoidId: f.learningVoidId,
        idempotencyKeyHash: 'terminalization-hash', requestDigest: 'terminalization-digest', commandVersion: LEARN_V2_RESPONSE_TERMINALIZATION_VERSION, target,
        result: { kind: 'terminalized', target, revision: 2, reasonCode: 'cancelled', terminalizedAt: f.base.createdAt } })
    })
    const asUser = t.withIdentity(identity)
    authorizeExportMock.mockImplementation(args => asUser.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => asUser.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => asUser.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => asUser.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => asUser.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => asUser.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const authorizationId = await authorizeExport(asUser)
    for (const entry of LEARN_MEASUREMENT_STORAGE_MANIFEST) {
      const rows = JSON.parse(strFromU8(entries[`${entry.table}.json`]!))
      if (entry.export === 'withheld') expect(rows).toEqual([])
      else expect(rows.map((row: { _id: string }) => row._id)).toContain(f.rows[entry.table])
      const serialized = JSON.stringify(rows)
      for (const key of [...Object.values(f.reportKeys), ...Object.values(other.reportKeys)]) expect(serialized).not.toContain(key)
      expect(serialized).not.toContain(other.rows[entry.table])
      if (entry.table === 'learnSeparationProofs') {
        expect(rows).toEqual([{ _id: f.rows.learnSeparationProofs, _creationTime: expect.any(Number),
          createdAt: f.base.createdAt, decision: 'pass', coverage: 'complete' }])
      }
      if (entry.table === 'learnPilotStimulusExposures') expect(rows).toEqual([{ _id: f.rows.learnPilotStimulusExposures,
        _creationTime: expect.any(Number), stimulusHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) }])
      if (entry.table.startsWith('learnArtifact')) {
        const collection = entry.table as keyof typeof LINEAGE_EXPORT_FIELDS
        const allowed = ['_id', '_creationTime', 'createdAt', ...LINEAGE_EXPORT_FIELDS[collection]]
        const stored = await t.run(ctx => ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).take(8))
        expect(rows).toEqual(stored.map(row => Object.fromEntries(allowed.flatMap(name => {
          const value = (row as unknown as Record<string, unknown>)[name]
          return value === undefined ? [] : [[name, value]]
        }))))
        const direct = await asUser.query(api.dataExport.getUserDataPage, { authorizationId, collection, paginationOpts: { cursor: null, numItems: 8 } })
        expect(rows).toEqual(direct.page)
        for (const field of ['artifact', 'payloadDigest', 'manifestDigest', 'lineageId', 'originLineageId', 'caseId', 'validationId', 'dependency', 'authorityVersion', 'nextId']) {
          expect(rows.every((row: Record<string, unknown>) => !Object.hasOwn(row, field))).toBe(true)
        }
      }
      for (const [name, canary] of Object.entries(STORAGE_CANARIES)) {
        if (name === 'answer' && entry.export === 'owner_response') expect(serialized).toContain(canary)
        else expect(serialized).not.toContain(canary)
      }
      for (const canary of Object.values(POST_SEAL_CANARIES)) expect(serialized).not.toContain(canary)
    }
    const answers = strFromU8(entries['learnResponseBodies.json']!)
    expect(answers).toContain(STORAGE_CANARIES.answer)
    expect(answers).toContain('retained formative answer')
    expect(strFromU8(entries['masteryAttempts.json']!)).toContain('retained legacy answer')
    expect(JSON.parse(strFromU8(entries['masteryAttempts.json']!))).toEqual(expect.arrayContaining([
      expect.objectContaining({ response: 'retained legacy answer', activityContractVersion: 'learn-v2.mastery-attempt.v1' }),
    ]))
    for (const collection of ['learnMeasurementReportRuns', 'learnMeasurementReportCells', 'learnMeasurementReportRows']) {
      expect(JSON.parse(strFromU8(entries[`${collection}.json`]!))).toEqual([])
    }
    const responseRows = JSON.parse(strFromU8(entries['learnResponses.json']!)) as Array<Record<string, unknown>>
    expect(responseRows.find(row => row._id === f.rows.learnResponses)).toMatchObject({ flow: 'today',
      measurementContext: { status: 'admitted', assignmentId: f.rows.learnMeasurementAssignments, baselineEpoch: 'fixture-epoch' } })
    expect(responseRows.find(row => row.responseSlotId === f.rows.learnResponseSlots)).toMatchObject({ currentEligibility: 'excluded', validity: { measurementEligible: false, exclusionReasons: ['formative'] } })
    const slotRows = JSON.parse(strFromU8(entries['learnResponseSlots.json']!)) as Array<Record<string, unknown>>
    expect(slotRows.find(row => row._id === f.rows.learnResponseSlots)).toMatchObject({ confidenceRequested: false })
    expect(JSON.parse(strFromU8(entries['learnAssessmentOpportunities.json']!))).toMatchObject([{ deliveryPins: { confidenceRequested: true } }])
    const terminalized = JSON.parse(strFromU8(entries['learnResponseCommandReceipts.json']!)).find((row: { commandVersion: string }) => row.commandVersion === LEARN_V2_RESPONSE_TERMINALIZATION_VERSION)
    expect(terminalized.result).toEqual({ kind: 'terminalized', target: { responseSlotId: f.rows.learnResponseSlots }, revision: 2, reasonCode: 'cancelled', terminalizedAt: f.base.createdAt })
    expect(terminalized).not.toHaveProperty('expiresAt')
    expect(terminalized).not.toHaveProperty('idempotencyKeyHash')
    expect(terminalized).not.toHaveProperty('requestDigest')
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))
    expect(manifest.measurementStorage.version).toBe('learn-v2.measurement-storage.v1')
    expect(manifest.measurementStorage.omitted).toContain('unseen_prompts')
    expect(manifest.measurementStorage.omitted).toContain('private_rubrics')
    expect(getUserDataPageMock.mock.calls.every(([args]) => args.paginationOpts.numItems === 8)).toBe(true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('keeps ZIP bytes stable when another learner changes report inventory, including after rollback', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_000)
    const userId = 'https://auth.example.com|zip-report-learner'
    const t = convexTest(schema, import.meta.glob('../../../convex/**/*.ts'))
    const a = await t.run(ctx => seedMeasurementStorage(ctx, userId))
    const b = await t.run(ctx => seedMeasurementStorage(ctx, 'https://auth.example.com|zip-other-learner'))
    const learner = t.withIdentity({ tokenIdentifier: userId })
    mockExportData({ userId, user: null })
    authorizeExportMock.mockImplementation(args => learner.mutation(api.dataExport.authorizePersonalExport, args))
    getUserDataPageMock.mockImplementation(args => learner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => learner.mutation(api.dataExport.getResponseReceiptPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)
    const zip = () => handler(makeEvent('fixture-jwt'))
    capabilities.reports = true
    const before = await zip()
    capabilities.reports = false
    const beforeOff = await zip()

    capabilities.reports = true
    await t.run(async ctx => {
      const reportRunId = a.rows.learnMeasurementReportRuns
      const { _id, _creationTime, ...otherSource } = (await ctx.db.get(b.rows.learnMeasurementReportRows))!
      await ctx.db.patch(a.rows.learnMeasurementReportRows, { sequence: 2 })
      await ctx.db.insert('learnMeasurementReportRows', { ...otherSource, reportRunId })
      await ctx.db.patch(reportRunId, { rowCount: 2 })
      await ctx.db.patch(a.rows.learnMeasurementSourceWatermarks, { updatedAt: Date.now() + 1 })
    })
    const after = await zip()
    capabilities.reports = false
    const rolledBack = await zip()
    expect(Buffer.compare(rolledBack, beforeOff)).toBe(0)
    expect(Buffer.compare(after, before)).toBe(0)
    expect(Buffer.compare(rolledBack, after)).toBe(0)
  })

  test('returns a streaming zip with expected entries for an authenticated user', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      folders: [{ _id: 'f1', name: 'Notes', userId: 'tok|user1' }],
      documents: [
        { _id: 'd1', filename: 'one.pdf', userId: 'tok|user1', fileId: 's1', folderId: 'f1', status: 'success', fileSize: 10 },
      ],
      conversations: [{ _id: 'c1', title: 'chat', userId: 'tok|user1', folderId: 'f1' }],
      messages: [{ _id: 'm1', role: 'user', content: 'hi', userId: 'tok|user1', conversationId: 'c1' }],
      quizAnswerAssessments: [{ _id: 'qa1', userId: 'tok|user1', status: 'available', label: 'fully_correct' }],
      learnFolderSourceManifests: [{ _id: 'fm1', status: 'frozen', userId: 'tok|user1' }],
      learnFolderSourceManifestFolders: [{ _id: 'ff1', manifestId: 'fm1', userId: 'tok|user1' }],
      learnFolderSourceManifestEntries: [{ _id: 'fe1', manifestId: 'fm1', userId: 'tok|user1' }],
    })
    getDocumentDownloadUrlMock.mockResolvedValue({
      url: 'https://storage.example.com/d1.pdf',
      filename: 'one.pdf',
    })

    fetchMock.mockResolvedValue({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('%PDF-1.4 fake pdf bytes'))
          controller.close()
        },
      }),
    })

    const zipBytes = await handler(makeEvent('fake-jwt'))

    expect(recordedHeaders['content-type']).toBe('application/zip')
    expect(recordedHeaders['content-disposition']).toMatch(/attachment; filename="budds-export-\d{4}-\d{2}-\d{2}\.zip"/)
    expect(zipBytes).toBeInstanceOf(Uint8Array)
    expect(zipBytes.byteLength).toBeGreaterThan(100)

    const entries = unzipSync(zipBytes)
    expect(Object.keys(entries).sort()).toEqual(
      [
        ...ADAPTIVE_LEARN_EXPORT_COLLECTIONS.map(table => `${table}.json`),
        ...LEARN_MEASUREMENT_COLLECTIONS.filter(table => table !== 'learnSeparationProofs' && table !== 'learnPilotStimulusExposures').map(table => `${table}.json`),
        'calendarReconciliationProposals.json', 'calendarWebhookReceipts.json', 'calendarWatchChannels.json', 'learnMasteryScoringRateEvents.json',
        'attemptAnswers.json',
        'audioOverviewAlignmentSegments.json',
        'audioOverviewAlignments.json',
        'audioOverviewAudioArtifacts.json',
        'audioOverviewClaimLedgers.json',
        'audioOverviewClaimSources.json',
        'audioOverviewClaims.json',
        'audioOverviewEpisodes.json',
        'audioOverviewInterjectionSources.json',
        'audioOverviewInterjectionUtterances.json',
        'audioOverviewInterjections.json',
        'audioOverviewInterjectionsV2.json',
        'audioOverviewJobs.json',
        'audioOverviewJobTurns.json',
        'audioOverviewLearningObjectives.json',
        'audioOverviewOutlineSources.json',
        'audioOverviewOutlines.json',
        'audioOverviewSceneQualityGates.json',
        'audioOverviewScenes.json',
        'audioOverviewSourceManifestEntries.json',
        'audioOverviewSourceManifests.json',
        'audioOverviewUtteranceClaims.json',
        'audioOverviewUtteranceSources.json',
        'audioOverviewUtterances.json',
        'audioOverviews.json',
        'calendarConnections.json',
        'calendarEvents.json',
        'calendarProjections.json',
        'conversations.json',
        'courses.json',
        'courseSourceDocs.json',
        'courseSections.json',
        'documents.json',
        'documents/d1.pdf',
        'flashcardRoomCards.json',
        'flashcardRoomVersions.json',
        'flashcardRooms.json',
        'flashcardSets.json',
        'flashcardVersionCards.json',
        'flashcards.json',
        'folders.json',
        'learnBlueprintRevisions.json',
        'learnBlueprints.json',
        'learnClaimSupports.json',
        'learnFolderSourceManifestEntries.json',
        'learnFolderSourceManifestFolders.json',
        'learnFolderSourceManifests.json',
        'learnJobs.json',
        'learnLifecycleReceipts.json',
        'learnMilestones.json',
        'learnObjectivePrerequisites.json',
        'learnObjectiveSources.json',
        'learnObjectives.json',
        'learnPlanAuditEvents.json',
        'learnPlanCommandReceipts.json',
        'learnProfile.json',
        'learnSourceCommandReceipts.json',
        'learnSourceExcerpts.json',
        'learnSourceFetchLeases.json',
        'learnSourceFetchRateEvents.json',
        'learnSourceIdentities.json',
        'learnSourceSnapshots.json',
        'learningVoids.json',
        'manifest.json',
        'masteryAttempts.json',
        'masteryRecords.json',
        'messages.json',
        'quizAnswerAssessments.json',
        'quizAttempts.json',
        'quizQuestions.json',
        'quizzes.json',
        'reminderPolicies.json',
        'reviewItems.json',
        'reviewSessions.json',
        'searchQuotaBuckets.json',
        'searchReservations.json',
        'sessionContent.json',
        'sessionContentBlocks.json',
        'sessionContentClaims.json',
        'studyPlanRevisions.json',
        'studyPlans.json',
        'studySessionRetrievalObjectives.json',
        'studySessions.json',
        'tasks.json',
      ].sort(),
    )

    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))
    expect(manifest.schemaVersion).toBe(11)
    expect(manifest.userId).toBe('tok|user1')
    expect(manifest.counts.documents).toBe(1)
    expect(manifest.counts.learnFolderSourceManifests).toBe(1)
    expect(manifest.counts.learnFolderSourceManifestFolders).toBe(1)
    expect(manifest.counts.learnFolderSourceManifestEntries).toBe(1)
    expect(manifest.counts.quizAnswerAssessments).toBe(1)
    expect(manifest.unresolvedDocuments).toEqual([])
    expect(manifest.nonFileBackedDocuments).toEqual([])

    const pdf = strFromU8(entries['documents/d1.pdf']!)
    expect(pdf).toContain('%PDF-1.4')
    expect(JSON.parse(strFromU8(entries['quizAnswerAssessments.json']!))).toEqual([
      { _id: 'qa1', userId: 'tok|user1', status: 'available', label: 'fully_correct' },
    ])
  })

  test('follows Convex cursors and streams message and folder-manifest pages into their JSON entries', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      documents: [],
    })
    getUserDataPageMock.mockImplementation(({
      collection,
      paginationOpts,
    }: {
      collection: string
      paginationOpts: { cursor: string | null }
    }) => {
      if (collection !== 'messages' && collection !== 'learnFolderSourceManifestEntries') {
        return { page: [], isDone: true, continueCursor: '' }
      }
      if (paginationOpts.cursor === null) {
        return {
          page: collection === 'messages'
            ? [{ _id: 'm1', userId: 'tok|user1', content: 'first' }]
            : [{ _id: 'fe1', userId: 'tok|user1', manifestId: 'fm1', order: 0 }],
          isDone: false,
          continueCursor: `${collection}-page-2`,
        }
      }
      return {
        page: collection === 'messages'
          ? [{ _id: 'm2', userId: 'tok|user1', content: 'second' }]
          : [{ _id: 'fe2', userId: 'tok|user1', manifestId: 'fm1', order: 1 }],
        isDone: true,
        continueCursor: '',
      }
    })

    const zipBytes = await handler(makeEvent('fake-jwt'))
    const entries = unzipSync(zipBytes)
    const messages = JSON.parse(strFromU8(entries['messages.json']!))
    const manifestEntries = JSON.parse(strFromU8(entries['learnFolderSourceManifestEntries.json']!))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))

    expect(messages.map((message: { _id: string }) => message._id)).toEqual(['m1', 'm2'])
    expect(manifestEntries.map((entry: { _id: string }) => entry._id)).toEqual(['fe1', 'fe2'])
    expect(manifest.counts.messages).toBe(2)
    expect(manifest.counts.learnFolderSourceManifestEntries).toBe(2)
    expect(getUserDataPageMock.mock.calls.filter(([args]) => args.collection === 'messages')).toHaveLength(2)
    expect(getUserDataPageMock.mock.calls.filter(([args]) => args.collection === 'learnFolderSourceManifestEntries')).toHaveLength(2)
  })

  test('records unresolved documents when the blob URL is missing', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      folders: [],
      documents: [
        { _id: 'd1', filename: 'gone.pdf', userId: 'tok|user1', fileId: 's1', folderId: 'f1', status: 'success', fileSize: 10 },
      ],
      conversations: [],
      messages: [],
    })
    getDocumentDownloadUrlMock.mockResolvedValue({ url: null, filename: 'gone.pdf' })

    const zipBytes = await handler(makeEvent('fake-jwt'))
    const entries = unzipSync(zipBytes)
    expect(entries['documents/d1.pdf']).toBeUndefined()

    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))
    expect(manifest.unresolvedDocuments).toEqual(['d1'])
    expect(manifest.nonFileBackedDocuments).toEqual([])
  })

  test('uses safe original extensions and falls back to .bin', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      documents: [
        { _id: 'd1', filename: 'notes.DOCX', userId: 'tok|user1', fileId: 's1', status: 'success' },
        { _id: 'd2', filename: 'no-extension', userId: 'tok|user1', fileId: 's2', status: 'success' },
      ],
    })
    getDocumentDownloadUrlMock
      .mockResolvedValueOnce({ url: 'https://storage.example.com/d1', filename: 'notes.DOCX' })
      .mockResolvedValueOnce({ url: 'https://storage.example.com/d2', filename: '../unsafe/name.' })
    fetchMock.mockImplementation(() => Promise.resolve({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('document bytes'))
          controller.close()
        },
      }),
    }))

    const zipBytes = await handler(makeEvent('fake-jwt'))
    const entries = unzipSync(zipBytes)

    expect(entries['documents/d1.docx']).toBeDefined()
    expect(entries['documents/d2.bin']).toBeDefined()
    expect(entries['documents/d1.pdf']).toBeUndefined()
    expect(entries['documents/d2.pdf']).toBeUndefined()
  })

  test('records website and YouTube sources as intentionally non-file-backed', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      documents: [
        { _id: 'd1', filename: 'example.com', userId: 'tok|user1', sourceType: 'website', sourceUrl: 'https://example.com' },
        { _id: 'd2', filename: 'Video', userId: 'tok|user1', sourceType: 'youtube', sourceUrl: 'https://youtu.be/example' },
      ],
    })

    const zipBytes = await handler(makeEvent('fake-jwt'))
    const entries = unzipSync(zipBytes)
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!))

    expect(getDocumentDownloadUrlMock).not.toHaveBeenCalled()
    expect(manifest.unresolvedDocuments).toEqual([])
    expect(manifest.nonFileBackedDocuments).toEqual([
      { documentId: 'd1', sourceType: 'website', sourceUrl: 'https://example.com' },
      { documentId: 'd2', sourceType: 'youtube', sourceUrl: 'https://youtu.be/example' },
    ])
  })

  test('aborts the response when a document stream fails after emitting bytes', async () => {
    mockExportData({
      userId: 'tok|user1',
      user: { name: 'Alice', email: 'alice@example.com' },
      documents: [
        { _id: 'd1', filename: 'partial.pdf', userId: 'tok|user1', fileId: 's1', folderId: 'f1', status: 'success', fileSize: 10 },
      ],
    })
    getDocumentDownloadUrlMock.mockResolvedValue({
      url: 'https://storage.example.com/partial.pdf',
      filename: 'partial.pdf',
    })

    const read = vi.fn()
      .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode('%PDF-partial') })
      .mockRejectedValueOnce(new Error('upstream reset'))
    fetchMock.mockResolvedValue({
      ok: true,
      body: { getReader: () => ({ read }) },
    })

    await expect(handler(makeEvent('fake-jwt'))).rejects.toThrow('upstream reset')
  })

  test('ZIP restarts a collection from cursor null when a continuation is rejected before emitting rows, and aborts after emitting rows', async () => {
    mockExportData({ userId: 'tok|user1', user: { name: 'Alice', email: 'alice@example.com' } })
    let learnResponseCalls = 0
    getUserDataPageMock.mockImplementation(({ collection, paginationOpts }: { collection: string, paginationOpts: { cursor: string | null } }) => {
      if (collection !== 'learnResponses') return { page: [], isDone: true, continueCursor: '' }
      learnResponseCalls++
      if (learnResponseCalls === 1) return { page: [], isDone: false, continueCursor: 'stale-empty-first-page-cursor' }
      if (learnResponseCalls === 2) {
        expect(paginationOpts.cursor).toBe('stale-empty-first-page-cursor')
        throw new ConvexError({ code: 'personal_export_cursor_restart', message: 'Export continuation unavailable' })
      }
      expect(paginationOpts.cursor).toBeNull()
      return { page: [{ _id: 'resp-1' }], isDone: true, continueCursor: '' }
    })
    const entries = unzipSync(await handler(makeEvent('fake-jwt')))
    expect(learnResponseCalls).toBe(3)
    expect(JSON.parse(strFromU8(entries['learnResponses.json']!))).toEqual([{ _id: 'resp-1' }])

    // Once rows have already been streamed into the ZIP entry, a mid-collection cursor rejection aborts cleanly instead of duplicating rows.
    let emittedCalls = 0
    getUserDataPageMock.mockImplementation(({ collection }: { collection: string }) => {
      if (collection !== 'learnResponses') return { page: [], isDone: true, continueCursor: '' }
      emittedCalls++
      if (emittedCalls === 1) return { page: [{ _id: 'resp-1' }], isDone: false, continueCursor: 'mid-stream-cursor' }
      throw new ConvexError({ code: 'personal_export_cursor_restart', message: 'Export continuation unavailable' })
    })
    await expect(handler(makeEvent('fake-jwt'))).rejects.toThrow('personal_export_cursor_restart')
    expect(emittedCalls).toBe(2)
  })

  test('decoded ZIP withholds internal D2 mastery fields and learnReadinessSnapshotSources sourceSnapshotId', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-d2-redaction')
    await f.t.run(async ctx => {
      await ctx.db.patch(f.sourceSnapshotId, { status: 'user_accepted', effectiveStatus: 'user_accepted' })
      await ctx.db.insert('masteryRecords', {
        userId: f.userId,
        blueprintRevisionId: f.scope.blueprintRevisionId,
        objectiveId: f.scope.objectiveId,
        scopeKey: 'zip-redaction-scope-key',
        state: 'needs_review',
        recordRevision: 1,
        readinessAttemptId: f.attemptId,
        remedialCause: {
          version: LEARN_V2_REMEDIAL_CAUSE_VERSION,
          kind: 'unassisted_application_failure',
          attemptId: f.attemptId,
          scorePercent: 55,
          assisted: false,
          failedCriterionKeys: ['zip-rubric-criterion-canary'],
          misconceptionTags: ['zip-misconception-canary'],
          recordedAt: f.base.createdAt,
        },
        priorInstructionPin: {
          version: LEARN_V2_PRIOR_INSTRUCTION_PIN_VERSION,
          studySessionId: f.scope.contextPins.studySessionId,
          sessionContentId: f.scope.contextPins.sessionContentId,
          contentRevision: 1,
          blueprintRevisionId: f.scope.blueprintRevisionId,
          objectiveId: f.scope.objectiveId,
          teachingCaseRefs: ['zip-teaching-case-canary'],
          applicationCaseRef: 'zip-application-case-canary',
          pinnedAt: f.base.createdAt,
        },
        updatedAt: f.base.createdAt,
      })
      await recordReadinessAdmissionSnapshot(ctx, {
        userId: f.userId,
        snapshot: {
          version: LEARN_V2_READINESS_SNAPSHOT_VERSION,
          predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
          learningVoidId: f.learningVoidId,
          blueprintRevisionId: f.scope.blueprintRevisionId,
          blueprintRecordRevision: 1,
          studyPlanRevisionId: f.scope.contextPins.studyPlanRevisionId,
          studySessionId: f.scope.contextPins.studySessionId,
          primaryObjectiveId: f.scope.objectiveId,
          sessionContentId: f.scope.contextPins.sessionContentId,
          contentRevision: 1,
          graphDigest: `sha256:${'c'.repeat(64)}`,
          observedAncestors: [],
          sourceSnapshotIds: [f.sourceSnapshotId],
          evidenceStatus: 'available',
          admittedAt: f.base.createdAt,
        },
        now: f.base.createdAt,
      })
    })
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)

    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const masteryJson = strFromU8(entries['masteryRecords.json']!)
    const masteryRows = JSON.parse(masteryJson) as Array<Record<string, unknown>>
    expect(masteryRows).toHaveLength(1)
    expect(masteryRows[0]).toMatchObject({ state: 'needs_review', recordRevision: 1 })
    expect(masteryRows[0]).not.toHaveProperty('remedialCause')
    expect(masteryRows[0]).not.toHaveProperty('priorInstructionPin')
    expect(masteryRows[0]).not.toHaveProperty('readinessAttemptId')
    expect(masteryJson).not.toContain('zip-rubric-criterion-canary')
    expect(masteryJson).not.toContain('zip-teaching-case-canary')
    expect(masteryJson).not.toContain(f.attemptId)

    const snapshotSourcesJson = strFromU8(entries['learnReadinessSnapshotSources.json']!)
    const snapshotSourceRows = JSON.parse(snapshotSourcesJson) as Array<Record<string, unknown>>
    expect(snapshotSourceRows).toHaveLength(1)
    expect(snapshotSourceRows[0]).not.toHaveProperty('sourceSnapshotId')
    expect(snapshotSourcesJson).not.toContain(f.sourceSnapshotId)
  })

  test('decoded ZIP exports D3 Brief metadata when present and withholds hidden guides, digests, receipts, and source IDs', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-d3-redaction')
    const hiddenGuideCanary = 'HIDDEN-GUIDE-SOLUTION-KEY-CANARY-999'
    const digestCanary = `sha256:${'d'.repeat(64)}`
    await f.t.run(async ctx => {
      await ctx.db.patch(f.sourceSnapshotId, { status: 'user_accepted', effectiveStatus: 'user_accepted', recordRevision: 1 })
      const excerpt = await ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', f.userId).eq('sourceSnapshotId', f.sourceSnapshotId))
        .first()
      const excerptId = excerpt?._id ?? await ctx.db.insert('learnSourceExcerpts', {
        userId: f.userId,
        sourceSnapshotId: f.sourceSnapshotId,
        locator: 'https://source.example.org/doc#p1',
        excerpt: 'Grounded excerpt text',
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(f.scope.contextPins.sessionContentId, {
        contentVersion: 'learn-v2.session-content.v2',
        teachingAvailability: 't0_backed',
        assessmentEligibility: 'eligible_t0',
        surfaceManifestDigest: digestCanary,
        verifierRequestDigest: digestCanary,
        verificationReceipt: {
          version: 'learn-v2.prose-coverage.v1',
          verifierVersion: 'learn-v2.prose-coverage.v1',
          verifierModel: 'openrouter/verifier-canary',
          verifierRequestDigest: digestCanary,
          verifierResponseId: 'verif-resp-canary',
          verifiedAt: f.base.createdAt,
          entailmentPairCount: 1,
          surfaceVerdictCount: 1,
          retrievalTargetVerified: false,
          remediationChangeVerified: false,
          receiptDigest: digestCanary,
        },
      })
      await ctx.db.insert('sessionContentBlocks', {
        userId: f.userId,
        sessionContentId: f.scope.contextPins.sessionContentId,
        order: 99,
        kind: 'faded_example',
        surfaceRole: 'practice_guide',
        provenanceTier: 'T0_accepted_evidence',
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
        richBodyJson: JSON.stringify({ hidden: hiddenGuideCanary }),
        bindingManifestJson: JSON.stringify({ manifest: hiddenGuideCanary }),
        fadedPracticeJson: JSON.stringify({ finalStepSummary: hiddenGuideCanary }),
        canonicalTextDigest: digestCanary,
      })
      await recordLearnerBriefSnapshot(ctx, {
        userId: f.userId,
        learningVoidId: f.learningVoidId,
        blueprintRevisionId: f.scope.blueprintRevisionId,
        studyPlanRevisionId: f.scope.contextPins.studyPlanRevisionId,
        studySessionId: f.scope.contextPins.studySessionId,
        primaryObjectiveId: f.scope.objectiveId,
        sessionContentId: f.scope.contextPins.sessionContentId,
        asOfUtcMs: f.base.createdAt,
        purpose: 'continuing_lesson',
        followUpReason: 'continuation',
        workload: 'standard',
        effectiveScheduledMinutes: 25,
        retrievalStatus: 'not_applicable_no_prior_teaching',
        retrievalMarker: 'no_prior_target',
        staleContext: false,
        measurementContextWithheld: false,
        catalogRevision: 1,
        historyCoverageWatermark: 'watermark-secret-canary',
        selectedPins: {
          sourceSnapshotPins: [{
            sourceSnapshotId: f.sourceSnapshotId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            excerptId,
            excerptDigest: digestCanary,
          }],
          observationSubmissionIds: [],
          priorContentPins: [],
          preferencePins: [],
          omissions: [],
        },
        commandIntentDigest: digestCanary,
        briefDigest: digestCanary,
        executionInputDigest: digestCanary,
        providerRequestDigest: digestCanary,
        now: f.base.createdAt,
      })
    })
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)

    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as Record<string, unknown>
    expect(manifest.teachingBriefStorage).toMatchObject({
      version: LEARN_TEACHING_BRIEF_STORAGE_VERSION,
      policies: expect.arrayContaining([
        { collection: 'learnLearnerBriefSnapshots', projection: 'metadata_only' },
        { collection: 'learnLearnerBriefDependencies', projection: 'metadata_only' },
      ]),
    })

    const snapshotsJson = strFromU8(entries['learnLearnerBriefSnapshots.json']!)
    const snapshotRows = JSON.parse(snapshotsJson) as Array<Record<string, unknown>>
    expect(snapshotRows).toHaveLength(1)
    expect(snapshotRows[0]).toMatchObject({
      purpose: 'continuing_lesson',
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      status: 'frozen',
    })
    for (const privateField of ['selectedPins', 'commandIntentDigest', 'briefDigest', 'executionInputDigest', 'providerRequestDigest', 'historyCoverageWatermark', 'teachingEpochPin']) {
      expect(snapshotRows[0]).not.toHaveProperty(privateField)
    }
    expect(snapshotsJson).not.toContain(digestCanary)
    expect(snapshotsJson).not.toContain('watermark-secret-canary')

    const depsJson = strFromU8(entries['learnLearnerBriefDependencies.json']!)
    const depRows = JSON.parse(depsJson) as Array<Record<string, unknown>>
    expect(depRows.length).toBeGreaterThan(0)
    for (const row of depRows) {
      expect(row).not.toHaveProperty('sourceSnapshotId')
      expect(row).not.toHaveProperty('sourceExcerptId')
      expect(row).not.toHaveProperty('pinnedDigest')
    }
    expect(depsJson).not.toContain(f.sourceSnapshotId)
    expect(depsJson).not.toContain(digestCanary)

    // Verify hidden guides, manifests, and verification receipts never leak in any JSON file
    for (const [name, bytes] of Object.entries(entries)) {
      if (!name.endsWith('.json')) continue
      const content = strFromU8(bytes)
      expect(content, name).not.toContain(hiddenGuideCanary)
      expect(content, name).not.toContain('verif-resp-canary')
      expect(content, name).not.toContain(digestCanary)
    }
  })

  test('decoded ZIP exports presence-flagged Phase E collections when present with flags off and withholds digests and held-out fields', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-phase-e-redaction')
    const secretDigest = `sha256:${'e'.repeat(64)}`
    await f.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', f.userId)).unique()
      if (user) {
        await ctx.db.patch(user._id, { hasConceptRecords: true, hasLearnerModelRecords: true })
      }
      else {
        await ctx.db.insert('users', { tokenIdentifier: f.userId, name: 'Phase E Owner', hasConceptRecords: true, hasLearnerModelRecords: true })
      }
      await ctx.db.insert('learnConcepts', {
        userId: f.userId,
        conceptKey: 'concept:zip-test',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'active',
        currentRevision: 1,
        label: 'Zip Concept',
        aliases: ['Alias'],
        canonicalDefinition: 'Definition for ZIP export.',
        disambiguators: [],
        inclusions: [],
        exclusions: [],
        definitionDigest: secretDigest,
        createdAt: f.base.createdAt,
        updatedAt: f.base.createdAt,
      })
      await ctx.db.insert('learnLearnerModelPreferences', {
        userId: f.userId,
        policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
        key: 'pace',
        state: 'active',
        revision: 1,
        paceValue: 'more_detail',
        valueDigest: secretDigest,
        createdAt: f.base.createdAt,
        updatedAt: f.base.createdAt,
      })
    })
    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)

    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as Record<string, unknown>
    expect(manifest.phaseEStorage).toMatchObject({
      version: LEARN_PHASE_E_STORAGE_VERSION,
      policies: expect.arrayContaining([
        { collection: 'learnConcepts', projection: 'metadata_only' },
        { collection: 'learnLearnerModelPreferences', projection: 'owner_preference' },
      ]),
    })
    const concepts = JSON.parse(strFromU8(entries['learnConcepts.json']!)) as Array<Record<string, unknown>>
    expect(concepts).toHaveLength(1)
    expect(concepts[0]).toMatchObject({ label: 'Zip Concept' })
    expect(concepts[0]).not.toHaveProperty('definitionDigest')
    const prefs = JSON.parse(strFromU8(entries['learnLearnerModelPreferences.json']!)) as Array<Record<string, unknown>>
    expect(prefs).toHaveLength(1)
    expect(prefs[0]).toMatchObject({ key: 'pace', paceValue: 'more_detail' })
    expect(prefs[0]).not.toHaveProperty('valueDigest')
    // Unflagged Phase E collections are omitted from the ZIP.
    expect(entries['learnReviewClocks.json']).toBeUndefined()
    expect(entries['learnMasteryLadderRecords.json']).toBeUndefined()
    for (const [name, bytes] of Object.entries(entries)) {
      if (!name.endsWith('.json')) continue
      expect(strFromU8(bytes), name).not.toContain(secretDigest)
    }
  })

  test('decoded ZIP omits phaseGSearchReservations while Phase G is off and exports redacted reservation records with manifest.phaseGStorage when enabled', async () => {
    vi.stubEnv('LEARN_V2_ENABLED', 'false')
    const f = await folderBackedExportFixture(convexTest(schema, import.meta.glob('../../../convex/**/*.ts')), 'https://owner.example|zip-phase-g-redaction')
    const secretCanary = `sha256:${'f'.repeat(64)}`
    await f.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', f.userId)).unique()
      if (user) await ctx.db.patch(user._id, { hasPhaseGSearchRecords: true })
      else await ctx.db.insert('users', { tokenIdentifier: f.userId, name: 'Phase G Owner', hasPhaseGSearchRecords: true })
      const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-12',
        ceilingMicroUsd: LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: f.base.createdAt,
        updatedAt: f.base.createdAt,
      })
      const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        provider: 'web_exa_lite',
        providerAccountKey: 'exa-billing-secret-zip',
        providerWindowKey: '2026-12',
        windowStartsAt: f.base.createdAt,
        windowEndsAt: f.base.createdAt + 86_400_000,
        maxRequests: 100,
        maxSpendMicroUsd: LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedRequests: 0,
        consumedRequests: 1,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        status: 'active',
        revision: 1,
        createdAt: f.base.createdAt,
        updatedAt: f.base.createdAt,
      })
      await ctx.db.insert('phaseGSearchReservations', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: f.userId,
        lane: 'web_exa_lite',
        provider: 'web_exa_lite',
        providerAccountKey: 'exa-billing-secret-zip',
        productMonthKey: '2026-12',
        productDayKey: '2026-12-09',
        providerWindowKey: '2026-12',
        providerWindowEndsAt: f.base.createdAt + 86_400_000,
        budgetPeriodId,
        providerWindowId,
        idempotencyKeyHash: secretCanary,
        requestFingerprint: secretCanary,
        queryDigest: secretCanary,
        permitNonceHash: secretCanary,
        status: 'settled_charged',
        dispatchState: 'dispatched',
        maxChargeMicroUsd: 4_000,
        heldMicroUsd: 0,
        settledMicroUsd: 4_000,
        reconciliationRequired: false,
        expiresAt: f.base.createdAt + 60_000,
        revision: 2,
        createdAt: f.base.createdAt,
        updatedAt: f.base.createdAt,
      })
    })

    authorizeExportMock.mockImplementation(args => f.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => f.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => f.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => f.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => f.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => f.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)

    // 1. Capability off (default): phaseGSearchReservations.json and manifest.phaseGStorage are omitted,
    // and direct getUserDataPage for phaseGSearchReservations is rejected by argument validation with zero DB work.
    const entriesOff = unzipSync(await handler(makeEvent('fixture-jwt')))
    const manifestOff = JSON.parse(strFromU8(entriesOff['manifest.json']!)) as Record<string, unknown>
    expect(entriesOff['phaseGSearchReservations.json']).toBeUndefined()
    expect(manifestOff).not.toHaveProperty('phaseGStorage')
    const directAuthOff = await authorizeExport(f.owner)
    await expect(f.owner.query(api.dataExport.getUserDataPage, {
      collection: 'phaseGSearchReservations',
      authorizationId: directAuthOff,
      paginationOpts: { cursor: null, numItems: 8 },
    })).rejects.toThrow()

    // 2. When Phase G capability is enabled and owner hasPhaseGSearchRecords === true,
    // reload convex/dataExport with the enabled collection validator and verify redacted export ZIP.
    capabilities.phaseG = true
    vi.resetModules()
    const enabledDataExport = await import('../../../convex/dataExport')
    const enabledModules = {
      ...import.meta.glob('../../../convex/**/*.ts'),
      '../../../convex/dataExport.ts': async () => enabledDataExport,
    }
    const fOn = await folderBackedExportFixture(convexTest(schema, enabledModules), 'https://owner.example|zip-phase-g-redaction-on')
    await fOn.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', fOn.userId)).unique()
      if (user) await ctx.db.patch(user._id, { hasPhaseGSearchRecords: true })
      else await ctx.db.insert('users', { tokenIdentifier: fOn.userId, name: 'Phase G Owner On', hasPhaseGSearchRecords: true })
      const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        productMonthKey: '2026-12',
        ceilingMicroUsd: LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: fOn.base.createdAt,
        updatedAt: fOn.base.createdAt,
      })
      const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        provider: 'web_exa_lite',
        providerAccountKey: 'exa-billing-secret-zip',
        providerWindowKey: '2026-12',
        windowStartsAt: fOn.base.createdAt,
        windowEndsAt: fOn.base.createdAt + 86_400_000,
        maxRequests: 100,
        maxSpendMicroUsd: LEARN_PHASE_G_MONTHLY_BUDGET_MICRO_USD,
        reservedRequests: 0,
        consumedRequests: 1,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        status: 'active',
        revision: 1,
        createdAt: fOn.base.createdAt,
        updatedAt: fOn.base.createdAt,
      })
      await ctx.db.insert('phaseGSearchReservations', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: fOn.userId,
        lane: 'web_exa_lite',
        provider: 'web_exa_lite',
        providerAccountKey: 'exa-billing-secret-zip',
        productMonthKey: '2026-12',
        productDayKey: '2026-12-09',
        providerWindowKey: '2026-12',
        providerWindowEndsAt: fOn.base.createdAt + 86_400_000,
        budgetPeriodId,
        providerWindowId,
        idempotencyKeyHash: secretCanary,
        requestFingerprint: secretCanary,
        queryDigest: secretCanary,
        permitNonceHash: secretCanary,
        status: 'settled_charged',
        dispatchState: 'dispatched',
        maxChargeMicroUsd: 4_000,
        heldMicroUsd: 0,
        settledMicroUsd: 4_000,
        reconciliationRequired: false,
        expiresAt: fOn.base.createdAt + 60_000,
        revision: 2,
        createdAt: fOn.base.createdAt,
        updatedAt: fOn.base.createdAt,
      })
    })
    authorizeExportMock.mockImplementation(args => fOn.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => fOn.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => fOn.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => fOn.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => fOn.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => fOn.owner.query(api.dataExport.getCourseSourceDocsPage, args))

    const entriesOn = unzipSync(await handler(makeEvent('fixture-jwt')))
    const manifestOn = JSON.parse(strFromU8(entriesOn['manifest.json']!)) as Record<string, unknown>
    expect(manifestOn.phaseGStorage).toMatchObject({
      version: LEARN_PHASE_G_STORAGE_VERSION,
      policies: [{ collection: 'phaseGSearchReservations', projection: 'redacted_metadata' }],
      omitted: expect.arrayContaining(['provider_names', 'provider_accounts', 'budget_periods', 'dollar_balances', 'permit_hashes', 'query_digests']),
    })
    const exportedJson = strFromU8(entriesOn['phaseGSearchReservations.json']!)
    const exportedRows = JSON.parse(exportedJson) as Array<Record<string, unknown>>
    expect(exportedRows).toHaveLength(1)
    expect(Object.keys(exportedRows[0]!).sort()).toEqual([
      '_creationTime',
      '_id',
      'activityState',
      'createdAt',
      'updatedAt',
    ])
    expect(exportedRows[0]?.activityState).toBe('completed')
    expect(exportedJson).not.toContain('settled_charged')
    expect(exportedJson).not.toContain('reconciliationRequired')
    expect(exportedJson).not.toContain('exa-billing-secret-zip')
    expect(exportedJson).not.toContain('web_exa_lite')
    expect(exportedJson).not.toContain(secretCanary)
  })

  test('A8 & A9: exports owner folderless Voids & sources via hasPhaseGFolderlessRecords even after rollback (off-mode) with opaque publicSourceId and zero reads for ordinary owners', async () => {
    capabilities.phaseG = false
    vi.resetModules()
    const freshDataExport = await import('../../../convex/dataExport')
    const freshModules = {
      ...import.meta.glob('../../../convex/**/*.ts'),
      '../../../convex/dataExport.ts': async () => freshDataExport,
    }
    const fFolderless = await folderBackedExportFixture(convexTest(schema, freshModules), 'https://owner.example|zip-folderless-rollback')
    await fFolderless.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', fFolderless.userId)).unique()
      if (user) await ctx.db.patch(user._id, { hasPhaseGFolderlessRecords: true })
      else await ctx.db.insert('users', { tokenIdentifier: fFolderless.userId, name: 'Folderless Owner', hasPhaseGFolderlessRecords: true })
      const fvId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: fFolderless.userId,
        title: 'Bayesian posterior inference',
        familiarity: 'First time seeing this',
        focus: 'Conjugate priors',
        exploratoryReflection: 'Prior times likelihood.',
        stage: 'lesson',
        status: 'active',
        revision: 2,
        intentRevision: 1,
        createdAt: fFolderless.base.createdAt,
        updatedAt: fFolderless.base.createdAt,
      })
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: LEARN_PHASE_G_STORAGE_VERSION,
        userId: fFolderless.userId,
        folderlessVoidId: fvId,
        sourceKey: 'crossref:10.1000/secret-provider-key',
        publicSourceId: 'cand:abcdef0123456789',
        tier: 'T1',
        originalTier: 'T1',
        title: 'OpenStax Bayesian Guide',
        displayHost: 'openstax.org',
        publicLocator: 'https://openstax.org/books/bayes',
        canonicalUrl: 'https://openstax.org/books/bayes',
        attribution: 'OpenStax',
        rightsStatus: 'permitted',
        verifiedContentHash: 'hash-bayes-export',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Posterior is proportional to prior times likelihood.',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: fFolderless.base.createdAt,
        updatedAt: fFolderless.base.createdAt,
      })
    })
    authorizeExportMock.mockImplementation(args => fFolderless.owner.mutation(api.dataExport.authorizePersonalExport, args))
    getExportMetadataMock.mockImplementation(() => fFolderless.owner.query(api.dataExport.getExportMetadata, {}))
    getUserDataPageMock.mockImplementation(args => fFolderless.owner.query(api.dataExport.getUserDataPage, args))
    getResponseReceiptPageMock.mockImplementation(args => fFolderless.owner.mutation(api.dataExport.getResponseReceiptPage, args))
    getAttemptAnswersPageMock.mockImplementation(args => fFolderless.owner.query(api.dataExport.getAttemptAnswersPage, args))
    getCourseSourceDocsPageMock.mockImplementation(args => fFolderless.owner.query(api.dataExport.getCourseSourceDocsPage, args))
    getDocumentDownloadUrlMock.mockResolvedValue(null)

    const entries = unzipSync(await handler(makeEvent('fixture-jwt')))
    expect(entries['phaseGFolderlessVoids.json']).toBeDefined()
    expect(entries['phaseGFolderlessSources.json']).toBeDefined()
    expect(entries['phaseGSearchReservations.json']).toBeUndefined()
    const voidsRows = JSON.parse(strFromU8(entries['phaseGFolderlessVoids.json']!)) as Array<Record<string, unknown>>
    const sourceText = strFromU8(entries['phaseGFolderlessSources.json']!)
    const sourceRows = JSON.parse(sourceText) as Array<Record<string, unknown>>
    expect(voidsRows).toHaveLength(1)
    expect(voidsRows[0]).toMatchObject({ title: 'Bayesian posterior inference', exploratoryReflection: 'Prior times likelihood.' })
    expect(sourceRows).toHaveLength(1)
    expect(sourceRows[0]).toMatchObject({ publicSourceId: 'cand:abcdef0123456789', title: 'OpenStax Bayesian Guide', tier: 'T1' })
    // Never leaks raw provider sourceKey!
    expect(sourceText).not.toContain('crossref:')
    expect(sourceText).not.toContain('secret-provider-key')
  })
})
