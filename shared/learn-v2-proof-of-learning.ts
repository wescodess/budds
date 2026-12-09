import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  ADAPTIVE_MISCONCEPTION_TAGS,
  type AdaptiveMisconceptionTag,
} from './adaptive-controlled-feedback'
import {
  LEARN_CONCEPT_DEPTHS,
  LEARN_CONCEPT_MAPPING_RELATIONS,
  LEARN_CONCEPT_MAPPING_STATES,
  LEARN_CONCEPT_STATUSES,
  LEARN_CONCEPT_SUBJECT_KINDS,
  LEARN_CONCEPT_SUPPORT_MODES,
  LEARN_CONCEPT_TRANSFER_DEMANDS,
  learnConceptDepthSchema,
  learnConceptDepthValidator,
  learnConceptMappingRelationSchema,
  learnConceptMappingRelationValidator,
  learnConceptMappingStateSchema,
  learnConceptMappingStateValidator,
  learnConceptStatusValidator,
  learnConceptSubjectKindSchema,
  learnConceptSubjectKindValidator,
  learnConceptSupportModeSchema,
  learnConceptSupportModeValidator,
  learnConceptTransferDemandSchema,
  learnConceptTransferDemandValidator,
} from './learn-concept-identity'
import {
  LEARN_EXPLICIT_PACE_VALUES,
  LEARN_EXPLICIT_PREFERENCE_KEYS,
  LEARN_EXPLICIT_PREFERENCE_STATES,
  LEARN_KNOWLEDGE_DIRECTIONS,
  LEARN_KNOWLEDGE_UNCERTAINTY_STATES,
  LEARN_LEARNER_MODEL_DISPUTE_LAYERS,
  LEARN_LEARNER_MODEL_LIMITS,
  LEARN_SUPPORT_AVAILABILITY_STATES,
  learnExampleInterestSchema,
  learnExplicitPaceSchema,
  learnExplicitPaceValidator,
  learnExplicitPreferenceKeySchema,
  learnExplicitPreferenceKeyValidator,
  learnExplicitPreferenceStateSchema,
  learnExplicitPreferenceStateValidator,
  learnKnowledgeDirectionSchema,
  learnKnowledgeDirectionValidator,
  learnKnowledgeUncertaintySchema,
  learnKnowledgeUncertaintyValidator,
  learnLearnerModelDisputeLayerValidator,
  learnSupportAvailabilitySchema,
  learnSupportAvailabilityValidator,
} from './learn-v2-learner-model'
import {
  LEARN_MASTERY_LADDER_AVAILABILITIES,
  LEARN_MASTERY_LADDER_RUNGS,
  learnMasteryLadderAvailabilitySchema,
  learnMasteryLadderAvailabilityValidator,
  learnMasteryLadderRungSchema,
  learnMasteryLadderRungValidator,
} from './learn-v2-mastery-ladder'
import {
  learnCodeSchema,
  learnIdSchema,
  learnTimestampSchema,
} from './learn-v2-responses'

export const LEARN_V2_PROOF_OF_LEARNING_VERSION = 'learn-v2.proof-of-learning.v1' as const

export const LEARN_PROOF_OF_LEARNING_LIMITS = Object.freeze({
  defaultIndexItems: 16,
  maxIndexItems: 32,
  maxSupportConceptItems: 32,
  maxOpenDisputes: 32,
  maxConceptMappingSummaries: 16,
  maxExcerptCodeUnits: 1_200,
  maxPromptSummaryCodeUnits: 240,
  maxEvidenceDates: 8,
  staleThresholdDays: 30,
  staleThresholdMs: 30 * 24 * 60 * 60 * 1000,
  historicalStaleThresholdDays: 90,
  historicalStaleThresholdMs: 90 * 24 * 60 * 60 * 1000,
  supportObservationWindowDays: LEARN_LEARNER_MODEL_LIMITS.supportWindowDays,
  maxSupportObservationsPerConcept: LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations,
} as const)

export const PROOF_UNAVAILABLE_REASONS = Object.freeze([
  'open_check',
  'open_dispute',
  'source_removed',
  'no_t0_source',
  'body_purged_verdict_intact',
  'sparse_unpaired',
  'stale',
  'model_paused',
] as const)

export const KNOWLEDGE_FRESHNESS_BUCKETS = Object.freeze([
  'within_30_days',
  'over_30_days',
  'over_90_days',
  'none',
] as const)

export const PROOF_CHECK_KINDS = Object.freeze([
  'calibration',
  'independent_application',
  'retained_transfer',
  'measurement_cold',
  'measurement_delayed',
  'practice',
] as const)

export const OPEN_CHECK_KINDS = Object.freeze([
  'calibration',
  'independent_application',
  'retained_transfer',
  'measurement_cold',
  'measurement_delayed',
] as const)

export const PROOF_CHECK_VERDICT_LABELS = Object.freeze([
  'passed',
  'did_not_meet_criteria',
  'sealed_pending',
  'recorded',
] as const)

export const PROOF_BODY_STATUSES = Object.freeze([
  'available',
  'purged',
  'unavailable',
] as const)

export const PROOF_ASSISTANCE_LABELS = Object.freeze([
  'unassisted',
  'assisted',
  'unknown',
] as const)

export const SUPPORT_SIGNAL_LEVELS = Object.freeze([
  'elevated',
  'typical',
  'insufficient_evidence',
  'withheld',
] as const)

export const CONFIDENCE_CALIBRATION_LABELS = Object.freeze([
  'tends_higher',
  'tends_lower',
  'broadly_aligned',
  'insufficient_evidence',
  'withheld',
] as const)

export const SUPPORT_UNAVAILABLE_REASONS = Object.freeze([
  'model_paused',
  'open_dispute',
  'authority_fence',
  'open_check',
  'feature_disabled',
] as const)

export const FRESH_CONCEPT_CHECK_UNAVAILABLE_REASONS = Object.freeze([
  'open_check_exists',
  'teaching_gap_not_met',
  'no_unseen_inventory',
  'no_t0_source',
  'source_removed',
  'capability_not_approved',
  'feature_disabled',
] as const)

