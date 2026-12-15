import { CalendarDate, CalendarDateTime, toZoned } from '@internationalized/date'
import { v, type Infer } from 'convex/values'

export const LEARN_M2_TIMETABLE_VERSION = 'learn-v2.m2-timetable.v1' as const
export const M2_MIN_BLOCK_MINUTES = 15 as const
export const M2_MAX_BLOCK_MINUTES = 60 as const
export const M2_DEFAULT_BLOCK_MINUTES = 30 as const
export const M2_MIN_WEEKLY_MINUTES_CAP = 15 as const
export const M2_MAX_WEEKLY_MINUTES_CAP = 2400 as const
export const M2_MAX_DAILY_WINDOWS = 28 as const
export const M2_DEFAULT_MIN_REST_MINUTES = 10 as const
export const M2_MAX_MIN_REST_MINUTES = 60 as const
export const M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES = 15 as const
export const M2_DEFAULT_ACTIVE_WEEKLY_MINUTES = 60 as const
export const M2_MAX_HORIZON_DAYS = 28 as const
const MINUTE_MS = 60_000

export const m2SessionPhaseValidator = v.union(
  v.literal('orient'),
  v.literal('guided_practice'),
  v.literal('independent_check'),
  v.literal('paused_partial'),
)
export type M2SessionPhase = Infer<typeof m2SessionPhaseValidator>

export const m2ResumePhaseValidator = v.union(
  v.literal('orient'),
  v.literal('guided_practice'),
  v.literal('independent_check'),
)
export type M2ResumePhase = Infer<typeof m2ResumePhaseValidator>

export const m2HintTierValidator = v.union(
  v.literal(0),
  v.literal(1),
  v.literal(2),
  v.literal(3),
  v.literal(4),
)
export type M2HintTier = Infer<typeof m2HintTierValidator>

export const m2TimerStateValidator = v.union(
  v.literal('running'),
  v.literal('paused'),
)
export type M2TimerState = Infer<typeof m2TimerStateValidator>

export const m2SubjectLifecycleValidator = v.union(
  v.literal('active'),
  v.literal('maintenance'),
  v.literal('paused'),
  v.literal('archived'),
)
export type M2SubjectLifecycle = Infer<typeof m2SubjectLifecycleValidator>

export const m2SubjectPriorityValidator = v.union(
  v.literal('high'),
  v.literal('medium'),
  v.literal('low'),
)
export type M2SubjectPriority = Infer<typeof m2SubjectPriorityValidator>

export const m2DailyEnergyModeValidator = v.union(
  v.literal('full_45'),
  v.literal('standard_25'),
  v.literal('minimum_15'),
)
export type M2DailyEnergyMode = Infer<typeof m2DailyEnergyModeValidator>

export const m2MisconceptionStatusValidator = v.union(
  v.literal('active'),
  v.literal('improving'),
  v.literal('resolved'),
)
export type M2MisconceptionStatus = Infer<typeof m2MisconceptionStatusValidator>

export const m2DailyWindowValidator = v.object({
  weekday: v.number(),
  start: v.string(),
  end: v.string(),
})
export type M2DailyWindow = Infer<typeof m2DailyWindowValidator>

export const M2_ENERGY_MODE_MINUTES: Readonly<Record<M2DailyEnergyMode, number>> = Object.freeze({
  full_45: 45,
  standard_25: 25,
  minimum_15: 15,
})

export const M2_PRIORITY_WEIGHT: Readonly<Record<M2SubjectPriority, number>> = Object.freeze({
  high: 3,
  medium: 2,
  low: 1,
})

const PRIORITY_RANK: Readonly<Record<M2SubjectPriority, number>> = Object.freeze({
  high: 0,
  medium: 1,
  low: 2,
})

export type M2ScheduleAdjustment = 'dst_gap_forward' | 'dst_repeat_earlier_offset'

export interface M2WeeklyAvailabilityBudget {
  timezone: string
  weeklyMinutesCap: number
  dailyWindows: M2DailyWindow[]
  minRestMinutes: number
}

export interface M2ValidatedBudgetSummary {
  timezone: string
  weeklyMinutesCap: number
  totalWindowMinutesPerWeek: number
  effectiveWeeklyBudgetMinutes: number
  minRestMinutes: number
  dailyWindows: M2DailyWindow[]
}

export interface M2PortfolioSubjectInput {
  learningVoidId: string
  title: string
  lifecycle: M2SubjectLifecycle
  priority: M2SubjectPriority
  targetWeeklyMinutes?: number
  dueReviewCount?: number
  nextObjectiveId?: string
  nextObjectiveTitle?: string
}

export interface M2ExistingSessionInterval {
  studySessionId: string
  learningVoidId: string
  subjectTitle?: string
  status: 'planned' | 'ready' | 'in_progress' | 'completed' | 'missed' | 'cancelled' | 'blocked' | 'generation_failed' | 'needs_reschedule'
  startAt: number
  endAt: number
  placementKind?: 'learning' | 'review' | 'retained_review'
  primaryObjectiveId?: string
  isRetentionCritical?: boolean
}

export interface M2TimetableBlock {
  blockId: string
  learningVoidId: string
  subjectTitle: string
  priority: M2SubjectPriority
  kind: 'retention_review' | 'learning' | 'maintenance_recall'
  isRetentionCritical: boolean
  startAt: number
  endAt: number
  durationMinutes: number
  localDate: string
  offsetMinutes: number
  adjustment?: M2ScheduleAdjustment
  existingSessionId?: string
  existingSessionStatus?: M2ExistingSessionInterval['status']
  isCompleted?: boolean
}

export function isCompletedTimetableBlock(
  block: Pick<M2TimetableBlock, 'existingSessionStatus' | 'isCompleted'>,
): boolean {
  return block.isCompleted === true || block.existingSessionStatus === 'completed'
}

export interface M2SubjectAllocationSummary {
  learningVoidId: string
  title: string
  lifecycle: M2SubjectLifecycle
  priority: M2SubjectPriority
  requestedMinutes: number
  existingScheduledMinutes: number
  allocatedNewMinutes: number
  totalAllocatedMinutes: number
  unallocatedMinutes: number
}

export interface CrossSubjectTimetableResult {
  version: typeof LEARN_M2_TIMETABLE_VERSION
  timezone: string
  windowStartLocalDate: string
  windowEndLocalDate: string
  effectiveWeeklyBudgetMinutes: number
  allocatedMinutes: number
  unallocatedMinutes: number
  remainingCapacityMinutes: number
  hasOverlaps: boolean
  hasNewOverlaps: false
  hasPersistedConflicts: boolean
  persistedConflictCount: number
  persistedConflictSessionIds: string[]
  detectedExistingConflicts: number
  inventoryTruncated: boolean
  subjectAllocations: M2SubjectAllocationSummary[]
  blocks: M2TimetableBlock[]
}

export interface ComputeCrossSubjectTimetableInput {
  nowUtcMs: number
  startLocalDate?: string
  horizonDays?: number
  budget: M2WeeklyAvailabilityBudget
  subjects: M2PortfolioSubjectInput[]
  existingSessions: M2ExistingSessionInterval[]
  inventoryTruncated?: boolean
}

