import { CalendarDate, CalendarDateTime, toZoned } from '@internationalized/date'
import { v, type Infer } from 'convex/values'
import { z } from 'zod'

export const LEARN_V2_SCHEDULER_VERSION = 'learn-v2.scheduler.v1' as const
export const LEARN_V2_CALIBRATION_WORKLOAD_VERSION = 'learn-v2.calibration-workload.v1' as const
export const LEARN_V2_CALIBRATION_COMPACT_MINUTES = 15 as const
export const LEARN_V2_CALIBRATION_MASTERY_THRESHOLD = 80 as const
export const LEARN_V2_CALIBRATION_CREDIT_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const LEARN_V2_CALIBRATION_MIN_ITEMS = 3 as const
export const LEARN_V2_CALIBRATION_MAX_ITEMS = 7 as const
export const LEARN_V2_DELAYED_CHECK_DEFAULT_MINUTES = 30 as const
export const LEARN_V2_SCHEDULER_V2_VERSION = 'learn-v2.scheduler.v2' as const
export const LEARN_V2_SCHEDULE_INPUT_V2_VERSION = 'learn-v2.schedule-input.v2' as const
export const LEARN_V2_SESSION_REFLOW_INPUT_V2_VERSION = 'learn-v2.session-reflow-input.v2' as const
export const LEARN_V2_SESSION_REFLOW_V2_VERSION = 'learn-v2.session-reflow.v2' as const
export const LEARN_V2_PUBLIC_WORKLOAD_PROJECTION_VERSION = 'learn-v2.public-workload.v1' as const

export const learnWorkloadTreatmentValidator = v.union(
  v.literal('standard'),
  v.literal('calibration_compact'),
)
export type LearnWorkloadTreatment = Infer<typeof learnWorkloadTreatmentValidator>
const MIN_SESSION_MINUTES = 15
const MAX_SESSION_MINUTES = 60
const BUFFER_PERCENT = 15
const MAX_PLANNING_DAYS = 730
const MINUTE_MS = 60_000

export type SchedulingPriority = 'overdue_retained_review' | 'prerequisite_remediation' | 'due_review' | 'new_learning' | 'optional_enrichment'
export type PlacementKind = 'learning' | 'review' | 'retained_review'
export type ScheduleAdjustment = 'dst_gap_forward' | 'dst_repeat_earlier_offset'

export type StudyPlanSchedulingInput = {
  version: 'learn-v2.schedule-input.v1'
  nowUtcMs: number
  timezone: string
  startLocalDate: string
  targetLocalDate: string | null
  sessionMinutes: number
  minRestMinutes: number
  availability: Array<{ weekday: number, start: string, end: string }>
  blackoutDates: string[]
  reviewIntervalsDays: number[]
  objectives: Array<{
    id: string
    order: number
    estimatedMinutes: number
    prerequisiteIds: string[]
    priority: Extract<SchedulingPriority, 'prerequisite_remediation' | 'new_learning' | 'optional_enrichment'>
  }>
  retainedReviews: Array<{ objectiveId: string, independentLocalDate: string, durationMinutes?: number }>
}

export type StudyPlacement = {
  id: string
  kind: PlacementKind
  objectiveId: string
  startUtcMs: number
  endUtcMs: number
  localDate: string
  offsetMinutes: number
  priority: SchedulingPriority
  adjustment?: ScheduleAdjustment
}

export type BufferBlock = {
  localDate: string
  startUtcMs: number
  endUtcMs: number
  offsetMinutes: number
}

export type ScheduleAlternative =
  | { code: 'extend_deadline', earliestCompletionLocalDate: string }
  | { code: 'add_availability', additionalMinutes: number, weekday: number, windowStart: string, minutesPerOccurrence: number }
  | { code: 'shorten_sessions_increase_cadence', sessionMinutes: number }
  | { code: 'reduce_depth', minutesToRemove: number }
  | { code: 'remove_lower_priority_objectives', objectiveIds: string[] }

export type StudyPlanScheduleResult = {
  version: typeof LEARN_V2_SCHEDULER_VERSION
  status: 'feasible' | 'infeasible'
  timezone: string
  placements: StudyPlacement[]
  bufferBlocks: BufferBlock[]
  earliestCompletionLocalDate: string | null
  capacity: {
    requiredMinutes: number
    totalAvailableMinutes: number
    usableMinutesAfterBuffer: number
    reservedBufferMinutes: number
    unallocatedMinutes: number
  }
  reasonCodes: string[]
  alternatives: ScheduleAlternative[]
}

export type ReflowInput = {
  version: 'learn-v2.reflow-input.v1'
  nowUtcMs: number
  sessions: Array<{
    id: string
    status: 'planned' | 'ready' | 'in_progress' | 'completed' | 'missed' | 'cancelled' | 'blocked' | 'generation_failed' | 'needs_reschedule'
    startsAtUtcMs: number
    moveRequested: boolean
    priority: SchedulingPriority
    objectiveOrder: number
  }>
}

export type ReflowResult = {
  version: 'learn-v2.reflow.v1'
  changedSessionIds: string[]
  preservedSessionIds: string[]
}

export type StudySessionReflowInput = {
  version: 'learn-v2.session-reflow-input.v1'
  nowUtcMs: number
  schedulingInput: StudyPlanSchedulingInput
  preserveAcceptedReviewTiming?: boolean
  sessions: Array<{
    id: string
    placementId: string
    objectiveId: string
    objectiveOrder: number
    kind: PlacementKind
    priority: SchedulingPriority
    status: ReflowInput['sessions'][number]['status']
    scheduledStartAt: number
    scheduledEndAt: number
  }>
}

export type StudySessionReflowResult = {
  version: 'learn-v2.session-reflow.v1'
  replacements: StudyPlacement[]
  replacedSessionIds: string[]
  preservedSessionIds: string[]
}

type LocalResolution = { instantMs: number, offsetMinutes: number, adjustment?: ScheduleAdjustment }
type Segment = {
  localDate: string
  startMs: number
  usableEndMs: number
  endMs: number
  startAdjustment?: ScheduleAdjustment
}
type PendingTask = { id: string, kind: PlacementKind, objectiveId: string, objectiveOrder: number, durationMinutes: number, earliestLocalDate: string, earliestUtcMs?: number, priority: SchedulingPriority }

function parseDate(value: string, label: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new Error(`${label} must use YYYY-MM-DD`)
  const date = new CalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))
  if (date.toString() !== value) throw new Error(`${label} is invalid`)
  return date
}

function parseTime(value: string, label: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match) throw new Error(`${label} must use HH:mm`)
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) throw new Error(`${label} is invalid`)
  return { hour, minute, totalMinutes: hour * 60 + minute }
}

function assertTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(0)
  }
  catch {
    throw new Error('Timezone must be a valid IANA timezone')
  }
}

function localResolver(timezone: string) {
  return (date: CalendarDate, time: { hour: number, minute: number }): LocalResolution => {
    let local = new CalendarDateTime(date.year, date.month, date.day, time.hour, time.minute)
    const matches = (value: ReturnType<typeof toZoned>) => value.year === local.year && value.month === local.month
      && value.day === local.day && value.hour === local.hour && value.minute === local.minute
    const earlier = toZoned(local, timezone, 'earlier')
    const later = toZoned(local, timezone, 'later')
    if (matches(earlier) && matches(later) && earlier.toDate().getTime() !== later.toDate().getTime()) {
      return { instantMs: earlier.toDate().getTime(), offsetMinutes: earlier.offset / MINUTE_MS, adjustment: 'dst_repeat_earlier_offset' }
    }
    try {
      const exact = toZoned(local, timezone, 'reject')
      return { instantMs: exact.toDate().getTime(), offsetMinutes: exact.offset / MINUTE_MS }
    }
    catch {
      for (let minute = 1; minute <= 180; minute++) {
        local = local.add({ minutes: 1 })
        try {
          const selected = toZoned(local, timezone, 'reject')
          return { instantMs: selected.toDate().getTime(), offsetMinutes: selected.offset / MINUTE_MS, adjustment: 'dst_gap_forward' }
        }
        catch {
          // Continue to the first real wall-clock minute after the gap.
        }
      }
      throw new Error('Availability time cannot be resolved in the selected timezone')
    }
  }
}

function isoWeekday(date: CalendarDate) {
  const sundayBased = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay()
  return ((sundayBased + 6) % 7) + 1
}

function offsetAt(instantMs: number, timezone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, timeZoneName: 'longOffset' })
  const value = formatter.formatToParts(instantMs).find(part => part.type === 'timeZoneName')?.value ?? 'GMT'
  if (value === 'GMT') return 0
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(value)
  if (!match) throw new Error('Timezone offset could not be resolved')
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
}

function splitDuration(totalMinutes: number, preferredMinutes: number) {
  if (!Number.isSafeInteger(totalMinutes) || totalMinutes < MIN_SESSION_MINUTES) throw new Error('Objective effort must be at least 15 whole minutes')
  let count = Math.ceil(totalMinutes / preferredMinutes)
  while (count > 1 && Math.floor(totalMinutes / count) < MIN_SESSION_MINUTES) count--
  const base = Math.floor(totalMinutes / count)
  const remainder = totalMinutes % count
  const chunks = Array.from({ length: count }, (_, index) => base + (index < remainder ? 1 : 0))
  if (chunks.some(value => value < MIN_SESSION_MINUTES || value > MAX_SESSION_MINUTES)) throw new Error('Objective effort cannot be split into valid sessions')
  return chunks
}

function sortedObjectives(input: StudyPlanSchedulingInput) {
  const byId = new Map(input.objectives.map(objective => [objective.id, objective]))
  if (byId.size !== input.objectives.length || input.objectives.some(objective => !objective.id.trim())) throw new Error('Objective ids must be unique and non-empty')
  const priorities = new Set(['prerequisite_remediation', 'new_learning', 'optional_enrichment'])
  if (input.objectives.some(objective => !Number.isSafeInteger(objective.order) || !priorities.has(objective.priority))) throw new Error('Objective order and priority must be valid')
  for (const objective of input.objectives) for (const prerequisiteId of objective.prerequisiteIds) if (!byId.has(prerequisiteId) || prerequisiteId === objective.id) throw new Error('Objective prerequisite is invalid')
  const pending = new Set(byId.keys())
  const result = []
  while (pending.size > 0) {
    const ready = [...pending].map(id => byId.get(id)!).filter(row => row.prerequisiteIds.every(id => !pending.has(id))).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    if (ready.length === 0) throw new Error('Objective prerequisite graph must be acyclic')
    for (const objective of ready) {
      result.push(objective)
      pending.delete(objective.id)
    }
  }
  return result
}

