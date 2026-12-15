import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_POLICY_VERSION,
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
} from '~~/shared/learn-m2-capabilities'
import {
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  M2_DEFAULT_MIN_REST_MINUTES,
  M2_ENERGY_MODE_MINUTES,
  M2_MAX_HORIZON_DAYS,
  M2_MAX_WEEKLY_MINUTES_CAP,
  M2_MIN_BLOCK_MINUTES,
  M2_MIN_WEEKLY_MINUTES_CAP,
  localDateAtInstant,
  parseLocalDate,
  parseTimeOfDay,
  validateWeeklyAvailabilityBudget,
  weekStartLocalDate,
  type CrossSubjectTimetableResult,
  type DailyEnergyPlanResult,
  type M2DailyEnergyMode,
  type M2DailyWindow,
  type M2DeferredEnergyItem,
  type M2EnergyPlanItem,
  type M2ExistingSessionInterval,
  type M2MisconceptionStatus,
  type M2ProposedRebalance,
  type M2ReflowedSession,
  type M2ScheduleAdjustment,
  type M2SubjectAllocationSummary,
  type M2SubjectLifecycle,
  type M2SubjectPriority,
  type M2SuggestedLifecycleChange,
  type M2TimetableBlock,
  type M2UnplacedReflowSession,
  type MissedSessionReflowResult,
  type SubjectFeasibilityResult,
} from '~~/shared/learn-m2-timetable'
import { LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION } from '~~/shared/learn-review-clock'
import {
  LEARN_M2_ICS_EXPORT_VERSION,
  LEARN_M2_ICS_MIME_TYPE,
} from '~~/shared/learn-m2-ics-export'
import {
  verifiedAcademicTranscriptExportSchema,
  type VerifiedAcademicTranscriptExport,
} from '~~/shared/learn-m2-transcript-export'
import {
  M2_EXPANDING_MAPS_LIMITS,
  M2_PARENT_POST_ADVANCE_LIFECYCLES,
  M2_PROGRESSION_DEPTHS,
  M2_PROGRESSION_STATUSES,
  normalizeExpandingMapsIdempotencyKey,
  validateMaintenanceCadenceDays,
  type M2CarriedPrerequisiteSummary,
  type M2MaintenanceCadenceProposal,
  type M2NextLevelSeedSpec,
  type M2ParentPostAdvanceLifecycle,
  type M2ProgressionBlockingReason,
  type M2ProgressionDepth,
  type M2ProgressionRecommendation,
  type M2ProgressionStatus,
  type M2VerifiedCapabilitySummary,
} from '~~/shared/learn-m2-expanding-maps'
import { getErrorMessage } from '~~/shared/errors'

export type DailyLoopPane = 'today' | 'portfolio' | 'review'
export type DailyLoopTone = 'success' | 'primary' | 'attention' | 'error' | 'muted'

// Mirrors convex/learnM2DailyLoop.ts & convex/learnM2ExpandingMaps.ts limits verbatim (G-02).
export const DAILY_LOOP_SAFE_MISCONCEPTION_TAG_RE = /^[A-Za-z0-9._:/ -]{1,100}$/u
export const DAILY_LOOP_MAX_CONCEPT_KEY_CHARS = 128
export const DAILY_LOOP_MAX_LEARNER_NOTE_CHARS = 1_000
export const DAILY_LOOP_MAX_CANDIDATE_TITLE_CHARS = 200
export const DAILY_LOOP_MAX_MISCONCEPTION_LIMIT = 100
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u

export const DAILY_LOOP_FOCUS_RING
  = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-offset-2 forced-colors:focus-visible:outline-[Highlight] forced-colors:focus-visible:ring-0'

export const DAILY_LOOP_BTN_PRIMARY
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl bg-primary px-[18px] py-2 text-center text-sm font-semibold leading-[1.3] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${DAILY_LOOP_FOCUS_RING}`

export const DAILY_LOOP_BTN_OUTLINE
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-2xl border border-input bg-transparent px-3.5 py-2 text-center text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${DAILY_LOOP_FOCUS_RING}`

export const DAILY_LOOP_BTN_GHOST
  = `inline-flex min-h-11 max-w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-center text-[13px] font-medium leading-[1.3] text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${DAILY_LOOP_FOCUS_RING}`

export const DAILY_LOOP_SELECT
  = `min-h-11 max-w-full rounded-xl border border-input bg-background px-2.5 py-2 font-inter text-xs font-medium text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${DAILY_LOOP_FOCUS_RING}`

export const DAILY_LOOP_STATUS_PILL
  = 'inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground'

export function isLearnM2DailyLoopEnabled(): boolean {
  return HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop
}

export interface DailyLoopNextSessionDto {
  readonly studySessionId: string
  readonly scheduledStartAt: number
  readonly scheduledEndAt: number | null
  readonly status: string
  readonly placementKind: 'learning' | 'review' | 'retained_review' | null
}

export interface DailyLoopPortfolioSubjectDto {
  readonly learningVoidId: string
  readonly title: string
  readonly lifecycle: M2SubjectLifecycle
  readonly priority: M2SubjectPriority
  readonly targetWeeklyMinutes: number | null
  readonly weeklyAllocatedMinutes: number
  readonly weeklyUnallocatedMinutes: number
  readonly nextScheduledSession: DailyLoopNextSessionDto | null
  readonly profileRevision: number
}

export interface DailyLoopWeeklyBudgetSummaryDto {
  readonly configured: boolean
  readonly timezone: string
  readonly effectiveWeeklyBudgetMinutes: number
  readonly allocatedMinutes: number
  readonly remainingCapacityMinutes: number
  readonly inventoryTruncated: boolean
}

export interface DailyLoopPortfolioResponseDto {
  readonly subjects: readonly DailyLoopPortfolioSubjectDto[]
  readonly weeklyBudgetSummary: DailyLoopWeeklyBudgetSummaryDto
}

export interface DailyLoopEnergySelectionDto {
  readonly localDate: string
  readonly mode: M2DailyEnergyMode
  readonly selectedAt: number
}

export interface DailyLoopWeeklyBudgetProfileDto {
  readonly configured: boolean
  readonly timezone: string
  readonly weeklyMinutesCap: number
  readonly totalWindowMinutesPerWeek: number
  readonly effectiveWeeklyBudgetMinutes: number
  readonly minRestMinutes: number
  readonly dailyWindows: readonly M2DailyWindow[]
  readonly preferredEnergyMode: M2DailyEnergyMode
  readonly dailyEnergySelection: DailyLoopEnergySelectionDto | null
  readonly revision: number
  readonly updatedAt: number | null
}

export interface DailyLoopTimetableResponseDto {
  readonly budgetConfigured: boolean
  readonly inventoryTruncated: boolean
  readonly timetable: CrossSubjectTimetableResult
}

export interface DailyLoopMisconceptionItemDto {
  readonly resolutionKey: string
  readonly tag: string
  readonly objectiveId: string | null
  readonly objectiveTitle: string | null
  readonly learningVoidId: string | null
  readonly subjectTitle: string | null
  readonly conceptKey: string | null
  readonly recurrenceCount: number
  readonly firstSeenAt: number
  readonly lastSeenAt: number
  readonly status: M2MisconceptionStatus
  readonly resolvedAt: number | null
  readonly learnerNote: string | null
}

export interface DailyLoopMisconceptionRegisterDto {
  readonly totalCount: number
  readonly activeCount: number
  readonly improvingCount: number
  readonly resolvedCount: number
  readonly items: readonly DailyLoopMisconceptionItemDto[]
}

export interface DailyLoopWeeklyReviewSummaryDto {
  readonly policyVersion: string
  readonly timezone: string
  readonly windowStartLocalDate: string
  readonly windowEndLocalDate: string
  readonly plannedMinutes: number
  readonly plannedSessionMinutes: number
  readonly weeklyBudgetCapMinutes: number
  readonly actualActiveStudyMinutes: number
  readonly completedSessionsCount: number
  readonly partialSessionsCount: number
  readonly completedCapabilitiesCount: number
  readonly weeklyCompletedCapabilitiesCount: number
  readonly retainedCapabilitiesCount: number
  readonly consecutiveMissedDays: number
  readonly shouldSuggestEasing: boolean
  readonly suggestedWeeklyTargetMinutes: number | null
  readonly easingReason: 'consecutive_missed_days' | null
  readonly inventoryTruncated: boolean
}

export interface DailyLoopProgressionReadinessDto {
  readonly eligibleForProgression: boolean
  readonly canAdvanceToNextLevel: boolean
  readonly canMoveToMaintenance: boolean
  readonly recommendedAction: M2ProgressionRecommendation
  readonly blockingReason: M2ProgressionBlockingReason | null
  readonly totalObjectiveCount: number
  readonly verifiedCapabilityCount: number
  readonly independentCount: number
  readonly retainedCount: number
  readonly carriedConceptCount: number
  readonly excludedWithdrawnCount: number
  readonly excludedDisputedCount: number
  readonly excludedNonExactCount: number
}

export interface DailyLoopProgressionProposalDto {
  readonly learningVoidId: string
  readonly subjectTitle: string
  readonly voidStatus: string
  readonly currentLifecycle: M2SubjectLifecycle
  readonly currentLevel: number
  readonly currentDepth: M2ProgressionDepth
  readonly progressionStatus: M2ProgressionStatus
  readonly profileRevision: number | null
  readonly parentLearningVoidId: string | null
  readonly advancedToLearningVoidId: string | null
  readonly readiness: DailyLoopProgressionReadinessDto
  readonly verifiedCapabilities: readonly M2VerifiedCapabilitySummary[]
  readonly carriedPrerequisites: readonly M2CarriedPrerequisiteSummary[]
  readonly nextLevelProposal: M2NextLevelSeedSpec
  readonly maintenanceProposal: M2MaintenanceCadenceProposal
}

