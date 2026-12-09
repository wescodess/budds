import { v } from 'convex/values'
import { LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION } from './learn-phase-e-capabilities'
import {
  learnBriefModelContextReasonCodeValidator,
  learnExplicitPreferenceKeyValidator,
} from './learn-v2-learner-model'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import { learnWorkloadTreatmentValidator } from './learn-v2-scheduling'

export const LEARN_TEACHING_BRIEF_STORAGE_VERSION = 'learn-v2.teaching-brief-storage.v1' as const
const LEARN_V2_LEARNER_BRIEF_VERSION = 'learn-v2.learner-brief.v1' as const

export const learnTeachingPurposeValidator = v.union(
  v.literal('first_lesson'),
  v.literal('continuing_lesson'),
  v.literal('review'),
  v.literal('remediation'),
)
export const learnFollowUpReasonValidator = v.union(
  v.literal('none'),
  v.literal('initial_sequence'),
  v.literal('continuation'),
  v.literal('scheduled_review'),
  v.literal('guided_review'),
  v.literal('scored_remediation'),
  v.literal('prerequisite_remediation'),
)
export const learnRemediationRepairStrategyValidator = v.union(
  v.literal('trace_steps'),
  v.literal('contrast_cases'),
  v.literal('link_evidence'),
  v.literal('worked_transfer'),
  v.literal('reteach_failed_criterion'),
)
export const learnRetrievalStatusValidator = v.union(
  v.literal('selected'),
  v.literal('not_applicable_no_prior_teaching'),
  v.literal('retrieval_target_unknown'),
  v.literal('retrieval_evidence_unavailable'),
)
export const learnPublicTeachingUnavailableReasonValidator = v.union(
  v.literal('phase_d_teaching_disabled'),
  v.literal('generation_input_too_large'),
  v.literal('verification_input_too_large'),
  v.literal('retrieval_evidence_unavailable'),
  v.literal('retrieval_target_unknown'),
  v.literal('remediation_context_unavailable'),
  v.literal('remediation_change_unverified'),
  v.literal('prose_coverage_failed'),
  v.literal('prose_coverage_unverified'),
  v.literal('tier_policy_failed'),
  v.literal('entailment_verification_failed'),
  v.literal('reconciliation_required'),
  v.literal('stale_brief_input'),
  v.literal('evidence_unavailable'),
  v.literal('test_open'),
  v.literal('not_delivered'),
  v.literal('disclosure_unknown'),
  v.literal('rich_content_invalid'),
  v.literal('unavailable'),
)

export const LEARN_TEACHING_BRIEF_STORAGE_LIMITS = {
  cleanupBatchSize: 8,
  maxDependenciesPerBrief: 144,
  maxSources: 64,
  maxObservations: 4,
  maxPreferences: 3,
  maxOmissions: 8,
} as const

// Optional internal treatment-epoch pin for Phase D teaching/Brief records.
// Distinct from D1's frozen teachingExecutionRef classification and strictly withheld from exports.
export const learnTeachingBriefEpochPinValidator = v.object({
  version: v.literal('learn-v2.teaching-execution.v1'),
  kind: v.literal('treatment'),
  epochId: v.string(),
  digest: v.string(),
})

export const learnBriefSnapshotStatusValidator = v.union(
  v.literal('frozen'),
  v.literal('consumed'),
  v.literal('invalidated'),
  v.literal('superseded'),
)

export const learnBriefDependencyKindValidator = v.union(
  v.literal('source_snapshot'),
  v.literal('source_excerpt'),
  v.literal('response'),
  v.literal('session_content'),
  v.literal('thread'),
  v.literal('preference'),
  v.literal('concept_mapping'),
  v.literal('model_projection'),
  v.literal('model_preference'),
)

export const learnBriefExcerptRangePinValidator = v.object({
  startCodeUnit: v.number(),
  endCodeUnit: v.number(),
  sourceDigest: v.string(),
  truncated: v.boolean(),
})

export const learnBriefOmissionPinValidator = v.object({
  field: v.union(
    v.literal('model_context'),
    v.literal('prior_lesson_excerpts'),
    v.literal('preference_text'),
    v.literal('goal_excerpt'),
    v.literal('causal_response_excerpt'),
    v.literal('causal_prompt_excerpt'),
  ),
  reason: v.union(
    v.literal('byte_budget_overflow'),
    v.literal('protected_content_omitted'),
    v.literal('measurement_context_withheld'),
    v.literal('unavailable'),
  ),
})

