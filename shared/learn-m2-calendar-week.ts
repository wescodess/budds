import { z } from 'zod'

export const LEARN_M2_CALENDAR_WEEK_VERSION = 'learn-m2.calendar-week-plan.v1' as const

const batchWeekSessionSchema = z.strictObject({
  id: z.string().min(1).max(128),
  learningVoidId: z.string().min(1).max(128).optional(),
  subjectTitle: z.string().min(1).max(200).optional(),
  scheduledStartAt: z.number().finite().int().min(0),
  scheduledEndAt: z.number().finite().int().min(1),
}).superRefine((value, ctx) => {
  if (value.scheduledEndAt <= value.scheduledStartAt) {
    ctx.addIssue({
      code: 'custom',
      path: ['scheduledEndAt'],
      message: 'Session scheduledEndAt must be strictly greater than scheduledStartAt',
    })
  }
})

const freeBusyIntervalSchema = z.strictObject({
  startAt: z.number().finite().int().min(0),
  endAt: z.number().finite().int().min(0),
  source: z.string().min(1).max(120).optional(),
}).superRefine((value, ctx) => {
  if (value.endAt < value.startAt) {
    ctx.addIssue({
      code: 'custom',
      path: ['endAt'],
      message: 'Busy interval endAt must be >= startAt',
    })
  }
})

export const batchWeekBookingPlanInputSchema = z.strictObject({
  sessions: z.array(batchWeekSessionSchema).max(500),
  busyIntervals: z.array(freeBusyIntervalSchema).max(2_000),
  weekStartAt: z.number().finite().int().min(0),
  weekEndAt: z.number().finite().int().min(1),
}).superRefine((value, ctx) => {
  if (value.weekEndAt <= value.weekStartAt) {
    ctx.addIssue({
      code: 'custom',
      path: ['weekEndAt'],
      message: 'weekEndAt must be strictly greater than weekStartAt',
    })
  }
})

export type BatchWeekSessionInput = z.input<typeof batchWeekSessionSchema>
export type BatchWeekSession = z.output<typeof batchWeekSessionSchema>
export type FreeBusyIntervalInput = z.input<typeof freeBusyIntervalSchema>
export type FreeBusyInterval = z.output<typeof freeBusyIntervalSchema>
export type BatchWeekBookingPlanInput = z.input<typeof batchWeekBookingPlanInputSchema>

export type TimeSlot = Readonly<{
  startAt: number
  endAt: number
}>

export type BatchWeekConflictKind = 'external_busy' | 'session_overlap' | 'both'

export type BatchWeekConflict = Readonly<{
  session: BatchWeekSession
  conflictKind: BatchWeekConflictKind
  collidingBusyIntervals: readonly FreeBusyInterval[]
  collidingSessionIds: readonly string[]
  suggestedNextOpenSlot: TimeSlot | null
}>

export type BatchWeekBookingPlan = Readonly<{
  version: typeof LEARN_M2_CALENDAR_WEEK_VERSION
  weekStartAt: number
  weekEndAt: number
  bookable: readonly BatchWeekSession[]
  conflicts: readonly BatchWeekConflict[]
  outsideWindowSessionIds: readonly string[]
  icsFallbackAvailable: true
}>

/**
 * Half-open interval overlap predicate: `[aStart, aEnd)` overlaps `[bStart, bEnd)`
 * iff `aStart < bEnd && bStart < aEnd`. Adjacent intervals where `aEnd === bStart`
 * or `bEnd === aStart` do NOT overlap.
 */
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  if (aEnd <= aStart || bEnd <= bStart) return false
  return aStart < bEnd && bStart < aEnd
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function mergeOccupiedIntervals(intervals: readonly TimeSlot[]): TimeSlot[] {
  const nonEmpty = intervals
    .filter(interval => interval.endAt > interval.startAt)
    .sort((left, right) => left.startAt - right.startAt || left.endAt - right.endAt)

  const merged: Array<{ startAt: number, endAt: number }> = []
  for (const current of nonEmpty) {
    const prev = merged.at(-1)
    if (!prev || current.startAt > prev.endAt) {
      merged.push({ startAt: current.startAt, endAt: current.endAt })
    } else if (current.endAt > prev.endAt) {
      prev.endAt = current.endAt
    }
  }
  return merged
}

function findOpenSlotInRange(
  searchStart: number,
  searchEnd: number,
  durationMs: number,
  mergedOccupied: readonly TimeSlot[],
): TimeSlot | null {
  if (durationMs <= 0 || searchStart + durationMs > searchEnd) return null
  let candidateStart = searchStart

  for (const occ of mergedOccupied) {
    if (occ.endAt <= candidateStart) continue
    if (occ.startAt >= candidateStart + durationMs) {
      return { startAt: candidateStart, endAt: candidateStart + durationMs }
    }
    candidateStart = Math.max(candidateStart, occ.endAt)
    if (candidateStart + durationMs > searchEnd) {
      return null
    }
  }

  return candidateStart + durationMs <= searchEnd
    ? { startAt: candidateStart, endAt: candidateStart + durationMs }
    : null
}

