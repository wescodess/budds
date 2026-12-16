import { hasRevokedPilotEvidence, readPilotSeparationChecks } from './lib/learnV2SeparationEvidence'
import { createArtifactLineageReadContext, pilotLessonEvidenceStatus, pilotCheckSeparationStatus } from './lib/learnV2ArtifactLineage'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './lib/learnV2SeparationPolicy'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { hasStoredPilotScope, ownerPilotMarker, PILOT_SPACE_TITLE, potentiallyDeliverablePilot, readPilotSpace, retiringPilotMarkerForObservedScope } from './lib/learnV2PilotBoundary'
import { makeFunctionReference, type IndexRange, type IndexRangeBuilder } from 'convex/server'
import { getLiveFolder } from './lib/folderAncestry'
import { getLearnSession, legacyLearnSessionReads } from './lib/learnV2SessionStates'
import { LearnBlueprintAuthorityError } from '../shared/learn-v2-errors'
import type { Doc, Id } from './_generated/dataModel'
import { getDocumentSize, v } from 'convex/values'
import { mutation, pilotInternalMutation, query } from './lib/pilotSpaceFunctions'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { observedLearnOwner, requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { hasStoredMeasurementHistory, resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { localDateAt } from '../shared/learn-v2-mastery'
import { requireActiveBlueprint } from './lib/learnV2BlueprintAuthority'
import { getScopedMasteryRecord, masteryScopeKey } from './lib/learnV2MasteryScope'
import { isTestOnlyMeasurementSession } from './lib/learnV2MeasurementItems'
import { enrollLearnMeasurementForOwner, learnMeasurementInstructionBlock, measurementCaseExposed, measurementFlowReason, measurementItemReason, measurementScopeReason, type AdmittedAssignment, type MeasurementScope } from './lib/learnV2Measurement'
import { readLessonDisclosureChecks } from './lib/learnV2LessonDisclosure'
import { isLearnAssessmentTestOnly } from '../shared/learn-v2-delayed-check'
import { getFrozenLearnMeasurementProtocol, learnMeasurementProtocolSchema } from './lib/learnV2MeasurementAssignment'
import { closeUnplayableLearnCheck, reconcileTodayAdmissions } from './lib/learnV2MeasurementDueWork'
import { learnCheckUsesCanvasSurface, learnDelayedCheckBindingBlock } from './lib/learnV2DelayedDelivery'
import { pilotStimulusExposureStatus, readPilotCheckDisposition } from './lib/learnV2PilotStimulusExposure'
import { readLearnCheckActionability } from './lib/learnV2CheckActionability'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { readLearnAssessmentStateForOwner } from './lib/learnV2AssessmentDelivery'
import type { LearnV2AssessmentState } from './lib/learnV2PublicContract'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { ACTIVE_LEARN_SESSION_STATUSES, LEARN_DELAYED_DELIVERY_VERSION, readLearnSessionPlanAuthority, isDedicatedLearnCheck, isStoredDedicatedLearnCheck, readLearnDedicatedCheckCapacity, readLearnFixedStatusSessions, readLearnOrdinaryPlanSessions, readLearnOrdinaryStatusSessions,
  readLearnTodayCarriedSessions, MAX_LEARN_DEDICATED_CHECKS } from './lib/learnV2FixedChecks'
import { CURRENT_V2_FALLBACK_ROUTE, hasAdaptiveExperienceAccess } from './lib/adaptiveLearnAccess'
import { prepareCanvasSessionForOwner, projectVerifiedTodayCanvasCheckPointer, readCanvasCheckPointerForOwner } from './learnAdaptiveCanvas'
import { LEARN_CANVAS_ASSESSMENT_PURPOSES, LEARN_TODAY_CHECK_LIMIT, LEARN_TODAY_CLOSED_CHECK_DAYS, LEARN_TODAY_CHECK_POINTER_VERSION, isFrozenTodayCanvasAssignment, isLearnCanvasAssessmentPurpose, learnTodayCheckRoute, todayCanvasChecksEnabled, type LearnTodayCheckPointer } from '../shared/learn-v2-today-check'
import { measurementReadContext } from './lib/learnV2MeasurementReadContext'
import { remainingPrivacyReadBudget } from './lib/learnV2PrivacyReadContext'
import { todayCheckPointersValidator } from './lib/learnV2PublicContract'
import { ADAPTIVE_ACTIVITY_PLAN_VERSION } from '../shared/learn-adaptive-activity-plan'
import {
  areContentManifestPublicSourcesLive,
  isDownstreamPublicSourceWithdrawn,
} from './lib/learnPhaseGDownstreamAuthority'
import { evaluateLearnMeasurementAdmission, LEARN_CHECK_SURFACE_VERSION, learnMeasurementItemPinsSchema } from '../shared/learn-v2-measurement'
import { learnTimezoneSchema } from '../shared/learn-v2-responses'
import { isEqualGroupsRenderer } from './lib/learnV2EqualGroupsPack'
import { isInvalidPaginationCursor, openOwnerCursor, sealOwnerCursor } from './lib/ownerCursor'
import { messageSigningSecret } from './lib/learnV2MessageProvenance'
import { hasTodayReadRoom, MAX_TODAY_ADMISSIONS, queueTodayDeliveryInterruption, readTodayAdmissionInventory, readTodayAdmissionLedger, readTodayPreparationRows,
  todayAdmissionEnabled, todayDeliveryAccessDenied, TODAY_PLAYABILITY_READ_LIMIT, transitionTodayAdmission, usesTodayAdmission } from './lib/learnV2TodayAdmission'
import { budgetLearnMutation, isLearnReadIncomplete, throwLearnReadBudgetExceeded, withLearnReadBudget } from './lib/learnV2AuthorityReads'
import {
  evaluateSessionAdmissionForOwner,
  isAdmittedSessionContinuationValid,
  isMeasurementOnlyPurpose,
  resolveEffectiveSessionDurationMinutes,
} from './lib/learnV2PrerequisiteReadiness'
import { isPhaseDProgressionEnabled } from './lib/learnV2RevisionReplacement'
import { isPhaseDTeachingRuntimeActive } from './lib/learnV2PhaseDCanvasProjection'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../shared/learn-v2-session-content'
import { HAS_PHASE_E_CAPABILITIES, LEARN_PHASE_E_CAPABILITIES } from '../shared/learn-phase-e-capabilities'
import {
  HAS_M4_PHASE_F_CAPABILITIES,
  isPhaseFMilestoneSequencingExperimentEnabled,
  isPhaseFNextMovePlannerEnabled,
} from '../shared/learn-m4-phase-f-planner'
import { LEARN_REVIEW_CLOCK_STORAGE_LIMITS } from '../shared/learn-review-clock'
import { computeClockRetrievabilityAt, listDueReviewClocksForUserInTx } from './lib/learnReviewClock'

const MAX_SESSIONS = 128
const todayReadLimit = { status: 'blocked', reason: 'today_candidate_limit' } as const
const pointerReadLimit = { status: 'unavailable', reasonCode: 'pointer_page_budget', checks: [], isDone: false, continueCursor: null } as const
const pointersDisabled = () => ({ status: 'disabled' as const, reasonCode: 'disabled', checks: [], isDone: true, continueCursor: null })
const MAX_CLAIMS = 32
const POINTER_READ_RESERVE = 896
const POINTER_CANDIDATE_LIMIT = 8
const POINTER_PHASES = ['ready', 'test_open', 'submitted_sealed', 'scoring_pending', 'retryable_failure', 'reconciliation_required', 'scored_pass', 'scored_fail'] as const
const POINTER_PURPOSES = LEARN_CANVAS_ASSESSMENT_PURPOSES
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

function rank(session: { assessmentPurpose?: string, placementKind?: string, schedulingPriority?: string, scheduledStartAt: number }, record: { state: string, nextReviewAt?: number } | null, now = Date.now(), responsesEnabled: boolean = LEARN_MEASUREMENT_CAPABILITIES.responses) {
  if (responsesEnabled && session.assessmentPurpose === 'measurement_delayed' && session.scheduledStartAt <= now) return -1
  if (session.placementKind === 'retained_review' && session.scheduledStartAt <= now) return 0
  if (session.schedulingPriority === 'overdue_retained_review') return 0
  if (record?.state === 'needs_review' || record?.nextReviewAt !== undefined && record.nextReviewAt <= now || session.schedulingPriority === 'prerequisite_remediation') return 1
  if (session.schedulingPriority === 'due_review' || session.placementKind === 'review') return 2
  return 3
}

function isTodayCandidateSelectableAt(session: Doc<'studySessions'>, tz: string, at: number, treatInProgress: boolean, responsesEnabled: boolean = LEARN_MEASUREMENT_CAPABILITIES.responses) {
  if (responsesEnabled && session.assessmentPurpose === 'measurement_delayed' && session.scheduledStartAt > at) return false
  if (treatInProgress) return true
  if (session.scheduledEndAt !== undefined && session.scheduledEndAt < at) return false
  if (session.scheduledStartAt <= at) return true
  return localDateAt(session.scheduledStartAt, tz) === localDateAt(at, tz)
}

function compareTodayCandidates(
  aSession: Doc<'studySessions'>, aRecord: Doc<'masteryRecords'> | null,
  bSession: Doc<'studySessions'>, bRecord: Doc<'masteryRecords'> | null,
  at: number, responsesEnabled: boolean = LEARN_MEASUREMENT_CAPABILITIES.responses,
) {
  return rank(aSession, aRecord, at, responsesEnabled) - rank(bSession, bRecord, at, responsesEnabled)
    || aSession.scheduledStartAt - bSession.scheduledStartAt
    || String(aSession._id).localeCompare(String(bSession._id))
}

type PilotDelivery = { content: Doc<'sessionContent'>, assessment: Exclude<TodayAssessment, { kind: 'blocked' }> }
type Candidate = { session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, root: Doc<'studyPlans'>, voidRow: Doc<'learningVoids'>, planRecordRevision: number | undefined,
  blueprint: Doc<'learnBlueprintRevisions'>, objective: Doc<'learnObjectives'>, record: Doc<'masteryRecords'> | null, pilot: PilotDelivery | null }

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
  if (state.status === 'unavailable' && state.reasonCodes.includes(TODAY_PLAYABILITY_READ_LIMIT)) throwLearnReadBudgetExceeded()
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
  if (gate.kind === 'lock') return { assessment: gate.assessment, own, unplayable: [] }
  return { assessment: own, own, unplayable: gate.unplayable }
}

async function lessonGate(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, assessment: TodayAssessment) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || isTestOnlyMeasurementSession(session)
    || assessment.kind === 'check' || assessment.kind === 'blocked') return null
  if (await todayCanvasScope(ctx, userId) !== 'all') {
    const { live, limited } = await readTodayAdmissionInventory(ctx, userId)
    if (limited) throwLearnReadBudgetExceeded()
    if (!live.length) return null
  }
  return await gateTodayLesson(ctx, userId, session)
}

