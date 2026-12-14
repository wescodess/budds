import { LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION } from '../shared/learn-v2-assessment-disclosure'
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { LEARN_HELP_ADMISSION_VERSION, type LearnHelpAdmission } from './lib/learnV2HelpContract'
import { TEACHING_MUTATION_FAILURE_VERSION, type TeachingMutationFailureV1 } from './lib/learnV2TeachingMutationContract'
import { defineTeachingMutation } from './lib/learnV2TeachingReads'
import { teachingReadScope } from './lib/learnV2TeachingReadScope'
import { internalMutation, mutation } from './lib/pilotSpaceFunctions'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { prepareAndRegisterInstructionalArtifacts } from './lib/learnV2ArtifactLineage'
import { protectProducerArtifact } from '../tests/fixtures/learn-v2-producer-lineage'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedTeachingReads } from '../tests/fixtures/learn-v2-teaching-reads'
import { composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { reasonTextForActivity } from '../shared/learn-adaptive-controls'
import { storedPlan } from './learnAdaptiveRecovery'
import { api, internal } from './_generated/api'
import { HELP_OWNER, helpConsumerFixture } from '../tests/fixtures/learn-v2-help-consumers'

const policy = vi.hoisted(() => ({ responses: true }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES,
    enrollment: false, delivery: false, scoring: false, reports: false, todayCanvasChecks: false,
    get responses() { return policy.responses } } }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-phase-g-capabilities')>()
  return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(k => [k, false])) }
})
const modules = import.meta.glob('./**/*.ts')
beforeEach(() => { policy.responses = true; vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'teaching-read-signal-fixture'); vi.stubEnv('AUDIO_OVERVIEW_WORKER_TOKEN','fixture-worker-token-000000000000000000000'); vi.stubEnv('LEARN_V2_ENABLED', 'true'); vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_001) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

async function fixture() {
  const s = await helpConsumerFixture(modules, false)
  const overviewId = await s.t.run(async ctx => {
    const audioFileId = await ctx.storage.store(new Blob(['audio fixture']))
    return await ctx.db.insert('audioOverviews', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId,
      title: 'Teaching audio', status: 'ready', sourceDocumentIds: [s.f.documentId],
      turns: [{ speaker: 'host_a', text: 'TEACHING_AUDIO_CANARY', audioFileId, durationMs: 1000 }],
      voiceProfile: { hostA: 'a', hostB: 'b' }, totalDurationMs: 1000 })
  })
  return { ...s, overviewId }
}

test.each(['getWithTurns', 'getTurnUrls'] as const)('audioOverviews.%s cannot return formative content without delivery accounting', async name => {
  const s = await fixture()
  const before = await s.exposures()
  await deliveryRevision(() => s.owner.query(api.audioOverviews[name], { id: s.overviewId }))
  expect(await s.exposures()).toEqual(before)
})

test.each(['getWithTurnsDelivery', 'getTurnUrlsDelivery'] as const)('audioOverviews.%s accounts once and refuses a later held-out check', async name => {
  const s = await fixture()
  const args = { id: s.overviewId, idempotencyKey: `teaching_read_${name}` }
  const before = (await s.exposures()).length
  const result = await s.owner.mutation(api.audioOverviews[name], args)
  expect(result.admission.status).toBe('authorized')
  expect(result.value).not.toBeNull()
  expect(await s.owner.mutation(api.audioOverviews[name], args)).toEqual(result)
  expect((await s.exposures()).slice(before).map(row => row.status)).toEqual(['granted'])
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { purpose: {
    kind: 'measurement_cold', assignmentId: s.f.rows.learnMeasurementAssignments, protocolVersion: 'protocol.fixture' }, revision: 2 }))
  const denied = await s.owner.mutation(api.audioOverviews[name], args)
  expect(denied).toMatchObject({ admission: { status: 'denied', reasonCode: 'test_open' }, value: null })
  expect(JSON.stringify(denied)).not.toContain('TEACHING_AUDIO_CANARY')
  await expect(s.owner.query(api.audioOverviews[name === 'getWithTurnsDelivery' ? 'getWithTurns' : 'getTurnUrls'], { id: s.overviewId })).rejects.toThrow(/test_open/)
})

const readPaths = [
  ['courses.listByUser', () => ({})],
  ['courses.listByFolder', s => ({ folderId: s.f.folderId })],
  ['courses.get', s => ({ id: s.r.courseId })],
  ['courseSections.get', s => ({ id: s.r.sectionId })],
  ['courseSections.listByCourse', s => ({ courseId: s.r.courseId })],
  ['courseSections.getNextSection', s => ({ courseId: s.r.courseId, currentOrder: -1 })],
  ['courseSections.getOfflineCachePayload', s => ({ sectionId: s.r.sectionId })],
  ['quizzes.getWithQuestions', s => ({ id: s.r.quizId })],
  ['quizzes.getAttemptResults', s => ({ attemptId: s.r.attemptId })],
  ['flashcardRooms.getRoom', s => ({ roomId: s.r.roomId })],
  ['flashcardRooms.getRoomVersion', s => ({ versionId: s.r.versionId })],
  ['flashcardRooms.listRoomVersions', s => ({ roomId: s.r.roomId })],
  ['reviewItems.listDueForUser', () => ({})],
  ['reviewItems.listDueWithContext', () => ({})],
  ['reviewItems.listBySection', s => ({ sectionId: s.r.sectionId })],
  ['audioOverviews.getCourseScopedOverview', s => ({ id: s.r.overviewId })],
  ['audioOverviews.getByShareToken', s => ({ token: s.r.token })],
  ['audioOverviews.getTurnUrlsByShareToken', s => ({ token: s.r.token })],
  ['audioOverviewInterjections.listByOverview', s => ({ audioOverviewId: s.r.overviewId })],
  ['audioOverviewInterjections.getTurnUrls', s => ({ id: s.r.interjectionId })],
  ['audioOverviewInterjectionsV2.getForOwner', s => ({ interjectionId: s.r.interjectionV2Id })],
  ['audioOverviewInterjectionsV2.resolveMediaForOwner', s => ({ interjectionId: s.r.interjectionV2Id })],
  ['audioOverviewV2.getPlaybackForOwner', s => ({ overviewId: s.r.overviewId })],
  ['audioOverviewV2.getPlaybackByShareToken', s => ({ token: s.r.token })],
  ['audioOverviewV2.resolveMediaForOwner', s => ({ artifactId: s.r.artifactId })],
  ['audioOverviewV2.resolveMediaByShareToken', s => ({ token: s.r.token })],
  ['learnV2Journey.getMission', s=>({learningVoidId:s.f.learningVoidId})],
  ['learnV2Journey.getCurrentMission', ()=>({})],
  ['learnV2SessionContent.getSessionContent', s => ({ studySessionId: s.f.studySessionId })],
  ['learnV2Sources.listSourceReview', s => ({ blueprintRevisionId: s.f.scope.blueprintRevisionId, paginationOpts: { numItems: 8, cursor: null } })],
] satisfies Array<[string, (s: Awaited<ReturnType<typeof readFixture>>) => Record<string, unknown>]>

async function readFixture() {
  const s = await helpConsumerFixture(modules, false)
  await s.t.run(async ctx=>{ await ctx.db.patch(s.f.documentId,{r2Key:'fixture/source',contentHash:'a'.repeat(64),sourceRevision:`sha256:${'a'.repeat(64)}`}); await ctx.db.patch(s.f.sourceSnapshotId,{objectKey:'fixture/source',contentHash:'a'.repeat(64),sourceRevision:`sha256:${'a'.repeat(64)}`}) })
  const r = await s.t.run(async ctx => await seedTeachingReads(ctx, HELP_OWNER.tokenIdentifier, s.f.folderId, s.f.documentId, await ctx.storage.store(new Blob(['audio fixture']))))
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.documentId, {r2Key:'fixture/source'})
    await ctx.db.patch(s.f.sourceSnapshotId, { blueprintRevisionId: s.f.scope.blueprintRevisionId,objectKey:'fixture/source' })
    const opportunity=(await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
    if(opportunity.assessmentPins.kind!=='calibration') throw new Error('Expected calibration fixture')
    await ctx.db.patch(opportunity._id,{deliveryPins:{version:'learn-v2.response-delivery-pins.v1',confidenceRequested:false}})
    await ctx.db.patch(s.f.rows.learnAssessmentExposures,{projectionDigest:opportunity.assessmentPins.promptDigest,policyVersion:LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION,purpose:'calibration',itemId:undefined,itemRevision:undefined,caseId:opportunity.assessmentPins.caseId})
    await ctx.db.insert('sessionContentBlocks', { userId: HELP_OWNER.tokenIdentifier, sessionContentId: s.f.scope.contextPins.sessionContentId, kind: 'explanation', order: 0, content: 'TEACHING_SESSION_CANARY' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: HELP_OWNER.tokenIdentifier, sessionContentId: s.f.scope.contextPins.sessionContentId, order: 0, claim: 'TEACHING_SESSION_CANARY' })
    const excerpt = (await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', HELP_OWNER.tokenIdentifier).eq('sourceSnapshotId', s.f.sourceSnapshotId)).unique())!
    await ctx.db.insert('learnClaimSupports', { userId: HELP_OWNER.tokenIdentifier, sessionContentClaimId: claimId, sourceSnapshotId: s.f.sourceSnapshotId, sourceExcerptId: excerpt._id, entailment: 'entailed', conflictStatus: 'clear' })
  })
  return { ...s, r }
}