function addDays(value: string, days: number) {
  return parseDate(value, 'Local date').add({ days }).toString()
}

function planningSegments(input: StudyPlanSchedulingInput, horizonEnd: CalendarDate) {
  const resolve = localResolver(input.timezone)
  const blackouts = new Set(input.blackoutDates)
  const startDate = parseDate(input.startLocalDate, 'Start date')
  const segments: Segment[] = []
  const buffers: BufferBlock[] = []
  let totalAvailableMinutes = 0
  let usableMinutesAfterBuffer = 0
  for (let cursor = startDate; cursor.compare(horizonEnd) <= 0; cursor = cursor.add({ days: 1 })) {
    const localDate = cursor.toString()
    if (blackouts.has(localDate)) continue
    const windows = input.availability.filter(window => window.weekday === isoWeekday(cursor)).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))
    for (const window of windows) {
      const startTime = parseTime(window.start, 'Availability start')
      const endTime = parseTime(window.end, 'Availability end')
      if (startTime.totalMinutes >= endTime.totalMinutes) throw new Error('Availability window end must be after its start')
      const start = resolve(cursor, startTime)
      const end = resolve(cursor, endTime)
      if (start.instantMs >= end.instantMs) throw new Error('Availability window has no usable time after timezone conversion')
      const availableMinutes = Math.floor((end.instantMs - start.instantMs) / MINUTE_MS)
      const usableMinutes = Math.floor(availableMinutes * (100 - BUFFER_PERCENT) / 100)
      const usableEndMs = start.instantMs + usableMinutes * MINUTE_MS
      totalAvailableMinutes += availableMinutes
      usableMinutesAfterBuffer += usableMinutes
      segments.push({ localDate, startMs: start.instantMs, usableEndMs, endMs: end.instantMs, startAdjustment: start.adjustment })
      if (usableEndMs < end.instantMs) buffers.push({ localDate, startUtcMs: usableEndMs, endUtcMs: end.instantMs, offsetMinutes: offsetAt(usableEndMs, input.timezone) })
    }
  }
  return { segments, buffers, totalAvailableMinutes, usableMinutesAfterBuffer }
}

function capacityForSegments(segments: Segment[]) {
  const totalAvailableMinutes = segments.reduce((sum, segment) => sum + (segment.endMs - segment.startMs) / MINUTE_MS, 0)
  const usableMinutesAfterBuffer = segments.reduce((sum, segment) => sum + (segment.usableEndMs - segment.startMs) / MINUTE_MS, 0)
  return { totalAvailableMinutes, usableMinutesAfterBuffer }
}

function placeTask(task: PendingTask, segments: Segment[], placements: StudyPlacement[], input: StudyPlanSchedulingInput) {
  for (const segment of segments) {
    if (segment.localDate < task.earliestLocalDate) continue
    const restMs = input.minRestMinutes * MINUTE_MS
    let startMs = Math.max(segment.startMs, input.nowUtcMs, task.earliestUtcMs ?? Number.NEGATIVE_INFINITY)
    const occupied = [...placements].sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))
    for (const existing of occupied) {
      if (existing.endUtcMs + restMs <= startMs) continue
      if (startMs + task.durationMinutes * MINUTE_MS <= existing.startUtcMs - restMs) break
      startMs = Math.max(startMs, existing.endUtcMs + restMs)
    }
    const endMs = startMs + task.durationMinutes * MINUTE_MS
    if (endMs > segment.usableEndMs) continue
    const placement: StudyPlacement = {
      id: task.id,
      kind: task.kind,
      objectiveId: task.objectiveId,
      startUtcMs: startMs,
      endUtcMs: endMs,
      localDate: segment.localDate,
      offsetMinutes: offsetAt(startMs, input.timezone),
      priority: task.priority,
      ...(startMs === segment.startMs && segment.startAdjustment ? { adjustment: segment.startAdjustment } : {}),
    }
    placements.push(placement)
    return placement
  }
  return null
}

function localDateAt(instantMs: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instantMs)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(row => row.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

export function rescheduleStudySessions(input: StudySessionReflowInput): StudySessionReflowResult {
  if (input.version !== 'learn-v2.session-reflow-input.v1') throw new Error('Unsupported session reflow input version')
  if (!Number.isSafeInteger(input.nowUtcMs)) throw new Error('nowUtcMs must be an explicit UTC millisecond instant')
  assertTimezone(input.schedulingInput.timezone)
  const startDate = parseDate(input.schedulingInput.startLocalDate, 'Start date')
  const targetDate = input.schedulingInput.targetLocalDate ? parseDate(input.schedulingInput.targetLocalDate, 'Target date') : null
  const horizonEnd = targetDate ?? startDate.add({ days: MAX_PLANNING_DAYS - 1 })
  const schedulingInput = { ...input.schedulingInput, nowUtcMs: input.nowUtcMs }
  const { segments } = planningSegments(schedulingInput, horizonEnd)
  const identityKeys = input.sessions.map(row => `${row.id}:${row.placementId}`)
  if (new Set(identityKeys).size !== input.sessions.length || input.sessions.some(row => !row.id.trim() || !row.placementId.trim())) throw new Error('Session reflow identities must be unique and non-empty')
  const movable = new Set(['planned', 'ready', 'needs_reschedule'])
  const replacementSessions = input.sessions.filter(row => row.status === 'missed' || (row.scheduledStartAt > input.nowUtcMs && movable.has(row.status)))
  const replacementIds = new Set(replacementSessions.map(row => row.id))
  const preserved = input.sessions.filter(row => !replacementIds.has(row.id))
  const occupiedStatuses = new Set(['planned', 'ready', 'in_progress', 'blocked', 'generation_failed', 'needs_reschedule'])
  const occupied: StudyPlacement[] = preserved.filter(row => row.scheduledEndAt > input.nowUtcMs && occupiedStatuses.has(row.status)).map(row => ({
    id: `preserved:${row.id}`,
    kind: row.kind,
    objectiveId: row.objectiveId,
    startUtcMs: row.scheduledStartAt,
    endUtcMs: row.scheduledEndAt,
    localDate: localDateAt(row.scheduledStartAt, schedulingInput.timezone),
    offsetMinutes: offsetAt(row.scheduledStartAt, schedulingInput.timezone),
    priority: row.priority,
  }))
  const priorityOrder = new Map<SchedulingPriority, number>([
    ['overdue_retained_review', 0],
    ['prerequisite_remediation', 1],
    ['due_review', 2],
    ['new_learning', 3],
    ['optional_enrichment', 4],
  ])
  const byObjective = new Map(input.schedulingInput.objectives.map(objective => [objective.id, objective]))
  const learningByObjective = new Map<string, StudySessionReflowInput['sessions']>()
  const reviewsByObjective = new Map<string, StudySessionReflowInput['sessions']>()
  for (const session of input.sessions) {
    const target = session.kind === 'learning' ? learningByObjective : session.kind === 'review' ? reviewsByObjective : null
    if (target) target.set(session.objectiveId, [...(target.get(session.objectiveId) ?? []), session])
  }
  const chronological = (rows: StudySessionReflowInput['sessions']) => [...rows].sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || a.placementId.localeCompare(b.placementId))
  const dependencies = new Map<string, string[]>()
  const finalLearningByObjective = new Map<string, string>()
  for (const [objectiveId, rows] of learningByObjective) {
    const ordered = chronological(rows)
    if (ordered.length > 0) finalLearningByObjective.set(objectiveId, ordered[ordered.length - 1]!.id)
    for (const [index, session] of ordered.entries()) {
      const prerequisiteFinalSessions = index === 0
        ? (byObjective.get(objectiveId)?.prerequisiteIds ?? []).map(id => chronological(learningByObjective.get(id) ?? []).at(-1)?.id).filter((id): id is string => id !== undefined)
        : []
      dependencies.set(session.id, [...(index > 0 ? [ordered[index - 1]!.id] : []), ...prerequisiteFinalSessions])
    }
  }
  for (const [objectiveId, rows] of reviewsByObjective) {
    const ordered = chronological(rows)
    const finalLearningId = finalLearningByObjective.get(objectiveId)
    for (const [index, session] of ordered.entries()) dependencies.set(session.id, [
      ...(index > 0 ? [ordered[index - 1]!.id] : finalLearningId ? [finalLearningId] : []),
    ])
  }
  const completionBySessionId = new Map(preserved
    .filter(row => row.status === 'completed' || row.status === 'in_progress')
    .map(row => [row.id, row.scheduledEndAt]))
  const replacements: StudyPlacement[] = []
  const pending = new Map(replacementSessions.map(session => [session.id, session]))
  while (pending.size > 0) {
    const ready = [...pending.values()].filter(session => (dependencies.get(session.id) ?? []).every(id => completionBySessionId.has(id)))
      .sort((a, b) => priorityOrder.get(a.priority)! - priorityOrder.get(b.priority)!
        || a.scheduledStartAt - b.scheduledStartAt || a.objectiveOrder - b.objectiveOrder || a.placementId.localeCompare(b.placementId))
    const session = ready[0]
    if (!session) throw new Error('Session reflow cannot preserve prerequisite and review ordering')
    const durationMinutes = (session.scheduledEndAt - session.scheduledStartAt) / MINUTE_MS
    if (!Number.isSafeInteger(durationMinutes) || durationMinutes < MIN_SESSION_MINUTES || durationMinutes > MAX_SESSION_MINUTES) throw new Error('Session reflow duration is invalid')
    const dependencyCompletion = Math.max(input.nowUtcMs, ...(dependencies.get(session.id) ?? []).map(id => completionBySessionId.get(id)!))
    let earliestLocalDate = localDateAt(input.nowUtcMs, schedulingInput.timezone)
    if (session.kind === 'review') {
      const intervalMatch = /:(\d+)$/.exec(session.placementId)
      const intervalDays = intervalMatch ? Number(intervalMatch[1]) : Number.NaN
      const finalLearningId = finalLearningByObjective.get(session.objectiveId)
      const finalLearningCompletion = finalLearningId ? completionBySessionId.get(finalLearningId) : undefined
      if (finalLearningCompletion !== undefined && Number.isSafeInteger(intervalDays) && intervalDays >= 1)
        earliestLocalDate = addDays(localDateAt(finalLearningCompletion, schedulingInput.timezone), intervalDays)
      else if (input.preserveAcceptedReviewTiming) earliestLocalDate = localDateAt(session.scheduledStartAt, schedulingInput.timezone)
      else throw new Error('Review placement is missing its calendar-day scheduling pin')
    }
    const placed = placeTask({
      id: session.placementId,
      kind: session.kind,
      objectiveId: session.objectiveId,
      objectiveOrder: session.objectiveOrder,
      durationMinutes,
      earliestLocalDate,
      earliestUtcMs: Math.max(dependencyCompletion, session.status === 'missed' ? input.nowUtcMs : session.scheduledStartAt),
      priority: session.priority,
    }, segments, [...occupied, ...replacements], schedulingInput)
    if (!placed) throw new Error(`No collision-free replacement exists for placement ${session.placementId}`)
    replacements.push(placed)
    completionBySessionId.set(session.id, placed.endUtcMs)
    pending.delete(session.id)
  }
  replacements.sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))
  return {
    version: 'learn-v2.session-reflow.v1',
    replacements,
    replacedSessionIds: replacementSessions.map(row => row.id).sort(),
    preservedSessionIds: preserved.map(row => row.id).sort(),
  }
}