export async function resolveTodayLesson(ctx: QueryCtx | MutationCtx, userId: string, session: Doc<'studySessions'>, verifiedOwner?: true): Promise<TodayLesson> {
  const assessment = await resolveTodayAssessment(ctx, userId, session, verifiedOwner)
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
    if (!isLegacyTeachingAllowed([session.teachingExecutionRef, opportunity.teachingExecutionRef])) return blocked('assessment_unavailable')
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
    const unavailable = (reasonCode: string): TodayAssessment => todayCanvasChecksEnabled() && assignment.flow === 'v2_today'
      ? { kind: 'ordinary' } : blocked(reasonCode)
    if (hasStoredPilotScope(assignment)) {
      const checks = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
        q.eq('userId', userId).eq('assignmentId', assignment._id)).take(8)
      if (checks.length === 8) return blocked('assessment_inventory_limit')
      const cold = checks.filter(row => row.horizonDays === undefined)
      if (cold.length !== 1 || cold[0]?.purpose.kind !== 'measurement_cold' || cold[0].objectiveId !== session.primaryObjectiveId
        || !isLegacyTeachingAllowed([cold[0].teachingExecutionRef])) return unavailable('pins_mismatch')
      for (const row of dueTodayChecks(checks, Date.now())) {
        if (!isLegacyTeachingAllowed([row.teachingExecutionRef])) continue
        const actionability = await readLearnCheckActionability(ctx, row)
        if (actionability === 'incomplete') return blocked(SEPARATION_VERIFICATION_INCOMPLETE)
        if (actionability === 'inactive') continue
        const state = await assessmentState(ctx, userId, row, verifiedOwner)
        if (state.kind === 'check' || state.kind === 'blocked' && state.reasonCode === SEPARATION_VERIFICATION_INCOMPLETE) return state
      }
      return await teachToday(ctx, userId, session, cold[0], assignment as AdmittedAssignment)
    }
    const cold = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
      q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).take(2)
    if (cold.length !== 1 || cold[0]?.purpose.kind !== 'measurement_cold' || cold[0].objectiveId !== session.primaryObjectiveId
      || !isLegacyTeachingAllowed([cold[0].teachingExecutionRef])) return unavailable('pins_mismatch')
    if (coldOpen(cold[0], Date.now())) {
      const state = await assessmentState(ctx, userId, cold[0], verifiedOwner)
      if (state.kind === 'check' || assignment.flow !== 'v2_today') return state
    }
    return await teachToday(ctx, userId, session, cold[0], assignment as AdmittedAssignment)
  } else opportunity = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_assignmentId_and_horizonDays', q =>
    q.eq('userId', userId).eq('assignmentId', assignment._id).eq('horizonDays', undefined)).unique()
  if (!opportunity || !isLegacyTeachingAllowed([opportunity.teachingExecutionRef]) || opportunity.purpose.kind !== 'measurement_cold' || opportunity.objectiveId !== session.primaryObjectiveId) return blocked('assessment_unavailable')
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
    if (prepared.kind === 'prepared') return await resolveTodayAssessment(ctx, userId, (await getLearnSession(ctx, session._id))!)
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
  admissionAfter?: number, admissionThrough?: number, emittedAdmissions?: string[],
}
const validAdmissionCursor = (value: number) => Number.isSafeInteger(value) && value >= 0
function pointerReferences(value: unknown, limit: number) {
  return Array.isArray(value) && value.length <= limit && value.every(reference =>
    typeof reference === 'string' && reference.length > 0 && reference.length <= 256)
}
function rememberAdmissions(continuation: PointerContinuation, checks: LearnTodayCheckPointer[]) {
  if (!checks.length) return continuation
  const emittedAdmissions = [...new Set([...(continuation.emittedAdmissions ?? []), ...checks.map(check => check.reference)])]
  if (emittedAdmissions.length > MAX_TODAY_ADMISSIONS) throw new Error('Invalid Today check continuation')
  return { ...continuation, emittedAdmissions }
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
    || value.admissionAfter !== undefined && !validAdmissionCursor(value.admissionAfter)
    || value.admissionThrough !== undefined && (!validAdmissionCursor(value.admissionThrough) || value.admissionThrough < (value.admissionAfter ?? 0))
    || value.emittedAdmissions !== undefined && (!Array.isArray(value.emittedAdmissions) || value.emittedAdmissions.length > MAX_TODAY_ADMISSIONS
      || new Set(value.emittedAdmissions).size !== value.emittedAdmissions.length
      || value.emittedAdmissions.some(reference => typeof reference !== 'string' || !reference.length || reference.length > 256))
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
  if (position && 'userId' in position && position.userId !== userId) return null
  return { ...value, position: position && { closeAt: position.closeAt, delayedCheckId: position.delayedCheckId } }
}