test.each(['listDueForUser', 'listDueWithContext', 'listBySection'] as const)('reviewItems.%s revalidates copied content authority without an open check', async name => {
  const s = await readFixture()
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses }))
  const args = name === 'listBySection' ? { sectionId: s.r.sectionId } : {}
  expect(JSON.stringify(await s.owner.query(makeFunctionReference<'query', Record<string, unknown>, unknown>(`reviewItems:${name}`), args))).toContain('TEACHING_READ_CANARY')
  await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  for (const responses of [true]) {
    policy.responses = responses
    await expect(s.owner.query(makeFunctionReference<'query', Record<string, unknown>, unknown>(`reviewItems:${name}`), args)).rejects.toMatchObject({ data: { admission: { status: 'denied', reasonCode: 'unavailable' } } })
    const delivery = makeFunctionReference<'mutation', Record<string, unknown>, { admission: LearnHelpAdmission, value: unknown }>(`reviewItems:${name}Delivery`)
    const result = await s.owner.mutation(delivery, { ...args, idempotencyKey: 'revoked_review_copy' })
    expect(result).toMatchObject({ admission: { status: 'denied', reasonCode: 'unavailable' }, value: null })
    expect(JSON.stringify(result)).not.toContain('TEACHING_READ_CANARY')
  }
})

const revocableReads = [
  ...readPaths,
  ['audioOverviews.getWithTurns', (s: Awaited<ReturnType<typeof readFixture>>) => ({ id: s.r.overviewId })],
  ['audioOverviews.getTurnUrls', (s: Awaited<ReturnType<typeof readFixture>>) => ({ id: s.r.overviewId })],
] as const

test.each(revocableReads.flatMap(([path, args]) => (['deleted', 'restricted'] as const).map(revocation => ({ path, args, revocation }))))('$path and paired delivery withhold copies after source $revocation', async ({ path, args: argumentsFor, revocation }) => {
  const s = await readFixture()
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses }))
  const args = argumentsFor(s)
  const read = makeFunctionReference<'query', Record<string, unknown>, unknown>(path.replace('.', ':'))
  const delivery = makeFunctionReference<'mutation', Record<string, unknown>, { admission: LearnHelpAdmission, value: unknown }>(`${path.replace('.', ':')}Delivery`)
  expect(await s.owner.query(read, args)).not.toBeNull()
  if (revocation === 'deleted') await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  else {
    await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    await s.owner.run(ctx => prepareAndRegisterInstructionalArtifacts(ctx, { artifacts: [{ artifact: { kind: 'document', id: s.f.documentId }, key: 'whole', sources: [], origins: [] }] }))
    await protectProducerArtifact(s.t, HELP_OWNER.tokenIdentifier, { kind: 'document', id: s.f.documentId }, 'private_scoring')
  }
  for (const responses of [true]) {
    policy.responses = responses
    const queryResult = await s.owner.query(read, args).then(value => ({ value }), (error: unknown) => ({ error }))
    expect(JSON.stringify(queryResult)).not.toMatch(/TEACHING_READ_CANARY|TEACHING_SESSION_CANARY/)
    const result = await s.owner.mutation(delivery, { ...args, idempotencyKey: 'revoked_copy_delivery', orchestrationToken: process.env.AUDIO_OVERVIEW_WORKER_TOKEN })
      .then(value => ({ value }), (error: unknown) => ({ error }))
    expect(JSON.stringify(result)).not.toMatch(/TEACHING_READ_CANARY|TEACHING_SESSION_CANARY/)
    if ('value' in result && result.value.admission.status === 'denied') expect(result.value).toMatchObject({ admission: { reasonCode: 'unavailable' }, value: null })
  }
})

test.each(['review_copy', 'unknown_snapshot', 'live_card'] as const)('a changed %s cannot inherit authority from unrelated current content', async copy => {
  const s = await readFixture()
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses })
    if (copy === 'review_copy') {
      const row = (await ctx.db.query('reviewItems').withIndex('by_sectionId', q => q.eq('sectionId', s.r.sectionId)).first())!
      await ctx.db.patch(row._id, { answer: 'STALE_COPIED_QUOTE' })
    } else if (copy === 'unknown_snapshot') {
      const answer = (await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', s.r.attemptId)).first())!
      await ctx.db.insert('quizAnswerAssessments', { userId: HELP_OWNER.tokenIdentifier, attemptId: s.r.attemptId, attemptAnswerId: answer._id,
        questionId: s.r.questionId, kind: 'quiz.free_response_assessment.v1', status: 'pending',
        questionSnapshot: { question: 'STALE_COPIED_QUOTE', questionType: 'free-response', expectedAnswer: 'TEACHING_READ_CANARY', evidenceExcerpt: '' },
        learnerAnswerSnapshot: answer.userAnswer, deterministicIsCorrect: false, rubricVersion: 'quiz.free_response_assessment.v1', rubricSnapshot: [], requestedAt: Date.now() })
    } else {
      const card = (await ctx.db.query('flashcardRoomCards').withIndex('by_roomId', q => q.eq('roomId', s.r.roomId)).first())!
      await ctx.db.patch(card._id, { definition: 'STALE_COPIED_QUOTE' })
    }
  })
  const result = copy === 'review_copy' ? s.owner.query(api.reviewItems.listBySection, { sectionId: s.r.sectionId })
    : copy === 'unknown_snapshot' ? s.owner.query(api.quizzes.getAttemptResults, { attemptId: s.r.attemptId })
    : s.owner.query(api.flashcardRooms.getRoom, { roomId: s.r.roomId })
  await expect(result).rejects.toThrow(/unavailable/)
})

test.each((['courses', 'courseSections', 'quizQuestions', 'flashcardRoomCards', 'flashcardRoomVersions', 'flashcardVersionCards', 'reviewItems', 'audioOverviews', 'audioOverviewOutlines', 'audioOverviewUtterances', 'audioOverviewInterjections', 'audioOverviewInterjectionUtterances'] as const)
  .flatMap(collection => (['deleted', 'restricted'] as const).map(revocation => ({ collection, revocation }))))('authorized export of $collection withholds teaching after source $revocation', async ({ collection, revocation }) => {
  const s = await readFixture()
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses }))
  const read = async () => await s.owner.query(api.dataExport.getUserDataPage, { collection, paginationOpts: { numItems: 8, cursor: null }, authorizationId: await authorizeExport(s.owner) })
  expect(JSON.stringify(await read())).toContain('TEACHING_READ_CANARY')
  if (revocation === 'deleted') await s.t.run(ctx => ctx.db.delete(s.f.documentId))
  else {
    await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    await s.owner.run(ctx => prepareAndRegisterInstructionalArtifacts(ctx, { artifacts: [{ artifact: { kind: 'document', id: s.f.documentId }, key: 'whole', sources: [], origins: [] }] }))
    await protectProducerArtifact(s.t, HELP_OWNER.tokenIdentifier, { kind: 'document', id: s.f.documentId }, 'private_scoring')
  }
  const result = await read()
  expect(JSON.stringify(result)).not.toContain('TEACHING_READ_CANARY')
  expect(JSON.stringify(result)).toContain('evidence_unavailable')
})

