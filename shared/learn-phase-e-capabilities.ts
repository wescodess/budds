/**
 * Module-load-pure Phase E capability flags, frozen policy versions, and
 * collection inventory. Zero runtime dependencies so hot legacy/Phase C/Phase D
 * modules can short-circuit on `HAS_PHASE_E_CAPABILITIES` with zero overhead.
 */

export const LEARN_PHASE_E_CAPABILITIES = Object.freeze({
  conceptIdentity: false,
  fsrsReviewClock: false,
  masteryLadder: false,
  learnerModel: false,
  learnerBriefModelContext: false,
  proofOfLearningUi: false,
} as const)

export type LearnPhaseECapabilityKey = keyof typeof LEARN_PHASE_E_CAPABILITIES

/**
 * Module-load-pure companion to `Object.values(LEARN_PHASE_E_CAPABILITIES).some(Boolean)`.
 * Locked by unit tests to match the capability map verbatim.
 */
export const HAS_PHASE_E_CAPABILITIES = false

export const LEARN_PHASE_E_STORAGE_VERSION = 'learn-v2.phase-e-storage.v1' as const
export const LEARN_PHASE_E_CLEANUP_BATCH_SIZE = 8 as const

// Frozen policy versions matching settled decisions #473, #474, #475, and #476.
export const LEARN_CONCEPT_MAPPING_POLICY_VERSION = 'learn.concept-mapping.v1' as const
export const LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION = 'learn.review-clock.fsrs7.v1' as const
export const LEARN_V2_ASSESSMENT_V2_VERSION = 'learn-v2.assessment.v2' as const
export const LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION = 'learn-v2.mastery-ladder-threshold.v1' as const
export const LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION = 'learn-v2.mastery-ladder-transition.v1' as const
export const LEARN_V2_MASTERY_LADDER_REPORT_VERSION = 'learn-v2.mastery-ladder-report.v1' as const
export const LEARN_V2_FALSE_READINESS_METRIC_VERSION = 'false_readiness_next_delayed.v1' as const
export const LEARN_V2_LEARNER_MODEL_VERSION = 'learn-v2.learner-model.v1' as const
export const LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION = 'learn-v2.knowledge-estimate.v1' as const
export const LEARN_V2_SUPPORT_ESTIMATE_VERSION = 'learn-v2.support-estimate.v1' as const
export const LEARN_V2_EXPLICIT_PREFERENCES_VERSION = 'learn-v2.explicit-preferences.v1' as const
export const LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION = 'learn-v2.learner-brief-model-context.v1' as const

export const LEARN_PHASE_E_POLICY_VERSIONS = Object.freeze({
  conceptMapping: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  reviewClock: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  assessment: LEARN_V2_ASSESSMENT_V2_VERSION,
  masteryLadderThreshold: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  masteryLadderTransition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  masteryLadderReport: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  falseReadinessMetric: LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  learnerModel: LEARN_V2_LEARNER_MODEL_VERSION,
  knowledgeEstimate: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  supportEstimate: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
  explicitPreferences: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  learnerBriefModelContext: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
} as const)

/**
 * Child-first ordered list of all 18 additive Phase E tables.
 * Verified by unit tests to match the union of the four Phase E storage manifests.
 */
export const LEARN_PHASE_E_COLLECTIONS = Object.freeze([
  // Concept Identity (#473) — 7 tables
  'learnConceptDependencies',
  'learnConceptObservationLinks',
  'learnConceptMappingEvents',
  'learnConceptMappings',
  'learnConceptCapabilities',
  'learnConceptRevisions',
  'learnConcepts',
  // FSRS-7 Review Clock (#475) — 3 tables
  'learnReviewClockEvents',
  'learnReviewClocks',
  'learnReviewClockPolicies',
  // Mastery Ladder (#476) — 4 tables
  'learnMasteryLadderDependencies',
  'learnMasteryLadderAuditSlots',
  'learnMasteryLadderDecisions',
  'learnMasteryLadderRecords',
  // Learner Model (#474) — 4 tables
  'learnLearnerModelEvents',
  'learnLearnerModelPreferences',
  'learnLearnerModelProjections',
  'learnLearnerModelState',
] as const)

export type LearnPhaseECollection = typeof LEARN_PHASE_E_COLLECTIONS[number]

const phaseECollectionSet = new Set<string>(LEARN_PHASE_E_COLLECTIONS)

export function isLearnPhaseECollection(value: string): value is LearnPhaseECollection {
  return phaseECollectionSet.has(value)
}
