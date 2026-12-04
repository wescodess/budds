import { api, internal } from '../../../../convex/_generated/api'
import type { Backend } from '../../convex-test-adapter'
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
} satisfies Record<string, (t: Backend) => Promise<Input>>
