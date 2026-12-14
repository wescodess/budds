/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import { HELP_OWNER, helpConsumerFixture } from '../../tests/fixtures/learn-v2-help-consumers'
import { expectIdlePilotParity, provisionParityPilot, seedParityPilotWork, type OrdinaryPilotCost as Cost } from '../../tests/fixtures/learn-v2-pilot-work'
import { seedTeachingReads } from '../../tests/fixtures/learn-v2-teaching-reads'
import { authorizeExport } from '../../tests/fixtures/learn-v2-personal-export'
import { expectDev } from '../../tests/fixtures/c4-off-parity/expect-dev'
import { assertOrdinaryParityCost, ORDINARY_PARITY_TEST, type ParitySavings } from '../../tests/support/ordinary-parity-contract'
import { recordingOrdinaryParity, recordOrdinaryParityCase } from '../../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects, verifyPilotArchiveReceipt } from '../../tests/support/ordinary-parity-effects'
import devRequests from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072-requests.json'
import ordinarySavings from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-parity-savings.json'
import { isAllowedModel, SERVER_DEFAULT_MODEL } from '../utils/models'
import { buildQuizPrompt, parseQuizResponse } from '../utils/quiz-prompt'
import { buildFlashcardPrompt, parseFlashcardResponse } from '../utils/flashcard-prompt'
import { AUDIO_OVERVIEW_PROFILE_CURRENT } from '../../shared/audio-overview-profile'
import { signMessageProvenance } from '../../shared/learn-v2-message-provenance'
import { CLAIM_ENTAILMENT_VERSION, type SpokenUtteranceEntailmentInput } from '../utils/audio-overview-grounding'

const { mutation, query, fetchMedia, evaluateTypedDecision } = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), fetchMedia: vi.fn(), evaluateTypedDecision: vi.fn() }))
const disclosure = vi.hoisted(() => ({ responses: false, enrollment: false }))
vi.mock('convex/browser', () => ({ ConvexHttpClient: class { setAuth() {}; mutation = mutation; query = query } }))
vi.mock('../utils/r2-folder', () => ({ fetchPrivateR2Object: fetchMedia }))
vi.mock('../utils/rate-limit', () => ({ requireRateLimit: async () => undefined }))
vi.mock('../utils/learning-decisions/activation', async original => ({
  ...await original<typeof import('../utils/learning-decisions/activation')>(),
  bundledQuizSemanticActivationDecision: () => ({ enabled: true, code: 'enabled' }),
}))
vi.mock('../utils/learning-decisions', async original => ({
  ...await original<typeof import('../utils/learning-decisions')>(), evaluateTypedDecision,
}))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { delivery: false, scoring: false, reports: false, todayCanvasChecks: false,
    get responses() { return disclosure.responses }, get enrollment() { return disclosure.enrollment } } }
})
vi.mock('../../shared/learn-phase-e-capabilities', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../shared/learn-phase-e-capabilities')>()
    return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
  } catch { return {} }
})
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
    return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
  } catch { return {} }
})
vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async importOriginal => {
  try {
    const original = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
    return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
  } catch { return {} }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
vi.stubGlobal('createError', (options: { message: string }) => Object.assign(new Error(options.message), options))
vi.stubGlobal('getRequestHeader', vi.fn((_event: unknown, name: string) => name === 'idempotency-key' ? 'legacy'.repeat(100) : undefined))
vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ public: { convex: { url: 'https://test.convex.cloud' } } })))
vi.stubGlobal('getRouterParam', vi.fn())
vi.stubGlobal('getQuery', vi.fn())
vi.stubGlobal('getConvexTokenIdentifier', () => HELP_OWNER.tokenIdentifier)
vi.stubGlobal('readBody', vi.fn())
vi.stubGlobal('searchDocuments', vi.fn())
vi.stubGlobal('fetchFolderDocs', vi.fn())
vi.stubGlobal('assertSearchIndexAvailable', vi.fn())
vi.stubGlobal('generateCompletion', vi.fn())
vi.stubGlobal('generateCompletionStream', vi.fn())
vi.stubGlobal('setResponseHeader', vi.fn())
vi.stubGlobal('setResponseStatus', vi.fn())
vi.stubGlobal('sendStream', vi.fn())
vi.stubGlobal('isAllowedModel', isAllowedModel)
vi.stubGlobal('SERVER_DEFAULT_MODEL', SERVER_DEFAULT_MODEL)
vi.stubGlobal('buildQuizPrompt', buildQuizPrompt)
vi.stubGlobal('parseQuizResponse', parseQuizResponse)
vi.stubGlobal('buildFlashcardPrompt', buildFlashcardPrompt)
vi.stubGlobal('parseFlashcardResponse', parseFlashcardResponse)
const general = (await import('./chat/general.post')).default
const rag = (await import('./rag/chat.post')).default
const search = (await import('./rag/search.post')).default
const topics = (await import('./quiz/topics.post')).default
const quiz = (await import('./quiz/generate.post')).default
const quizAssess = (await import('./quiz/assess-attempt.post')).default
const flashcards = (await import('./flashcards/generate.post')).default
const outline = (await import('./course/generate-outline.post')).default
const section = (await import('./course/generate-section.post')).default
const audioGenerate = (await import('./audio-overview/generate.post')).default
const audioInterject = (await import('./audio-overview/interject.post')).default
const audioStep = (await import('./audio-overview/jobs/step.post')).default
const ownerMedia = (await import('./audio-overview/media/[artifactId].get')).default
const sharedMedia = (await import('./audio-overview/public/[token]/media.get')).default
const interjectionMedia = (await import('./audio-overview/interjections/[interjectionId]/media.get')).default
const interjectionDelete = (await import('./audio-overview/interjections/[interjectionId]/index.delete')).default
const sectionCache = (await import('./learn/section-cache-payload.get')).default
const personalExport = (await import('./export/me.get')).default
const eventContext = { convexToken: `fixture.${Buffer.from(JSON.stringify({ iss: 'https://owner.example', sub: 'help-owner' })).toString('base64url')}.fixture` }
const event = { context: eventContext } as never
const modules = import.meta.glob('../../convex/**/*.ts')
let s: Awaited<ReturnType<typeof helpConsumerFixture>>, r: Awaited<ReturnType<typeof seedTeachingReads>>
async function resetFixture() {
  vi.useRealTimers()
  disclosure.responses = false
  disclosure.enrollment = false
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', 'fixture-job-secret'); vi.stubEnv('AUDIO_OVERVIEW_WORKER_TOKEN', 'fixture-worker-token-00000000000000000'); vi.stubEnv('NUXT_BETTER_AUTH_SECRET', ''); vi.stubEnv('BETTER_AUTH_SECRET', ''); vi.stubEnv('LEARN_V2_ENABLED', 'true'); vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_001)
  vi.mocked(useRuntimeConfig).mockReturnValue({ public: { convex: { url: 'https://test.convex.cloud' } } } as never)
  s = await helpConsumerFixture(modules, true, true)
  r = await s.t.run(async ctx => {
    await ctx.db.patch(s.f.documentId, { contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' })
    return await seedTeachingReads(ctx, HELP_OWNER.tokenIdentifier, s.f.folderId, s.f.documentId, await ctx.storage.store(new Blob(['audio'])))
  })
  query.mockReset().mockImplementation((reference, args) => s.owner.query(reference, args))
  mutation.mockReset().mockImplementation((reference, args) => s.owner.mutation(reference, args))
  vi.mocked(getRequestHeader).mockReset().mockImplementation((_event, name) => name === 'idempotency-key' ? 'legacy'.repeat(100) : undefined)
  vi.mocked(readBody).mockReset()
  vi.mocked(searchDocuments).mockReset().mockResolvedValue({ data: [0, 1, 2].map(index => ({ id: `chunk-${index}`, content: 'SOURCE_CONTENT', score: 0.9, attributes: { documentId: s.f.documentId, folderId: s.f.folderId, filename: 'source.txt' } })) })
  vi.mocked(fetchFolderDocs).mockReset().mockResolvedValue([])
  vi.mocked(generateCompletion).mockReset().mockResolvedValue({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: JSON.stringify({ title: 'Generated teaching', topics: ['Topic'], cards: [{ order: 0, front: 'Term', back: 'Definition', sourceIndex: 0 }], questions: [{ order: 0, question: 'Question', type: 'multiple-choice', options: ['A', 'B', 'C', 'D'], correctAnswer: 'A', explanation: 'Explanation', sourceIndex: 0 }], sections: [{ title: 'Section', description: 'Description', knowledgeType: 'factual', order: 0 }] }) } }] })
  vi.mocked(sendStream).mockReset().mockImplementation(async (_event, stream) => {
    const reader = (stream as ReadableStream<Uint8Array>).getReader(), chunks: string[] = []
    while (true) { const part = await reader.read(); if (part.done) break; chunks.push(new TextDecoder().decode(part.value)) }
    return chunks.join('')
  })
  vi.mocked(setResponseStatus).mockClear()
  fetchMedia.mockReset().mockImplementation(async () => new Response(new Uint8Array(48044), { headers: { 'content-length': '48044' } }))
}
beforeEach(resetFixture)
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

let pilotWork: { open: boolean, registeredIdle?: true, idleCosts: Map<string, Cost>, idleResults: Map<string, string> } | null = null
let ordinaryRequestCosts: Map<string, Cost> | null = null

function withSameOwnerPilotWork<Args extends unknown[]>(run: (...args: Args) => Promise<void>) {
  return async (...args: Args) => {
    const idleCosts = new Map<string, Cost>(), idleResults = new Map<string, string>()
    ordinaryRequestCosts = new Map()
    try {
      await run(...args)
      await resetFixture()
      pilotWork = { open: false, registeredIdle: true, idleCosts, idleResults }
      await run(...args)
      for (const open of recordingOrdinaryParity ? [] : [false, true]) {
        await resetFixture()
        pilotWork = { open, idleCosts, idleResults }
        await run(...args)
      }
    } finally { pilotWork = null; ordinaryRequestCosts = null }
  }
}