function addMinutesToTime(value: string, minutes: number) {
  const parsed = parseTime(value, 'Availability end').totalMinutes + minutes
  if (parsed >= 24 * 60) return null
  return `${String(Math.floor(parsed / 60)).padStart(2, '0')}:${String(parsed % 60).padStart(2, '0')}`
}

function smallestAlternatives(input: StudyPlanSchedulingInput, requiredMinutes: number, totalAvailableMinutes: number, usableMinutes: number, fallbackCompletionDate: string) {
  const alternatives: ScheduleAlternative[] = [{ code: 'extend_deadline', earliestCompletionLocalDate: fallbackCompletionDate }]
  let bestAvailability: Extract<ScheduleAlternative, { code: 'add_availability' }> | null = null
  for (const [windowIndex, window] of input.availability.entries()) {
    for (let added = MIN_SESSION_MINUTES; added <= 12 * 60; added += MIN_SESSION_MINUTES) {
      const end = addMinutesToTime(window.end, added)
      if (!end) break
      const availability = input.availability.map((candidate, index) => index === windowIndex ? { ...candidate, end } : candidate)
      try {
        const result = scheduleStudyPlanInternal({ ...input, availability }, false)
        if (result.status !== 'feasible') continue
        const candidate = {
          code: 'add_availability' as const,
          additionalMinutes: result.capacity.totalAvailableMinutes - totalAvailableMinutes,
          weekday: window.weekday,
          windowStart: window.start,
          minutesPerOccurrence: added,
        }
        if (!bestAvailability || candidate.additionalMinutes < bestAvailability.additionalMinutes
          || (candidate.additionalMinutes === bestAvailability.additionalMinutes && candidate.minutesPerOccurrence < bestAvailability.minutesPerOccurrence)
          || (candidate.additionalMinutes === bestAvailability.additionalMinutes && candidate.minutesPerOccurrence === bestAvailability.minutesPerOccurrence && candidate.weekday < bestAvailability.weekday)
          || (candidate.additionalMinutes === bestAvailability.additionalMinutes && candidate.minutesPerOccurrence === bestAvailability.minutesPerOccurrence && candidate.weekday === bestAvailability.weekday && candidate.windowStart.localeCompare(bestAvailability.windowStart) < 0)) bestAvailability = candidate
        break
      }
      catch {
        break
      }
    }
  }
  if (bestAvailability) alternatives.push(bestAvailability)
  if (input.sessionMinutes > MIN_SESSION_MINUTES
    && scheduleStudyPlanInternal({ ...input, sessionMinutes: MIN_SESSION_MINUTES }, false).status === 'feasible') {
    alternatives.push({ code: 'shorten_sessions_increase_cadence', sessionMinutes: MIN_SESSION_MINUTES })
  }
  const optional = input.objectives.filter(row => row.priority === 'optional_enrichment').sort((a, b) => b.estimatedMinutes - a.estimatedMinutes || b.order - a.order || a.id.localeCompare(b.id))
  const removedIds: string[] = []
  for (const objective of optional) {
    if (input.objectives.some(row => row.prerequisiteIds.includes(objective.id))) continue
    removedIds.push(objective.id)
    const objectives = input.objectives.filter(row => !removedIds.includes(row.id))
    if (objectives.length > 0 && scheduleStudyPlanInternal({ ...input, objectives }, false).status === 'feasible') {
      alternatives.push({ code: 'remove_lower_priority_objectives', objectiveIds: [...removedIds].sort() })
      break
    }
  }
  const missing = Math.max(MIN_SESSION_MINUTES, input.sessionMinutes, requiredMinutes - usableMinutes)
  for (let removed = missing; removed < requiredMinutes; removed += MIN_SESSION_MINUTES) {
    let remaining = removed
    const objectives = [...input.objectives].sort((a, b) => b.order - a.order || b.id.localeCompare(a.id)).map(objective => {
      const reduction = Math.min(remaining, Math.max(0, objective.estimatedMinutes - MIN_SESSION_MINUTES))
      remaining -= reduction
      return { ...objective, estimatedMinutes: objective.estimatedMinutes - reduction }
    })
    if (remaining === 0 && scheduleStudyPlanInternal({ ...input, objectives }, false).status === 'feasible') {
      alternatives.push({ code: 'reduce_depth', minutesToRemove: removed })
      break
    }
  }
  return alternatives
}

export function validateStudyPlanSchedulingInput(input: StudyPlanSchedulingInput) {
  if (input.version !== 'learn-v2.schedule-input.v1') throw new Error('Unsupported scheduling input version')
  assertTimezone(input.timezone)
  if (!Number.isSafeInteger(input.nowUtcMs)) throw new Error('nowUtcMs must be an explicit UTC millisecond instant')
  if (!Number.isSafeInteger(input.sessionMinutes) || input.sessionMinutes < MIN_SESSION_MINUTES || input.sessionMinutes > MAX_SESSION_MINUTES) throw new Error('Session length must be between 15 and 60 whole minutes')
  if (!Number.isSafeInteger(input.minRestMinutes) || input.minRestMinutes < 0 || input.minRestMinutes > 24 * 60) throw new Error('Minimum rest must be a non-negative whole-minute value')
  if (input.availability.length === 0 || input.availability.some(window => !Number.isSafeInteger(window.weekday) || window.weekday < 1 || window.weekday > 7)) throw new Error('Availability must contain valid ISO weekdays')
  if (input.reviewIntervalsDays.some(day => !Number.isSafeInteger(day) || day < 1)) throw new Error('Review intervals must be positive calendar days')
  for (const blackout of input.blackoutDates) parseDate(blackout, 'Blackout date')
  if (input.objectives.length === 0) throw new Error('At least one objective is required')
  const windowsByWeekday = new Map<number, Array<{ start: number, end: number }>>()
  for (const window of input.availability) {
    const start = parseTime(window.start, 'Availability start').totalMinutes
    const end = parseTime(window.end, 'Availability end').totalMinutes
    if (start >= end) throw new Error('Availability window end must be after its start')
    const existing = windowsByWeekday.get(window.weekday) ?? []
    if (existing.some(row => start < row.end && end > row.start)) throw new Error('Availability windows must not overlap')
    existing.push({ start, end })
    windowsByWeekday.set(window.weekday, existing)
  }
  const startDate = parseDate(input.startLocalDate, 'Start date')
  const targetDate = input.targetLocalDate ? parseDate(input.targetLocalDate, 'Target date') : null
  if (targetDate && targetDate.compare(startDate) < 0) throw new Error('Target date must not precede the start date')
  return { startDate, targetDate, horizonEnd: targetDate ?? startDate.add({ days: MAX_PLANNING_DAYS - 1 }) }
}

