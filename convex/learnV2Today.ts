import { hasRevokedPilotEvidence } from './lib/learnV2SeparationEvidence'
import { createArtifactLineageReadContext, pilotLessonEvidenceStatus, pilotCheckSeparationStatus } from './lib/learnV2ArtifactLineage'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './lib/learnV2SeparationPolicy'
import { hasStoredPilotScope, PILOT_SPACE_TITLE, potentiallyDeliverablePilot, retiringPilotMarkerForObservedScope } from './lib/learnV2PilotBoundary'
import { LearnBlueprintAuthorityError } from '../shared/learn-v2-errors'
import type { Doc, Id } from './_generated/dataModel'
import type { IndexRange, IndexRangeBuilder } from 'convex/server'
import { getDocumentSize, v } from 'convex/values'
import { query } from './lib/pilotSpaceFunctions'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { requireLearnV2QueryAccess } from './lib/learnV2Access'
import { localDateAt } from '../shared/learn-v2-mastery'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { getScopedMasteryRecord, masteryScopeKey } from './lib/learnV2MasteryScope'
import { isTestOnlyMeasurementSession } from './lib/learnV2MeasurementItems'
import { enrollLearnMeasurementForOwner, learnMeasurementInstructionBlock, type AdmittedAssignment } from './lib/learnV2Measurement'
import { readLessonDisclosureChecks } from './lib/learnV2LessonDisclosure'
import { isLearnAssessmentTestOnly } from '../shared/learn-v2-delayed-check'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { closeUnplayableLearnCheck } from './lib/learnV2MeasurementDueWork'
import { learnCheckUsesCanvasSurface, learnDelayedCheckBindingBlock } from './lib/learnV2DelayedDelivery'
import { readPilotCheckDisposition } from './lib/learnV2PilotStimulusExposure'
import { readLearnCheckActionability } from './lib/learnV2CheckActionability'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { readLearnAssessmentStateForOwner } from './lib/learnV2AssessmentDelivery'
import type { LearnV2AssessmentState } from './lib/learnV2PublicContract'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { hasLearnSessionReflowAuthority, isDedicatedLearnCheck, LEARN_DELAYED_DELIVERY_VERSION, readLearnOrdinaryStatusSessions, MAX_LEARN_DEDICATED_CHECKS } from './lib/learnV2FixedChecks'
import { hasAdaptiveExperienceAccess } from './lib/adaptiveLearnAccess'
import { prepareCanvasSessionForOwner, readCanvasCheckPointerForOwner } from './learnAdaptiveCanvas'
import { LEARN_TODAY_CHECK_LIMIT, LEARN_TODAY_CLOSED_CHECK_DAYS, LEARN_TODAY_CHECK_POINTER_VERSION, isFrozenTodayCanvasAssignment, todayCanvasChecksEnabled, type LearnTodayCheckPointer } from '../shared/learn-v2-today-check'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { remainingPrivacyReadBudget } from './lib/learnV2PrivacyReadContext'
import { todayCheckPointersValidator } from './lib/learnV2PublicContract'
import { ADAPTIVE_ACTIVITY_PLAN_VERSION } from '../shared/learn-adaptive-activity-plan'
import { LEARN_CHECK_SURFACE_VERSION } from '../shared/learn-v2-measurement'
import { isInvalidPaginationCursor, openOwnerCursor, sealOwnerCursor } from './lib/ownerCursor'
import { messageSigningSecret } from './lib/learnV2MessageProvenance'

const MAX_SESSIONS = 128
const MAX_CLAIMS = 32
const POINTER_READ_RESERVE = 896
const POINTER_CANDIDATE_LIMIT = 8
const POINTER_PHASES = ['ready', 'test_open', 'submitted_sealed', 'scoring_pending', 'retryable_failure', 'reconciliation_required', 'scored_pass', 'scored_fail'] as const
const POINTER_PURPOSES = ['measurement_cold', 'measurement_delayed', 'retained_transfer'] as const
const POINTER_CURSOR_SCOPE = 'today-checks-v3'
const PILOT_POINTER_CURSOR_SCOPE = 'today-pilot-checks-v3'
const LEGACY_POINTER_CURSOR_PREFIX = 'today-checks-v2:'
const POINTER_DISCOVERY_RESERVE = 48
const POINTER_SAVED_PAGE = 32
const POINTER_VERSION_PAGE = 4
const POINTER_LEGACY_ROWS = 128
const POINTER_LEGACY_BYTES = 1024 * 1024
const TODAY_CANVAS_CHECK_SURFACE = { version: LEARN_CHECK_SURFACE_VERSION, surface: 'canvas' as const, measurementFlow: 'v2_today' as const }
// Temporary system states retry on a later start; every other preparation outcome is an honest non-admission.
const TRANSIENT_TODAY_CHECK_REASONS: ReadonlySet<string> = new Set(['disabled', 'protocol_not_frozen', 'session_unavailable',
  'outside_window', 'evidence_unavailable', 'scorer_unavailable'])
const ACTIVE_SESSION_STATUSES: Array<Doc<'studySessions'>['status']> = ['in_progress', 'ready', 'blocked', 'generation_failed', 'planned']

function rank(session: { assessmentPurpose?: string, placementKind?: string, schedulingPriority?: string, scheduledStartAt: number }, record: { state: string, nextReviewAt?: number } | null, now = Date.now()) {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && session.assessmentPurpose === 'measurement_delayed' && session.scheduledStartAt <= now) return -1
  if (session.placementKind === 'retained_review' && session.scheduledStartAt <= now) return 0
  if (session.schedulingPriority === 'overdue_retained_review') return 0
  if (record?.state === 'needs_review' || record?.nextReviewAt !== undefined && record.nextReviewAt <= now || session.schedulingPriority === 'prerequisite_remediation') return 1
  if (session.schedulingPriority === 'due_review' || session.placementKind === 'review') return 2
  return 3
}

type PilotDelivery = { content: Doc<'sessionContent'>, assessment: Exclude<TodayAssessment, { kind: 'blocked' }> }
type Candidate = { session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, blueprint: Doc<'learnBlueprintRevisions'>, objective: Doc<'learnObjectives'>, record: Doc<'masteryRecords'> | null, pilot: PilotDelivery | null }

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

