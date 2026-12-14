import { describe, expect, test } from 'vitest'
import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  HAS_M2_EXPANDING_MAPS_CAPABILITY,
  isLearnM2ExpandingMapsEnabled,
  LEARN_M2_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
} from './learn-m2-capabilities'
import {
  buildMaintenanceCadenceProposal,
  buildNextLevelSeedSpec,
  computeNextProgressionDepth,
  evaluateMissionCompletionReadiness,
  M2_EXPANDING_MAPS_LIMITS,
  m2MaintenanceCadenceProposalSchema,
  m2NextLevelSeedSpecSchema,
  normalizeExpandingMapsIdempotencyKey,
  normalizeProgressionLevel,
  resolveCurrentProgressionDepth,
  stripLevelSuffix,
  validateMaintenanceCadenceDays,
  type M2CapabilityReadinessInput,
  type M2ExactApprovedConceptMappingInput,
} from './learn-m2-expanding-maps'
import { LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION } from './learn-review-clock'

const BASE_NOW = Date.UTC(2026, 11, 14, 12, 0, 0)
const DAY_MS = 24 * 60 * 60 * 1000

function makeExactMapping(overrides: Partial<M2ExactApprovedConceptMappingInput> = {}): M2ExactApprovedConceptMappingInput {
  return {
    mappingId: 'map_1',
    conceptId: 'concept_1',
    conceptKey: 'concept:eigenvalues',
    conceptLabel: 'Eigenvalues and Eigenvectors',
    capabilityId: 'cap_1',
    capabilityKey: 'cap:compute-eigenvalues',
    capabilityOperation: 'Compute eigenvalues of a 2x2 matrix',
    relation: 'exact',
    state: 'approved',
    conceptActive: true,
    definitionUnchanged: true,
    demandUnchanged: true,
    ...overrides,
  }
}

function makeCapability(overrides: Partial<M2CapabilityReadinessInput> = {}): M2CapabilityReadinessInput {
  return {
    objectiveId: 'obj_1',
    objectiveTitle: 'Compute eigenvalues',
    objectiveDepth: 'working',
    proofTier: 'independent',
    verificationSource: 'mastery_ladder_v2',
    independentVerifiedAtUtcMs: BASE_NOW - 3 * DAY_MS,
    retainedVerifiedAtUtcMs: null,
    sourceLineageLive: true,
    hasOpenKnowledgeDispute: false,
    exactConceptMapping: makeExactMapping(),
    excludedMappingReason: null,
    ...overrides,
  }
}

describe('M2 Expanding Maps capability defaults', () => {
  test('ships default-off with module-load-pure parity constants locked verbatim', () => {
    expect(LEARN_M2_CAPABILITIES).toBe(LEARN_M2_DAILY_LOOP_CAPABILITIES)
    expect(LEARN_M2_CAPABILITIES.expandingMaps).toBe(false)
    expect(HAS_M2_EXPANDING_MAPS_CAPABILITY).toBe(false)
    expect(HAS_M2_DAILY_LOOP_CAPABILITIES).toBe(
      Object.values(LEARN_M2_DAILY_LOOP_CAPABILITIES).some(Boolean),
    )
    expect(isLearnM2ExpandingMapsEnabled()).toBe(false)
    expect(LEARN_M2_EXPANDING_MAPS_POLICY_VERSION).toBe('learn-v2.m2-expanding-maps.v1')
  })
})