type PointerPosition = Pick<Doc<'learnAssessmentOpportunities'>, 'closeAt' | 'delayedCheckId'> & { learningVoidId?: Id<'learningVoids'> }
type PointerFields = ['contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId', '_creationTime']
type PointerRange = IndexRangeBuilder<Doc<'learnAssessmentOpportunities'>, ['userId', 'todayAdmission', ...PointerFields], 2>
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
  const emitted = new Set(continuation.emittedAdmissions)
  const now = Date.now()
  const include = (row: Doc<'learnAssessmentOpportunities'>) => {
    if (row.learningVoidId === retiringVoidId || row.pilotScoped || row.todayAdmission !== undefined
      || scan.shown.includes(row.delayedCheckId) || emitted.has(row.delayedCheckId)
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
  pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION,
  options: { pilotOnly?: boolean, active?: LearnTodayCheckPointer[], savedOnly?: boolean, continuation?: PointerContinuation } = {}) {
  const { pilotOnly = false, active = [], savedOnly = false } = options
  const cursorScope = pilotOnly ? PILOT_POINTER_CURSOR_SCOPE : POINTER_CURSOR_SCOPE
  const parsed = options.continuation ?? await pointerCursorReference(userId, cursor, cursorScope)
  if (!parsed) return restartPointers('cursor_invalid')
  const start = rememberAdmissions(parsed, active)
  const continuation = savedOnly ? { ...start, mainDone: true, versionsDone: true, versions: [] } : start
  if (continuation.startedAt < Date.now() - 3_600_000) return restartPointers('cursor_expired')
  const emitted = new Set(continuation.emittedAdmissions)
  const checks = [...active]
  let progress = continuation
  const historyUnavailable = async () => ({ status: checks.length ? 'available' as const : 'unavailable' as const,
    reasonCode: checks.length ? null : 'pointer_page_budget', checks, isDone: false,
    continueCursor: checks.length || emitted.size ? await sealOwnerCursor(cursorScope, userId, JSON.stringify(progress)) : null })
  try {
    if (active.length >= LEARN_TODAY_CHECK_LIMIT || active.length
      && remainingPrivacyReadBudget(ctx) < POINTER_READ_RESERVE + POINTER_DISCOVERY_RESERVE) return await historyUnavailable()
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
    let readBudgetExceeded = false
    const readChecks = async (range: (q: PointerRange) => IndexRange, limit: number, order: 'asc' | 'desc' = 'asc') => {
      if (readBudgetExceeded) return null
      if (pilotOnly) {
        const rows = await readTodayPreparationRows(ctx, ctx.db.query('learnAssessmentOpportunities')
          .withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q => range(q.eq('userId', userId).eq('pilotScoped', true))).order(order), limit)
        if (!rows) readBudgetExceeded = true
        return rows
      }
      if (!retiringVoidId) {
        const rows = await readTodayPreparationRows(ctx, ctx.db.query('learnAssessmentOpportunities')
          .withIndex('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', q => range(q.eq('userId', userId).eq('todayAdmission', undefined))).order(order), limit)
        if (!rows) readBudgetExceeded = true
        return rows
      }
      const found: Doc<'learnAssessmentOpportunities'>[] = []
      if (!discoveryComplete) return found
      const rows = ctx.db.query('learnAssessmentOpportunities')
        .withIndex('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', q => range(q.eq('userId', userId).eq('pilotScoped', undefined))).order(order)
      for await (const row of rows) {
        if (!await hasTodayReadRoom(ctx, 1)) { readBudgetExceeded = true; return null }
        if (row.todayAdmission !== undefined) continue
        // Older pilot rows can lack the indexed field.
        if (row.learningVoidId === retiringVoidId) {
          legacyBytes += getDocumentSize(row)
          if (++legacyRows > POINTER_LEGACY_ROWS || legacyBytes >= POINTER_LEGACY_BYTES) {
            discoveryComplete = false
            break
          }
        } else {
          found.push(row)
          if (found.length === limit) break
        }
      }
      return found
    }
    const nextPlanVersion = async (after: string | null) => {
      const rows = await readChecks(q => q.gt('contextPins.canvas.planVersion', after ?? undefined), 1)
      return rows ? rows[0] ?? null : undefined
    }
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
        if (!await hasTodayReadRoom(ctx, 1)) return await historyUnavailable()
        const next = await nextPlanVersion(versionAfter)
        if (next === undefined) return await historyUnavailable()
        const version = next?.contextPins.kind === 'session' ? next.contextPins.canvas?.planVersion : undefined
        if (version === undefined) { versionsDone = true; break }
        versionAfter = version
        if (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION) versions.push(version)
      }
      if (!versionsDone) {
        if (!await hasTodayReadRoom(ctx, 2)) return await historyUnavailable()
        let next = await nextPlanVersion(versionAfter)
        if (next === undefined) return await historyUnavailable()
        if (next?.contextPins.kind === 'session' && next.contextPins.canvas?.planVersion === ADAPTIVE_ACTIVITY_PLAN_VERSION) {
          versionAfter = ADAPTIVE_ACTIVITY_PLAN_VERSION
          next = await nextPlanVersion(versionAfter)
          if (next === undefined) return await historyUnavailable()
        }
        versionsDone = !next
      }
    }

    const now = Date.now()
    if (!batchDone && versions.length > 1 && !await hasTodayReadRoom(ctx, (versions.length - 1) * POINTER_PURPOSES.length))
      return await historyUnavailable()
    const buckets: Array<{ version: string, purpose: typeof POINTER_PURPOSES[number] } | null> = []
    if (!batchDone) for (const version of versions) for (const purpose of POINTER_PURPOSES) {
      if (version === ADAPTIVE_ACTIVITY_PLAN_VERSION) { buckets.push({ version, purpose }); continue }
      // This indexed range contains the six saved phases.
      const saved = await readChecks(q => q.eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose)
        .gte('phase', 'reconciliation_required').lte('phase', 'submitted_sealed'), 1)
      if (!saved) return await historyUnavailable()
      buckets.push(saved.length ? { version, purpose } : null)
    }
    const sources: Doc<'learnAssessmentOpportunities'>[][] = []
    for (const bucket of buckets) {
      if (!bucket) continue
      for (const phase of POINTER_PHASES) {
        const { version, purpose } = bucket
        const live = phase === 'ready' || phase === 'test_open'
        if (live && (version !== ADAPTIVE_ACTIVITY_PLAN_VERSION || reference !== null && reference.closeAt <= now)) continue
        for (const sameTime of reference === null ? [false] : [false, true]) {
          const rows = await readChecks(q => {
            const range = q.eq('contextPins.canvas.planVersion', version).eq('purpose.kind', purpose).eq('phase', phase)
            if (sameTime && reference !== null) return range.eq('closeAt', reference.closeAt).lt('delayedCheckId', reference.delayedCheckId)
            if (reference !== null) return live ? range.gt('closeAt', now).lt('closeAt', reference.closeAt) : range.lt('closeAt', reference.closeAt)
            return live ? range.gt('closeAt', now) : range
          }, POINTER_CANDIDATE_LIMIT + 1, 'desc')
          if (!rows) return await historyUnavailable()
          sources.push(rows)
        }
      }
    }

    const full = sources.filter(rows => rows.length === POINTER_CANDIDATE_LIMIT + 1)
    const boundary = full.map(rows => rows.at(-1)!).sort(pointerOrder)[0]
    // Do not advance past unseen rows in a full source.
    const candidates = sources.flat().filter(row => !discoveryComplete || boundary === undefined || pointerOrder(row, boundary) <= 0).sort(pointerOrder)
    const pageLimit = Math.max(LEARN_TODAY_CHECK_LIMIT, active.length)
    let visited = 0
    let last: PointerPosition | null = reference
    for (const row of candidates) {
      if (checks.length === pageLimit || visited === POINTER_CANDIDATE_LIMIT
        || visited > 0 && remainingPrivacyReadBudget(ctx) < POINTER_READ_RESERVE || !await hasTodayReadRoom(ctx, 2)) break
      const pointer = emitted.has(row.delayedCheckId) || !isLegacyTeachingAllowed([row.teachingExecutionRef]) || row.todayAdmission !== undefined || !row.submissionId && await usesTodayAdmission(ctx, row) ? null
        : await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
      if (pointer) checks.push(pointer)
      last = { closeAt: row.closeAt, delayedCheckId: row.delayedCheckId, learningVoidId: row.learningVoidId }
      visited++
      progress = { ...continuation, position: last, versions, versionAfter, versionsDone, mainDone: false }
    }
    if (!discoveryComplete && pilot) {
      return await pointerPage(userId, checks, { ...continuation, pending,
        legacyScan: { markerId: pilot._id, cursor: null, isDone: false, pending: [], shown: checks.map(check => check.reference) } }, 'pointer_page_budget', cursorScope)
    }
    const mainDone = batchDone || visited === candidates.length && full.length === 0
    let savedCursor = continuation.savedCursor
    let savedDone = continuation.savedDone
    let savedOutsidePilot = continuation.savedOutsidePilot
    const bookmark = () => { progress = { ...continuation, position: last, mainDone, savedCursor, savedDone, pending, versions, versionAfter, versionsDone,
      ...(savedCursor && savedOutsidePilot ? { savedOutsidePilot } : {}) } }
    bookmark()
    const since = continuation.startedAt - LEARN_TODAY_CLOSED_CHECK_DAYS * 86_400_000
    const appendSaved = async () => {
      while (pending.length && checks.length < pageLimit && remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE) {
        const reference = pending[0]!
        if (emitted.has(reference)) { pending.shift(); continue }
        const row = pendingRows.get(reference) ?? await findCheck(reference)
        if (!pilotOnly || hasStoredPilotScope(row)) {
          const response = row?.submissionId ? await ctx.db.get(row.submissionId) : null
          if (row && isLegacyTeachingAllowed([row.teachingExecutionRef, response?.teachingExecutionRef]) && response?.userId === userId && response.acceptedAt >= since && !checks.some(check => check.reference === reference)) {
            const pointer = await readCanvasCheckPointerForOwner(ctx, userId, row, pointerVersion)
            if (pointer) checks.push(pointer)
          }
        }
        pending.shift()
      }
    }
    await appendSaved()
    if (!pending.length && !savedDone && remainingPrivacyReadBudget(ctx) >= POINTER_DISCOVERY_RESERVE) {
      if (savedCursor === null && retiringVoidId) savedOutsidePilot = true
      const responses = pilotOnly || savedOutsidePilot ? ctx.db.query('learnResponses').withIndex('by_owner_flow_assessmentKind_pilotScoped_acceptedAt', q =>
        q.eq('userId', userId).eq('flow', 'canvas').eq('assessmentPins.kind', 'measurement').eq('pilotScoped', pilotOnly ? true : undefined).gte('acceptedAt', since))
        : ctx.db.query('learnResponses').withIndex('by_userId_and_flow_and_assessmentPins_kind_and_acceptedAt', q =>
          q.eq('userId', userId).eq('flow', 'canvas').eq('assessmentPins.kind', 'measurement').gte('acceptedAt', since))
      const page = await responses.order('desc').paginate({ cursor: savedCursor, numItems: POINTER_SAVED_PAGE, maximumBytesRead: 512 * 1024 }).catch((error: unknown) => {
        if (savedCursor !== null && isInvalidPaginationCursor(error)) return null
        throw error
      })
      if (!page) return restartPointers('cursor_invalid')
      const pageReferences: string[] = []
      for (const response of page.page) {
        if (!('assessmentOpportunityId' in response) || !isLegacyTeachingAllowed([response.teachingExecutionRef]) || retiringVoidId && response.learningVoidId === retiringVoidId) continue
        if (!await hasTodayReadRoom(ctx, 1)) return await historyUnavailable()
        const row = await ctx.db.get(response.assessmentOpportunityId)
        if (!row || row.userId !== userId || !isLegacyTeachingAllowed([row.teachingExecutionRef]) || row.submissionId !== response._id || row.contextPins.kind !== 'session' || !row.contextPins.canvas
          || retiringVoidId && row.learningVoidId === retiringVoidId
          || !isLearnCanvasAssessmentPurpose(row.purpose.kind)) continue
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
    return await pointerPage(userId, checks, more ? progress : null, null, cursorScope)
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    return await historyUnavailable()
  }
}

async function todayCanvasScope(ctx: QueryCtx | MutationCtx, userId: string): Promise<'all' | 'pilot' | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
  if (todayCanvasChecksEnabled()) return 'all'
  const observed = observedLearnOwner(ctx, userId)
  const owner = observed === undefined ? await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique() : observed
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
  handler: async (ctx, args) => await withLearnReadBudget(ctx, async ctx => {
    const userId = await requireLearnV2QueryAccess(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses && observedLearnOwner(ctx, userId)?.learnTodayCheckSurfaceVersion) {
      const saved = await readTodayCheckPointers(measurementReadContext(ctx, userId), userId, args.cursor ?? null, args.pointerVersion, { savedOnly: true })
      return !args.cursor && saved.isDone && !saved.checks.length ? pointersDisabled() : saved
    }
    const scope = await todayCanvasScope(ctx, userId)
    if (!scope) return pointersDisabled()
    ctx = measurementReadContext(ctx, userId)
    if (scope === 'pilot') return await readTodayCheckPointers(ctx, userId, args.cursor ?? null, args.pointerVersion, { pilotOnly: true })
    const parsed = await pointerCursorReference(userId, args.cursor ?? null, POINTER_CURSOR_SCOPE)
    if (!parsed) return restartPointers('cursor_invalid')
    const { admissionAfter, admissionThrough, ...continuation } = parsed
    if (continuation.startedAt < Date.now() - 3_600_000) return restartPointers('cursor_expired')
    if (args.cursor && admissionAfter === undefined) return await readTodayCheckPointers(ctx, userId, args.cursor, args.pointerVersion)
    if (!observedLearnOwner(ctx, userId)?.activeTodayAdmissions?.length)
      return await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, { continuation })
    const inventory = await readTodayAdmissionInventory(ctx, userId, { afterRevision: admissionAfter, throughRevision: admissionThrough })
    const active = await readTodayCanvasAdmissions(ctx, userId, inventory.live, args.pointerVersion)
    if (inventory.limited)
      return await pendingAdmissionPointers(userId, active, { ...inventory, inventoryRevision: admissionThrough ?? inventory.inventoryRevision }, continuation)
    return await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, { active, continuation })
  }, { ...pointerReadLimit, checks: [] }),
})