function findNextOpenSlot(
  session: BatchWeekSession,
  weekStartAt: number,
  weekEndAt: number,
  occupied: readonly TimeSlot[],
): TimeSlot | null {
  const durationMs = session.scheduledEndAt - session.scheduledStartAt
  const merged = mergeOccupiedIntervals(occupied)

  // Prefer the earliest open slot at or after the conflicting session's original start.
  const forwardStart = Math.max(weekStartAt, session.scheduledStartAt)
  const forwardSlot = findOpenSlotInRange(forwardStart, weekEndAt, durationMs, merged)
  if (forwardSlot) return forwardSlot

  // Fallback to the earliest open slot earlier in the same week if the remainder is full.
  if (forwardStart > weekStartAt) {
    return findOpenSlotInRange(weekStartAt, Math.min(weekEndAt, forwardStart + durationMs - 1), durationMs, merged)
  }
  return null
}

/**
 * Pure deterministic Batch Book Week FreeBusy conflict checker.
 * Partitions in-window upcoming sessions into `bookable` (zero overlap with external
 * FreeBusy intervals or other booked sessions) and `conflicts` (with exact colliding
 * intervals/sessions and a conflict-free `suggestedNextOpenSlot`), always preserving
 * `icsFallbackAvailable: true`.
 */
export function computeBatchWeekBookingPlan(
  input: BatchWeekBookingPlanInput,
): BatchWeekBookingPlan {
  const parsed = batchWeekBookingPlanInputSchema.parse(input)
  const { weekStartAt, weekEndAt } = parsed

  const normalizedBusy: FreeBusyInterval[] = parsed.busyIntervals
    .filter(interval => interval.endAt > interval.startAt)
    .sort((left, right) => left.startAt - right.startAt || left.endAt - right.endAt)

  const inWindow: BatchWeekSession[] = []
  const outsideWindowSessionIds: string[] = []

  const sortedSessions = [...parsed.sessions].sort((left, right) =>
    left.scheduledStartAt - right.scheduledStartAt
    || left.scheduledEndAt - right.scheduledEndAt
    || compareStrings(left.id, right.id),
  )

  for (const session of sortedSessions) {
    if (session.scheduledStartAt >= weekStartAt && session.scheduledEndAt <= weekEndAt) {
      inWindow.push(session)
    } else {
      outsideWindowSessionIds.push(session.id)
    }
  }

  const bookable: BatchWeekSession[] = []
  const rawConflicts: Array<{
    session: BatchWeekSession
    conflictKind: BatchWeekConflictKind
    collidingBusyIntervals: FreeBusyInterval[]
    collidingSessionIds: string[]
  }> = []

  for (const session of inWindow) {
    const collidingBusyIntervals = normalizedBusy.filter(busy =>
      intervalsOverlap(session.scheduledStartAt, session.scheduledEndAt, busy.startAt, busy.endAt),
    )
    const collidingSessionIds = bookable
      .filter(existing =>
        intervalsOverlap(
          session.scheduledStartAt,
          session.scheduledEndAt,
          existing.scheduledStartAt,
          existing.scheduledEndAt,
        ),
      )
      .map(existing => existing.id)

    if (collidingBusyIntervals.length === 0 && collidingSessionIds.length === 0) {
      bookable.push(session)
    } else {
      const conflictKind: BatchWeekConflictKind = collidingBusyIntervals.length > 0 && collidingSessionIds.length > 0
        ? 'both'
        : collidingBusyIntervals.length > 0
          ? 'external_busy'
          : 'session_overlap'
      rawConflicts.push({
        session,
        conflictKind,
        collidingBusyIntervals,
        collidingSessionIds,
      })
    }
  }

  // Pass 2: assign deterministic, mutually non-overlapping open slots against all
  // external busy intervals, all bookable sessions, and earlier suggested slots.
  const occupied: TimeSlot[] = [
    ...normalizedBusy.map(busy => ({ startAt: busy.startAt, endAt: busy.endAt })),
    ...bookable.map(session => ({ startAt: session.scheduledStartAt, endAt: session.scheduledEndAt })),
  ]

  const conflicts: BatchWeekConflict[] = rawConflicts.map((entry) => {
    const suggestedNextOpenSlot = findNextOpenSlot(entry.session, weekStartAt, weekEndAt, occupied)
    if (suggestedNextOpenSlot) {
      occupied.push(suggestedNextOpenSlot)
    }
    return {
      session: entry.session,
      conflictKind: entry.conflictKind,
      collidingBusyIntervals: entry.collidingBusyIntervals,
      collidingSessionIds: entry.collidingSessionIds,
      suggestedNextOpenSlot,
    }
  })

  return {
    version: LEARN_M2_CALENDAR_WEEK_VERSION,
    weekStartAt,
    weekEndAt,
    bookable,
    conflicts,
    outsideWindowSessionIds,
    icsFallbackAvailable: true,
  }
}
