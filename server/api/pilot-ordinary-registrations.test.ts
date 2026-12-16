/// <reference types="vite/client" />
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convexTest, type TestConvex } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { convexToJson, ConvexError, jsonToConvex, type JSONValue, type Value } from 'convex/values'
import ts from 'typescript'
import { afterEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { query } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { seedMeasurementStorage } from '../../tests/fixtures/learn-v2-measurement-storage'
import { authorizeExport } from '../../tests/fixtures/learn-v2-personal-export'
import { seedTeachingReads } from '../../tests/fixtures/learn-v2-teaching-reads'
import { seedOrdinaryCanvas } from '../../tests/fixtures/learn-v2-ordinary-canvas'
import { expectIdlePilotParity, provisionParityPilot, seedParityPilotWork, type OrdinaryPilotCost as Cost } from '../../tests/fixtures/learn-v2-pilot-work'
import { assertExecutedParityCases, assertOrdinaryParityCost, ORDINARY_PARITY_DEV, ORDINARY_PARITY_TEST, type ParitySavings } from '../../tests/support/ordinary-parity-contract'
import { addOrdinaryTransactionCost, instrumentOrdinaryTransactions, recordingOrdinaryParity, recordOrdinaryParityCase } from '../../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects, ordinaryEffects, verifyPilotArchiveReceipt } from '../../tests/support/ordinary-parity-effects'
import { assertUnchangedDisposition, ordinaryReachability } from '../../tests/support/ordinary-parity-reachability'
import { ordinaryParitySuites, verifyPinnedParityObservations, workerParityRegistrations } from '../../tests/support/ordinary-parity-inventory'
import { interjectionUtteranceVerificationId } from '../../shared/audio-overview-grounding'
import { AUDIO_OVERVIEW_PROFILE_CURRENT } from '../../shared/audio-overview-profile'
import { deriveAudioOverviewJobCapability } from '../utils/audio-overview-job-auth'
import registrations from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-registrations.json'
import golden from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072-registrations.json'
import httpGolden from '../../tests/fixtures/learn-v2-pilot-cost/dev-24532072-requests.json'
import httpRoutes from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-http-routes.json'
import mountedRoutes from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-mounted-routes.json'
import dispositions from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-parity-dispositions.json'
import fallbacks from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-scope-fallbacks.json'
import ownerMarkerFallbacks from '../../tests/fixtures/learn-v2-pilot-cost/owner-marker-fallbacks.json'
import ordinarySavings from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-parity-savings.json'
import internalGoldens from '../../tests/fixtures/learn-v2-pilot-cost/dev-640baa23-internal.json'
import lessonReadGoldens from '../../tests/fixtures/learn-v2-pilot-cost/dev-640baa23-lesson-reads.json'
import reviewedChanges from '../../tests/fixtures/learn-v2-pilot-cost/ordinary-parity-reviewed-changes.json'

const modules = import.meta.glob('../../convex/**/*.ts')
const productionModules = import.meta.glob([
  '../../convex/**/*.{ts,tsx,js,jsx,mjs,mts,cjs,cts}', '!../../convex/**/*.*.*', '!../../convex/_generated/**',
])
const sourceFiles = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts', '!../../convex/_generated/**'],
  { eager: true, import: 'default', query: '?raw' }) as Record<string, string>
const userId = 'https://parity.example|ordinary-registration'
const now = 1_800_000_000_001
const provisionedPilotInserts = 16
const endpoints = Object.entries(registrations).flatMap(([module, names]) => names.map(name => ({ module, name, endpoint: `${module}:${name}` })))
const additionalRegistrations = Object.keys(internalGoldens)
type Owner = ReturnType<TestConvex<typeof schema>['withIdentity']>
type Test = TestConvex<typeof schema>
type Setup = 'no pilot' | 'another owner' | 'same owner'
type Validator = { type: string, tableName?: string, value?: unknown, keys?: Validator, values?: Validator }
type Fields = Record<string, { fieldType: Validator, optional: boolean }>
type Registration = { isPublic?: boolean, isInternal?: boolean, isQuery?: boolean, isMutation?: boolean, isAction?: boolean, exportArgs: () => string }
type ExpectedResult = { sha256: string, status: 'ok' | 'error' } & Cost
const setups: Setup[] = ['no pilot', 'another owner', 'same owner']
const pinned = golden.endpoints as Record<string, ExpectedResult>
const completedPaths = new Set(golden.completedPaths)
const needsScope = new Set([...fallbacks.indexedSelection, ...fallbacks.capabilityScope, ...fallbacks.legacyParent])
const earlyRefusals = new Set(fallbacks.earlyRefusal)
const scopeForPilotOwner = new Set(Object.values(fallbacks.scopeForPilotOwner).flat())
const internalCompactLookup = new Set(fallbacks.otherCompactScope)
const audioWorkflow = new Set([
  'audioOverviewJobs:admitTeachingHelp', 'audioOverviewJobs:adoptLegacyRequest', 'audioOverviewJobs:beginScriptGeneration',
  'audioOverviewJobs:claimProviderBudget', 'audioOverviewJobs:fail', 'audioOverviewJobs:getAlignmentContext', 'audioOverviewJobs:getStepContext',
  'audioOverviewJobs:releaseScriptGeneration', 'audioOverviewJobs:request', 'audioOverviewJobs:setProgress',
  'audioOverviewV2:appendAlignmentSegments', 'audioOverviewV2:completeAlignment', 'audioOverviewV2:createPlan',
  'audioOverviewV2:failAlignment', 'audioOverviewV2:getForWorkflow', 'audioOverviewV2:listAlignmentSegments',
  'audioOverviewV2:publishFinalArtifact', 'audioOverviewV2:recordSceneEvaluation',
])
const adaptiveWorkflow = new Set(['learnAdaptive:inspectContributionSource', 'learnAdaptive:listResumeCandidates',
  'learnAdaptive:listThreadContributions', 'learnAdaptive:listThreadHistory', 'learnAdaptive:recordContribution'])
const canvasWorkflow = new Set(['learnAdaptiveCanvas:attachReadySession', 'learnAdaptiveCanvas:getCanvas',
  'learnAdaptiveCanvas:getCanvasDelivery', 'learnAdaptiveCanvas:submitCanvasResponse',
  'learnV2SessionContent:startStudySession', 'learnV2SessionContent:getSessionContent', 'learnV2SessionContent:getSessionContentDelivery'])
const lessonReads = new Set(['learnV2SessionContent:getSessionContent', 'learnV2SessionContent:getSessionContentDelivery'])
const interjectionWorkflow = new Set(['reserve', 'claimScripting', 'startRendering', 'claimRenderingAttempt', 'publish', 'fail']
  .map(name => `audioOverviewInterjectionsV2:${name}`))
const assessmentWorkflow = new Set((registrations.quizAnswerAssessments ?? []).map(name => `quizAnswerAssessments:${name}`))
const successfulWorkflows = new Set([...audioWorkflow, ...adaptiveWorkflow, ...canvasWorkflow, ...interjectionWorkflow, ...assessmentWorkflow])
const capabilities = vi.hoisted(() => ({ responses: false, delivery: false, enrollment: false }))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { scoring: false, reports: false, todayCanvasChecks: false,
    get responses() { return capabilities.responses }, get delivery() { return capabilities.delivery },
    get enrollment() { return capabilities.enrollment } } }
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
    return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: [], FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: original.buildLearnTeachingEpochRegistry([]), LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
  } catch { return {} }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))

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
  return await t.run(async ctx => {
    const separateOwner = 'https://parity.example|other-registration'
    // Reserve the same sequential fixture IDs as registered provisioning.
    for (let index = setup === 'no pilot' ? 0 : 5; index < provisionedPilotInserts; index++) {
      await ctx.db.insert('folders', { userId: separateOwner, name: 'Separate folder', documentCount: 0 })
    }
    if (setup === 'no pilot') {
      return null
    }
    const owner = setup === 'same owner' ? userId : separateOwner
    const folderId = await ctx.db.insert('folders', { userId: owner, name: 'Pilot fixture', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: owner, folderId, pilotScoped: true,
      title: 'Pilot fixture', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId: owner, folderId, learningVoidId,
      creationKey: 'ordinary-parity', provisionedOnly: true })
    for (const [table, rowId] of [['folders', folderId], ['learningVoids', learningVoidId]] as const) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false })
    }
    if (setup === 'same owner') {
      const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', owner)).unique())!
      await ctx.db.patch(user._id, { hasPilotAuthority: true, pilotLearningVoidId: learningVoidId })
    }
    return markerId
  })
}

async function audioWorkflowArguments(t: Test, ids: Record<string, string>, name: string) {
  const idempotencyKey = 'teaching_audio_job'
  const secret = 'ordinary-parity-fixture'
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', secret)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001')
  const capability = await deriveAudioOverviewJobCapability(secret, userId, idempotencyKey)
  const jobId = ids.audioOverviewJobs as Id<'audioOverviewJobs'>
  return await t.run(async ctx => {
    const job = (await ctx.db.get(jobId))!
    const task = (await ctx.db.get(job.taskId))!
    const active = ['beginScriptGeneration', 'claimProviderBudget', 'createPlan', 'fail', 'recordSceneEvaluation', 'setProgress'].includes(name)
    await ctx.db.patch(jobId, { capabilityHash: createHash('sha256').update(capability).digest('base64url'),
      ...(active ? { status: 'running', stage: 'preparing' } : {}), ...(name === 'releaseScriptGeneration' ? { scriptAttemptId: 'script-fixture' } : {}) })
    if (active) await ctx.db.patch(task._id, { status: 'running' })
    const common = { jobId, taskId: task._id, capability, idempotencyKey }
    if (name === 'getAlignmentContext') {
      await ctx.db.insert('audioOverviewJobTurns', { jobId, taskId: task._id, userId, order: 0, speaker: 'host_a', text: 'Fixture narration',
        status: 'ready', audioFileId: await ctx.storage.store(new Blob(['fixture audio'])), durationMs: 1000, updatedAt: now })
      return { ...common, turnOrder: 0 }
    }
    if (name === 'claimProviderBudget') return { ...common, kind: 'entailment-fallback' }
    if (name === 'releaseScriptGeneration') return { ...common, attemptId: 'script-fixture' }
    if (name === 'createPlan') return { ...common, planFingerprint: 'a'.repeat(64) }
    if (name === 'recordSceneEvaluation') {
      const scene = (await ctx.db.query('audioOverviewScenes').withIndex('by_jobId_and_order', q => q.eq('jobId', jobId)).first())!
      await ctx.db.patch(scene._id, { status: 'pending', currentAttempt: 0 })
      return { ...common, sceneId: scene._id, attempt: 1, passed: true,
        artifact: { objectKey: `audio-overviews/jobs/${jobId}/scene.pcm`, checksumSha256: 'a'.repeat(64), byteLength: 48000,
          contentType: 'audio/pcm', container: 'pcm', sampleRateHz: 24000, channelCount: 1, bitsPerSample: 16, durationMs: 1000 },
        checks: { claimsSupported: true, scriptedSpeakerPairValid: true, audioProfileMatches: true,
          speakerCountEvidence: 'not_measured', speakerConsistencyEvidence: 'not_measured', durationWithinTolerance: true,
          silenceWithinTolerance: true, clippingWithinTolerance: true, truncationFree: true, tempoWithinTolerance: true, directionsNotSpoken: true } }
    }
    if (['appendAlignmentSegments', 'completeAlignment', 'failAlignment', 'listAlignmentSegments', 'publishFinalArtifact'].includes(name)) {
      const artifactId = ids.audioOverviewAudioArtifacts as Id<'audioOverviewAudioArtifacts'>
      const final = (await ctx.db.get(artifactId))!
      const alignmentId = await ctx.db.insert('audioOverviewAlignments', { userId, jobId, artifactId, episodeId: final.episodeId,
        status: 'pending', segmentCount: 0, createdAt: now, updatedAt: now })
      if (name === 'publishFinalArtifact') {
        const objectKey = `audio-overviews/jobs/${jobId}/final.wav`
        await ctx.db.patch(artifactId, { objectKey })
        return { ...common, alignment: {}, artifact: { objectKey, checksumSha256: final.checksumSha256, byteLength: final.byteLength,
          contentType: 'audio/wav', container: 'wav', sampleRateHz: 24000, channelCount: 1, bitsPerSample: 16, durationMs: final.durationMs } }
      }
      const utterance = (await ctx.db.query('audioOverviewUtterances').withIndex('by_jobId', q => q.eq('jobId', jobId)).first())!
      const segment = { utteranceId: utterance._id, wordIndex: 0, word: 'Explain', startMs: 0, endMs: 500 }
      if (name === 'appendAlignmentSegments') return { ...common, alignmentId, segments: [segment] }
      if (name === 'completeAlignment' || name === 'listAlignmentSegments') {
        await ctx.db.insert('audioOverviewAlignmentSegments', { ...segment, userId, jobId, alignmentId, episodeId: final.episodeId,
          sceneId: utterance.sceneId, createdAt: now })
        await ctx.db.patch(alignmentId, { segmentCount: 1 })
      }
      return { ...common, alignmentId }
    }
    if (name !== 'request') return common
    const roomId = await ctx.db.insert('audioOverviewRooms', { userId, title: 'Ordinary audio room', folderId: job.folderId, createdAt: now, updatedAt: now })
    const hostNames = { hostA: 'Alex', hostB: 'Casey' }
    const request = { ...task.audioOverviewRequest!, roomId, hostNames }
    await ctx.db.patch(task._id, { audioOverviewRequest: request })
    await ctx.db.patch(jobId, { roomId })
    return { ...common, roomId, scope: request.scope,
      preferences: request.preferences, voiceProfile: request.voiceProfile, hostNames }
  }) satisfies Record<string, Value | undefined>
}

async function interjectionArguments(t: Test, ids: Record<string, string>, name: string) {
  const interjectionId = ids.audioOverviewInterjectionsV2 as Id<'audioOverviewInterjectionsV2'>
  const orchestrationToken = 'ordinary-parity-audio-worker-fixture'
  vi.stubEnv('AUDIO_OVERVIEW_WORKER_TOKEN', orchestrationToken)
  return await t.run(async ctx => {
    const interjection = (await ctx.db.get(interjectionId))!
    if (name === 'reserve') {
      const profile = AUDIO_OVERVIEW_PROFILE_CURRENT
      await ctx.db.patch(interjection.episodeId, { audioProfileId: profile.id, audioProfileVersion: String(profile.version), renderer: profile.renderer,
        hostAVoice: profile.hostA.voiceName, hostBVoice: profile.hostB.voiceName })
      return { audioOverviewId: interjection.audioOverviewId, idempotencyKey: 'ordinary-parity-interjection', insertedAfterTurnIndex: 0, question: 'What is the source?' }
    }
    const common = { interjectionId, orchestrationToken }
    if (name !== 'publish') {
      const status = name === 'claimScripting' ? 'reserved' : name === 'claimRenderingAttempt' ? 'rendering' : 'scripting'
      await ctx.db.patch(interjectionId, { status, artifactId: undefined, utteranceCount: 0 })
      if (name === 'startRendering') {
        for (const utterance of await ctx.db.query('audioOverviewInterjectionUtterances').withIndex('by_interjectionId_and_order', q =>
          q.eq('interjectionId', interjectionId)).take(4)) await ctx.db.delete(utterance._id)
        const text = 'The source explains gravity.'
        return { ...common, utterances: ['host_a', 'host_b'].map((speaker, index) => ({ speaker, text, claimId: `claim-${index}`,
          claimText: text, sourceIds: ['source'], evidenceQuotes: [{ sourceId: 'source', quote: text }],
          verification: { version: 'claim-entailment.v1', utteranceId: interjectionUtteranceVerificationId(interjectionId, index),
            model: 'fixture', decision: 'entailed', reason: 'Supported by the source.' } })) }
      }
      return name === 'fail' ? { ...common, error: 'Scripting failed' } : common
    }
    await ctx.db.patch(interjectionId, { status: 'rendering', renderAttemptedAt: now, artifactId: undefined })
    await ctx.db.delete(interjection.artifactId!)
    return { ...common,
      artifact: { objectKey: `audio-overviews/jobs/${interjection.jobId}/interjections/${interjectionId}.wav`,
        checksumSha256: 'a'.repeat(64), byteLength: 48_044, contentType: 'audio/wav', durationMs: 1000 } }
  })
}

async function assessmentArguments(t: Test, owner: Owner, ids: Record<string, string>, name: string) {
  vi.stubEnv('QUIZ_GRADING_MODE', '')
  const evaluatorSecret = 'ordinary-parity-quiz-assessment-fixture'
  vi.stubEnv('QUIZ_ASSESSMENT_WRITE_SECRET', evaluatorSecret)
  const submitted = await owner.mutation(api.quizzes.submitAttempt, { quizId: ids.quizzes as Id<'quizzes'>,
    answers: [{ questionId: ids.quizQuestions as Id<'quizQuestions'>, response: 'A different answer' }] })
  if (!('attemptId' in submitted)) throw new Error('Expected submitted quiz attempt')
  const { attemptId } = submitted
  if (name.startsWith('listPending')) return { attemptId }
  const assessment = (await t.run(ctx => ctx.db.query('quizAnswerAssessments').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).unique()))!
  expect(assessment.status).toBe('pending')
  const claim = { attemptId, assessmentIds: [assessment._id], inputDigest: 'b'.repeat(64), claimId: 'ordinary-claim' }
  if (name.startsWith('claim')) return claim
  const claimAction = name.startsWith('recordShadow') ? api.quizAnswerAssessments.claimShadowBatch : api.quizAnswerAssessments.claimBatch
  expect(await owner.mutation(claimAction, claim)).toEqual([assessment._id])
  if (name.endsWith('Unavailable')) return { ...claim, evaluatorSecret, reason: 'unavailable', retryable: true }
  return { attemptId, evaluatorSecret, provider: 'fixture', modelRevision: 'fixture', results: [{ assessmentId: assessment._id,
    inputDigest: claim.inputDigest, claimId: claim.claimId, label: 'fully_correct', confidence: 1,
    ...(name === 'recordShadowAvailable' ? { reviewRequired: false } : {}) }] }
}

async function adaptiveWorkflowArguments(t: Test, owner: Owner, ids: Record<string, string>, name: string) {
  await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  const draft = await owner.mutation(api.learnAdaptiveDrafts.createThreadDraft, { need: 'Understand photosynthesis',
    outcome: 'Explain it', intent: 'understand', availableTime: '25', sourceScope: { kind: 'none' }, idempotencyKey: 'ordinary-parity-draft' })
  if (draft.kind !== 'created') throw new Error('Expected ordinary draft')
  const threadId = draft.thread.id
  const source = { feature: 'chat' as const, id: ids.messages! }
  if (name === 'listThreadHistory') return { cursor: null }
  if (name !== 'recordContribution') return { threadId, source }
  const inspection = await owner.query(api.learnAdaptive.inspectContributionSource, { source })
  expect(inspection).toMatchObject({ status: 'available', revision: expect.stringMatching(/^sha256:/u) })
  return { threadId, source: { ...source, revision: inspection.revision! }, contributionKind: 'context', classification: 'non_factual', metadata: {} }
}

async function canvasWorkflowArguments(t: Test, owner: Owner, name: string) {
  await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  const { studySessionId } = await t.run(ctx => seedOrdinaryCanvas(ctx, userId))
  if (name === 'getSessionContent' || name === 'getSessionContentDelivery') return { studySessionId, idempotencyKey: 'ordinary-lesson-read' }
  const attach = { studySessionId, expectedSessionRevision: 2, idempotencyKey: 'ordinary-canvas-attach' }
  if (name === 'attachReadySession') return attach
  const start = { studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'ordinary-canvas-start' }
  if (name === 'startStudySession') return start
  const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, attach)
  if (attached.kind !== 'attached') throw new Error('Expected an attached ordinary lesson')
  if (name !== 'submitCanvasResponse') return { threadId: attached.threadId }
  await owner.mutation(api.learnV2SessionContent.startStudySession, start)
  return { studySessionId, threadId: attached.threadId, activityId: attached.activityId, expectedSessionRevision: 3, expectedRevision: 2,
    response: 'Earth attracts the apple.', confidence: 4 }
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

async function invoke(owner: Owner, endpoint: string, registered: Registration, args: Value, cost: Cost) {
  if (registered.isAction) return await resultOf(() => owner.action(makeFunctionReference<'action'>(endpoint), args as never))
  if (registered.isMutation) return await owner.mutation(async ctx => {
    const result = await resultOf(() => ctx.runMutation(makeFunctionReference<'mutation'>(endpoint), args as never))
    await addOrdinaryTransactionCost(ctx, cost)
    return result
  })
  return await owner.query(async ctx => {
    const result = await resultOf(() => ctx.runQuery(makeFunctionReference<'query'>(endpoint), args as never))
    await addOrdinaryTransactionCost(ctx, cost)
    return result
  })
}

afterEach(() => { capabilities.responses = false; capabilities.delivery = false; vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function assertRegistrationCoverage(actual: string[], cases: string[], decisions: Record<string, string[]>) {
  const explained = Object.entries(decisions).flatMap(([reason, entries]) => {
    expect(reason.trim()).not.toBe('')
    return entries
  })
  const coverage = new Set([...cases, ...explained])
  expect(coverage.size, 'Each registration needs exactly one parity case group or disposition').toBe(cases.length + explained.length)
  const missing = actual.filter(name => !coverage.has(name)).sort()
  expect(missing, 'Registrations missing a parity case or disposition').toEqual([])
  const registered = new Set(actual)
  expect([...coverage].filter(name => !registered.has(name)).sort(), 'Entries without a live registration').toEqual([])
}

async function registeredConvexFunctions(registry: typeof productionModules) {
  vi.stubEnv('SITE_URL', 'https://parity.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'registration-parity-fixture-only')
  // Pre-load mocked capability/epoch modules serially so Promise.all does not race
  // async importOriginal factories against concurrent importers in Vitest.
  for (const key of [
    '../../convex/lib/learnV2TeachingEpochFlag.ts',
    '../../convex/lib/learnV2TeachingEpochRegistry.ts',
  ]) {
    if (key in registry) await registry[key]!()
  }
  return (await Promise.all(Object.entries(registry).map(async ([path, load]) => {
    const module = path.replace(/^\.\.\/\.\.\/convex\//u, '').replace(/\.[^.]+$/u, '')
    return Object.entries(await load() as Record<string, unknown>).flatMap(([name, value]) =>
      typeof value === 'function' && 'exportArgs' in value
        && (('isPublic' in value && value.isPublic === true) || ('isInternal' in value && value.isInternal === true))
        ? [`${module}:${name}`] : [])
  }))).flat()
}

const convexParityCases = [...endpoints.map(({ endpoint }) => endpoint), ...additionalRegistrations, ...workerParityRegistrations]

test('the pinned results cover the runtime Convex registrations', { timeout: 90_000 }, async () => {
  assertRegistrationCoverage(await registeredConvexFunctions(productionModules), convexParityCases, dispositions.convex)
  const affected = ordinaryReachability(fileURLToPath(new URL('../..', import.meta.url)))
  for (const endpoint of Object.values(dispositions.convex).flat() as string[])
    assertUnchangedDisposition(endpoint, affected(`convex/${endpoint.split(':')[0]}.ts`))
  expect(endpoints.map(({ endpoint }) => endpoint).sort()).toEqual(Object.keys(pinned).sort())
  expect([...needsScope].every(endpoint => pinned[endpoint]?.status === 'ok')).toBe(true)
  expect([...earlyRefusals].every(endpoint => pinned[endpoint]?.status === 'error')).toBe(true)
  expect([...internalCompactLookup].every(endpoint => additionalRegistrations.includes(endpoint))).toBe(true)
  expect([...completedPaths].every(endpoint => pinned[endpoint]?.status === 'ok')).toBe(true)
  expect([...successfulWorkflows].every(endpoint => completedPaths.has(endpoint))).toBe(true)
})

test('even an unchanged auth module needs parity when its callback can reach changed code', () => {
  const affected = ordinaryReachability(fileURLToPath(new URL('../..', import.meta.url)))
  expect(() => assertUnchangedDisposition('POST /api/auth/delete-user', affected('convex/auth.ts')))
    .toThrow('convex/auth.ts → convex/accountDeletion.ts')
})

test('a same-count write or schedule with different fields fails the parity observation', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const t = convexTest({ schema, modules, transactionLimits: true })
  const folderId = await t.run(ctx => ctx.db.insert('folders', { userId, name: 'Example', documentCount: 0 }))
  const before = await captureOrdinaryState(t)
  await t.run(async ctx => {
    await ctx.db.patch(folderId, { documentCount: 1 })
    await ctx.scheduler.runAfter(0, internal.accountDeletion.runDeletionBatch, { userId })
  })
  const actual = ordinaryEffects(before, await captureOrdinaryState(t))
  const expected = structuredClone(actual)
  const document = expected.documents[0] as [string, string, Array<[string, Value[], Value[]]>]
  document[2][0]![0] = 'updatedAt'
  expect(() => verifyPinnedParityObservations({ write: expected.documents }, { write: actual.documents })).toThrow('write')
  const scheduled = expected.scheduled[0] as [string, [string, { args: Array<{ userId: string }> }]]
  scheduled[1][1].args[0]!.userId = 'different-owner'
  expect(() => verifyPinnedParityObservations({ schedule: expected.scheduled }, { schedule: actual.scheduled })).toThrow('schedule')
})

test('an uncovered public registration fails the runtime inventory', { timeout: 90_000 }, async () => {
  const users = '../../convex/users.ts'
  const unlisted = {
    ...productionModules,
    [users]: async () => ({ ...await productionModules[users]!() as object,
      paritySentinel: query({ args: {}, handler: async () => null }) }),
  }
  const actual = await registeredConvexFunctions(unlisted)
  expect(() => assertRegistrationCoverage(actual, convexParityCases, dispositions.convex)).toThrow('users:paritySentinel')
  const listed = [...convexParityCases, 'users:paritySentinel']
  assertRegistrationCoverage(actual, listed, dispositions.convex)
  expect(() => assertExecutedParityCases(listed.map(name => `convex:${name}`),
    convexParityCases.map(name => `convex:${name}`))).toThrow('convex:users:paritySentinel')
})

test.each([
  ['server/api/disclosure-off-parity.test.ts', 'http:interjectionDelete'],
  ['convex/learnV2PilotWorkerParity.test.ts', 'worker:ordinaryStaleAudioBatch'],
])('a deleted parity test fails even when its entry is still listed (%s)', (file, removed) => {
  const required = ordinaryParitySuites.get(file!)!
  expect(required).toContain(removed)
  expect(() => assertExecutedParityCases(required, required.filter(id => id !== removed))).toThrow(removed)
})

test('a relaxed folders:getFolder golden fails both the exact cost check and the baseline replay', () => {
  const dev = pinned['folders:getFolder']!
  const relaxed = { ...dev, ranges: dev.ranges + 1, rows: dev.rows + 1 }
  expect(() => assertOrdinaryParityCost('folders:getFolder', dev, relaxed, 1)).toThrow('folders:getFolder')
  expect(() => verifyPinnedParityObservations({ 'convex:folders:getFolder': relaxed }, { 'convex:folders:getFolder': dev }))
    .toThrow('convex:folders:getFolder')
})

const ISOLATED_CONVEX_ONLY_DEPS = Object.freeze({
  'ts-fsrs': '6.0.0',
} as const)

const ISOLATED_CONVEX_ONLY_LOCKFILE_PACKAGES = new Set([
  'ts-fsrs@6.0.0',
  "'@open-spaced-repetition/srs-kit@1.0.0'",
])

const ISOLATED_CONVEX_ONLY_PACKAGE_PATTERNS = [
  /\bts-fsrs\b/,
  /@open-spaced-repetition\/srs-kit/,
] as const

const MONGODB_SECURITY_OVERRIDE_KEY = 'mongodb@>=3.3.3 <7.8.0'
const MONGODB_SECURITY_OVERRIDE_VERSION = '7.8.0'

const UNUSED_SECURITY_OVERRIDES = Object.freeze({
  [MONGODB_SECURITY_OVERRIDE_KEY]: MONGODB_SECURITY_OVERRIDE_VERSION,
  'semver@>=6.0.0 <6.3.2': '6.3.2',
  'semver@>=7.0.0 <7.8.6': '7.8.6',
  'vite@>=8.3.0 <8.3.7': '8.3.7',
} as const)

const UNUSED_SECURITY_OVERRIDE_PACKAGE_PATTERNS = [
  /\bmongodb\b/,
  /@better-auth\/mongo-adapter/,
  /\bsemver\b/,
] as const

const MONGODB_OPTIONAL_PEER_PACKAGES = new Set([
  "'@better-auth/mongo-adapter@1.7.16'",
  'better-auth@1.7.16',
])

const PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES = new Set([
  "'@mongodb-js/saslprep@1.6.1'",
  "'@types/webidl-conversions@7.0.3'",
  "'@types/whatwg-url@13.0.0'",
  'bson@7.3.3',
  'memory-pager@1.5.0',
  'mongodb-connection-string-url@7.0.2',
  'mongodb@7.1.1',
  'sparse-bitfield@3.0.3',
  'tr46@5.1.1',
  'webidl-conversions@7.0.0',
  'whatwg-url@14.2.0',
])

const NUXT_BETTER_AUTH_BASELINE_PEER_HASH = 'e7modiqpp5at2rgbpwemmm6z6y'
const NUXT_BETTER_AUTH_PRUNED_PEER_HASH = 'arsl4boyypzfn5ivhu6qfmoqfy'

function listFilesRecursive(dir: string): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) results.push(...listFilesRecursive(full))
    else if (entry.isFile()) results.push(full)
  }
  return results
}

function stripMongodbPeerSuffix(value: string, context: string): string {
  if (!value.includes('(mongodb@7.1.1)')) {
    throw new Error(`Expected (mongodb@7.1.1) peer suffix in ${context}`)
  }
  return value.replace('(mongodb@7.1.1)', '')
}

function stripIsolatedLockfileEntries(lockfile: string, normalizeMongodbOverride: boolean): string {
  const lines = lockfile.split('\n')
  const out: string[] = []
  let section = ''
  let inRootImporter = false
  let inRootDeps = false
  let strippedMongodbOverrideCount = 0
  const normalizedOptionalPeerBlocks = new Set<string>()
  let index = 0

  while (index < lines.length) {
    const line = lines[index]!
    if (/^[a-zA-Z0-9_-]+:$/.test(line)) {
      section = line.slice(0, -1)
      inRootImporter = false
      inRootDeps = false
      out.push(line)
      index++
      continue
    }

    if (
      normalizeMongodbOverride
      && section === 'overrides'
      && line === `  ${MONGODB_SECURITY_OVERRIDE_KEY}: ${MONGODB_SECURITY_OVERRIDE_VERSION}`
    ) {
      strippedMongodbOverrideCount++
      index++
      continue
    }

    if (section === 'importers') {
      if (/^ {2}[^ ]/.test(line)) {
        inRootImporter = line === '  .:'
        inRootDeps = false
      } else if (inRootImporter && /^ {4}[^ ]/.test(line)) {
        inRootDeps = line === '    dependencies:'
      } else if (inRootImporter && inRootDeps && line === '      ts-fsrs:') {
        if (lines[index + 1] !== '        specifier: 6.0.0' || lines[index + 2] !== '        version: 6.0.0') {
          throw new Error(`Unexpected ts-fsrs importer block in pnpm-lock.yaml at line ${index + 1}`)
        }
        index += 3
        continue
      }
    } else if (section === 'packages' && /^ {2}[^ ]/.test(line)) {
      const pkgKey = line.trim().replace(/:$/, '')
      if (ISOLATED_CONVEX_ONLY_LOCKFILE_PACKAGES.has(pkgKey)) {
        index++
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index]!.includes('peerDependencies') || lines[index]!.includes('optionalDependencies')) {
            throw new Error(`Unexpected peer/optional dependency metadata on ${pkgKey} at line ${index + 1}`)
          }
          index++
        }
        if (lines[index] === '') index++
        continue
      }
      if (normalizeMongodbOverride && MONGODB_OPTIONAL_PEER_PACKAGES.has(pkgKey)) {
        out.push(line)
        index++
        let subSection = ''
        let replacedPeerRange = false
        let verifiedOptionalMeta = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          const pkgLine = lines[index]!
          if (/^ {4}[^ ]/.test(pkgLine)) subSection = pkgLine.trim().replace(/:$/, '')
          if (subSection === 'peerDependencies' && pkgLine === `      mongodb: ${MONGODB_SECURITY_OVERRIDE_VERSION}`) {
            out.push('      mongodb: ^6.0.0 || ^7.0.0')
            replacedPeerRange = true
            index++
            continue
          }
          if (subSection === 'peerDependenciesMeta' && pkgLine === '      mongodb:' && lines[index + 1] === '        optional: true') {
            verifiedOptionalMeta = true
          }
          out.push(pkgLine)
          index++
        }
        if (!replacedPeerRange || !verifiedOptionalMeta) {
          throw new Error(`Expected optional mongodb peer override on ${pkgKey} in pnpm-lock.yaml`)
        }
        normalizedOptionalPeerBlocks.add(pkgKey)
        continue
      }
    } else if (section === 'snapshots' && /^ {2}[^ ]/.test(line)) {
      if (line === "  '@open-spaced-repetition/srs-kit@1.0.0': {}") {
        index++
        if (lines[index] === '') index++
        continue
      }
      if (line === '  ts-fsrs@6.0.0:') {
        if (
          lines[index + 1] !== '    dependencies:'
          || lines[index + 2] !== "      '@open-spaced-repetition/srs-kit': 1.0.0"
        ) {
          throw new Error(`Unexpected ts-fsrs@6.0.0 snapshot dependencies in pnpm-lock.yaml at line ${index + 1}`)
        }
        index += 3
        if (lines[index] === '') index++
        continue
      }
    }

    out.push(line)
    index++
  }

  if (normalizeMongodbOverride) {
    if (strippedMongodbOverrideCount !== 1) {
      throw new Error(`Expected exactly 1 mongodb override entry in pnpm-lock.yaml, found ${strippedMongodbOverrideCount}`)
    }
    if (normalizedOptionalPeerBlocks.size !== MONGODB_OPTIONAL_PEER_PACKAGES.size) {
      throw new Error(`Expected ${MONGODB_OPTIONAL_PEER_PACKAGES.size} optional mongodb peer blocks, found ${normalizedOptionalPeerBlocks.size}`)
    }
  }

  return out.join('\n')
}

function stripPrunedOptionalMongodbFromBaselineLockfile(lockfile: string): string {
  const lines = lockfile.split('\n')
  const out: string[] = []
  let section = ''
  let inRootImporter = false
  let inRootDeps = false
  let currentImporterDep = ''
  let normalizedImporterEntries = 0
  const prunedPackages = new Set<string>()
  const prunedSnapshots = new Set<string>()
  let normalizedSnapshotBlocks = 0
  let index = 0

  while (index < lines.length) {
    const line = lines[index]!
    if (/^[a-zA-Z0-9_-]+:$/.test(line)) {
      section = line.slice(0, -1)
      inRootImporter = false
      inRootDeps = false
      currentImporterDep = ''
      out.push(line)
      index++
      continue
    }

    if (section === 'importers') {
      if (/^ {2}[^ ]/.test(line)) {
        inRootImporter = line === '  .:'
        inRootDeps = false
        currentImporterDep = ''
      } else if (inRootImporter && /^ {4}[^ ]/.test(line)) {
        inRootDeps = line === '    dependencies:'
        currentImporterDep = ''
      } else if (inRootImporter && inRootDeps && /^ {6}[^ ]/.test(line)) {
        currentImporterDep = line.trim().replace(/:$/, '')
      } else if (inRootImporter && inRootDeps && line.startsWith('        version: ')) {
        if (currentImporterDep === "'@convex-dev/better-auth'" || currentImporterDep === 'better-auth') {
          out.push(stripMongodbPeerSuffix(line, `baseline importer ${currentImporterDep}`))
          normalizedImporterEntries++
          index++
          continue
        }
        if (
          currentImporterDep === "'@onmax/nuxt-better-auth'"
          && line === `        version: 0.1.2(${NUXT_BETTER_AUTH_BASELINE_PEER_HASH})`
        ) {
          out.push(`        version: 0.1.2(${NUXT_BETTER_AUTH_PRUNED_PEER_HASH})`)
          normalizedImporterEntries++
          index++
          continue
        }
      }
    } else if (section === 'packages' && /^ {2}[^ ]/.test(line)) {
      const pkgKey = line.trim().replace(/:$/, '')
      if (PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.has(pkgKey)) {
        prunedPackages.add(pkgKey)
        index++
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          index++
        }
        if (lines[index] === '') index++
        continue
      }
    } else if (section === 'snapshots' && /^ {2}[^ ]/.test(line)) {
      const snapshotKey = line.trim().replace(/:$/, '')
      if (PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.has(snapshotKey)) {
        index++
        let isOptional = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index] === '    optional: true') isOptional = true
          index++
        }
        if (!isOptional) {
          throw new Error(`Refusing to prune non-optional baseline snapshot ${snapshotKey}`)
        }
        prunedSnapshots.add(snapshotKey)
        if (lines[index] === '') index++
        continue
      }

      if (snapshotKey.startsWith("'@better-auth/mongo-adapter@1.7.16(")) {
        out.push(stripMongodbPeerSuffix(line, 'baseline snapshot @better-auth/mongo-adapter'))
        index++
        let strippedOptionalMongodb = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index] === '    optionalDependencies:' && lines[index + 1] === '      mongodb: 7.1.1') {
            strippedOptionalMongodb = true
            index += 2
            continue
          }
          out.push(lines[index]!)
          index++
        }
        if (!strippedOptionalMongodb) {
          throw new Error('Expected optional mongodb: 7.1.1 dependency on baseline @better-auth/mongo-adapter snapshot')
        }
        normalizedSnapshotBlocks++
        continue
      }

      if (snapshotKey.startsWith("'@convex-dev/better-auth@0.13.0(")) {
        out.push(stripMongodbPeerSuffix(line, 'baseline snapshot @convex-dev/better-auth'))
        index++
        let strippedDep = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index]!.startsWith('      better-auth: ')) {
            out.push(stripMongodbPeerSuffix(lines[index]!, 'baseline @convex-dev/better-auth better-auth dep'))
            strippedDep = true
          } else {
            out.push(lines[index]!)
          }
          index++
        }
        if (!strippedDep) {
          throw new Error('Expected better-auth dependency on baseline @convex-dev/better-auth snapshot')
        }
        normalizedSnapshotBlocks++
        continue
      }

      if (snapshotKey === `'@onmax/nuxt-better-auth@0.1.2(${NUXT_BETTER_AUTH_BASELINE_PEER_HASH})'`) {
        out.push(`  '@onmax/nuxt-better-auth@0.1.2(${NUXT_BETTER_AUTH_PRUNED_PEER_HASH})':`)
        index++
        let strippedDeps = 0
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index]!.startsWith('      auth: ') || lines[index]!.startsWith('      better-auth: ')) {
            out.push(stripMongodbPeerSuffix(lines[index]!, 'baseline @onmax/nuxt-better-auth dep'))
            strippedDeps++
          } else {
            out.push(lines[index]!)
          }
          index++
        }
        if (strippedDeps !== 2) {
          throw new Error(`Expected 2 mongodb peer suffixes on baseline @onmax/nuxt-better-auth snapshot, found ${strippedDeps}`)
        }
        normalizedSnapshotBlocks++
        continue
      }

      if (snapshotKey.startsWith('auth@1.7.16(')) {
        out.push(stripMongodbPeerSuffix(line, 'baseline snapshot auth'))
        index++
        let strippedDep = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          if (lines[index]!.startsWith('      better-auth: ')) {
            out.push(stripMongodbPeerSuffix(lines[index]!, 'baseline auth better-auth dep'))
            strippedDep = true
          } else {
            out.push(lines[index]!)
          }
          index++
        }
        if (!strippedDep) {
          throw new Error('Expected better-auth dependency on baseline auth snapshot')
        }
        normalizedSnapshotBlocks++
        continue
      }

      if (snapshotKey.startsWith('better-auth@1.7.16(')) {
        out.push(stripMongodbPeerSuffix(line, 'baseline snapshot better-auth'))
        index++
        let subSection = ''
        let strippedAdapterDep = false
        let strippedOptionalMongodb = false
        while (index < lines.length && lines[index] !== '' && /^ {4}/.test(lines[index]!)) {
          const snapLine = lines[index]!
          if (/^ {4}[^ ]/.test(snapLine)) subSection = snapLine.trim().replace(/:$/, '')
          if (subSection === 'dependencies' && snapLine.startsWith("      '@better-auth/mongo-adapter': ")) {
            out.push(stripMongodbPeerSuffix(snapLine, 'baseline better-auth mongo-adapter dep'))
            strippedAdapterDep = true
            index++
            continue
          }
          if (subSection === 'optionalDependencies' && snapLine === '      mongodb: 7.1.1') {
            strippedOptionalMongodb = true
            index++
            continue
          }
          out.push(snapLine)
          index++
        }
        if (!strippedAdapterDep || !strippedOptionalMongodb) {
          throw new Error('Expected mongo-adapter dep and optional mongodb: 7.1.1 on baseline better-auth snapshot')
        }
        normalizedSnapshotBlocks++
        continue
      }
    }

    out.push(line)
    index++
  }

  if (normalizedImporterEntries !== 3) {
    throw new Error(`Expected 3 baseline importer entries with mongodb peer suffix, found ${normalizedImporterEntries}`)
  }
  if (prunedPackages.size !== PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.size) {
    throw new Error(`Expected ${PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.size} pruned optional mongodb packages, found ${prunedPackages.size}`)
  }
  if (prunedSnapshots.size !== PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.size) {
    throw new Error(`Expected ${PRUNED_OPTIONAL_MONGODB_LOCKFILE_PACKAGES.size} pruned optional mongodb snapshots, found ${prunedSnapshots.size}`)
  }
  if (normalizedSnapshotBlocks !== 5) {
    throw new Error(`Expected 5 baseline better-auth snapshot blocks with mongodb peer suffix, found ${normalizedSnapshotBlocks}`)
  }

  return out.join('\n')
}

function assertFrameworkHandlersUnaffected(cwd: string, route: string): void {
  expect(
    execFileSync(
      'git',
      ['diff', '--name-only', ORDINARY_PARITY_DEV, '--', 'nuxt.config.ts', 'server/plugins', 'server/middleware'],
      { cwd, encoding: 'utf8' },
    ),
    route,
  ).toBe('')

  type ParityPackageJson = Record<string, unknown> & {
    dependencies: Record<string, string>
    pnpm: Record<string, unknown> & { overrides: Record<string, string> }
  }
  const baselinePkg = JSON.parse(
    execFileSync('git', ['show', `${ORDINARY_PARITY_DEV}:package.json`], { cwd, encoding: 'utf8' }),
  ) as ParityPackageJson
  const currentPkg = JSON.parse(
    readFileSync(join(cwd, 'package.json'), 'utf8'),
  ) as ParityPackageJson

  for (const [pkg, expectedVersion] of Object.entries(ISOLATED_CONVEX_ONLY_DEPS)) {
    expect(Object.hasOwn(baselinePkg.dependencies, pkg), `${route}: baseline must not contain ${pkg}`).toBe(false)
    if (Object.hasOwn(currentPkg.dependencies, pkg)) {
      expect(currentPkg.dependencies[pkg], `${route}: ${pkg} version pin`).toBe(expectedVersion)
    }
  }
  const strippedDependencies = Object.fromEntries(
    Object.entries(currentPkg.dependencies).filter(([pkg]) => !Object.hasOwn(ISOLATED_CONVEX_ONLY_DEPS, pkg)),
  )
  expect(baselinePkg.dependencies.convex, route).toBe('1.46.0')
  expect(strippedDependencies.convex, route).toBe('1.48.0')
  strippedDependencies.convex = baselinePkg.dependencies.convex!
  expect(baselinePkg.dependencies.linkedom, route).toBe('^0.18.12')
  expect(strippedDependencies.linkedom, route).toBe('^0.18.13')
  strippedDependencies.linkedom = baselinePkg.dependencies.linkedom!

  for (const [override, expectedVersion] of Object.entries(UNUSED_SECURITY_OVERRIDES)) {
    expect(Object.hasOwn(baselinePkg.pnpm.overrides, override), `${route}: baseline must not contain override ${override}`).toBe(false)
    if (Object.hasOwn(currentPkg.pnpm.overrides, override)) {
      expect(currentPkg.pnpm.overrides[override], `${route}: ${override} override pin`).toBe(expectedVersion)
    }
  }
  const strippedOverrides = Object.fromEntries(
    Object.entries(currentPkg.pnpm.overrides).filter(([override]) => !Object.hasOwn(UNUSED_SECURITY_OVERRIDES, override)),
  )

  expect(
    {
      ...currentPkg,
      dependencies: strippedDependencies,
      pnpm: { ...currentPkg.pnpm, overrides: strippedOverrides },
    },
    `${route}: package.json`,
  ).toStrictEqual(baselinePkg)

  const hasMongodbOverride = Object.hasOwn(currentPkg.pnpm.overrides, MONGODB_SECURITY_OVERRIDE_KEY)
  const baselineLock = execFileSync('git', ['show', `${ORDINARY_PARITY_DEV}:pnpm-lock.yaml`], { cwd, encoding: 'utf8' })
  const currentLock = readFileSync(join(cwd, 'pnpm-lock.yaml'), 'utf8')
  const expectedLock = hasMongodbOverride ? stripPrunedOptionalMongodbFromBaselineLockfile(baselineLock) : baselineLock
  const normalizedLock = stripIsolatedLockfileEntries(currentLock, hasMongodbOverride)
  expect(createHash('sha256').update(expectedLock).digest('hex'), `${route}: pre-linkedom/convex update lock`)
    .toBe('df18fcbaec75961bf052ad155e0511b9a4b191d782e019bdb8a8eadc54d27475')
  expect(createHash('sha256').update(normalizedLock).digest('hex'), `${route}: linkedom 0.18.13 + convex 1.48.0 + semver 6.3.2/7.8.6 + vite 8.3.7 lock`)
    .toBe('7a3d62ac41f29da26629b5253ac1bb3b7cb3070fab0619ba05b2fab7e6953d4f')

  const selfTestPath = fileURLToPath(import.meta.url)
  const nuxtRuntimeFiles = [
    join(cwd, 'nuxt.config.ts'),
    ...listFilesRecursive(join(cwd, 'server')),
    ...listFilesRecursive(join(cwd, 'app')),
  ].filter(file => file !== selfTestPath)

  for (const file of nuxtRuntimeFiles) {
    const content = readFileSync(file, 'utf8')
    if (content.includes('linkedom')) {
      expect(relative(cwd, file), route).toBe('server/utils/learn-v2-safe-fetch.ts')
      expect(content.match(/.*linkedom.*/g), route).toEqual(["import { parseHTML } from 'linkedom/worker'"])
    }
    for (const pattern of ISOLATED_CONVEX_ONLY_PACKAGE_PATTERNS) {
      expect(
        pattern.test(content),
        `${route}: isolated Convex-only dependency must not be referenced in ${relative(cwd, file)}`,
      ).toBe(false)
    }
  }

  const allRuntimeFiles = [
    ...nuxtRuntimeFiles,
    ...listFilesRecursive(join(cwd, 'convex')),
  ]
  for (const file of allRuntimeFiles) {
    const content = readFileSync(file, 'utf8')
    for (const pattern of UNUSED_SECURITY_OVERRIDE_PACKAGE_PATTERNS) {
      expect(
        pattern.test(content),
        `${route}: unused security-overridden dependency must not be referenced in ${relative(cwd, file)}`,
      ).toBe(false)
    }
  }
}

