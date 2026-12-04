import { makeFunctionReference } from 'convex/server'
import { getLiveFolder } from './lib/folderAncestry'
import { getLearnSession, legacyLearnSessionReads } from './lib/learnV2SessionStates'
import { LearnBlueprintAuthorityError } from '../shared/learn-v2-errors'
import type { Doc } from './_generated/dataModel'
import { v } from 'convex/values'
import { internalMutation, mutation, query } from './_generated/server'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { observedLearnOwner, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { hasStoredMeasurementHistory, resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { localDateAt } from '../shared/learn-v2-mastery'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { getScopedMasteryRecord, masteryScopeKey } from './lib/learnV2MasteryScope'
import { isTestOnlyMeasurementSession } from './lib/learnV2MeasurementItems'
import { enrollLearnMeasurementForOwner, learnMeasurementInstructionBlock, type AdmittedAssignment } from './lib/learnV2Measurement'
import { readLessonDisclosureChecks } from './lib/learnV2LessonDisclosure'
import { isLearnAssessmentTestOnly } from '../shared/learn-v2-delayed-check'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { closeUnplayableLearnCheck, reconcileTodayAdmissions } from './lib/learnV2MeasurementDueWork'
import { learnCheckUsesCanvasSurface, learnDelayedCheckBindingBlock } from './lib/learnV2DelayedDelivery'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { readLearnAssessmentStateForOwner } from './lib/learnV2AssessmentDelivery'
import type { LearnV2AssessmentState } from './lib/learnV2PublicContract'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { ACTIVE_LEARN_SESSION_STATUSES, readLearnSessionPlanAuthority, isDedicatedLearnCheck, isStoredDedicatedLearnCheck, readLearnFixedStatusSessions, readLearnOrdinaryStatusSessions,
  readLearnTodayCarriedSessions, MAX_LEARN_DEDICATED_CHECKS } from './lib/learnV2FixedChecks'
import { CURRENT_V2_FALLBACK_ROUTE, hasAdaptiveExperienceAccess } from './lib/adaptiveLearnAccess'
import { prepareCanvasSessionForOwner, projectVerifiedTodayCanvasCheckPointer, readCanvasCheckPointerForOwner } from './learnAdaptiveCanvas'
import { LEARN_TODAY_CHECK_LIMIT, LEARN_TODAY_CLOSED_CHECK_DAYS, LEARN_TODAY_CHECK_POINTER_VERSION, isFrozenTodayCanvasAssignment, learnTodayCheckRoute, todayCanvasChecksEnabled, type LearnTodayCheckPointer } from '../shared/learn-v2-today-check'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { remainingPrivacyReadBudget } from './lib/learnV2PrivacyReadContext'
import { todayCheckPointersValidator } from './lib/learnV2PublicContract'
import { ADAPTIVE_ACTIVITY_PLAN_VERSION } from '../shared/learn-adaptive-activity-plan'
import { LEARN_CHECK_SURFACE_VERSION } from '../shared/learn-v2-measurement'
import { hasTodayReadRoom, MAX_TODAY_ADMISSIONS, queueTodayDeliveryInterruption, readTodayAdmissionInventory, readTodayPreparationRows,
  todayAdmissionEnabled, todayDeliveryAccessDenied, TODAY_PLAYABILITY_READ_LIMIT, transitionTodayAdmission, usesTodayAdmission } from './lib/learnV2TodayAdmission'
import { budgetLearnMutation, isLearnReadIncomplete, throwLearnReadBudgetExceeded, withLearnReadBudget } from './lib/learnV2AuthorityReads'

const MAX_SESSIONS = 128
const todayReadLimit = { status: 'blocked', reason: 'today_candidate_limit' } as const
const pointerReadLimit = { status: 'unavailable', reasonCode: 'pointer_page_budget', checks: [], isDone: false, continueCursor: null } as const
const pointersDisabled = () => ({ status: 'disabled' as const, reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null })
const MAX_CLAIMS = 32
const POINTER_READ_RESERVE = 896
const POINTER_CANDIDATE_LIMIT = 8
const POINTER_PHASES = ['ready', 'test_open', 'submitted_sealed', 'scoring_pending', 'retryable_failure', 'reconciliation_required', 'scored_pass', 'scored_fail'] as const
const POINTER_PURPOSES = ['measurement_cold', 'measurement_delayed', 'retained_transfer'] as const
const POINTER_CURSOR_PREFIX = 'today-checks-v2:'
const POINTER_DISCOVERY_RESERVE = 48
const POINTER_SAVED_PAGE = 32
const POINTER_VERSION_PAGE = 4
const TODAY_CANVAS_CHECK_SURFACE = { version: LEARN_CHECK_SURFACE_VERSION, surface: 'canvas' as const, measurementFlow: 'v2_today' as const }
// Temporary system states retry on a later start; every other preparation outcome is an honest non-admission.
const TRANSIENT_TODAY_CHECK_REASONS: ReadonlySet<string> = new Set(['disabled', 'protocol_not_frozen', 'session_unavailable',
  'outside_window', 'evidence_unavailable', 'scorer_unavailable'])

function rank(session: { assessmentPurpose?: string, placementKind?: string, schedulingPriority?: string, scheduledStartAt: number }, record: { state: string, nextReviewAt?: number } | null, now = Date.now()) {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && session.assessmentPurpose === 'measurement_delayed' && session.scheduledStartAt <= now) return -1
  if (session.placementKind === 'retained_review' && session.scheduledStartAt <= now) return 0
  if (session.schedulingPriority === 'overdue_retained_review') return 0
  if (record?.state === 'needs_review' || record?.nextReviewAt !== undefined && record.nextReviewAt <= now || session.schedulingPriority === 'prerequisite_remediation') return 1
  if (session.schedulingPriority === 'due_review' || session.placementKind === 'review') return 2
  return 3
}

type Candidate = { session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, planRecordRevision: number | undefined,
  blueprint: Doc<'learnBlueprintRevisions'>, objective: Doc<'learnObjectives'>, record: Doc<'masteryRecords'> | null }

export type TodayAssessment =
  | { kind: 'ordinary' }
  | { kind: 'unprepared' }
  | { kind: 'blocked', reasonCode: string, opportunity: Doc<'learnAssessmentOpportunities'> | null, state: LearnV2AssessmentState | null }
  | { kind: 'check', flow: 'today', opportunity: Doc<'learnAssessmentOpportunities'>, state: LearnV2AssessmentState & { status: 'available' } }
  | { kind: 'check', flow: 'canvas', opportunity: Doc<'learnAssessmentOpportunities'>, state: null, pointer: LearnTodayCheckPointer }
  | { kind: 'teach', opportunity: Doc<'learnAssessmentOpportunities'>, assignment: AdmittedAssignment }

async function measurementCatalogEnabled(ctx: QueryCtx | MutationCtx, userId: string) {
  const rows = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).take(2)
  return rows.length === 1 && rows[0]!.measurementCapability?.enabled === true
}