async function assessmentState(ctx: QueryCtx | MutationCtx, userId: string, opportunity: Doc<'learnAssessmentOpportunities'>, verifiedOwner?: true): Promise<TodayAssessment> {
  const assignment = opportunity.assignmentId ? await ctx.db.get(opportunity.assignmentId) : null
  const canvas = assignment?.status === 'admitted' ? learnCheckUsesCanvasSurface(assignment)
    : opportunity.contextPins.kind === 'session' && !!opportunity.contextPins.canvas
  if (canvas && (hasStoredPilotScope(opportunity) || todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))) {
    if (opportunity.contextPins.kind !== 'session' || !opportunity.contextPins.canvas) return { kind: 'blocked', reasonCode: 'flow_mismatch', opportunity, state: null }
    const pointer = await readCanvasCheckPointerForOwner(ctx, userId, opportunity)
    return pointer ? { kind: 'check', flow: 'canvas', opportunity, state: null, pointer }
      : { kind: 'blocked', reasonCode: 'canvas_not_admitted', opportunity, state: null }
  }
  const state = await readLearnAssessmentStateForOwner(ctx, userId, opportunity._id, 'today', verifiedOwner)
  if (state.status !== 'available') return { kind: 'blocked', reasonCode: state.status === 'disabled' ? 'disabled' : state.reasonCodes[0] ?? 'assessment_unavailable', opportunity, state }
  return { kind: 'check', flow: 'today', opportunity, state }
}

function coldOpen(opportunity: Doc<'learnAssessmentOpportunities'>, now: number) {
  return opportunity.submissionId === undefined && opportunity.pilotLearnerCancelledAt === undefined && ['ready', 'test_open'].includes(opportunity.phase)
    && opportunity.operationalEligibility === 'eligible' && now < opportunity.closeAt
}

function dueTodayChecks(checks: Doc<'learnAssessmentOpportunities'>[], now: number) {
  return checks.filter(row => ['measurement_cold', 'measurement_delayed', 'retained_transfer'].includes(row.purpose.kind)
    && row.submissionId === undefined && row.pilotLearnerCancelledAt === undefined
    && ['preparing', 'ready', 'test_open'].includes(row.phase) && row.openAt <= now && now < row.closeAt)
}

type UnplayableCheck = { row: Doc<'learnAssessmentOpportunities'>, assignment: AdmittedAssignment, reasonCode: string, separation: 'available' | 'unavailable' }
export type TodayLesson = { assessment: TodayAssessment, own: TodayAssessment, unplayable: UnplayableCheck[] }

function canvasTodayAssignment(assignment: AdmittedAssignment) {
  return learnCheckUsesCanvasSurface(assignment)
    && (hasStoredPilotScope(assignment) || todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))
}

async function unplayableReason(ctx: QueryCtx | MutationCtx, assignment: AdmittedAssignment, row: Doc<'learnAssessmentOpportunities'>) {
  const legacyCold = row.purpose.kind === 'measurement_cold' && !assignment.checkSurface
  return (legacyCold ? (await readPilotCheckDisposition(ctx, row))?.reasonCode : await learnDelayedCheckBindingBlock(ctx, assignment, row))
    ?? row.reasonCode ?? 'assessment_unavailable'
}

type LessonGate =
  | { kind: 'lock', row: Doc<'learnAssessmentOpportunities'>, pointer: LearnTodayCheckPointer }
  | { kind: 'blocked', reasonCode: string }
  | { kind: 'open', unplayable: UnplayableCheck[] }

async function firstPlayable(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, rows: Doc<'learnAssessmentOpportunities'>[]): Promise<LessonGate | null> {
  const ordered = [...rows].sort((left, right) => Number(right.objectiveId === session.primaryObjectiveId) - Number(left.objectiveId === session.primaryObjectiveId)
    || left.closeAt - right.closeAt || (left.delayedCheckId < right.delayedCheckId ? -1 : left.delayedCheckId > right.delayedCheckId ? 1 : 0))
  for (const row of ordered) {
    const pointer = row.submissionId ? null : await readCanvasCheckPointerForOwner(ctx, userId, row)
    if (pointer?.state === 'ready') return { kind: 'lock', row, pointer }
  }
  return null
}