export interface M2ProposedRebalance {
  learningVoidId: string
  title: string
  priority: M2SubjectPriority
  currentWeeklyMinutes: number
  proposedWeeklyMinutes: number
  deltaMinutes: number
}

export interface M2SuggestedLifecycleChange {
  learningVoidId: string
  title: string
  currentLifecycle: M2SubjectLifecycle
  suggestedLifecycle: 'maintenance' | 'paused'
  minutesFreed: number
}

export interface SubjectFeasibilityResult {
  version: typeof LEARN_M2_TIMETABLE_VERSION
  status: 'fits_within_budget' | 'requires_rebalance' | 'over_capacity'
  effectiveWeeklyBudgetMinutes: number
  existingCommittedMinutes: number
  candidateRequestedMinutes: number
  totalRequestedMinutes: number
  remainingMinutesAfterCandidate: number
  deficitMinutes: number
  additionalWeeklyMinutesNeeded: number
  proposedRebalances: M2ProposedRebalance[]
  suggestedLifecycleChanges: M2SuggestedLifecycleChange[]
}

export interface EvaluateSubjectFeasibilityInput {
  budget: M2WeeklyAvailabilityBudget
  existingSubjects: M2PortfolioSubjectInput[]
  candidate: {
    learningVoidId?: string
    title: string
    lifecycle: M2SubjectLifecycle
    priority: M2SubjectPriority
    requestedWeeklyMinutes: number
  }
}

export interface M2EnergyPlanItem {
  id: string
  learningVoidId: string
  subjectTitle: string
  priority: M2SubjectPriority
  kind: 'retention_review' | 'learning' | 'maintenance_recall'
  isRetentionCritical: boolean
  startAt: number
  endAt: number
  plannedMinutes: number
  originalDurationMinutes: number
  compacted: boolean
  existingSessionId?: string
}

export interface M2DeferredEnergyItem {
  id: string
  learningVoidId: string
  subjectTitle: string
  priority: M2SubjectPriority
  kind: 'retention_review' | 'learning' | 'maintenance_recall'
  isRetentionCritical: boolean
  originalDurationMinutes: number
  deferredReason: 'energy_budget_trim'
}

export interface DailyEnergyPlanResult {
  version: typeof LEARN_M2_TIMETABLE_VERSION
  localDate: string
  mode: M2DailyEnergyMode
  targetMinutes: number
  plannedMinutes: number
  preservedRetentionCount: number
  selectedItems: M2EnergyPlanItem[]
  deferredItems: M2DeferredEnergyItem[]
  guiltFreeMessage: string
}

export interface M2ReflowMissedSessionInput {
  studySessionId: string
  learningVoidId: string
  subjectTitle: string
  originalStartAt: number
  durationMinutes: number
  placementKind?: 'learning' | 'review' | 'retained_review'
  isRetentionCritical?: boolean
}

export interface M2ReflowedSession {
  studySessionId: string
  learningVoidId: string
  subjectTitle: string
  previousStartAt: number
  newStartAt: number
  newEndAt: number
  localDate: string
  offsetMinutes: number
  durationMinutes: number
  adjustment?: M2ScheduleAdjustment
}

export interface M2UnplacedReflowSession {
  studySessionId: string
  learningVoidId: string
  reason: 'no_free_slot_in_horizon' | 'weekly_budget_exhausted' | 'inventory_truncated'
}

export interface MissedSessionReflowResult {
  version: typeof LEARN_M2_TIMETABLE_VERSION
  timezone: string
  reflowedSessions: M2ReflowedSession[]
  unplacedSessions: M2UnplacedReflowSession[]
  totalReflowed: number
  totalUnplaced: number
  hasOverlaps: false
  inventoryTruncated: boolean
}

export interface MissedSessionReflowInput {
  nowUtcMs: number
  horizonDays?: number
  budget: M2WeeklyAvailabilityBudget
  missedSessions: M2ReflowMissedSessionInput[]
  occupiedSessions: M2ExistingSessionInterval[]
  subjectPriorities?: ReadonlyMap<string, M2SubjectPriority>
  inventoryTruncated?: boolean
}

interface LocalResolution {
  instantMs: number
  offsetMinutes: number
  adjustment?: M2ScheduleAdjustment
}

interface FreeInterval {
  localDate: string
  startMs: number
  endMs: number
  adjustment?: M2ScheduleAdjustment
}

export function assertValidIanaTimezone(timezone: string): string {
  const trimmed = timezone.trim()
  if (!trimmed || trimmed.length > 100) {
    throw new Error('Timezone must be a valid IANA timezone')
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: trimmed }).format(0)
  }
  catch {
    throw new Error('Timezone must be a valid IANA timezone')
  }
  return trimmed
}

export function parseLocalDate(value: string, label = 'Local date'): CalendarDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  if (!match) throw new Error(`${label} must use YYYY-MM-DD`)
  const date = new CalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
  if (date.toString() !== value) throw new Error(`${label} is invalid`)
  return date
}

export function parseTimeOfDay(value: string, label = 'Time'): { hour: number, minute: number, totalMinutes: number } {
  const match = /^(\d{2}):(\d{2})$/u.exec(value)
  if (!match) throw new Error(`${label} must use HH:mm`)
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) throw new Error(`${label} is invalid`)
  return { hour, minute, totalMinutes: hour * 60 + minute }
}

export function isoWeekday(date: CalendarDate): number {
  const sundayBased = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
  return ((sundayBased + 6) % 7) + 1
}

export function weekStartLocalDate(localDate: string): string {
  const date = parseLocalDate(localDate)
  const dayOffset = isoWeekday(date) - 1
  return dayOffset === 0 ? localDate : date.subtract({ days: dayOffset }).toString()
}

export function localDateAtInstant(instantMs: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instantMs)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(row => row.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function offsetMinutesAtInstant(instantMs: number, timezone: string): number {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, timeZoneName: 'longOffset' })
  const value = formatter.formatToParts(instantMs).find(part => part.type === 'timeZoneName')?.value ?? 'GMT'
  if (value === 'GMT') return 0
  const match = /^GMT([+-])(\d{2}):(\d{2})$/u.exec(value)
  if (!match) throw new Error('Timezone offset could not be resolved')
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
}