export interface DailyLoopIcsExportDto {
  readonly version: typeof LEARN_M2_ICS_EXPORT_VERSION
  readonly filename: string
  readonly mimeType: typeof LEARN_M2_ICS_MIME_TYPE
  readonly eventCount: number
  readonly icsContent: string
}

export type DailyLoopFeasibilityTradeoffOption =
  | {
    readonly id: string
    readonly kind: 'rebalance'
    readonly label: string
    readonly impactLabel: string
    readonly rebalances: readonly M2ProposedRebalance[]
  }
  | {
    readonly id: string
    readonly kind: 'lifecycle'
    readonly label: string
    readonly impactLabel: string
    readonly changes: readonly M2SuggestedLifecycleChange[]
  }
  | {
    readonly id: string
    readonly kind: 'raise_cap'
    readonly label: string
    readonly impactLabel: string
    readonly nextWeeklyMinutesCap: number
  }

export interface DailyLoopWeekRibbonCell {
  readonly localDate: string
  readonly shortDayLabel: string
  readonly fullDayLabel: string
  readonly isToday: boolean
  readonly summaryText: string
  readonly totalMinutes: number
  readonly blocks: readonly M2TimetableBlock[]
}

const VALID_LIFECYCLES = new Set<string>(['active', 'maintenance', 'paused', 'archived'])
const VALID_PRIORITIES = new Set<string>(['high', 'medium', 'low'])
const VALID_ENERGY_MODES = new Set<string>(['full_45', 'standard_25', 'minimum_15'])
const VALID_MISCONCEPTION_STATUSES = new Set<string>(['active', 'improving', 'resolved'])
const VALID_PROGRESSION_DEPTHS = new Set<string>(M2_PROGRESSION_DEPTHS)
const VALID_PROGRESSION_STATUSES = new Set<string>(M2_PROGRESSION_STATUSES)
const VALID_POST_ADVANCE_LIFECYCLES = new Set<string>(M2_PARENT_POST_ADVANCE_LIFECYCLES)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function asLifecycle(value: unknown): M2SubjectLifecycle {
  return typeof value === 'string' && VALID_LIFECYCLES.has(value) ? value as M2SubjectLifecycle : 'paused'
}

function asPriority(value: unknown): M2SubjectPriority {
  return typeof value === 'string' && VALID_PRIORITIES.has(value) ? value as M2SubjectPriority : 'medium'
}

function asEnergyMode(value: unknown): M2DailyEnergyMode {
  return typeof value === 'string' && VALID_ENERGY_MODES.has(value) ? value as M2DailyEnergyMode : 'standard_25'
}

function asMisconceptionStatus(value: unknown): M2MisconceptionStatus {
  return typeof value === 'string' && VALID_MISCONCEPTION_STATUSES.has(value) ? value as M2MisconceptionStatus : 'active'
}

export function isDisabledEnvelope(payload: unknown): boolean {
  if (!isRecord(payload)) return false
  return payload.enabled === false
    || payload.reason === 'm2_daily_loop_disabled'
    || payload.reason === 'm2_expanding_maps_disabled'
}

export function isAccessRefusalError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof Error) {
    if (error.name === 'LearnAccessError') return true
    const msg = error.message.toLowerCase()
    return msg.includes('403')
      || msg.includes('forbidden')
      || msg.includes('unauthorized')
      || msg.includes('not available for this account')
      || msg.includes('learnaccesserror')
      || msg.includes('not authenticated')
      || msg.includes('owner user record is required')
      || msg.includes('pilot access')
  }
  if (isRecord(error)) {
    const status = error.status ?? error.statusCode
    if (status === 403 || status === 401) return true
    const message = typeof error.message === 'string' ? error.message.toLowerCase() : ''
    return message.includes('403') || message.includes('forbidden') || message.includes('learnaccesserror')
  }
  return false
}

export function isWithdrawnSourceError(error: unknown): boolean {
  if (!error) return false
  const msg = error instanceof Error
    ? error.message.toLowerCase()
    : (isRecord(error) && typeof error.message === 'string' ? error.message.toLowerCase() : String(error).toLowerCase())
  return msg.includes('source_lineage_withdrawn')
    || msg.includes('evidence_unavailable')
    || msg.includes('content_evidence_unavailable')
    || msg.includes('source withdrawn')
    || msg.includes('withdrawn')
    || msg.includes('rights_prohibited')
    || msg.includes('evidence purged')
    || msg.includes('tombstoned')
}

export function isRevisionConflictError(error: unknown): boolean {
  if (!error) return false
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return msg.includes('revision conflict')
    || msg.includes('stale')
    || msg.includes('conflicting')
    || msg.includes('idempotency key already used')
}

export function formatDailyLoopError(error: unknown, fallback: string): string {
  if (isAccessRefusalError(error)) {
    return 'This Personal University daily loop is not available for this account right now.'
  }
  if (isWithdrawnSourceError(error)) {
    return 'One or more backing sources were withdrawn or removed. Affected actions are locked until sources are refreshed.'
  }
  if (isRevisionConflictError(error)) {
    return 'Your study plan changed in another session. Refresh to load the latest state before trying again.'
  }
  return getErrorMessage(error, fallback)
}

// ============================================================================
// Strict allowlist DTO sanitizers (Learn Standard #20 / G-03)
// Never spreads raw objects; drops any unexpected or rubric/answer-key fields.
// ============================================================================

export function sanitizePortfolioResponse(raw: unknown): DailyLoopPortfolioResponseDto | null {
  if (!isRecord(raw) || raw.enabled !== true) return null
  const rawSubjects = Array.isArray(raw.subjects) ? raw.subjects : []
  const subjects: DailyLoopPortfolioSubjectDto[] = []
  for (const item of rawSubjects) {
    if (!isRecord(item)) continue
    const learningVoidId = asString(item.learningVoidId).trim()
    if (!learningVoidId) continue
    const rawNext = isRecord(item.nextScheduledSession) ? item.nextScheduledSession : null
    const nextScheduledSession: DailyLoopNextSessionDto | null = rawNext && asString(rawNext.studySessionId)
      ? {
          studySessionId: asString(rawNext.studySessionId),
          scheduledStartAt: asFiniteNumber(rawNext.scheduledStartAt),
          scheduledEndAt: asNullableNumber(rawNext.scheduledEndAt),
          status: asString(rawNext.status, 'planned'),
          placementKind: rawNext.placementKind === 'learning'
            || rawNext.placementKind === 'review'
            || rawNext.placementKind === 'retained_review'
            ? rawNext.placementKind
            : null,
        }
      : null
    subjects.push({
      learningVoidId,
      title: asString(item.title, 'Untitled subject'),
      lifecycle: asLifecycle(item.lifecycle),
      priority: asPriority(item.priority),
      targetWeeklyMinutes: asNullableNumber(item.targetWeeklyMinutes),
      weeklyAllocatedMinutes: Math.max(0, Math.round(asFiniteNumber(item.weeklyAllocatedMinutes))),
      weeklyUnallocatedMinutes: Math.max(0, Math.round(asFiniteNumber(item.weeklyUnallocatedMinutes))),
      nextScheduledSession,
      profileRevision: Math.max(0, Math.trunc(asFiniteNumber(item.profileRevision))),
    })
  }
  const summary = isRecord(raw.weeklyBudgetSummary) ? raw.weeklyBudgetSummary : {}
  return {
    subjects,
    weeklyBudgetSummary: {
      configured: asBoolean(summary.configured),
      timezone: asString(summary.timezone, 'UTC'),
      effectiveWeeklyBudgetMinutes: Math.max(0, Math.round(asFiniteNumber(summary.effectiveWeeklyBudgetMinutes, 300))),
      allocatedMinutes: Math.max(0, Math.round(asFiniteNumber(summary.allocatedMinutes))),
      remainingCapacityMinutes: Math.max(0, Math.round(asFiniteNumber(summary.remainingCapacityMinutes))),
      inventoryTruncated: asBoolean(summary.inventoryTruncated),
    },
  }
}

export function sanitizeWeeklyBudgetResponse(raw: unknown): DailyLoopWeeklyBudgetProfileDto | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.profile)) return null
  const p = raw.profile
  const rawWindows = Array.isArray(p.dailyWindows) ? p.dailyWindows : []
  const dailyWindows: M2DailyWindow[] = []
  for (const w of rawWindows) {
    if (!isRecord(w)) continue
    const weekday = Math.trunc(asFiniteNumber(w.weekday))
    const start = asString(w.start)
    const end = asString(w.end)
    if (weekday >= 1 && weekday <= 7 && start && end) {
      dailyWindows.push({ weekday, start, end })
    }
  }
  const rawSelection = isRecord(p.dailyEnergySelection) ? p.dailyEnergySelection : null
  const dailyEnergySelection: DailyLoopEnergySelectionDto | null = rawSelection && asString(rawSelection.localDate)
    ? {
        localDate: asString(rawSelection.localDate),
        mode: asEnergyMode(rawSelection.mode),
        selectedAt: asFiniteNumber(rawSelection.selectedAt),
      }
    : null
  return {
    configured: asBoolean(raw.configured, true),
    timezone: asString(p.timezone, 'UTC'),
    weeklyMinutesCap: Math.max(M2_MIN_WEEKLY_MINUTES_CAP, Math.round(asFiniteNumber(p.weeklyMinutesCap, 300))),
    totalWindowMinutesPerWeek: Math.max(0, Math.round(asFiniteNumber(p.totalWindowMinutesPerWeek, 300))),
    effectiveWeeklyBudgetMinutes: Math.max(0, Math.round(asFiniteNumber(p.effectiveWeeklyBudgetMinutes, 300))),
    minRestMinutes: Math.max(0, Math.round(asFiniteNumber(p.minRestMinutes, M2_DEFAULT_MIN_REST_MINUTES))),
    dailyWindows,
    preferredEnergyMode: asEnergyMode(p.preferredEnergyMode),
    dailyEnergySelection,
    revision: Math.max(0, Math.trunc(asFiniteNumber(p.revision))),
    updatedAt: asNullableNumber(p.updatedAt),
  }
}

