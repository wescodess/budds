import { createHash, createHmac } from 'node:crypto'
import { api, components, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { AUDIO_OVERVIEW_PROFILE_CURRENT } from '../../../../shared/audio-overview-profile'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../../../../shared/learn-v2-session-content'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, CONVEX, SITE } from '../../environment'
import type { Input } from '../../model'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|today-learner' }
const publicApiVersion = 'learn-v2.public-api.v1'
const responseContractVersion = 'learn-v2.responses.v1'

const missingOpportunity = '99999learnAssessmentOpportunities'
const missingVoid = '99999learningVoids'
const missingSession = '99999studySessions'
const missingPlanRevision = '99999studyPlanRevisions'
const missingDueWork = '99999learnMeasurementDueWork'
const missingTodayAuthority = '99999learnMeasurementTodayAuthorities'
const missingThread = '99999learningThreads'
const missingResponseSlot = '99999learnResponseSlots'
const missingDocument = '99999documents'
const missingReportRun = '99999learnMeasurementReportRuns'
const missingViewerGrant = '99999learnMeasurementReportViewerGrants'
const missingReportFact = '99999learnMeasurementReportFacts'
const missingFamily = '99999learnMeasurementFamilies'
const missingResponse = '99999learnResponses'

const reportQueryVersion = 'learn-v2.measurement-report-query.v1'
const postSealVersion = 'learn-v2.post-seal-teaching.v1'
const helpAdmissionVersion = 'learn-v2.help-admission.v1'
const reportRequest = {
  version: reportQueryVersion,
  viewerGrantId: missingViewerGrant,
  idempotencyKey: 'parity-report-request',
  enrollmentStartAt: CLOCK - 7 * 86_400_000,
  enrollmentEndAt: CLOCK - 86_400_000,
  cutoff: CLOCK,
}
const reportRun = { reportRunId: missingReportRun }
const reportCommitBatch = {
  reportRunId: missingReportRun,
  ownerIndex: 0,
  after: 0,
  next: 0,
  isDone: true,
  bytes: 0,
  sequence: 1,
  rows: [],
}

const presentation = { assessmentOpportunityId: missingOpportunity, ledgerRevision: 1 }
const planExpiry = { learningVoidId: missingVoid, idempotencyKey: 'parity-plan-expiry' }
const sessionMissed = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-session-missed' }
const planReflow = { studyPlanRevisionId: missingPlanRevision, expectedPlanRecordRevision: 1, idempotencyKey: 'parity-plan-reflow' }

const legacySweep = { through: 1_800_000_000_000, cursor: '_end_cursor' }
const legacyClose = { opportunityId: missingOpportunity }
const ownerUser = { userId: learner.tokenIdentifier }
const authorityChange = { workId: missingDueWork }
const retireVoidWork = { userId: learner.tokenIdentifier, learningVoidId: missingVoid, workId: missingDueWork }
const closeInvalidated = { userId: learner.tokenIdentifier, opportunityId: missingOpportunity, authorityId: missingTodayAuthority }
const todayWorkBatch = { items: [{ userId: learner.tokenIdentifier, workId: missingDueWork, generation: 1 }] }

const canvasPrepare = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-canvas-prepare' }
const canvasStart = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'parity-canvas-start' }
const canvasAttach = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-canvas-attach' }
const canvasDeliver = { threadId: missingThread, idempotencyKey: 'parity-canvas-deliver' }
const canvasSubmit = {
  threadId: missingThread,
  activityId: 'parity-activity',
  studySessionId: missingSession,
  expectedSessionRevision: 1,
  expectedRevision: 1,
  response: 'answer',
  confidence: 3,
  idempotencyKey: 'parity-canvas-submit',
}

const assessmentGrant = { version: publicApiVersion, assessmentOpportunityId: missingOpportunity, expectedRevision: 1, idempotencyKey: 'parity-assessment-grant' }
const assessmentDelivery = { version: publicApiVersion, assessmentOpportunityId: missingOpportunity, idempotencyKey: 'parity-assessment-delivery' }
const assessmentStateDelivery = { version: publicApiVersion, assessmentOpportunityId: missingOpportunity, idempotencyKey: 'parity-assessment-state-delivery' }

const masteryAccept = {
  tokenIdentifier: learner.tokenIdentifier,
  submission: {
    version: responseContractVersion,
    idempotencyKey: 'parity-mastery-accept',
    response: {
      target: { assessmentOpportunityId: missingOpportunity },
      expectedRevision: 1,
      payload: { kind: 'text', text: 'answer' },
    },
  },
}
const masteryCompat = {
  tokenIdentifier: learner.tokenIdentifier,
  studySessionId: missingSession,
  expectedSessionRevision: 1,
  expectedContentRevision: 1,
  expectedPlanRecordRevision: 1,
  expectedBlueprintRecordRevision: 1,
  response: 'answer',
  confidence: 3,
  idempotencyKey: 'parity-mastery-compat',
}
const masteryStoredToday = { ...masteryCompat, assessmentOpportunityId: missingOpportunity }

const responseAccept = {
  version: responseContractVersion,
  idempotencyKey: 'parity-response-accept',
  response: {
    target: { responseSlotId: missingResponseSlot },
    expectedRevision: 1,
    payload: { kind: 'text', text: 'answer' },
  },
}
const responseTerminalize = {
  version: publicApiVersion,
  target: { responseSlotId: missingResponseSlot },
  expectedRevision: 1,
  idempotencyKey: 'parity-response-terminalize',
  reason: 'cancelled',
}

const journeyMission = { learningVoidId: null, idempotencyKey: 'parity-journey-mission' }
const journeyCurrentMission = { idempotencyKey: 'parity-journey-current' }

const studyStart = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'parity-study-start' }
const studyDeliver = { studySessionId: missingSession, idempotencyKey: 'parity-study-deliver' }

const commitIngestionFailure = { id: missingDocument, failureReason: 'parity-missing-document' }

async function entitledLearner(t: Backend) {
  await t.withIdentity(learner).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: learner.tokenIdentifier, enabled: true })
}

const planSchedulingInput = {
  version: 'learn-v2.schedule-input.v1' as const,
  timezone: 'UTC',
  startLocalDate: '2026-10-05',
  targetLocalDate: '2026-10-09',
  sessionMinutes: 30,
  minRestMinutes: 0,
  availability: [
    { weekday: 1, start: '09:00', end: '13:00' },
    { weekday: 2, start: '09:00', end: '13:00' },
    { weekday: 3, start: '09:00', end: '13:00' },
    { weekday: 4, start: '09:00', end: '13:00' },
    { weekday: 5, start: '09:00', end: '13:00' },
  ],
  blackoutDates: [] as string[],
  reviewIntervalsDays: [1],
}

async function ordinaryPlanBlueprint(t: Backend) {
  await entitledLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity plan sources' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId, title: 'Parity plan void', idempotencyKey: 'setup-plan-void',
  })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid!._id, expectedVoidRevision: 1, idempotencyKey: 'setup-plan-blueprint',
  })
  await t.run(async (ctx) => {
    await ctx.db.patch(learningVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint!._id, revision: 5 })
    await ctx.db.patch(blueprint!._id, { status: 'accepted', recordRevision: 4 })
    for (const order of [0, 1]) {
      await ctx.db.insert('learnObjectives', {
        userId: learner.tokenIdentifier, blueprintRevisionId: blueprint!._id, order,
        title: `Objective ${order + 1}`, estimatedMinutes: 30,
      })
    }
  })
  return { owner, learningVoidId: learningVoid!._id, blueprintRevisionId: blueprint!._id }
}

async function ordinaryPlanPreview(t: Backend) {
  const scope = await ordinaryPlanBlueprint(t)
  const preview = await scope.owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId: scope.learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    expectedVoidRevision: 5,
    expectedBlueprintRecordRevision: 4,
    idempotencyKey: 'setup-plan-preview',
    schedulingInput: planSchedulingInput,
  })
  const studyPlanRevisionId = preview._id as Id<'studyPlanRevisions'>
  return { ...scope, studyPlanRevisionId }
}

async function ordinaryAcceptedPlan(t: Backend) {
  const scope = await ordinaryPlanPreview(t)
  await scope.owner.mutation(api.learnV2Plans.acceptPlanPreview, {
    studyPlanRevisionId: scope.studyPlanRevisionId,
    expectedVoidRevision: 5,
    expectedPlanRecordRevision: 1,
    idempotencyKey: 'setup-plan-accept',
  })
  const firstSession = await t.run(async ctx =>
    await ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', learner.tokenIdentifier).eq('studyPlanRevisionId', scope.studyPlanRevisionId))
      .first(),
  )
  if (!firstSession) throw new Error('Expected a scheduled study session')
  return { ...scope, firstSession }
}

async function entitledAdaptiveLearner(t: Backend) {
  await entitledLearner(t)
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', learner.tokenIdentifier)).unique()
    if (user) await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK } })
  })
}

async function ordinarySourceFixture(t: Backend, status: 'evaluated' | 'user_accepted' = 'evaluated') {
  await entitledLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity source review' })
  const ids = await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Source review void', status: 'source_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: CLOCK, updatedAt: CLOCK })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId, origin: 'user_url', externalKey: 'parity-source-key', canonicalUrl: 'https://example.invalid/source', publicLocator: 'https://example.invalid/source', title: 'Parity source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status, effectiveStatus: status, rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK, updatedAt: CLOCK })
    await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    return { folderId, learningVoidId, blueprintRevisionId, sourceIdentityId, sourceSnapshotId }
  })
  return { owner, ...ids }
}

async function ordinaryMapReviewFixture(t: Backend) {
  await entitledLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity map review' })
  const ids = await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Map review void', status: 'map_review', revision: 2, createdAt: CLOCK, updatedAt: CLOCK })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId, revision: 1, recordRevision: 2, status: 'map_review', createdAt: CLOCK, updatedAt: CLOCK })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId, origin: 'user_url', externalKey: 'parity-map-source', title: 'Map source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK, updatedAt: CLOCK })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    const milestoneIds: Id<'learnMilestones'>[] = []
    for (let m = 0; m < 3; m++) {
      milestoneIds.push(await ctx.db.insert('learnMilestones', { userId, blueprintRevisionId, order: m, title: `Milestone ${m + 1}` }))
    }
    const objectiveIds: Id<'learnObjectives'>[] = []
    for (let o = 0; o < 6; o++) {
      const objectiveId = await ctx.db.insert('learnObjectives', {
        userId, blueprintRevisionId, stableKey: `o${o + 1}`, milestoneId: milestoneIds[Math.floor(o / 2)]!, order: o,
        title: `Objective ${o + 1}`, capability: `Explain topic ${o + 1} from evidence`, estimatedMinutes: 30, depth: 'working', coverage: 'strong',
        assessmentContract: { version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text', instructions: 'Explain from evidence.', passingScorePercent: 80, criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }] },
      })
      objectiveIds.push(objectiveId)
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    }
    return { folderId, learningVoidId, blueprintRevisionId, sourceSnapshotId, sourceExcerptId, milestoneId: milestoneIds[0]!, objectiveId: objectiveIds[0]!, objectiveIds }
  })
  return { owner, ...ids }
}

async function calibrationFixture(t: Backend, opts: { reserve?: boolean, dispatch?: boolean, recordAttempts?: number } = {}) {
  const scope = await ordinaryMapReviewFixture(t)
  await scope.owner.mutation(api.learnV2MapCalibration.acceptBlueprintMap, {
    blueprintRevisionId: scope.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 'setup-cal-accept-map',
  })
  const excerptHash = `sha256:${createHash('sha256').update('Gravity attracts masses.').digest('hex')}`
  const rubricSnapshot = JSON.stringify({
    version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text',
    instructions: 'Explain from evidence.', passingScorePercent: 80,
    criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }],
  })
  const makeReserveArgs = (objectiveId: Id<'learnObjectives'>, idempotencyKey: string) => ({
    tokenIdentifier: learner.tokenIdentifier,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId,
    expectedBlueprintRecordRevision: 3,
    expectedVoidRevision: 3,
    response: 'Gravity attracts masses proportionally.',
    confidence: 4,
    usedHint: false,
    usedReveal: false,
    idempotencyKey,
  })
  const makeRecordArgs = (objectiveId: Id<'learnObjectives'>, idempotencyKey: string, jobId: Id<'learnJobs'>, leaseToken: string) => ({
    tokenIdentifier: learner.tokenIdentifier,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId,
    expectedBlueprintRecordRevision: 3,
    expectedVoidRevision: 3,
    idempotencyKey,
    serverScorePercent: 90,
    usedHint: false,
    usedReveal: false,
    confidence: 4,
    rubricVersion: 'learn-v2.assessment.v1',
    response: 'Gravity attracts masses proportionally.',
    scorerVersion: 'learn-v2.calibration-scorer.v1',
    scorerModel: 'openai/gpt-4o-mini',
    criterionResultsJson: JSON.stringify([{ key: 'accuracy', awarded: true, rationale: 'Matches evidence.' }]),
    rubricSnapshot,
    providerResponseId: `parity-cal-resp-${idempotencyKey}`,
    scoringJobId: jobId,
    scoringLeaseToken: leaseToken,
    scoredSourceSnapshotIds: [scope.sourceSnapshotId],
    scoredContentRevisionPins: [{
      sourceSnapshotId: String(scope.sourceSnapshotId),
      sourceExcerptId: String(scope.sourceExcerptId),
      locator: 'p:1',
      revision: 1,
      recordRevision: 1,
      sourceRevision: null,
      evidenceContentHash: excerptHash,
    }],
    scoredVerifierVersions: ['learn-v2.calibration-evidence-policy.v1'],
  })
  const attemptIds: Id<'masteryAttempts'>[] = []
  for (let i = 0; i < (opts.recordAttempts ?? 0); i++) {
    const objId = scope.objectiveIds[i]!
    const key = `setup-cal-attempt-${i + 1}`
    const reserved = await t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, makeReserveArgs(objId, key))
    if (reserved.kind !== 'acquired') throw new Error(`Expected acquired calibration job, got ${reserved.kind}`)
    await t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
      tokenIdentifier: learner.tokenIdentifier, jobId: reserved.jobId, leaseToken: reserved.leaseToken, expectedRevision: reserved.revision,
    })
    const recorded = await t.mutation(internal.learnV2MapCalibration.recordCalibrationAttempt, makeRecordArgs(objId, key, reserved.jobId, reserved.leaseToken))
    attemptIds.push(recorded.attemptId)
  }
  let jobId: Id<'learnJobs'> | undefined
  let leaseToken: string | undefined
  let revision: number | undefined
  if (opts.reserve || opts.dispatch) {
    const reserved = await t.mutation(internal.learnV2MapCalibration.reserveCalibrationScoring, makeReserveArgs(scope.objectiveId, 'parity-cal-attempt'))
    if (reserved.kind !== 'acquired') throw new Error(`Expected acquired calibration job, got ${reserved.kind}`)
    jobId = reserved.jobId
    leaseToken = reserved.leaseToken
    revision = reserved.revision
    if (opts.dispatch) {
      const dispatched = await t.mutation(internal.learnV2MapCalibration.markCalibrationScoringDispatched, {
        tokenIdentifier: learner.tokenIdentifier, jobId, leaseToken, expectedRevision: revision,
      })
      revision = dispatched.revision
    }
  }
  return { ...scope, makeReserveArgs, makeRecordArgs, jobId, leaseToken, revision, attemptIds }
}