async function assessmentState(ctx: QueryCtx | MutationCtx, userId: string, opportunity: Doc<'learnAssessmentOpportunities'>): Promise<TodayAssessment> {
  const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
  const canvas = assignment?.status === 'admitted' ? learnCheckUsesCanvasSurface(assignment)
    : opportunity.contextPins.kind === 'session' && !!opportunity.contextPins.canvas
  if (canvas && (todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))) {
    if (opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas) return { kind: 'blocked', reasonCode: 'flow_mismatch', opportunity, state: null }
    const pointer = await readCanvasCheckPointerForOwner(ctx, userId, opportunity)
    return pointer ? { kind: 'check', flow: 'canvas', opportunity, state: null, pointer }
      : { kind: 'blocked', reasonCode: 'canvas_not_admitted', opportunity, state: null }
  }
  const state = await readLearnAssessmentStateForOwner(ctx, userId, opportunity._id, 'today')
  if (state.status === 'unavailable' && state.reasonCodes.includes(TODAY_PLAYABILITY_READ_LIMIT)) throwLearnReadBudgetExceeded()
  if (state.status !== 'available') return { kind: 'blocked', reasonCode: state.status === 'disabled' ? 'disabled' : state.reasonCodes[0] ?? 'assessment_unavailable', opportunity, state }
  return { kind: 'check', flow: 'today', opportunity, state }
}

function coldOpen(opportunity: Doc<'learnAssessmentOpportunities'>, now: number) {
  return opportunity.submissionId === undefined && ['ready', 'test_open'].includes(opportunity.phase)
    && opportunity.operationalEligibility === 'eligible' && now < opportunity.closeAt
}

type UnplayableCheck = { row: Doc<'learnAssessmentOpportunities'>, assignment: AdmittedAssignment, reasonCode: string }
export type TodayLesson = { assessment: TodayAssessment, own: TodayAssessment, unplayable: UnplayableCheck[] }

function canvasTodayAssignment(assignment: Doc<'learnMeasurementAssignments'> | null): assignment is AdmittedAssignment {
  return assignment?.status === 'admitted' && learnCheckUsesCanvasSurface(assignment)
    && (todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))
}

async function unplayableReason(ctx: QueryCtx | MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  const legacyCold = row.purpose.kind === 'measurement_cold' && !assignment.checkSurface
  return (legacyCold ? null : await learnDelayedCheckBindingBlock(ctx, assignment, row)) ?? row.reasonCode ?? 'assessment_unavailable'
}

type LessonGate =
  | { kind: 'lock', assessment: Extract<TodayAssessment, { kind: 'check' }> }
  | { kind: 'blocked', reasonCode: string }
  | { kind: 'open', unplayable: UnplayableCheck[] }

async function firstPlayable(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, rows: Doc<'learnAssessmentOpportunities'>[]): Promise<LessonGate | null> {
  const ordered = [...rows].sort((left, right) => Number(right.objectiveId === session.primaryObjectiveId) - Number(left.objectiveId === session.primaryObjectiveId)
    || left.closeAt - right.closeAt || (left.delayedCheckId < right.delayedCheckId ? -1 : left.delayedCheckId > right.delayedCheckId ? 1 : 0))
  for (const row of ordered) {
    if (!row.submissionId && await usesTodayAdmission(ctx, row)) {
      const assessment = await assessmentState(ctx, userId, row)
      if (assessment.kind === 'check') return { kind: 'lock', assessment }
      continue
    }
    const pointer = row.submissionId ? null : await readCanvasCheckPointerForOwner(ctx, userId, row)
    if (pointer?.state === 'ready') return { kind: 'lock', assessment: { kind: 'check', flow: 'canvas', opportunity: row, state: null, pointer } }
  }
  return null
}

// Classifies the exact open checks the C4 disclosure guard considers for this lesson's teaching read.
async function gateTodayLesson(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>): Promise<LessonGate | null> {
  const disclosure = await readLessonDisclosureChecks(ctx, userId, session._id)
  if (disclosure.status === 'unscoped') return null
  if (disclosure.status === 'unknown') return await firstPlayable(ctx, userId, session, disclosure.open) ?? { kind: 'blocked', reasonCode: disclosure.reasonCode }
  const locked = await firstPlayable(ctx, userId, session, disclosure.checks.filter(check => check.resolved).map(check => check.row))
  if (locked) return locked
  const unplayable: UnplayableCheck[] = []
  for (const { row, resolved } of disclosure.checks) {
    const assignment = row.assignmentId && !row.submissionId && isLearnAssessmentTestOnly(row.purpose) ? await ctx.db.get(row.assignmentId) : null
    if (assignment?.userId === userId && canvasTodayAssignment(assignment))
      unplayable.push({ row, assignment, reasonCode: await unplayableReason(ctx, assignment, row) })
    else if (!resolved || row.submissionId || row.phase !== 'test_open' || isLearnAssessmentTestOnly(row.purpose))
      return { kind: 'blocked', reasonCode: 'open_check_unavailable' }
  }
  return { kind: 'open', unplayable }
}

function gatedLesson(own: TodayAssessment, gate: LessonGate | null): TodayLesson {
  if (!gate) return { assessment: own, own, unplayable: [] }
  if (gate.kind === 'blocked') return { assessment: { kind: 'blocked', reasonCode: gate.reasonCode, opportunity: null, state: null }, own, unplayable: [] }
  if (gate.kind === 'lock') return { assessment: gate.assessment, own, unplayable: [] }
  return { assessment: own, own, unplayable: gate.unplayable }
}

async function lessonGate(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, assessment: TodayAssessment) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || isTestOnlyMeasurementSession(session)
    || assessment.kind === 'check' || assessment.kind === 'blocked') return null
  if (!await todayCanvasCohort(ctx, userId)) {
    const { live, limited } = await readTodayAdmissionInventory(ctx, userId)
    if (limited) throwLearnReadBudgetExceeded()
    if (!live.length) return null
  }
  return await gateTodayLesson(ctx, userId, session)
}

export async function resolveTodayLesson(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>): Promise<TodayLesson> {
  const assessment = await resolveTodayAssessment(ctx, userId, session)
  return gatedLesson(assessment, await lessonGate(ctx, userId, session, assessment))
}

export async function prepareTodayLesson(ctx: MutationCtx, userId: string, session: Doc<'studySessions'>, entryPoint: 'today' | 'session_deep_link') {
  const assessment = await prepareTodayAssessment(ctx, userId, session, entryPoint)
  const lesson = gatedLesson(assessment, await lessonGate(ctx, userId, session, assessment))
  await closeUnplayableTodayChecks(ctx, userId, lesson)
  return lesson.assessment
}

export async function closeUnplayableTodayChecks(ctx: MutationCtx, userId: string, lesson: TodayLesson) {
  if (lesson.assessment.kind !== 'check') await reconcileTodayAdmissions(ctx, userId)
  for (const { row, assignment, reasonCode } of lesson.unplayable) {
    const current = await ctx.db.get(row._id)
    if (current) await closeUnplayableLearnCheck(ctx, assignment, current, reasonCode)
  }
}

