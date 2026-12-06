import { createHash } from 'node:crypto'
import { jsonToConvex, type JSONValue, type Value } from 'convex/values'
import { expect, vi } from 'vitest'
import { api, internal } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { interjectionUtteranceVerificationId } from '../../../shared/audio-overview-grounding'
import { AUDIO_OVERVIEW_PROFILE_CURRENT } from '../../../shared/audio-overview-profile'
import { unwrapTeachingMutationResult } from '../../../shared/learn-v2-teaching-mutation'
import { LEARN_V2_PUBLIC_API_VERSION } from '../../../convex/lib/learnV2PublicContract'
import { deriveAudioOverviewJobCapability } from '../../../server/utils/audio-overview-job-auth'
import { seedOrdinaryCanvas } from '../learn-v2-ordinary-canvas'
import { seedTeachingReads } from '../learn-v2-teaching-reads'
import { seedFixedCheckPlan } from '../learn-v2-fixed-check-plan'
import { authorizeExport } from '../learn-v2-personal-export'
import type { Backend as Test, Owner } from './registration-parity'

export const userId = 'https://parity.example|ordinary-registration'
export const now = 1_800_000_000_001
export const episodeProfileFields = {
  audioProfileId: AUDIO_OVERVIEW_PROFILE_CURRENT.id,
  audioProfileVersion: String(AUDIO_OVERVIEW_PROFILE_CURRENT.version),
  renderer: AUDIO_OVERVIEW_PROFILE_CURRENT.renderer,
  hostAVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostA.voiceName,
  hostBVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostB.voiceName,
}
export type Validator = { type: string, tableName?: string, value?: unknown }
type Fields = Record<string, { fieldType: Validator, optional: boolean }>

export async function seedRegistration(t: Test, owner: Owner, learner = userId) {
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: learner, enabled: true })
  return await t.run(async ctx => {
    const graph = await seedOrdinaryCanvas(ctx, learner)
    const { folderId, studySessionId, sessionContentId, learningVoidId } = graph
    const documentId = await ctx.db.insert('documents', { userId: learner, folderId, filename: 'fixture.txt',
      fileSize: 1, status: 'success', sourceRevision: 'source.r1', contentHash: 'a'.repeat(64), r2Key: 'fixture/source' })
    const teaching = await seedTeachingReads(ctx, learner, folderId, documentId, await ctx.storage.store(new Blob(['Fixture audio'])))
    const conversationId = await ctx.db.insert('conversations', { userId: learner, folderId, title: 'Ordinary conversation' })
    const messageId = await ctx.db.insert('messages', { userId: learner, conversationId, content: 'Ordinary message', role: 'user' })
    const childFolder = await ctx.db.insert('folders', { userId: learner, parentId: folderId, name: 'Ordinary child', documentCount: 0 })
    const threadId = await ctx.db.insert('learningThreads', { userId: learner, authorityKind: 'standalone', intent: 'explore',
      originalNeed: 'Explain gravity', availableTime: '15', lifecycle: 'active', evidenceState: 'none', sourceScope: { kind: 'none' },
      revision: 1, createdAt: now, updatedAt: now })
    const session = (await ctx.db.get(studySessionId))!
    const plan = (await ctx.db.get(session.studyPlanRevisionId))!
    const source = (await ctx.db.get(graph.sourceSnapshotId))!
    const task = (await ctx.db.query('tasks').withIndex('by_userId_and_folderId', q => q.eq('userId', learner).eq('folderId', folderId)).first())!
    const review = (await ctx.db.query('reviewItems').withIndex('by_userId', q => q.eq('userId', learner)).first())!
    const card = (await ctx.db.query('flashcardRoomCards').withIndex('by_roomId', q => q.eq('roomId', teaching.roomId)).first())!
    const ids: Record<string, string> = {
      folders: folderId, documents: documentId, learningVoids: learningVoidId, learnBlueprintRevisions: plan.blueprintRevisionId!,
      learnObjectives: session.primaryObjectiveId, studyPlans: plan.studyPlanId, studyPlanRevisions: plan._id, studySessions: studySessionId,
      sessionContent: sessionContentId, learnSourceIdentities: source.sourceIdentityId, learnSourceSnapshots: graph.sourceSnapshotId,
      learnSourceExcerpts: graph.laterExcerptId, tasks: task._id, conversations: conversationId, messages: messageId,
      courses: teaching.courseId, courseSections: teaching.sectionId, quizzes: teaching.quizId, quizQuestions: teaching.questionId,
      quizAttempts: teaching.attemptId, flashcardRooms: teaching.roomId, flashcardRoomVersions: teaching.versionId, flashcardRoomCards: card._id,
      reviewItems: review._id, audioOverviews: teaching.overviewId, audioOverviewAudioArtifacts: teaching.artifactId,
      audioOverviewJobs: teaching.jobId, audioOverviewInterjections: teaching.interjectionId, audioOverviewInterjectionsV2: teaching.interjectionV2Id,
      learningThreads: threadId,
    }
    return { ids, graph, plan, session, teaching, childFolder }
  })
}
export type RegistrationSeed = Awaited<ReturnType<typeof seedRegistration>>