type LiveTodayAdmissions = Awaited<ReturnType<typeof readTodayAdmissionInventory>>['live']
async function readTodayCanvasAdmissions(ctx: QueryCtx, userId: string, admissions: LiveTodayAdmissions, pointerVersion?: typeof LEARN_TODAY_CHECK_POINTER_VERSION) {
  return await Promise.all(admissions.filter(({ entry, paused, row }) => entry.surface === 'canvas' && !paused && isLegacyTeachingAllowed([row.teachingExecutionRef])).map(({ row }) =>
    projectVerifiedTodayCanvasCheckPointer(ctx, userId, row, pointerVersion)))
}

async function pendingAdmissionPointers(userId: string, checks: LearnTodayCheckPointer[], inventory: { lastRevision: number, inventoryRevision?: number },
  continuation: PointerContinuation = { position: null, mainDone: false, savedCursor: null, savedDone: false, pending: [], startedAt: Date.now(), versions: null, versionAfter: null, versionsDone: false }) {
  return { status: checks.length ? 'available' as const : 'unavailable' as const, reasonCode: checks.length ? null : 'pointer_page_budget',
    checks, isDone: false, continueCursor: await sealOwnerCursor(POINTER_CURSOR_SCOPE, userId, JSON.stringify({ ...rememberAdmissions(continuation, checks),
      admissionAfter: inventory.lastRevision, ...(inventory.inventoryRevision !== undefined ? { admissionThrough: inventory.inventoryRevision } : {}) })) }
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
    if (!live.some(({ row, entry, paused }) => !paused && row._id === args.assessmentOpportunityId && entry.revision === args.ledgerRevision && isLegacyTeachingAllowed([row.teachingExecutionRef])))
      return { status: 'unavailable' as const }
    return { status: await transitionTodayAdmission(ctx, userId, { kind: 'present', id: args.assessmentOpportunityId, revision: args.ledgerRevision, afterRevision })
      ? 'recorded' as const : 'unavailable' as const }
  },
}, { status: 'unavailable' as const }, async (ctx, args, result, error) => {
  if (!validPresentation(args.ledgerRevision, args.admissionCursor ?? 0)
    || !todayDeliveryAccessDenied(error) && result?.status !== 'disabled' && result?.status !== 'unavailable') return false
  return await queueTodayDeliveryInterruption(ctx, { opportunityId: args.assessmentOpportunityId, presentationRevision: args.ledgerRevision }, error)
})
export const recordPresentationWithinBudget = pilotInternalMutation({ ...checkPresentation.internal, returns: presentationStatus })
export const recordCheckPresentation = mutation({ ...checkPresentation.public, returns: presentationStatus })

async function currentTodayContent(ctx: QueryCtx, userId: string, session: Doc<'studySessions'>, plan: Doc<'studyPlanRevisions'>, blueprint: Doc<'learnBlueprintRevisions'>) {
  if (session.status !== 'ready' && session.status !== 'in_progress') return null
  const content = session.status === 'in_progress'
    ? await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id).eq('revision', session.startedSessionContentRevision!)).unique()
    : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', userId).eq('studySessionId', session._id)).order('desc').first()
  if (!content || content.status !== 'published'
    || !isLegacyTeachingAllowed([content.teachingExecutionRef])
    || session.status === 'in_progress' && (session.startedSessionContentId !== content._id || session.startedSessionContentRevision !== content.revision)
    || content.studyPlanRevisionId !== plan._id || content.blueprintRevisionId !== blueprint._id || content.objectiveId !== session.primaryObjectiveId) return null
  return content
}

// The projection intentionally verifies current pins again. A stale shell is not a
// to-do item: it remains invisible until the plan/generation path repairs it.
async function selectTodayLesson(ctx: QueryCtx, userId: string, options: {
  verifiedOwner?: true, admissions?: LiveTodayAdmissions, hasMeasurementHistory?: boolean,
} = {}) {
    const { verifiedOwner, admissions = [], hasMeasurementHistory = true } = options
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
    const marker = LEARN_MEASUREMENT_CAPABILITIES.responses ? await potentiallyDeliverablePilot(ctx, userId) : null
    const pilotObjective = marker?.objectiveId
    let pilotHidden = !marker
    if (pilotObjective && !pilotHidden) {
      const pilotSessions: Doc<'studySessions'>[] = []
      for (const status of ['in_progress', 'ready'] as const) {
        const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
          q.eq('userId', userId).eq('status', status).eq('primaryObjectiveId', pilotObjective)).take(MAX_SESSIONS + 1 - pilotSessions.length)
        for (const row of rows) {
          const current = row.hasCompactState ? await getLearnSession(ctx, row._id, legacy) : row
          if (current && current.status === status) pilotSessions.push(current)
        }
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
      if (!isLegacyTeachingAllowed([voidRow.teachingExecutionRef, blueprint.teachingExecutionRef, root.teachingExecutionRef, plan.teachingExecutionRef, session.teachingExecutionRef])) continue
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
      candidates.push({ session, plan, root, voidRow, planRecordRevision: currentPlan.recordRevision, blueprint, objective, record, pilot })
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
  const selected = await selectTodayLesson(ctx, row.userId, { verifiedOwner: true })
  if (selected.status !== 'selected') return false
  const assessment = selected.candidate.pilot?.assessment
  return assessment?.kind === 'check' && assessment.flow === 'today' && assessment.opportunity._id === row._id
}

export async function pilotTodayRouteCoverage(ctx: QueryCtx | MutationCtx, row: Doc<'learnAssessmentOpportunities'>,
  cutoff = row.closeAt, live = false): Promise<'covered' | 'lost' | 'incomplete'> {
  const { userId, openAt } = row
  if (cutoff <= openAt) return 'covered'
  const pilotSessionId = row.contextPins.kind === 'session' ? row.contextPins.studySessionId : row.pilotDeliverySessionId
  if (!pilotSessionId) return 'lost'
  try {
    const legacy = legacyLearnSessionReads(ctx)
    const pilotSession = await getLearnSession(ctx, pilotSessionId, legacy)
    if (!pilotSession || pilotSession.userId !== userId || !['ready', 'in_progress'].includes(pilotSession.status)) return 'lost'
    if (pilotSession.status !== 'in_progress' && pilotSession.scheduledEndAt !== undefined && pilotSession.scheduledEndAt < cutoff - 1) return 'lost'
    const pilotPlan = await ctx.db.get(pilotSession.studyPlanRevisionId)
    const pilotBlueprintId = pilotPlan?.blueprintRevisionId ?? row.blueprintRevisionId
    const pilotRecordRaw = (await getScopedMasteryRecord(ctx, userId, pilotBlueprintId, pilotSession.primaryObjectiveId)).record
    const pilotRecord = pilotRecordRaw && pilotRecordRaw.updatedAt !== undefined && pilotRecordRaw.updatedAt >= cutoff ? null : pilotRecordRaw

    const ledger = await readTodayAdmissionLedger(ctx, userId)
    for (const entry of ledger?.entries ?? []) {
      if (entry.surface !== 'today' || entry.opportunityId === row._id || entry.admittedAt >= cutoff || entry.openAt >= cutoff || entry.closeAt <= openAt) continue
      const nativeSession = await getLearnSession(ctx, entry.studySessionId, legacy)
      if (!nativeSession || nativeSession.userId !== userId || nativeSession._id === pilotSession._id) continue
      const start = Math.max(openAt, entry.admittedAt, nativeSession.scheduledStartAt)
      const end = Math.min(cutoff, entry.closeAt)
      if (start < end && compareTodayCandidates(nativeSession, null, pilotSession, pilotRecord, start, true) < 0) return 'lost'
    }

    const gated = todayAdmissionEnabled()
    const plans = await readTodayPlanSessions(ctx, userId, gated, legacy, true)
    if (plans.status === 'incomplete') return 'incomplete'
    if (plans.status === 'capacity') return 'lost'
    const sessions: Doc<'studySessions'>[] = [...plans.sessions]
    const dedicated: Doc<'studySessions'>[] = []
    let dedicatedOverflow = false
    for (const status of ACTIVE_LEARN_SESSION_STATUSES) {
      if (!dedicatedOverflow) {
        const limit = MAX_LEARN_DEDICATED_CHECKS - dedicated.length + 1
        const checks = await readLearnFixedStatusSessions(ctx, userId, status, limit, legacy)
        if (!checks) return 'incomplete'
        if (checks.length + dedicated.length > MAX_LEARN_DEDICATED_CHECKS) dedicatedOverflow = true
        else dedicated.push(...checks)
      }
    }
    if (!dedicatedOverflow) sessions.push(...dedicated.filter(isDedicatedLearnCheck))
    const marker = await ownerPilotMarker(ctx, userId)
    if (marker && !marker.retirement && marker.objectiveId) {
      const pilotSessions: Doc<'studySessions'>[] = []
      for (const status of ['in_progress', 'ready'] as const) {
        const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
          q.eq('userId', userId).eq('status', status).eq('primaryObjectiveId', marker.objectiveId!)).take(MAX_SESSIONS + 1 - pilotSessions.length)
        for (const s of rows) {
          const current = s.hasCompactState ? await getLearnSession(ctx, s._id, legacy) : s
          if (current && current.status === status) pilotSessions.push(current)
        }
        if (pilotSessions.length > MAX_SESSIONS) break
      }
      if (pilotSessions.length <= MAX_SESSIONS) {
        sessions.push(...pilotSessions.filter(session =>
          session.schedulerVersion !== LEARN_DELAYED_DELIVERY_VERSION || isDedicatedLearnCheck(session)))
      }
    }

    const seen = new Set<string>([String(pilotSession._id)])
    for (const session of sessions) {
      if (seen.has(String(session._id))) continue
      seen.add(String(session._id))
      if (session._creationTime >= cutoff) continue
      let checkOpenAt: number | undefined
      let checkCloseAt: number | undefined
      if (session.assessmentOpportunityId) {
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
          if (await usesTodayAdmission(ctx, check, assignment)) continue
        }
        if (session.assessmentPurpose === 'measurement_delayed') {
          if (!check || check.contextPins.kind === 'session' && check.contextPins.canvas || check.openAt >= cutoff || check.closeAt <= openAt) continue
          if (check.submissionId) {
            const response = await ctx.db.get(check.submissionId)
            if (response && response.userId === userId && response.acceptedAt <= openAt) continue
            checkCloseAt = Math.min(check.closeAt, response?.userId === userId ? response.acceptedAt : check.closeAt)
          } else checkCloseAt = check.closeAt
          checkOpenAt = check.openAt
        }
      }
      const plan = await ctx.db.get(session.studyPlanRevisionId)
      const root = plan && await ctx.db.get(plan.studyPlanId)
      const blueprint = plan?.blueprintRevisionId && await ctx.db.get(plan.blueprintRevisionId)
      const objective = await ctx.db.get(session.primaryObjectiveId)
      const voidRow = plan && await ctx.db.get(plan.learningVoidId)
      const folder = voidRow && await getLiveFolder(ctx, userId, voidRow.folderId)
      const currentPlan = plan && root && await readLearnSessionPlanAuthority(ctx, userId, session, plan, root)
      if (!plan || !root || !blueprint || !objective || !voidRow || !folder || plan.userId !== userId || root.userId !== userId
        || blueprint.userId !== userId || objective.userId !== userId || voidRow.userId !== userId || folder.userId !== userId
        || !currentPlan || blueprint.status !== 'accepted' || plan.blueprintRecordRevision !== blueprint.recordRevision
        || objective.blueprintRevisionId !== blueprint._id) continue
      const inPilot = hasStoredPilotScope(voidRow)
      if (inPilot && (!marker || marker.retirement || marker.folderId !== voidRow.folderId)) continue
      try { await requireActiveBlueprint(ctx, userId, voidRow, blueprint._id) }
      catch (error) {
        if (!(error instanceof LearnBlueprintAuthorityError)) throw error
        continue
      }
      if (inPilot) {
        const content = await currentTodayContent(ctx, userId, session, plan, blueprint)
        if (!content) continue
      }
      const rawRecord = (await getScopedMasteryRecord(ctx, userId, blueprint._id, objective._id)).record
      const record = rawRecord && rawRecord.updatedAt !== undefined && rawRecord.updatedAt >= cutoff ? null : rawRecord
      const start = Math.max(openAt, session._creationTime, checkOpenAt ?? openAt)
      const end = Math.min(cutoff, checkCloseAt ?? cutoff)
      if (start >= end) continue
      const instants = new Set<number>([start, end - 1])
      for (const candidateTime of [
        session.scheduledStartAt,
        session.scheduledEndAt,
        record?.nextReviewAt,
        pilotSession.scheduledStartAt - 1,
        pilotRecord?.nextReviewAt !== undefined ? pilotRecord.nextReviewAt - 1 : undefined,
      ]) {
        if (candidateTime !== undefined && candidateTime >= start && candidateTime < end) instants.add(candidateTime)
      }
      const tz = session.timezone ?? plan.timezone ?? 'UTC'
      const treatInProgress = live && session.status === 'in_progress'
      for (const at of instants) {
        if (!isTodayCandidateSelectableAt(session, tz, at, treatInProgress, true)) continue
        if (compareTodayCandidates(session, record, pilotSession, pilotRecord, at, true) < 0) return 'lost'
      }
    }
    return 'covered'
  } catch (error) {
    if (isLearnReadIncomplete(error)) return 'incomplete'
    throw error
  }
}