export const learnBriefInvalReasonValidator = v.union(
  v.literal('snapshot_invalidated'),
  v.literal('authority_changed'),
  v.literal('source_dependency_changed'),
  v.literal('source_dependency_purged'),
  v.literal('response_dependency_purged'),
  v.literal('content_dependency_changed'),
  v.literal('thread_dependency_deleted'),
  v.literal('preference_dependency_changed'),
  v.literal('history_watermark_changed'),
  v.literal('catalog_revision_changed'),
  v.literal('remediation_obsolete'),
  v.literal('dependency_limit_exceeded'),
  v.literal('age_transition_elapsed'),
  v.literal('model_context_invalidated'),
  v.literal('model_personalization_paused'),
  v.literal('concept_mapping_changed'),
  v.literal('model_projection_changed'),
)

// Strictly non-prose snapshot of a frozen Learner Brief: IDs, revisions, digests,
// ranges, policy versions, and omission markers only. Never stores raw answers or prose.
export const learnLearnerBriefSnapshotFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  blueprintRecordRevision: v.number(),
  studyPlanRevisionId: v.id('studyPlanRevisions'),
  studySessionId: v.id('studySessions'),
  primaryObjectiveId: v.id('learnObjectives'),
  generationJobId: v.optional(v.id('learnJobs')),
  sessionContentId: v.optional(v.id('sessionContent')),
  version: v.literal(LEARN_V2_LEARNER_BRIEF_VERSION),
  asOfUtcMs: v.number(),
  recentWindowCutoffUtcMs: v.number(),
  purpose: learnTeachingPurposeValidator,
  followUpReason: learnFollowUpReasonValidator,
  workload: learnWorkloadTreatmentValidator,
  effectiveScheduledMinutes: v.number(),
  calibrationProofAttemptId: v.optional(v.id('masteryAttempts')),
  calibrationPolicyVersion: v.optional(v.string()),
  retrievalStatus: learnRetrievalStatusValidator,
  retrievalObjectiveId: v.optional(v.id('learnObjectives')),
  retrievalPriorExposureId: v.optional(v.id('learnAssessmentExposures')),
  retrievalMarker: v.optional(v.union(v.literal('no_prior_target'), v.literal('entry_recall'))),
  basisAttemptId: v.optional(v.id('masteryAttempts')),
  basisSubmissionId: v.optional(v.id('learnResponses')),
  remediationRepairStrategy: v.optional(learnRemediationRepairStrategyValidator),
  staleContext: v.boolean(),
  measurementContextWithheld: v.boolean(),
  originatingThreadId: v.optional(v.id('learningThreads')),
  originatingThreadRevision: v.optional(v.number()),
  originatingActivityId: v.optional(v.id('learningThreadActivities')),
  catalogRevision: v.number(),
  historyCoverageWatermark: v.string(),
  selectedPins: v.object({
    sourceSnapshotPins: v.array(v.object({
      sourceSnapshotId: v.id('learnSourceSnapshots'),
      sourceSnapshotRevision: v.number(),
      sourceRecordRevision: v.number(),
      excerptId: v.id('learnSourceExcerpts'),
      excerptDigest: v.string(),
    })),
    observationSubmissionIds: v.array(v.id('learnResponses')),
    priorContentPins: v.array(v.object({
      sessionContentId: v.id('sessionContent'),
      contentRevision: v.number(),
      contentDigest: v.string(),
    })),
    preferencePins: v.array(v.object({
      preferenceId: v.id('learningThreadPreferences'),
      key: v.union(v.literal('representation'), v.literal('pace'), v.literal('practice_style')),
      revision: v.number(),
      valueDigest: v.string(),
    })),
    causalAnswerRange: v.optional(learnBriefExcerptRangePinValidator),
    causalPromptRange: v.optional(learnBriefExcerptRangePinValidator),
    priorExplanationRange: v.optional(learnBriefExcerptRangePinValidator),
    priorWorkedExampleRange: v.optional(learnBriefExcerptRangePinValidator),
    goalRange: v.optional(learnBriefExcerptRangePinValidator),
    omissions: v.array(learnBriefOmissionPinValidator),
  }),
  policyVersions: v.object({
    briefVersion: v.string(),
    generationPayloadVersion: v.string(),
    freshnessVersion: v.string(),
    reconciliationVersion: v.string(),
    misconceptionTaxonomyVersion: v.string(),
    richContentVersion: v.string(),
  }),
  commandIntentDigest: v.string(),
  briefDigest: v.string(),
  executionInputDigest: v.string(),
  providerRequestDigest: v.optional(v.string()),
  status: learnBriefSnapshotStatusValidator,
  invalidationReason: v.optional(learnBriefInvalReasonValidator),
  invalidatedAt: v.optional(v.number()),
  teachingEpochPin: v.optional(learnTeachingBriefEpochPinValidator),
  // Additive Phase E Learner Brief model context pins (omitted while Phase E is off).
  modelContextVersion: v.optional(v.literal(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION)),
  modelContextDigest: v.optional(v.string()),
  modelContextExpiryAt: v.optional(v.number()),
  modelContextReasonCode: v.optional(learnBriefModelContextReasonCodeValidator),
  modelContextPins: v.optional(v.object({
    useEpoch: v.number(),
    invalidationEpoch: v.number(),
    knowledgeResetEpoch: v.number(),
    supportResetEpoch: v.number(),
    preferenceRevisionsDigest: v.string(),
    targetPins: v.array(v.object({
      role: v.union(v.literal('primary'), v.literal('retrieval')),
      objectiveId: v.id('learnObjectives'),
      conceptId: v.id('learnConcepts'),
      capabilityId: v.id('learnConceptCapabilities'),
      mappingId: v.id('learnConceptMappings'),
      mappingRevision: v.number(),
      mappingEpoch: v.number(),
      projectionId: v.optional(v.id('learnLearnerModelProjections')),
      inputRevision: v.number(),
      inputDigest: v.string(),
    })),
    ownerPreferencePins: v.array(v.object({
      preferenceId: v.id('learnLearnerModelPreferences'),
      key: learnExplicitPreferenceKeyValidator,
      revision: v.number(),
      valueDigest: v.string(),
    })),
  })),
  createdAt: v.number(),
  updatedAt: v.number(),
}