const VALID_EXISTING_SESSION_STATUSES = new Set<M2ExistingSessionInterval['status']>([
  'planned',
  'ready',
  'in_progress',
  'completed',
  'missed',
  'cancelled',
  'blocked',
  'generation_failed',
  'needs_reschedule',
])

function sanitizeTimetableBlock(raw: unknown): M2TimetableBlock | null {
  if (!isRecord(raw)) return null
  const blockId = asString(raw.blockId)
  const learningVoidId = asString(raw.learningVoidId)
  if (!blockId || !learningVoidId) return null
  const kind = raw.kind === 'retention_review' || raw.kind === 'maintenance_recall' ? raw.kind : 'learning'
  const adjustment = raw.adjustment === 'dst_gap_forward' || raw.adjustment === 'dst_repeat_earlier_offset'
    ? raw.adjustment
    : undefined
  const existingSessionId = asNullableString(raw.existingSessionId) ?? undefined
  const rawExistingStatus = asNullableString(raw.existingSessionStatus)
  const existingSessionStatus = rawExistingStatus && VALID_EXISTING_SESSION_STATUSES.has(rawExistingStatus as M2ExistingSessionInterval['status'])
    ? (rawExistingStatus as M2ExistingSessionInterval['status'])
    : undefined
  const isCompleted = raw.isCompleted === true || existingSessionStatus === 'completed'
  return {
    blockId,
    learningVoidId,
    subjectTitle: asString(raw.subjectTitle, 'Study subject'),
    priority: asPriority(raw.priority),
    kind,
    isRetentionCritical: asBoolean(raw.isRetentionCritical),
    startAt: asFiniteNumber(raw.startAt),
    endAt: asFiniteNumber(raw.endAt),
    durationMinutes: Math.max(1, Math.round(asFiniteNumber(raw.durationMinutes, 25))),
    localDate: asString(raw.localDate),
    offsetMinutes: asFiniteNumber(raw.offsetMinutes),
    ...(adjustment ? { adjustment } : {}),
    ...(existingSessionId ? { existingSessionId } : {}),
    ...(existingSessionStatus ? { existingSessionStatus } : {}),
    ...(isCompleted ? { isCompleted: true } : {}),
  }
}

export function sanitizeTimetableResponse(raw: unknown): DailyLoopTimetableResponseDto | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.timetable)) return null
  const t = raw.timetable
  const blocks = (Array.isArray(t.blocks) ? t.blocks : [])
    .map(sanitizeTimetableBlock)
    .filter((item): item is M2TimetableBlock => item !== null)
  const subjectAllocations: M2SubjectAllocationSummary[] = (Array.isArray(t.subjectAllocations) ? t.subjectAllocations : [])
    .filter(isRecord)
    .map(item => ({
      learningVoidId: asString(item.learningVoidId),
      title: asString(item.title, 'Untitled subject'),
      lifecycle: asLifecycle(item.lifecycle),
      priority: asPriority(item.priority),
      requestedMinutes: Math.max(0, Math.round(asFiniteNumber(item.requestedMinutes))),
      existingScheduledMinutes: Math.max(0, Math.round(asFiniteNumber(item.existingScheduledMinutes))),
      allocatedNewMinutes: Math.max(0, Math.round(asFiniteNumber(item.allocatedNewMinutes))),
      totalAllocatedMinutes: Math.max(0, Math.round(asFiniteNumber(item.totalAllocatedMinutes))),
      unallocatedMinutes: Math.max(0, Math.round(asFiniteNumber(item.unallocatedMinutes))),
    }))
    .filter(item => item.learningVoidId.length > 0)
  const persistedConflictSessionIds = (Array.isArray(t.persistedConflictSessionIds) ? t.persistedConflictSessionIds : [])
    .filter((id): id is string => typeof id === 'string')
  return {
    budgetConfigured: asBoolean(raw.budgetConfigured),
    inventoryTruncated: asBoolean(raw.inventoryTruncated) || asBoolean(t.inventoryTruncated),
    timetable: {
      version: 'learn-v2.m2-timetable.v1',
      timezone: asString(t.timezone, 'UTC'),
      windowStartLocalDate: asString(t.windowStartLocalDate),
      windowEndLocalDate: asString(t.windowEndLocalDate),
      effectiveWeeklyBudgetMinutes: Math.max(0, Math.round(asFiniteNumber(t.effectiveWeeklyBudgetMinutes, 300))),
      allocatedMinutes: Math.max(0, Math.round(asFiniteNumber(t.allocatedMinutes))),
      unallocatedMinutes: Math.max(0, Math.round(asFiniteNumber(t.unallocatedMinutes))),
      remainingCapacityMinutes: Math.max(0, Math.round(asFiniteNumber(t.remainingCapacityMinutes))),
      hasOverlaps: asBoolean(t.hasOverlaps),
      hasNewOverlaps: false,
      hasPersistedConflicts: asBoolean(t.hasPersistedConflicts),
      persistedConflictCount: Math.max(0, Math.trunc(asFiniteNumber(t.persistedConflictCount))),
      persistedConflictSessionIds,
      detectedExistingConflicts: Math.max(0, Math.trunc(asFiniteNumber(t.detectedExistingConflicts))),
      inventoryTruncated: asBoolean(t.inventoryTruncated),
      subjectAllocations,
      blocks,
    },
  }
}

export function sanitizeFeasibilityResponse(raw: unknown): SubjectFeasibilityResult | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.feasibility)) return null
  return sanitizeFeasibilityObject(raw.feasibility)
}

export function sanitizeFeasibilityObject(f: Record<string, unknown>): SubjectFeasibilityResult {
  const status = f.status === 'requires_rebalance' || f.status === 'over_capacity'
    ? f.status
    : 'fits_within_budget'
  const proposedRebalances: M2ProposedRebalance[] = (Array.isArray(f.proposedRebalances) ? f.proposedRebalances : [])
    .filter(isRecord)
    .map(item => ({
      learningVoidId: asString(item.learningVoidId),
      title: asString(item.title, 'Subject'),
      priority: asPriority(item.priority),
      currentWeeklyMinutes: Math.max(0, Math.round(asFiniteNumber(item.currentWeeklyMinutes))),
      proposedWeeklyMinutes: Math.max(0, Math.round(asFiniteNumber(item.proposedWeeklyMinutes))),
      deltaMinutes: Math.round(asFiniteNumber(item.deltaMinutes)),
    }))
    .filter(item => item.learningVoidId.length > 0)
  const suggestedLifecycleChanges: M2SuggestedLifecycleChange[] = (Array.isArray(f.suggestedLifecycleChanges) ? f.suggestedLifecycleChanges : [])
    .filter(isRecord)
    .map(item => ({
      learningVoidId: asString(item.learningVoidId),
      title: asString(item.title, 'Subject'),
      currentLifecycle: asLifecycle(item.currentLifecycle),
      suggestedLifecycle: (item.suggestedLifecycle === 'maintenance' ? 'maintenance' : 'paused') as 'maintenance' | 'paused',
      minutesFreed: Math.max(0, Math.round(asFiniteNumber(item.minutesFreed))),
    }))
    .filter(item => item.learningVoidId.length > 0)
  return {
    version: 'learn-v2.m2-timetable.v1',
    status,
    effectiveWeeklyBudgetMinutes: Math.max(0, Math.round(asFiniteNumber(f.effectiveWeeklyBudgetMinutes))),
    existingCommittedMinutes: Math.max(0, Math.round(asFiniteNumber(f.existingCommittedMinutes))),
    candidateRequestedMinutes: Math.max(0, Math.round(asFiniteNumber(f.candidateRequestedMinutes))),
    totalRequestedMinutes: Math.max(0, Math.round(asFiniteNumber(f.totalRequestedMinutes))),
    remainingMinutesAfterCandidate: Math.max(0, Math.round(asFiniteNumber(f.remainingMinutesAfterCandidate))),
    deficitMinutes: Math.max(0, Math.round(asFiniteNumber(f.deficitMinutes))),
    additionalWeeklyMinutesNeeded: Math.max(0, Math.round(asFiniteNumber(f.additionalWeeklyMinutesNeeded))),
    proposedRebalances,
    suggestedLifecycleChanges,
  }
}

