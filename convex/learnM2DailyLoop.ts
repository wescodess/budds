import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { hasLearnSessionReflowAuthority } from './lib/learnV2FixedChecks'
import { assertStoredOrdinaryScope, hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { sameStoredTeachingRef } from './lib/learnV2TeachingErrors'
import { LEARN_DELAYED_DELIVERY_VERSION, patchLearnSession, projectLearnSessionState, readLearnSessionFromOriginal } from './lib/learnV2SessionStates'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { assertSubjectEnrollmentQuotaInTx } from './learnM3Billing'
import {
  HAS_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CAPABILITIES,
  LEARN_M2_DAILY_LOOP_CLEANUP_BATCH_SIZE,
  LEARN_M2_DAILY_LOOP_POLICY_VERSION,
  LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
} from '../shared/learn-m2-capabilities'
import {
  computeCrossSubjectTimetable as runCrossSubjectTimetable,
  computeDailyEnergyPlan,
  computeGuiltFreeMissedSessionReflow,
  evaluateSubjectFeasibility,
  localDateAtInstant,
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  M2_DEFAULT_MIN_REST_MINUTES,
  M2_MAX_HORIZON_DAYS,
  M2_MAX_WEEKLY_MINUTES_CAP,
  M2_MIN_BLOCK_MINUTES,
  m2DailyEnergyModeValidator,
  m2DailyWindowValidator,
  m2HintTierValidator,
  m2MisconceptionStatusValidator,
  m2ResumePhaseValidator,
  m2SessionPhaseValidator,
  m2SubjectLifecycleValidator,
  m2SubjectPriorityValidator,
  m2TimerStateValidator,
  parseLocalDate,
  resolveLocalInstant,
  validateWeeklyAvailabilityBudget,
  weekStartLocalDate,
  type M2DailyWindow,
  type M2ExistingSessionInterval,
  type M2PortfolioSubjectInput,
  type M2ReflowMissedSessionInput,
  type M2SubjectLifecycle,
  type M2SubjectPriority,
  type M2WeeklyAvailabilityBudget,
} from '../shared/learn-m2-timetable'

const MAX_DRAFT_CHARS = 24_000
const MAX_ACTIVE_STUDY_SECONDS = 86_400
const MAX_ACTIVE_SECONDS_SAVE_DELTA = 14_400
const MAX_MISCONCEPTION_TAG_CHARS = 100
const MAX_CONCEPT_KEY_CHARS = 128
const MAX_LEARNER_NOTE_CHARS = 1_000
const MAX_CANDIDATE_TITLE_CHARS = 200
const MAX_PORTFOLIO_SUBJECTS = 64
const MAX_SESSIONS_SCAN = 256
const MAX_SESSION_DURATION_PADDING_MS = 24 * 60 * 60 * 1000
const MAX_ATTEMPTS_SCAN = 256
const MAX_RESOLUTIONS_SCAN = 256
const MAX_MASTERY_RECORDS_SCAN = 256
const MAX_POST_SEAL_SOURCE_LOOKUP = 1
const SAFE_MISCONCEPTION_TAG_RE = /^[A-Za-z0-9._:/ -]{1,100}$/u
const ALLOWED_MISCONCEPTION_ATTEMPT_KINDS = new Set<string | undefined>([
  undefined,
  'independent_application',
])
const MINUTE_MS = 60_000

const DEFAULT_DAILY_WINDOWS: readonly M2DailyWindow[] = Object.freeze([
  { weekday: 1, start: '18:00', end: '19:00' },
  { weekday: 2, start: '18:00', end: '19:00' },
  { weekday: 3, start: '18:00', end: '19:00' },
  { weekday: 4, start: '18:00', end: '19:00' },
  { weekday: 5, start: '18:00', end: '19:00' },
])

function isLearnM2DailyLoopEnabled(): boolean {
  return HAS_M2_DAILY_LOOP_CAPABILITIES && LEARN_M2_DAILY_LOOP_CAPABILITIES.dailyLoop
}

function disabledResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
    reason: 'm2_daily_loop_disabled' as const,
  }
}

function assertValidDraftText(value: string): string {
  if (value.length > MAX_DRAFT_CHARS) {
    throw new Error(`Draft text must not exceed ${MAX_DRAFT_CHARS} characters`)
  }
  return value
}