// Normalized reverse-invalidation index linking a frozen Brief snapshot to every
// owned dependency whose deletion, purge, or revision change invalidates that Brief.
export const learnLearnerBriefDependencyFields = {
  userId: v.string(),
  learningVoidId: v.id('learningVoids'),
  briefSnapshotId: v.id('learnLearnerBriefSnapshots'),
  studySessionId: v.id('studySessions'),
  generationJobId: v.optional(v.id('learnJobs')),
  dependencyKind: learnBriefDependencyKindValidator,
  sourceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
  sourceExcerptId: v.optional(v.id('learnSourceExcerpts')),
  submissionId: v.optional(v.id('learnResponses')),
  sessionContentId: v.optional(v.id('sessionContent')),
  threadId: v.optional(v.id('learningThreads')),
  preferenceId: v.optional(v.id('learningThreadPreferences')),
  conceptMappingId: v.optional(v.id('learnConceptMappings')),
  modelProjectionId: v.optional(v.id('learnLearnerModelProjections')),
  modelPreferenceId: v.optional(v.id('learnLearnerModelPreferences')),
  pinnedRevision: v.number(),
  pinnedDigest: v.optional(v.string()),
  invalidatedAt: v.optional(v.number()),
  invalidationReason: v.optional(learnBriefInvalReasonValidator),
  createdAt: v.number(),
}

// Shared Convex validators for D3 teaching content, surfaces, formative stages, and receipts.
export const learnSurfaceRoleValidator = v.union(
  v.literal('retrieval_prompt'),
  v.literal('retrieval_guide'),
  v.literal('prediction_prompt'),
  v.literal('prediction_guide'),
  v.literal('explanation_body'),
  v.literal('worked_example_body'),
  v.literal('practice_prompt'),
  v.literal('practice_guide'),
  v.literal('independent_application_prompt'),
  v.literal('teach_back_prompt'),
  v.literal('teach_back_guide'),
)

export const learnSurfaceCaseRoleValidator = v.union(
  v.literal('none'),
  v.literal('worked_example_a'),
  v.literal('faded_practice_p'),
  v.literal('independent_application_b'),
  v.literal('remediation_replacement'),
)

export const learnSurfaceReleaseBoundaryValidator = v.union(
  v.literal('immediate'),
  v.literal('after_retrieval_response'),
  v.literal('after_prediction_response'),
  v.literal('after_practice_response'),
  v.literal('after_application_sealed_and_teach_back_response'),
)

export const learnClaimProvenanceTierValidator = v.union(
  v.literal('T0_accepted_evidence'),
  v.literal('T1_fetched_attributed'),
  v.literal('T2_illustrative_synthesis'),
)

export const learnClaimEvidenceGroupValidator = v.union(
  v.literal('primary'),
  v.literal('retrieval'),
)

export const learnTeachingAvailabilityValidator = v.union(
  v.literal('t0_backed'),
  v.literal('teaching_only_t1_t2'),
)

export const learnAssessmentEligibilityValidator = v.union(
  v.literal('eligible_t0'),
  v.literal('ineligible_no_t0'),
)

export const learnFormativeStageNameValidator = v.union(
  v.literal('retrieval'),
  v.literal('prediction'),
  v.literal('practice'),
  v.literal('teach_back'),
)

export const learnFormativeStageStatusValidator = v.union(
  v.literal('not_applicable'),
  v.literal('pending_delivery'),
  v.literal('delivered_awaiting_response'),
  v.literal('response_accepted_guide_released'),
  v.literal('awaiting_application_seal'),
  v.literal('blocked_unknown_target'),
  v.literal('withheld_test_open'),
)