test('the idle-pilot comparison accounts for mounted HTTP routes', { timeout: 60_000 }, async () => {
  const { loadNuxt } = await import('nuxt')
  vi.stubEnv('CONVEX_URL', 'https://parity.example')
  const cwd = fileURLToPath(new URL('../..', import.meta.url))
  const buildDir = await mkdtemp(join(tmpdir(), 'budds-route-inventory-'))
  const nuxt = await loadNuxt({ cwd, ready: false, dev: false, dotenv: false, overrides: { buildDir, telemetry: false } })
  try {
    await nuxt.ready()
    const nitro = nuxt._nitro
    if (!nitro) throw new Error('Missing Nitro route registry')
    const environments = new Set(['prod', nitro.options.preset])
    const routes = new Map<string, string>()
    for (const { route, method, middleware, env, handler } of [...nitro.scannedHandlers, ...nitro.options.handlers]) {
      const targetEnvironments = Array.isArray(env) ? env : env ? [env] : []
      if (route && !middleware && (!targetEnvironments.length || targetEnvironments.some(target => environments.has(target)))) {
        routes.set(`${method?.toUpperCase() ?? 'ANY'} ${route}`, handler)
      }
    }
    if (nitro.options.renderer) routes.set('ANY /**', nitro.options.renderer)
    assertRegistrationCoverage([...routes.keys()], [...Object.keys(httpRoutes), ...Object.keys(mountedRoutes.nitro)], dispositions.http)
    const affected = ordinaryReachability(cwd)
    const frameworkHandlers: Record<string, string> = {
      'ANY /**': '@nuxt/nitro-server/dist/runtime/handlers/renderer',
      'ANY /__nuxt_error': '@nuxt/nitro-server/dist/runtime/handlers/renderer',
      'ANY /__nuxt_island/**': '#internal/nuxt/island-renderer.mjs',
      'ANY /api/_mdc/highlight': '@nuxtjs/mdc/dist/runtime/highlighter/event-handler',
    }
    for (const route of Object.values(dispositions.http).flat()) {
      const handler = routes.get(route)!
      const resolved = handler.split('/node_modules/').at(-1)!
      if (resolved === frameworkHandlers[route]) {
        assertFrameworkHandlersUnaffected(cwd, route)
      } else {
        const path = relative(cwd, handler)
        if (!path.startsWith('server/')) throw new Error(`Unresolved mounted handler for ${route}: ${path}`)
        assertUnchangedDisposition(route, affected(path))
      }
    }
  } finally {
    await nuxt.close()
    await rm(buildDir, { recursive: true, force: true })
  }
  vi.stubEnv('SITE_URL', 'https://parity.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'registration-parity-fixture-only')
  const { default: convexHttp } = await import('../../convex/http')
  const convexRoutes = convexHttp.getRoutes().map(([path, method]) => `${method} ${path}`)
  assertRegistrationCoverage(convexRoutes, Object.keys(mountedRoutes.convex), dispositions.convexHttp)
  const affected = ordinaryReachability(cwd)
  for (const route of Object.values(dispositions.convexHttp).flat() as string[]) assertUnchangedDisposition(route, affected('convex/http.ts'))
  for (const names of Object.values(httpRoutes)) {
    for (const name of names) expect(Object.hasOwn(httpGolden.requests, name) || Object.hasOwn(httpGolden.requestResults, name), name).toBe(true)
  }
})

test('each owner-wide marker lookup has an ordinary parity case or a pilot-only purpose', () => {
  const markerReaders = new Set(['ownerPilotMarker', 'markerForUnresolvedContent', 'ownerHasPilotSpace',
    'retiringPilotMarkerForObservedScope', 'potentiallyDeliverablePilot'])
  const found: string[] = []
  for (const [path, text] of Object.entries(sourceFiles)) {
    const file = ts.createSourceFile(path.slice(6), text, ts.ScriptTarget.ESNext, true)
    const visit = (node: ts.Node, scope: string) => {
      if (ts.isFunctionDeclaration(node) && node.name) scope = node.name.text
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && node.parent.parent.parent === file) scope = node.name.text
      if (ts.isCallExpression(node)) {
        const call = node.expression
        if (ts.isIdentifier(call) && markerReaders.has(call.text)) found.push(`${file.fileName}:${scope}:${call.text}`)
        if (ts.isPropertyAccessExpression(call) && call.name.text === 'query'
          && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'learnPilotFolderTombstones') {
          const indexCall = node.parent.parent
          const index = ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'withIndex'
            && ts.isCallExpression(indexCall) ? indexCall.arguments[0] : undefined
          if (!index || !ts.isStringLiteral(index)) found.push(`${file.fileName}:${scope}:unindexed`)
          else if (index.text.startsWith('by_userId')) found.push(`${file.fileName}:${scope}:${index.text}`)
        }
      }
      ts.forEachChild(node, child => visit(child, scope))
    }
    visit(file, 'module')
  }
  expect(found.sort()).toEqual(Object.keys(ownerMarkerFallbacks).sort())
  for (const cases of Object.values(ownerMarkerFallbacks)) {
    if (Array.isArray(cases)) for (const name of cases) {
      expect(name.startsWith('http:') ? Object.hasOwn(httpGolden.requests, name.slice(5)) : Object.hasOwn(pinned, name), name).toBe(true)
    }
  }
})