// Classifies the exact open checks the C4 disclosure guard considers for this lesson's teaching read.
async function gateTodayLesson(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>): Promise<LessonGate | null> {
  const disclosure = await readLessonDisclosureChecks(ctx, userId, session)
  if (disclosure.status === 'unscoped') return null
  if (disclosure.status === 'unknown') return await firstPlayable(ctx, userId, session, disclosure.open) ?? { kind: 'blocked', reasonCode: disclosure.reasonCode }
  const locked = await firstPlayable(ctx, userId, session, disclosure.checks.filter(check => check.resolved).map(check => check.row))
  if (locked) return locked
  const unplayable: UnplayableCheck[] = []
  for (const { row, resolved } of disclosure.checks) {
    if (hasStoredPilotScope(row)) return { kind: 'blocked', reasonCode: 'open_check_unavailable' }
    if (row.pilotLearnerCancelledAt !== undefined) continue
    const assignment = row.assignmentId && !row.submissionId && isLearnAssessmentTestOnly(row.purpose) ? await ctx.db.get(row.assignmentId) : null
    if (assignment?.status === 'admitted' && assignment.userId === userId && canvasTodayAssignment(assignment)) {
      const separation = await pilotCheckSeparationStatus(ctx, userId, row)
      if (separation === 'incomplete') return { kind: 'blocked', reasonCode: SEPARATION_VERIFICATION_INCOMPLETE }
      const reasonCode = await unplayableReason(ctx, assignment, row)
      if (reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return { kind: 'blocked', reasonCode }
      unplayable.push({ row, assignment, reasonCode, separation })
    } else if (!resolved || row.submissionId || row.phase !== 'test_open' || isLearnAssessmentTestOnly(row.purpose))
      return { kind: 'blocked', reasonCode: 'open_check_unavailable' }
  }
  return { kind: 'open', unplayable }
}

function gatedLesson(own: TodayAssessment, gate: LessonGate | null): TodayLesson {
  if (!gate) return { assessment: own, own, unplayable: [] }
  if (gate.kind === 'blocked') return { assessment: { kind: 'blocked', reasonCode: gate.reasonCode, opportunity: null, state: null }, own, unplayable: [] }
  if (gate.kind === 'lock') return { assessment: { kind: 'check', flow: 'canvas', opportunity: gate.row, state: null, pointer: gate.pointer }, own, unplayable: [] }
  return { assessment: own, own, unplayable: gate.unplayable }
}

async function lessonGate(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, assessment: TodayAssessment) {
  return !LEARN_MEASUREMENT_CAPABILITIES.responses || isTestOnlyMeasurementSession(session)
    || assessment.kind === 'check' || assessment.kind === 'blocked' || await todayCanvasScope(ctx, userId) !== 'all' ? null
    : await gateTodayLesson(ctx, userId, session)
}

export async function resolveTodayLesson(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, verifiedOwner?: true): Promise<TodayLesson> {
  const assessment = await resolveTodayAssessment(ctx, userId, session, verifiedOwner)
  return gatedLesson(assessment, await lessonGate(ctx, userId, session, assessment))
}

export async function prepareTodayLesson(ctx: MutationCtx, userId: string, session: Doc<'studySessions'>, entryPoint: 'today' | 'session_deep_link') {
  const assessment = await prepareTodayAssessment(ctx, userId, session, entryPoint)
  const lesson = gatedLesson(assessment, await lessonGate(ctx, userId, session, assessment))
  await closeUnplayableTodayChecks(ctx, lesson)
  return lesson.assessment
}

export async function closeUnplayableTodayChecks(ctx: MutationCtx, lesson: TodayLesson) {
  for (const { row, assignment, reasonCode, separation } of lesson.unplayable) {
    const current = await ctx.db.get(row._id)
    if (current) await closeUnplayableLearnCheck(ctx, assignment, current, reasonCode, current.revision === row.revision ? separation : undefined)
  }
}

async function teachToday(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>,
  opportunity: Doc<'learnAssessmentOpportunities'>, assignment: AdmittedAssignment): Promise<TodayAssessment> {
  const teach = { kind: 'teach' as const, opportunity, assignment }
  if (!hasStoredPilotScope(assignment) && !hasStoredPilotScope(opportunity)
    && !todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return teach
  return await learnMeasurementInstructionBlock(ctx, userId, assignment, session) ? { kind: 'ordinary' } : teach
}

export async function resolveTodayAssessment(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, verifiedOwner?: true): Promise<TodayAssessment> {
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
    if (await pilotCheckSeparationStatus(ctx, userId, opportunity) === 'incomplete') return blocked(SEPARATION_VERIFICATION_INCOMPLETE)
    return await assessmentState(ctx, userId, opportunity, verifiedOwner)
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
  let opportunity: Doc<'learnAssessmentOpportunities'> | null
  if (canvasTodayAssignment(assignment)) {
    const checks = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', assignment._id)).take(8)
    const unavailable = (reasonCode: string): TodayAssessment => todayCanvasChecksEnabled() && assignment.flow === 'v2_today'
      ? { kind: 'ordinary' } : blocked(reasonCode)
    if (checks.length === 8) return blocked('assessment_inventory_limit')
    for (const row of dueTodayChecks(checks, Date.now())) {
      const actionability = await readLearnCheckActionability(ctx, row)
      if (actionability === 'incomplete') return blocked(SEPARATION_VERIFICATION_INCOMPLETE)
      if (actionability === 'inactive') continue
      const state = await assessmentState(ctx, userId, row, verifiedOwner)
      if (state.kind === 'check' || state.kind === 'blocked' && state.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE
        || !hasStoredPilotScope(row) && assignment.flow !== 'v2_today') return state
    }
    const cold = checks.filter(row => row.purpose.kind === 'measurement_cold' && row.horizonDays === undefined)
    if (cold.length !== 1 || checks.some(row => row.objectiveId !== session.primaryObjectiveId)) return unavailable('pins_mismatch')
    return await teachToday(ctx, userId, session, cold[0]!, assignment as AdmittedAssignment)
  } else opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!opportunity || opportunity.purpose.kind !== 'measurement_cold' || opportunity.objectiveId !== session.primaryObjectiveId) return blocked('assessment_unavailable')
  const actionability = await readLearnCheckActionability(ctx, opportunity)
  if (actionability === 'incomplete') return blocked(SEPARATION_VERIFICATION_INCOMPLETE)
  if (actionability === 'inactive' || !coldOpen(opportunity, Date.now())) return await teachToday(ctx, userId, session, opportunity, assignment as AdmittedAssignment)
  if (assignment.flow !== 'v2_today' && !todayCanvasChecksEnabled() && !isFrozenTodayCanvasAssignment(assignment)) return blocked('flow_mismatch')
  const state = await assessmentState(ctx, userId, opportunity, verifiedOwner)
  return hasStoredPilotScope(opportunity) && state.kind === 'blocked' && state.reasonCode !== SEPARATION_VERIFICATION_INCOMPLETE
    ? await teachToday(ctx, userId, session, opportunity, assignment as AdmittedAssignment) : state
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
    if (prepared.kind === 'prepared') return await resolveTodayAssessment(ctx, userId, (await ctx.db.get(session._id))!)
    if (prepared.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE)
      return { kind: 'blocked' as const, reasonCode: SEPARATION_VERIFICATION_INCOMPLETE, opportunity: null, state: null }
    const current = await resolveTodayAssessment(ctx, userId, session)
    if (current.kind !== 'unprepared') return current
    if (TRANSIENT_TODAY_CHECK_REASONS.has(prepared.reasonCode)) return { kind: 'ordinary' as const }
    await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, entryPoint, ...checkSurface, ...familyId,
      exclusionReason: prepared.reasonCode })
  } else {
    const enrolled = await enrollLearnMeasurementForOwner(ctx, userId, { studySessionId: session._id, entryPoint, ...checkSurface, ...familyId })
    if (enrolled.reasonCodes.includes(SEPARATION_VERIFICATION_INCOMPLETE))
      return { kind: 'blocked' as const, reasonCode: SEPARATION_VERIFICATION_INCOMPLETE, opportunity: null, state: null }
  }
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
  pending: string[], startedAt: number, versions: string[] | null, versionAfter: string | null, versionsDone: boolean, savedOutsidePilot?: true,
  legacyScan?: { markerId: Id<'learnPilotFolderTombstones'>, cursor: string | null, isDone: boolean, pending: string[], shown: string[] },
}
function pointerReferences(value: unknown, limit: number) {
  return Array.isArray(value) && value.length <= limit && value.every(reference =>
    typeof reference === 'string' && reference.length > 0 && reference.length <= 256)
}