async function addPilotWork() {
  const state = pilotWork
  if (recordingOrdinaryParity && state?.registeredIdle) {
    await s.t.run(async ctx => {
      for (let index = 0; index < 16; index++) {
        await ctx.db.insert('folders', { userId: 'https://fixture.example|padding', name: 'Separate fixture folder', documentCount: 0 })
      }
    })
    return
  }
  if (state?.registeredIdle) return await provisionIdlePilot()
  if (state) await s.t.run(ctx => seedParityPilotWork(ctx, HELP_OWNER.tokenIdentifier, s.f.rows.learnAssessmentOpportunities, state.open))
}

function expectPilotWorkResult(name: string, value: unknown, devShape = value) {
  if (!pilotWork) return
  if (pilotWork.registeredIdle) {
    const digest = createHash('sha256').update(JSON.stringify(devShape)).digest('hex')
    if (recordingOrdinaryParity) recordOrdinaryParityCase(`http-idle:${name}`, digest)
    else expect(digest, `${name} idle pilot response`).toBe((devRequests.idlePilotResponseSha256 as Record<string, string>)[name])
    return
  }
  const actual = createHash('sha256').update(JSON.stringify(value)).digest('hex')
  if (pilotWork.open) expect(actual, `${name} with open pilot work`).toBe(pilotWork.idleResults.get(name))
  else pilotWork.idleResults.set(name, actual)
}

const requestStates = new WeakMap<Cost, ReturnType<typeof captureOrdinaryState>>()

function measureRequestCost(caller: Pick<typeof s.owner, 'query' | 'mutation'> = s.owner) {
  const cost = { ranges: 0, rows: 0, writes: 0 }
  const before = !pilotWork || pilotWork.registeredIdle ? captureOrdinaryState(s.t) : undefined
  if (before) requestStates.set(cost, before)
  query.mockImplementation(async (reference: FunctionReference<'query'>, args: never) => {
    await before
    return await caller.query(async ctx => {
      const result = await ctx.runQuery(reference, args)
      const metrics = await ctx.meta.getTransactionMetrics()
      cost.ranges += metrics.databaseQueries.used
      cost.rows += metrics.documentsRead.used
      return result
    })
  })
  mutation.mockImplementation(async (reference: FunctionReference<'mutation'>, args: never) => {
    await before
    return await caller.mutation(async ctx => {
      const result = await ctx.runMutation(reference, args)
      const metrics = await ctx.meta.getTransactionMetrics()
      cost.ranges += metrics.databaseQueries.used
      cost.rows += metrics.documentsRead.used
      cost.writes += metrics.documentsWritten.used
      return result
    })
  })
  return cost
}

async function expectRequestCost(name: string, cost: ReturnType<typeof measureRequestCost>, extraRanges: 0 | 1 = 0, sharedBudget = false) {
  const before = await requestStates.get(cost)
  if (before) {
    const after = await captureOrdinaryState(s.t)
    const idle = pilotWork?.registeredIdle
    const pilotArchive = !recordingOrdinaryParity && idle && ['personalZip', 'personalZip.25Folders', 'personalZip.pagedCourse'].includes(name)
    expectOrdinaryEffects(`${idle ? 'http-idle' : 'http'}:${name}`, before, pilotArchive ? verifyPilotArchiveReceipt(before, after) : after)
  }
  if (recordingOrdinaryParity) {
    if (!pilotWork) recordOrdinaryParityCase(`http:${name}`, { ...cost })
    return
  }
  if (pilotWork && !pilotWork.registeredIdle && !sharedBudget) {
    if (pilotWork.open) expect(cost, `${name} with open pilot work`).toEqual(pilotWork.idleCosts.get(name))
    else pilotWork.idleCosts.set(name, cost)
    return
  }
  if (pilotWork) {
    const ordinary = ordinaryRequestCosts?.get(name)
    expect(ordinary, name).toBeDefined()
    expectIdlePilotParity(name, ordinary!, cost)
  } else ordinaryRequestCosts?.set(name, { ...cost })
  const baseline = (devRequests.requests as Record<string, typeof cost>)[name]!
  assertOrdinaryParityCost(name, cost, baseline, extraRanges, (ordinarySavings.http as Record<string, ParitySavings>)[name])
  if (pilotWork?.registeredIdle) recordOrdinaryParityCase(`http:${name}`)
}

async function expectEnabledAudioParity(name: string, result: unknown, cost: ReturnType<typeof measureRequestCost>, sharedBudget = false) {
  const fixture = `${name}.responsesOn`
  if (!pilotWork) expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe((devRequests.audioResponsesOnSha256 as Record<string, string>)[fixture])
  expectPilotWorkResult(fixture, result)
  await expectRequestCost(fixture, cost, 1, sharedBudget)
}

async function enableOrdinaryAudioResponses(responses: boolean) {
  disclosure.responses = responses
  if (!responses) return
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'cancelled' })
    const job = (await ctx.db.get(r.jobId))!
    const task = (await ctx.db.get(job.taskId))!
    const pin = task.audioOverviewRequest!.documents[0]!
    await ctx.db.patch(s.f.documentId, { r2Key: pin.r2Key })
    await ctx.db.patch(s.f.sourceSnapshotId, { objectKey: pin.r2Key, contentHash: pin.contentHash, sourceRevision: pin.sourceRevision })
  })
  vi.mocked(getRequestHeader).mockReturnValue('audio_admission_fixture_123456')
}

test.each([
  ['owner', ownerMedia, () => r.artifactId], ['shared', sharedMedia, () => r.token], ['interjection', interjectionMedia, () => r.interjectionV2Id],
] as const)(`${ORDINARY_PARITY_TEST} off-state %s media uses the registered dev query without delivery mutations`, withSameOwnerPilotWork(async (_path, handler, parameter) => {
  await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  await addPilotWork()
  vi.mocked(getRouterParam).mockReturnValue(parameter())
  const before = await s.exposures()
  const cost = measureRequestCost()
  const response = await handler(event)
  const output = { status: response.status, headers: Object.fromEntries(response.headers), bytes: (await response.arrayBuffer()).byteLength }
  if (!pilotWork) expectDev(`nitro.media.${_path}`, output)
  await expectRequestCost(`media.${_path}`, cost, 1)
  expect(query).toHaveBeenCalledOnce()
  expect(mutation).not.toHaveBeenCalled()
  expect(await s.exposures()).toEqual(before)
}))

test('off-state section cache uses the registered dev query and retains deleted-source teaching', async () => {
  await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  vi.mocked(getQuery).mockReturnValue({ sectionId: r.sectionId })
  const before = await s.exposures()
  expectDev('nitro.sectionCache', await sectionCache(event))
  expect(query).toHaveBeenCalledOnce()
  expect(mutation).not.toHaveBeenCalled()
  expect(await s.exposures()).toEqual(before)
})

test(`${ORDINARY_PARITY_TEST} off-state section cache keeps the dev payload and read budget for the page request`, withSameOwnerPilotWork(async () => {
  await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  await addPilotWork()
  vi.mocked(getQuery).mockReturnValue({ sectionId: r.sectionId, courseId: r.courseId, folderId: s.f.folderId })
  const cost = measureRequestCost()
  const payload = await sectionCache(event)
  await expectRequestCost('sectionCache', cost, 1)
  expect(payload).toBeTruthy()
  expect(query).toHaveBeenCalledOnce()
  expect(mutation).not.toHaveBeenCalled()
}))

async function fourBlockOfflineSection(unrelatedCheck: boolean) {
  await enableOrdinaryAudioResponses(true)
  return await s.t.run(async ctx => {
    let { folderId } = s.f
    let teaching = r
    if (unrelatedCheck) {
      const userId = HELP_OWNER.tokenIdentifier
      const { _id, _creationTime, ...source } = (await ctx.db.get(s.f.documentId))!
      folderId = await ctx.db.insert('folders', { userId, name: 'Unrelated offline lesson', documentCount: 1 })
      const documentId = await ctx.db.insert('documents', { ...source, folderId })
      teaching = await seedTeachingReads(ctx, userId, folderId, documentId, await ctx.storage.store(new Blob(['offline audio'])))
      await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'test_open' })
    }
    await ctx.db.patch(teaching.sectionId, { contentBlocks: [
      { type: 'text', order: 0, content: 'TEACHING_READ_CANARY' },
      { type: 'quiz', order: 1, entityId: teaching.quizId },
      { type: 'flashcard', order: 2, entityId: teaching.roomId },
      { type: 'audio', order: 3, entityId: teaching.overviewId },
    ] })
    return { sectionId: teaching.sectionId, courseId: teaching.courseId, folderId }
  })
}