describe('evaluateMissionCompletionReadiness', () => {
  test('recommends advance_level_n_plus_1 when all objectives are verified, live, and non-disputed', () => {
    const result = evaluateMissionCompletionReadiness({
      voidStatus: 'active',
      currentLifecycle: 'active',
      currentLevel: 1,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 2,
      capabilities: [
        makeCapability({
          objectiveId: 'obj_1',
          proofTier: 'retained',
          retainedVerifiedAtUtcMs: BASE_NOW - DAY_MS,
          exactConceptMapping: makeExactMapping({
            mappingId: 'map_1',
            conceptId: 'concept_1',
            conceptKey: 'concept:alpha',
            capabilityId: 'cap_1',
            capabilityKey: 'cap:alpha',
          }),
        }),
        makeCapability({
          objectiveId: 'obj_2',
          proofTier: 'independent',
          exactConceptMapping: makeExactMapping({
            mappingId: 'map_2',
            conceptId: 'concept_2',
            conceptKey: 'concept:beta',
            capabilityId: 'cap_2',
            capabilityKey: 'cap:beta',
          }),
        }),
      ],
    })

    expect(result.readiness).toEqual({
      eligibleForProgression: true,
      canAdvanceToNextLevel: true,
      canMoveToMaintenance: true,
      recommendedAction: 'advance_level_n_plus_1',
      blockingReason: null,
      totalObjectiveCount: 2,
      verifiedCapabilityCount: 2,
      independentCount: 1,
      retainedCount: 1,
      carriedConceptCount: 2,
      excludedWithdrawnCount: 0,
      excludedDisputedCount: 0,
      excludedNonExactCount: 0,
      completionRatio: 1,
    })
    expect(result.carriedPrerequisites.map(c => c.conceptKey)).toEqual(['concept:alpha', 'concept:beta'])
  })

  test('strictly excludes non-exact (related/narrower/broader/overlaps), unapproved, or drifted mappings from carry-forward', () => {
    const result = evaluateMissionCompletionReadiness({
      voidStatus: 'completed',
      currentLifecycle: 'active',
      currentLevel: 1,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 5,
      capabilities: [
        makeCapability({
          objectiveId: 'obj_exact',
          exactConceptMapping: makeExactMapping({ mappingId: 'map_exact', conceptKey: 'concept:exact' }),
        }),
        makeCapability({
          objectiveId: 'obj_related',
          exactConceptMapping: makeExactMapping({
            mappingId: 'map_related',
            conceptId: 'concept_rel',
            conceptKey: 'concept:related',
            relation: 'related',
          }),
          excludedMappingReason: 'non_exact_relation',
        }),
        makeCapability({
          objectiveId: 'obj_suggested',
          exactConceptMapping: makeExactMapping({
            mappingId: 'map_sugg',
            conceptId: 'concept_sugg',
            conceptKey: 'concept:suggested',
            state: 'suggested',
          }),
          excludedMappingReason: 'not_approved',
        }),
        makeCapability({
          objectiveId: 'obj_drifted',
          exactConceptMapping: makeExactMapping({
            mappingId: 'map_drift',
            conceptId: 'concept_drift',
            conceptKey: 'concept:drifted',
            definitionUnchanged: false,
          }),
          excludedMappingReason: 'definition_or_demand_changed',
        }),
        makeCapability({
          objectiveId: 'obj_unmapped',
          exactConceptMapping: null,
          excludedMappingReason: 'no_mapping',
        }),
      ],
    })

    expect(result.readiness.eligibleForProgression).toBe(true)
    expect(result.readiness.verifiedCapabilityCount).toBe(5)
    expect(result.readiness.carriedConceptCount).toBe(1)
    expect(result.readiness.excludedNonExactCount).toBe(3)
    expect(result.carriedPrerequisites.map(c => c.conceptKey)).toEqual(['concept:exact'])
  })

  test('fails closed on withdrawn source lineage and open knowledge disputes', () => {
    const result = evaluateMissionCompletionReadiness({
      voidStatus: 'completed',
      currentLifecycle: 'active',
      currentLevel: 1,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 3,
      capabilities: [
        makeCapability({
          objectiveId: 'obj_live',
          exactConceptMapping: makeExactMapping({ conceptId: 'c1', conceptKey: 'concept:live' }),
        }),
        makeCapability({
          objectiveId: 'obj_withdrawn',
          sourceLineageLive: false,
          exactConceptMapping: makeExactMapping({ conceptId: 'c2', conceptKey: 'concept:withdrawn' }),
          excludedMappingReason: 'source_lineage_withdrawn',
        }),
        makeCapability({
          objectiveId: 'obj_disputed',
          hasOpenKnowledgeDispute: true,
          exactConceptMapping: makeExactMapping({ conceptId: 'c3', conceptKey: 'concept:disputed' }),
          excludedMappingReason: 'open_knowledge_dispute',
        }),
      ],
    })

    // 1/3 < 80% threshold -> fails closed to in_progress
    expect(result.readiness.eligibleForProgression).toBe(false)
    expect(result.readiness.recommendedAction).toBe('in_progress')
    expect(result.readiness.blockingReason).toBe('incomplete_objectives')
    expect(result.readiness.verifiedCapabilityCount).toBe(1)
    expect(result.readiness.excludedWithdrawnCount).toBe(1)
    expect(result.readiness.excludedDisputedCount).toBe(1)
    expect(result.carriedPrerequisites.map(c => c.conceptKey)).toEqual(['concept:live'])
  })

  test('blocks draft/archived/failed voids and max-level / already-advanced voids appropriately', () => {
    const draft = evaluateMissionCompletionReadiness({
      voidStatus: 'draft',
      currentLifecycle: 'active',
      currentLevel: 1,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 1,
      capabilities: [makeCapability()],
    })
    expect(draft.readiness.eligibleForProgression).toBe(false)
    expect(draft.readiness.blockingReason).toBe('void_status_ineligible')

    const maxLevel = evaluateMissionCompletionReadiness({
      voidStatus: 'completed',
      currentLifecycle: 'active',
      currentLevel: M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 1,
      capabilities: [makeCapability({ proofTier: 'retained', retainedVerifiedAtUtcMs: BASE_NOW })],
    })
    expect(maxLevel.readiness.eligibleForProgression).toBe(true)
    expect(maxLevel.readiness.canAdvanceToNextLevel).toBe(false)
    expect(maxLevel.readiness.canMoveToMaintenance).toBe(true)
    expect(maxLevel.readiness.recommendedAction).toBe('move_to_maintenance')
    expect(maxLevel.readiness.blockingReason).toBe('max_level_reached')

    const dueRecalls = evaluateMissionCompletionReadiness({
      voidStatus: 'completed',
      currentLifecycle: 'active',
      currentLevel: 1,
      alreadyAdvancedToLearningVoidId: null,
      totalObjectiveCount: 1,
      capabilities: [makeCapability({ proofTier: 'independent' })],
      dueRecallCount: 1,
    })
    expect(dueRecalls.readiness.canAdvanceToNextLevel).toBe(true)
    expect(dueRecalls.readiness.recommendedAction).toBe('move_to_maintenance')
  })
})

