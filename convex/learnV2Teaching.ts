import { ConvexError, v, type Infer } from 'convex/values'
import { action, internalAction, type MutationCtx, type QueryCtx } from './_generated/server'
import { internal } from './_generated/api'
import { internalMutation, internalQuery, mutation, pilotInternalMutation, pilotInternalQuery, query } from './lib/pilotSpaceFunctions'
import {
  readScopedLearnV2Access,
  readSingleReadScopedAdaptiveAccess,
  type AdaptiveRootAccess,
  type LearnV2RootAccess,
} from './lib/learnV2TeachingRootAccess'
import { getLiveFolder } from './lib/folderAncestry'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { adaptiveDraftSummary, adaptiveIntent, adaptiveThreadSummary, blueprintSummary, mapSummary, planSummary, projectFields, voidSummary } from './lib/learnV2AssessmentDisclosure'
import { adaptiveOverrideOptionValidator } from '../shared/learn-adaptive-controls'
import { needFirstDraftArgsValidator, type NeedFirstDraftInput } from '../shared/learn-adaptive-draft'
import { createBlueprintDraftInTx, createLearningVoidInTx, forkBlueprintDraftInTx, transitionBlueprintRevisionInTx, transitionLearningVoidInTx, updateLearningVoidDraftInTx } from './learnV2Lifecycle'
import {
  journeyCalibrationStateValidator,
  journeyHubValidator,
  journeySessionCandidateValidator,
  journeyValidator,
} from './lib/learnV2JourneyValidators'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { upgradeLegacyCourseInTx } from './learnV2Upgrade'
import { createThreadDraftInTx, projectAdaptiveThreadDraft } from './learnAdaptiveDrafts'
import { attachReadySessionLegacyInTx } from './learnAdaptiveCanvas'
import {
  applyOverrideCommandResultValidator,
  blueprintCandidateV2Validator,
  blueprintDepthValidator,
  blueprintIntentOutcomeValidator,
  blueprintJobViewValidator,
  blueprintModeValidator,
  blueprintSessionMinutesValidator,
  blueprintSourcePolicyValidator,
  calendarProjectionSummaryValidator,
  calendarProposalSummaryValidator,
  clarificationResolutionValidator,
  commitTreatmentBlueprintCandidateResultValidator,
  diagnosticCanvasSummaryValidator,
  diagnosticContinueCommandResultValidator,
  diagnosticRenderAckResultValidator,
  diagnosticSubmitCommandResultValidator,
  GOOGLE_CALENDAR_EVENTS_URL,
  GOOGLE_CALENDAR_FREE_BUSY_URL,
  initialDecisionCommandResultValidator,
  initialDecisionSummaryValidator,
  learnDispatchSlotRouteSnapshotValidator,
  mapEditCandidateValidator,
  markTreatmentBlueprintDispatchResultValidator,
  planChangeReasonValidator,
  projectSessionOutcomeValidator,
  rejectCalendarProposalResultValidator,
  retrySessionContentResultValidator,
  schedulingInputValidator,
  schedulingReceiptValidator,
  sessionContentSummaryValidator,
  setIntentCommandResultValidator,
  startStudySessionResultValidator,
  treatmentProjectionInputValidator,
  treatmentProjectionReservationValidator,
  treatmentSessionContentInputValidator,
  treatmentSessionContentTransitionResultValidator,
  treatmentCanvasSummaryValidator,
  treatmentTodayResultValidator,
} from './lib/learnV2TeachingSlice4Validators'
import { APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochRegistry'
import {
  hasApprovedTreatmentAccount,
  learnTeachingContractValidator,
  parseStoredTeachingRef,
  resolveExistingTeaching,
} from './lib/learnV2TeachingExecution'
import {
  acceptMasterySubmissionArgsValidator,
  acceptMasterySubmissionOutcomeValidator,
  acceptResponseArgsValidator,
  acceptResponseOutcomeValidator,
  completeCalibrationOutcomeValidator,
  enrollMeasurementProspectOutcomeValidator,
  enrollMeasurementTargetValidator,
  getAssessmentArgsValidator,
  getAssessmentOutcomeValidator,
  getAssessmentStateOutcomeValidator,
  getResponseStateArgsValidator,
  getResponseStateOutcomeValidator,
  grantAssessmentDeliveryArgsValidator,
  grantAssessmentDeliveryOutcomeValidator,
  recordAssistanceUseOutcomeValidator,
  scoreMasterySubmissionArgsValidator,
  scoreMasterySubmissionOutcomeValidator,
  submitCalibrationAttemptOutcomeValidator,
  submitMasteryAttemptOutcomeValidator,
  terminalizeResponseArgsValidator,
  terminalizeResponseOutcomeValidator,
  treatmentBeginMasteryScoringResultValidator,
  treatmentCalibrationScoringInputValidator,
  treatmentCalibrationTransitionResultValidator,
  treatmentDueWorkRecoveryResultValidator,
  treatmentMasteryJobTransitionResultValidator,
  treatmentMasteryRecoveryResultValidator,
  treatmentMasteryScoringInputValidator,
  treatmentRecordMasteryAttemptResultValidator,
  treatmentSealedScoringInputValidator,
  treatmentSealedScoringStateValidator,
  treatmentSealedScoringTransitionResultValidator,
} from './lib/learnV2TeachingSlice5Validators'
import {
  admitTreatmentHelpArgsValidator,
  admitTreatmentHelpOutcomeValidator,
  authorizeAssistanceArgsValidator,
  authorizeAssistanceOutcomeValidator,
  authorizePostSealPracticeArgsValidator,
  authorizePostSealPracticeOutcomeValidator,
  getPostSealCitationSourceArgsValidator,
  getPostSealTeachingArgsValidator,
  postSealCitationOutcomeValidator,
  postSealTeachingOutcomeValidator,
  publishTreatmentPostSealTeachingResultValidator,
} from './lib/learnV2TeachingSlice6Validators'
import {
  deliverOpportunityAssistanceArgs,
  deliverOpportunityAssistanceResultValidator,
  getIndependentApplicationPromptArgs,
  getIndependentApplicationPromptResultValidator,
  openIndependentApplicationArgs,
  openIndependentApplicationResultValidator,
  terminalizeOpportunityAuthorityArgs,
  terminalizeOpportunityAuthorityResultValidator,
} from './lib/learnV2ApplicationRegistrationValidators'
import {
  deliverFormativeFeedbackArgs,
  deliverFormativeFeedbackResultValidator,
  getFormativeFeedbackArgs,
  getFormativeFeedbackResultValidator,
  getFormativeStageStateArgs,
  getFormativeStageStateResultValidator,
} from './lib/learnV2FormativeRegistrationValidators'

const unavailableResult = { status: 'unavailable' as const }
const unavailableValidator = v.object({ status: v.literal('unavailable') })
const lifecycleStatusValidator = v.union(voidSummary.fields.status, blueprintSummary.fields.status)
const learningVoidOutcomeValidator = v.object({
  _id: v.id('learningVoids'),
  status: lifecycleStatusValidator,
  revision: v.number(),
  activeBlueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
})
const upgradedVoidOutcomeValidator = v.object({
  _id: v.id('learningVoids'),
  status: v.literal('draft'),
  revision: v.number(),
})
const blueprintRevisionOutcomeValidator = v.object({
  _id: v.id('learnBlueprintRevisions'),
  status: lifecycleStatusValidator,
  revision: v.number(),
  recordRevision: v.number(),
})
const threadDraftResultValidator = v.union(
  v.object({
    kind: v.literal('created'),
    thread: adaptiveDraftSummary,
    status: v.literal('draft_created'),
    replayed: v.boolean(),
    receiptId: v.string(),
  }),
  v.object({
    kind: v.literal('conflict'),
    code: v.literal('duplicate_key'),
    retryable: v.literal(false),
  }),
  v.object({
    kind: v.literal('invalid'),
    code: v.union(v.literal('result_expired'), v.literal('unavailable')),
    retryable: v.literal(false),
  }),
)
const attachedCanvasResultValidator = v.object({
  kind: v.literal('attached'),
  threadId: v.id('learningThreads'),
  activityId: v.string(),
  replayed: v.boolean(),
  receiptId: v.optional(v.string()),
})

async function learnV2Root(ctx: QueryCtx | MutationCtx): Promise<LearnV2RootAccess | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return null
  const access = await readScopedLearnV2Access(ctx, identity.tokenIdentifier)
  if (!access.allowed) return null
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

async function adaptiveRoot(ctx: QueryCtx | MutationCtx): Promise<AdaptiveRootAccess | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return null
  const access = await readSingleReadScopedAdaptiveAccess(ctx, identity.tokenIdentifier)
  if (!access.allowed) return null
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

export const createLearningVoid = mutation({
  args: {
    contract: learnTeachingContractValidator,
    folderId: v.id('folders'),
    title: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: learningVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const learningVoid = await createLearningVoidInTx(ctx, rest, access, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const upgradeLegacyCourse = mutation({
  args: {
    contract: learnTeachingContractValidator,
    legacyCourseId: v.id('courses'),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: upgradedVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const learningVoid = await upgradeLegacyCourseInTx(ctx, rest, access, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const createBlueprintDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const blueprintRevision = await createBlueprintDraftInTx(ctx, rest, access, { kind: 'versioned', contract })
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : unavailableResult
  },
})

export const forkBlueprintDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const blueprintRevision = await forkBlueprintDraftInTx(ctx, rest, access, { kind: 'versioned', contract })
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : unavailableResult
  },
})

export const createThreadDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...needFirstDraftArgsValidator,
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, result: threadDraftResultValidator }),
  ),
  handler: async (ctx, { contract, sourceScope, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const result = await createThreadDraftInTx(
      ctx,
      { ...rest, sourceScope: sourceScope as NeedFirstDraftInput['sourceScope'] },
      access,
      { kind: 'versioned', contract },
    )
    return result ? { status: 'ok' as const, contract, result } : unavailableResult
  },
})

export const attachReadySession = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, attachment: attachedCanvasResultValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const attachment = await attachReadySessionLegacyInTx(ctx, rest, access, { kind: 'versioned', contract })
    return attachment?.kind === 'attached' ? { status: 'ok' as const, contract, attachment } : unavailableResult
  },
})