export const PREFERENCE_EFFECTIVE_SOURCES = Object.freeze([
  'thread_override',
  'owner_profile',
  'disabled_by_thread',
  'none',
] as const)

export const MAPPING_SUMMARY_STATUSES = Object.freeze([
  'approved',
  'suggested',
  'disputed',
  'revoked',
  'unmapped',
] as const)

export const PROOF_OF_LEARNING_DISABLED_RESPONSE = Object.freeze({
  version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
  status: 'disabled' as const,
  reasonCodes: ['disabled' as const],
})

// ============================================================================
// Convex Validators (strictly closed; ZERO v.any())
// ============================================================================

export const proofUnavailableReasonValidator = v.union(
  v.literal('open_check'),
  v.literal('open_dispute'),
  v.literal('source_removed'),
  v.literal('no_t0_source'),
  v.literal('body_purged_verdict_intact'),
  v.literal('sparse_unpaired'),
  v.literal('stale'),
  v.literal('model_paused'),
)

export const knowledgeFreshnessBucketValidator = v.union(
  v.literal('within_30_days'),
  v.literal('over_30_days'),
  v.literal('over_90_days'),
  v.literal('none'),
)

export const proofCheckKindValidator = v.union(
  v.literal('calibration'),
  v.literal('independent_application'),
  v.literal('retained_transfer'),
  v.literal('measurement_cold'),
  v.literal('measurement_delayed'),
  v.literal('practice'),
)

export const openCheckKindValidator = v.union(
  v.literal('calibration'),
  v.literal('independent_application'),
  v.literal('retained_transfer'),
  v.literal('measurement_cold'),
  v.literal('measurement_delayed'),
)

export const proofCheckVerdictLabelValidator = v.union(
  v.literal('passed'),
  v.literal('did_not_meet_criteria'),
  v.literal('sealed_pending'),
  v.literal('recorded'),
)

export const proofBodyStatusValidator = v.union(
  v.literal('available'),
  v.literal('purged'),
  v.literal('unavailable'),
)

export const proofAssistanceLabelValidator = v.union(
  v.literal('unassisted'),
  v.literal('assisted'),
  v.literal('unknown'),
)

export const supportSignalLevelValidator = v.union(
  v.literal('elevated'),
  v.literal('typical'),
  v.literal('insufficient_evidence'),
  v.literal('withheld'),
)

export const confidenceCalibrationLabelValidator = v.union(
  v.literal('tends_higher'),
  v.literal('tends_lower'),
  v.literal('broadly_aligned'),
  v.literal('insufficient_evidence'),
  v.literal('withheld'),
)

export const supportUnavailableReasonValidator = v.union(
  v.literal('model_paused'),
  v.literal('open_dispute'),
  v.literal('authority_fence'),
  v.literal('open_check'),
  v.literal('feature_disabled'),
)

export const freshConceptCheckUnavailableReasonValidator = v.union(
  v.literal('open_check_exists'),
  v.literal('teaching_gap_not_met'),
  v.literal('no_unseen_inventory'),
  v.literal('no_t0_source'),
  v.literal('source_removed'),
  v.literal('capability_not_approved'),
  v.literal('feature_disabled'),
)

export const preferenceEffectiveSourceValidator = v.union(
  v.literal('thread_override'),
  v.literal('owner_profile'),
  v.literal('disabled_by_thread'),
  v.literal('none'),
)

export const mappingSummaryStatusValidator = v.union(
  v.literal('approved'),
  v.literal('suggested'),
  v.literal('disputed'),
  v.literal('revoked'),
  v.literal('unmapped'),
)

export const adaptiveMisconceptionTagValidator = v.union(
  v.literal('missing_required_step'),
  v.literal('unsupported_claim'),
  v.literal('confused_concepts'),
  v.literal('incorrect_sequence'),
  v.literal('scope_overgeneralization'),
  v.literal('incomplete_transfer'),
  v.literal('calculation_or_unit_error'),
  v.literal('evidence_mismatch'),
)

export const proofOfLearningDisabledResponseValidator = v.object({
  version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: v.literal('disabled'),
  reasonCodes: v.array(v.literal('disabled')),
})

export const proofVoidContextValidator = v.object({
  learningVoidId: v.id('learningVoids'),
  voidTitle: v.string(),
  objectiveId: v.union(v.id('learnObjectives'), v.null()),
  objectiveTitle: v.union(v.string(), v.null()),
})

export const howYoureLearningIndexItemValidator = v.object({
  targetKey: v.string(),
  conceptId: v.id('learnConcepts'),
  title: v.string(),
  capabilityId: v.id('learnConceptCapabilities'),
  capabilityTitle: v.string(),
  ladderRung: learnMasteryLadderRungValidator,
  knowledgeUncertainty: learnKnowledgeUncertaintyValidator,
  lastEvidenceAtUtcMs: v.union(v.number(), v.null()),
  lastEvidenceUtcDate: v.union(v.string(), v.null()),
  badges: v.object({
    hasOpenCheck: v.boolean(),
    hasOpenDispute: v.boolean(),
    proofUnavailableReason: v.union(proofUnavailableReasonValidator, v.null()),
    sourceRemoved: v.boolean(),
    t2Only: v.boolean(),
    bodyPurgedVerdictIntact: v.boolean(),
    isStale: v.boolean(),
  }),
  voidContext: v.union(proofVoidContextValidator, v.null()),
})

export const howYoureLearningIndexResponsePayloadValidator = v.object({
  version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: v.literal('ok'),
  modelEnabled: v.boolean(),
  hasOpenDisputes: v.boolean(),
  items: v.array(howYoureLearningIndexItemValidator),
  hasMore: v.boolean(),
  asOfUtcMs: v.number(),
})

export const howYoureLearningIndexResponseValidator = v.union(
  proofOfLearningDisabledResponseValidator,
  howYoureLearningIndexResponsePayloadValidator,
)

