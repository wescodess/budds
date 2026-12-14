import { describe, expect, test } from 'vitest'
import {
  computeBatchWeekBookingPlan,
  intervalsOverlap,
  LEARN_M2_CALENDAR_WEEK_VERSION,
} from './learn-m2-calendar-week'

const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000
const WEEK_START = Date.UTC(2026, 11, 14, 0, 0, 0) // Mon 2026-12-14 00:00 UTC
const WEEK_END = WEEK_START + 7 * 24 * HOUR

describe('shared/learn-m2-calendar-week', () => {
  test('respects strict boundary equality (===): back-to-back intervals do NOT conflict', () => {
    const t9 = WEEK_START + 9 * HOUR
    const t10 = WEEK_START + 10 * HOUR
    const t11 = WEEK_START + 11 * HOUR
    const t1130 = t11 + 30 * MIN

    expect(intervalsOverlap(t9, t10, t10, t11)).toBe(false)
    expect(intervalsOverlap(t10, t11, t11, t1130)).toBe(false)
    expect(intervalsOverlap(t10, t11, t10 + 1, t11)).toBe(true)
    expect(intervalsOverlap(t10, t10, t10, t11)).toBe(false)

    const plan = computeBatchWeekBookingPlan({
      weekStartAt: WEEK_START,
      weekEndAt: WEEK_END,
      busyIntervals: [{ startAt: t10, endAt: t11, source: 'google_primary' }],
      sessions: [
        {
          id: 'before_exact',
          subjectTitle: 'SQL',
          scheduledStartAt: t9 + 30 * MIN,
          scheduledEndAt: t10, // ends exactly when busy starts
        },
        {
          id: 'after_exact',
          subjectTitle: 'Python',
          scheduledStartAt: t11, // starts exactly when busy ends
          scheduledEndAt: t1130,
        },
      ],
    })

    expect(plan.version).toBe(LEARN_M2_CALENDAR_WEEK_VERSION)
    expect(plan.icsFallbackAvailable).toBe(true)
    expect(plan.bookable.map(s => s.id)).toEqual(['before_exact', 'after_exact'])
    expect(plan.conflicts).toEqual([])
  })

  test('detects external FreeBusy collisions and suggests next conflict-free open slot', () => {
    const t10 = WEEK_START + 10 * HOUR
    const t11 = WEEK_START + 11 * HOUR
    const t1130 = t11 + 30 * MIN
    const t12 = WEEK_START + 12 * HOUR

    const plan = computeBatchWeekBookingPlan({
      weekStartAt: WEEK_START,
      weekEndAt: WEEK_END,
      busyIntervals: [
        { startAt: t10, endAt: t11, source: 'team_standup' },
        { startAt: t11, endAt: t1130, source: 'design_sync' },
      ],
      sessions: [
        {
          id: 'sess_blocked',
          learningVoidId: 'void_stats',
          subjectTitle: 'Statistics',
          scheduledStartAt: t10 + 15 * MIN,
          scheduledEndAt: t10 + 45 * MIN, // 30-min session colliding with [10:00, 11:00)
        },
        {
          id: 'sess_clean',
          learningVoidId: 'void_sql',
          subjectTitle: 'SQL',
          scheduledStartAt: t1130, // already booked at 11:30-12:00!
          scheduledEndAt: t12,
        },
      ],
    })

    expect(plan.bookable.map(s => s.id)).toEqual(['sess_clean'])
    expect(plan.conflicts).toHaveLength(1)
    expect(plan.conflicts[0]).toMatchObject({
      conflictKind: 'external_busy',
      collidingBusyIntervals: [{ startAt: t10, endAt: t11, source: 'team_standup' }],
      collidingSessionIds: [],
      // Skips [10:00, 11:00), [11:00, 11:30), AND booked sess_clean [11:30, 12:00) -> 12:00-12:30!
      suggestedNextOpenSlot: { startAt: t12, endAt: t12 + 30 * MIN },
    })
    expect(plan.icsFallbackAvailable).toBe(true)
  })

  test('detects multi-subject overlapping sessions and assigns mutually non-overlapping open slots', () => {
    const t14 = WEEK_START + 14 * HOUR
    const t1430 = t14 + 30 * MIN
    const t15 = WEEK_START + 15 * HOUR

    const plan = computeBatchWeekBookingPlan({
      weekStartAt: WEEK_START,
      weekEndAt: WEEK_END,
      busyIntervals: [{ startAt: t14 + 45 * MIN, endAt: t15 + 15 * MIN }],
      sessions: [
        {
          id: 'subj_a_sess',
          learningVoidId: 'void_a',
          subjectTitle: 'Linear Algebra',
          scheduledStartAt: t14,
          scheduledEndAt: t1430,
        },
        {
          id: 'subj_b_sess',
          learningVoidId: 'void_b',
          subjectTitle: 'Macroeconomics',
          scheduledStartAt: t14 + 15 * MIN,
          scheduledEndAt: t14 + 45 * MIN, // overlaps subj_a_sess only (ends at 14:45 === busy start)
        },
        {
          id: 'subj_c_sess',
          learningVoidId: 'void_c',
          subjectTitle: 'Probability',
          scheduledStartAt: t14 + 20 * MIN,
          scheduledEndAt: t15, // overlaps BOTH subj_a_sess AND external busy [14:45, 15:15)
        },
      ],
    })

    expect(plan.bookable.map(s => s.id)).toEqual(['subj_a_sess'])
    expect(plan.conflicts).toHaveLength(2)

    const conflictB = plan.conflicts[0]!
    expect(conflictB.session.id).toBe('subj_b_sess')
    expect(conflictB.conflictKind).toBe('session_overlap')
    expect(conflictB.collidingSessionIds).toEqual(['subj_a_sess'])
    expect(conflictB.collidingBusyIntervals).toEqual([])
    // Next open 30-min slot after 14:15: 14:30-14:45 is only 15m before busy [14:45,15:15), so 15:15-15:45
    expect(conflictB.suggestedNextOpenSlot).toEqual({
      startAt: t15 + 15 * MIN,
      endAt: t15 + 45 * MIN,
    })

    const conflictC = plan.conflicts[1]!
    expect(conflictC.session.id).toBe('subj_c_sess')
    expect(conflictC.conflictKind).toBe('both')
    expect(conflictC.collidingSessionIds).toEqual(['subj_a_sess'])
    expect(conflictC.collidingBusyIntervals).toHaveLength(1)
    // Must NOT collide with conflictB's suggested slot [15:15, 15:45) -> starts at 15:45 for 40 min
    expect(conflictC.suggestedNextOpenSlot).toEqual({
      startAt: t15 + 45 * MIN,
      endAt: t15 + 85 * MIN,
    })
  })

  test('reports outside-window sessions and returns null suggested slot when week is completely busy', () => {
    const plan = computeBatchWeekBookingPlan({
      weekStartAt: WEEK_START,
      weekEndAt: WEEK_START + 2 * HOUR,
      busyIntervals: [{ startAt: WEEK_START, endAt: WEEK_START + 2 * HOUR }],
      sessions: [
        {
          id: 'in_week_blocked',
          scheduledStartAt: WEEK_START,
          scheduledEndAt: WEEK_START + 30 * MIN,
        },
        {
          id: 'next_week_session',
          scheduledStartAt: WEEK_START + 3 * HOUR,
          scheduledEndAt: WEEK_START + 3 * HOUR + 30 * MIN,
        },
      ],
    })

    expect(plan.bookable).toEqual([])
    expect(plan.outsideWindowSessionIds).toEqual(['next_week_session'])
    expect(plan.conflicts).toHaveLength(1)
    expect(plan.conflicts[0]!.suggestedNextOpenSlot).toBeNull()
    expect(plan.icsFallbackAvailable).toBe(true)
  })
})