export const getLearningVoid = query({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, learningVoid: voidSummary }),
  ),
  handler: async (ctx, { contract, learningVoidId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const row = await ctx.db.get(learningVoidId)
    if (!row || row.userId !== access.userId) return unavailableResult
    const decision = resolveExistingTeaching({
      rawRefs: [row.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(row),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    const folder = await getLiveFolder(ctx, access.userId, row.folderId)
    if (!folder || hasStoredPilotScope(folder)) return unavailableResult
    return { status: 'available' as const, contract, learningVoid: projectFields(voidSummary.fields, row) }
  },
})

export const getBlueprintRevision = query({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, blueprintRevision: blueprintSummary }),
  ),
  handler: async (ctx, { contract, blueprintRevisionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const row = await ctx.db.get(blueprintRevisionId)
    if (!row || row.userId !== access.userId || parseStoredTeachingRef(row.teachingExecutionRef).kind !== 'present') {
      return unavailableResult
    }
    const learningVoid = await ctx.db.get(row.learningVoidId)
    if (!learningVoid || learningVoid.userId !== access.userId) return unavailableResult
    const decision = resolveExistingTeaching({
      rawRefs: [row.teachingExecutionRef, learningVoid.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(learningVoid),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    const folder = await getLiveFolder(ctx, access.userId, learningVoid.folderId)
    if (!folder || hasStoredPilotScope(folder)) return unavailableResult
    return { status: 'available' as const, contract, blueprintRevision: projectFields(blueprintSummary.fields, row) }
  },
})

export const getThreadDraft = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, thread: adaptiveDraftSummary }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access) return unavailableResult
    const thread = await ctx.db.get(threadId)
    if (!thread || thread.userId !== access.userId || thread.deletionStartedAt !== undefined) return unavailableResult
    const decision = resolveExistingTeaching({
      surface: 'canvas',
      rawRefs: [thread.teachingExecutionRef],
      registration: { kind: 'versioned', contract },
      pilotAllows: !hasStoredPilotScope(thread),
    })
    if (decision.kind !== 'treatment') return unavailableResult
    return { status: 'available' as const, contract, thread: projectAdaptiveThreadDraft(thread) }
  },
})

export const configureBlueprintIntent = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedBlueprintRecordRevision: v.number(),
    desiredOutcome: v.string(),
    mode: blueprintModeValidator,
    desiredDepth: blueprintDepthValidator,
    sourcePolicy: blueprintSourcePolicyValidator,
    targetLocalDate: v.union(v.string(), v.null()),
    sessionMinutes: blueprintSessionMinutesValidator,
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, outcome: blueprintIntentOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const { configureBlueprintIntentInTx } = await import('./learnV2Blueprints')
    const outcome = await configureBlueprintIntentInTx(ctx, rest, access.userId, { kind: 'versioned', contract })
    return outcome ? { status: 'ok' as const, contract, outcome } : { status: 'unavailable' as const }
  },
})

export const startBlueprintGeneration = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, job: blueprintJobViewValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const { startBlueprintGenerationInTx } = await import('./learnV2Blueprints')
    const job = await startBlueprintGenerationInTx(ctx, rest, access, { kind: 'versioned', contract })
    return job ? { status: 'ok' as const, contract, job } : { status: 'unavailable' as const }
  },
})

export const markTreatmentBlueprintProviderDispatchStarted = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    expectedRevision: v.number(),
    supportingSourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    providerModel: v.optional(v.string()),
    assessmentContractVersion: v.literal('learn-v2.assessment.v2'),
  },
  returns: markTreatmentBlueprintDispatchResultValidator,
  handler: async (ctx, { assessmentContractVersion, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const { markBlueprintProviderDispatchStartedInTx } = await import('./learnV2Blueprints')
    return await markBlueprintProviderDispatchStartedInTx(ctx, {
      ...rest,
      expectedAssessmentContractVersion: assessmentContractVersion,
    })
  },
})

export const commitTreatmentBlueprintCandidate = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    expectedJobRevision: v.number(),
    providerResponseId: v.optional(v.string()),
    providerResponseModel: v.optional(v.string()),
    candidate: blueprintCandidateV2Validator,
  },
  returns: commitTreatmentBlueprintCandidateResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const { commitBlueprintCandidateInTx } = await import('./learnV2Blueprints')
    return await commitBlueprintCandidateInTx(ctx, args, { allowV2AssessmentContract: true })
  },
})

export const getBlueprintGenerationJob = query({
  args: {
    contract: learnTeachingContractValidator,
    jobId: v.id('learnJobs'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, job: blueprintJobViewValidator }),
  ),
  handler: async (ctx, { contract, jobId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const { getBlueprintGenerationJobInTx } = await import('./learnV2Blueprints')
    const job = await getBlueprintGenerationJobInTx(ctx, jobId, access.userId, { kind: 'versioned', contract })
    return job ? { status: 'available' as const, contract, job } : { status: 'unavailable' as const }
  },
})

export const getBlueprintMap = query({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, map: mapSummary }),
  ),
  handler: async (ctx, { contract, blueprintRevisionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const { getBlueprintMapInTx } = await import('./learnV2Blueprints')
    const map = await getBlueprintMapInTx(ctx, blueprintRevisionId, access.userId, { kind: 'versioned', contract })
    return map ? { status: 'available' as const, contract, map } : { status: 'unavailable' as const }
  },
})

export const replaceDraftMap = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
    candidate: mapEditCandidateValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ replaceDraftMapInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2MapCalibration'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const blueprintRevision = await replaceDraftMapInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : { status: 'unavailable' as const }
  },
})

export const acceptBlueprintMap = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ acceptBlueprintMapInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2MapCalibration'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const blueprintRevision = await acceptBlueprintMapInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : { status: 'unavailable' as const }
  },
})

export const createPlanPreview = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    idempotencyKey: v.string(),
    schedulingInput: schedulingInputValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ createPlanPreviewInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await createPlanPreviewInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const editPlanPreview = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studyPlanRevisionId: v.id('studyPlanRevisions'),
    expectedPlanRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    changeReason: planChangeReasonValidator,
    idempotencyKey: v.string(),
    schedulingInput: schedulingInputValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ editPlanPreviewInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await editPlanPreviewInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const acceptPlanPreview = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studyPlanRevisionId: v.id('studyPlanRevisions'),
    expectedVoidRevision: v.number(),
    expectedPlanRecordRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ acceptPlanPreviewInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await acceptPlanPreviewInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const markStudySessionMissed = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ markStudySessionMissedInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await markStudySessionMissedInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const markExpiredSessionsMissed = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ markExpiredSessionsMissedInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await markExpiredSessionsMissedInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const reflowFutureIncomplete = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studyPlanRevisionId: v.id('studyPlanRevisions'),
    expectedPlanRecordRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, receipt: schedulingReceiptValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ reflowFutureIncompleteInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const receipt = await reflowFutureIncompleteInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return receipt ? { status: 'ok' as const, contract, receipt } : { status: 'unavailable' as const }
  },
})

export const getPlanPreview = query({
  args: {
    contract: learnTeachingContractValidator,
    studyPlanRevisionId: v.id('studyPlanRevisions'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, plan: planSummary }),
  ),
  handler: async (ctx, { contract, studyPlanRevisionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ getPlanPreviewInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Plans'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const plan = await getPlanPreviewInTx(ctx, studyPlanRevisionId, access.userId, createVersionedTeachingTxGuard(contract))
    return plan ? { status: 'available' as const, contract, plan } : { status: 'unavailable' as const }
  },
})

export const retrySessionContentGeneration = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, result: retrySessionContentResultValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ retrySessionContentGenerationInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await retrySessionContentGenerationInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return result ? { status: 'ok' as const, contract, result } : { status: 'unavailable' as const }
  },
})

export const getToday = query({
  args: {
    contract: learnTeachingContractValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, today: treatmentTodayResultValidator }),
  ),
  handler: async (ctx, { contract }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return { status: 'unavailable' as const }
    const [{ getTreatmentTodayInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2PhaseEDelayedCheck'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const today = await getTreatmentTodayInTx(ctx, access.userId, createVersionedTeachingTxGuard(contract))
    return { status: 'available' as const, contract, today }
  },
})

export const startStudySession = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    expectedContentRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, result: startStudySessionResultValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ startStudySessionInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await startStudySessionInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return result ? { status: 'ok' as const, contract, result } : { status: 'unavailable' as const }
  },
})

export const getSessionContent = query({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, content: sessionContentSummaryValidator }),
    v.object({
      status: v.literal('blocked'),
      contract: learnTeachingContractValidator,
      reason: v.string(),
      sessionId: v.id('studySessions'),
      sessionRevision: v.number(),
      canRetryGeneration: v.boolean(),
    }),
  ),
  handler: async (ctx, { contract, studySessionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const [{ getSessionContentInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await getSessionContentInTx(ctx, studySessionId, access.userId, createVersionedTeachingTxGuard(contract))
    if (!result) return { status: 'unavailable' as const }
    if ('kind' in result && result.kind === 'blocked') {
      return {
        status: 'blocked' as const,
        contract,
        reason: result.reason,
        sessionId: result.sessionId,
        sessionRevision: result.sessionRevision,
        canRetryGeneration: result.canRetryGeneration,
      }
    }
    return { status: 'available' as const, contract, content: result }
  },
})

export const listCalendarProjections = query({
  args: {
    contract: learnTeachingContractValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      projections: v.array(calendarProjectionSummaryValidator),
    }),
  ),
  handler: async (ctx, { contract }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return { status: 'unavailable' as const }
    const { listTreatmentCalendarProjectionsInTx } = await import('./lib/learnV2TeachingCalendar')
    const projections = await listTreatmentCalendarProjectionsInTx(ctx, access.userId, { kind: 'versioned', contract })
    return { status: 'available' as const, contract, projections }
  },
})

export const listCalendarProposals = query({
  args: {
    contract: learnTeachingContractValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      proposals: v.array(calendarProposalSummaryValidator),
    }),
  ),
  handler: async (ctx, { contract }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return { status: 'unavailable' as const }
    const { listTreatmentCalendarProposalsInTx } = await import('./lib/learnV2TeachingCalendar')
    const proposals = await listTreatmentCalendarProposalsInTx(ctx, access.userId, { kind: 'versioned', contract })
    return { status: 'available' as const, contract, proposals }
  },
})

export const rejectCalendarProposal = mutation({
  args: {
    contract: learnTeachingContractValidator,
    proposalId: v.id('calendarReconciliationProposals'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: rejectCalendarProposalResultValidator,
    }),
  ),
  handler: async (ctx, { contract, proposalId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const access = await learnV2Root(ctx)
    if (!access) return { status: 'unavailable' as const }
    const { rejectTreatmentCalendarProposalInTx } = await import('./lib/learnV2TeachingCalendar')
    const result = await rejectTreatmentCalendarProposalInTx(ctx, proposalId, access.userId, { kind: 'versioned', contract })
    return result ? { status: 'ok' as const, contract, result } : { status: 'unavailable' as const }
  },
})

export const getTreatmentProjectionInput = internalQuery({
  args: {
    contract: learnTeachingContractValidator,
    userId: v.string(),
    studySessionId: v.id('studySessions'),
  },
  returns: treatmentProjectionInputValidator,
  handler: async (ctx, { contract, userId, studySessionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'teaching_unavailable' as const }
    const { getTreatmentProjectionInputInTx } = await import('./lib/learnV2TeachingCalendar')
    return await getTreatmentProjectionInputInTx(ctx, { userId, studySessionId }, { kind: 'versioned', contract })
  },
})