async function teachToday(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>,
  opportunity: Doc<'learnAssessmentOpportunities'>, assignment: AdmittedAssignment): Promise<TodayAssessment> {
  const teach = { kind: 'teach' as const, opportunity, assignment }
  if (!todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return teach
  return await learnMeasurementInstructionBlock(ctx, userId, assignment, session) ? { kind: 'ordinary' } : teach
}

export async function resolveTodayAssessment(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>): Promise<TodayAssessment> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { kind: 'ordinary' }
  const blocked = (reasonCode: string): TodayAssessment => ({ kind: 'blocked', reasonCode, opportunity: null, state: null })
  if (isTestOnlyMeasurementSession(session)) {
    let opportunity = session.assessmentOpportunityId ? await ctx.db.get(session.assessmentOpportunityId) : null
    if (session.assessmentOpportunityId && !opportunity) return blocked('assessment_unavailable')
    if (!opportunity) {
      const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q => q.eq('userId', userId).eq('contextPins.studySessionId', session._id)).take(2)
      if (rows.length !== 1) return blocked('assessment_unavailable')
      opportunity = rows[0]!
    }
    if (opportunity.userId !== userId || opportunity.objectiveId !== session.primaryObjectiveId || opportunity.contextPins.kind === 'calibration'
      || opportunity.contextPins.studyPlanRevisionId !== session.studyPlanRevisionId
      || opportunity.contextPins.kind === 'session' && opportunity.contextPins.studySessionId !== session._id
      || session.assessmentPurpose !== undefined && opportunity.purpose.kind !== session.assessmentPurpose
      || session.placementKind === 'retained_review' && !['retained_transfer', 'measurement_delayed'].includes(opportunity.purpose.kind)) return blocked('pins_mismatch')
    return await assessmentState(ctx, userId, opportunity)
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.enrollment || !await measurementCatalogEnabled(ctx, userId)) return { kind: 'ordinary' }
  const protocol = getFrozenLearnMeasurementProtocol()
  if (!protocol) return todayCanvasChecksEnabled() ? { kind: 'ordinary' } : blocked('protocol_not_frozen')
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan?.blueprintRevisionId || plan.userId !== userId) return blocked('pins_mismatch')
  const assignmentKey = await privacyDigest(['learn-v2.measurement-episode.v1',
    await masteryScopeKey(userId, plan.blueprintRevisionId, session.primaryObjectiveId), protocol.epoch])
  const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_assignmentKey', q => q.eq('userId', userId).eq('assignmentKey', assignmentKey)).unique()
  if (!assignment) return session.status === 'in_progress' ? { kind: 'ordinary' } : { kind: 'unprepared' }
  if (assignment.status !== 'admitted') return { kind: 'ordinary' }
  const canvasChecks = learnCheckUsesCanvasSurface(assignment)
    && (todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))
  let opportunity: Doc<'learnAssessmentOpportunities'> | null
  if (canvasChecks) {
    const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).take(2)
    const unavailable = (reasonCode: string): TodayAssessment => todayCanvasChecksEnabled() && assignment.flow === 'v2_today'
      ? { kind: 'ordinary' } : blocked(reasonCode)
    if (cold.length !== 1 || cold[0]?.purpose.kind !== 'measurement_cold' || cold[0].objectiveId !== session.primaryObjectiveId) return unavailable('pins_mismatch')
    if (coldOpen(cold[0], Date.now())) {
      const state = await assessmentState(ctx, userId, cold[0])
      if (state.kind === 'check' || assignment.flow !== 'v2_today') return state
    }
    return await teachToday(ctx, userId, session, cold[0]!, assignment as AdmittedAssignment)
  } else opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!opportunity || opportunity.purpose.kind !== 'measurement_cold' || opportunity.objectiveId !== session.primaryObjectiveId) return blocked('assessment_unavailable')
  if (!coldOpen(opportunity, Date.now())) return await teachToday(ctx, userId, session, opportunity, assignment as AdmittedAssignment)
  if (assignment.flow !== 'v2_today' && !todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return blocked('flow_mismatch')
  return await assessmentState(ctx, userId, opportunity)
}

export async function prepareTodayAssessment(ctx: MutationCtx, userId: string, session: Doc<'studySessions'>, entryPoint: 'today' | 'session_deep_link') {
  const current = await resolveTodayAssessment(ctx, userId, session)
  if (current.kind !== 'unprepared') return current
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan?.blueprintRevisionId) return current
  const families = await ctx.db.query('learnMeasurementFamilies').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', userId).eq('blueprintRevisionId', plan.blueprintRevisionId!).eq('objectiveId', session.primaryObjectiveId)).take(7)
  const available = families.filter(row => ['provisional_equivalent', 'empirically_supported'].includes(row.status) && row.evidenceStatus === 'available' && row.invalidatedAt === undefined)
  const familyId = families.length <= 6 && available.length === 1 ? { familyId: available[0]!._id } : {}
  const checkSurface = todayCanvasChecksEnabled() ? { checkSurface: TODAY_CANVAS_CHECK_SURFACE } : {}
  if (todayCanvasChecksEnabled() && await hasAdaptiveExperienceAccess(ctx, userId)) {
    const prepared = await prepareCanvasSessionForOwner(ctx, { studySessionId: session._id, expectedSessionRevision: session.revision,
      idempotencyKey: `today_canvas_${(await privacyDigest([session._id, entryPoint])).slice(7)}` }, entryPoint)
    if (prepared.kind === 'prepared') return await resolveTodayAssessment(ctx, userId, (await getLearnSession(ctx, session._id))!)
    const current = await resolveTodayAssessment(ctx, userId, session)
    if (current.kind !== 'unprepared') return current
    if (TRANSIENT_TODAY_CHECK_REASONS.has(prepared.reasonCode)) return { kind: 'ordinary' as const }
    await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, entryPoint, ...checkSurface, ...familyId,
      exclusionReason: prepared.reasonCode })
  } else await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, entryPoint, ...checkSurface, ...familyId })
  const prepared = await resolveTodayAssessment(ctx, userId, session)
  if (prepared.kind !== 'unprepared') return prepared
  return todayCanvasChecksEnabled() ? { kind: 'ordinary' as const }
    : { kind: 'blocked' as const, reasonCode: 'assessment_not_prepared', opportunity: null, state: null }
}

export function todayAssessmentSummary(assessment: Exclude<TodayAssessment, { kind: 'ordinary' }>, reasonCode?: string) {
  if (assessment.kind === 'check' && assessment.flow === 'canvas') return { kind: assessment.kind,
    reasonCode: reasonCode ?? null, state: null,
    check: assessment.pointer }
  return { kind: assessment.kind, reasonCode: reasonCode ?? (assessment.kind === 'blocked' ? assessment.reasonCode : null),
    state: assessment.kind === 'check' || assessment.kind === 'blocked' ? assessment.state : null }
}

