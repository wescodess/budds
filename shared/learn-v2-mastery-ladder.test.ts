import { describe, expect, test } from 'vitest'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  evaluateLearnV2AssessmentV2Pass,
  validateLearnV2AssessmentContractV2,
  type LearnV2AssessmentContractV2,
} from './learn-v2-blueprint'
import { addCalendarDays, deriveMastery, localDateAt } from './learn-v2-mastery'
import {
  LEARN_V2_MASTERY_LADDER_LIMITS,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  evaluateMasteryLadderV1,
  type MasteryLadderAssessmentResultEvent,
  type MasteryLadderEventInput,
} from './learn-v2-mastery-ladder'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const BASE_UTC = Date.UTC(2026, 2, 1, 12, 0, 0) // 2026-03-01T12:00:00Z

const VALID_CONTRACT_V2: LearnV2AssessmentContractV2 = {
  version: LEARN_V2_ASSESSMENT_V2_VERSION,
  kind: 'bounded_rubric',
  responseFormat: 'short_text',
  instructions: 'Derive the conservation equation and compute the final velocity with units.',
  passingScorePercent: 80,
  criteria: [
    { key: 'system-boundary', description: 'Defines isolated system boundary.', weightPercent: 10 },
    { key: 'conservation-setup', description: 'Sets up momentum conservation.', weightPercent: 40 },
    { key: 'numeric-result', description: 'Computes accurate result with units.', weightPercent: 50 },
  ],
  essentialCriterionKeys: ['system-boundary', 'conservation-setup'],
}

const PASSING_CRITERIA = [
  { key: 'system-boundary', awarded: true },
  { key: 'conservation-setup', awarded: true },
  { key: 'numeric-result', awarded: true },
]

const FAIL_MISSED_ESSENTIAL_90 = [
  { key: 'system-boundary', awarded: false },
  { key: 'conservation-setup', awarded: true },
  { key: 'numeric-result', awarded: true },
]

function makeAssessmentEvent(
  overrides: Partial<MasteryLadderAssessmentResultEvent> & {
    eventId: string
    sequence: number
    submissionId: string
    caseId: string
    acceptedAtUtcMs: number
  },
): MasteryLadderAssessmentResultEvent {
  const {
    eventId,
    sequence,
    submissionId,
    caseId,
    acceptedAtUtcMs,
    ...rest
  } = overrides
  return {
    kind: 'assessment_result',
    eventId,
    sequence,
    occurredAtUtcMs: acceptedAtUtcMs,
    origin: 'phase_e',
    inScope: true,
    submissionId,
    attemptId: `att_${submissionId}`,
    assessmentOpportunityId: `opp_${submissionId}`,
    caseId,
    route: 'today',
    assessmentKind: 'independent_application',
    separatelyDeliveredTestOnly: false,
    scoringStatus: 'scored',
    assistance: 'unassisted',
    caseNovelty: 'unseen',
    t0Backed: true,
    verdictValid: true,
    rawBodyPurged: false,
    evidenceInvalidated: false,
    sourceSnapshotIds: ['src_1'],
    sourceExcerptIds: ['exc_1'],
    grantedAtUtcMs: acceptedAtUtcMs,
    acceptedAtUtcMs,
    scoreCommittedAtUtcMs: acceptedAtUtcMs + 5_000,
    scorePercent: 100,
    criterionResults: PASSING_CRITERIA,
    ...rest,
  }
}