export function sanitizeEnergySelectionResponse(raw: unknown): {
  readonly selection: DailyLoopEnergySelectionDto
  readonly inventoryTruncated: boolean
  readonly dailyPlan: DailyEnergyPlanResult
} | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.selection) || !isRecord(raw.dailyPlan)) return null
  const sel = raw.selection
  const plan = raw.dailyPlan
  const selectedItems: M2EnergyPlanItem[] = (Array.isArray(plan.selectedItems) ? plan.selectedItems : [])
    .filter(isRecord)
    .map(item => ({
      id: asString(item.id),
      learningVoidId: asString(item.learningVoidId),
      subjectTitle: asString(item.subjectTitle, 'Study subject'),
      priority: asPriority(item.priority),
      kind: (item.kind === 'retention_review' || item.kind === 'maintenance_recall' ? item.kind : 'learning') as M2EnergyPlanItem['kind'],
      isRetentionCritical: asBoolean(item.isRetentionCritical),
      startAt: asFiniteNumber(item.startAt),
      endAt: asFiniteNumber(item.endAt),
      plannedMinutes: Math.max(1, Math.round(asFiniteNumber(item.plannedMinutes, 25))),
      originalDurationMinutes: Math.max(1, Math.round(asFiniteNumber(item.originalDurationMinutes, 25))),
      compacted: asBoolean(item.compacted),
      ...(asNullableString(item.existingSessionId) ? { existingSessionId: asString(item.existingSessionId) } : {}),
    }))
    .filter(item => item.id.length > 0)
  const deferredItems: M2DeferredEnergyItem[] = (Array.isArray(plan.deferredItems) ? plan.deferredItems : [])
    .filter(isRecord)
    .map(item => ({
      id: asString(item.id),
      learningVoidId: asString(item.learningVoidId),
      subjectTitle: asString(item.subjectTitle, 'Study subject'),
      priority: asPriority(item.priority),
      kind: (item.kind === 'retention_review' || item.kind === 'maintenance_recall' ? item.kind : 'learning') as M2DeferredEnergyItem['kind'],
      isRetentionCritical: asBoolean(item.isRetentionCritical),
      originalDurationMinutes: Math.max(1, Math.round(asFiniteNumber(item.originalDurationMinutes, 25))),
      deferredReason: 'energy_budget_trim' as const,
    }))
    .filter(item => item.id.length > 0)
  const mode = asEnergyMode(plan.mode)
  return {
    selection: {
      localDate: asString(sel.localDate),
      mode: asEnergyMode(sel.mode),
      selectedAt: asFiniteNumber(sel.selectedAt),
    },
    inventoryTruncated: asBoolean(raw.inventoryTruncated),
    dailyPlan: {
      version: 'learn-v2.m2-timetable.v1',
      localDate: asString(plan.localDate),
      mode,
      targetMinutes: Math.max(1, Math.round(asFiniteNumber(plan.targetMinutes, M2_ENERGY_MODE_MINUTES[mode]))),
      plannedMinutes: Math.max(0, Math.round(asFiniteNumber(plan.plannedMinutes))),
      preservedRetentionCount: Math.max(0, Math.trunc(asFiniteNumber(plan.preservedRetentionCount))),
      selectedItems,
      deferredItems,
      guiltFreeMessage: asString(plan.guiltFreeMessage),
    },
  }
}

export function sanitizeReflowResponse(raw: unknown): {
  readonly applied: boolean
  readonly inventoryTruncated: boolean
  readonly result: MissedSessionReflowResult
} | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.result)) return null
  const r = raw.result
  const reflowedSessions: M2ReflowedSession[] = (Array.isArray(r.reflowedSessions) ? r.reflowedSessions : [])
    .filter(isRecord)
    .map(item => ({
      studySessionId: asString(item.studySessionId),
      learningVoidId: asString(item.learningVoidId),
      subjectTitle: asString(item.subjectTitle, 'Study subject'),
      previousStartAt: asFiniteNumber(item.previousStartAt),
      newStartAt: asFiniteNumber(item.newStartAt),
      newEndAt: asFiniteNumber(item.newEndAt),
      localDate: asString(item.localDate),
      offsetMinutes: asFiniteNumber(item.offsetMinutes),
      durationMinutes: Math.max(1, Math.round(asFiniteNumber(item.durationMinutes, 25))),
      ...(item.adjustment === 'dst_gap_forward' || item.adjustment === 'dst_repeat_earlier_offset'
        ? { adjustment: item.adjustment as M2ScheduleAdjustment }
        : {}),
    }))
    .filter(item => item.studySessionId.length > 0)
  const unplacedSessions: M2UnplacedReflowSession[] = (Array.isArray(r.unplacedSessions) ? r.unplacedSessions : [])
    .filter(isRecord)
    .map(item => ({
      studySessionId: asString(item.studySessionId),
      learningVoidId: asString(item.learningVoidId),
      reason: (item.reason === 'weekly_budget_exhausted' || item.reason === 'inventory_truncated'
        ? item.reason
        : 'no_free_slot_in_horizon') as M2UnplacedReflowSession['reason'],
    }))
    .filter(item => item.studySessionId.length > 0)
  return {
    applied: asBoolean(raw.applied),
    inventoryTruncated: asBoolean(raw.inventoryTruncated) || asBoolean(r.inventoryTruncated),
    result: {
      version: 'learn-v2.m2-timetable.v1',
      timezone: asString(r.timezone, 'UTC'),
      reflowedSessions,
      unplacedSessions,
      totalReflowed: reflowedSessions.length,
      totalUnplaced: unplacedSessions.length,
      hasOverlaps: false,
      inventoryTruncated: asBoolean(r.inventoryTruncated),
    },
  }
}

export function sanitizeMisconceptionRegisterResponse(raw: unknown): DailyLoopMisconceptionRegisterDto | null {
  if (!isRecord(raw) || raw.enabled !== true) return null
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: DailyLoopMisconceptionItemDto[] = []
  for (const item of rawItems) {
    if (!isRecord(item)) continue
    const resolutionKey = asString(item.resolutionKey)
    const tag = asString(item.tag).trim()
    if (!resolutionKey || !tag) continue
    items.push({
      resolutionKey,
      tag,
      objectiveId: asNullableString(item.objectiveId),
      objectiveTitle: asNullableString(item.objectiveTitle),
      learningVoidId: asNullableString(item.learningVoidId),
      subjectTitle: asNullableString(item.subjectTitle),
      conceptKey: asNullableString(item.conceptKey),
      recurrenceCount: Math.max(0, Math.trunc(asFiniteNumber(item.recurrenceCount))),
      firstSeenAt: asFiniteNumber(item.firstSeenAt),
      lastSeenAt: asFiniteNumber(item.lastSeenAt),
      status: asMisconceptionStatus(item.status),
      resolvedAt: asNullableNumber(item.resolvedAt),
      learnerNote: asNullableString(item.learnerNote),
    })
  }
  return {
    totalCount: Math.max(items.length, Math.trunc(asFiniteNumber(raw.totalCount, items.length))),
    activeCount: Math.max(0, Math.trunc(asFiniteNumber(raw.activeCount))),
    improvingCount: Math.max(0, Math.trunc(asFiniteNumber(raw.improvingCount))),
    resolvedCount: Math.max(0, Math.trunc(asFiniteNumber(raw.resolvedCount))),
    items,
  }
}

export function sanitizeWeeklyReviewResponse(raw: unknown): DailyLoopWeeklyReviewSummaryDto | null {
  if (!isRecord(raw) || raw.enabled !== true || !isRecord(raw.summary)) return null
  const s = raw.summary
  return {
    policyVersion: asString(s.policyVersion, LEARN_M2_DAILY_LOOP_POLICY_VERSION),
    timezone: asString(s.timezone, 'UTC'),
    windowStartLocalDate: asString(s.windowStartLocalDate),
    windowEndLocalDate: asString(s.windowEndLocalDate),
    plannedMinutes: Math.max(0, Math.round(asFiniteNumber(s.plannedMinutes))),
    plannedSessionMinutes: Math.max(0, Math.round(asFiniteNumber(s.plannedSessionMinutes))),
    weeklyBudgetCapMinutes: Math.max(0, Math.round(asFiniteNumber(s.weeklyBudgetCapMinutes))),
    actualActiveStudyMinutes: Math.max(0, Math.round(asFiniteNumber(s.actualActiveStudyMinutes))),
    completedSessionsCount: Math.max(0, Math.trunc(asFiniteNumber(s.completedSessionsCount))),
    partialSessionsCount: Math.max(0, Math.trunc(asFiniteNumber(s.partialSessionsCount))),
    completedCapabilitiesCount: Math.max(0, Math.trunc(asFiniteNumber(s.completedCapabilitiesCount))),
    weeklyCompletedCapabilitiesCount: Math.max(0, Math.trunc(asFiniteNumber(s.weeklyCompletedCapabilitiesCount))),
    retainedCapabilitiesCount: Math.max(0, Math.trunc(asFiniteNumber(s.retainedCapabilitiesCount))),
    consecutiveMissedDays: Math.max(0, Math.trunc(asFiniteNumber(s.consecutiveMissedDays))),
    shouldSuggestEasing: asBoolean(s.shouldSuggestEasing),
    suggestedWeeklyTargetMinutes: asNullableNumber(s.suggestedWeeklyTargetMinutes),
    easingReason: s.easingReason === 'consecutive_missed_days' ? 'consecutive_missed_days' : null,
    inventoryTruncated: asBoolean(s.inventoryTruncated),
  }
}