test.each([false, true])(`${ORDINARY_PARITY_TEST} responses-on section cache reuses scope authority for all four blocks with unrelated check=%s`, withSameOwnerPilotWork(async (unrelatedCheck: boolean) => {
  const { sectionId, courseId, folderId } = await fourBlockOfflineSection(unrelatedCheck)
  await addPilotWork()
  vi.mocked(getQuery).mockReturnValue({ sectionId })
  const unscoped = measureRequestCost()
  const ordinary = await sectionCache(event)
  expect(ordinary).toMatchObject({ contentBlocks: [
    { type: 'text', content: 'TEACHING_READ_CANARY' },
    { type: 'quiz', quizData: { questions: [expect.objectContaining({ correctAnswer: 'TEACHING_READ_CANARY' })] } },
    { type: 'flashcard', flashcardData: { cards: [expect.objectContaining({ term: 'TEACHING_READ_CANARY' })] } },
    { type: 'audio', audioUrls: [expect.any(String)] },
  ] })
  vi.mocked(getQuery).mockReturnValue({ sectionId, courseId, folderId })
  const scoped = measureRequestCost()
  const payload = await sectionCache(event)
  expect(payload).toEqual(recordingOrdinaryParity ? ordinary : { ...ordinary, scope: { folderId, kind: 'ordinary' } })
  expect(scoped).toEqual(unscoped)
  const scenario = unrelatedCheck ? 'unrelatedCheck' : 'idle'
  const budget = `sectionCache.responsesOn.${scenario}`
  if (!pilotWork) expect(createHash('sha256').update(JSON.stringify(ordinary)).digest('hex')).toBe(devRequests.sectionCacheResponsesOnSha256[scenario])
  await expectRequestCost(budget, scoped)
  expectPilotWorkResult(budget, payload, ordinary)
}))

test(`${ORDINARY_PARITY_TEST} off-state interjection deletion accepts an ordinary ready answer with dev transaction costs`, withSameOwnerPilotWork(async () => {
  await addPilotWork()
  vi.mocked(getRouterParam).mockReturnValue(r.interjectionV2Id)
  const cost = measureRequestCost()
  await expect(interjectionDelete(event)).resolves.toEqual({ accepted: true, duplicate: false, status: 'deleting' })
  expect(await s.t.run(ctx => ctx.db.get(r.interjectionV2Id))).toHaveProperty('status', 'deleting')
  await expectRequestCost('interjectionDelete', cost, 1)
}))

let ordinaryArchiveEntries: Record<string, string>
test(`${ORDINARY_PARITY_TEST} off-state personal ZIP keeps dev data, entries and transaction costs`, withSameOwnerPilotWork(async () => {
  await addPilotWork()
  const storedExposures = new Set<string>((await s.exposures()).map(row => row._id))
  vi.stubEnv('CONVEX_URL', 'https://test.convex.cloud')
  let bytes: Uint8Array | undefined
  vi.mocked(sendStream).mockImplementationOnce(async (_event, stream) => {
    bytes = new Uint8Array(await new Response(stream).arrayBuffer())
    return ''
  })
  const cost = measureRequestCost()
  await personalExport(event)
  const entries = unzipSync(bytes!)
  const digest = createHash('sha256')
  for (const name of Object.keys(entries).sort()) digest.update(name).update('\0').update(entries[name]!)
  const entryDigests = Object.fromEntries(Object.entries(entries).map(([file, content]) => {
    if (file !== 'learnAssessmentExposures.json') return [file, createHash('sha256').update(content).digest('hex')]
    const rows = JSON.parse(new TextDecoder().decode(content)) as Array<{ _id: string, _creationTime: number }>
    const exposureFacts = rows.map(row => {
      if (storedExposures.has(row._id)) return row
      const { _id, _creationTime, ...fact } = row
      return fact
    })
    return [file, createHash('sha256').update(JSON.stringify(exposureFacts)).digest('hex')]
  }))
  if (!pilotWork) {
    expect(digest.digest('hex')).toBe(devRequests.personalZipSha256)
    ordinaryArchiveEntries = entryDigests
  } else if (pilotWork.registeredIdle) for (const file of new Set([...Object.keys(entryDigests), ...Object.keys(ordinaryArchiveEntries)]))
    expect.soft(entryDigests[file], file).toBe(ordinaryArchiveEntries[file])
  expectPilotWorkResult('personalZip', Object.keys(entries).sort())
  await expectRequestCost('personalZip', cost, 1)
}))

async function seedExportMessage(responses: boolean) {
  disclosure.responses = responses
  const secret = 'fixture_message_export_signing_secret'
  vi.stubEnv('BETTER_AUTH_SECRET', secret)
  const conversationId = await s.owner.mutation(api.conversations.createConversation, { folderId: s.f.folderId, title: 'Ordinary chat' })
  const documentId = await s.t.run(ctx => ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId,
    filename: 'message-export.txt', fileSize: 21, status: 'success' }))
  const content = 'The ordinary source supports this answer.'
  const sources = [{ content: 'Ordinary evidence', score: 0.9, filename: 'message-export.txt' }]
  const provenance = await signMessageProvenance(secret, HELP_OWNER.tokenIdentifier, content, sources,
    [{ kind: 'document', id: documentId }, { kind: 'folder', id: s.f.folderId }])
  if (!provenance) throw new Error('Message fixture unavailable')
  await s.owner.mutation(api.messages.appendMessage, { conversationId, role: 'assistant', content, sources, provenance })
  return content
}

async function readExportMessage() {
  const authorizationId = await authorizeExport(s.owner)
  return await s.owner.query(async ctx => {
    const result = await ctx.runQuery(api.dataExport.getUserDataPage, { collection: 'messages', authorizationId,
      paginationOpts: { numItems: 1, cursor: null } })
    const meta = await ctx.meta.getTransactionMetrics()
    return { result, cost: { ranges: meta.databaseQueries.used, rows: meta.documentsRead.used, writes: 0 } }
  })
}

test.each([false, true])(`${ORDINARY_PARITY_TEST} message export matches the ordinary page budget (responses=%s)`, withSameOwnerPilotWork(async responses => {
  const content = await seedExportMessage(responses)
  if (pilotWork) vi.setSystemTime(Date.now() + 1)
  await addPilotWork()
  const { result, cost } = await readExportMessage()
  expect(result.page).toMatchObject([{ content }])
  const fixture = `messageExport.${responses ? 'responsesOn' : 'responsesOff'}`
  expectPilotWorkResult(fixture, result)
  await expectRequestCost(fixture, cost)
  const baseline = (devRequests.requests as Record<string, Cost>)[fixture]!
  expect(cost.ranges).toBe(baseline.ranges)
  expect(cost.rows).toBe(baseline.rows)
}))

test(`${ORDINARY_PARITY_TEST} documents export across three folders shares one compact range`, withSameOwnerPilotWork(async () => {
  const documentIds = [s.f.documentId, ...await s.t.run(async ctx => {
    const result = []
    for (const index of [1, 2]) {
      const userId = HELP_OWNER.tokenIdentifier
      const folderId = await ctx.db.insert('folders', { userId, name: `Archive folder ${index}`, documentCount: 1 })
      result.push(await ctx.db.insert('documents', { userId, folderId, filename: `Archive file ${index}.txt`, status: 'success', fileSize: 8 }))
    }
    return result
  })]
  await addPilotWork()
  const authorizationId = await authorizeExport(s.owner)
  const { result, cost } = await s.owner.query(async ctx => {
    const result = await ctx.runQuery(api.dataExport.getUserDataPage, { collection: 'documents', authorizationId,
      paginationOpts: { numItems: 8, cursor: null } })
    const meta = await ctx.meta.getTransactionMetrics()
    return { result, cost: { ranges: meta.databaseQueries.used, rows: meta.documentsRead.used, writes: 0 } }
  })
  expect(result).toMatchObject({ isDone: true })
  expect(result.page.map(row => row._id).sort()).toEqual(documentIds.sort())
  const fixture = 'documentExport.threeFolders'
  expectPilotWorkResult(fixture, result)
  await expectRequestCost(fixture, cost, 0, true)
}))

test(`${ORDINARY_PARITY_TEST} personal ZIP shares one scope lookup across 25 folders and both document passes`, withSameOwnerPilotWork(async () => {
  await s.t.run(async ctx => {
    for (let index = 1; index < 25; index++) {
      const userId = HELP_OWNER.tokenIdentifier
      const folderId = await ctx.db.insert('folders', { userId, name: `Archive folder ${index}`, documentCount: 1 })
      await ctx.db.insert('documents', { userId, folderId, filename: `Archive file ${index}.txt`, status: 'success', fileSize: 8 })
    }
  })
  await addPilotWork()
  vi.stubEnv('CONVEX_URL', 'https://test.convex.cloud')
  let bytes: Uint8Array | undefined
  vi.mocked(sendStream).mockImplementationOnce(async (_event, stream) => {
    bytes = new Uint8Array(await new Response(stream).arrayBuffer())
    return ''
  })
  const cost = measureRequestCost()
  await personalExport(event)
  const archive = unzipSync(bytes!)
  const documents = JSON.parse(new TextDecoder().decode(archive['documents.json'])) as Array<{ filename: string }>
  expect(documents).toHaveLength(25)
  expect(documents.filter(row => row.filename.startsWith('Archive file'))).toHaveLength(24)
  await expectRequestCost('personalZip.25Folders', cost, 1)
}), 30_000)