function scheduleStudyPlanInternal(input: StudyPlanSchedulingInput, includeAlternatives: boolean): StudyPlanScheduleResult {
  const { startDate, targetDate, horizonEnd } = validateStudyPlanSchedulingInput(input)
  const { segments, buffers, totalAvailableMinutes, usableMinutesAfterBuffer } = planningSegments(input, horizonEnd)
  const objectives = sortedObjectives(input)
  const placements: StudyPlacement[] = []
  const completionByObjective = new Map<string, StudyPlacement>()
  const objectiveById = new Map(objectives.map(objective => [objective.id, objective]))
  const retainedKeys = new Set<string>()
  let failed = false
  for (const retained of [...input.retainedReviews].sort((a, b) => a.independentLocalDate.localeCompare(b.independentLocalDate) || a.objectiveId.localeCompare(b.objectiveId))) {
    const objective = objectiveById.get(retained.objectiveId)
    if (!objective) throw new Error('Retained review objective is invalid')
    parseDate(retained.independentLocalDate, 'Retained review independent date')
    const key = `${retained.objectiveId}:${retained.independentLocalDate}`
    if (retainedKeys.has(key)) throw new Error('Retained review identities must be unique')
    retainedKeys.add(key)
    const durationMinutes = retained.durationMinutes ?? MIN_SESSION_MINUTES
    if (!Number.isSafeInteger(durationMinutes) || durationMinutes < MIN_SESSION_MINUTES || durationMinutes > MAX_SESSION_MINUTES) throw new Error('Retained review duration is invalid')
    const placed = placeTask({ id: `retained-review:${key}`, kind: 'retained_review', objectiveId: retained.objectiveId, objectiveOrder: objective.order, durationMinutes, earliestLocalDate: addDays(retained.independentLocalDate, 7), priority: 'overdue_retained_review' }, segments, placements, input)
    if (!placed) failed = true
  }

  const learningPriority = new Map<SchedulingPriority, number>([['prerequisite_remediation', 0], ['new_learning', 1], ['optional_enrichment', 2]])
  const chunksByObjective = new Map(objectives.map(objective => [objective.id, splitDuration(objective.estimatedMinutes, input.sessionMinutes)]))
  const nextChunk = new Map(objectives.map(objective => [objective.id, 0]))
  const lastByObjective = new Map<string, StudyPlacement>()
  while (!failed && completionByObjective.size < objectives.length) {
    const ready = objectives.filter(objective => !completionByObjective.has(objective.id)
      && objective.prerequisiteIds.every(id => completionByObjective.has(id)))
      .sort((a, b) => learningPriority.get(a.priority)! - learningPriority.get(b.priority)! || a.order - b.order || a.id.localeCompare(b.id))
    if (ready.length === 0) throw new Error('Objective prerequisite graph must be acyclic')
    for (const objective of ready) {
      const chunks = chunksByObjective.get(objective.id)!
      const index = nextChunk.get(objective.id)!
      const prerequisiteCompletion = objective.prerequisiteIds.map(id => completionByObjective.get(id)!).sort((a, b) => b.endUtcMs - a.endUtcMs)[0]
      const last = lastByObjective.get(objective.id)
      const priorEnd = Math.max(prerequisiteCompletion?.endUtcMs ?? Number.NEGATIVE_INFINITY, last?.endUtcMs ?? Number.NEGATIVE_INFINITY)
      const placed = placeTask({ id: `learning:${objective.id}:${index + 1}`, kind: 'learning', objectiveId: objective.id, objectiveOrder: objective.order, durationMinutes: chunks[index]!, earliestLocalDate: prerequisiteCompletion?.localDate ?? input.startLocalDate, earliestUtcMs: Number.isFinite(priorEnd) ? priorEnd : undefined, priority: objective.priority }, segments, placements, input)
      if (!placed) { failed = true; break }
      lastByObjective.set(objective.id, placed)
      nextChunk.set(objective.id, index + 1)
      if (index + 1 === chunks.length) {
        completionByObjective.set(objective.id, placed)
        for (const days of [...new Set(input.reviewIntervalsDays)].sort((a, b) => a - b)) {
          const review = placeTask({ id: `review:${objective.id}:${days}`, kind: 'review', objectiveId: objective.id, objectiveOrder: objective.order, durationMinutes: MIN_SESSION_MINUTES, earliestLocalDate: addDays(placed.localDate, days), priority: 'due_review' }, segments, placements, input)
          if (!review) { failed = true; break }
        }
      }
      if (failed) break
    }
  }

  const requiredMinutes = objectives.reduce((sum, row) => sum + row.estimatedMinutes, 0)
    + objectives.length * new Set(input.reviewIntervalsDays).size * MIN_SESSION_MINUTES
    + input.retainedReviews.reduce((sum, row) => sum + (row.durationMinutes ?? MIN_SESSION_MINUTES), 0)
  placements.sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))
  const earliestCompletionLocalDate = placements.at(-1)?.localDate ?? null
  const dayCount = targetDate ? targetDate.compare(startDate) + 1 : 0
  const finalBufferStart = targetDate ? startDate.add({ days: Math.floor(dayCount * 0.9) }).toString() : null
  const hasFinalBuffer = !targetDate || buffers.some(block => block.localDate >= finalBufferStart! && (block.endUtcMs - block.startUtcMs) / MINUTE_MS >= input.sessionMinutes)
  const feasible = !failed && placements.length > 0 && requiredMinutes <= usableMinutesAfterBuffer && hasFinalBuffer
  const effectiveSegments = targetDate || !earliestCompletionLocalDate ? segments : segments.filter(segment => segment.localDate <= earliestCompletionLocalDate)
  const effectiveBuffers = targetDate || !earliestCompletionLocalDate ? buffers : buffers.filter(block => block.localDate <= earliestCompletionLocalDate)
  const effectiveCapacity = targetDate || !earliestCompletionLocalDate
    ? { totalAvailableMinutes, usableMinutesAfterBuffer }
    : capacityForSegments(effectiveSegments)
  const reservedBufferMinutes = effectiveCapacity.totalAvailableMinutes - effectiveCapacity.usableMinutesAfterBuffer
  const unallocatedMinutes = Math.max(0, effectiveCapacity.usableMinutesAfterBuffer - requiredMinutes) + reservedBufferMinutes
  const reasonCodes = feasible
    ? ['capacity_available', 'prerequisites_ordered', 'reviews_spaced', 'buffer_reserved']
    : [...(failed || requiredMinutes > usableMinutesAfterBuffer ? ['insufficient_capacity'] : []), ...(!hasFinalBuffer ? ['final_buffer_missing'] : [])]
  const extension = includeAlternatives && targetDate
    ? scheduleStudyPlanInternal({ ...input, targetLocalDate: null }, false)
    : null
  const fallbackCompletionDate = extension?.status === 'feasible'
    ? extension.earliestCompletionLocalDate!
    : earliestCompletionLocalDate ?? startDate.add({ days: MAX_PLANNING_DAYS - 1 }).toString()
  return {
    version: LEARN_V2_SCHEDULER_VERSION,
    status: feasible ? 'feasible' : 'infeasible',
    timezone: input.timezone,
    placements,
    bufferBlocks: effectiveBuffers,
    earliestCompletionLocalDate,
    capacity: { requiredMinutes, ...effectiveCapacity, reservedBufferMinutes, unallocatedMinutes },
    reasonCodes,
    alternatives: feasible || !includeAlternatives ? [] : smallestAlternatives(input, requiredMinutes, effectiveCapacity.totalAvailableMinutes, effectiveCapacity.usableMinutesAfterBuffer, fallbackCompletionDate),
  }
}

export function scheduleStudyPlan(input: StudyPlanSchedulingInput): StudyPlanScheduleResult {
  return scheduleStudyPlanInternal(input, true)
}

export function reflowFutureIncomplete(input: ReflowInput): ReflowResult {
  if (input.version !== 'learn-v2.reflow-input.v1') throw new Error('Unsupported reflow input version')
  if (!Number.isSafeInteger(input.nowUtcMs)) throw new Error('nowUtcMs must be an explicit UTC millisecond instant')
  const priorityOrder = new Map<SchedulingPriority, number>([
    ['overdue_retained_review', 0],
    ['prerequisite_remediation', 1],
    ['due_review', 2],
    ['new_learning', 3],
    ['optional_enrichment', 4],
  ])
  const validStatuses = new Set(['planned', 'ready', 'in_progress', 'completed', 'missed', 'cancelled', 'blocked', 'generation_failed', 'needs_reschedule'])
  if (new Set(input.sessions.map(row => row.id)).size !== input.sessions.length || input.sessions.some(row => !row.id.trim())) throw new Error('Reflow session ids must be unique and non-empty')
  if (input.sessions.some(row => !Number.isSafeInteger(row.startsAtUtcMs) || !Number.isSafeInteger(row.objectiveOrder) || !priorityOrder.has(row.priority) || !validStatuses.has(row.status))) throw new Error('Reflow session fields must be valid')
  const movableStates = new Set(['planned', 'ready', 'needs_reschedule'])
  const stable = [...input.sessions].sort((a, b) => a.startsAtUtcMs - b.startsAtUtcMs || a.objectiveOrder - b.objectiveOrder || a.id.localeCompare(b.id))
  const changed = stable.filter(row => row.moveRequested && row.startsAtUtcMs > input.nowUtcMs && movableStates.has(row.status))
    .sort((a, b) => priorityOrder.get(a.priority)! - priorityOrder.get(b.priority)! || a.objectiveOrder - b.objectiveOrder || a.id.localeCompare(b.id))
  const changedIds = new Set(changed.map(row => row.id))
  return {
    version: 'learn-v2.reflow.v1',
    changedSessionIds: changed.map(row => row.id),
    preservedSessionIds: stable.filter(row => !changedIds.has(row.id)).map(row => row.id),
  }
}

const schedulingIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/, 'Invalid scheduling identifier')
const schedulingDigestSchema = z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/, 'Invalid proof digest')
const schedulingTimestampSchema = z.number().int().min(0).max(8_640_000_000_000_000)
const schedulingDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const schedulingTimeSchema = z.string().regex(/^\d{2}:\d{2}$/)
const schedulingCodeSchema = z.string().regex(/^[a-z0-9][a-z0-9_:-]{0,95}$/)
const schedulingMasteryStateSchema = z.enum([
  'unseen',
  'learning',
  'guided',
  'independent',
  'retained',
  'needs_review',
  'blocked',
  'provisionally_known',
])

export const learnCalibrationProofSchema = z.strictObject({
  attemptId: schedulingIdSchema,
  blueprintRevisionId: schedulingIdSchema,
  objectiveId: schedulingIdSchema,
  proofDigest: schedulingDigestSchema,
  completedCalibrationItemCount: z.number().int().min(0).max(64),
  scorePercent: z.number().finite().min(0).max(100),
  serverScored: z.boolean(),
  coversAssessmentContract: z.boolean(),
  assisted: z.union([z.boolean(), z.literal('unknown')]),
  priorExposure: z.enum(['unexposed', 'exposed', 'unknown']),
  validityStatus: z.enum(['valid', 'excluded', 'unknown']),
  acceptedT0EvidenceCurrent: z.boolean(),
  rubricMatchesCurrent: z.boolean(),
  acceptedAtUtcMs: schedulingTimestampSchema,
})

export const learnObjectiveWorkloadInputSchema = z.strictObject({
  objectiveId: schedulingIdSchema,
  blueprintRevisionId: schedulingIdSchema,
  storedEstimateMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(480).nullable().optional(),
  preferredSessionMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES),
  asOfUtcMs: schedulingTimestampSchema,
  masteryState: schedulingMasteryStateSchema,
  schedulingPriorityHint: z.enum(['normal', 'deprioritized', 'remediation']).default('normal'),
  hasProvenIndependentOrRetained: z.boolean().default(false),
  hasStartedOrdinaryLearning: z.boolean().default(false),
  completedLearningMinutesInBlueprint: z.number().int().min(0).max(10_000).default(0),
  hasRevokingOutcome: z.boolean().default(false),
  calibrationProof: learnCalibrationProofSchema.nullable().default(null),
})