test.each(['review', 'quiz'] as const)('replacing a live $0 origin cannot restore a retained copy after revocation', async kind => {
  const s = await readFixture()
  await s.t.run(async ctx => {
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses })
    const replacement = await ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, status: 'success', filename: 'replacement.txt', fileSize: 1 })
    if (kind === 'quiz') {
      const answer = (await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', s.r.attemptId)).first())!
      await ctx.db.insert('quizAnswerAssessments', { userId: HELP_OWNER.tokenIdentifier, attemptId: s.r.attemptId, attemptAnswerId: answer._id, questionId: s.r.questionId,
        kind: 'quiz.free_response_assessment.v1', status: 'pending', questionSnapshot: { scopeVersion: 'quiz.source-scope.v1', sourceDocumentId: s.f.documentId,
          question: 'TEACHING_READ_CANARY', questionType: 'free-response', expectedAnswer: 'TEACHING_READ_CANARY', evidenceExcerpt: '', explanation: 'TEACHING_READ_CANARY' },
        learnerAnswerSnapshot: answer.userAnswer, deterministicIsCorrect: false, rubricVersion: 'quiz.free_response_assessment.v1', rubricSnapshot: [], requestedAt: Date.now() })
      await ctx.db.patch(s.r.questionId, { sourceDocumentId: replacement })
    } else {
      const card = (await ctx.db.query('flashcardRoomCards').withIndex('by_roomId', q => q.eq('roomId', s.r.roomId)).first())!
      const versionId = await ctx.db.insert('flashcardRoomVersions', { userId: HELP_OWNER.tokenIdentifier, roomId: s.r.roomId, title: 'Replacement', origin: 'manual', cardCount: 1 })
      await ctx.db.insert('flashcardVersionCards', { userId: HELP_OWNER.tokenIdentifier, roomId: s.r.roomId, versionId, displayOrder: card.displayOrder, term: card.term, definition: card.definition, sourceDocumentId: replacement })
      await ctx.db.patch(s.r.roomId, { activeVersionId: versionId })
      await ctx.db.patch(card._id, { sourceDocumentId: replacement })
    }
    await ctx.db.delete(s.f.documentId)
  })
  await expect(kind === 'quiz' ? s.owner.query(api.quizzes.getAttemptResults, { attemptId: s.r.attemptId })
    : s.owner.query(api.reviewItems.listBySection, { sectionId: s.r.sectionId })).rejects.toThrow(/unavailable/)
  const collection = kind === 'quiz' ? 'quizAnswerAssessments' as const : 'reviewItems' as const
  const result = await s.owner.query(api.dataExport.getUserDataPage, { collection, paginationOpts: { numItems: 8, cursor: null }, authorizationId: await authorizeExport(s.owner) })
  expect(JSON.stringify(result)).not.toContain('TEACHING_READ_CANARY')
  expect(JSON.stringify(result)).toContain('evidence_unavailable')
})

test('task summaries and authorized export never return cached teaching bodies', async () => {
  const s = await readFixture()
  const taskId = await s.t.run(async ctx => {
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses })
    const id = await ctx.db.insert('tasks', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, type: 'flashcard-generation', title: 'My task', status: 'completed',
      result: { summary: 'CACHED_TEACHING_QUOTE' }, metadata: { transcript: 'CACHED_TEACHING_QUOTE' }, error: 'CACHED_TEACHING_QUOTE', progress: 'CACHED_TEACHING_QUOTE', createdAt: Date.now(), updatedAt: Date.now(), completedAt: Date.now() })
    await ctx.db.delete(s.f.documentId)
    return id
  })
  expect(JSON.stringify(await s.owner.query(api.tasks.get, { taskId }))).not.toContain('CACHED_TEACHING_QUOTE')
  expect(JSON.stringify(await s.owner.query(api.tasks.listByFolder, { folderId: s.f.folderId }))).not.toContain('CACHED_TEACHING_QUOTE')
  expect(JSON.stringify(await s.owner.query(api.dataExport.getUserDataPage, { collection: 'tasks', paginationOpts: { numItems: 8, cursor: null }, authorizationId: await authorizeExport(s.owner) }))).not.toContain('CACHED_TEACHING_QUOTE')
})

async function deliveryRevision(read: () => Promise<unknown>) {
  const error: unknown = await read().then(() => null, (cause: unknown) => cause)
  expect(error).toMatchObject({ data: { code: 'help_delivery_required', revision: expect.stringMatching(/^hmac-sha256:[a-f0-9]{64}$/) } })
  expect(JSON.stringify(error)).not.toContain('TEACHING_')
  if (!(error instanceof ConvexError)) throw new Error('Expected teaching delivery signal')
  return (error.data as { revision: string }).revision
}

test('accounted Quiz results signal answer and semantic-grading changes without repeating exposure', async () => {
  const s = await readFixture()
  const { answerId, assessmentId } = await s.t.run(async ctx => {
    const answer = (await ctx.db.query('attemptAnswers').withIndex('by_attemptId', q => q.eq('attemptId', s.r.attemptId)).first())!
    const assessmentId = await ctx.db.insert('quizAnswerAssessments', { userId: HELP_OWNER.tokenIdentifier, attemptId: s.r.attemptId,
      attemptAnswerId: answer._id, questionId: s.r.questionId, kind: 'quiz.free_response_assessment.v1', status: 'pending',
      questionSnapshot: { scopeVersion: 'quiz.source-scope.v1', sourceDocumentId: s.f.documentId, question: 'TEACHING_READ_CANARY', questionType: 'free-response', expectedAnswer: 'TEACHING_READ_CANARY', evidenceExcerpt: '', explanation: 'TEACHING_READ_CANARY' },
      learnerAnswerSnapshot: answer.userAnswer, deterministicIsCorrect: false, rubricVersion: 'quiz.free_response_assessment.v1', rubricSnapshot: [], requestedAt: Date.now() })
    return { answerId: answer._id, assessmentId }
  })
  const query = () => s.owner.query(api.quizzes.getAttemptResults, { attemptId: s.r.attemptId })
  const command = { attemptId: s.r.attemptId, idempotencyKey: 'reactive_quiz_delivery' }
  const before = (await s.exposures()).length
  const initial = await deliveryRevision(query)
  const first = await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)
  expect(first.value?.results[0]?.semanticAssessment?.status).toBe('pending')
  await s.t.run(ctx => ctx.db.patch(answerId, { feedback: 'Updated answer feedback' }))
  const answerChanged = await deliveryRevision(query)
  expect(answerChanged).not.toBe(initial)
  expect((await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)).value?.results[0]?.feedback).toBe('Updated answer feedback')
  await s.t.run(ctx => ctx.db.patch(assessmentId, { status: 'available', label: 'fully_correct', confidence: 1 }))
  expect(await deliveryRevision(query)).not.toBe(answerChanged)
  const graded = await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)
  expect(graded.value?.results[0]?.semanticAssessment).toMatchObject({ status: 'available', label: 'fully_correct' })
  expect((await s.exposures()).slice(before).filter(row => row.status === 'granted')).toHaveLength(1)
})

test.each(['course', 'audio'] as const)('accounted %s content changes its delivery signal without another exposure', async kind => {
  const s = await readFixture()
  const query = () => kind === 'course' ? s.owner.query(api.courses.get, { id: s.r.courseId }) : s.owner.query(api.audioOverviews.getWithTurns, { id: s.r.overviewId })
  const deliver = () => kind === 'course' ? s.owner.mutation(api.courses.getDelivery, { id: s.r.courseId, idempotencyKey: 'reactive_course_delivery' })
    : s.owner.mutation(api.audioOverviews.getWithTurnsDelivery, { id: s.r.overviewId, idempotencyKey: 'reactive_audio_delivery' })
  const before = (await s.exposures()).length
  const original = await deliveryRevision(query)
  expect((await deliver()).admission.status).toBe('authorized')
  await s.t.run(async ctx => {
    if (kind === 'course') {
      const row = (await ctx.db.get(s.r.courseId))!
      await ctx.db.patch(row._id, { outlineSections: row.outlineSections.map(section => ({ ...section, description: 'TEACHING_UPDATED_CANARY' })) })
    } else {
      const row = (await ctx.db.get(s.r.overviewId))!
      await ctx.db.patch(row._id, { turns: row.turns.map(turn => ({ ...turn, text: 'TEACHING_UPDATED_CANARY' })) })
    }
  })
  expect(await deliveryRevision(query)).not.toBe(original)
  expect(JSON.stringify((await deliver()).value)).toContain('TEACHING_UPDATED_CANARY')
  expect((await s.exposures()).slice(before).filter(row => row.status === 'granted')).toHaveLength(1)
})

test('a replacement formative opportunity changes the signal and accounts once for the same delivery key', async () => {
  const s = await readFixture()
  const query = () => s.owner.query(api.quizzes.getAttemptResults, { attemptId: s.r.attemptId })
  const command = { attemptId: s.r.attemptId, idempotencyKey: 'reactive_replacement_delivery' }
  const before = (await s.exposures()).length
  const original = await deliveryRevision(query)
  const first = await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)
  const replacementId = await s.t.run(async ctx => {
    const { _id, _creationTime: _time, ...row } = (await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
    await ctx.db.patch(_id, { phase: 'submitted_sealed', submissionId: s.f.rows.learnResponses })
    return await ctx.db.insert('learnAssessmentOpportunities', { ...row, revision: 1 })
  })
  expect(await deliveryRevision(query)).not.toBe(original)
  expect((await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)).value).toEqual(first.value)
  await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)
  const exposures = (await s.exposures()).slice(before).filter(row => row.status === 'granted')
  expect(exposures.map(row => row.assessmentOpportunityId).sort()).toEqual([s.f.rows.learnAssessmentOpportunities, replacementId].sort())
})