test(`${ORDINARY_PARITY_TEST} personal ZIP shares archive scope across a course and its paged sections`, withSameOwnerPilotWork(async () => {
  await s.t.run(async ctx => {
    const { _id, _creationTime, ...section } = (await ctx.db.get(r.sectionId))!
    for (let order = 1; order < 9; order++) await ctx.db.insert('courseSections', { ...section, order, title: `Section ${order}` })
    await ctx.db.insert('folders', { userId: HELP_OWNER.tokenIdentifier, name: 'Newer empty folder', documentCount: 0 })
  })
  await addPilotWork()
  vi.stubEnv('CONVEX_URL', 'https://test.convex.cloud')
  let bytes: Uint8Array | undefined
  vi.mocked(sendStream).mockImplementationOnce(async (_event, stream) => {
    bytes = new Uint8Array(await new Response(stream).arrayBuffer())
    return ''
  })
  const cost = measureRequestCost()
  await personalExport(event)
  const archive = unzipSync(bytes!)
  const courses = JSON.parse(new TextDecoder().decode(archive['courses.json']))
  const sections = JSON.parse(new TextDecoder().decode(archive['courseSections.json'])) as Array<{ courseId: string, order: number }>
  expect(courses).toEqual([expect.objectContaining({ _id: r.courseId })])
  expect(sections.map(row => row.courseId)).toEqual(Array(9).fill(r.courseId))
  expect(sections.map(row => row.order).sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  const calls = query.mock.calls.filter(([ref]) => getFunctionName(ref) === 'dataExport:getUserDataPage')
  expect(calls.filter(([, args]) => args.collection === 'courses').length).toBeGreaterThanOrEqual(2)
  expect(calls.filter(([, args]) => args.collection === 'courseSections' && args.paginationOpts.cursor)).not.toHaveLength(0)
  expectPilotWorkResult('personalZip.pagedCourse', { courses, sections })
  await expectRequestCost('personalZip.pagedCourse', cost, 1)
}), 30_000)

test('retiring an unused pilot adds no document reads to the ordinary export page', async () => {
  const pilotId = await provisionIdlePilot()
  await s.t.run(async ctx => {
    const userId = HELP_OWNER.tokenIdentifier
    for (const index of [2, 3]) {
      const folderId = await ctx.db.insert('folders', { userId, name: `Export folder ${index}`, documentCount: 1 })
      await ctx.db.insert('documents', { userId, folderId, filename: `export-${index}.txt`, status: 'success', fileSize: 8 })
    }
  })
  const read = async () => {
    const authorizationId = await authorizeExport(s.owner)
    return await s.owner.query(async ctx => {
      const page = await ctx.runQuery(api.dataExport.getUserDataPage, { collection: 'documents', authorizationId, paginationOpts: { cursor: null, numItems: 8 } })
      const metrics = await ctx.meta.getTransactionMetrics()
      return { page, rows: metrics.documentsRead.used, ranges: metrics.databaseQueries.used }
    })
  }
  const ordinary = await read()
  await s.owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId })
  expect(await read()).toEqual(ordinary)
})

test('a reserved folder still refuses chat, retrieval and generation after response capability rollback', async () => {
  await s.t.run(ctx => ctx.db.insert('learnPilotFolderTombstones', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, learningVoidId: s.f.learningVoidId }))
  vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, folderId: s.f.folderId })
  for (const handler of [rag, search, topics, flashcards, quiz]) {
    await expect(handler(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  }
  vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, target: { kind: 'folder', id: s.f.folderId } })
  await expect(general(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(searchDocuments).not.toHaveBeenCalled()
  expect(generateCompletion).not.toHaveBeenCalled()
})

test('off-state Nitro folder chat handles 65 references and classifies the final reference', async () => {
  const { fileIds, pilotFolder } = await s.t.run(async ctx => {
    const pilotFolder = await ctx.db.insert('folders', { userId: HELP_OWNER.tokenIdentifier, name: 'Pilot', documentCount: 1 })
    await ctx.db.insert('learnPilotFolderTombstones', { userId: HELP_OWNER.tokenIdentifier, folderId: pilotFolder })
    const fileIds = [s.f.documentId]
    for (let index = 1; index < 65; index++) fileIds.push(await ctx.db.insert('documents', {
      userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, filename: `source-${index}.txt`, status: 'success', fileSize: 1,
    }))
    return { fileIds, pilotFolder }
  })
  vi.mocked(readBody).mockResolvedValue({ query: 'Explain this fact', model: SERVER_DEFAULT_MODEL,
    folderId: s.f.folderId, scope: { fileIds } })
  expect(await rag(event)).toBeDefined()
  expect(generateCompletion).toHaveBeenCalledOnce()
  expect(mutation).not.toHaveBeenCalled()
  await s.t.run(ctx => ctx.db.patch(fileIds.at(-1)!, { folderId: pilotFolder, pilotScoped: true }))
  await expect(rag(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(generateCompletion).toHaveBeenCalledOnce()
})

test.each([
  ['outline', outline, () => ({ courseId: r.courseId })],
  ['section', section, () => ({ courseId: r.courseId, sectionId: r.sectionId })],
  ['audio interjection', audioInterject, () => ({ overviewId: r.overviewId, insertedAfterTurnIndex: 0, question: 'Explain' })],
] as const)('Nitro %s refuses pilot scope before dispatch', async (_name, handler, args) => {
  await s.t.run(async ctx => {
    await ctx.db.insert('learnPilotFolderTombstones', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, learningVoidId: s.f.learningVoidId })
    await ctx.db.patch(s.f.folderId, { pilotSpaceId: s.f.learningVoidId })
    await ctx.db.patch(r.courseId, { pilotScoped: true })
    await ctx.db.patch(r.overviewId, { pilotScoped: true })
  })
  vi.mocked(getRequestHeader).mockReturnValue('a'.repeat(43))
  vi.mocked(readBody).mockResolvedValue(args())
  await expect(handler(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(generateCompletion).not.toHaveBeenCalled()
  expect(searchDocuments).not.toHaveBeenCalled()
})

test('Nitro audio step returns a terminal denial for pilot scope', async () => {
  await s.t.run(ctx => ctx.db.insert('learnPilotFolderTombstones', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, learningVoidId: s.f.learningVoidId }))
  vi.mocked(getRequestHeader).mockReturnValue('a'.repeat(43))
  vi.mocked(readBody).mockResolvedValue({ jobId: r.jobId, stage: 'prepare' })
  expect(await audioStep(event)).toMatchObject({ ok: false, retryable: false, status: 'denied', reasonCode: 'pilot_space_generation_off' })
  expect(generateCompletion).not.toHaveBeenCalled()
})

test('off-state course generation refuses a pilot task before requesting sources or content', async () => {
  const { taskId } = await s.owner.mutation(api.tasks.create, { folderId: s.f.folderId, type: 'course-section-generation', title: 'Generate section' })
  await s.t.run(ctx => ctx.db.patch(taskId, { pilotScoped: true }))
  vi.mocked(readBody).mockResolvedValue({ courseId: r.courseId, sectionId: r.sectionId, taskId })
  await expect(section(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(searchDocuments).not.toHaveBeenCalled()
  expect(generateCompletion).not.toHaveBeenCalled()
})

test.each([
  ['owner media', ownerMedia, () => r.artifactId],
  ['public media', sharedMedia, () => r.token],
  ['interjection media', interjectionMedia, () => r.interjectionV2Id],
  ['interjection deletion', interjectionDelete, () => r.interjectionV2Id],
  ['section cache', sectionCache, () => r.sectionId],
] as const)('Nitro %s refuses stored pilot scope', async (_name, handler, parameter) => {
  await s.t.run(ctx => ctx.db.insert('learnPilotFolderTombstones', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, learningVoidId: s.f.learningVoidId }))
  vi.mocked(getRouterParam).mockReturnValue(parameter())
  vi.mocked(getQuery).mockReturnValue({ sectionId: r.sectionId })
  await expect(handler(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(fetchMedia).not.toHaveBeenCalled()
})

async function outcome(run: () => Promise<unknown>) {
  try { return { value: await run() } }
  catch (error) { const e = error as { message: string, statusCode?: number, data?: unknown }; return { error: { message: e.message, statusCode: e.statusCode, data: e.data } } }
}

test.each(['files', 'folders'] as const)(`${ORDINARY_PARITY_TEST} scoped RAG %s search keeps the dev search-then-filter order while off`, withSameOwnerPilotWork(async scopeKind => {
  const { outsideId } = await s.t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId: HELP_OWNER.tokenIdentifier, name: 'Other sources', documentCount: 1 })
    const outsideId = await ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId, filename: 'other.txt', fileSize: 1, status: 'success' })
    return { outsideId }
  })
  await addPilotWork()
  const selected = [0, 1, 2, 3].map(index => ({ id: `selected-${index}`, content: `SCOPED_SOURCE_${index}`, score: 0.8,
    attributes: { documentId: s.f.documentId, folderId: s.f.folderId, filename: 'source.txt' } }))
  const outside = { id: 'outside', content: 'OUTSIDE_SOURCE', score: 1, attributes: { documentId: outsideId, filename: 'other.txt' } }
  vi.mocked(searchDocuments).mockImplementation(async params => ({ data: params.filterDocIds ? selected : [outside, ...selected.slice(0, 3)] }))
  vi.mocked(readBody).mockResolvedValue({ query: 'Explain this fact', model: SERVER_DEFAULT_MODEL, folderId: s.f.folderId,
    scope: scopeKind === 'files' ? { fileIds: [s.f.documentId] } : { folderIds: [s.f.folderId] }, max_num_results: 4 })
  const cost = measureRequestCost()
  const result = await outcome(() => rag(event))
  expect(result).toHaveProperty('value')
  const output = { result, searches: vi.mocked(searchDocuments).mock.calls, dispatches: vi.mocked(generateCompletion).mock.calls }
  if (!pilotWork) expectDev(`nitro.rag.scoped.${scopeKind}`, output)
  expectPilotWorkResult(`rag.scoped.${scopeKind}`, output)
  await expectRequestCost(`rag.scoped.${scopeKind}`, cost, scopeKind === 'files' ? 1 : 0)
}))
const handlers = [
  ['flashcards', flashcards, () => ({ folderId: s.f.folderId })],
  ['topics', topics, () => ({ folderId: s.f.folderId })],
  ['quiz', quiz, () => ({ folderId: s.f.folderId })],
  ['outline', outline, () => ({ courseId: r.courseId })],
  ['section', section, () => ({ courseId: r.courseId, sectionId: r.sectionId })],
  ['general', general, () => ({ query: 'Question', model: SERVER_DEFAULT_MODEL })],
  ['rag', rag, () => ({ query: 'Question', model: SERVER_DEFAULT_MODEL, folderId: s.f.folderId })],
  ['search', search, () => ({ query: 'Question', folderId: s.f.folderId })],
] as const