export function resolveLocalInstant(
  date: CalendarDate,
  time: { hour: number, minute: number },
  timezone: string,
): LocalResolution {
  let local = new CalendarDateTime(date.year, date.month, date.day, time.hour, time.minute)
  const matches = (zoned: ReturnType<typeof toZoned>) =>
    zoned.year === local.year
    && zoned.month === local.month
    && zoned.day === local.day
    && zoned.hour === local.hour
    && zoned.minute === local.minute
  const earlier = toZoned(local, timezone, 'earlier')
  const later = toZoned(local, timezone, 'later')
  if (matches(earlier) && matches(later) && earlier.toDate().getTime() !== later.toDate().getTime()) {
    return {
      instantMs: earlier.toDate().getTime(),
      offsetMinutes: earlier.offset / MINUTE_MS,
      adjustment: 'dst_repeat_earlier_offset',
    }
  }
  try {
    const exact = toZoned(local, timezone, 'reject')
    return { instantMs: exact.toDate().getTime(), offsetMinutes: exact.offset / MINUTE_MS }
  }
  catch {
    for (let minute = 1; minute <= 180; minute++) {
      local = local.add({ minutes: 1 })
      try {
        const shifted = toZoned(local, timezone, 'reject')
        return {
          instantMs: shifted.toDate().getTime(),
          offsetMinutes: shifted.offset / MINUTE_MS,
          adjustment: 'dst_gap_forward',
        }
      }
      catch {
        // Advance past the DST spring-forward gap.
      }
    }
    throw new Error('Availability time cannot be resolved in the selected timezone')
  }
}

export function validateWeeklyAvailabilityBudget(budget: M2WeeklyAvailabilityBudget): M2ValidatedBudgetSummary {
  const timezone = assertValidIanaTimezone(budget.timezone)
  if (
    !Number.isSafeInteger(budget.weeklyMinutesCap)
    || budget.weeklyMinutesCap < M2_MIN_WEEKLY_MINUTES_CAP
    || budget.weeklyMinutesCap > M2_MAX_WEEKLY_MINUTES_CAP
  ) {
    throw new Error(`Weekly minutes cap must be an integer between ${M2_MIN_WEEKLY_MINUTES_CAP} and ${M2_MAX_WEEKLY_MINUTES_CAP}`)
  }
  if (
    !Number.isSafeInteger(budget.minRestMinutes)
    || budget.minRestMinutes < 0
    || budget.minRestMinutes > M2_MAX_MIN_REST_MINUTES
  ) {
    throw new Error(`Minimum rest minutes must be an integer between 0 and ${M2_MAX_MIN_REST_MINUTES}`)
  }
  if (!Array.isArray(budget.dailyWindows) || budget.dailyWindows.length < 1 || budget.dailyWindows.length > M2_MAX_DAILY_WINDOWS) {
    throw new Error(`Daily availability windows must contain between 1 and ${M2_MAX_DAILY_WINDOWS} entries`)
  }
  const byDay = new Map<number, Array<{ startMinutes: number, endMinutes: number, window: M2DailyWindow }>>()
  let totalWindowMinutesPerWeek = 0
  for (const win of budget.dailyWindows) {
    if (!Number.isSafeInteger(win.weekday) || win.weekday < 1 || win.weekday > 7) {
      throw new Error('Availability weekday must be an ISO weekday integer from 1 to 7')
    }
    const start = parseTimeOfDay(win.start, 'Window start')
    const end = parseTimeOfDay(win.end, 'Window end')
    const duration = end.totalMinutes - start.totalMinutes
    if (duration < M2_MIN_BLOCK_MINUTES) {
      throw new Error(`Each availability window must span at least ${M2_MIN_BLOCK_MINUTES} minutes`)
    }
    const list = byDay.get(win.weekday) ?? []
    list.push({ startMinutes: start.totalMinutes, endMinutes: end.totalMinutes, window: { weekday: win.weekday, start: win.start, end: win.end } })
    byDay.set(win.weekday, list)
    totalWindowMinutesPerWeek += duration
  }
  const normalizedWindows: M2DailyWindow[] = []
  for (let weekday = 1; weekday <= 7; weekday++) {
    const entries = (byDay.get(weekday) ?? []).sort((a, b) => a.startMinutes - b.startMinutes || a.endMinutes - b.endMinutes)
    for (let i = 1; i < entries.length; i++) {
      if (entries[i]!.startMinutes < entries[i - 1]!.endMinutes) {
        throw new Error(`Availability windows on weekday ${weekday} must not overlap`)
      }
    }
    for (const entry of entries) normalizedWindows.push(entry.window)
  }
  return {
    timezone,
    weeklyMinutesCap: budget.weeklyMinutesCap,
    totalWindowMinutesPerWeek,
    effectiveWeeklyBudgetMinutes: Math.min(budget.weeklyMinutesCap, totalWindowMinutesPerWeek),
    minRestMinutes: budget.minRestMinutes,
    dailyWindows: normalizedWindows,
  }
}

function ceilToMinute(utcMs: number): number {
  return Math.ceil(utcMs / MINUTE_MS) * MINUTE_MS
}

function buildHorizonAvailabilityIntervals(
  startDate: CalendarDate,
  horizonDays: number,
  nowUtcMs: number,
  budget: M2ValidatedBudgetSummary,
): FreeInterval[] {
  const minStartMs = ceilToMinute(nowUtcMs)
  const intervals: FreeInterval[] = []
  for (let dayOffset = 0; dayOffset < horizonDays; dayOffset++) {
    const date = startDate.add({ days: dayOffset })
    const weekday = isoWeekday(date)
    const dayStr = date.toString()
    for (const win of budget.dailyWindows) {
      if (win.weekday !== weekday) continue
      const startRes = resolveLocalInstant(date, parseTimeOfDay(win.start), budget.timezone)
      const endRes = resolveLocalInstant(date, parseTimeOfDay(win.end), budget.timezone)
      if (endRes.instantMs <= startRes.instantMs) continue
      const clippedStart = Math.max(startRes.instantMs, minStartMs)
      if (endRes.instantMs - clippedStart < M2_MIN_BLOCK_MINUTES * MINUTE_MS) continue
      intervals.push({
        localDate: dayStr,
        startMs: clippedStart,
        endMs: endRes.instantMs,
        adjustment: startRes.adjustment ?? endRes.adjustment,
      })
    }
  }
  return intervals.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

function subtractOccupiedIntervals(
  free: FreeInterval[],
  occupied: Array<{ startAt: number, endAt: number }>,
  minRestMinutes: number,
): FreeInterval[] {
  const restMs = minRestMinutes * MINUTE_MS
  let current = [...free]
  const sortedOccupied = [...occupied]
    .filter(item => item.endAt > item.startAt)
    .sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt)

  for (const busy of sortedOccupied) {
    const blockedStart = busy.startAt - restMs
    const blockedEnd = busy.endAt + restMs
    const next: FreeInterval[] = []
    for (const slot of current) {
      if (blockedEnd <= slot.startMs || blockedStart >= slot.endMs) {
        next.push(slot)
        continue
      }
      if (blockedStart > slot.startMs && blockedStart - slot.startMs >= M2_MIN_BLOCK_MINUTES * MINUTE_MS) {
        next.push({ ...slot, endMs: blockedStart })
      }
      if (blockedEnd < slot.endMs && slot.endMs - blockedEnd >= M2_MIN_BLOCK_MINUTES * MINUTE_MS) {
        next.push({ ...slot, startMs: blockedEnd })
      }
    }
    current = next
  }
  return current.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

function defaultWeeklyMinutesForSubject(subject: Pick<M2PortfolioSubjectInput, 'lifecycle' | 'targetWeeklyMinutes'>): number {
  if (subject.lifecycle === 'paused' || subject.lifecycle === 'archived') return 0
  if (subject.targetWeeklyMinutes !== undefined) return subject.targetWeeklyMinutes
  return subject.lifecycle === 'maintenance' ? M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES : M2_DEFAULT_ACTIVE_WEEKLY_MINUTES
}

function splitSubjectMinutesIntoBlocks(totalMinutes: number, preferredBlockMinutes: number = M2_DEFAULT_BLOCK_MINUTES): number[] {
  if (totalMinutes < M2_MIN_BLOCK_MINUTES) return []
  const chunks: number[] = []
  let remaining = totalMinutes
  while (remaining >= M2_MIN_BLOCK_MINUTES) {
    if (remaining <= M2_MAX_BLOCK_MINUTES && remaining <= preferredBlockMinutes + 10) {
      chunks.push(remaining)
      break
    }
    const candidate = Math.min(preferredBlockMinutes, remaining)
    const after = remaining - candidate
    if (after > 0 && after < M2_MIN_BLOCK_MINUTES) {
      // Split evenly into two valid >= 15m blocks rather than leaving an unusable stub.
      const first = Math.ceil(remaining / 2)
      const second = remaining - first
      chunks.push(first, second)
      break
    }
    chunks.push(candidate)
    remaining -= candidate
  }
  return chunks
}

function assertZeroIntervalOverlaps(blocks: readonly Pick<M2TimetableBlock, 'startAt' | 'endAt'>[]): void {
  const ordered = [...blocks].sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt)
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i]!.startAt < ordered[i - 1]!.endAt) {
      throw new Error('Cross-subject timetable invariant violated: overlapping intervals detected')
    }
  }
}