async function ordinaryCanvasFixture(t: Backend) {
  await entitledAdaptiveLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity Canvas sources' })
  const ids = await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Explain gravity', status: 'active', revision: 1, createdAt: CLOCK, updatedAt: CLOCK })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: CLOCK, updatedAt: CLOCK })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, order: 0, title: 'Explain gravity',
      assessmentContract: { version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text', instructions: 'Explain from the evidence.', passingScorePercent: 80, criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }] },
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId, learningVoidId, revision: 1, recordRevision: 5, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 3, acceptedAt: CLOCK, createdAt: CLOCK })
    await ctx.db.patch(studyPlanId, { activeRevisionId: studyPlanRevisionId })
    const studySessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 2, scheduledStartAt: CLOCK - 1_000, scheduledEndAt: CLOCK + 30 * 60_000, timezone: 'UTC' })
    const sessionContentId = await ctx.db.insert('sessionContent', {
      userId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 1, status: 'published',
      inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', providerModel: 'test/mastery-model',
      assessmentRubricSnapshot: JSON.stringify({ version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text', instructions: 'Explain from the evidence.', passingScorePercent: 80, criteria: [{ key: 'accuracy', description: 'Accurate explanation.', weightPercent: 100 }] }),
      createdAt: CLOCK, publishedAt: CLOCK,
    })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: 0, kind: 'explanation', content: 'Gravity attracts masses.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: 1, kind: 'independent_application', content: 'Explain why an apple falls.', claimOrdersJson: '[0,1]' })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: 2, kind: 'worked_example', content: 'The apple accelerates toward Earth.', claimOrdersJson: '[0]' })
    await ctx.db.insert('sessionContentBlocks', { userId, sessionContentId, order: 3, kind: 'faded_example', content: 'Think about mass and distance.', claimOrdersJson: '[0]' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId, origin: 'user_url', externalKey: 'gravity-source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId, coverage: 'strong' })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId, locator: 'p:1', excerpt: 'Gravity attracts masses.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId, sessionContentId, order: 0, claim: 'Gravity attracts masses.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', { userId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    const laterSourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId, origin: 'user_url', externalKey: 'apple-source' })
    const laterSourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, sourceIdentityId: laterSourceIdentityId, learningVoidId, blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: laterSourceSnapshotId, coverage: 'strong' })
    const laterExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: laterSourceSnapshotId, locator: 'p:2', excerpt: 'Earth attracts nearby apples.', rightsStatus: 'permitted' })
    const laterClaimId = await ctx.db.insert('sessionContentClaims', { userId, sessionContentId, order: 1, claim: 'Earth attracts nearby apples.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    await ctx.db.insert('learnClaimSupports', { userId, sessionContentClaimId: laterClaimId, sourceExcerptId: laterExcerptId, sourceSnapshotId: laterSourceSnapshotId, entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    return { folderId, learningVoidId, blueprintRevisionId, objectiveId, studyPlanRevisionId, studySessionId, sessionContentId, sourceSnapshotId }
  })
  return { owner, ...ids }
}

async function attachedCanvasFixture(t: Backend, startSession = true) {
  const scope = await ordinaryCanvasFixture(t)
  const attached = await scope.owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: scope.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'setup-canvas-attach',
  })
  if (attached.kind !== 'attached') throw new Error(`Expected attached Canvas session, got ${attached.kind}`)
  if (startSession) {
    await scope.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: scope.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'setup-canvas-start',
    })
  }
  const canvas = await scope.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  if (!canvas) throw new Error('Expected live Canvas projection')
  return { ...scope, attached, canvas }
}

async function deletingV2Thread(t: Backend, withJob = false) {
  const scope = await ordinaryPlanBlueprint(t)
  const created = await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const threadId = await ctx.db.insert('learningThreads', {
      userId, authorityKind: 'v2_mission', learningVoidId: scope.learningVoidId,
      intent: 'understand', originalNeed: 'Parity delete thread', availableTime: '15',
      sourceScope: { kind: 'none' }, lifecycle: 'active', evidenceState: 'ready',
      revision: 1, deletionStartedAt: CLOCK, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const jobId = withJob
      ? await ctx.db.insert('learnAdaptiveThreadDeletionJobs', {
          userId, threadId, phase: 'children', status: 'queued', attempts: 0, createdAt: CLOCK, updatedAt: CLOCK,
        })
      : undefined
    return { threadId, jobId }
  })
  return { ...scope, ...created }
}

const missingExecution = '99999learnScoringExecutions'
const scorerVersion = 'learn-v2.mastery-scorer.v1'
const openRouterMasteryOutbound = [{
  method: 'POST',
  urlPrefix: 'https://gateway.ai.cloudflare.com/',
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    id: 'gen-parity-mastery-1',
    model: 'openai/gpt-4o-mini',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }),
}]

function contentCandidateJson(snapshotId: Id<'learnSourceSnapshots'>) {
  return JSON.stringify({
    version: 'learn-v2.session-content.v1',
    generatorVersion: 'session-content-parity',
    assessmentRubric: {
      version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text',
      instructions: 'Explain the concept.', passingScorePercent: 80,
      criteria: [{ key: 'accuracy', description: 'Is accurate.', weightPercent: 100 }],
    },
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({ order, kind, content: `${kind} content`, claimOrders: [0] })),
    claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: [String(snapshotId)] }],
  })
}

function contentVerifierJson(snapshotId: Id<'learnSourceSnapshots'>, excerptId: Id<'learnSourceExcerpts'>) {
  return JSON.stringify({
    version: 'learn-v2.entailment.v2',
    decisions: [{
      claimOrder: 0, sourceSnapshotId: String(snapshotId), sourceExcerptId: String(excerptId),
      decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.9,
    }],
  })
}

async function sessionGenFixture(t: Backend, opts: { status?: 'queued' | 'leased' | 'running' | 'failed', expired?: boolean } = {}) {
  await entitledLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity content gen' })
  return await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const voidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Gen void', status: 'scheduled', revision: 2, createdAt: CLOCK, updatedAt: CLOCK })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId: voidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: CLOCK, updatedAt: CLOCK })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId, blueprintRevisionId, order: 0, title: 'Objective',
      assessmentContract: { version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text', instructions: 'Explain the concept.', passingScorePercent: 80, criteria: [{ key: 'accuracy', description: 'Is accurate.', weightPercent: 100 }] },
    })
    const planId = await ctx.db.insert('studyPlans', { userId, learningVoidId: voidId, revision: 1, createdAt: CLOCK })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, createdAt: CLOCK })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionStatus = opts.status === 'failed' ? 'blocked' as const : 'planned' as const
    const sessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: sessionStatus, revision: 1, scheduledStartAt: CLOCK + 60_000 })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: voidId, origin: 'user_url', externalKey: 'parity-gen-source' })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: CLOCK })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: snapshotId, locator: 'page:1', excerpt: 'The source supports this fact.', rightsStatus: 'permitted' })
    await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    const leased = opts.status === 'leased' || opts.status === 'running'
    const jobId = await ctx.db.insert('learnJobs', {
      userId, learningVoidId: voidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId, studySessionId: sessionId,
      type: 'session_content_generation', status: opts.status ?? 'queued', revision: 1, idempotencyKey: 'parity-gen-job',
      inputDigest: 'sha256:input', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1,
      attempts: leased ? 1 : 0, dispatchSupportingSourceSnapshotIds: [snapshotId],
      ...(leased ? { leaseToken: 'parity-gen-lease', leaseExpiresAt: opts.expired ? CLOCK - 10_000 : CLOCK + 300_000 } : {}),
      createdAt: CLOCK, updatedAt: CLOCK,
    })
    return { folderId, voidId, blueprintRevisionId, objectiveId, planRevisionId, sessionId, snapshotId, excerptId, jobId }
  })
}

async function startedMasteryFixture(t: Backend) {
  const scope = await ordinaryCanvasFixture(t)
  await scope.owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: scope.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'setup-mastery-start',
  })
  const baseArgs = {
    studySessionId: scope.studySessionId,
    expectedSessionRevision: 3,
    expectedContentRevision: 1,
    expectedPlanRecordRevision: 5,
    expectedBlueprintRecordRevision: 3,
    response: 'Gravity attracts masses toward each other.',
    confidence: 4,
    idempotencyKey: 'parity-mastery-attempt',
  }
  return { ...scope, baseArgs }
}