async function pointerCursorReference(userId: string, cursor: string | null, scope: string): Promise<PointerContinuation | null> {
  if (cursor === null) return { position: null, mainDone: false, savedCursor: null, savedDone: false, pending: [], startedAt: Date.now(), versions: null, versionAfter: null, versionsDone: false }
  const legacy = cursor.startsWith(LEGACY_POINTER_CURSOR_PREFIX)
  if (legacy && scope !== POINTER_CURSOR_SCOPE) return null
  let value: PointerContinuation
  try {
    const payload = legacy && cursor.length <= 65_536 ? decodeURIComponent(cursor.slice(LEGACY_POINTER_CURSOR_PREFIX.length))
      : await openOwnerCursor(scope, userId, cursor)
    if (payload === null) return null
    value = JSON.parse(payload)
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof URIError) return null
    throw error
  }
  const scan = value?.legacyScan
  if (!value || typeof value !== 'object' || typeof value.mainDone !== 'boolean' || typeof value.savedDone !== 'boolean' || typeof value.versionsDone !== 'boolean'
    || value.versionAfter !== null && (typeof value.versionAfter !== 'string' || value.versionAfter.length > 4096)
    || value.versions !== null && (!Array.isArray(value.versions) || value.versions.length > POINTER_VERSION_PAGE || new Set(value.versions).size !== value.versions.length
      || value.versions.some(version => typeof version !== 'string' || version.length > 4096))
    || value.savedCursor !== null && (typeof value.savedCursor !== 'string' || value.savedCursor.length > 8192)
    || value.savedOutsidePilot !== undefined && (value.savedOutsidePilot !== true || !value.savedCursor)
    || !pointerReferences(value.pending, POINTER_SAVED_PAGE)
    || scan !== undefined && (!scan || typeof scan.markerId !== 'string' || typeof scan.isDone !== 'boolean'
      || scan.cursor !== null && (typeof scan.cursor !== 'string' || scan.cursor.length > 8192)
      || !pointerReferences(scan.pending, POINTER_SAVED_PAGE) || !pointerReferences(scan.shown, LEARN_TODAY_CHECK_LIMIT))
    || !Number.isFinite(value.startedAt) || value.startedAt > Date.now()
    || value.position !== null && (!value.position || !Number.isFinite(value.position.closeAt) || value.position.closeAt < 0
      || !pointerReferences([value.position.delayedCheckId], 1)
      || !legacy && value.position.learningVoidId !== undefined && typeof value.position.learningVoidId !== 'string')) return null
  if (!legacy) return value
  if (!messageSigningSecret() || scan !== undefined || value.savedOutsidePilot !== undefined) return null
  // Legacy positions supply sort keys only. The authenticated owner supplies the index scope.
  const { position } = value
  if (position && (!('userId' in position) || position.userId !== userId)) return null
  return { ...value, position: position && { closeAt: position.closeAt, delayedCheckId: position.delayedCheckId } }
}

type PointerPosition = Pick<Doc<'learnAssessmentOpportunities'>, 'closeAt' | 'delayedCheckId'> & { learningVoidId?: Id<'learningVoids'> }
type PointerFields = ['contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId', '_creationTime']
type PointerRange = IndexRangeBuilder<Doc<'learnAssessmentOpportunities'>, ['userId', ...PointerFields], 1>
  | IndexRangeBuilder<Doc<'learnAssessmentOpportunities'>, ['userId', 'pilotScoped', ...PointerFields], 2>
function pointerOrder(left: PointerPosition, right: PointerPosition) {
  return left.closeAt !== right.closeAt ? left.closeAt > right.closeAt ? -1 : 1
    : left.delayedCheckId === right.delayedCheckId ? 0 : left.delayedCheckId > right.delayedCheckId ? -1 : 1
}

async function pointerPage(userId: string, checks: LearnTodayCheckPointer[], next: PointerContinuation | null, reasonCode: string | null = null, scope = POINTER_CURSOR_SCOPE) {
  return { status: 'available' as const, reasonCode, checks, isDone: next === null,
    continueCursor: next ? await sealOwnerCursor(scope, userId, JSON.stringify(next)) : null }
}

function restartPointers(reasonCode: string) {
  return { status: 'restart_required' as const, reasonCode, checks: [], isDone: false, continueCursor: null }
}

function findTodayCheck(ctx: QueryCtx, userId: string, reference: string) {
  return ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_delayedCheckId', q =>
    q.eq('userId', userId).eq('delayedCheckId', reference)).unique()
}