export function accumulateIntervalMinutesByWeek(
  intervals: readonly Pick<M2ExistingSessionInterval, 'startAt' | 'endAt'>[],
  timezone: string,
): Map<string, number> {
  const committedMinutesByWeek = new Map<string, number>()
  for (const interval of intervals) {
    if (interval.endAt <= interval.startAt) continue
    let cursor = interval.startAt
    while (cursor < interval.endAt) {
      const weekKey = weekStartLocalDate(localDateAtInstant(cursor, timezone))
      const nextWeekStartMs = resolveLocalInstant(
        parseLocalDate(weekKey, 'weekKey').add({ days: 7 }),
        { hour: 0, minute: 0 },
        timezone,
      ).instantMs
      const segmentEnd = nextWeekStartMs > cursor ? Math.min(interval.endAt, nextWeekStartMs) : interval.endAt
      const segmentMinutes = Math.max(1, Math.ceil((segmentEnd - cursor) / MINUTE_MS))
      committedMinutesByWeek.set(weekKey, (committedMinutesByWeek.get(weekKey) ?? 0) + segmentMinutes)
      if (segmentEnd <= cursor) break
      cursor = segmentEnd
    }
  }
  return committedMinutesByWeek
}

function placeIntoFreeIntervalsWithWeeklyBudget(
  free: FreeInterval[],
  durationMinutes: number,
  minRestMinutes: number,
  effectiveWeeklyBudgetMinutes: number,
  committedMinutesByWeek: Map<string, number>,
): { placed: { startAt: number, endAt: number, localDate: string, weekKey: string, adjustment?: M2ScheduleAdjustment }, reason?: never }
  | { placed: null, reason: 'weekly_budget_exhausted' | 'no_free_slot_in_horizon' } {
  if (durationMinutes > effectiveWeeklyBudgetMinutes) {
    return { placed: null, reason: 'weekly_budget_exhausted' }
  }
  const durationMs = durationMinutes * MINUTE_MS
  const restMs = minRestMinutes * MINUTE_MS
  let hadGeometricSlot = false
  for (let i = 0; i < free.length; i++) {
    const slot = free[i]!
    if (slot.endMs - slot.startMs < durationMs) continue
    hadGeometricSlot = true
    const weekKey = weekStartLocalDate(slot.localDate)
    const committed = committedMinutesByWeek.get(weekKey) ?? 0
    if (committed + durationMinutes > effectiveWeeklyBudgetMinutes) continue
    const candidateStart = slot.startMs
    const candidateEnd = candidateStart + durationMs
    const replacement: FreeInterval[] = []
    const tailStart = candidateEnd + restMs
    if (slot.endMs - tailStart >= M2_MIN_BLOCK_MINUTES * MINUTE_MS) {
      replacement.push({ ...slot, startMs: tailStart })
    }
    free.splice(i, 1, ...replacement)
    committedMinutesByWeek.set(weekKey, committed + durationMinutes)
    return {
      placed: {
        startAt: candidateStart,
        endAt: candidateEnd,
        localDate: slot.localDate,
        weekKey,
        adjustment: slot.adjustment,
      },
    }
  }
  return {
    placed: null,
    reason: hadGeometricSlot ? 'weekly_budget_exhausted' : 'no_free_slot_in_horizon',
  }
}

function isBlockingSessionStatus(status: M2ExistingSessionInterval['status']): boolean {
  return status === 'planned' || status === 'ready' || status === 'in_progress' || status === 'completed'
}

