import { describe, expect, test } from 'vitest'
import {
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from './learn-phase-e-capabilities'
import {
  learnKnowledgeEstimateSchema,
  learnSupportEstimateSchema,
  roundLearnerModelDecimal,
} from './learn-v2-learner-model'
import {
  canonicalLearnerModelReplayJson,
  computeKnowledgeEstimateV1,
  computeLearnerModelReplayDigest,
  computeSupportEstimateV1,
  knowledgeAgeWeightUnits,
  knowledgeComponentWeightUnits,
  LEARNER_MODEL_AGE_WEIGHT_UNITS_FRESH,
  LEARNER_MODEL_AGE_WEIGHT_UNITS_MID,
  LEARNER_MODEL_AGE_WEIGHT_UNITS_OLD,
  LEARNER_MODEL_MS_PER_UTC_DAY,
  LEARNER_MODEL_PRIOR_ALPHA_UNITS,
  LEARNER_MODEL_PRIOR_BETA_UNITS,
  LEARNER_MODEL_WEIGHT_DENOMINATOR,
  type KnowledgeObservationInput,
  type SupportObservationInput,
} from './learn-v2-learner-model-math'

const DAY = LEARNER_MODEL_MS_PER_UTC_DAY
const AS_OF = 1_800_000_000_000

function makeKnowledgeObs(
  index: number,
  overrides: Partial<KnowledgeObservationInput> = {},
): KnowledgeObservationInput {
  const acceptedAtUtcMs = overrides.acceptedAtUtcMs ?? (AS_OF - (index + 1) * 60_000)
  return {
    observationId: `obs_${index}`,
    submissionId: `sub_${index}`,
    caseId: `case_${index}`,
    componentKey: 'primary',
    componentRosterSize: 1,
    passed: true,
    status: 'admitted',
    heldOutMeasurement: false,
    acceptedAtUtcMs,
    availableAtUtcMs: acceptedAtUtcMs,
    knowledgeResetEpoch: 0,
    ...overrides,
  }
}

function makeSupportObs(
  index: number,
  overrides: Partial<SupportObservationInput> = {},
): SupportObservationInput {
  const acceptedAtUtcMs = overrides.acceptedAtUtcMs ?? (AS_OF - (index + 1) * 60_000)
  return {
    observationId: `sup_obs_${index}`,
    submissionId: `sup_sub_${index}`,
    status: 'admitted',
    heldOutMeasurement: false,
    acceptedAtUtcMs,
    availableAtUtcMs: acceptedAtUtcMs,
    supportResetEpoch: 0,
    ...overrides,
  }
}

describe('Knowledge Estimator v1 (learn-v2.knowledge-estimate.v1)', () => {
  test('matches exact Beta(1,1) prior and #474 §2 arithmetic examples', () => {
    expect(LEARNER_MODEL_WEIGHT_DENOMINATOR).toBe(3360)
    expect(LEARNER_MODEL_PRIOR_ALPHA_UNITS).toBe(3360)
    expect(LEARNER_MODEL_PRIOR_BETA_UNITS).toBe(3360)

    // 0 observations -> unknown, Beta(1, 1) mean 0.5, dispersion 1/12
    const empty = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [],
    })
    expect(learnKnowledgeEstimateSchema.parse(empty.estimate)).toEqual(empty.estimate)
    expect(empty.estimate.policyVersion).toBe(LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION)
    expect(empty.estimate.uncertainty).toBe('unknown')
    expect(empty.estimate.direction).toBe('none')
    expect(empty.estimate.posteriorMean).toBe(0.5)
    expect(empty.estimate.posteriorDispersion).toBe(roundLearnerModelDecimal(1 / 12))
    expect(empty.estimate.latestAcceptedAtUtcMs).toBeNull()
    expect(empty.estimate.nextAgeTransitionAtUtcMs).toBeNull()

    // #474 §2 Example 1: 1 fresh case pass (m=1) -> a=2, b=1, p=2/3 (0.666667), 'sparse'
    const oneFreshPass = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [makeKnowledgeObs(1, { passed: true, componentRosterSize: 1 })],
    })
    expect(oneFreshPass.estimate.uncertainty).toBe('sparse')
    expect(oneFreshPass.estimate.direction).toBe('none')
    expect(oneFreshPass.estimate.positiveWeightUnits).toBe(3360)
    expect(oneFreshPass.estimate.negativeWeightUnits).toBe(0)
    expect(oneFreshPass.estimate.freshWeightUnits).toBe(3360)
    expect(oneFreshPass.estimate.posteriorMean).toBe(0.666667)
    expect(oneFreshPass.estimate.posteriorDispersion).toBe(roundLearnerModelDecimal(2 / 36))
    expect(oneFreshPass.estimate.distinctCaseCount).toBe(1)
    expect(oneFreshPass.estimate.freshDistinctCaseCount).toBe(1)

    // #474 §2 Example 2: 1 fresh pass + 1 fresh failure (m=1 each) -> a=2, b=2, p=0.5, 'mixed'
    const mixed = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { passed: true }),
        makeKnowledgeObs(2, { passed: false }),
      ],
    })
    expect(mixed.estimate.uncertainty).toBe('mixed')
    expect(mixed.estimate.direction).toBe('none')
    expect(mixed.estimate.positiveWeightUnits).toBe(3360)
    expect(mixed.estimate.negativeWeightUnits).toBe(3360)
    expect(mixed.estimate.posteriorMean).toBe(0.5)
    expect(mixed.estimate.posteriorDispersion).toBe(0.05)

    // 2 fresh passes -> a=3, b=1, p=0.75, var=0.0375, 'ready', 'more_passes'
    const twoFreshPasses = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { passed: true }),
        makeKnowledgeObs(2, { passed: true }),
      ],
    })
    expect(twoFreshPasses.estimate.uncertainty).toBe('ready')
    expect(twoFreshPasses.estimate.direction).toBe('more_passes')
    expect(twoFreshPasses.estimate.posteriorMean).toBe(0.75)
    expect(twoFreshPasses.estimate.posteriorDispersion).toBe(0.0375)

    // 2 fresh failures -> a=1, b=3, p=0.25, 'ready', 'more_failures'
    const twoFreshFails = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { passed: false }),
        makeKnowledgeObs(2, { passed: false }),
      ],
    })
    expect(twoFreshFails.estimate.uncertainty).toBe('ready')
    expect(twoFreshFails.estimate.direction).toBe('more_failures')
    expect(twoFreshFails.estimate.posteriorMean).toBe(0.25)

    // Balanced 'ready': 2 fresh passes (+2.0) + 4 mid-age [30, 60) failures (-2.0) -> a=3, b=3, p=0.5, 'balanced'
    const balancedReady = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { passed: true, acceptedAtUtcMs: AS_OF - 1 * DAY }),
        makeKnowledgeObs(2, { passed: true, acceptedAtUtcMs: AS_OF - 2 * DAY }),
        makeKnowledgeObs(3, { passed: false, acceptedAtUtcMs: AS_OF - 35 * DAY }),
        makeKnowledgeObs(4, { passed: false, acceptedAtUtcMs: AS_OF - 36 * DAY }),
        makeKnowledgeObs(5, { passed: false, acceptedAtUtcMs: AS_OF - 37 * DAY }),
        makeKnowledgeObs(6, { passed: false, acceptedAtUtcMs: AS_OF - 38 * DAY }),
      ],
    })
    expect(balancedReady.estimate.uncertainty).toBe('ready')
    expect(balancedReady.estimate.direction).toBe('balanced')
    expect(balancedReady.estimate.positiveWeightUnits).toBe(6720)
    expect(balancedReady.estimate.negativeWeightUnits).toBe(6720)
    expect(balancedReady.estimate.posteriorMean).toBe(0.5)
  })

  test('maintains exact 1/3360 integer rational parity across all m in 1..8 and all age brackets', () => {
    const brackets = [
      { ageMs: 0, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_FRESH, label: '[0, 30)' },
      { ageMs: 30 * DAY - 1, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_FRESH, label: '30d - 1ms' },
      { ageMs: 30 * DAY, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_MID, label: '30d exact' },
      { ageMs: 60 * DAY - 1, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_MID, label: '60d - 1ms' },
      { ageMs: 60 * DAY, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_OLD, label: '60d exact' },
      { ageMs: 90 * DAY - 1, expected: LEARNER_MODEL_AGE_WEIGHT_UNITS_OLD, label: '90d - 1ms' },
    ] as const

    expect(knowledgeAgeWeightUnits(-1)).toBe(0)
    expect(knowledgeAgeWeightUnits(90 * DAY)).toBe(0)

    for (const bracket of brackets) {
      expect(knowledgeAgeWeightUnits(bracket.ageMs), bracket.label).toBe(bracket.expected)
      for (let m = 1; m <= 8; m++) {
        const unit = knowledgeComponentWeightUnits(bracket.expected, m)
        expect(Number.isSafeInteger(unit)).toBe(true)
        expect(unit * m).toBe(bracket.expected)

        // Full roster of m components sums to exactly 1 canonical assessment weight unit.
        const observations = Array.from({ length: m }, (_, idx) =>
          makeKnowledgeObs(1, {
            observationId: `obs_${m}_${idx}`,
            submissionId: `sub_${m}`,
            caseId: `case_${m}`,
            componentKey: `c${idx + 1}`,
            componentRosterSize: m,
            passed: true,
            acceptedAtUtcMs: AS_OF - bracket.ageMs,
          }),
        )
        const result = computeKnowledgeEstimateV1({
          asOfUtcMs: AS_OF,
          view: 'live_teaching',
          activeKnowledgeResetEpoch: 0,
          observations,
        })
        expect(result.estimate.positiveWeightUnits).toBe(bracket.expected)
        expect(result.estimate.negativeWeightUnits).toBe(0)
        expect(result.estimate.groupCount).toBe(1)
      }
    }
  })

  test('freezes 1/m component shares without reallocation on retraction or unmapped sibling components', () => {
    // m=2 assessment where component 2 is retracted (withdrawn) -> component 1 keeps 1/2 (1680), NEVER reallocated to 3360, 0 failure added.
    const partialRetracted = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, {
          submissionId: 'sub_1',
          caseId: 'case_1',
          componentKey: 'c1',
          componentRosterSize: 2,
          passed: true,
          status: 'admitted',
        }),
        makeKnowledgeObs(2, {
          submissionId: 'sub_1',
          caseId: 'case_1',
          componentKey: 'c2',
          componentRosterSize: 2,
          passed: true,
          status: 'withdrawn',
        }),
      ],
    })
    expect(partialRetracted.estimate.positiveWeightUnits).toBe(1680)
    expect(partialRetracted.estimate.negativeWeightUnits).toBe(0)
    expect(partialRetracted.estimate.freshWeightUnits).toBe(1680)
    expect(partialRetracted.estimate.uncertainty).toBe('sparse')
    expect(partialRetracted.estimate.posteriorMean).toBe(roundLearnerModelDecimal(1.5 / 2.5))

    // 2 fresh distinct cases each with 1 of m=2 admitted -> 2 cases but only 1.0 fresh unit (< 1.5) -> 'sparse'
    const twoHalfCases = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { caseId: 'case_1', componentKey: 'c1', componentRosterSize: 2, passed: true }),
        makeKnowledgeObs(2, { caseId: 'case_2', componentKey: 'c1', componentRosterSize: 2, passed: true }),
      ],
    })
    expect(twoHalfCases.estimate.freshDistinctCaseCount).toBe(2)
    expect(twoHalfCases.estimate.freshWeightUnits).toBe(3360)
    expect(twoHalfCases.estimate.uncertainty).toBe('sparse')
    expect(twoHalfCases.estimate.direction).toBe('none')

    // Case 1 (m=1, 1.0) + Case 2 (m=2, 1 admitted = 0.5) -> 2 cases & 5040 (1.5) fresh units -> 'ready'!
    const exactThreshold = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { caseId: 'case_1', componentKey: 'c1', componentRosterSize: 1, passed: true }),
        makeKnowledgeObs(2, { caseId: 'case_2', componentKey: 'c1', componentRosterSize: 2, passed: true }),
      ],
    })
    expect(exactThreshold.estimate.freshDistinctCaseCount).toBe(2)
    expect(exactThreshold.estimate.freshWeightUnits).toBe(5040)
    expect(exactThreshold.estimate.uncertainty).toBe('ready')
    expect(exactThreshold.estimate.direction).toBe('more_passes')
  })

  test('enforces 1 observation group per (target, caseId) picking earliest novel attempt and caps active window at newest 32 groups', () => {
    // Duplicate/grouped submissions sharing the same caseId collapse to the EARLIEST acceptedAtUtcMs
    // (original novel attempt per #474 §1), never double-counting into 'ready'.
    const duplicateCase = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { submissionId: 'sub_later', caseId: 'same_case', passed: true, acceptedAtUtcMs: AS_OF - 1 * DAY }),
        makeKnowledgeObs(2, { submissionId: 'sub_earliest', caseId: 'same_case', passed: false, acceptedAtUtcMs: AS_OF - 5 * DAY }),
      ],
    })
    expect(duplicateCase.estimate.groupCount).toBe(1)
    expect(duplicateCase.estimate.distinctCaseCount).toBe(1)
    expect(duplicateCase.estimate.positiveWeightUnits).toBe(0)
    expect(duplicateCase.estimate.negativeWeightUnits).toBe(3360)
    expect(duplicateCase.estimate.latestAcceptedAtUtcMs).toBe(AS_OF - 5 * DAY)
    expect(duplicateCase.estimate.uncertainty).toBe('sparse')

    // 40 distinct fresh cases -> selects strictly newest 32.
    const fortyCases = Array.from({ length: 40 }, (_, idx) =>
      makeKnowledgeObs(idx, {
        caseId: `case_${idx}`,
        submissionId: `sub_${idx}`,
        // Make the 8 oldest (idx 32..39) failures; newest 32 (idx 0..31) passes.
        passed: idx < 32,
        acceptedAtUtcMs: AS_OF - (idx + 1) * 60_000,
      }),
    )
    const capped = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: fortyCases,
    })
    expect(capped.estimate.groupCount).toBe(32)
    expect(capped.estimate.positiveWeightUnits).toBe(32 * 3360)
    expect(capped.estimate.negativeWeightUnits).toBe(0)
    expect(capped.estimate.uncertainty).toBe('ready')
  })

  test('reports stale for [30, 90) and > 90d historical results (never misreported as unknown) and ages without failures', () => {
    // 45-day-old pass -> weight reduced to 0.5 (1680), zero failure weight, uncertainty = 'stale'.
    const midAge = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [makeKnowledgeObs(1, { passed: true, acceptedAtUtcMs: AS_OF - 45 * DAY })],
    })
    expect(midAge.estimate.uncertainty).toBe('stale')
    expect(midAge.estimate.direction).toBe('none')
    expect(midAge.estimate.positiveWeightUnits).toBe(1680)
    expect(midAge.estimate.negativeWeightUnits).toBe(0)
    expect(midAge.estimate.nextAgeTransitionAtUtcMs).toBe(AS_OF - 45 * DAY + 60 * DAY)

    // 100-day-old pass in observations array -> 0 active weight, STILL 'stale' (never 'unknown'!).
    const expiredInArray = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [makeKnowledgeObs(1, { passed: true, acceptedAtUtcMs: AS_OF - 100 * DAY })],
    })
    expect(expiredInArray.estimate.uncertainty).toBe('stale')
    expect(expiredInArray.estimate.direction).toBe('none')
    expect(expiredInArray.estimate.groupCount).toBe(0)
    expect(expiredInArray.estimate.positiveWeightUnits).toBe(0)
    expect(expiredInArray.estimate.negativeWeightUnits).toBe(0)
    expect(expiredInArray.estimate.latestAcceptedAtUtcMs).toBe(AS_OF - 100 * DAY)

    // > 90d historical lookup passed via `historicalLatestEligibleAcceptedAtUtcMs` -> 'stale', never 'unknown'!
    const expiredViaLookup = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [],
      historicalLatestEligibleAcceptedAtUtcMs: AS_OF - 150 * DAY,
    })
    expect(expiredViaLookup.estimate.uncertainty).toBe('stale')
    expect(expiredViaLookup.estimate.direction).toBe('none')
    expect(expiredViaLookup.estimate.latestAcceptedAtUtcMs).toBe(AS_OF - 150 * DAY)

    // Disagreement only looks at newest <= 3 fresh groups: 3 newest fresh passes + 4th fresh failure -> 'ready'!
    const recoveredFresh = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, { passed: true, acceptedAtUtcMs: AS_OF - 1 * DAY }),
        makeKnowledgeObs(2, { passed: true, acceptedAtUtcMs: AS_OF - 2 * DAY }),
        makeKnowledgeObs(3, { passed: true, acceptedAtUtcMs: AS_OF - 3 * DAY }),
        makeKnowledgeObs(4, { passed: false, acceptedAtUtcMs: AS_OF - 10 * DAY }),
      ],
    })
    expect(recoveredFresh.estimate.uncertainty).toBe('ready')
    expect(recoveredFresh.estimate.direction).toBe('more_passes')
  })

  test('handles unavailable states (fence, paused, source unavailable, open dispute) without strengthening remaining evidence', () => {
    const baseTwoPasses = [
      makeKnowledgeObs(1, { passed: true }),
      makeKnowledgeObs(2, { passed: true }),
    ]

    for (const flag of [
      { authorityFenceActive: true },
      { personalizationEnabled: false },
      { sourceUnavailable: true },
      { openDisputeCount: 1 },
    ] as const) {
      const result = computeKnowledgeEstimateV1({
        asOfUtcMs: AS_OF,
        view: 'live_teaching',
        activeKnowledgeResetEpoch: 0,
        observations: baseTwoPasses,
        ...flag,
      })
      expect(result.estimate.uncertainty).toBe('unavailable')
      expect(result.estimate.direction).toBe('none')
      expect(result.estimate.positiveWeightUnits).toBe(0)
      expect(result.estimate.groupCount).toBe(0)
    }

    // Open dispute on 1 in-window failing observation withholds the entire target ('unavailable')
    // instead of removing the failure and strengthening the 2 remaining passes, AND populates
    // nextAgeTransitionAtUtcMs with the disputed observation's 90-day expiry (#7).
    const disputedAcceptedAt = AS_OF - 10 * DAY
    const disputedFailure = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        ...baseTwoPasses,
        makeKnowledgeObs(3, { passed: false, status: 'disputed', acceptedAtUtcMs: disputedAcceptedAt }),
      ],
    })
    expect(disputedFailure.estimate.uncertainty).toBe('unavailable')
    expect(disputedFailure.estimate.direction).toBe('none')
    expect(disputedFailure.estimate.reasonCode).toBe('open_dispute')
    expect(disputedFailure.estimate.nextAgeTransitionAtUtcMs).toBe(disputedAcceptedAt + 90 * DAY)
  })

  test('strictly excludes held-out measurements in live_teaching and gates offline_eval by availableAtUtcMs', () => {
    const heldOutObs = [
      makeKnowledgeObs(1, {
        passed: true,
        heldOutMeasurement: true,
        acceptedAtUtcMs: AS_OF - 2 * DAY,
        availableAtUtcMs: AS_OF - 1 * DAY,
      }),
      makeKnowledgeObs(2, {
        passed: true,
        heldOutMeasurement: true,
        acceptedAtUtcMs: AS_OF - 1 * DAY,
        availableAtUtcMs: AS_OF + 1_000, // Not yet available at AS_OF
      }),
    ]

    // live_teaching strictly excludes ALL held-out outcomes even when availableAt <= asOfUtcMs.
    const live = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: heldOutObs,
    })
    expect(live.estimate.uncertainty).toBe('unknown')
    expect(live.estimate.groupCount).toBe(0)

    // offline_eval at AS_OF admits obs 1 (availableAt <= AS_OF) and excludes obs 2 (availableAt > AS_OF).
    const offlineBeforeSecond = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'offline_eval',
      activeKnowledgeResetEpoch: 0,
      observations: heldOutObs,
    })
    expect(offlineBeforeSecond.estimate.groupCount).toBe(1)
    expect(offlineBeforeSecond.estimate.uncertainty).toBe('sparse')

    // offline_eval at AS_OF + 1_000 admits both -> 'ready'.
    const offlineAfterSecond = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF + 1_000,
      view: 'offline_eval',
      activeKnowledgeResetEpoch: 0,
      observations: heldOutObs,
    })
    expect(offlineAfterSecond.estimate.groupCount).toBe(2)
    expect(offlineAfterSecond.estimate.uncertainty).toBe('ready')

    // Regression (#4): live_teaching also excludes future-available non-held-out observations (availableAtUtcMs > asOfUtcMs).
    const futureLive = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: [
        makeKnowledgeObs(1, {
          passed: true,
          heldOutMeasurement: false,
          acceptedAtUtcMs: AS_OF - 1 * DAY,
          availableAtUtcMs: AS_OF + 1_000,
        }),
      ],
    })
    expect(futureLive.estimate.uncertainty).toBe('unknown')
    expect(futureLive.estimate.groupCount).toBe(0)
  })

  test('produces deterministic 6-decimal canonical JSON replay digests invariant to input ordering', () => {
    const obsA = [
      makeKnowledgeObs(1, { caseId: 'c1', passed: true, acceptedAtUtcMs: AS_OF - 1 * DAY }),
      makeKnowledgeObs(2, { caseId: 'c2', passed: true, acceptedAtUtcMs: AS_OF - 2 * DAY, componentRosterSize: 3 }),
      makeKnowledgeObs(3, { caseId: 'c3', passed: false, acceptedAtUtcMs: AS_OF - 40 * DAY }),
    ]
    const obsB = [obsA[2]!, obsA[0]!, obsA[1]!]

    const resultA = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: obsA,
    })
    const resultB = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      observations: obsB,
    })

    expect(resultA.replayDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(resultA.replayDigest).toBe(resultB.replayDigest)
    expect(resultA.canonicalJson).toBe(resultB.canonicalJson)

    // Verify 6-decimal formatting stability in canonical replay JSON.
    const serialized = canonicalLearnerModelReplayJson({ value: 2 / 3, integer: 42 })
    expect(serialized).toBe('{"integer":42,"value":"0.666667"}')
    expect(computeLearnerModelReplayDigest({ value: 2 / 3, integer: 42 }).replayDigest)
      .toBe(computeLearnerModelReplayDigest({ integer: 42, value: 0.6666666666666666 }).replayDigest)
  })
})