test('a reactive read rechecks newly added source scope without counting its delivery key twice', async () => {
  const s = await readFixture()
  const command = { id: s.r.quizId, idempotencyKey: 'reactive_source_scope_delivery' }
  const before = (await s.exposures()).length
  expect((await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, command)).admission.status).toBe('authorized')
  await s.t.run(async ctx => {
    const documentId = await ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, filename: 'another.txt', status: 'success', fileSize: 1 })
    await ctx.db.insert('quizQuestions', { userId: HELP_OWNER.tokenIdentifier, quizId: s.r.quizId, order: 1,
      question: 'Another teaching question', type: 'free-response', correctAnswer: 'Another teaching answer', sourceDocumentId: documentId })
  })
  const result = await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, command)
  expect(result.value?.questions).toHaveLength(2)
  expect((await s.exposures()).slice(before).filter(row => row.status === 'granted')).toHaveLength(1)
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { purpose: {
    kind: 'measurement_cold', assignmentId: s.f.rows.learnMeasurementAssignments, protocolVersion: 'protocol.fixture' }, revision: 2 }))
  expect(await s.owner.mutation(api.quizzes.getWithQuestionsDelivery, command)).toMatchObject({ admission: { status: 'denied', reasonCode: 'test_open' }, value: null })
})

test('a changed source provenance changes the signal even when the public Quiz results stay identical', async () => {
  const s = await readFixture()
  const query = () => s.owner.query(api.quizzes.getAttemptResults, { attemptId: s.r.attemptId })
  const command = { attemptId: s.r.attemptId, idempotencyKey: 'reactive_provenance_delivery' }
  const before = (await s.exposures()).length
  const original = await deliveryRevision(query)
  const first = await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)
  await s.t.run(async ctx => {
    const documentId = await ctx.db.insert('documents', { userId: HELP_OWNER.tokenIdentifier, folderId: s.f.folderId, filename: 'replacement.txt', status: 'success', fileSize: 1 })
    await ctx.db.patch(s.r.questionId, { sourceDocumentId: documentId })
  })
  expect(await deliveryRevision(query)).not.toBe(original)
  expect((await s.owner.mutation(api.quizzes.getAttemptResultsDelivery, command)).value).toEqual(first.value)
  expect((await s.exposures()).slice(before).filter(row => row.status === 'granted')).toHaveLength(1)
})

test.each(readPaths.filter(([path]) => /ByShareToken$/.test(path)))('%s remains anonymous while the authenticated owner keeps contextual admission', async (path, input) => {
  const s = await readFixture()
  const args = input(s)
  const query = makeFunctionReference<'query', Record<string, unknown>, unknown>(path.replace('.', ':'))
  const delivery = makeFunctionReference<'mutation', Record<string, unknown>, { admission: LearnHelpAdmission, value: unknown }>(`${path.replace('.', ':')}Delivery`)
  const before = await s.exposures()
  policy.responses = false
  const ordinary = await s.t.query(query, args)
  expect(ordinary).not.toBeNull()
  for (const responses of [false, true]) {
    policy.responses = responses
    expect(await s.t.query(query, args)).toEqual(ordinary)
    expect(await s.t.mutation(delivery, { ...args, idempotencyKey: 'anonymous_shared_delivery' })).toEqual({
      admission: { version: 'learn-v2.help-admission.v1', status: 'ordinary' }, value: ordinary,
    })
    const other = s.t.withIdentity({ tokenIdentifier: 'https://foreign.example|help-owner', subject: HELP_OWNER.subject })
    expect(await other.query(query, args)).toEqual(ordinary)
  }
  expect(await s.exposures()).toEqual(before)
  policy.responses = true
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { purpose: {
    kind: 'measurement_cold', assignmentId: s.f.rows.learnMeasurementAssignments, protocolVersion: 'protocol.fixture' }, revision: 2 }))
  await expect(s.owner.query(query, args)).rejects.toThrow(/test_open/)
  const denied = await s.owner.mutation(delivery, { ...args, idempotencyKey: 'owner_shared_delivery',
    ...(path.includes('resolveMedia') ? { orchestrationToken: process.env.AUDIO_OVERVIEW_WORKER_TOKEN } : {}) })
  expect(denied).toMatchObject({ admission: { status: 'denied', reasonCode: 'test_open' }, value: null })
  expect(JSON.stringify(denied)).not.toContain('TEACHING_')
  expect(await s.t.query(query, args)).toEqual(ordinary)
  await s.t.run(ctx => ctx.db.patch(s.r.overviewId, { shareToken: undefined }))
  expect(await s.t.query(query, args)).toBeNull()
  expect(await s.t.mutation(delivery, { ...args, idempotencyKey: 'revoked_anonymous_share' })).toMatchObject({ admission: { status: 'ordinary' }, value: null })
})

test.each(readPaths)('%s requires an accounted delivery and rechecks held-out status', async (path, input) => {
  const s = await readFixture()
  const args = input(s)
  const query = makeFunctionReference<'query', Record<string, unknown>, unknown>(path.replace('.', ':'))
  const delivery = makeFunctionReference<'mutation', Record<string, unknown>, { admission: LearnHelpAdmission, value: unknown }>(`${path.replace('.', ':')}Delivery`)
  const before = (await s.exposures()).length
  await deliveryRevision(() => s.owner.query(query, args))
  expect((await s.exposures()).length).toBe(before)
  const command = { ...args, idempotencyKey: 'registered_teaching_read', ...(path.includes('resolveMedia')?{orchestrationToken:process.env.AUDIO_OVERVIEW_WORKER_TOKEN}: {}) }
  const result = await s.owner.mutation(delivery, command)
  expect(result.admission.status).toBe('authorized')
  expect(result.value).not.toBeNull()
  expect(await s.owner.mutation(delivery, command)).toEqual(result)
  expect((await s.exposures()).slice(before).filter(row => row.status === 'granted')).toHaveLength(1)
  await s.t.run(ctx => ctx.db.patch(s.f.rows.learnAssessmentOpportunities, { purpose: { kind: 'measurement_cold', assignmentId: s.f.rows.learnMeasurementAssignments, protocolVersion: 'protocol.fixture' }, revision: 2 }))
  await expect(s.owner.query(query, args)).rejects.toThrow(/test_open/)
  expect(await s.owner.mutation(delivery, command)).toMatchObject({ admission: { status: 'denied', reasonCode: 'test_open' }, value: null })
})

test.each(['audioOverviewV2.resolveMediaForOwner', 'audioOverviewV2.resolveMediaByShareToken', 'audioOverviewInterjectionsV2.resolveMediaForOwner'])('%s preparation returns only a private locator without recording delivery', async path => {
  const s = await readFixture()
  const entry = readPaths.find(([name]) => name === path)!
  const before = await s.exposures()
  const prepare = makeFunctionReference<'mutation', Record<string, unknown>, { admission: LearnHelpAdmission, value: unknown }>(`${path.replace('.', ':')}Preparation`)
  const result = await s.owner.mutation(prepare, { ...entry[1](s), idempotencyKey: 'media_preparation_only' })
  expect(result.admission.status).toBe('authorized')
  expect(result.value).toHaveProperty('objectKey')
  expect(result.value).not.toHaveProperty('utterances')
  expect(result.value).not.toHaveProperty('turns')
  expect(await s.exposures()).toEqual(before)
})

test.each(['listPendingForAttempt', 'listPendingForShadowAttempt'] as const)('quiz grading input %s cannot serve as formative or held-out help', async name => {
  const s = await readFixture()
  const before = await s.exposures()
  await expect(s.owner.query(api.quizAnswerAssessments[name],{attemptId:s.r.attemptId})).rejects.toThrow(/unavailable/)
  expect(await s.exposures()).toEqual(before)
  await s.t.run(ctx=>ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}}))
  await expect(s.owner.query(api.quizAnswerAssessments[name],{attemptId:s.r.attemptId})).rejects.toThrow(/test_open/)
  policy.responses=false
  expect(await s.owner.query(api.quizAnswerAssessments[name],{attemptId:s.r.attemptId})).toEqual([])
})