export function sanitizeProgressionProposalResponse(raw: unknown): DailyLoopProgressionProposalDto | null {
  if (!isRecord(raw) || raw.enabled !== true) return null
  const learningVoidId = asString(raw.learningVoidId)
  if (!learningVoidId || !isRecord(raw.readiness) || !isRecord(raw.nextLevelProposal) || !isRecord(raw.maintenanceProposal)) {
    return null
  }
  const r = raw.readiness
  const nlp = raw.nextLevelProposal
  const mp = raw.maintenanceProposal
  const due = isRecord(mp.dueRecallSummary) ? mp.dueRecallSummary : {}
  const currentDepth = typeof raw.currentDepth === 'string' && VALID_PROGRESSION_DEPTHS.has(raw.currentDepth)
    ? raw.currentDepth as M2ProgressionDepth
    : 'foundational'
  const progressionStatus = typeof raw.progressionStatus === 'string' && VALID_PROGRESSION_STATUSES.has(raw.progressionStatus)
    ? raw.progressionStatus as M2ProgressionStatus
    : 'in_progress'
  const recommendedAction: M2ProgressionRecommendation = r.recommendedAction === 'advance_level_n_plus_1'
    || r.recommendedAction === 'move_to_maintenance'
    ? r.recommendedAction
    : 'in_progress'
  const blockingReason: M2ProgressionBlockingReason | null = r.blockingReason === 'void_status_ineligible'
    || r.blockingReason === 'no_objectives'
    || r.blockingReason === 'no_verified_capabilities'
    || r.blockingReason === 'incomplete_objectives'
    || r.blockingReason === 'max_level_reached'
    ? r.blockingReason
    : null

  const verifiedCapabilities: M2VerifiedCapabilitySummary[] = (Array.isArray(raw.verifiedCapabilities) ? raw.verifiedCapabilities : [])
    .filter(isRecord)
    .map(item => ({
      objectiveId: asString(item.objectiveId),
      objectiveTitle: asString(item.objectiveTitle, 'Verified capability'),
      proofTier: (item.proofTier === 'retained' ? 'retained' : 'independent') as 'independent' | 'retained',
      verificationSource: (item.verificationSource === 'mastery_record_v1' ? 'mastery_record_v1' : 'mastery_ladder_v2') as 'mastery_ladder_v2' | 'mastery_record_v1',
      independentVerifiedAtUtcMs: asNullableNumber(item.independentVerifiedAtUtcMs),
      retainedVerifiedAtUtcMs: asNullableNumber(item.retainedVerifiedAtUtcMs),
      conceptKey: asNullableString(item.conceptKey),
      conceptLabel: asNullableString(item.conceptLabel),
      capabilityKey: asNullableString(item.capabilityKey),
      capabilityOperation: asNullableString(item.capabilityOperation),
      carryForwardEligible: asBoolean(item.carryForwardEligible),
    }))
    .filter(item => item.objectiveId.length > 0)

  const carriedPrerequisites: M2CarriedPrerequisiteSummary[] = (Array.isArray(raw.carriedPrerequisites) ? raw.carriedPrerequisites : [])
    .filter(isRecord)
    .map(item => ({
      conceptId: asString(item.conceptId),
      conceptKey: asString(item.conceptKey),
      conceptLabel: asString(item.conceptLabel, 'Verified concept'),
      capabilityId: asString(item.capabilityId),
      capabilityKey: asString(item.capabilityKey),
      capabilityOperation: asString(item.capabilityOperation, 'Apply concept'),
      proofTier: (item.proofTier === 'retained' ? 'retained' : 'independent') as 'independent' | 'retained',
      sourceObjectiveId: asString(item.sourceObjectiveId),
      sourceMappingId: asString(item.sourceMappingId),
    }))
    .filter(item => item.conceptKey.length > 0)

  const nextDepth = typeof nlp.targetDepth === 'string' && VALID_PROGRESSION_DEPTHS.has(nlp.targetDepth)
    ? nlp.targetDepth as M2ProgressionDepth
    : 'working'
  const blueprintDesiredDepth = nlp.blueprintDesiredDepth === 'overview' || nlp.blueprintDesiredDepth === 'deep'
    ? nlp.blueprintDesiredDepth
    : 'working'

  return {
    learningVoidId,
    subjectTitle: asString(raw.subjectTitle, 'Untitled subject'),
    voidStatus: asString(raw.voidStatus, 'active'),
    currentLifecycle: asLifecycle(raw.currentLifecycle),
    currentLevel: Math.max(1, Math.trunc(asFiniteNumber(raw.currentLevel, 1))),
    currentDepth,
    progressionStatus,
    profileRevision: asNullableNumber(raw.profileRevision),
    parentLearningVoidId: asNullableString(raw.parentLearningVoidId),
    advancedToLearningVoidId: asNullableString(raw.advancedToLearningVoidId),
    readiness: {
      eligibleForProgression: asBoolean(r.eligibleForProgression),
      canAdvanceToNextLevel: asBoolean(r.canAdvanceToNextLevel),
      canMoveToMaintenance: asBoolean(r.canMoveToMaintenance),
      recommendedAction,
      blockingReason,
      totalObjectiveCount: Math.max(0, Math.trunc(asFiniteNumber(r.totalObjectiveCount))),
      verifiedCapabilityCount: Math.max(0, Math.trunc(asFiniteNumber(r.verifiedCapabilityCount))),
      independentCount: Math.max(0, Math.trunc(asFiniteNumber(r.independentCount))),
      retainedCount: Math.max(0, Math.trunc(asFiniteNumber(r.retainedCount))),
      carriedConceptCount: Math.max(0, Math.trunc(asFiniteNumber(r.carriedConceptCount))),
      excludedWithdrawnCount: Math.max(0, Math.trunc(asFiniteNumber(r.excludedWithdrawnCount))),
      excludedDisputedCount: Math.max(0, Math.trunc(asFiniteNumber(r.excludedDisputedCount))),
      excludedNonExactCount: Math.max(0, Math.trunc(asFiniteNumber(r.excludedNonExactCount))),
    },
    verifiedCapabilities,
    carriedPrerequisites,
    nextLevelProposal: {
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      parentLearningVoidId: asString(nlp.parentLearningVoidId, learningVoidId),
      nextLevel: Math.max(2, Math.trunc(asFiniteNumber(nlp.nextLevel, 2))),
      levelTag: asString(nlp.levelTag, 'Level 2'),
      baseSubjectTitle: asString(nlp.baseSubjectTitle, asString(raw.subjectTitle, 'Subject')),
      proposedTitle: asString(nlp.proposedTitle, `${asString(raw.subjectTitle, 'Subject')} — Level 2`),
      currentDepth,
      targetDepth: nextDepth,
      targetDepthTag: asString(nlp.targetDepthTag, nextDepth),
      blueprintDesiredDepth,
      recommendedWeeklyMinutes: Math.max(
        M2_MIN_BLOCK_MINUTES,
        Math.round(asFiniteNumber(nlp.recommendedWeeklyMinutes, M2_DEFAULT_ACTIVE_WEEKLY_MINUTES)),
      ),
      carriedConceptIds: (Array.isArray(nlp.carriedConceptIds) ? nlp.carriedConceptIds : []).filter((v): v is string => typeof v === 'string'),
      inheritedPrerequisiteKeys: (Array.isArray(nlp.inheritedPrerequisiteKeys) ? nlp.inheritedPrerequisiteKeys : []).filter((v): v is string => typeof v === 'string'),
      carriedPrerequisites,
    },
    maintenanceProposal: {
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      fsrsPolicyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
      scheduleSource: mp.scheduleSource === 'fsrs7_clocks' ? 'fsrs7_clocks' : 'mastery_fallback',
      recommendedCadenceDays: Math.max(
        M2_EXPANDING_MAPS_LIMITS.minMaintenanceCadenceDays,
        Math.round(asFiniteNumber(mp.recommendedCadenceDays, M2_EXPANDING_MAPS_LIMITS.defaultMixedCadenceDays)),
      ),
      recommendedWeeklyMaintenanceMinutes: Math.max(
        M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes,
        Math.round(asFiniteNumber(mp.recommendedWeeklyMaintenanceMinutes, M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES)),
      ),
      dueRecallSummary: {
        totalTrackedCapabilities: Math.max(0, Math.trunc(asFiniteNumber(due.totalTrackedCapabilities))),
        fsrsClockCount: Math.max(0, Math.trunc(asFiniteNumber(due.fsrsClockCount))),
        dueNowCount: Math.max(0, Math.trunc(asFiniteNumber(due.dueNowCount))),
        dueWithin7DaysCount: Math.max(0, Math.trunc(asFiniteNumber(due.dueWithin7DaysCount))),
        dueWithin30DaysCount: Math.max(0, Math.trunc(asFiniteNumber(due.dueWithin30DaysCount))),
        nextRecallDueAtUtcMs: asNullableNumber(due.nextRecallDueAtUtcMs),
        averageStabilityDays: asNullableNumber(due.averageStabilityDays),
        lowestRetrievability: asNullableNumber(due.lowestRetrievability),
      },
    },
  }
}

export function sanitizeIcsExportResponse(raw: unknown): DailyLoopIcsExportDto | null {
  if (!isRecord(raw)) return null
  const version = raw.version
  const mimeType = raw.mimeType
  const filename = asString(raw.filename).trim()
  const icsContent = asString(raw.icsContent)
  const eventCount = Math.max(0, Math.trunc(asFiniteNumber(raw.eventCount)))
  if (
    version !== LEARN_M2_ICS_EXPORT_VERSION
    || mimeType !== LEARN_M2_ICS_MIME_TYPE
    || !filename.endsWith('.ics')
    || !icsContent.includes('BEGIN:VCALENDAR')
    || !icsContent.includes('END:VCALENDAR')
  ) {
    return null
  }
  return {
    version,
    filename,
    mimeType,
    eventCount,
    icsContent,
  }
}

export function sanitizeTranscriptExportResponse(raw: unknown): VerifiedAcademicTranscriptExport | null {
  const parsed = verifiedAcademicTranscriptExportSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

// ============================================================================
// Client-to-server contract validators matching Convex validators verbatim (G-02)
// ============================================================================

export function assertValidTargetWeeklyMinutesClient(value: number, label = 'Target weekly minutes'): number {
  if (!Number.isSafeInteger(value) || value < M2_MIN_BLOCK_MINUTES || value > M2_MAX_WEEKLY_MINUTES_CAP) {
    throw new Error(`${label} must be a whole number between ${M2_MIN_BLOCK_MINUTES} and ${M2_MAX_WEEKLY_MINUTES_CAP} minutes`)
  }
  return value
}

export function validatePortfolioSettingsPayload(input: {
  learningVoidId: string
  lifecycle: M2SubjectLifecycle
  priority: M2SubjectPriority
  targetWeeklyMinutes?: number
}): {
  learningVoidId: string
  lifecycle: M2SubjectLifecycle
  priority: M2SubjectPriority
  targetWeeklyMinutes?: number
} {
  const id = input.learningVoidId.trim()
  if (!id) throw new Error('Subject ID is required')
  if (!VALID_LIFECYCLES.has(input.lifecycle)) throw new Error('Invalid subject lifecycle')
  if (!VALID_PRIORITIES.has(input.priority)) throw new Error('Invalid subject priority')
  const targetWeeklyMinutes = input.targetWeeklyMinutes !== undefined
    ? assertValidTargetWeeklyMinutesClient(input.targetWeeklyMinutes)
    : undefined
  return {
    learningVoidId: id,
    lifecycle: input.lifecycle,
    priority: input.priority,
    ...(targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes } : {}),
  }
}