type PointerContinuation = {
  position: PointerPosition | null, mainDone: boolean, savedCursor: string | null, savedDone: boolean,
  pending: string[], startedAt: number, versions: string[] | null, versionAfter: string | null, versionsDone: boolean,
  admissionAfter?: number, admissionThrough?: number, emittedAdmissions?: string[],
}
const validAdmissionCursor = (value: number) => Number.isSafeInteger(value) && value >= 0
const pointerCursor = (value: PointerContinuation) => `${POINTER_CURSOR_PREFIX}${encodeURIComponent(JSON.stringify(value))}`
function rememberAdmissions(continuation: PointerContinuation, checks: LearnTodayCheckPointer[]) {
  if (!checks.length) return continuation
  const emittedAdmissions = [...new Set([...(continuation.emittedAdmissions ?? []), ...checks.map(check => check.reference)])]
  if (emittedAdmissions.length > MAX_TODAY_ADMISSIONS) throw new Error('Invalid Today check continuation')
  return { ...continuation, emittedAdmissions }
}

function pointerCursorReference(cursor: string | null): PointerContinuation {
  if (cursor === null) return { position: null, mainDone: false, savedCursor: null, savedDone: false, pending: [], startedAt: Date.now(), versions: null, versionAfter: null, versionsDone: false }
  if (!cursor.startsWith(POINTER_CURSOR_PREFIX) || cursor.length > 65_536) throw new Error('Invalid Today check continuation')
  let value: PointerContinuation
  try { value = JSON.parse(decodeURIComponent(cursor.slice(POINTER_CURSOR_PREFIX.length))) }
  catch (error) {
    if (!(error instanceof URIError) && !(error instanceof SyntaxError)) throw error
    throw new Error('Invalid Today check continuation', { cause: error })
  }
  if (!value || typeof value !== 'object' || typeof value.mainDone !== 'boolean' || typeof value.savedDone !== 'boolean' || typeof value.versionsDone !== 'boolean'
    || value.admissionAfter !== undefined && !validAdmissionCursor(value.admissionAfter)
    || value.admissionThrough !== undefined && (!validAdmissionCursor(value.admissionThrough) || value.admissionThrough < (value.admissionAfter ?? 0))
    || value.emittedAdmissions !== undefined && (!Array.isArray(value.emittedAdmissions) || value.emittedAdmissions.length > MAX_TODAY_ADMISSIONS
      || new Set(value.emittedAdmissions).size !== value.emittedAdmissions.length
      || value.emittedAdmissions.some(reference => typeof reference !== 'string' || !reference.length || reference.length > 256))
    || value.versionAfter !== null && (typeof value.versionAfter !== 'string' || value.versionAfter.length > 4096)
    || value.versions !== null && (!Array.isArray(value.versions) || value.versions.length > POINTER_VERSION_PAGE || new Set(value.versions).size !== value.versions.length
      || value.versions.some(version => typeof version !== 'string' || version.length > 4096))
    || value.savedCursor !== null && (typeof value.savedCursor !== 'string' || value.savedCursor.length > 8192)
    || !Array.isArray(value.pending) || value.pending.length > POINTER_SAVED_PAGE
    || value.pending.some(reference => typeof reference !== 'string' || !reference.length || reference.length > 256)
    || !Number.isFinite(value.startedAt) || value.startedAt > Date.now()
    || value.position !== null && (!value.position || !Number.isFinite(value.position.closeAt) || value.position.closeAt < 0
      || typeof value.position.delayedCheckId !== 'string' || !value.position.delayedCheckId.length || value.position.delayedCheckId.length > 256)) throw new Error('Invalid Today check continuation')
  return value
}

type PointerPosition = Pick<Doc<'learnAssessmentOpportunities'>, 'closeAt' | 'delayedCheckId'>
function pointerOrder(left: PointerPosition, right: PointerPosition) {
  return left.closeAt !== right.closeAt ? left.closeAt > right.closeAt ? -1 : 1
    : left.delayedCheckId === right.delayedCheckId ? 0 : left.delayedCheckId > right.delayedCheckId ? -1 : 1
}