test.each(['quizzes.startAttempt','quizzes.submitAnswer','quizzes.submitAllAnswers','quizzes.submitAttempt','quizzes.updateQuiz','quizzes.updateQuestion','learnV2Mastery.recordAssistanceUse'])('%s returns TeachingMutationDenied, persists requested_denied idempotently, and skips handler writes during a held-out check',async path=>{
  const s=await readFixture()
  await s.t.run(async ctx=>{
    await ctx.db.insert('sessionContentBlocks',{userId:HELP_OWNER.tokenIdentifier,sessionContentId:s.f.scope.contextPins.sessionContentId,order:4,kind:'faded_example',content:'HINT_BLOCK_CANARY'})
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}})
  })
  const args=path==='quizzes.startAttempt'?{quizId:s.r.quizId,settings:{shuffleQuestions:false,showAllQuestions:false,immediateFeedback:false}}
    :path==='quizzes.submitAnswer'?{attemptId:s.r.attemptId,questionId:s.r.questionId,userAnswer:'My answer'}
      :path==='quizzes.submitAllAnswers'?{attemptId:s.r.attemptId,answers:[{questionId:s.r.questionId,userAnswer:'My answer'}]}
        :path==='quizzes.submitAttempt'?{quizId:s.r.quizId,answers:[{questionId:s.r.questionId,response:'My answer'}]}
          :path==='quizzes.updateQuiz'?{quizId:s.r.quizId,title:'My title'}
            :path==='quizzes.updateQuestion'?{questionId:s.r.questionId,question:'My question'}
              :{studySessionId:s.f.studySessionId,expectedSessionRevision:1,kind:'substantive_hint'}
  const snapshot=()=>s.t.run(async ctx=>({
    quiz:await ctx.db.get(s.r.quizId),
    question:await ctx.db.get(s.r.questionId),
    attempts:await ctx.db.query('quizAttempts').withIndex('by_quizId',q=>q.eq('quizId',s.r.quizId)).collect(),
    answers:await ctx.db.query('attemptAnswers').withIndex('by_attemptId',q=>q.eq('attemptId',s.r.attemptId)).collect(),
    session:await ctx.db.get(s.f.studySessionId),
  }))
  const beforeState=await snapshot()
  const beforeExposures=await s.exposures()
  const command=makeFunctionReference<'mutation',Record<string,unknown>,unknown>(path.replace('.',':'))
  const expected={admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'test_open'},value:null}
  expect(await s.owner.mutation(command,args)).toEqual(expected)
  expect(await snapshot()).toEqual(beforeState)
  const deniedAfterFirst=(await s.exposures()).slice(beforeExposures.length)
  expect(deniedAfterFirst).toHaveLength(1)
  expect(deniedAfterFirst[0]).toMatchObject({
    assessmentOpportunityId:s.f.rows.learnAssessmentOpportunities,
    purpose:'assistance_requested_denied',
    status:'requested_denied',
  })
  expect((await s.exposures()).filter(row=>row.purpose==='teaching')).toHaveLength(0)
  // Retry is idempotent: identical receipt, no duplicate requested_denied row, no handler writes.
  expect(await s.owner.mutation(command,args)).toEqual(expected)
  expect((await s.exposures()).slice(beforeExposures.length)).toHaveLength(1)
  expect(await snapshot()).toEqual(beforeState)
})

test('wrapped teaching mutation persists disclosure_unknown denial fact idempotently without running the handler',async()=>{
  const s=await readFixture()
  const otherFolder=await s.owner.mutation(api.folders.createFolder,{name:'Unrelated container'})
  await s.t.run(async ctx=>{
    await ctx.db.patch(s.r.quizId,{folderId:otherFolder})
    await ctx.db.patch(s.r.questionId,{sourceDocumentId:undefined})
  })
  const beforeTitle=(await s.t.run(ctx=>ctx.db.get(s.r.quizId)))?.title
  const beforeExposures=await s.exposures()
  const expected={admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'disclosure_unknown'},value:null}
  expect(await s.owner.mutation(api.quizzes.updateQuiz,{quizId:s.r.quizId,title:'Blocked rename'})).toEqual(expected)
  expect(await s.owner.mutation(api.quizzes.updateQuiz,{quizId:s.r.quizId,title:'Blocked rename'})).toEqual(expected)
  expect((await s.t.run(ctx=>ctx.db.get(s.r.quizId)))?.title).toBe(beforeTitle)
  const added=(await s.exposures()).slice(beforeExposures.length)
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({assessmentOpportunityId:s.f.rows.learnAssessmentOpportunities,purpose:'assistance_requested_denied',status:'requested_denied'})
})

test('learnV2Mastery.recordAssistanceUse rolls back handler writes and persists observed requested_denied idempotently on genuine post-handler delivery denial',async()=>{
  const s=await readFixture()
  const HASH=`sha256:${'a'.repeat(64)}`
  await s.t.run(async ctx=>{
    await ctx.db.insert('sessionContentBlocks',{userId:HELP_OWNER.tokenIdentifier,sessionContentId:s.f.scope.contextPins.sessionContentId,order:4,kind:'faded_example',content:'POST_HANDLER_HINT_CANARY'})
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{
      revision:1,
      purpose:{kind:'calibration'},
      phase:'test_open',
      submissionId:undefined,
      contextPins:{
        kind:'session',
        studyPlanId:s.f.scope.contextPins.studyPlanId,
        studyPlanRevisionId:s.f.scope.contextPins.studyPlanRevisionId,
        planRevision:1,
        planRecordRevision:1,
        studySessionId:s.f.studySessionId,
        sessionContentId:s.f.scope.contextPins.sessionContentId,
        sessionRevision:1,
        contentRevision:1,
        contentInputDigest:HASH,
        generatorVersion:s.f.scope.contextPins.generatorVersion,
      },
    })
  })
  const beforeSession=await s.t.run(ctx=>ctx.db.get(s.f.studySessionId))
  const beforeEvents=await s.t.run(ctx=>ctx.db.query('learnActivityEvents').collect())
  const beforeExposures=await s.exposures()
  const request={studySessionId:s.f.studySessionId,expectedSessionRevision:1,kind:'substantive_hint' as const}
  const expected={admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'unavailable'},value:null}

  // Entry admission authorizes (calibration at sessionRevision 1), handler mutates session.revision -> 2,
  // post-handler delivery denies on stale sessionRevision, subtransaction rolls back session writes,
  // and parent persists the exact observed requested_denied exposure.
  const first=await s.owner.mutation(api.learnV2Mastery.recordAssistanceUse,request)
  expect(first).toEqual(expected)
  expect(JSON.stringify(first)).not.toContain('POST_HANDLER_HINT_CANARY')
  expect(await s.t.run(ctx=>ctx.db.get(s.f.studySessionId))).toEqual(beforeSession)
  expect(await s.t.run(ctx=>ctx.db.query('learnActivityEvents').collect())).toEqual(beforeEvents)
  const added=(await s.exposures()).slice(beforeExposures.length)
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({
    assessmentOpportunityId:s.f.rows.learnAssessmentOpportunities,
    studySessionId:s.f.studySessionId,
    purpose:'assistance_requested_denied',
    status:'requested_denied',
  })
  expect(added.filter(row=>row.status==='granted')).toHaveLength(0)

  // Retry is idempotent and leaves state rolled back with no duplicate denial row.
  expect(await s.owner.mutation(api.learnV2Mastery.recordAssistanceUse,request)).toEqual(expected)
  expect(await s.t.run(ctx=>ctx.db.get(s.f.studySessionId))).toEqual(beforeSession)
  expect((await s.exposures()).slice(beforeExposures.length)).toHaveLength(1)
})

