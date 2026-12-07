import { z } from 'zod'
import {
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnTimestampSchema,
  learnVersionSchema,
  parseLearnContract,
} from './learn-v2-responses'

// Phase D3: Formative practice & ungraded reference-comparison feedback contracts.
// Builds directly on the canonical Phase C response ledger without modifying shared/learn-v2-responses.ts.
export const LEARN_V2_FORMATIVE_PRACTICE_VERSION = 'learn-v2.formative-practice.v1' as const
export const LEARN_V2_FORMATIVE_FEEDBACK_VERSION = 'learn-v2.formative-feedback.v1' as const
export const LEARN_V2_FORMATIVE_STAGES = ['retrieval', 'prediction', 'practice', 'teach_back'] as const
export type LearnV2FormativeStage = typeof LEARN_V2_FORMATIVE_STAGES[number]

export const LEARN_V2_FORMATIVE_REJECTION_CODES = [
  'phase_d_teaching_disabled',
  'retrieval_not_applicable',
  'retrieval_target_unknown',
  'retrieval_evidence_unavailable',
  'application_not_sealed',
  'stage_not_delivered',
  'response_required_before_guide',
  'guide_withheld_test_open',
  'guide_pins_mismatch',
  'formative_grading_forbidden',
  'confidence_not_requested',
  'slot_already_accepted',
  'stale_stage_state',
  'unauthorized',
] as const
export type LearnV2FormativeRejectionCode = typeof LEARN_V2_FORMATIVE_REJECTION_CODES[number]

export const LEARN_V2_FORMATIVE_STAGE_SURFACES = {
  retrieval: { prompt: 'retrieval_prompt', guide: 'retrieval_guide', targetRole: 'prior_objective', releaseBoundary: 'after_retrieval_response' },
  prediction: { prompt: 'prediction_prompt', guide: 'prediction_guide', targetRole: 'primary_objective', releaseBoundary: 'after_prediction_response' },
  practice: { prompt: 'practice_prompt', guide: 'practice_guide', targetRole: 'primary_objective', releaseBoundary: 'after_practice_response' },
  teach_back: { prompt: 'teach_back_prompt', guide: 'teach_back_guide', targetRole: 'primary_objective', releaseBoundary: 'after_application_sealed_and_teach_back_response' },
} as const

export const learnFormativeStageSchema = z.enum(LEARN_V2_FORMATIVE_STAGES)
export const learnFormativeFeedbackModeSchema = z.literal('reference_comparison')
export const learnFormativeEvaluationStatusSchema = z.literal('not_evaluated')

export const learnFormativeSlotTargetPinsSchema = z.strictObject({
  version: z.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
  stage: learnFormativeStageSchema,
  slotKey: learnVersionSchema,
  blockId: learnVersionSchema,
  targetObjectiveId: learnIdSchema<'learnObjectives'>(),
  targetRole: z.enum(['prior_objective', 'primary_objective']),
  promptSurfaceRole: z.enum(['retrieval_prompt', 'prediction_prompt', 'practice_prompt', 'teach_back_prompt']),
  guideSurfaceRole: z.enum(['retrieval_guide', 'prediction_guide', 'practice_guide', 'teach_back_guide']),
  promptDigest: learnDigestSchema,
  promptRevision: learnRevisionSchema,
  guideDigest: learnDigestSchema,
  guideRevision: learnRevisionSchema,
  responseFormatVersion: learnVersionSchema,
  deliveryExposureId: learnIdSchema<'learnAssessmentExposures'>(),
  revision: learnRevisionSchema,
  feedbackMode: learnFormativeFeedbackModeSchema,
  evaluationStatus: learnFormativeEvaluationStatusSchema,
  confidenceRequested: z.literal(false),
  requiresApplicationSealedBeforeGuide: z.boolean(),
}).superRefine((value, ctx) => {
  const expected = LEARN_V2_FORMATIVE_STAGE_SURFACES[value.stage]
  if (value.promptSurfaceRole !== expected.prompt) {
    ctx.addIssue({ code: 'custom', message: `Stage ${value.stage} requires prompt surface ${expected.prompt}` })
  }
  if (value.guideSurfaceRole !== expected.guide) {
    ctx.addIssue({ code: 'custom', message: `Stage ${value.stage} requires guide surface ${expected.guide}` })
  }
  if (value.targetRole !== expected.targetRole) {
    ctx.addIssue({ code: 'custom', message: `Stage ${value.stage} requires targetRole ${expected.targetRole}` })
  }
  if (value.requiresApplicationSealedBeforeGuide !== (value.stage === 'teach_back')) {
    ctx.addIssue({ code: 'custom', message: 'requiresApplicationSealedBeforeGuide must be true only for teach_back' })
  }
})
export type LearnFormativeSlotTargetPins = z.infer<typeof learnFormativeSlotTargetPinsSchema>