export function validateMisconceptionUpdatePayload(input: {
  tag: string
  objectiveId?: string
  conceptKey?: string
  status: M2MisconceptionStatus
  learnerNote?: string
}): {
  tag: string
  objectiveId?: string
  conceptKey?: string
  status: M2MisconceptionStatus
  learnerNote?: string
} {
  const cleanedTag = input.tag.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (!cleanedTag || !DAILY_LOOP_SAFE_MISCONCEPTION_TAG_RE.test(cleanedTag)) {
    throw new Error('Misconception tag must be a non-empty safe identifier up to 100 characters')
  }
  if (!VALID_MISCONCEPTION_STATUSES.has(input.status)) {
    throw new Error('Invalid misconception status')
  }
  let conceptKey: string | undefined
  if (input.conceptKey !== undefined) {
    const cleaned = input.conceptKey.normalize('NFKC').trim()
    if (cleaned.length > DAILY_LOOP_MAX_CONCEPT_KEY_CHARS) {
      throw new Error(`Concept key must not exceed ${DAILY_LOOP_MAX_CONCEPT_KEY_CHARS} characters`)
    }
    if (cleaned.length > 0) conceptKey = cleaned
  }
  let learnerNote: string | undefined
  if (input.learnerNote !== undefined) {
    const cleaned = input.learnerNote.normalize('NFKC').trim()
    if (cleaned.length > DAILY_LOOP_MAX_LEARNER_NOTE_CHARS) {
      throw new Error(`Learner note must not exceed ${DAILY_LOOP_MAX_LEARNER_NOTE_CHARS} characters`)
    }
    if (cleaned.length > 0) learnerNote = cleaned
  }
  const objectiveId = input.objectiveId?.trim() || undefined
  return {
    tag: cleanedTag,
    ...(objectiveId ? { objectiveId } : {}),
    ...(conceptKey ? { conceptKey } : {}),
    status: input.status,
    ...(learnerNote !== undefined ? { learnerNote } : {}),
  }
}

export function validateMoveToMaintenancePayload(input: {
  learningVoidId: string
  maintenanceCadenceDays?: number
  targetWeeklyMinutes?: number
  expectedProfileRevision?: number
  nowUtcMs?: number
}): {
  learningVoidId: string
  maintenanceCadenceDays?: number
  targetWeeklyMinutes?: number
  expectedProfileRevision?: number
  nowUtcMs?: number
} {
  const id = input.learningVoidId.trim()
  if (!id) throw new Error('Subject ID is required')
  const cadence = input.maintenanceCadenceDays !== undefined
    ? validateMaintenanceCadenceDays(input.maintenanceCadenceDays)
    : undefined
  let weeklyMinutes: number | undefined
  if (input.targetWeeklyMinutes !== undefined) {
    if (
      !Number.isSafeInteger(input.targetWeeklyMinutes)
      || input.targetWeeklyMinutes < M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes
      || input.targetWeeklyMinutes > M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes
    ) {
      throw new Error(
        `Maintenance weekly minutes must be between ${M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes} and ${M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes}`,
      )
    }
    weeklyMinutes = input.targetWeeklyMinutes
  }
  if (input.expectedProfileRevision !== undefined && (!Number.isSafeInteger(input.expectedProfileRevision) || input.expectedProfileRevision < 0)) {
    throw new Error('Profile revision must be a non-negative integer')
  }
  return {
    learningVoidId: id,
    ...(cadence !== undefined ? { maintenanceCadenceDays: cadence } : {}),
    ...(weeklyMinutes !== undefined ? { targetWeeklyMinutes: weeklyMinutes } : {}),
    ...(input.expectedProfileRevision !== undefined ? { expectedProfileRevision: input.expectedProfileRevision } : {}),
    ...(input.nowUtcMs !== undefined ? { nowUtcMs: Math.trunc(input.nowUtcMs) } : {}),
  }
}

export function validateAdvanceNextLevelPayload(input: {
  learningVoidId: string
  idempotencyKey: string
  parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle
  nextTitle?: string
  targetWeeklyMinutes?: number
  maintenanceCadenceDays?: number
  expectedProfileRevision?: number
  nowUtcMs?: number
}): {
  learningVoidId: string
  idempotencyKey: string
  parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle
  nextTitle?: string
  targetWeeklyMinutes?: number
  maintenanceCadenceDays?: number
  expectedProfileRevision?: number
  nowUtcMs?: number
} {
  const id = input.learningVoidId.trim()
  if (!id) throw new Error('Subject ID is required')
  const idempotencyKey = normalizeExpandingMapsIdempotencyKey(input.idempotencyKey)
  if (!VALID_POST_ADVANCE_LIFECYCLES.has(input.parentLifecycleAfterAdvance)) {
    throw new Error('Parent lifecycle after advance must be maintenance or archived')
  }
  let nextTitle: string | undefined
  if (input.nextTitle !== undefined) {
    if (CONTROL_CHARS_RE.test(input.nextTitle)) {
      throw new Error('Next level title contains invalid control characters')
    }
    const cleaned = input.nextTitle.replace(/\s+/gu, ' ').trim()
    if (!cleaned || cleaned.length > M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits) {
      throw new Error(`Next level title must be between 1 and ${M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits} characters`)
    }
    nextTitle = cleaned
  }
  const targetWeeklyMinutes = input.targetWeeklyMinutes !== undefined
    ? assertValidTargetWeeklyMinutesClient(input.targetWeeklyMinutes)
    : undefined
  const maintenanceCadenceDays = input.maintenanceCadenceDays !== undefined
    ? validateMaintenanceCadenceDays(input.maintenanceCadenceDays)
    : undefined
  if (input.expectedProfileRevision !== undefined && (!Number.isSafeInteger(input.expectedProfileRevision) || input.expectedProfileRevision < 0)) {
    throw new Error('Profile revision must be a non-negative integer')
  }
  return {
    learningVoidId: id,
    idempotencyKey,
    parentLifecycleAfterAdvance: input.parentLifecycleAfterAdvance,
    ...(nextTitle !== undefined ? { nextTitle } : {}),
    ...(targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes } : {}),
    ...(maintenanceCadenceDays !== undefined ? { maintenanceCadenceDays } : {}),
    ...(input.expectedProfileRevision !== undefined ? { expectedProfileRevision: input.expectedProfileRevision } : {}),
    ...(input.nowUtcMs !== undefined ? { nowUtcMs: Math.trunc(input.nowUtcMs) } : {}),
  }
}

export function validateHorizonDaysClient(horizonDays: number): number {
  if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > M2_MAX_HORIZON_DAYS) {
    throw new Error(`Horizon days must be between 1 and ${M2_MAX_HORIZON_DAYS}`)
  }
  return horizonDays
}