export const learnObjectiveWorkloadResultSchema = z.strictObject({
  policyVersion: z.literal(LEARN_V2_CALIBRATION_WORKLOAD_VERSION),
  objectiveId: schedulingIdSchema,
  blueprintRevisionId: schedulingIdSchema,
  originalEstimatedMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(480),
  effectiveMinutes: z.number().int().min(0).max(480),
  treatment: z.enum(['standard', 'calibration_compact']),
  priority: z.enum(['prerequisite_remediation', 'new_learning', 'optional_enrichment']),
  supersededByMastery: z.boolean(),
  supportingAttemptId: schedulingIdSchema.nullable(),
  proofDigest: schedulingDigestSchema.nullable(),
  expiresAtUtcMs: schedulingTimestampSchema.nullable(),
  delayedCheckDurationMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES),
  reasonCodes: z.array(schedulingCodeSchema).max(16),
})

export type LearnCalibrationProof = z.input<typeof learnCalibrationProofSchema>
export type LearnObjectiveWorkloadInput = z.input<typeof learnObjectiveWorkloadInputSchema>
export type LearnObjectiveWorkloadResult = z.infer<typeof learnObjectiveWorkloadResultSchema>

export function deriveDelayedCheckBudgetMinutes(storedEstimateMinutes?: number | null): number {
  const baseline = storedEstimateMinutes ?? LEARN_V2_DELAYED_CHECK_DEFAULT_MINUTES
  if (!Number.isFinite(baseline)) return LEARN_V2_DELAYED_CHECK_DEFAULT_MINUTES
  return Math.max(MIN_SESSION_MINUTES, Math.min(MAX_SESSION_MINUTES, Math.trunc(baseline)))
}

export function deriveCalibrationRestorationMinutes(
  originalEstimatedMinutes: number,
  completedLearningMinutesInBlueprint: number,
): number {
  if (!Number.isSafeInteger(originalEstimatedMinutes) || originalEstimatedMinutes < MIN_SESSION_MINUTES) {
    throw new Error('Original estimated minutes must be at least 15 whole minutes')
  }
  if (!Number.isSafeInteger(completedLearningMinutesInBlueprint) || completedLearningMinutesInBlueprint < 0) {
    throw new Error('Completed learning minutes must be a non-negative integer')
  }
  return Math.max(MIN_SESSION_MINUTES, originalEstimatedMinutes - completedLearningMinutesInBlueprint)
}

export function deriveObjectiveWorkload(input: LearnObjectiveWorkloadInput): LearnObjectiveWorkloadResult {
  const value = learnObjectiveWorkloadInputSchema.parse(input)
  const originalEstimatedMinutes = Math.max(
    MIN_SESSION_MINUTES,
    value.storedEstimateMinutes ?? value.preferredSessionMinutes,
  )
  const delayedCheckDurationMinutes = deriveDelayedCheckBudgetMinutes(value.storedEstimateMinutes)

  // Proven independent/retained mastery supersedes calibration and leaves zero teaching budget.
  if (value.hasProvenIndependentOrRetained && (value.masteryState === 'independent' || value.masteryState === 'retained')) {
    return learnObjectiveWorkloadResultSchema.parse({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      objectiveId: value.objectiveId,
      blueprintRevisionId: value.blueprintRevisionId,
      originalEstimatedMinutes,
      effectiveMinutes: 0,
      treatment: 'standard',
      priority: 'new_learning',
      supersededByMastery: true,
      supportingAttemptId: null,
      proofDigest: null,
      expiresAtUtcMs: null,
      delayedCheckDurationMinutes,
      reasonCodes: ['mastery_supersedes_calibration'],
    })
  }

  // Failed application, eligible delayed failure, or assisted compact outcome revokes credit
  // and restores remaining uncompleted learning minutes at remediation priority.
  if (value.hasRevokingOutcome) {
    return learnObjectiveWorkloadResultSchema.parse({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      objectiveId: value.objectiveId,
      blueprintRevisionId: value.blueprintRevisionId,
      originalEstimatedMinutes,
      effectiveMinutes: deriveCalibrationRestorationMinutes(
        originalEstimatedMinutes,
        value.completedLearningMinutesInBlueprint,
      ),
      treatment: 'standard',
      priority: 'prerequisite_remediation',
      supersededByMastery: false,
      supportingAttemptId: null,
      proofDigest: null,
      expiresAtUtcMs: null,
      delayedCheckDurationMinutes,
      reasonCodes: ['calibration_credit_revoked_restored'],
    })
  }

  const nonQualifyingReasons: string[] = []
  if (value.masteryState !== 'provisionally_known') nonQualifyingReasons.push('mastery_state_not_provisional')
  if (value.schedulingPriorityHint === 'remediation') nonQualifyingReasons.push('scheduling_priority_remediation')
  if (value.hasStartedOrdinaryLearning) nonQualifyingReasons.push('ordinary_teaching_already_started')

  const proof = value.calibrationProof
  if (!proof) {
    nonQualifyingReasons.push('calibration_proof_missing')
  }
  else {
    if (proof.blueprintRevisionId !== value.blueprintRevisionId || proof.objectiveId !== value.objectiveId) {
      nonQualifyingReasons.push('calibration_scope_mismatch')
    }
    if (
      proof.completedCalibrationItemCount < LEARN_V2_CALIBRATION_MIN_ITEMS
      || proof.completedCalibrationItemCount > LEARN_V2_CALIBRATION_MAX_ITEMS
    ) {
      nonQualifyingReasons.push('calibration_item_count_invalid')
    }
    if (!proof.serverScored || !proof.coversAssessmentContract) {
      nonQualifyingReasons.push('calibration_contract_unverified')
    }
    if (proof.scorePercent < LEARN_V2_CALIBRATION_MASTERY_THRESHOLD) {
      nonQualifyingReasons.push('calibration_score_below_threshold')
    }
    if (proof.assisted !== false) {
      nonQualifyingReasons.push('calibration_assisted_or_unknown')
    }
    if (proof.priorExposure !== 'unexposed') {
      nonQualifyingReasons.push('calibration_prior_exposure')
    }
    if (proof.validityStatus !== 'valid') {
      nonQualifyingReasons.push('calibration_validity_not_valid')
    }
    if (!proof.acceptedT0EvidenceCurrent || !proof.rubricMatchesCurrent) {
      nonQualifyingReasons.push('calibration_evidence_or_rubric_changed')
    }
    const expiresAtUtcMs = proof.acceptedAtUtcMs + LEARN_V2_CALIBRATION_CREDIT_TTL_MS
    if (value.asOfUtcMs >= expiresAtUtcMs) {
      nonQualifyingReasons.push('calibration_credit_expired')
    }
  }

  if (nonQualifyingReasons.length === 0 && proof !== null) {
    const expiresAtUtcMs = proof.acceptedAtUtcMs + LEARN_V2_CALIBRATION_CREDIT_TTL_MS
    return learnObjectiveWorkloadResultSchema.parse({
      policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
      objectiveId: value.objectiveId,
      blueprintRevisionId: value.blueprintRevisionId,
      originalEstimatedMinutes,
      effectiveMinutes: Math.min(originalEstimatedMinutes, LEARN_V2_CALIBRATION_COMPACT_MINUTES),
      treatment: 'calibration_compact',
      priority: 'new_learning',
      supersededByMastery: false,
      supportingAttemptId: proof.attemptId,
      proofDigest: proof.proofDigest,
      expiresAtUtcMs,
      delayedCheckDurationMinutes,
      reasonCodes: ['calibration_compact_qualified'],
    })
  }

  const remainingMinutes = value.completedLearningMinutesInBlueprint > 0
    ? deriveCalibrationRestorationMinutes(originalEstimatedMinutes, value.completedLearningMinutesInBlueprint)
    : originalEstimatedMinutes

  return learnObjectiveWorkloadResultSchema.parse({
    policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    objectiveId: value.objectiveId,
    blueprintRevisionId: value.blueprintRevisionId,
    originalEstimatedMinutes,
    effectiveMinutes: remainingMinutes,
    treatment: 'standard',
    priority: value.schedulingPriorityHint === 'remediation' ? 'prerequisite_remediation' : 'new_learning',
    supersededByMastery: false,
    supportingAttemptId: null,
    proofDigest: null,
    expiresAtUtcMs: null,
    delayedCheckDurationMinutes,
    reasonCodes: [...new Set(nonQualifyingReasons)],
  })
}

export type PlacementKindV2 = PlacementKind | 'contingent_delayed_reservation'
export type ObligationKindV2 = 'learning' | 'review' | 'earned_retained_review' | 'contingent_delayed_reservation'

export const learnObjectiveSchedulePinV2Schema = z.strictObject({
  id: schedulingIdSchema,
  order: z.number().int().min(0).max(14),
  originalEstimatedMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(480),
  effectiveMinutes: z.number().int().min(0).max(480),
  treatment: z.enum(['standard', 'calibration_compact']),
  supersededByMastery: z.boolean().default(false),
  supportingAttemptId: schedulingIdSchema.nullable(),
  proofDigest: schedulingDigestSchema.nullable(),
  expiresAtUtcMs: schedulingTimestampSchema.nullable(),
  workloadPolicyVersion: z.literal(LEARN_V2_CALIBRATION_WORKLOAD_VERSION),
  prerequisiteIds: z.array(schedulingIdSchema).max(14),
  priority: z.enum(['prerequisite_remediation', 'new_learning', 'optional_enrichment']),
  delayedCheckDurationMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES).optional(),
})

function assertObjectiveSchedulePinV2(objective: z.output<typeof learnObjectiveSchedulePinV2Schema>) {
  if (!objective.supersededByMastery && objective.effectiveMinutes < MIN_SESSION_MINUTES) {
    throw new Error('Zero teaching budget requires proven mastery, never calibration alone')
  }
  if (objective.treatment === 'calibration_compact') {
    if (objective.supersededByMastery) {
      throw new Error('Superseded mastery cannot also use compact calibration treatment')
    }
    if (objective.effectiveMinutes !== LEARN_V2_CALIBRATION_COMPACT_MINUTES) {
      throw new Error('Compact calibration treatment must use the 15-minute budget')
    }
    if (!objective.supportingAttemptId || !objective.proofDigest || objective.expiresAtUtcMs === null) {
      throw new Error('Compact calibration treatment requires supporting attempt, digest, and expiry pins')
    }
  }
}