export const proofOpenCheckNavigationValidator = v.object({
  isOpen: v.boolean(),
  assessmentOpportunityId: v.union(v.id('learnAssessmentOpportunities'), v.null()),
  learningVoidId: v.union(v.id('learningVoids'), v.null()),
  objectiveId: v.union(v.id('learnObjectives'), v.null()),
  studySessionId: v.union(v.id('studySessions'), v.null()),
  threadId: v.union(v.id('learningThreads'), v.null()),
  checkKind: v.union(openCheckKindValidator, v.null()),
  dueAtUtcMs: v.union(v.number(), v.null()),
  closeAtUtcMs: v.union(v.number(), v.null()),
})

export const proofWorkExcerptValidator = v.object({
  role: v.union(v.literal('cold'), v.literal('later')),
  submissionId: v.id('learnResponses'),
  acceptedAtUtcMs: v.number(),
  utcDate: v.string(),
  checkKind: proofCheckKindValidator,
  assistanceLabel: proofAssistanceLabelValidator,
  verdict: proofCheckVerdictLabelValidator,
  bodyStatus: proofBodyStatusValidator,
  promptSummary: v.union(v.string(), v.null()),
  responseExcerpt: v.union(v.string(), v.null()),
  sealed: v.literal(true),
  deliveryGrantVerified: v.literal(true),
})

export const proofVerdictIntactSummaryValidator = v.object({
  coldVerdict: v.union(proofCheckVerdictLabelValidator, v.null()),
  coldAcceptedAtUtcMs: v.union(v.number(), v.null()),
  coldUtcDate: v.union(v.string(), v.null()),
  laterVerdict: v.union(proofCheckVerdictLabelValidator, v.null()),
  laterAcceptedAtUtcMs: v.union(v.number(), v.null()),
  laterUtcDate: v.union(v.string(), v.null()),
})

export const proofOpenDisputeItemValidator = v.object({
  disputeEventId: v.id('learnLearnerModelEvents'),
  targetKey: v.union(v.string(), v.null()),
  conceptTitle: v.union(v.string(), v.null()),
  disputeLayer: learnLearnerModelDisputeLayerValidator,
  reasonCode: v.string(),
  disputedSubmissionId: v.union(v.id('learnResponses'), v.null()),
  createdAtUtcMs: v.number(),
  utcDate: v.string(),
})

export const conceptProofDetailPayloadValidator = v.object({
  version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: v.literal('ok'),
  targetKey: v.string(),
  concept: v.object({
    conceptId: v.id('learnConcepts'),
    title: v.string(),
    canonicalDefinition: v.string(),
    status: learnConceptStatusValidator,
    currentRevision: v.number(),
  }),
  capability: v.object({
    capabilityId: v.id('learnConceptCapabilities'),
    title: v.string(),
    coverageSummary: v.string(),
    depth: learnConceptDepthValidator,
    transferDemand: learnConceptTransferDemandValidator,
    permittedSupport: learnConceptSupportModeValidator,
  }),
  mapping: v.object({
    status: mappingSummaryStatusValidator,
    approvedMappingCount: v.number(),
    disputedMappingCount: v.number(),
    primaryMappingId: v.union(v.id('learnConceptMappings'), v.null()),
    primaryMappingRevision: v.union(v.number(), v.null()),
    learningVoidId: v.union(v.id('learningVoids'), v.null()),
    voidTitle: v.union(v.string(), v.null()),
    objectiveId: v.union(v.id('learnObjectives'), v.null()),
    objectiveTitle: v.union(v.string(), v.null()),
  }),
  sourceLineage: v.object({
    hasT0Source: v.boolean(),
    sourceRemoved: v.boolean(),
    t2Only: v.boolean(),
    sourceRemovedAtUtcMs: v.union(v.number(), v.null()),
    sourceRemovedUtcDate: v.union(v.string(), v.null()),
  }),
  masteryLadder: v.object({
    rung: learnMasteryLadderRungValidator,
    liveReadiness: v.boolean(),
    availability: learnMasteryLadderAvailabilityValidator,
    practisingAtUtcMs: v.union(v.number(), v.null()),
    practisingUtcDate: v.union(v.string(), v.null()),
    independentPassDatesUtcMs: v.array(v.number()),
    independentPassUtcDates: v.array(v.string()),
    independentAttainedAtUtcMs: v.union(v.number(), v.null()),
    independentAttainedUtcDate: v.union(v.string(), v.null()),
    retainedPassDatesUtcMs: v.array(v.number()),
    retainedPassUtcDates: v.array(v.string()),
    retainedAttainedAtUtcMs: v.union(v.number(), v.null()),
    retainedAttainedUtcDate: v.union(v.string(), v.null()),
    lastVerifiedResultAtUtcMs: v.union(v.number(), v.null()),
    lastVerifiedResultUtcDate: v.union(v.string(), v.null()),
    revokedAtUtcMs: v.union(v.number(), v.null()),
    revokedUtcDate: v.union(v.string(), v.null()),
    nextRetainedWindowAtUtcMs: v.union(v.number(), v.null()),
    nextRetainedWindowUtcDate: v.union(v.string(), v.null()),
  }),
  knowledgeEstimate: v.object({
    uncertainty: learnKnowledgeUncertaintyValidator,
    direction: learnKnowledgeDirectionValidator,
    freshnessBucket: knowledgeFreshnessBucketValidator,
    latestEvidenceAtUtcMs: v.union(v.number(), v.null()),
    latestEvidenceUtcDate: v.union(v.string(), v.null()),
    withheldByOpenDispute: v.boolean(),
    withheldByModelPaused: v.boolean(),
    withheldByOpenCheck: v.boolean(),
  }),
  openCheck: proofOpenCheckNavigationValidator,
  proofComparison: v.object({
    availability: v.union(v.literal('available'), v.literal('unavailable')),
    unavailableReason: v.union(proofUnavailableReasonValidator, v.null()),
    secondaryReasons: v.array(proofUnavailableReasonValidator),
    coldWork: v.union(proofWorkExcerptValidator, v.null()),
    laterWork: v.union(proofWorkExcerptValidator, v.null()),
    verdictIntactSummary: v.union(proofVerdictIntactSummaryValidator, v.null()),
  }),
  openDisputes: v.array(proofOpenDisputeItemValidator),
  modelStateRevision: v.number(),
  asOfUtcMs: v.number(),
})