test.each(Object.entries(golden.nextSectionResponses))(`${ORDINARY_PARITY_TEST} ordinary %s stays within the pinned responses-on cost with open pilot work`, async (key, expected) => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  capabilities.responses = true
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'ordinary-registration-fixture')
  const [name, order] = key.split(':')
  const endpoint = `courseSections:${name}`
  const registration = (await modules['../../convex/courseSections.ts']!() as Record<string, Registration>)[name!]!
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  await owner.mutation(api.users.upsertUser, {})
  const { ids } = await t.run(async ctx => fixture(ctx, await ctx.storage.store(new Blob(['fixture']))))
  await t.run(async ctx => {
    await ctx.db.patch('courseSections', ids.courseSections as Id<'courseSections'>, { contentBlocks: [] })
    await ctx.db.patch('learnAssessmentOpportunities', ids.learnAssessmentOpportunities as Id<'learnAssessmentOpportunities'>, { phase: 'cancelled' })
  })
  const args = { courseId: ids.courses!, currentOrder: Number(order), ...(registration.isMutation ? { idempotencyKey: 'ordinary_registration_fixture' } : {}) }
  let idleCost: Cost | undefined, markerId: Id<'learnPilotFolderTombstones'> | null = null
  const setups = recordingOrdinaryParity ? ['no pilot' as const] : ['no pilot', 'same owner', 'open pilot work'] as const
  for (const setup of setups) {
    if (setup === 'same owner') markerId = await setUpPilot(t, setup)
    if (setup === 'open pilot work') await t.run(ctx => seedParityPilotWork(ctx, userId,
      ids.learnAssessmentOpportunities as Id<'learnAssessmentOpportunities'>, true, markerId ?? undefined))
    const cost: Cost = { ranges: 0, rows: 0, writes: 0 }
    const result = await invoke(owner, endpoint, registration, args, cost)
    const sha256 = createHash('sha256').update(JSON.stringify(convexToJson(result))).digest('hex')
    if (recordingOrdinaryParity) {
      recordOrdinaryParityCase(`convex-next-section:${key}`, { status: result.status, sha256, ...cost })
      continue
    }
    expect(result.status).toBe(expected.status)
    expect(sha256).toBe(expected.sha256)
    assertOrdinaryParityCost(endpoint, cost, expected, 1, (ordinarySavings.convexNextSection as Record<string, ParitySavings>)[key])
    if (setup !== 'no pilot') expect(cost, setup).toEqual(idleCost)
    else idleCost = cost
  }
  if (!recordingOrdinaryParity) recordOrdinaryParityCase(`convex-next-section:${key}`)
})