const PRIOR_OBJECTIVE_TEACHING_SESSION_LIMIT = 128
const PRIOR_OBJECTIVE_TEACHING_PLAN_LIMIT = 32

async function priorObjectiveTeachingReadOnly(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  session: Doc<'studySessions'>,
): Promise<'returning' | 'unknown' | null> {
  let remaining = PRIOR_OBJECTIVE_TEACHING_SESSION_LIMIT
  const seen = new Set<string>()
  let plan = await ctx.db.get(session.studyPlanRevisionId)
  while (plan) {
    if (plan.userId !== userId || seen.has(plan._id) || seen.size === PRIOR_OBJECTIVE_TEACHING_PLAN_LIMIT) return 'unknown'
    seen.add(plan._id)
    const planId = plan._id
    const rows = await readLearnOrdinaryPlanSessions(ctx, userId, planId, remaining)
    if (rows.length > remaining) return 'unknown'
    remaining -= rows.length
    if (rows.some(row => row._id !== session._id && row.primaryObjectiveId === session.primaryObjectiveId
      && row.assessmentOpportunityId === undefined && row.assessmentPurpose === undefined
      && (row.startedSessionContentId !== undefined || ['in_progress', 'completed'].includes(row.status)))) {
      return 'returning'
    }
    if (plan.changeReason !== 'future_incomplete_reflow' || !plan.parentRevisionId) return null
    plan = await ctx.db.get(plan.parentRevisionId)
  }
  return null
}