export const studyPlanSchedulingInputV2Schema = z.strictObject({
  version: z.literal(LEARN_V2_SCHEDULE_INPUT_V2_VERSION),
  nowUtcMs: schedulingTimestampSchema,
  timezone: z.string().min(1).max(100),
  startLocalDate: schedulingDateSchema,
  targetLocalDate: schedulingDateSchema.nullable(),
  sessionMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES),
  minRestMinutes: z.number().int().min(0).max(24 * 60),
  availability: z.array(z.strictObject({
    weekday: z.number().int().min(1).max(7),
    start: schedulingTimeSchema,
    end: schedulingTimeSchema,
  })).min(1).max(49),
  blackoutDates: z.array(schedulingDateSchema).max(365),
  reviewIntervalsDays: z.array(z.number().int().min(1).max(365)).max(16),
  objectives: z.array(learnObjectiveSchedulePinV2Schema).min(1).max(15),
  // Earned retained reviews have a verified real firstIndependentLocalDate anchor; calibration never creates them.
  retainedReviews: z.array(z.strictObject({
    objectiveId: schedulingIdSchema,
    independentLocalDate: schedulingDateSchema,
    durationMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES).optional(),
  })).max(30),
  // Contingent delayed obligations reserve future capacity against projected completion; they grant no eligibility.
  contingentDelayedObligations: z.array(z.strictObject({
    objectiveId: schedulingIdSchema,
    horizonDays: z.number().int().min(7).max(60).default(7),
    durationMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(MAX_SESSION_MINUTES).optional(),
  })).max(15).default([]),
})

export type StudyPlanSchedulingInputV2 = z.input<typeof studyPlanSchedulingInputV2Schema>
export type ObjectiveWorkloadPinV2 = z.output<typeof learnObjectiveSchedulePinV2Schema>

export type StudyPlacementV2 = {
  id: string
  kind: PlacementKindV2
  obligationKind: ObligationKindV2
  grantsEligibility: boolean
  objectiveId: string
  startUtcMs: number
  endUtcMs: number
  localDate: string
  offsetMinutes: number
  priority: SchedulingPriority
  adjustment?: ScheduleAdjustment
  workloadTreatment?: LearnWorkloadTreatment
  originalEstimatedMinutes?: number
  effectiveMinutes?: number
  workloadExpiresAtUtcMs?: number | null
}

export type StudyPlanScheduleResultV2 = {
  version: typeof LEARN_V2_SCHEDULER_V2_VERSION
  status: 'feasible' | 'infeasible'
  timezone: string
  placements: StudyPlacementV2[]
  bufferBlocks: BufferBlock[]
  earliestCompletionLocalDate: string | null
  capacity: {
    requiredMinutes: number
    totalAvailableMinutes: number
    usableMinutesAfterBuffer: number
    reservedBufferMinutes: number
    unallocatedMinutes: number
  }
  workloadPins: ObjectiveWorkloadPinV2[]
  droppedExpiredCompactObjectiveIds: string[]
  reconciledContingentObjectiveIds: string[]
  reasonCodes: string[]
  alternatives: ScheduleAlternative[]
}

function toV1BaseInput(input: z.output<typeof studyPlanSchedulingInputV2Schema>): StudyPlanSchedulingInput {
  return {
    version: 'learn-v2.schedule-input.v1',
    nowUtcMs: input.nowUtcMs,
    timezone: input.timezone,
    startLocalDate: input.startLocalDate,
    targetLocalDate: input.targetLocalDate,
    sessionMinutes: input.sessionMinutes,
    minRestMinutes: input.minRestMinutes,
    availability: input.availability,
    blackoutDates: input.blackoutDates,
    reviewIntervalsDays: input.reviewIntervalsDays,
    objectives: input.objectives.map(objective => ({
      id: objective.id,
      order: objective.order,
      estimatedMinutes: Math.max(MIN_SESSION_MINUTES, objective.effectiveMinutes),
      prerequisiteIds: objective.prerequisiteIds,
      priority: objective.priority,
    })),
    retainedReviews: input.retainedReviews,
  }
}

function sortObjectivesV2(objectives: readonly ObjectiveWorkloadPinV2[]): ObjectiveWorkloadPinV2[] {
  const byId = new Map(objectives.map(objective => [objective.id, objective]))
  if (byId.size !== objectives.length || objectives.some(objective => !objective.id.trim())) {
    throw new Error('Objective ids must be unique and non-empty')
  }
  for (const objective of objectives) {
    for (const prerequisiteId of objective.prerequisiteIds) {
      if (!byId.has(prerequisiteId) || prerequisiteId === objective.id) {
        throw new Error('Objective prerequisite is invalid')
      }
    }
  }
  const pending = new Set(byId.keys())
  const result: ObjectiveWorkloadPinV2[] = []
  while (pending.size > 0) {
    const ready = [...pending]
      .map(id => byId.get(id)!)
      .filter(row => row.prerequisiteIds.every(id => !pending.has(id)))
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    if (ready.length === 0) throw new Error('Objective prerequisite graph must be acyclic')
    for (const objective of ready) {
      result.push(objective)
      pending.delete(objective.id)
    }
  }
  return result
}

function placeTaskV2(
  task: {
    id: string
    kind: PlacementKindV2
    obligationKind: ObligationKindV2
    grantsEligibility: boolean
    objectiveId: string
    durationMinutes: number
    earliestLocalDate: string
    earliestUtcMs?: number
    priority: SchedulingPriority
    workloadTreatment?: LearnWorkloadTreatment
    originalEstimatedMinutes?: number
    effectiveMinutes?: number
    workloadExpiresAtUtcMs?: number | null
  },
  segments: Segment[],
  placements: StudyPlacementV2[],
  baseInput: StudyPlanSchedulingInput,
): StudyPlacementV2 | null {
  for (const segment of segments) {
    if (segment.localDate < task.earliestLocalDate) continue
    const restMs = baseInput.minRestMinutes * MINUTE_MS
    let startMs = Math.max(segment.startMs, baseInput.nowUtcMs, task.earliestUtcMs ?? Number.NEGATIVE_INFINITY)
    const occupied = [...placements].sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))
    for (const existing of occupied) {
      if (existing.endUtcMs + restMs <= startMs) continue
      if (startMs + task.durationMinutes * MINUTE_MS <= existing.startUtcMs - restMs) break
      startMs = Math.max(startMs, existing.endUtcMs + restMs)
    }
    const endMs = startMs + task.durationMinutes * MINUTE_MS
    if (endMs > segment.usableEndMs) continue
    const placement: StudyPlacementV2 = {
      id: task.id,
      kind: task.kind,
      obligationKind: task.obligationKind,
      grantsEligibility: task.grantsEligibility,
      objectiveId: task.objectiveId,
      startUtcMs: startMs,
      endUtcMs: endMs,
      localDate: segment.localDate,
      offsetMinutes: offsetAt(startMs, baseInput.timezone),
      priority: task.priority,
      ...(startMs === segment.startMs && segment.startAdjustment ? { adjustment: segment.startAdjustment } : {}),
      ...(task.workloadTreatment ? { workloadTreatment: task.workloadTreatment } : {}),
      ...(task.originalEstimatedMinutes !== undefined ? { originalEstimatedMinutes: task.originalEstimatedMinutes } : {}),
      ...(task.effectiveMinutes !== undefined ? { effectiveMinutes: task.effectiveMinutes } : {}),
      ...(task.workloadExpiresAtUtcMs !== undefined ? { workloadExpiresAtUtcMs: task.workloadExpiresAtUtcMs } : {}),
    }
    placements.push(placement)
    return placement
  }
  return null
}