export const conceptProofDetailResponseValidator = v.union(
  proofOfLearningDisabledResponseValidator,
  conceptProofDetailPayloadValidator,
)

export const supportObservationConceptItemValidator = v.object({
  targetKey: v.string(),
  conceptId: v.id('learnConcepts'),
  conceptTitle: v.string(),
  capabilityId: v.id('learnConceptCapabilities'),
  capabilityTitle: v.string(),
  voidTitle: v.union(v.string(), v.null()),
  availability: learnSupportAvailabilityValidator,
  unavailableReason: v.union(supportUnavailableReasonValidator, v.null()),
  helpDependence: supportSignalLevelValidator,
  errorPatternSignal: supportSignalLevelValidator,
  recurringMisconceptionTags: v.array(adaptiveMisconceptionTagValidator),
  confidenceCalibration: confidenceCalibrationLabelValidator,
  observationCount: v.number(),
  confidenceCheckCount: v.number(),
  hasOpenDispute: v.boolean(),
  asOfUtcMs: v.number(),
})

export const supportObservationsViewPayloadValidator = v.object({
  version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: v.literal('ok'),
  modelEnabled: v.boolean(),
  availability: learnSupportAvailabilityValidator,
  unavailableReason: v.union(supportUnavailableReasonValidator, v.null()),
  supportResetEpoch: v.number(),
  stateRevision: v.number(),
  observationWindowDays: v.literal(LEARN_LEARNER_MODEL_LIMITS.supportWindowDays),
  maxObservationsPerConcept: v.literal(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  items: v.array(supportObservationConceptItemValidator),
  hasMoreItems: v.boolean(),
  openDisputes: v.array(proofOpenDisputeItemValidator),
  hasMoreOpenDisputes: v.boolean(),
  asOfUtcMs: v.number(),
})

export const supportObservationsViewResponseValidator = v.union(
  proofOfLearningDisabledResponseValidator,
  supportObservationsViewPayloadValidator,
)

export const preferenceControlEntryValidator = v.object({
  key: learnExplicitPreferenceKeyValidator,
  ownerState: v.union(learnExplicitPreferenceStateValidator, v.literal('unset')),
  ownerRevision: v.number(),
  effectiveSource: preferenceEffectiveSourceValidator,
  cataloguePreferenceId: v.union(v.string(), v.null()),
  paceValue: v.union(learnExplicitPaceValidator, v.null()),
  exampleInterests: v.array(v.string()),
  threadOverrideValue: v.union(v.string(), v.null()),
  threadOverrideState: v.union(v.literal('active'), v.literal('disabled'), v.literal('unset')),
  threadOverrideRevision: v.union(v.number(), v.null()),
  canEdit: v.literal(true),
  canDisable: v.boolean(),
  canClear: v.boolean(),
  updatedAtUtcMs: v.union(v.number(), v.null()),
})

export const conceptMappingControlSummaryValidator = v.object({
  mappingId: v.id('learnConceptMappings'),
  conceptId: v.id('learnConcepts'),
  conceptTitle: v.string(),
  capabilityId: v.id('learnConceptCapabilities'),
  capabilityTitle: v.string(),
  subjectKind: learnConceptSubjectKindValidator,
  relation: learnConceptMappingRelationValidator,
  state: learnConceptMappingStateValidator,
  mappingRevision: v.number(),
  learningVoidId: v.union(v.id('learningVoids'), v.null()),
  voidTitle: v.union(v.string(), v.null()),
  objectiveId: v.union(v.id('learnObjectives'), v.null()),
  objectiveTitle: v.union(v.string(), v.null()),
  updatedAtUtcMs: v.number(),
  utcDate: v.string(),
})

export const preferencesAndControlsViewPayloadValidator = v.object({
  version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: v.literal('ok'),
  modelControlState: v.object({
    materialized: v.boolean(),
    enabled: v.boolean(),
    stateRevision: v.number(),
    useEpoch: v.number(),
    knowledgeResetEpoch: v.number(),
    supportResetEpoch: v.number(),
    authorityFenceActive: v.boolean(),
    disabledAtUtcMs: v.union(v.number(), v.null()),
    disabledUtcDate: v.union(v.string(), v.null()),
    reenabledAtUtcMs: v.union(v.number(), v.null()),
    reenabledUtcDate: v.union(v.string(), v.null()),
  }),
  scope: v.object({
    learningVoidId: v.union(v.id('learningVoids'), v.null()),
    threadId: v.union(v.id('learningThreads'), v.null()),
  }),
  preferences: v.array(preferenceControlEntryValidator),
  openDisputes: v.object({
    count: v.number(),
    hasMore: v.boolean(),
    items: v.array(proofOpenDisputeItemValidator),
  }),
  conceptMappings: v.object({
    approvedCount: v.number(),
    suggestedCount: v.number(),
    disputedCount: v.number(),
    hasMore: v.boolean(),
    items: v.array(conceptMappingControlSummaryValidator),
  }),
  asOfUtcMs: v.number(),
})

export const preferencesAndControlsViewResponseValidator = v.union(
  proofOfLearningDisabledResponseValidator,
  preferencesAndControlsViewPayloadValidator,
)

export const freshConceptCheckHandoffValidator = v.object({
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  ladderRung: learnMasteryLadderRungValidator,
  nextCheckKind: v.union(v.literal('independent_application'), v.literal('retained_transfer')),
})

export const freshConceptCheckResultPayloadValidator = v.union(
  v.object({
    version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
    status: v.literal('eligible'),
    conceptId: v.id('learnConcepts'),
    capabilityId: v.id('learnConceptCapabilities'),
    handoff: freshConceptCheckHandoffValidator,
    asOfUtcMs: v.number(),
  }),
  v.object({
    version: v.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
    status: v.literal('unavailable'),
    conceptId: v.id('learnConcepts'),
    capabilityId: v.id('learnConceptCapabilities'),
    reasonCode: freshConceptCheckUnavailableReasonValidator,
    earliestEligibleAtUtcMs: v.union(v.number(), v.null()),
    earliestEligibleUtcDate: v.union(v.string(), v.null()),
    openCheck: v.union(proofOpenCheckNavigationValidator, v.null()),
    asOfUtcMs: v.number(),
  }),
)

export const freshConceptCheckResponseValidator = v.union(
  proofOfLearningDisabledResponseValidator,
  freshConceptCheckResultPayloadValidator,
)

// ============================================================================
// Closed Zod Schemas (strictObject + invariant refinements)
// ============================================================================

const utcDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected YYYY-MM-DD UTC date')
const noControlChars = (value: string) => !/[\p{Cc}\p{Cf}]/u.test(value)

function safeTextSchema(max: number) {
  return z.string()
    .min(1)
    .max(max)
    .refine(noControlChars, 'Text contains prohibited control or format characters')
}

export const proofUnavailableReasonSchema = z.enum(PROOF_UNAVAILABLE_REASONS)
export const knowledgeFreshnessBucketSchema = z.enum(KNOWLEDGE_FRESHNESS_BUCKETS)
export const proofCheckKindSchema = z.enum(PROOF_CHECK_KINDS)
export const openCheckKindSchema = z.enum(OPEN_CHECK_KINDS)
export const proofCheckVerdictLabelSchema = z.enum(PROOF_CHECK_VERDICT_LABELS)
export const proofBodyStatusSchema = z.enum(PROOF_BODY_STATUSES)
export const proofAssistanceLabelSchema = z.enum(PROOF_ASSISTANCE_LABELS)
export const supportSignalLevelSchema = z.enum(SUPPORT_SIGNAL_LEVELS)
export const confidenceCalibrationLabelSchema = z.enum(CONFIDENCE_CALIBRATION_LABELS)
export const supportUnavailableReasonSchema = z.enum(SUPPORT_UNAVAILABLE_REASONS)
export const freshConceptCheckUnavailableReasonSchema = z.enum(FRESH_CONCEPT_CHECK_UNAVAILABLE_REASONS)
export const preferenceEffectiveSourceSchema = z.enum(PREFERENCE_EFFECTIVE_SOURCES)
export const mappingSummaryStatusSchema = z.enum(MAPPING_SUMMARY_STATUSES)
export const adaptiveMisconceptionTagSchema = z.enum(ADAPTIVE_MISCONCEPTION_TAGS)
export const disputeLayerSchema = z.enum(LEARN_LEARNER_MODEL_DISPUTE_LAYERS)
const learnConceptStatusSchema = z.enum(LEARN_CONCEPT_STATUSES)

export const proofOfLearningDisabledResponseSchema = z.strictObject({
  version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: z.literal('disabled'),
  reasonCodes: z.tuple([z.literal('disabled')]),
})

export const proofVoidContextSchema = z.strictObject({
  learningVoidId: learnIdSchema<'learningVoids'>(),
  voidTitle: safeTextSchema(300),
  objectiveId: learnIdSchema<'learnObjectives'>().nullable(),
  objectiveTitle: safeTextSchema(300).nullable(),
})

export const howYoureLearningIndexItemSchema = z.strictObject({
  targetKey: safeTextSchema(200),
  conceptId: learnIdSchema<'learnConcepts'>(),
  title: safeTextSchema(300),
  capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  capabilityTitle: safeTextSchema(300),
  ladderRung: learnMasteryLadderRungSchema,
  knowledgeUncertainty: learnKnowledgeUncertaintySchema,
  lastEvidenceAtUtcMs: learnTimestampSchema.nullable(),
  lastEvidenceUtcDate: utcDateSchema.nullable(),
  badges: z.strictObject({
    hasOpenCheck: z.boolean(),
    hasOpenDispute: z.boolean(),
    proofUnavailableReason: proofUnavailableReasonSchema.nullable(),
    sourceRemoved: z.boolean(),
    t2Only: z.boolean(),
    bodyPurgedVerdictIntact: z.boolean(),
    isStale: z.boolean(),
  }),
  voidContext: proofVoidContextSchema.nullable(),
})

export const howYoureLearningIndexResponsePayloadSchema = z.strictObject({
  version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: z.literal('ok'),
  modelEnabled: z.boolean(),
  hasOpenDisputes: z.boolean(),
  items: z.array(howYoureLearningIndexItemSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxIndexItems),
  hasMore: z.boolean(),
  asOfUtcMs: learnTimestampSchema,
})

export const proofOpenCheckNavigationSchema = z.strictObject({
  isOpen: z.boolean(),
  assessmentOpportunityId: learnIdSchema<'learnAssessmentOpportunities'>().nullable(),
  learningVoidId: learnIdSchema<'learningVoids'>().nullable(),
  objectiveId: learnIdSchema<'learnObjectives'>().nullable(),
  studySessionId: learnIdSchema<'studySessions'>().nullable(),
  threadId: learnIdSchema<'learningThreads'>().nullable(),
  checkKind: openCheckKindSchema.nullable(),
  dueAtUtcMs: learnTimestampSchema.nullable(),
  closeAtUtcMs: learnTimestampSchema.nullable(),
})

export const proofWorkExcerptSchema = z.strictObject({
  role: z.enum(['cold', 'later']),
  submissionId: learnIdSchema<'learnResponses'>(),
  acceptedAtUtcMs: learnTimestampSchema,
  utcDate: utcDateSchema,
  checkKind: proofCheckKindSchema,
  assistanceLabel: proofAssistanceLabelSchema,
  verdict: proofCheckVerdictLabelSchema,
  bodyStatus: proofBodyStatusSchema,
  promptSummary: safeTextSchema(LEARN_PROOF_OF_LEARNING_LIMITS.maxPromptSummaryCodeUnits).nullable(),
  responseExcerpt: safeTextSchema(LEARN_PROOF_OF_LEARNING_LIMITS.maxExcerptCodeUnits).nullable(),
  sealed: z.literal(true),
  deliveryGrantVerified: z.literal(true),
}).superRefine((value, ctx) => {
  if (value.bodyStatus !== 'available' && value.responseExcerpt !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['responseExcerpt'],
      message: 'Non-available body status must not include a response excerpt',
    })
  }
})