async function leasedMasteryFixture(t: Backend, dispatch = false) {
  const scope = await startedMasteryFixture(t)
  const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs })
  if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery scoring job, got ${begun.kind}`)
  if (dispatch) {
    await t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: learner.tokenIdentifier, jobId: begun.jobId, leaseToken: begun.leaseToken,
    })
  }
  return { ...scope, jobId: begun.jobId, leaseToken: begun.leaseToken }
}

async function connectedCalendarFixture(t: Backend, withProjection: 'none' | 'reserving' | 'projected' | 'proposal' = 'none') {
  const scope = await ordinaryAcceptedPlan(t)
  const connectionId = await scope.owner.mutation(api.calendarConnections.upsertConnection, {
    provider: 'google',
    accessToken: btoa('parity-access-token'),
    refreshToken: btoa('parity-refresh-token'),
    expiresAt: CLOCK + 3_600_000,
    timezone: 'UTC',
    grantedScopes: [
      'https://www.googleapis.com/auth/calendar.events.owned',
      'https://www.googleapis.com/auth/calendar.events.freebusy',
    ],
    learnV2ConsentVersion: 1,
  })
  const extra = await t.run(async (ctx) => {
    if (withProjection === 'none') return {}
    const projectionId = await ctx.db.insert('calendarProjections', {
      userId: learner.tokenIdentifier,
      calendarConnectionId: connectionId,
      studySessionId: scope.firstSession._id,
      studyPlanRevisionId: scope.studyPlanRevisionId,
      pinnedPlanRevision: 2,
      pinnedSessionRevision: scope.firstSession.revision,
      provider: 'google',
      externalEventId: 'b0123456789abcdef0123456789abcdef0123456789abcdef01',
      status: withProjection === 'reserving' ? 'reserving' : 'projected',
      providerCreateLeaseToken: withProjection === 'reserving' ? 'parity-cal-lease' : undefined,
      providerCreateLeaseExpiresAt: withProjection === 'reserving' ? CLOCK + 60_000 : undefined,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const proposalId = withProjection === 'proposal'
      ? await ctx.db.insert('calendarReconciliationProposals', {
          userId: learner.tokenIdentifier,
          calendarConnectionId: connectionId,
          projectionId,
          kind: 'moved',
          status: 'open',
          expectedPlanRecordRevision: 2,
          expectedSessionRevision: scope.firstSession.revision,
          proposedStartAt: scope.firstSession.scheduledStartAt + 3_600_000,
          proposedEndAt: (scope.firstSession.scheduledEndAt ?? scope.firstSession.scheduledStartAt + 1_800_000) + 3_600_000,
          expiresAt: CLOCK + 86_400_000,
          createdAt: CLOCK,
          updatedAt: CLOCK,
        })
      : undefined
    return { projectionId, proposalId }
  })
  return { ...scope, connectionId, ...extra }
}

async function retentionScopedThreadFixture(t: Backend) {
  const scope = await attachedCanvasFixture(t)
  const docId = await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId: learner.tokenIdentifier, folderId: scope.folderId, filename: 'parity-source.pdf',
      fileSize: 1024, status: 'success',
    })
    await ctx.db.patch(scope.attached.threadId, { sourceScope: { kind: 'document', sourceId: String(documentId) } })
    return documentId
  })
  return { ...scope, documentId: docId }
}

async function retentionDocContributionFixture(t: Backend) {
  const scope = await attachedCanvasFixture(t)
  return await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId: learner.tokenIdentifier, folderId: scope.folderId, filename: 'parity-contrib.pdf',
      fileSize: 1024, status: 'success',
    })
    await ctx.db.insert('learningThreadContributions', {
      userId: learner.tokenIdentifier, threadId: scope.attached.threadId,
      sourceFeature: 'documents', sourceIdentity: String(documentId), sourceRevision: 'rev-1',
      contributionKind: 'source', provenanceVersion: 'learn-adaptive.contribution.v1',
      provenanceKey: 'parity-contrib-1', classification: 'non_factual', metadata: {},
      sourceStatus: 'available', idempotencyKeyHash: `sha256:${'1'.repeat(64)}`,
      requestFingerprint: `sha256:${'2'.repeat(64)}`, createdAt: CLOCK,
    })
    return { documentId }
  })
}

async function retentionManifestFolderFixture(t: Backend) {
  const scope = await ordinaryPlanBlueprint(t)
  return await t.run(async (ctx) => {
    const folderId = (await ctx.db.get(scope.learningVoidId))!.folderId
    const manifestId = await ctx.db.insert('learnFolderSourceManifests', {
      userId: learner.tokenIdentifier, learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
      rootFolderId: folderId, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, recordRevision: 1,
      status: 'frozen', coverage: 'complete', idempotencyKey: 'parity-manifest-1', requestFingerprint: 'parity-fp',
      explicitDocumentIds: [], explicitDocumentCursor: 0, nextFolderOrder: 1, nextEntryOrder: 0,
      entryCount: 0, availableCount: 0, unavailableCount: 0, createdAt: CLOCK, frozenAt: CLOCK,
    })
    await ctx.db.insert('learnFolderSourceManifestFolders', {
      userId: learner.tokenIdentifier, manifestId, folderId, name: 'Root', folderRevision: 'rev-1',
      depth: 0, order: 0, stage: 'complete', documentCount: 0,
    })
    return { folderId }
  })
}

const workerToken = 'ci-only-worker-token-0000000000000000'
const audioCapability = createHash('sha256').update('parity-audio-job-cap').digest('base64url')
const audioCapHash = createHash('sha256').update(audioCapability).digest('base64url')

async function docFixture(t: Backend, status: 'processing' | 'indexing' | 'success' | 'failed') {
  await entitledLearner(t)
  const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity doc folder' })
  const r2Key = `parity/${folderId}/notes.md`
  const documentId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('documents', {
      userId: learner.tokenIdentifier,
      folderId,
      filename: 'notes.md',
      fileSize: 256,
      status,
      r2Key: status === 'processing' ? undefined : r2Key,
      contentHash: status === 'success' ? 'a'.repeat(64) : undefined,
      sourceRevision: status === 'success' ? `sha256:${'a'.repeat(64)}` : undefined,
    })
    await ctx.db.patch(folderId, { documentCount: 1 })
    return id
  })
  return { folderId, documentId, r2Key }
}

async function activeDeletionJobFixture(
  t: Backend,
  phase: 'documents' | 'learnV2',
  updatedAt: number,
) {
  const scope = phase === 'learnV2' ? await ordinaryPlanBlueprint(t) : null
  if (!scope) await entitledLearner(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('accountDeletionJobs', {
      userId: learner.tokenIdentifier,
      status: 'active',
      phase,
      startedAt: updatedAt,
      updatedAt,
    })
  })
}

async function pendingCleanupFixture(t: Backend, attempts: number) {
  await entitledLearner(t)
  return await t.run(async (ctx) => {
    const fileId = await ctx.storage.store(new Blob(['cleanup parity'], { type: 'text/plain' }))
    return await ctx.db.insert('pendingCleanup', {
      userId: learner.tokenIdentifier,
      documentId: 'parity-cleanup-doc',
      fileId,
      kind: 'convex-storage',
      attempts,
    })
  })
}

async function courseFixture(
  t: Backend,
  phase?: 'settleCalendarCleanup' | 'providerEvents',
  opts: { leaseToken?: string, updatedAt?: number } = {},
) {
  await entitledLearner(t)
  const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity course folder' })
  return await t.run(async (ctx) => {
    const now = opts.updatedAt ?? CLOCK
    const courseId = await ctx.db.insert('courses', {
      userId: learner.tokenIdentifier,
      folderId,
      title: 'Parity course',
      status: phase ? 'deleting' : 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections: [],
      completedSectionCount: 0,
      totalSectionCount: 0,
      webSearchEnabled: false,
      createdAt: now,
      updatedAt: now,
    })
    const jobId = phase
      ? await ctx.db.insert('courseDeletionJobs', {
          userId: learner.tokenIdentifier,
          courseId,
          status: 'active',
          phase,
          attempts: 0,
          nextAttemptAt: now,
          leaseToken: opts.leaseToken,
          leaseExpiresAt: opts.leaseToken ? CLOCK + 60_000 : undefined,
          createdAt: now,
          updatedAt: now,
        })
      : undefined
    return { folderId, courseId, jobId }
  })
}

async function audioFixture(
  t: Backend,
  opts: {
    staleJob?: boolean
    failedWithTurn?: boolean
    withOverview?: boolean
    withEpisode?: boolean
    interjectionStatus?: 'reserved' | 'scripting' | 'rendering'
  } = {},
) {
  await entitledLearner(t)
  const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity audio folder' })
  return await t.run(async (ctx) => {
    const userId = learner.tokenIdentifier
    const ts = opts.staleJob ? CLOCK - 3 * 3_600_000 : CLOCK
    const taskId = await ctx.db.insert('tasks', {
      userId,
      folderId,
      type: 'audio-overview-generation',
      status: opts.failedWithTurn ? 'failed' : 'running',
      title: 'Parity audio task',
      createdAt: ts,
      updatedAt: ts,
    })
    const jobId = await ctx.db.insert('audioOverviewJobs', {
      userId,
      taskId,
      folderId,
      idempotencyKey: 'parity_audio_job_key_001',
      capabilityHash: audioCapHash,
      status: opts.failedWithTurn ? 'failed' : 'running',
      stage: opts.failedWithTurn ? 'failed' : 'preparing',
      completedTurns: 0,
      createdAt: ts,
      updatedAt: ts,
    })
    if (opts.failedWithTurn) {
      await ctx.db.insert('audioOverviewJobTurns', {
        jobId,
        taskId,
        userId,
        order: 0,
        speaker: 'host_a',
        text: 'Hello',
        status: 'pending',
        updatedAt: ts,
      })
    }
    let episodeId: Id<'audioOverviewEpisodes'> | undefined
    let manifestId: Id<'audioOverviewSourceManifests'> | undefined
    if (opts.withEpisode) {
      manifestId = await ctx.db.insert('audioOverviewSourceManifests', {
        jobId,
        taskId,
        userId,
        folderId,
        schemaVersion: 2,
        revision: 'rev-1',
        contentHash: 'a'.repeat(64),
        planFingerprint: 'fp-1',
        entryCount: 0,
        frozenAt: ts,
      })
      const outlineId = await ctx.db.insert('audioOverviewOutlines', {
        jobId,
        taskId,
        userId,
        narrativeArc: 'Parity arc',
        learningObjectiveCount: 1,
        createdAt: ts,
      })
      const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', {
        jobId,
        taskId,
        userId,
        claimCount: 0,
        supportedClaimCount: 0,
        createdAt: ts,
      })
      episodeId = await ctx.db.insert('audioOverviewEpisodes', {
        jobId,
        taskId,
        userId,
        folderId,
        sourceManifestId: manifestId,
        outlineId,
        claimLedgerId,
        schemaVersion: 2,
        title: 'Parity episode',
        model: 'gemini-2.5-flash',
        audioProfileId: 'profile-v2',
        audioProfileVersion: '1',
        renderer: 'gemini',
        hostAVoice: 'asteria',
        hostBVoice: 'orion',
        requestedLengthMinutes: 5,
        complexity: 'beginner',
        status: 'ready',
        sceneCount: 1,
        utteranceCount: 1,
        createdAt: ts,
        updatedAt: ts,
      })
    }
    const overviewId = opts.withOverview
      ? await ctx.db.insert('audioOverviews', {
          userId,
          folderId,
          taskId,
          ...(episodeId ? { episodeId } : {}),
          title: 'Parity overview',
          status: 'ready',
          turns: [],
          voiceProfile: { hostA: 'asteria', hostB: 'orion' },
          totalDurationMs: 1_000,
        })
      : undefined
    const interjectionId = opts.interjectionStatus && overviewId && episodeId && manifestId
      ? await ctx.db.insert('audioOverviewInterjectionsV2', {
          audioOverviewId: overviewId,
          episodeId,
          sourceManifestId: manifestId,
          jobId,
          userId,
          idempotencyKey: 'interj_0000000001',
          insertedAfterTurnIndex: 0,
          question: 'Why does gravity pull objects together?',
          model: 'gemini-2.5-flash',
          audioProfileId: 'profile-v2',
          audioProfileVersion: '1',
          renderer: 'gemini',
          hostAVoice: 'asteria',
          hostBVoice: 'orion',
          status: opts.interjectionStatus,
          utteranceCount: 0,
          scriptingClaimedAt: opts.interjectionStatus === 'scripting' ? CLOCK - 60_000 : undefined,
          createdAt: ts,
          updatedAt: ts,
        })
      : undefined
    return { folderId, taskId, jobId, episodeId, overviewId, interjectionId }
  })
}

const syntheticParityPublicJwk = '{"kty":"RSA","n":"2ksx7v9IZoCTzb0r5lek4Jt1WJFbslYfw8r2NdOga7zjAV_G1cluLuN82_493S67AGVE9yGfnMVZr1ghzVgG7XhGTM68fzLQwcUd9DlN3mKRc1U29RWtpHkpSE9pgvvNczAcFDZOjoHBn2s-7Rf-BYa2CQAsDnSFI2wNUlat-WovvK4zg_adiIHy3Cf37x3GE48o7FvAVFmBWSjb0HjbsgT2ttWbk0A8vYdYyCfVyXzXbaGwJaEXuor2t3VCBlshfwCkj--2XJbHbtXYn6GgWtMaSMo8ELzO89FN62BdyYfGXZ_mwON3Lso_aqixOR8eFK4KIYVfTURHvc4GsPAxPw","e":"AQAB"}'
const syntheticParityCiphertext = 'd38fa0fa826eaa74203a5d6d398a32daf88a3a58a6740c1b51f1f48a008cfa8ca386accd874095d0af12d271eced8c943e86c1aafe656b4971bd915d2a764f5f8251c7e71e3ca22ffb33d08727b5d214fa3df3f93130d5db064c0269dc135adee4e6951f2e046f71248c410f915d96223e28696a1f441e158acf192b8d5d1570e62029ae57cc1377ea282695ec66c2b3970f86a21efde6ee076311ca557d5a93bee11d3aa725414decfc41313fcee3dd7544713421dc584e7073065076a49b16cf339ba97991eabf421ecb5c6c1a643619f6c660316941fff32f072d2db93d4ad832411ee1e21789b186046e369545b1179b2d4fbcd74b0d33d5e06bdd8a3c743985aa4a0219f2cdc7b1135541fdd76392ea32f64572c7e2615050b5afc18f1ba7981885904abeac4e4efe29883ac3cb850450f1a2079b532a8d2efa0ae20e089d296d88bf10285eca771da1c7ddeb881414e3f5ca2a21a925cf6ee67c9fe1f727823ebf812f5ade3cac0c126023135b7000eada37077bae0df28fc54550f403f7652fe754338edff9a1f2a7e954ac2a8a49af57727b65ed8504762437ed55ac85d150304806abbeb956a51e6834e9d151e1433583180ba11945525bcfe75cf0f3656b76072907d12ddde8988cce1351cd0f67b22773985876e7330ab9ef91adb31e7a8a819e035e25d7d6ac552286aeb22c30d236aa00e5bc116ed77b09e10f1eea23527c5929d2b62edba9cbf5b1c0887f3f1de8dcef76d02118f0c2e0758e25ba22263e9985026bf51a90c07f3233a2d489908098a045dfb834d01dd2797943e4ecafb387ed6266d4c12d9f81dfbc8162b9f65a08f94a9876c6ba2701dd036d9adace52ae8cc1dff0e9776254027a20bc2ea927bb60e637a3220b7c1843081987b62384d88835c9040f3d9700231a51c18c0f5ffa8cca2bf97da19a3fd542ccd888bd0d79311a5cb24ea335fb337ea912b5a0f21fb8159af96fe44765531f7d4199609ea442d0a4b6afe55385558eb6fb40e02e0c192d18297f04fa75d6b2118ad96b4f157036ef473b2b46ced70a741651819cc9811e262ea3c9981c25876b95ff3778fd3e678e093e691af6cf8f769d1e22c8a8568c528c1c28870abde7b5f3a50d54f8da9977730715d48b3534b47b91b63543886850ab567c6c1da36e6d990814c43fc3213b447a5f62c1de410c36ff4ac98ca084619777c7fc25afff07b6dd3c4c82bd8b03efd3ea8401510579293efcbc72e060e1a863095faf4132f8dccb5096e8dde771adbb10d95b7e345984ba878ed79689f992f1835b3404738f2646b3c36e0768ba9d384ba7ade3ea6594b8ae162971bcd81e0207d8361aa661aab1a0c3863a2c63b2e81c2c4d16da7563dd32ce0f4b74d63d3d4910c7800f2acd8e128c80d5995b60d54ef7fdc98f7cfa770347fe47fe70adf29d162a0e03ba7f0443960bf300f23cf5411ee7bac07597781b9e925a08d979d9d92ff0425f086d2f07f503907b2f1a65c10c7cf5b7b69bf5eeef1a75b7d0387a56746fa597da562d3d1897b1e3561d68c612fa1c362dac603f3d887b7cce4989b7c49ca0558e3550de1b6e7d50a5233e2dda87c10f78b04b57077f4ef7e131beef6358b4eb74a9938834718a057e629587da471ca6c0dba9b93c750e1642126b36033e191f00d096c454e1d63c828c4b7e6465915b0ab4021c40b96929383db0302b42e60e0901f7271b35355b2fb0656e25b954f7644e97aba5e18aef5fb60d54f870fcae8c23358d4b528758ecd3430f29beb945d060da704059ff3fbab41e1f85c482905ed61bfd95fa1848b99010ba986bc76ad778d9326db7da119ff4902909af920a0d29b7a4f08ad276242640a7256a465e529b9b5721569114f7cab2d04bb7f4fe300d67dd0d6c3e9b245d0fecfdb244a5ea458ebfa88dd6b4c9c6812a9c7a76ab47dfef5dc52240be2e5165695d6445c787aa5b546f69ffa0b7766ccf82aaf6da14302d816ceb48d7ea074ac0e5462a14d1c69b6d991be17b614b8370e5dc051578a2c75eedba5a73083d50ba9b43186e14390046ab697505b4463577463a88c6daf84dc800aa7c276a59e11fea9421be6f12fc1ac6e71618ec734e92e8efe8d8415ceb07ad9f43a6c5f983a3fec4e4cf2ed5834a5082f87ca18f8fc836fd5fc04168528fcfcbd1220510ce0467af5eb41562d57cfe40ed94c89e2d1b8ddb6c23748540c80951ab4515b60534f04d1745799d99c3efa6beaf0f45d150312cc7d6c6f6ea7a03443361b34fe5d23a0e56629fe5dc898d3e1162013f6583e6127e6cf7bcc33fb266c75a9d60a517fe513c9bb0d0e8117abfe7'

async function betterAuthSessionFixture(t: Backend) {
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'jwks' as const,
      data: {
        alg: 'RS256',
        publicKey: syntheticParityPublicJwk,
        privateKey: JSON.stringify(syntheticParityCiphertext),
        createdAt: CLOCK - 10 * 86_400_000,
      },
    },
  })
  const user = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'user' as const,
      data: {
        name: learner.name,
        email: 'parity@fixture.invalid',
        emailVerified: true,
        createdAt: CLOCK - 10 * 86_400_000,
        updatedAt: CLOCK - 10 * 86_400_000,
      },
    },
  }) as { _id?: string, id?: string }
  const authUserId = user._id ?? user.id!
  const sessionToken = 'parity_session_token_0000000000000001'
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'session' as const,
      data: {
        userId: authUserId,
        token: sessionToken,
        expiresAt: CLOCK + 10 * 86_400_000,
        createdAt: CLOCK - 3 * 86_400_000,
        updatedAt: CLOCK - 3 * 86_400_000,
      },
    },
  })
  const secret = 'parity-fixture/' + 'a'.repeat(32)
  const sig = createHmac('sha256', secret).update(sessionToken).digest('base64')
  const signed = encodeURIComponent(`${sessionToken}.${sig}`)
  const cookie = `__Secure-better-auth.session_token=${signed}; better-auth.session_token=${signed}`
  return { authUserId, cookie }
}

export const setup = {
  // Cron & Today
  async 'coverage-cron-disabled'(t) {
    await entitledLearner(t)
    return {}
  },
  async 'check-presentation-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentation }
  },
  async 'presentation-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentation }
  },
  async 'scheduled-presentation-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: presentation }
  },

  // Access
  async 'access-availability-disabled'() {
    return { args: { enabled: false } }
  },
  async 'scheduled-access-availability-disabled'() {
    return { args: { enabled: false } }
  },
  async 'access-coverage-disabled'() {
    return { args: {} }
  },
  async 'scheduled-access-coverage-disabled'() {
    return { args: {} }
  },

  // Plans
  async 'plan-expiry-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: planExpiry }
  },
  async 'scheduled-plan-expiry-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: planExpiry }
  },
  async 'session-missed-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: sessionMissed }
  },
  async 'scheduled-session-missed-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: sessionMissed }
  },
  async 'plan-reflow-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: planReflow }
  },
  async 'scheduled-plan-reflow-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: planReflow }
  },
  async 'plan-preview-create'(t) {
    const scope = await ordinaryPlanBlueprint(t)
    return {
      identity: learner,
      args: {
        learningVoidId: scope.learningVoidId,
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 5,
        expectedBlueprintRecordRevision: 4,
        idempotencyKey: 'parity-plan-create',
        schedulingInput: planSchedulingInput,
      },
    }
  },
  async 'plan-preview-read'(t) {
    const scope = await ordinaryPlanPreview(t)
    return { identity: learner, args: { studyPlanRevisionId: scope.studyPlanRevisionId } }
  },
  async 'plan-preview-edit'(t) {
    const scope = await ordinaryPlanPreview(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId,
        expectedPlanRecordRevision: 1,
        expectedVoidRevision: 5,
        expectedBlueprintRecordRevision: 4,
        changeReason: 'session_length_changed',
        idempotencyKey: 'parity-plan-edit',
        schedulingInput: { ...planSchedulingInput, sessionMinutes: 45 },
      },
    }
  },
  async 'plan-preview-accept'(t) {
    const scope = await ordinaryPlanPreview(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId,
        expectedVoidRevision: 5,
        expectedPlanRecordRevision: 1,
        idempotencyKey: 'parity-plan-accept',
      },
    }
  },
  async 'plan-expired-bulk'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, {
      scheduledStartAt: CLOCK - 7_200_000,
      scheduledEndAt: CLOCK - 3_600_000,
    }))
    return {
      identity: learner,
      args: { learningVoidId: scope.learningVoidId, idempotencyKey: 'parity-plan-bulk-missed' },
    }
  },
  async 'plan-session-missed'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, {
      scheduledStartAt: CLOCK - 7_200_000,
      scheduledEndAt: CLOCK - 3_600_000,
    }))
    return {
      identity: learner,
      args: {
        studySessionId: scope.firstSession._id,
        expectedSessionRevision: scope.firstSession.revision,
        idempotencyKey: 'parity-plan-single-missed',
      },
    }
  },
  async 'plan-reflow-future'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId,
        expectedPlanRecordRevision: 2,
        idempotencyKey: 'parity-plan-reflow-future',
      },
    }
  },

  // DueWork
  async 'due-legacy-sweep-disabled'() {
    return { args: legacySweep }
  },
  async 'scheduled-due-legacy-sweep-disabled'() {
    return { args: legacySweep }
  },
  async 'due-legacy-close-disabled'() {
    return { args: legacyClose }
  },
  async 'scheduled-due-legacy-close-disabled'() {
    return { args: legacyClose }
  },
  async 'due-retry-budget-disabled'() {
    return { args: ownerUser }
  },
  async 'scheduled-due-retry-budget-disabled'() {
    return { args: ownerUser }
  },
  async 'due-retry-admission-disabled'() {
    return { args: ownerUser }
  },
  async 'scheduled-due-retry-admission-disabled'() {
    return { args: ownerUser }
  },
  async 'due-authority-change-disabled'() {
    return { args: authorityChange }
  },
  async 'scheduled-due-authority-change-disabled'() {
    return { args: authorityChange }
  },
  async 'due-retire-void-work-disabled'() {
    return { args: retireVoidWork }
  },
  async 'scheduled-due-retire-void-work-disabled'() {
    return { args: retireVoidWork }
  },
  async 'due-close-invalidated-disabled'() {
    return { args: closeInvalidated }
  },
  async 'scheduled-due-close-invalidated-disabled'() {
    return { args: closeInvalidated }
  },
  async 'due-today-work-batch-disabled'() {
    return { args: todayWorkBatch }
  },
  async 'scheduled-due-today-work-batch-disabled'() {
    return { args: todayWorkBatch }
  },
  async 'due-materialize-budget-disabled'() {
    return { args: ownerUser }
  },
  async 'scheduled-due-materialize-budget-disabled'() {
    return { args: ownerUser }
  },

  // Canvas
  async 'canvas-prepare-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: canvasPrepare }
  },
  async 'scheduled-canvas-prepare-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: canvasPrepare }
  },
  async 'canvas-start-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: canvasStart }
  },
  async 'scheduled-canvas-start-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: canvasStart }
  },
  async 'canvas-attach-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: canvasAttach }
  },
  async 'scheduled-canvas-attach-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: canvasAttach }
  },
  async 'canvas-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: canvasDeliver }
  },
  async 'scheduled-canvas-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: canvasDeliver }
  },
  async 'canvas-submit-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: canvasSubmit }
  },
  async 'scheduled-canvas-submit-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: canvasSubmit }
  },

  // Assessments
  async 'assessment-grant-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentGrant }
  },
  async 'scheduled-assessment-grant-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: assessmentGrant }
  },
  async 'assessment-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentDelivery }
  },
  async 'scheduled-assessment-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: assessmentDelivery }
  },
  async 'assessment-delivery-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentDelivery }
  },
  async 'assessment-state-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentStateDelivery }
  },
  async 'scheduled-assessment-state-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: assessmentStateDelivery }
  },
  async 'assessment-state-delivery-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentStateDelivery }
  },

  // Mastery
  async 'mastery-accept-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryAccept }
  },
  async 'scheduled-mastery-accept-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: masteryAccept }
  },
  async 'mastery-compat-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryCompat }
  },
  async 'scheduled-mastery-compat-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: masteryCompat }
  },
  async 'mastery-stored-today-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryStoredToday }
  },
  async 'scheduled-mastery-stored-today-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: masteryStoredToday }
  },
  async 'mastery-stored-today-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryStoredToday }
  },
  async 'scheduled-mastery-stored-today-disabled'(t) {
    await entitledLearner(t)
    return { args: masteryStoredToday }
  },

  // Responses
  async 'responses-accept-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: responseAccept }
  },
  async 'scheduled-responses-accept-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: responseAccept }
  },
  async 'responses-terminalize-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: responseTerminalize }
  },
  async 'scheduled-responses-terminalize-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: responseTerminalize }
  },

  // Journey
  async 'journey-mission-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: journeyMission }
  },
  async 'scheduled-journey-mission-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: journeyMission }
  },
  async 'journey-current-mission-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: journeyCurrentMission }
  },
  async 'scheduled-journey-current-mission-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: journeyCurrentMission }
  },

  // SessionContent
  async 'study-start-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: studyStart }
  },
  async 'scheduled-study-start-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: studyStart }
  },
  async 'study-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: studyDeliver }
  },
  async 'scheduled-study-deliver-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: studyDeliver }
  },

  // documents
  async 'documents-commit-ingestion-failure-disabled'() {
    return { args: commitIngestionFailure }
  },
  async 'scheduled-documents-commit-ingestion-failure-disabled'() {
    return { args: commitIngestionFailure }
  },

  // Measurement reports
  async 'reports-request-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: reportRequest }
  },
  async 'reports-begin-snapshot-inert'() {
    return { args: reportRequest }
  },
  async 'scheduled-reports-begin-snapshot-inert'() {
    return { args: reportRequest }
  },
  async 'reports-daily-refresh-inert'() {
    return { args: reportRequest }
  },
  async 'scheduled-reports-daily-refresh-inert'() {
    return { args: reportRequest }
  },
  async 'reports-pin-owners-inert'() {
    return { args: reportRun }
  },
  async 'scheduled-reports-pin-owners-inert'() {
    return { args: reportRun }
  },
  async 'reports-commit-build-batch-inert'() {
    return { args: reportCommitBatch }
  },
  async 'scheduled-reports-commit-build-batch-inert'() {
    return { args: reportCommitBatch }
  },
  async 'reports-build-batch-inert'() {
    return { args: reportRun }
  },
  async 'scheduled-reports-build-batch-inert'() {
    return { args: reportRun }
  },
  async 'reports-finalize-inert'() {
    return { args: reportRun }
  },
  async 'scheduled-reports-finalize-inert'() {
    return { args: reportRun }
  },
  async 'reports-read-inventory-record-refusal'() {
    return { args: { reportRunId: missingReportRun, ownerIndex: 0, factId: missingReportFact } }
  },

  // Measurement due work
  async 'due-continue-sweep-inert'() {
    return { args: { leaseId: 'parity-sweep-lease', target: 1 } }
  },
  async 'scheduled-due-continue-sweep-inert'() {
    return { args: { leaseId: 'parity-sweep-lease', target: 1 } }
  },
  async 'due-materialize-inert'() {
    return { args: { userId: learner.tokenIdentifier, fromCron: true } }
  },
  async 'scheduled-due-materialize-inert'() {
    return { args: { userId: learner.tokenIdentifier, fromCron: true } }
  },
  async 'due-requeue-work-inert'() {
    return { args: { workIds: [] } }
  },
  async 'scheduled-due-requeue-work-inert'() {
    return { args: { workIds: [] } }
  },
  async 'due-list-faults-empty'() {
    return { args: { state: 'parked' } }
  },

  // Measurement items
  async 'items-invalidate-family-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, familyId: missingFamily, expectedRecordRevision: 1, reasonCode: 'retired' } }
  },
  async 'scheduled-items-invalidate-family-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, familyId: missingFamily, expectedRecordRevision: 1, reasonCode: 'retired' } }
  },

  // Responses
  async 'responses-accept-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: responseAccept }
  },
  async 'responses-get-state-refusal'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: publicApiVersion, target: { responseSlotId: missingResponseSlot } } }
  },
  async 'responses-terminalize-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: responseTerminalize }
  },

  // Assessments
  async 'assessments-feature-readiness'(t) {
    await entitledLearner(t)
    return { identity: learner, args: {} }
  },
  async 'assessments-get-refusal'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: publicApiVersion, assessmentOpportunityId: missingOpportunity } }
  },
  async 'assessments-get-state-refusal'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: publicApiVersion, assessmentOpportunityId: missingOpportunity } }
  },
  async 'assessments-get-post-seal-refusal'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: postSealVersion, assessmentOpportunityId: missingOpportunity } }
  },
  async 'assessments-grant-delivery-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentGrant }
  },

  // Assistance
  async 'assistance-admit-help-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: helpAdmissionVersion, kind: 'chat', idempotencyKey: 'parity-admit-help', scope: null } }
  },
  async 'assistance-deliver-help-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: helpAdmissionVersion, kind: 'chat', idempotencyKey: 'parity-deliver-help', scope: null } }
  },

  // Today
  async 'today-get-today'(t) {
    await ordinaryAcceptedPlan(t)
    return { identity: learner, args: {} }
  },
  async 'today-get-check-pointers'(t) {
    await entitledLearner(t)
    return { identity: learner, args: {} }
  },

  // Journey
  async 'journey-list-hub'(t) {
    await ordinaryAcceptedPlan(t)
    return { identity: learner, args: {} }
  },
  async 'journey-get-mission'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return { identity: learner, args: { learningVoidId: scope.learningVoidId } }
  },
  async 'journey-get-mission-delivery'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return { identity: learner, args: { learningVoidId: scope.learningVoidId, idempotencyKey: 'parity-mission-delivery' } }
  },
  async 'journey-get-current-mission'(t) {
    await ordinaryAcceptedPlan(t)
    return { identity: learner, args: {} }
  },
  async 'journey-get-current-mission-delivery'(t) {
    await ordinaryAcceptedPlan(t)
    return { identity: learner, args: { idempotencyKey: 'parity-current-mission-delivery' } }
  },
  async 'journey-get-session-candidate'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return { identity: learner, args: { learningVoidId: scope.learningVoidId, studySessionId: scope.firstSession._id } }
  },

  // Lifecycle
  async 'lifecycle-transition-void'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return { identity: learner, args: { learningVoidId: scope.learningVoidId, status: 'archived', expectedRevision: 6, idempotencyKey: 'parity-archive-void' } }
  },
  async 'lifecycle-transition-blueprint'(t) {
    const scope = await ordinaryPlanBlueprint(t)
    return { identity: learner, args: { blueprintRevisionId: scope.blueprintRevisionId, status: 'superseded', expectedRecordRevision: 4, idempotencyKey: 'parity-supersede-blueprint' } }
  },

  // Access
  async 'access-set-cohort'(t) {
    await t.withIdentity(learner).mutation(api.users.upsertUser, {})
    return { args: { tokenIdentifier: learner.tokenIdentifier, enabled: true } }
  },
  async 'scheduled-access-set-cohort'(t) {
    await t.withIdentity(learner).mutation(api.users.upsertUser, {})
    return { args: { tokenIdentifier: learner.tokenIdentifier, enabled: true } }
  },
  async 'adaptive-access-set-cohort'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: { enabled: false } }
  },
  async 'scheduled-adaptive-access-set-cohort'() {
    return { args: { enabled: true } }
  },
  async 'adaptive-access-local-e2e'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { enabled: true } }
  },
  async 'adaptive-access-check-job'(t) {
    await entitledAdaptiveLearner(t)
    return { args: { tokenIdentifier: learner.tokenIdentifier } }
  },

  // Sources
  async 'sources-list-review'(t) {
    const scope = await ordinarySourceFixture(t, 'evaluated')
    return { identity: learner, args: { blueprintRevisionId: scope.blueprintRevisionId, paginationOpts: { cursor: null, numItems: 10 } } }
  },
  async 'sources-list-review-delivery'(t) {
    const scope = await ordinarySourceFixture(t, 'evaluated')
    return { identity: learner, args: { blueprintRevisionId: scope.blueprintRevisionId, paginationOpts: { cursor: null, numItems: 10 }, idempotencyKey: 'parity-list-source-review-delivery' } }
  },
  async 'sources-accept'(t) {
    const scope = await ordinarySourceFixture(t, 'evaluated')
    return { identity: learner, args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity-accept-source' } }
  },
  async 'sources-reject'(t) {
    const scope = await ordinarySourceFixture(t, 'evaluated')
    return { identity: learner, args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity-reject-source' } }
  },
  async 'sources-mark-unavailable'(t) {
    const scope = await ordinarySourceFixture(t, 'user_accepted')
    return { identity: learner, args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity-unavailable-source', reason: 'source_deleted' } }
  },

  // Map calibration
  async 'map-accept-blueprint'(t) {
    const scope = await ordinaryMapReviewFixture(t)
    return { identity: learner, args: { blueprintRevisionId: scope.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 'parity-accept-map' } }
  },
  async 'map-replace-draft'(t) {
    const scope = await ordinaryMapReviewFixture(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId: scope.blueprintRevisionId,
        expectedRecordRevision: 2,
        expectedVoidRevision: 2,
        idempotencyKey: 'parity-replace-draft-map',
        candidate: {
          version: 'learn-v2.blueprint-candidate.v1',
          generatorVersion: 'learn-v2.map-edit.v1',
          milestones: [
            { key: 'm1', order: 0, title: 'Milestone 1' },
            { key: 'm2', order: 1, title: 'Milestone 2' },
            { key: 'm3', order: 2, title: 'Milestone 3' },
          ],
          objectives: [0, 1, 2, 3, 4, 5].map(o => ({
            key: `o${o + 1}`, milestoneKey: `m${Math.floor(o / 2) + 1}`, order: o,
            title: `Updated objective ${o + 1}`, capability: `Explain topic ${o + 1} clearly`,
            estimatedMinutes: 30, depth: 'working' as const, coverage: 'strong' as const,
            sourceSnapshotIds: [scope.sourceSnapshotId], prerequisiteObjectiveKeys: [],
          })),
        },
      },
    }
  },

  // Adaptive Canvas
  async 'canvas-prepare-inert'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: canvasPrepare }
  },
  async 'canvas-start-inert'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: canvasStart }
  },
  async 'canvas-list-due-checks'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: {} }
  },
  async 'canvas-attach-ready'(t) {
    const scope = await ordinaryCanvasFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'parity-canvas-attach-ready' } }
  },
  async 'canvas-get'(t) {
    const scope = await attachedCanvasFixture(t)
    return { identity: learner, args: { threadId: scope.attached.threadId } }
  },
  async 'canvas-get-delivery'(t) {
    const scope = await attachedCanvasFixture(t)
    return { identity: learner, args: { threadId: scope.attached.threadId, idempotencyKey: 'parity-canvas-get-delivery' } }
  },
  async 'canvas-report-render-failure'(t) {
    const scope = await attachedCanvasFixture(t)
    return { identity: learner, args: { threadId: scope.attached.threadId, activityId: scope.attached.activityId, expectedPlanRevision: 1, reasonCode: 'renderer_unavailable' } }
  },
  async 'canvas-submit-response'(t) {
    const scope = await attachedCanvasFixture(t)
    return {
      identity: learner,
      args: {
        threadId: scope.attached.threadId,
        activityId: scope.attached.activityId,
        studySessionId: scope.studySessionId,
        expectedSessionRevision: scope.canvas.session.revision,
        expectedRevision: scope.canvas.thread.revision,
        response: 'Earth attracts the apple due to gravity.',
        confidence: 4,
        idempotencyKey: 'parity-canvas-submit-live',
      },
    }
  },
  async 'canvas-submission-authority-refusal'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: { threadId: missingThread, activityId: 'parity-activity', submissionId: missingResponse } }
  },
  async 'canvas-record-submission-outcome-inert'(t) {
    await entitledAdaptiveLearner(t)
    return { identity: learner, args: { threadId: missingThread, activityId: 'parity-activity', submissionId: missingResponse } }
  },
  async 'scheduled-canvas-record-submission-outcome-inert'() {
    return { args: { threadId: missingThread, activityId: 'parity-activity', submissionId: missingResponse } }
  },

  // Adaptive commands
  async 'adaptive-cmd-detach-history'(t) {
    const scope = await deletingV2Thread(t, false)
    return { args: { userId: learner.tokenIdentifier, threadId: scope.threadId, table: 'learnAssessmentOpportunities' } }
  },
  async 'scheduled-adaptive-cmd-detach-history'(t) {
    const scope = await deletingV2Thread(t, false)
    return { args: { userId: learner.tokenIdentifier, threadId: scope.threadId, table: 'learnAssessmentOpportunities' } }
  },
  async 'adaptive-cmd-run-deletion'(t) {
    const scope = await deletingV2Thread(t, true)
    return { args: { jobId: scope.jobId! } }
  },
  async 'scheduled-adaptive-cmd-run-deletion'(t) {
    const scope = await deletingV2Thread(t, true)
    return { args: { jobId: scope.jobId! } }
  },

  // Adaptive lifecycle & artifacts
  async 'adaptive-leave-thread'(t) {
    const scope = await attachedCanvasFixture(t)
    return { identity: learner, args: { threadId: scope.attached.threadId, expectedRevision: scope.canvas.thread.revision, idempotencyKey: 'parity-leave-thread' } }
  },
  async 'adaptive-resume-thread'(t) {
    const scope = await attachedCanvasFixture(t)
    await scope.owner.mutation(api.learnAdaptive.leaveThread, { threadId: scope.attached.threadId, expectedRevision: scope.canvas.thread.revision, idempotencyKey: 'setup-leave-before-resume' })
    return { identity: learner, args: { threadId: scope.attached.threadId, expectedRevision: scope.canvas.thread.revision + 1, idempotencyKey: 'parity-resume-thread' } }
  },
  async 'adaptive-end-thread'(t) {
    const scope = await attachedCanvasFixture(t)
    return { identity: learner, args: { threadId: scope.attached.threadId, expectedRevision: scope.canvas.thread.revision, idempotencyKey: 'parity-end-thread' } }
  },
  async 'adaptive-delete-artifact'(t) {
    const scope = await attachedCanvasFixture(t)
    const artifactId = await t.run(async (ctx) => {
      const thread = (await ctx.db.get(scope.attached.threadId))!
      return await ctx.db.insert('learningThreadArtifacts', {
        userId: learner.tokenIdentifier, threadId: thread._id, activityId: thread.currentActivityId!,
        artifactKind: 'note', title: 'Parity artifact', summary: 'Parity note summary',
        revision: 1, status: 'saved', createdAt: CLOCK, updatedAt: CLOCK,
      })
    })
    return { identity: learner, args: { threadId: scope.attached.threadId, artifactId, expectedRevision: scope.canvas.thread.revision, idempotencyKey: 'parity-delete-artifact' } }
  },

  // Data export & Folders
  async 'data-export-get-page'(t) {
    await ordinaryAcceptedPlan(t)
    const { authorizationId } = await t.withIdentity(learner).mutation(api.dataExport.authorizePersonalExport, {})
    return { identity: learner, args: { collection: 'studySessions', paginationOpts: { cursor: null, numItems: 10 }, authorizationId } }
  },
  async 'folders-delete'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity delete folder' })
    return { identity: learner, args: { id: folderId } }
  },

  // Retention
  async 'retention-purge-response-inert'() {
    return { args: { userId: learner.tokenIdentifier, submissionId: missingResponse } }
  },
  async 'scheduled-retention-purge-response-inert'() {
    return { args: { userId: learner.tokenIdentifier, submissionId: missingResponse } }
  },
  async 'retention-purge-scoped-activity'(t) {
    const scope = await retentionScopedThreadFixture(t)
    return { args: { userId: learner.tokenIdentifier, source: { kind: 'document', id: scope.documentId }, threadId: scope.attached.threadId } }
  },
  async 'scheduled-retention-purge-scoped-activity'(t) {
    const scope = await retentionScopedThreadFixture(t)
    return { args: { userId: learner.tokenIdentifier, source: { kind: 'document', id: scope.documentId }, threadId: scope.attached.threadId } }
  },
  async 'retention-purge-legacy-source'(t) {
    const scope = await ordinarySourceFixture(t, 'user_accepted')
    return { args: { userId: learner.tokenIdentifier, sourceSnapshotId: scope.sourceSnapshotId } }
  },
  async 'scheduled-retention-purge-legacy-source'(t) {
    const scope = await ordinarySourceFixture(t, 'user_accepted')
    return { args: { userId: learner.tokenIdentifier, sourceSnapshotId: scope.sourceSnapshotId } }
  },
  async 'retention-delete-folder-foundation'(t) {
    const scope = await ordinaryPlanBlueprint(t)
    const folderId = (await t.run(ctx => ctx.db.get(scope.learningVoidId)))!.folderId
    return { args: { userId: learner.tokenIdentifier, folderId } }
  },
  async 'scheduled-retention-delete-folder-foundation'(t) {
    const scope = await ordinaryPlanBlueprint(t)
    const folderId = (await t.run(ctx => ctx.db.get(scope.learningVoidId)))!.folderId
    return { args: { userId: learner.tokenIdentifier, folderId } }
  },
  async 'retention-purge-source-evidence'(t) {
    const scope = await ordinarySourceFixture(t, 'user_accepted')
    return { args: { userId: learner.tokenIdentifier, sourceIdentityId: scope.sourceIdentityId, reason: 'source_deleted' } }
  },
  async 'scheduled-retention-purge-source-evidence'(t) {
    const scope = await ordinarySourceFixture(t, 'user_accepted')
    return { args: { userId: learner.tokenIdentifier, sourceIdentityId: scope.sourceIdentityId, reason: 'source_deleted' } }
  },
  async 'retention-purge-folder-doc-sources'(t) {
    const scope = await retentionDocContributionFixture(t)
    return { args: { userId: learner.tokenIdentifier, documentId: scope.documentId } }
  },
  async 'scheduled-retention-purge-folder-doc-sources'(t) {
    const scope = await retentionDocContributionFixture(t)
    return { args: { userId: learner.tokenIdentifier, documentId: scope.documentId } }
  },
  async 'retention-purge-folder-manifest'(t) {
    const scope = await retentionManifestFolderFixture(t)
    return { args: { userId: learner.tokenIdentifier, folderId: scope.folderId } }
  },
  async 'scheduled-retention-purge-folder-manifest'(t) {
    const scope = await retentionManifestFolderFixture(t)
    return { args: { userId: learner.tokenIdentifier, folderId: scope.folderId } }
  },

  // Session content
  async 'content-get'(t) {
    const scope = await ordinaryCanvasFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId } }
  },
  async 'content-get-delivery'(t) {
    const scope = await ordinaryCanvasFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, idempotencyKey: 'parity-content-delivery' } }
  },
  async 'content-get-gen-input'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'content-start-session'(t) {
    const scope = await ordinaryCanvasFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'parity-start-session' } }
  },
  async 'content-meaningful-activity'(t) {
    const scope = await attachedCanvasFixture(t, true)
    return { identity: learner, args: { studySessionId: scope.studySessionId, expectedContentRevision: 1 } }
  },
  async 'content-retry-generation'(t) {
    const scope = await sessionGenFixture(t, { status: 'failed' })
    return { identity: learner, args: { studySessionId: scope.sessionId, expectedSessionRevision: 1, idempotencyKey: 'parity-retry-gen' } }
  },
  async 'content-lease-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 } }
  },
  async 'scheduled-content-lease-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 } }
  },
  async 'content-begin-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'leased' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'scheduled-content-begin-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'leased' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'content-commit-candidate'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 })
    if (lease.kind !== 'leased') throw new Error('Expected leased content job')
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision })
    if (begun.status !== 'running') throw new Error('Expected running content job')
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
        candidateJson: contentCandidateJson(scope.snapshotId), verifierDecisionsJson: contentVerifierJson(scope.snapshotId, scope.excerptId),
      },
    }
  },
  async 'scheduled-content-commit-candidate'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 })
    if (lease.kind !== 'leased') throw new Error('Expected leased content job')
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision })
    if (begun.status !== 'running') throw new Error('Expected running content job')
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
        candidateJson: contentCandidateJson(scope.snapshotId), verifierDecisionsJson: contentVerifierJson(scope.snapshotId, scope.excerptId),
      },
    }
  },
  async 'content-terminalize-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'leased' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1, reason: 'provider_disabled', sessionStatus: 'blocked' } }
  },
  async 'scheduled-content-terminalize-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'leased' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1, reason: 'provider_disabled', sessionStatus: 'blocked' } }
  },
  async 'content-recover-expired'(t) {
    await sessionGenFixture(t, { status: 'leased', expired: true })
    return { args: {} }
  },
  async 'scheduled-content-recover-expired'(t) {
    await sessionGenFixture(t, { status: 'leased', expired: true })
    return { args: {} }
  },
  async 'cron-content-recover-expired'(t) {
    await sessionGenFixture(t, { status: 'leased', expired: true })
    return {}
  },
  async 'content-execute-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 } }
  },
  async 'scheduled-content-execute-gen'(t) {
    const scope = await sessionGenFixture(t, { status: 'queued' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, expectedRevision: 1 } }
  },

  // Mastery
  async 'mastery-accept-compat-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryCompat }
  },
  async 'scheduled-mastery-accept-compat-inert'() {
    return { args: masteryCompat }
  },
  async 'mastery-accept-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { submission: masteryAccept.submission } }
  },
  async 'mastery-commit-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, executionId: missingExecution } }
  },
  async 'scheduled-mastery-commit-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, executionId: missingExecution } }
  },
  async 'mastery-register-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, receiptJson: '{}' } }
  },
  async 'scheduled-mastery-register-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, receiptJson: '{}' } }
  },
  async 'mastery-score-submission-inert'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: publicApiVersion, submissionId: missingResponse, idempotencyKey: 'parity-score-sub' } }
  },
  async 'mastery-get-scoring-input'(t) {
    const scope = await startedMasteryFixture(t)
    return { args: { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs } }
  },
  async 'mastery-get-submission-state-refusal'(t) {
    await entitledLearner(t)
    return { identity: learner, args: { version: publicApiVersion, submissionId: missingResponse, idempotencyKey: 'parity-score-state' } }
  },
  async 'mastery-record-assistance'(t) {
    const scope = await startedMasteryFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, expectedSessionRevision: 3, kind: 'substantive_hint' } }
  },
  async 'mastery-begin-scoring'(t) {
    const scope = await startedMasteryFixture(t)
    return { args: { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs } }
  },
  async 'scheduled-mastery-begin-scoring'(t) {
    const scope = await startedMasteryFixture(t)
    return { args: { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs } }
  },
  async 'mastery-mark-dispatched'(t) {
    const scope = await leasedMasteryFixture(t, false)
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken } }
  },
  async 'scheduled-mastery-mark-dispatched'(t) {
    const scope = await leasedMasteryFixture(t, false)
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken } }
  },
  async 'mastery-finish-failure'(t) {
    const scope = await leasedMasteryFixture(t, false)
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken, outcome: 'not_dispatched' } }
  },
  async 'scheduled-mastery-finish-failure'(t) {
    const scope = await leasedMasteryFixture(t, false)
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken, outcome: 'not_dispatched' } }
  },
  async 'mastery-record-attempt'(t) {
    const scope = await leasedMasteryFixture(t, true)
    const scoringInput = await t.query(internal.learnV2Mastery.getMasteryScoringInput, { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs })
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier,
        ...scope.baseArgs,
        scorerVerdict: {
          scorerVersion,
          criterionResults: [{ key: 'accuracy', awarded: true }],
          misconceptionTags: [],
          verifierVersions: scoringInput.verifierVersions,
        },
        scoringJobId: scope.jobId,
        scoringLeaseToken: scope.leaseToken,
        providerResponseId: 'gen-parity-direct',
        scoredSourceSnapshotIds: scoringInput.sourceSnapshotIds,
        scoredContentRevisionPins: scoringInput.contentRevisionPins,
      },
    }
  },
  async 'scheduled-mastery-record-attempt'(t) {
    const scope = await leasedMasteryFixture(t, true)
    const scoringInput = await t.query(internal.learnV2Mastery.getMasteryScoringInput, { tokenIdentifier: learner.tokenIdentifier, ...scope.baseArgs })
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier,
        ...scope.baseArgs,
        scorerVerdict: {
          scorerVersion,
          criterionResults: [{ key: 'accuracy', awarded: true }],
          misconceptionTags: [],
          verifierVersions: scoringInput.verifierVersions,
        },
        scoringJobId: scope.jobId,
        scoringLeaseToken: scope.leaseToken,
        providerResponseId: 'gen-parity-direct',
        scoredSourceSnapshotIds: scoringInput.sourceSnapshotIds,
        scoredContentRevisionPins: scoringInput.contentRevisionPins,
      },
    }
  },
  async 'mastery-recover-expired'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { leaseExpiresAt: CLOCK - 10_000 }))
    return { args: {} }
  },
  async 'scheduled-mastery-recover-expired'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { leaseExpiresAt: CLOCK - 10_000 }))
    return { args: {} }
  },
  async 'cron-mastery-recover-expired'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { leaseExpiresAt: CLOCK - 10_000 }))
    return {}
  },
  async 'mastery-submit-attempt'(t) {
    const scope = await startedMasteryFixture(t)
    return { identity: learner, args: scope.baseArgs, outbound: openRouterMasteryOutbound }
  },
  async 'adaptive-submit-response'(t) {
    const scope = await attachedCanvasFixture(t, true)
    const args = {
      studySessionId: scope.studySessionId,
      expectedSessionRevision: scope.canvas.session.revision,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Earth attracts the apple due to gravity.',
      confidence: 4,
      idempotencyKey: 'parity-adaptive-submit-response',
    }
    const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, { tokenIdentifier: learner.tokenIdentifier, ...args })
    if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery job for adaptive submit, got ${begun.kind}`)
    await t.run(async (ctx) => {
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', learner.tokenIdentifier).eq('activityId', scope.attached.activityId))
        .unique()
      if (!activity) throw new Error('Expected adaptive activity row')
      await ctx.db.patch(begun.jobId, {
        status: 'running',
        leaseExpiresAt: CLOCK - 10_000,
        adaptiveThreadId: scope.attached.threadId,
        adaptiveActivityId: activity._id,
      })
    })
    return {
      identity: learner,
      args: {
        threadId: scope.attached.threadId,
        activityId: scope.attached.activityId,
        ...args,
      },
    }
  },

  // Calendar & reconciliation
  async 'calendar-get-status'(t) {
    await connectedCalendarFixture(t, 'none')
    return { identity: learner, args: {} }
  },
  async 'calendar-get-projection-input'(t) {
    const scope = await connectedCalendarFixture(t, 'none')
    return { args: { userId: learner.tokenIdentifier, studySessionId: scope.firstSession._id } }
  },
  async 'calendar-reserve-projection'(t) {
    const scope = await connectedCalendarFixture(t, 'none')
    return { args: { userId: learner.tokenIdentifier, studySessionId: scope.firstSession._id, externalEventId: 'b0123456789abcdef0123456789abcdef0123456789abcdef02' } }
  },
  async 'scheduled-calendar-reserve-projection'(t) {
    const scope = await connectedCalendarFixture(t, 'none')
    return { args: { userId: learner.tokenIdentifier, studySessionId: scope.firstSession._id, externalEventId: 'b0123456789abcdef0123456789abcdef0123456789abcdef02' } }
  },
  async 'calendar-claim-provider-create'(t) {
    const scope = await connectedCalendarFixture(t, 'reserving')
    return { args: { projectionId: scope.projectionId!, userId: learner.tokenIdentifier, leaseToken: 'parity-cal-lease' } }
  },
  async 'scheduled-calendar-claim-provider-create'(t) {
    const scope = await connectedCalendarFixture(t, 'reserving')
    return { args: { projectionId: scope.projectionId!, userId: learner.tokenIdentifier, leaseToken: 'parity-cal-lease' } }
  },
  async 'calendar-project-session'(t) {
    const scope = await connectedCalendarFixture(t, 'none')
    return {
      identity: learner,
      args: { studySessionId: scope.firstSession._id },
      outbound: [
        {
          method: 'POST',
          url: 'https://www.googleapis.com/calendar/v3/freeBusy',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ calendars: { primary: { busy: [] } } }),
        },
        {
          method: 'POST',
          urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'b0123456789abcdef0123456789abcdef0123456789abcdef03', etag: '"etag-1"' }),
        },
      ],
    }
  },
  async 'calendar-reconcile-reject'(t) {
    const scope = await connectedCalendarFixture(t, 'proposal')
    return { identity: learner, args: { proposalId: scope.proposalId! } }
  },
  async 'calendar-reconcile-record-external'(t) {
    const scope = await connectedCalendarFixture(t, 'projected')
    return {
      args: {
        calendarConnectionId: scope.connectionId,
        externalEventId: 'b0123456789abcdef0123456789abcdef0123456789abcdef01',
        kind: 'moved',
        providerUpdatedAt: CLOCK + 5_000,
        proposedStartAt: scope.firstSession.scheduledStartAt + 3_600_000,
        proposedEndAt: (scope.firstSession.scheduledEndAt ?? scope.firstSession.scheduledStartAt + 1_800_000) + 3_600_000,
      },
    }
  },
  async 'scheduled-calendar-reconcile-record-external'(t) {
    const scope = await connectedCalendarFixture(t, 'projected')
    return {
      args: {
        calendarConnectionId: scope.connectionId,
        externalEventId: 'b0123456789abcdef0123456789abcdef0123456789abcdef01',
        kind: 'moved',
        providerUpdatedAt: CLOCK + 5_000,
        proposedStartAt: scope.firstSession.scheduledStartAt + 3_600_000,
        proposedEndAt: (scope.firstSession.scheduledEndAt ?? scope.firstSession.scheduledStartAt + 1_800_000) + 3_600_000,
      },
    }
  },
  async 'calendar-reconcile-sync'(t) {
    const scope = await connectedCalendarFixture(t, 'projected')
    return {
      args: { userId: learner.tokenIdentifier, calendarConnectionId: scope.connectionId },
      outbound: [{
        method: 'GET',
        urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: [], nextSyncToken: 'sync-token-1' }),
      }],
    }
  },
  async 'scheduled-calendar-reconcile-sync'(t) {
    const scope = await connectedCalendarFixture(t, 'projected')
    return {
      args: { userId: learner.tokenIdentifier, calendarConnectionId: scope.connectionId },
      outbound: [{
        method: 'GET',
        urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: [], nextSyncToken: 'sync-token-1' }),
      }],
    }
  },
  async 'calendar-reconcile-maintain'(t) {
    await connectedCalendarFixture(t, 'projected')
    return { args: { cursor: null } }
  },
  async 'scheduled-calendar-reconcile-maintain'(t) {
    await connectedCalendarFixture(t, 'projected')
    return { args: { cursor: null } }
  },
  async 'cron-calendar-reconcile-maintain'(t) {
    await connectedCalendarFixture(t, 'projected')
    return {}
  },

  // Remaining mastery cases
  async 'mastery-record-payload'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { providerMaxRequestBytes: 48_000 }))
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken, requestDigest: `sha256:${'a'.repeat(64)}`, requestBytes: 128 } }
  },
  async 'scheduled-mastery-record-payload'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { providerMaxRequestBytes: 48_000 }))
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: scope.leaseToken, requestDigest: `sha256:${'a'.repeat(64)}`, requestBytes: 128 } }
  },
  async 'mastery-cleanup-rate-events'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.insert('learnMasteryScoringRateEvents', { userId: learner.tokenIdentifier, jobId: scope.jobId, createdAt: CLOCK - 60_000, expiresAt: CLOCK - 1_000 }))
    return { args: {} }
  },
  async 'scheduled-mastery-cleanup-rate-events'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.insert('learnMasteryScoringRateEvents', { userId: learner.tokenIdentifier, jobId: scope.jobId, createdAt: CLOCK - 60_000, expiresAt: CLOCK - 1_000 }))
    return { args: {} }
  },
  async 'cron-mastery-cleanup-rate-events'(t) {
    const scope = await leasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.insert('learnMasteryScoringRateEvents', { userId: learner.tokenIdentifier, jobId: scope.jobId, createdAt: CLOCK - 60_000, expiresAt: CLOCK - 1_000 }))
    return {}
  },
  async 'mastery-begin-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse } }
  },
  async 'scheduled-mastery-begin-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse } }
  },
  async 'mastery-get-sealed-input-refusal'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse } }
  },
  async 'mastery-record-receipt-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, executionId: missingExecution, resultJson: '{}' } }
  },
  async 'scheduled-mastery-record-receipt-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, executionId: missingExecution, resultJson: '{}' } }
  },

  // Documents, documentActions, documentImports
  async 'docs-list-by-folder'(t) {
    const scope = await docFixture(t, 'success')
    return { identity: learner, args: { folderId: scope.folderId } }
  },
  async 'docs-create'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity docs create' })
    const fileId = await t.run(ctx => ctx.storage.store(new Blob(['hello parity'], { type: 'text/plain' })))
    return { identity: learner, args: { folderId, filename: 'notes.txt', fileId, fileSize: 12 } }
  },
  async 'docs-create-source'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity docs source' })
    return { identity: learner, args: { folderId, filename: 'video', sourceType: 'youtube', sourceUrl: 'https://youtu.be/dQw4w9WgXcQ' } }
  },
  async 'docs-create-text'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity docs text' })
    return { identity: learner, args: { folderId, filename: 'notes.md', text: 'Gravity attracts masses.' } }
  },
  async 'docs-delete'(t) {
    const scope = await docFixture(t, 'success')
    return { identity: learner, args: { id: scope.documentId } }
  },
  async 'docs-move'(t) {
    const scope = await docFixture(t, 'success')
    const destinationFolderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity move dest' })
    return { identity: learner, args: { id: scope.documentId, destinationFolderId } }
  },
  async 'docs-prepare-audio-repair'(t) {
    const scope = await docFixture(t, 'success')
    const hash = 'b'.repeat(64)
    return {
      identity: learner,
      args: {
        documentId: scope.documentId,
        expectedR2Key: scope.r2Key,
        contentHash: hash,
        sourceRevision: `sha256:${hash}`,
        orchestrationToken: workerToken,
      },
    }
  },
  async 'docs-remove-failed'(t) {
    const scope = await docFixture(t, 'failed')
    return { args: { id: scope.documentId } }
  },
  async 'scheduled-docs-remove-failed'(t) {
    const scope = await docFixture(t, 'failed')
    return { args: { id: scope.documentId } }
  },
  async 'docs-update-status'(t) {
    const scope = await docFixture(t, 'indexing')
    return { args: { id: scope.documentId, status: 'success' } }
  },
  async 'scheduled-docs-update-status'(t) {
    const scope = await docFixture(t, 'indexing')
    return { args: { id: scope.documentId, status: 'success' } }
  },
  async 'doc-actions-ingest-doc'(t) {
    const scope = await docFixture(t, 'processing')
    return { args: { documentId: scope.documentId, userId: learner.tokenIdentifier, folderId: scope.folderId, filename: 'notes.md', sourceType: 'file' } }
  },
  async 'scheduled-doc-actions-ingest-doc'(t) {
    const scope = await docFixture(t, 'processing')
    return { args: { documentId: scope.documentId, userId: learner.tokenIdentifier, folderId: scope.folderId, filename: 'notes.md', sourceType: 'file' } }
  },
  async 'doc-imports-youtube'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity import folder' })
    return { identity: learner, args: { folderId, url: 'https://youtu.be/dQw4w9WgXcQ' } }
  },

  // Account deletion
  async 'acct-begin-auth'(t) {
    await entitledLearner(t)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'scheduled-acct-begin-auth'(t) {
    await entitledLearner(t)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'acct-delete-cascade'(t) {
    await entitledLearner(t)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'scheduled-acct-delete-cascade'(t) {
    await entitledLearner(t)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'acct-delete-current'(t) {
    await entitledLearner(t)
    return { identity: learner, args: {} }
  },
  async 'scheduled-acct-delete-current-inert'() {
    return { args: {} }
  },
  async 'acct-run-batch'(t) {
    await activeDeletionJobFixture(t, 'learnV2', CLOCK)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'scheduled-acct-run-batch'(t) {
    await activeDeletionJobFixture(t, 'learnV2', CLOCK)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'acct-resume-stale'(t) {
    await activeDeletionJobFixture(t, 'documents', CLOCK - 20 * 60_000)
    return { args: {} }
  },
  async 'scheduled-acct-resume-stale'(t) {
    await activeDeletionJobFixture(t, 'documents', CLOCK - 20 * 60_000)
    return { args: {} }
  },
  async 'cron-acct-resume-stale'(t) {
    await activeDeletionJobFixture(t, 'documents', CLOCK - 20 * 60_000)
    return {}
  },
  async 'acct-stage-episodes'(t) {
    await audioFixture(t, { withEpisode: true })
    return { args: { userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'scheduled-acct-stage-episodes'(t) {
    await audioFixture(t, { withEpisode: true })
    return { args: { userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'acct-remove-pending'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'scheduled-acct-remove-pending'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'acct-convex-storage-cleanup'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'scheduled-acct-convex-storage-cleanup'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'acct-retry-pending'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'scheduled-acct-retry-pending'(t) {
    const id = await pendingCleanupFixture(t, 0)
    return { args: { id } }
  },
  async 'acct-drain-pending'(t) {
    await pendingCleanupFixture(t, 0)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'scheduled-acct-drain-pending'(t) {
    await pendingCleanupFixture(t, 0)
    return { args: { userId: learner.tokenIdentifier } }
  },
  async 'acct-sweep-pending'(t) {
    await pendingCleanupFixture(t, 10)
    return { args: {} }
  },
  async 'scheduled-acct-sweep-pending'(t) {
    await pendingCleanupFixture(t, 10)
    return { args: {} }
  },
  async 'cron-acct-sweep-pending'(t) {
    await pendingCleanupFixture(t, 10)
    return {}
  },

  // Course deletion & courses
  async 'course-del-start'(t) {
    const scope = await courseFixture(t)
    return { args: { courseId: scope.courseId, userId: learner.tokenIdentifier } }
  },
  async 'scheduled-course-del-start'(t) {
    const scope = await courseFixture(t)
    return { args: { courseId: scope.courseId, userId: learner.tokenIdentifier } }
  },
  async 'course-del-local-batch'(t) {
    const scope = await courseFixture(t, 'settleCalendarCleanup')
    return { args: { jobId: scope.jobId! } }
  },
  async 'scheduled-course-del-local-batch'(t) {
    const scope = await courseFixture(t, 'settleCalendarCleanup')
    return { args: { jobId: scope.jobId! } }
  },
  async 'course-del-claim-provider'(t) {
    const scope = await courseFixture(t, 'providerEvents')
    return { args: { jobId: scope.jobId!, leaseToken: 'parity-course-lease' } }
  },
  async 'scheduled-course-del-claim-provider'(t) {
    const scope = await courseFixture(t, 'providerEvents')
    return { args: { jobId: scope.jobId!, leaseToken: 'parity-course-lease' } }
  },
  async 'course-del-record-provider'(t) {
    const scope = await courseFixture(t, 'providerEvents', { leaseToken: 'parity-course-lease' })
    return { args: { jobId: scope.jobId!, leaseToken: 'parity-course-lease', deletedEventIds: [], failures: 0, unauthorizedConnectionIds: [] } }
  },
  async 'scheduled-course-del-record-provider'(t) {
    const scope = await courseFixture(t, 'providerEvents', { leaseToken: 'parity-course-lease' })
    return { args: { jobId: scope.jobId!, leaseToken: 'parity-course-lease', deletedEventIds: [], failures: 0, unauthorizedConnectionIds: [] } }
  },
  async 'course-del-process'(t) {
    const scope = await courseFixture(t, 'settleCalendarCleanup')
    return { args: { jobId: scope.jobId! } }
  },
  async 'scheduled-course-del-process'(t) {
    const scope = await courseFixture(t, 'settleCalendarCleanup')
    return { args: { jobId: scope.jobId! } }
  },
  async 'course-del-resume-stale'(t) {
    await courseFixture(t, 'settleCalendarCleanup', { updatedAt: CLOCK - 20 * 60_000 })
    return { args: {} }
  },
  async 'scheduled-course-del-resume-stale'(t) {
    await courseFixture(t, 'settleCalendarCleanup', { updatedAt: CLOCK - 20 * 60_000 })
    return { args: {} }
  },
  async 'cron-course-del-resume-stale'(t) {
    await courseFixture(t, 'settleCalendarCleanup', { updatedAt: CLOCK - 20 * 60_000 })
    return {}
  },
  async 'courses-delete'(t) {
    const scope = await courseFixture(t)
    return { identity: learner, args: { id: scope.courseId } }
  },

  // Audio, tasks, rooms, conversations
  async 'audio-job-fail'(t) {
    const scope = await audioFixture(t)
    return { args: { jobId: scope.jobId, capability: audioCapability, error: 'parity fail' } }
  },
  async 'audio-job-cancel-task'(t) {
    const scope = await audioFixture(t)
    return { args: { taskId: scope.taskId } }
  },
  async 'scheduled-audio-job-cancel-task'(t) {
    const scope = await audioFixture(t)
    return { args: { taskId: scope.taskId } }
  },
  async 'audio-job-reconcile-stale'(t) {
    await audioFixture(t, { staleJob: true })
    return { args: {} }
  },
  async 'scheduled-audio-job-reconcile-stale'(t) {
    await audioFixture(t, { staleJob: true })
    return { args: {} }
  },
  async 'cron-audio-job-reconcile-stale'(t) {
    await audioFixture(t, { staleJob: true })
    return {}
  },
  async 'audio-job-cleanup-media'(t) {
    const scope = await audioFixture(t, { failedWithTurn: true })
    return { args: { jobId: scope.jobId } }
  },
  async 'scheduled-audio-job-cleanup-media'(t) {
    const scope = await audioFixture(t, { failedWithTurn: true })
    return { args: { jobId: scope.jobId } }
  },
  async 'audio-delete-overview'(t) {
    const scope = await audioFixture(t, { withOverview: true })
    return { identity: learner, args: { id: scope.overviewId! } }
  },
  async 'audio-delete-folder-overviews'(t) {
    const scope = await audioFixture(t, { withOverview: true })
    return { args: { folderId: scope.folderId, userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'scheduled-audio-delete-folder-overviews'(t) {
    const scope = await audioFixture(t, { withOverview: true })
    return { args: { folderId: scope.folderId, userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'audio-delete-user-overviews'(t) {
    await audioFixture(t, { withOverview: true })
    return { args: { userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'scheduled-audio-delete-user-overviews'(t) {
    await audioFixture(t, { withOverview: true })
    return { args: { userId: learner.tokenIdentifier, cursor: null } }
  },
  async 'audio-interj-cancel'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'scripting' })
    return { identity: learner, args: { interjectionId: scope.interjectionId! } }
  },
  async 'audio-interj-claim-script'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'reserved' })
    return { identity: learner, args: { interjectionId: scope.interjectionId!, orchestrationToken: workerToken } }
  },
  async 'audio-interj-claim-render'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'rendering' })
    return { identity: learner, args: { interjectionId: scope.interjectionId!, orchestrationToken: workerToken } }
  },
  async 'audio-interj-expire'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'scripting' })
    return { args: { interjectionId: scope.interjectionId!, phase: 'scripting', claimedAt: CLOCK - 60_000 } }
  },
  async 'scheduled-audio-interj-expire'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'scripting' })
    return { args: { interjectionId: scope.interjectionId!, phase: 'scripting', claimedAt: CLOCK - 60_000 } }
  },
  async 'tasks-cancel'(t) {
    const scope = await audioFixture(t)
    return { identity: learner, args: { taskId: scope.taskId } }
  },
  async 'tasks-fail-audio'(t) {
    const scope = await audioFixture(t)
    return { identity: learner, args: { taskId: scope.taskId, error: 'parity audio task fail' } }
  },
  async 'audio-rooms-remove'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity room folder' })
    const { roomId } = await t.withIdentity(learner).mutation(api.audioOverviewRooms.create, { folderId, title: 'Parity room' })
    return { identity: learner, args: { roomId } }
  },
  async 'conversations-delete'(t) {
    await entitledLearner(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Parity convo folder' })
    const id = await t.withIdentity(learner).mutation(api.conversations.createConversation, { folderId, title: 'Parity convo' })
    return { identity: learner, args: { id } }
  },

  // Convex HTTP
  async 'http-openid-config'() {
    return { request: { method: 'GET', path: '/.well-known/openid-configuration' } }
  },
  async 'http-auth-get'(t) {
    const { cookie } = await betterAuthSessionFixture(t)
    return { request: { method: 'GET', path: '/api/auth/get-session', headers: { cookie, origin: SITE } } }
  },
  async 'http-auth-post'(t) {
    const { cookie } = await betterAuthSessionFixture(t)
    return {
      request: {
        method: 'POST',
        path: '/api/auth/sign-out',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: '{}',
      },
    }
  },
  async 'http-calendar-webhook'(t) {
    const scope = await connectedCalendarFixture(t, 'none')
    const channelId = 'parity-webhook-channel'
    const resourceId = 'parity-webhook-resource'
    const token = 'parity-webhook-token'
    const leaseToken = 'parity-webhook-lease'
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, { calendarConnectionId: scope.connectionId, leaseToken })
    const committed = await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, {
      calendarConnectionId: scope.connectionId,
      leaseToken,
      channelId,
      resourceId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: CLOCK + 60_000,
    })
    if (!committed) throw new Error('Expected live calendar watch')
    return {
      request: {
        method: 'POST',
        path: '/learn-v2/calendar/webhook',
        headers: {
          'x-goog-channel-id': channelId,
          'x-goog-resource-id': resourceId,
          'x-goog-channel-token': token,
          'x-goog-message-number': '1',
          'x-goog-resource-state': 'exists',
        },
      },
    }
  },

  // Nitro routes
  async 'nitro-export-me'(t) {
    await entitledLearner(t)
    const { cookie } = await betterAuthSessionFixture(t)
    return {
      identity: learner,
      request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } },
    }
  },
  async 'nitro-audio-interj-delete'(t) {
    const scope = await audioFixture(t, { withEpisode: true, withOverview: true, interjectionStatus: 'scripting' })
    const { cookie } = await betterAuthSessionFixture(t)
    return {
      identity: learner,
      request: { method: 'DELETE', path: `/api/audio-overview/interjections/${scope.interjectionId!}`, headers: { cookie, origin: SITE } },
    }
  },
  async 'nitro-audio-jobs-step'(t) {
    const scope = await audioFixture(t)
    return {
      request: {
        method: 'POST',
        path: '/api/audio-overview/jobs/step',
        headers: { 'content-type': 'application/json', 'x-budds-job-capability': audioCapability },
        body: JSON.stringify({ jobId: scope.jobId, stage: 'fail', error: 'parity step fail' }),
      },
    }
  },

  // Batch 5: remaining Mastery, Map Calibration, and Session Content registrations
  async 'mastery-fail-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, leaseToken: 'parity-sealed-lease' } }
  },
  async 'scheduled-mastery-fail-sealed-inert'() {
    return { args: { tokenIdentifier: learner.tokenIdentifier, submissionId: missingResponse, leaseToken: 'parity-sealed-lease' } }
  },
  async 'mastery-get-sealed-outcome'(t) {
    const scope = await calibrationFixture(t, { recordAttempts: 1 })
    return { identity: learner, args: { tokenIdentifier: learner.tokenIdentifier, attemptId: scope.attemptIds[0]! } }
  },
  async 'cal-reserve-scoring'(t) {
    const scope = await calibrationFixture(t)
    return { args: scope.makeReserveArgs(scope.objectiveId, 'parity-cal-reserve') }
  },
  async 'scheduled-cal-reserve-scoring'(t) {
    const scope = await calibrationFixture(t)
    return { args: scope.makeReserveArgs(scope.objectiveId, 'parity-cal-reserve') }
  },
  async 'cal-mark-dispatched'(t) {
    const scope = await calibrationFixture(t, { reserve: true })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId!, leaseToken: scope.leaseToken!, expectedRevision: scope.revision! } }
  },
  async 'scheduled-cal-mark-dispatched'(t) {
    const scope = await calibrationFixture(t, { reserve: true })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId!, leaseToken: scope.leaseToken!, expectedRevision: scope.revision! } }
  },
  async 'cal-finish-failure'(t) {
    const scope = await calibrationFixture(t, { reserve: true })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId!, leaseToken: scope.leaseToken!, outcome: 'not_dispatched' as const } }
  },
  async 'scheduled-cal-finish-failure'(t) {
    const scope = await calibrationFixture(t, { reserve: true })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId!, leaseToken: scope.leaseToken!, outcome: 'not_dispatched' as const } }
  },
  async 'cal-record-attempt'(t) {
    const scope = await calibrationFixture(t, { dispatch: true })
    return { args: scope.makeRecordArgs(scope.objectiveId, 'parity-cal-attempt', scope.jobId!, scope.leaseToken!) }
  },
  async 'scheduled-cal-record-attempt'(t) {
    const scope = await calibrationFixture(t, { dispatch: true })
    return { args: scope.makeRecordArgs(scope.objectiveId, 'parity-cal-attempt', scope.jobId!, scope.leaseToken!) }
  },
  async 'cal-get-scoring-input-refusal'(t) {
    const scope = await calibrationFixture(t, { dispatch: true })
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId!, leaseToken: scope.leaseToken!,
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.objectiveId,
        response: 'Gravity attracts masses proportionally.',
      },
    }
  },
  async 'cal-complete'(t) {
    const scope = await calibrationFixture(t, { recordAttempts: 3 })
    return { identity: learner, args: { blueprintRevisionId: scope.blueprintRevisionId, expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3, idempotencyKey: 'parity-cal-complete' } }
  },
  async 'scheduled-cal-accept-submission-inert'(t) {
    const scope = await calibrationFixture(t)
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier, blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.objectiveId,
        expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3, response: 'Gravity attracts masses proportionally.',
        confidence: 4, idempotencyKey: 'parity-cal-accept-sub',
      },
    }
  },
  async 'content-mark-dispatch-started'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'scheduled-content-mark-dispatch-started'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'content-mark-verifier-started'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'scheduled-content-mark-verifier-started'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1 } }
  },
  async 'content-record-provider-response'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1, providerResponseId: 'parity-resp-1', providerResponseModel: 'openai/gpt-4o-mini' } }
  },
  async 'scheduled-content-record-provider-response'(t) {
    const scope = await sessionGenFixture(t, { status: 'running' })
    return { args: { tokenIdentifier: learner.tokenIdentifier, jobId: scope.jobId, leaseToken: 'parity-gen-lease', expectedRevision: 1, providerResponseId: 'parity-resp-1', providerResponseModel: 'openai/gpt-4o-mini' } }
  },

  // Batch 6: remaining 14 registrations unblocked by PR #699 + #697
  async 'due-work-sweep-inert'() {
    return { args: {} }
  },
  async 'scheduled-due-work-sweep-inert'() {
    return { args: {} }
  },
  async 'cron-due-work-sweep-inert'() {
    return {}
  },
  async 'due-work-process-inert'() {
    return { args: { userId: learner.tokenIdentifier, workId: missingDueWork, generation: 1 } }
  },
  async 'scheduled-due-work-process-inert'() {
    return { args: { userId: learner.tokenIdentifier, workId: missingDueWork, generation: 1 } }
  },
  async 'due-work-apply-inert'() {
    return { args: { userId: learner.tokenIdentifier, workId: missingDueWork, generation: 1 } }
  },
  async 'scheduled-due-work-apply-inert'() {
    return { args: { userId: learner.tokenIdentifier, workId: missingDueWork, generation: 1 } }
  },
  async 'mastery-authorize-io-inert'(t) {
    const scope = await attachedCanvasFixture(t, true)
    const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: learner.tokenIdentifier,
      studySessionId: scope.studySessionId,
      expectedSessionRevision: scope.canvas.session.revision,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Earth attracts the apple due to gravity.',
      confidence: 4,
      idempotencyKey: 'auth-io-0001',
    })
    if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery job, got ${begun.kind}`)
    await t.run(async (ctx) => {
      await ctx.db.patch(begun.jobId, { providerPilotManifestVersion: 'adaptive-v2-pilot.v1' })
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', learner.tokenIdentifier).eq('activityId', scope.attached.activityId))
        .unique()
      if (!activity) throw new Error('Expected adaptive activity row')
      await ctx.db.patch(activity._id, { status: 'submitted' })
    })
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier,
        jobId: begun.jobId,
        leaseToken: begun.leaseToken,
        stage: 'provider_dispatch' as const,
        adaptiveAdmission: {
          threadId: scope.attached.threadId,
          activityId: scope.attached.activityId,
          manifestVersion: 'adaptive-v2-pilot.v1',
        },
      },
    }
  },
  async 'scheduled-mastery-authorize-io-inert'(t) {
    const scope = await attachedCanvasFixture(t, true)
    const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier: learner.tokenIdentifier,
      studySessionId: scope.studySessionId,
      expectedSessionRevision: scope.canvas.session.revision,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: 'Earth attracts the apple due to gravity.',
      confidence: 4,
      idempotencyKey: 'auth-io-0001',
    })
    if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery job, got ${begun.kind}`)
    await t.run(async (ctx) => {
      await ctx.db.patch(begun.jobId, { providerPilotManifestVersion: 'adaptive-v2-pilot.v1' })
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', learner.tokenIdentifier).eq('activityId', scope.attached.activityId))
        .unique()
      if (!activity) throw new Error('Expected adaptive activity row')
      await ctx.db.patch(activity._id, { status: 'submitted' })
    })
    return {
      args: {
        tokenIdentifier: learner.tokenIdentifier,
        jobId: begun.jobId,
        leaseToken: begun.leaseToken,
        stage: 'provider_dispatch' as const,
        adaptiveAdmission: {
          threadId: scope.attached.threadId,
          activityId: scope.attached.activityId,
          manifestVersion: 'adaptive-v2-pilot.v1',
        },
      },
    }
  },
  async 'cal-submit-attempt'(t) {
    const scope = await calibrationFixture(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId: scope.blueprintRevisionId,
        objectiveId: scope.objectiveId,
        expectedBlueprintRecordRevision: 3,
        expectedVoidRevision: 3,
        response: 'Gravity attracts masses proportionally.',
        confidence: 4,
        idempotencyKey: 'cal-submit-0001',
      },
      outbound: [{
        method: 'POST',
        urlPrefix: 'https://gateway.ai.cloudflare.com/',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'gen-parity-cal-1',
          model: 'ci-only-calibration-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                criterionResults: [{ key: 'accuracy', awarded: true, rationale: 'Matches the source evidence.' }],
              }),
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      }],
    }
  },
  async 'doc-actions-ingest-text'(t) {
    const scope = await docFixture(t, 'processing')
    return {
      args: {
        documentId: scope.documentId,
        userId: learner.tokenIdentifier,
        folderId: scope.folderId,
        filename: 'notes.md',
        text: 'Gravity attracts masses toward each other.',
      },
      outbound: [
        {
          method: 'PUT',
          urlPrefix: 'https://ci-only-r2-bucket.r2.parity.invalid/',
          status: 200,
          headers: { etag: '"parity-r2-etag"' },
          body: '',
        },
        {
          urlPrefix: 'https://api.cloudflare.com/',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ success: true, result: { job_id: 'parity-sync-1' } }),
        },
      ],
    }
  },
  async 'scheduled-doc-actions-ingest-text'(t) {
    const scope = await docFixture(t, 'processing')
    return {
      args: {
        documentId: scope.documentId,
        userId: learner.tokenIdentifier,
        folderId: scope.folderId,
        filename: 'notes.md',
        text: 'Gravity attracts masses toward each other.',
      },
      outbound: [
        {
          method: 'PUT',
          urlPrefix: 'https://ci-only-r2-bucket.r2.parity.invalid/',
          status: 200,
          headers: { etag: '"parity-r2-etag"' },
          body: '',
        },
        {
          urlPrefix: 'https://api.cloudflare.com/',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ success: true, result: { job_id: 'parity-sync-1' } }),
        },
      ],
    }
  },
  async 'nitro-audio-generate'(t) {
    const { authUserId, cookie } = await betterAuthSessionFixture(t)
    const sessionIdentity = { name: learner.name, tokenIdentifier: `${CONVEX}|${authUserId}` }
    const owner = t.withIdentity(sessionIdentity)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity gen folder' })
    const r2Key = `parity/${folderId}/notes.md`
    await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: sessionIdentity.tokenIdentifier, name: sessionIdentity.name })
      await ctx.db.insert('documents', {
        userId: sessionIdentity.tokenIdentifier,
        folderId,
        filename: 'notes.md',
        fileSize: 256,
        status: 'success',
        r2Key,
        contentHash: 'a'.repeat(64),
        sourceRevision: `sha256:${'a'.repeat(64)}`,
      })
      await ctx.db.patch(folderId, { documentCount: 1 })
    })
    const { roomId } = await owner.mutation(api.audioOverviewRooms.create, { folderId, title: 'Parity gen room' })
    return {
      identity: sessionIdentity,
      request: {
        method: 'POST',
        path: '/api/audio-overview/generate',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({
          folderId,
          roomId,
          scope: { mode: 'folder' },
          preferences: { lengthMinutes: 5, complexity: 'beginner' },
          hostNames: { hostA: 'Alex', hostB: 'Sam' },
          idempotencyKey: 'audio_gen_00000001',
        }),
      },
      outbound: [{
        method: 'POST',
        url: 'https://audio-overview-worker.internal/start',
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true }),
      }],
    }
  },
  async 'nitro-audio-interject'(t) {
    const { authUserId, cookie } = await betterAuthSessionFixture(t)
    const sessionIdentity = { name: learner.name, tokenIdentifier: `${CONVEX}|${authUserId}` }
    const userId = sessionIdentity.tokenIdentifier
    const owner = t.withIdentity(sessionIdentity)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity interj folder' })
    const r2Key = `parity/${folderId}/notes.md`
    const sourceHash = 'a'.repeat(64)
    const sourceRevision = `sha256:${sourceHash}`
    const question = 'Why does gravity pull objects together?'
    const idempotencyKey = 'interj_0000000001'
    const seeded = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: userId, name: sessionIdentity.name })
      const documentId = await ctx.db.insert('documents', {
        userId, folderId, filename: 'notes.md', fileSize: 256, status: 'success',
        r2Key, contentHash: sourceHash, sourceRevision,
      })
      await ctx.db.patch(folderId, { documentCount: 1 })
      const taskId = await ctx.db.insert('tasks', {
        userId, folderId, type: 'audio-overview-generation', status: 'completed',
        title: 'Parity completed audio task', createdAt: CLOCK, updatedAt: CLOCK,
      })
      const jobId = await ctx.db.insert('audioOverviewJobs', {
        userId, taskId, folderId, idempotencyKey: 'audio_job_00000001',
        capabilityHash: audioCapHash, status: 'completed', stage: 'complete', completedTurns: 2,
        createdAt: CLOCK, updatedAt: CLOCK,
      })
      const manifestId = await ctx.db.insert('audioOverviewSourceManifests', {
        jobId, taskId, userId, folderId, schemaVersion: 2, revision: 'rev-1',
        contentHash: sourceHash, planFingerprint: 'fp-1', entryCount: 1, frozenAt: CLOCK,
      })
      await ctx.db.insert('audioOverviewSourceManifestEntries', {
        manifestId, jobId, userId, order: 0, sourceId: 'src-1', documentId,
        revision: sourceRevision, contentHash: sourceHash, displayReference: 'notes.md',
        objectKey: r2Key, createdAt: CLOCK,
      })
      const outlineId = await ctx.db.insert('audioOverviewOutlines', {
        jobId, taskId, userId, narrativeArc: 'Parity arc', learningObjectiveCount: 1, createdAt: CLOCK,
      })
      const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', {
        jobId, taskId, userId, claimCount: 1, supportedClaimCount: 1, createdAt: CLOCK,
      })
      const episodeId = await ctx.db.insert('audioOverviewEpisodes', {
        jobId, taskId, userId, folderId, sourceManifestId: manifestId,
        outlineId, claimLedgerId, schemaVersion: 2, title: 'Parity episode',
        model: 'google/gemini-2.5-flash',
        audioProfileId: AUDIO_OVERVIEW_PROFILE_CURRENT.id,
        audioProfileVersion: String(AUDIO_OVERVIEW_PROFILE_CURRENT.version),
        renderer: AUDIO_OVERVIEW_PROFILE_CURRENT.renderer,
        hostAVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostA.voiceName,
        hostBVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostB.voiceName,
        requestedLengthMinutes: 5, complexity: 'beginner', status: 'ready',
        sceneCount: 1, utteranceCount: 2, createdAt: CLOCK, updatedAt: CLOCK,
      })
      const overviewId = await ctx.db.insert('audioOverviews', {
        userId, folderId, taskId, episodeId, title: 'Parity overview',
        status: 'ready', turns: [], voiceProfile: { hostA: 'asteria', hostB: 'orion' },
        totalDurationMs: 1_000,
      })
      const finalArtifactId = await ctx.db.insert('audioOverviewAudioArtifacts', {
        episodeId, jobId, userId, kind: 'final', status: 'published', storageProvider: 'r2',
        objectKey: `audio-overviews/jobs/${jobId}/final.wav`,
        checksumSha256: 'c'.repeat(64), byteLength: 48_044, contentType: 'audio/wav',
        container: 'wav', sampleRateHz: 24000, channelCount: 1, bitsPerSample: 16,
        durationMs: 1_000, createdAt: CLOCK, publishedAt: CLOCK,
      })
      await ctx.db.patch(episodeId, { compatibilityOverviewId: overviewId, finalArtifactId })
      await ctx.db.patch(overviewId, { finalArtifactId })
      const interjectionId = await ctx.db.insert('audioOverviewInterjectionsV2', {
        audioOverviewId: overviewId, episodeId, sourceManifestId: manifestId, jobId, userId,
        idempotencyKey, insertedAfterTurnIndex: 0, question,
        model: 'google/gemini-2.5-flash',
        audioProfileId: AUDIO_OVERVIEW_PROFILE_CURRENT.id,
        audioProfileVersion: String(AUDIO_OVERVIEW_PROFILE_CURRENT.version),
        renderer: AUDIO_OVERVIEW_PROFILE_CURRENT.renderer,
        hostAVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostA.voiceName,
        hostBVoice: AUDIO_OVERVIEW_PROFILE_CURRENT.hostB.voiceName,
        status: 'reserved', utteranceCount: 0, createdAt: CLOCK, updatedAt: CLOCK,
      })
      return { documentId, jobId, overviewId, interjectionId }
    })
    const objectKey = `audio-overviews/jobs/${seeded.jobId}/interjections/${seeded.interjectionId}.wav`
    const artifactChecksum = 'b'.repeat(64)
    const durationMs = 1_000
    const byteLength = 48_044
    return {
      identity: sessionIdentity,
      request: {
        method: 'POST',
        path: '/api/audio-overview/interject',
        headers: {
          cookie,
          origin: SITE,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({ overviewId: seeded.overviewId, insertedAfterTurnIndex: 0, question }),
      },
      outbound: [
        {
          method: 'POST',
          urlPrefix: 'https://api.cloudflare.com/',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            success: true,
            result: {
              search_query: question,
              data: [{
                attributes: {
                  filename: 'notes.md',
                  file: {
                    userid: userId,
                    folderid: String(folderId),
                    documentid: String(seeded.documentId),
                    filename: 'notes.md',
                    contenthash: sourceHash,
                    sourcerevision: sourceRevision,
                  },
                },
                content: [{
                  id: 'chunk-1',
                  text: 'Gravity attracts masses toward each other according to the source notes.',
                  score: 0.95,
                }],
              }],
            },
          }),
        },
        {
          method: 'POST',
          urlPrefix: 'https://gateway.ai.cloudflare.com/',
          once: true,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: 'gen-parity-interj-script',
            model: 'google/gemini-2.5-flash',
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  utterances: [
                    {
                      speaker: 'host_a',
                      text: 'Gravity attracts masses toward each other.',
                      claimId: 'claim-1',
                      claimText: 'Gravity attracts masses toward each other.',
                      sourceIds: ['src-1'],
                      evidenceQuotes: [{ sourceId: 'src-1', quote: 'Gravity attracts masses toward each other' }],
                      emotionalIntent: 'clear',
                      deliveryIntent: 'steady',
                    },
                    {
                      speaker: 'host_b',
                      text: 'That directly answers the question from our notes.',
                      claimId: 'claim-2',
                      claimText: 'The source notes state that gravity attracts masses toward each other.',
                      sourceIds: ['src-1'],
                      evidenceQuotes: [{ sourceId: 'src-1', quote: 'according to the source notes' }],
                      emotionalIntent: 'warm',
                      deliveryIntent: 'brief',
                    },
                  ],
                }),
              },
            }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        },
        {
          method: 'POST',
          urlPrefix: 'https://gateway.ai.cloudflare.com/',
          once: true,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: 'gen-parity-interj-verify',
            model: 'google/gemini-2.5-flash',
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  version: 'claim-entailment.v1',
                  decisions: [
                    {
                      utteranceId: `interjection:${seeded.interjectionId}:utterance:0`,
                      claimIds: ['claim-1'],
                      decision: 'entailed',
                      reason: 'Directly supported by the quoted evidence.',
                    },
                    {
                      utteranceId: `interjection:${seeded.interjectionId}:utterance:1`,
                      claimIds: ['claim-2'],
                      decision: 'entailed',
                      reason: 'Directly supported by the quoted evidence.',
                    },
                  ],
                }),
              },
            }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        },
        {
          method: 'POST',
          url: 'https://audio-overview-worker.internal/interjections/render',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            artifact: {
              objectKey,
              etag: 'parity-interj-etag',
              checksumSha256: artifactChecksum,
              byteLength,
              contentType: 'audio/wav',
              durationMs,
            },
          }),
        },
        {
          method: 'HEAD',
          urlPrefix: 'https://r2.parity.invalid/',
          status: 200,
          headers: {
            'content-length': String(byteLength),
            'content-type': 'audio/wav',
            etag: '"parity-interj-etag"',
            'x-amz-meta-durationms': String(durationMs),
            'x-amz-meta-checksumsha256': artifactChecksum,
            'x-amz-meta-interjectionid': String(seeded.interjectionId),
            'x-amz-meta-idempotencykey': idempotencyKey,
          },
          body: '',
        },
      ],
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