function runSingleSchedulePassV2(
  parsed: z.output<typeof studyPlanSchedulingInputV2Schema>,
  activeObjectives: readonly ObjectiveWorkloadPinV2[],
  includeAlternatives: boolean,
  droppedExpiredCompactObjectiveIds: readonly string[],
): StudyPlanScheduleResultV2 {
  const baseInput = toV1BaseInput({ ...parsed, objectives: [...activeObjectives] })
  const { startDate, targetDate, horizonEnd } = validateStudyPlanSchedulingInput(baseInput)
  const { segments, buffers, totalAvailableMinutes, usableMinutesAfterBuffer } = planningSegments(baseInput, horizonEnd)
  const objectives = sortObjectivesV2(activeObjectives)
  const objectiveById = new Map(objectives.map(objective => [objective.id, objective]))
  const placements: StudyPlacementV2[] = []
  const completionByObjective = new Map<string, { localDate: string, endUtcMs: number }>()
  const retainedObjectiveIds = new Set<string>()
  const retainedKeys = new Set<string>()
  let failed = false
  let retainedCapacityFailed = false
  let contingentCapacityFailed = false

  // 1. Place earned retained reviews first (strictly anchored on real firstIndependentLocalDate).
  for (const retained of [...parsed.retainedReviews].sort((a, b) => a.independentLocalDate.localeCompare(b.independentLocalDate) || a.objectiveId.localeCompare(b.objectiveId))) {
    const objective = objectiveById.get(retained.objectiveId)
    if (!objective) throw new Error('Retained review objective is invalid')
    parseDate(retained.independentLocalDate, 'Retained review independent date')
    const key = `${retained.objectiveId}:${retained.independentLocalDate}`
    if (retainedKeys.has(key)) throw new Error('Retained review identities must be unique')
    retainedKeys.add(key)
    retainedObjectiveIds.add(retained.objectiveId)
    const durationMinutes = retained.durationMinutes
      ?? objective.delayedCheckDurationMinutes
      ?? deriveDelayedCheckBudgetMinutes(objective.originalEstimatedMinutes)
    const placed = placeTaskV2({
      id: `retained-review:${key}`,
      kind: 'retained_review',
      obligationKind: 'earned_retained_review',
      grantsEligibility: true,
      objectiveId: retained.objectiveId,
      durationMinutes,
      earliestLocalDate: addDays(retained.independentLocalDate, 7),
      priority: 'overdue_retained_review',
    }, segments, placements, baseInput)
    if (!placed) {
      failed = true
      retainedCapacityFailed = true
    }
  }

  // Reconcile contingent delayed obligations against already-earned retained reviews so none are duplicated.
  const contingentByObjective = new Map<string, { horizonDays: number, durationMinutes: number }>()
  const seenContingentObjectiveIds = new Set<string>()
  const reconciledContingentObjectiveIds: string[] = []
  for (const contingent of parsed.contingentDelayedObligations) {
    const objective = objectiveById.get(contingent.objectiveId)
    if (!objective) throw new Error('Contingent delayed obligation objective is invalid')
    if (seenContingentObjectiveIds.has(contingent.objectiveId)) {
      throw new Error('Contingent delayed obligation identities must be unique')
    }
    seenContingentObjectiveIds.add(contingent.objectiveId)
    if (retainedObjectiveIds.has(contingent.objectiveId) || (objective.supersededByMastery && objective.effectiveMinutes === 0)) {
      reconciledContingentObjectiveIds.push(contingent.objectiveId)
      continue
    }
    contingentByObjective.set(contingent.objectiveId, {
      horizonDays: contingent.horizonDays,
      durationMinutes: contingent.durationMinutes
        ?? objective.delayedCheckDurationMinutes
        ?? deriveDelayedCheckBudgetMinutes(objective.originalEstimatedMinutes),
    })
  }
  reconciledContingentObjectiveIds.sort()

  // 2. Place learning, reviews, and contingent delayed capacity reservations.
  const learningPriority = new Map<SchedulingPriority, number>([
    ['prerequisite_remediation', 0],
    ['new_learning', 1],
    ['optional_enrichment', 2],
  ])
  const chunksByObjective = new Map<string, number[]>()
  for (const objective of objectives) {
    if (objective.supersededByMastery && objective.effectiveMinutes === 0) {
      chunksByObjective.set(objective.id, [])
      completionByObjective.set(objective.id, { localDate: parsed.startLocalDate, endUtcMs: parsed.nowUtcMs })
    }
    else {
      chunksByObjective.set(objective.id, splitDuration(objective.effectiveMinutes, parsed.sessionMinutes))
    }
  }
  const nextChunk = new Map(objectives.map(objective => [objective.id, 0]))
  const lastByObjective = new Map<string, StudyPlacementV2>()
  const uniqueReviewIntervals = [...new Set(parsed.reviewIntervalsDays)].sort((a, b) => a - b)

  while (!failed && completionByObjective.size < objectives.length) {
    const ready = objectives
      .filter(objective => !completionByObjective.has(objective.id)
        && objective.prerequisiteIds.every(id => completionByObjective.has(id)))
      .sort((a, b) => learningPriority.get(a.priority)! - learningPriority.get(b.priority)! || a.order - b.order || a.id.localeCompare(b.id))
    if (ready.length === 0) throw new Error('Objective prerequisite graph must be acyclic')

    for (const objective of ready) {
      const chunks = chunksByObjective.get(objective.id)!
      const index = nextChunk.get(objective.id)!
      const prerequisiteCompletion = objective.prerequisiteIds
        .map(id => completionByObjective.get(id)!)
        .sort((a, b) => b.endUtcMs - a.endUtcMs)[0]
      const last = lastByObjective.get(objective.id)
      const priorEnd = Math.max(
        prerequisiteCompletion?.endUtcMs ?? Number.NEGATIVE_INFINITY,
        last?.endUtcMs ?? Number.NEGATIVE_INFINITY,
      )
      const placed = placeTaskV2({
        id: `learning:${objective.id}:${index + 1}`,
        kind: 'learning',
        obligationKind: 'learning',
        grantsEligibility: false,
        objectiveId: objective.id,
        durationMinutes: chunks[index]!,
        earliestLocalDate: prerequisiteCompletion?.localDate ?? parsed.startLocalDate,
        earliestUtcMs: Number.isFinite(priorEnd) ? priorEnd : undefined,
        priority: objective.priority,
        workloadTreatment: objective.treatment,
        originalEstimatedMinutes: objective.originalEstimatedMinutes,
        effectiveMinutes: objective.effectiveMinutes,
        workloadExpiresAtUtcMs: objective.expiresAtUtcMs,
      }, segments, placements, baseInput)
      if (!placed) { failed = true; break }

      lastByObjective.set(objective.id, placed)
      nextChunk.set(objective.id, index + 1)

      if (index + 1 === chunks.length) {
        completionByObjective.set(objective.id, { localDate: placed.localDate, endUtcMs: placed.endUtcMs })
        for (const days of uniqueReviewIntervals) {
          const review = placeTaskV2({
            id: `review:${objective.id}:${days}`,
            kind: 'review',
            obligationKind: 'review',
            grantsEligibility: false,
            objectiveId: objective.id,
            durationMinutes: MIN_SESSION_MINUTES,
            earliestLocalDate: addDays(placed.localDate, days),
            priority: 'due_review',
          }, segments, placements, baseInput)
          if (!review) { failed = true; break }
        }
        if (failed) break

        const contingent = contingentByObjective.get(objective.id)
        if (contingent) {
          const reservation = placeTaskV2({
            id: `contingent-delayed:${objective.id}:${contingent.horizonDays}`,
            kind: 'contingent_delayed_reservation',
            obligationKind: 'contingent_delayed_reservation',
            grantsEligibility: false,
            objectiveId: objective.id,
            durationMinutes: contingent.durationMinutes,
            earliestLocalDate: addDays(placed.localDate, contingent.horizonDays),
            priority: 'due_review',
          }, segments, placements, baseInput)
          if (!reservation) {
            failed = true
            contingentCapacityFailed = true
            break
          }
        }
      }
      if (failed) break
    }
  }

  const learningObjectivesCount = objectives.filter(objective => !(objective.supersededByMastery && objective.effectiveMinutes === 0)).length
  const requiredMinutes = objectives.reduce((sum, row) => sum + row.effectiveMinutes, 0)
    + learningObjectivesCount * uniqueReviewIntervals.length * MIN_SESSION_MINUTES
    + parsed.retainedReviews.reduce((sum, row) => {
      const objective = objectiveById.get(row.objectiveId)
      return sum + (row.durationMinutes ?? objective?.delayedCheckDurationMinutes ?? deriveDelayedCheckBudgetMinutes(objective?.originalEstimatedMinutes))
    }, 0)
    + [...contingentByObjective.values()].reduce((sum, row) => sum + row.durationMinutes, 0)

  placements.sort((a, b) => a.startUtcMs - b.startUtcMs || a.id.localeCompare(b.id))
  const earliestCompletionLocalDate = placements.at(-1)?.localDate ?? null
  const dayCount = targetDate ? targetDate.compare(startDate) + 1 : 0
  const finalBufferStart = targetDate ? startDate.add({ days: Math.floor(dayCount * 0.9) }).toString() : null
  const hasFinalBuffer = !targetDate || buffers.some(block => block.localDate >= finalBufferStart! && (block.endUtcMs - block.startUtcMs) / MINUTE_MS >= parsed.sessionMinutes)
  const feasible = !failed && (placements.length > 0 || requiredMinutes === 0) && requiredMinutes <= usableMinutesAfterBuffer && hasFinalBuffer
  const effectiveSegments = targetDate || !earliestCompletionLocalDate ? segments : segments.filter(segment => segment.localDate <= earliestCompletionLocalDate)
  const effectiveBuffers = targetDate || !earliestCompletionLocalDate ? buffers : buffers.filter(block => block.localDate <= earliestCompletionLocalDate)
  const effectiveCapacity = targetDate || !earliestCompletionLocalDate
    ? { totalAvailableMinutes, usableMinutesAfterBuffer }
    : capacityForSegments(effectiveSegments)
  const reservedBufferMinutes = effectiveCapacity.totalAvailableMinutes - effectiveCapacity.usableMinutesAfterBuffer
  const unallocatedMinutes = Math.max(0, effectiveCapacity.usableMinutesAfterBuffer - requiredMinutes) + reservedBufferMinutes

  const reasonCodes = feasible
    ? [
        'capacity_available',
        'prerequisites_ordered',
        'reviews_spaced',
        'buffer_reserved',
        ...(droppedExpiredCompactObjectiveIds.length > 0 ? ['expired_compact_credit_dropped'] : []),
      ]
    : [
        ...(failed || requiredMinutes > usableMinutesAfterBuffer ? ['insufficient_capacity'] : []),
        ...(retainedCapacityFailed ? ['retained_review_capacity_unmet'] : []),
        ...(contingentCapacityFailed ? ['contingent_delayed_capacity_unmet'] : []),
        ...(!hasFinalBuffer ? ['final_buffer_missing'] : []),
        ...(droppedExpiredCompactObjectiveIds.length > 0 ? ['expired_compact_credit_dropped'] : []),
      ]

  const extension = includeAlternatives && targetDate && !feasible
    ? runSingleSchedulePassV2({ ...parsed, targetLocalDate: null }, activeObjectives, false, droppedExpiredCompactObjectiveIds)
    : null
  const fallbackCompletionDate = extension?.status === 'feasible' && extension.earliestCompletionLocalDate
    ? extension.earliestCompletionLocalDate
    : earliestCompletionLocalDate ?? startDate.add({ days: MAX_PLANNING_DAYS - 1 }).toString()

  const alternatives: ScheduleAlternative[] = []
  if (!feasible && includeAlternatives) {
    if (targetDate) {
      alternatives.push({ code: 'extend_deadline', earliestCompletionLocalDate: fallbackCompletionDate })
    }
    let bestAvailability: Extract<ScheduleAlternative, { code: 'add_availability' }> | null = null
    for (const [windowIndex, window] of parsed.availability.entries()) {
      for (let added = MIN_SESSION_MINUTES; added <= 12 * 60; added += MIN_SESSION_MINUTES) {
        const end = addMinutesToTime(window.end, added)
        if (!end) break
        const availability = parsed.availability.map((candidate, index) => index === windowIndex ? { ...candidate, end } : candidate)
        try {
          const probe = runSingleSchedulePassV2({ ...parsed, availability }, activeObjectives, false, droppedExpiredCompactObjectiveIds)
          if (probe.status !== 'feasible') continue
          const candidate = {
            code: 'add_availability' as const,
            additionalMinutes: probe.capacity.totalAvailableMinutes - effectiveCapacity.totalAvailableMinutes,
            weekday: window.weekday,
            windowStart: window.start,
            minutesPerOccurrence: added,
          }
          if (!bestAvailability || candidate.additionalMinutes < bestAvailability.additionalMinutes) {
            bestAvailability = candidate
          }
          break
        }
        catch {
          break
        }
      }
    }
    if (bestAvailability) alternatives.push(bestAvailability)
    if (
      parsed.sessionMinutes > MIN_SESSION_MINUTES
      && runSingleSchedulePassV2({ ...parsed, sessionMinutes: MIN_SESSION_MINUTES }, activeObjectives, false, droppedExpiredCompactObjectiveIds).status === 'feasible'
    ) {
      alternatives.push({ code: 'shorten_sessions_increase_cadence', sessionMinutes: MIN_SESSION_MINUTES })
    }
  }

  return {
    version: LEARN_V2_SCHEDULER_V2_VERSION,
    status: feasible ? 'feasible' : 'infeasible',
    timezone: parsed.timezone,
    placements,
    bufferBlocks: effectiveBuffers,
    earliestCompletionLocalDate,
    capacity: { requiredMinutes, ...effectiveCapacity, reservedBufferMinutes, unallocatedMinutes },
    workloadPins: activeObjectives.map(objective => ({ ...objective })),
    droppedExpiredCompactObjectiveIds: [...droppedExpiredCompactObjectiveIds].sort(),
    reconciledContingentObjectiveIds,
    reasonCodes,
    alternatives,
  }
}