async function resumeLegacyPointerDiscovery(ctx: QueryCtx, userId: string, continuation: PointerContinuation,
  scan: NonNullable<PointerContinuation['legacyScan']>, retiringVoidId?: Id<'learningVoids'>,
  pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION) {
  const { position, versions, versionAfter, mainDone, versionsDone } = continuation
  const now = Date.now()
  const include = (row: Doc<'learnAssessmentOpportunities'>) => {
    if (row.learningVoidId === retiringVoidId || row.pilotScoped || scan.shown.includes(row.delayedCheckId)
      || !POINTER_PHASES.some(phase => phase === row.phase) || !POINTER_PURPOSES.some(purpose => purpose === row.purpose.kind)) return false
    const version = row.contextPins.kind === 'session' ? row.contextPins.canvas?.planVersion : undefined
    if (version === undefined || (row.phase === 'ready' || row.phase === 'test_open') && (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION || row.closeAt <= now)) return false
    if (!versions || versions.includes(version)) return !mainDone && (!position || pointerOrder(row, position) > 0)
    return !versionsDone && version !== ADAPTIVE_ACTIVITY_PLAN_VERSION && (versionAfter === null || version > versionAfter)
  }

  let { cursor, isDone } = scan
  let pending = [...scan.pending]
  const loaded = new Map<string, Doc<'learnAssessmentOpportunities'>>()
  if (!pending.length && !isDone) {
    const page = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q =>
      q.eq('userId', userId).eq('pilotScoped', undefined).gt('contextPins.canvas.planVersion', undefined))
      .paginate({ cursor, numItems: POINTER_SAVED_PAGE, maximumRowsRead: POINTER_SAVED_PAGE + 1, maximumBytesRead: POINTER_LEGACY_BYTES })
    isDone = page.isDone
    cursor = page.isDone ? null : page.continueCursor
    for (const row of page.page.filter(include).sort(pointerOrder)) loaded.set(row.delayedCheckId, row)
    pending = [...loaded.keys()]
  }

  const checks: LearnTodayCheckPointer[] = []
  for (let visited = 0; pending.length && visited < POINTER_CANDIDATE_LIMIT && checks.length < LEARN_TODAY_CHECK_LIMIT
    && (visited === 0 || remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE); visited++) {
    const reference = pending.shift()!
    const row = loaded.get(reference) ?? await findTodayCheck(ctx, userId, reference)
    if (!row || !include(row)) continue
    const pointer = await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
    if (pointer) checks.push(pointer)
  }
  if (!isDone || pending.length) return await pointerPage(userId, checks, { ...continuation, legacyScan: { ...scan, cursor, isDone, pending } }, 'pointer_page_budget')
  if (continuation.savedDone && !continuation.pending.length) return await pointerPage(userId, checks, null)
  return await pointerPage(userId, checks, { ...continuation, position: null, mainDone: true, versions: [], versionsDone: true, legacyScan: undefined })
}