test.each([0, 32])('Canvas due-check discovery reads only the %i ordinary phase entries', async ordinaryCount => {
  capabilities.responses = true
  capabilities.delivery = true
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const templateId = await t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
    const f = await seedMeasurementStorage(ctx, userId)
    const row = (await ctx.db.get(f.rows.learnAssessmentOpportunities))!
    const { _id, _creationTime, ...template } = row
    await ctx.db.patch(_id, { phase: 'cancelled' })
    for (let index = 0; index < ordinaryCount; index++) await ctx.db.insert('learnAssessmentOpportunities', { ...template,
      delayedCheckId: `ordinary-due-check-${index}`, phase: 'ready', submissionId: undefined, openAt: Date.now() - 2, closeAt: Date.now() - 1 })
    return _id
  })
  const read = () => owner.query(async ctx => {
    const value = await ctx.runQuery(api.learnAdaptiveCanvas.listDueChecks, {})
    const meta = await ctx.meta.getTransactionMetrics()
    return { value, ranges: meta.databaseQueries.used, rows: meta.documentsRead.used }
  })
  const ordinary = await read()
  expect(ordinary).toEqual({ value: { status: 'available', reasonCode: null, checks: [] }, ranges: 5, rows: 2 + ordinaryCount })
  await t.run(ctx => seedParityPilotWork(ctx, userId, templateId, true))
  expect(await read()).toEqual(ordinary)
})

