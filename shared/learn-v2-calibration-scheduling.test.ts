import { describe, expect, test } from 'vitest'
import {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
  deriveCalibrationRestorationMinutes,
  deriveDelayedCheckBudgetMinutes,
  deriveObjectiveWorkload,
  findNextAvailableWindowV2,
  projectSafeWorkloadSummary,
  rebuildStudyPlanObligationsV2,
  scheduleStudyPlan,
  scheduleStudyPlanV2,
  type LearnCalibrationProof,
  type ObjectiveWorkloadPinV2,
  type StudyPlanSchedulingInputV2,
} from './learn-v2-scheduling'

const BASE_ACCEPTED_AT = Date.UTC(2030, 10, 5, 14, 0, 0) // 2030-11-05T14:00:00Z (EST -05:00 -> 09:00 America/Toronto)
const BASE_NOW = BASE_ACCEPTED_AT + 60_000
const TIMEZONE = 'America/Toronto'
const BLUEPRINT_ID = 'bp-d7-1'

const WEEKDAY_AVAILABILITY = [
  { weekday: 1, start: '09:00', end: '13:00' },
  { weekday: 2, start: '09:00', end: '13:00' },
  { weekday: 3, start: '09:00', end: '13:00' },
  { weekday: 4, start: '09:00', end: '13:00' },
  { weekday: 5, start: '09:00', end: '13:00' },
]

function validProof(overrides: Partial<LearnCalibrationProof> = {}): LearnCalibrationProof {
  return {
    attemptId: 'att-cal-a',
    blueprintRevisionId: BLUEPRINT_ID,
    objectiveId: 'obj-a',
    proofDigest: `sha256:${'a'.repeat(64)}`,
    completedCalibrationItemCount: 3,
    scorePercent: 85,
    serverScored: true,
    coversAssessmentContract: true,
    assisted: false,
    priorExposure: 'unexposed',
    validityStatus: 'valid',
    acceptedT0EvidenceCurrent: true,
    rubricMatchesCurrent: true,
    acceptedAtUtcMs: BASE_ACCEPTED_AT,
    ...overrides,
  }
}

function toPin(
  workload: ReturnType<typeof deriveObjectiveWorkload>,
  order: number,
  prerequisiteIds: string[] = [],
): ObjectiveWorkloadPinV2 {
  return {
    id: workload.objectiveId,
    order,
    originalEstimatedMinutes: workload.originalEstimatedMinutes,
    effectiveMinutes: workload.effectiveMinutes,
    treatment: workload.treatment,
    supersededByMastery: workload.supersededByMastery,
    supportingAttemptId: workload.supportingAttemptId,
    proofDigest: workload.proofDigest,
    expiresAtUtcMs: workload.expiresAtUtcMs,
    workloadPolicyVersion: workload.policyVersion,
    prerequisiteIds,
    priority: workload.priority,
    delayedCheckDurationMinutes: workload.delayedCheckDurationMinutes,
  }
}

function baseV2Input(overrides: Partial<StudyPlanSchedulingInputV2> = {}): StudyPlanSchedulingInputV2 {
  return {
    version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
    nowUtcMs: BASE_NOW,
    timezone: TIMEZONE,
    startLocalDate: '2030-11-06',
    targetLocalDate: '2030-12-06',
    sessionMinutes: 30,
    minRestMinutes: 15,
    availability: WEEKDAY_AVAILABILITY,
    blackoutDates: [],
    reviewIntervalsDays: [1, 3],
    objectives: [],
    retainedReviews: [],
    contingentDelayedObligations: [],
    ...overrides,
  }
}