export function computeCrossSubjectTimetable(input: ComputeCrossSubjectTimetableInput): CrossSubjectTimetableResult {
  if (!Number.isFinite(input.nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
  const horizonDays = input.horizonDays ?? 7
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > M2_MAX_HORIZON_DAYS) {
    throw new Error(`horizonDays must be an integer between 1 and ${M2_MAX_HORIZON_DAYS}`)
  }
  const budget = validateWeeklyAvailabilityBudget(input.budget)
  const startLocalDate = input.startLocalDate ?? localDateAtInstant(input.nowUtcMs, budget.timezone)
  const startDate = parseLocalDate(startLocalDate, 'startLocalDate')
  const endDate = startDate.add({ days: horizonDays - 1 })
  const windowStartMs = resolveLocalInstant(startDate, { hour: 0, minute: 0 }, budget.timezone).instantMs
  const windowEndMs = resolveLocalInstant(startDate.add({ days: horizonDays }), { hour: 0, minute: 0 }, budget.timezone).instantMs

  const schedulableSubjects = [...input.subjects]
    .filter(subject => subject.lifecycle === 'active' || subject.lifecycle === 'maintenance')
    .sort((a, b) =>
      (a.lifecycle === 'maintenance' ? 0 : 1) - (b.lifecycle === 'maintenance' ? 0 : 1)
      || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      || a.learningVoidId.localeCompare(b.learningVoidId))

  const subjectById = new Map(input.subjects.map(subject => [subject.learningVoidId, subject]))

  // Filter ALL persisted blocking sessions in horizon. Detect pre-existing overlaps
  // against the running max end timestamp (not just keptExisting), preserve the full
  // union of rawBlocking when subtracting occupied time, and report conflicts truthfully.
  const rawBlocking = [...input.existingSessions]
    .filter(session => isBlockingSessionStatus(session.status) && session.endAt > windowStartMs && session.startAt < windowEndMs && session.endAt > session.startAt)
    .sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt || a.studySessionId.localeCompare(b.studySessionId))

  const keptExisting: M2ExistingSessionInterval[] = []
  const persistedConflictSessionIds: string[] = []
  let maxPersistedEndAt = Number.NEGATIVE_INFINITY
  for (const session of rawBlocking) {
    if (session.startAt < maxPersistedEndAt) {
      persistedConflictSessionIds.push(session.studySessionId)
      maxPersistedEndAt = Math.max(maxPersistedEndAt, session.endAt)
      continue
    }
    keptExisting.push(session)
    maxPersistedEndAt = Math.max(maxPersistedEndAt, session.endAt)
  }
  const detectedExistingConflicts = persistedConflictSessionIds.length

  const existingMinutesBySubject = new Map<string, number>()
  for (const session of rawBlocking) {
    const clippedStart = Math.max(session.startAt, windowStartMs)
    const clippedEnd = Math.min(session.endAt, windowEndMs)
    if (clippedEnd <= clippedStart) continue
    const durationMinutes = Math.max(1, Math.ceil((clippedEnd - clippedStart) / MINUTE_MS))
    existingMinutesBySubject.set(
      session.learningVoidId,
      (existingMinutesBySubject.get(session.learningVoidId) ?? 0) + durationMinutes,
    )
  }

  const blocks: M2TimetableBlock[] = []
  for (const session of keptExisting) {
    const subject = subjectById.get(session.learningVoidId)
    const durationMinutes = Math.max(1, Math.round((session.endAt - session.startAt) / MINUTE_MS))
    const isRetention = session.isRetentionCritical === true
      || session.placementKind === 'retained_review'
      || session.placementKind === 'review'
    blocks.push({
      blockId: `existing:${session.studySessionId}`,
      learningVoidId: session.learningVoidId,
      subjectTitle: session.subjectTitle ?? subject?.title ?? 'Study subject',
      priority: subject?.priority ?? 'medium',
      kind: isRetention ? 'retention_review' : (subject?.lifecycle === 'maintenance' ? 'maintenance_recall' : 'learning'),
      isRetentionCritical: isRetention || subject?.lifecycle === 'maintenance',
      startAt: session.startAt,
      endAt: session.endAt,
      durationMinutes,
      localDate: localDateAtInstant(session.startAt, budget.timezone),
      offsetMinutes: offsetMinutesAtInstant(session.startAt, budget.timezone),
      existingSessionId: session.studySessionId,
      existingSessionStatus: session.status,
      ...(session.status === 'completed' ? { isCompleted: true } : {}),
    })
  }

  const coveredWeeks = new Set<string>()
  for (let offset = 0; offset < horizonDays; offset++) {
    coveredWeeks.add(weekStartLocalDate(startDate.add({ days: offset }).toString()))
  }
  const allBlockingSessions = input.existingSessions
    .filter(session => isBlockingSessionStatus(session.status) && session.endAt > session.startAt)
  const committedMinutesByWeek = accumulateIntervalMinutesByWeek(allBlockingSessions, budget.timezone)
  const coveredWeeksExistingBySubject = new Map<string, number>()
  for (const session of allBlockingSessions) {
    const perWeek = accumulateIntervalMinutesByWeek([session], budget.timezone)
    let minutesInCoveredWeeks = 0
    for (const [weekKey, mins] of perWeek.entries()) {
      if (coveredWeeks.has(weekKey)) minutesInCoveredWeeks += mins
    }
    if (minutesInCoveredWeeks > 0) {
      coveredWeeksExistingBySubject.set(
        session.learningVoidId,
        (coveredWeeksExistingBySubject.get(session.learningVoidId) ?? 0) + minutesInCoveredWeeks,
      )
    }
  }

  const remainingCapacityAcrossCoveredWeeks = () => {
    let total = 0
    for (const weekKey of coveredWeeks) {
      total += Math.max(0, budget.effectiveWeeklyBudgetMinutes - (committedMinutesByWeek.get(weekKey) ?? 0))
    }
    return total
  }

  const horizonWeeksScale = horizonDays <= 7 ? 1 : horizonDays / 7
  const scaledBudgetMinutes = Math.floor(budget.effectiveWeeklyBudgetMinutes * horizonWeeksScale)
  const existingTotalMinutes = Array.from(existingMinutesBySubject.values()).reduce((sum, mins) => sum + mins, 0)
  let remainingBudget = Math.min(
    Math.max(0, scaledBudgetMinutes - existingTotalMinutes),
    remainingCapacityAcrossCoveredWeeks(),
  )

  // Compute target additional minutes per schedulable subject.
  const requestedBySubject = new Map<string, number>()
  const activeUnspecified: M2PortfolioSubjectInput[] = []
  let specifiedSum = 0

  for (const subject of schedulableSubjects) {
    const alreadyInCoveredWeeks = coveredWeeksExistingBySubject.get(subject.learningVoidId) ?? 0
    if (subject.lifecycle === 'maintenance') {
      const target = Math.min(45, subject.targetWeeklyMinutes ?? M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES)
      const scaled = Math.max(M2_MIN_BLOCK_MINUTES, Math.round(target * horizonWeeksScale))
      requestedBySubject.set(subject.learningVoidId, scaled)
      specifiedSum += Math.max(0, scaled - alreadyInCoveredWeeks)
    }
    else if (subject.targetWeeklyMinutes !== undefined) {
      const scaled = Math.max(M2_MIN_BLOCK_MINUTES, Math.round(subject.targetWeeklyMinutes * horizonWeeksScale))
      requestedBySubject.set(subject.learningVoidId, scaled)
      specifiedSum += Math.max(0, scaled - alreadyInCoveredWeeks)
    }
    else {
      activeUnspecified.push(subject)
    }
  }

  if (activeUnspecified.length > 0) {
    const pool = Math.max(0, remainingBudget - specifiedSum)
    const totalWeight = activeUnspecified.reduce((sum, s) => sum + M2_PRIORITY_WEIGHT[s.priority], 0)
    for (const subject of activeUnspecified) {
      const share = pool > 0 && totalWeight > 0
        ? Math.max(M2_MIN_BLOCK_MINUTES, Math.floor(((pool * M2_PRIORITY_WEIGHT[subject.priority]) / totalWeight) / 5) * 5)
        : Math.round(M2_DEFAULT_ACTIVE_WEEKLY_MINUTES * horizonWeeksScale)
      requestedBySubject.set(subject.learningVoidId, share)
    }
  }

  // Build weighted round-robin queues per subject so multiple active subjects interleave cleanly.
  const subjectQueues: Array<{ subject: M2PortfolioSubjectInput, chunks: number[], isRetention: boolean }> = []
  for (const subject of schedulableSubjects) {
    const requested = requestedBySubject.get(subject.learningVoidId) ?? 0
    const already = coveredWeeksExistingBySubject.get(subject.learningVoidId) ?? 0
    const needed = Math.max(0, requested - already)
    const chunks = splitSubjectMinutesIntoBlocks(needed, subject.lifecycle === 'maintenance' ? 15 : M2_DEFAULT_BLOCK_MINUTES)
    if (chunks.length > 0) {
      subjectQueues.push({
        subject,
        chunks,
        isRetention: subject.lifecycle === 'maintenance' || (subject.dueReviewCount ?? 0) > 0,
      })
    }
  }

  const inventoryTruncated = input.inventoryTruncated === true
  const rawSlots = buildHorizonAvailabilityIntervals(startDate, horizonDays, input.nowUtcMs, budget)
  // Subtract the union of ALL persisted blocking intervals (including overlapping ones)
  // so newly placed blocks can NEVER collide with any persisted session.
  const freeSlots = subtractOccupiedIntervals(rawSlots, rawBlocking, budget.minRestMinutes)
  const maxRemainingInFreeSlotWeeks = () => {
    let best = 0
    for (const slot of freeSlots) {
      const slotDurationMin = Math.floor((slot.endMs - slot.startMs) / MINUTE_MS)
      if (slotDurationMin < M2_MIN_BLOCK_MINUTES) continue
      const wk = weekStartLocalDate(slot.localDate)
      const rem = Math.max(0, budget.effectiveWeeklyBudgetMinutes - (committedMinutesByWeek.get(wk) ?? 0))
      const achievable = Math.min(slotDurationMin, rem)
      if (achievable > best) best = achievable
    }
    return best
  }

  const allocatedNewBySubject = new Map<string, number>()
  const touchedWeeks = new Set<string>()
  let placedCounter = 0
  let progress = !inventoryTruncated
  while (progress && remainingBudget >= M2_MIN_BLOCK_MINUTES) {
    progress = false
    for (const queue of subjectQueues) {
      if (queue.chunks.length === 0 || remainingBudget < M2_MIN_BLOCK_MINUTES) continue
      const maxWeekRem = maxRemainingInFreeSlotWeeks()
      if (maxWeekRem < M2_MIN_BLOCK_MINUTES) break
      const desired = queue.chunks[0]!
      const blockMinutes = Math.min(desired, remainingBudget, maxWeekRem)
      if (blockMinutes < M2_MIN_BLOCK_MINUTES) continue
      const placement = placeIntoFreeIntervalsWithWeeklyBudget(
        freeSlots,
        blockMinutes,
        budget.minRestMinutes,
        budget.effectiveWeeklyBudgetMinutes,
        committedMinutesByWeek,
      )
      if (!placement.placed) continue
      const { placed } = placement
      const leftover = desired - blockMinutes
      if (leftover >= M2_MIN_BLOCK_MINUTES) {
        queue.chunks[0] = leftover
      }
      else {
        queue.chunks.shift()
      }
      remainingBudget -= blockMinutes
      touchedWeeks.add(placed.weekKey)
      placedCounter++
      allocatedNewBySubject.set(
        queue.subject.learningVoidId,
        (allocatedNewBySubject.get(queue.subject.learningVoidId) ?? 0) + blockMinutes,
      )
      const isRetention = queue.isRetention && (allocatedNewBySubject.get(queue.subject.learningVoidId) === blockMinutes)
      blocks.push({
        blockId: `planned:${queue.subject.learningVoidId}:${placedCounter}`,
        learningVoidId: queue.subject.learningVoidId,
        subjectTitle: queue.subject.title,
        priority: queue.subject.priority,
        kind: queue.subject.lifecycle === 'maintenance'
          ? 'maintenance_recall'
          : (isRetention ? 'retention_review' : 'learning'),
        isRetentionCritical: queue.subject.lifecycle === 'maintenance' || isRetention,
        startAt: placed.startAt,
        endAt: placed.endAt,
        durationMinutes: blockMinutes,
        localDate: placed.localDate,
        offsetMinutes: offsetMinutesAtInstant(placed.startAt, budget.timezone),
        ...(placed.adjustment ? { adjustment: placed.adjustment } : {}),
      })
      progress = true
    }
  }

  blocks.sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt || a.blockId.localeCompare(b.blockId))
  assertZeroIntervalOverlaps(blocks)
  for (const placed of blocks) {
    if (placed.existingSessionId) continue
    for (const persisted of rawBlocking) {
      if (placed.startAt < persisted.endAt && persisted.startAt < placed.endAt) {
        throw new Error('Cross-subject timetable invariant violated: new block overlaps persisted blocking session')
      }
    }
  }
  for (const weekKey of touchedWeeks) {
    const committed = committedMinutesByWeek.get(weekKey) ?? 0
    if (committed > budget.effectiveWeeklyBudgetMinutes) {
      throw new Error('Cross-subject timetable invariant violated: weekly budget cap exceeded')
    }
  }

  let totalAllocated = 0
  let totalUnallocated = 0
  const subjectAllocations: M2SubjectAllocationSummary[] = input.subjects.map((subject) => {
    const requestedMinutes = requestedBySubject.get(subject.learningVoidId) ?? 0
    const existingScheduledMinutes = existingMinutesBySubject.get(subject.learningVoidId) ?? 0
    const allocatedNewMinutes = allocatedNewBySubject.get(subject.learningVoidId) ?? 0
    const totalAllocatedMinutes = existingScheduledMinutes + allocatedNewMinutes
    const unallocatedMinutes = Math.max(0, requestedMinutes - totalAllocatedMinutes)
    totalAllocated += totalAllocatedMinutes
    totalUnallocated += unallocatedMinutes
    return {
      learningVoidId: subject.learningVoidId,
      title: subject.title,
      lifecycle: subject.lifecycle,
      priority: subject.priority,
      requestedMinutes,
      existingScheduledMinutes,
      allocatedNewMinutes,
      totalAllocatedMinutes,
      unallocatedMinutes,
    }
  })

  return {
    version: LEARN_M2_TIMETABLE_VERSION,
    timezone: budget.timezone,
    windowStartLocalDate: startLocalDate,
    windowEndLocalDate: endDate.toString(),
    effectiveWeeklyBudgetMinutes: budget.effectiveWeeklyBudgetMinutes,
    allocatedMinutes: totalAllocated,
    unallocatedMinutes: totalUnallocated,
    remainingCapacityMinutes: Math.min(
      Math.max(0, scaledBudgetMinutes - totalAllocated),
      remainingCapacityAcrossCoveredWeeks(),
    ),
    hasOverlaps: detectedExistingConflicts > 0,
    hasNewOverlaps: false,
    hasPersistedConflicts: detectedExistingConflicts > 0,
    persistedConflictCount: detectedExistingConflicts,
    persistedConflictSessionIds,
    detectedExistingConflicts,
    inventoryTruncated,
    subjectAllocations,
    blocks,
  }
}