export const learnFormativeFeedbackGrantReceiptSchema = z.strictObject({
  version: z.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
  stage: learnFormativeStageSchema,
  responseSlotId: learnIdSchema<'learnResponseSlots'>(),
  submissionId: learnIdSchema<'learnResponses'>(),
  guideSurfaceRole: z.enum(['retrieval_guide', 'prediction_guide', 'practice_guide', 'teach_back_guide']),
  guideDigest: learnDigestSchema,
  guideRevision: learnRevisionSchema,
  feedbackMode: learnFormativeFeedbackModeSchema,
  evaluationStatus: learnFormativeEvaluationStatusSchema,
  deliveryExposureId: learnIdSchema<'learnAssessmentExposures'>(),
  releasedAt: learnTimestampSchema,
}).refine(
  value => value.guideSurfaceRole === LEARN_V2_FORMATIVE_STAGE_SURFACES[value.stage].guide,
  'Feedback grant guide surface must match its formative stage',
)
export type LearnFormativeFeedbackGrantReceipt = z.infer<typeof learnFormativeFeedbackGrantReceiptSchema>

export const learnFormativeStageDeliveryEntrySchema = z.strictObject({
  status: z.enum([
    'not_applicable',
    'pending_delivery',
    'delivered_awaiting_response',
    'response_accepted_guide_released',
    'awaiting_application_seal',
    'blocked_unknown_target',
    'withheld_test_open',
  ]),
  responseSlotId: learnIdSchema<'learnResponseSlots'>().optional(),
  submissionId: learnIdSchema<'learnResponses'>().optional(),
  guideReleasedAt: learnTimestampSchema.optional(),
  guideDeliveryExposureId: learnIdSchema<'learnAssessmentExposures'>().optional(),
}).superRefine((entry, ctx) => {
  if (entry.status === 'not_applicable' || entry.status === 'blocked_unknown_target') {
    if (entry.responseSlotId !== undefined || entry.submissionId !== undefined || entry.guideReleasedAt !== undefined) {
      ctx.addIssue({ code: 'custom', message: `${entry.status} stage must not hold a response slot, submission, or guide release` })
    }
  }
  if (entry.status === 'response_accepted_guide_released') {
    if (entry.responseSlotId === undefined || entry.submissionId === undefined || entry.guideReleasedAt === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Released formative stage requires responseSlotId, submissionId, and guideReleasedAt' })
    }
  }
})
export type LearnFormativeStageDeliveryEntry = z.infer<typeof learnFormativeStageDeliveryEntrySchema>

export const learnSessionStageDeliveryStateSchema = z.strictObject({
  version: z.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
  currentStage: z.enum([
    'retrieval',
    'prediction',
    'explanation',
    'worked_example',
    'practice',
    'independent_application',
    'teach_back',
    'completed',
  ]),
  retrievalApplicability: z.enum([
    'selected',
    'not_applicable_no_prior_teaching',
    'retrieval_target_unknown',
    'retrieval_evidence_unavailable',
  ]),
  activeTestOpen: z.boolean().default(false),
  applicationSealed: z.boolean(),
  applicationSubmissionId: learnIdSchema<'learnResponses'>().optional(),
  stages: z.strictObject({
    retrieval: learnFormativeStageDeliveryEntrySchema,
    prediction: learnFormativeStageDeliveryEntrySchema,
    practice: learnFormativeStageDeliveryEntrySchema,
    teach_back: learnFormativeStageDeliveryEntrySchema,
  }),
}).superRefine((state, ctx) => {
  if (state.retrievalApplicability === 'not_applicable_no_prior_teaching' && state.stages.retrieval.status !== 'not_applicable') {
    ctx.addIssue({ code: 'custom', message: 'No prior teaching must mark retrieval stage as not_applicable with no task' })
  }
  if (state.retrievalApplicability === 'retrieval_target_unknown' && state.stages.retrieval.status !== 'blocked_unknown_target') {
    ctx.addIssue({ code: 'custom', message: 'Unknown retrieval history must keep retrieval blocked_unknown_target' })
  }
  if (state.applicationSealed && state.applicationSubmissionId === undefined) {
    ctx.addIssue({ code: 'custom', message: 'Sealed independent application requires applicationSubmissionId' })
  }
  if (state.stages.teach_back.status === 'response_accepted_guide_released' && !state.applicationSealed) {
    ctx.addIssue({ code: 'custom', message: 'teach_back guide cannot be released before independent application is sealed' })
  }
  if (state.activeTestOpen) {
    for (const stage of LEARN_V2_FORMATIVE_STAGES) {
      if (state.stages[stage].status === 'response_accepted_guide_released') {
        ctx.addIssue({ code: 'custom', message: `Formative guide for ${stage} must be withheld while a test-only check is open` })
      }
    }
  }
})
export type LearnSessionStageDeliveryState = z.infer<typeof learnSessionStageDeliveryStateSchema>

export type LearnTeachingSurfaceRole =
  | 'retrieval_prompt'
  | 'retrieval_guide'
  | 'prediction_prompt'
  | 'prediction_guide'
  | 'explanation_body'
  | 'worked_example_body'
  | 'practice_prompt'
  | 'practice_guide'
  | 'independent_application_prompt'
  | 'teach_back_prompt'
  | 'teach_back_guide'