async function readTodayCheckPointers(ctx: QueryCtx, userId: string, cursor: string | null = null,
  pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION, pilotOnly = false) {
  const cursorScope = pilotOnly ? PILOT_POINTER_CURSOR_SCOPE : POINTER_CURSOR_SCOPE
  const continuation = await pointerCursorReference(userId, cursor, cursorScope)
  if (!continuation) return restartPointers('cursor_invalid')
  if (continuation.startedAt < Date.now() - 3_600_000) return restartPointers('cursor_expired')
  const pilot = await retiringPilotMarkerForObservedScope(ctx, userId)
  const retiringVoidId = pilot?.learningVoidId
  if (retiringVoidId && continuation.position?.learningVoidId === retiringVoidId
    || continuation.legacyScan && (!retiringVoidId || continuation.legacyScan.markerId !== pilot?._id))
    return restartPointers('cursor_scope_retired')
  const findCheck = (reference: string) => findTodayCheck(ctx, userId, reference)
  const pendingRows = new Map<string, Doc<'learnAssessmentOpportunities'>>()
  const pending = [...continuation.pending]
  if (retiringVoidId) for (const id of pending.splice(0)) {
    const row = await findCheck(id)
    if (!row || row.learningVoidId === retiringVoidId) continue
    pending.push(id)
    pendingRows.set(id, row)
  }
  if (continuation.legacyScan)
    return await resumeLegacyPointerDiscovery(ctx, userId, { ...continuation, pending }, continuation.legacyScan, retiringVoidId, pointerVersion)

  let legacyRows = 0
  let legacyBytes = 0
  let discoveryComplete = true
  const readChecks = async (range: (q: PointerRange) => IndexRange, limit: number, order: 'asc' | 'desc' = 'asc') => {
    if (pilotOnly) return await ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q => range(q.eq('userId', userId).eq('pilotScoped', true))).order(order).take(limit)
    if (!retiringVoidId) return await ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_canvasPlan_purpose_phase_closeAt_delayedCheckId', q => range(q.eq('userId', userId))).order(order).take(limit)
    const checks: Doc<'learnAssessmentOpportunities'>[] = []
    if (!discoveryComplete) return checks
    const rows = ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q => range(q.eq('userId', userId).eq('pilotScoped', undefined))).order(order)
    for await (const row of rows) {
      // Older pilot rows can lack the indexed field.
      if (row.learningVoidId === retiringVoidId) {
        legacyBytes += getDocumentSize(row)
        if (++legacyRows > POINTER_LEGACY_ROWS || legacyBytes >= POINTER_LEGACY_BYTES) {
          discoveryComplete = false
          break
        }
      } else {
        checks.push(row)
        if (checks.length === limit) break
      }
    }
    return checks
  }
  const discover = async <T>(ranges: (() => Promise<T>)[]) => {
    if (!retiringVoidId) return await Promise.all(ranges.map(read => read()))
    const results: T[] = []
    for (const read of ranges) results.push(await read())
    return results
  }
  const nextPlanVersion = async (after: string | null) =>
    (await readChecks(q => q.gt('contextPins.canvas.planVersion', after ?? undefined), 1))[0]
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
      const next = await nextPlanVersion(versionAfter)
      const version = next?.contextPins.kind === 'session' ? next.contextPins.canvas?.planVersion : undefined
      if (version === undefined) { versionsDone = true; break }
      versionAfter = version
      if (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION) versions.push(version)
    }
    if (!versionsDone) {
      let next = await nextPlanVersion(versionAfter)
      if (next?.contextPins.kind === 'session' && next.contextPins.canvas?.planVersion === ADAPTIVE_ACTIVITY_PLAN_VERSION) {
        versionAfter = ADAPTIVE_ACTIVITY_PLAN_VERSION
        next = await nextPlanVersion(versionAfter)
      }
      versionsDone = !next
    }
  }

  const now = Date.now()
  const buckets = batchDone ? [] : await discover(versions.flatMap(version => POINTER_PURPOSES.map(purpose => async () => {
    if (version === ADAPTIVE_ACTIVITY_PLAN_VERSION) return { version, purpose }
    // This indexed range contains the six saved phases.
    const saved = await readChecks(q => q.eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose)
      .gte('phase', 'reconciliation_required').lte('phase', 'submitted_sealed'), 1)
    return saved.length ? { version, purpose } : null
  })))
  const sources = await discover(buckets.flatMap(bucket => bucket === null ? [] : POINTER_PHASES.flatMap(phase => {
    const { version, purpose } = bucket
    const live = phase === 'ready' || phase === 'test_open'
    const segments = reference === null ? [false] : [false, true]
    return segments.map(sameTime => async () => {
      if (live && version !== ADAPTIVE_ACTIVITY_PLAN_VERSION || live && reference !== null && reference.closeAt <= now) return []
      return await readChecks(q => {
        const range = q.eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose).eq('phase', phase)
        if (sameTime && reference !== null) return range.eq('closeAt', reference.closeAt).lt('delayedCheckId', reference.delayedCheckId)
        if (reference !== null) return live ? range.gt('closeAt', now).lt('closeAt', reference.closeAt) : range.lt('closeAt', reference.closeAt)
        return live ? range.gt('closeAt', now) : range
      }, POINTER_CANDIDATE_LIMIT + 1, 'desc')
    })
  })))
  const full = sources.filter(rows => rows.length === POINTER_CANDIDATE_LIMIT + 1)
  const boundary = full.map(rows => rows.at(-1)!).sort(pointerOrder)[0]
  // Do not advance past unseen rows in a full source.
  const candidates = sources.flat().filter(row => !discoveryComplete || boundary === undefined || pointerOrder(row, boundary) <= 0).sort(pointerOrder)
  const checks: LearnTodayCheckPointer[] = []
  let visited = 0
  let last: PointerPosition | null = reference
  for (const row of candidates) {
    if (checks.length === LEARN_TODAY_CHECK_LIMIT || visited === POINTER_CANDIDATE_LIMIT
      || visited > 0 && remainingPrivacyReadBudget(ctx) < POINTER_READ_RESERVE) break
    const pointer = await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
    if (pointer) checks.push(pointer)
    last = { closeAt: row.closeAt, delayedCheckId: row.delayedCheckId, learningVoidId: row.learningVoidId }
    visited++
  }
  if (!discoveryComplete && pilot) {
    return await pointerPage(userId, checks, { ...continuation, pending,
      legacyScan: { markerId: pilot._id, cursor: null, isDone: false, pending: [], shown: checks.map(check => check.reference) } }, 'pointer_page_budget')
  }
  const mainDone = batchDone || visited === candidates.length && full.length === 0
  let savedCursor = continuation.savedCursor
  let savedDone = continuation.savedDone
  let savedOutsidePilot = continuation.savedOutsidePilot
  const since = continuation.startedAt - LEARN_TODAY_CLOSED_CHECK_DAYS * 86_400_000
  const appendSaved = async () => {
    while (pending.length && checks.length < LEARN_TODAY_CHECK_LIMIT && remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE) {
      const reference = pending.shift()!
      const row = pendingRows.get(reference) ?? await findCheck(reference)
      if (pilotOnly && !hasStoredPilotScope(row)) continue
      const response = row?.submissionId ? await ctx.db.get(row.submissionId) : null
      if (!row || !response || response.userId !== userId || response.acceptedAt < since || checks.some(check => check.reference === reference)) continue
      const pointer = await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
      if (pointer) checks.push(pointer)
    }
  }
  await appendSaved()
  if (!pending.length && !savedDone && remainingPrivacyReadBudget(ctx) >= POINTER_DISCOVERY_RESERVE) {
    if (savedCursor === null && retiringVoidId) savedOutsidePilot = true
    const responses = pilotOnly || savedOutsidePilot ? ctx.db.query('learnResponses').withIndex('by_owner_flow_assessmentKind_pilotScoped_acceptedAt', q =>
      q.eq('userId', userId).eq('flow', 'canvas').eq('assessmentPins.kind', 'measurement').eq('pilotScoped', pilotOnly ? true : undefined).gte('acceptedAt', since))
      : ctx.db.query('learnResponses').withIndex('by_userId_and_flow_and_assessmentPins_kind_and_acceptedAt', q =>
        q.eq('userId', userId).eq('flow', 'canvas').eq('assessmentPins.kind', 'measurement').gte('acceptedAt', since))
    const page = await responses.order('desc').paginate({ cursor: savedCursor, numItems: POINTER_SAVED_PAGE }).catch((error: unknown) => {
      if (savedCursor !== null && isInvalidPaginationCursor(error)) return null
      throw error
    })
    if (!page) return restartPointers('cursor_invalid')
    savedDone = page.isDone
    savedCursor = page.isDone ? null : page.continueCursor
    for (const response of page.page) {
      if (!('assessmentOpportunityId' in response) || retiringVoidId && response.learningVoidId === retiringVoidId) continue
      const row = await ctx.db.get(response.assessmentOpportunityId)
      if (!row || row.userId !== userId || row.submissionId !== response._id || row.contextPins.kind !== 'session' || !row.contextPins.canvas
        || retiringVoidId && row.learningVoidId === retiringVoidId
        || !['measurement_cold', 'measurement_delayed', 'retained_transfer'].includes(row.purpose.kind)) continue
      if (POINTER_PHASES.some(phase => phase === row.phase)) continue
      if (!pending.includes(row.delayedCheckId) && !checks.some(check => check.reference === row.delayedCheckId)) pending.push(row.delayedCheckId)
    }
    await appendSaved()
  }
  const more = !mainDone || !versionsDone || !savedDone || pending.length > 0
  const next: PointerContinuation = { position: last, mainDone, savedCursor, savedDone, pending, startedAt: continuation.startedAt, versions, versionAfter, versionsDone,
    ...(savedCursor && savedOutsidePilot ? { savedOutsidePilot } : {}) }
  return await pointerPage(userId, checks, more ? next : null, null, cursorScope)
}

async function todayCanvasScope(ctx: QueryCtx | MutationCtx, userId: string): Promise<'all' | 'pilot' | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  if (todayCanvasChecksEnabled()) return 'all'
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  if (owner?.learnTodayCheckSurfaceVersion) return 'all'
  for (const entryPoint of ['today', 'session_deep_link'] as const) {
    const assignment = await ctx.db.query('learnMeasurementAssignments').withIndex('by_userId_and_flow_and_entryPoint_and_status', q =>
      q.eq('userId', userId).eq('flow', 'v2_canvas').eq('entryPoint', entryPoint).eq('status', 'admitted')).first()
    if (assignment?.status === 'admitted') return 'all'
  }
  return owner?.hasPilotCanvasChecks && owner.hasPilotAuthority && !owner.hasRetiringPilot ? 'pilot' : null
}