describe('Support Estimator v1 (learn-v2.support-estimate.v1)', () => {
  test('computes Laplace-smoothed help & error rates with exact n>=3 and rate>=0.60 actionability', () => {
    // n=2, k=2 -> (1+2)/(2+2) = 0.75 >= 0.60, but n < 3 -> NOT actionable ('sparse').
    const twoHelp = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: true, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: true, passed: false }),
      ],
    })
    expect(learnSupportEstimateSchema.parse(twoHelp.estimate)).toEqual(twoHelp.estimate)
    expect(twoHelp.estimate.policyVersion).toBe(LEARN_V2_SUPPORT_ESTIMATE_VERSION)
    expect(twoHelp.estimate.availability).toBe('sparse')
    expect(twoHelp.estimate.helpRate).toBe(0.75)
    expect(twoHelp.estimate.helpSignalActionable).toBe(false)
    expect(twoHelp.estimate.errorRate).toBe(0.75)
    expect(twoHelp.estimate.errorSignalActionable).toBe(false)
    expect(twoHelp.estimate.actionableReasonCodes).toEqual([])

    // n=3, k=2 -> (1+2)/(2+3) = 3/5 = 0.60 exactly AND n >= 3 -> actionable!
    const exactBoundary = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: true, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: true, passed: false }),
        makeSupportObs(3, { usedSubstantiveHelp: false, passed: true }),
        // Unknown help should NOT enter help denominator.
        makeSupportObs(4, { usedSubstantiveHelp: 'unknown' }),
      ],
    })
    expect(exactBoundary.estimate.availability).toBe('ready')
    expect(exactBoundary.estimate.observationCount).toBe(4)
    expect(exactBoundary.estimate.helpObservationCount).toBe(3)
    expect(exactBoundary.estimate.helpUsedCount).toBe(2)
    expect(exactBoundary.estimate.helpRate).toBe(0.6)
    expect(exactBoundary.estimate.helpSignalActionable).toBe(true)
    expect(exactBoundary.estimate.errorObservationCount).toBe(3)
    expect(exactBoundary.estimate.errorCount).toBe(2)
    expect(exactBoundary.estimate.errorRate).toBe(0.6)
    expect(exactBoundary.estimate.errorSignalActionable).toBe(true)
    expect(exactBoundary.estimate.actionableReasonCodes).toEqual(['high_help_rate', 'high_error_rate'])

    // n=3, k=1 -> (1+1)/(2+3) = 0.40 < 0.60 -> NOT actionable.
    const belowRate = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: true, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: false, passed: true }),
        makeSupportObs(3, { usedSubstantiveHelp: false, passed: true }),
      ],
    })
    expect(belowRate.estimate.helpRate).toBe(0.4)
    expect(belowRate.estimate.helpSignalActionable).toBe(false)
    expect(belowRate.estimate.errorRate).toBe(0.4)
    expect(belowRate.estimate.errorSignalActionable).toBe(false)
  })

  test('computes diagnostic confidence calibration c=(rating-1)/4 on unassisted responses at n>=3 and caps window at 8 responses within 30d', () => {
    // 2 unassisted pairs -> insufficient_data, null calibration metrics.
    const twoPairs = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
      ],
    })
    expect(twoPairs.estimate.confidencePairCount).toBe(2)
    expect(twoPairs.estimate.confidenceMeanError).toBeNull()
    expect(twoPairs.estimate.confidenceMeanSquaredError).toBeNull()
    expect(twoPairs.confidenceCalibrationDiagnostic).toBe('insufficient_data')

    // Regression (#5): assisted & unknown-assistance responses MUST be excluded from confidence calibration.
    const assistedExcluded = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: true, confidenceRating: 5, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: 'unknown', confidenceRating: 5, passed: false }),
        makeSupportObs(3, { confidenceRating: 5, passed: false }),
      ],
    })
    expect(assistedExcluded.estimate.confidencePairCount).toBe(0)
    expect(assistedExcluded.estimate.confidenceMeanError).toBeNull()
    expect(assistedExcluded.confidenceCalibrationDiagnostic).toBe('insufficient_data')

    // Overconfident: unassisted rating 5 (c=1.0) on 3 failures (y=0) -> meanError = +1.0, MSE = 1.0
    const overconfident = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
        makeSupportObs(2, { usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
        makeSupportObs(3, { usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
      ],
    })
    expect(overconfident.estimate.confidenceMeanError).toBe(1)
    expect(overconfident.estimate.confidenceMeanSquaredError).toBe(1)
    expect(overconfident.confidenceCalibrationDiagnostic).toBe('overconfident')

    // Underconfident: unassisted rating 1 (c=0.0) on 3 passes (y=1) -> meanError = -1.0, MSE = 1.0
    const underconfident = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: false, confidenceRating: 1, passed: true }),
        makeSupportObs(2, { usedSubstantiveHelp: false, confidenceRating: 1, passed: true }),
        makeSupportObs(3, { usedSubstantiveHelp: false, confidenceRating: 1, passed: true }),
      ],
    })
    expect(underconfident.estimate.confidenceMeanError).toBe(-1)
    expect(underconfident.estimate.confidenceMeanSquaredError).toBe(1)
    expect(underconfident.confidenceCalibrationDiagnostic).toBe('underconfident')

    // Calibrated: rating 4 (c=0.75) pass (e=-0.25), rating 2 (c=0.25) fail (e=+0.25), rating 5 (c=1.0) pass (e=0)
    const calibrated = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { usedSubstantiveHelp: false, confidenceRating: 4, passed: true }),
        makeSupportObs(2, { usedSubstantiveHelp: false, confidenceRating: 2, passed: false }),
        makeSupportObs(3, { usedSubstantiveHelp: false, confidenceRating: 5, passed: true }),
      ],
    })
    expect(calibrated.estimate.confidenceMeanError).toBe(0)
    expect(calibrated.estimate.confidenceMeanSquaredError).toBe(roundLearnerModelDecimal((0.0625 + 0.0625 + 0) / 3))
    expect(calibrated.confidenceCalibrationDiagnostic).toBe('calibrated')

    // Regression (#12): multi-row conflicting confidenceRating on same submission is order-invariant (omitted).
    const conflictForward = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(1, { submissionId: 'sub_conflict', usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
        makeSupportObs(2, { submissionId: 'sub_conflict', usedSubstantiveHelp: false, confidenceRating: 2, passed: false }),
      ],
    })
    const conflictReverse = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        makeSupportObs(2, { submissionId: 'sub_conflict', usedSubstantiveHelp: false, confidenceRating: 2, passed: false }),
        makeSupportObs(1, { submissionId: 'sub_conflict', usedSubstantiveHelp: false, confidenceRating: 5, passed: false }),
      ],
    })
    expect(conflictForward.estimate.confidencePairCount).toBe(0)
    expect(conflictForward.replayDigest).toBe(conflictReverse.replayDigest)

    // Window cap & nextAgeTransitionAtUtcMs (#7): 10 responses in 30d + 1 response at 31d -> selects newest 8 only.
    const elevenObs = [
      ...Array.from({ length: 10 }, (_, idx) =>
        makeSupportObs(idx, {
          usedSubstantiveHelp: idx >= 8, // Only oldest 2 (idx 8, 9) used help -> excluded by cap of 8!
          acceptedAtUtcMs: AS_OF - (idx + 1) * DAY,
        }),
      ),
      makeSupportObs(99, {
        usedSubstantiveHelp: true,
        acceptedAtUtcMs: AS_OF - 30 * DAY, // Exactly 30d -> outside [0, 30) window!
      }),
    ]
    const capped = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: elevenObs,
    })
    expect(capped.estimate.observationCount).toBe(8)
    expect(capped.estimate.helpUsedCount).toBe(0)
    // Earliest of the 8 selected responses is at AS_OF - 8*DAY, expiring at AS_OF + 22*DAY.
    expect(capped.nextAgeTransitionAtUtcMs).toBe(AS_OF - 8 * DAY + 30 * DAY)
  })

  test('selects up to 2 recurring verified scorer misconception tags ordered by frequency then ADAPTIVE_MISCONCEPTION_TAGS catalogue order and emits zero learning styles', () => {
    const result = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        // Same submission with two component links tagging 'evidence_mismatch' counts as ONLY 1 distinct result!
        makeSupportObs(1, { submissionId: 'sub_1', misconceptionTags: ['evidence_mismatch', 'calculation_or_unit_error'], acceptedAtUtcMs: AS_OF - 1 * DAY }),
        makeSupportObs(2, { submissionId: 'sub_1', misconceptionTags: ['evidence_mismatch'], acceptedAtUtcMs: AS_OF - 1 * DAY }),
        makeSupportObs(3, { submissionId: 'sub_2', misconceptionTags: ['calculation_or_unit_error', 'unsupported_claim'], acceptedAtUtcMs: AS_OF - 2 * DAY }),
        makeSupportObs(4, { submissionId: 'sub_3', misconceptionTags: ['missing_required_step', 'unsupported_claim'], acceptedAtUtcMs: AS_OF - 3 * DAY }),
        makeSupportObs(5, { submissionId: 'sub_4', misconceptionTags: ['missing_required_step'], acceptedAtUtcMs: AS_OF - 4 * DAY }),
      ],
    })
    // All 3 tags ('missing_required_step', 'unsupported_claim', 'calculation_or_unit_error') appear in 2 distinct responses.
    // Stage B (#4): tied tags tie-break by ADAPTIVE_MISCONCEPTION_TAGS catalogue order:
    // index 0 ('missing_required_step') and index 1 ('unsupported_claim') beat index 6 ('calculation_or_unit_error'),
    // even though 'calculation_or_unit_error' is alphabetically earlier!
    expect(result.estimate.recurringMisconceptionTags).toEqual(['missing_required_step', 'unsupported_claim'])
    expect(result.estimate.actionableReasonCodes).toContain('recurring_misconception')

    // Strictly zero learning-style labels or fields in output or canonical JSON.
    const serialized = `${JSON.stringify(result.estimate)} ${result.canonicalJson}`.toLowerCase()
    for (const forbidden of ['learningstyle', 'learning_style', 'vark', 'visual', 'auditory', 'kinesthetic']) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  test('marks Support unavailable when paused, fenced, or open dispute touches in-window evidence, and gates held-out views', () => {
    const base = [
      makeSupportObs(1, { usedSubstantiveHelp: true }),
      makeSupportObs(2, { usedSubstantiveHelp: true }),
      makeSupportObs(3, { usedSubstantiveHelp: true }),
    ]

    expect(computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: base,
      personalizationEnabled: false,
    }).estimate.availability).toBe('unavailable')

    expect(computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: base,
      authorityFenceActive: true,
    }).estimate.availability).toBe('unavailable')

    const disputedSupportAcceptedAt = AS_OF - 5 * DAY
    const disputedSupport = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: [
        ...base,
        makeSupportObs(4, { status: 'disputed', usedSubstantiveHelp: true, acceptedAtUtcMs: disputedSupportAcceptedAt }),
      ],
    })
    expect(disputedSupport.estimate.availability).toBe('unavailable')
    expect(disputedSupport.nextAgeTransitionAtUtcMs).toBe(disputedSupportAcceptedAt + 30 * DAY)

    // Stage B Delta (#3): explicit `openDisputeNextExpiryAtUtcMs: null` (non-expiring dispute) stays null
    // even when an in-window `status: 'disputed'` observation is also present.
    const nonExpiringSupportDispute = computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      openDisputeCount: 1,
      openDisputeNextExpiryAtUtcMs: null,
      observations: [
        makeSupportObs(4, { status: 'disputed', usedSubstantiveHelp: true, acceptedAtUtcMs: disputedSupportAcceptedAt }),
      ],
    })
    expect(nonExpiringSupportDispute.estimate.availability).toBe('unavailable')
    expect(nonExpiringSupportDispute.nextAgeTransitionAtUtcMs).toBeNull()

    const nonExpiringKnowledgeDispute = computeKnowledgeEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: 0,
      openDisputeCount: 1,
      openDisputeNextExpiryAtUtcMs: null,
      observations: [
        makeKnowledgeObs(4, { status: 'disputed', passed: true, acceptedAtUtcMs: AS_OF - 5 * DAY }),
      ],
    })
    expect(nonExpiringKnowledgeDispute.estimate.uncertainty).toBe('unavailable')
    expect(nonExpiringKnowledgeDispute.estimate.nextAgeTransitionAtUtcMs).toBeNull()

    // Held-out Support observation is excluded in live_teaching, admitted in offline_eval once available.
    const heldOut = [
      makeSupportObs(1, {
        heldOutMeasurement: true,
        usedSubstantiveHelp: true,
        acceptedAtUtcMs: AS_OF - 1 * DAY,
        availableAtUtcMs: AS_OF + 5_000,
      }),
    ]
    expect(computeSupportEstimateV1({
      asOfUtcMs: AS_OF + 10_000,
      view: 'live_teaching',
      activeSupportResetEpoch: 0,
      observations: heldOut,
    }).estimate.availability).toBe('unknown')

    expect(computeSupportEstimateV1({
      asOfUtcMs: AS_OF,
      view: 'offline_eval',
      activeSupportResetEpoch: 0,
      observations: heldOut,
    }).estimate.availability).toBe('unknown')

    expect(computeSupportEstimateV1({
      asOfUtcMs: AS_OF + 5_000,
      view: 'offline_eval',
      activeSupportResetEpoch: 0,
      observations: heldOut,
    }).estimate.observationCount).toBe(1)
  })
})