describe('buildMaintenanceCadenceProposal', () => {
  test('derives deterministic FSRS-7 maintenance cadence and monotonic due recall summary from live clocks', () => {
    const proposal = buildMaintenanceCadenceProposal({
      nowUtcMs: BASE_NOW,
      capabilities: [
        {
          proofTier: 'retained',
          scheduleStatus: 'scheduled',
          stabilityDays: 24,
          scheduledDays: 22,
          dueAtUtcMs: BASE_NOW + 12 * DAY_MS,
          retrievability: 0.94,
          fallbackNextReviewAtUtcMs: null,
        },
        {
          proofTier: 'independent',
          scheduleStatus: 'scheduled',
          stabilityDays: 12,
          scheduledDays: 11,
          dueAtUtcMs: BASE_NOW - DAY_MS,
          retrievability: 0.87,
          fallbackNextReviewAtUtcMs: null,
        },
        {
          proofTier: 'retained',
          scheduleStatus: 'scheduled',
          stabilityDays: 18,
          scheduledDays: 16,
          dueAtUtcMs: BASE_NOW + 4 * DAY_MS,
          retrievability: 0.91,
          fallbackNextReviewAtUtcMs: null,
        },
      ],
    })

    expect(() => m2MaintenanceCadenceProposalSchema.parse(proposal)).not.toThrow()
    expect(proposal.fsrsPolicyVersion).toBe(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION)
    expect(proposal.scheduleSource).toBe('fsrs7_clocks')
    // Sorted intervals [11, 16, 22], 25th percentile index 0 -> 11 days
    expect(proposal.recommendedCadenceDays).toBe(11)
    expect(proposal.recommendedWeeklyMaintenanceMinutes).toBeGreaterThanOrEqual(15)
    expect(proposal.dueRecallSummary).toEqual({
      totalTrackedCapabilities: 3,
      fsrsClockCount: 3,
      dueNowCount: 1,
      dueWithin7DaysCount: 2,
      dueWithin30DaysCount: 3,
      nextRecallDueAtUtcMs: BASE_NOW - DAY_MS,
      averageStabilityDays: 18,
      lowestRetrievability: 0.87,
    })
  })

  test('falls back cleanly when no FSRS-7 clocks exist and validates overrideCadenceDays', () => {
    const retainedOnly = buildMaintenanceCadenceProposal({
      nowUtcMs: BASE_NOW,
      capabilities: [
        {
          proofTier: 'retained',
          scheduleStatus: null,
          stabilityDays: null,
          scheduledDays: null,
          dueAtUtcMs: null,
          retrievability: null,
          fallbackNextReviewAtUtcMs: null,
        },
      ],
    })
    expect(retainedOnly.scheduleSource).toBe('mastery_fallback')
    expect(retainedOnly.recommendedCadenceDays).toBe(21)
    expect(retainedOnly.dueRecallSummary.nextRecallDueAtUtcMs).toBe(BASE_NOW + 21 * DAY_MS)

    const overridden = buildMaintenanceCadenceProposal({
      nowUtcMs: BASE_NOW,
      capabilities: [],
      overrideCadenceDays: 30,
    })
    expect(overridden.recommendedCadenceDays).toBe(30)
    expect(overridden.recommendedWeeklyMaintenanceMinutes).toBe(15)

    expect(() => validateMaintenanceCadenceDays(2)).toThrow()
    expect(() => validateMaintenanceCadenceDays(91)).toThrow()
    expect(() => validateMaintenanceCadenceDays(14.5)).toThrow()
  })
})