test('learnV2Mastery.recordAssistanceUse rolls back bumped independent_application opportunity revision and persists both observed denials on post-handler denial',async()=>{
  const s=await readFixture()
  const HASH=`sha256:${'a'.repeat(64)}`
  const secondOpportunityId=await s.t.run(async ctx=>{
    await ctx.db.insert('sessionContentBlocks',{userId:HELP_OWNER.tokenIdentifier,sessionContentId:s.f.scope.contextPins.sessionContentId,order:4,kind:'faded_example',content:'MULTI_OPP_HINT_CANARY'})
    const sessionPins={
      kind:'session' as const,
      studyPlanId:s.f.scope.contextPins.studyPlanId,
      studyPlanRevisionId:s.f.scope.contextPins.studyPlanRevisionId,
      planRevision:1,
      planRecordRevision:1,
      studySessionId:s.f.studySessionId,
      sessionContentId:s.f.scope.contextPins.sessionContentId,
      sessionRevision:1,
      contentRevision:1,
      contentInputDigest:HASH,
      generatorVersion:s.f.scope.contextPins.generatorVersion,
    }
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{
      revision:1,
      purpose:{kind:'calibration'},
      phase:'test_open',
      submissionId:undefined,
      contextPins:sessionPins,
    })
    const existing=(await ctx.db.get(s.f.rows.learnAssessmentOpportunities))!
    const {_id:_id,_creationTime:_time,...base}=existing
    return await ctx.db.insert('learnAssessmentOpportunities',{
      ...base,
      delayedCheckId:'independent-app-sibling-check',
      purpose:{kind:'independent_application'},
      revision:1,
      contextPins:sessionPins,
    })
  })
  const beforeSession=await s.t.run(ctx=>ctx.db.get(s.f.studySessionId))
  const beforeSecond=await s.t.run(ctx=>ctx.db.get(secondOpportunityId))
  const beforeExposures=await s.exposures()
  const request={studySessionId:s.f.studySessionId,expectedSessionRevision:1,kind:'substantive_hint' as const}
  const expected={admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'unavailable'},value:null}

  expect(await s.owner.mutation(api.learnV2Mastery.recordAssistanceUse,request)).toEqual(expected)
  expect(await s.t.run(ctx=>ctx.db.get(s.f.studySessionId))).toEqual(beforeSession)
  expect(await s.t.run(ctx=>ctx.db.get(secondOpportunityId))).toEqual(beforeSecond)
  const added=(await s.exposures()).slice(beforeExposures.length)
  expect(added).toHaveLength(2)
  expect(added.map(row=>row.assessmentOpportunityId).sort()).toEqual([s.f.rows.learnAssessmentOpportunities,secondOpportunityId].sort())
  expect(added.every(row=>row.status==='requested_denied'&&row.purpose==='assistance_requested_denied')).toBe(true)

  // Retry deduplicates both observed denials cleanly (including the opportunity whose revision advanced inside the rolled-back child).
  expect(await s.owner.mutation(api.learnV2Mastery.recordAssistanceUse,request)).toEqual(expected)
  expect((await s.exposures()).slice(beforeExposures.length)).toHaveLength(2)
})

test('defineTeachingMutation rolls back DB writes and scheduled work on post-handler delivery and current_scope denials, and rejects forged proofs',async()=>{
  const probeSubRef=makeFunctionReference<'mutation',{folderId:string,documentId:string,mode:'delivery_deny'|'current_scope_deny'|'spoof_proof'|'bad_digest',opportunityId:string},{ok:boolean}>('teachingMutationRollbackTest:probeSubtransaction')
  const probePubRef=makeFunctionReference<'mutation',{folderId:string,documentId:string,mode:'delivery_deny'|'current_scope_deny'|'spoof_proof'|'bad_digest',opportunityId:string},unknown>('teachingMutationRollbackTest:probePublic')
  const noopRef=makeFunctionReference<'mutation',Record<string,never>,null>('teachingMutationRollbackTest:noopScheduled')
  const fixtureHolder: { current?: Awaited<ReturnType<typeof helpConsumerFixture>> } = {}

  const probe=defineTeachingMutation({
    name:'quizzes.updateQuiz',
    args:{
      folderId:v.id('folders'),
      documentId:v.id('documents'),
      mode:v.union(v.literal('delivery_deny'),v.literal('current_scope_deny'),v.literal('spoof_proof'),v.literal('bad_digest')),
      opportunityId:v.id('learnAssessmentOpportunities'),
    },
    returns:v.object({ok:v.boolean()}),
    scope:async(ctx,userId,args)=>{
      const folder=await ctx.db.get(args.folderId)
      if(!folder||folder.userId!==userId||folder.name==='BROKEN_SCOPE') return null
      return await teachingReadScope(ctx,userId,[{kind:'document',id:args.documentId}])
    },
    subtransaction:async(ctx,args)=>{
      if(args.mode==='bad_digest'){
        throw new ConvexError<TeachingMutationFailureV1>({
          version:TEACHING_MUTATION_FAILURE_VERSION,
          command:'quizzes.updateQuiz',
          argsDigest:await privacyDigest({tampered:true}),
          stage:'current_scope',
          admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'unavailable'},
          denials:[],
        })
      }
      return await ctx.runMutation(probeSubRef as never,args as never)
    },
    handler:async(ctx,args)=>{
      const folder=(await ctx.db.get(args.folderId))!
      await ctx.db.insert('folders',{userId:folder.userId,name:'SUBTX_SHOULD_ROLL_BACK',documentCount:0})
      await ctx.scheduler.runAfter(0,noopRef as never,{} as never)
      if(args.mode==='delivery_deny'){
        const opp=(await ctx.db.get(args.opportunityId))!
        const f=fixtureHolder.current!.f
        await ctx.db.patch(opp._id,{
          assignmentId:f.rows.learnMeasurementAssignments,
          purpose:{kind:'measurement_cold',assignmentId:f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'},
          contextPins:{kind:'planned_measurement',studyPlanId:f.scope.contextPins.studyPlanId,studyPlanRevisionId:f.scope.contextPins.studyPlanRevisionId,planRevision:1,planRecordRevision:1},
          assessmentPins:{kind:'measurement',itemPins:{...f.itemPins,promptDigest:`sha256:${'a'.repeat(64)}`,scoringSpecDigest:`sha256:${'a'.repeat(64)}`,supportManifestDigest:`sha256:${'a'.repeat(64)}`}},
        })
      } else if(args.mode==='current_scope_deny'){
        await ctx.db.patch(args.folderId,{name:'BROKEN_SCOPE'})
      } else if(args.mode==='spoof_proof'){
        throw new ConvexError<TeachingMutationFailureV1>({
          version:TEACHING_MUTATION_FAILURE_VERSION,
          command:'quizzes.updateQuiz',
          argsDigest:await privacyDigest({fake:true}),
          stage:'current_scope',
          admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'unavailable'},
          denials:[],
        })
      }
      return {ok:true}
    },
  })

  const customModules={
    ...modules,
    './teachingMutationRollbackTest.ts':async()=>({
      noopScheduled:internalMutation({args:{},returns:v.null(),handler:async()=>null}),
      probeSubtransaction:internalMutation(probe.internal),
      probePublic:mutation(probe.public),
    }),
  }
  const s=await helpConsumerFixture(customModules,false)
  fixtureHolder.current=s

  const folderCount=()=>s.t.run(ctx=>ctx.db.query('folders').collect()).then(rows=>rows.length)
  const scheduledCount=()=>s.t.run(ctx=>ctx.db.system.query('_scheduled_functions').collect()).then(rows=>rows.length)

  // 1) Post-handler delivery denial rolls back DB insert + scheduled job and persists requested_denied once.
  const beforeFolders=await folderCount()
  const beforeExposures=await s.exposures()
  expect(await s.owner.mutation(probePubRef,{folderId:s.f.folderId,documentId:s.f.documentId,mode:'delivery_deny',opportunityId:s.f.rows.learnAssessmentOpportunities}))
    .toEqual({admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'test_open'},value:null})
  expect(await folderCount()).toBe(beforeFolders)
  expect(await scheduledCount()).toBe(0)
  const afterDelivery=(await s.exposures()).slice(beforeExposures.length)
  expect(afterDelivery).toHaveLength(1)
  expect(afterDelivery[0]).toMatchObject({assessmentOpportunityId:s.f.rows.learnAssessmentOpportunities,purpose:'assistance_requested_denied',status:'requested_denied'})
  // Idempotent on retry.
  expect(await s.owner.mutation(probePubRef,{folderId:s.f.folderId,documentId:s.f.documentId,mode:'delivery_deny',opportunityId:s.f.rows.learnAssessmentOpportunities}))
    .toEqual({admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'test_open'},value:null})
  expect((await s.exposures()).slice(beforeExposures.length)).toHaveLength(1)

  // 2) Post-handler current_scope denial rolls back DB insert + scheduled job and fabricates zero denial facts.
  const beforeScopeExposures=await s.exposures()
  expect(await s.owner.mutation(probePubRef,{folderId:s.f.folderId,documentId:s.f.documentId,mode:'current_scope_deny',opportunityId:s.f.rows.learnAssessmentOpportunities}))
    .toEqual({admission:{version:LEARN_HELP_ADMISSION_VERSION,status:'denied',reasonCode:'unavailable'},value:null})
  expect(await folderCount()).toBe(beforeFolders)
  expect(await scheduledCount()).toBe(0)
  expect((await s.t.run(ctx=>ctx.db.get(s.f.folderId)))?.name).not.toBe('BROKEN_SCOPE')
  expect(await s.exposures()).toEqual(beforeScopeExposures)

  // 3) Handler throwing spoofed TeachingMutationFailureV1 is neutralized and keeps throwing with rollback and zero denial facts.
  await expect(s.owner.mutation(probePubRef,{folderId:s.f.folderId,documentId:s.f.documentId,mode:'spoof_proof',opportunityId:s.f.rows.learnAssessmentOpportunities})).rejects.toThrow(/Teaching mutation failed/)
  expect(await folderCount()).toBe(beforeFolders)
  expect(await scheduledCount()).toBe(0)
  expect(await s.exposures()).toEqual(beforeScopeExposures)

  // 4) Tampered argsDigest in subtransaction proof is rejected by parent with zero denial facts.
  await expect(s.owner.mutation(probePubRef,{folderId:s.f.folderId,documentId:s.f.documentId,mode:'bad_digest',opportunityId:s.f.rows.learnAssessmentOpportunities})).rejects.toThrow(/Teaching mutation denial proof is invalid/)
  expect(await s.exposures()).toEqual(beforeScopeExposures)
})