// Compact stage status enum used inside studySessions / learnSessionStates
// so compact session state stays strictly below MAX_LEARN_SESSION_STATE_BYTES (2048).
export const learnCompactFormativeStageStatusValidator = v.union(
  v.literal('na'),
  v.literal('pending'),
  v.literal('open'),
  v.literal('released'),
  v.literal('seal_wait'),
  v.literal('blocked'),
  v.literal('withheld'),
)

// Compact stage progression summary stored on studySessions / learnSessionStates.
// Canonical per-stage slot/response/exposure bindings live on learnResponseSlots,
// retrievalApplicability lives on sessionContent, and application submissionId
// lives on learnAssessmentOpportunities so compact session state stays <= 2048 bytes.
export const learnFormativeStageStateValidator = v.object({
  stage: v.union(
    v.literal('retrieval'),
    v.literal('prediction'),
    v.literal('explanation'),
    v.literal('worked_example'),
    v.literal('practice'),
    v.literal('independent_application'),
    v.literal('teach_back'),
    v.literal('completed'),
  ),
  sealed: v.boolean(),
  retrieval: learnCompactFormativeStageStatusValidator,
  prediction: learnCompactFormativeStageStatusValidator,
  practice: learnCompactFormativeStageStatusValidator,
  teachBack: learnCompactFormativeStageStatusValidator,
})

export const learnSessionContentVerificationReceiptValidator = v.object({
  version: v.literal('learn-v2.prose-coverage.v1'),
  verifierVersion: v.string(),
  verifierModel: v.string(),
  verifierRequestDigest: v.string(),
  verifierResponseId: v.string(),
  verifiedAt: v.number(),
  entailmentPairCount: v.number(),
  surfaceVerdictCount: v.number(),
  retrievalTargetVerified: v.boolean(),
  remediationChangeVerified: v.boolean(),
  receiptDigest: v.string(),
})

type TeachingBriefStorageEntry = {
  table: string
  parentField: string
  parentIndex: string
  retention: 'evidence_identity'
  export: 'metadata_only'
  withheldFields: readonly string[]
  voidDeletion: 'delete'
  accountDeletion: 'delete'
  sourcePurge: 'invalidate_snapshot'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded Learning Void and account cleanup order (batches of 8).
export const LEARN_TEACHING_BRIEF_STORAGE_MANIFEST = [
  {
    table: 'learnLearnerBriefDependencies',
    parentField: 'briefSnapshotId',
    parentIndex: 'by_userId_and_briefSnapshotId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['sourceSnapshotId', 'sourceExcerptId', 'pinnedDigest', 'conceptMappingId', 'modelProjectionId', 'modelPreferenceId'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_snapshot',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'briefSnapshotId'],
      ['userId', 'sourceSnapshotId', 'invalidatedAt'],
      ['userId', 'sourceExcerptId', 'invalidatedAt'],
      ['userId', 'submissionId', 'invalidatedAt'],
      ['userId', 'sessionContentId', 'invalidatedAt'],
      ['userId', 'threadId', 'invalidatedAt'],
      ['userId', 'preferenceId', 'invalidatedAt'],
      ['userId', 'conceptMappingId', 'invalidatedAt'],
      ['userId', 'modelProjectionId', 'invalidatedAt'],
      ['userId', 'modelPreferenceId', 'invalidatedAt'],
    ],
  },
  {
    table: 'learnLearnerBriefSnapshots',
    parentField: 'studySessionId',
    parentIndex: 'by_userId_and_studySessionId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: [
      'teachingEpochPin',
      'selectedPins',
      'commandIntentDigest',
      'briefDigest',
      'executionInputDigest',
      'providerRequestDigest',
      'historyCoverageWatermark',
      'modelContextDigest',
      'modelContextPins',
    ],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_snapshot',
    indexes: [
      ['userId', 'learningVoidId'],
      ['userId', 'studySessionId'],
      ['userId', 'generationJobId'],
      ['userId', 'sessionContentId'],
      ['userId', 'briefDigest'],
      ['userId', 'status'],
    ],
  },
] as const satisfies readonly TeachingBriefStorageEntry[]

export type LearnTeachingBriefCollection = typeof LEARN_TEACHING_BRIEF_STORAGE_MANIFEST[number]['table']
export const LEARN_TEACHING_BRIEF_COLLECTIONS = [
  'learnLearnerBriefDependencies',
  'learnLearnerBriefSnapshots',
] as const satisfies readonly LearnTeachingBriefCollection[]

const teachingBriefCollectionSet = new Set<string>(LEARN_TEACHING_BRIEF_COLLECTIONS)
export function isLearnTeachingBriefCollection(name: string): name is LearnTeachingBriefCollection {
  return teachingBriefCollectionSet.has(name)
}

export function learnTeachingBriefIndexName(table: LearnTeachingBriefCollection, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}
