import { describe, expect, test } from 'vitest'
import {
  accumulateIntervalMinutesByWeek,
  computeCrossSubjectTimetable,
  computeDailyEnergyPlan,
  computeGuiltFreeMissedSessionReflow,
  evaluateSubjectFeasibility,
  isCompletedTimetableBlock,
  LEARN_M2_TIMETABLE_VERSION,
  validateWeeklyAvailabilityBudget,
  type M2PortfolioSubjectInput,
  type M2TimetableBlock,
  type M2WeeklyAvailabilityBudget,
} from './learn-m2-timetable'

const MONDAY_MORNING_UTC = Date.UTC(2026, 11, 14, 8, 0, 0) // 2026-12-14 (Monday) 08:00 UTC

function standardBudget(overrides: Partial<M2WeeklyAvailabilityBudget> = {}): M2WeeklyAvailabilityBudget {
  return {
    timezone: 'UTC',
    weeklyMinutesCap: 300,
    minRestMinutes: 10,
    dailyWindows: [
      { weekday: 1, start: '09:00', end: '11:00' },
      { weekday: 2, start: '09:00', end: '11:00' },
      { weekday: 3, start: '09:00', end: '11:00' },
      { weekday: 4, start: '09:00', end: '11:00' },
      { weekday: 5, start: '09:00', end: '11:00' },
    ],
    ...overrides,
  }
}

function assertStrictlyNonOverlapping(intervals: Array<{ startAt: number, endAt: number }>): void {
  const sorted = [...intervals].sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt)
  for (let i = 0; i < sorted.length; i++) {
    expect(sorted[i]!.endAt).toBeGreaterThan(sorted[i]!.startAt)
    if (i > 0) {
      expect(sorted[i]!.startAt).toBeGreaterThanOrEqual(sorted[i - 1]!.endAt)
    }
  }
}

describe('validateWeeklyAvailabilityBudget', () => {
  test('normalizes valid budget and caps effective minutes by weekly window total', () => {
    const validated = validateWeeklyAvailabilityBudget({
      timezone: 'America/New_York',
      weeklyMinutesCap: 600,
      minRestMinutes: 10,
      dailyWindows: [
        { weekday: 3, start: '18:00', end: '19:00' },
        { weekday: 1, start: '08:00', end: '09:30' },
      ],
    })
    expect(validated.totalWindowMinutesPerWeek).toBe(150)
    expect(validated.effectiveWeeklyBudgetMinutes).toBe(150)
    expect(validated.dailyWindows.map(w => w.weekday)).toEqual([1, 3])
  })

  test('rejects invalid timezone, overlapping windows, and out-of-range caps', () => {
    expect(() => validateWeeklyAvailabilityBudget(standardBudget({ timezone: 'Not/A_Zone' }))).toThrow(/IANA timezone/u)
    expect(() => validateWeeklyAvailabilityBudget(standardBudget({ weeklyMinutesCap: 10 }))).toThrow(/Weekly minutes cap/u)
    expect(() => validateWeeklyAvailabilityBudget(standardBudget({
      dailyWindows: [
        { weekday: 1, start: '09:00', end: '10:30' },
        { weekday: 1, start: '10:00', end: '11:00' },
      ],
    }))).toThrow(/must not overlap/u)
    expect(() => validateWeeklyAvailabilityBudget(standardBudget({
      dailyWindows: [{ weekday: 1, start: '09:00', end: '09:10' }],
    }))).toThrow(/at least 15 minutes/u)
  })
})

