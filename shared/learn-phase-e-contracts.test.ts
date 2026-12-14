import { describe, expect, test, vi } from 'vitest'
import {
  HAS_PHASE_E_CAPABILITIES,
  isLearnPhaseECollection,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_COLLECTIONS,
  LEARN_PHASE_E_POLICY_VERSIONS,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from './learn-phase-e-capabilities'
import {
  canonicalizeCapabilityContract,
  LEARN_CONCEPT_COLLECTIONS,
  LEARN_CONCEPT_STORAGE_MANIFEST,
  learnConceptIndexName,
  qualifiesConceptObservation,
  validateConceptMapping,
} from './learn-concept-identity'
import {
  LEARN_REVIEW_CLOCK_COLLECTIONS,
  LEARN_REVIEW_CLOCK_CONFIG,
  LEARN_REVIEW_CLOCK_FSRS7_WEIGHT_COUNT,
  LEARN_REVIEW_CLOCK_STORAGE_MANIFEST,
  learnReviewClockIndexName,
  learnReviewClockPolicySchema,
  mapLegacyReviewQuality,
  qualifyConceptClockEvidence,
} from './learn-review-clock'
import {
  evaluateAssessmentV2CriterionPass,
  LEARN_MASTERY_LADDER_COLLECTIONS,
  LEARN_MASTERY_LADDER_RUNGS,
  LEARN_MASTERY_LADDER_STORAGE_MANIFEST,
  learnMasteryLadderIndexName,
  learnV2AssessmentContractV2Schema,
} from './learn-v2-mastery-ladder'
import {
  LEARN_KNOWLEDGE_UNCERTAINTY_STATES,
  LEARN_LEARNER_MODEL_COLLECTIONS,
  LEARN_LEARNER_MODEL_LIMITS,
  LEARN_LEARNER_MODEL_STORAGE_MANIFEST,
  learnExplicitPreferenceSchema,
  learnKnowledgeEstimateSchema,
  learnLearnerModelIndexName,
  learnSupportEstimateSchema,
  parseLearnBriefModelContext,
  roundLearnerModelDecimal,
} from './learn-v2-learner-model'
import { LEARN_V2_CONTRACT, validateLearnV2Contract } from './learn-v2-contract'
import type { dispatchPhaseEPostCommit } from '../convex/lib/learnPhaseEPostCommit'
import {
  computeLearnTeachingEpochDigest,
  learnTeachingEpochSchema,
  type LearnTeachingEpochSnapshotInput,
} from '../convex/lib/learnV2TeachingEpochContract'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from '../convex/lib/learnV2TeachingEpochRegistry'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from '../convex/lib/learnV2TeachingEpochFlag'
import type { Id } from '../convex/_generated/dataModel'

const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`
const DIGEST_C = `sha256:${'c'.repeat(64)}`

const PHASE_D_EPOCH_SNAPSHOT: LearnTeachingEpochSnapshotInput = {
  epochId: 'phase-e-compat.epoch.1',
  arm: 'treatment',
  supportedContracts: ['learn-v2.teaching.v1'],
  convexAdapterVersion: 'adapter.v1',
  policies: {
    prerequisite: 'prerequisite.v1',
    calibration: 'calibration.v1',
    learnerBrief: 'learner-brief.v1',
    practiceExposure: 'practice-exposure.v1',
    candidateCoverage: 'candidate-coverage.v1',
    generator: 'generator.v1',
    verifier: 'verifier.v1',
    content: 'content.v1',
    sourceLineage: 'source-lineage.v1',
    help: 'help.v1',
    scheduling: 'scheduling.v1',
    reflow: 'reflow.v1',
    replacement: 'replacement.v1',
    transition: 'transition.v1',
    scorer: 'scorer.v1',
    renderer: 'renderer.v1',
  },
  measurementProtocol: null,
}

describe('Phase E capability flags, frozen policy versions, and epoch pins', () => {
  test('ships every Phase E capability flag and M1 Closed-Beta epoch admission on', () => {
    expect(Object.isFrozen(LEARN_PHASE_E_CAPABILITIES)).toBe(true)
    expect(LEARN_PHASE_E_CAPABILITIES).toEqual({
      conceptIdentity: true,
      fsrsReviewClock: true,
      masteryLadder: true,
      learnerModel: true,
      learnerBriefModelContext: true,
      proofOfLearningUi: true,
    })
    expect(HAS_PHASE_E_CAPABILITIES).toBe(true)
    expect(HAS_PHASE_E_CAPABILITIES).toBe(Object.values(LEARN_PHASE_E_CAPABILITIES).some(Boolean))
    expect(HAS_APPROVED_LEARN_TEACHING_EPOCHS).toBe(true)
    expect(APPROVED_LEARN_TEACHING_EPOCHS).toHaveLength(1)
    expect(APPROVED_LEARN_TEACHING_EPOCHS[0]?.epochId).toBe('learn-v2.m1-closed-beta.epoch.1')
    expect(LEARN_TEACHING_ADMISSION_CONTROLS).toEqual({
      phaseDAdmission: true,
      phaseDCanvasAdmission: true,
      phaseEAdmission: true,
    })
  })

  test('freezes exact settled policy version literals for #473, #474, #475, and #476', () => {
    expect(Object.isFrozen(LEARN_PHASE_E_POLICY_VERSIONS)).toBe(true)
    expect(LEARN_CONCEPT_MAPPING_POLICY_VERSION).toBe('learn.concept-mapping.v1')
    expect(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION).toBe('learn.review-clock.fsrs7.v1')
    expect(LEARN_V2_ASSESSMENT_V2_VERSION).toBe('learn-v2.assessment.v2')
    expect(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION).toBe('learn-v2.mastery-ladder-threshold.v1')
    expect(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION).toBe('learn-v2.mastery-ladder-transition.v1')
    expect(LEARN_V2_MASTERY_LADDER_REPORT_VERSION).toBe('learn-v2.mastery-ladder-report.v1')
    expect(LEARN_V2_FALSE_READINESS_METRIC_VERSION).toBe('false_readiness_next_delayed.v1')
    expect(LEARN_V2_LEARNER_MODEL_VERSION).toBe('learn-v2.learner-model.v1')
    expect(LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION).toBe('learn-v2.knowledge-estimate.v1')
    expect(LEARN_V2_SUPPORT_ESTIMATE_VERSION).toBe('learn-v2.support-estimate.v1')
    expect(LEARN_V2_EXPLICIT_PREFERENCES_VERSION).toBe('learn-v2.explicit-preferences.v1')
    expect(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION).toBe('learn-v2.learner-brief-model-context.v1')
  })

  test('preserves Phase D epoch canonical digests bit-for-bit when phaseEPolicies is omitted', () => {
    const digestWithoutPhaseE = computeLearnTeachingEpochDigest(PHASE_D_EPOCH_SNAPSHOT)
    const digestWithExplicitUndefined = computeLearnTeachingEpochDigest({
      ...PHASE_D_EPOCH_SNAPSHOT,
      phaseEPolicies: undefined,
    })
    expect(digestWithExplicitUndefined).toBe(digestWithoutPhaseE)

    const phaseESnapshot: LearnTeachingEpochSnapshotInput = {
      ...PHASE_D_EPOCH_SNAPSHOT,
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
    }
    const digestWithPhaseE = computeLearnTeachingEpochDigest(phaseESnapshot)
    expect(digestWithPhaseE).not.toBe(digestWithoutPhaseE)
    const parsed = learnTeachingEpochSchema.parse({ ...phaseESnapshot, digest: digestWithPhaseE })
    expect(Object.isFrozen(parsed.phaseEPolicies)).toBe(true)

    // Unknown field inside phaseEPolicies is rejected strictly.
    expect(() => computeLearnTeachingEpochDigest({
      ...phaseESnapshot,
      phaseEPolicies: {
        ...phaseESnapshot.phaseEPolicies!,
        extraField: 'nope',
      } as unknown as NonNullable<LearnTeachingEpochSnapshotInput['phaseEPolicies']>,
    })).toThrow()
  })
})

describe('Concept Identity contract (#473)', () => {
  test('canonicalizes capability contracts with explicit unknown defaults and rejects extra fields', () => {
    const minimal = canonicalizeCapabilityContract({
      operation: '  Explain   momentum conservation  ',
    })
    expect(minimal.normalized.depth).toBe('unknown')
    expect(minimal.normalized.transferDemand).toBe('unknown')
    expect(minimal.normalized.permittedSupport).toBe('unknown')
    expect(minimal.normalized.coverageSummary).toBe('unknown')
    expect(minimal.normalized.operation).toBe('Explain momentum conservation')
    const expectedAlphabeticalKeys = [
      'assessmentContractVersion',
      'assumptionsContext',
      'coverageSummary',
      'criterionKeys',
      'depth',
      'exclusions',
      'operation',
      'permittedSupport',
      'policyVersion',
      'responseRequirement',
      'scoringDemandDigest',
      'transferDemand',
    ]
    expect(Object.keys(minimal.normalized)).toEqual(expectedAlphabeticalKeys)
    expect(Object.keys(JSON.parse(minimal.canonicalJson) as Record<string, unknown>)).toEqual(expectedAlphabeticalKeys)

    const orderedA = canonicalizeCapabilityContract({
      operation: 'Apply conservation of momentum',
      depth: 'working',
      exclusions: [' relativistic ', 'inelastic'],
      criterionKeys: ['units', 'setup'],
    })
    const orderedB = canonicalizeCapabilityContract({
      operation: 'Apply conservation of momentum',
      depth: 'working',
      exclusions: ['inelastic', 'relativistic'],
      criterionKeys: ['setup', 'units'],
    })
    expect(orderedA.canonicalJson).toBe(orderedB.canonicalJson)
    expect(() => canonicalizeCapabilityContract({
      operation: 'Apply rule',
      unexpected: true,
    } as unknown as Parameters<typeof canonicalizeCapabilityContract>[0])).toThrow()
  })

  test('enforces mapping approval rules and forbids model auto-approval or transitive exactness', () => {
    const baseMapping = {
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: 'blueprint_objective' as const,
      subjectKey: 'objective:obj_1',
      subjectRevision: 1,
      subjectDigest: DIGEST_A,
      conceptId: 'concept_1' as Id<'learnConcepts'>,
      conceptRevision: 1,
      capabilityId: 'cap_1' as Id<'learnConceptCapabilities'>,
      capabilityDemandDigest: DIGEST_B,
      relation: 'exact' as const,
      state: 'approved' as const,
      authority: 'learner_approval' as const,
      equivalenceBasis: 'Owner confirmed matching capability demand.',
      coveredCriterionKeys: ['setup'],
    }
    expect(validateConceptMapping(baseMapping).state).toBe('approved')

    // Model suggestion cannot auto-approve.
    expect(() => validateConceptMapping({
      ...baseMapping,
      authority: 'model_suggestion',
      state: 'approved',
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_A,
        definitionDigest: DIGEST_B,
        demandDigest: DIGEST_C,
        confidence: 0.99,
      },
    })).toThrow()

    // Model suggestion with state 'suggested' is valid.
    expect(validateConceptMapping({
      ...baseMapping,
      authority: 'model_suggestion',
      state: 'suggested',
      modelSuggestion: {
        modelVersion: 'model.v1',
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        inputDigest: DIGEST_A,
        definitionDigest: DIGEST_B,
        demandDigest: DIGEST_C,
        confidence: 0.87,
      },
    }).state).toBe('suggested')

    // Transitive exactness and extra fields are rejected.
    expect(() => validateConceptMapping({ ...baseMapping, transitivelyDerived: true })).toThrow()
    expect(() => validateConceptMapping({ ...baseMapping, unknownField: 123 })).toThrow()

    // Non-approval authorities cannot hold state 'approved'.
    for (const nonApprovalAuthority of ['system_invalidation', 'learner_dispute', 'learner_revocation', 'learner_rejection'] as const) {
      expect(() => validateConceptMapping({
        ...baseMapping,
        state: 'approved',
        authority: nonApprovalAuthority,
      })).toThrow()
    }

    // Clone inheritance requires blueprint_objective + matching sourceDemandDigest.
    const validClone = {
      ...baseMapping,
      authority: 'clone_inheritance' as const,
      equivalenceBasis: undefined,
      cloneLineage: {
        sourceObjectiveId: 'obj_source' as Id<'learnObjectives'>,
        sourceMappingId: 'map_source' as Id<'learnConceptMappings'>,
        sourceDefinitionDigest: DIGEST_A,
        sourceDemandDigest: DIGEST_B,
        sourceApprovalVerified: true as const,
      },
    }
    expect(validateConceptMapping(validClone).authority).toBe('clone_inheritance')
    expect(() => validateConceptMapping({
      ...validClone,
      cloneLineage: { ...validClone.cloneLineage, sourceDemandDigest: DIGEST_C },
    })).toThrow()
    expect(() => validateConceptMapping({
      ...validClone,
      subjectKind: 'assessed_response_component' as const,
      coveredCriterionKeys: ['setup'],
    })).toThrow()
    expect(() => validateConceptMapping({
      ...validClone,
      subjectKind: 'cross_feature_contribution' as const,
    })).toThrow()

    // learner_correction with approved exact requires equivalenceBasis.
    const { equivalenceBasis: _omittedBasis, ...withoutBasis } = baseMapping
    expect(() => validateConceptMapping({
      ...withoutBasis,
      authority: 'learner_correction' as const,
      state: 'approved' as const,
      relation: 'exact' as const,
    })).toThrow()
    expect(validateConceptMapping({
      ...baseMapping,
      authority: 'learner_correction' as const,
      state: 'approved' as const,
      relation: 'exact' as const,
    }).authority).toBe('learner_correction')

    // Contradictory non-approved (state, authority) pairs are rejected across all states.
    const validSuggestionPayload = {
      modelVersion: 'model.v1',
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      inputDigest: DIGEST_A,
      definitionDigest: DIGEST_B,
      demandDigest: DIGEST_C,
      confidence: 0.72,
    }
    for (const invalidState of ['rejected', 'disputed', 'revoked'] as const) {
      expect(() => validateConceptMapping({
        ...baseMapping,
        state: invalidState,
        authority: 'model_suggestion',
        modelSuggestion: validSuggestionPayload,
      })).toThrow()
    }
    for (const invalidState of ['suggested', 'rejected', 'disputed', 'revoked'] as const) {
      expect(() => validateConceptMapping({
        ...baseMapping,
        state: invalidState,
        authority: 'learner_approval',
      })).toThrow()
      expect(() => validateConceptMapping({
        ...validClone,
        state: invalidState,
        authority: 'clone_inheritance',
      })).toThrow()
    }
    expect(() => validateConceptMapping({
      ...baseMapping,
      state: 'suggested',
      authority: 'learner_revocation',
    })).toThrow()
    expect(() => validateConceptMapping({
      ...baseMapping,
      state: 'disputed',
      authority: 'learner_rejection',
    })).toThrow()

    // Valid non-approved (state, authority) pairs pass.
    expect(validateConceptMapping({ ...baseMapping, state: 'rejected', authority: 'learner_rejection' }).state).toBe('rejected')
    expect(validateConceptMapping({ ...baseMapping, state: 'disputed', authority: 'learner_dispute' }).state).toBe('disputed')
    expect(validateConceptMapping({ ...baseMapping, state: 'disputed', authority: 'system_invalidation' }).state).toBe('disputed')
    expect(validateConceptMapping({ ...baseMapping, state: 'revoked', authority: 'learner_revocation' }).state).toBe('revoked')
    expect(validateConceptMapping({ ...baseMapping, state: 'revoked', authority: 'system_invalidation' }).state).toBe('revoked')
  })

  test('admits only approved exact T0-backed unassisted clean-case observations', () => {
    const valid = {
      mappingState: 'approved' as const,
      mappingRelation: 'exact' as const,
      subjectKind: 'blueprint_objective' as const,
      assessedCapability: true,
      t0Backed: true,
      unassisted: true as const,
      serverScoredValid: true,
      completePins: true,
      caseClean: true as const,
      disputed: false,
      revoked: false,
    }
    expect(qualifiesConceptObservation(valid)).toEqual({
      eligible: true,
      reasonCode: 'admitted_exact_assessed_capability',
    })
    expect(qualifiesConceptObservation({ ...valid, mappingState: 'suggested' }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, mappingRelation: 'narrower' }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, subjectKind: 'cross_feature_contribution' }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, unassisted: 'unknown' }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, caseClean: 'unknown' }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, compoundTotalOnly: true }).eligible).toBe(false)
    expect(qualifiesConceptObservation({ ...valid, disputed: true }).eligible).toBe(false)
  })
})

describe('FSRS-7 Review Clock contract (#475)', () => {
  test('maps legacy review qualities strictly 0->1, 3->2, 4->3, 5->4 and rejects others', () => {
    expect(LEARN_REVIEW_CLOCK_CONFIG).toEqual({
      desiredRetention: 0.9,
      maximumInterval: 36500,
      enableFuzz: false,
      fractionalDays: true,
      enableShortTerm: false,
      learningSteps: [],
      relearningSteps: [],
      graduatingInterval: 1,
      allowModelOverride: true,
    })
    expect(mapLegacyReviewQuality(0)).toEqual({ originalQuality: 0, grade: 1, ratingLabel: 'again', evidenceKind: 'self_rated_recall' })
    expect(mapLegacyReviewQuality(3)).toEqual({ originalQuality: 3, grade: 2, ratingLabel: 'hard', evidenceKind: 'self_rated_recall' })
    expect(mapLegacyReviewQuality(4)).toEqual({ originalQuality: 4, grade: 3, ratingLabel: 'good', evidenceKind: 'self_rated_recall' })
    expect(mapLegacyReviewQuality(5)).toEqual({ originalQuality: 5, grade: 4, ratingLabel: 'easy', evidenceKind: 'self_rated_recall' })
    for (const invalid of [-1, 1, 2, 6, '4', null, undefined]) {
      expect(() => mapLegacyReviewQuality(invalid)).toThrow()
    }
  })

  test('qualifies prospective concept clock evidence pass->3 and fail->1 while excluding non-qualifying kinds', () => {
    const base = {
      prospectivePhaseE: true,
      outcome: 'pass' as const,
      assessmentKind: 'independent_application' as const,
      t0SourceBound: true,
      serverScored: true,
      unassisted: true as const,
      caseNoveltyKnownClean: true as const,
      approvedExactMapping: true,
      sealedAcceptedAtUtcMs: 1_800_000_000_000,
    }
    expect(qualifyConceptClockEvidence(base)).toEqual({
      eligible: true,
      grade: 3,
      evidenceKind: 'concept_assessment',
      timeBasis: 'sealed_server_accepted_at',
      performedAtUtcMs: 1_800_000_000_000,
    })
    expect(qualifyConceptClockEvidence({ ...base, outcome: 'fail' })).toEqual({
      eligible: true,
      grade: 1,
      evidenceKind: 'concept_assessment',
      timeBasis: 'sealed_server_accepted_at',
      performedAtUtcMs: 1_800_000_000_000,
    })
    expect(qualifyConceptClockEvidence({ ...base, assessmentKind: 'calibration' }).eligible).toBe(false)
    expect(qualifyConceptClockEvidence({ ...base, assessmentKind: 'formative' }).eligible).toBe(false)
    expect(qualifyConceptClockEvidence({ ...base, unassisted: 'unknown' }).eligible).toBe(false)
    expect(qualifyConceptClockEvidence({ ...base, repeatedCasePractice: true }).eligible).toBe(false)
    expect(qualifyConceptClockEvidence({ ...base, prospectivePhaseE: false }).eligible).toBe(false)
    expect(qualifyConceptClockEvidence({ ...base, outcome: 'pending' }).eligible).toBe(false)
  })

  test('enforces strict 34-weight FSRS-7 policy contract', () => {
    const validPolicy = {
      policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
      libraryPin: 'ts-fsrs@6.0.0' as const,
      algorithm: 'FSRS-7' as const,
      weightsVersion: 'fsrs7.defaults.v1',
      weights: Array.from({ length: LEARN_REVIEW_CLOCK_FSRS7_WEIGHT_COUNT }, (_, index) => index * 0.1),
      weightsDigest: DIGEST_A,
      ratingAdapterVersion: 'learn.review-clock.rating.v1',
      timePolicyVersion: 'learn.review-clock.time.v1',
      desiredRetention: 0.9 as const,
      maximumInterval: 36500 as const,
      enableFuzz: false as const,
      fractionalDays: true as const,
      enableShortTerm: false as const,
      learningSteps: [] as const,
      relearningSteps: [] as const,
      graduatingInterval: 1 as const,
      allowModelOverride: true as const,
    }
    expect(learnReviewClockPolicySchema.parse(validPolicy).weights).toHaveLength(34)
    expect(learnReviewClockPolicySchema.safeParse({ ...validPolicy, weights: validPolicy.weights.slice(0, 33) }).success).toBe(false)
    expect(learnReviewClockPolicySchema.safeParse({ ...validPolicy, enableFuzz: true }).success).toBe(false)
    expect(learnReviewClockPolicySchema.safeParse({ ...validPolicy, extra: 1 }).success).toBe(false)
  })
})

describe('Mastery Ladder and assessment.v2 contract (#476)', () => {
  const validContractV2 = {
    version: LEARN_V2_ASSESSMENT_V2_VERSION,
    kind: 'bounded_rubric' as const,
    responseFormat: 'short_text' as const,
    instructions: 'Compute the final velocity and justify conservation assumptions.',
    passingScorePercent: 80 as const,
    criteria: [
      { key: 'system-boundary', description: 'Identifies isolated system boundary.', weightPercent: 10 },
      { key: 'equation-setup', description: 'Sets up momentum conservation equation.', weightPercent: 69 },
      { key: 'units-precision', description: 'Reports consistent units and sign conventions.', weightPercent: 1 },
      { key: 'numeric-result', description: 'Computes accurate numerical result.', weightPercent: 20 },
    ],
    essentialCriterionKeys: ['system-boundary', 'equation-setup'],
  }

  test('validates rung enum and strict assessment.v2 constraints', () => {
    expect(LEARN_MASTERY_LADDER_RUNGS).toEqual(['unseen', 'practising', 'independent', 'retained', 'needs_review'])
    expect(learnV2AssessmentContractV2Schema.parse(validContractV2).passingScorePercent).toBe(80)

    expect(learnV2AssessmentContractV2Schema.safeParse({ ...validContractV2, essentialCriterionKeys: [] }).success).toBe(false)
    expect(learnV2AssessmentContractV2Schema.safeParse({ ...validContractV2, essentialCriterionKeys: ['missing-key'] }).success).toBe(false)
    expect(learnV2AssessmentContractV2Schema.safeParse({ ...validContractV2, passingScorePercent: 70 }).success).toBe(false)
    expect(learnV2AssessmentContractV2Schema.safeParse({ ...validContractV2, extra: true }).success).toBe(false)
  })

  test('fails score 90 when an essential criterion is missed, fails score 79 even with all essential criteria, and rejects mismatched score sums', () => {
    expect(evaluateAssessmentV2CriterionPass({
      contract: validContractV2,
      scorePercent: 90,
      awardedCriterionKeys: ['equation-setup', 'units-precision', 'numeric-result'],
    })).toEqual({
      passed: false,
      meetsScoreThreshold: true,
      missingEssentialCriterionKeys: ['system-boundary'],
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    })

    expect(evaluateAssessmentV2CriterionPass({
      contract: validContractV2,
      scorePercent: 79,
      awardedCriterionKeys: ['system-boundary', 'equation-setup'],
    })).toEqual({
      passed: false,
      meetsScoreThreshold: false,
      missingEssentialCriterionKeys: [],
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    })

    expect(evaluateAssessmentV2CriterionPass({
      contract: validContractV2,
      scorePercent: 80,
      awardedCriterionKeys: ['system-boundary', 'equation-setup', 'units-precision'],
    }).passed).toBe(true)

    expect(() => evaluateAssessmentV2CriterionPass({
      contract: validContractV2,
      scorePercent: 80,
      awardedCriterionKeys: ['system-boundary', 'equation-setup'],
    })).toThrow(/does not match awarded/)
  })
})

describe('Learner Model 3-layer & Brief context contracts (#474)', () => {
  test('enforces uncertainty states, directional-hint restriction, explicit preference bounds, and 2 KiB Brief cap', () => {
    expect(LEARN_KNOWLEDGE_UNCERTAINTY_STATES).toEqual([
      'ready',
      'sparse',
      'mixed',
      'stale',
      'unknown',
      'unavailable',
    ])
    expect(roundLearnerModelDecimal(2 / 3)).toBe(0.666667)

    const readyKnowledge = {
      policyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
      uncertainty: 'ready' as const,
      direction: 'more_passes' as const,
      positiveWeightUnits: 6720,
      negativeWeightUnits: 0,
      freshWeightUnits: 6720,
      weightDenominator: 3360 as const,
      posteriorMean: 0.75,
      posteriorDispersion: 0.0375,
      groupCount: 2,
      distinctCaseCount: 2,
      freshDistinctCaseCount: 2,
      latestAcceptedAtUtcMs: 1_800_000_000_000,
      asOfUtcMs: 1_800_000_100_000,
      nextAgeTransitionAtUtcMs: 1_802_592_000_000,
      reasonCode: 'ready',
    }
    expect(learnKnowledgeEstimateSchema.parse(readyKnowledge).uncertainty).toBe('ready')
    expect(learnKnowledgeEstimateSchema.safeParse({ ...readyKnowledge, uncertainty: 'sparse', direction: 'more_passes' }).success).toBe(false)
    expect(learnKnowledgeEstimateSchema.safeParse({ ...readyKnowledge, extra: true }).success).toBe(false)

    expect(learnSupportEstimateSchema.parse({
      policyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
      availability: 'ready',
      observationCount: 4,
      helpObservationCount: 4,
      helpUsedCount: 3,
      helpRate: 0.666667,
      helpSignalActionable: true,
      errorObservationCount: 4,
      errorCount: 1,
      errorRate: 0.333333,
      errorSignalActionable: false,
      confidencePairCount: 3,
      confidenceMeanError: 0.1,
      confidenceMeanSquaredError: 0.05,
      recurringMisconceptionTags: ['sign-error', 'unit-mismatch'],
      actionableReasonCodes: ['high_help_rate'],
      asOfUtcMs: 1_800_000_100_000,
    }).helpSignalActionable).toBe(true)

    expect(learnExplicitPreferenceSchema.parse({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: 'example_interests',
      state: 'active',
      exampleInterests: ['architecture', 'chess', 'cooking'],
      revision: 1,
    }).key).toBe('example_interests')

    // Exceeding 3 example_interests or 120 UTF-16 code units fails.
    expect(learnExplicitPreferenceSchema.safeParse({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: 'example_interests',
      state: 'active',
      exampleInterests: ['a', 'b', 'c', 'd'],
      revision: 1,
    }).success).toBe(false)
    expect(learnExplicitPreferenceSchema.safeParse({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: 'example_interests',
      state: 'active',
      exampleInterests: ['x'.repeat(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits + 1)],
      revision: 1,
    }).success).toBe(false)

    const validBriefContext = {
      version: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
      modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
      useEpoch: 1,
      invalidationEpoch: 0,
      asOfUtcMs: 1_800_000_100_000,
      expiresAtUtcMs: 1_800_086_500_000,
      reasonCode: 'included' as const,
      targets: [
        {
          role: 'primary' as const,
          conceptId: 'concept_1' as Id<'learnConcepts'>,
          capabilityId: 'cap_1' as Id<'learnConceptCapabilities'>,
          mappingRevision: 1,
          inputRevision: 2,
          knowledgeUncertainty: 'ready' as const,
          knowledgeDirection: 'balanced' as const,
          supportReasonCodes: ['high_help_rate'],
          recurringMisconceptionTags: ['sign-error'],
        },
      ],
      activePreferences: {
        pace: 'shorter_steps' as const,
        exampleInterests: ['astronomy'],
      },
      preferenceRevisionsDigest: DIGEST_A,
    }
    expect(parseLearnBriefModelContext(validBriefContext).targets).toHaveLength(1)
    expect(() => parseLearnBriefModelContext({ ...validBriefContext, unexpected: 'x' })).toThrow()

    // Expiry, empty/duplicate exampleInterests, and duplicate target tags/reasons are rejected.
    expect(() => parseLearnBriefModelContext({
      ...validBriefContext,
      expiresAtUtcMs: validBriefContext.asOfUtcMs - 1,
    })).toThrow()
    expect(() => parseLearnBriefModelContext({
      ...validBriefContext,
      activePreferences: { ...validBriefContext.activePreferences, exampleInterests: [] },
    })).toThrow()
    expect(() => parseLearnBriefModelContext({
      ...validBriefContext,
      activePreferences: { ...validBriefContext.activePreferences, exampleInterests: ['Astronomy', ' astronomy '] },
    })).toThrow()
    expect(() => parseLearnBriefModelContext({
      ...validBriefContext,
      targets: [{ ...validBriefContext.targets[0]!, supportReasonCodes: ['high_help_rate', 'high_help_rate'] }],
    })).toThrow()
    expect(() => parseLearnBriefModelContext({
      ...validBriefContext,
      targets: [{ ...validBriefContext.targets[0]!, recurringMisconceptionTags: ['sign-error', 'sign-error'] }],
    })).toThrow()

    // ASCII > 2048 bytes overflow is rejected.
    const asciiOverflow = {
      ...validBriefContext,
      targets: [
        {
          ...validBriefContext.targets[0]!,
          role: 'primary' as const,
          conceptId: 'c'.repeat(180) as Id<'learnConcepts'>,
          capabilityId: 'k'.repeat(180) as Id<'learnConceptCapabilities'>,
          supportReasonCodes: ['a'.repeat(90), 'b'.repeat(90), 'c'.repeat(90), 'd'.repeat(90)],
          recurringMisconceptionTags: ['e'.repeat(90), 'f'.repeat(90)],
        },
        {
          ...validBriefContext.targets[0]!,
          role: 'retrieval' as const,
          conceptId: 'g'.repeat(180) as Id<'learnConcepts'>,
          capabilityId: 'h'.repeat(180) as Id<'learnConceptCapabilities'>,
          supportReasonCodes: ['i'.repeat(90), 'j'.repeat(90), 'k'.repeat(90), 'l'.repeat(90)],
          recurringMisconceptionTags: ['m'.repeat(90), 'n'.repeat(90)],
        },
      ],
    }
    expect(new TextEncoder().encode(JSON.stringify(asciiOverflow)).byteLength).toBeGreaterThan(2048)
    expect(() => parseLearnBriefModelContext(asciiOverflow)).toThrow()

    // Multi-byte UTF-8 overflow: <= 2048 UTF-16 code units in JSON string, but > 2048 UTF-8 bytes.
    const multibyteOverflow = {
      ...validBriefContext,
      targets: [
        {
          ...validBriefContext.targets[0]!,
          role: 'primary' as const,
          conceptId: 'p'.repeat(80) as Id<'learnConcepts'>,
          capabilityId: 'q'.repeat(80) as Id<'learnConceptCapabilities'>,
          supportReasonCodes: ['r'.repeat(40), 's'.repeat(40), 't'.repeat(40)],
          recurringMisconceptionTags: ['v'.repeat(40), 'w'.repeat(40)],
        },
        {
          ...validBriefContext.targets[0]!,
          role: 'retrieval' as const,
          conceptId: 'x'.repeat(80) as Id<'learnConcepts'>,
          capabilityId: 'y'.repeat(80) as Id<'learnConceptCapabilities'>,
          supportReasonCodes: ['a'.repeat(40)],
          recurringMisconceptionTags: ['c'.repeat(40)],
        },
      ],
      activePreferences: {
        representation: 'v'.repeat(60),
        practiceStyle: 'w'.repeat(60),
        pace: 'shorter_steps' as const,
        exampleInterests: [
          `1${'漢'.repeat(119)}`,
          `2${'漢'.repeat(119)}`,
          `3${'漢'.repeat(119)}`,
        ],
      },
    }
    const serializedMultibyte = JSON.stringify(multibyteOverflow)
    expect(serializedMultibyte.length).toBeLessThanOrEqual(2048)
    expect(new TextEncoder().encode(serializedMultibyte).byteLength).toBeGreaterThan(2048)
    expect(() => parseLearnBriefModelContext(multibyteOverflow)).toThrow()
  })
})

describe('Phase E storage manifests, LEARN_V2_CONTRACT, and inert post-commit seam', () => {
  test('registers all 18 Phase E tables consistently across manifests and LEARN_V2_CONTRACT', () => {
    expect(validateLearnV2Contract(LEARN_V2_CONTRACT)).toEqual([])

    const combined = [
      ...LEARN_LEARNER_MODEL_COLLECTIONS,
      ...LEARN_MASTERY_LADDER_COLLECTIONS,
      ...LEARN_REVIEW_CLOCK_COLLECTIONS,
      ...LEARN_CONCEPT_COLLECTIONS,
    ]
    expect(combined).toHaveLength(18)
    expect(LEARN_PHASE_E_COLLECTIONS).toEqual(combined)
    expect(new Set(combined).size).toBe(18)
    for (const tableName of combined) {
      expect(isLearnPhaseECollection(tableName)).toBe(true)
    }

    // Cross-manifest child-first deletion order: Learner Model and Review Clock
    // rows referencing Concept Identity tables strictly precede them.
    const indexOf = (table: typeof LEARN_PHASE_E_COLLECTIONS[number]) => LEARN_PHASE_E_COLLECTIONS.indexOf(table)
    for (const dependent of ['learnLearnerModelEvents', 'learnLearnerModelProjections', 'learnReviewClocks'] as const) {
      for (const referenced of ['learnConceptObservationLinks', 'learnConceptCapabilities', 'learnConcepts'] as const) {
        expect(indexOf(dependent), `${dependent} must precede ${referenced}`).toBeLessThan(indexOf(referenced))
      }
    }

    const contractByName = new Map(LEARN_V2_CONTRACT.persistence.tables.map(item => [item.name, item]))
    const auditSlotsEntry = LEARN_MASTERY_LADDER_STORAGE_MANIFEST.find(entry => entry.table === 'learnMasteryLadderAuditSlots')
    expect(auditSlotsEntry?.parentField).toBe('ladderRecordId')
    expect(auditSlotsEntry?.parentIndex).toBe('by_userId_and_ladderRecordId')
    expect(auditSlotsEntry?.indexes).toContainEqual(['userId', 'ladderRecordId'])
    const manifestChecks = [
      ...LEARN_CONCEPT_STORAGE_MANIFEST.map(entry => ({ entry, indexName: (fields: readonly string[]) => learnConceptIndexName(entry.table, fields) })),
      ...LEARN_REVIEW_CLOCK_STORAGE_MANIFEST.map(entry => ({ entry, indexName: (fields: readonly string[]) => learnReviewClockIndexName(entry.table, fields) })),
      ...LEARN_MASTERY_LADDER_STORAGE_MANIFEST.map(entry => ({ entry, indexName: (fields: readonly string[]) => learnMasteryLadderIndexName(entry.table, fields) })),
      ...LEARN_LEARNER_MODEL_STORAGE_MANIFEST.map(entry => ({ entry, indexName: (fields: readonly string[]) => learnLearnerModelIndexName(entry.table, fields) })),
    ]
    for (const { entry, indexName } of manifestChecks) {
      const contractTable = contractByName.get(entry.table)
      expect(contractTable, entry.table).toBeDefined()
      for (const fields of entry.indexes) {
        const name = indexName(fields)
        expect(name.length, `${entry.table}.${name}`).toBeLessThanOrEqual(64)
        expect(contractTable?.indexes.some(index => index.name === name), `${entry.table}.${name}`).toBe(true)
      }
    }
  })

  test('post-commit dispatcher performs zero db or scheduler calls when Phase E capabilities are rolled back off', async () => {
    vi.resetModules()
    vi.doMock('./learn-phase-e-capabilities', async (importOriginal) => {
      const actual = await importOriginal<typeof import('./learn-phase-e-capabilities')>()
      return {
        ...actual,
        HAS_PHASE_E_CAPABILITIES: false,
        LEARN_PHASE_E_CAPABILITIES: Object.freeze({
          conceptIdentity: false,
          fsrsReviewClock: false,
          masteryLadder: false,
          learnerModel: false,
          learnerBriefModelContext: false,
          proofOfLearningUi: false,
        }),
      }
    })
    try {
      const postCommit = await import('../convex/lib/learnPhaseEPostCommit')
      const throwingCtx = {
        db: new Proxy({}, {
          get() {
            throw new Error('Unexpected ctx.db access while Phase E capabilities are off')
          },
        }),
        scheduler: new Proxy({}, {
          get() {
            throw new Error('Unexpected ctx.scheduler access while Phase E capabilities are off')
          },
        }),
      } as unknown as Parameters<typeof dispatchPhaseEPostCommit>[0]

      expect(await postCommit.dispatchPhaseEPostCommit(throwingCtx, {
        kind: 'mastery_attempt_committed',
        userId: 'user_1',
        learningVoidId: 'void_1' as Id<'learningVoids'>,
        blueprintRevisionId: 'rev_1' as Id<'learnBlueprintRevisions'>,
        objectiveId: 'obj_1' as Id<'learnObjectives'>,
        attemptId: 'att_1' as Id<'masteryAttempts'>,
        acceptedAtUtcMs: 1_800_000_000_000,
        scoreCommittedAtUtcMs: 1_800_000_001_000,
        passed: true,
      })).toEqual({ status: 'disabled', dispatched: false })

      expect(await postCommit.dispatchPhaseEMasteryAttemptPostCommit(throwingCtx, {
        userId: 'user_1',
        learningVoidId: 'void_1' as Id<'learningVoids'>,
        blueprintRevisionId: 'rev_1' as Id<'learnBlueprintRevisions'>,
        objectiveId: 'obj_1' as Id<'learnObjectives'>,
        attemptId: 'att_1' as Id<'masteryAttempts'>,
        acceptedAtUtcMs: 1_800_000_000_000,
        scoreCommittedAtUtcMs: 1_800_000_001_000,
        passed: true,
      })).toEqual({ status: 'disabled', dispatched: false })

      expect(await postCommit.dispatchPhaseEAssessmentAcceptancePostCommit(throwingCtx, {
        userId: 'user_1',
        learningVoidId: 'void_1' as Id<'learningVoids'>,
        blueprintRevisionId: 'rev_1' as Id<'learnBlueprintRevisions'>,
        objectiveId: 'obj_1' as Id<'learnObjectives'>,
        submissionId: 'sub_1' as Id<'learnResponses'>,
        acceptedAtUtcMs: 1_800_000_000_000,
      })).toEqual({ status: 'disabled', dispatched: false })

      expect(await postCommit.dispatchPhaseEPracticeActivityPostCommit(throwingCtx, {
        userId: 'user_1',
        submissionId: 'sub_1' as Id<'learnResponses'>,
        acceptedAtUtcMs: 1_800_000_000_000,
      })).toEqual({ status: 'disabled', dispatched: false })

      expect(await postCommit.dispatchPhaseEReviewItemPostCommit(throwingCtx, {
        userId: 'user_1',
        reviewItemId: 'rev_item_1' as Id<'reviewItems'>,
        quality: 4,
        reviewedAtUtcMs: 1_800_000_000_000,
      })).toEqual({ status: 'disabled', dispatched: false })
    }
    finally {
      vi.doUnmock('./learn-phase-e-capabilities')
      vi.resetModules()
    }
  })
})