export function evaluateSubjectFeasibility(input: EvaluateSubjectFeasibilityInput): SubjectFeasibilityResult {
  const budget = validateWeeklyAvailabilityBudget(input.budget)
  const requested = input.candidate.lifecycle === 'paused' || input.candidate.lifecycle === 'archived'
    ? 0
    : input.candidate.requestedWeeklyMinutes
  if (
    !Number.isSafeInteger(input.candidate.requestedWeeklyMinutes)
    || input.candidate.requestedWeeklyMinutes < M2_MIN_BLOCK_MINUTES
    || input.candidate.requestedWeeklyMinutes > M2_MAX_WEEKLY_MINUTES_CAP
  ) {
    throw new Error(`Requested weekly minutes must be an integer between ${M2_MIN_BLOCK_MINUTES} and ${M2_MAX_WEEKLY_MINUTES_CAP}`)
  }

  const others = input.existingSubjects.filter(
    subject => subject.learningVoidId !== input.candidate.learningVoidId
      && (subject.lifecycle === 'active' || subject.lifecycle === 'maintenance'),
  )
  const existingCommittedMinutes = others.reduce((sum, subject) => sum + defaultWeeklyMinutesForSubject(subject), 0)
  const totalRequestedMinutes = existingCommittedMinutes + requested
  const effectiveBudget = budget.effectiveWeeklyBudgetMinutes

  if (totalRequestedMinutes <= effectiveBudget) {
    return {
      version: LEARN_M2_TIMETABLE_VERSION,
      status: 'fits_within_budget',
      effectiveWeeklyBudgetMinutes: effectiveBudget,
      existingCommittedMinutes,
      candidateRequestedMinutes: requested,
      totalRequestedMinutes,
      remainingMinutesAfterCandidate: effectiveBudget - totalRequestedMinutes,
      deficitMinutes: 0,
      additionalWeeklyMinutesNeeded: 0,
      proposedRebalances: [],
      suggestedLifecycleChanges: [],
    }
  }

  const rawDeficit = totalRequestedMinutes - effectiveBudget

  // Try rebalancing down lower-or-equal priority active subjects to their minimum 15m/wk floor.
  const donorCandidates = [...others]
    .filter(subject => subject.lifecycle === 'active' && PRIORITY_RANK[subject.priority] >= PRIORITY_RANK[input.candidate.priority])
    .sort((a, b) =>
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
      || defaultWeeklyMinutesForSubject(b) - defaultWeeklyMinutesForSubject(a)
      || a.learningVoidId.localeCompare(b.learningVoidId))

  let remainingToFree = rawDeficit
  const proposedRebalances: M2ProposedRebalance[] = []
  for (const donor of donorCandidates) {
    if (remainingToFree <= 0) break
    const currentMinutes = defaultWeeklyMinutesForSubject(donor)
    const reducible = Math.max(0, currentMinutes - M2_MIN_BLOCK_MINUTES)
    if (reducible <= 0) continue
    const shift = Math.min(reducible, remainingToFree)
    proposedRebalances.push({
      learningVoidId: donor.learningVoidId,
      title: donor.title,
      priority: donor.priority,
      currentWeeklyMinutes: currentMinutes,
      proposedWeeklyMinutes: currentMinutes - shift,
      deltaMinutes: -shift,
    })
    remainingToFree -= shift
  }

  if (remainingToFree === 0) {
    return {
      version: LEARN_M2_TIMETABLE_VERSION,
      status: 'requires_rebalance',
      effectiveWeeklyBudgetMinutes: effectiveBudget,
      existingCommittedMinutes,
      candidateRequestedMinutes: requested,
      totalRequestedMinutes,
      remainingMinutesAfterCandidate: 0,
      deficitMinutes: rawDeficit,
      additionalWeeklyMinutesNeeded: 0,
      proposedRebalances,
      suggestedLifecycleChanges: [],
    }
  }

  // Over capacity even after rebalancing: suggest moving lowest-priority subjects to maintenance or paused.
  const lifecycleDonors = [...others].sort((a, b) =>
    PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
    || defaultWeeklyMinutesForSubject(b) - defaultWeeklyMinutesForSubject(a)
    || a.learningVoidId.localeCompare(b.learningVoidId))

  let stillNeeded = rawDeficit
  const suggestedLifecycleChanges: M2SuggestedLifecycleChange[] = []
  for (const donor of lifecycleDonors) {
    if (stillNeeded <= 0) break
    const currentMinutes = defaultWeeklyMinutesForSubject(donor)
    if (currentMinutes <= 0) continue
    if (donor.lifecycle === 'active' && currentMinutes - M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES >= stillNeeded) {
      const freed = currentMinutes - M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES
      suggestedLifecycleChanges.push({
        learningVoidId: donor.learningVoidId,
        title: donor.title,
        currentLifecycle: donor.lifecycle,
        suggestedLifecycle: 'maintenance',
        minutesFreed: freed,
      })
      stillNeeded = Math.max(0, stillNeeded - freed)
    }
    else {
      suggestedLifecycleChanges.push({
        learningVoidId: donor.learningVoidId,
        title: donor.title,
        currentLifecycle: donor.lifecycle,
        suggestedLifecycle: 'paused',
        minutesFreed: currentMinutes,
      })
      stillNeeded = Math.max(0, stillNeeded - currentMinutes)
    }
  }

  return {
    version: LEARN_M2_TIMETABLE_VERSION,
    status: 'over_capacity',
    effectiveWeeklyBudgetMinutes: effectiveBudget,
    existingCommittedMinutes,
    candidateRequestedMinutes: requested,
    totalRequestedMinutes,
    remainingMinutesAfterCandidate: 0,
    deficitMinutes: rawDeficit,
    additionalWeeklyMinutesNeeded: remainingToFree,
    proposedRebalances,
    suggestedLifecycleChanges,
  }
}