export const proofVerdictIntactSummarySchema = z.strictObject({
  coldVerdict: proofCheckVerdictLabelSchema.nullable(),
  coldAcceptedAtUtcMs: learnTimestampSchema.nullable(),
  coldUtcDate: utcDateSchema.nullable(),
  laterVerdict: proofCheckVerdictLabelSchema.nullable(),
  laterAcceptedAtUtcMs: learnTimestampSchema.nullable(),
  laterUtcDate: utcDateSchema.nullable(),
})

export const proofOpenDisputeItemSchema = z.strictObject({
  disputeEventId: learnIdSchema<'learnLearnerModelEvents'>(),
  targetKey: safeTextSchema(200).nullable(),
  conceptTitle: safeTextSchema(300).nullable(),
  disputeLayer: disputeLayerSchema,
  reasonCode: learnCodeSchema,
  disputedSubmissionId: learnIdSchema<'learnResponses'>().nullable(),
  createdAtUtcMs: learnTimestampSchema,
  utcDate: utcDateSchema,
})

export const conceptProofDetailPayloadSchema = z.strictObject({
  version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: z.literal('ok'),
  targetKey: safeTextSchema(200),
  concept: z.strictObject({
    conceptId: learnIdSchema<'learnConcepts'>(),
    title: safeTextSchema(300),
    canonicalDefinition: safeTextSchema(1_000),
    status: learnConceptStatusSchema,
    currentRevision: z.number().int().min(1),
  }),
  capability: z.strictObject({
    capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
    title: safeTextSchema(300),
    coverageSummary: safeTextSchema(500),
    depth: learnConceptDepthSchema,
    transferDemand: learnConceptTransferDemandSchema,
    permittedSupport: learnConceptSupportModeSchema,
  }),
  mapping: z.strictObject({
    status: mappingSummaryStatusSchema,
    approvedMappingCount: z.number().int().nonnegative(),
    disputedMappingCount: z.number().int().nonnegative(),
    primaryMappingId: learnIdSchema<'learnConceptMappings'>().nullable(),
    primaryMappingRevision: z.number().int().min(1).nullable(),
    learningVoidId: learnIdSchema<'learningVoids'>().nullable(),
    voidTitle: safeTextSchema(300).nullable(),
    objectiveId: learnIdSchema<'learnObjectives'>().nullable(),
    objectiveTitle: safeTextSchema(300).nullable(),
  }),
  sourceLineage: z.strictObject({
    hasT0Source: z.boolean(),
    sourceRemoved: z.boolean(),
    t2Only: z.boolean(),
    sourceRemovedAtUtcMs: learnTimestampSchema.nullable(),
    sourceRemovedUtcDate: utcDateSchema.nullable(),
  }),
  masteryLadder: z.strictObject({
    rung: learnMasteryLadderRungSchema,
    liveReadiness: z.boolean(),
    availability: learnMasteryLadderAvailabilitySchema,
    practisingAtUtcMs: learnTimestampSchema.nullable(),
    practisingUtcDate: utcDateSchema.nullable(),
    independentPassDatesUtcMs: z.array(learnTimestampSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates),
    independentPassUtcDates: z.array(utcDateSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates),
    independentAttainedAtUtcMs: learnTimestampSchema.nullable(),
    independentAttainedUtcDate: utcDateSchema.nullable(),
    retainedPassDatesUtcMs: z.array(learnTimestampSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates),
    retainedPassUtcDates: z.array(utcDateSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxEvidenceDates),
    retainedAttainedAtUtcMs: learnTimestampSchema.nullable(),
    retainedAttainedUtcDate: utcDateSchema.nullable(),
    lastVerifiedResultAtUtcMs: learnTimestampSchema.nullable(),
    lastVerifiedResultUtcDate: utcDateSchema.nullable(),
    revokedAtUtcMs: learnTimestampSchema.nullable(),
    revokedUtcDate: utcDateSchema.nullable(),
    nextRetainedWindowAtUtcMs: learnTimestampSchema.nullable(),
    nextRetainedWindowUtcDate: utcDateSchema.nullable(),
  }),
  knowledgeEstimate: z.strictObject({
    uncertainty: learnKnowledgeUncertaintySchema,
    direction: learnKnowledgeDirectionSchema,
    freshnessBucket: knowledgeFreshnessBucketSchema,
    latestEvidenceAtUtcMs: learnTimestampSchema.nullable(),
    latestEvidenceUtcDate: utcDateSchema.nullable(),
    withheldByOpenDispute: z.boolean(),
    withheldByModelPaused: z.boolean(),
    withheldByOpenCheck: z.boolean(),
  }),
  openCheck: proofOpenCheckNavigationSchema,
  proofComparison: z.strictObject({
    availability: z.enum(['available', 'unavailable']),
    unavailableReason: proofUnavailableReasonSchema.nullable(),
    secondaryReasons: z.array(proofUnavailableReasonSchema).max(8),
    coldWork: proofWorkExcerptSchema.nullable(),
    laterWork: proofWorkExcerptSchema.nullable(),
    verdictIntactSummary: proofVerdictIntactSummarySchema.nullable(),
  }),
  openDisputes: z.array(proofOpenDisputeItemSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxOpenDisputes),
  modelStateRevision: z.number().int().nonnegative(),
  asOfUtcMs: learnTimestampSchema,
}).superRefine((value, ctx) => {
  // Only `ready` and unwithheld Knowledge estimates may emit a directional hint (#474).
  if (
    (value.knowledgeEstimate.uncertainty !== 'ready'
      || value.knowledgeEstimate.withheldByOpenCheck
      || value.knowledgeEstimate.withheldByOpenDispute
      || value.knowledgeEstimate.withheldByModelPaused)
    && value.knowledgeEstimate.direction !== 'none'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['knowledgeEstimate', 'direction'],
      message: 'Directional Knowledge hint is permitted only when ready and not withheld',
    })
  }
  // Open-check shield (#373): an open check MUST withhold prior responses and feedback.
  if (value.openCheck.isOpen) {
    if (value.proofComparison.availability !== 'unavailable' || value.proofComparison.unavailableReason !== 'open_check') {
      ctx.addIssue({
        code: 'custom',
        path: ['proofComparison', 'unavailableReason'],
        message: 'Open check must pause Proof of learning with unavailableReason=open_check',
      })
    }
    if (
      value.proofComparison.coldWork !== null
      || value.proofComparison.laterWork !== null
      || value.proofComparison.verdictIntactSummary !== null
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['proofComparison'],
        message: 'Open check must withhold prior cold/later work and verdicts',
      })
    }
  }
})