describe('learn-v2.assessment.v2 validator and binary keyed pass rule', () => {
  test('validates strict assessment.v2 structure and rejects malformed contracts', () => {
    const validated = validateLearnV2AssessmentContractV2(VALID_CONTRACT_V2, 'obj-1')
    expect(validated).toEqual(VALID_CONTRACT_V2)

    expect(() => validateLearnV2AssessmentContractV2({ ...VALID_CONTRACT_V2, passingScorePercent: 79 }, 'obj-1')).toThrow()
    expect(() => validateLearnV2AssessmentContractV2({ ...VALID_CONTRACT_V2, essentialCriterionKeys: [] }, 'obj-1')).toThrow()
    expect(() => validateLearnV2AssessmentContractV2({
      ...VALID_CONTRACT_V2,
      essentialCriterionKeys: ['system-boundary', 'system-boundary'],
    }, 'obj-1')).toThrow()
    expect(() => validateLearnV2AssessmentContractV2({
      ...VALID_CONTRACT_V2,
      essentialCriterionKeys: ['nonexistent-key'],
    }, 'obj-1')).toThrow()
    expect(() => validateLearnV2AssessmentContractV2({
      ...VALID_CONTRACT_V2,
      criteria: Array.from({ length: 9 }, (_, i) => ({
        key: `c-${i}`,
        description: `Criterion ${i}`,
        weightPercent: i === 0 ? 20 : 10,
      })),
      essentialCriterionKeys: ['c-0'],
    }, 'obj-1')).toThrow()
    expect(() => validateLearnV2AssessmentContractV2({
      ...VALID_CONTRACT_V2,
      extraField: true,
    }, 'obj-1')).toThrow()
  })

  test('enforces binary 80% + essential criterion pass rule (79 fails, 80 passes, 90 missing essential fails)', () => {
    const contract7980: LearnV2AssessmentContractV2 = {
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind: 'machine_checkable',
      responseFormat: 'structured',
      instructions: 'Solve with exact precision.',
      passingScorePercent: 80,
      criteria: [
        { key: 'essential-a', description: 'Essential A', weightPercent: 10 },
        { key: 'core-b', description: 'Core B', weightPercent: 69 },
        { key: 'edge-c', description: 'Edge C', weightPercent: 1 },
        { key: 'bonus-d', description: 'Bonus D', weightPercent: 20 },
      ],
      essentialCriterionKeys: ['essential-a'],
    }

    // 79% with all essential criteria awarded -> FAILS
    expect(evaluateLearnV2AssessmentV2Pass({
      contract: contract7980,
      criterionResults: [
        { key: 'essential-a', awarded: true },
        { key: 'core-b', awarded: true },
        { key: 'edge-c', awarded: false },
        { key: 'bonus-d', awarded: false },
      ],
    })).toEqual({
      passed: false,
      scorePercent: 79,
      meetsScoreThreshold: false,
      missingEssentialCriterionKeys: [],
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    })

    // 80% with all essential criteria awarded -> PASSES
    expect(evaluateLearnV2AssessmentV2Pass({
      contract: contract7980,
      criterionResults: [
        { key: 'essential-a', awarded: true },
        { key: 'core-b', awarded: true },
        { key: 'edge-c', awarded: true },
        { key: 'bonus-d', awarded: false },
      ],
    })).toEqual({
      passed: true,
      scorePercent: 80,
      meetsScoreThreshold: true,
      missingEssentialCriterionKeys: [],
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    })

    // 90% with a missed essential criterion -> FAILS
    expect(evaluateLearnV2AssessmentV2Pass({
      contract: contract7980,
      criterionResults: [
        { key: 'essential-a', awarded: false },
        { key: 'core-b', awarded: true },
        { key: 'edge-c', awarded: true },
        { key: 'bonus-d', awarded: true },
      ],
    })).toEqual({
      passed: false,
      scorePercent: 90,
      meetsScoreThreshold: true,
      missingEssentialCriterionKeys: ['essential-a'],
      thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    })

    // Also works with awardedCriterionKeys directly when scorePercent matches exact integer weight sum
    expect(evaluateLearnV2AssessmentV2Pass({
      contract: VALID_CONTRACT_V2,
      scorePercent: 90,
      awardedCriterionKeys: ['conservation-setup', 'numeric-result'],
    }).passed).toBe(false)
    expect(evaluateLearnV2AssessmentV2Pass({
      contract: contract7980,
      scorePercent: 80,
      awardedCriterionKeys: ['essential-a', 'core-b', 'edge-c'],
    }).passed).toBe(true)
    expect(() => evaluateLearnV2AssessmentV2Pass({
      contract: VALID_CONTRACT_V2,
      scorePercent: 80,
      awardedCriterionKeys: ['system-boundary', 'conservation-setup'],
    })).toThrow(/does not match/)
    expect(() => evaluateLearnV2AssessmentV2Pass({
      contract: contract7980,
      scorePercent: 80.5,
      awardedCriterionKeys: ['essential-a', 'core-b', 'edge-c'],
    })).toThrow(/integer/)
  })
})