export const getCheckPointers = query({
  args: { cursor: v.optional(v.string()), pointerVersion: v.optional(v.literal(LEARN_TODAY_CHECK_POINTER_VERSION)) }, returns: todayCheckPointersValidator,
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const scope = await todayCanvasScope(ctx, userId)
    if (!scope) return { status: 'disabled' as const, reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null }
    return await readTodayCheckPointers(measurementReadContext(ctx, userId), userId, args.cursor, args.pointerVersion, scope === 'pilot')
  },
})

async function currentTodayContent(ctx: QueryCtx, userId: string, session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, blueprint: Doc<'learnBlueprintRevisions'>) {
  if (session.status !== 'ready' && session.status !== 'in_progress') return null
  const content = session.status === 'in_progress'
    ? await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', session.startedSessionContentRevision!)).unique()
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.status !== 'published'
    || session.status === 'in_progress' && (session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision)
    || content.studyPlanRevisionId !== plan._id || content.blueprintRevisionId !== blueprint._id || content.objectiveId !== session.primaryObjectiveId) return null
  return content
}

// The projection intentionally verifies current pins again. A stale shell is not a
// to-do item: it remains invisible until the plan/generation path repairs it.
async function selectTodayLesson(ctx: QueryCtx, userId: string, verifiedOwner?: true) {
    const sessions: Doc<'studySessions'>[] = []
    const dedicated: Doc<'studySessions'>[] = []
    let dedicatedOverflow = false
    for (const status of ACTIVE_SESSION_STATUSES) {
      const remaining = MAX_SESSIONS - sessions.length
      const rows = await readLearnOrdinaryStatusSessions(ctx, userId, status, remaining)
      if (rows.length > remaining) return { status: 'blocked' as const, reason: 'today_candidate_limit' }
      sessions.push(...rows)
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && !dedicatedOverflow) {
        const remainingChecks = MAX_LEARN_DEDICATED_CHECKS - dedicated.length
        const checks = await ctx.db.query('studySessions').withIndex('by_owner_status_pilot_schedulerVersion', q =>
          q.eq('userId', userId).eq('status', status).eq('pilotScoped', undefined).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remainingChecks + 1)
        if (checks.length + dedicated.length > MAX_LEARN_DEDICATED_CHECKS) dedicatedOverflow = true
        else dedicated.push(...checks)
      }
    }
    if (!dedicatedOverflow) sessions.push(...dedicated.filter(isDedicatedLearnCheck))
    const marker = LEARN_MEASUREMENT_CAPABILITIES.responses ? await potentiallyDeliverablePilot(ctx, userId) : null
    const pilotObjective = marker?.objectiveId
    let pilotHidden = !marker
    if (pilotObjective && !pilotHidden) {
      const pilotSessions: Doc<'studySessions'>[] = []
      for (const status of ['in_progress', 'ready'] as const) {
        pilotSessions.push(...await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
          q.eq('userId', userId).eq('status', status).eq('primaryObjectiveId', pilotObjective)).take(MAX_SESSIONS + 1 - pilotSessions.length))
        if (pilotSessions.length > MAX_SESSIONS) break
      }
      if (pilotSessions.length && pilotSessions.length <= MAX_SESSIONS) {
        pilotHidden = !!marker?.learningVoidId && await hasRevokedPilotEvidence(ctx, userId, marker.learningVoidId, marker)
        if (!pilotHidden) sessions.push(...pilotSessions.filter(session =>
          session.schedulerVersion !== LEARN_DELAYED_DELIVERY_VERSION || isDedicatedLearnCheck(session)))
      }
    }
    const now = Date.now()
    const pilotEvidenceCtx = marker && !pilotHidden ? createArtifactLineageReadContext(ctx).ctx : ctx
    const candidates: Candidate[] = []
    let verificationIncomplete = false
    for (const session of sessions) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && isTestOnlyMeasurementSession(session) && session.assessmentOpportunityId) {
        const check = await ctx.db.get(session.assessmentOpportunityId)
        const assignment = check?.assignmentId ? await ctx.db.get(check.assignmentId) : null
        if (check?.userId === userId && check.contextPins.kind === 'session' && check.contextPins.canvas
          && (todayCanvasChecksEnabled() || isFrozenTodayCanvasAssignment(assignment))) continue
      }
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && session.assessmentPurpose === 'measurement_delayed' && session.assessmentOpportunityId) {
        const check = await ctx.db.get(session.assessmentOpportunityId)
        if (check?.userId === userId && (check.contextPins.kind === 'session' && check.contextPins.canvas
          || check.submissionId || now >= check.closeAt)) continue
      }
      const plan = await ctx.db.get(session.studyPlanRevisionId); const root = plan && await ctx.db.get(plan.studyPlanId)
      const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId); const objective = await ctx.db.get(session.primaryObjectiveId)
      const voidRow = plan && await ctx.db.get(plan.learningVoidId); const folder = voidRow && await ctx.db.get(voidRow.folderId)
      const currentPlan = plan && root && (root.activeRevisionId === plan._id && plan.status === 'accepted'
        || await hasLearnSessionReflowAuthority(ctx, userId, session, plan))
      if (!plan || !root || !blueprint || !objective || !voidRow || !folder || plan.userId !== userId || root.userId !== userId || blueprint.userId !== userId || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId || !currentPlan || blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision || objective.blueprintRevisionId !== blueprint._id) continue
      const inPilot = hasStoredPilotScope(voidRow)
      if (inPilot && (pilotHidden || marker?.folderId !== voidRow.folderId)) continue
      try { await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id) }
      catch (error) {
        if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof LearnBlueprintAuthorityError)) throw error
        continue
      }
      let pilot: PilotDelivery | null = null
      if (inPilot) {
        const content = await currentTodayContent(ctx, userId, session, plan, blueprint)
        const testOnly = isTestOnlyMeasurementSession(session)
        if (!content) continue
        if (!testOnly) {
          const evidence = await pilotLessonEvidenceStatus(pilotEvidenceCtx, userId, content, voidRow._id)
          if (evidence === 'incomplete') verificationIncomplete = true
          if (evidence !== 'available') continue
        }
        const { assessment } = await resolveTodayLesson(ctx, userId, session, verifiedOwner)
        if (assessment.kind === 'blocked' && assessment.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) verificationIncomplete = true
        if (assessment.kind === 'blocked' || testOnly && assessment.kind !== 'check') continue
        pilot = { content, assessment }
      }
      const record = (await getScopedMasteryRecord(ctx, userId, blueprint._id, objective._id)).record
      candidates.push({ session, plan, blueprint, objective, record, pilot })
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
    if (!selectable.length) {
      if (verificationIncomplete) return { status: 'blocked' as const, reason: SEPARATION_VERIFICATION_INCOMPLETE, canRetryGeneration: false, nextScheduledAt }
      return { status: 'empty' as const, nextScheduledAt }
    }
    selectable.sort((a, b) => rank(a.session, a.record, now) - rank(b.session, b.record, now) || a.session.scheduledStartAt - b.session.scheduledStartAt || String(a.session._id).localeCompare(String(b.session._id)))
    return { status: 'selected' as const, candidate: selectable[0]!, nextScheduledAt }
}