export async function seedCalendarConnection(owner: Owner) {
  vi.stubEnv('LEARN_V2_CALENDAR_ENABLED', 'true')
  vi.stubEnv('CALENDAR_TOKEN_ENCRYPTION_KEY', btoa('0123456789abcdef0123456789abcdef'))
  return await owner.mutation(api.calendarConnections.upsertConnection, {
    provider: 'google', accessToken: btoa('fixture-access'), refreshToken: btoa('fixture-refresh'),
    expiresAt: Date.now() + 3_600_000, timezone: 'UTC', learnV2ConsentVersion: 1,
    grantedScopes: ['https://www.googleapis.com/auth/calendar.events.owned', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
  })
}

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
  'learnAdaptiveCanvas:getCanvasDelivery', 'learnAdaptiveCanvas:submitCanvasResponse', 'learnAdaptiveCanvas:prepareCanvasSession',
  'learnAdaptiveCanvas:startCanvasSession', 'learnV2SessionContent:startStudySession', 'learnV2SessionContent:getSessionContent',
  'learnV2SessionContent:getSessionContentDelivery', 'learnAdaptive:resumeThread', 'learnAdaptive:leaveThread',
  'learnAdaptive:endThread', 'learnAdaptive:requestThreadDeletion'])
const interjectionWorkflow = new Set(['reserve', 'claimScripting', 'startRendering', 'claimRenderingAttempt', 'publish', 'fail']
  .map(name => `audioOverviewInterjectionsV2:${name}`))