export function computeDailyEnergyPlan(input: {
  mode: M2DailyEnergyMode
  localDate: string
  todayBlocks: readonly M2TimetableBlock[]
}): DailyEnergyPlanResult {
  parseLocalDate(input.localDate, 'localDate')
  const targetMinutes = M2_ENERGY_MODE_MINUTES[input.mode]
  const actionableBlocks = input.todayBlocks.filter(block => !isCompletedTimetableBlock(block))
  const ordered = [...actionableBlocks].sort((a, b) =>
    Number(b.isRetentionCritical) - Number(a.isRetentionCritical)
    || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    || a.startAt - b.startAt
    || a.blockId.localeCompare(b.blockId))

  const selectedItems: M2EnergyPlanItem[] = []
  const deferredItems: M2DeferredEnergyItem[] = []
  let plannedMinutes = 0
  let preservedRetentionCount = 0

  for (const block of ordered) {
    const remaining = targetMinutes - plannedMinutes
    if (remaining >= block.durationMinutes) {
      selectedItems.push({
        id: block.blockId,
        learningVoidId: block.learningVoidId,
        subjectTitle: block.subjectTitle,
        priority: block.priority,
        kind: block.kind,
        isRetentionCritical: block.isRetentionCritical,
        startAt: block.startAt,
        endAt: block.startAt + block.durationMinutes * MINUTE_MS,
        plannedMinutes: block.durationMinutes,
        originalDurationMinutes: block.durationMinutes,
        compacted: false,
        ...(block.existingSessionId ? { existingSessionId: block.existingSessionId } : {}),
      })
      plannedMinutes += block.durationMinutes
      if (block.isRetentionCritical) preservedRetentionCount++
      continue
    }
    if (remaining >= M2_MIN_BLOCK_MINUTES && (block.isRetentionCritical || selectedItems.length === 0)) {
      selectedItems.push({
        id: block.blockId,
        learningVoidId: block.learningVoidId,
        subjectTitle: block.subjectTitle,
        priority: block.priority,
        kind: block.kind,
        isRetentionCritical: block.isRetentionCritical,
        startAt: block.startAt,
        endAt: block.startAt + remaining * MINUTE_MS,
        plannedMinutes: remaining,
        originalDurationMinutes: block.durationMinutes,
        compacted: true,
        ...(block.existingSessionId ? { existingSessionId: block.existingSessionId } : {}),
      })
      plannedMinutes += remaining
      if (block.isRetentionCritical) preservedRetentionCount++
      continue
    }
    deferredItems.push({
      id: block.blockId,
      learningVoidId: block.learningVoidId,
      subjectTitle: block.subjectTitle,
      priority: block.priority,
      kind: block.kind,
      isRetentionCritical: block.isRetentionCritical,
      originalDurationMinutes: block.durationMinutes,
      deferredReason: 'energy_budget_trim',
    })
  }

  const hasCompletedToday = input.todayBlocks.some(block => isCompletedTimetableBlock(block))
  const guiltFreeMessage = actionableBlocks.length === 0 && hasCompletedToday
    ? 'Today’s scheduled study sessions are complete. Your weekly schedule and progress are up to date.'
    : input.mode === 'minimum_15'
      ? 'Showing your focused 15-minute minimum day. Retention comes first, and deferred blocks stay safely queued.'
      : input.mode === 'standard_25'
        ? 'Balanced 25-minute plan ready. Remaining items will glide forward without penalty.'
        : 'Full 45-minute study plan ready across your active subjects.'

  return {
    version: LEARN_M2_TIMETABLE_VERSION,
    localDate: input.localDate,
    mode: input.mode,
    targetMinutes,
    plannedMinutes,
    preservedRetentionCount,
    selectedItems,
    deferredItems,
    guiltFreeMessage,
  }
}