describe('computeCrossSubjectTimetable', () => {
  test('handles 0 subjects cleanly with zero blocks and full remaining capacity', () => {
    const result = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      budget: standardBudget(),
      subjects: [],
      existingSessions: [],
    })
    expect(result.version).toBe(LEARN_M2_TIMETABLE_VERSION)
    expect(result.blocks).toEqual([])
    expect(result.allocatedMinutes).toBe(0)
    expect(result.remainingCapacityMinutes).toBe(300)
    expect(result.hasOverlaps).toBe(false)
  })

  test('schedules 1 active subject cleanly without overlaps', () => {
    const result = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      budget: standardBudget({ weeklyMinutesCap: 120 }),
      subjects: [
        { learningVoidId: 'void_linear', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 90 },
      ],
      existingSessions: [],
    })
    expect(result.blocks.length).toBeGreaterThanOrEqual(2)
    expect(result.allocatedMinutes).toBe(90)
    expect(result.remainingCapacityMinutes).toBe(30)
    assertStrictlyNonOverlapping(result.blocks)
  })

  test('schedules >= 2 and 3+ concurrent subjects strictly conflict-free with priority & lifecycle isolation', () => {
    const subjects: M2PortfolioSubjectInput[] = [
      { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 120, dueReviewCount: 1 },
      { learningVoidId: 'void_econ', title: 'Macroeconomics', lifecycle: 'active', priority: 'medium', targetWeeklyMinutes: 90 },
      { learningVoidId: 'void_sql', title: 'SQL Systems', lifecycle: 'maintenance', priority: 'low', targetWeeklyMinutes: 15 },
      { learningVoidId: 'void_paused', title: 'French History', lifecycle: 'paused', priority: 'high', targetWeeklyMinutes: 60 },
      { learningVoidId: 'void_archived', title: 'Old Topic', lifecycle: 'archived', priority: 'low', targetWeeklyMinutes: 60 },
    ]

    const existingStart = Date.UTC(2026, 11, 14, 9, 0, 0)
    const existingEnd = Date.UTC(2026, 11, 14, 9, 30, 0)
    const result = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      budget: standardBudget({ weeklyMinutesCap: 240 }),
      subjects,
      existingSessions: [
        {
          studySessionId: 'sess_existing_1',
          learningVoidId: 'void_econ',
          subjectTitle: 'Macroeconomics',
          status: 'planned',
          startAt: existingStart,
          endAt: existingEnd,
          placementKind: 'learning',
        },
      ],
    })

    expect(result.hasOverlaps).toBe(false)
    assertStrictlyNonOverlapping(result.blocks)
    // All 3 non-paused subjects get scheduled; paused & archived get 0.
    const bySubject = new Map(result.subjectAllocations.map(s => [s.learningVoidId, s]))
    expect(bySubject.get('void_la')!.totalAllocatedMinutes).toBe(120)
    expect(bySubject.get('void_econ')!.totalAllocatedMinutes).toBe(90)
    expect(bySubject.get('void_sql')!.totalAllocatedMinutes).toBe(15)
    expect(bySubject.get('void_paused')!.totalAllocatedMinutes).toBe(0)
    expect(bySubject.get('void_archived')!.totalAllocatedMinutes).toBe(0)

    // Min rest gap of 10m respected after existing 09:00-09:30 session.
    const nextAfterExisting = result.blocks.find(b => b.startAt > existingStart)
    expect(nextAfterExisting).toBeDefined()
    expect(nextAfterExisting!.startAt).toBeGreaterThanOrEqual(existingEnd + 10 * 60_000)
  })

  test('resolves spring-forward and fall-back DST windows without invalid or overlapping blocks', () => {
    // 2026-03-08 is US DST spring-forward (02:00 -> 03:00 in America/New_York).
    const springNow = Date.UTC(2026, 2, 8, 5, 0, 0) // 00:00 EST
    const springResult = computeCrossSubjectTimetable({
      nowUtcMs: springNow,
      startLocalDate: '2026-03-08',
      horizonDays: 2,
      budget: {
        timezone: 'America/New_York',
        weeklyMinutesCap: 180,
        minRestMinutes: 5,
        dailyWindows: [
          { weekday: 7, start: '02:30', end: '04:00' },
          { weekday: 1, start: '08:00', end: '09:00' },
        ],
      },
      subjects: [
        { learningVoidId: 'void_dst_a', title: 'Calculus', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 120 },
        { learningVoidId: 'void_dst_b', title: 'Physics', lifecycle: 'active', priority: 'medium', targetWeeklyMinutes: 90 },
      ],
      existingSessions: [],
    })
    assertStrictlyNonOverlapping(springResult.blocks)
    expect(springResult.blocks.some(b => b.adjustment === 'dst_gap_forward')).toBe(true)

    // 2026-11-01 is US DST fall-back (01:00-02:00 repeats in America/New_York).
    const fallNow = Date.UTC(2026, 10, 1, 4, 0, 0) // 00:00 EDT
    const fallResult = computeCrossSubjectTimetable({
      nowUtcMs: fallNow,
      startLocalDate: '2026-11-01',
      horizonDays: 1,
      budget: {
        timezone: 'America/New_York',
        weeklyMinutesCap: 180,
        minRestMinutes: 5,
        dailyWindows: [{ weekday: 7, start: '01:30', end: '02:30' }],
      },
      subjects: [
        { learningVoidId: 'void_fall', title: 'Stats', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 180 },
      ],
      existingSessions: [],
    })
    assertStrictlyNonOverlapping(fallResult.blocks)
    expect(fallResult.blocks.some(b => b.adjustment === 'dst_repeat_earlier_offset')).toBe(true)
  })
})