async function readTodayCheckPointers(ctx: QueryCtx, userId: string, cursor: string | null = null,
  pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION, active: LearnTodayCheckPointer[] = [], savedOnly = false) {
  const start = rememberAdmissions(pointerCursorReference(cursor), active)
  const continuation = savedOnly ? { ...start, mainDone: true, versionsDone: true, versions: [] } : start
  const emitted = new Set(continuation.emittedAdmissions)
  const checks = [...active]
  let progress = continuation
  const historyUnavailable = () => ({ status: checks.length ? 'available' as const : 'unavailable' as const,
    reasonCode: checks.length ? null : 'pointer_page_budget', checks, isDone: false,
    continueCursor: checks.length || emitted.size ? pointerCursor(progress) : null })
  try {
    if (active.length >= LEARN_TODAY_CHECK_LIMIT || active.length
      && remainingPrivacyReadBudget(ctx) < POINTER_READ_RESERVE + POINTER_DISCOVERY_RESERVE) return historyUnavailable()
    if (continuation.startedAt < Date.now() - 3_600_000) return { status: 'restart_required' as const, reasonCode: 'cursor_expired',
      checks: [], isDone: false, continueCursor: null }
    let reference = continuation.position
    let versions = continuation.versions
    let versionAfter = continuation.versionAfter
    let versionsDone = continuation.versionsDone
    let batchDone = continuation.mainDone
    if (versions === null || batchDone && !versionsDone) {
      versions = versions === null ? [ADAPTIVE_ACTIVITY_PLAN_VERSION] : []
      reference = null
      batchDone = false
      while (!versionsDone && versions.length < POINTER_VERSION_PAGE) {
        if (!await hasTodayReadRoom(ctx, 1)) return historyUnavailable()
        const next = await ctx.db.query('learnAssessmentOpportunities').withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q =>
          q.eq('userId', userId).eq('todayAdmission', undefined).gt('contextPins.canvas.planVersion', versionAfter ?? undefined)).first()
        const version = next?.contextPins.kind === 'session' ? next.contextPins.canvas?.planVersion : undefined
        if (version === undefined) { versionsDone = true; break }
        versionAfter = version
        if (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION) versions.push(version)
      }
      if (!versionsDone) {
        if (!await hasTodayReadRoom(ctx, 2)) return historyUnavailable()
        let next = await ctx.db.query('learnAssessmentOpportunities').withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q =>
          q.eq('userId', userId).eq('todayAdmission', undefined).gt('contextPins.canvas.planVersion', versionAfter ?? undefined)).first()
        if (next?.contextPins.kind === 'session' && next.contextPins.canvas?.planVersion === ADAPTIVE_ACTIVITY_PLAN_VERSION) {
          versionAfter = ADAPTIVE_ACTIVITY_PLAN_VERSION
          next = await ctx.db.query('learnAssessmentOpportunities').withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q =>
            q.eq('userId', userId).eq('todayAdmission', undefined).gt('contextPins.canvas.planVersion', versionAfter ?? undefined)).first()
        }
        versionsDone = !next
      }
    }

    const now = Date.now()
    if (!batchDone && versions.length > 1 && !await hasTodayReadRoom(ctx, (versions.length - 1) * POINTER_PURPOSES.length))
      return historyUnavailable()
    const buckets = batchDone ? [] : await Promise.all(versions.flatMap(version => POINTER_PURPOSES.map(async purpose => {
      if (version === ADAPTIVE_ACTIVITY_PLAN_VERSION) return { version, purpose }
      // This indexed range contains the six saved phases.
      const saved = await ctx.db.query('learnAssessmentOpportunities').withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q =>
        q.eq('userId', userId).eq('todayAdmission', undefined).eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose)
          .gte('phase', 'reconciliation_required').lte('phase', 'submitted_sealed')).first()
      return saved ? { version, purpose } : null
    })))
    const sources: Doc<'learnAssessmentOpportunities'>[][] = []
    for (const bucket of buckets) {
      if (!bucket) continue
      for (const phase of POINTER_PHASES) {
        const { version, purpose } = bucket
        const live = phase === 'ready' || phase === 'test_open'
        if (live && (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION || reference !== null && reference.closeAt <= now)) continue
        for (const sameTime of reference === null ? [false] : [false, true]) {
          const range = ctx.db.query('learnAssessmentOpportunities').withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q => {
            const range = q.eq('userId', userId).eq('todayAdmission', undefined).eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose).eq('phase', phase)
            if (sameTime && reference !== null) return range.eq('closeAt', reference.closeAt).lt('delayedCheckId', reference.delayedCheckId)
            if (reference !== null) return live ? range.gt('closeAt', now).lt('closeAt', reference.closeAt) : range.lt('closeAt', reference.closeAt)
            return live ? range.gt('closeAt', now) : range
          }).order('desc')
          const rows = await readTodayPreparationRows(ctx, range, POINTER_CANDIDATE_LIMIT + 1)
          if (!rows) return historyUnavailable()
          sources.push(rows)
        }
      }
    }

    const full = sources.filter(rows => rows.length === POINTER_CANDIDATE_LIMIT + 1)
    const boundary = full.map(rows => rows.at(-1)!).sort(pointerOrder)[0]
    // Do not advance past unseen rows in a full source.
    const candidates = sources.flat().filter(row => boundary === undefined || pointerOrder(row, boundary) <= 0).sort(pointerOrder)
    const pageLimit = Math.max(LEARN_TODAY_CHECK_LIMIT, active.length)
    let visited = 0
    let last: PointerPosition | null = reference
    for (const row of candidates) {
      if (checks.length === pageLimit || visited === POINTER_CANDIDATE_LIMIT
        || visited > 0 && remainingPrivacyReadBudget(ctx) < POINTER_READ_RESERVE || !await hasTodayReadRoom(ctx, 2)) break
      const pointer = emitted.has(row.delayedCheckId) || row.todayAdmission !== undefined || !row.submissionId && await usesTodayAdmission(ctx, row) ? null
        : await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
      if (pointer) checks.push(pointer)
      last = { closeAt: row.closeAt, delayedCheckId: row.delayedCheckId }
      visited++
      progress = { ...continuation, position: last, versions, versionAfter, versionsDone, mainDone: false }
    }
    const mainDone = batchDone || visited === candidates.length && full.length === 0
    const pending = [...continuation.pending]
    let savedCursor = continuation.savedCursor
    let savedDone = continuation.savedDone
    const bookmark = () => { progress = { ...continuation, position: last, mainDone, savedCursor, savedDone, pending, versions, versionAfter, versionsDone } }
    bookmark()
    const since = continuation.startedAt - LEARN_TODAY_CLOSED_CHECK_DAYS * 86_400_000
    const appendSaved = async () => {
      while (pending.length && checks.length < pageLimit && remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE) {
        const reference = pending[0]!
        if (emitted.has(reference)) { pending.shift(); continue }
        const row = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q =>
          q.eq('userId', userId).eq('delayedCheckId', reference)).unique()
        const response = row?.submissionId ? await ctx.db.get(row.submissionId) : null
        if (row && response?.userId === userId && response.acceptedAt >= since && !checks.some(check => check.reference === reference)) {
          const pointer = await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
          if (pointer) checks.push(pointer)
        }
        pending.shift()
      }
    }
    await appendSaved()
    if (!pending.length && !savedDone && remainingPrivacyReadBudget(ctx) >= POINTER_DISCOVERY_RESERVE) {
      const page = await ctx.db.query('learnResponses').withIndex('by_userId_and_flow_and_assessmentPins_kind_and_acceptedAt', q =>
        q.eq('userId', userId).eq('flow', 'canvas').eq('assessmentPins.kind', 'measurement').gte('acceptedAt', since)).order('desc')
        .paginate({ cursor: savedCursor, numItems: POINTER_SAVED_PAGE, maximumBytesRead: 512 * 1024 })
      const pageReferences: string[] = []
      for (const response of page.page) {
        if (!('assessmentOpportunityId' in response)) continue
        if (!await hasTodayReadRoom(ctx, 1)) return historyUnavailable()
        const row = await ctx.db.get(response.assessmentOpportunityId)
        if (!row || row.userId !== userId || row.submissionId !== response._id || row.contextPins.kind !== 'session' || !row.contextPins.canvas
          || !['measurement_cold', 'measurement_delayed', 'retained_transfer'].includes(row.purpose.kind)) continue
        if (!savedOnly && row.todayAdmission === undefined && POINTER_PHASES.some(phase => phase === row.phase)) continue
        if (!emitted.has(row.delayedCheckId) && !pageReferences.includes(row.delayedCheckId) && !checks.some(check => check.reference === row.delayedCheckId))
          pageReferences.push(row.delayedCheckId)
      }
      pending.push(...pageReferences)
      savedDone = page.isDone
      savedCursor = page.isDone ? null : page.continueCursor
      bookmark()
      await appendSaved()
    }
    const more = !mainDone || !versionsDone || !savedDone || pending.length > 0
    return { status: 'available' as const, reasonCode: null, checks, isDone: !more,
      continueCursor: more ? pointerCursor(progress) : null }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return historyUnavailable()
  }
}

async function surfaceCanvasPointers(ctx: QueryCtx, userId: string) {
  return LEARN_MEASUREMENT_CAPABILITIES.responses && await todayCanvasCohort(ctx, userId)
}

async function todayCanvasCohort(ctx: QueryCtx | MutationCtx, userId: string) {
  if (todayCanvasChecksEnabled()) return true
  const observed = observedLearnOwner(ctx, userId)
  const owner = observed === undefined ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique() : observed
  if (owner?.learnTodayCheckSurfaceVersion) return true
  for (const entryPoint of ['today', 'session_deep_link'] as const) {
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_flow_and_entryPoint_and_status', q =>
      q.eq('userId', userId).eq('flow', 'v2_canvas').eq('entryPoint', entryPoint).eq('status', 'admitted')).first()
    if (assignment?.status === 'admitted') return true
  }
  return false
}