describe('evaluateMasteryLadderV1 transition engine (#476)', () => {
  test('Practising requires substantive accepted in-scope practice/application/formative response; non-qualifying signals stay unseen', () => {
    const nonQualifyingEvents: MasteryLadderEventInput[] = [
      { kind: 'non_qualifying_signal', eventId: 'e1', sequence: 1, occurredAtUtcMs: BASE_UTC, signalKind: 'lesson_open' },
      { kind: 'non_qualifying_signal', eventId: 'e2', sequence: 2, occurredAtUtcMs: BASE_UTC + 1_000, signalKind: 'step_completion' },
      { kind: 'non_qualifying_signal', eventId: 'e3', sequence: 3, occurredAtUtcMs: BASE_UTC + 2_000, signalKind: 'calibration' },
      { kind: 'non_qualifying_signal', eventId: 'e4', sequence: 4, occurredAtUtcMs: BASE_UTC + 3_000, signalKind: 'measurement_cold' },
      {
        kind: 'practice_response',
        eventId: 'e5',
        sequence: 5,
        occurredAtUtcMs: BASE_UTC + 4_000,
        submissionId: 'sub_cal',
        activityKind: 'calibration',
        accepted: true,
        substantive: true,
      },
      {
        kind: 'practice_response',
        eventId: 'e6',
        sequence: 6,
        occurredAtUtcMs: BASE_UTC + 5_000,
        submissionId: 'sub_open',
        activityKind: 'lesson_open',
        accepted: true,
        substantive: true,
      },
    ]

    const stillUnseen = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: nonQualifyingEvents,
    })
    expect(stillUnseen.rung).toBe('unseen')
    expect(stillUnseen.liveReadiness).toBe(false)
    expect(stillUnseen.practisingEvidenceSubmissionId).toBeUndefined()

    const nowPractising = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...nonQualifyingEvents,
        {
          kind: 'practice_response',
          eventId: 'e7',
          sequence: 7,
          occurredAtUtcMs: BASE_UTC + 6_000,
          submissionId: 'sub_prac_1',
          activityKind: 'practice',
          accepted: true,
          substantive: true,
        },
      ],
    })
    expect(nowPractising.rung).toBe('practising')
    expect(nowPractising.liveReadiness).toBe(false)
    expect(nowPractising.practisingEvidenceSubmissionId).toBe('sub_prac_1')
    expect(nowPractising.practisingAtUtcMs).toBe(BASE_UTC + 6_000)
  })

  test('enforces same-case and cross-route (Today vs Canvas) replay deduplication and assisted-case exposure', () => {
    const events: MasteryLadderEventInput[] = [
      // Pass 1 on case_A via Today
      makeAssessmentEvent({
        eventId: 'e1',
        sequence: 1,
        submissionId: 'sub_1',
        caseId: 'case_A',
        route: 'today',
        acceptedAtUtcMs: BASE_UTC,
      }),
      // Same case_A replayed via Canvas -> must NOT count as Pass 2!
      makeAssessmentEvent({
        eventId: 'e2',
        sequence: 2,
        submissionId: 'sub_2',
        caseId: 'case_A',
        route: 'canvas',
        acceptedAtUtcMs: BASE_UTC + HOUR_MS,
      }),
      // Assisted attempt on case_B -> marks case_B as seen, supplies 0 passes!
      makeAssessmentEvent({
        eventId: 'e3',
        sequence: 3,
        submissionId: 'sub_3',
        caseId: 'case_B',
        assistance: 'assisted',
        acceptedAtUtcMs: BASE_UTC + 2 * HOUR_MS,
      }),
      // Unassisted attempt on case_B later -> already seen! Must NOT count!
      makeAssessmentEvent({
        eventId: 'e4',
        sequence: 4,
        submissionId: 'sub_4',
        caseId: 'case_B',
        assistance: 'unassisted',
        acceptedAtUtcMs: BASE_UTC + 3 * HOUR_MS,
      }),
      // Distinct unseen case_C -> Pass 2
      makeAssessmentEvent({
        eventId: 'e5',
        sequence: 5,
        submissionId: 'sub_5',
        caseId: 'case_C',
        route: 'canvas',
        acceptedAtUtcMs: BASE_UTC + 4 * HOUR_MS,
      }),
    ]

    const result = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events,
    })
    expect(result.rung).toBe('practising')
    expect(result.liveReadiness).toBe(false)
    expect(result.independentBasis.map(row => row.caseId)).toEqual(['case_A', 'case_C'])
  })

  test('enforces exact 24h UTC delay after 2nd pass and 24h teaching/help gap at both grant and acceptance', () => {
    const pass1 = makeAssessmentEvent({
      eventId: 'p1',
      sequence: 1,
      submissionId: 'sub_p1',
      caseId: 'case_1',
      acceptedAtUtcMs: BASE_UTC,
    })
    const pass2 = makeAssessmentEvent({
      eventId: 'p2',
      sequence: 2,
      submissionId: 'sub_p2',
      caseId: 'case_2',
      acceptedAtUtcMs: BASE_UTC + 2 * HOUR_MS,
    })

    // 3rd pass NOT separately delivered test-only -> stays practising
    const notTestOnly = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        pass1,
        pass2,
        makeAssessmentEvent({
          eventId: 'p3_bundled',
          sequence: 3,
          submissionId: 'sub_p3_bundled',
          caseId: 'case_3',
          separatelyDeliveredTestOnly: false,
          grantedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS,
          acceptedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS,
        }),
      ],
    })
    expect(notTestOnly.rung).toBe('practising')
    expect(notTestOnly.decisions.at(-1)?.reasonCode).toBe('independent_third_pass_requires_test_only')

    // 24h - 1ms after pass 2 -> FAILS
    const tooEarlyBy1Ms = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        pass1,
        pass2,
        makeAssessmentEvent({
          eventId: 'p3_early',
          sequence: 3,
          submissionId: 'sub_p3_early',
          caseId: 'case_3',
          assessmentKind: 'independent_delayed_check',
          separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS - 1,
          acceptedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS,
        }),
      ],
    })
    expect(tooEarlyBy1Ms.rung).toBe('practising')
    expect(tooEarlyBy1Ms.decisions.at(-1)?.reasonCode).toBe('independent_delay_not_met')

    // Teaching/help 1 hour after pass2, then check granted at pass2 + 24h (< 24h after help!) -> FAILS
    const helpAt = pass2.acceptedAtUtcMs + HOUR_MS
    const teachingGapBrokenAtGrant = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        pass1,
        pass2,
        {
          kind: 'teaching_or_help',
          eventId: 'help_1',
          sequence: 3,
          occurredAtUtcMs: helpAt,
          origin: 'phase_e',
        },
        makeAssessmentEvent({
          eventId: 'p3_help_gap',
          sequence: 4,
          submissionId: 'sub_p3_help_gap',
          caseId: 'case_3',
          assessmentKind: 'independent_delayed_check',
          separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: helpAt + 24 * HOUR_MS - 1,
          acceptedAtUtcMs: helpAt + 24 * HOUR_MS + 60_000,
        }),
      ],
    })
    expect(teachingGapBrokenAtGrant.rung).toBe('practising')
    expect(teachingGapBrokenAtGrant.decisions.at(-1)?.reasonCode).toBe('teaching_gap_not_met')

    // Teaching/help BETWEEN grant and acceptance -> FAILS at acceptance
    const teachingGapBrokenMidCheck = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        pass1,
        pass2,
        {
          kind: 'teaching_or_help',
          eventId: 'help_mid',
          sequence: 3,
          occurredAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS + 30_000,
          origin: 'phase_e',
        },
        makeAssessmentEvent({
          eventId: 'p3_mid',
          sequence: 4,
          submissionId: 'sub_p3_mid',
          caseId: 'case_3',
          assessmentKind: 'independent_delayed_check',
          separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS,
          acceptedAtUtcMs: pass2.acceptedAtUtcMs + 24 * HOUR_MS + 60_000,
        }),
      ],
    })
    expect(teachingGapBrokenMidCheck.rung).toBe('practising')
    expect(teachingGapBrokenMidCheck.decisions.at(-1)?.reasonCode).toBe('teaching_gap_not_met')

    // Exact 24h after pass2 AND exact 24h after help -> ATTAINS Independent!
    const attained = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        pass1,
        pass2,
        {
          kind: 'teaching_or_help',
          eventId: 'help_ok',
          sequence: 3,
          occurredAtUtcMs: helpAt,
          origin: 'phase_e',
        },
        makeAssessmentEvent({
          eventId: 'p3_exact',
          sequence: 4,
          submissionId: 'sub_p3_exact',
          caseId: 'case_3',
          assessmentKind: 'independent_delayed_check',
          separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: helpAt + 24 * HOUR_MS,
          acceptedAtUtcMs: helpAt + 24 * HOUR_MS,
        }),
      ],
    })
    expect(attained.rung).toBe('independent')
    expect(attained.liveReadiness).toBe(true)
    expect(attained.independentBasis).toHaveLength(3)
    expect(attained.independentAttainedAtUtcMs).toBe(helpAt + 24 * HOUR_MS)
    expect(attained.transitionPolicyVersion).toBe(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION)
  })

  test('enforces exact 7d / 7d / 30d UTC Retained edges (earliest days 7, 14, 37) and preserves Phase C DST parity', () => {
    // 2026-03-08 is US Spring Forward (America/New_York skips 02:00 -> 23-hour day!).
    // Phase C uses local calendar days (`addCalendarDays`) -> 7 local calendar days = 167 elapsed UTC hours!
    const beforeDstUtc = Date.UTC(2026, 2, 7, 15, 0, 0) // 2026-03-07 10:00 EST
    const firstIndLocalDate = localDateAt(beforeDstUtc, 'America/New_York')
    expect(firstIndLocalDate).toBe('2026-03-07')
    const phaseCEligibleLocalDate = addCalendarDays(firstIndLocalDate, 7)
    expect(phaseCEligibleLocalDate).toBe('2026-03-14')
    const afterSpringForward167hUtc = Date.UTC(2026, 2, 14, 14, 0, 0) // 2026-03-14 10:00 EDT = 167h elapsed!
    expect(afterSpringForward167hUtc - beforeDstUtc).toBe(7 * DAY_MS - HOUR_MS)
    expect(localDateAt(afterSpringForward167hUtc, 'America/New_York')).toBe('2026-03-14')
    // Phase C deriveMastery accepts this as Retained on the 7th local calendar day:
    const phaseCOutcome = deriveMastery({
      scorePercent: 90,
      assisted: false,
      kind: 'retained_transfer',
      previousState: 'independent',
      firstIndependentLocalDate: firstIndLocalDate,
      attemptLocalDate: localDateAt(afterSpringForward167hUtc, 'America/New_York'),
    })
    expect(phaseCOutcome.state).toBe('retained')

    // Phase E Mastery Ladder strictly uses elapsed UTC ms (167h < 168h -> NOT eligible yet!):
    const indBase: MasteryLadderEventInput[] = [
      makeAssessmentEvent({ eventId: 'i1', sequence: 1, submissionId: 'sub_i1', caseId: 'c_i1', acceptedAtUtcMs: beforeDstUtc - 48 * HOUR_MS }),
      makeAssessmentEvent({ eventId: 'i2', sequence: 2, submissionId: 'sub_i2', caseId: 'c_i2', acceptedAtUtcMs: beforeDstUtc - 24 * HOUR_MS }),
      makeAssessmentEvent({
        eventId: 'i3',
        sequence: 3,
        submissionId: 'sub_i3',
        caseId: 'c_i3',
        assessmentKind: 'independent_delayed_check',
        separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: beforeDstUtc,
        acceptedAtUtcMs: beforeDstUtc,
      }),
    ]

    const phaseEDst167h = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...indBase,
        makeAssessmentEvent({
          eventId: 'r1_167h',
          sequence: 4,
          submissionId: 'sub_r1_167h',
          caseId: 'c_r1',
          assessmentKind: 'retained_check',
          separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: afterSpringForward167hUtc,
          acceptedAtUtcMs: afterSpringForward167hUtc,
        }),
      ],
    })
    expect(phaseEDst167h.rung).toBe('independent')
    expect(phaseEDst167h.retainedBasis).toHaveLength(0)
    expect(phaseEDst167h.decisions.at(-1)?.reasonCode).toBe('retained_first_pass_delay_not_met')

    // Exact Day 7 (168h UTC), Day 14 (7d after R1), Day 37 - 1ms (FAILS 30d span), Day 37 (PASSES!)
    const day7 = beforeDstUtc + 7 * DAY_MS
    const day14 = day7 + 7 * DAY_MS
    const day37Minus1Ms = day7 + 30 * DAY_MS - 1
    const day37 = day7 + 30 * DAY_MS

    const spanShortBy1Ms = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...indBase,
        makeAssessmentEvent({
          eventId: 'r1', sequence: 4, submissionId: 'sub_r1', caseId: 'c_r1',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day7, acceptedAtUtcMs: day7,
        }),
        makeAssessmentEvent({
          eventId: 'r2', sequence: 5, submissionId: 'sub_r2', caseId: 'c_r2',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day14, acceptedAtUtcMs: day14,
        }),
        makeAssessmentEvent({
          eventId: 'r3_short', sequence: 6, submissionId: 'sub_r3_short', caseId: 'c_r3_short',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day37Minus1Ms, acceptedAtUtcMs: day37Minus1Ms,
        }),
      ],
    })
    expect(spanShortBy1Ms.rung).toBe('independent')
    expect(spanShortBy1Ms.retainedBasis).toHaveLength(2)
    expect(spanShortBy1Ms.decisions.at(-1)?.reasonCode).toBe('retained_total_span_not_met')

    const retainedAtDay37 = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...indBase,
        makeAssessmentEvent({
          eventId: 'r1', sequence: 4, submissionId: 'sub_r1', caseId: 'c_r1',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day7, acceptedAtUtcMs: day7,
        }),
        makeAssessmentEvent({
          eventId: 'r2', sequence: 5, submissionId: 'sub_r2', caseId: 'c_r2',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day14, acceptedAtUtcMs: day14,
        }),
        makeAssessmentEvent({
          eventId: 'r3', sequence: 6, submissionId: 'sub_r3', caseId: 'c_r3',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: day37, acceptedAtUtcMs: day37,
        }),
      ],
    })
    expect(retainedAtDay37.rung).toBe('retained')
    expect(retainedAtDay37.liveReadiness).toBe(true)
    expect(retainedAtDay37.retainedBasis).toHaveLength(3)
    expect(retainedAtDay37.retainedAttainedAtUtcMs).toBe(day37)
  })

  test('delayed and out-of-order score commits converge to identical state', () => {
    const t1 = BASE_UTC
    const t2 = BASE_UTC + HOUR_MS
    const t3 = BASE_UTC + 26 * HOUR_MS

    const pass1 = makeAssessmentEvent({
      eventId: 's1', sequence: 1, submissionId: 'sub_1', caseId: 'c1',
      acceptedAtUtcMs: t1, scoreCommittedAtUtcMs: t3 + 10_000, // scored LAST!
    })
    const failAtT2 = makeAssessmentEvent({
      eventId: 's2', sequence: 2, submissionId: 'sub_2', caseId: 'c2',
      acceptedAtUtcMs: t2, scoreCommittedAtUtcMs: t2 + 1_000, // scored FIRST!
      scorePercent: 90,
      criterionResults: FAIL_MISSED_ESSENTIAL_90,
    })
    const pass3 = makeAssessmentEvent({
      eventId: 's3', sequence: 3, submissionId: 'sub_3', caseId: 'c3',
      assessmentKind: 'independent_delayed_check',
      separatelyDeliveredTestOnly: true,
      grantedAtUtcMs: t3,
      acceptedAtUtcMs: t3,
      scoreCommittedAtUtcMs: t3 + 2_000,
    })

    const inOrder = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [pass1, failAtT2, pass3],
    })
    const outOfOrder = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [pass3, failAtT2, pass1],
    })
    expect(outOfOrder).toEqual(inOrder)
    // Pass 1 at t1, then failure at t2 revokes -> epoch 1, then Pass 3 at t3 is fresh Pass 1 of 3!
    expect(inOrder.rung).toBe('needs_review')
    expect(inOrder.liveReadiness).toBe(false)
    expect(inOrder.proofSequenceEpoch).toBe(1)
    expect(inOrder.independentBasis.map(row => row.caseId)).toEqual(['c3'])
  })

  test('failure after Retained revokes atomically with zero partial credit, and full renewal succeeds on 6 fresh unseen cases', () => {
    const t0 = BASE_UTC
    const tInd = t0 + 25 * HOUR_MS
    const tR1 = tInd + 7 * DAY_MS
    const tR2 = tR1 + 7 * DAY_MS
    const tR3 = tR1 + 30 * DAY_MS
    const tFail = tR3 + 5 * DAY_MS

    const attainedRetainedEvents: MasteryLadderEventInput[] = [
      makeAssessmentEvent({ eventId: 'i1', sequence: 1, submissionId: 'sub_i1', caseId: 'c_i1', acceptedAtUtcMs: t0 }),
      makeAssessmentEvent({ eventId: 'i2', sequence: 2, submissionId: 'sub_i2', caseId: 'c_i2', acceptedAtUtcMs: t0 + HOUR_MS }),
      makeAssessmentEvent({
        eventId: 'i3', sequence: 3, submissionId: 'sub_i3', caseId: 'c_i3',
        assessmentKind: 'independent_delayed_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tInd, acceptedAtUtcMs: tInd,
      }),
      makeAssessmentEvent({
        eventId: 'r1', sequence: 4, submissionId: 'sub_r1', caseId: 'c_r1',
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR1, acceptedAtUtcMs: tR1,
      }),
      makeAssessmentEvent({
        eventId: 'r2', sequence: 5, submissionId: 'sub_r2', caseId: 'c_r2',
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR2, acceptedAtUtcMs: tR2,
      }),
      makeAssessmentEvent({
        eventId: 'r3', sequence: 6, submissionId: 'sub_r3', caseId: 'c_r3',
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR3, acceptedAtUtcMs: tR3,
      }),
    ]

    const afterFail = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...attainedRetainedEvents,
        // Score 90% but missed essential criterion -> valid failure -> atomic revocation!
        makeAssessmentEvent({
          eventId: 'fail_after_ret', sequence: 7, submissionId: 'sub_fail', caseId: 'c_fail',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tFail, acceptedAtUtcMs: tFail,
          scorePercent: 90,
          criterionResults: FAIL_MISSED_ESSENTIAL_90,
        }),
      ],
    })
    expect(afterFail.rung).toBe('needs_review')
    expect(afterFail.liveReadiness).toBe(false)
    expect(afterFail.proofSequenceEpoch).toBe(1)
    expect(afterFail.independentBasis).toHaveLength(0)
    expect(afterFail.retainedBasis).toHaveLength(0)
    expect(afterFail.revokedAtUtcMs).toBe(tFail)
    expect(afterFail.decisions.at(-1)?.reasonCode).toBe('essential_criterion_missed_revocation')

    // Reusing old case c_i1 during renewal must NOT count; 3 fresh unseen passes reattain Independent,
    // and 3 fresh spaced unseen passes renew Retained!
    const tNewInd1 = tFail + DAY_MS
    const tNewInd2 = tNewInd1 + HOUR_MS
    const tNewInd3 = tNewInd2 + 24 * HOUR_MS
    const tNewR1 = tNewInd3 + 7 * DAY_MS
    const tNewR2 = tNewR1 + 7 * DAY_MS
    const tNewR3 = tNewR1 + 30 * DAY_MS

    const renewed = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        ...attainedRetainedEvents,
        makeAssessmentEvent({
          eventId: 'fail_after_ret', sequence: 7, submissionId: 'sub_fail', caseId: 'c_fail',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tFail, acceptedAtUtcMs: tFail,
          scorePercent: 90,
          criterionResults: FAIL_MISSED_ESSENTIAL_90,
        }),
        // Attempt to reuse old c_i1 -> ignored!
        makeAssessmentEvent({ eventId: 'reuse_old', sequence: 8, submissionId: 'sub_reuse', caseId: 'c_i1', acceptedAtUtcMs: tNewInd1 - 1_000 }),
        // 3 fresh Independent passes
        makeAssessmentEvent({ eventId: 'ni1', sequence: 9, submissionId: 'sub_ni1', caseId: 'c_ni1', acceptedAtUtcMs: tNewInd1 }),
        makeAssessmentEvent({ eventId: 'ni2', sequence: 10, submissionId: 'sub_ni2', caseId: 'c_ni2', acceptedAtUtcMs: tNewInd2 }),
        makeAssessmentEvent({
          eventId: 'ni3', sequence: 11, submissionId: 'sub_ni3', caseId: 'c_ni3',
          assessmentKind: 'independent_delayed_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tNewInd3, acceptedAtUtcMs: tNewInd3,
        }),
        // 3 fresh Retained passes
        makeAssessmentEvent({
          eventId: 'nr1', sequence: 12, submissionId: 'sub_nr1', caseId: 'c_nr1',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tNewR1, acceptedAtUtcMs: tNewR1,
        }),
        makeAssessmentEvent({
          eventId: 'nr2', sequence: 13, submissionId: 'sub_nr2', caseId: 'c_nr2',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tNewR2, acceptedAtUtcMs: tNewR2,
        }),
        makeAssessmentEvent({
          eventId: 'nr3', sequence: 14, submissionId: 'sub_nr3', caseId: 'c_nr3',
          assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
          grantedAtUtcMs: tNewR3, acceptedAtUtcMs: tNewR3,
        }),
      ],
    })
    expect(renewed.rung).toBe('retained')
    expect(renewed.liveReadiness).toBe(true)
    expect(renewed.proofSequenceEpoch).toBe(1)
    expect(renewed.independentBasis.map(row => row.caseId)).toEqual(['c_ni1', 'c_ni2', 'c_ni3'])
    expect(renewed.retainedBasis.map(row => row.caseId)).toEqual(['c_nr1', 'c_nr2', 'c_nr3'])
  })

  test('raw-body purge leaves proof intact while source/case/verdict loss recomputes highest supported rung', () => {
    const t0 = BASE_UTC
    const tInd = t0 + 25 * HOUR_MS
    const tR1 = tInd + 7 * DAY_MS
    const tR2 = tR1 + 7 * DAY_MS
    const tR3 = tR1 + 30 * DAY_MS

    const baseEvents: MasteryLadderEventInput[] = [
      makeAssessmentEvent({ eventId: 'i1', sequence: 1, submissionId: 'sub_i1', caseId: 'c_i1', sourceSnapshotIds: ['src_ind_1'], acceptedAtUtcMs: t0, rawBodyPurged: true }),
      makeAssessmentEvent({ eventId: 'i2', sequence: 2, submissionId: 'sub_i2', caseId: 'c_i2', sourceSnapshotIds: ['src_ind_2'], acceptedAtUtcMs: t0 + HOUR_MS, rawBodyPurged: true }),
      makeAssessmentEvent({
        eventId: 'i3', sequence: 3, submissionId: 'sub_i3', caseId: 'c_i3', sourceSnapshotIds: ['src_ind_3'],
        assessmentKind: 'independent_delayed_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tInd, acceptedAtUtcMs: tInd, rawBodyPurged: true,
      }),
      makeAssessmentEvent({
        eventId: 'r1', sequence: 4, submissionId: 'sub_r1', caseId: 'c_r1', sourceSnapshotIds: ['src_ret_1'],
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR1, acceptedAtUtcMs: tR1, rawBodyPurged: true,
      }),
      makeAssessmentEvent({
        eventId: 'r2', sequence: 5, submissionId: 'sub_r2', caseId: 'c_r2', sourceSnapshotIds: ['src_ret_2'],
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR2, acceptedAtUtcMs: tR2, rawBodyPurged: true,
      }),
      makeAssessmentEvent({
        eventId: 'r3', sequence: 6, submissionId: 'sub_r3', caseId: 'c_r3', sourceSnapshotIds: ['src_ret_3'],
        assessmentKind: 'retained_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tR3, acceptedAtUtcMs: tR3, rawBodyPurged: true,
      }),
    ]

    // Raw body purge alone leaves verifiable Retained proof 100% intact!
    const rawPurgedOnly = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: baseEvents,
    })
    expect(rawPurgedOnly.rung).toBe('retained')
    expect(rawPurgedOnly.liveReadiness).toBe(true)
    expect(rawPurgedOnly.evidenceAvailability).toBe('available')

    // Losing only a Retained source drops Retained -> Independent, leaving Independent LIVE!
    const lostRetainedSource = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: baseEvents,
      invalidatedSourceSnapshotIds: ['src_ret_2'],
    })
    expect(lostRetainedSource.rung).toBe('independent')
    expect(lostRetainedSource.liveReadiness).toBe(true)
    expect(lostRetainedSource.evidenceAvailability).toBe('available')
    expect(lostRetainedSource.excludedEventIds).toEqual(['r2'])
    expect(lostRetainedSource.independentBasis).toHaveLength(3)
    expect(lostRetainedSource.retainedBasis).toHaveLength(2)

    // Losing an Independent source when only Independent events exist drops to practising & clears liveReadiness!
    const lostIndependentSource = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: baseEvents.slice(0, 3),
      invalidatedSourceSnapshotIds: ['src_ind_2'],
    })
    expect(lostIndependentSource.rung).toBe('practising')
    expect(lostIndependentSource.liveReadiness).toBe(false)
    expect(lostIndependentSource.evidenceAvailability).toBe('evidence_unavailable')
    expect(lostIndependentSource.excludedEventIds).toEqual(['i2'])
    expect(lostIndependentSource.independentBasis).toHaveLength(2)
  })

  test('non-qualifying signals and legacy/Phase C origins supply 0 passes and 0 failures', () => {
    const t0 = BASE_UTC
    const tInd = t0 + 25 * HOUR_MS

    const baseIndependent: MasteryLadderEventInput[] = [
      makeAssessmentEvent({ eventId: 'i1', sequence: 1, submissionId: 'sub_i1', caseId: 'c_i1', acceptedAtUtcMs: t0, pasteObserved: true, focusLossObserved: true }),
      makeAssessmentEvent({ eventId: 'i2', sequence: 2, submissionId: 'sub_i2', caseId: 'c_i2', acceptedAtUtcMs: t0 + HOUR_MS }),
      makeAssessmentEvent({
        eventId: 'i3', sequence: 3, submissionId: 'sub_i3', caseId: 'c_i3',
        assessmentKind: 'independent_delayed_check', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tInd, acceptedAtUtcMs: tInd,
      }),
    ]

    const noise: MasteryLadderEventInput[] = [
      // Pending scoring -> 0 passes, 0 failures
      makeAssessmentEvent({
        eventId: 'n_pending', sequence: 4, submissionId: 'sub_pend', caseId: 'c_n1',
        scoringStatus: 'pending', scorePercent: 0, acceptedAtUtcMs: tInd + HOUR_MS,
      }),
      // Failed scoring -> 0 passes, 0 failures
      makeAssessmentEvent({
        eventId: 'n_failed', sequence: 5, submissionId: 'sub_fail_score', caseId: 'c_n2',
        scoringStatus: 'failed', scorePercent: 0, acceptedAtUtcMs: tInd + 2 * HOUR_MS,
      }),
      // Unknown assistance -> 0 passes, 0 failures (even with score 0)
      makeAssessmentEvent({
        eventId: 'n_unk_assist', sequence: 6, submissionId: 'sub_ua', caseId: 'c_n3',
        assistance: 'unknown', scorePercent: 0, criterionResults: FAIL_MISSED_ESSENTIAL_90, acceptedAtUtcMs: tInd + 3 * HOUR_MS,
      }),
      // Unknown novelty -> 0 passes, 0 failures
      makeAssessmentEvent({
        eventId: 'n_unk_nov', sequence: 7, submissionId: 'sub_un', caseId: 'c_n4',
        caseNovelty: 'unknown', scorePercent: 0, criterionResults: FAIL_MISSED_ESSENTIAL_90, acceptedAtUtcMs: tInd + 4 * HOUR_MS,
      }),
      // Assisted failure -> 0 passes, 0 failures
      makeAssessmentEvent({
        eventId: 'n_assisted_fail', sequence: 8, submissionId: 'sub_af', caseId: 'c_n5',
        assistance: 'assisted', scorePercent: 0, criterionResults: FAIL_MISSED_ESSENTIAL_90, acceptedAtUtcMs: tInd + 5 * HOUR_MS,
      }),
      // Formative failure -> 0 passes, 0 failures
      makeAssessmentEvent({
        eventId: 'n_formative_fail', sequence: 9, submissionId: 'sub_ff', caseId: 'c_n6',
        assessmentKind: 'formative', scorePercent: 0, criterionResults: FAIL_MISSED_ESSENTIAL_90, acceptedAtUtcMs: tInd + 6 * HOUR_MS,
      }),
      // Missed check, FSRS due date, paste/focus signals alone -> 0 passes, 0 failures
      { kind: 'non_qualifying_signal', eventId: 'n_missed', sequence: 10, occurredAtUtcMs: tInd + 7 * HOUR_MS, signalKind: 'missed_check' },
      { kind: 'non_qualifying_signal', eventId: 'n_fsrs', sequence: 11, occurredAtUtcMs: tInd + 8 * HOUR_MS, signalKind: 'fsrs_due' },
      { kind: 'non_qualifying_signal', eventId: 'n_paste', sequence: 12, occurredAtUtcMs: tInd + 9 * HOUR_MS, signalKind: 'paste_signal' },
      { kind: 'non_qualifying_signal', eventId: 'n_focus', sequence: 13, occurredAtUtcMs: tInd + 10 * HOUR_MS, signalKind: 'focus_loss_signal' },
      // Phase C and legacy events never seed, backfill, or revoke Phase E ladder
      makeAssessmentEvent({
        eventId: 'n_phase_c', sequence: 14, submissionId: 'sub_pc', caseId: 'c_pc',
        origin: 'phase_c', assessmentKind: 'retained_transfer', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tInd + 40 * DAY_MS, acceptedAtUtcMs: tInd + 40 * DAY_MS, scorePercent: 0, criterionResults: FAIL_MISSED_ESSENTIAL_90,
      }),
      makeAssessmentEvent({
        eventId: 'n_legacy', sequence: 15, submissionId: 'sub_leg', caseId: 'c_leg',
        origin: 'legacy', assessmentKind: 'retained_transfer', separatelyDeliveredTestOnly: true,
        grantedAtUtcMs: tInd + 41 * DAY_MS, acceptedAtUtcMs: tInd + 41 * DAY_MS, scorePercent: 100,
      }),
    ]

    const result = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [...baseIndependent, ...noise],
    })
    expect(result.rung).toBe('independent')
    expect(result.liveReadiness).toBe(true)
    expect(result.evidenceAvailability).toBe('reconciliation_pending')
    expect(result.independentBasis).toHaveLength(3)
    expect(result.retainedBasis).toHaveLength(0)

    // Verify Phase C/legacy events alone never seed ladder from unseen
    const legacyOnly = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        makeAssessmentEvent({ eventId: 'leg1', sequence: 1, submissionId: 's_l1', caseId: 'cl1', origin: 'legacy', acceptedAtUtcMs: t0 }),
        makeAssessmentEvent({ eventId: 'pc1', sequence: 2, submissionId: 's_pc1', caseId: 'cpc1', origin: 'phase_c', acceptedAtUtcMs: t0 + HOUR_MS }),
      ],
    })
    expect(legacyOnly.rung).toBe('unseen')
    expect(legacyOnly.liveReadiness).toBe(false)
    expect(legacyOnly.independentBasis).toHaveLength(0)
    expect(LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs).toBe(30 * DAY_MS)
  })

  test('enforces dedup rank scored > failed > pending, records seenCaseIds and teaching gap on non-mastery/pending/failed, scopes reconciliation_pending, rejects out-of-range scores, and supports deterministic scoringMode', () => {
    const t0 = BASE_UTC
    // 1. Stale pending event arriving after failed event must NOT override failed to pending
    const dedupResult = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        makeAssessmentEvent({
          eventId: 'sub_df_failed',
          sequence: 1,
          submissionId: 'sub_df',
          caseId: 'case_df',
          scoringStatus: 'failed',
          acceptedAtUtcMs: t0,
        }),
        makeAssessmentEvent({
          eventId: 'sub_df_stale_pending',
          sequence: 2,
          submissionId: 'sub_df',
          caseId: 'case_df',
          scoringStatus: 'pending',
          acceptedAtUtcMs: t0,
        }),
      ],
    })
    expect(dedupResult.evidenceAvailability).toBe('available')
    expect(dedupResult.decisions.some(d => d.reasonCode === 'scoring_failed')).toBe(true)
    expect(dedupResult.decisions.some(d => d.reasonCode === 'scoring_pending')).toBe(false)

    // 2. Non-mastery (calibration/cold/delayed) & assisted pending checks record seenCaseIds (and teaching gap for assisted)
    //    without setting reconciliation_pending, preventing case reuse for mastery credit.
    const nonMasteryPending = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        makeAssessmentEvent({
          eventId: 'cal_pending',
          sequence: 1,
          submissionId: 'sub_cal_p',
          caseId: 'case_cal_seen',
          assessmentKind: 'calibration',
          scoringStatus: 'pending',
          acceptedAtUtcMs: t0,
        }),
        makeAssessmentEvent({
          eventId: 'assisted_pending',
          sequence: 2,
          submissionId: 'sub_ast_p',
          caseId: 'case_ast_seen',
          assistance: 'assisted',
          scoringStatus: 'pending',
          acceptedAtUtcMs: t0 + HOUR_MS,
        }),
        // Attempting to reuse case_cal_seen or case_ast_seen later as mastery passes must be denied as seen
        makeAssessmentEvent({
          eventId: 'reuse_cal',
          sequence: 3,
          submissionId: 'sub_reuse_cal',
          attemptId: 'att_reuse_cal',
          caseId: 'case_cal_seen',
          acceptedAtUtcMs: t0 + 2 * HOUR_MS,
        }),
        makeAssessmentEvent({
          eventId: 'reuse_ast',
          sequence: 4,
          submissionId: 'sub_reuse_ast',
          attemptId: 'att_reuse_ast',
          caseId: 'case_ast_seen',
          acceptedAtUtcMs: t0 + 3 * HOUR_MS,
        }),
      ],
    })
    expect(nonMasteryPending.evidenceAvailability).toBe('available')
    expect(nonMasteryPending.lastTeachingOrHelpAtUtcMs).toBe(t0 + HOUR_MS)
    expect(nonMasteryPending.independentBasis).toHaveLength(0)
    expect(nonMasteryPending.decisions.filter(d => d.reasonCode === 'case_not_distinct_or_unseen')).toHaveLength(2)

    // 3. Deterministic scoringMode evaluates pinned score without requiring rubric_v2 criteria,
    //    and rejects out-of-range scores (< 0 or > 100) as score_invalid.
    const deterministicResult = evaluateMasteryLadderV1({
      assessmentContract: VALID_CONTRACT_V2,
      events: [
        makeAssessmentEvent({
          eventId: 'det_invalid_high',
          sequence: 1,
          submissionId: 'sub_det_hi',
          attemptId: 'att_det_hi',
          caseId: 'case_det_1',
          scoringMode: 'deterministic',
          criterionResults: undefined,
          scorePercent: 105,
          acceptedAtUtcMs: t0,
        }),
        makeAssessmentEvent({
          eventId: 'det_invalid_low',
          sequence: 2,
          submissionId: 'sub_det_lo',
          attemptId: 'att_det_lo',
          caseId: 'case_det_2',
          scoringMode: 'deterministic',
          criterionResults: undefined,
          scorePercent: -5,
          acceptedAtUtcMs: t0 + HOUR_MS,
        }),
        makeAssessmentEvent({
          eventId: 'det_valid_pass',
          sequence: 3,
          submissionId: 'sub_det_ok',
          attemptId: 'att_det_ok',
          caseId: 'case_det_3',
          scoringMode: 'deterministic',
          criterionResults: undefined,
          scorePercent: 85,
          acceptedAtUtcMs: t0 + 2 * HOUR_MS,
        }),
      ],
    })
    expect(deterministicResult.decisions.filter(d => d.reasonCode === 'score_invalid')).toHaveLength(2)
    expect(deterministicResult.independentBasis).toHaveLength(1)
    expect(deterministicResult.independentBasis[0]?.submissionId).toBe('sub_det_ok')
  })
})