test.each(handlers)(`${ORDINARY_PARITY_TEST} real %s handler retains dev generation and return shape with the capability off`, withSameOwnerPilotWork(async (name, handler, args) => {
  if (name === 'outline') await s.t.run(ctx => ctx.db.patch(r.courseId, { status: 'generating' }))
  await addPilotWork()
  vi.mocked(readBody).mockResolvedValue({ ...args(), legacyClientField: true })
  const cost = measureRequestCost()
  const result = await outcome(() => handler(event))
  expect(result).toHaveProperty('value')
  if (!pilotWork) expectDev(`nitro.${name}.success`, result)
  expectPilotWorkResult(`${name}.success`, result)
  await expectRequestCost(`${name}.success`, cost, name === 'general' ? 0 : 1)
  expect(generateCompletion).toHaveBeenCalledTimes(name === 'search' ? 0 : name === 'section' ? 3 : 1)
  expect((await s.exposures()).filter(row => row.purpose === 'teaching')).toEqual([])
}))

test(`${ORDINARY_PARITY_TEST} off-state quiz wizard generation checks its folder and task in one compact range`, withSameOwnerPilotWork(async () => {
  const { taskId } = await s.owner.mutation(api.tasks.create, { folderId: s.f.folderId, type: 'quiz-generation', title: 'Generating quiz' })
  await addPilotWork()
  vi.mocked(readBody).mockResolvedValue({ folderId: s.f.folderId, taskId, questionCount: 8, questionTypes: ['multiple-choice'],
    difficulty: 'medium', language: 'en' })
  const cost = measureRequestCost()
  const result = await quiz(event)
  expect(result).toMatchObject({ taskId, quizId: expect.any(String), title: 'Generated teaching', questionCount: 1 })
  expectPilotWorkResult('quizWizard', result)
  expect(generateCompletion).toHaveBeenCalledOnce()
  await expectRequestCost('quizWizard', cost, 1)
  if (!recordingOrdinaryParity) expect(query).toHaveBeenCalledExactlyOnceWith(api.learnV2PilotSpaces.assertRouteTarget, {
    references: [], targets: [{ table: 'folders', id: s.f.folderId }, { table: 'tasks', id: taskId }],
  })
}))

async function pendingQuizAssessment() {
  const writeSecret = 'synthetic-quiz-assessment-secret-0000000'
  vi.stubEnv('QUIZ_ASSESSMENT_WRITE_SECRET', writeSecret)
  vi.stubEnv('QUIZ_GRADING_MODE', '')
  vi.mocked(useRuntimeConfig).mockReturnValue({ learningDecisionMode: 'advisory', quizAssessmentWriteSecret: writeSecret,
    public: { convex: { url: 'https://test.convex.cloud' } } } as never)
  const { quizId } = await s.owner.mutation(api.quizzes.createWithQuestions, { folderId: s.f.folderId, title: 'ATP', language: 'en', questions: [{
    order: 0, question: 'What does ATP do?', type: 'free-response', correctAnswer: 'It transfers energy.',
    sourceDocumentId: s.f.documentId, sourceChunkContent: 'ATP transfers energy between reactions.',
  }] })
  const detail = await s.owner.query(api.quizzes.getWithQuestions, { id: quizId })
  const submitted = await s.owner.mutation(api.quizzes.submitAttempt, { quizId, answers: [{
    questionId: detail!.questions[0]!._id, response: 'It carries energy between reactions.',
  }] })
  if (!('attemptId' in submitted)) throw new Error('Expected submitted quiz attempt')
  const { attemptId } = submitted
  const assessment = () => s.t.run(ctx => ctx.db.query('quizAnswerAssessments').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).unique())
  expect(await assessment()).toMatchObject({ status: 'pending' })
  return { quizId, attemptId, assessment }
}

test(`${ORDINARY_PARITY_TEST} off-state quiz assessment claims and records a pending assessment with dev read counts`, withSameOwnerPilotWork(async () => {
  const { attemptId, assessment } = await pendingQuizAssessment()
  await addPilotWork()
  evaluateTypedDecision.mockReset().mockImplementation(async (_event, { items }) => ({
    status: 'completed', provider: 'laya', modelRevision: 'fixture', decisions: items.map((item: { id: string }) => ({ id: item.id,
      label: 'fully_correct', confidence: 0.9, probabilities: { fully_correct: 0.9, partially_correct: 0.05, incorrect: 0.025, uncertain: 0.025 } })),
  }))
  vi.mocked(readBody).mockResolvedValue({ attemptId })
  const cost = measureRequestCost()
  await expect(quizAssess(event)).resolves.toEqual({ status: 'completed' })
  expect(await assessment()).toMatchObject({ status: 'available', label: 'fully_correct', attemptCount: 1 })
  expect(mutation.mock.calls.map(([reference]) => getFunctionName(reference))).toEqual(['quizAnswerAssessments:claimBatch', 'quizAnswerAssessments:recordAvailable'])
  await expectRequestCost('quizAssessment', cost, 1)
}))

test(`${ORDINARY_PARITY_TEST} off-state advisory assessment queues a deleted attempt as on pinned dev`, withSameOwnerPilotWork(async () => {
  const { quizId, attemptId, assessment } = await pendingQuizAssessment()
  await s.owner.mutation(api.quizzes.deleteQuiz, { quizId })
  await s.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await s.t.run(ctx => ctx.db.get(attemptId))).toBeNull()
  expect(await assessment()).toBeNull()
  await addPilotWork()
  evaluateTypedDecision.mockReset()
  vi.mocked(readBody).mockResolvedValue({ attemptId })
  const waitUntil = vi.fn((task: Promise<unknown>) => { void task.catch(() => undefined) })
  const expected = devRequests.requestResults.quizAssessmentAfterDeletion
  await expect(quizAssess({ context: { ...eventContext, waitUntil } } as never)).resolves.toEqual(expected.response)
  expect(waitUntil).toHaveBeenCalledTimes(expected.waitUntilCalls)
  await expect(waitUntil.mock.calls[0]![0]).rejects.toThrow(expected.queuedError)
  expect(evaluateTypedDecision).not.toHaveBeenCalled()
  expect(mutation).not.toHaveBeenCalled()
  if (recordingOrdinaryParity || pilotWork?.registeredIdle) recordOrdinaryParityCase('http:quizAssessmentAfterDeletion')
}))

test.each(['outline', 'section'] as const)(`${ORDINARY_PARITY_TEST} real %s handler supports the dev 65-source course`, withSameOwnerPilotWork(async name => {
  await s.t.run(async ctx => {
    for (let index = 1; index <= 64; index++) await ctx.db.insert('courseSourceDocs', { userId: HELP_OWNER.tokenIdentifier, courseId: r.courseId, folderId: s.f.folderId, documentId: s.f.documentId })
  })
  if (name === 'outline') await s.t.run(ctx => ctx.db.patch(r.courseId, { status: 'generating' }))
  await addPilotWork()
  vi.mocked(readBody).mockResolvedValue({ courseId: r.courseId, sectionId: r.sectionId })
  const cost = measureRequestCost()
  const result = await outcome(() => (name === 'outline' ? outline : section)(event))
  expect(result).toHaveProperty('value')
  if (!pilotWork) expectDev(`nitro.${name}.65sources`, result)
  expectPilotWorkResult(`${name}.65sources`, result)
  await expectRequestCost(`${name}.65sources`, cost, 1)
}))

test(`${ORDINARY_PARITY_TEST} off-state course generation completes the section task with one compact range`, withSameOwnerPilotWork(async () => {
  await s.t.run(ctx => ctx.db.patch(r.sectionId, { status: 'locked' }))
  const { taskId } = await s.owner.mutation(api.courses.startCourse, { courseId: r.courseId })
  await addPilotWork()
  vi.mocked(readBody).mockResolvedValue({ courseId: r.courseId, sectionId: r.sectionId, taskId })
  const cost = measureRequestCost()
  await expect(section(event)).resolves.toMatchObject({ sectionId: r.sectionId, status: 'ready', blockCount: 3 })
  expect(await s.t.run(ctx => ctx.db.get(taskId))).toHaveProperty('status', 'completed')
  await expectRequestCost('section.task', cost, 1)
}))

test.each(handlers)('real %s handler retains dev missing-field HTTP errors', async (name, handler) => {
  vi.mocked(readBody).mockResolvedValue({})
  expectDev(`nitro.${name}.missing`, await outcome(() => handler(event)))
})

test.each(handlers)('real %s handler retains dev storage configuration requirements', async (name, handler, args) => {
  vi.mocked(readBody).mockResolvedValue(args())
  const noToken = { context: {} } as never
  expectDev(`nitro.${name}.noClient`, await outcome(() => handler(noToken)))
})

test.each([['generate', audioGenerate], ['interject', audioInterject], ['step', audioStep]] as const)('real audio %s handler retains dev request errors', async (name, handler) => {
  vi.mocked(readBody).mockResolvedValue({})
  expectDev(`nitro.audio.${name}.missing`, await outcome(() => handler(event)))
})

test.each(['general', 'rag'] as const)('real %s handler preserves raw dev citation text', async name => {
  vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, folderId: s.f.folderId })
  vi.mocked(generateCompletion).mockResolvedValue({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: 'Answer [Source 1: retained citation]' } }] })
  expectDev(`nitro.${name}.rawText`, await outcome(() => (name === 'general' ? general : rag)(event)))
})

const ragWorkflows = [false, true].flatMap(responses => [false, true].flatMap(stream =>
  [false, true].map(scoped => ({ responses, stream, scoped }))))