describe('evaluateSubjectFeasibility', () => {
  const existing: M2PortfolioSubjectInput[] = [
    { learningVoidId: 'void_a', title: 'Algorithms', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 90 },
    { learningVoidId: 'void_b', title: 'Economics', lifecycle: 'active', priority: 'low', targetWeeklyMinutes: 60 },
  ]

  test('returns fits_within_budget when total demand fits inside weekly cap', () => {
    const res = evaluateSubjectFeasibility({
      budget: standardBudget({ weeklyMinutesCap: 240 }),
      existingSubjects: existing,
      candidate: { title: 'Linear Algebra', lifecycle: 'active', priority: 'medium', requestedWeeklyMinutes: 60 },
    })
    expect(res.status).toBe('fits_within_budget')
    expect(res.deficitMinutes).toBe(0)
    expect(res.remainingMinutesAfterCandidate).toBe(30)
    expect(res.proposedRebalances).toEqual([])
  })

  test('returns requires_rebalance with concrete minute shifts when lower-priority subjects can absorb deficit', () => {
    const res = evaluateSubjectFeasibility({
      budget: standardBudget({ weeklyMinutesCap: 180 }),
      existingSubjects: existing,
      candidate: { title: 'Linear Algebra', lifecycle: 'active', priority: 'high', requestedWeeklyMinutes: 60 },
    })
    expect(res.status).toBe('requires_rebalance')
    expect(res.deficitMinutes).toBe(30)
    expect(res.additionalWeeklyMinutesNeeded).toBe(0)
    expect(res.proposedRebalances).toEqual([
      expect.objectContaining({
        learningVoidId: 'void_b',
        currentWeeklyMinutes: 60,
        proposedWeeklyMinutes: 30,
        deltaMinutes: -30,
      }),
    ])
  })

  test('returns over_capacity with exact deficit and pause/maintenance suggestions when rebalance is insufficient', () => {
    const res = evaluateSubjectFeasibility({
      budget: standardBudget({ weeklyMinutesCap: 165 }),
      existingSubjects: existing,
      candidate: { title: 'Distributed Systems', lifecycle: 'active', priority: 'medium', requestedWeeklyMinutes: 90 },
    })
    expect(res.status).toBe('over_capacity')
    expect(res.deficitMinutes).toBe(75)
    expect(res.additionalWeeklyMinutesNeeded).toBe(30)
    expect(res.suggestedLifecycleChanges.length).toBeGreaterThanOrEqual(1)
    expect(res.suggestedLifecycleChanges[0]).toMatchObject({
      learningVoidId: 'void_b',
      suggestedLifecycle: 'paused',
      minutesFreed: 60,
    })
  })
})