export function computeGuiltFreeMissedSessionReflow(input: MissedSessionReflowInput): MissedSessionReflowResult {
  if (!Number.isFinite(input.nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
  const horizonDays = input.horizonDays ?? 14
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > M2_MAX_HORIZON_DAYS) {
    throw new Error(`horizonDays must be an integer between 1 and ${M2_MAX_HORIZON_DAYS}`)
  }
  const budget = validateWeeklyAvailabilityBudget(input.budget)
  const startLocalDate = localDateAtInstant(input.nowUtcMs, budget.timezone)
  const startDate = parseLocalDate(startLocalDate, 'startLocalDate')
  const rawSlots = buildHorizonAvailabilityIntervals(startDate, horizonDays, input.nowUtcMs, budget)
  const blockingOccupied = input.occupiedSessions.filter(session => isBlockingSessionStatus(session.status) && session.endAt > session.startAt)
  const freeSlots = subtractOccupiedIntervals(rawSlots, blockingOccupied, budget.minRestMinutes)

  const orderedMissed = [...input.missedSessions].sort((a, b) => {
    const aRet = Number(a.isRetentionCritical === true || a.placementKind === 'retained_review' || a.placementKind === 'review')
    const bRet = Number(b.isRetentionCritical === true || b.placementKind === 'retained_review' || b.placementKind === 'review')
    if (bRet !== aRet) return bRet - aRet
    const aPrio = PRIORITY_RANK[input.subjectPriorities?.get(a.learningVoidId) ?? 'medium']
    const bPrio = PRIORITY_RANK[input.subjectPriorities?.get(b.learningVoidId) ?? 'medium']
    return aPrio - bPrio || a.originalStartAt - b.originalStartAt || a.studySessionId.localeCompare(b.studySessionId)
  })

  if (input.inventoryTruncated === true) {
    const unplacedSessions: M2UnplacedReflowSession[] = orderedMissed.map(missed => ({
      studySessionId: missed.studySessionId,
      learningVoidId: missed.learningVoidId,
      reason: 'inventory_truncated',
    }))
    return {
      version: LEARN_M2_TIMETABLE_VERSION,
      timezone: budget.timezone,
      reflowedSessions: [],
      unplacedSessions,
      totalReflowed: 0,
      totalUnplaced: unplacedSessions.length,
      hasOverlaps: false,
      inventoryTruncated: true,
    }
  }

  // Track committed blocking minutes per local ISO calendar week, splitting any
  // interval crossing a local week boundary across every intersected week.
  const committedMinutesByWeek = accumulateIntervalMinutesByWeek(blockingOccupied, budget.timezone)

  const reflowedSessions: M2ReflowedSession[] = []
  const unplacedSessions: M2UnplacedReflowSession[] = []
  const touchedWeeks = new Set<string>()

  for (const missed of orderedMissed) {
    const durationMinutes = Math.min(M2_MAX_BLOCK_MINUTES, Math.max(M2_MIN_BLOCK_MINUTES, Math.round(missed.durationMinutes)))
    const placement = placeIntoFreeIntervalsWithWeeklyBudget(
      freeSlots,
      durationMinutes,
      budget.minRestMinutes,
      budget.effectiveWeeklyBudgetMinutes,
      committedMinutesByWeek,
    )
    if (!placement.placed) {
      unplacedSessions.push({
        studySessionId: missed.studySessionId,
        learningVoidId: missed.learningVoidId,
        reason: placement.reason,
      })
      continue
    }
    const { placed } = placement
    touchedWeeks.add(placed.weekKey)
    reflowedSessions.push({
      studySessionId: missed.studySessionId,
      learningVoidId: missed.learningVoidId,
      subjectTitle: missed.subjectTitle,
      previousStartAt: missed.originalStartAt,
      newStartAt: placed.startAt,
      newEndAt: placed.endAt,
      localDate: placed.localDate,
      offsetMinutes: offsetMinutesAtInstant(placed.startAt, budget.timezone),
      durationMinutes,
      ...(placed.adjustment ? { adjustment: placed.adjustment } : {}),
    })
  }

  // Verify reflowed intervals never collide with each other, any occupied session, or weekly cap.
  assertZeroIntervalOverlaps(reflowedSessions.map(r => ({ startAt: r.newStartAt, endAt: r.newEndAt })))
  for (const reflowed of reflowedSessions) {
    for (const busy of blockingOccupied) {
      if (reflowed.newStartAt < busy.endAt && busy.startAt < reflowed.newEndAt) {
        throw new Error('Cross-subject reflow invariant violated: reflowed session overlaps occupied session')
      }
    }
  }
  for (const weekKey of touchedWeeks) {
    const committed = committedMinutesByWeek.get(weekKey) ?? 0
    if (committed > budget.effectiveWeeklyBudgetMinutes) {
      throw new Error('Cross-subject reflow invariant violated: weekly budget cap exceeded')
    }
  }

  return {
    version: LEARN_M2_TIMETABLE_VERSION,
    timezone: budget.timezone,
    reflowedSessions,
    unplacedSessions,
    totalReflowed: reflowedSessions.length,
    totalUnplaced: unplacedSessions.length,
    hasOverlaps: false,
    inventoryTruncated: false,
  }
}