test.each(endpoints.map(registration => [registration.endpoint, registration] as const))(`${ORDINARY_PARITY_TEST} %s matches the pinned ordinary result`, async (_, { module, name, endpoint }) => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  capabilities.responses = lessonReads.has(endpoint)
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
  let ordinaryCost: Cost | undefined
  let idlePilot: { cost: Cost, digest: string } | undefined
  const scenarios = (recordingOrdinaryParity ? ['no pilot' as const] : [...setups, 'registered idle' as const])
    .map(setup => ({ setup, pilotWork: null as boolean | null }))
  if (!recordingOrdinaryParity && expected.status === 'ok') for (const pilotWork of [false, true]) scenarios.push({ setup: 'same owner', pilotWork })
  for (const { setup, pilotWork } of scenarios) {
    const cost: Cost = { ranges: 0, rows: 0, writes: 0 }
    const t = convexTest({ schema, modules: registered.isAction ? instrumentOrdinaryTransactions(modules, cost) : modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: userId })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const { ids, common } = await t.run(async ctx => fixture(ctx, await ctx.storage.store(new Blob(['fixture']))))
    const markerId = setup === 'registered idle' ? null : await setUpPilot(t, setup)
    if (setup === 'registered idle')
      await provisionParityPilot(t, userId, ids.learnAssessmentCatalogs as Id<'learnAssessmentCatalogs'>, capabilities)
    const overrides: Record<string, Value> = { 'paginationOpts.cursor': null }
    if (pilotWork !== null) await t.run(async ctx => {
      await seedParityPilotWork(ctx, userId, ids.learnAssessmentOpportunities as Id<'learnAssessmentOpportunities'>, pilotWork, markerId || undefined)
      if (markerId) await ctx.db.patch(markerId, { provisionedOnly: undefined })
    })
    if (module === 'learnV2Assistance' && (name === 'admitHelp' || name === 'deliverHelp'))
      overrides.scope = { references: [{ kind: 'folder', id: ids.folders! }] }
    if (module === 'dataExport' && name !== 'authorizePersonalExport') overrides.authorizationId = await authorizeExport(owner)
    if (audioWorkflow.has(endpoint)) Object.assign(overrides, await audioWorkflowArguments(t, ids, name))
    if (interjectionWorkflow.has(endpoint)) Object.assign(overrides, await interjectionArguments(t, ids, name))
    if (assessmentWorkflow.has(endpoint)) Object.assign(overrides, await assessmentArguments(t, owner, ids, name))
    if (adaptiveWorkflow.has(endpoint)) Object.assign(overrides, await adaptiveWorkflowArguments(t, owner, ids, name))
    if (canvasWorkflow.has(endpoint)) Object.assign(overrides, await canvasWorkflowArguments(t, owner, name))
    const args = argumentsFor(JSON.parse(registered.exportArgs()) as Validator, ids, common, overrides)
    Object.assign(cost, { ranges: 0, rows: 0, writes: 0 })
    const before = !registered.isQuery && (setup === 'no pilot' || setup === 'registered idle') ? await captureOrdinaryState(t) : null
    const result = await invoke(owner, endpoint, registered, args, cost)
    if (lessonReads.has(endpoint) && (setup === 'no pilot' || setup === 'registered idle')) {
      const offCost: Cost = { ranges: 0, rows: 0, writes: 0 }
      capabilities.responses = false
      try {
        const off = await invoke(owner, endpoint, registered, args, offCost)
        const sha256 = createHash('sha256').update(JSON.stringify(convexToJson(off))).digest('hex')
        const value = { status: off.status, sha256, ...offCost }
        if (!recordingOrdinaryParity) {
          const dev = (lessonReadGoldens as Record<string, ExpectedResult>)[endpoint]
          const reviewed = (reviewedChanges.lessonReads as Record<string, { reason: string, sha256: string }>)[endpoint]
          if (reviewed) {
            expect(reviewed.reason.trim(), `${endpoint} reviewed lessonRead reason`).not.toBe('')
            expect(JSON.stringify(convexToJson(off)), `${endpoint} off redacted rubric`).not.toContain('assessmentRubricSnapshot')
            expect(value, `${endpoint} ${setup} capability off`).toEqual({ ...dev, sha256: reviewed.sha256 })
          }
          else expect(value, `${endpoint} ${setup} capability off`).toEqual(dev)
        }
        recordOrdinaryParityCase(`lesson-off:${endpoint}`, recordingOrdinaryParity ? value : true)
      } finally { capabilities.responses = true }
    }
    if (before) {
      const after = await captureOrdinaryState(t)
      const pilotArchive = setup === 'registered idle' && endpoint === 'dataExport:authorizePersonalExport'
      expectOrdinaryEffects(`convex:${endpoint}`, before, pilotArchive ? verifyPilotArchiveReceipt(before, after) : after)
    }
    if (endpoint === 'learnV2SessionContent:getSessionContent') expect(result.value, setup).toHaveProperty('blocks.0.content', 'Gravity attracts masses.')
    if (endpoint === 'learnV2SessionContent:getSessionContentDelivery') expect(result.value, setup).toHaveProperty('value.blocks.0.content', 'Gravity attracts masses.')
    if (completedPaths.has(endpoint)) {
      expect(result.status, setup).toBe('ok')
      if (endpoint === 'documents:deleteDocument')
        expect(await t.run(ctx => ctx.db.get(ids.documents as Id<'documents'>)), setup).toBeNull()
      else expect(result.value !== null || cost.writes > 0, setup).toBe(true)
    }
    const digest = createHash('sha256').update(JSON.stringify(convexToJson(result))).digest('hex')
    if (recordingOrdinaryParity) {
      recordOrdinaryParityCase(`convex:${endpoint}`, { status: result.status, sha256: digest, ...cost })
      continue
    }
    if (pilotWork !== null) {
      if (pilotWork) expect({ cost, digest }, 'same owner with open pilot work').toEqual(idlePilot)
      else idlePilot = { cost, digest }
      continue
    }
    expect(result.status, setup).toBe(expected.status)
    const reviewedRegistration = (reviewedChanges.registrations as Record<string, { reason: string, sha256: string }>)[endpoint]
    if (reviewedRegistration) {
      expect(reviewedRegistration.reason.trim(), `${endpoint} reviewed registration reason`).not.toBe('')
      expect(JSON.stringify(convexToJson(result)), `${endpoint} redacted rubric`).not.toContain('assessmentRubricSnapshot')
      expect.soft(digest, setup).toBe(reviewedRegistration.sha256)
    }
    else expect.soft(digest, setup).toBe(expected.sha256)
    if (setup === 'registered idle') expectIdlePilotParity(endpoint, ordinaryCost!, cost)
    if (setup === 'no pilot') ordinaryCost = cost
    if (setup === 'another owner') expect(cost, setup).toEqual(ordinaryCost)
    const sameOwner = setup === 'same owner' || setup === 'registered idle'
    const allowance = sameOwner && scopeForPilotOwner.has(endpoint) ? 1 : fallbackRanges
    assertOrdinaryParityCost(`${endpoint} ${setup}`, cost, expected, allowance, (ordinarySavings.convex as Record<string, ParitySavings>)[endpoint])
  }
  if (!recordingOrdinaryParity) recordOrdinaryParityCase(`convex:${endpoint}`)
})