describe('computeDailyEnergyPlan', () => {
  const sampleBlocks: M2TimetableBlock[] = [
    {
      blockId: 'b_learn_high',
      learningVoidId: 'void_la',
      subjectTitle: 'Linear Algebra',
      priority: 'high',
      kind: 'learning',
      isRetentionCritical: false,
      startAt: Date.UTC(2026, 11, 14, 9, 0, 0),
      endAt: Date.UTC(2026, 11, 14, 9, 30, 0),
      durationMinutes: 30,
      localDate: '2026-12-14',
      offsetMinutes: 0,
    },
    {
      blockId: 'b_retention',
      learningVoidId: 'void_sql',
      subjectTitle: 'SQL Systems',
      priority: 'low',
      kind: 'retention_review',
      isRetentionCritical: true,
      startAt: Date.UTC(2026, 11, 14, 9, 40, 0),
      endAt: Date.UTC(2026, 11, 14, 10, 10, 0),
      durationMinutes: 30,
      localDate: '2026-12-14',
      offsetMinutes: 0,
    },
    {
      blockId: 'b_learn_med',
      learningVoidId: 'void_econ',
      subjectTitle: 'Macroeconomics',
      priority: 'medium',
      kind: 'learning',
      isRetentionCritical: false,
      startAt: Date.UTC(2026, 11, 14, 10, 20, 0),
      endAt: Date.UTC(2026, 11, 14, 10, 35, 0),
      durationMinutes: 15,
      localDate: '2026-12-14',
      offsetMinutes: 0,
    },
  ]

  test('minimum_15 prioritizes retention-critical block, compacts cleanly to 15m, and defers others explicitly', () => {
    const plan = computeDailyEnergyPlan({ mode: 'minimum_15', localDate: '2026-12-14', todayBlocks: sampleBlocks })
    expect(plan.targetMinutes).toBe(15)
    expect(plan.plannedMinutes).toBe(15)
    expect(plan.preservedRetentionCount).toBe(1)
    expect(plan.selectedItems).toHaveLength(1)
    expect(plan.selectedItems[0]).toMatchObject({
      id: 'b_retention',
      plannedMinutes: 15,
      originalDurationMinutes: 30,
      compacted: true,
      isRetentionCritical: true,
    })
    expect(plan.deferredItems.map(d => d.id)).toEqual(['b_learn_high', 'b_learn_med'])
  })

  test('standard_25 and full_45 scale cleanly without silently dropping items', () => {
    const standard = computeDailyEnergyPlan({ mode: 'standard_25', localDate: '2026-12-14', todayBlocks: sampleBlocks })
    expect(standard.plannedMinutes).toBe(25)
    expect(standard.selectedItems[0]!.id).toBe('b_retention')
    expect(standard.selectedItems.length + standard.deferredItems.length).toBe(sampleBlocks.length)

    const full = computeDailyEnergyPlan({ mode: 'full_45', localDate: '2026-12-14', todayBlocks: sampleBlocks })
    expect(full.plannedMinutes).toBe(45)
    expect(full.preservedRetentionCount).toBe(1)
    expect(full.selectedItems.map(i => i.id)).toEqual(['b_retention', 'b_learn_med'])
    expect(full.deferredItems.map(i => i.id)).toEqual(['b_learn_high'])
  })
})