export async function prepareRegistrationArgs(t: Test, owner: Owner, endpoint: string, validator: Validator, f: RegistrationSeed) {
  const [module, name] = endpoint.split(':') as [string, string]
  const { ids } = f
  const common: Record<string, Value> = { userId, ownerId: userId, tokenIdentifier: userId, cursor: null, numItems: 8,
    timezone: 'UTC', filename: 'fixture.txt', name: 'Parity record', title: 'Parity record', idempotencyKey: 'ordinary_parity_fixture',
    sha256: 'b'.repeat(64), contentHash: 'a'.repeat(64), token: f.teaching.token, shareToken: f.teaching.token,
    version: LEARN_V2_PUBLIC_API_VERSION, collection: 'studySessions', pointerVersion: 'learn-v2.today-check-pointer.v1',
    expectedSessionRevision: f.session.revision, expectedContentRevision: 1,
    expectedPlanRecordRevision: f.plan.recordRevision!, expectedBlueprintRecordRevision: f.plan.blueprintRecordRevision!,
    courseId: f.teaching.courseId }
  const overrides: Record<string, Value> = { 'paginationOpts.cursor': null }
  if (module.startsWith('learnAdaptive')) await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
  if (module === 'learnV2Assistance' && (name === 'admitHelp' || name === 'deliverHelp'))
    overrides.scope = { references: [{ kind: 'folder', id: ids.folders! }] }
  if (module === 'dataExport' && name !== 'authorizePersonalExport') overrides.authorizationId = await authorizeExport(owner)
  if (audioWorkflow.has(endpoint)) Object.assign(overrides, await audioWorkflowArguments(t, ids, name))
  if (interjectionWorkflow.has(endpoint)) Object.assign(overrides, await interjectionArguments(t, ids, name))
  if (module === 'quizAnswerAssessments') Object.assign(overrides, await assessmentArguments(t, owner, ids, name))
  if (adaptiveWorkflow.has(endpoint)) Object.assign(overrides, await adaptiveWorkflowArguments(t, owner, ids, name))
  if (canvasWorkflow.has(endpoint)) Object.assign(overrides, await canvasWorkflowArguments(t, owner, name))
  if (endpoint === 'documents:moveDocument') overrides.destinationFolderId = f.childFolder
  if (endpoint === 'learnV2Plans:reflowFutureIncomplete') {
    await t.run(ctx => seedFixedCheckPlan(ctx, userId, { studyPlanRevisionId: f.plan._id, studySessionId: f.session._id,
      objectiveId: f.session.primaryObjectiveId }, now))
  }
  if (['learnV2Plans:markStudySessionMissed', 'learnV2Plans:markExpiredSessionsMissed'].includes(endpoint)) {
    await t.run(ctx => ctx.db.patch(f.session._id, { scheduledEndAt: now - 1 }))
  }
  if (endpoint === 'learnV2Mastery:recordAssistanceUse') {
    await owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.session._id, expectedSessionRevision: f.session.revision,
      expectedContentRevision: 1, idempotencyKey: 'ordinary_parity_study_start' })
    overrides.expectedSessionRevision = f.session.revision + 1
    overrides.kind = 'substantive_hint'
  }
  if (module === 'learnV2Calendar') {
    await seedCalendarConnection(owner)
    await t.run(ctx => ctx.db.patch(f.session._id, { scheduledStartAt: now + 60 * 60_000, scheduledEndAt: now + 90 * 60_000 }))
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/freeBusy')) return Response.json({ calendars: { primary: { busy: [] } } })
      if (url.startsWith('https://www.googleapis.com/calendar/')) return Response.json({ etag: 'fixture-etag', updated: new Date(now).toISOString() })
      throw new Error('Unexpected fixture calendar request')
    })
    if (name === 'listProjections') await owner.action(api.learnV2Calendar.projectSession, { studySessionId: f.session._id })
  }
  return argumentsFor(validator, ids, common, overrides) as Record<string, Value>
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
      await ctx.db.patch(interjection.episodeId, episodeProfileFields)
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
  const { attemptId } = unwrapTeachingMutationResult(await owner.mutation(api.quizzes.submitAttempt, { quizId: ids.quizzes as Id<'quizzes'>,
    answers: [{ questionId: ids.quizQuestions as Id<'quizQuestions'>, response: 'A different answer' }] }))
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
  if (name === 'prepareCanvasSession') return attach
  if (name === 'attachReadySession') return attach
  const start = { studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'ordinary-canvas-start' }
  if (name === 'startStudySession' || name === 'startCanvasSession') return start
  const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, attach)
  if (attached.kind !== 'attached') throw new Error('Expected an attached ordinary lesson')
  if (name === 'requestThreadDeletion') return { threadId: attached.threadId }
  if (name === 'leaveThread' || name === 'resumeThread' || name === 'endThread') {
    const canvas = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
    if (!canvas) throw new Error('Expected an ordinary Canvas lifecycle anchor')
    const lifecycle = { threadId: attached.threadId, expectedRevision: canvas.thread.revision, idempotencyKey: 'ordinary-lifecycle-parity' }
    if (name !== 'resumeThread') return lifecycle
    const paused = await owner.mutation(api.learnAdaptive.leaveThread, lifecycle)
    if (paused.kind !== 'ok') throw new Error('Expected the ordinary Canvas to pause')
    return { ...lifecycle, expectedRevision: paused.revision, idempotencyKey: 'ordinary-lifecycle-resume' }
  }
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