export const getCheckPointers = query({
  args: { cursor: v.optional(v.string()), pointerVersion: v.optional(v.literal(LEARN_TODAY_CHECK_POINTER_VERSION)) }, returns: todayCheckPointersValidator,
  handler: async (ctx, args) => await withLearnReadBudget(ctx, async ctx => {
    const userId = await requireLearnV2QueryAccess(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses && observedLearnOwner(ctx, userId)?.learnTodayCheckSurfaceVersion) {
      const saved = await readTodayCheckPointers(measurementReadContext(ctx, userId), userId, args.cursor, args.pointerVersion, [], true)
      return !args.cursor && saved.isDone && !saved.checks.length ? pointersDisabled() : saved
    }
    if (!await surfaceCanvasPointers(ctx, userId)) return pointersDisabled()
    ctx = measurementReadContext(ctx, userId)
    const { admissionAfter, admissionThrough, ...continuation } = pointerCursorReference(args.cursor ?? null)
    if (continuation.startedAt < Date.now() - 3_600_000) return { ...pointerReadLimit, status: 'restart_required' as const, reasonCode: 'cursor_expired', checks: [] }
    if (args.cursor && admissionAfter === undefined) return await readTodayCheckPointers(ctx, userId, args.cursor, args.pointerVersion)
    if (!observedLearnOwner(ctx, userId)?.activeTodayAdmissions?.length)
      return await readTodayCheckPointers(ctx, userId, pointerCursor(continuation), args.pointerVersion)
    const inventory = await readTodayAdmissionInventory(ctx, userId, { afterRevision: admissionAfter, throughRevision: admissionThrough })
    const active = await readTodayCanvasAdmissions(ctx, userId, inventory.live, args.pointerVersion)
    if (inventory.limited)
      return pendingAdmissionPointers(active, { ...inventory, inventoryRevision: admissionThrough ?? inventory.inventoryRevision }, continuation)
    return await readTodayCheckPointers(ctx, userId, pointerCursor(continuation), args.pointerVersion, active)
  }, { ...pointerReadLimit, checks: [] }),
})

type LiveTodayAdmissions = Awaited<ReturnType<typeof readTodayAdmissionInventory>>['live']
async function readTodayCanvasAdmissions(ctx: QueryCtx, userId: string, admissions: LiveTodayAdmissions, pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION) {
  return await Promise.all(admissions.filter(({ entry, paused }) => entry.surface === 'canvas' && !paused).map(({ row }) =>
    projectVerifiedTodayCanvasCheckPointer(ctx, userId, row, pointerVersion)))
}

function pendingAdmissionPointers(checks: LearnTodayCheckPointer[], inventory: { lastRevision: number, inventoryRevision?: number }, continuation = pointerCursorReference(null)) {
  return { status: checks.length ? 'available' as const : 'unavailable' as const, reasonCode: checks.length ? null : 'pointer_page_budget',
    checks, isDone: false, continueCursor: pointerCursor({ ...rememberAdmissions(continuation, checks), admissionAfter: inventory.lastRevision,
      ...(inventory.inventoryRevision !== undefined ? { admissionThrough: inventory.inventoryRevision } : {}) }) }
}

const presentationStatus = v.object({ status: v.union(v.literal('disabled'), v.literal('unavailable'), v.literal('recorded')) })
const validPresentation = (revision: number, afterRevision: number) =>
  validAdmissionCursor(afterRevision) && Number.isSafeInteger(revision) && revision > afterRevision
const checkPresentation = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Today:recordPresentationWithinBudget'), args), {
  args: { assessmentOpportunityId: v.id('learnAssessmentOpportunities'), ledgerRevision: v.number(), admissionCursor: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await requireLearnV2MutationAccess(ctx)
    if (!todayAdmissionEnabled()) return { status: 'disabled' as const }
    const afterRevision = args.admissionCursor ?? 0
    if (!validPresentation(args.ledgerRevision, afterRevision)) return { status: 'unavailable' as const }
    ctx = measurementReadContext(ctx, userId)
    const { live, limited } = await readTodayAdmissionInventory(ctx, userId, { afterRevision, throughRevision: args.ledgerRevision })
    if (limited) throwLearnReadBudgetExceeded()
    if (!live.some(({ row, entry, paused }) => !paused && row._id === args.assessmentOpportunityId && entry.revision === args.ledgerRevision))
      return { status: 'unavailable' as const }
    return { status: await transitionTodayAdmission(ctx, userId, { kind: 'present', id: args.assessmentOpportunityId, revision: args.ledgerRevision, afterRevision })
      ? 'recorded' as const : 'unavailable' as const }
  },
}, { status: 'unavailable' as const }, async (ctx, args, result, error) => {
  if (!validPresentation(args.ledgerRevision, args.admissionCursor ?? 0)
    || !todayDeliveryAccessDenied(error) && result?.status !== 'disabled' && result?.status !== 'unavailable') return false
  return await queueTodayDeliveryInterruption(ctx, { opportunityId: args.assessmentOpportunityId, presentationRevision: args.ledgerRevision }, error)
})
export const recordPresentationWithinBudget = internalMutation({ ...checkPresentation.internal, returns: presentationStatus })
export const recordCheckPresentation = mutation({ ...checkPresentation.public, returns: presentationStatus })