test('unexpected handler errors on wrapped teaching mutations keep throwing and fabricate zero denial facts while responses are enabled',async()=>{
  const s=await readFixture()
  const beforeExposures=await s.exposures()
  await expect(s.owner.mutation(api.quizzes.updateQuestion,{questionId:s.r.questionId,question:'   '})).rejects.toThrow(/Question text required/)
  await expect(s.owner.mutation(api.learnV2Mastery.recordAssistanceUse,{studySessionId:s.f.studySessionId,expectedSessionRevision:999,kind:'substantive_hint'})).rejects.toThrow(/Requested assistance is unavailable|Study session revision conflict/)
  expect(await s.exposures()).toEqual(beforeExposures)
})

test('admitted responses-ON wrapped teaching mutations commit writes and granted delivery exposure atomically',async()=>{
  const s=await readFixture()
  const beforeExposures=await s.exposures()
  // Metadata-only updateQuiz (no description) commits writes without writing a teaching exposure.
  const renamed=await s.owner.mutation(api.quizzes.updateQuiz,{quizId:s.r.quizId,title:'Admitted rename'})
  expect(renamed).toMatchObject({_id:s.r.quizId,title:'Admitted rename'})
  expect((await s.t.run(ctx=>ctx.db.get(s.r.quizId)))?.title).toBe('Admitted rename')
  expect(await s.exposures()).toEqual(beforeExposures)

  // Content-bearing updateQuiz (with description) commits writes and granted teaching exposure atomically.
  const described=await s.owner.mutation(api.quizzes.updateQuiz,{quizId:s.r.quizId,description:'Admitted description'})
  expect(described).toMatchObject({_id:s.r.quizId,description:'Admitted description'})
  expect((await s.t.run(ctx=>ctx.db.get(s.r.quizId)))?.description).toBe('Admitted description')
  const added=(await s.exposures()).slice(beforeExposures.length)
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({assessmentOpportunityId:s.f.rows.learnAssessmentOpportunities,purpose:'teaching',status:'granted'})
})

test('responses-OFF runs public wrapped mutations directly without exposures and fails closed on every internal subtransaction',async()=>{
  const s=await readFixture()
  await s.t.run(async ctx=>{
    await ctx.db.insert('sessionContentBlocks',{userId:HELP_OWNER.tokenIdentifier,sessionContentId:s.f.scope.contextPins.sessionContentId,order:4,kind:'faded_example',content:'OFF_HINT'})
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}})
  })
  policy.responses=false
  const beforeExposures=await s.exposures()
  const subtransactions: Array<[string, Record<string, unknown>]> = [
    ['quizzes:updateQuizTeachingSubtransaction', { quizId: s.r.quizId, title: 'Should fail' }],
    ['quizzes:updateQuestionTeachingSubtransaction', { questionId: s.r.questionId, question: 'Should fail' }],
    ['quizzes:startAttemptTeachingSubtransaction', { quizId: s.r.quizId, settings: { shuffleQuestions: false, showAllQuestions: false, immediateFeedback: false } }],
    ['quizzes:submitAnswerTeachingSubtransaction', { attemptId: s.r.attemptId, questionId: s.r.questionId, userAnswer: 'Should fail' }],
    ['quizzes:submitAllAnswersTeachingSubtransaction', { attemptId: s.r.attemptId, answers: [{ questionId: s.r.questionId, userAnswer: 'Should fail' }] }],
    ['quizzes:submitAttemptTeachingSubtransaction', { quizId: s.r.quizId, answers: [{ questionId: s.r.questionId, response: 'Should fail' }] }],
    ['learnV2Mastery:recordAssistanceUseTeachingSubtransaction', { studySessionId: s.f.studySessionId, expectedSessionRevision: 1, kind: 'substantive_hint' }],
  ]
  for (const [name, args] of subtransactions) {
    const ref=makeFunctionReference<'mutation',Record<string,unknown>,unknown>(name)
    await expect(s.owner.mutation(ref,args)).rejects.toThrow('Teaching mutation subtransaction is unavailable')
  }
  expect(await s.exposures()).toEqual(beforeExposures)
  expect(await s.t.run(ctx=>ctx.db.system.query('_scheduled_functions').collect())).toEqual([])
  // Public wrapped mutation succeeds directly in responses-OFF despite test_open opportunity.
  const renamed=await s.owner.mutation(api.quizzes.updateQuiz,{quizId:s.r.quizId,title:'Off direct rename'})
  expect(renamed).toMatchObject({_id:s.r.quizId,title:'Off direct rename'})
  expect(await s.exposures()).toEqual(beforeExposures)
})

test('a cross-folder Quiz uses its source provenance rather than only its container', async()=>{
  const s=await readFixture()
  const otherFolder=await s.owner.mutation(api.folders.createFolder,{name:'Unrelated container'})
  await s.t.run(async ctx=>{
    await ctx.db.patch(s.r.quizId,{folderId:otherFolder})
    await ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}})
  })
  expect(await s.owner.mutation(api.quizzes.getWithQuestionsDelivery,{id:s.r.quizId,idempotencyKey:'cross_folder_quiz'})).toMatchObject({admission:{status:'denied',reasonCode:'test_open'},value:null})
})

test.each(['audioOverviewJobs.getStepContext','audioOverviewJobs.getAlignmentContext','audioOverviewV2.getForWorkflow','audioOverviewV2.listAlignmentSegments'])('%s keeps capability reads out of contextual help',async path=>{
  const s=await readFixture(),capability='c'.repeat(43)
  const capabilityHash=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(capability))))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
  const alignmentId=await s.t.run(async ctx=>{
    const job=(await ctx.db.get(s.r.jobId))!,artifact=(await ctx.db.get(s.r.artifactId))!
    await ctx.db.patch(job._id,{capabilityHash})
    const overview=(await ctx.db.get(s.r.overviewId))!
    await ctx.db.insert('audioOverviewJobTurns',{userId:HELP_OWNER.tokenIdentifier,jobId:job._id,taskId:job.taskId,order:0,speaker:'host_a',text:'TEACHING_CAPABILITY_CANARY',status:'ready',audioFileId:overview.turns[0]!.audioFileId,durationMs:1000,updatedAt:Date.now()})
    return await ctx.db.insert('audioOverviewAlignments',{userId:HELP_OWNER.tokenIdentifier,episodeId:artifact.episodeId,artifactId:artifact._id,jobId:job._id,status:'pending',segmentCount:0,createdAt:Date.now(),updatedAt:Date.now()})
  })
  const query=makeFunctionReference<'query',Record<string,unknown>,unknown>(path.replace('.',':'))
  const args={jobId:s.r.jobId,capability,...(path.endsWith('getAlignmentContext')?{turnOrder:0}:{}),...(path.endsWith('listAlignmentSegments')?{alignmentId,paginationOpts:{cursor:null,numItems:10}}:{})}
  await expect(s.owner.query(query,args)).rejects.toThrow(/unavailable/)
  await s.t.run(ctx=>ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}}))
  await expect(s.owner.query(query,args)).rejects.toThrow(/test_open/)
  await s.t.run(ctx=>ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{phase:'submitted_sealed',submissionId:s.f.rows.learnResponses}))
  expect(await s.owner.query(query,args)).not.toBeNull()
})

test('unscoped legacy teaching cannot use its container to prove irrelevance',async()=>{
  const s=await readFixture(),folderId=await s.owner.mutation(api.folders.createFolder,{name:'Unrelated container'})
  await s.t.run(async ctx=>{
    await ctx.db.patch(s.r.quizId,{folderId})
    await ctx.db.patch(s.r.questionId,{sourceDocumentId:undefined})
  })
  expect(await s.owner.mutation(api.quizzes.getWithQuestionsDelivery,{id:s.r.quizId,idempotencyKey:'unknown_legacy_teaching'})).toMatchObject({admission:{status:'denied',reasonCode:'disclosure_unknown'},value:null})
  await s.t.run(ctx=>ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{phase:'submitted_sealed',submissionId:s.f.rows.learnResponses}))
  expect((await s.owner.mutation(api.quizzes.getWithQuestionsDelivery,{id:s.r.quizId,idempotencyKey:'unknown_legacy_teaching'})).admission).toMatchObject({status:'denied',reasonCode:'unavailable'})
})