describe('computeGuiltFreeMissedSessionReflow', () => {
  test('moves missed sessions across multiple subjects into upcoming free slots without colliding with occupied sessions', () => {
    const occupiedStart = Date.UTC(2026, 11, 14, 9, 0, 0)
    const occupiedEnd = Date.UTC(2026, 11, 14, 10, 0, 0)
    const reflow = computeGuiltFreeMissedSessionReflow({
      nowUtcMs: MONDAY_MORNING_UTC,
      horizonDays: 7,
      budget: standardBudget({ minRestMinutes: 10 }),
      missedSessions: [
        {
          studySessionId: 'missed_low',
          learningVoidId: 'void_econ',
          subjectTitle: 'Macroeconomics',
          originalStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
          durationMinutes: 30,
          placementKind: 'learning',
        },
        {
          studySessionId: 'missed_retention',
          learningVoidId: 'void_la',
          subjectTitle: 'Linear Algebra',
          originalStartAt: Date.UTC(2026, 11, 13, 10, 0, 0),
          durationMinutes: 30,
          placementKind: 'retained_review',
          isRetentionCritical: true,
        },
      ],
      occupiedSessions: [
        {
          studySessionId: 'occ_other_subject',
          learningVoidId: 'void_sql',
          status: 'planned',
          startAt: occupiedStart,
          endAt: occupiedEnd,
        },
      ],
      subjectPriorities: new Map([
        ['void_la', 'high'],
        ['void_econ', 'low'],
      ]),
    })

    expect(reflow.hasOverlaps).toBe(false)
    expect(reflow.totalReflowed).toBe(2)
    expect(reflow.totalUnplaced).toBe(0)
    // Retention-critical missed session gets the earliest slot (10:10-10:40 after 10m rest from 09:00-10:00).
    expect(reflow.reflowedSessions[0]).toMatchObject({
      studySessionId: 'missed_retention',
      newStartAt: occupiedEnd + 10 * 60_000,
      newEndAt: occupiedEnd + 40 * 60_000,
    })
    assertStrictlyNonOverlapping([
      { startAt: occupiedStart, endAt: occupiedEnd },
      ...reflow.reflowedSessions.map(r => ({ startAt: r.newStartAt, endAt: r.newEndAt })),
    ])
  })

  test('reports unplacedSessions honestly when horizon windows are completely saturated', () => {
    const reflow = computeGuiltFreeMissedSessionReflow({
      nowUtcMs: MONDAY_MORNING_UTC,
      horizonDays: 1,
      budget: standardBudget({
        dailyWindows: [{ weekday: 1, start: '09:00', end: '09:30' }],
      }),
      missedSessions: [
        {
          studySessionId: 'missed_1',
          learningVoidId: 'void_la',
          subjectTitle: 'Linear Algebra',
          originalStartAt: Date.UTC(2026, 11, 13, 9, 0, 0),
          durationMinutes: 30,
        },
      ],
      occupiedSessions: [
        {
          studySessionId: 'occ_full',
          learningVoidId: 'void_econ',
          status: 'planned',
          startAt: Date.UTC(2026, 11, 14, 9, 0, 0),
          endAt: Date.UTC(2026, 11, 14, 9, 30, 0),
        },
      ],
    })
    expect(reflow.totalReflowed).toBe(0)
    expect(reflow.totalUnplaced).toBe(1)
    expect(reflow.unplacedSessions[0]).toEqual({
      studySessionId: 'missed_1',
      learningVoidId: 'void_la',
      reason: 'no_free_slot_in_horizon',
    })
  })

  test('subtracts union of ALL persisted blocking sessions when pre-existing conflicts exist and reports conflicts truthfully', () => {
    // Persisted A: 09:00-09:30, Persisted B: 09:15-10:00 (overlaps A), Persisted C: 09:45-10:15 (overlaps B).
    const startA = Date.UTC(2026, 11, 14, 9, 0, 0)
    const endA = Date.UTC(2026, 11, 14, 9, 30, 0)
    const startB = Date.UTC(2026, 11, 14, 9, 15, 0)
    const endB = Date.UTC(2026, 11, 14, 10, 0, 0)
    const startC = Date.UTC(2026, 11, 14, 9, 45, 0)
    const endC = Date.UTC(2026, 11, 14, 10, 15, 0)

    const result = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      startLocalDate: '2026-12-14',
      horizonDays: 1,
      budget: standardBudget({
        weeklyMinutesCap: 240,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
        minRestMinutes: 10,
      }),
      subjects: [
        { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 120 },
        { learningVoidId: 'void_sql', title: 'SQL', lifecycle: 'active', priority: 'medium', targetWeeklyMinutes: 120 },
      ],
      existingSessions: [
        { studySessionId: 'persisted_a', learningVoidId: 'void_la', status: 'planned', startAt: startA, endAt: endA },
        { studySessionId: 'persisted_b', learningVoidId: 'void_sql', status: 'planned', startAt: startB, endAt: endB },
        { studySessionId: 'persisted_c', learningVoidId: 'void_la', status: 'planned', startAt: startC, endAt: endC },
      ],
    })

    expect(result.detectedExistingConflicts).toBe(2)
    expect(result.persistedConflictCount).toBe(2)
    expect(result.hasPersistedConflicts).toBe(true)
    expect(result.hasOverlaps).toBe(true)
    expect(result.hasNewOverlaps).toBe(false)
    expect(result.persistedConflictSessionIds).toEqual(['persisted_b', 'persisted_c'])

    const newlyPlaced = result.blocks.filter(b => !b.existingSessionId)
    expect(newlyPlaced.length).toBeGreaterThan(0)
    for (const block of newlyPlaced) {
      // Must NEVER overlap [09:00, 10:15) (and respects 10m rest after 10:15 -> >= 10:25).
      expect(block.startAt).toBeGreaterThanOrEqual(endC + 10 * 60_000)
      for (const [s, e] of [[startA, endA], [startB, endB], [startC, endC]] as const) {
        expect(block.startAt < e && s < block.endAt).toBe(false)
      }
    }
  })

  test('fails closed with zero newly placed blocks when inventoryTruncated is true', () => {
    const result = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
      budget: standardBudget(),
      subjects: [
        { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 90 },
      ],
      existingSessions: [],
      inventoryTruncated: true,
    })

    expect(result.inventoryTruncated).toBe(true)
    expect(result.blocks.filter(b => !b.existingSessionId)).toHaveLength(0)
    expect(result.subjectAllocations[0]?.allocatedNewMinutes).toBe(0)
  })

  test('enforces per-week effectiveWeeklyBudgetMinutes during missed-session reflow including existing commitments', () => {
    // 1. Cap 15m with two missed 30m sessions -> both unplaced with weekly_budget_exhausted.
    const cap15 = computeGuiltFreeMissedSessionReflow({
      nowUtcMs: MONDAY_MORNING_UTC,
      horizonDays: 7,
      budget: standardBudget({
        weeklyMinutesCap: 15,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
      }),
      missedSessions: [
        { studySessionId: 'm1', learningVoidId: 'void_la', subjectTitle: 'Linear Algebra', originalStartAt: Date.UTC(2026, 11, 13, 9, 0, 0), durationMinutes: 30 },
        { studySessionId: 'm2', learningVoidId: 'void_sql', subjectTitle: 'SQL', originalStartAt: Date.UTC(2026, 11, 13, 10, 0, 0), durationMinutes: 30 },
      ],
      occupiedSessions: [],
    })
    expect(cap15.totalReflowed).toBe(0)
    expect(cap15.unplacedSessions).toEqual([
      { studySessionId: 'm1', learningVoidId: 'void_la', reason: 'weekly_budget_exhausted' },
      { studySessionId: 'm2', learningVoidId: 'void_sql', reason: 'weekly_budget_exhausted' },
    ])

    // 2. Cap 45m across 14 days (2 weeks) with 15m already committed in Week 1 and 0m in Week 2:
    //    3 missed 30m sessions -> #1 fits Week 1 (15+30=45), #2 fits Week 2 (0+30=30), #3 exhausts weekly budget.
    const cap45TwoWeeks = computeGuiltFreeMissedSessionReflow({
      nowUtcMs: MONDAY_MORNING_UTC,
      horizonDays: 14,
      budget: standardBudget({
        weeklyMinutesCap: 45,
        dailyWindows: [
          { weekday: 1, start: '09:00', end: '12:00' },
          { weekday: 2, start: '09:00', end: '12:00' },
        ],
      }),
      missedSessions: [
        { studySessionId: 'm1', learningVoidId: 'void_la', subjectTitle: 'Linear Algebra', originalStartAt: Date.UTC(2026, 11, 11, 9, 0, 0), durationMinutes: 30 },
        { studySessionId: 'm2', learningVoidId: 'void_la', subjectTitle: 'Linear Algebra', originalStartAt: Date.UTC(2026, 11, 12, 9, 0, 0), durationMinutes: 30 },
        { studySessionId: 'm3', learningVoidId: 'void_la', subjectTitle: 'Linear Algebra', originalStartAt: Date.UTC(2026, 11, 13, 9, 0, 0), durationMinutes: 30 },
      ],
      occupiedSessions: [
        {
          studySessionId: 'existing_w1_15m',
          learningVoidId: 'void_sql',
          status: 'planned',
          startAt: Date.UTC(2026, 11, 14, 9, 0, 0),
          endAt: Date.UTC(2026, 11, 14, 9, 15, 0),
        },
      ],
    })
    expect(cap45TwoWeeks.totalReflowed).toBe(2)
    expect(cap45TwoWeeks.reflowedSessions[0]).toMatchObject({ studySessionId: 'm1', localDate: '2026-12-14' })
    expect(cap45TwoWeeks.reflowedSessions[1]).toMatchObject({ studySessionId: 'm2', localDate: '2026-12-21' })
    expect(cap45TwoWeeks.unplacedSessions).toEqual([
      { studySessionId: 'm3', learningVoidId: 'void_la', reason: 'weekly_budget_exhausted' },
    ])

    // 3. Cross-week occupied session (Sunday 23:30–Monday 00:30 UTC) allocates 30m into Monday's week:
    //    under a 60m weekly cap, a 60m Monday reflow exceeds budget (30+60=90>60) and stays unplaced.
    const crossWeek = computeGuiltFreeMissedSessionReflow({
      nowUtcMs: MONDAY_MORNING_UTC,
      horizonDays: 7,
      budget: standardBudget({
        weeklyMinutesCap: 60,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
      }),
      missedSessions: [
        { studySessionId: 'm_60', learningVoidId: 'void_la', subjectTitle: 'Linear Algebra', originalStartAt: Date.UTC(2026, 11, 13, 10, 0, 0), durationMinutes: 60 },
      ],
      occupiedSessions: [
        {
          studySessionId: 'sunday_crossing_monday',
          learningVoidId: 'void_sql',
          status: 'completed',
          startAt: Date.UTC(2026, 11, 13, 23, 30, 0), // Sunday 23:30 UTC
          endAt: Date.UTC(2026, 11, 14, 0, 30, 0), // Monday 00:30 UTC (+30m into Monday's week)
        },
      ],
    })
    expect(crossWeek.totalReflowed).toBe(0)
    expect(crossWeek.unplacedSessions).toEqual([
      { studySessionId: 'm_60', learningVoidId: 'void_la', reason: 'weekly_budget_exhausted' },
    ])
  })

  test('enforces per-week committed caps in computeCrossSubjectTimetable across 14-day horizons, mid-week 1-day previews, and cross-week intervals', () => {
    // 1. Direct cross-week helper check: Sunday 23:30–Monday 00:30 UTC splits 30m/30m across adjacent ISO weeks.
    const split = accumulateIntervalMinutesByWeek([
      {
        startAt: Date.UTC(2026, 11, 13, 23, 30, 0),
        endAt: Date.UTC(2026, 11, 14, 0, 30, 0),
      },
    ], 'UTC')
    expect(split.get('2026-12-07')).toBe(30)
    expect(split.get('2026-12-14')).toBe(30)

    // 2. 14-day preview under 60m weekly cap: schedules <= 60m in Week 1 and <= 60m in Week 2 (NEVER 120m in Week 1).
    const twoWeek = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      startLocalDate: '2026-12-14',
      horizonDays: 14,
      budget: standardBudget({
        weeklyMinutesCap: 60,
        dailyWindows: [
          { weekday: 1, start: '09:00', end: '12:00' },
          { weekday: 2, start: '09:00', end: '12:00' },
          { weekday: 3, start: '09:00', end: '12:00' },
        ],
      }),
      subjects: [
        { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 120 },
      ],
      existingSessions: [],
    })
    assertStrictlyNonOverlapping(twoWeek.blocks)
    const week1Minutes = twoWeek.blocks
      .filter(b => b.localDate >= '2026-12-14' && b.localDate <= '2026-12-20')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    const week2Minutes = twoWeek.blocks
      .filter(b => b.localDate >= '2026-12-21' && b.localDate <= '2026-12-27')
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    expect(week1Minutes).toBeLessThanOrEqual(60)
    expect(week2Minutes).toBeLessThanOrEqual(60)
    expect(week1Minutes).toBe(60)
    expect(week2Minutes).toBe(60)

    // 3. 1-day Tuesday preview after 60m already completed on Monday proposes 0 additional minutes.
    const tuesdayAfterMondayCap = computeCrossSubjectTimetable({
      nowUtcMs: Date.UTC(2026, 11, 15, 8, 0, 0), // Tuesday 08:00 UTC
      startLocalDate: '2026-12-15',
      horizonDays: 1,
      budget: standardBudget({
        weeklyMinutesCap: 60,
        dailyWindows: [
          { weekday: 1, start: '09:00', end: '12:00' },
          { weekday: 2, start: '09:00', end: '12:00' },
        ],
      }),
      subjects: [
        { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 60 },
      ],
      existingSessions: [
        {
          studySessionId: 'monday_done_60',
          learningVoidId: 'void_la',
          subjectTitle: 'Linear Algebra',
          status: 'completed',
          startAt: Date.UTC(2026, 11, 14, 9, 0, 0),
          endAt: Date.UTC(2026, 11, 14, 10, 0, 0),
        },
      ],
    })
    expect(tuesdayAfterMondayCap.blocks.filter(b => !b.existingSessionId)).toHaveLength(0)
    expect(tuesdayAfterMondayCap.remainingCapacityMinutes).toBe(0)

    // 4. Cross-week completed session (Sunday 23:30–Monday 00:30 UTC) consumes 30m of Monday's week,
    //    leaving only 30m of a 60m weekly cap for new Monday–Sunday blocks.
    const crossWeekTimetable = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      startLocalDate: '2026-12-14',
      horizonDays: 7,
      budget: standardBudget({
        weeklyMinutesCap: 60,
        dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
      }),
      subjects: [
        { learningVoidId: 'void_la', title: 'Linear Algebra', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 60 },
      ],
      existingSessions: [
        {
          studySessionId: 'sunday_crossing_monday',
          learningVoidId: 'void_sql',
          status: 'completed',
          startAt: Date.UTC(2026, 11, 13, 23, 30, 0),
          endAt: Date.UTC(2026, 11, 14, 0, 30, 0),
        },
      ],
    })
    const newCrossWeekMinutes = crossWeekTimetable.blocks
      .filter(b => !b.existingSessionId)
      .reduce((sum, b) => sum + b.durationMinutes, 0)
    expect(newCrossWeekMinutes).toBe(30)
    expect(crossWeekTimetable.remainingCapacityMinutes).toBe(0)
  })

  test('PR #909 Fix 2: preserves completed session status in timetable projection and capacity accounting while excluding completed blocks from computeDailyEnergyPlan', () => {
    const budget = standardBudget({
      weeklyMinutesCap: 120,
      dailyWindows: [{ weekday: 1, start: '09:00', end: '12:00' }],
    })
    const completedStart = Date.UTC(2026, 11, 14, 9, 0, 0)
    const completedEnd = Date.UTC(2026, 11, 14, 9, 30, 0)
    const openStart = Date.UTC(2026, 11, 14, 10, 0, 0)
    const openEnd = Date.UTC(2026, 11, 14, 10, 25, 0)

    const tt = computeCrossSubjectTimetable({
      nowUtcMs: MONDAY_MORNING_UTC,
      startLocalDate: '2026-12-14',
      horizonDays: 1,
      budget,
      subjects: [
        { learningVoidId: 'void_a', title: 'Probability', lifecycle: 'active', priority: 'high', targetWeeklyMinutes: 30 },
        { learningVoidId: 'void_b', title: 'Distributed Systems', lifecycle: 'active', priority: 'medium', targetWeeklyMinutes: 25 },
      ],
      existingSessions: [
        {
          studySessionId: 'sess_done_a',
          learningVoidId: 'void_a',
          subjectTitle: 'Probability',
          status: 'completed',
          startAt: completedStart,
          endAt: completedEnd,
          placementKind: 'retained_review',
          isRetentionCritical: true,
        },
        {
          studySessionId: 'sess_open_b',
          learningVoidId: 'void_b',
          subjectTitle: 'Distributed Systems',
          status: 'ready',
          startAt: openStart,
          endAt: openEnd,
          placementKind: 'learning',
        },
      ],
    })

    // Completed session stays in timetable blocks with completion metadata and counts toward capacity.
    const completedBlock = tt.blocks.find(b => b.existingSessionId === 'sess_done_a')
    const openBlock = tt.blocks.find(b => b.existingSessionId === 'sess_open_b')
    expect(completedBlock).toMatchObject({
      existingSessionId: 'sess_done_a',
      existingSessionStatus: 'completed',
      isCompleted: true,
      durationMinutes: 30,
    })
    expect(openBlock).toMatchObject({
      existingSessionId: 'sess_open_b',
      existingSessionStatus: 'ready',
      durationMinutes: 25,
    })
    expect(openBlock?.isCompleted).toBeUndefined()
    expect(isCompletedTimetableBlock(completedBlock!)).toBe(true)
    expect(isCompletedTimetableBlock(openBlock!)).toBe(false)
    expect(isCompletedTimetableBlock({ existingSessionStatus: 'completed' })).toBe(true)
    expect(isCompletedTimetableBlock({ isCompleted: true })).toBe(true)
    expect(tt.allocatedMinutes).toBe(55)
    expect(tt.remainingCapacityMinutes).toBe(65)
    assertStrictlyNonOverlapping(tt.blocks)

    // Energy plan excludes the completed high-priority retention block and chooses the open session!
    for (const mode of ['minimum_15', 'standard_25', 'full_45'] as const) {
      const plan = computeDailyEnergyPlan({
        mode,
        localDate: '2026-12-14',
        todayBlocks: tt.blocks,
      })
      expect(plan.selectedItems.map(i => i.existingSessionId)).toEqual(['sess_open_b'])
      expect(plan.deferredItems.map(i => i.id)).not.toContain('existing:sess_done_a')
      expect(plan.selectedItems.map(i => i.id)).not.toContain('existing:sess_done_a')
    }

    // When all today blocks are completed, energy plan returns 0 actionable items and 0 deferred items.
    const allCompletedPlan = computeDailyEnergyPlan({
      mode: 'standard_25',
      localDate: '2026-12-14',
      todayBlocks: [completedBlock!],
    })
    expect(allCompletedPlan.selectedItems).toEqual([])
    expect(allCompletedPlan.deferredItems).toEqual([])
    expect(allCompletedPlan.plannedMinutes).toBe(0)
    expect(allCompletedPlan.guiltFreeMessage).toMatch(/complete/i)
  })
})