export const reserveTreatmentProjection = internalMutation({
  args: {
    contract: learnTeachingContractValidator,
    userId: v.string(),
    studySessionId: v.id('studySessions'),
    externalEventId: v.string(),
  },
  returns: treatmentProjectionReservationValidator,
  handler: async (ctx, { contract, userId, studySessionId, externalEventId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'teaching_unavailable' as const }
    const { reserveTreatmentProjectionInTx } = await import('./lib/learnV2TeachingCalendar')
    return await reserveTreatmentProjectionInTx(ctx, { userId, studySessionId, externalEventId }, { kind: 'versioned', contract })
  },
})

export const transitionTreatmentProjection = internalMutation({
  args: {
    projectionId: v.id('calendarProjections'),
    userId: v.string(),
    action: v.union(
      v.literal('claim'),
      v.literal('commit'),
      v.literal('fail'),
      v.literal('ambiguous'),
      v.literal('conflict'),
    ),
    leaseToken: v.optional(v.string()),
    providerEtag: v.optional(v.string()),
    providerVersion: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false
    const { transitionTreatmentProjectionInTx } = await import('./lib/learnV2TeachingCalendar')
    return await transitionTreatmentProjectionInTx(ctx, args)
  },
})

export const recordTreatmentExternalChange = internalMutation({
  args: {
    calendarConnectionId: v.id('calendarConnections'),
    externalEventId: v.string(),
    kind: v.union(v.literal('moved'), v.literal('deleted'), v.literal('conflict')),
    providerUpdatedAt: v.optional(v.number()),
    proposedStartAt: v.optional(v.number()),
    proposedEndAt: v.optional(v.number()),
  },
  returns: v.union(v.id('calendarReconciliationProposals'), v.null()),
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return null
    const { recordTreatmentExternalChangeInTx } = await import('./lib/learnV2TeachingCalendar')
    return await recordTreatmentExternalChangeInTx(ctx, args)
  },
})

export const expireTreatmentProposal = internalMutation({
  args: {
    userId: v.string(),
    proposalId: v.id('calendarReconciliationProposals'),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return false
    const { expireTreatmentProposalInTx } = await import('./lib/learnV2TeachingCalendar')
    return await expireTreatmentProposalInTx(ctx, args.userId, args.proposalId)
  },
})

