import { api, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { learner, missingId, ordinaryCanvasGraph, ordinaryUser, userId } from './fixtures'

const publicApiVersion = 'learn-v2.public-api.v1'
const responseContractVersion = 'learn-v2.responses.v1'

const missingOpportunity = missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>
const missingResponseSlot = missingId('learnResponseSlots') as Id<'learnResponseSlots'>
const missingSession = missingId('studySessions') as Id<'studySessions'>
const missingPlanRevision = missingId('studyPlanRevisions') as Id<'studyPlanRevisions'>
const missingThread = missingId('learningThreads') as Id<'learningThreads'>
const missingVoid = missingId('learningVoids') as Id<'learningVoids'>
const missingDueWork = missingId('learnMeasurementDueWork') as Id<'learnMeasurementDueWork'>
const missingTodayAuthority = missingId('learnMeasurementTodayAuthorities') as Id<'learnMeasurementTodayAuthorities'>
const missingJob = missingId('learnJobs') as Id<'learnJobs'>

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

async function entitledLearner(t: Backend) {
  await ordinaryUser(t, learner)
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
}

async function entitledAdaptiveLearner(t: Backend) {
  await entitledLearner(t)
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (user) await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK } })
  })
}

async function ordinaryAcceptedPlan(t: Backend) {
  await entitledLearner(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity today plan sources' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId,
    title: 'Parity today plan void',
    idempotencyKey: 'setup-today-plan-void',
  })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: learningVoid!._id,
    expectedVoidRevision: 1,
    idempotencyKey: 'setup-today-plan-blueprint',
  })
  await t.run(async (ctx) => {
    await ctx.db.patch(learningVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint!._id, revision: 5 })
    await ctx.db.patch(blueprint!._id, { status: 'accepted', recordRevision: 4 })
    for (const order of [0, 1]) {
      await ctx.db.insert('learnObjectives', {
        userId,
        blueprintRevisionId: blueprint!._id,
        order,
        title: `Objective ${order + 1}`,
        estimatedMinutes: 30,
      })
    }
  })
  const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, {
    learningVoidId: learningVoid!._id,
    blueprintRevisionId: blueprint!._id,
    expectedVoidRevision: 5,
    expectedBlueprintRecordRevision: 4,
    idempotencyKey: 'setup-today-plan-preview',
    schedulingInput: planSchedulingInput,
  })
  const studyPlanRevisionId = preview._id as Id<'studyPlanRevisions'>
  await owner.mutation(api.learnV2Plans.acceptPlanPreview, {
    studyPlanRevisionId,
    expectedVoidRevision: 5,
    expectedPlanRecordRevision: 1,
    idempotencyKey: 'setup-today-plan-accept',
  })
  const firstSession = await t.run(async ctx =>
    await ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', userId).eq('studyPlanRevisionId', studyPlanRevisionId))
      .first(),
  )
  if (!firstSession) throw new Error('Expected scheduled study session')
  return { owner, learningVoidId: learningVoid!._id, studyPlanRevisionId, firstSession }
}

async function attachedCanvasThread(t: Backend) {
  await entitledAdaptiveLearner(t)
  const graph = await ordinaryCanvasGraph(t, userId)
  const owner = t.withIdentity(learner)
  const attached = await owner.mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    idempotencyKey: 'setup-today-canvas-attach',
  })
  if (attached.kind !== 'attached') throw new Error(`Expected attached Canvas session, got ${attached.kind}`)
  await owner.mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    expectedContentRevision: 1,
    idempotencyKey: 'setup-today-canvas-start',
  })
  const canvas = await owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId: attached.threadId })
  if (!canvas) throw new Error('Expected live Canvas projection')
  return { owner, ...graph, attached, canvas }
}

const masteryAcceptArgs = {
  tokenIdentifier: userId,
  submission: {
    version: responseContractVersion,
    idempotencyKey: 'parity-mastery-accept-budget',
    response: {
      target: { assessmentOpportunityId: missingOpportunity },
      expectedRevision: 1,
      payload: { kind: 'text', text: 'Gravity attracts masses.' },
    },
  },
}

const masteryCompatArgs = {
  tokenIdentifier: userId,
  studySessionId: missingSession,
  expectedSessionRevision: 1,
  expectedContentRevision: 1,
  expectedPlanRecordRevision: 1,
  expectedBlueprintRecordRevision: 1,
  response: 'Gravity attracts masses.',
  confidence: 3,
  idempotencyKey: 'parity-mastery-compat-01',
}