export const supportObservationConceptItemSchema = z.strictObject({
  targetKey: safeTextSchema(200),
  conceptId: learnIdSchema<'learnConcepts'>(),
  conceptTitle: safeTextSchema(300),
  capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  capabilityTitle: safeTextSchema(300),
  voidTitle: safeTextSchema(300).nullable(),
  availability: learnSupportAvailabilitySchema,
  unavailableReason: supportUnavailableReasonSchema.nullable(),
  helpDependence: supportSignalLevelSchema,
  errorPatternSignal: supportSignalLevelSchema,
  recurringMisconceptionTags: z.array(adaptiveMisconceptionTagSchema)
    .max(LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)
    .refine(tags => new Set(tags).size === tags.length, 'Duplicate recurring misconception tags'),
  confidenceCalibration: confidenceCalibrationLabelSchema,
  observationCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  confidenceCheckCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  hasOpenDispute: z.boolean(),
  asOfUtcMs: learnTimestampSchema,
}).superRefine((value, ctx) => {
  if (value.availability === 'unavailable' && value.recurringMisconceptionTags.length > 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['recurringMisconceptionTags'],
      message: 'Unavailable Support observation must not emit misconception tags',
    })
  }
})

export const supportObservationsViewPayloadSchema = z.strictObject({
  version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: z.literal('ok'),
  modelEnabled: z.boolean(),
  availability: learnSupportAvailabilitySchema,
  unavailableReason: supportUnavailableReasonSchema.nullable(),
  supportResetEpoch: z.number().int().nonnegative(),
  stateRevision: z.number().int().nonnegative(),
  observationWindowDays: z.literal(LEARN_LEARNER_MODEL_LIMITS.supportWindowDays),
  maxObservationsPerConcept: z.literal(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  items: z.array(supportObservationConceptItemSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxSupportConceptItems),
  hasMoreItems: z.boolean(),
  openDisputes: z.array(proofOpenDisputeItemSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxOpenDisputes),
  hasMoreOpenDisputes: z.boolean(),
  asOfUtcMs: learnTimestampSchema,
})

export const preferenceControlEntrySchema = z.strictObject({
  key: learnExplicitPreferenceKeySchema,
  ownerState: z.union([learnExplicitPreferenceStateSchema, z.literal('unset')]),
  ownerRevision: z.number().int().nonnegative(),
  effectiveSource: preferenceEffectiveSourceSchema,
  cataloguePreferenceId: safeTextSchema(128).nullable(),
  paceValue: learnExplicitPaceSchema.nullable(),
  exampleInterests: z.array(learnExampleInterestSchema).max(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests),
  threadOverrideValue: safeTextSchema(128).nullable(),
  threadOverrideState: z.enum(['active', 'disabled', 'unset']),
  threadOverrideRevision: z.number().int().nonnegative().nullable(),
  canEdit: z.literal(true),
  canDisable: z.boolean(),
  canClear: z.boolean(),
  updatedAtUtcMs: learnTimestampSchema.nullable(),
})

export const conceptMappingControlSummarySchema = z.strictObject({
  mappingId: learnIdSchema<'learnConceptMappings'>(),
  conceptId: learnIdSchema<'learnConcepts'>(),
  conceptTitle: safeTextSchema(300),
  capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  capabilityTitle: safeTextSchema(300),
  subjectKind: learnConceptSubjectKindSchema,
  relation: learnConceptMappingRelationSchema,
  state: learnConceptMappingStateSchema,
  mappingRevision: z.number().int().min(1),
  learningVoidId: learnIdSchema<'learningVoids'>().nullable(),
  voidTitle: safeTextSchema(300).nullable(),
  objectiveId: learnIdSchema<'learnObjectives'>().nullable(),
  objectiveTitle: safeTextSchema(300).nullable(),
  updatedAtUtcMs: learnTimestampSchema,
  utcDate: utcDateSchema,
})

export const preferencesAndControlsViewPayloadSchema = z.strictObject({
  version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
  status: z.literal('ok'),
  modelControlState: z.strictObject({
    materialized: z.boolean(),
    enabled: z.boolean(),
    stateRevision: z.number().int().nonnegative(),
    useEpoch: z.number().int().nonnegative(),
    knowledgeResetEpoch: z.number().int().nonnegative(),
    supportResetEpoch: z.number().int().nonnegative(),
    authorityFenceActive: z.boolean(),
    disabledAtUtcMs: learnTimestampSchema.nullable(),
    disabledUtcDate: utcDateSchema.nullable(),
    reenabledAtUtcMs: learnTimestampSchema.nullable(),
    reenabledUtcDate: utcDateSchema.nullable(),
  }),
  scope: z.strictObject({
    learningVoidId: learnIdSchema<'learningVoids'>().nullable(),
    threadId: learnIdSchema<'learningThreads'>().nullable(),
  }),
  preferences: z.array(preferenceControlEntrySchema).length(LEARN_EXPLICIT_PREFERENCE_KEYS.length),
  openDisputes: z.strictObject({
    count: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    items: z.array(proofOpenDisputeItemSchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxOpenDisputes),
  }),
  conceptMappings: z.strictObject({
    approvedCount: z.number().int().nonnegative(),
    suggestedCount: z.number().int().nonnegative(),
    disputedCount: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    items: z.array(conceptMappingControlSummarySchema).max(LEARN_PROOF_OF_LEARNING_LIMITS.maxConceptMappingSummaries),
  }),
  asOfUtcMs: learnTimestampSchema,
})

export const freshConceptCheckHandoffSchema = z.strictObject({
  learningVoidId: learnIdSchema<'learningVoids'>(),
  blueprintRevisionId: learnIdSchema<'learnBlueprintRevisions'>(),
  objectiveId: learnIdSchema<'learnObjectives'>(),
  ladderRung: learnMasteryLadderRungSchema,
  nextCheckKind: z.enum(['independent_application', 'retained_transfer']),
})

export const freshConceptCheckResultPayloadSchema = z.discriminatedUnion('status', [
  z.strictObject({
    version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
    status: z.literal('eligible'),
    conceptId: learnIdSchema<'learnConcepts'>(),
    capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
    handoff: freshConceptCheckHandoffSchema,
    asOfUtcMs: learnTimestampSchema,
  }),
  z.strictObject({
    version: z.literal(LEARN_V2_PROOF_OF_LEARNING_VERSION),
    status: z.literal('unavailable'),
    conceptId: learnIdSchema<'learnConcepts'>(),
    capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
    reasonCode: freshConceptCheckUnavailableReasonSchema,
    earliestEligibleAtUtcMs: learnTimestampSchema.nullable(),
    earliestEligibleUtcDate: utcDateSchema.nullable(),
    openCheck: proofOpenCheckNavigationSchema.nullable(),
    asOfUtcMs: learnTimestampSchema,
  }),
]).superRefine((value, ctx) => {
  if (value.status === 'unavailable' && value.reasonCode === 'teaching_gap_not_met' && value.earliestEligibleAtUtcMs === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['earliestEligibleAtUtcMs'],
      message: 'teaching_gap_not_met must include earliestEligibleAtUtcMs',
    })
  }
})