// The projection intentionally verifies current pins again. A stale shell is not a
// to-do item: it remains invisible until the plan/generation path repairs it.
async function projectToday(ctx: QueryCtx, userId: string, admissions: LiveTodayAdmissions = [], hasMeasurementHistory = true) {
    const sessions: Doc<'studySessions'>[] = []
    const dedicated: Doc<'studySessions'>[] = []
    let dedicatedOverflow = false
    const gated = todayAdmissionEnabled()
    const readLimit = todayReadLimit
    const capacity = gated ? { status: 'blocked' as const, reason: 'today_plan_capacity' as const, planRoute: CURRENT_V2_FALLBACK_ROUTE.href } : readLimit
    const legacy = legacyLearnSessionReads(ctx)
    const native = admissions.find(({ entry }) => entry.surface === 'today')
    if (native) {
      const session = await getLearnSession(ctx, native.entry.studySessionId, legacy)
      if (!session) return readLimit
      sessions.push(session)
    } else {
      const plans = await readTodayPlanSessions(ctx, userId, gated, legacy, hasMeasurementHistory)
      if (plans.status === 'incomplete') return readLimit
      if (plans.status === 'capacity') return capacity
      sessions.push(...plans.sessions)
    }
    for (const status of native ? [] : ACTIVE_LEARN_SESSION_STATUSES) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && hasMeasurementHistory && !dedicatedOverflow) {
        const limit = MAX_LEARN_DEDICATED_CHECKS - dedicated.length + 1
        const checks = await readLearnFixedStatusSessions(ctx, userId, status, limit, legacy)
        if (!checks) return readLimit
        if (checks.length + dedicated.length > MAX_LEARN_DEDICATED_CHECKS) dedicatedOverflow = true
        else dedicated.push(...checks)
      }
    }
    if (!dedicatedOverflow) sessions.push(...dedicated.filter(isDedicatedLearnCheck))
    const now = Date.now()
    const candidates: Candidate[] = []
    for (const session of sessions) {
      if (gated && !await hasTodayReadRoom(ctx, 9)) return readLimit
      if (!LEARN_MEASUREMENT_CAPABILITIES.responses && isStoredDedicatedLearnCheck(session)
        && (session.hasCompactState || session.assessmentPurpose === 'measurement_cold' || session.status === 'in_progress')
        && await resolveStoredMeasurementWork(ctx, { userId, session })) continue
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && session.assessmentOpportunityId) {
        const check = await ctx.db.get(session.assessmentOpportunityId)
        if (check && check.userId !== userId) continue
        if (isTestOnlyMeasurementSession(session)) {
          if (!check) continue
          if (check.contextPins.kind === 'session' && check.contextPins.canvas && todayCanvasChecksEnabled()) continue
          const assignment = check.assignmentId ? await ctx.db.get(check.assignmentId) : null
          if (check.assignmentId && assignment?.userId !== userId) continue
          if (check.contextPins.kind === 'session' && check.contextPins.canvas && isFrozenTodayCanvasAssignment(assignment)) continue
          const work = await resolveStoredMeasurementWork(ctx, { userId, assessment: check, session, assignment })
          if (!work?.fixed) continue
          if (await usesTodayAdmission(ctx, check, assignment) && check._id !== native?.row._id) continue
        }
        if (session.assessmentPurpose === 'measurement_delayed' && (!check || check.contextPins.kind === 'session' && check.contextPins.canvas
          || check.submissionId || now >= check.closeAt)) continue
      }
      const plan = await ctx.db.get(session.studyPlanRevisionId); const root = plan && await ctx.db.get(plan.studyPlanId)
      const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId); const objective = await ctx.db.get(session.primaryObjectiveId)
      const voidRow = plan && await ctx.db.get(plan.learningVoidId); const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
      const currentPlan = plan && root && await readLearnSessionPlanAuthority(ctx, userId, session, plan, root)
      if (!plan || !root || !blueprint || !objective || !voidRow || !folder || plan.userId !== userId || root.userId !== userId || blueprint.userId !== userId || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId || !currentPlan || blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision || objective.blueprintRevisionId !== blueprint._id) continue
      try { await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id) }
      catch (error) {
        if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnBlueprintAuthorityError)) throw error
        continue
      }
      const record = (await getScopedMasteryRecord(ctx, userId, blueprint._id, objective._id)).record
      candidates.push({ session, plan, planRecordRevision: currentPlan.recordRevision, blueprint, objective, record })
    }
    const nextScheduledAt = candidates.filter(row => row.session.status !== 'in_progress' && row.session.scheduledStartAt > now).map(row => row.session.scheduledStartAt).sort((a, b) => a - b)[0] ?? null
    const selectable = candidates.filter(row => {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && row.session.assessmentPurpose === 'measurement_delayed' && row.session.scheduledStartAt > now) return false
      if (row.session.status === 'in_progress') return true
      if (row.session.scheduledEndAt !== undefined && row.session.scheduledEndAt < now) return false
      if (row.session.scheduledStartAt <= now) return true
      const timezone = row.session.timezone ?? row.plan.timezone ?? 'UTC'
      return localDateAt(row.session.scheduledStartAt, timezone) === localDateAt(now, timezone)
    })
    if (!selectable.length) return { status: 'empty' as const, nextScheduledAt }
    selectable.sort((a, b) => rank(a.session, a.record, now) - rank(b.session, b.record, now) || a.session.scheduledStartAt - b.session.scheduledStartAt || String(a.session._id).localeCompare(String(b.session._id)))
    const candidate = selectable[0]!
    if (candidate.session.status === 'blocked' || candidate.session.status === 'generation_failed') return {
      status: 'blocked' as const,
      reason: candidate.session.auditReasonCode ?? 'session_generation_unavailable',
      sessionId: candidate.session._id,
      sessionRevision: candidate.session.revision,
      canRetryGeneration: !(LEARN_MEASUREMENT_CAPABILITIES.responses && isTestOnlyMeasurementSession(candidate.session)),
      nextScheduledAt,
    }
    if (candidate.session.status === 'planned') return { status: 'pending' as const, sessionId: candidate.session._id, scheduledStartAt: candidate.session.scheduledStartAt, nextScheduledAt }
    const content = candidate.session.status === 'in_progress'
      ? await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', candidate.session._id).eq('revision', candidate.session.startedSessionContentRevision!)).unique()
      : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', candidate.session._id)).order('desc').first()
    if (!content || content.status !== 'published'
      || (candidate.session.status === 'in_progress' && (candidate.session.startedSessionContentId !== content._id || candidate.session.startedSessionContentRevision !== content.revision))
      || content.studyPlanRevisionId !== candidate.plan._id || content.blueprintRevisionId !== candidate.blueprint._id || content.objectiveId !== candidate.objective._id) return { status: 'blocked' as const, reason: 'started_content_unavailable', nextScheduledAt }
    const assessment = (await resolveTodayLesson(ctx, userId, candidate.session)).assessment
    if (assessment.kind === 'blocked') return { status: 'blocked' as const, reason: assessment.reasonCode,
      sessionId: candidate.session._id, sessionRevision: candidate.session.revision, canRetryGeneration: false, nextScheduledAt }
    if (assessment.kind === 'check') return { status: 'ready' as const, sessionId: candidate.session._id, sessionRevision: candidate.session.revision,
      scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null,
      timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning',
      objective: { id: candidate.objective._id, title: candidate.objective.title, capability: candidate.objective.capability ?? null, estimatedMinutes: candidate.objective.estimatedMinutes ?? null },
      mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null },
      content: { id: content._id, revision: content.revision, assessmentRubricVersion: null },
      plan: { revisionId: candidate.plan._id, recordRevision: candidate.planRecordRevision!, blueprintRevisionId: candidate.blueprint._id, blueprintRecordRevision: candidate.blueprint.recordRevision },
      assessment: todayAssessmentSummary(assessment), nextScheduledAt }
    const claims = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', content._id)).take(MAX_CLAIMS + 1)
    if (!claims.length || claims.length > MAX_CLAIMS) return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
    for (const claim of claims) {
      const supports = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId).eq('sessionContentClaimId', claim._id)).take(9)
      if (!supports.length || supports.length > 8) return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
      for (const support of supports) {
        const excerpt = await ctx.db.get(support.sourceExcerptId)
        const sourceId = support.sourceSnapshotId ?? excerpt?.sourceSnapshotId
        const source = sourceId && await ctx.db.get(sourceId)
        if (!excerpt || excerpt.userId !== userId || excerpt.evidencePurgedAt !== undefined
          || !source || source.userId !== userId || source.evidencePurgedAt !== undefined || source.status !== 'user_accepted' || source.effectiveStatus !== 'user_accepted' || source.conflictStatus !== 'clear'
          || support.entailment !== 'entailed' || support.conflictStatus !== 'clear' || support.evidenceStatus !== 'evidence_available' || !support.verifierVersion?.trim() || (support.confidence ?? 0) < 0.8) return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
        const storedEvidence = source.rightsStatus === 'permitted' && excerpt.rightsStatus === 'permitted' && !!excerpt.excerpt?.trim()
        const identity = storedEvidence ? null : await ctx.db.get(source.sourceIdentityId)
        const folderLocator = identity?.userId === userId && identity.origin === 'folder_document' && !!identity.folderDocumentId
          && typeof source.contentHash === 'string' && typeof source.sourceRevision === 'string'
        if (!storedEvidence && !folderLocator) return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
      }
    }
    if (!Number.isSafeInteger(candidate.planRecordRevision)) return { status: 'blocked' as const, reason: 'plan_revision_unavailable', nextScheduledAt }
    return { status: 'ready' as const, sessionId: candidate.session._id, sessionRevision: candidate.session.revision, scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null, timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning', objective: { id: candidate.objective._id, title: candidate.objective.title, capability: candidate.objective.capability ?? null, estimatedMinutes: candidate.objective.estimatedMinutes ?? null }, mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null }, content: { id: content._id, revision: content.revision, assessmentRubricVersion: (() => { try { return JSON.parse(content.assessmentRubricSnapshot ?? '{}').version ?? null } catch (error) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
      return null
    } })() }, plan: { revisionId: candidate.plan._id, recordRevision: candidate.planRecordRevision!, blueprintRevisionId: candidate.blueprint._id, blueprintRecordRevision: candidate.blueprint.recordRevision }, ...(assessment.kind === 'ordinary' ? {} : { assessment: todayAssessmentSummary(assessment) }), nextScheduledAt }
}