const masteryStoredTodayArgs = {
  ...masteryCompatArgs,
  assessmentOpportunityId: missingOpportunity,
  idempotencyKey: 'parity-mastery-stored-today-01',
}

const responseAcceptArgs = {
  version: responseContractVersion,
  idempotencyKey: 'parity-response-accept-budget',
  response: {
    target: { responseSlotId: missingResponseSlot },
    expectedRevision: 1,
    payload: { kind: 'text', text: 'Gravity attracts masses.' },
  },
}

const presentationArgs = {
  assessmentOpportunityId: missingOpportunity,
  ledgerRevision: 1,
}

const assessmentGrantArgs = {
  version: publicApiVersion,
  assessmentOpportunityId: missingOpportunity,
  expectedRevision: 1,
  idempotencyKey: 'parity-assessment-grant-budget',
}

const assessmentDeliveryArgs = {
  version: publicApiVersion,
  assessmentOpportunityId: missingOpportunity,
  idempotencyKey: 'parity-assessment-delivery-01',
}

const assessmentStateDeliveryArgs = {
  version: publicApiVersion,
  assessmentOpportunityId: missingOpportunity,
  idempotencyKey: 'parity-assessment-state-delivery-01',
}

const familyLeaseArgs = {
  tokenIdentifier: userId,
  jobId: missingJob,
  leaseToken: 'parity-family-lease',
  expectedRevision: 1,
}

const legacyCloseArgs = { opportunityId: missingOpportunity }
const legacySweepArgs = { through: 1_800_000_000_000, cursor: '_end_cursor' }
const authorityChangeArgs = { workId: missingDueWork }
const retireVoidWorkArgs = { userId, learningVoidId: missingVoid, workId: missingDueWork }
const closeInvalidatedArgs = { userId, opportunityId: missingOpportunity, authorityId: missingTodayAuthority }
const todayWorkBatchArgs = { items: [{ userId, workId: missingDueWork, generation: 1 }] }
const journeyMissionArgs = { learningVoidId: null, idempotencyKey: 'parity-journey-mission-budget' }
const journeyCurrentMissionArgs = { idempotencyKey: 'parity-journey-current-budget' }
const canvasPrepareArgs = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-canvas-prepare-budget' }
const canvasStartArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'parity-canvas-start-budget' }
const canvasAttachArgs = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-canvas-attach-budget' }
const canvasDeliverArgs = { threadId: missingThread, idempotencyKey: 'parity-canvas-deliver-budget' }
const canvasSubmitArgs = {
  threadId: missingThread,
  activityId: 'parity-activity',
  studySessionId: missingSession,
  expectedSessionRevision: 1,
  expectedRevision: 1,
  response: 'Gravity attracts masses.',
  confidence: 3,
  idempotencyKey: 'parity-canvas-submit-budget',
}
const studyStartArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 'parity-study-start-budget' }
const studyDeliverArgs = { studySessionId: missingSession, idempotencyKey: 'parity-study-deliver-budget' }
const planExpiryScheduledArgs = { learningVoidId: missingVoid, idempotencyKey: 'parity-plan-expiry-scheduled' }
const sessionMissedScheduledArgs = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 'parity-session-missed-scheduled' }
const planReflowScheduledArgs = { studyPlanRevisionId: missingPlanRevision, expectedPlanRecordRevision: 1, idempotencyKey: 'parity-plan-reflow-scheduled' }
const authorizeAssistanceArgs = { version: publicApiVersion, kind: 'hint' as const, idempotencyKey: 'parity-authorize-assistance' }