async function runRagWorkflow({ responses, stream, scoped, files }: typeof ragWorkflows[number] & { files?: boolean }, beforeSecondChunk?: () => Promise<unknown>) {
  disclosure.responses = responses
  vi.stubEnv('BETTER_AUTH_SECRET', 'fixture_signing_secret_for_rag_parity')
  vi.mocked(getRequestHeader).mockReturnValue('rag_admission_fixture_123456')
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'cancelled' }))
  await addPilotWork()
  const pin = { documentId: s.f.documentId, folderId: s.f.folderId, filename: 'source.txt', contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' }
  vi.mocked(searchDocuments).mockResolvedValue({ data: [0, 1, 2].map(index => ({ id: `chunk-${index}`, content: 'SOURCE_CONTENT', score: 0.9, attributes: pin })) })
  vi.mocked(generateCompletion).mockResolvedValue({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: 'Answer from the source [1]' } }] })
  vi.mocked(generateCompletionStream).mockImplementation(async () => {
    const parts = ['Answer ', 'from the ', 'source [1]']
    return new ReadableStream({ async pull(controller) {
      if (parts.length === 2) await beforeSecondChunk?.()
      const content = parts.shift()
      if (!content) return controller.close()
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`))
    } }, { highWaterMark: 0 })
  })
  vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, stream, folderId: s.f.folderId,
    ...(files ? { scope: { fileIds: [s.f.documentId] } } : scoped ? { scope: { folderIds: [s.f.folderId] } } : {}) })
  const cost = measureRequestCost()
  const result = await rag(event)
  const fixture = `rag.${files ? 'files' : scoped ? 'scoped' : 'folder'}.${stream ? 'stream' : 'answer'}.${responses ? 'responsesOn' : 'responsesOff'}`
  return { fixture, cost, result }
}

test.each(ragWorkflows)(`${ORDINARY_PARITY_TEST} real RAG success matches dev (responses=$responses stream=$stream scoped=$scoped)`, withSameOwnerPilotWork(async workflow => {
  const { fixture, cost, result } = await runRagWorkflow(workflow)
  expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe((devRequests.ragSha256 as Record<string, string>)[fixture])
  await expectRequestCost(fixture, cost, workflow.responses ? 0 : 1)
}))

async function provisionIdlePilot() {
  return await provisionParityPilot(s.t, HELP_OWNER.tokenIdentifier, s.f.rows.learnAssessmentCatalogs, disclosure)
}

test.each(ragWorkflows)('real RAG matches dev with an idle registered pilot (responses=$responses stream=$stream scoped=$scoped)', async workflow => {
  await provisionIdlePilot()
  const { fixture, cost, result } = await runRagWorkflow(workflow)
  expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe((devRequests.ragSha256 as Record<string, string>)[fixture])
  const baseline = (devRequests.requests as Record<string, Cost>)[fixture]!
  const savings = (ordinarySavings.http as Record<string, ParitySavings>)[fixture]
  expect(cost).toEqual({
    ...baseline,
    ranges: baseline.ranges - (savings?.ranges ?? 0) + Number(!workflow.responses && !workflow.scoped),
    rows: baseline.rows - (savings?.rows ?? 0),
  })
})

test.each([false, true])(`${ORDINARY_PARITY_TEST} responses-on explicit-file RAG stays within the idle-pilot request budget (stream=%s)`, withSameOwnerPilotWork(async stream => {
  const { fixture, cost, result } = await runRagWorkflow({ responses: true, stream, scoped: true, files: true })
  expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe((devRequests.ragSha256 as Record<string, string>)[fixture])
  await expectRequestCost(fixture, cost, 1, true)
}))

test.each([false, true])('responses-off RAG reuses file scope across folders with an idle pilot (stream=%s)', async stream => {
  const folderId = await s.owner.mutation(api.folders.createFolder, { name: 'Ordinary chat context' })
  const run = async () => {
    vi.mocked(getRequestHeader).mockReturnValue('rag_admission_fixture_123456')
    vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, stream, folderId, scope: { fileIds: [s.f.documentId] } })
    vi.mocked(generateCompletionStream).mockImplementation(async () => new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Answer [1]"}}]}\n\n'))
      controller.close()
    } }))
    const cost = measureRequestCost()
    const result = await rag(event)
    return { result, cost }
  }
  const before = await run()
  await provisionIdlePilot()
  const after = await run()
  expect(after.result).toEqual(before.result)
  expect(after.cost).toEqual(before.cost)
  await expectRequestCost('rag.scoped.files', after.cost, 1)
})

test('quiz generation refuses an idle pilot folder when the wizard includes an ordinary task', async () => {
  const spaceId = await provisionIdlePilot()
  const folderId = (await s.t.run(ctx => ctx.db.get(spaceId)))!.folderId
  const { taskId } = await s.owner.mutation(api.tasks.create, { folderId: s.f.folderId, type: 'quiz-generation', title: 'Quiz' })
  vi.mocked(readBody).mockResolvedValue({ folderId, taskId, model: SERVER_DEFAULT_MODEL, topics: ['Topic'] })
  await expect(quiz(event)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
  expect(generateCompletion).not.toHaveBeenCalled()
})

test('ordinary Void listing reuses access authority with a registered idle pilot', async () => {
  const run = async () => {
    const cost = measureRequestCost()
    const { page, isDone } = await query(api.learnV2Lifecycle.listLearningVoids, { paginationOpts: { cursor: null, numItems: 8 } })
    return { page, isDone, cost }
  }
  const before = await run()
  expect(before.page).toHaveLength(1)
  await provisionIdlePilot()
  expect(await run()).toEqual(before)
})

test('Void listing resumes on the index that issued each cursor', async () => {
  const folderId = await s.owner.mutation(api.folders.createFolder, { name: 'Second ordinary Void' })
  const { _id: learningVoidId } = await s.owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId, title: 'Second ordinary Void', idempotencyKey: 'second-ordinary-void',
  })
  const read = (cursor: string | null, numItems = 1) =>
    s.owner.query(api.learnV2Lifecycle.listLearningVoids, { paginationOpts: { cursor, numItems } })
  const legacy = await read(null)
  expect(legacy.page.map(row => row._id)).toEqual([s.f.learningVoidId])
  expect(legacy.isDone).toBe(false)

  await provisionIdlePilot()
  const scoped = await read(null)
  expect(scoped.page).toEqual(legacy.page)
  expect(scoped.continueCursor).not.toBe(legacy.continueCursor)
  for (const cursor of [legacy.continueCursor, scoped.continueCursor]) {
    const page = await read(cursor, 8)
    expect(page.page.map(row => row._id)).toEqual([learningVoidId])
    expect(page.isDone).toBe(true)
  }
})

test.each([false, true])('RAG checks live source authority before returning each stream chunk (explicit files=%s)', async files => {
  const sent: string[] = []
  vi.mocked(sendStream).mockImplementationOnce(async (_event, stream) => {
    const reader = (stream as ReadableStream<Uint8Array>).getReader()
    while (true) {
      const part = await reader.read()
      if (part.done) return sent.join('')
      sent.push(new TextDecoder().decode(part.value))
    }
  })
  await expect(runRagWorkflow({ responses: true, scoped: files, stream: true, files }, () =>
    s.owner.mutation(api.documents.deleteDocument, { id: s.f.documentId }))).rejects.toMatchObject({ statusCode: 502 })
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain('Answer ')
})

test.each(['provider', 'stream', 'streamPartial'] as const)('real rag handler preserves dev %s failures', async mode => {
  vi.mocked(readBody).mockResolvedValue({ query: 'Question', model: SERVER_DEFAULT_MODEL, folderId: s.f.folderId, stream: mode !== 'provider' })
  const error = Object.assign(new Error('Fixture provider failure'), { statusCode: 429 })
  vi.mocked(generateCompletion).mockRejectedValue(error)
  vi.mocked(generateCompletionStream).mockImplementation(async () => {
    if (mode === 'stream') throw error
    return new ReadableStream({ pull(controller) { controller.error(error) } })
  })
  expectDev(`nitro.rag.${mode}.error`, await outcome(() => rag(event)))
})

test.each([false, true])(`${ORDINARY_PARITY_TEST} real flashcard publication retains dev task requirement task=%s`, withSameOwnerPilotWork(async task => {
  const taskId = await s.t.run(async ctx => { const id = (await ctx.db.get(r.jobId))!.taskId; await ctx.db.patch(id, { type: 'flashcards-generation', status: 'running' }); return id })
  await addPilotWork()
  vi.mocked(readBody).mockResolvedValue({ folderId: s.f.folderId, roomId: r.roomId, ...(task ? { taskId } : {}) })
  const cost = measureRequestCost()
  const result = await outcome(() => flashcards(event))
  expect(result).toHaveProperty('value')
  if (!pilotWork) expectDev(`nitro.flashcards.room.task${task}`, result)
  expectPilotWorkResult(`flashcards.room.task${task}`, result)
  await expectRequestCost(`flashcards.room.task${task}`, cost, 1)
}))

test.each(['flashcards', 'quiz'] as const)('real %s handler retains dev output above the requested count', async name => {
  const cards = Array.from({ length: 7 }, (_, index) => ({ order: index, front: `Term ${index}`, back: 'Definition', sourceIndex: 0 }))
  const questions = Array.from({ length: 7 }, (_, index) => ({ order: index, question: `Question ${index}`, type: 'multiple-choice', options: ['A', 'B', 'C', 'D'], correctAnswer: 'A', explanation: 'Explanation', sourceIndex: 0 }))
  vi.mocked(generateCompletion).mockResolvedValue({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: JSON.stringify({ title: 'Generated teaching', cards, questions }) } }] })
  vi.mocked(readBody).mockResolvedValue({ folderId: s.f.folderId, cardCount: 6, questionCount: 6 })
  const result = await outcome(() => (name === 'flashcards' ? flashcards : quiz)(event))
  expect(result).toHaveProperty('value')
  expectDev(`nitro.${name}.oversize`, result)
})

test.each([false, true])(`${ORDINARY_PARITY_TEST} real audio generate handler retains the completed legacy job result with responses=%s`, withSameOwnerPilotWork(async (responses: boolean) => {
  await enableOrdinaryAudioResponses(responses)
  await addPilotWork()
  const { deriveAudioOverviewJobCapability, hashAudioOverviewJobCapability } = await import('../utils/audio-overview-job-auth')
  const taskId = await s.t.run(async ctx => (await ctx.db.get(r.jobId))!.taskId)
  const key = `legacy_${taskId}`
  const capability = await deriveAudioOverviewJobCapability('fixture-job-secret', HELP_OWNER.tokenIdentifier, key)
  const capabilityHash = await hashAudioOverviewJobCapability(capability)
  await s.t.run(ctx => ctx.db.patch(r.jobId, { capabilityHash }))
  vi.mocked(readBody).mockResolvedValue({ taskId })
  const cost = measureRequestCost()
  const result = await outcome(() => audioGenerate(event))
  expect(result).toHaveProperty('value')
  if (responses) await expectEnabledAudioParity('audio.generate.legacy', result, cost)
  else {
    if (!pilotWork) expectDev('nitro.audio.generate.legacy', result)
    await expectRequestCost('audio.generate.legacy', cost, 1)
  }
  expect(generateCompletion).not.toHaveBeenCalled()
}))

async function audioLaunch(mode: 'folder' | 'explicit', responses = false) {
  const { folderId, roomId, documentId } = await s.t.run(async ctx => {
    const userId = HELP_OWNER.tokenIdentifier
    const sourceRevision = `sha256:${'a'.repeat(64)}`
    let { folderId, documentId } = s.f
    if (responses) {
      const { _id, _creationTime, ...document } = (await ctx.db.get(documentId))!
      folderId = await ctx.db.insert('folders', { userId, name: 'Unrelated audio', documentCount: 1 })
      documentId = await ctx.db.insert('documents', { ...document, folderId, sourceRevision })
    } else await ctx.db.patch(documentId, { sourceRevision })
    const roomId = await ctx.db.insert('audioOverviewRooms', { userId, folderId,
      title: 'New Audio Overview', createdAt: Date.now(), updatedAt: Date.now() })
    return { folderId, roomId, documentId }
  })
  const launch = vi.fn(async () => Response.json({ accepted: true }, { status: 202 }))
  const launchEvent = { context: { ...eventContext, cloudflare: { env: { AUDIO_OVERVIEW_WORKFLOW: { fetch: launch } } } } } as never
  const body = { folderId, roomId,
    scope: mode === 'explicit' ? { mode, documentIds: [documentId] } : { mode },
    preferences: { lengthMinutes: 5, complexity: 'beginner' }, hostNames: { hostA: 'Maya', hostB: 'Leo' }, idempotencyKey: 'fresh_audio_request_123456' }
  return { body, launch, launchEvent }
}

test.each([
  ['folder', false], ['explicit', false], ['folder', true], ['explicit', true],
] as const)(`${ORDINARY_PARITY_TEST} ordinary audio launches from a fresh %s reservation with responses=%s within the pinned request budget`, withSameOwnerPilotWork(async (mode, responses) => {
  disclosure.responses = responses
  const { body, launch, launchEvent } = await audioLaunch(mode, responses)
  await addPilotWork()
  if (responses) vi.mocked(getRequestHeader).mockReturnValue('audio_admission_fixture_123456')
  vi.mocked(readBody).mockResolvedValue(body)
  const cost = measureRequestCost()
  const result = await audioGenerate(launchEvent)
  expect(result).toMatchObject({ accepted: true, status: 'accepted', duplicate: false, quota: { used: 1 } })
  expect(setResponseStatus).toHaveBeenCalledWith(launchEvent, 202)
  expect(launch).toHaveBeenCalledOnce()
  const fixture = responses ? `${mode}.responsesOn` : mode
  if (!pilotWork) expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe((devRequests.audioLaunchSha256 as Record<string, string>)[fixture])
  expectPilotWorkResult(`audio.generate.${fixture}`, result)
  await expectRequestCost(`audio.generate.${fixture}`, cost, 1, !responses)
  if (!responses) {
    expect(query).not.toHaveBeenCalled()
    expect(mutation).toHaveBeenCalledOnce()
  }
}))

test.each(['destination', 'explicit source', 'secondary task', 'adopted task', 'reserved job'] as const)(
  'audio reservation refuses a pilot %s before starting the workflow', async target => {
    const { body, launch, launchEvent } = await audioLaunch(target === 'explicit source' ? 'explicit' : 'folder')
    vi.mocked(readBody).mockResolvedValue(body)
    const existing = target === 'reserved job' ? await audioGenerate(launchEvent) : null
    launch.mockClear()
    const taskId = await s.t.run(async ctx => {
      const userId = HELP_OWNER.tokenIdentifier
      const folderId = target === 'destination' ? body.folderId : await ctx.db.insert('folders', { userId, name: 'Pilot folder', documentCount: 0 })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId: s.f.learningVoidId })
      await ctx.db.patch(folderId, { pilotSpaceId: s.f.learningVoidId })
      if (existing) await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'audioOverviewJobs', rowId: existing.jobId, deleted: false })
      if (target === 'explicit source') await ctx.db.patch(s.f.documentId, { folderId })
      if (target !== 'secondary task' && target !== 'adopted task') return undefined
      const prior = (await ctx.db.get(r.jobId))!
      await ctx.db.patch(prior.taskId, { folderId })
      if (target === 'adopted task') {
        const { deriveAudioOverviewJobCapability, hashAudioOverviewJobCapability } = await import('../utils/audio-overview-job-auth')
        const capability = await deriveAudioOverviewJobCapability('fixture-job-secret', userId, `legacy_${prior.taskId}`)
        await ctx.db.patch(prior._id, { capabilityHash: await hashAudioOverviewJobCapability(capability) })
      }
      return prior.taskId
    })
    vi.mocked(readBody).mockResolvedValue(target === 'adopted task' ? { taskId } : { ...body, ...(taskId ? { taskId } : {}) })
    await expect(audioGenerate(launchEvent)).rejects.toMatchObject({ statusCode: 403, data: { code: 'pilot_space_generation_off' } })
    expect(launch).not.toHaveBeenCalled()
  },
)

test.each([false, true])(`${ORDINARY_PARITY_TEST} real audio interject handler retains a ready answer with responses=%s`, withSameOwnerPilotWork(async (responses: boolean) => {
  await enableOrdinaryAudioResponses(responses)
  await addPilotWork()
  const key = 'fixture_interjection_key'
  const { AUDIO_OVERVIEW_PROFILE_CURRENT: profile } = await import('../../shared/audio-overview-profile')
  await s.t.run(async ctx => {
    const row = (await ctx.db.get(r.interjectionV2Id))!
    await ctx.db.patch(row._id, { idempotencyKey: key })
    await ctx.db.patch(row.episodeId, { audioProfileId: profile.id, audioProfileVersion: String(profile.version), renderer: profile.renderer, hostAVoice: profile.hostA.voiceName, hostBVoice: profile.hostB.voiceName })
  })
  vi.mocked(getRequestHeader).mockReturnValue(key)
  vi.mocked(readBody).mockResolvedValue({ overviewId: r.overviewId, insertedAfterTurnIndex: 0, question: 'My own question' })
  const cost = measureRequestCost()
  const result = await outcome(() => audioInterject(event))
  expect(result).toHaveProperty('value')
  if (responses) await expectEnabledAudioParity('audio.interject.ready', result, cost, true)
  else {
    if (!pilotWork) expectDev('nitro.audio.interject.ready', result)
    await expectRequestCost('audio.interject.ready', cost, 1)
  }
  expect(generateCompletion).not.toHaveBeenCalled()
}))

test.each([false, true])(`${ORDINARY_PARITY_TEST} audio interjection reserves, scripts and renders with responses=%s and dev read counts`, withSameOwnerPilotWork(async (responses: boolean) => {
  await enableOrdinaryAudioResponses(responses)
  await addPilotWork()
  const profile = AUDIO_OVERVIEW_PROFILE_CURRENT
  await s.t.run(async ctx => {
    const row = (await ctx.db.get(r.interjectionV2Id))!
    await ctx.db.patch(row.episodeId, { audioProfileId: profile.id, audioProfileVersion: String(profile.version), renderer: profile.renderer, hostAVoice: profile.hostA.voiceName, hostBVoice: profile.hostB.voiceName })
  })
  const source = 'ATP transfers energy between reactions.'
  vi.mocked(searchDocuments).mockResolvedValue({ data: [{ id: 'source-chunk', content: source, score: 1,
    attributes: { documentId: s.f.documentId, contentHash: 'a'.repeat(64), sourceRevision: 'source.r1' } }] })
  const utterances = ['host_a', 'host_b'].map((speaker, index) => ({ speaker, text: source, claimId: `claim-${index}`, claimText: source,
    sourceIds: ['source'], evidenceQuotes: [{ sourceId: 'source', quote: source }], emotionalIntent: 'helpful', deliveryIntent: 'clear' }))
  vi.mocked(generateCompletion).mockImplementation(async ({ messages }) => {
    const verification = messages[0]?.content.includes('source-grounding verifier')
    const payload = verification ? { version: CLAIM_ENTAILMENT_VERSION, decisions:
      (JSON.parse(String(messages[1]?.content)).utterances as SpokenUtteranceEntailmentInput[]).map(row => ({ utteranceId: row.utteranceId,
        claimIds: row.claims.map(claim => claim.claimId), decision: 'entailed', reason: 'Directly stated.' })) } : { utterances }
    return { model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: JSON.stringify(payload) } }] }
  })
  const render = vi.fn(async (request: Request) => {
    const { jobId, interjectionId, idempotencyKey } = await request.json() as { jobId: string, interjectionId: string, idempotencyKey: string }
    const artifact = { objectKey: `audio-overviews/jobs/${jobId}/interjections/${interjectionId}.wav`, checksumSha256: 'c'.repeat(64), byteLength: 48044,
      contentType: 'audio/wav', durationMs: 1000 }
    fetchMedia.mockResolvedValue(new Response(null, { headers: { 'content-length': String(artifact.byteLength), 'content-type': artifact.contentType,
      'x-amz-meta-durationms': String(artifact.durationMs), 'x-amz-meta-checksumsha256': artifact.checksumSha256,
      'x-amz-meta-interjectionid': interjectionId, 'x-amz-meta-idempotencykey': idempotencyKey } }))
    return Response.json({ artifact })
  })
  const audioEvent = { context: { ...eventContext, cloudflare: { env: { AUDIO_OVERVIEW_WORKFLOW: { fetch: render } } } } } as never
  vi.mocked(readBody).mockResolvedValue({ overviewId: r.overviewId, insertedAfterTurnIndex: 0, question: 'How is energy transferred?' })
  const cost = measureRequestCost()
  const response = await audioInterject(audioEvent)
  expect(response).toMatchObject({ schemaVersion: 2, artifactId: expect.any(String), totalDurationMs: 1000, utterances: [expect.objectContaining({ text: source }), expect.objectContaining({ text: source })] })
  expect(render).toHaveBeenCalledOnce()
  expect(generateCompletion).toHaveBeenCalledTimes(2)
  expect(mutation.mock.calls.map(([reference]) => getFunctionName(reference)).filter(name => !name.startsWith('learnV2Assistance:') && !name.endsWith(':getForOwnerDelivery')))
    .toEqual(['reserve', 'claimScripting', 'startRendering', 'claimRenderingAttempt', 'publish'].map(name => `audioOverviewInterjectionsV2:${name}`))
  if (responses) await expectEnabledAudioParity('audioInterjection', response, cost)
  else {
    expectPilotWorkResult('audioInterjection', response)
    await expectRequestCost('audioInterjection', cost, 1)
  }
}))

async function audioWorkerCapability() {
  const { hashAudioOverviewJobCapability } = await import('../utils/audio-overview-job-auth')
  const capability = 'a'.repeat(43)
  const capabilityHash = await hashAudioOverviewJobCapability(capability)
  await s.t.run(ctx => ctx.db.patch(r.jobId, { capabilityHash }))
  vi.mocked(getRequestHeader).mockReturnValue(capability)
}

test.each([false, true])(`${ORDINARY_PARITY_TEST} real audio step handler retains the existing workflow plan with responses=%s`, withSameOwnerPilotWork(async (responses: boolean) => {
  await enableOrdinaryAudioResponses(responses)
  await addPilotWork()
  await audioWorkerCapability()
  vi.mocked(readBody).mockResolvedValue({ jobId: r.jobId, stage: 'prepare', ...(!responses ? { legacyWorkerField: true } : {}) })
  const cost = measureRequestCost(s.t)
  const result = await outcome(() => audioStep(event))
  expect(result).toHaveProperty('value.ok', true)
  if (responses) await expectEnabledAudioParity('audio.step.existing', result, cost)
  else {
    if (!pilotWork) expectDev('nitro.audio.step.existing', result)
    await expectRequestCost('audio.step.existing', cost, 1)
  }
  expect(generateCompletion).not.toHaveBeenCalled()
}))

type AudioReplayStage = 'scene-context' | 'claim-render' | 'commit-scene' | 'publish' | 'align' | 'fail'
const audioReplayStages: AudioReplayStage[] = ['scene-context', 'claim-render', 'commit-scene', 'publish', 'align', 'fail']

async function audioReplay(stage: AudioReplayStage) {
  await audioWorkerCapability()
  const profile = AUDIO_OVERVIEW_PROFILE_CURRENT
  const format = { model: profile.model, audioProfileId: profile.id, audioProfileVersion: String(profile.version), format: profile.format }
  const { sceneId, sceneArtifact, finalArtifact, alignmentId } = await s.t.run(async ctx => {
    const job = (await ctx.db.get(r.jobId))!
    const scene = (await ctx.db.query('audioOverviewScenes').withIndex('by_jobId_and_order', q => q.eq('jobId', job._id).eq('order', 0)).unique())!
    const { _id, _creationTime, ...final } = (await ctx.db.get(r.artifactId))!
    const sceneArtifact = { r2Key: `audio-overviews/jobs/${job._id}/scenes/0/attempts/1.pcm`, sha256: 'b'.repeat(64),
      sceneId: scene._id, sceneOrder: 0, attempt: 1, contentType: 'audio/L16;codec=pcm;rate=24000', byteLength: 48000, durationMs: 1000, ...format }
    const finalArtifact = { r2Key: `audio-overviews/jobs/${job._id}/final/episode.wav`, sha256: final.checksumSha256,
      contentType: 'audio/wav', byteLength: 48044, pcmByteLength: 48000, sceneCount: 1, manifestSha256: 'c'.repeat(64), durationMs: 1000, ...format }
    if (stage === 'scene-context' || stage === 'claim-render' || stage === 'commit-scene') {
      await ctx.db.patch(job._id, { status: 'running', stage: 'synthesizing', budgetDebitKeys: ['script', 'scene:0:1'] })
      await ctx.db.patch(job.taskId, { status: 'running' })
    }
    if (stage === 'commit-scene') {
      const artifactId = await ctx.db.insert('audioOverviewAudioArtifacts', { ...final, kind: 'scene', sceneId: scene._id,
        objectKey: sceneArtifact.r2Key, checksumSha256: sceneArtifact.sha256, container: 'pcm', byteLength: sceneArtifact.byteLength, contentType: sceneArtifact.contentType })
      await ctx.db.patch(scene._id, { audioArtifactId: artifactId, durationMs: sceneArtifact.durationMs })
    }
    let alignmentId
    if (stage === 'publish' || stage === 'align') {
      await ctx.db.patch(r.artifactId, { objectKey: finalArtifact.r2Key })
      alignmentId = await ctx.db.insert('audioOverviewAlignments', { userId: job.userId, jobId: job._id, episodeId: final.episodeId,
        artifactId: r.artifactId, status: 'ready', segmentCount: 0, createdAt: Date.now(), updatedAt: Date.now() })
      await ctx.db.patch(final.episodeId, { alignmentId })
    }
    return { sceneId: scene._id, sceneArtifact, finalArtifact, alignmentId }
  })
  const common = { jobId: r.jobId, stage }
  if (stage === 'scene-context') return { body: { ...common, sceneOrder: 0 }, expected: { cancelled: false, scene: { sceneId } } }
  if (stage === 'claim-render') return { body: { ...common, sceneOrder: 0, attempt: 1 }, expected: { allowed: true, duplicate: true } }
  if (stage === 'commit-scene') return { body: { ...common, sceneOrder: 0, artifact: sceneArtifact, qualityGate: {
    version: 'audio-overview-quality-gate.v2', decision: 'accepted', checks: [], metrics: { durationMs: 1000, expectedDurationMs: 1000,
      silenceRatio: 0, clippingRatio: 0, spokenDirections: [], transcriptDivergence: 0, transcriptDivergenceThreshold: 0.2 },
  } }, expected: { duplicate: true, cancelled: false } }
  if (stage === 'publish') return { body: { ...common, artifact: finalArtifact }, expected: { duplicate: true, cancelled: false, artifactId: r.artifactId, alignmentId } }
  if (stage === 'align') return { body: common, expected: { skipped: true } }
  return { body: { ...common, error: 'Replay of a failure notification' }, expected: { changed: false } }
}

test.each(audioReplayStages.flatMap(stage => [false, true].map(responses => [stage, responses] as const)))(
  `${ORDINARY_PARITY_TEST} ordinary audio %s replay with responses=%s stays within the pinned request budget`, withSameOwnerPilotWork(async (stage, responses) => {
    await enableOrdinaryAudioResponses(responses)
    const { body, expected } = await audioReplay(stage)
    await addPilotWork()
    vi.mocked(readBody).mockResolvedValue(body)
    const cost = measureRequestCost(s.t)
    const result = await audioStep(event)
    expect(result).toMatchObject({ ok: true, ...expected })
    const combined = stage === 'scene-context' || stage === 'commit-scene'
    if (responses) await expectEnabledAudioParity(`audio.step.${stage}`, result, cost)
    else {
      expect(createHash('sha256').update(JSON.stringify(result)).digest('hex')).toBe(devRequests.audioReplaySha256[stage])
      await expectRequestCost(`audio.step.${stage}`, cost, combined ? 0 : 1)
      if (combined) expect(query).toHaveBeenCalledTimes(recordingOrdinaryParity ? 2 : 1)
    }
    expect(generateCompletion).not.toHaveBeenCalled()
    expect(fetchMedia).not.toHaveBeenCalled()
  }),
)

test('duplicate scene commit refuses an indexed pilot scene using the job owner', async () => {
  const { body } = await audioReplay('commit-scene')
  const sceneId = body.artifact && 'sceneId' in body.artifact ? body.artifact.sceneId : undefined
  expect(sceneId).toBeDefined()
  await s.t.run(async ctx => {
    const userId = HELP_OWNER.tokenIdentifier
    const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot folder', documentCount: 0 })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId })
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'audioOverviewScenes', rowId: sceneId!, deleted: false })
  })
  vi.mocked(readBody).mockResolvedValue(body)
  measureRequestCost(s.t)
  await expect(audioStep(event)).resolves.toMatchObject({ ok: false, retryable: false, status: 'denied', reasonCode: 'pilot_space_generation_off' })
  expect(mutation).not.toHaveBeenCalled()
})