export async function canEnrollTodayMeasurementColdCheck(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  args: {
    session: Doc<'studySessions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    plan: Doc<'studyPlanRevisions'>
    learningVoid: Doc<'learningVoids'>
  },
): Promise<boolean> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return false
  const supplied = getFrozenLearnMeasurementProtocol()
  if (!supplied) return false
  const parsedProtocol = learnMeasurementProtocolSchema.safeParse(supplied)
  if (!parsedProtocol.success) return false
  const protocol = parsedProtocol.data

  const { session, blueprint, objective, plan, learningVoid } = args
  const now = Date.now()
  if (now < protocol.enrollmentStartAt || now >= protocol.enrollmentEndAt) return false
  if (!['planned', 'ready'].includes(session.status)) return false
  if (!objective.depth || !objective.assessmentContract || typeof objective.assessmentContract === 'string') return false
  if (!learnTimezoneSchema.safeParse(plan.timezone).success) return false

  ctx = measurementReadContext(ctx, userId)
  const [rootPlan, folder] = await Promise.all([
    ctx.db.get(plan.studyPlanId),
    getLiveFolder(ctx, userId, learningVoid.folderId),
  ])
  if (
    !rootPlan
    || !folder
    || [session, plan, rootPlan, learningVoid, objective, blueprint, folder].some(row => row.userId !== userId)
    || !isLegacyTeachingAllowed([
      session.teachingExecutionRef,
      plan.teachingExecutionRef,
      rootPlan.teachingExecutionRef,
      learningVoid.teachingExecutionRef,
      blueprint.teachingExecutionRef,
    ])
    || plan.learningVoidId !== learningVoid._id
    || blueprint.learningVoidId !== learningVoid._id
    || objective.blueprintRevisionId !== blueprint._id
  ) {
    return false
  }

  const inPilot = hasStoredPilotScope(learningVoid)
  const pilot = inPilot ? await readPilotSpace(ctx, userId, learningVoid._id) : null
  if (inPilot && pilot?.objectiveId !== objective._id) return false
  const pilotSpaceId = pilot?.space._id
  if (pilotSpaceId && await hasRevokedPilotEvidence(ctx, userId, pilotSpaceId)) return false

  const assignmentKey = await privacyDigest([
    'learn-v2.measurement-episode.v1',
    await masteryScopeKey(userId, blueprint._id, objective._id),
    protocol.epoch,
  ])
  const existing = await ctx.db.query('learnMeasurementAssignments')
    .withIndex('by_userId_and_assignmentKey', q => q.eq('userId', userId).eq('assignmentKey', assignmentKey))
    .unique()
  if (existing) {
    return existing.status === 'admitted'
      && existing.pilotSpaceId === pilotSpaceId
      && existing.learningVoidId === learningVoid._id
  }

  const families = await ctx.db.query('learnMeasurementFamilies')
    .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
      q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id))
    .take(7)
  const available = families.filter(row =>
    ['provisional_equivalent', 'empirically_supported'].includes(row.status)
    && row.evidenceStatus === 'available'
    && row.invalidatedAt === undefined)
  if (families.length > 6 || available.length !== 1) return false
  const family = available[0]!
  if (
    family.userId !== userId
    || family.learningVoidId !== learningVoid._id
    || family.objectiveId !== objective._id
    || family.blueprintRevisionId !== blueprint._id
  ) {
    return false
  }

  const items = await ctx.db.query('learnMeasurementItems')
    .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
      q.eq('userId', userId).eq('familyId', family._id).eq('familyRevision', family.revision))
    .take(7)
  if (pilotSpaceId) {
    const prior = await ctx.db.query('learnMeasurementAssignments')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', pilotSpaceId))
      .first()
    const checks = await readPilotSeparationChecks(ctx, userId, pilotSpaceId)
    if (
      checks === 'incomplete'
      || prior
      || checks?.length !== items.length
      || !checks?.length
      || checks.some(check => check.pins.familyId !== family._id)
    ) {
      return false
    }
  }
  else if (items.some(item => isEqualGroupsRenderer(item.generatorVersion))) {
    return false
  }

  const core = items.filter(item => !item.reserve)
  if (items.length > 6 || core.length !== family.coreFormCount || items.length !== family.totalFormCount) return false
  if (
    (family.coreFormCount === 3 && protocol.windows.length !== 2)
    || (family.coreFormCount === 2 && protocol.windows.length !== 1)
  ) {
    return false
  }
  if (new Set(core.map(item => item.responseSpec.kind)).size > 1) return false

  const checkSurface = todayCanvasChecksEnabled() ? TODAY_CANVAS_CHECK_SURFACE : undefined
  const flow = 'v2_today' as const
  const scope: MeasurementScope = {
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    objectiveId: objective._id,
    blueprintRecordRevision: blueprint.recordRevision,
    assessmentContractVersion: objective.assessmentContract.version,
    assessmentContractDigest: await privacyDigest(objective.assessmentContract),
    depth: objective.depth,
    contextPins: {
      kind: 'planned_measurement',
      studyPlanId: rootPlan._id,
      studyPlanRevisionId: plan._id,
      planRevision: plan.revision,
      planRecordRevision: plan.recordRevision ?? 1,
      ...(checkSurface ? { checkSurface } : {}),
    },
  }

  const catalog = await ctx.db.query('learnAssessmentCatalogs')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .unique()
  if (
    !catalog
    || catalog.measurementCapability?.enabled !== true
    || catalog.historyCompleteness !== 'prospective_complete'
    || !catalog.historyBasisVersion
    || !catalog.historyCoverageWatermark
    || !catalog.instrumentationEpoch
    || session._creationTime < catalog.createdAt
  ) {
    return false
  }

  const exposures = await ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', userId).eq('learningVoidId', learningVoid._id))
    .take(65)
  if (
    exposures.length > 64
    || exposures.some(row => row.status === 'unknown' || row.status === 'possible')
    || exposures.some(row => row.status !== 'requested_denied' && row.blueprintRevisionId !== blueprint._id)
    || session.startedSessionContentId !== undefined
    || ['in_progress', 'completed', 'missed'].includes(session.status)
    || exposures.some(row => row.status !== 'requested_denied' && row.objectiveId === objective._id)
  ) {
    return false
  }

  if (checkSurface) {
    if (!await hasAdaptiveExperienceAccess(ctx, userId)) return false
    if (await priorObjectiveTeachingReadOnly(ctx, userId, session) !== null) return false
  }

  const scopeReason = await measurementScopeReason(ctx, userId, scope)
  if (scopeReason) return false
  if (checkSurface) {
    const capacity = await readLearnDedicatedCheckCapacity(ctx, userId, plan)
    if (capacity !== 'available') return false
  }
  const flowReason = await measurementFlowReason(ctx, userId, flow, scope, protocol)
  if (flowReason) return false

  for (const item of core) {
    const caseRow = await ctx.db.get(item.caseId)
    const parsed = learnMeasurementItemPinsSchema.safeParse({
      itemId: item._id,
      itemRevision: item.revision,
      promptDigest: item.promptDigest,
      caseId: item.caseId,
      familyId: item.familyId,
      familyRevision: item.familyRevision,
      formLabel: item.formLabel,
      equivalenceVersion: family.equivalenceVersion,
      noveltyPolicyVersion: caseRow?.identityPolicyVersion,
      scoringSpecId: item.scoringSpecId,
      scoringSpecRevision: item.scoringSpecRevision,
      scoringSpecDigest: item.scoringSpecDigest,
      supportManifestDigest: item.supportManifestDigest,
      publicationValidationId: item.publicationValidationId,
    })
    if (!parsed.success) return false
    const itemReason = await measurementItemReason(ctx, userId, parsed.data, scope, protocol.scoringBinding)
    if (itemReason) return false
    if (await measurementCaseExposed(ctx, userId, parsed.data.caseId)) return false
    if (pilot && caseRow) {
      const exposure = await pilotStimulusExposureStatus(ctx, userId, caseRow.scenarioFingerprint)
      if (exposure !== 'unseen') return false
    }
  }

  const admission = evaluateLearnMeasurementAdmission({
    protocolFrozen: true,
    flowAdmitted: true,
    acceptedT0: true,
    evidenceAvailable: true,
    historyStatus: 'prospectively_unexposed',
    historyBasisVersion: catalog.historyBasisVersion,
    historyCoverageWatermark: catalog.historyCoverageWatermark,
    inventoryNovel: 'yes',
    familyStatus: family.status,
    pinsMatch: true,
  })
  return admission.admitted && admission.reasonCodes.length === 0
}

export async function isPendingMeasurementCheckDelivery(
  ctx: QueryCtx,
  userId: string,
  args: {
    session: Doc<'studySessions'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objective: Doc<'learnObjectives'>
    plan: Doc<'studyPlanRevisions'>
    learningVoid: Doc<'learningVoids'>
  },
): Promise<boolean> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return false
  const { assessment } = await resolveTodayLesson(ctx, userId, args.session)
  if (assessment.kind === 'check') return isMeasurementOnlyPurpose(assessment.opportunity.purpose.kind)
  if (assessment.kind === 'unprepared') {
    return await canEnrollTodayMeasurementColdCheck(ctx, userId, args)
  }
  return false
}