// ============================================================================
// Exported Public Types
// ============================================================================

export type ProofUnavailableReasonV1 = Infer<typeof proofUnavailableReasonValidator>
export type KnowledgeFreshnessBucketV1 = Infer<typeof knowledgeFreshnessBucketValidator>
export type ProofCheckKindV1 = Infer<typeof proofCheckKindValidator>
export type OpenCheckKindV1 = Infer<typeof openCheckKindValidator>
export type ProofCheckVerdictLabelV1 = Infer<typeof proofCheckVerdictLabelValidator>
export type ProofBodyStatusV1 = Infer<typeof proofBodyStatusValidator>
export type ProofAssistanceLabelV1 = Infer<typeof proofAssistanceLabelValidator>
export type SupportSignalLevelV1 = Infer<typeof supportSignalLevelValidator>
export type ConfidenceCalibrationLabelV1 = Infer<typeof confidenceCalibrationLabelValidator>
export type SupportUnavailableReasonV1 = Infer<typeof supportUnavailableReasonValidator>
export type FreshConceptCheckUnavailableReasonV1 = Infer<typeof freshConceptCheckUnavailableReasonValidator>
export type PreferenceEffectiveSourceV1 = Infer<typeof preferenceEffectiveSourceValidator>
export type MappingSummaryStatusV1 = Infer<typeof mappingSummaryStatusValidator>

