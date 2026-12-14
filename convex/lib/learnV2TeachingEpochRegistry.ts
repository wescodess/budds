import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_TEACHING_CONTRACTS,
  LEARN_TEACHING_OWNER_DEFAULTS,
  learnTeachingEpochSchema,
  learnTeachingPriorEpochRefSchema,
  type LearnTeachingEpoch,
  type LearnTeachingEpochInput,
  type LearnTeachingEpochRef,
} from './learnV2TeachingEpochContract'

type LearnTeachingAdmissionControls = Readonly<{
  phaseDAdmission?: boolean
  phaseDCanvasAdmission?: boolean
  phaseEAdmission?: boolean
}>

export const LEARN_TEACHING_ADMISSION_CONTROLS: LearnTeachingAdmissionControls = Object.freeze({
  phaseDAdmission: true,
  phaseDCanvasAdmission: true,
  phaseEAdmission: true,
})

function freezePriorApprovedEpochRefs(
  refs: readonly LearnTeachingEpochRef[],
): readonly LearnTeachingEpochRef[] {
  return Object.freeze(refs.map(ref => learnTeachingPriorEpochRefSchema.parse(ref)))
}

export function buildLearnTeachingEpochRegistry(
  approvedEpochs: readonly LearnTeachingEpochInput[],
  priorApprovedRefs: readonly LearnTeachingEpochRef[] = [],
) {
  const epochsById = new Map<string, LearnTeachingEpoch>()
  for (const approvedEpoch of approvedEpochs) {
    // Enforces schema completeness, deep freeze, and canonical snapshot digest.
    const epoch = learnTeachingEpochSchema.parse(approvedEpoch)
    if (epochsById.has(epoch.epochId)) throw new Error(`Duplicate teaching epoch ID: ${epoch.epochId}`)
    epochsById.set(epoch.epochId, epoch)
  }

  const seenPriorIds = new Set<string>()
  for (const priorApprovedRef of priorApprovedRefs) {
    const priorRef = learnTeachingPriorEpochRefSchema.parse(priorApprovedRef)
    if (seenPriorIds.has(priorRef.epochId)) {
      throw new Error(`Duplicate prior teaching epoch ID: ${priorRef.epochId}`)
    }
    seenPriorIds.add(priorRef.epochId)
    const current = epochsById.get(priorRef.epochId)
    if (!current || current.digest !== priorRef.digest) {
      throw new Error(`Previously approved teaching epoch changed or removed: ${priorRef.epochId}`)
    }
  }

  return Object.freeze({
    size: epochsById.size,
    lookup(epochId: string, digest: string): LearnTeachingEpoch | null {
      const epoch = epochsById.get(epochId)
      return epoch && epoch.digest === digest ? epoch : null
    },
  })
}

export const M1_CLOSED_BETA_TEACHING_EPOCH_ID = 'learn-v2.m1-closed-beta.epoch.1' as const
export const M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST = 'sha256:2c130eb511fa345b289da7306b5306d408ce55ed1b80f9aa3420feb82fc79caf' as const

// Initial owner-approved M1 Closed-Beta cohort teaching epoch (#817 / #362 private-beta waiver).
// Scoped strictly to accounts explicitly bound via internal.learnV2TeachingMembership.bindAccountTeachingMembership.
export const INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH: LearnTeachingEpoch = learnTeachingEpochSchema.parse({
  epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
  arm: 'treatment',
  supportedContracts: LEARN_TEACHING_CONTRACTS,
  convexAdapterVersion: 'learn-v2.teaching-adapter.v1',
  policies: {
    prerequisite: 'learn-v2.prerequisite-readiness.v1',
    calibration: 'learn-v2.calibration-workload.v1',
    learnerBrief: 'learn-v2.learner-brief.v1',
    practiceExposure: 'learn-v2.formative-practice.v1',
    candidateCoverage: 'learn-v2.prose-coverage.v1',
    generator: 'learn-v2.session-generator-prompt.v2',
    verifier: 'learn-v2.entailment.v2',
    content: 'learn-v2.session-content.v2',
    sourceLineage: 'learn-v2.phase-g-provenance.v1',
    help: 'learn-v2.help-admission.v1',
    scheduling: 'learn-v2.scheduler.v2',
    reflow: 'learn-v2.session-reflow.v2',
    replacement: 'learn-v2.revision-replacement.v1',
    transition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    scorer: 'learn-v2.mastery-scorer.v1',
    renderer: 'learn.rich-content.v1',
  },
  phaseEPolicies: {
    conceptMapping: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    reviewClock: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    assessment: LEARN_V2_ASSESSMENT_V2_VERSION,
    masteryLadderThreshold: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    masteryLadderTransition: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    learnerModel: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgeEstimate: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    supportEstimate: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    explicitPreferences: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    learnerBriefModelContext: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  },
  measurementProtocol: null,
  ownerPolicy: LEARN_TEACHING_OWNER_DEFAULTS,
  digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
})

// Owner-approved epochs may be added only through a code release.
export const APPROVED_LEARN_TEACHING_EPOCHS: readonly LearnTeachingEpoch[] = Object.freeze([
  INITIAL_M1_CLOSED_BETA_TEACHING_EPOCH,
])
// Append-only ledger of previously approved { epochId, digest } pairs enforced at registry build time.
export const PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: readonly LearnTeachingEpochRef[] = freezePriorApprovedEpochRefs([
  {
    epochId: M1_CLOSED_BETA_TEACHING_EPOCH_ID,
    digest: M1_CLOSED_BETA_TEACHING_EPOCH_DIGEST,
  },
])
export const FROZEN_LEARN_TEACHING_EPOCH_REGISTRY = buildLearnTeachingEpochRegistry(
  APPROVED_LEARN_TEACHING_EPOCHS,
  PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS,
)
export const getFrozenLearnTeachingEpoch = FROZEN_LEARN_TEACHING_EPOCH_REGISTRY.lookup