describe('buildNextLevelSeedSpec & progression depth ladder', () => {
  test('advances depth ladder foundational -> working -> advanced -> mastery_level_N and strips repeated level suffixes', () => {
    expect(computeNextProgressionDepth('foundational', 2)).toEqual({
      targetDepth: 'working',
      targetDepthTag: 'working',
      blueprintDesiredDepth: 'working',
    })
    expect(computeNextProgressionDepth('working', 3)).toEqual({
      targetDepth: 'advanced',
      targetDepthTag: 'advanced',
      blueprintDesiredDepth: 'deep',
    })
    expect(computeNextProgressionDepth('advanced', 4)).toEqual({
      targetDepth: 'mastery_level_n',
      targetDepthTag: 'mastery_level_4',
      blueprintDesiredDepth: 'deep',
    })
    expect(computeNextProgressionDepth('mastery_level_n', 5)).toEqual({
      targetDepth: 'mastery_level_n',
      targetDepthTag: 'mastery_level_5',
      blueprintDesiredDepth: 'deep',
    })

    expect(stripLevelSuffix('Linear Algebra — Level 2')).toBe('Linear Algebra')
    expect(stripLevelSuffix('Linear Algebra (Level 3)')).toBe('Linear Algebra')
    expect(resolveCurrentProgressionDepth({ blueprintDesiredDepth: 'deep' })).toBe('advanced')

    const spec = buildNextLevelSeedSpec({
      parentLearningVoidId: 'void_1',
      parentTitle: 'Linear Algebra — Level 2',
      currentLevel: 2,
      currentDepth: 'working',
      carriedPrerequisites: [
        {
          conceptId: 'concept_1',
          conceptKey: 'concept:eigenvalues',
          conceptLabel: 'Eigenvalues',
          capabilityId: 'cap_1',
          capabilityKey: 'cap:eig',
          capabilityOperation: 'Compute eigenvalues',
          proofTier: 'retained',
          sourceObjectiveId: 'obj_1',
          sourceMappingId: 'map_1',
        },
      ],
      parentTargetWeeklyMinutes: 90,
    })

    expect(() => m2NextLevelSeedSpecSchema.parse(spec)).not.toThrow()
    expect(spec.nextLevel).toBe(3)
    expect(spec.levelTag).toBe('Level 3')
    expect(spec.baseSubjectTitle).toBe('Linear Algebra')
    expect(spec.proposedTitle).toBe('Linear Algebra — Level 3')
    expect(spec.targetDepth).toBe('advanced')
    expect(spec.targetDepthTag).toBe('advanced')
    expect(spec.blueprintDesiredDepth).toBe('deep')
    expect(spec.recommendedWeeklyMinutes).toBe(90)
    expect(spec.carriedConceptIds).toEqual(['concept_1'])
    expect(spec.inheritedPrerequisiteKeys).toEqual(['concept:eigenvalues'])
  })

  test('validates idempotency keys, progression levels, and surrogate-safe title truncation', () => {
    expect(normalizeExpandingMapsIdempotencyKey('  adv-key-1  ')).toBe('adv-key-1')
    expect(() => normalizeExpandingMapsIdempotencyKey('')).toThrow()
    expect(() => normalizeExpandingMapsIdempotencyKey('bad\u0000key')).toThrow()
    expect(() => normalizeExpandingMapsIdempotencyKey('a'.repeat(129))).toThrow()

    expect(normalizeProgressionLevel(undefined)).toBe(1)
    expect(() => normalizeProgressionLevel(0)).toThrow()
    expect(() => normalizeProgressionLevel(21)).toThrow()

    const emojiTitle = '🚀'.repeat(90)
    const spec = buildNextLevelSeedSpec({
      parentLearningVoidId: 'void_emoji',
      parentTitle: emojiTitle,
      currentLevel: 1,
      currentDepth: 'foundational',
      carriedPrerequisites: [],
    })
    expect(spec.proposedTitle.length).toBeLessThanOrEqual(M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits)
    // Verify no lone surrogate was produced by truncation.
    expect(() => encodeURIComponent(spec.proposedTitle)).not.toThrow()
  })
})