export async function isTodayCheckDiscovered(ctx: QueryCtx, row: Doc<'learnAssessmentOpportunities'>) {
  const selected = await selectTodayLesson(ctx, row.userId, true)
  if (selected.status !== 'selected') return false
  const assessment = selected.candidate.pilot?.assessment
  return assessment?.kind === 'check' && assessment.flow === 'today' && assessment.opportunity._id === row._id
}

async function projectToday(ctx: QueryCtx, userId: string) {
    const selected = await selectTodayLesson(ctx, userId)
    if (selected.status !== 'selected') return selected
    const { candidate, nextScheduledAt } = selected
    if (candidate.session.status === 'blocked' || candidate.session.status === 'generation_failed') return {
      status: 'blocked' as const,
      reason: candidate.session.auditReasonCode ?? 'session_generation_unavailable',
      sessionId: candidate.session._id,
      sessionRevision: candidate.session.revision,
      canRetryGeneration: !candidate.pilot && !(LEARN_MEASUREMENT_CAPABILITIES.responses && isTestOnlyMeasurementSession(candidate.session)),
      nextScheduledAt,
    }
    if (candidate.session.status === 'planned') return { status: 'pending' as const, sessionId: candidate.session._id, scheduledStartAt: candidate.session.scheduledStartAt, nextScheduledAt }
    const content = candidate.pilot?.content ?? await currentTodayContent(ctx, userId, candidate.session, candidate.plan, candidate.blueprint)
    if (!content) return { status: 'blocked' as const, reason: 'started_content_unavailable', nextScheduledAt }
    const assessment = candidate.pilot?.assessment ?? (await resolveTodayLesson(ctx, userId, candidate.session)).assessment
    if (assessment.kind === 'blocked') return { status: 'blocked' as const, reason: assessment.reasonCode,
      sessionId: candidate.session._id, sessionRevision: candidate.session.revision, canRetryGeneration: false, nextScheduledAt }
    if (assessment.kind === 'check') return { status: 'ready' as const, sessionId: candidate.session._id, sessionRevision: candidate.session.revision,
      scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null,
      timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning',
      objective: { id: candidate.objective._id, title: candidate.pilot ? PILOT_SPACE_TITLE : candidate.objective.title, capability: candidate.pilot ? null : candidate.objective.capability ?? null, estimatedMinutes: candidate.objective.estimatedMinutes ?? null },
      mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null },
      content: { id: content._id, revision: content.revision, assessmentRubricVersion: null },
      plan: { revisionId: candidate.plan._id, recordRevision: candidate.plan.recordRevision!, blueprintRevisionId: candidate.blueprint._id, blueprintRecordRevision: candidate.blueprint.recordRevision },
      assessment: todayAssessmentSummary(assessment), nextScheduledAt }
    if (!candidate.pilot) {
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
    }
    if (!Number.isSafeInteger(candidate.plan.recordRevision)) return { status: 'blocked' as const, reason: 'plan_revision_unavailable', nextScheduledAt }
    return { status: 'ready' as const, sessionId: candidate.session._id, sessionRevision: candidate.session.revision, scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null, timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning', objective: { id: candidate.objective._id, title: candidate.pilot ? PILOT_SPACE_TITLE : candidate.objective.title, capability: candidate.pilot ? null : candidate.objective.capability ?? null, estimatedMinutes: candidate.objective.estimatedMinutes ?? null }, mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null }, content: { id: content._id, revision: content.revision, assessmentRubricVersion: (() => { try { return JSON.parse(content.assessmentRubricSnapshot ?? '{}').version ?? null } catch (error) {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
      return null
    } })() }, plan: { revisionId: candidate.plan._id, recordRevision: candidate.plan.recordRevision!, blueprintRevisionId: candidate.blueprint._id, blueprintRecordRevision: candidate.blueprint.recordRevision }, ...(assessment.kind === 'ordinary' ? {} : { assessment: todayAssessmentSummary(assessment) }), nextScheduledAt }
}

export const getToday = query({
  args: { pointerVersion: v.optional(v.literal(LEARN_TODAY_CHECK_POINTER_VERSION)) },
  handler: async (ctx, args) => {
    const userId = await requireLearnV2QueryAccess(ctx)
    const scope = await todayCanvasScope(ctx, userId)
    if (!scope) return await projectToday(ctx, userId)
    ctx = measurementReadContext(ctx, userId)
    if (scope === 'pilot') {
      const checkPointers = await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, true)
      return { ...await projectToday(ctx, userId), checkPointers }
    }
    const today = await projectToday(ctx, userId)
    const checks = remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE + POINTER_VERSION_PAGE * POINTER_PHASES.length * POINTER_PURPOSES.length + POINTER_DISCOVERY_RESERVE + 6 ? await readTodayCheckPointers(ctx, userId, null, args.pointerVersion)
      : { status: 'unavailable' as const, reasonCode: 'pointer_page_budget', checks: [], isDone: false, continueCursor: null }
    return { ...today, checkPointers: checks }
  },
})