function assertPositiveRevision(value: number, label = 'Draft revision'): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${label} must be a positive integer`)
  }
  return value
}

function assertValidActiveSeconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_ACTIVE_STUDY_SECONDS) {
    throw new Error(`Active study seconds must be an integer between 0 and ${MAX_ACTIVE_STUDY_SECONDS}`)
  }
  return value
}

function assertValidTargetWeeklyMinutes(value: number, label = 'Target weekly minutes'): number {
  if (!Number.isSafeInteger(value) || value < M2_MIN_BLOCK_MINUTES || value > M2_MAX_WEEKLY_MINUTES_CAP) {
    throw new Error(`${label} must be an integer between ${M2_MIN_BLOCK_MINUTES} and ${M2_MAX_WEEKLY_MINUTES_CAP}`)
  }
  return value
}

function normalizeMisconceptionTag(raw: string): string {
  const cleaned = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (cleaned.length === 0 || cleaned.length > MAX_MISCONCEPTION_TAG_CHARS || !SAFE_MISCONCEPTION_TAG_RE.test(cleaned)) {
    throw new Error('Misconception tag must be a non-empty safe identifier up to 100 characters')
  }
  return cleaned
}

function normalizeOptionalConceptKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const cleaned = raw.normalize('NFKC').trim()
  if (cleaned.length === 0) return undefined
  if (cleaned.length > MAX_CONCEPT_KEY_CHARS) {
    throw new Error(`Concept key must not exceed ${MAX_CONCEPT_KEY_CHARS} characters`)
  }
  return cleaned
}

function normalizeOptionalLearnerNote(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const cleaned = raw.normalize('NFKC').trim()
  if (cleaned.length > MAX_LEARNER_NOTE_CHARS) {
    throw new Error(`Learner note must not exceed ${MAX_LEARNER_NOTE_CHARS} characters`)
  }
  return cleaned.length > 0 ? cleaned : undefined
}

export function buildMisconceptionResolutionKey(
  tag: string,
  objectiveId?: string,
  conceptKey?: string,
): string {
  return `${tag.toLowerCase()}|${objectiveId ?? ''}|${(conceptKey ?? '').toLowerCase()}`
}

function parseSafeMisconceptionTagsJson(raw: string | undefined): string[] {
  if (!raw || raw.length > 8_192) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of parsed.slice(0, 16)) {
    if (typeof item !== 'string') continue
    const cleaned = item.normalize('NFKC').replace(/\s+/gu, ' ').trim()
    if (!cleaned || cleaned.length > MAX_MISCONCEPTION_TAG_CHARS || !SAFE_MISCONCEPTION_TAG_RE.test(cleaned)) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
  }
  return out
}

export class LearnAccessError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LearnAccessError'
  }
}

export async function markOwnerHasM2DailyLoopRecords(
  ctx: MutationCtx,
  userId: string,
): Promise<Doc<'users'>> {
  const ownerRow = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!ownerRow) {
    throw new LearnAccessError('Owner user record is required for M2 writes')
  }
  if (ownerRow.hasM2DailyLoopRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM2DailyLoopRecords: true })
  }
  return ownerRow
}

// Strict allowlisted server-issued DTO projections (Learn Standard #20 / G-03).
function projectWorkingStateDto(row: Doc<'learnSessionWorkingState'>) {
  return {
    studySessionId: row.studySessionId,
    learningVoidId: row.learningVoidId,
    phase: row.phase,
    resumePhase: row.resumePhase ?? null,
    draftText: row.draftText,
    draftRevision: row.draftRevision,
    activeStudySeconds: row.activeStudySeconds,
    activeStudyMinutes: row.activeStudyMinutes,
    hintTierUsed: row.hintTierUsed,
    assistedHelpUsed: row.assistedHelpUsed,
    timerState: row.timerState,
    lastSavedAt: row.lastSavedAt,
    endedPartiallyAt: row.endedPartiallyAt ?? null,
    updatedAt: row.updatedAt,
  }
}

function projectPortfolioProfileDto(row: Doc<'learnSubjectPortfolioProfiles'>) {
  return {
    learningVoidId: row.learningVoidId,
    lifecycle: row.lifecycle,
    priority: row.priority,
    targetWeeklyMinutes: row.targetWeeklyMinutes ?? null,
    revision: row.revision,
    updatedAt: row.updatedAt,
  }
}

function projectWeeklyBudgetDto(row: Doc<'learnWeeklyAvailabilityProfiles'>) {
  const validated = validateWeeklyAvailabilityBudget({
    timezone: row.timezone,
    weeklyMinutesCap: row.weeklyMinutesCap,
    dailyWindows: row.dailyWindows,
    minRestMinutes: row.minRestMinutes,
  })
  return {
    timezone: validated.timezone,
    weeklyMinutesCap: validated.weeklyMinutesCap,
    totalWindowMinutesPerWeek: validated.totalWindowMinutesPerWeek,
    effectiveWeeklyBudgetMinutes: validated.effectiveWeeklyBudgetMinutes,
    minRestMinutes: validated.minRestMinutes,
    dailyWindows: validated.dailyWindows,
    preferredEnergyMode: row.preferredEnergyMode ?? 'standard_25',
    dailyEnergySelection: row.dailyEnergySelection
      ? {
          localDate: row.dailyEnergySelection.localDate,
          mode: row.dailyEnergySelection.mode,
          selectedAt: row.dailyEnergySelection.selectedAt,
        }
      : null,
    revision: row.revision,
    updatedAt: row.updatedAt,
  }
}

function projectMisconceptionResolutionDto(row: Doc<'learnMisconceptionResolutions'>) {
  return {
    resolutionKey: row.resolutionKey,
    tag: row.tag,
    objectiveId: row.objectiveId ?? null,
    learningVoidId: row.learningVoidId ?? null,
    conceptKey: row.conceptKey ?? null,
    status: row.status,
    resolvedAt: row.resolvedAt ?? null,
    learnerNote: row.learnerNote ?? null,
    revision: row.revision,
    updatedAt: row.updatedAt,
  }
}

// Owner personal-export allowlist projections (survive capability rollback).
export function projectSessionWorkingStateForOwnerExport(
  row: Doc<'learnSessionWorkingState'>,
  options: { openAssessmentActive?: boolean } = {},
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const hasDraft = typeof row.draftText === 'string' && row.draftText.length > 0
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    studySessionId: row.studySessionId,
    learningVoidId: row.learningVoidId,
    phase: row.phase,
    ...(row.resumePhase !== undefined ? { resumePhase: row.resumePhase } : {}),
    ...(!openAssessmentActive ? { draftText: row.draftText } : {}),
    ...(openAssessmentActive && hasDraft ? { draftRedactedForAssessment: true as const } : {}),
    draftRevision: row.draftRevision,
    activeStudySeconds: row.activeStudySeconds,
    activeStudyMinutes: row.activeStudyMinutes,
    hintTierUsed: row.hintTierUsed,
    assistedHelpUsed: row.assistedHelpUsed,
    timerState: row.timerState,
    lastSavedAt: row.lastSavedAt,
    ...(row.endedPartiallyAt !== undefined ? { endedPartiallyAt: row.endedPartiallyAt } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function projectSubjectPortfolioProfileForOwnerExport(row: Doc<'learnSubjectPortfolioProfiles'>) {
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    learningVoidId: row.learningVoidId,
    lifecycle: row.lifecycle,
    priority: row.priority,
    ...(row.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: row.targetWeeklyMinutes } : {}),
    ...(row.progressionLevel !== undefined ? { progressionLevel: row.progressionLevel } : {}),
    ...(row.parentLearningVoidId !== undefined ? { parentLearningVoidId: row.parentLearningVoidId } : {}),
    ...(row.progressionStatus !== undefined ? { progressionStatus: row.progressionStatus } : {}),
    ...(row.maintenanceCadenceDays !== undefined ? { maintenanceCadenceDays: row.maintenanceCadenceDays } : {}),
    ...(row.advancedToLearningVoidId !== undefined ? { advancedToLearningVoidId: row.advancedToLearningVoidId } : {}),
    ...(row.targetDepth !== undefined ? { targetDepth: row.targetDepth } : {}),
    ...(row.carriedConceptKeys !== undefined ? { carriedConceptKeys: row.carriedConceptKeys } : {}),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function projectWeeklyAvailabilityProfileForOwnerExport(row: Doc<'learnWeeklyAvailabilityProfiles'>) {
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    timezone: row.timezone,
    weeklyMinutesCap: row.weeklyMinutesCap,
    dailyWindows: row.dailyWindows,
    minRestMinutes: row.minRestMinutes,
    ...(row.preferredEnergyMode !== undefined ? { preferredEnergyMode: row.preferredEnergyMode } : {}),
    ...(row.dailyEnergySelection !== undefined ? { dailyEnergySelection: row.dailyEnergySelection } : {}),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function projectMisconceptionResolutionForOwnerExport(
  row: Doc<'learnMisconceptionResolutions'>,
  options: { openAssessmentActive?: boolean } = {},
) {
  const openAssessmentActive = options.openAssessmentActive === true
  const hasNote = typeof row.learnerNote === 'string' && row.learnerNote.length > 0
  return {
    _id: row._id,
    _creationTime: row._creationTime,
    tag: row.tag,
    ...(row.objectiveId !== undefined ? { objectiveId: row.objectiveId } : {}),
    ...(row.learningVoidId !== undefined ? { learningVoidId: row.learningVoidId } : {}),
    ...(row.conceptKey !== undefined ? { conceptKey: row.conceptKey } : {}),
    status: row.status,
    ...(row.resolvedAt !== undefined ? { resolvedAt: row.resolvedAt } : {}),
    ...(!openAssessmentActive && hasNote ? { learnerNote: row.learnerNote } : {}),
    ...(openAssessmentActive && hasNote ? { noteRedactedForAssessment: true as const } : {}),
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Child-first bounded account-deletion drain for all 5 additive M2 tables.
 * Invoked only when `users.hasM2DailyLoopRecords === true`, preserving +0 off-mode cost.
 */
export async function drainM2DailyLoopForAccountDeletion(
  ctx: MutationCtx,
  userId: string,
  batchSize = LEARN_M2_DAILY_LOOP_CLEANUP_BATCH_SIZE,
): Promise<number> {
  const limit = Math.max(1, Math.min(32, Math.floor(batchSize)))
  let deleted = 0
  const tables = [
    'learnSessionTutorTurns',
    'learnSessionWorkingState',
    'learnMisconceptionResolutions',
    'learnSubjectPortfolioProfiles',
    'learnWeeklyAvailabilityProfiles',
  ] as const
  for (const table of tables) {
    const remaining = limit - deleted
    if (remaining <= 0) break
    const rows = await ctx.db
      .query(table)
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(remaining)
    for (const row of rows) {
      await ctx.db.delete(row._id)
      deleted += 1
      if (deleted >= limit) return deleted
    }
  }
  return deleted
}

function defaultLifecycleFromVoidStatus(status: Doc<'learningVoids'>['status']): M2SubjectLifecycle {
  if (status === 'archived') return 'archived'
  if (status === 'paused') return 'paused'
  if (status === 'completed') return 'maintenance'
  return 'active'
}

async function resolveOwnedBudget(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{ configured: boolean, row: Doc<'learnWeeklyAvailabilityProfiles'> | null, budget: M2WeeklyAvailabilityBudget }> {
  const row = await ctx.db
    .query('learnWeeklyAvailabilityProfiles')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()
  if (row) {
    return {
      configured: true,
      row,
      budget: {
        timezone: row.timezone,
        weeklyMinutesCap: row.weeklyMinutesCap,
        dailyWindows: row.dailyWindows,
        minRestMinutes: row.minRestMinutes,
      },
    }
  }
  const learnProfile = await ctx.db
    .query('learnProfile')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()
  let timezone = 'UTC'
  if (learnProfile?.timezone) {
    try {
      validateWeeklyAvailabilityBudget({
        timezone: learnProfile.timezone,
        weeklyMinutesCap: 300,
        dailyWindows: [...DEFAULT_DAILY_WINDOWS],
        minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
      })
      timezone = learnProfile.timezone
    }
    catch {
      timezone = 'UTC'
    }
  }
  return {
    configured: false,
    row: null,
    budget: {
      timezone,
      weeklyMinutesCap: 300,
      dailyWindows: [...DEFAULT_DAILY_WINDOWS],
      minRestMinutes: M2_DEFAULT_MIN_REST_MINUTES,
    },
  }
}

async function loadOwnedPortfolioSubjects(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<{
  subjects: M2PortfolioSubjectInput[]
  voidById: Map<Id<'learningVoids'>, Doc<'learningVoids'>>
  profileByVoidId: Map<Id<'learningVoids'>, Doc<'learnSubjectPortfolioProfiles'>>
}> {
  const [voidsRaw, profilesRaw] = await Promise.all([
    ctx.db
      .query('learningVoids')
      .withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
      .take(MAX_PORTFOLIO_SUBJECTS),
    ctx.db.query('learnSubjectPortfolioProfiles').withIndex('by_userId', q => q.eq('userId', userId)).take(MAX_PORTFOLIO_SUBJECTS),
  ])
  const voids = voidsRaw.filter(row => !hasStoredPilotScope(row))
  const voidById = new Map<Id<'learningVoids'>, Doc<'learningVoids'>>(voids.map(row => [row._id, row]))
  const profileByVoidId = new Map<Id<'learningVoids'>, Doc<'learnSubjectPortfolioProfiles'>>(
    profilesRaw.map(row => [row.learningVoidId, row]),
  )
  const subjects: M2PortfolioSubjectInput[] = voids.map((voidRow) => {
    const profile = profileByVoidId.get(voidRow._id)
    const lifecycle: M2SubjectLifecycle = voidRow.status === 'archived'
      ? 'archived'
      : !isSchedulableVoidStatus(voidRow.status)
        ? 'paused'
        : (profile?.lifecycle ?? defaultLifecycleFromVoidStatus(voidRow.status))
    const priority: M2SubjectPriority = profile?.priority ?? 'medium'
    return {
      learningVoidId: String(voidRow._id),
      title: voidRow.title,
      lifecycle,
      priority,
      ...(profile?.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: profile.targetWeeklyMinutes } : {}),
    }
  })
  return { subjects, voidById, profileByVoidId }
}

type StudySessionStatus = Doc<'studySessions'>['status']

interface SessionSliceSpec {
  status: StudySessionStatus
  minStartAt?: number
  maxStartAt?: number
  maxExclusive?: boolean
}

interface OwnedStudySessionEntry {
  session: Doc<'studySessions'>
  learningVoidId: Id<'learningVoids'>
  subjectTitle: string
  voidStatus: Doc<'learningVoids'>['status']
  isCurrentPlan: boolean
}

function isSchedulableVoidStatus(status: Doc<'learningVoids'>['status']): boolean {
  return status !== 'paused' && status !== 'archived' && status !== 'completed'
}

function coveredWeekBoundsMs(
  startDate: ReturnType<typeof parseLocalDate>,
  horizonDays: number,
  timezone: string,
): { weekRangeStartMs: number, weekRangeEndMs: number } {
  const endDate = startDate.add({ days: horizonDays - 1 })
  const firstWeekStart = parseLocalDate(weekStartLocalDate(startDate.toString()))
  const lastWeekEnd = parseLocalDate(weekStartLocalDate(endDate.toString())).add({ days: 7 })
  return {
    weekRangeStartMs: resolveLocalInstant(firstWeekStart, { hour: 0, minute: 0 }, timezone).instantMs,
    weekRangeEndMs: resolveLocalInstant(lastWeekEnd, { hour: 0, minute: 0 }, timezone).instantMs,
  }
}

function isFixedAssessmentSession(session: Doc<'studySessions'>): boolean {
  return session.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION
    || session.assessmentOpportunityId !== undefined
    || session.canvasColdCheckId !== undefined
}

function filterSessionsForTimetable(
  entries: readonly OwnedStudySessionEntry[],
  lifecycleByVoid: ReadonlyMap<string, M2SubjectLifecycle>,
): OwnedStudySessionEntry[] {
  return entries.filter((entry) => {
    if (entry.session.status === 'completed') return true
    if (!entry.isCurrentPlan) return false
    const lifecycle = lifecycleByVoid.get(String(entry.learningVoidId))
    if (lifecycle === 'paused' || lifecycle === 'archived') return false
    if (!isSchedulableVoidStatus(entry.voidStatus)) return false
    return true
  })
}

function sessionMatchesSlice(session: Doc<'studySessions'>, slice: SessionSliceSpec): boolean {
  if (session.status !== slice.status) return false
  if (slice.minStartAt !== undefined && session.scheduledStartAt < slice.minStartAt) return false
  if (slice.maxStartAt !== undefined) {
    if (slice.maxExclusive ? session.scheduledStartAt >= slice.maxStartAt : session.scheduledStartAt > slice.maxStartAt) {
      return false
    }
  }
  return true
}

function blockingWindowSlices(windowStartMs: number, windowEndMs: number): SessionSliceSpec[] {
  const paddedStartMs = windowStartMs - MAX_SESSION_DURATION_PADDING_MS
  return [
    { status: 'planned', minStartAt: paddedStartMs, maxStartAt: windowEndMs, maxExclusive: true },
    { status: 'ready', minStartAt: paddedStartMs, maxStartAt: windowEndMs, maxExclusive: true },
    { status: 'in_progress', maxStartAt: windowEndMs, maxExclusive: true },
    { status: 'completed', minStartAt: paddedStartMs, maxStartAt: windowEndMs, maxExclusive: true },
  ]
}

async function loadOwnedStudySessionsWithVoid(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  voidById: ReadonlyMap<Id<'learningVoids'>, Doc<'learningVoids'>>,
  slices: readonly SessionSliceSpec[],
): Promise<{ sessions: OwnedStudySessionEntry[], truncated: boolean }> {
  type ScheduledStartRange<R> = {
    gte: (field: 'scheduledStartAt', value: number) => {
      lt: (field: 'scheduledStartAt', value: number) => R
      lte: (field: 'scheduledStartAt', value: number) => R
    } & R
    lt: (field: 'scheduledStartAt', value: number) => R
    lte: (field: 'scheduledStartAt', value: number) => R
  } & R
  const applySliceRange = <R>(
    base: ScheduledStartRange<R>,
    slice: SessionSliceSpec,
  ): R => {
    if (slice.minStartAt !== undefined && slice.maxStartAt !== undefined) {
      return slice.maxExclusive
        ? base.gte('scheduledStartAt', slice.minStartAt).lt('scheduledStartAt', slice.maxStartAt)
        : base.gte('scheduledStartAt', slice.minStartAt).lte('scheduledStartAt', slice.maxStartAt)
    }
    if (slice.minStartAt !== undefined) return base.gte('scheduledStartAt', slice.minStartAt)
    if (slice.maxStartAt !== undefined) {
      return slice.maxExclusive
        ? base.lt('scheduledStartAt', slice.maxStartAt)
        : base.lte('scheduledStartAt', slice.maxStartAt)
    }
    return base
  }
  const [slicePages, compactSlicePages] = await Promise.all([
    Promise.all(slices.map(slice =>
      ctx.db
        .query('studySessions')
        .withIndex('by_userId_and_status_and_scheduledStartAt', q =>
          applySliceRange(q.eq('userId', userId).eq('status', slice.status), slice))
        .take(MAX_SESSIONS_SCAN + 1),
    )),
    Promise.all(slices.map(slice =>
      ctx.db
        .query('learnSessionStates')
        .withIndex('by_userId_and_status_and_scheduledStartAt', q =>
          applySliceRange(q.eq('userId', userId).eq('status', slice.status), slice))
        .take(MAX_SESSIONS_SCAN + 1),
    )),
  ])

  let truncated = false
  const compactBySessionId = new Map<Id<'studySessions'>, Doc<'studySessions'>>()
  for (const compactPage of compactSlicePages) {
    if (compactPage.length > MAX_SESSIONS_SCAN) truncated = true
    for (const stateRow of compactPage.slice(0, MAX_SESSIONS_SCAN)) {
      if (stateRow.userId !== userId || hasStoredPilotScope(stateRow)) continue
      const projected = projectLearnSessionState(stateRow)
      compactBySessionId.set(projected._id, projected)
    }
  }

  const candidateById = new Map<Id<'studySessions'>, Doc<'studySessions'>>()
  for (const page of slicePages) {
    if (page.length > MAX_SESSIONS_SCAN) truncated = true
    for (const raw of page.slice(0, MAX_SESSIONS_SCAN)) {
      if (hasStoredPilotScope(raw) || candidateById.has(raw._id)) continue
      const session = raw.hasCompactState
        ? (compactBySessionId.get(raw._id) ?? await readLearnSessionFromOriginal(ctx, raw))
        : raw
      if (!session || session.userId !== userId || hasStoredPilotScope(session)) continue
      if (!slices.some(slice => sessionMatchesSlice(session, slice))) continue
      candidateById.set(session._id, session)
    }
  }
  for (const compact of compactBySessionId.values()) {
    if (candidateById.has(compact._id)) continue
    if (!slices.some(slice => sessionMatchesSlice(compact, slice))) continue
    candidateById.set(compact._id, compact)
  }

  const planRevCache = new Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>()
  const studyPlanCache = new Map<Id<'studyPlans'>, Doc<'studyPlans'> | null>()
  const activeRevCache = new Map<Id<'studyPlans'>, Doc<'studyPlanRevisions'> | null>()
  const out: OwnedStudySessionEntry[] = []
  for (const session of candidateById.values()) {
    let planRev = planRevCache.get(session.studyPlanRevisionId)
    if (planRev === undefined) {
      const loaded = await ctx.db.get(session.studyPlanRevisionId)
      planRev = loaded && loaded.userId === userId && !hasStoredPilotScope(loaded) ? loaded : null
      planRevCache.set(session.studyPlanRevisionId, planRev)
    }
    if (!planRev) continue

    let studyPlan = studyPlanCache.get(planRev.studyPlanId)
    if (studyPlan === undefined) {
      const loadedPlan = await ctx.db.get(planRev.studyPlanId)
      studyPlan = loadedPlan
        && loadedPlan.userId === userId
        && !hasStoredPilotScope(loadedPlan)
        && loadedPlan.learningVoidId === planRev.learningVoidId
        ? loadedPlan
        : null
      studyPlanCache.set(planRev.studyPlanId, studyPlan)
    }
    if (!studyPlan) continue

    let activeRev = activeRevCache.get(studyPlan._id)
    if (activeRev === undefined) {
      if (studyPlan.activeRevisionId) {
        const loadedActive = await ctx.db.get(studyPlan.activeRevisionId)
        activeRev = loadedActive
          && loadedActive.userId === userId
          && !hasStoredPilotScope(loadedActive)
          && loadedActive.studyPlanId === studyPlan._id
          && (loadedActive.status === 'active' || loadedActive.status === 'accepted')
          ? loadedActive
          : null
      }
      else {
        activeRev = null
      }
      activeRevCache.set(studyPlan._id, activeRev)
    }

    const voidRow = voidById.get(planRev.learningVoidId) ?? await ctx.db.get(planRev.learningVoidId)
    if (!voidRow || voidRow.userId !== userId || hasStoredPilotScope(voidRow)) continue

    const isBlueprintCurrent = activeRev !== null
      && (!activeRev.blueprintRevisionId
        || !voidRow.activeBlueprintRevisionId
        || activeRev.blueprintRevisionId === voidRow.activeBlueprintRevisionId)
    const isActivePlanDirect = activeRev !== null
      && isBlueprintCurrent
      && planRev._id === activeRev._id
      && (planRev.status === 'active' || planRev.status === 'accepted')
    const isValidCarried = activeRev !== null
      && isBlueprintCurrent
      && planRev.status !== 'draft'
      && session.carriedPlanRevisionId !== undefined
      && session.carriedPlanRevisionId === activeRev._id
      && await hasLearnSessionReflowAuthority(ctx, userId, session, planRev)
    const isFixedCarried = activeRev !== null
      && isBlueprintCurrent
      && isFixedAssessmentSession(session)
      && await hasLearnSessionReflowAuthority(ctx, userId, session, planRev)
    const isCurrentPlan = isActivePlanDirect || isValidCarried || isFixedCarried

    out.push({
      session,
      learningVoidId: planRev.learningVoidId,
      subjectTitle: voidRow.title,
      voidStatus: voidRow.status,
      isCurrentPlan,
    })
  }
  return { sessions: out, truncated }
}

function sessionDurationMinutes(session: Doc<'studySessions'>): number {
  if (session.effectiveDurationMinutes !== undefined && session.effectiveDurationMinutes >= 1) {
    return Math.round(session.effectiveDurationMinutes)
  }
  if (session.scheduledEndAt !== undefined && session.scheduledEndAt > session.scheduledStartAt) {
    return Math.max(1, Math.round((session.scheduledEndAt - session.scheduledStartAt) / MINUTE_MS))
  }
  return session.originalEstimatedMinutes ?? 25
}

function toExistingInterval(
  entry: { session: Doc<'studySessions'>, learningVoidId: Id<'learningVoids'>, subjectTitle: string },
): M2ExistingSessionInterval {
  const durationMinutes = sessionDurationMinutes(entry.session)
  const endAt = entry.session.scheduledEndAt !== undefined && entry.session.scheduledEndAt > entry.session.scheduledStartAt
    ? entry.session.scheduledEndAt
    : entry.session.scheduledStartAt + durationMinutes * MINUTE_MS
  return {
    studySessionId: String(entry.session._id),
    learningVoidId: String(entry.learningVoidId),
    subjectTitle: entry.subjectTitle,
    status: entry.session.status,
    startAt: entry.session.scheduledStartAt,
    endAt,
    placementKind: entry.session.placementKind,
    primaryObjectiveId: String(entry.session.primaryObjectiveId),
    isRetentionCritical: entry.session.placementKind === 'retained_review'
      || entry.session.placementKind === 'review'
      || entry.session.schedulingPriority === 'overdue_retained_review',
  }
}

async function requireOwnedSessionWithVoid(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
): Promise<{ session: Doc<'studySessions'>, learningVoidId: Id<'learningVoids'> }> {
  const raw = await ctx.db.get(studySessionId)
  if (!raw || raw.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(raw)
  const session = await readLearnSessionFromOriginal(ctx, raw)
  if (!session || session.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(session)
  const planRev = await ctx.db.get(session.studyPlanRevisionId)
  if (!planRev || planRev.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(planRev)
  const voidRow = await ctx.db.get(planRev.learningVoidId)
  if (!voidRow || voidRow.userId !== userId) {
    throw new Error('Study session not found')
  }
  assertStoredOrdinaryScope(voidRow)
  return { session, learningVoidId: planRev.learningVoidId }
}

interface AggregatedMisconceptionItem {
  resolutionKey: string
  tag: string
  objectiveId: Id<'learnObjectives'> | null
  objectiveTitle: string | null
  learningVoidId: Id<'learningVoids'> | null
  subjectTitle: string | null
  conceptKey: string | null
  recurrenceCount: number
  firstSeenAt: number
  lastSeenAt: number
  status: 'active' | 'improving' | 'resolved'
  resolvedAt: number | null
  learnerNote: string | null
}

async function aggregateOwnedMisconceptions(
  ctx: QueryCtx,
  userId: string,
  options: { learningVoidId?: Id<'learningVoids'>, statusFilter?: 'active' | 'improving' | 'resolved' } = {},
): Promise<AggregatedMisconceptionItem[]> {
  const [attemptsRaw, resolutionsRaw] = await Promise.all([
    ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', userId)).take(MAX_ATTEMPTS_SCAN),
    ctx.db.query('learnMisconceptionResolutions').withIndex('by_userId', q => q.eq('userId', userId)).take(MAX_RESOLUTIONS_SCAN),
  ])

  const objectiveCache = new Map<Id<'learnObjectives'>, { title: string, learningVoidId: Id<'learningVoids'> | null, subjectTitle: string | null } | null>()
  const blueprintVoidCache = new Map<Id<'learnBlueprintRevisions'>, Id<'learningVoids'> | null>()
  const voidTitleCache = new Map<Id<'learningVoids'>, string | null>()

  const resolveVoidTitle = async (voidId: Id<'learningVoids'>): Promise<string | null> => {
    const cached = voidTitleCache.get(voidId)
    if (cached !== undefined) return cached
    const row = await ctx.db.get(voidId)
    const title = row && row.userId === userId && !hasStoredPilotScope(row) ? row.title : null
    voidTitleCache.set(voidId, title)
    return title
  }

  const resolveObjectiveMeta = async (objectiveId: Id<'learnObjectives'>) => {
    const cached = objectiveCache.get(objectiveId)
    if (cached !== undefined) return cached
    const obj = await ctx.db.get(objectiveId)
    if (!obj || obj.userId !== userId || hasStoredPilotScope(obj)) {
      objectiveCache.set(objectiveId, null)
      return null
    }
    // Learn Standard #20: strictly read ONLY `title` and `blueprintRevisionId` — NEVER `assessmentContract`!
    let voidId = blueprintVoidCache.get(obj.blueprintRevisionId)
    if (voidId === undefined) {
      const bp = await ctx.db.get(obj.blueprintRevisionId)
      voidId = bp && bp.userId === userId && !hasStoredPilotScope(bp) ? bp.learningVoidId : null
      blueprintVoidCache.set(obj.blueprintRevisionId, voidId)
    }
    const subjectTitle = voidId ? await resolveVoidTitle(voidId) : null
    const meta = { title: obj.title, learningVoidId: voidId, subjectTitle }
    objectiveCache.set(objectiveId, meta)
    return meta
  }

  const grouped = new Map<string, {
    resolutionKey: string
    tag: string
    objectiveId: Id<'learnObjectives'> | null
    objectiveTitle: string | null
    learningVoidId: Id<'learningVoids'> | null
    subjectTitle: string | null
    conceptKey: string | null
    recurrenceCount: number
    firstSeenAt: number
    lastSeenAt: number
  }>()

  const opportunityCache = new Map<Id<'learnAssessmentOpportunities'>, Doc<'learnAssessmentOpportunities'> | null>()
  const isReleasedOrdinaryPostSealAttempt = async (attempt: Doc<'masteryAttempts'>): Promise<boolean> => {
    // Strict fail-closed Standard #20 gate for opportunity-linked attempts:
    // ONLY explicitly released ordinary post-seal independent_application attempts may surface tags.
    // Measurement, held-out (retained_transfer), calibration, pilot, and unreleased/sealed/purged attempts stay excluded.
    if (
      attempt.kind !== 'independent_application'
      || attempt.assessmentOpportunityId === undefined
      || attempt.submissionId === undefined
      || hasStoredPilotScope(attempt)
      || ('measurementStorage' in attempt && attempt.measurementStorage !== undefined)
    ) {
      return false
    }
    let opportunity = opportunityCache.get(attempt.assessmentOpportunityId)
    if (opportunity === undefined) {
      opportunity = await ctx.db.get(attempt.assessmentOpportunityId)
      opportunityCache.set(attempt.assessmentOpportunityId, opportunity)
    }
    if (
      !opportunity
      || opportunity.userId !== userId
      || hasStoredPilotScope(opportunity)
      || opportunity.purpose.kind !== 'independent_application'
      || opportunity.assessmentPins.kind !== 'session_application'
      || opportunity.contextPins.kind !== 'session'
      || opportunity.assignmentId !== undefined
      || opportunity.evidenceStatus !== 'available'
      || opportunity.invalidatedAt !== undefined
      || opportunity.pilotLearnerCancelledAt !== undefined
      || (opportunity.phase !== 'scored_pass' && opportunity.phase !== 'scored_fail')
      || opportunity.submissionId !== attempt.submissionId
      || opportunity.authoritativeAttemptId !== attempt._id
      || opportunity.objectiveId !== attempt.objectiveId
      || !sameStoredTeachingRef(opportunity.teachingExecutionRef, attempt.teachingExecutionRef)
    ) {
      return false
    }
    const submission = await ctx.db.get(attempt.submissionId)
    if (
      !submission
      || submission.userId !== userId
      || hasStoredPilotScope(submission)
      || submission.scopeKind !== 'v2'
      || !('assessmentOpportunityId' in submission)
      || submission.assessmentOpportunityId !== opportunity._id
      || submission.assessmentPins.kind !== 'session_application'
      || submission.evidenceStatus !== 'available'
      || submission.invalidatedAt !== undefined
      || submission.validitySnapshot.status !== 'valid'
      || submission.currentEligibility !== 'eligible'
      || !sameStoredTeachingRef(opportunity.teachingExecutionRef, submission.teachingExecutionRef)
    ) {
      return false
    }
    const postSealRows = await ctx.db
      .query('learnPostSealTeachingSources')
      .withIndex('by_userId_and_submissionId', q =>
        q.eq('userId', userId).eq('submissionId', attempt.submissionId!))
      .take(MAX_POST_SEAL_SOURCE_LOOKUP + 1)
    if (postSealRows.length !== 1) return false
    const postSeal = postSealRows[0]!
    if (
      postSeal.userId !== userId
      || hasStoredPilotScope(postSeal)
      || postSeal.assessmentOpportunityId !== opportunity._id
      || postSeal.submissionId !== attempt.submissionId
      || postSeal.attemptId !== attempt._id
      || postSeal.evidenceStatus !== 'available'
      || ('invalidatedAt' in postSeal && postSeal.invalidatedAt !== undefined)
      || postSeal.content.status !== 'available'
      || !sameStoredTeachingRef(opportunity.teachingExecutionRef, postSeal.teachingExecutionRef)
    ) {
      return false
    }
    return true
  }

  for (const attempt of attemptsRaw) {
    if (hasStoredPilotScope(attempt)) continue
    // Learn Standard #20 / G-03: Fail-closed allowlist — exclude held-out retained_transfer,
    // calibration, and measurement kinds BEFORE branching on assessmentOpportunityId.
    // Only ordinary formative/application attempts (or explicitly released ordinary post-seal
    // independent_application opportunity attempts) may surface tags.
    if (!ALLOWED_MISCONCEPTION_ATTEMPT_KINDS.has(attempt.kind)) continue
    if ('measurementStorage' in attempt && attempt.measurementStorage !== undefined) continue
    const tags = parseSafeMisconceptionTagsJson(attempt.misconceptionTagsJson)
    if (tags.length === 0) continue
    if (attempt.assessmentOpportunityId !== undefined || attempt.submissionId !== undefined) {
      if (!(await isReleasedOrdinaryPostSealAttempt(attempt))) continue
    }
    const objMeta = await resolveObjectiveMeta(attempt.objectiveId)
    if (!objMeta) continue
    if (options.learningVoidId && objMeta.learningVoidId !== options.learningVoidId) continue

    for (const tag of tags) {
      const resolutionKey = buildMisconceptionResolutionKey(tag, String(attempt.objectiveId))
      const existing = grouped.get(resolutionKey)
      if (existing) {
        existing.recurrenceCount += 1
        existing.firstSeenAt = Math.min(existing.firstSeenAt, attempt.attemptedAt)
        existing.lastSeenAt = Math.max(existing.lastSeenAt, attempt.attemptedAt)
      }
      else {
        grouped.set(resolutionKey, {
          resolutionKey,
          tag,
          objectiveId: attempt.objectiveId,
          objectiveTitle: objMeta.title,
          learningVoidId: objMeta.learningVoidId,
          subjectTitle: objMeta.subjectTitle,
          conceptKey: null,
          recurrenceCount: 1,
          firstSeenAt: attempt.attemptedAt,
          lastSeenAt: attempt.attemptedAt,
        })
      }
    }
  }

  const resolutionByKey = new Map<string, Doc<'learnMisconceptionResolutions'>>()
  for (const res of resolutionsRaw) {
    resolutionByKey.set(res.resolutionKey, res)
    if (!grouped.has(res.resolutionKey)) {
      const objMeta = res.objectiveId ? await resolveObjectiveMeta(res.objectiveId) : null
      const learningVoidId = res.learningVoidId ?? objMeta?.learningVoidId ?? null
      if (options.learningVoidId && learningVoidId !== options.learningVoidId) continue
      const subjectTitle = learningVoidId ? await resolveVoidTitle(learningVoidId) : (objMeta?.subjectTitle ?? null)
      grouped.set(res.resolutionKey, {
        resolutionKey: res.resolutionKey,
        tag: res.tag,
        objectiveId: res.objectiveId ?? null,
        objectiveTitle: objMeta?.title ?? null,
        learningVoidId,
        subjectTitle,
        conceptKey: res.conceptKey ?? null,
        recurrenceCount: 0,
        firstSeenAt: res.createdAt,
        lastSeenAt: res.updatedAt,
      })
    }
  }

  const items: AggregatedMisconceptionItem[] = []
  for (const entry of grouped.values()) {
    const res = resolutionByKey.get(entry.resolutionKey)
    const status = res?.status ?? 'active'
    if (options.statusFilter && status !== options.statusFilter) continue
    items.push({
      resolutionKey: entry.resolutionKey,
      tag: entry.tag,
      objectiveId: entry.objectiveId,
      objectiveTitle: entry.objectiveTitle,
      learningVoidId: entry.learningVoidId,
      subjectTitle: entry.subjectTitle,
      conceptKey: res?.conceptKey ?? entry.conceptKey,
      recurrenceCount: entry.recurrenceCount,
      firstSeenAt: entry.firstSeenAt,
      lastSeenAt: entry.lastSeenAt,
      status,
      resolvedAt: res?.resolvedAt ?? null,
      learnerNote: res?.learnerNote ?? null,
    })
  }

  const statusOrder = { active: 0, improving: 1, resolved: 2 } as const
  items.sort((a, b) =>
    statusOrder[a.status] - statusOrder[b.status]
    || b.recurrenceCount - a.recurrenceCount
    || b.lastSeenAt - a.lastSeenAt
    || a.tag.localeCompare(b.tag)
    || a.resolutionKey.localeCompare(b.resolutionKey))
  return items
}

// ============================================================================
// 1. Session Phase, Draft Response & Active Study Minutes Persistence
// ============================================================================

export const saveSessionWorkingState = mutation({
  args: {
    studySessionId: v.id('studySessions'),
    phase: m2SessionPhaseValidator,
    draftText: v.string(),
    draftRevision: v.number(),
    activeStudySeconds: v.number(),
    hintTierUsed: m2HintTierValidator,
    assistedHelpUsed: v.boolean(),
    timerState: m2TimerStateValidator,
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    // Cheap pre-DB validation before any DB read/write.
    const draftText = assertValidDraftText(args.draftText)
    const draftRevision = assertPositiveRevision(args.draftRevision, 'Draft revision')
    const activeStudySeconds = assertValidActiveSeconds(args.activeStudySeconds)

    const { learningVoidId } = await requireOwnedSessionWithVoid(ctx, userId, args.studySessionId)
    const existing = await ctx.db
      .query('learnSessionWorkingState')
      .withIndex('by_userId_and_studySessionId', q => q.eq('userId', userId).eq('studySessionId', args.studySessionId))
      .unique()

    const now = Date.now()
    if (existing) {
      const exactReplay = existing.draftRevision === draftRevision
        && existing.activeStudySeconds === activeStudySeconds
        && existing.draftText === draftText
        && existing.phase === args.phase
        && existing.hintTierUsed === args.hintTierUsed
        && existing.assistedHelpUsed === args.assistedHelpUsed
        && existing.timerState === args.timerState
      if (exactReplay) {
        return {
          enabled: true as const,
          status: 'replayed' as const,
          workingState: projectWorkingStateDto(existing),
        }
      }
      if (draftRevision < existing.draftRevision) {
        throw new Error('Stale draft revision')
      }
      if (draftRevision === existing.draftRevision) {
        throw new Error('Conflicting draft revision')
      }
      if (activeStudySeconds < existing.activeStudySeconds) {
        throw new Error('Active study seconds cannot decrease')
      }
      if (activeStudySeconds - existing.activeStudySeconds > MAX_ACTIVE_SECONDS_SAVE_DELTA) {
        throw new Error('Active study seconds jump exceeds maximum single-save delta')
      }
      if (args.hintTierUsed < existing.hintTierUsed) {
        throw new Error('Hint tier cannot decrease')
      }
      if (existing.assistedHelpUsed && !args.assistedHelpUsed) {
        throw new Error('Assisted help usage cannot be cleared')
      }

      const resumePhase = args.phase === 'paused_partial'
        ? (existing.resumePhase ?? (existing.phase === 'paused_partial' ? 'orient' : existing.phase))
        : args.phase
      await markOwnerHasM2DailyLoopRecords(ctx, userId)
      await ctx.db.patch(existing._id, {
        phase: args.phase,
        resumePhase,
        draftText,
        draftRevision,
        activeStudySeconds,
        activeStudyMinutes: Math.floor(activeStudySeconds / 60),
        hintTierUsed: args.hintTierUsed,
        assistedHelpUsed: existing.assistedHelpUsed || args.assistedHelpUsed,
        timerState: args.timerState,
        lastSavedAt: now,
        ...(args.phase === 'paused_partial' ? { endedPartiallyAt: existing.endedPartiallyAt ?? now } : {}),
        updatedAt: now,
      })
      const updated = (await ctx.db.get(existing._id))!
      return {
        enabled: true as const,
        status: 'saved' as const,
        workingState: projectWorkingStateDto(updated),
      }
    }

    if (activeStudySeconds > MAX_ACTIVE_SECONDS_SAVE_DELTA) {
      throw new Error('Active study seconds jump exceeds maximum single-save delta')
    }
    const resumePhase = args.phase === 'paused_partial' ? 'orient' : args.phase
    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    const id = await ctx.db.insert('learnSessionWorkingState', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      studySessionId: args.studySessionId,
      learningVoidId,
      phase: args.phase,
      resumePhase,
      draftText,
      draftRevision,
      activeStudySeconds,
      activeStudyMinutes: Math.floor(activeStudySeconds / 60),
      hintTierUsed: args.hintTierUsed,
      assistedHelpUsed: args.assistedHelpUsed,
      timerState: args.timerState,
      lastSavedAt: now,
      ...(args.phase === 'paused_partial' ? { endedPartiallyAt: now } : {}),
      createdAt: now,
      updatedAt: now,
    })
    const created = (await ctx.db.get(id))!
    return {
      enabled: true as const,
      status: 'saved' as const,
      workingState: projectWorkingStateDto(created),
    }
  },
})

export const endSessionPartially = mutation({
  args: {
    studySessionId: v.id('studySessions'),
    draftText: v.optional(v.string()),
    draftRevision: v.optional(v.number()),
    activeStudySeconds: v.optional(v.number()),
    hintTierUsed: v.optional(m2HintTierValidator),
    assistedHelpUsed: v.optional(v.boolean()),
    resumePhase: v.optional(m2ResumePhaseValidator),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    if (args.draftText !== undefined) assertValidDraftText(args.draftText)
    if (args.draftRevision !== undefined) assertPositiveRevision(args.draftRevision, 'Draft revision')
    if (args.activeStudySeconds !== undefined) assertValidActiveSeconds(args.activeStudySeconds)

    const { learningVoidId } = await requireOwnedSessionWithVoid(ctx, userId, args.studySessionId)
    const existing = await ctx.db
      .query('learnSessionWorkingState')
      .withIndex('by_userId_and_studySessionId', q => q.eq('userId', userId).eq('studySessionId', args.studySessionId))
      .unique()

    const now = Date.now()
    if (existing) {
      const nextDraftText = args.draftText ?? existing.draftText
      const nextSeconds = args.activeStudySeconds ?? existing.activeStudySeconds
      const nextHintTier = args.hintTierUsed ?? existing.hintTierUsed
      const nextAssisted = args.assistedHelpUsed ?? existing.assistedHelpUsed
      const nextResumePhase = args.resumePhase
        ?? existing.resumePhase
        ?? (existing.phase === 'paused_partial' ? 'orient' : existing.phase)

      if (args.draftRevision !== undefined && args.draftRevision < existing.draftRevision) {
        throw new Error('Stale draft revision')
      }
      if (nextSeconds < existing.activeStudySeconds) {
        throw new Error('Active study seconds cannot decrease')
      }
      if (nextSeconds - existing.activeStudySeconds > MAX_ACTIVE_SECONDS_SAVE_DELTA) {
        throw new Error('Active study seconds jump exceeds maximum single-save delta')
      }
      if (nextHintTier < existing.hintTierUsed) {
        throw new Error('Hint tier cannot decrease')
      }
      if (existing.assistedHelpUsed && !nextAssisted) {
        throw new Error('Assisted help usage cannot be cleared')
      }

      const contentChanged = nextDraftText !== existing.draftText
        || nextSeconds !== existing.activeStudySeconds
        || nextHintTier !== existing.hintTierUsed
        || nextAssisted !== existing.assistedHelpUsed
        || nextResumePhase !== existing.resumePhase

      // Require explicit draftRevision authority whenever updating an existing saved draft or content fields.
      if (args.draftText !== undefined && args.draftText !== existing.draftText && args.draftRevision === undefined) {
        throw new Error('Draft revision is required to update saved draft')
      }
      if (contentChanged && args.draftRevision === undefined) {
        throw new Error('Draft revision is required to update saved working state')
      }
      if (args.draftRevision !== undefined && args.draftRevision === existing.draftRevision && contentChanged) {
        throw new Error('Conflicting draft revision')
      }

      if (existing.phase === 'paused_partial' && existing.timerState === 'paused' && !contentChanged) {
        if (args.draftRevision === undefined || args.draftRevision === existing.draftRevision) {
          return {
            enabled: true as const,
            resumable: true as const,
            workingState: projectWorkingStateDto(existing),
          }
        }
      }

      if (args.draftRevision !== undefined && args.draftRevision === existing.draftRevision) {
        throw new Error('Conflicting draft revision')
      }

      // Advance revision on every actual active -> paused_partial transition (even pure pause)
      // so stale concurrent callers cannot overwrite the paused state.
      const nextRevision = args.draftRevision ?? (existing.draftRevision + 1)
      await markOwnerHasM2DailyLoopRecords(ctx, userId)
      await ctx.db.patch(existing._id, {
        phase: 'paused_partial',
        resumePhase: nextResumePhase,
        draftText: nextDraftText,
        draftRevision: nextRevision,
        activeStudySeconds: nextSeconds,
        activeStudyMinutes: Math.floor(nextSeconds / 60),
        hintTierUsed: nextHintTier,
        assistedHelpUsed: existing.assistedHelpUsed || nextAssisted,
        timerState: 'paused',
        lastSavedAt: now,
        endedPartiallyAt: now,
        updatedAt: now,
      })
      const updated = (await ctx.db.get(existing._id))!
      return {
        enabled: true as const,
        resumable: true as const,
        workingState: projectWorkingStateDto(updated),
      }
    }

    const activeStudySeconds = args.activeStudySeconds ?? 0
    if (activeStudySeconds > MAX_ACTIVE_SECONDS_SAVE_DELTA) {
      throw new Error('Active study seconds jump exceeds maximum single-save delta')
    }
    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    const id = await ctx.db.insert('learnSessionWorkingState', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      studySessionId: args.studySessionId,
      learningVoidId,
      phase: 'paused_partial',
      resumePhase: args.resumePhase ?? 'orient',
      draftText: args.draftText ?? '',
      draftRevision: args.draftRevision ?? 1,
      activeStudySeconds,
      activeStudyMinutes: Math.floor(activeStudySeconds / 60),
      hintTierUsed: args.hintTierUsed ?? 0,
      assistedHelpUsed: args.assistedHelpUsed ?? false,
      timerState: 'paused',
      lastSavedAt: now,
      endedPartiallyAt: now,
      createdAt: now,
      updatedAt: now,
    })
    const created = (await ctx.db.get(id))!
    return {
      enabled: true as const,
      resumable: true as const,
      workingState: projectWorkingStateDto(created),
    }
  },
})

export const getSessionWorkingState = query({
  args: {
    studySessionId: v.id('studySessions'),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    await requireOwnedSessionWithVoid(ctx, userId, args.studySessionId)
    const existing = await ctx.db
      .query('learnSessionWorkingState')
      .withIndex('by_userId_and_studySessionId', q => q.eq('userId', userId).eq('studySessionId', args.studySessionId))
      .unique()
    return {
      enabled: true as const,
      workingState: existing ? projectWorkingStateDto(existing) : null,
    }
  },
})

// ============================================================================
// 2. Lifelong Multi-Subject Portfolio Lifecycle & Priority
// ============================================================================

export const upsertSubjectPortfolioSettings = mutation({
  args: {
    learningVoidId: v.id('learningVoids'),
    lifecycle: m2SubjectLifecycleValidator,
    priority: m2SubjectPriorityValidator,
    targetWeeklyMinutes: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    if (args.targetWeeklyMinutes !== undefined) {
      assertValidTargetWeeklyMinutes(args.targetWeeklyMinutes)
    }

    const learningVoid = await ctx.db.get(args.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new Error('Learning Void not found')
    }
    assertStoredOrdinaryScope(learningVoid)

    const existing = await ctx.db
      .query('learnSubjectPortfolioProfiles')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', args.learningVoidId))
      .unique()

    const currentLifecycle: M2SubjectLifecycle = existing?.lifecycle
      ?? (learningVoid.status === 'archived'
        ? 'archived'
        : learningVoid.status === 'paused'
          ? 'paused'
          : learningVoid.status === 'completed'
            ? 'maintenance'
            : 'active')
    if (isLearnM3BillingEnabled() && args.lifecycle === 'active' && currentLifecycle !== 'active') {
      await assertSubjectEnrollmentQuotaInTx(ctx, userId, {
        excludingLearningVoidId: args.learningVoidId,
        creatingNewSubject: false,
      })
    }

    const now = Date.now()
    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    let savedId: Id<'learnSubjectPortfolioProfiles'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        lifecycle: args.lifecycle,
        priority: args.priority,
        targetWeeklyMinutes: args.targetWeeklyMinutes,
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        learningVoidId: args.learningVoidId,
        lifecycle: args.lifecycle,
        priority: args.priority,
        ...(args.targetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: args.targetWeeklyMinutes } : {}),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }

    const [{ budget }, { subjects }, saved] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
      ctx.db.get(savedId),
    ])
    const requestedMinutes = args.targetWeeklyMinutes
      ?? (args.lifecycle === 'maintenance' ? M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES : M2_DEFAULT_ACTIVE_WEEKLY_MINUTES)
    const feasibilityImpact = evaluateSubjectFeasibility({
      budget,
      existingSubjects: subjects,
      candidate: {
        learningVoidId: String(args.learningVoidId),
        title: learningVoid.title,
        lifecycle: args.lifecycle,
        priority: args.priority,
        requestedWeeklyMinutes: requestedMinutes,
      },
    })
    return {
      enabled: true as const,
      profile: projectPortfolioProfileDto(saved!),
      feasibilityImpact,
    }
  },
})

export const listSubjectPortfolio = query({
  args: {
    includeArchived: v.optional(v.boolean()),
    nowUtcMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    const nowUtcMs = args.nowUtcMs ?? Date.now()
    if (!Number.isFinite(nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')

    const [{ configured, budget }, { subjects, voidById, profileByVoidId }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const validatedBudget = validateWeeklyAvailabilityBudget(budget)
    const startDate = parseLocalDate(localDateAtInstant(nowUtcMs, validatedBudget.timezone))
    const { weekRangeStartMs, weekRangeEndMs } = coveredWeekBoundsMs(startDate, 7, validatedBudget.timezone)
    const paddedStartMs = weekRangeStartMs - MAX_SESSION_DURATION_PADDING_MS
    const { sessions: ownedSessions, truncated: inventoryTruncated } = await loadOwnedStudySessionsWithVoid(ctx, userId, voidById, [
      { status: 'planned', minStartAt: paddedStartMs },
      { status: 'ready', minStartAt: paddedStartMs },
      { status: 'in_progress' },
      { status: 'completed', minStartAt: paddedStartMs, maxStartAt: weekRangeEndMs, maxExclusive: true },
    ])
    const lifecycleByVoid = new Map<string, M2SubjectLifecycle>(subjects.map(s => [s.learningVoidId, s.lifecycle]))
    const timetableSessions = filterSessionsForTimetable(ownedSessions, lifecycleByVoid)
    const existingIntervals = timetableSessions.map(toExistingInterval)
    const timetable = runCrossSubjectTimetable({
      nowUtcMs,
      horizonDays: 7,
      budget,
      subjects,
      existingSessions: existingIntervals,
      inventoryTruncated,
    })

    const allocationByVoid = new Map(timetable.subjectAllocations.map(a => [a.learningVoidId, a]))
    const nextSessionByVoid = new Map<string, {
      studySessionId: Id<'studySessions'>
      scheduledStartAt: number
      scheduledEndAt: number | null
      status: Doc<'studySessions'>['status']
      placementKind: Doc<'studySessions'>['placementKind'] | null
    }>()
    for (const entry of timetableSessions) {
      const s = entry.session
      if (!entry.isCurrentPlan) continue
      if (s.status !== 'planned' && s.status !== 'ready' && s.status !== 'in_progress') continue
      if (s.scheduledStartAt < nowUtcMs && s.status !== 'in_progress') continue
      const key = String(entry.learningVoidId)
      const current = nextSessionByVoid.get(key)
      if (!current || s.scheduledStartAt < current.scheduledStartAt) {
        nextSessionByVoid.set(key, {
          studySessionId: s._id,
          scheduledStartAt: s.scheduledStartAt,
          scheduledEndAt: s.scheduledEndAt ?? null,
          status: s.status,
          placementKind: s.placementKind ?? null,
        })
      }
    }

    const lifecycleOrder: Record<M2SubjectLifecycle, number> = { active: 0, maintenance: 1, paused: 2, archived: 3 }
    const priorityOrder: Record<M2SubjectPriority, number> = { high: 0, medium: 1, low: 2 }

    const items = subjects
      .filter(s => args.includeArchived === true || s.lifecycle !== 'archived')
      .map((s) => {
        const profile = profileByVoidId.get(s.learningVoidId as Id<'learningVoids'>)
        const alloc = allocationByVoid.get(s.learningVoidId)
        return {
          learningVoidId: s.learningVoidId as Id<'learningVoids'>,
          title: s.title,
          lifecycle: s.lifecycle,
          priority: s.priority,
          targetWeeklyMinutes: profile?.targetWeeklyMinutes ?? null,
          weeklyAllocatedMinutes: alloc?.totalAllocatedMinutes ?? 0,
          weeklyUnallocatedMinutes: alloc?.unallocatedMinutes ?? 0,
          nextScheduledSession: nextSessionByVoid.get(s.learningVoidId) ?? null,
          profileRevision: profile?.revision ?? 0,
        }
      })
      .sort((a, b) =>
        lifecycleOrder[a.lifecycle] - lifecycleOrder[b.lifecycle]
        || priorityOrder[a.priority] - priorityOrder[b.priority]
        || a.title.localeCompare(b.title)
        || String(a.learningVoidId).localeCompare(String(b.learningVoidId)))

    return {
      enabled: true as const,
      subjects: items,
      weeklyBudgetSummary: {
        configured,
        timezone: timetable.timezone,
        effectiveWeeklyBudgetMinutes: timetable.effectiveWeeklyBudgetMinutes,
        allocatedMinutes: timetable.allocatedMinutes,
        remainingCapacityMinutes: timetable.remainingCapacityMinutes,
        inventoryTruncated,
      },
    }
  },
})

// ============================================================================
// 3. Cross-Subject Weekly Availability Budget & Conflict-Free Timetable
// ============================================================================

export const getLearnerWeeklyBudget = query({
  args: {},
  handler: async (ctx) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    const { configured, row, budget } = await resolveOwnedBudget(ctx, userId)
    if (row) {
      return {
        enabled: true as const,
        configured: true as const,
        profile: projectWeeklyBudgetDto(row),
      }
    }
    const validated = validateWeeklyAvailabilityBudget(budget)
    return {
      enabled: true as const,
      configured,
      profile: {
        timezone: validated.timezone,
        weeklyMinutesCap: validated.weeklyMinutesCap,
        totalWindowMinutesPerWeek: validated.totalWindowMinutesPerWeek,
        effectiveWeeklyBudgetMinutes: validated.effectiveWeeklyBudgetMinutes,
        minRestMinutes: validated.minRestMinutes,
        dailyWindows: validated.dailyWindows,
        preferredEnergyMode: 'standard_25' as const,
        dailyEnergySelection: null,
        revision: 0,
        updatedAt: null,
      },
    }
  },
})

export const upsertLearnerWeeklyBudget = mutation({
  args: {
    timezone: v.string(),
    weeklyMinutesCap: v.number(),
    dailyWindows: v.array(m2DailyWindowValidator),
    minRestMinutes: v.optional(v.number()),
    preferredEnergyMode: v.optional(m2DailyEnergyModeValidator),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    const validated = validateWeeklyAvailabilityBudget({
      timezone: args.timezone,
      weeklyMinutesCap: args.weeklyMinutesCap,
      dailyWindows: args.dailyWindows,
      minRestMinutes: args.minRestMinutes ?? M2_DEFAULT_MIN_REST_MINUTES,
    })

    const existing = await ctx.db
      .query('learnWeeklyAvailabilityProfiles')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .unique()

    const now = Date.now()
    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    let savedId: Id<'learnWeeklyAvailabilityProfiles'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        timezone: validated.timezone,
        weeklyMinutesCap: validated.weeklyMinutesCap,
        dailyWindows: validated.dailyWindows,
        minRestMinutes: validated.minRestMinutes,
        ...(args.preferredEnergyMode !== undefined ? { preferredEnergyMode: args.preferredEnergyMode } : {}),
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnWeeklyAvailabilityProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        timezone: validated.timezone,
        weeklyMinutesCap: validated.weeklyMinutesCap,
        dailyWindows: validated.dailyWindows,
        minRestMinutes: validated.minRestMinutes,
        ...(args.preferredEnergyMode !== undefined ? { preferredEnergyMode: args.preferredEnergyMode } : {}),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }
    const saved = (await ctx.db.get(savedId))!
    return {
      enabled: true as const,
      profile: projectWeeklyBudgetDto(saved),
    }
  },
})

export const computeCrossSubjectTimetable = query({
  args: {
    nowUtcMs: v.optional(v.number()),
    startLocalDate: v.optional(v.string()),
    horizonDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    const nowUtcMs = args.nowUtcMs ?? Date.now()
    if (!Number.isFinite(nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
    if (args.startLocalDate !== undefined) parseLocalDate(args.startLocalDate, 'startLocalDate')
    const horizonDays = args.horizonDays ?? 7
    if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > M2_MAX_HORIZON_DAYS) {
      throw new Error(`horizonDays must be an integer between 1 and ${M2_MAX_HORIZON_DAYS}`)
    }

    const [{ configured, budget }, { subjects, voidById }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const validatedBudget = validateWeeklyAvailabilityBudget(budget)
    const startLocalDate = args.startLocalDate ?? localDateAtInstant(nowUtcMs, validatedBudget.timezone)
    const startDate = parseLocalDate(startLocalDate, 'startLocalDate')
    const { weekRangeStartMs, weekRangeEndMs } = coveredWeekBoundsMs(startDate, horizonDays, validatedBudget.timezone)
    const { sessions: ownedSessions, truncated: inventoryTruncated } = await loadOwnedStudySessionsWithVoid(
      ctx,
      userId,
      voidById,
      blockingWindowSlices(weekRangeStartMs, weekRangeEndMs),
    )
    const lifecycleByVoid = new Map<string, M2SubjectLifecycle>(subjects.map(s => [s.learningVoidId, s.lifecycle]))
    const timetableSessions = filterSessionsForTimetable(ownedSessions, lifecycleByVoid)
    const timetable = runCrossSubjectTimetable({
      nowUtcMs,
      startLocalDate: args.startLocalDate,
      horizonDays,
      budget,
      subjects,
      existingSessions: timetableSessions.map(toExistingInterval),
      inventoryTruncated,
    })
    return {
      enabled: true as const,
      budgetConfigured: configured,
      inventoryTruncated,
      timetable,
    }
  },
})

export const previewSubjectFeasibility = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    candidateTitle: v.optional(v.string()),
    lifecycle: m2SubjectLifecycleValidator,
    priority: m2SubjectPriorityValidator,
    requestedWeeklyMinutes: v.number(),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    assertValidTargetWeeklyMinutes(args.requestedWeeklyMinutes, 'Requested weekly minutes')
    if (args.candidateTitle !== undefined && args.candidateTitle.trim().length > MAX_CANDIDATE_TITLE_CHARS) {
      throw new Error(`Candidate title must not exceed ${MAX_CANDIDATE_TITLE_CHARS} characters`)
    }

    let resolvedTitle = args.candidateTitle?.trim() || 'New Subject'
    if (args.learningVoidId) {
      const learningVoid = await ctx.db.get(args.learningVoidId)
      if (!learningVoid || learningVoid.userId !== userId) {
        throw new Error('Learning Void not found')
      }
      assertStoredOrdinaryScope(learningVoid)
      resolvedTitle = args.candidateTitle?.trim() || learningVoid.title
    }

    const [{ budget }, { subjects }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const feasibility = evaluateSubjectFeasibility({
      budget,
      existingSubjects: subjects,
      candidate: {
        learningVoidId: args.learningVoidId ? String(args.learningVoidId) : undefined,
        title: resolvedTitle,
        lifecycle: args.lifecycle,
        priority: args.priority,
        requestedWeeklyMinutes: args.requestedWeeklyMinutes,
      },
    })
    return {
      enabled: true as const,
      feasibility,
    }
  },
})

export const selectDailyEnergyMode = mutation({
  args: {
    mode: m2DailyEnergyModeValidator,
    localDate: v.optional(v.string()),
    nowUtcMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    const nowUtcMs = args.nowUtcMs ?? Date.now()
    if (!Number.isFinite(nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
    if (args.localDate !== undefined) parseLocalDate(args.localDate, 'localDate')

    const [{ row, budget }, { subjects, voidById }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const targetLocalDate = args.localDate ?? localDateAtInstant(nowUtcMs, budget.timezone)
    const now = Date.now()
    const selection = { localDate: targetLocalDate, mode: args.mode, selectedAt: now }

    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    if (row) {
      await ctx.db.patch(row._id, {
        preferredEnergyMode: args.mode,
        dailyEnergySelection: selection,
        revision: row.revision + 1,
        updatedAt: now,
      })
    }
    else {
      await ctx.db.insert('learnWeeklyAvailabilityProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        timezone: budget.timezone,
        weeklyMinutesCap: budget.weeklyMinutesCap,
        dailyWindows: budget.dailyWindows,
        minRestMinutes: budget.minRestMinutes,
        preferredEnergyMode: args.mode,
        dailyEnergySelection: selection,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }

    const validatedBudget = validateWeeklyAvailabilityBudget(budget)
    const targetDate = parseLocalDate(targetLocalDate, 'localDate')
    const { weekRangeStartMs, weekRangeEndMs } = coveredWeekBoundsMs(targetDate, 1, validatedBudget.timezone)
    const { sessions: ownedSessions, truncated: inventoryTruncated } = await loadOwnedStudySessionsWithVoid(
      ctx,
      userId,
      voidById,
      blockingWindowSlices(weekRangeStartMs, weekRangeEndMs),
    )
    const lifecycleByVoid = new Map<string, M2SubjectLifecycle>(subjects.map(s => [s.learningVoidId, s.lifecycle]))
    const timetableSessions = filterSessionsForTimetable(ownedSessions, lifecycleByVoid)
    const timetable = runCrossSubjectTimetable({
      nowUtcMs,
      startLocalDate: targetLocalDate,
      horizonDays: 1,
      budget,
      subjects,
      existingSessions: timetableSessions.map(toExistingInterval),
      inventoryTruncated,
    })
    const todayBlocks = timetable.blocks.filter(block => block.localDate === targetLocalDate)
    const dailyPlan = computeDailyEnergyPlan({
      mode: args.mode,
      localDate: targetLocalDate,
      todayBlocks,
    })

    return {
      enabled: true as const,
      selection,
      inventoryTruncated,
      dailyPlan,
    }
  },
})

export const reflowCrossSubjectMissedSessions = mutation({
  args: {
    nowUtcMs: v.optional(v.number()),
    horizonDays: v.optional(v.number()),
    apply: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    const nowUtcMs = args.nowUtcMs ?? Date.now()
    if (!Number.isFinite(nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
    const horizonDays = args.horizonDays ?? 14
    if (!Number.isSafeInteger(horizonDays) || horizonDays < 1 || horizonDays > M2_MAX_HORIZON_DAYS) {
      throw new Error(`horizonDays must be an integer between 1 and ${M2_MAX_HORIZON_DAYS}`)
    }

    const [{ budget }, { subjects, voidById }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const validatedBudget = validateWeeklyAvailabilityBudget(budget)
    const startDate = parseLocalDate(localDateAtInstant(nowUtcMs, validatedBudget.timezone))
    const { weekRangeStartMs, weekRangeEndMs } = coveredWeekBoundsMs(startDate, horizonDays, validatedBudget.timezone)

    const { sessions: ownedSessions, truncated: inventoryTruncated } = await loadOwnedStudySessionsWithVoid(ctx, userId, voidById, [
      { status: 'missed' },
      { status: 'needs_reschedule' },
      { status: 'planned', maxStartAt: weekRangeEndMs, maxExclusive: true },
      { status: 'ready', maxStartAt: weekRangeEndMs, maxExclusive: true },
      { status: 'in_progress', maxStartAt: weekRangeEndMs, maxExclusive: true },
      { status: 'completed', minStartAt: weekRangeStartMs - MAX_SESSION_DURATION_PADDING_MS, maxStartAt: weekRangeEndMs, maxExclusive: true },
    ])
    const priorityByVoid = new Map<string, M2SubjectPriority>(subjects.map(s => [s.learningVoidId, s.priority]))
    const lifecycleByVoid = new Map<string, M2SubjectLifecycle>(subjects.map(s => [s.learningVoidId, s.lifecycle]))

    const missedInputs: M2ReflowMissedSessionInput[] = []
    const missedSessionById = new Map<string, Doc<'studySessions'>>()
    const occupiedIntervals: M2ExistingSessionInterval[] = []

    for (const entry of ownedSessions) {
      const s = entry.session
      const interval = toExistingInterval(entry)
      if (!entry.isCurrentPlan) {
        // Real completed sessions from superseded plans still count toward weekly committed minutes,
        // but non-completed superseded sessions are NEVER republished or treated as active blocks.
        if (s.status === 'completed') {
          occupiedIntervals.push(interval)
        }
        continue
      }

      const subjectLifecycle = lifecycleByVoid.get(String(entry.learningVoidId))
      const isSubjectActiveForReflow = (subjectLifecycle === 'active' || subjectLifecycle === 'maintenance')
        && isSchedulableVoidStatus(entry.voidStatus)
      const isFixedAssessment = isFixedAssessmentSession(s)
      const isOverdueUnstarted = (s.status === 'planned' || s.status === 'ready') && interval.endAt <= nowUtcMs
      const isReflowCandidate = !isFixedAssessment && (s.status === 'missed' || s.status === 'needs_reschedule' || isOverdueUnstarted)

      if (isReflowCandidate) {
        // Never flip paused, archived, or completed subjects' missed sessions back to planned.
        if (!isSubjectActiveForReflow) continue
        missedInputs.push({
          studySessionId: String(s._id),
          learningVoidId: String(entry.learningVoidId),
          subjectTitle: entry.subjectTitle,
          originalStartAt: s.scheduledStartAt,
          durationMinutes: sessionDurationMinutes(s),
          placementKind: s.placementKind,
          isRetentionCritical: interval.isRetentionCritical,
        })
        missedSessionById.set(String(s._id), s)
      }
      else if (
        s.status === 'completed'
        || isFixedAssessment
        || ((subjectLifecycle === 'active' || subjectLifecycle === 'maintenance')
          && entry.voidStatus !== 'paused'
          && entry.voidStatus !== 'archived')
      ) {
        occupiedIntervals.push(interval)
      }
    }

    const result = computeGuiltFreeMissedSessionReflow({
      nowUtcMs,
      horizonDays,
      budget,
      missedSessions: missedInputs,
      occupiedSessions: occupiedIntervals,
      subjectPriorities: priorityByVoid,
      inventoryTruncated,
    })

    const shouldApply = args.apply !== false && !inventoryTruncated
    if (shouldApply && result.reflowedSessions.length > 0) {
      for (const reflowed of result.reflowedSessions) {
        const session = missedSessionById.get(reflowed.studySessionId)
        if (!session) continue
        await patchLearnSession(ctx, session, {
          status: 'planned',
          scheduledStartAt: reflowed.newStartAt,
          scheduledEndAt: reflowed.newEndAt,
          timezone: budget.timezone,
          offsetMinutes: reflowed.offsetMinutes,
          missedAt: undefined,
          revision: session.revision + 1,
          auditReasonCode: 'm2_cross_subject_reflow',
        })
      }
    }

    return {
      enabled: true as const,
      applied: shouldApply,
      inventoryTruncated,
      result,
    }
  },
})

// ============================================================================
// 4. Misconception Register Aggregation & Resolution Tracking
// ============================================================================

export const getMisconceptionRegister = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    statusFilter: v.optional(m2MisconceptionStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    const limit = args.limit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Limit must be an integer between 1 and 100')
    }
    if (args.learningVoidId) {
      const learningVoid = await ctx.db.get(args.learningVoidId)
      if (!learningVoid || learningVoid.userId !== userId) {
        throw new Error('Learning Void not found')
      }
      assertStoredOrdinaryScope(learningVoid)
    }

    const allItems = await aggregateOwnedMisconceptions(ctx, userId, {
      learningVoidId: args.learningVoidId,
    })
    const activeCount = allItems.filter(item => item.status === 'active').length
    const improvingCount = allItems.filter(item => item.status === 'improving').length
    const resolvedCount = allItems.filter(item => item.status === 'resolved').length
    const filtered = args.statusFilter
      ? allItems.filter(item => item.status === args.statusFilter)
      : allItems

    return {
      enabled: true as const,
      totalCount: allItems.length,
      activeCount,
      improvingCount,
      resolvedCount,
      items: filtered.slice(0, limit),
    }
  },
})

export const updateMisconceptionStatus = mutation({
  args: {
    tag: v.string(),
    objectiveId: v.optional(v.id('learnObjectives')),
    conceptKey: v.optional(v.string()),
    status: m2MisconceptionStatusValidator,
    learnerNote: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2MutationAccess(ctx)
    const tag = normalizeMisconceptionTag(args.tag)
    const conceptKey = normalizeOptionalConceptKey(args.conceptKey)
    const learnerNote = normalizeOptionalLearnerNote(args.learnerNote)

    let learningVoidId: Id<'learningVoids'> | undefined
    if (args.objectiveId) {
      const objective = await ctx.db.get(args.objectiveId)
      if (!objective || objective.userId !== userId) {
        throw new Error('Objective not found')
      }
      assertStoredOrdinaryScope(objective)
      const bp = await ctx.db.get(objective.blueprintRevisionId)
      if (!bp || bp.userId !== userId) {
        throw new Error('Objective not found')
      }
      assertStoredOrdinaryScope(bp)
      learningVoidId = bp.learningVoidId
    }

    const resolutionKey = buildMisconceptionResolutionKey(tag, args.objectiveId ? String(args.objectiveId) : undefined, conceptKey)
    const existing = await ctx.db
      .query('learnMisconceptionResolutions')
      .withIndex('by_userId_and_resolutionKey', q => q.eq('userId', userId).eq('resolutionKey', resolutionKey))
      .unique()

    const now = Date.now()
    const resolvedAt = args.status === 'resolved' ? now : undefined
    await markOwnerHasM2DailyLoopRecords(ctx, userId)
    let savedId: Id<'learnMisconceptionResolutions'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        tag,
        ...(learningVoidId !== undefined ? { learningVoidId } : {}),
        ...(conceptKey !== undefined ? { conceptKey } : {}),
        status: args.status,
        resolvedAt,
        learnerNote: args.learnerNote !== undefined ? learnerNote : existing.learnerNote,
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedId = existing._id
    }
    else {
      savedId = await ctx.db.insert('learnMisconceptionResolutions', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        tag,
        ...(args.objectiveId !== undefined ? { objectiveId: args.objectiveId } : {}),
        ...(learningVoidId !== undefined ? { learningVoidId } : {}),
        ...(conceptKey !== undefined ? { conceptKey } : {}),
        resolutionKey,
        status: args.status,
        ...(resolvedAt !== undefined ? { resolvedAt } : {}),
        ...(learnerNote !== undefined ? { learnerNote } : {}),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }
    const saved = (await ctx.db.get(savedId))!
    return {
      enabled: true as const,
      resolution: projectMisconceptionResolutionDto(saved),
    }
  },
})

// ============================================================================
// 5. Deterministic Weekly Review Summary Query
// ============================================================================

export const getWeeklyReviewSummary = query({
  args: {
    nowUtcMs: v.optional(v.number()),
    weekStartLocalDate: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!isLearnM2DailyLoopEnabled()) return disabledResponse()
    const userId = await requireLearnV2QueryAccess(ctx)
    const nowUtcMs = args.nowUtcMs ?? Date.now()
    if (!Number.isFinite(nowUtcMs)) throw new Error('nowUtcMs must be a finite timestamp')
    if (args.weekStartLocalDate !== undefined) parseLocalDate(args.weekStartLocalDate, 'weekStartLocalDate')

    const [{ budget }, { voidById }] = await Promise.all([
      resolveOwnedBudget(ctx, userId),
      loadOwnedPortfolioSubjects(ctx, userId),
    ])
    const validatedBudget = validateWeeklyAvailabilityBudget(budget)
    const todayDate = parseLocalDate(localDateAtInstant(nowUtcMs, validatedBudget.timezone))
    const startDate = args.weekStartLocalDate
      ? parseLocalDate(args.weekStartLocalDate)
      : todayDate.subtract({ days: 6 })
    const endDate = startDate.add({ days: 6 })
    const windowStartMs = resolveLocalInstant(startDate, { hour: 0, minute: 0 }, validatedBudget.timezone).instantMs
    const windowEndMs = resolveLocalInstant(startDate.add({ days: 7 }), { hour: 0, minute: 0 }, validatedBudget.timezone).instantMs

    const [loadedSessions, workingStatesRaw, masteryRecords, allMisconceptions] = await Promise.all([
      loadOwnedStudySessionsWithVoid(ctx, userId, voidById, [
        { status: 'planned', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
        { status: 'ready', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
        { status: 'in_progress', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
        { status: 'completed', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
        { status: 'missed', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
        { status: 'needs_reschedule', minStartAt: windowStartMs, maxStartAt: windowEndMs, maxExclusive: true },
      ]),
      ctx.db
        .query('learnSessionWorkingState')
        .withIndex('by_userId_and_lastSavedAt', q =>
          q.eq('userId', userId).gte('lastSavedAt', windowStartMs - MAX_SESSION_DURATION_PADDING_MS).lt('lastSavedAt', windowEndMs))
        .take(MAX_SESSIONS_SCAN + 1),
      ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', userId)).take(MAX_MASTERY_RECORDS_SCAN),
      aggregateOwnedMisconceptions(ctx, userId),
    ])
    const ownedSessions = loadedSessions.sessions
    const inventoryTruncated = loadedSessions.truncated || workingStatesRaw.length > MAX_SESSIONS_SCAN
    const workingStates = workingStatesRaw.slice(0, MAX_SESSIONS_SCAN)

    const workingBySessionId = new Map<Id<'studySessions'>, Doc<'learnSessionWorkingState'>>(
      workingStates.map(ws => [ws.studySessionId, ws]),
    )
    const sessionById = new Map<Id<'studySessions'>, Doc<'studySessions'>>(
      ownedSessions.map(entry => [entry.session._id, entry.session]),
    )

    let plannedSessionMinutes = 0
    let actualActiveStudyMinutes = 0
    let completedSessionsCount = 0
    let partialSessionsCount = 0
    const countedWorkingIds = new Set<Id<'learnSessionWorkingState'>>()
    const activeStudyDays = new Set<string>()
    const missedOnlyDays = new Set<string>()

    for (const entry of ownedSessions) {
      const s = entry.session
      if (!entry.isCurrentPlan && s.status !== 'completed') continue
      const inWindow = s.scheduledStartAt >= windowStartMs && s.scheduledStartAt < windowEndMs
      if (!inWindow) continue
      const duration = sessionDurationMinutes(s)
      if (s.status !== 'cancelled') {
        plannedSessionMinutes += duration
      }
      const sessionDay = localDateAtInstant(s.scheduledStartAt, validatedBudget.timezone)
      const ws = workingBySessionId.get(s._id)
      if (s.status === 'completed') {
        completedSessionsCount += 1
        const creditedMinutes = ws && ws.activeStudyMinutes > 0 ? ws.activeStudyMinutes : duration
        actualActiveStudyMinutes += creditedMinutes
        if (ws) countedWorkingIds.add(ws._id)
        activeStudyDays.add(sessionDay)
      }
      else if (s.status === 'missed' || s.status === 'needs_reschedule' || ((s.status === 'planned' || s.status === 'ready') && (s.scheduledEndAt ?? s.scheduledStartAt + duration * MINUTE_MS) <= nowUtcMs)) {
        missedOnlyDays.add(sessionDay)
      }
    }

    for (const ws of workingStates) {
      if (countedWorkingIds.has(ws._id)) continue
      if (!voidById.has(ws.learningVoidId)) continue
      if (sessionById.get(ws.studySessionId)?.status === 'completed') continue
      if (ws.lastSavedAt < windowStartMs || ws.lastSavedAt >= windowEndMs) continue
      if (ws.activeStudyMinutes > 0 || ws.phase === 'paused_partial') {
        partialSessionsCount += 1
        actualActiveStudyMinutes += ws.activeStudyMinutes
        if (ws.activeStudyMinutes > 0) {
          activeStudyDays.add(localDateAtInstant(ws.lastSavedAt, validatedBudget.timezone))
        }
      }
    }

    let completedCapabilitiesCount = 0
    let weeklyCompletedCapabilitiesCount = 0
    let retainedCapabilitiesCount = 0
    for (const record of masteryRecords) {
      if (hasStoredPilotScope(record)) continue
      if (record.state === 'independent' || record.state === 'retained') {
        completedCapabilitiesCount += 1
        const achievedAt = record.firstIndependentPassAt ?? record.updatedAt ?? 0
        if (achievedAt >= windowStartMs && achievedAt < windowEndMs) {
          weeklyCompletedCapabilitiesCount += 1
        }
      }
      if (record.state === 'retained') {
        retainedCapabilitiesCount += 1
      }
    }

    // Walk backwards from endDate (capped at todayDate) counting consecutive missed days without active study.
    let consecutiveMissedDays = 0
    const walkEndDate = endDate.compare(todayDate) > 0 ? todayDate : endDate
    for (let offset = 0; offset < 7; offset++) {
      const checkDate = walkEndDate.subtract({ days: offset })
      if (checkDate.compare(startDate) < 0) break
      const dayKey = checkDate.toString()
      if (activeStudyDays.has(dayKey)) break
      if (missedOnlyDays.has(dayKey)) {
        consecutiveMissedDays += 1
      }
      else if (consecutiveMissedDays > 0) {
        break
      }
    }

    const shouldSuggestEasing = consecutiveMissedDays >= 2
    const currentCap = validatedBudget.effectiveWeeklyBudgetMinutes
    const reducedCap = Math.max(45, Math.round((currentCap * 0.75) / 15) * 15)
    const suggestedWeeklyTargetMinutes = shouldSuggestEasing
      ? (reducedCap < currentCap ? reducedCap : Math.max(M2_MIN_BLOCK_MINUTES, currentCap - 15))
      : null

    const topRecurringMisconceptions = allMisconceptions
      .filter(item => item.status !== 'resolved')
      .slice(0, 5)
      .map(item => ({
        resolutionKey: item.resolutionKey,
        tag: item.tag,
        objectiveId: item.objectiveId,
        objectiveTitle: item.objectiveTitle,
        learningVoidId: item.learningVoidId,
        subjectTitle: item.subjectTitle,
        recurrenceCount: item.recurrenceCount,
        status: item.status,
        lastSeenAt: item.lastSeenAt,
      }))

    return {
      enabled: true as const,
      summary: {
        policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
        timezone: validatedBudget.timezone,
        windowStartLocalDate: startDate.toString(),
        windowEndLocalDate: endDate.toString(),
        plannedMinutes: plannedSessionMinutes > 0 ? plannedSessionMinutes : currentCap,
        plannedSessionMinutes,
        weeklyBudgetCapMinutes: currentCap,
        actualActiveStudyMinutes,
        completedSessionsCount,
        partialSessionsCount,
        completedCapabilitiesCount,
        weeklyCompletedCapabilitiesCount,
        retainedCapabilitiesCount,
        topRecurringMisconceptions,
        consecutiveMissedDays,
        shouldSuggestEasing,
        suggestedWeeklyTargetMinutes,
        easingReason: shouldSuggestEasing ? ('consecutive_missed_days' as const) : null,
        inventoryTruncated,
      },
    }
  },
})