async function adaptiveReadFixture(type:'artifact_workspace'|'reflection_next_move'|'cited_explanation') {
  const s=await readFixture()
  await s.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement,{enabled:true})
  await s.t.run(async ctx=>{
    const userId=HELP_OWNER.tokenIdentifier, activity=(await ctx.db.get(s.f.activityId))!
    const factual=type==='cited_explanation'
    const existingClaims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', s.f.scope.contextPins.sessionContentId)).take(33)
    for (const claim of existingClaims) { for (const support of await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)) await ctx.db.delete(support._id); await ctx.db.delete(claim._id) }
    const claimId=await ctx.db.insert('sessionContentClaims',{userId,sessionContentId:s.f.scope.contextPins.sessionContentId,order:0,claim:'TEACHING_EVIDENCE_CANARY',verifierVersion:'verifier.fixture',confidence:1})
    const supportId=await ctx.db.insert('learnClaimSupports',{userId,sessionContentClaimId:claimId,sourceExcerptId:s.f.sourceExcerptId,sourceSnapshotId:s.f.sourceSnapshotId,entailment:'entailed',verifierVersion:'verifier.fixture',confidence:1,conflictStatus:'clear',evidenceStatus:'evidence_available'})
    await ctx.db.insert('sessionContentBlocks',{userId,sessionContentId:s.f.scope.contextPins.sessionContentId,order:1,kind:'independent_application',content:'A separate practice challenge'})
    const references=[{claimId,supportId,sourceSnapshotId:s.f.sourceSnapshotId,sourceSnapshotRevision:1,sourceRecordRevision:1,sourceEffectiveStatus:'user_accepted' as const,verifierVersion:'verifier.fixture',integrityState:'accepted' as const}]
    const sequence=type==='artifact_workspace'?[{type:'artifact_workspace' as const,action:'save_artifact' as const,props:{prompt:'Make a plan',artifactKind:'plan' as const,starterText:'TEACHING_STARTER_CANARY'}}]
      :type==='reflection_next_move'?[{type:'reflection_next_move' as const,action:'accept_next_move' as const,props:{feedback:'TEACHING_REFLECTION_CANARY',nextMove:'Try a separate example',allowedDecisions:['accept','override','end'] as ('accept'|'override'|'end')[]}}]
        :[{type:'cited_explanation' as const,action:'continue' as const,props:{heading:'Explanation',explanation:'TEACHING_CANVAS_CANARY',sourceRefs:[String(s.f.sourceSnapshotId)]}}]
    const plan=await composeAdaptiveActivityPlan({...storedPlan(activity),replacesActivityId:undefined,
      objectiveId:factual?String(s.f.scope.objectiveId):null,activityClass:factual?'factual':'non_factual',purpose:'Practice a separate case',reasonCode:factual?'accepted_evidence_explanation':type==='reflection_next_move'?'reflect_on_demonstration':activity.reasonCode,
      primitiveSequence:sequence,requiredAction:type==='artifact_workspace'?{kind:'save_artifact',label:'Save artifact'}:type==='reflection_next_move'?{kind:'accept_next_move',label:'Accept next move'}:{kind:'continue',label:'Continue'},
      evaluationContract:{version:'learn-adaptive.evaluation.v1',kind:type==='artifact_workspace'?'learner_response':'acknowledgement',responseFormat:type==='artifact_workspace'?'long_text':'none',passingScorePercent:null},
      accessibilityMetadata:{heading:'Practice',instructions:'Complete the activity',focusTargetTestId:`learn-primitive-${type.replaceAll('_','-')}`,liveRegionMode:'polite'},
      pins:{learningVoidId:factual?String(s.f.learningVoidId):null,blueprintRevisionId:factual?String(s.f.scope.blueprintRevisionId):null,objectiveId:factual?String(s.f.scope.objectiveId):null,sessionContentId:factual?String(s.f.scope.contextPins.sessionContentId):null},
      evidenceReferences:factual?references.map(ref=>({...ref,claimId:String(ref.claimId),supportId:String(ref.supportId),sourceSnapshotId:String(ref.sourceSnapshotId)})):[],
      generationInputs:factual?{sessionContentRevision:1,sessionContentInputDigest:`sha256:${'a'.repeat(64)}`,generatorVersion:s.f.scope.contextPins.generatorVersion}:activity.generationInputs,
      decisionInputs:{...activity.decisionInputs,sourceInputs:factual?[{sourceSnapshotId:String(s.f.sourceSnapshotId),effectiveStatus:'user_accepted',recordRevision:1}]:[],sourceState:factual?'ready':'none',priorActivityId:type==='reflection_next_move'?'guided:1':null,priorOutcome:type==='reflection_next_move'?'completed':null}})
    const {pins:_pins,...stored}=plan
    await ctx.db.patch(activity._id,{...stored,threadId:s.f.threadId,primitivePlan:plan.primitivePlan,
      learningVoidId:factual?s.f.learningVoidId:null,blueprintRevisionId:factual?s.f.scope.blueprintRevisionId:null,objectiveId:factual?s.f.scope.objectiveId:null,sessionContentId:factual?s.f.scope.contextPins.sessionContentId:null,
      evidenceReferences:factual?references:[],status:factual?'started':'eligible',reasonText:reasonTextForActivity({activityClass:plan.activityClass,purpose:plan.purpose,reasonCode:plan.reasonCode,sourceState:plan.decisionInputs.sourceState})})
    await ctx.db.patch(s.f.threadId,{currentActivityId:activity._id,authorityKind:factual?'v2_mission':'standalone',learningVoidId:factual?s.f.learningVoidId:undefined,sourceScope:{kind:'folder',sourceId:String(s.f.folderId)},evidenceState:'ready',lifecycle:'active'})
  })
  return s
}

test.each([
  ['learnAdaptive.getArtifactCanvas','artifact_workspace'],['learnAdaptive.getReflectionCanvas','reflection_next_move'],
  ['learnAdaptiveCanvas.getCanvas','cited_explanation'],['learnAdaptiveEvidence.getThreadActivityEvidence','cited_explanation'],
] as const)('%s accounts actual teaching and blocks a newly opened check',async(path,type)=>{
  const s=await adaptiveReadFixture(type)
  const args={threadId:s.f.threadId,...(path.includes('Evidence')?{activityId:(await s.t.run(ctx=>ctx.db.get(s.f.activityId)))!.activityId}:{})}
  const query=makeFunctionReference<'query',Record<string,unknown>,unknown>(path.replace('.',':'))
  const delivery=makeFunctionReference<'mutation',Record<string,unknown>,{admission:LearnHelpAdmission,value:unknown}>(`${path.replace('.',':')}Delivery`)
  await deliveryRevision(() => s.owner.query(query,args))
  const before=(await s.exposures()).length
  const result=await s.owner.mutation(delivery,{...args,idempotencyKey:'adaptive_teaching_read'})
  expect(result.admission.status).toBe('authorized')
  expect(JSON.stringify(result.value)).toContain('TEACHING_')
  expect((await s.exposures()).slice(before).filter(row=>row.status==='granted')).toHaveLength(1)
  await s.t.run(ctx=>ctx.db.patch(s.f.rows.learnAssessmentOpportunities,{purpose:{kind:'measurement_cold',assignmentId:s.f.rows.learnMeasurementAssignments,protocolVersion:'protocol.fixture'}}))
  expect(await s.owner.mutation(delivery,{...args,idempotencyKey:'adaptive_teaching_read'})).toMatchObject({admission:{status:'denied',reasonCode:'test_open'},value:null})
})

test.each(['audioOverviewV2.resolveMediaForOwner','audioOverviewV2.resolveMediaByShareToken','audioOverviewInterjectionsV2.resolveMediaForOwner'])('%s cannot accept a learner-supplied media delivery acknowledgement',async path=>{
  const s=await readFixture(),entry=readPaths.find(([name])=>name===path)!
  const delivery=makeFunctionReference<'mutation',Record<string,unknown>,unknown>(`${path.replace('.',':')}Delivery`)
  const before=await s.exposures()
  for(const orchestrationToken of [undefined,'forged-credential-000000000000000000000']) {
    await expect(s.owner.mutation(delivery,{...entry[1](s),idempotencyKey:'forged_media_delivery',...(orchestrationToken?{orchestrationToken}:{})})).rejects.toThrow('Invalid Audio Overview orchestration credential')
  }
  expect(await s.exposures()).toEqual(before)
})