async function projectToday(ctx: QueryCtx, userId: string, admissions: LiveTodayAdmissions = [], hasMeasurementHistory = true) {
    const selected = await selectTodayLesson(ctx, userId, { admissions, hasMeasurementHistory })
    if (selected.status !== 'selected') return selected
    const { candidate, nextScheduledAt } = selected
    if (candidate.session.status === 'blocked' || candidate.session.status === 'generation_failed') {
      const hasDurablePhaseDSessionEvidence = candidate.session.activeBriefSnapshotId !== undefined
        || candidate.session.teachingPurpose !== undefined
        || candidate.session.followUpReason !== undefined
        || candidate.session.workloadTreatment !== undefined
        || candidate.session.readinessSnapshotId !== undefined
        || candidate.session.auditReasonCode === 'attempt_limit_exhausted'
        || candidate.session.auditReasonCode === 'reconciliation_required'
        || candidate.session.auditReasonCode === 'stale_brief_input'
      const phaseDBlockedRetryCheck = !candidate.pilot
        && !isTestOnlyMeasurementSession(candidate.session)
        && (isPhaseDProgressionEnabled('today') || hasDurablePhaseDSessionEvidence)
      let canRetryGeneration = !candidate.pilot
        && !(LEARN_MEASUREMENT_CAPABILITIES.responses && isTestOnlyMeasurementSession(candidate.session))
      if (canRetryGeneration && phaseDBlockedRetryCheck) {
        const { evaluateSessionContentRetryEligibilityForOwner } = await import('./lib/learnV2SessionContentRetryEligibility')
        const eligibility = await evaluateSessionContentRetryEligibilityForOwner(ctx, {
          userId,
          session: candidate.session,
          plan: candidate.plan,
          root: candidate.root,
          learningVoid: candidate.voidRow,
          blueprint: candidate.blueprint,
          primaryObjective: candidate.objective,
          now: Date.now(),
        })
        canRetryGeneration = eligibility.eligible
      }
      return {
        status: 'blocked' as const,
        reason: candidate.session.auditReasonCode ?? 'session_generation_unavailable',
        sessionId: candidate.session._id,
        sessionRevision: candidate.session.revision,
        canRetryGeneration,
        nextScheduledAt,
      }
    }
    if (candidate.session.status === 'planned') return { status: 'pending' as const, sessionId: candidate.session._id, scheduledStartAt: candidate.session.scheduledStartAt, nextScheduledAt }
    const content = candidate.pilot?.content ?? await currentTodayContent(ctx, userId, candidate.session, candidate.plan, candidate.blueprint)
    if (!content) return { status: 'blocked' as const, reason: 'started_content_unavailable', nextScheduledAt }
    const assessment = candidate.pilot?.assessment ?? (await resolveTodayLesson(ctx, userId, candidate.session)).assessment
    if (assessment.kind === 'blocked') return { status: 'blocked' as const, reason: assessment.reasonCode,
      sessionId: candidate.session._id, sessionRevision: candidate.session.revision, canRetryGeneration: false, nextScheduledAt }
    const phaseDEnabled = isPhaseDProgressionEnabled('today')
    const projectedEstimatedMinutes = phaseDEnabled
      ? resolveEffectiveSessionDurationMinutes(candidate.session, candidate.objective)
      : (candidate.objective.estimatedMinutes ?? null)
    if (assessment.kind === 'check') {
      if (phaseDEnabled && !isMeasurementOnlyPurpose(assessment.opportunity.purpose.kind)) {
        const remotePins = assessment.opportunity.contextPins.kind === 'session'
          && assessment.opportunity.contextPins.studySessionId !== candidate.session._id
          ? assessment.opportunity.contextPins
          : null
        const checkSession = remotePins
          ? await getLearnSession(ctx, remotePins.studySessionId)
          : candidate.session
        const checkContent = remotePins
          ? await ctx.db.get(remotePins.sessionContentId)
          : content
        const checkPlan = remotePins
          ? (checkSession ? await ctx.db.get(checkSession.studyPlanRevisionId) : null)
          : candidate.plan
        const checkRoot = remotePins
          ? (checkPlan ? await ctx.db.get(checkPlan.studyPlanId) : null)
          : candidate.root
        const checkVoid = remotePins
          ? (checkPlan ? await ctx.db.get(checkPlan.learningVoidId) : null)
          : candidate.voidRow
        const checkBlueprint = remotePins
          ? (checkPlan?.blueprintRevisionId ? await ctx.db.get(checkPlan.blueprintRevisionId) : null)
          : candidate.blueprint
        const checkObjective = remotePins
          ? (checkSession ? await ctx.db.get(checkSession.primaryObjectiveId) : null)
          : candidate.objective
        if (
          !checkSession || !checkContent || !checkPlan || !checkRoot || !checkVoid || !checkBlueprint || !checkObjective
          || checkSession.userId !== userId || checkContent.userId !== userId || checkPlan.userId !== userId
          || checkRoot.userId !== userId || checkVoid.userId !== userId || checkBlueprint.userId !== userId
          || checkObjective.userId !== userId || checkObjective.blueprintRevisionId !== checkBlueprint._id
        ) {
          return {
            status: 'blocked' as const,
            reason: 'content_evidence_unavailable',
            sessionId: candidate.session._id,
            sessionRevision: candidate.session.revision,
            canRetryGeneration: false as const,
            nextScheduledAt,
          }
        }
        if (checkSession.status === 'ready') {
          const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
            flow: assessment.flow === 'canvas' ? 'canvas' : 'today',
            learningVoid: checkVoid,
            blueprintRevision: checkBlueprint,
            studyPlan: checkRoot,
            studyPlanRevision: checkPlan,
            studySession: checkSession,
            primaryObjective: checkObjective,
            sessionContent: checkContent,
            expectedTeachingExecutionRef: checkSession.teachingExecutionRef,
          })
          if (admission.status === 'blocked') {
            return {
              ...admission.block,
              reason: admission.block.code,
              sessionId: candidate.session._id,
              sessionRevision: candidate.session.revision,
              nextScheduledAt,
            }
          }
        }
        else if (checkSession.status === 'in_progress') {
          if (!await isAdmittedSessionContinuationValid(ctx, userId, {
            learningVoid: checkVoid,
            blueprintRevision: checkBlueprint,
            studyPlan: checkRoot,
            studyPlanRevision: checkPlan,
            studySession: checkSession,
            sessionContent: checkContent,
          })) {
            return {
              status: 'blocked' as const,
              reason: 'content_evidence_unavailable',
              sessionId: candidate.session._id,
              sessionRevision: candidate.session.revision,
              canRetryGeneration: false as const,
              nextScheduledAt,
            }
          }
        }
      }
      const phaseFLearningVoid: { readonly learningVoidId?: Id<'learningVoids'> } = !candidate.pilot && (
        HAS_M4_PHASE_F_CAPABILITIES
        || isPhaseFNextMovePlannerEnabled()
        || isPhaseFMilestoneSequencingExperimentEnabled()
        || LEARN_MEASUREMENT_CAPABILITIES.responses
      )
        ? { learningVoidId: candidate.voidRow._id }
        : {}
      return { status: 'ready' as const, ...phaseFLearningVoid, sessionId: candidate.session._id, sessionRevision: candidate.session.revision,
        scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null,
        timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning',
        objective: { id: candidate.objective._id, title: candidate.pilot ? PILOT_SPACE_TITLE : candidate.objective.title, capability: candidate.pilot ? null : candidate.objective.capability ?? null, estimatedMinutes: projectedEstimatedMinutes },
        mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null },
        content: { id: content._id, revision: content.revision, assessmentRubricVersion: null },
        plan: { revisionId: candidate.plan._id, recordRevision: candidate.planRecordRevision!, blueprintRevisionId: candidate.blueprint._id, blueprintRecordRevision: candidate.blueprint.recordRevision },
        assessment: todayAssessmentSummary(assessment), nextScheduledAt }
    }
    if (!candidate.pilot) {
      if (
        !await areContentManifestPublicSourcesLive(ctx, userId, content, candidate.voidRow._id, {
          blueprint: candidate.blueprint,
          learningVoid: candidate.voidRow,
        })
      ) {
        return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
      }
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
          if (await isDownstreamPublicSourceWithdrawn(ctx, source, identity ?? undefined, { learningVoid: candidate.voidRow })) {
            return { status: 'blocked' as const, reason: 'content_evidence_unavailable', nextScheduledAt }
          }
        }
      }
    }
    if (!Number.isSafeInteger(candidate.planRecordRevision)) return { status: 'blocked' as const, reason: 'plan_revision_unavailable', nextScheduledAt }
    const pendingColdCheck = phaseDEnabled
      && assessment.kind === 'unprepared'
      && await canEnrollTodayMeasurementColdCheck(ctx, userId, {
        session: candidate.session,
        blueprint: candidate.blueprint,
        objective: candidate.objective,
        plan: candidate.plan,
        learningVoid: candidate.voidRow,
      })
    if (phaseDEnabled && !pendingColdCheck) {
      if (candidate.session.status === 'ready') {
        const admission = await evaluateSessionAdmissionForOwner(ctx, userId, {
          flow: 'today',
          learningVoid: candidate.voidRow,
          blueprintRevision: candidate.blueprint,
          studyPlan: candidate.root,
          studyPlanRevision: candidate.plan,
          studySession: candidate.session,
          primaryObjective: candidate.objective,
          sessionContent: content,
          expectedTeachingExecutionRef: candidate.session.teachingExecutionRef,
        })
        if (admission.status === 'blocked') {
          return {
            ...admission.block,
            reason: admission.block.code,
            sessionId: candidate.session._id,
            sessionRevision: candidate.session.revision,
            nextScheduledAt,
          }
        }
      }
      else if (candidate.session.status === 'in_progress') {
        if (!await isAdmittedSessionContinuationValid(ctx, userId, {
          learningVoid: candidate.voidRow,
          blueprintRevision: candidate.blueprint,
          studyPlan: candidate.root,
          studyPlanRevision: candidate.plan,
          studySession: candidate.session,
          sessionContent: content,
        })) {
          return {
            status: 'blocked' as const,
            reason: 'content_evidence_unavailable',
            sessionId: candidate.session._id,
            sessionRevision: candidate.session.revision,
            canRetryGeneration: false as const,
            nextScheduledAt,
          }
        }
      }
    }
    const phaseDV2Status = isPhaseDTeachingRuntimeActive() && content.contentVersion === LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION
      ? { sessionStatus: candidate.session.status }
      : {}
    const phaseFLearningVoid: { readonly learningVoidId?: Id<'learningVoids'> } = !candidate.pilot && (
      HAS_M4_PHASE_F_CAPABILITIES
      || isPhaseFNextMovePlannerEnabled()
      || isPhaseFMilestoneSequencingExperimentEnabled()
      || LEARN_MEASUREMENT_CAPABILITIES.responses
    )
      ? { learningVoidId: candidate.voidRow._id }
      : {}
    return { status: 'ready' as const, ...phaseFLearningVoid, sessionId: candidate.session._id, sessionRevision: candidate.session.revision, ...phaseDV2Status, scheduledStartAt: candidate.session.scheduledStartAt, scheduledEndAt: candidate.session.scheduledEndAt ?? null, timezone: candidate.session.timezone ?? candidate.plan.timezone ?? 'UTC', placementKind: candidate.session.placementKind ?? 'learning', objective: { id: candidate.objective._id, title: candidate.pilot ? PILOT_SPACE_TITLE : candidate.objective.title, capability: candidate.pilot ? null : candidate.objective.capability ?? null, estimatedMinutes: projectedEstimatedMinutes }, mastery: { state: candidate.record?.state ?? 'unseen', nextReviewAt: candidate.record?.nextReviewAt ?? null }, content: { id: content._id, revision: content.revision, assessmentRubricVersion: (() => { try { return JSON.parse(content.assessmentRubricSnapshot ?? '{}').version ?? null } catch (error) {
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

export type TodayAdvisoryConceptReviewItem = Readonly<{
  clockId: Id<'learnReviewClocks'>
  targetKey: string
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  conceptLabel: string
  dueAtUtcMs: number
  lastReviewAtUtcMs: number | null
  retrievabilityAtNow: number | null
  advisoryOnly: true
  grantsMasteryCredit: false
}>

export type TodayAdvisoryConceptReviewLane = Readonly<{
  status: 'advisory' | 'subordinated' | 'empty'
  subordinatedTo: 'phase_c_admitted_check' | 'phase_c_check' | 'retained_obligation' | null
  suppressedPhaseCAssignmentCount: number
  items: readonly TodayAdvisoryConceptReviewItem[]
}>

type TodayProjection = (ProjectedToday | ReadyTodayWithPlanCapacity) & {
  admittedChecks?: ReturnType<typeof projectAdmission>[]
  admittedChecksContinuation?: number
  planRoute?: string
  planIncomplete?: true
  advisoryConceptReviews?: TodayAdvisoryConceptReviewLane
}
type TodayResult = TodayProjection | (TodayProjection & { checkPointers: Awaited<ReturnType<typeof readTodayCheckPointers>> })

const ADVISORY_CONCEPT_REVIEW_LIMIT = 10
const ADVISORY_MAPPINGS_PER_CLOCK_LIMIT = 16
const ADVISORY_ASSIGNMENTS_PER_OBJECTIVE_LIMIT = 16

function isFsrsTodayAdvisoryEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.fsrsReviewClock
}

function primaryTodaySubordinationReason(
  primaryToday: ProjectedToday | undefined,
  serverNowUtcMs: number,
  hasAdmittedChecks: boolean,
): 'phase_c_admitted_check' | 'phase_c_check' | 'retained_obligation' | null {
  if (hasAdmittedChecks) return 'phase_c_admitted_check'
  if (!primaryToday || primaryToday.status !== 'ready') return null
  if ('assessment' in primaryToday && primaryToday.assessment?.kind === 'check') {
    return 'phase_c_check'
  }
  if (primaryToday.placementKind === 'retained_review') {
    return 'retained_obligation'
  }
  if (
    primaryToday.mastery.state === 'needs_review'
    || (primaryToday.mastery.nextReviewAt !== null && primaryToday.mastery.nextReviewAt <= serverNowUtcMs)
  ) {
    return 'retained_obligation'
  }
  return null
}

/**
 * Advisory FSRS-7 `concept_assessment` due lane for Today (#475).
 * Strictly subordinated to Phase C delayed checks, enrolled Phase C cold /
 * day-7 / day-30 assignments, and retained obligations. Never touches
 * `masteryRecords.nextReviewAt` and performs zero reads when disabled.
 */
export async function readTodayAdvisoryConceptReviewLane(
  ctx: QueryCtx,
  userId: string,
  options: {
    serverNowUtcMs?: number
    primaryToday?: ProjectedToday
    hasAdmittedChecks?: boolean
    limit?: number
  } = {},
): Promise<TodayAdvisoryConceptReviewLane> {
  if (!isFsrsTodayAdvisoryEnabled()) {
    return {
      status: 'empty',
      subordinatedTo: null,
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    }
  }

  const serverNowUtcMs = options.serverNowUtcMs ?? Date.now()
  const subordinatedTo = primaryTodaySubordinationReason(
    options.primaryToday,
    serverNowUtcMs,
    options.hasAdmittedChecks === true,
  )
  if (subordinatedTo !== null) {
    return {
      status: 'subordinated',
      subordinatedTo,
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    }
  }

  const limit = Math.max(1, Math.min(options.limit ?? ADVISORY_CONCEPT_REVIEW_LIMIT, ADVISORY_CONCEPT_REVIEW_LIMIT))
  const candidateLimit = Math.min(
    limit * 3,
    LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxDueCandidatesPerLane,
  )
  const dueClocks = await listDueReviewClocksForUserInTx(ctx, userId, {
    evidenceKind: 'concept_assessment',
    serverNowUtcMs,
    limit: candidateLimit,
  })

  if (dueClocks.length === 0) {
    return {
      status: 'empty',
      subordinatedTo: null,
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    }
  }

  const objectiveAssignmentsCache = new Map<string, { rows: Doc<'learnMeasurementAssignments'>[], truncated: boolean }>()
  const items: TodayAdvisoryConceptReviewItem[] = []
  let suppressedPhaseCAssignmentCount = 0
  let suppressedRetainedCount = 0

  for (const clock of dueClocks) {
    if (items.length >= limit) break
    if (!clock.conceptId || !clock.capabilityId || clock.dueAtUtcMs === null) continue
    const concept = await ctx.db.get(clock.conceptId)
    if (!concept || concept.userId !== userId || concept.status !== 'active') continue

    const mappings = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q
          .eq('userId', userId)
          .eq('conceptId', clock.conceptId!)
          .eq('capabilityId', clock.capabilityId!)
          .eq('state', 'approved'),
      )
      .take(ADVISORY_MAPPINGS_PER_CLOCK_LIMIT + 1)

    // Fail closed if the mapping set is truncated so an enrolled Phase C
    // assignment or retained obligation on an unseen mapping cannot be bypassed.
    if (mappings.length > ADVISORY_MAPPINGS_PER_CLOCK_LIMIT) {
      suppressedPhaseCAssignmentCount++
      continue
    }

    let blockedByPhaseCAssignment = false
    let blockedByRetained = false

    for (const mapping of mappings) {
      if (mapping.relation !== 'exact' || !mapping.blueprintRevisionId || !mapping.objectiveId) {
        continue
      }

      const objectiveKey = `${mapping.blueprintRevisionId}:${mapping.objectiveId}`
      let cached = objectiveAssignmentsCache.get(objectiveKey)
      if (!cached) {
        const fetched = await ctx.db
          .query('learnMeasurementAssignments')
          .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
            q
              .eq('userId', userId)
              .eq('blueprintRevisionId', mapping.blueprintRevisionId!)
              .eq('objectiveId', mapping.objectiveId!),
          )
          .take(ADVISORY_ASSIGNMENTS_PER_OBJECTIVE_LIMIT + 1)
        cached = {
          rows: fetched,
          truncated: fetched.length > ADVISORY_ASSIGNMENTS_PER_OBJECTIVE_LIMIT,
        }
        objectiveAssignmentsCache.set(objectiveKey, cached)
      }

      if (cached.truncated || cached.rows.some(assignment => assignment.status === 'admitted')) {
        blockedByPhaseCAssignment = true
        break
      }

      const scoped = await getScopedMasteryRecord(
        ctx,
        userId,
        mapping.blueprintRevisionId,
        mapping.objectiveId,
      )
      if (
        scoped.record
        && (
          scoped.record.state === 'needs_review'
          || (scoped.record.nextReviewAt !== undefined && scoped.record.nextReviewAt <= serverNowUtcMs)
        )
      ) {
        blockedByRetained = true
        break
      }
    }

    if (blockedByPhaseCAssignment) {
      suppressedPhaseCAssignmentCount++
      continue
    }
    if (blockedByRetained) {
      suppressedRetainedCount++
      continue
    }

    const retrievabilityAtNow = computeClockRetrievabilityAt(clock, serverNowUtcMs)
    items.push({
      clockId: clock._id,
      targetKey: clock.targetKey,
      conceptId: clock.conceptId,
      capabilityId: clock.capabilityId,
      conceptLabel: concept.label,
      dueAtUtcMs: clock.dueAtUtcMs,
      lastReviewAtUtcMs: clock.lastReviewAtUtcMs,
      retrievabilityAtNow,
      advisoryOnly: true,
      grantsMasteryCredit: false,
    })
  }

  if (items.length > 0) {
    return {
      status: 'advisory',
      subordinatedTo: null,
      suppressedPhaseCAssignmentCount,
      items,
    }
  }
  if (suppressedPhaseCAssignmentCount > 0) {
    return {
      status: 'subordinated',
      subordinatedTo: 'phase_c_check',
      suppressedPhaseCAssignmentCount,
      items: [],
    }
  }
  if (suppressedRetainedCount > 0) {
    return {
      status: 'subordinated',
      subordinatedTo: 'retained_obligation',
      suppressedPhaseCAssignmentCount: 0,
      items: [],
    }
  }
  return {
    status: 'empty',
    subordinatedTo: null,
    suppressedPhaseCAssignmentCount: 0,
    items: [],
  }
}

export const getToday = query({
  args: { pointerVersion: v.optional(v.literal(LEARN_TODAY_CHECK_POINTER_VERSION)), admissionCursor: v.optional(v.number()) },
  handler: async (ctx, args): Promise<TodayResult> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
      const userId = await requireLearnV2QueryAccess(ctx)
      const today = await projectToday(ctx, userId)
      if (!observedLearnOwner(ctx, userId)?.learnTodayCheckSurfaceVersion) {
        if (!isFsrsTodayAdvisoryEnabled()) return today
        return {
          ...today,
          advisoryConceptReviews: await readTodayAdvisoryConceptReviewLane(ctx, userId, { primaryToday: today }),
        }
      }
      const checkPointers = await withLearnReadBudget(measurementReadContext(ctx, userId), async ctx =>
        await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, { savedOnly: true }), { ...pointerReadLimit, checks: [] })
      const advisory = isFsrsTodayAdvisoryEnabled()
        ? {
            advisoryConceptReviews: await readTodayAdvisoryConceptReviewLane(ctx, userId, {
              primaryToday: today,
              hasAdmittedChecks: checkPointers.checks.length > 0 || !checkPointers.isDone,
            }),
          }
        : {}
      return checkPointers.isDone && !checkPointers.checks.length ? { ...today, ...advisory } : { ...today, ...advisory, checkPointers }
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
        : plan?.status === 'incomplete'
          ? { ...today, planIncomplete: true }
          : today
      const rows = { ...(admittedChecks.length ? { admittedChecks } : {}), ...(limited ? { admittedChecksContinuation: lastRevision } : {}) }
      const scope = await todayCanvasScope(ctx, userId).catch(error => {
        if (!isLearnReadIncomplete(error)) throw error
        return limited ? 'all' as const : null
      })
      const withAdvisory = async (
        baseResult: TodayResult,
        checkPointers?: Awaited<ReturnType<typeof readTodayCheckPointers>>,
      ): Promise<TodayResult> => {
        if (!isFsrsTodayAdvisoryEnabled()) return baseResult
        const advisoryConceptReviews = await readTodayAdvisoryConceptReviewLane(ctx, userId, {
          primaryToday: today,
          hasAdmittedChecks: admittedChecks.length > 0
            || canvas.length > 0
            || live.length > 0
            || limited
            || (checkPointers !== undefined && (checkPointers.checks.length > 0 || !checkPointers.isDone)),
        }).catch(error => {
          if (!isLearnReadIncomplete(error)) throw error
          return undefined
        })
        return advisoryConceptReviews ? { ...baseResult, advisoryConceptReviews } : baseResult
      }
      if (!canvas.length && !scope) return await withAdvisory({ ...projection, ...rows })
      if (scope === 'pilot' && !canvas.length) {
        const checkPointers = await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, { pilotOnly: true })
        return await withAdvisory({ ...projection, ...rows, checkPointers }, checkPointers)
      }
      if (limited) {
        const checkPointers = await pendingAdmissionPointers(userId, canvas, inventory)
        return await withAdvisory({ ...projection, ...rows, checkPointers }, checkPointers)
      }
      const checkPointers = remainingPrivacyReadBudget(ctx) >= POINTER_READ_RESERVE + POINTER_VERSION_PAGE * POINTER_PHASES.length * POINTER_PURPOSES.length + POINTER_DISCOVERY_RESERVE + 6
        ? await readTodayCheckPointers(ctx, userId, null, args.pointerVersion, { active: canvas })
        : canvas.length ? await pointerPage(userId, canvas, rememberAdmissions({
          position: null, mainDone: false, savedCursor: null, savedDone: false, pending: [], startedAt: Date.now(), versions: null, versionAfter: null, versionsDone: false,
        }, canvas))
          : { ...pointerReadLimit, checks: [] }
      return await withAdvisory({ ...projection, ...rows, checkPointers }, checkPointers)
    }, todayReadLimit)
  },
})