async function readTodayPlanSessions(ctx: QueryCtx, userId: string, gated: boolean, legacy = legacyLearnSessionReads(ctx), hasMeasurementHistory = true) {
  const sessions: Doc<'studySessions'>[] = []
  for (const status of ACTIVE_LEARN_SESSION_STATUSES) {
    const remaining = MAX_SESSIONS - sessions.length
    const rows = await readLearnOrdinaryStatusSessions(ctx, userId, status, remaining, gated)
    if (!rows) return { status: 'incomplete' as const }
    if (rows.length > remaining) return { status: 'capacity' as const }
    sessions.push(...rows)
  }
  if (gated && hasMeasurementHistory) {
    const remaining = MAX_SESSIONS - sessions.length
    const carries = await readLearnTodayCarriedSessions(ctx, userId, remaining, legacy)
    if (!carries) return { status: 'incomplete' as const }
    if (carries.length > remaining) return { status: 'capacity' as const }
    sessions.push(...carries)
  }
  return { status: 'complete' as const, sessions }
}

function projectAdmission({ row, entry }: LiveTodayAdmissions[number], primary: boolean) {
  if (row.contextPins.kind !== 'session') throw new Error('Learn Today admission is missing its session binding')
  const threadId = row.contextPins.canvas?.threadId
  const destination = entry.surface === 'canvas' && threadId
    ? { kind: 'canvas' as const, threadId, route: learnTodayCheckRoute(threadId, row.delayedCheckId) }
    : { kind: 'today' as const, studySessionId: entry.studySessionId,
      sessionRevision: row.contextPins.sessionRevision, contentRevision: row.contextPins.contentRevision }
  return { reference: row.delayedCheckId, assessmentOpportunityId: row._id, ledgerRevision: entry.revision,
    primary, state: 'ready' as const, destination }
}

type ProjectedToday = Awaited<ReturnType<typeof projectToday>>
type ReadyTodayWithPlanCapacity = Omit<Extract<ProjectedToday, { status: 'ready' }>, 'reason'> & {
  reason: 'today_plan_capacity'
  planRoute: string
}
type TodayProjection = (ProjectedToday | ReadyTodayWithPlanCapacity) & {
  admittedChecks?: ReturnType<typeof projectAdmission>[]
  admittedChecksContinuation?: number
  planRoute?: string
  planIncomplete?: true
}
type TodayResult = TodayProjection | (TodayProjection & { checkPointers: Awaited<ReturnType<typeof readTodayCheckPointers>> })

export const getToday = query({
  args: { pointerVersion: v.optional(v.literal(LEARN_TODAY_CHECK_POINTER_VERSION)), admissionCursor: v.optional(v.number()) },
  handler: async (ctx, args): Promise<TodayResult> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const userId = await requireLearnV2QueryAccess(ctx)
      const today = await projectToday(ctx, userId)
      if (!observedLearnOwner(ctx, userId)?.learnTodayCheckSurfaceVersion) return today
      const checkPointers = await withLearnReadBudget(measurementReadContext(ctx, userId), async ctx =>
        await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, [], true), { ...pointerReadLimit, checks: [] })
      return checkPointers.isDone && !checkPointers.checks.length ? today : { ...today, checkPointers }
    }
    return await withLearnReadBudget(ctx, async ctx => {
      const userId = await requireLearnV2QueryAccess(ctx)
      ctx = measurementReadContext(ctx, userId)
      const afterRevision = args.admissionCursor ?? 0
      if (!validAdmissionCursor(afterRevision)) throw new Error('Invalid Today admission continuation')
      const owner = observedLearnOwner(ctx, userId)
      const inventory = owner?.activeTodayAdmissions?.length ? await readTodayAdmissionInventory(ctx, userId, { afterRevision })
        : { live: [], limited: false, lastRevision: afterRevision, inventoryRevision: undefined }
      const { live, limited, lastRevision } = inventory
      const canvas = await readTodayCanvasAdmissions(ctx, userId, live, args.pointerVersion)
      const admittedChecks = live.filter(({ paused }) => !paused).map((admission, index) => projectAdmission(admission, afterRevision === 0 && index === 0))
      const hasMeasurementHistory = owner?.hasTodayAdmissions || await hasStoredMeasurementHistory(ctx, userId)
      const today = limited ? todayReadLimit : await projectToday(ctx, userId, live, hasMeasurementHistory).catch(error => {
        if (!isLearnReadIncomplete(error)) throw error
        return todayReadLimit
      })
      const plan = !limited && live.some(({ entry }) => entry.surface === 'today') ? await readTodayPlanSessions(ctx, userId, true).catch(error => {
        if (!isLearnReadIncomplete(error)) throw error
        return { status: 'incomplete' as const }
      }) : null
      const projection: TodayProjection = plan?.status === 'capacity'
        ? { ...(today.status === 'ready' ? today : { status: 'blocked' as const }), reason: 'today_plan_capacity', planRoute: CURRENT_V2_FALLBACK_ROUTE.href }
        : plan?.status === 'incomplete' ? { ...today, planIncomplete: true } : today
      const rows = { ...(admittedChecks.length ? { admittedChecks } : {}), ...(limited ? { admittedChecksContinuation: lastRevision } : {}) }
      const showCanvas = canvas.length > 0 || await surfaceCanvasPointers(ctx, userId).catch(error => {
        if (!isLearnReadIncomplete(error)) throw error
        return limited
      })
      if (!showCanvas) return { ...projection, ...rows }
      if (limited) return { ...projection, ...rows, checkPointers: pendingAdmissionPointers(canvas, inventory) }
      const checkPointers = remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE + POINTER_VERSION_PAGE * POINTER_PHASES.length * POINTER_PURPOSES.length + POINTER_DISCOVERY_RESERVE + 6
        ? await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, canvas)
        : canvas.length ? { status: 'available' as const, reasonCode: null, checks: canvas, isDone: false,
          continueCursor: pointerCursor(rememberAdmissions(pointerCursorReference(null), canvas)) }
          : { ...pointerReadLimit, checks: [] }
      return { ...projection, ...rows, checkPointers }
    }, todayReadLimit)
  },
})