function formatTotalMinutesAsHhMm(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.trunc(totalMinutes)))
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0')
  const mm = String(clamped % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * Ensures `dailyWindows` cover at least `targetCapMinutes` per week without overlaps
 * so raising `weeklyMinutesCap` actually raises `effectiveWeeklyBudgetMinutes`
 * (since `effectiveWeeklyBudgetMinutes = Math.min(weeklyMinutesCap, totalWindowMinutesPerWeek)`).
 */
export function expandDailyWindowsForTargetCap(
  dailyWindows: readonly M2DailyWindow[],
  targetCapMinutes: number,
  timezone = 'UTC',
  minRestMinutes: number = M2_DEFAULT_MIN_REST_MINUTES,
): M2DailyWindow[] {
  const clampedTarget = Math.min(M2_MAX_WEEKLY_MINUTES_CAP, Math.max(M2_MIN_WEEKLY_MINUTES_CAP, Math.round(targetCapMinutes)))
  const baseWindows: M2DailyWindow[] = dailyWindows.length > 0
    ? dailyWindows.map(w => ({ weekday: w.weekday, start: w.start, end: w.end }))
    : [
        { weekday: 1, start: '18:00', end: '19:00' },
        { weekday: 2, start: '18:00', end: '19:00' },
        { weekday: 3, start: '18:00', end: '19:00' },
        { weekday: 4, start: '18:00', end: '19:00' },
        { weekday: 5, start: '18:00', end: '19:00' },
      ]

  const validatedBase = validateWeeklyAvailabilityBudget({
    timezone,
    weeklyMinutesCap: clampedTarget,
    dailyWindows: baseWindows,
    minRestMinutes,
  })
  if (validatedBase.totalWindowMinutesPerWeek >= clampedTarget) {
    return validatedBase.dailyWindows
  }

  let deficit = clampedTarget - validatedBase.totalWindowMinutesPerWeek
  const byDay = new Map<number, Array<{ startMinutes: number, endMinutes: number }>>()
  for (let d = 1; d <= 7; d++) byDay.set(d, [])
  for (const w of validatedBase.dailyWindows) {
    byDay.get(w.weekday)!.push({
      startMinutes: parseTimeOfDay(w.start).totalMinutes,
      endMinutes: parseTimeOfDay(w.end).totalMinutes,
    })
  }

  // 1. Add weekend/empty-day windows first (10:00–11:30 or needed slice) before extending late evenings.
  for (const weekday of [6, 7, 1, 2, 3, 4, 5]) {
    if (deficit <= 0) break
    const existing = byDay.get(weekday)!
    if (existing.length > 0) continue
    const addMins = Math.min(deficit, 120)
    const blockMins = Math.max(M2_MIN_BLOCK_MINUTES, addMins)
    const startMinutes = 10 * 60
    existing.push({ startMinutes, endMinutes: startMinutes + blockMins })
    deficit -= blockMins
  }

  // 2. Extend existing windows cleanly without colliding with later windows on the same day.
  for (let pass = 0; pass < 3 && deficit > 0; pass++) {
    for (let weekday = 1; weekday <= 7 && deficit > 0; weekday++) {
      const entries = byDay.get(weekday)!
      entries.sort((a, b) => a.startMinutes - b.startMinutes)
      for (let i = 0; i < entries.length && deficit > 0; i++) {
        const current = entries[i]!
        const nextLimit = i + 1 < entries.length ? entries[i + 1]!.startMinutes : 23 * 60 + 45
        const roomAfter = Math.max(0, nextLimit - current.endMinutes)
        if (roomAfter > 0) {
          const gain = Math.min(roomAfter, deficit, 90)
          current.endMinutes += gain
          deficit -= gain
        }
        if (deficit <= 0) break
        const prevLimit = i > 0 ? entries[i - 1]!.endMinutes : 6 * 60
        const roomBefore = Math.max(0, current.startMinutes - prevLimit)
        if (roomBefore > 0) {
          const gain = Math.min(roomBefore, deficit, 90)
          current.startMinutes -= gain
          deficit -= gain
        }
      }
    }
  }

  const nextWindows: M2DailyWindow[] = []
  for (let weekday = 1; weekday <= 7; weekday++) {
    const entries = byDay.get(weekday)!.sort((a, b) => a.startMinutes - b.startMinutes)
    for (const entry of entries) {
      nextWindows.push({
        weekday,
        start: formatTotalMinutesAsHhMm(entry.startMinutes),
        end: formatTotalMinutesAsHhMm(entry.endMinutes),
      })
    }
  }

  return validateWeeklyAvailabilityBudget({
    timezone,
    weeklyMinutesCap: clampedTarget,
    dailyWindows: nextWindows,
    minRestMinutes,
  }).dailyWindows
}

// ============================================================================
// Formatting & Presentation Helpers (Zero streaks, zero numeric percentages)
// ============================================================================

export function formatMinutesCompact(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes))
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  if (hours === 0) return `${mins}m`
  return `${hours}h ${String(mins).padStart(2, '0')}m`
}

export function formatBudgetMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes))
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  return `${hours}h ${String(mins).padStart(2, '0')}m`
}

export function formatHoursDecimal(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes))
  const hours = safe / 60
  if (Number.isInteger(hours)) return `${hours.toFixed(1)}h`
  const rounded = Math.round(hours * 100) / 100
  return `${rounded}h`
}

export function formatEnergyModeLabel(mode: M2DailyEnergyMode): string {
  switch (mode) {
    case 'full_45':
      return 'Full 45m'
    case 'standard_25':
      return 'Standard 25m'
    case 'minimum_15':
      return '15-min Minimum Day'
  }
}

export function formatEnergyModeShortLabel(mode: M2DailyEnergyMode): string {
  switch (mode) {
    case 'full_45':
      return 'Full 45m'
    case 'standard_25':
      return 'Std 25m'
    case 'minimum_15':
      return '15m Min'
  }
}

export function formatStartSessionCta(mode: M2DailyEnergyMode, plannedMinutes?: number): string {
  const mins = plannedMinutes && plannedMinutes > 0 ? plannedMinutes : M2_ENERGY_MODE_MINUTES[mode]
  switch (mode) {
    case 'full_45':
      return `Start ${mins}m sequence`
    case 'standard_25':
      return `Start ${mins}m session`
    case 'minimum_15':
      return `Start ${mins}m Minimum Day`
  }
}

export function formatLifecycleLabel(lifecycle: M2SubjectLifecycle): string {
  switch (lifecycle) {
    case 'active':
      return 'Active'
    case 'maintenance':
      return 'Maintenance'
    case 'paused':
      return 'Paused'
    case 'archived':
      return 'Archived'
  }
}

export function formatPriorityLabel(priority: M2SubjectPriority): string {
  switch (priority) {
    case 'high':
      return 'High'
    case 'medium':
      return 'Medium'
    case 'low':
      return 'Low'
  }
}

export function formatMisconceptionStatusLabel(status: M2MisconceptionStatus): string {
  switch (status) {
    case 'active':
      return 'Active'
    case 'improving':
      return 'Improving'
    case 'resolved':
      return 'Resolved'
  }
}

export function formatDepthLabel(depth: M2ProgressionDepth): string {
  switch (depth) {
    case 'foundational':
      return 'Foundational'
    case 'working':
      return 'Working'
    case 'advanced':
      return 'Advanced'
    case 'mastery_level_n':
      return 'Deep mastery'
  }
}

export function formatBlockingReasonLabel(reason: M2ProgressionBlockingReason | null): string {
  switch (reason) {
    case 'void_status_ineligible':
      return 'Finish setting up this subject before advancing.'
    case 'no_objectives':
      return 'No learning objectives are active yet.'
    case 'no_verified_capabilities':
      return 'Complete at least one verified unassisted check to evaluate progression.'
    case 'incomplete_objectives':
      return 'Keep building verified capabilities before advancing to the next level.'
    case 'max_level_reached':
      return 'Maximum progression level reached; maintenance recall remains available.'
    case null:
      return ''
  }
}

export function formatUnplacedReflowReason(reason: M2UnplacedReflowSession['reason']): string {
  switch (reason) {
    case 'weekly_budget_exhausted':
      return 'Your weekly study budget is full. Raise your cap or keep the session for next week.'
    case 'inventory_truncated':
      return 'Schedule history exceeded the safe scan cap, so reflow paused to prevent overlaps.'
    case 'no_free_slot_in_horizon':
      return 'No open study window was available in the next two weeks without overlapping existing sessions.'
  }
}

export function formatLocalDateHeading(localDate: string): string {
  try {
    const parsed = parseLocalDate(localDate)
    const utcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0)
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(utcMs)
  }
  catch {
    return localDate
  }
}

export function formatLocalDateShort(localDate: string): string {
  try {
    const parsed = parseLocalDate(localDate)
    const utcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0)
    const parts = new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).formatToParts(utcMs)
    const weekday = parts.find(p => p.type === 'weekday')?.value ?? ''
    const day = parts.find(p => p.type === 'day')?.value ?? ''
    return weekday && day ? `${weekday} ${day}` : localDate
  }
  catch {
    return localDate
  }
}

export function formatWeekdayOnly(localDate: string): string {
  try {
    const parsed = parseLocalDate(localDate)
    const utcMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0)
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    }).format(utcMs)
  }
  catch {
    return 'Today'
  }
}

export function formatMonthDayRange(startLocalDate: string, endLocalDate: string): string {
  try {
    const s = parseLocalDate(startLocalDate)
    const e = parseLocalDate(endLocalDate)
    const sMs = Date.UTC(s.year, s.month - 1, s.day, 12, 0, 0)
    const eMs = Date.UTC(e.year, e.month - 1, e.day, 12, 0, 0)
    const startFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(sMs)
    if (s.month === e.month && s.year === e.year) {
      return `${startFmt}–${e.day}`
    }
    const endFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(eMs)
    return `${startFmt}–${endFmt}`
  }
  catch {
    return `${startLocalDate} – ${endLocalDate}`
  }
}

export function formatSlotDateTime(utcMs: number, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: timezone,
    }).format(utcMs)
  }
  catch {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }).format(utcMs)
  }
}

export function abbreviateSubjectForRibbon(title: string): string {
  const cleaned = title.replace(/\s+/gu, ' ').trim()
  if (cleaned.length <= 10) return cleaned
  const words = cleaned.split(/\s+/u).filter(w => w.length > 0 && w !== '&' && w.toLowerCase() !== 'and')
  if (words.length >= 2) {
    const initials = words.slice(0, 2).map(w => w[0]!.toUpperCase()).join('')
    if (initials.length === 2) return initials
  }
  return `${cleaned.slice(0, 6).trimEnd()}…`
}