export const projectSession = action({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
  },
  returns: projectSessionOutcomeValidator,
  handler: async (ctx, { contract, studySessionId }): Promise<Infer<typeof projectSessionOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const userId = identity.tokenIdentifier
    const input: Infer<typeof treatmentProjectionInputValidator> = await ctx.runQuery(
      internal.learnV2Teaching.getTreatmentProjectionInput,
      { contract, userId, studySessionId },
    )
    if (input.kind === 'teaching_unavailable') return { status: 'unavailable' as const }
    if (input.kind === 'unavailable') {
      return { status: 'ok', contract, projection: { kind: input.kind, reasonCode: input.reasonCode, studySessionId } }
    }
    if (input.existing?.status === 'projected') {
      return { status: 'ok', contract, projection: { kind: 'already_projected', studySessionId } }
    }
    if (input.existing?.status === 'reconciliation_needed') {
      return { status: 'ok', contract, projection: { kind: 'conflict', studySessionId } }
    }
    if ((input.existing?.status === 'reserving'
      && (input.existing.updatedAt ?? input.existing._creationTime) > Date.now() - 30_000)
      || (input.existing?.status === 'creating'
        && ((input.existing.providerCreateLeaseExpiresAt ?? 0) > Date.now()
          || (input.existing.providerCreateSettleAfter ?? 0) > Date.now()))) {
      return { status: 'ok', contract, projection: { kind: 'busy', studySessionId } }
    }
    const { getCalendarAccessToken } = await import('./lib/calendarTokenRuntime')
    let accessToken: string
    try {
      accessToken = await getCalendarAccessToken(ctx, userId, input.connection)
    }
    catch (error) {
      await ctx.runMutation(internal.learnV2CalendarReconciliation.markAttention, {
        calendarConnectionId: input.connection._id,
        reason: 'token_expired',
      })
      throw error
    }
    const start = input.session.scheduledStartAt
    const end = input.session.scheduledEndAt ?? start + 30 * 60_000
    const busy = await fetch(GOOGLE_CALENDAR_FREE_BUSY_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeMin: new Date(start).toISOString(),
        timeMax: new Date(end).toISOString(),
        items: [{ id: 'primary' }],
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!busy.ok) {
      if (busy.status === 401 || busy.status === 403) {
        await ctx.runMutation(internal.learnV2CalendarReconciliation.markAttention, {
          calendarConnectionId: input.connection._id,
          reason: busy.status === 401 ? 'token_expired' : 'scope_lost',
        })
      }
      throw new Error(`Google Calendar FreeBusy failed with status ${busy.status}`)
    }
    const busyBody = await busy.json() as { calendars?: { primary?: { busy?: unknown[], errors?: unknown[] } } }
    if ((busyBody.calendars?.primary?.errors?.length ?? 0) > 0) {
      throw new Error('Google Calendar FreeBusy returned a calendar error')
    }
    if ((busyBody.calendars?.primary?.busy?.length ?? 0) > 0) {
      return { status: 'ok', contract, projection: { kind: 'busy', studySessionId } }
    }
    const { deterministicGoogleProjectionId } = await import('./learnV2Calendar')
    const externalEventId = await deterministicGoogleProjectionId(
      `${input.connection._id}:${input.session._id}:${input.plan.revision}:${input.session.revision}`,
    )
    const reservation: Infer<typeof treatmentProjectionReservationValidator> = await ctx.runMutation(
      internal.learnV2Teaching.reserveTreatmentProjection,
      { contract, userId, studySessionId, externalEventId },
    )
    if (reservation.kind === 'teaching_unavailable') return { status: 'unavailable' as const }
    if (reservation.kind === 'unavailable') {
      return { status: 'ok', contract, projection: { kind: reservation.kind, reasonCode: reservation.reasonCode, studySessionId } }
    }
    if (reservation.kind !== 'reserved') {
      return { status: 'ok', contract, projection: { kind: reservation.kind, studySessionId } }
    }
    const projection = reservation.projection
    const createLeaseToken = crypto.randomUUID()
    if (!await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
      projectionId: projection._id,
      userId,
      action: 'claim',
      leaseToken: createLeaseToken,
    })) {
      return { status: 'ok', contract, projection: { kind: 'busy', studySessionId } }
    }
    const siteUrl = process.env.SITE_URL || process.env.NUXT_PUBLIC_SITE_URL || ''
    let response: Response
    try {
      response = await fetch(GOOGLE_CALENDAR_EVENTS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: projection.externalEventId,
          summary: 'Budds study session',
          description: siteUrl ? `${siteUrl}/app/learn/today` : 'Budds study session',
          start: { dateTime: new Date(start).toISOString(), timeZone: input.connection.timezone },
          end: { dateTime: new Date(end).toISOString(), timeZone: input.connection.timezone },
          reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 5 }] },
          extendedProperties: { private: { buddsProjection: projection.privateMetadata } },
        }),
        signal: AbortSignal.timeout(30_000),
      })
    }
    catch (error) {
      await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
        projectionId: projection._id,
        userId,
        action: 'ambiguous',
        leaseToken: createLeaseToken,
      })
      throw error
    }
    if (response.status === 409) {
      await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
        projectionId: projection._id,
        userId,
        action: 'conflict',
      })
      return { status: 'ok', contract, projection: { kind: 'conflict', studySessionId } }
    }
    if (!response.ok) {
      await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
        projectionId: projection._id,
        userId,
        action: 'fail',
        leaseToken: createLeaseToken,
      })
      if (response.status === 401 || response.status === 403) {
        await ctx.runMutation(internal.learnV2CalendarReconciliation.markAttention, {
          calendarConnectionId: input.connection._id,
          reason: response.status === 401 ? 'token_expired' : 'scope_lost',
        })
      }
      throw new Error(`Google Calendar create failed with status ${response.status}`)
    }
    const created = await response.json() as { etag?: string, updated?: string }
    const committed = await ctx.runMutation(internal.learnV2Teaching.transitionTreatmentProjection, {
      projectionId: projection._id,
      userId,
      action: 'commit',
      leaseToken: createLeaseToken,
      providerEtag: created.etag,
      providerVersion: created.updated,
    })
    if (!committed) {
      await fetch(`${GOOGLE_CALENDAR_EVENTS_URL}/${encodeURIComponent(projection.externalEventId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      }).catch(() => undefined)
      throw new Error('Google Calendar projection could not be committed')
    }
    return {
      status: 'ok',
      contract,
      projection: { kind: 'projected', studySessionId, scheduledStartAt: start, scheduledEndAt: end },
    }
  },
})

export const getTreatmentSessionContentInput = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    expectedRevision: v.number(),
  },
  returns: treatmentSessionContentInputValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return null
    const [{ getSessionContentGenerationInputInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const input = await getSessionContentGenerationInputInTx(ctx, args, createInternalTeachingContinuationGuard())
    if ('kind' in input && input.kind === 'validated_item') return { kind: 'validated_item' as const }
    return {
      kind: 'provider' as const,
      providerEnabled: input.providerEnabled,
      model: input.model,
      ...('modelRoutingVersion' in input && input.modelRoutingVersion ? { modelRoutingVersion: input.modelRoutingVersion } : {}),
      ...('phaseD' in input && input.phaseD
        ? { phaseDJson: JSON.stringify(input.phaseD) }
        : 'phaseEDelayed' in input && input.phaseEDelayed
          ? { phaseDJson: JSON.stringify(input.phaseEDelayed) }
          : {}),
      objective: {
        title: input.objective.title,
        capability: input.objective.capability,
        assessmentRubric: input.objective.assessmentRubric,
      },
      sources: input.sources,
    }
  },
})

export const transitionTreatmentSessionContentJob = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    action: v.union(
      v.literal('lease'),
      v.literal('begin'),
      v.literal('mark_dispatch'),
      v.literal('record_response'),
      v.literal('mark_held_out_dispatch'),
      v.literal('record_held_out_response'),
      v.literal('mark_verifier_dispatch'),
      v.literal('commit'),
      v.literal('terminalize'),
    ),
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    expectedRevision: v.number(),
    fallback: v.optional(v.boolean()),
    leaseToken: v.optional(v.string()),
    providerModel: v.optional(v.string()),
    providerRequestDigest: v.optional(v.string()),
    heldOutApplicationRequestDigest: v.optional(v.string()),
    reconciliationRequestDigest: v.optional(v.string()),
    briefPayloadDigest: v.optional(v.string()),
    providerRequestBytes: v.optional(v.number()),
    providerMaxRequestBytes: v.optional(v.number()),
    providerMaxResponseBytes: v.optional(v.number()),
    providerTimeoutMs: v.optional(v.number()),
    providerPayloadPolicyVersion: v.optional(v.string()),
    dispatchRouteSnapshotR2: v.optional(learnDispatchSlotRouteSnapshotValidator),
    dispatchRouteSnapshotR4: v.optional(learnDispatchSlotRouteSnapshotValidator),
    dispatchProtocolVersion: v.optional(v.literal(2)),
    verifierModel: v.optional(v.string()),
    verifierRouted: v.optional(v.boolean()),
    verifierObservedModel: v.optional(v.string()),
    providerResponseId: v.optional(v.string()),
    providerResponseModel: v.optional(v.string()),
    candidateDigest: v.optional(v.string()),
    verifierRequestDigest: v.optional(v.string()),
    verifierResponseEnvelopeJson: v.optional(v.string()),
    transientFolderEvidenceJson: v.optional(v.string()),
    candidateJson: v.optional(v.string()),
    verifierDecisionsJson: v.optional(v.string()),
    reconciliationState: v.optional(v.union(v.literal('not_required'), v.literal('required'))),
    reason: v.optional(v.string()),
    sessionStatus: v.optional(v.union(v.literal('blocked'), v.literal('generation_failed'))),
  },
  returns: treatmentSessionContentTransitionResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [sc, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const guard = createInternalTeachingContinuationGuard()
    if (args.action === 'lease') {
      return await sc.leaseSessionContentGenerationInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        expectedRevision: args.expectedRevision,
        ...(args.fallback !== undefined ? { fallback: args.fallback } : {}),
      }, guard)
    }
    if (!args.leaseToken) return { kind: 'unavailable' as const }
    if (args.action === 'begin') {
      const res = await sc.beginSessionContentGenerationInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
      }, guard)
      return res.status === 'running'
        ? { kind: 'running' as const, revision: res.revision }
        : { kind: 'blocked' as const, revision: res.revision }
    }
    if (args.action === 'mark_dispatch') {
      const res = await sc.markSessionContentDispatchStartedInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
        ...(args.briefPayloadDigest !== undefined ? { briefPayloadDigest: args.briefPayloadDigest } : {}),
        ...(args.providerRequestBytes !== undefined ? { providerRequestBytes: args.providerRequestBytes } : {}),
        ...(args.providerMaxRequestBytes !== undefined ? { providerMaxRequestBytes: args.providerMaxRequestBytes } : {}),
        ...(args.providerMaxResponseBytes !== undefined ? { providerMaxResponseBytes: args.providerMaxResponseBytes } : {}),
        ...(args.providerTimeoutMs !== undefined ? { providerTimeoutMs: args.providerTimeoutMs } : {}),
        ...(args.providerPayloadPolicyVersion !== undefined ? { providerPayloadPolicyVersion: args.providerPayloadPolicyVersion } : {}),
        ...(args.providerModel !== undefined ? { providerModel: args.providerModel } : {}),
        ...(args.dispatchRouteSnapshotR2 !== undefined ? { dispatchRouteSnapshotR2: args.dispatchRouteSnapshotR2 } : {}),
        ...(args.dispatchProtocolVersion !== undefined ? { dispatchProtocolVersion: args.dispatchProtocolVersion } : {}),
      }, guard)
      if (res.status === 'stale') return { kind: 'stale' as const, reason: res.reason }
      if (res.status === 'blocked') return { kind: 'blocked' as const, reason: res.reason }
      if (res.status === 'route_changed') {
        return {
          kind: 'route_changed' as const,
          r2RouteSnapshot: res.r2RouteSnapshot,
          ...(res.executionInputDigest !== undefined ? { executionInputDigest: res.executionInputDigest } : {}),
        }
      }
      return { kind: 'ok' as const }
    }
    if (args.action === 'mark_held_out_dispatch') {
      const res = await sc.markSessionContentHeldOutDispatchStartedInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        providerRequestDigest: args.providerRequestDigest ?? '',
        heldOutApplicationRequestDigest: args.heldOutApplicationRequestDigest ?? '',
        ...(args.dispatchRouteSnapshotR2 !== undefined ? { dispatchRouteSnapshotR2: args.dispatchRouteSnapshotR2 } : {}),
        ...(args.transientFolderEvidenceJson !== undefined ? { transientFolderEvidenceJson: args.transientFolderEvidenceJson } : {}),
      }, guard)
      if (res.status === 'stale') return { kind: 'stale' as const, reason: res.reason }
      if (res.status === 'blocked') return { kind: 'blocked' as const, reason: res.reason }
      return { kind: 'ok' as const }
    }
    if (args.action === 'record_held_out_response') {
      await sc.recordSessionContentHeldOutResponseInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        providerResponseId: args.providerResponseId ?? '',
        providerResponseModel: args.providerResponseModel ?? '',
        ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
        ...(args.heldOutApplicationRequestDigest !== undefined
          ? { heldOutApplicationRequestDigest: args.heldOutApplicationRequestDigest }
          : {}),
      }, guard)
      return { kind: 'ok' as const }
    }
    if (args.action === 'mark_verifier_dispatch') {
      const res = await sc.markSessionContentVerifierDispatchStartedInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
        ...(args.heldOutApplicationRequestDigest !== undefined
          ? { heldOutApplicationRequestDigest: args.heldOutApplicationRequestDigest }
          : {}),
        ...(args.candidateDigest !== undefined ? { candidateDigest: args.candidateDigest } : {}),
        ...(args.verifierRequestDigest !== undefined ? { verifierRequestDigest: args.verifierRequestDigest } : {}),
        ...(args.verifierModel !== undefined ? { verifierModel: args.verifierModel } : {}),
        ...(args.verifierRouted !== undefined ? { verifierRouted: args.verifierRouted } : {}),
        ...(args.dispatchRouteSnapshotR4 !== undefined ? { dispatchRouteSnapshotR4: args.dispatchRouteSnapshotR4 } : {}),
        ...(args.dispatchProtocolVersion !== undefined ? { dispatchProtocolVersion: args.dispatchProtocolVersion } : {}),
      }, guard)
      if (res.status === 'stale') return { kind: 'stale' as const, reason: res.reason }
      if (res.status === 'blocked') return { kind: 'blocked' as const, reason: res.reason }
      if (res.status === 'route_changed') {
        return { kind: 'route_changed' as const, r4RouteSnapshot: res.r4RouteSnapshot }
      }
      return { kind: 'ok' as const }
    }
    if (args.action === 'record_response') {
      await sc.recordSessionContentProviderResponseInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        providerResponseId: args.providerResponseId ?? '',
        providerResponseModel: args.providerResponseModel ?? '',
        ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
      }, guard)
      return { kind: 'ok' as const }
    }
    if (args.action === 'commit') {
      const res = await sc.commitTreatmentSessionContentCandidateInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
        candidateJson: args.candidateJson ?? '',
        verifierDecisionsJson: args.verifierDecisionsJson ?? '',
        ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
        ...(args.heldOutApplicationRequestDigest !== undefined
          ? { heldOutApplicationRequestDigest: args.heldOutApplicationRequestDigest }
          : {}),
        ...(args.candidateDigest !== undefined ? { candidateDigest: args.candidateDigest } : {}),
        ...(args.verifierRequestDigest !== undefined ? { verifierRequestDigest: args.verifierRequestDigest } : {}),
        ...(args.verifierResponseEnvelopeJson !== undefined ? { verifierResponseEnvelopeJson: args.verifierResponseEnvelopeJson } : {}),
        ...(args.transientFolderEvidenceJson !== undefined ? { transientFolderEvidenceJson: args.transientFolderEvidenceJson } : {}),
        ...(args.verifierObservedModel !== undefined ? { verifierObservedModel: args.verifierObservedModel } : {}),
      }, guard)
      if (res.status === 'ready') return { kind: 'ready' as const, sessionContentId: res.sessionContentId }
      if (res.status === 'blocked') return { kind: 'blocked' as const }
      return { kind: 'generation_failed' as const }
    }
    await sc.terminalizeSessionContentGenerationInTx(ctx, {
      tokenIdentifier: args.tokenIdentifier,
      jobId: args.jobId,
      leaseToken: args.leaseToken,
      expectedRevision: args.expectedRevision,
      reason: args.reason ?? 'provider_unavailable',
      sessionStatus: args.sessionStatus ?? 'generation_failed',
      ...(args.reconciliationState !== undefined ? { reconciliationState: args.reconciliationState } : {}),
      ...(args.providerRequestDigest !== undefined ? { providerRequestDigest: args.providerRequestDigest } : {}),
      ...(args.heldOutApplicationRequestDigest !== undefined
        ? { heldOutApplicationRequestDigest: args.heldOutApplicationRequestDigest }
        : {}),
      ...(args.reconciliationRequestDigest !== undefined
        ? { reconciliationRequestDigest: args.reconciliationRequestDigest }
        : {}),
      ...(args.verifierRequestDigest !== undefined ? { verifierRequestDigest: args.verifierRequestDigest } : {}),
      ...(args.candidateDigest !== undefined ? { candidateDigest: args.candidateDigest } : {}),
      ...(args.verifierModel !== undefined ? { verifierModel: args.verifierModel } : {}),
    }, guard)
    return { kind: 'ok' as const }
  },
})

export const recoverTreatmentSessionContentJob = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    userId: v.string(),
    jobId: v.id('learnJobs'),
  },
  returns: v.object({
    status: v.union(v.literal('recovered'), v.literal('blocked'), v.literal('skipped')),
  }),
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'skipped' as const }
    const [{ recoverTreatmentSessionContentJobInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    return await recoverTreatmentSessionContentJobInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const executeTreatmentSessionContentGeneration = internalAction({
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    expectedRevision: v.number(),
    fallback: v.optional(v.boolean()),
  },
  returns: v.object({ status: v.string() }),
  handler: async (ctx, args): Promise<{ status: string }> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' }
    const { runTreatmentSessionContentGeneration } = await import('./lib/learnV2TeachingSessionContentAction')
    return await runTreatmentSessionContentGeneration(ctx, args)
  },
})

export const recordAssistanceUseTeachingSubtransaction = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    kind: v.union(v.literal('substantive_hint'), v.literal('answer_reveal')),
  },
  returns: recordAssistanceUseOutcomeValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const [{ runTreatmentRecordAssistanceUseSubtransaction }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await runTreatmentRecordAssistanceUseSubtransaction(ctx, args, createVersionedTeachingTxGuard(args.contract))
  },
})

export const recordAssistanceUse = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    kind: v.union(v.literal('substantive_hint'), v.literal('answer_reveal')),
  },
  returns: recordAssistanceUseOutcomeValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ runTreatmentRecordAssistanceUsePublic }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await runTreatmentRecordAssistanceUsePublic(ctx, identity.tokenIdentifier, args, createVersionedTeachingTxGuard(args.contract))
  },
})

export const submitMasteryAttempt = action({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    expectedContentRevision: v.number(),
    expectedPlanRecordRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    response: v.string(),
    confidence: v.number(),
    idempotencyKey: v.string(),
  },
  returns: submitMasteryAttemptOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof submitMasteryAttemptOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const { runTreatmentMasteryAttempt } = await import('./lib/learnV2TeachingSlice5Actions')
    return await runTreatmentMasteryAttempt(ctx, contract, identity.tokenIdentifier, rest)
  },
})

export const beginTreatmentMasteryScoring = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    contract: learnTeachingContractValidator,
    tokenIdentifier: v.string(),
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    expectedContentRevision: v.number(),
    expectedPlanRecordRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    response: v.string(),
    confidence: v.number(),
    idempotencyKey: v.string(),
  },
  returns: treatmentBeginMasteryScoringResultValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ beginTreatmentMasteryScoringInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await beginTreatmentMasteryScoringInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
  },
})

export const getTreatmentMasteryScoringInput = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    expectedContentRevision: v.number(),
    expectedPlanRecordRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    response: v.string(),
    confidence: v.number(),
    idempotencyKey: v.string(),
  },
  returns: treatmentMasteryScoringInputValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ getTreatmentMasteryScoringInputInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await getTreatmentMasteryScoringInputInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const transitionTreatmentMasteryScoringJob = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    action: v.union(
      v.literal('authorize'),
      v.literal('record_payload'),
      v.literal('mark_dispatched'),
      v.literal('fail'),
    ),
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    stage: v.optional(v.union(v.literal('evidence_retrieval'), v.literal('provider_dispatch'))),
    requestDigest: v.optional(v.string()),
    requestBytes: v.optional(v.number()),
    outcome: v.optional(v.union(
      v.literal('not_dispatched'),
      v.literal('definitive_failure'),
      v.literal('ambiguous'),
      v.literal('tie_break_required'),
      v.literal('invalid_verdict'),
    )),
    providerResponseId: v.optional(v.string()),
    guardResponseId: v.optional(v.string()),
    tieBreakerResponseId: v.optional(v.string()),
  },
  returns: treatmentMasteryJobTransitionResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ transitionTreatmentMasteryScoringJobInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await transitionTreatmentMasteryScoringJobInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const recordTreatmentMasteryAttempt = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    tokenIdentifier: v.string(),
    studySessionId: v.id('studySessions'),
    expectedSessionRevision: v.number(),
    expectedContentRevision: v.number(),
    expectedPlanRecordRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    response: v.string(),
    confidence: v.number(),
    idempotencyKey: v.string(),
    scorerVerdict: v.object({
      scorerVersion: v.string(),
      scorerEpoch: v.optional(v.string()),
      allEssentialCriteriaMet: v.optional(v.boolean()),
      passed: v.optional(v.boolean()),
      criterionResults: v.array(v.object({ key: v.string(), awarded: v.boolean() })),
      misconceptionTags: v.array(v.string()),
      verifierVersions: v.array(v.string()),
    }),
    scoringJobId: v.id('learnJobs'),
    scoringLeaseToken: v.string(),
    providerResponseId: v.optional(v.string()),
    guardResponseId: v.optional(v.string()),
    tieBreakerModel: v.optional(v.string()),
    tieBreakerResponseId: v.optional(v.string()),
    scoredSourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    scoredContentRevisionPins: v.array(v.object({
      claimId: v.string(),
      supportId: v.string(),
      sourceExcerptId: v.string(),
      sourceSnapshotId: v.string(),
      sourceRevisionNumber: v.number(),
      sourceRecordRevision: v.number(),
      sourceRevision: v.union(v.string(), v.null()),
      excerptLocator: v.string(),
      verifierVersion: v.string(),
    })),
  },
  returns: treatmentRecordMasteryAttemptResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ recordTreatmentMasteryAttemptInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await recordTreatmentMasteryAttemptInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const recoverTreatmentMasteryScoringJob = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    userId: v.string(),
    jobId: v.id('learnJobs'),
  },
  returns: treatmentMasteryRecoveryResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'skipped' as const }
    const [{ recoverTreatmentMasteryScoringJobInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await recoverTreatmentMasteryScoringJobInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const submitCalibrationAttempt = action({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    objectiveId: v.id('learnObjectives'),
    expectedBlueprintRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    response: v.string(),
    confidence: v.number(),
    idempotencyKey: v.string(),
  },
  returns: submitCalibrationAttemptOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof submitCalibrationAttemptOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const { runTreatmentCalibrationAttempt } = await import('./lib/learnV2TeachingSlice5Actions')
    return await runTreatmentCalibrationAttempt(ctx, contract, identity.tokenIdentifier, rest)
  },
})

export const completeCalibration = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    expectedBlueprintRecordRevision: v.number(),
    expectedVoidRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: completeCalibrationOutcomeValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ completeTreatmentCalibrationInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2MapCalibration'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const learningVoid = await completeTreatmentCalibrationInTx(ctx, rest, identity.tokenIdentifier, createVersionedTeachingTxGuard(contract))
    if (!learningVoid) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, learningVoid }
  },
})

export const transitionTreatmentCalibrationScoring = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    action: v.union(
      v.literal('reserve'),
      v.literal('mark_dispatched'),
      v.literal('record_attempt'),
      v.literal('fail'),
    ),
    contract: v.optional(learnTeachingContractValidator),
    tokenIdentifier: v.string(),
    jobId: v.optional(v.id('learnJobs')),
    leaseToken: v.optional(v.string()),
    expectedRevision: v.optional(v.number()),
    outcome: v.optional(v.union(v.literal('not_dispatched'), v.literal('ambiguous'))),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    objectiveId: v.optional(v.id('learnObjectives')),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    expectedVoidRevision: v.optional(v.number()),
    response: v.optional(v.string()),
    confidence: v.optional(v.number()),
    usedHint: v.optional(v.boolean()),
    usedReveal: v.optional(v.boolean()),
    idempotencyKey: v.optional(v.string()),
    serverScorePercent: v.optional(v.number()),
    rubricVersion: v.optional(v.string()),
    scorerVersion: v.optional(v.string()),
    scorerModel: v.optional(v.string()),
    criterionResultsJson: v.optional(v.string()),
    rubricSnapshot: v.optional(v.string()),
    providerResponseId: v.optional(v.string()),
    scoringJobId: v.optional(v.id('learnJobs')),
    scoringLeaseToken: v.optional(v.string()),
    scoredSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    scoredContentRevisionPins: v.optional(v.array(v.object({
      sourceSnapshotId: v.string(),
      sourceExcerptId: v.string(),
      locator: v.string(),
      revision: v.number(),
      recordRevision: v.number(),
      sourceRevision: v.union(v.string(), v.null()),
      evidenceContentHash: v.string(),
    }))),
    scoredVerifierVersions: v.optional(v.array(v.string())),
  },
  returns: treatmentCalibrationTransitionResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [cal, guards] = await Promise.all([
      import('./learnV2MapCalibration'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (args.action === 'reserve') {
      if (!args.contract || !args.blueprintRevisionId || !args.objectiveId
        || args.expectedBlueprintRecordRevision === undefined || args.expectedVoidRevision === undefined
        || args.response === undefined || args.confidence === undefined || !args.idempotencyKey) {
        return { kind: 'unavailable' as const }
      }
      return await cal.reserveTreatmentCalibrationScoringInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        blueprintRevisionId: args.blueprintRevisionId,
        objectiveId: args.objectiveId,
        expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
        expectedVoidRevision: args.expectedVoidRevision,
        response: args.response,
        confidence: args.confidence,
        usedHint: args.usedHint ?? false,
        usedReveal: args.usedReveal ?? false,
        idempotencyKey: args.idempotencyKey,
      }, guards.createVersionedTeachingTxGuard(args.contract))
    }
    const guard = guards.createInternalTeachingContinuationGuard()
    if (args.action === 'mark_dispatched') {
      if (!args.jobId || !args.leaseToken || args.expectedRevision === undefined) return { kind: 'unavailable' as const }
      return await cal.markTreatmentCalibrationScoringDispatchedInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        expectedRevision: args.expectedRevision,
      }, guard)
    }
    if (args.action === 'fail') {
      if (!args.jobId || !args.leaseToken || !args.outcome) return { kind: 'unavailable' as const }
      return await cal.finishTreatmentCalibrationScoringFailureInTx(ctx, {
        tokenIdentifier: args.tokenIdentifier,
        jobId: args.jobId,
        leaseToken: args.leaseToken,
        outcome: args.outcome,
      }, guard)
    }
    if (!args.blueprintRevisionId || !args.objectiveId || args.expectedBlueprintRecordRevision === undefined
      || args.expectedVoidRevision === undefined || !args.idempotencyKey || args.serverScorePercent === undefined
      || args.confidence === undefined || !args.rubricVersion || !args.scoringJobId || !args.scoringLeaseToken) {
      return { kind: 'unavailable' as const }
    }
    return await cal.recordTreatmentCalibrationAttemptInTx(ctx, {
      tokenIdentifier: args.tokenIdentifier,
      blueprintRevisionId: args.blueprintRevisionId,
      objectiveId: args.objectiveId,
      expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision,
      expectedVoidRevision: args.expectedVoidRevision,
      idempotencyKey: args.idempotencyKey,
      serverScorePercent: args.serverScorePercent,
      usedHint: args.usedHint ?? false,
      usedReveal: args.usedReveal ?? false,
      confidence: args.confidence,
      rubricVersion: args.rubricVersion,
      response: args.response,
      scorerVersion: args.scorerVersion,
      scorerModel: args.scorerModel,
      criterionResultsJson: args.criterionResultsJson,
      rubricSnapshot: args.rubricSnapshot,
      providerResponseId: args.providerResponseId,
      scoringJobId: args.scoringJobId,
      scoringLeaseToken: args.scoringLeaseToken,
      scoredSourceSnapshotIds: args.scoredSourceSnapshotIds,
      scoredContentRevisionPins: args.scoredContentRevisionPins,
      scoredVerifierVersions: args.scoredVerifierVersions,
    }, guard)
  },
})

export const getTreatmentCalibrationScoringInput = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    objectiveId: v.id('learnObjectives'),
    response: v.string(),
  },
  returns: treatmentCalibrationScoringInputValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ getTreatmentCalibrationScoringInputInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./learnV2MapCalibration'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await getTreatmentCalibrationScoringInputInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const enrollMeasurementProspect = mutation({
  args: {
    contract: learnTeachingContractValidator,
    target: enrollMeasurementTargetValidator,
  },
  returns: enrollMeasurementProspectOutcomeValidator,
  handler: async (ctx, { contract, target }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ enrollTreatmentMeasurementProspectInTx }, { createVersionedTeachingEnrollmentGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const enrollment = await enrollTreatmentMeasurementProspectInTx(
      ctx,
      identity.tokenIdentifier,
      target,
      createVersionedTeachingEnrollmentGuard(contract),
    )
    if (!enrollment) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, enrollment }
  },
})

export const grantAssessmentDelivery = mutation({
  args: grantAssessmentDeliveryArgsValidator,
  returns: grantAssessmentDeliveryOutcomeValidator,
  handler: async (ctx, { contract, assessmentOpportunityId, expectedRevision, idempotencyKey, flow }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ grantTreatmentAssessmentDeliveryInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const delivery = await grantTreatmentAssessmentDeliveryInTx(
      ctx,
      identity.tokenIdentifier,
      { assessmentOpportunityId, expectedRevision, idempotencyKey, flow },
      createVersionedTeachingTxGuard(contract),
    )
    if (!delivery) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, delivery }
  },
})

export const getAssessment = query({
  args: getAssessmentArgsValidator,
  returns: getAssessmentOutcomeValidator,
  handler: async (ctx, { contract, assessmentOpportunityId, flow }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ getTreatmentAssessmentInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const assessment = await getTreatmentAssessmentInTx(
      ctx,
      identity.tokenIdentifier,
      { assessmentOpportunityId, flow },
      createVersionedTeachingTxGuard(contract),
    )
    if (!assessment) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, assessment }
  },
})

export const getAssessmentState = query({
  args: getAssessmentArgsValidator,
  returns: getAssessmentStateOutcomeValidator,
  handler: async (ctx, { contract, assessmentOpportunityId, flow }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ getTreatmentAssessmentStateInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const assessmentState = await getTreatmentAssessmentStateInTx(
      ctx,
      identity.tokenIdentifier,
      { assessmentOpportunityId, flow },
      createVersionedTeachingTxGuard(contract),
    )
    if (!assessmentState) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, assessmentState }
  },
})

export const acceptResponse = mutation({
  args: acceptResponseArgsValidator,
  returns: acceptResponseOutcomeValidator,
  handler: async (ctx, { contract, submission }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ acceptTreatmentResponseInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const receipt = await acceptTreatmentResponseInTx(
      ctx,
      identity.tokenIdentifier,
      submission,
      createVersionedTeachingTxGuard(contract),
    )
    if (!receipt) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, receipt }
  },
})

export const getResponseState = query({
  args: getResponseStateArgsValidator,
  returns: getResponseStateOutcomeValidator,
  handler: async (ctx, { contract, target, submissionId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ getTreatmentResponseStateInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const state = await getTreatmentResponseStateInTx(
      ctx,
      identity.tokenIdentifier,
      target,
      submissionId,
      createVersionedTeachingTxGuard(contract),
    )
    if (!state) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, state }
  },
})

export const terminalizeResponse = mutation({
  args: terminalizeResponseArgsValidator,
  returns: terminalizeResponseOutcomeValidator,
  handler: async (ctx, { contract, version, target, expectedRevision, idempotencyKey, reason }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ terminalizeTreatmentResponseInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const result = await terminalizeTreatmentResponseInTx(
      ctx,
      identity.tokenIdentifier,
      { version, target, expectedRevision, idempotencyKey, reason },
      createVersionedTeachingTxGuard(contract),
    )
    if (!result) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, result }
  },
})

export const acceptMasterySubmission = mutation({
  args: acceptMasterySubmissionArgsValidator,
  returns: acceptMasterySubmissionOutcomeValidator,
  handler: async (ctx, { contract, submission }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ acceptTreatmentMasterySubmissionInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const receipt = await acceptTreatmentMasterySubmissionInTx(
      ctx,
      identity.tokenIdentifier,
      { submission },
      createVersionedTeachingTxGuard(contract),
    )
    if (!receipt) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, receipt }
  },
})

export const scoreMasterySubmission = action({
  args: scoreMasterySubmissionArgsValidator,
  returns: scoreMasterySubmissionOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof scoreMasterySubmissionOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const { runTreatmentScoreMasterySubmission } = await import('./lib/learnV2TeachingSlice5Actions')
    return await runTreatmentScoreMasterySubmission(ctx, contract, identity.tokenIdentifier, rest)
  },
})

export const transitionTreatmentSealedMasteryScoring = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    action: v.union(
      v.literal('begin'),
      v.literal('register'),
      v.literal('record_receipt'),
      v.literal('commit'),
      v.literal('fail'),
    ),
    contract: v.optional(learnTeachingContractValidator),
    tokenIdentifier: v.string(),
    submissionId: v.optional(v.id('learnResponses')),
    executionId: v.optional(v.id('learnScoringExecutions')),
    receiptJson: v.optional(v.string()),
    resultJson: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
  },
  returns: treatmentSealedScoringTransitionResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    if (args.action === 'begin' && !args.contract) return { kind: 'unavailable' as const }
    const [{ transitionTreatmentSealedMasteryScoringInTx }, { createInternalTeachingContinuationGuard, createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const guard = args.contract ? createVersionedTeachingTxGuard(args.contract) : createInternalTeachingContinuationGuard()
    return await transitionTreatmentSealedMasteryScoringInTx(ctx, args, guard)
  },
})

export const getTreatmentSealedMasteryScoringInput = pilotInternalQuery({
  args: {
    tokenIdentifier: v.string(),
    submissionId: v.id('learnResponses'),
  },
  returns: treatmentSealedScoringInputValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ getTreatmentSealedMasteryScoringInputInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await getTreatmentSealedMasteryScoringInputInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const getTreatmentMasterySubmissionScoringState = pilotInternalQuery({
  args: {
    contract: v.optional(learnTeachingContractValidator),
    tokenIdentifier: v.string(),
    submissionId: v.id('learnResponses'),
  },
  returns: treatmentSealedScoringStateValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const [{ getTreatmentMasterySubmissionScoringStateInTx }, { createInternalTeachingContinuationGuard, createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const guard = args.contract ? createVersionedTeachingTxGuard(args.contract) : createInternalTeachingContinuationGuard()
    return await getTreatmentMasterySubmissionScoringStateInTx(ctx, args, guard)
  },
})

export const recoverTreatmentDueWork = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    userId: v.string(),
    workId: v.id('learnMeasurementDueWork'),
  },
  returns: treatmentDueWorkRecoveryResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'skipped' as const }
    const [{ recoverTreatmentDueWorkInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice5DueWork'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await recoverTreatmentDueWorkInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

export const getPostSealTeaching = query({
  args: getPostSealTeachingArgsValidator,
  returns: postSealTeachingOutcomeValidator,
  handler: async (ctx, { contract, version, assessmentOpportunityId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ getTreatmentPostSealTeachingInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const teaching = await getTreatmentPostSealTeachingInTx(
      ctx,
      identity.tokenIdentifier,
      { version, assessmentOpportunityId },
      createVersionedTeachingTxGuard(contract),
    )
    if (!teaching) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, teaching }
  },
})

export const getPostSealCitationSource = query({
  args: getPostSealCitationSourceArgsValidator,
  returns: postSealCitationOutcomeValidator,
  handler: async (ctx, { contract, postSealReference, sourceRef }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ getTreatmentPostSealCitationSourceInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const citation = await getTreatmentPostSealCitationSourceInTx(
      ctx,
      identity.tokenIdentifier,
      { postSealReference, sourceRef },
      createVersionedTeachingTxGuard(contract),
    )
    if (!citation) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, citation }
  },
})

export const publishPostSealFeedback = mutation({
  args: getPostSealTeachingArgsValidator,
  returns: postSealTeachingOutcomeValidator,
  handler: async (ctx, { contract, version, assessmentOpportunityId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ publishTreatmentPostSealFeedbackInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const teaching = await publishTreatmentPostSealFeedbackInTx(
      ctx,
      identity.tokenIdentifier,
      { version, assessmentOpportunityId },
      createVersionedTeachingTxGuard(contract),
    )
    if (!teaching) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, teaching }
  },
})

export const openPostSealPractice = mutation({
  args: getPostSealTeachingArgsValidator,
  returns: postSealTeachingOutcomeValidator,
  handler: async (ctx, { contract, version, assessmentOpportunityId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ openTreatmentPostSealPracticeInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const teaching = await openTreatmentPostSealPracticeInTx(
      ctx,
      identity.tokenIdentifier,
      { version, assessmentOpportunityId },
      createVersionedTeachingTxGuard(contract),
    )
    if (!teaching) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, teaching }
  },
})

export const authorizePostSealPractice = mutation({
  args: authorizePostSealPracticeArgsValidator,
  returns: authorizePostSealPracticeOutcomeValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ authorizeTreatmentPostSealPracticeInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const authorization = await authorizeTreatmentPostSealPracticeInTx(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    if (!authorization) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, authorization }
  },
})

export const authorizeAssistance = mutation({
  args: authorizeAssistanceArgsValidator,
  returns: authorizeAssistanceOutcomeValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ authorizeTreatmentAssistanceInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const authorization = await authorizeTreatmentAssistanceInTx(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    if (!authorization) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, authorization }
  },
})

export const admitHelp = mutation({
  args: admitTreatmentHelpArgsValidator,
  returns: admitTreatmentHelpOutcomeValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ admitTreatmentHelpInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const admission = await admitTreatmentHelpInTx(
      ctx,
      identity.tokenIdentifier,
      rest,
      false,
      createVersionedTeachingTxGuard(contract),
    )
    if (!admission) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, admission }
  },
})

export const deliverHelp = mutation({
  args: admitTreatmentHelpArgsValidator,
  returns: admitTreatmentHelpOutcomeValidator,
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { status: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return { status: 'unavailable' as const }
    const [{ admitTreatmentHelpInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    const admission = await admitTreatmentHelpInTx(
      ctx,
      identity.tokenIdentifier,
      rest,
      true,
      createVersionedTeachingTxGuard(contract),
    )
    if (!admission) return { status: 'unavailable' as const }
    return { status: 'ok' as const, contract, admission }
  },
})

export const publishTreatmentPostSealTeaching = pilotInternalMutation({
  allowTreatmentSessionJobs: true,
  args: {
    tokenIdentifier: v.string(),
    submissionId: v.id('learnResponses'),
  },
  returns: publishTreatmentPostSealTeachingResultValidator,
  handler: async (ctx, args) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return { kind: 'unavailable' as const }
    const identity = await ctx.auth.getUserIdentity()
    if (!identity || identity.tokenIdentifier !== args.tokenIdentifier) return { kind: 'unavailable' as const }
    const [{ publishTreatmentPostSealTeachingInternalInTx }, { createInternalTeachingContinuationGuard }] = await Promise.all([
      import('./lib/learnV2TeachingSlice6PostSeal'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    return await publishTreatmentPostSealTeachingInternalInTx(ctx, args, createInternalTeachingContinuationGuard())
  },
})

const openIndependentApplicationOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: openIndependentApplicationResultValidator,
  }),
)

const deliverOpportunityAssistanceOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: deliverOpportunityAssistanceResultValidator,
  }),
)

const getIndependentApplicationPromptOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: getIndependentApplicationPromptResultValidator,
  }),
)

const terminalizeOpportunityAuthorityOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: terminalizeOpportunityAuthorityResultValidator,
  }),
)

const deliverFormativeFeedbackOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: deliverFormativeFeedbackResultValidator,
  }),
)

const getFormativeFeedbackOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: getFormativeFeedbackResultValidator,
  }),
)

const getFormativeStageStateOutcomeValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('ok'),
    contract: learnTeachingContractValidator,
    result: getFormativeStageStateResultValidator,
  }),
)

export const openIndependentApplication = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...openIndependentApplicationArgs,
  },
  returns: openIndependentApplicationOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof openIndependentApplicationOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { openIndependentApplicationForOwner },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2ApplicationAuthority'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await openIndependentApplicationForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    return { status: 'ok' as const, contract, result }
  },
})

export const deliverOpportunityAssistance = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...deliverOpportunityAssistanceArgs,
  },
  returns: deliverOpportunityAssistanceOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof deliverOpportunityAssistanceOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { deliverOpportunityAssistanceForOwner },
      { createVersionedTeachingTxGuard },
      { LearnTeachingUnavailableError },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2ApplicationAuthority'),
      import('./lib/learnV2TeachingSlice5Guards'),
      import('./lib/learnV2TeachingErrors'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    try {
      const result = await deliverOpportunityAssistanceForOwner(
        ctx,
        identity.tokenIdentifier,
        rest,
        createVersionedTeachingTxGuard(contract),
      )
      return { status: 'ok' as const, contract, result }
    }
    catch (error) {
      if (error instanceof LearnTeachingUnavailableError) return unavailableResult
      throw error
    }
  },
})

export const getIndependentApplicationPrompt = query({
  args: {
    contract: learnTeachingContractValidator,
    ...getIndependentApplicationPromptArgs,
  },
  returns: getIndependentApplicationPromptOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof getIndependentApplicationPromptOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { readIndependentApplicationPromptForOwner },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2ApplicationAuthority'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await readIndependentApplicationPromptForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    return { status: 'ok' as const, contract, result }
  },
})

export const terminalizeOpportunityAuthority = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...terminalizeOpportunityAuthorityArgs,
  },
  returns: terminalizeOpportunityAuthorityOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof terminalizeOpportunityAuthorityOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { terminalizeOpportunityForOwner },
      { settleAdaptiveProductReservation },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2ApplicationAuthority'),
      import('./lib/learnV2TeachingSlice5Mastery'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await terminalizeOpportunityForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
      { settleJobReservation: settleAdaptiveProductReservation },
    )
    return { status: 'ok' as const, contract, result }
  },
})

export const deliverFormativeFeedback = mutation({
  args: {
    contract: learnTeachingContractValidator,
    ...deliverFormativeFeedbackArgs,
  },
  returns: deliverFormativeFeedbackOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof deliverFormativeFeedbackOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { grantFormativeFeedbackForOwner },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2FormativeFeedback'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await grantFormativeFeedbackForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    return { status: 'ok' as const, contract, result }
  },
})

export const getFormativeFeedback = query({
  args: {
    contract: learnTeachingContractValidator,
    ...getFormativeFeedbackArgs,
  },
  returns: getFormativeFeedbackOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof getFormativeFeedbackOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { readFormativeFeedbackForOwner },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2FormativeFeedback'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await readFormativeFeedbackForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    return { status: 'ok' as const, contract, result }
  },
})

export const getFormativeStageState = query({
  args: {
    contract: learnTeachingContractValidator,
    ...getFormativeStageStateArgs,
  },
  returns: getFormativeStageStateOutcomeValidator,
  handler: async (ctx, { contract, ...rest }): Promise<Infer<typeof getFormativeStageStateOutcomeValidator>> => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return unavailableResult
    const [
      { isPhaseDProgressionEnabled },
      { readFormativeStageStateForOwner },
      { createVersionedTeachingTxGuard },
    ] = await Promise.all([
      import('./lib/learnV2RevisionReplacement'),
      import('./lib/learnV2FormativeFeedback'),
      import('./lib/learnV2TeachingSlice5Guards'),
    ])
    if (!isPhaseDProgressionEnabled(rest.flow)) return unavailableResult
    const result = await readFormativeStageStateForOwner(
      ctx,
      identity.tokenIdentifier,
      rest,
      createVersionedTeachingTxGuard(contract),
    )
    return { status: 'ok' as const, contract, result }
  },
})

// ---------------------------------------------------------------------------
// App routing registrations (#817). These close the gap between the shipped
// Learn V2 frontend and the treatment arm: every ordinary `learnV2*` endpoint
// still refuses or excludes stamped treatment rows, and each wrapper below
// re-authorizes the caller and the stored treatment stamps on every call.
// ---------------------------------------------------------------------------

export const updateLearningVoidDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    title: v.string(),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: learningVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const learningVoid = await updateLearningVoidDraftInTx(ctx, rest, access.userId, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const transitionLearningVoid = mutation({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.id('learningVoids'),
    status: voidSummary.fields.status,
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, learningVoid: learningVoidOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const learningVoid = await transitionLearningVoidInTx(ctx, rest, access.userId, { kind: 'versioned', contract })
    return learningVoid ? { status: 'ok' as const, contract, learningVoid } : unavailableResult
  },
})

export const transitionBlueprintRevision = mutation({
  args: {
    contract: learnTeachingContractValidator,
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    status: blueprintSummary.fields.status,
    expectedRecordRevision: v.number(),
    expectedVoidRevision: v.optional(v.number()),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('ok'), contract: learnTeachingContractValidator, blueprintRevision: blueprintRevisionOutcomeValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const blueprintRevision = await transitionBlueprintRevisionInTx(ctx, rest, access.userId, { kind: 'versioned', contract })
    return blueprintRevision ? { status: 'ok' as const, contract, blueprintRevision } : unavailableResult
  },
})

export const listHub = query({
  args: {
    contract: learnTeachingContractValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, hub: journeyHubValidator }),
  ),
  handler: async (ctx, { contract }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ readJourneyHub, treatmentJourneyCohort }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Journey'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const hub = await readJourneyHub(ctx, treatmentJourneyCohort(createVersionedTeachingTxGuard(contract)))
    return { status: 'available' as const, contract, hub }
  },
})

const teachingPausedDestinationValidator = v.object({
  href: v.string(),
  topicLabel: v.optional(v.union(v.string(), v.null())),
})
const teachingPausedValidator = v.object({
  status: v.literal('paused'),
  reason: v.union(v.literal('test_open'), v.literal('disclosure_unknown')),
  checkDestination: v.optional(teachingPausedDestinationValidator),
})
const teachingCalibrationRecoveryUnavailableValidator = v.object({
  status: v.literal('unavailable'),
  recovery: v.literal('calibration_state'),
})

export const getMission = query({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.union(v.id('learningVoids'), v.string(), v.null()),
  },
  returns: v.union(
    unavailableValidator,
    teachingCalibrationRecoveryUnavailableValidator,
    teachingPausedValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, mission: journeyValidator }),
  ),
  handler: async (ctx, { contract, learningVoidId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const [
      { inspectOwnedJourneyVoidForTreatment, readJourneyMission, treatmentJourneyCohort },
      { createVersionedTeachingTxGuard },
      { withLearnReadBudget },
      { createResponsePrivacyReadContext },
      { hasOpenLearnHelp, inspectLearnHelpForOwner },
      { helpAdmissionKey, LEARN_HELP_ADMISSION_VERSION },
      { isCurrentTeachingReadScope, teachingReadScope },
      { unavailableScope },
      { privacyDigest },
      { resolveOpenCheckDestinationForOwner },
      { LearnTeachingScopeError },
    ] = await Promise.all([
      import('./learnV2Journey'),
      import('./lib/learnV2TeachingSlice4Guards'),
      import('./lib/learnV2AuthorityReads'),
      import('./lib/learnV2PrivacyReadContext'),
      import('./lib/learnV2HelpAdmission'),
      import('./lib/learnV2HelpContract'),
      import('./lib/learnV2TeachingReadScope'),
      import('./lib/learnV2TeachingReads'),
      import('./lib/learnV2ResponsePrivacy'),
      import('./lib/learnV2OpenCheckDestination'),
      import('../shared/learn-v2-errors'),
    ])
    const guard = createVersionedTeachingTxGuard(contract)
    const cohort = treatmentJourneyCohort(guard)
    const hasMissionContent = (value: Infer<typeof journeyValidator> | null) => Boolean(value?.sources.items.some(row => row.excerpt))
    return await withLearnReadBudget(ctx, async (scoped) => {
      if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
        const mission = await readJourneyMission(scoped, learningVoidId, cohort)
        return mission ? { status: 'available' as const, contract, mission } : unavailableResult
      }
      const privacyCtx = createResponsePrivacyReadContext(scoped, access.userId).ctx
      const readMetadataFallback = async () => {
        const fallback = await readJourneyMission(privacyCtx, learningVoidId, cohort, { requireBrokenCarry: true })
        return fallback && !hasMissionContent(fallback) ? fallback : null
      }
      const verifiedMetadata = await readMetadataFallback()
      if (verifiedMetadata) return { status: 'available' as const, contract, mission: verifiedMetadata }

      const normalizedId = typeof learningVoidId === 'string' ? privacyCtx.db.normalizeId('learningVoids', learningVoidId) : null
      if (!normalizedId) return unavailableResult

      const resolveScope = () => teachingReadScope(privacyCtx, access.userId, [{ kind: 'learning_void', id: normalizedId }]).catch(unavailableScope)
      const contextual = await hasOpenLearnHelp(privacyCtx, access.userId)
      let scope = contextual ? await resolveScope() : null
      const admission = contextual
        ? await inspectLearnHelpForOwner(
            privacyCtx,
            access.userId,
            {
              version: LEARN_HELP_ADMISSION_VERSION,
              kind: 'replay',
              scope: scope?.references.length ? scope : null,
              idempotencyKey: await helpAdmissionKey(`learnV2Teaching.getMission:${await privacyDigest({ learningVoidId: normalizedId })}`, 'query_read_admission'),
            },
            null,
            guard,
          )
        : { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' as const }

      if (admission.status === 'denied') {
        const fallback = await readMetadataFallback()
        if (fallback) return { status: 'available' as const, contract, mission: fallback }
        if (admission.reasonCode === 'test_open' || admission.reasonCode === 'disclosure_unknown') {
          const ownership = await inspectOwnedJourneyVoidForTreatment(privacyCtx, access.userId, normalizedId, cohort)
          if (ownership.owned) {
            const checkDestination = admission.reasonCode === 'test_open'
              ? await resolveOpenCheckDestinationForOwner(privacyCtx, access.userId)
              : null
            return {
              status: 'paused' as const,
              reason: admission.reasonCode,
              ...(checkDestination ? { checkDestination } : {}),
            }
          }
        }
        return unavailableResult
      }

      const redactTeachingContent = admission.status !== 'ordinary'
      let value: Infer<typeof journeyValidator> | null
      try {
        value = await readJourneyMission(privacyCtx, normalizedId, cohort, { redactTeachingContent })
      }
      catch (error) {
        if (error instanceof LearnTeachingScopeError) {
          const fallback = await readMetadataFallback()
          if (fallback) return { status: 'available' as const, contract, mission: fallback }
          const ownership = await inspectOwnedJourneyVoidForTreatment(privacyCtx, access.userId, normalizedId, cohort)
          return ownership.calibrationRecoverable
            ? { status: 'unavailable' as const, recovery: 'calibration_state' as const }
            : unavailableResult
        }
        throw error
      }
      if (!value) return unavailableResult
      if (redactTeachingContent && hasMissionContent(value)) {
        const fallback = await readMetadataFallback()
        return fallback ? { status: 'available' as const, contract, mission: fallback } : unavailableResult
      }
      if (hasMissionContent(value)) {
        if (!contextual) scope = await resolveScope()
        if (!isCurrentTeachingReadScope(scope)) {
          const fallback = await readMetadataFallback()
          if (fallback) return { status: 'available' as const, contract, mission: fallback }
          const ownership = await inspectOwnedJourneyVoidForTreatment(privacyCtx, access.userId, normalizedId, cohort)
          return ownership.calibrationRecoverable
            ? { status: 'unavailable' as const, recovery: 'calibration_state' as const }
            : unavailableResult
        }
      }
      return { status: 'available' as const, contract, mission: value }
    }, unavailableResult)
  },
})

export const getCalibrationState = query({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.union(v.id('learningVoids'), v.string(), v.null()),
  },
  returns: v.union(
    unavailableValidator,
    teachingPausedValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, calibrationState: journeyCalibrationStateValidator }),
  ),
  handler: async (ctx, { contract, learningVoidId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const [{ readJourneyCalibrationState, treatmentJourneyCohort }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Journey'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    try {
      const calibrationState = await readJourneyCalibrationState(
        ctx,
        learningVoidId,
        treatmentJourneyCohort(createVersionedTeachingTxGuard(contract)),
        { admissionEndpointName: 'learnV2Teaching.getCalibrationState' },
      )
      return calibrationState ? { status: 'available' as const, contract, calibrationState } : unavailableResult
    }
    catch (error) {
      if (error instanceof ConvexError && error.data && typeof error.data === 'object') {
        const data = error.data as {
          admission?: { status?: unknown; reasonCode?: unknown }
          checkDestination?: { href?: unknown; topicLabel?: unknown } | null
        }
        if (data.admission?.status === 'denied') {
          if (data.admission.reasonCode === 'test_open' || data.admission.reasonCode === 'disclosure_unknown') {
            const reason: 'test_open' | 'disclosure_unknown' = data.admission.reasonCode === 'test_open' ? 'test_open' : 'disclosure_unknown'
            const dest = reason === 'test_open' && data.checkDestination && typeof data.checkDestination.href === 'string'
              ? {
                  href: data.checkDestination.href,
                  ...(typeof data.checkDestination.topicLabel === 'string' || data.checkDestination.topicLabel === null
                    ? { topicLabel: data.checkDestination.topicLabel }
                    : {}),
                }
              : null
            return {
              status: 'paused' as const,
              reason,
              ...(dest ? { checkDestination: dest } : {}),
            }
          }
          return unavailableResult
        }
      }
      throw error
    }
  },
})

export const getSessionCandidate = query({
  args: {
    contract: learnTeachingContractValidator,
    learningVoidId: v.union(v.id('learningVoids'), v.string()),
    studySessionId: v.union(v.id('studySessions'), v.string()),
  },
  returns: v.union(
    unavailableValidator,
    v.object({ status: v.literal('available'), contract: learnTeachingContractValidator, candidate: journeySessionCandidateValidator }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const [{ readJourneySessionCandidate, treatmentJourneyCohort }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnV2Journey'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const candidate = await readJourneySessionCandidate(ctx, rest, treatmentJourneyCohort(createVersionedTeachingTxGuard(contract)))
    return candidate ? { status: 'available' as const, contract, candidate } : unavailableResult
  },
})

export const recordMeaningfulActivityStarted = mutation({
  args: {
    contract: learnTeachingContractValidator,
    studySessionId: v.id('studySessions'),
    expectedContentRevision: v.number(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: v.object({ status: v.literal('recorded'), replayed: v.boolean() }),
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await learnV2Root(ctx)
    if (!access) return unavailableResult
    const [{ recordMeaningfulActivityStartedInTx }, { createVersionedTeachingTxGuard }, { hasAdaptiveExperienceAccess }] = await Promise.all([
      import('./learnV2SessionContent'),
      import('./lib/learnV2TeachingSlice4Guards'),
      import('./lib/adaptiveLearnAccess'),
    ])
    if (!(await hasAdaptiveExperienceAccess(ctx, access.userId))) return unavailableResult
    const result = await recordMeaningfulActivityStartedInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return { status: 'ok' as const, contract, result }
  },
})

export const prepareInitialDecision = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      decision: initialDecisionCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ prepareInitialDecisionInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveClarifications'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const decision = await prepareInitialDecisionInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (decision.kind === 'blocked' && decision.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, decision }
  },
})

export const resolveClarification = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
    resolution: clarificationResolutionValidator,
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      decision: initialDecisionCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ resolveClarificationInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveClarifications'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const decision = await resolveClarificationInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (decision.kind === 'blocked' && decision.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, decision }
  },
})

export const getInitialDecision = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      decision: initialDecisionSummaryValidator,
    }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ getInitialDecisionInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveClarifications'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const decision = await getInitialDecisionInTx(ctx, threadId, access.userId, createVersionedTeachingTxGuard(contract))
    return decision ? { status: 'available' as const, contract, decision } : unavailableResult
  },
})

export const setIntent = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    intent: adaptiveIntent,
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: setIntentCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ setIntentInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptive'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await setIntentInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (result.kind === 'blocked' && result.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, result }
  },
})

export const getThread = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.union(v.id('learningThreads'), v.string()),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      thread: adaptiveThreadSummary,
    }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ getTreatmentThreadInTx }, { createVersionedTeachingTxGuard }, { withLearnReadBudget }] = await Promise.all([
      import('./learnAdaptive'),
      import('./lib/learnV2TeachingSlice4Guards'),
      import('./lib/learnV2AuthorityReads'),
    ])
    const thread = await withLearnReadBudget(
      ctx,
      scoped => getTreatmentThreadInTx(scoped, threadId, access.userId, createVersionedTeachingTxGuard(contract)),
      null,
    )
    return thread ? { status: 'available' as const, contract, thread } : unavailableResult
  },
})

export const getCanvas = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      canvas: treatmentCanvasSummaryValidator,
    }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ getTreatmentCanvasInTx }, { createVersionedTeachingTxGuard }, { withLearnReadBudget }] = await Promise.all([
      import('./learnAdaptiveCanvas'),
      import('./lib/learnV2TeachingSlice4Guards'),
      import('./lib/learnV2AuthorityReads'),
    ])
    const canvas = await withLearnReadBudget(
      ctx,
      scoped => getTreatmentCanvasInTx(scoped, access.userId, threadId, createVersionedTeachingTxGuard(contract)),
      null,
    )
    return canvas ? { status: 'available' as const, contract, canvas } : unavailableResult
  },
})

export const getDiagnosticCanvas = query({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('available'),
      contract: learnTeachingContractValidator,
      diagnostic: diagnosticCanvasSummaryValidator,
    }),
  ),
  handler: async (ctx, { contract, threadId }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ getDiagnosticCanvasInTx }, { createVersionedTeachingTxGuard }, { withLearnReadBudget }] = await Promise.all([
      import('./learnAdaptiveRecovery'),
      import('./lib/learnV2TeachingSlice4Guards'),
      import('./lib/learnV2AuthorityReads'),
    ])
    const diagnostic = await withLearnReadBudget(
      ctx,
      scoped => getDiagnosticCanvasInTx(scoped, threadId, access.userId, createVersionedTeachingTxGuard(contract)),
      null,
    )
    return diagnostic ? { status: 'available' as const, contract, diagnostic } : unavailableResult
  },
})

export const continueDraft = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: diagnosticContinueCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ continueDraftInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveRecovery'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await continueDraftInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (result.kind === 'blocked' && result.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, result }
  },
})

export const recordDiagnosticRendered = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    activityId: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: diagnosticRenderAckResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ recordDiagnosticRenderedInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveRecovery'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await recordDiagnosticRenderedInTx(ctx, rest, access.userId, createVersionedTeachingTxGuard(contract))
    return result ? { status: 'ok' as const, contract, result } : unavailableResult
  },
})

export const submitDiagnosticResponse = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    activityId: v.string(),
    expectedRevision: v.number(),
    response: v.string(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: diagnosticSubmitCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ submitDiagnosticResponseInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptiveRecovery'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await submitDiagnosticResponseInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (result.kind === 'blocked' && result.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, result }
  },
})

export const applyOverride = mutation({
  args: {
    contract: learnTeachingContractValidator,
    threadId: v.id('learningThreads'),
    activityId: v.string(),
    option: adaptiveOverrideOptionValidator,
    expectedRevision: v.number(),
    idempotencyKey: v.string(),
  },
  returns: v.union(
    unavailableValidator,
    v.object({
      status: v.literal('ok'),
      contract: learnTeachingContractValidator,
      result: applyOverrideCommandResultValidator,
    }),
  ),
  handler: async (ctx, { contract, ...rest }) => {
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0) return unavailableResult
    const access = await adaptiveRoot(ctx)
    if (!access || !hasApprovedTreatmentAccount(access.owner)) return unavailableResult
    const [{ applyOverrideInTx }, { createVersionedTeachingTxGuard }] = await Promise.all([
      import('./learnAdaptive'),
      import('./lib/learnV2TeachingSlice4Guards'),
    ])
    const result = await applyOverrideInTx(ctx, rest, createVersionedTeachingTxGuard(contract))
    if (result.kind === 'blocked' && result.code === 'unavailable') return unavailableResult
    return { status: 'ok' as const, contract, result }
  },
})