describe('Phase D7 (#456): Shared calibration workload derivation & v2 obligation scheduling', () => {
  test('qualifying 90m objective compresses to 15m learning with unchanged +1/+3 reviews (45m vs 120m), A=90/B=60 compresses to 135m/3L/4R vs 210m/5L/4R, and 15m gets no further reduction', () => {
    const compactA = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-a', attemptId: 'att-a' }),
    })
    const standardA = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    })
    const standardB = deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 60,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    })
    const compact15 = deriveObjectiveWorkload({
      objectiveId: 'obj-15',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 15,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-15', attemptId: 'att-15' }),
    })

    expect(compactA).toMatchObject({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      originalEstimatedMinutes: 90,
      effectiveMinutes: LEARN_V2_CALIBRATION_COMPACT_MINUTES,
      treatment: 'calibration_compact',
      expiresAtUtcMs: BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
    })
    expect(compact15.effectiveMinutes).toBe(15)
    expect(compact15.originalEstimatedMinutes).toBe(15)

    // Single 90m objective: 45m (15m learning + 15m +1 review + 15m +3 review) vs 120m (3x30m + 2x15m).
    const singleCompact = scheduleStudyPlanV2(baseV2Input({
      objectives: [toPin(compactA, 0)],
      contingentDelayedObligations: [{ objectiveId: 'obj-a', horizonDays: 7 }],
    }))
    const singleStandard = scheduleStudyPlanV2(baseV2Input({
      objectives: [toPin(standardA, 0)],
      contingentDelayedObligations: [{ objectiveId: 'obj-a', horizonDays: 7 }],
    }))
    expect(singleCompact.status).toBe('feasible')
    expect(singleStandard.status).toBe('feasible')
    expect(singleCompact.version).toBe(LEARN_V2_SCHEDULER_V2_VERSION)

    const sumMaterializedMinutes = (res: ReturnType<typeof scheduleStudyPlanV2>) =>
      res.placements
        .filter(p => p.kind === 'learning' || p.kind === 'review')
        .reduce((sum, p) => sum + Math.round((p.endUtcMs - p.startUtcMs) / 60_000), 0)

    expect(sumMaterializedMinutes(singleCompact)).toBe(45)
    expect(sumMaterializedMinutes(singleStandard)).toBe(120)
    expect(singleCompact.placements.filter(p => p.kind === 'review').map(p => (p.endUtcMs - p.startUtcMs) / 60_000)).toEqual([15, 15])
    expect(singleCompact.placements.filter(p => p.kind === 'contingent_delayed_reservation')).toHaveLength(1)
    expect(singleCompact.placements.find(p => p.kind === 'contingent_delayed_reservation')?.grantsEligibility).toBe(false)

    // A=90m compact + B=60m standard with A -> B edge: 135m (3 learning, 4 reviews) vs 210m (5 learning, 4 reviews).
    const pairCompact = scheduleStudyPlanV2(baseV2Input({
      objectives: [toPin(compactA, 0), toPin(standardB, 1, ['obj-a'])],
      contingentDelayedObligations: [
        { objectiveId: 'obj-a', horizonDays: 7 },
        { objectiveId: 'obj-b', horizonDays: 7 },
      ],
    }))
    const pairStandard = scheduleStudyPlanV2(baseV2Input({
      objectives: [toPin(standardA, 0), toPin(standardB, 1, ['obj-a'])],
      contingentDelayedObligations: [
        { objectiveId: 'obj-a', horizonDays: 7 },
        { objectiveId: 'obj-b', horizonDays: 7 },
      ],
    }))
    expect(pairCompact.status).toBe('feasible')
    expect(pairStandard.status).toBe('feasible')
    expect(sumMaterializedMinutes(pairCompact)).toBe(135)
    expect(pairCompact.placements.filter(p => p.kind === 'learning')).toHaveLength(3)
    expect(pairCompact.placements.filter(p => p.kind === 'review')).toHaveLength(4)
    expect(sumMaterializedMinutes(pairStandard)).toBe(210)
    expect(pairStandard.placements.filter(p => p.kind === 'learning')).toHaveLength(5)
    expect(pairStandard.placements.filter(p => p.kind === 'review')).toHaveLength(4)

    // A -> B prerequisite edge strictly preserved.
    const aEnd = pairCompact.placements.filter(p => p.kind === 'learning' && p.objectiveId === 'obj-a').at(-1)!.endUtcMs
    const bStart = pairCompact.placements.find(p => p.kind === 'learning' && p.objectiveId === 'obj-b')!.startUtcMs
    expect(bStart).toBeGreaterThanOrEqual(aEnd + 15 * 60_000)
  })

  test('non-qualifying signals (deprioritized, 79%, assisted, partial, legacy unknown, exposed, excluded, stale T0/rubric, <3 or >7 items, started teaching) supply zero discount', () => {
    const cases: Array<{ name: string, input: Parameters<typeof deriveObjectiveWorkload>[0], expectedReason: string }> = [
      {
        name: 'deprioritized hint without proof',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', schedulingPriorityHint: 'deprioritized', calibrationProof: null },
        expectedReason: 'calibration_proof_missing',
      },
      {
        name: '79% below mastery threshold',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ scorePercent: 79 }) },
        expectedReason: 'calibration_score_below_threshold',
      },
      {
        name: 'assisted calibration attempt',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ assisted: true }) },
        expectedReason: 'calibration_assisted_or_unknown',
      },
      {
        name: 'legacy unknown assistance',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ assisted: 'unknown' }) },
        expectedReason: 'calibration_assisted_or_unknown',
      },
      {
        name: 'partial / non-covering assessment contract',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ coversAssessmentContract: false }) },
        expectedReason: 'calibration_contract_unverified',
      },
      {
        name: 'prior exposure known',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ priorExposure: 'exposed' }) },
        expectedReason: 'calibration_prior_exposure',
      },
      {
        name: 'excluded validity',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ validityStatus: 'excluded' }) },
        expectedReason: 'calibration_validity_not_valid',
      },
      {
        name: 'stale T0 evidence',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ acceptedT0EvidenceCurrent: false }) },
        expectedReason: 'calibration_evidence_or_rubric_changed',
      },
      {
        name: 'rubric mismatch',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ rubricMatchesCurrent: false }) },
        expectedReason: 'calibration_evidence_or_rubric_changed',
      },
      {
        name: 'fewer than 3 calibration items',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ completedCalibrationItemCount: 2 }) },
        expectedReason: 'calibration_item_count_invalid',
      },
      {
        name: 'more than 7 calibration items',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', calibrationProof: validProof({ completedCalibrationItemCount: 8 }) },
        expectedReason: 'calibration_item_count_invalid',
      },
      {
        name: 'ordinary teaching already started',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'provisionally_known', hasStartedOrdinaryLearning: true, calibrationProof: validProof() },
        expectedReason: 'ordinary_teaching_already_started',
      },
      {
        name: 'non-provisional mastery state',
        input: { objectiveId: 'obj-a', blueprintRevisionId: BLUEPRINT_ID, storedEstimateMinutes: 90, preferredSessionMinutes: 30, asOfUtcMs: BASE_NOW, masteryState: 'learning', calibrationProof: validProof() },
        expectedReason: 'mastery_state_not_provisional',
      },
    ]

    for (const tc of cases) {
      const derived = deriveObjectiveWorkload(tc.input)
      expect(derived.treatment, tc.name).toBe('standard')
      expect(derived.effectiveMinutes, tc.name).toBe(90)
      expect(derived.supportingAttemptId, tc.name).toBeNull()
      expect(derived.proofDigest, tc.name).toBeNull()
      expect(derived.expiresAtUtcMs, tc.name).toBeNull()
      expect(derived.reasonCodes, tc.name).toContain(tc.expectedReason)
    }
  })

  test('enforces exact 30-day expiry boundary (strictly < acceptedAt + 30d) and DST spring-forward / fall-back boundaries', () => {
    const expiresAt = BASE_ACCEPTED_AT + LEARN_V2_CALIBRATION_CREDIT_TTL_MS // 2030-12-05T14:00:00Z = 09:00 EST America/Toronto

    // 1ms before expiry: still qualifies at derivation time.
    const beforeBoundary = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: expiresAt - 1,
      masteryState: 'provisionally_known',
      calibrationProof: validProof(),
    })
    expect(beforeBoundary.treatment).toBe('calibration_compact')
    expect(beforeBoundary.effectiveMinutes).toBe(15)

    // Exact expiry millisecond: no longer qualifies!
    const atBoundary = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: expiresAt,
      masteryState: 'provisionally_known',
      calibrationProof: validProof(),
    })
    expect(atBoundary.treatment).toBe('standard')
    expect(atBoundary.effectiveMinutes).toBe(90)
    expect(atBoundary.reasonCodes).toContain('calibration_credit_expired')

    // Scheduler monotonic drop: startUtcMs === expiresAt (2030-12-05 09:00 EST === 14:00 UTC) MUST drop compact credit!
    const compactPin = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof(),
    }), 0)

    const scheduledAtExactExpiry = scheduleStudyPlanV2(baseV2Input({
      startLocalDate: '2030-12-05',
      targetLocalDate: '2030-12-20',
      objectives: [compactPin],
    }))
    expect(scheduledAtExactExpiry.status).toBe('feasible')
    expect(scheduledAtExactExpiry.droppedExpiredCompactObjectiveIds).toEqual(['obj-a'])
    expect(scheduledAtExactExpiry.reasonCodes).toContain('expired_compact_credit_dropped')
    expect(scheduledAtExactExpiry.workloadPins[0]?.treatment).toBe('standard')
    expect(scheduledAtExactExpiry.workloadPins[0]?.effectiveMinutes).toBe(90)
    expect(scheduledAtExactExpiry.placements.filter(p => p.kind === 'learning')).toHaveLength(3)

    // 1 minute before expiry (08:59 EST = 13:59 UTC < 14:00 UTC): compact placement succeeds!
    const scheduledBeforeExpiry = scheduleStudyPlanV2(baseV2Input({
      startLocalDate: '2030-12-05',
      targetLocalDate: '2030-12-20',
      availability: [{ weekday: 4, start: '08:45', end: '13:00' }, ...WEEKDAY_AVAILABILITY.filter(w => w.weekday !== 4)],
      objectives: [compactPin],
    }))
    expect(scheduledBeforeExpiry.status).toBe('feasible')
    expect(scheduledBeforeExpiry.droppedExpiredCompactObjectiveIds).toEqual([])
    expect(scheduledBeforeExpiry.workloadPins[0]?.treatment).toBe('calibration_compact')
    expect(scheduledBeforeExpiry.placements.find(p => p.kind === 'learning')?.startUtcMs).toBeLessThan(expiresAt)

    // DST spring-forward (2030-03-10 02:00 America/Toronto jumps to 03:00 EDT) & fall-back (2030-11-03 01:00 repeats).
    const springAccepted = Date.UTC(2030, 2, 1, 12, 0, 0)
    const springPin = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-spring',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 60,
      preferredSessionMinutes: 30,
      asOfUtcMs: springAccepted + 1000,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-spring', acceptedAtUtcMs: springAccepted }),
    }), 0)
    const springPlan = scheduleStudyPlanV2(baseV2Input({
      nowUtcMs: springAccepted + 1000,
      startLocalDate: '2030-03-10',
      targetLocalDate: '2030-03-25',
      availability: [
        { weekday: 7, start: '02:30', end: '04:30' },
        { weekday: 1, start: '09:00', end: '13:00' },
        { weekday: 3, start: '09:00', end: '13:00' },
      ],
      objectives: [springPin],
    }))
    expect(springPlan.status).toBe('feasible')
    const springLearning = springPlan.placements.find(p => p.kind === 'learning')!
    expect(springLearning.adjustment).toBe('dst_gap_forward')
    expect(springLearning.offsetMinutes).toBe(-240) // EDT

    const fallAccepted = Date.UTC(2030, 9, 25, 12, 0, 0)
    const fallPin = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-fall',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 60,
      preferredSessionMinutes: 30,
      asOfUtcMs: fallAccepted + 1000,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-fall', acceptedAtUtcMs: fallAccepted }),
    }), 0)
    const fallPlan = scheduleStudyPlanV2(baseV2Input({
      nowUtcMs: fallAccepted + 1000,
      startLocalDate: '2030-11-03',
      targetLocalDate: '2030-11-20',
      availability: [
        { weekday: 7, start: '01:15', end: '03:15' },
        { weekday: 1, start: '09:00', end: '13:00' },
        { weekday: 3, start: '09:00', end: '13:00' },
      ],
      objectives: [fallPin],
    }))
    expect(fallPlan.status).toBe('feasible')
    const fallLearning = fallPlan.placements.find(p => p.kind === 'learning')!
    expect(fallLearning.adjustment).toBe('dst_repeat_earlier_offset')
    expect(fallLearning.offsetMinutes).toBe(-240) // Earlier EDT instance
  })

  test('restores max(15, original - completed) at prerequisite_remediation priority after failed or assisted compact outcome', () => {
    expect(deriveCalibrationRestorationMinutes(90, 15)).toBe(75)
    expect(deriveCalibrationRestorationMinutes(15, 15)).toBe(15)
    expect(deriveCalibrationRestorationMinutes(45, 30)).toBe(15)

    const restored90 = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 86_400_000,
      masteryState: 'needs_review',
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 15,
      hasRevokingOutcome: true,
      calibrationProof: validProof(),
    })
    expect(restored90).toMatchObject({
      treatment: 'standard',
      originalEstimatedMinutes: 90,
      effectiveMinutes: 75,
      priority: 'prerequisite_remediation',
      supportingAttemptId: null,
      proofDigest: null,
      expiresAtUtcMs: null,
    })
    expect(restored90.reasonCodes).toContain('calibration_credit_revoked_restored')

    const restored15Floor = deriveObjectiveWorkload({
      objectiveId: 'obj-floor',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 15,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 86_400_000,
      masteryState: 'guided',
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 15,
      hasRevokingOutcome: true,
      calibrationProof: validProof({ objectiveId: 'obj-floor' }),
    })
    expect(restored15Floor.effectiveMinutes).toBe(15)
    expect(restored15Floor.priority).toBe('prerequisite_remediation')

    // Remediation objective schedules ahead of equal-readiness new_learning objective even with higher order!
    const peerStandard = deriveObjectiveWorkload({
      objectiveId: 'obj-peer',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 86_400_000,
      masteryState: 'unseen',
      calibrationProof: null,
    })
    const scheduled = scheduleStudyPlanV2(baseV2Input({
      objectives: [toPin(peerStandard, 0), toPin(restored90, 1)],
    }))
    expect(scheduled.status).toBe('feasible')
    const firstLearning = scheduled.placements.find(p => p.kind === 'learning')!
    expect(firstLearning.objectiveId).toBe('obj-a')
    expect(firstLearning.priority).toBe('prerequisite_remediation')
    const restoredTotal = scheduled.placements
      .filter(p => p.kind === 'learning' && p.objectiveId === 'obj-a')
      .reduce((sum, p) => sum + Math.round((p.endUtcMs - p.startUtcMs) / 60_000), 0)
    expect(restoredTotal).toBe(75)
  })

  test('real first Independent pass anchors retention (+7d from Nov 6 -> Nov 13, never Nov 12 from Nov 5 calibration) and reconciles contingent capacity without duplicates', () => {
    const provenA = deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: Date.UTC(2030, 10, 6, 16, 0, 0),
      masteryState: 'independent',
      hasProvenIndependentOrRetained: true,
      completedLearningMinutesInBlueprint: 15,
      calibrationProof: validProof({ acceptedAtUtcMs: BASE_ACCEPTED_AT }), // Nov 5 calibration
    })
    expect(provenA.supersededByMastery).toBe(true)
    expect(provenA.effectiveMinutes).toBe(0)

    const standardB = deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: Date.UTC(2030, 10, 6, 16, 0, 0),
      masteryState: 'unseen',
      calibrationProof: null,
    })

    const schedule = scheduleStudyPlanV2(baseV2Input({
      nowUtcMs: Date.UTC(2030, 10, 6, 16, 0, 0),
      startLocalDate: '2030-11-07',
      targetLocalDate: '2030-12-06',
      objectives: [toPin(provenA, 0), toPin(standardB, 1, ['obj-a'])],
      retainedReviews: [{ objectiveId: 'obj-a', independentLocalDate: '2030-11-06', durationMinutes: deriveDelayedCheckBudgetMinutes(90) }],
      contingentDelayedObligations: [
        { objectiveId: 'obj-a', horizonDays: 7 },
        { objectiveId: 'obj-b', horizonDays: 7 },
      ],
    }))

    expect(schedule.status).toBe('feasible')
    expect(schedule.reconciledContingentObjectiveIds).toEqual(['obj-a'])
    const earnedRetained = schedule.placements.filter(p => p.obligationKind === 'earned_retained_review' && p.objectiveId === 'obj-a')
    const contingentForA = schedule.placements.filter(p => p.obligationKind === 'contingent_delayed_reservation' && p.objectiveId === 'obj-a')
    expect(earnedRetained).toHaveLength(1)
    expect(contingentForA).toHaveLength(0)
    expect(earnedRetained[0]?.grantsEligibility).toBe(true)
    expect(earnedRetained[0]?.localDate).toBe('2030-11-13') // Nov 6 + 7, NEVER Nov 12 (Nov 5 + 7)!
    expect(schedule.placements.filter(p => p.kind === 'learning' && p.objectiveId === 'obj-a')).toHaveLength(0)
    // Objective B keeps its contingent reservation (grantsEligibility: false).
    expect(schedule.placements.filter(p => p.obligationKind === 'contingent_delayed_reservation' && p.objectiveId === 'obj-b')).toHaveLength(1)
  })

  test('reflow retains feasible unaffected placements, falls back when prerequisite order would break, respects occupiedIntervals, defers on unresolved work, and leaves parent active on infeasibility', () => {
    const pinA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-a', attemptId: 'att-a' }),
    }), 0)
    const pinB = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    }), 1, ['obj-a'])
    const pinC = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-c',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    }), 2)

    const initial = scheduleStudyPlanV2(baseV2Input({
      objectives: [pinA, pinB, pinC],
    }))
    expect(initial.status).toBe('feasible')
    const initialSessions = initial.placements
      .filter(p => p.kind !== 'contingent_delayed_reservation')
      .map((p, idx) => ({
        id: `sess-${idx}`,
        objectiveId: p.objectiveId,
        placementId: p.id,
        kind: p.kind as 'learning' | 'review' | 'retained_review',
        priority: p.priority,
        status: 'planned' as const,
        scheduledStartAt: p.startUtcMs,
        scheduledEndAt: p.endUtcMs,
        hasOpenAssessment: false,
        hasUnresolvedScoring: false,
      }))
    const sessA = initialSessions.find(s => s.objectiveId === 'obj-a' && s.kind === 'learning')!
    const sessC = initialSessions.find(s => s.objectiveId === 'obj-c' && s.kind === 'learning')!

    // 1. Unresolved in_progress work defers cleanly.
    const deferred = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW,
      schedulingInput: baseV2Input({ objectives: [pinA, pinB, pinC] }),
      hasUnresolvedProtectedWork: false,
      existingSessions: initialSessions.map(s => (s.id === sessA.id ? { ...s, status: 'in_progress' } : s)),
    })
    expect(deferred).toMatchObject({
      status: 'deferred',
      code: 'revision_replacement_deferred',
      activePlanPreserved: true,
    })

    // 2. A completes compact & fails -> restores 75m at remediation priority; unaffected C keeps exact window when feasible!
    const restoredPinA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: sessA.scheduledEndAt + 60_000,
      masteryState: 'needs_review',
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 15,
      hasRevokingOutcome: true,
      calibrationProof: validProof({ objectiveId: 'obj-a', attemptId: 'att-a' }),
    }), 0)

    // Move C to next Monday (2030-11-11, +1 Tue 11-12, +3 Thu 11-14) so unaffected C and its reviews sit on valid weekdays!
    const laterCStart = Date.UTC(2030, 10, 11, 14, 0, 0) // 2030-11-11 09:00 EST
    const laterCEnd = laterCStart + 30 * 60_000
    const laterCReview1Start = Date.UTC(2030, 10, 12, 14, 0, 0) // 2030-11-12 09:00 EST
    const laterCReview3Start = Date.UTC(2030, 10, 14, 14, 0, 0) // 2030-11-14 09:00 EST
    const rebuilt = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: sessA.scheduledEndAt + 60_000,
      schedulingInput: baseV2Input({
        nowUtcMs: sessA.scheduledEndAt + 60_000,
        startLocalDate: '2030-11-06',
        targetLocalDate: '2030-12-06',
        objectives: [restoredPinA, pinB, pinC],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: initialSessions.map(s => {
        if (s.id === sessA.id) return { ...s, status: 'completed' as const }
        if (s.id === sessC.id) return { ...s, scheduledStartAt: laterCStart, scheduledEndAt: laterCEnd }
        if (s.objectiveId === 'obj-c' && s.kind === 'review') {
          const isDay1 = s.placementId.endsWith(':1')
          const start = isDay1 ? laterCReview1Start : laterCReview3Start
          return { ...s, scheduledStartAt: start, scheduledEndAt: start + 15 * 60_000 }
        }
        return s
      }),
      affectedObjectiveIds: ['obj-a', 'obj-b'],
    })
    expect(rebuilt.status).toBe('feasible')
    if (rebuilt.status !== 'feasible') throw new Error('Expected feasible rebuild')
    expect(rebuilt.retainedUnaffectedSessionIds).toContain(sessC.id)
    const rebuiltC = rebuilt.schedule.placements.find(p => p.id === sessC.placementId)!
    expect(rebuiltC.startUtcMs).toBe(laterCStart)
    expect(rebuiltC.endUtcMs).toBe(laterCEnd)
    // Verify A -> B prerequisite ordering still holds after A expanded to 75m!
    const rebuiltAEnd = rebuilt.schedule.placements.filter(p => p.kind === 'learning' && p.objectiveId === 'obj-a').at(-1)!.endUtcMs
    const rebuiltBStart = rebuilt.schedule.placements.find(p => p.kind === 'learning' && p.objectiveId === 'obj-b')!.startUtcMs
    expect(rebuiltBStart).toBeGreaterThanOrEqual(rebuiltAEnd + 15 * 60_000)

    // 3. Infeasible restoration leaves activePlanPreserved: true and returns deterministic alternatives.
    const infeasible = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: sessA.scheduledEndAt + 60_000,
      schedulingInput: baseV2Input({
        nowUtcMs: sessA.scheduledEndAt + 60_000,
        startLocalDate: '2030-11-06',
        targetLocalDate: '2030-11-06',
        availability: [{ weekday: 3, start: '09:00', end: '09:45' }],
        objectives: [restoredPinA, pinB, pinC],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: initialSessions.map(s => (s.id === sessA.id ? { ...s, status: 'completed' as const } : s)),
      affectedObjectiveIds: ['obj-a'],
    })
    expect(infeasible.status).toBe('infeasible')
    if (infeasible.status !== 'infeasible') throw new Error('Expected infeasible rebuild')
    expect(infeasible.activePlanPreserved).toBe(true)
    expect(infeasible.alternatives.length).toBeGreaterThan(0)
    // remove_lower_priority_objectives never suggests removing prerequisite obj-a!
    const removeAlt = infeasible.alternatives.find(a => a.code === 'remove_lower_priority_objectives')
    if (removeAlt && removeAlt.code === 'remove_lower_priority_objectives') {
      expect(removeAlt.objectiveIds).not.toContain('obj-a')
    }

    // 4. findNextAvailableWindowV2 avoids occupiedIntervals + minRestMinutes + blackouts.
    const nextWin = findNextAvailableWindowV2({
      preferences: {
        version: 'learn-v2.schedule-input.v1',
        timezone: TIMEZONE,
        startLocalDate: '2030-11-06',
        targetLocalDate: '2030-11-20',
        sessionMinutes: 30,
        minRestMinutes: 15,
        availability: [{ weekday: 3, start: '09:00', end: '11:00' }, { weekday: 4, start: '09:00', end: '11:00' }],
        blackoutDates: ['2030-11-06'],
        reviewIntervalsDays: [1],
      },
      nowUtcMs: BASE_NOW,
      earliestLocalDate: '2030-11-06',
      earliestUtcMs: BASE_NOW,
      durationMinutes: 30,
      occupiedIntervals: [{
        id: 'occ-1',
        startUtcMs: Date.UTC(2030, 10, 7, 14, 0, 0), // 2030-11-07 09:00 EST
        endUtcMs: Date.UTC(2030, 10, 7, 14, 30, 0), // 09:30 EST
      }],
    })
    expect(nextWin.feasible).toBe(true)
    if (nextWin.feasible) {
      expect(nextWin.localDate).toBe('2030-11-07') // Skipped blackout 2030-11-06!
      expect(nextWin.startUtcMs).toBe(Date.UTC(2030, 10, 7, 14, 45, 0)) // 09:30 + 15m rest = 09:45 EST!
    }
  })

  test('is deterministic across repeated runs and input order, projects safe summaries without digests, and leaves v1 baseline untouched', () => {
    const pinA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-a', attemptId: 'att-a' }),
    }), 0)
    const pinB = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 60,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    }), 1, ['obj-a'])

    const run1 = scheduleStudyPlanV2(baseV2Input({ objectives: [pinA, pinB], blackoutDates: ['2030-11-11', '2030-11-08'] }))
    const run2 = scheduleStudyPlanV2(baseV2Input({ objectives: [pinB, pinA], blackoutDates: ['2030-11-08', '2030-11-11'] }))
    expect(run1).toEqual(run2)

    const summary = projectSafeWorkloadSummary({
      workload: deriveObjectiveWorkload({
        objectiveId: 'obj-a',
        blueprintRevisionId: BLUEPRINT_ID,
        storedEstimateMinutes: 90,
        preferredSessionMinutes: 30,
        asOfUtcMs: BASE_NOW,
        masteryState: 'provisionally_known',
        calibrationProof: validProof(),
      }),
      status: 'feasible',
    })
    expect(JSON.stringify(summary)).not.toContain('sha256:')
    expect(JSON.stringify(summary)).not.toContain('att-cal-a')

    // V1 baseline completely preserved.
    const v1 = scheduleStudyPlan({
      version: 'learn-v2.schedule-input.v1',
      nowUtcMs: BASE_NOW,
      timezone: TIMEZONE,
      startLocalDate: '2030-11-06',
      targetLocalDate: '2030-12-06',
      sessionMinutes: 30,
      minRestMinutes: 15,
      availability: WEEKDAY_AVAILABILITY,
      blackoutDates: [],
      reviewIntervalsDays: [1, 3],
      objectives: [
        { id: 'obj-a', order: 0, estimatedMinutes: 90, prerequisiteIds: [], priority: 'new_learning' },
      ],
      retainedReviews: [],
    })
    expect(v1.version).toBe(LEARN_V2_SCHEDULER_VERSION)
    expect(v1.status).toBe('feasible')
    expect(v1.placements.filter(p => p.kind === 'learning')).toHaveLength(3)
  })

  test('P2-6 & P1-1: alternatives honor priorCompletedCoverage and run monotonic expiry drop on extend_deadline; priorCompletedCoverage prevents multi-reflow resurrection', () => {
    // 1. P2-6 Part A: extend_deadline pushes compact objective B past its 30-day expiry ->
    // monotonic expiry drop must expand B from 15m to 90m BEFORE computing earliestCompletionLocalDate!
    // Calibration accepted 2030-11-05 14:00Z -> expires 2030-12-05 14:00Z (Thu 09:00 EST).
    // Give 1 day/week (Thursdays 09:00-11:00 = 120m total, 102m usable after 15% buffer).
    // Objective A (180m) consumes Nov 28 (90m) + Dec 5 (90m), pushing dependent compact B (90m -> 15m)
    // to Dec 12 (AFTER Dec 5 expiry!). With tight deadline Dec 5, plan is infeasible.
    // If extend_deadline did NOT drop B's expired compact credit, B would be 15m on Dec 12 (+3 review Dec 19, contingent Dec 19).
    // With monotonic expiry drop on extend_deadline, B expands to 90m (3x30m on Dec 12), +1/+3 reviews push to Dec 19 -> Dec 26!
    const standardA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 180,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'unseen',
      calibrationProof: null,
    }), 0)
    const compactB = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'provisionally_known',
      calibrationProof: validProof({ objectiveId: 'obj-b', attemptId: 'att-b', acceptedAtUtcMs: BASE_ACCEPTED_AT }),
    }), 1, ['obj-a'])

    const thursdayOnly = [{ weekday: 4, start: '09:00', end: '11:00' }]
    const infeasibleWithTightDeadline = scheduleStudyPlanV2(baseV2Input({
      nowUtcMs: BASE_NOW,
      startLocalDate: '2030-11-28',
      targetLocalDate: '2030-12-05',
      minRestMinutes: 0,
      availability: thursdayOnly,
      reviewIntervalsDays: [1, 3],
      objectives: [standardA, compactB],
    }))
    expect(infeasibleWithTightDeadline.status).toBe('infeasible')
    const extendAlt = infeasibleWithTightDeadline.alternatives.find(a => a.code === 'extend_deadline')
    expect(extendAlt).toBeDefined()

    // Compare against the true unconstrained schedule where B's expired compact credit is dropped to 90m!
    const trueUnconstrained = scheduleStudyPlanV2(baseV2Input({
      nowUtcMs: BASE_NOW,
      startLocalDate: '2030-11-28',
      targetLocalDate: null,
      minRestMinutes: 0,
      availability: thursdayOnly,
      reviewIntervalsDays: [1, 3],
      objectives: [standardA, compactB],
    }))
    expect(trueUnconstrained.status).toBe('feasible')
    expect(trueUnconstrained.droppedExpiredCompactObjectiveIds).toEqual(['obj-b'])
    expect(extendAlt?.code === 'extend_deadline' ? extendAlt.earliestCompletionLocalDate : null)
      .toBe(trueUnconstrained.earliestCompletionLocalDate)

    // 2. P1-1 & P2-6 Part B: priorCompletedCoverage prevents resurrecting completed learning/reviews/retained checks
    // across multi-reflows AND is respected by infeasible alternative probes!
    const completedA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 86_400_000,
      masteryState: 'unseen',
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 30,
      calibrationProof: null,
    }), 0)
    const remainingB = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-b',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 30,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 86_400_000,
      masteryState: 'unseen',
      calibrationProof: null,
    }), 1, ['obj-a'])

    const multiReflow = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW + 86_400_000,
      schedulingInput: baseV2Input({
        nowUtcMs: BASE_NOW + 86_400_000,
        startLocalDate: '2030-11-07',
        targetLocalDate: '2030-12-06',
        objectives: [completedA, remainingB],
        retainedReviews: [{ objectiveId: 'obj-a', independentLocalDate: '2030-11-06', durationMinutes: 30 }],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: [],
      priorCompletedCoverage: {
        completedLearningByObjective: [{
          objectiveId: 'obj-a',
          completedMinutes: 30,
          latestEndUtcMs: BASE_NOW + 12 * 3_600_000,
        }],
        completedReviewKeys: ['obj-a:1'],
        completedRetainedObjectiveIds: ['obj-a'],
      },
    })
    expect(multiReflow.status).toBe('feasible')
    if (multiReflow.status !== 'feasible') throw new Error('Expected feasible multi-reflow')
    expect(multiReflow.schedule.placements.filter(p => p.objectiveId === 'obj-a' && p.kind === 'learning')).toHaveLength(0)
    expect(multiReflow.schedule.placements.filter(p => p.id === 'review:obj-a:1')).toHaveLength(0)
    expect(multiReflow.schedule.placements.filter(p => p.objectiveId === 'obj-a' && p.kind === 'retained_review')).toHaveLength(0)
    expect(multiReflow.schedule.placements.filter(p => p.id === 'review:obj-a:3')).toHaveLength(1)
    expect(multiReflow.schedule.placements.filter(p => p.objectiveId === 'obj-b' && p.kind === 'learning')).toHaveLength(1)

    // Infeasible alternative probe with priorCompletedCoverage computes exact completion date without scheduling completedA!
    // Each Thursday 09:00-09:40 has 34m usable after 15% buffer (fits one 30m session or one 15m review per week).
    const infeasiblePrior = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW + 86_400_000,
      schedulingInput: baseV2Input({
        nowUtcMs: BASE_NOW + 86_400_000,
        startLocalDate: '2030-11-07',
        targetLocalDate: '2030-11-07',
        availability: [{ weekday: 4, start: '09:00', end: '09:40' }],
        reviewIntervalsDays: [1],
        objectives: [completedA, remainingB],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: [],
      priorCompletedCoverage: {
        completedLearningByObjective: [{
          objectiveId: 'obj-a',
          completedMinutes: 30,
          latestEndUtcMs: BASE_NOW + 12 * 3_600_000,
        }],
        completedReviewKeys: ['obj-a:1'],
        completedRetainedObjectiveIds: ['obj-a'],
      },
    })
    expect(infeasiblePrior.status).toBe('infeasible')
    if (infeasiblePrior.status !== 'infeasible') throw new Error('Expected infeasible with priorCompletedCoverage')
    // Without completedA, only remainingB (30m on Thu Nov 7 + 15m review on Thu Nov 14) needs scheduling!
    const priorExtend = infeasiblePrior.alternatives.find(a => a.code === 'extend_deadline')
    expect(priorExtend?.code === 'extend_deadline' ? priorExtend.earliestCompletionLocalDate : null).toBe('2030-11-14')

    // Contrast without priorCompletedCoverage: scheduling completedA + remainingB pushes earliestCompletionLocalDate later!
    const infeasibleWithoutPrior = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW + 86_400_000,
      schedulingInput: baseV2Input({
        nowUtcMs: BASE_NOW + 86_400_000,
        startLocalDate: '2030-11-07',
        targetLocalDate: '2030-11-07',
        availability: [{ weekday: 4, start: '09:00', end: '09:40' }],
        reviewIntervalsDays: [1],
        objectives: [completedA, remainingB],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: [],
    })
    expect(infeasibleWithoutPrior.status).toBe('infeasible')
    if (infeasibleWithoutPrior.status !== 'infeasible') throw new Error('Expected infeasible without prior coverage')
    const withoutPriorExtend = infeasibleWithoutPrior.alternatives.find(a => a.code === 'extend_deadline')
    expect(withoutPriorExtend?.code === 'extend_deadline' ? withoutPriorExtend.earliestCompletionLocalDate : null).toBe('2030-11-28')
  })

  test('P1-A: completed failed retained_review never suppresses remediation contingent capacity or newly earned active retained_check', () => {
    // Part 1: After a failed delayed check, objective enters prerequisite_remediation -> prior/existing completed retained_review MUST NOT drop contingent_delayed_reservation!
    const remediationA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 10 * 86_400_000,
      masteryState: 'needs_review',
      schedulingPriorityHint: 'remediation',
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 15,
      hasRevokingOutcome: true,
      calibrationProof: null,
    }), 0)
    const remediationReflow = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW + 10 * 86_400_000,
      schedulingInput: baseV2Input({
        nowUtcMs: BASE_NOW + 10 * 86_400_000,
        startLocalDate: '2030-11-15',
        targetLocalDate: '2030-12-20',
        objectives: [remediationA],
        contingentDelayedObligations: [{ objectiveId: 'obj-a', horizonDays: 7, durationMinutes: 30 }],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: [{
        id: 'sess-failed-retained-1',
        objectiveId: 'obj-a',
        placementId: 'retained:obj-a:2030-11-06',
        kind: 'retained_review',
        priority: 'overdue_retained_review',
        status: 'completed',
        scheduledStartAt: Date.UTC(2030, 10, 14, 14, 0, 0),
        scheduledEndAt: Date.UTC(2030, 10, 14, 14, 30, 0),
      }],
      priorCompletedCoverage: {
        completedLearningByObjective: [{
          objectiveId: 'obj-a',
          completedMinutes: 15,
          latestEndUtcMs: Date.UTC(2030, 10, 6, 14, 15, 0),
        }],
        completedReviewKeys: [],
        completedRetainedObjectiveIds: ['obj-a'],
      },
    })
    expect(remediationReflow.status).toBe('feasible')
    if (remediationReflow.status !== 'feasible') throw new Error('Expected feasible remediation reflow')
    expect(remediationReflow.schedule.placements.filter(p => p.objectiveId === 'obj-a' && p.kind === 'contingent_delayed_reservation')).toHaveLength(1)
    expect(remediationReflow.schedule.reconciledContingentObjectiveIds).not.toContain('obj-a')

    // Part 2: After passing Independent again, activeRetainedObjectiveIds overrides prior completed retained_review so the new retained_review schedules cleanly!
    const independentAgainA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 90,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW + 15 * 86_400_000,
      masteryState: 'independent',
      hasProvenIndependentOrRetained: true,
      hasStartedOrdinaryLearning: true,
      completedLearningMinutesInBlueprint: 90,
      calibrationProof: null,
    }), 0)
    const newRetainedReflow = rebuildStudyPlanObligationsV2({
      version: 'learn-v2.session-reflow-input.v2',
      nowUtcMs: BASE_NOW + 15 * 86_400_000,
      schedulingInput: baseV2Input({
        nowUtcMs: BASE_NOW + 15 * 86_400_000,
        startLocalDate: '2030-11-20',
        targetLocalDate: '2030-12-20',
        objectives: [independentAgainA],
        retainedReviews: [{ objectiveId: 'obj-a', independentLocalDate: '2030-11-20', durationMinutes: 30 }],
      }),
      hasUnresolvedProtectedWork: false,
      existingSessions: [{
        id: 'sess-failed-retained-1',
        objectiveId: 'obj-a',
        placementId: 'retained:obj-a:2030-11-06',
        kind: 'retained_review',
        priority: 'overdue_retained_review',
        status: 'completed',
        scheduledStartAt: Date.UTC(2030, 10, 14, 14, 0, 0),
        scheduledEndAt: Date.UTC(2030, 10, 14, 14, 30, 0),
      }],
      priorCompletedCoverage: {
        completedLearningByObjective: [{
          objectiveId: 'obj-a',
          completedMinutes: 90,
          latestEndUtcMs: Date.UTC(2030, 10, 19, 14, 30, 0),
        }],
        completedReviewKeys: [],
        completedRetainedObjectiveIds: ['obj-a'],
      },
      activeRetainedObjectiveIds: ['obj-a'],
    })
    expect(newRetainedReflow.status).toBe('feasible')
    if (newRetainedReflow.status !== 'feasible') throw new Error('Expected feasible reflow for new retained check')
    const newRetainedPlacements = newRetainedReflow.schedule.placements.filter(p => p.objectiveId === 'obj-a' && p.kind === 'retained_review')
    expect(newRetainedPlacements).toHaveLength(1)
    expect(newRetainedPlacements[0]!.localDate >= '2030-11-27').toBe(true)
  })

  test('P1-2: retainedReviews honors earliestUtcMs (skipping pre-openAt morning availability) and latestEndUtcMs bounds', () => {
    const masteredA = toPin(deriveObjectiveWorkload({
      objectiveId: 'obj-a',
      blueprintRevisionId: BLUEPRINT_ID,
      storedEstimateMinutes: 60,
      preferredSessionMinutes: 30,
      asOfUtcMs: BASE_NOW,
      masteryState: 'independent',
      hasProvenIndependentOrRetained: true,
      calibrationProof: null,
    }), 0)
    // Nov 13 09:00 EST = 2030-11-13T14:00:00Z; availability starts at 07:00 EST (12:00Z) through 11:00 EST (16:00Z).
    const openAt = Date.UTC(2030, 10, 13, 14, 0, 0)
    const closeAt = Date.UTC(2030, 10, 27, 14, 0, 0)
    const result = scheduleStudyPlanV2(baseV2Input({
      availability: [{ weekday: 3, start: '07:00', end: '11:00' }],
      objectives: [masteredA],
      retainedReviews: [{
        objectiveId: 'obj-a',
        independentLocalDate: '2030-11-06',
        durationMinutes: 30,
        earliestUtcMs: openAt,
        latestEndUtcMs: closeAt,
      }],
    }))
    expect(result.status).toBe('feasible')
    const retained = result.placements.find(p => p.kind === 'retained_review')!
    expect(retained.startUtcMs).toBeGreaterThanOrEqual(openAt)
    expect(retained.endUtcMs).toBeLessThanOrEqual(closeAt)

    // When latestEndUtcMs closes before any usable slot after openAt, scheduling fails closed with retained_review_capacity_unmet!
    const impossible = scheduleStudyPlanV2(baseV2Input({
      availability: [{ weekday: 3, start: '07:00', end: '11:00' }],
      objectives: [masteredA],
      retainedReviews: [{
        objectiveId: 'obj-a',
        independentLocalDate: '2030-11-06',
        durationMinutes: 30,
        earliestUtcMs: openAt,
        latestEndUtcMs: openAt + 15 * 60_000,
      }],
    }))
    expect(impossible.status).toBe('infeasible')
    expect(impossible.reasonCodes).toContain('retained_review_capacity_unmet')
  })
})