test.each(additionalRegistrations)(`${ORDINARY_PARITY_TEST} %s executes with capabilities off`, async endpoint => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001')
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.stubEnv('SITE_URL', 'https://parity.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'registration-parity-fixture-only')
  vi.stubEnv('BUDDS_E2E_MODE', 'false')
  vi.stubGlobal('fetch', async () => { throw new Error('Fixture provider is offline') })
  const [module, name] = endpoint.split(':')
  const exports = await modules[`../../convex/${module}.ts`]?.() as Record<string, Registration> | undefined
  const registered = exports?.[name!]
  if (recordingOrdinaryParity && !registered?.exportArgs) {
    recordOrdinaryParityCase(`convex-extra:${endpoint}`, null)
    return
  }
  if (!registered?.exportArgs) throw new Error(`Missing registration ${endpoint}`)
  const expected = (internalGoldens as Record<string, ExpectedResult | null>)[endpoint]
  let addedEndpointResult: string | undefined
  const globalFolderMaintenance = endpoint === 'folders:backfillFolderDefaults'
  const ownerWideChange = module === 'accountDeletion' || endpoint === 'learnAdaptiveAccess:setCohortEntitlement'
    || endpoint === 'learnV2Access:setCohortEntitlement'
  for (const setup of recordingOrdinaryParity || globalFolderMaintenance ? ['no pilot'] : ['no pilot', ownerWideChange ? 'another owner' : 'registered idle']) {
    const cost = { ranges: 0, rows: 0, writes: 0 }
    const t = convexTest({ schema, modules: registered.isAction ? instrumentOrdinaryTransactions(modules, cost) : modules, transactionLimits: true })
    const owner = t.withIdentity({ tokenIdentifier: userId })
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const { ids, common } = await t.run(async ctx => fixture(ctx, await ctx.storage.store(new Blob(['fixture']))))
    if (setup === 'registered idle')
      await provisionParityPilot(t, userId, ids.learnAssessmentCatalogs as Id<'learnAssessmentCatalogs'>, capabilities)
    else await setUpPilot(t, setup as 'no pilot' | 'another owner')
    const overrides: Record<string, Value> = { 'paginationOpts.cursor': null }
    if (endpoint === 'learnV2PilotSpaces:assertActionTarget') overrides.targets = [{ table: 'folders', id: ids.folders! }]
    if (endpoint === 'learnV2PilotSpaces:assertRouteTarget') overrides.references = [{ kind: 'folder', id: ids.folders! }]
    if (endpoint === 'learnV2PilotSpaces:closeWithdrawnChecks') overrides.proofId = '1learnSeparationProofs'
    const args = argumentsFor(JSON.parse(registered.exportArgs()) as Validator, ids, common, overrides)
    Object.assign(cost, { ranges: 0, rows: 0, writes: 0 })
    const before = !registered.isQuery ? await captureOrdinaryState(t) : null
    const result = await invoke(owner, endpoint, registered, args, cost)
    const sha256 = createHash('sha256').update(JSON.stringify(convexToJson(result))).digest('hex')
    const observation = { status: result.status, sha256, ...cost }
    if (before) {
      const after = await captureOrdinaryState(t)
      if (expected === null) expect(ordinaryEffects(before, after), endpoint).toEqual({ documents: [], scheduled: [] })
      else expectOrdinaryEffects(`convex-extra:${endpoint}`, before, after)
    }
    if (recordingOrdinaryParity) recordOrdinaryParityCase(`convex-extra:${endpoint}`, observation)
    else if (expected === null) {
      expect(cost.writes, endpoint).toBe(0)
      if (addedEndpointResult === undefined) addedEndpointResult = sha256
      else expect(sha256, endpoint).toBe(addedEndpointResult)
    } else {
      expect(result.status, endpoint).toBe(expected?.status)
      expect(sha256, endpoint).toBe(expected?.sha256)
      assertOrdinaryParityCost(`${endpoint} ${setup}`, cost, expected!,
        internalCompactLookup.has(endpoint) ? 1 : 0, (ordinarySavings.convex as Record<string, ParitySavings>)[endpoint])
    }
  }
  if (!recordingOrdinaryParity) recordOrdinaryParityCase(`convex-extra:${endpoint}`)
})
