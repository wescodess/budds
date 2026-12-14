import { describe, expect, test } from 'vitest'
import {
  computeCrossSubjectTimetable,
  computeDailyEnergyPlan,
  computeGuiltFreeMissedSessionReflow,
  evaluateSubjectFeasibility,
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
})