export function buildSevenDayRibbon(
  timetable: CrossSubjectTimetableResult | null,
  nowUtcMs: number,
  timezone = 'UTC',
  energyMode?: M2DailyEnergyMode,
  activeEnergyPlan?: DailyEnergyPlanResult | null,
): DailyLoopWeekRibbonCell[] {
  const effectiveTz = timetable?.timezone || timezone || 'UTC'
  const todayLocalDate = localDateAtInstant(nowUtcMs, effectiveTz)
  const startStr = timetable?.windowStartLocalDate || weekStartLocalDate(todayLocalDate)
  let startDate
  try {
    startDate = parseLocalDate(startStr)
  }
  catch {
    startDate = parseLocalDate(weekStartLocalDate(todayLocalDate))
  }

  const blocksByDay = new Map<string, M2TimetableBlock[]>()
  for (const block of timetable?.blocks ?? []) {
    const list = blocksByDay.get(block.localDate) ?? []
    list.push(block)
    blocksByDay.set(block.localDate, list)
  }

  const cells: DailyLoopWeekRibbonCell[] = []
  for (let offset = 0; offset < 7; offset++) {
    const date = startDate.add({ days: offset })
    const dateStr = date.toString()
    const isToday = dateStr === todayLocalDate
    const dayBlocks = blocksByDay.get(dateStr) ?? []

    let summaryText = 'Open'
    let totalMinutes = 0

    if (isToday && activeEnergyPlan && activeEnergyPlan.localDate === dateStr && activeEnergyPlan.selectedItems.length > 0) {
      totalMinutes = activeEnergyPlan.plannedMinutes
      const parts = activeEnergyPlan.selectedItems.slice(0, 2).map(item =>
        `${abbreviateSubjectForRibbon(item.subjectTitle)} · ${item.plannedMinutes}m${energyMode === 'minimum_15' ? ' min' : ''}`,
      )
      summaryText = parts.join(' · ')
      if (activeEnergyPlan.selectedItems.length > 2) {
        summaryText += ` +${activeEnergyPlan.selectedItems.length - 2}`
      }
    }
    else if (dayBlocks.length > 0) {
      totalMinutes = dayBlocks.reduce((sum, b) => sum + b.durationMinutes, 0)
      const parts = dayBlocks.slice(0, 2).map(b =>
        `${abbreviateSubjectForRibbon(b.subjectTitle)} · ${b.durationMinutes}m`,
      )
      summaryText = parts.join(' · ')
      if (dayBlocks.length > 2) {
        summaryText += ` +${dayBlocks.length - 2}`
      }
    }

    cells.push({
      localDate: dateStr,
      shortDayLabel: formatLocalDateShort(dateStr),
      fullDayLabel: formatLocalDateHeading(dateStr),
      isToday,
      summaryText,
      totalMinutes,
      blocks: dayBlocks,
    })
  }

  return cells
}

export function buildFeasibilityTradeoffOptions(
  feasibility: SubjectFeasibilityResult | null,
): DailyLoopFeasibilityTradeoffOption[] {
  if (!feasibility || feasibility.status === 'fits_within_budget') return []

  const requiredToFree = Math.max(
    feasibility.deficitMinutes,
    feasibility.totalRequestedMinutes - feasibility.effectiveWeeklyBudgetMinutes,
  )
  if (requiredToFree <= 0) return []

  const options: DailyLoopFeasibilityTradeoffOption[] = []

  // Only offer rebalance when totalFreed covers the full deficit
  // (totalRequestedMinutes - totalFreed <= effectiveWeeklyBudgetMinutes).
  if (feasibility.proposedRebalances.length > 0) {
    const seenRebalanceIds = new Set<string>()
    const validRebalances: M2ProposedRebalance[] = []
    let totalFreed = 0
    for (const r of feasibility.proposedRebalances) {
      if (seenRebalanceIds.has(r.learningVoidId)) continue
      const fromRange = Math.max(0, r.currentWeeklyMinutes - r.proposedWeeklyMinutes)
      const fromDelta = r.deltaMinutes < 0 ? -r.deltaMinutes : 0
      const freed = Math.min(fromRange, fromDelta)
      if (freed <= 0) continue
      seenRebalanceIds.add(r.learningVoidId)
      validRebalances.push(r)
      totalFreed += freed
    }

    if (
      validRebalances.length > 0
      && totalFreed >= requiredToFree
      && feasibility.totalRequestedMinutes - totalFreed <= feasibility.effectiveWeeklyBudgetMinutes
    ) {
      const first = validRebalances[0]!
      const label = validRebalances.length === 1
        ? `Trim ${first.title} from ${formatMinutesCompact(first.currentWeeklyMinutes)} to ${formatMinutesCompact(first.proposedWeeklyMinutes)}/wk`
        : `Rebalance ${validRebalances.length} lower-priority tracks (−${formatMinutesCompact(totalFreed)}/wk)`
      const balancedTotal = Math.max(0, feasibility.totalRequestedMinutes - totalFreed)
      options.push({
        id: `rebalance:${validRebalances.map(r => r.learningVoidId).join(',')}`,
        kind: 'rebalance',
        label,
        impactLabel: `−${formatMinutesCompact(totalFreed)} → ${formatBudgetMinutes(balancedTotal)} / ${formatBudgetMinutes(feasibility.effectiveWeeklyBudgetMinutes)} · 0 overlaps`,
        rebalances: validRebalances,
      })
    }
  }

  // Offer an individual lifecycle change ONLY when it covers the full deficit.
  // When no single lifecycle change covers the full deficit, accumulate changes
  // deterministically in order until sum(minutesFreed) >= requiredToFree and offer
  // that grouped cumulative plan ONLY if it covers the full deficit.
  const seenLifecycleIds = new Set<string>()
  const uniqueLifecycleChanges: M2SuggestedLifecycleChange[] = []
  for (const change of feasibility.suggestedLifecycleChanges) {
    if (seenLifecycleIds.has(change.learningVoidId) || change.minutesFreed <= 0) continue
    seenLifecycleIds.add(change.learningVoidId)
    uniqueLifecycleChanges.push(change)
  }

  let hasSingleSufficientLifecycle = false
  for (const change of uniqueLifecycleChanges) {
    if (
      change.minutesFreed >= requiredToFree
      && feasibility.totalRequestedMinutes - change.minutesFreed <= feasibility.effectiveWeeklyBudgetMinutes
    ) {
      hasSingleSufficientLifecycle = true
      const actionVerb = change.suggestedLifecycle === 'paused' ? 'Paused' : 'Maintenance'
      const balancedTotal = Math.max(0, feasibility.totalRequestedMinutes - change.minutesFreed)
      options.push({
        id: `lifecycle:${change.learningVoidId}:${change.suggestedLifecycle}`,
        kind: 'lifecycle',
        label: `Move ${change.title} from ${formatLifecycleLabel(change.currentLifecycle)} to ${actionVerb}`,
        impactLabel: `−${formatMinutesCompact(change.minutesFreed)} → ${formatBudgetMinutes(balancedTotal)} / ${formatBudgetMinutes(feasibility.effectiveWeeklyBudgetMinutes)} · 0 overlaps`,
        changes: [change],
      })
    }
  }

  if (!hasSingleSufficientLifecycle && uniqueLifecycleChanges.length > 1) {
    const grouped: M2SuggestedLifecycleChange[] = []
    let cumulativeFreed = 0
    for (const change of uniqueLifecycleChanges) {
      grouped.push(change)
      cumulativeFreed += change.minutesFreed
      if (cumulativeFreed >= requiredToFree) break
    }
    if (
      grouped.length > 1
      && cumulativeFreed >= requiredToFree
      && feasibility.totalRequestedMinutes - cumulativeFreed <= feasibility.effectiveWeeklyBudgetMinutes
    ) {
      const allPaused = grouped.every(c => c.suggestedLifecycle === 'paused')
      const summaryNames = grouped
        .map(c => allPaused
          ? c.title
          : `${c.title} → ${c.suggestedLifecycle === 'paused' ? 'Paused' : 'Maintenance'}`)
        .join(', ')
      const label = allPaused
        ? `Pause ${grouped.length} subjects (${summaryNames})`
        : `Adjust ${grouped.length} subjects (${summaryNames})`
      const balancedTotal = Math.max(0, feasibility.totalRequestedMinutes - cumulativeFreed)
      options.push({
        id: `lifecycle:${grouped.map(c => `${c.learningVoidId}:${c.suggestedLifecycle}`).join(',')}`,
        kind: 'lifecycle',
        label,
        impactLabel: `−${formatMinutesCompact(cumulativeFreed)} → ${formatBudgetMinutes(balancedTotal)} / ${formatBudgetMinutes(feasibility.effectiveWeeklyBudgetMinutes)} · 0 overlaps`,
        changes: grouped,
      })
    }
  }

  // Only offer raise_cap when raising within M2_MAX_WEEKLY_MINUTES_CAP actually covers totalRequestedMinutes.
  const nextCap = Math.max(
    feasibility.totalRequestedMinutes,
    feasibility.effectiveWeeklyBudgetMinutes + requiredToFree,
  )
  if (nextCap >= feasibility.totalRequestedMinutes && nextCap <= M2_MAX_WEEKLY_MINUTES_CAP) {
    options.push({
      id: `raise-cap:${nextCap}`,
      kind: 'raise_cap',
      label: `Raise weekly budget to ${formatBudgetMinutes(nextCap)}`,
      impactLabel: 'Keeps all active & maintenance tracks · 0 overlaps',
      nextWeeklyMinutesCap: nextCap,
    })
  }

  return options
}

export function downloadTextArtifact(
  filename: string,
  content: string,
  mimeType: string,
): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof Blob === 'undefined') {
    return false
  }
  const safeName = filename.replace(/[/\\?%*:|"<>]/gu, '-').trim() || 'budds-export.txt'
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = safeName
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    return true
  }
  finally {
    URL.revokeObjectURL(url)
  }
}

export function buildAdvanceIdempotencyKey(
  learningVoidId: string,
  parentLifecycleAfterAdvance: M2ParentPostAdvanceLifecycle,
  nextTitle?: string,
  targetWeeklyMinutes?: number,
  maintenanceCadenceDays?: number,
): string {
  const slug = [
    'm2-adv',
    learningVoidId.replace(/[^A-Za-z0-9._-]/gu, '').slice(0, 32),
    parentLifecycleAfterAdvance,
    targetWeeklyMinutes ?? 'def',
    maintenanceCadenceDays ?? 'def',
    (nextTitle ?? '').trim().slice(0, 24).replace(/[^A-Za-z0-9._-]/gu, '-'),
  ].join(':')
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : `${Date.now().toString(36)}`
  return normalizeExpandingMapsIdempotencyKey(`${slug}:${suffix}`.slice(0, M2_EXPANDING_MAPS_LIMITS.maxIdempotencyKeyCodeUnits))
}