export type LearnFormativeStageReadiness =
  | { kind: 'ready_for_response', stage: LearnV2FormativeStage, guideReleased: false }
  | { kind: 'guide_released', stage: LearnV2FormativeStage, guideReleased: true, feedbackMode: 'reference_comparison', evaluationStatus: 'not_evaluated' }
  | { kind: 'not_applicable', stage: LearnV2FormativeStage, guideReleased: false, reasonCode: 'retrieval_not_applicable' }
  | { kind: 'blocked', stage: LearnV2FormativeStage, guideReleased: false, reasonCode: LearnV2FormativeRejectionCode }

export function resolveFormativeStageReadiness(
  input: z.input<typeof learnSessionStageDeliveryStateSchema>,
  stage: LearnV2FormativeStage,
): LearnFormativeStageReadiness {
  const state = parseLearnContract(learnSessionStageDeliveryStateSchema, input)
  if (stage === 'retrieval') {
    if (state.retrievalApplicability === 'not_applicable_no_prior_teaching') {
      return { kind: 'not_applicable', stage, guideReleased: false, reasonCode: 'retrieval_not_applicable' }
    }
    if (state.retrievalApplicability === 'retrieval_target_unknown') {
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'retrieval_target_unknown' }
    }
    if (state.retrievalApplicability === 'retrieval_evidence_unavailable') {
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'retrieval_evidence_unavailable' }
    }
  }
  if (state.activeTestOpen) {
    return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'guide_withheld_test_open' }
  }
  const entry = state.stages[stage]
  switch (entry.status) {
    case 'not_applicable':
      return { kind: 'not_applicable', stage, guideReleased: false, reasonCode: 'retrieval_not_applicable' }
    case 'blocked_unknown_target':
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'retrieval_target_unknown' }
    case 'withheld_test_open':
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'guide_withheld_test_open' }
    case 'pending_delivery':
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'stage_not_delivered' }
    case 'awaiting_application_seal':
      return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'application_not_sealed' }
    case 'delivered_awaiting_response':
      return { kind: 'ready_for_response', stage, guideReleased: false }
    case 'response_accepted_guide_released':
      if (stage === 'teach_back' && !state.applicationSealed) {
        return { kind: 'blocked', stage, guideReleased: false, reasonCode: 'application_not_sealed' }
      }
      return {
        kind: 'guide_released',
        stage,
        guideReleased: true,
        feedbackMode: 'reference_comparison',
        evaluationStatus: 'not_evaluated',
      }
  }
}

export function canReleaseSurfaceAtStage(
  surfaceRole: LearnTeachingSurfaceRole,
  input: z.input<typeof learnSessionStageDeliveryStateSchema>,
): { allowed: true } | { allowed: false, reasonCode: 'test_open' | 'not_delivered' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable' | 'unavailable' } {
  const state = parseLearnContract(learnSessionStageDeliveryStateSchema, input)
  if (state.activeTestOpen) {
    return { allowed: false, reasonCode: 'test_open' }
  }
  switch (surfaceRole) {
    case 'retrieval_prompt':
      if (state.retrievalApplicability === 'not_applicable_no_prior_teaching') return { allowed: false, reasonCode: 'unavailable' }
      if (state.retrievalApplicability === 'retrieval_target_unknown') return { allowed: false, reasonCode: 'retrieval_target_unknown' }
      if (state.retrievalApplicability === 'retrieval_evidence_unavailable') return { allowed: false, reasonCode: 'retrieval_evidence_unavailable' }
      return { allowed: true }
    case 'retrieval_guide': {
      const readiness = resolveFormativeStageReadiness(state, 'retrieval')
      if (readiness.kind === 'guide_released') return { allowed: true }
      if (readiness.kind === 'blocked' && readiness.reasonCode === 'retrieval_target_unknown') return { allowed: false, reasonCode: 'retrieval_target_unknown' }
      if (readiness.kind === 'blocked' && readiness.reasonCode === 'retrieval_evidence_unavailable') return { allowed: false, reasonCode: 'retrieval_evidence_unavailable' }
      return { allowed: false, reasonCode: 'not_delivered' }
    }
    case 'prediction_guide':
      return resolveFormativeStageReadiness(state, 'prediction').kind === 'guide_released'
        ? { allowed: true }
        : { allowed: false, reasonCode: 'not_delivered' }
    case 'practice_guide':
      return resolveFormativeStageReadiness(state, 'practice').kind === 'guide_released'
        ? { allowed: true }
        : { allowed: false, reasonCode: 'not_delivered' }
    case 'teach_back_guide':
      if (!state.applicationSealed) return { allowed: false, reasonCode: 'not_delivered' }
      return resolveFormativeStageReadiness(state, 'teach_back').kind === 'guide_released'
        ? { allowed: true }
        : { allowed: false, reasonCode: 'not_delivered' }
    case 'prediction_prompt':
    case 'explanation_body':
    case 'worked_example_body':
    case 'practice_prompt':
    case 'independent_application_prompt':
    case 'teach_back_prompt':
      return { allowed: true }
  }
}