export const todayAdmissionSetup = {
  async 'mastery-accept-within-budget'() {
    return { args: masteryAcceptArgs }
  },
  async 'scheduled-mastery-accept-within-budget'() {
    return { args: masteryAcceptArgs }
  },
  async 'mastery-accept-compat'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryCompatArgs }
  },
  async 'scheduled-mastery-accept-compat'() {
    return { args: masteryCompatArgs }
  },
  async 'mastery-accept-stored-today-within-budget'() {
    return { args: masteryStoredTodayArgs }
  },
  async 'scheduled-mastery-accept-stored-today-within-budget'() {
    return { args: masteryStoredTodayArgs }
  },
  async 'mastery-accept-stored-today'(t) {
    await entitledLearner(t)
    return { identity: learner, args: masteryStoredTodayArgs }
  },
  async 'scheduled-mastery-accept-stored-today'() {
    return { args: masteryStoredTodayArgs }
  },
  async 'responses-accept-within-budget'(t) {
    await entitledLearner(t)
    return { identity: learner, args: responseAcceptArgs }
  },
  async 'scheduled-responses-accept-within-budget'() {
    return { args: responseAcceptArgs }
  },
  async 'today-record-presentation-within-budget'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentationArgs }
  },
  async 'scheduled-today-record-presentation-within-budget'() {
    return { args: presentationArgs }
  },
  async 'today-record-check-presentation'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentationArgs }
  },
  async 'assessments-get-feature-readiness'(t) {
    await entitledLearner(t)
    return { identity: learner, args: {} }
  },
  async 'assessments-grant-within-budget'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentGrantArgs }
  },
  async 'scheduled-assessments-grant-within-budget'() {
    return { args: assessmentGrantArgs }
  },
  async 'assessments-deliver-within-budget'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  async 'scheduled-assessments-deliver-within-budget'() {
    return { args: assessmentDeliveryArgs }
  },
  async 'assessments-get-delivery'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  async 'assessments-deliver-state-within-budget'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentStateDeliveryArgs }
  },
  async 'scheduled-assessments-deliver-state-within-budget'() {
    return { args: assessmentStateDeliveryArgs }
  },
  async 'assessments-get-state-delivery'(t) {
    await entitledLearner(t)
    return { identity: learner, args: assessmentStateDeliveryArgs }
  },
  async 'measurement-enroll-prospect'(t) {
    await entitledLearner(t)
    const graph = await ordinaryCanvasGraph(t, userId)
    return {
      identity: learner,
      args: { studySessionId: graph.studySessionId, entryPoint: 'today' },
    }
  },
  async 'journey-get-session-candidate'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return {
      identity: learner,
      args: { learningVoidId: scope.learningVoidId, studySessionId: scope.firstSession._id },
    }
  },
  async 'measurement-items-generate-family-candidates'() {
    return { args: familyLeaseArgs }
  },
  async 'scheduled-measurement-items-generate-family-candidates'() {
    return { args: familyLeaseArgs }
  },
  async 'measurement-items-validate-family'() {
    return { args: familyLeaseArgs }
  },
  async 'scheduled-measurement-items-validate-family'() {
    return { args: familyLeaseArgs }
  },
  async 'measurement-items-publish-family'() {
    return { args: familyLeaseArgs }
  },
  async 'scheduled-measurement-items-publish-family'() {
    return { args: familyLeaseArgs }
  },
  async 'due-work-close-legacy-delayed-check'() {
    return { args: legacyCloseArgs }
  },
  async 'scheduled-due-work-close-legacy-delayed-check'() {
    return { args: legacyCloseArgs }
  },
  async 'due-work-apply-today-authority-change'() {
    return { args: authorityChangeArgs }
  },
  async 'scheduled-due-work-apply-today-authority-change'() {
    return { args: authorityChangeArgs }
  },
  async 'due-work-retire-void-check-work'() {
    return { args: retireVoidWorkArgs }
  },
  async 'scheduled-due-work-retire-void-check-work'() {
    return { args: retireVoidWorkArgs }
  },
  async 'due-work-close-invalidated-today-admission'() {
    return { args: closeInvalidatedArgs }
  },
  async 'scheduled-due-work-close-invalidated-today-admission'() {
    return { args: closeInvalidatedArgs }
  },
  async 'plans-mark-expired-within-budget'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, {
      scheduledStartAt: CLOCK - 7_200_000,
      scheduledEndAt: CLOCK - 3_600_000,
    }))
    return {
      identity: learner,
      args: { learningVoidId: scope.learningVoidId, idempotencyKey: 'parity-plan-expiry-budget-01' },
    }
  },
  async 'plans-mark-session-missed-within-budget'(t) {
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
        idempotencyKey: 'parity-session-missed-budget-01',
      },
    }
  },
  async 'plans-reflow-within-budget'(t) {
    const scope = await ordinaryAcceptedPlan(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId,
        expectedPlanRecordRevision: 2,
        idempotencyKey: 'parity-plan-reflow-budget-01',
      },
    }
  },
  async 'adaptive-leave-thread'(t) {
    const scope = await attachedCanvasThread(t)
    return {
      identity: learner,
      args: {
        threadId: scope.attached.threadId,
        expectedRevision: scope.canvas.thread.revision,
        idempotencyKey: 'parity-leave-thread-01',
      },
    }
  },
  async 'adaptive-resume-thread'(t) {
    const scope = await attachedCanvasThread(t)
    await scope.owner.mutation(api.learnAdaptive.leaveThread, {
      threadId: scope.attached.threadId,
      expectedRevision: scope.canvas.thread.revision,
      idempotencyKey: 'setup-leave-before-resume-01',
    })
    return {
      identity: learner,
      args: {
        threadId: scope.attached.threadId,
        expectedRevision: scope.canvas.thread.revision + 1,
        idempotencyKey: 'parity-resume-thread-01',
      },
    }
  },
  async 'adaptive-experiment-assign-for-thread'(t) {
    const scope = await attachedCanvasThread(t)
    return {
      identity: learner,
      args: { threadId: scope.attached.threadId },
    }
  },
  async 'journey-deliver-mission-within-budget'() {
    return { args: journeyMissionArgs }
  },
  async 'scheduled-journey-deliver-mission-within-budget'() {
    return { args: journeyMissionArgs }
  },
  async 'journey-deliver-current-mission-within-budget'() {
    return { args: journeyCurrentMissionArgs }
  },
  async 'scheduled-journey-deliver-current-mission-within-budget'() {
    return { args: journeyCurrentMissionArgs }
  },
  async 'canvas-prepare-within-budget'() {
    return { args: canvasPrepareArgs }
  },
  async 'scheduled-canvas-prepare-within-budget'() {
    return { args: canvasPrepareArgs }
  },
  async 'canvas-start-within-budget'() {
    return { args: canvasStartArgs }
  },
  async 'scheduled-canvas-start-within-budget'() {
    return { args: canvasStartArgs }
  },
  async 'canvas-attach-within-budget'() {
    return { args: canvasAttachArgs }
  },
  async 'scheduled-canvas-attach-within-budget'() {
    return { args: canvasAttachArgs }
  },
  async 'canvas-deliver-within-budget'() {
    return { args: canvasDeliverArgs }
  },
  async 'scheduled-canvas-deliver-within-budget'() {
    return { args: canvasDeliverArgs }
  },
  async 'canvas-submit-within-budget'() {
    return { args: canvasSubmitArgs }
  },
  async 'scheduled-canvas-submit-within-budget'() {
    return { args: canvasSubmitArgs }
  },
  async 'mastery-accept-compat-within-budget'() {
    return { args: masteryCompatArgs }
  },
  async 'scheduled-mastery-accept-compat-within-budget'() {
    return { args: masteryCompatArgs }
  },
  async 'due-work-materialize-eligibility-within-budget'() {
    return { args: { userId } }
  },
  async 'scheduled-due-work-materialize-eligibility-within-budget'() {
    return { args: { userId } }
  },
  async 'session-content-start-study-within-budget'() {
    return { args: studyStartArgs }
  },
  async 'scheduled-session-content-start-study-within-budget'() {
    return { args: studyStartArgs }
  },
  async 'session-content-deliver-study-within-budget'() {
    return { args: studyDeliverArgs }
  },
  async 'scheduled-session-content-deliver-study-within-budget'() {
    return { args: studyDeliverArgs }
  },
  async 'scheduled-plans-mark-expired-within-budget'() {
    return { args: planExpiryScheduledArgs }
  },
  async 'scheduled-plans-mark-session-missed-within-budget'() {
    return { args: sessionMissedScheduledArgs }
  },
  async 'scheduled-plans-reflow-within-budget'() {
    return { args: planReflowScheduledArgs }
  },
  async 'due-work-continue-legacy-delayed-close-sweep'() {
    return { args: legacySweepArgs }
  },
  async 'scheduled-due-work-continue-legacy-delayed-close-sweep'() {
    return { args: legacySweepArgs }
  },
  async 'due-work-retry-admission-within-budget'() {
    return { args: { userId } }
  },
  async 'scheduled-due-work-retry-admission-within-budget'() {
    return { args: { userId } }
  },
  async 'due-work-retry-today-check-admission'() {
    return { args: { userId } }
  },
  async 'scheduled-due-work-retry-today-check-admission'() {
    return { args: { userId } }
  },
  async 'due-work-process-today-work-batch'() {
    return { args: todayWorkBatchArgs }
  },
  async 'scheduled-due-work-process-today-work-batch'() {
    return { args: todayWorkBatchArgs }
  },
  async 'assistance-authorize-assistance'(t) {
    await entitledLearner(t)
    return { identity: learner, args: authorizeAssistanceArgs }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