export type ProofOfLearningDisabledResponseV1 = Infer<typeof proofOfLearningDisabledResponseValidator>
export type HowYoureLearningIndexItemV1 = Infer<typeof howYoureLearningIndexItemValidator>
export type HowYoureLearningIndexResponseV1 = Infer<typeof howYoureLearningIndexResponsePayloadValidator>
export type ProofOpenCheckNavigationV1 = Infer<typeof proofOpenCheckNavigationValidator>
export type ProofWorkExcerptV1 = Infer<typeof proofWorkExcerptValidator>
export type ProofVerdictIntactSummaryV1 = Infer<typeof proofVerdictIntactSummaryValidator>
export type ProofOpenDisputeItemV1 = Infer<typeof proofOpenDisputeItemValidator>
export type ConceptProofDetailV1 = Infer<typeof conceptProofDetailPayloadValidator>
export type SupportObservationConceptItemV1 = Infer<typeof supportObservationConceptItemValidator>
export type SupportObservationsViewV1 = Infer<typeof supportObservationsViewPayloadValidator>
export type PreferenceControlEntryV1 = Infer<typeof preferenceControlEntryValidator>
export type ConceptMappingControlSummaryV1 = Infer<typeof conceptMappingControlSummaryValidator>
export type PreferencesAndControlsViewV1 = Infer<typeof preferencesAndControlsViewPayloadValidator>
export type FreshConceptCheckHandoffV1 = Infer<typeof freshConceptCheckHandoffValidator>
export type FreshConceptCheckResultV1 = Infer<typeof freshConceptCheckResultPayloadValidator>

export type { AdaptiveMisconceptionTag }

// Re-export enum constants used by runtime disclosure checks.
export {
  ADAPTIVE_MISCONCEPTION_TAGS,
  LEARN_CONCEPT_DEPTHS,
  LEARN_CONCEPT_MAPPING_RELATIONS,
  LEARN_CONCEPT_MAPPING_STATES,
  LEARN_CONCEPT_STATUSES,
  LEARN_CONCEPT_SUBJECT_KINDS,
  LEARN_CONCEPT_SUPPORT_MODES,
  LEARN_CONCEPT_TRANSFER_DEMANDS,
  LEARN_EXPLICIT_PACE_VALUES,
  LEARN_EXPLICIT_PREFERENCE_KEYS,
  LEARN_EXPLICIT_PREFERENCE_STATES,
  LEARN_KNOWLEDGE_DIRECTIONS,
  LEARN_KNOWLEDGE_UNCERTAINTY_STATES,
  LEARN_MASTERY_LADDER_AVAILABILITIES,
  LEARN_MASTERY_LADDER_RUNGS,
  LEARN_SUPPORT_AVAILABILITY_STATES,
}