export function scheduleStudyPlanV2(input: StudyPlanSchedulingInputV2): StudyPlanScheduleResultV2 {
  const parsed = studyPlanSchedulingInputV2Schema.parse(input)
  for (const objective of parsed.objectives) assertObjectiveSchedulePinV2(objective)
  let activeObjectives = parsed.objectives.map(objective => ({ ...objective }))
  const droppedExpiredCompactObjectiveIds: string[] = []

  // Monotonically drop any compact credit whose prospective compact start is at or after expiresAtUtcMs.
  // Bounded by activeObjectives.length + 1 (<= 16 passes for the 15-objective ceiling).
  for (let pass = 0; pass <= parsed.objectives.length; pass++) {
    const result = runSingleSchedulePassV2(parsed, activeObjectives, true, droppedExpiredCompactObjectiveIds)
    const expiredIds = new Set<string>()
    for (const objective of activeObjectives) {
      if (objective.treatment !== 'calibration_compact' || objective.expiresAtUtcMs === null) continue
      const compactPlacement = result.placements.find(
        placement => placement.kind === 'learning' && placement.objectiveId === objective.id,
      )
      if (
        (compactPlacement && compactPlacement.startUtcMs >= objective.expiresAtUtcMs)
        || (!compactPlacement && parsed.nowUtcMs >= objective.expiresAtUtcMs)
      ) {
        expiredIds.add(objective.id)
      }
    }

    if (expiredIds.size === 0) {
      return result
    }

    for (const expiredId of expiredIds) {
      droppedExpiredCompactObjectiveIds.push(expiredId)
    }
    activeObjectives = activeObjectives.map((objective) => {
      if (!expiredIds.has(objective.id)) return objective
      return {
        ...objective,
        treatment: 'standard' as const,
        effectiveMinutes: objective.originalEstimatedMinutes,
        supportingAttemptId: null,
        proofDigest: null,
        expiresAtUtcMs: null,
      }
    })
  }

  return runSingleSchedulePassV2(parsed, activeObjectives, true, droppedExpiredCompactObjectiveIds)
}

export const studySessionReflowInputV2Schema = z.strictObject({
  version: z.literal(LEARN_V2_SESSION_REFLOW_INPUT_V2_VERSION),
  nowUtcMs: schedulingTimestampSchema,
  schedulingInput: studyPlanSchedulingInputV2Schema,
  hasUnresolvedProtectedWork: z.boolean().default(false),
  existingSessions: z.array(z.strictObject({
    id: schedulingIdSchema,
    objectiveId: schedulingIdSchema,
    status: z.enum([
      'planned',
      'ready',
      'in_progress',
      'completed',
      'missed',
      'cancelled',
      'blocked',
      'generation_failed',
      'needs_reschedule',
    ]),
    hasUnresolvedScoring: z.boolean().default(false),
    hasOpenAssessment: z.boolean().default(false),
  })).max(600),
})

export type StudySessionReflowInputV2 = z.input<typeof studySessionReflowInputV2Schema>

export type StudySessionReflowResultV2 =
  | {
    version: typeof LEARN_V2_SESSION_REFLOW_V2_VERSION
    status: 'deferred'
    code: 'revision_replacement_deferred'
    reasonCodes: string[]
    blockingSessionIds: string[]
    activePlanPreserved: true
  }
  | {
    version: typeof LEARN_V2_SESSION_REFLOW_V2_VERSION
    status: 'infeasible'
    reasonCodes: string[]
    alternatives: ScheduleAlternative[]
    droppedExpiredCompactObjectiveIds: string[]
    activePlanPreserved: true
  }
  | {
    version: typeof LEARN_V2_SESSION_REFLOW_V2_VERSION
    status: 'feasible'
    schedule: StudyPlanScheduleResultV2
    retiredSessionIds: string[]
    preservedCompletedSessionIds: string[]
    workloadPins: ObjectiveWorkloadPinV2[]
  }

export function rebuildStudyPlanObligationsV2(input: StudySessionReflowInputV2): StudySessionReflowResultV2 {
  const parsed = studySessionReflowInputV2Schema.parse(input)
  const blockingSessions = parsed.existingSessions.filter(
    session => session.status === 'in_progress' || session.hasUnresolvedScoring || session.hasOpenAssessment,
  )

  if (parsed.hasUnresolvedProtectedWork || blockingSessions.length > 0) {
    const reasons: string[] = []
    if (blockingSessions.some(session => session.status === 'in_progress')) reasons.push('in_progress_session_active')
    if (blockingSessions.some(session => session.hasOpenAssessment)) reasons.push('opened_assessment_active')
    if (blockingSessions.some(session => session.hasUnresolvedScoring)) reasons.push('sealed_submission_scoring_unresolved')
    if (parsed.hasUnresolvedProtectedWork && reasons.length === 0) reasons.push('protected_work_unresolved')
    return {
      version: LEARN_V2_SESSION_REFLOW_V2_VERSION,
      status: 'deferred',
      code: 'revision_replacement_deferred',
      reasonCodes: reasons,
      blockingSessionIds: blockingSessions.map(session => session.id).sort(),
      activePlanPreserved: true,
    }
  }

  const schedule = scheduleStudyPlanV2({
    ...parsed.schedulingInput,
    nowUtcMs: parsed.nowUtcMs,
  })

  if (schedule.status === 'infeasible') {
    return {
      version: LEARN_V2_SESSION_REFLOW_V2_VERSION,
      status: 'infeasible',
      reasonCodes: schedule.reasonCodes,
      alternatives: schedule.alternatives,
      droppedExpiredCompactObjectiveIds: schedule.droppedExpiredCompactObjectiveIds,
      activePlanPreserved: true,
    }
  }

  const preservedCompletedSessionIds = parsed.existingSessions
    .filter(session => session.status === 'completed' || session.status === 'cancelled')
    .map(session => session.id)
    .sort()
  const retiredSessionIds = parsed.existingSessions
    .filter(session => session.status !== 'completed' && session.status !== 'cancelled')
    .map(session => session.id)
    .sort()

  return {
    version: LEARN_V2_SESSION_REFLOW_V2_VERSION,
    status: 'feasible',
    schedule,
    retiredSessionIds,
    preservedCompletedSessionIds,
    workloadPins: schedule.workloadPins,
  }
}

export const learnPublicWorkloadSummarySchema = z.strictObject({
  version: z.literal(LEARN_V2_PUBLIC_WORKLOAD_PROJECTION_VERSION),
  policyVersion: z.literal(LEARN_V2_CALIBRATION_WORKLOAD_VERSION),
  objectiveId: schedulingIdSchema,
  originalEstimatedMinutes: z.number().int().min(MIN_SESSION_MINUTES).max(480),
  effectiveMinutes: z.number().int().min(0).max(480),
  treatment: z.enum(['standard', 'calibration_compact']),
  status: z.enum(['feasible', 'deferred', 'infeasible']),
  expiresAtUtcMs: schedulingTimestampSchema.nullable(),
  reasonCodes: z.array(schedulingCodeSchema).max(16),
})

export type LearnPublicWorkloadSummary = z.infer<typeof learnPublicWorkloadSummarySchema>

// Projects only safe learner-facing effective duration and defer/infeasible status;
// never exposes evidence secrets, proof digests, rubrics, answer keys, or cross-user identifiers.
export function projectSafeWorkloadSummary(input: {
  workload: Pick<
    LearnObjectiveWorkloadResult,
    'policyVersion' | 'objectiveId' | 'originalEstimatedMinutes' | 'effectiveMinutes' | 'treatment' | 'expiresAtUtcMs' | 'reasonCodes'
  >
  status: 'feasible' | 'deferred' | 'infeasible'
  extraReasonCodes?: readonly string[]
}): LearnPublicWorkloadSummary {
  const combinedReasons = [...new Set([...input.workload.reasonCodes, ...(input.extraReasonCodes ?? [])])].slice(0, 16)
  return learnPublicWorkloadSummarySchema.parse({
    version: LEARN_V2_PUBLIC_WORKLOAD_PROJECTION_VERSION,
    policyVersion: input.workload.policyVersion,
    objectiveId: input.workload.objectiveId,
    originalEstimatedMinutes: input.workload.originalEstimatedMinutes,
    effectiveMinutes: input.workload.effectiveMinutes,
    treatment: input.workload.treatment,
    status: input.status,
    expiresAtUtcMs: input.workload.expiresAtUtcMs,
    reasonCodes: combinedReasons,
  })
}
