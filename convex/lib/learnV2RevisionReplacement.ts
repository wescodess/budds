import { ConvexError } from 'convex/values'
import {
  LEARN_V2_OPEN_APPLICATION_VERSION,
  LEARN_V2_TERMINAL_ASSESSMENT_PHASES,
  type LearnOpenIndependentApplicationResult,
  type LearnTerminalDisposition,
} from '../../shared/learn-v2-assistance'
import {
  LEARN_V2_PREREQUISITE_READINESS_VERSION,
  learnReadinessAdmissionSnapshotSchema,
  type LearnPrerequisiteAdmissionEnvelope,
} from '../../shared/learn-v2-prerequisites'
import {
  LEARN_PROGRESSION_STORAGE_LIMITS,
  LEARN_V2_REVISION_REPLACEMENT_VERSION,
} from '../../shared/learn-v2-progression-storage-manifest'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from '../../shared/learn-v2-scheduling'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { LEARN_DELAYED_DELIVERY_VERSION, MAX_LEARN_DEDICATED_CHECKS, readLearnOrdinaryPlanSessions } from './learnV2FixedChecks'
import { hasStoredPilotScope, isRetiringPilot, withStoredPilotMembership } from './learnV2PilotBoundary'
import { patchLearnSession, projectLearnSessionState } from './learnV2SessionStates'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { MAX_TODAY_ADMISSIONS, readTodayAdmissionLedger } from './learnV2TodayAdmission'

type DatabaseCtx = MutationCtx | QueryCtx

const MAX_GUARD_SESSION_SCAN = 600
const MAX_GUARD_CARRIED_ANCESTORS_READ = 8
const MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ = 16
const MAX_GUARD_OPPORTUNITIES_READ = 128
const MAX_GUARD_JOBS_PER_BUCKET_READ = 64
const MAX_GUARD_ASSIGNMENTS_READ = 64
const MAX_GUARD_PLAN_PINS_READ = 64
const MAX_HISTORY_BLUEPRINTS_READ = 32
const MAX_HISTORY_PLANS_READ = 16
const MAX_HISTORY_ATTEMPTS_PER_BLUEPRINT_READ = 64
const ACTIVE_GENERATION_JOB_STATUSES = ['queued', 'leased', 'running', 'awaiting_approval'] as const
const ACTIVE_SCORING_JOB_STATUSES = ['queued', 'leased', 'running', 'awaiting_approval', 'blocked'] as const
const SCORING_JOB_TYPES = ['mastery_scoring', 'calibration_scoring', 'sealed_response_scoring'] as const
type ScoringJobType = (typeof SCORING_JOB_TYPES)[number]

function isScoringJobType(type: string): type is ScoringJobType {
  return type === 'mastery_scoring' || type === 'calibration_scoring' || type === 'sealed_response_scoring'
}
const TERMINAL_OPPORTUNITY_PHASES = new Set<Doc<'learnAssessmentOpportunities'>['phase']>(LEARN_V2_TERMINAL_ASSESSMENT_PHASES)
const ACTIVE_OPPORTUNITY_PHASE_REASONS: Partial<Record<Doc<'learnAssessmentOpportunities'>['phase'], string>> = {
  test_open: 'active_assessment_open',
  submitted_sealed: 'active_sealed_submission',
  scoring_pending: 'active_scoring_pending',
  retryable_failure: 'active_retryable_scoring_failure',
  reconciliation_required: 'active_ambiguous_scoring_outcome',
}
const RETIREABLE_UNSTARTED_SESSION_STATUSES = new Set<Doc<'studySessions'>['status']>([
  'planned',
  'ready',
  'blocked',
  'generation_failed',
  'needs_reschedule',
])

export type RevisionReplacementKind = 'blueprint_replacement' | 'plan_reflow'
export type ReplacementGuardEventKind = Doc<'learnVoidReplacementGuards'>['lastEventKind']
export type ProtectedWorkKind = Doc<'learnProtectedWorkLinks'>['workKind']
export type EarnedObligationKind = Doc<'learnEarnedObligations'>['obligationKind']

export type RevisionReplacementBlockerReference =
  | {
    kind: 'protected_work'
    linkId: Id<'learnProtectedWorkLinks'>
    workKind: ProtectedWorkKind
    studySessionId?: Id<'studySessions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    scoringJobId?: Id<'learnJobs'>
  }
  | {
    kind: 'earned_obligation'
    obligationId: Id<'learnEarnedObligations'>
    obligationKind: EarnedObligationKind
    status: 'earned_unmaterialized' | 'materialized'
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    assignmentId?: Id<'learnMeasurementAssignments'>
  }
  | {
    kind: 'live_session'
    studySessionId: Id<'studySessions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    status: Doc<'studySessions'>['status']
  }
  | {
    kind: 'assessment_opportunity'
    assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    phase: Doc<'learnAssessmentOpportunities'>['phase']
    purposeKind: Doc<'learnAssessmentOpportunities'>['purpose']['kind']
    studySessionId?: Id<'studySessions'>
    submissionId?: Id<'learnResponses'>
  }
  | {
    kind: 'scoring_job'
    scoringJobId: Id<'learnJobs'>
    jobType: ScoringJobType
    status: Doc<'learnJobs'>['status']
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
  }
  | {
    kind: 'measurement_assignment'
    assignmentId: Id<'learnMeasurementAssignments'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    horizon: 'cold' | 'day7' | 'day30'
  }
  | {
    kind: 'plan_work_pin'
    pinId: Id<'learnPlanWorkPins'>
    studySessionId?: Id<'studySessions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  }
  | {
    kind: 'today_admission'
    assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
    studySessionId: Id<'studySessions'>
  }

export type RevisionReplacementDecision =
  | {
    status: 'allowed'
    policyVersion: typeof LEARN_V2_REVISION_REPLACEMENT_VERSION
    learningVoidId: Id<'learningVoids'>
    replacementKind: RevisionReplacementKind
    guardRevision: number
    reasonCodes: []
    blockingReferences: []
  }
  | {
    status: 'blocked'
    code: 'revision_replacement_deferred'
    policyVersion: typeof LEARN_V2_REVISION_REPLACEMENT_VERSION
    learningVoidId: Id<'learningVoids'>
    replacementKind: RevisionReplacementKind
    guardRevision: number | null
    reasonCodes: string[]
    blockingReferences: RevisionReplacementBlockerReference[]
  }

export type PhaseDProgressionUnavailable = {
  status: 'unavailable'
  policyVersion: string
  reasonCode: 'phase_d_progression_disabled'
}

// Authoritative default-off gate for Phase D progression capabilities.
// Matches D1's master kill-switch: phaseDAdmission gates ALL surfaces, and
// Canvas additionally requires phaseDCanvasAdmission.
export function isPhaseDProgressionEnabled(flow: 'today' | 'canvas' = 'today'): boolean {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return false
  if (LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission !== true) return false
  return flow === 'canvas'
    ? LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === true
    : true
}

export function isAnyPhaseDProgressionEnabled(): boolean {
  return isPhaseDProgressionEnabled('today') || isPhaseDProgressionEnabled('canvas')
}

export function isLivePhaseDSessionContentProviderEnabled(): boolean {
  return process.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED === 'true'
}

// Guard activation is sticky for any Void that already recorded Phase D progression state
// so rollback (disabling phaseDAdmission) never exposes in-flight work to unguarded swaps,
// while leaving baseline default-off Voids with zero extra reads or writes.
export function isRevisionReplacementGuardActive(
  learningVoid: Pick<Doc<'learningVoids'>, 'hasProgressionRecords' | 'replacementGuardRevision'>,
): boolean {
  return isPhaseDProgressionEnabled('today')
    || learningVoid.hasProgressionRecords === true
    || learningVoid.replacementGuardRevision !== undefined
}

function canonicalHandoffJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalHandoffJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().filter(key => record[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonicalHandoffJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function sha256HandoffHex(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export async function hashRevisionHandoffIdempotencyKey(
  command: RevisionReplacementKind,
  idempotencyKey: string,
): Promise<string> {
  return await sha256HandoffHex(`learn-v2.revision-handoff-key:${command}:${idempotencyKey}`)
}

export async function digestRevisionHandoffRequest(payload: Record<string, unknown>): Promise<string> {
  return await sha256HandoffHex(canonicalHandoffJson(payload))
}

export function buildRevisionReplacementDeferredDecision(input: {
  learningVoidId: Id<'learningVoids'>
  replacementKind: RevisionReplacementKind
  guardRevision: number | null
  reasonCodes: string[]
  blockingReferences?: RevisionReplacementBlockerReference[]
}): Extract<RevisionReplacementDecision, { status: 'blocked' }> {
  return {
    status: 'blocked',
    code: 'revision_replacement_deferred',
    policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
    learningVoidId: input.learningVoidId,
    replacementKind: input.replacementKind,
    guardRevision: input.guardRevision,
    reasonCodes: [...new Set(input.reasonCodes)].sort(),
    blockingReferences: input.blockingReferences ?? [],
  }
}

export function throwDirectSupersessionBlocked(
  learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'replacementGuardRevision'>,
  extraReasonCodes: string[] = [],
  blockingReferences: RevisionReplacementBlockerReference[] = [],
): never {
  throw new ConvexError(buildRevisionReplacementDeferredDecision({
    learningVoidId: learningVoid._id,
    replacementKind: 'blueprint_replacement',
    guardRevision: learningVoid.replacementGuardRevision ?? null,
    reasonCodes: ['direct_supersession_forbidden', ...extraReasonCodes],
    blockingReferences,
  }))
}

export function resolvePhaseDAdmissionGate(flow: 'today' | 'canvas' = 'today'):
  | { status: 'enabled' }
  | Extract<LearnPrerequisiteAdmissionEnvelope, { status: 'unavailable' }> {
  if (isPhaseDProgressionEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    predicateVersion: LEARN_V2_PREREQUISITE_READINESS_VERSION,
    reasonCode: 'phase_d_progression_disabled',
    canRetryGeneration: false,
  }
}

export function resolvePhaseDHandoffGate(flow: 'today' | 'canvas' = 'today'):
  | { status: 'enabled' }
  | PhaseDProgressionUnavailable {
  if (isPhaseDProgressionEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
    reasonCode: 'phase_d_progression_disabled',
  }
}

export function resolvePhaseDWorkloadGate(flow: 'today' | 'canvas' = 'today'):
  | { status: 'enabled' }
  | PhaseDProgressionUnavailable {
  if (isPhaseDProgressionEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    reasonCode: 'phase_d_progression_disabled',
  }
}

export function resolvePhaseDCleanApplicationGate(
  studySessionId: Id<'studySessions'>,
  flow: 'today' | 'canvas' = 'today',
):
  | { status: 'enabled' }
  | Extract<LearnOpenIndependentApplicationResult, { status: 'unavailable' }> {
  if (isPhaseDProgressionEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    version: LEARN_V2_OPEN_APPLICATION_VERSION,
    studySessionId,
    code: 'phase_d_progression_disabled',
    reasonCodes: ['phase_d_progression_disabled'],
  }
}

async function markOwnerHasProgressionRecords(ctx: MutationCtx, userId: string) {
  const user = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (user && !user.hasProgressionRecords) {
    await ctx.db.patch(user._id, { hasProgressionRecords: true })
  }
}

async function requireOwnedVoid(ctx: DatabaseCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) {
    throw new Error('Learning Void is not owned by the authenticated user')
  }
  return learningVoid
}

function assertTeachingEpochPinMatchesParent(
  pin: LearnTeachingExecutionRef | undefined,
  parentRef: LearnTeachingExecutionRef | undefined,
  label: string,
) {
  if (!pin && !parentRef) return
  if (!pin || !parentRef) {
    throw new Error(`${label} requires symmetric teachingEpochPin and parent teachingExecutionRef`)
  }
  if (
    pin.version !== parentRef.version
    || pin.kind !== parentRef.kind
    || pin.epochId !== parentRef.epochId
    || pin.digest !== parentRef.digest
  ) {
    throw new Error(`${label} teachingEpochPin does not match parent teachingExecutionRef`)
  }
}

async function requireScopedBlueprintRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  label: string,
) {
  const revision = await ctx.db.get(blueprintRevisionId)
  if (!revision || revision.userId !== userId || revision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} blueprint revision does not belong to the owned Learning Void`)
  }
  return revision
}

async function requireScopedStudyPlan(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studyPlanId: Id<'studyPlans'>,
  label: string,
) {
  const plan = await ctx.db.get(studyPlanId)
  if (!plan || plan.userId !== userId || plan.learningVoidId !== learningVoidId) {
    throw new Error(`${label} study plan does not belong to the owned Learning Void`)
  }
  return plan
}

async function requireScopedStudyPlanRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studyPlanRevisionId: Id<'studyPlanRevisions'>,
  label: string,
  expected?: {
    studyPlanId?: Id<'studyPlans'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  },
) {
  const planRevision = await ctx.db.get(studyPlanRevisionId)
  if (!planRevision || planRevision.userId !== userId || planRevision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} study plan revision does not belong to the owned Learning Void`)
  }
  if (expected?.studyPlanId && planRevision.studyPlanId !== expected.studyPlanId) {
    throw new Error(`${label} study plan revision does not belong to the scoped study plan`)
  }
  if (
    expected?.blueprintRevisionId
    && planRevision.blueprintRevisionId !== undefined
    && planRevision.blueprintRevisionId !== expected.blueprintRevisionId
  ) {
    throw new Error(`${label} study plan revision does not belong to the scoped blueprint revision`)
  }
  return planRevision
}

async function requireScopedStudySession(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studySessionId: Id<'studySessions'>,
  label: string,
  expected?: {
    studyPlanId?: Id<'studyPlans'>
    studyPlanRevisionId?: Id<'studyPlanRevisions'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    primaryObjectiveId?: Id<'learnObjectives'>
  },
) {
  const session = await ctx.db.get(studySessionId)
  if (!session || session.userId !== userId) {
    throw new Error(`${label} study session is not owned by the authenticated user`)
  }
  if (expected?.studyPlanRevisionId && session.studyPlanRevisionId !== expected.studyPlanRevisionId) {
    throw new Error(`${label} study session does not belong to the scoped study plan revision`)
  }
  if (expected?.primaryObjectiveId && session.primaryObjectiveId !== expected.primaryObjectiveId) {
    throw new Error(`${label} study session does not match the scoped primary objective`)
  }
  const planRevision = await requireScopedStudyPlanRevision(
    ctx,
    userId,
    learningVoidId,
    session.studyPlanRevisionId,
    `${label} session`,
    {
      studyPlanId: expected?.studyPlanId,
      blueprintRevisionId: expected?.blueprintRevisionId,
    },
  )
  return { session, planRevision }
}

async function requireScopedAssessmentOpportunity(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  assessmentOpportunityId: Id<'learnAssessmentOpportunities'>,
  label: string,
  expected?: {
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    objectiveId?: Id<'learnObjectives'>
  },
) {
  const opportunity = await ctx.db.get(assessmentOpportunityId)
  if (
    !opportunity
    || opportunity.userId !== userId
    || opportunity.learningVoidId !== learningVoidId
  ) {
    throw new Error(`${label} assessment opportunity does not belong to the owned Learning Void`)
  }
  if (
    expected?.blueprintRevisionId
    && opportunity.blueprintRevisionId !== expected.blueprintRevisionId
  ) {
    throw new Error(`${label} assessment opportunity does not belong to the scoped blueprint revision`)
  }
  if (
    expected?.objectiveId
    && opportunity.objectiveId !== expected.objectiveId
  ) {
    throw new Error(`${label} assessment opportunity does not belong to the scoped objective`)
  }
  return opportunity
}

async function requireScopedSubmission(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  submissionId: Id<'learnResponses'>,
  label: string,
  expected?: {
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
  },
) {
  const submission = await ctx.db.get(submissionId)
  if (
    !submission
    || submission.userId !== userId
    || !('learningVoidId' in submission)
    || submission.learningVoidId !== learningVoidId
  ) {
    throw new Error(`${label} submission does not belong to the owned Learning Void`)
  }
  if (
    expected?.blueprintRevisionId
    && 'blueprintRevisionId' in submission
    && submission.blueprintRevisionId !== expected.blueprintRevisionId
  ) {
    throw new Error(`${label} submission does not belong to the scoped blueprint revision`)
  }
  if (
    expected?.assessmentOpportunityId
    && (!('assessmentOpportunityId' in submission) || submission.assessmentOpportunityId !== expected.assessmentOpportunityId)
  ) {
    throw new Error(`${label} submission does not belong to the scoped assessment opportunity`)
  }
  return submission
}

export async function bumpVoidReplacementGuardRevision(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    eventKind: ReplacementGuardEventKind
    trackingMode?: 'indexed_v1' | 'legacy_unverified'
    now: number
  },
) {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const existing = await ctx.db.query('learnVoidReplacementGuards')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .unique()

  const nextRevision = Math.max(existing?.guardRevision ?? 0, learningVoid.replacementGuardRevision ?? 0) + 1
  const trackingMode = input.trackingMode
    ?? existing?.trackingMode
    ?? (input.eventKind === 'initialized' ? 'indexed_v1' : 'legacy_unverified')
  let guardId: Id<'learnVoidReplacementGuards'>

  if (existing) {
    guardId = existing._id
    await ctx.db.patch(existing._id, {
      guardRevision: nextRevision,
      trackingMode,
      lastEventKind: input.eventKind,
      updatedAt: input.now,
    })
  }
  else {
    guardId = await ctx.db.insert('learnVoidReplacementGuards', {
      userId: input.userId,
      learningVoidId: input.learningVoidId,
      guardRevision: nextRevision,
      trackingMode,
      lastEventKind: input.eventKind,
      createdAt: input.now,
      updatedAt: input.now,
    })
  }

  await ctx.db.patch(learningVoid._id, {
    replacementGuardRevision: nextRevision,
    hasProgressionRecords: true,
  })
  await markOwnerHasProgressionRecords(ctx, input.userId)
  return { guardId, guardRevision: nextRevision, trackingMode }
}

// Safely initializes indexed_v1 tracking on a brand-new Void entering its first accepted
// Blueprint while Phase D progression is enabled. Never retroactively blesses a Void that
// already has legacy_unverified tracking or pre-existing study plans / assessments / work.
export async function ensureInitialVoidReplacementGuard(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    now: number
  },
): Promise<{ initialized: boolean, guardRevision: number | null, trackingMode: 'indexed_v1' | 'legacy_unverified' | null }> {
  if (!isPhaseDProgressionEnabled('today')) {
    return { initialized: false, guardRevision: null, trackingMode: null }
  }
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const existing = await ctx.db.query('learnVoidReplacementGuards')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .unique()
  if (existing) {
    return { initialized: false, guardRevision: existing.guardRevision, trackingMode: existing.trackingMode }
  }
  if (learningVoid.replacementGuardRevision !== undefined) {
    return { initialized: false, guardRevision: learningVoid.replacementGuardRevision, trackingMode: null }
  }
  const [plans, opportunities, links, obligations, assignments] = await Promise.all([
    ctx.db.query('studyPlans')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
      .take(1),
    ctx.db.query('learnAssessmentOpportunities')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
      .take(1),
    ctx.db.query('learnProtectedWorkLinks')
      .withIndex('by_userId_and_learningVoidId_and_status', q =>
        q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('status', 'active'))
      .take(1),
    ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_learningVoidId_and_status', q =>
        q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('status', 'earned_unmaterialized'))
      .take(1),
    ctx.db.query('learnMeasurementAssignments')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
      .take(1),
  ])
  if (plans.length > 0 || opportunities.length > 0 || links.length > 0 || obligations.length > 0 || assignments.length > 0) {
    return { initialized: false, guardRevision: null, trackingMode: null }
  }
  const result = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    eventKind: 'initialized',
    trackingMode: 'indexed_v1',
    now: input.now,
  })
  return { initialized: true, guardRevision: result.guardRevision, trackingMode: result.trackingMode }
}

export async function registerProtectedWorkLink(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    studyPlanId?: Id<'studyPlans'>
    studyPlanRevisionId?: Id<'studyPlanRevisions'>
    workKind: ProtectedWorkKind
    studySessionId?: Id<'studySessions'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    submissionId?: Id<'learnResponses'>
    scoringJobId?: Id<'learnJobs'>
    teachingEpochPin?: LearnTeachingExecutionRef
    now: number
  },
) {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    input.userId,
    input.learningVoidId,
    input.blueprintRevisionId,
    'Protected work',
  )
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Protected work Learning Void')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, blueprintRevision.teachingExecutionRef, 'Protected work blueprint revision')

  if (input.studyPlanId) {
    const plan = await requireScopedStudyPlan(ctx, input.userId, input.learningVoidId, input.studyPlanId, 'Protected work')
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, plan.teachingExecutionRef, 'Protected work study plan')
  }
  if (input.studyPlanRevisionId) {
    const planRevision = await requireScopedStudyPlanRevision(
      ctx,
      input.userId,
      input.learningVoidId,
      input.studyPlanRevisionId,
      'Protected work',
      { studyPlanId: input.studyPlanId, blueprintRevisionId: input.blueprintRevisionId },
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, planRevision.teachingExecutionRef, 'Protected work study plan revision')
  }
  if (input.studySessionId) {
    const { session, planRevision } = await requireScopedStudySession(
      ctx,
      input.userId,
      input.learningVoidId,
      input.studySessionId,
      'Protected work',
      {
        studyPlanId: input.studyPlanId,
        studyPlanRevisionId: input.studyPlanRevisionId,
        blueprintRevisionId: input.blueprintRevisionId,
      },
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, session.teachingExecutionRef, 'Protected work study session')
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, planRevision.teachingExecutionRef, 'Protected work session plan revision')
  }
  if (input.assessmentOpportunityId) {
    const opportunity = await requireScopedAssessmentOpportunity(
      ctx,
      input.userId,
      input.learningVoidId,
      input.assessmentOpportunityId,
      'Protected work',
      { blueprintRevisionId: input.blueprintRevisionId },
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, opportunity.teachingExecutionRef, 'Protected work assessment opportunity')
  }
  if (input.submissionId) {
    const submission = await requireScopedSubmission(
      ctx,
      input.userId,
      input.learningVoidId,
      input.submissionId,
      'Protected work',
      {
        blueprintRevisionId: input.blueprintRevisionId,
        assessmentOpportunityId: input.assessmentOpportunityId,
      },
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, submission.teachingExecutionRef, 'Protected work submission')
  }
  if (input.scoringJobId) {
    const scoringJob = await ctx.db.get(input.scoringJobId)
    if (
      !scoringJob
      || scoringJob.userId !== input.userId
      || scoringJob.learningVoidId !== input.learningVoidId
      || (scoringJob.blueprintRevisionId !== undefined && scoringJob.blueprintRevisionId !== input.blueprintRevisionId)
      || (input.studyPlanRevisionId !== undefined && scoringJob.studyPlanRevisionId !== undefined && scoringJob.studyPlanRevisionId !== input.studyPlanRevisionId)
      || (input.studySessionId !== undefined && scoringJob.studySessionId !== undefined && scoringJob.studySessionId !== input.studySessionId)
      || (input.assessmentOpportunityId !== undefined && scoringJob.assessmentOpportunityId !== undefined && scoringJob.assessmentOpportunityId !== input.assessmentOpportunityId)
      || (input.submissionId !== undefined && scoringJob.submissionId !== undefined && scoringJob.submissionId !== input.submissionId)
    ) {
      throw new Error('Protected work scoring job does not match the scoped Learning Void work references')
    }
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, scoringJob.teachingExecutionRef, 'Protected work scoring job')
  }
  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    eventKind: 'protected_work_registered',
    now: input.now,
  })
  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const linkId = await ctx.db.insert('learnProtectedWorkLinks', {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    ...(input.studyPlanId ? { studyPlanId: input.studyPlanId } : {}),
    ...(input.studyPlanRevisionId ? { studyPlanRevisionId: input.studyPlanRevisionId } : {}),
    workKind: input.workKind,
    status: 'active',
    ...(input.studySessionId ? { studySessionId: input.studySessionId } : {}),
    ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
    ...(input.submissionId ? { submissionId: input.submissionId } : {}),
    ...(input.scoringJobId ? { scoringJobId: input.scoringJobId } : {}),
    guardRevision,
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    createdAt: input.now,
    updatedAt: input.now,
  })
  return { linkId, guardRevision }
}

export async function settleProtectedWorkLink(
  ctx: MutationCtx,
  input: {
    userId: string
    linkId: Id<'learnProtectedWorkLinks'>
    terminalDisposition: LearnTerminalDisposition
    now: number
  },
) {
  const link = await ctx.db.get(input.linkId)
  if (!link || link.userId !== input.userId) {
    throw new Error('Protected work link is not owned by the authenticated user')
  }
  if (link.status === 'terminal') {
    return {
      linkId: link._id,
      guardRevision: link.guardRevision,
      terminalDisposition: link.terminalDisposition ?? input.terminalDisposition,
      alreadyTerminal: true,
    }
  }
  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: link.learningVoidId,
    eventKind: 'protected_work_settled',
    now: input.now,
  })
  ctx = await withStoredPilotMembership(ctx, link)
  await ctx.db.patch(link._id, {
    status: 'terminal',
    terminalDisposition: input.terminalDisposition,
    guardRevision,
    updatedAt: input.now,
    terminalizedAt: input.now,
  })
  return {
    linkId: link._id,
    guardRevision,
    terminalDisposition: input.terminalDisposition,
    alreadyTerminal: false,
  }
}

export async function registerEarnedObligation(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    studyPlanId?: Id<'studyPlans'>
    obligationKind: EarnedObligationKind
    status?: 'earned_unmaterialized' | 'materialized'
    basisAttemptId?: Id<'masteryAttempts'>
    assignmentId?: Id<'learnMeasurementAssignments'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    studySessionId?: Id<'studySessions'>
    firstIndependentLocalDate?: string
    timezone?: string
    horizonDays?: 7 | 30
    openAt?: number
    closeAt?: number
    teachingEpochPin?: LearnTeachingExecutionRef
    now: number
  },
) {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const [blueprintRevision, objective] = await Promise.all([
    requireScopedBlueprintRevision(ctx, input.userId, input.learningVoidId, input.blueprintRevisionId, 'Earned obligation'),
    ctx.db.get(input.objectiveId),
  ])
  if (!objective || objective.userId !== input.userId || objective.blueprintRevisionId !== input.blueprintRevisionId) {
    throw new Error('Earned obligation objective does not belong to the scoped blueprint revision')
  }
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Earned obligation Learning Void')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, blueprintRevision.teachingExecutionRef, 'Earned obligation blueprint revision')

  if (input.studyPlanId) {
    const plan = await requireScopedStudyPlan(ctx, input.userId, input.learningVoidId, input.studyPlanId, 'Earned obligation')
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, plan.teachingExecutionRef, 'Earned obligation study plan')
  }
  if (input.basisAttemptId) {
    const basisAttempt = await ctx.db.get(input.basisAttemptId)
    if (
      !basisAttempt
      || basisAttempt.userId !== input.userId
      || basisAttempt.blueprintRevisionId !== input.blueprintRevisionId
      || basisAttempt.objectiveId !== input.objectiveId
    ) {
      throw new Error('Earned obligation basis attempt does not belong to the scoped objective')
    }
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, basisAttempt.teachingExecutionRef, 'Earned obligation basis attempt')
  }
  if (input.assignmentId) {
    const assignment = await ctx.db.get(input.assignmentId)
    if (
      !assignment
      || assignment.userId !== input.userId
      || assignment.learningVoidId !== input.learningVoidId
      || assignment.blueprintRevisionId !== input.blueprintRevisionId
      || assignment.objectiveId !== input.objectiveId
    ) {
      throw new Error('Earned obligation assignment does not belong to the scoped objective')
    }
  }
  if (input.assessmentOpportunityId) {
    const opportunity = await requireScopedAssessmentOpportunity(
      ctx,
      input.userId,
      input.learningVoidId,
      input.assessmentOpportunityId,
      'Earned obligation',
      { blueprintRevisionId: input.blueprintRevisionId, objectiveId: input.objectiveId },
    )
    if (
      input.assignmentId !== undefined
      && opportunity.assignmentId !== undefined
      && opportunity.assignmentId !== input.assignmentId
    ) {
      throw new Error('Earned obligation assessment opportunity does not match the scoped assignment')
    }
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, opportunity.teachingExecutionRef, 'Earned obligation assessment opportunity')
  }
  if (input.studySessionId) {
    const { session, planRevision } = await requireScopedStudySession(
      ctx,
      input.userId,
      input.learningVoidId,
      input.studySessionId,
      'Earned obligation',
      {
        studyPlanId: input.studyPlanId,
        blueprintRevisionId: input.blueprintRevisionId,
      },
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, session.teachingExecutionRef, 'Earned obligation study session')
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, planRevision.teachingExecutionRef, 'Earned obligation session plan revision')
  }
  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    eventKind: 'obligation_registered',
    now: input.now,
  })
  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const obligationId = await ctx.db.insert('learnEarnedObligations', {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    ...(input.studyPlanId ? { studyPlanId: input.studyPlanId } : {}),
    obligationKind: input.obligationKind,
    status: input.status ?? 'earned_unmaterialized',
    ...(input.basisAttemptId ? { basisAttemptId: input.basisAttemptId } : {}),
    ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
    ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
    ...(input.studySessionId ? { studySessionId: input.studySessionId } : {}),
    ...(input.firstIndependentLocalDate ? { firstIndependentLocalDate: input.firstIndependentLocalDate } : {}),
    ...(input.timezone ? { timezone: input.timezone } : {}),
    ...(input.horizonDays !== undefined ? { horizonDays: input.horizonDays } : {}),
    ...(input.openAt !== undefined ? { openAt: input.openAt } : {}),
    ...(input.closeAt !== undefined ? { closeAt: input.closeAt } : {}),
    guardRevision,
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    createdAt: input.now,
    updatedAt: input.now,
  })
  return { obligationId, guardRevision }
}

export async function materializeEarnedObligation(
  ctx: MutationCtx,
  input: {
    userId: string
    obligationId: Id<'learnEarnedObligations'>
    assessmentOpportunityId?: Id<'learnAssessmentOpportunities'>
    studySessionId?: Id<'studySessions'>
    openAt?: number
    closeAt?: number
    now: number
  },
) {
  const obligation = await ctx.db.get(input.obligationId)
  if (!obligation || obligation.userId !== input.userId) {
    throw new Error('Earned obligation is not owned by the authenticated user')
  }
  if (obligation.status === 'terminal') {
    throw new Error('Terminal earned obligation cannot be materialized')
  }
  if (input.assessmentOpportunityId) {
    const opportunity = await requireScopedAssessmentOpportunity(
      ctx,
      input.userId,
      obligation.learningVoidId,
      input.assessmentOpportunityId,
      'Materialized earned obligation',
      { blueprintRevisionId: obligation.blueprintRevisionId, objectiveId: obligation.objectiveId },
    )
    if (
      obligation.assignmentId !== undefined
      && opportunity.assignmentId !== undefined
      && opportunity.assignmentId !== obligation.assignmentId
    ) {
      throw new Error('Materialized earned obligation assessment opportunity does not match the scoped assignment')
    }
    assertTeachingEpochPinMatchesParent(obligation.teachingEpochPin, opportunity.teachingExecutionRef, 'Materialized earned obligation assessment opportunity')
  }
  if (input.studySessionId) {
    const { session, planRevision } = await requireScopedStudySession(
      ctx,
      input.userId,
      obligation.learningVoidId,
      input.studySessionId,
      'Materialized earned obligation',
      {
        studyPlanId: obligation.studyPlanId,
        blueprintRevisionId: obligation.blueprintRevisionId,
      },
    )
    assertTeachingEpochPinMatchesParent(obligation.teachingEpochPin, session.teachingExecutionRef, 'Materialized earned obligation study session')
    assertTeachingEpochPinMatchesParent(obligation.teachingEpochPin, planRevision.teachingExecutionRef, 'Materialized earned obligation session plan revision')
  }
  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: obligation.learningVoidId,
    eventKind: 'obligation_materialized',
    now: input.now,
  })
  ctx = await withStoredPilotMembership(ctx, obligation)
  await ctx.db.patch(obligation._id, {
    status: 'materialized',
    ...(input.assessmentOpportunityId ? { assessmentOpportunityId: input.assessmentOpportunityId } : {}),
    ...(input.studySessionId ? { studySessionId: input.studySessionId } : {}),
    ...(input.openAt !== undefined ? { openAt: input.openAt } : {}),
    ...(input.closeAt !== undefined ? { closeAt: input.closeAt } : {}),
    guardRevision,
    updatedAt: input.now,
  })
  return { obligationId: obligation._id, guardRevision }
}

export async function settleEarnedObligation(
  ctx: MutationCtx,
  input: {
    userId: string
    obligationId: Id<'learnEarnedObligations'>
    terminalDisposition: LearnTerminalDisposition
    now: number
  },
) {
  const obligation = await ctx.db.get(input.obligationId)
  if (!obligation || obligation.userId !== input.userId) {
    throw new Error('Earned obligation is not owned by the authenticated user')
  }
  if (obligation.status === 'terminal') {
    return {
      obligationId: obligation._id,
      guardRevision: obligation.guardRevision,
      terminalDisposition: obligation.terminalDisposition ?? input.terminalDisposition,
      alreadyTerminal: true,
    }
  }
  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: obligation.learningVoidId,
    eventKind: 'obligation_settled',
    now: input.now,
  })
  ctx = await withStoredPilotMembership(ctx, obligation)
  await ctx.db.patch(obligation._id, {
    status: 'terminal',
    terminalDisposition: input.terminalDisposition,
    guardRevision,
    updatedAt: input.now,
    terminalizedAt: input.now,
  })
  return {
    obligationId: obligation._id,
    guardRevision,
    terminalDisposition: input.terminalDisposition,
    alreadyTerminal: false,
  }
}

export async function recordReadinessAdmissionSnapshot(
  ctx: MutationCtx,
  input: {
    userId: string
    snapshot: {
      version: 'learn-v2.readiness-snapshot.v1'
      predicateVersion: 'learn-v2.prerequisite-readiness.v1'
      learningVoidId: Id<'learningVoids'>
      blueprintRevisionId: Id<'learnBlueprintRevisions'>
      blueprintRecordRevision: number
      studyPlanRevisionId: Id<'studyPlanRevisions'>
      studySessionId: Id<'studySessions'>
      primaryObjectiveId: Id<'learnObjectives'>
      sessionContentId: Id<'sessionContent'>
      contentRevision: number
      graphDigest: string
      observedAncestors: Array<{
        objectiveId: Id<'learnObjectives'>
        state: 'independent' | 'retained'
        recordRevision: number
        proofAttemptId: Id<'masteryAttempts'>
        proofRevision: number
      }>
      sourceSnapshotIds: Array<Id<'learnSourceSnapshots'>>
      evidenceStatus: 'available' | 'evidence_unavailable'
      admittedAt: number
    }
    teachingEpochPin?: LearnTeachingExecutionRef
    now: number
  },
) {
  const parsed = learnReadinessAdmissionSnapshotSchema.parse(input.snapshot)
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.snapshot.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    input.userId,
    input.snapshot.learningVoidId,
    input.snapshot.blueprintRevisionId,
    'Readiness admission snapshot',
  )
  if (parsed.blueprintRecordRevision !== blueprintRevision.recordRevision) {
    throw new Error('Readiness admission snapshot blueprintRecordRevision does not match the stored blueprint revision')
  }
  const planRevision = await requireScopedStudyPlanRevision(
    ctx,
    input.userId,
    input.snapshot.learningVoidId,
    input.snapshot.studyPlanRevisionId,
    'Readiness admission snapshot',
    { blueprintRevisionId: input.snapshot.blueprintRevisionId },
  )
  const primaryObjective = await ctx.db.get(input.snapshot.primaryObjectiveId)
  if (
    !primaryObjective
    || primaryObjective.userId !== input.userId
    || primaryObjective.blueprintRevisionId !== input.snapshot.blueprintRevisionId
  ) {
    throw new Error('Readiness admission snapshot primary objective does not belong to the scoped blueprint revision')
  }
  const { session: studySession } = await requireScopedStudySession(
    ctx,
    input.userId,
    input.snapshot.learningVoidId,
    input.snapshot.studySessionId,
    'Readiness admission snapshot',
    {
      studyPlanRevisionId: input.snapshot.studyPlanRevisionId,
      blueprintRevisionId: input.snapshot.blueprintRevisionId,
      primaryObjectiveId: input.snapshot.primaryObjectiveId,
    },
  )
  const sessionContent = await ctx.db.get(input.snapshot.sessionContentId)
  if (
    !sessionContent
    || sessionContent.userId !== input.userId
    || sessionContent.studySessionId !== input.snapshot.studySessionId
    || (sessionContent.studyPlanRevisionId !== undefined && sessionContent.studyPlanRevisionId !== input.snapshot.studyPlanRevisionId)
    || (sessionContent.blueprintRevisionId !== undefined && sessionContent.blueprintRevisionId !== input.snapshot.blueprintRevisionId)
    || (sessionContent.objectiveId !== undefined && sessionContent.objectiveId !== input.snapshot.primaryObjectiveId)
  ) {
    throw new Error('Readiness admission snapshot session content does not match the scoped session lineage')
  }
  if (parsed.contentRevision !== sessionContent.revision) {
    throw new Error('Readiness admission snapshot contentRevision does not match the stored session content revision')
  }

  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Readiness admission snapshot Learning Void')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, blueprintRevision.teachingExecutionRef, 'Readiness admission snapshot blueprint revision')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, planRevision.teachingExecutionRef, 'Readiness admission snapshot plan revision')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, studySession.teachingExecutionRef, 'Readiness admission snapshot study session')
  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, sessionContent.teachingExecutionRef, 'Readiness admission snapshot session content')

  const seenAncestorObjectiveIds = new Set<string>()
  for (const ancestor of input.snapshot.observedAncestors) {
    if (ancestor.objectiveId === input.snapshot.primaryObjectiveId) {
      throw new Error('Readiness admission snapshot primary objective cannot appear in observedAncestors')
    }
    if (seenAncestorObjectiveIds.has(ancestor.objectiveId)) {
      throw new Error('Readiness admission snapshot contains duplicate observed ancestor objective IDs')
    }
    seenAncestorObjectiveIds.add(ancestor.objectiveId)
    const [ancestorObjective, proofAttempt] = await Promise.all([
      ctx.db.get(ancestor.objectiveId),
      ctx.db.get(ancestor.proofAttemptId),
    ])
    if (
      !ancestorObjective
      || ancestorObjective.userId !== input.userId
      || ancestorObjective.blueprintRevisionId !== input.snapshot.blueprintRevisionId
    ) {
      throw new Error('Readiness admission snapshot ancestor objective does not belong to the scoped blueprint revision')
    }
    if (
      !proofAttempt
      || proofAttempt.userId !== input.userId
      || proofAttempt.blueprintRevisionId !== input.snapshot.blueprintRevisionId
      || proofAttempt.objectiveId !== ancestor.objectiveId
    ) {
      throw new Error('Readiness admission snapshot ancestor proof attempt does not belong to the scoped ancestor objective')
    }
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, proofAttempt.teachingExecutionRef, 'Readiness admission snapshot proof attempt')
  }

  for (const sourceSnapshotId of input.snapshot.sourceSnapshotIds) {
    const sourceSnapshot = await ctx.db.get(sourceSnapshotId)
    if (!sourceSnapshot || sourceSnapshot.userId !== input.userId || sourceSnapshot.learningVoidId !== input.snapshot.learningVoidId) {
      throw new Error('Readiness admission snapshot references a foreign source snapshot')
    }
    if (parsed.evidenceStatus === 'available') {
      const effectiveSourceStatus = sourceSnapshot.effectiveStatus ?? sourceSnapshot.status
      const sourceIdentity = await ctx.db.get(sourceSnapshot.sourceIdentityId)
      if (
        sourceSnapshot.evidencePurgedAt !== undefined
        || sourceSnapshot.status !== 'user_accepted'
        || effectiveSourceStatus !== 'user_accepted'
        || sourceSnapshot.rightsStatus === 'prohibited'
        || sourceSnapshot.conflictStatus === 'unresolved'
        || !sourceIdentity
        || sourceIdentity.userId !== input.userId
        || sourceIdentity.learningVoidId !== input.snapshot.learningVoidId
        || sourceIdentity.tombstonedAt !== undefined
      ) {
        throw new Error('Readiness admission snapshot cannot mark purged, tombstoned, unaccepted, prohibited, or conflicted source evidence as available')
      }
    }
    if (!sourceSnapshot.hasReadinessSnapshots) {
      await ctx.db.patch(sourceSnapshot._id, { hasReadinessSnapshots: true })
    }
  }

  const { guardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: input.snapshot.learningVoidId,
    eventKind: 'readiness_admitted',
    now: input.now,
  })

  const snapshotId = await ctx.db.insert('learnReadinessSnapshots', {
    userId: input.userId,
    learningVoidId: input.snapshot.learningVoidId,
    blueprintRevisionId: input.snapshot.blueprintRevisionId,
    blueprintRecordRevision: parsed.blueprintRecordRevision,
    studyPlanRevisionId: input.snapshot.studyPlanRevisionId,
    studySessionId: input.snapshot.studySessionId,
    primaryObjectiveId: input.snapshot.primaryObjectiveId,
    sessionContentId: input.snapshot.sessionContentId,
    contentRevision: parsed.contentRevision,
    version: parsed.version,
    predicateVersion: parsed.predicateVersion,
    graphDigest: parsed.graphDigest,
    observedAncestors: input.snapshot.observedAncestors,
    sourceSnapshotIds: input.snapshot.sourceSnapshotIds,
    evidenceStatus: parsed.evidenceStatus,
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    admittedAt: parsed.admittedAt,
    createdAt: input.now,
  })

  for (const sourceSnapshotId of input.snapshot.sourceSnapshotIds) {
    await ctx.db.insert('learnReadinessSnapshotSources', {
      userId: input.userId,
      learningVoidId: input.snapshot.learningVoidId,
      snapshotId,
      sourceSnapshotId,
      createdAt: input.now,
    })
  }

  return { snapshotId, guardRevision }
}

// Authoritative bounded blocker check called inside the replacing mutation's own transaction.
// Never relies on a cached counter alone and fails closed on overflow or unverified guard state.
export async function readRevisionReplacementBlockers(
  ctx: DatabaseCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    replacementKind: RevisionReplacementKind
    activeBlueprintRevisionId?: Id<'learnBlueprintRevisions'>
    expectedGuardRevision?: number
  },
): Promise<RevisionReplacementDecision> {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const guard = await ctx.db.query('learnVoidReplacementGuards')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .unique()

  const reasonCodes: string[] = []
  const blockingReferences: RevisionReplacementBlockerReference[] = []

  if (!guard || guard.trackingMode !== 'indexed_v1') {
    reasonCodes.push('unverified_guard_tracking')
  }
  else {
    if (learningVoid.replacementGuardRevision !== guard.guardRevision) {
      reasonCodes.push('guard_revision_mismatch')
    }
    if (input.expectedGuardRevision !== undefined && guard.guardRevision !== input.expectedGuardRevision) {
      reasonCodes.push('stale_guard_revision')
    }
  }

  const protectedWorkLimit = LEARN_PROGRESSION_STORAGE_LIMITS.maxActiveProtectedWorkRead
  const activeProtectedWork = await ctx.db.query('learnProtectedWorkLinks')
    .withIndex('by_userId_and_learningVoidId_and_status', q =>
      q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('status', 'active'))
    .take(protectedWorkLimit + 1)

  if (activeProtectedWork.length > protectedWorkLimit) {
    reasonCodes.push('protected_work_tracking_overflow')
  }

  for (const link of activeProtectedWork.slice(0, protectedWorkLimit)) {
    reasonCodes.push(`active_${link.workKind}`)
    blockingReferences.push({
      kind: 'protected_work',
      linkId: link._id,
      workKind: link.workKind,
      ...(link.studySessionId ? { studySessionId: link.studySessionId } : {}),
      ...(link.assessmentOpportunityId ? { assessmentOpportunityId: link.assessmentOpportunityId } : {}),
      ...(link.submissionId ? { submissionId: link.submissionId } : {}),
      ...(link.scoringJobId ? { scoringJobId: link.scoringJobId } : {}),
    })
  }

  // Cross-blueprint replacement also defers while any earned retained-check or measurement
  // obligation (including unmaterialized obligations) still depends on the old blueprint.
  if (input.replacementKind === 'blueprint_replacement') {
    if (
      input.activeBlueprintRevisionId !== undefined
      && input.activeBlueprintRevisionId !== learningVoid.activeBlueprintRevisionId
    ) {
      reasonCodes.push('blueprint_revision_mismatch')
    }
    const obligationLimit = LEARN_PROGRESSION_STORAGE_LIMITS.maxActiveObligationsRead
    const [unmaterialized, materialized] = await Promise.all([
      input.activeBlueprintRevisionId
        ? ctx.db.query('learnEarnedObligations')
            .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
              q.eq('userId', input.userId).eq('blueprintRevisionId', input.activeBlueprintRevisionId!).eq('status', 'earned_unmaterialized'))
            .take(obligationLimit + 1)
        : ctx.db.query('learnEarnedObligations')
            .withIndex('by_userId_and_learningVoidId_and_status', q =>
              q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('status', 'earned_unmaterialized'))
            .take(obligationLimit + 1),
      input.activeBlueprintRevisionId
        ? ctx.db.query('learnEarnedObligations')
            .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
              q.eq('userId', input.userId).eq('blueprintRevisionId', input.activeBlueprintRevisionId!).eq('status', 'materialized'))
            .take(obligationLimit + 1)
        : ctx.db.query('learnEarnedObligations')
            .withIndex('by_userId_and_learningVoidId_and_status', q =>
              q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('status', 'materialized'))
            .take(obligationLimit + 1),
    ])

    if (unmaterialized.length > obligationLimit || materialized.length > obligationLimit) {
      reasonCodes.push('earned_obligation_tracking_overflow')
    }

    for (const obligation of [...unmaterialized.slice(0, obligationLimit), ...materialized.slice(0, obligationLimit)]) {
      if (obligation.learningVoidId !== input.learningVoidId) continue
      reasonCodes.push(obligation.status === 'earned_unmaterialized'
        ? `unmaterialized_${obligation.obligationKind}`
        : `outstanding_${obligation.obligationKind}`)
      blockingReferences.push({
        kind: 'earned_obligation',
        obligationId: obligation._id,
        obligationKind: obligation.obligationKind,
        status: obligation.status === 'earned_unmaterialized' ? 'earned_unmaterialized' : 'materialized',
        blueprintRevisionId: obligation.blueprintRevisionId,
        objectiveId: obligation.objectiveId,
        ...(obligation.assessmentOpportunityId ? { assessmentOpportunityId: obligation.assessmentOpportunityId } : {}),
        ...(obligation.assignmentId ? { assignmentId: obligation.assignmentId } : {}),
      })
    }
  }

  if (reasonCodes.length > 0 || blockingReferences.length > 0 || !guard) {
    return {
      status: 'blocked',
      code: 'revision_replacement_deferred',
      policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
      learningVoidId: input.learningVoidId,
      replacementKind: input.replacementKind,
      guardRevision: guard?.guardRevision ?? null,
      reasonCodes: [...new Set(reasonCodes)].sort(),
      blockingReferences,
    }
  }

  return {
    status: 'allowed',
    policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
    learningVoidId: input.learningVoidId,
    replacementKind: input.replacementKind,
    guardRevision: guard.guardRevision,
    reasonCodes: [],
    blockingReferences: [],
  }
}

export async function assertRevisionReplacementAllowed(
  ctx: DatabaseCtx,
  input: Parameters<typeof readRevisionReplacementBlockers>[1],
): Promise<Extract<RevisionReplacementDecision, { status: 'allowed' }>> {
  const decision = await readRevisionReplacementBlockers(ctx, input)
  if (decision.status !== 'allowed') {
    throw new ConvexError(decision)
  }
  return decision
}

export async function readRevisionHandoffReceipt(
  ctx: DatabaseCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    command: RevisionReplacementKind
    idempotencyKeyHash: string
    requestDigest: string
  },
): Promise<
  | { status: 'absent' }
  | { status: 'replay', receipt: Doc<'learnRevisionHandoffReceipts'> }
  | { status: 'conflict', code: 'idempotency_conflict' }
> {
  const existing = await ctx.db.query('learnRevisionHandoffReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', input.userId).eq('idempotencyKeyHash', input.idempotencyKeyHash))
    .unique()
  if (!existing) return { status: 'absent' }
  if (
    existing.learningVoidId !== input.learningVoidId
    || existing.command !== input.command
    || existing.requestDigest !== input.requestDigest
    || existing.policyVersion !== LEARN_V2_REVISION_REPLACEMENT_VERSION
  ) {
    return { status: 'conflict', code: 'idempotency_conflict' }
  }
  return { status: 'replay', receipt: existing }
}

// Records ONLY committed handoffs; never caches a deferral as an idempotency receipt.
export async function recordRevisionHandoffReceipt(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    command: RevisionReplacementKind
    idempotencyKeyHash: string
    requestDigest: string
    expectedGuardRevision: number
    previousBlueprintRevisionId?: Id<'learnBlueprintRevisions'>
    nextBlueprintRevisionId?: Id<'learnBlueprintRevisions'>
    previousPlanRevisionId?: Id<'studyPlanRevisions'>
    nextPlanRevisionId?: Id<'studyPlanRevisions'>
    teachingEpochPin?: LearnTeachingExecutionRef
    now: number
  },
): Promise<
  | { status: 'committed', receiptId: Id<'learnRevisionHandoffReceipts'>, committedGuardRevision: number }
  | { status: 'replay', receipt: Doc<'learnRevisionHandoffReceipts'> }
  | { status: 'conflict', code: 'idempotency_conflict' }
  | { status: 'conflict', code: 'stale_guard_revision', currentGuardRevision: number | null }
> {
  const replay = await readRevisionHandoffReceipt(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    command: input.command,
    idempotencyKeyHash: input.idempotencyKeyHash,
    requestDigest: input.requestDigest,
  })
  if (replay.status !== 'absent') return replay

  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const guard = await ctx.db.query('learnVoidReplacementGuards')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .unique()

  if (
    !guard
    || guard.trackingMode !== 'indexed_v1'
    || guard.guardRevision !== input.expectedGuardRevision
    || learningVoid.replacementGuardRevision !== input.expectedGuardRevision
  ) {
    return {
      status: 'conflict',
      code: 'stale_guard_revision',
      currentGuardRevision: guard?.guardRevision ?? learningVoid.replacementGuardRevision ?? null,
    }
  }

  assertTeachingEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Revision handoff receipt Learning Void')

  if (input.previousBlueprintRevisionId) {
    const previousBlueprint = await requireScopedBlueprintRevision(
      ctx,
      input.userId,
      input.learningVoidId,
      input.previousBlueprintRevisionId,
      'Revision handoff previous',
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, previousBlueprint.teachingExecutionRef, 'Revision handoff previous blueprint')
  }
  if (input.nextBlueprintRevisionId) {
    const nextBlueprint = await requireScopedBlueprintRevision(
      ctx,
      input.userId,
      input.learningVoidId,
      input.nextBlueprintRevisionId,
      'Revision handoff next',
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, nextBlueprint.teachingExecutionRef, 'Revision handoff next blueprint')
  }
  if (input.previousPlanRevisionId) {
    const previousPlan = await requireScopedStudyPlanRevision(
      ctx,
      input.userId,
      input.learningVoidId,
      input.previousPlanRevisionId,
      'Revision handoff previous',
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, previousPlan.teachingExecutionRef, 'Revision handoff previous plan')
  }
  if (input.nextPlanRevisionId) {
    const nextPlan = await requireScopedStudyPlanRevision(
      ctx,
      input.userId,
      input.learningVoidId,
      input.nextPlanRevisionId,
      'Revision handoff next',
    )
    assertTeachingEpochPinMatchesParent(input.teachingEpochPin, nextPlan.teachingExecutionRef, 'Revision handoff next plan')
  }

  const { guardRevision: committedGuardRevision } = await bumpVoidReplacementGuardRevision(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    eventKind: input.command === 'blueprint_replacement'
      ? 'blueprint_replacement_committed'
      : 'plan_reflow_committed',
    now: input.now,
  })

  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const receiptId = await ctx.db.insert('learnRevisionHandoffReceipts', {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    command: input.command,
    policyVersion: LEARN_V2_REVISION_REPLACEMENT_VERSION,
    idempotencyKeyHash: input.idempotencyKeyHash,
    requestDigest: input.requestDigest,
    expectedGuardRevision: input.expectedGuardRevision,
    committedGuardRevision,
    ...(input.previousBlueprintRevisionId ? { previousBlueprintRevisionId: input.previousBlueprintRevisionId } : {}),
    ...(input.nextBlueprintRevisionId ? { nextBlueprintRevisionId: input.nextBlueprintRevisionId } : {}),
    ...(input.previousPlanRevisionId ? { previousPlanRevisionId: input.previousPlanRevisionId } : {}),
    ...(input.nextPlanRevisionId ? { nextPlanRevisionId: input.nextPlanRevisionId } : {}),
    ...(input.teachingEpochPin ? { teachingEpochPin: input.teachingEpochPin } : {}),
    createdAt: input.now,
  })
  return { status: 'committed', receiptId, committedGuardRevision }
}

function isTerminalizedCancelledJob(job: Doc<'learnJobs'>): boolean {
  return job.status === 'cancelled'
    && typeof job.terminalReason === 'string'
    && job.terminalReason.startsWith('terminalized_')
}

function scoringJobBlockerReason(job: Doc<'learnJobs'>): string {
  if (job.type === 'calibration_scoring') {
    return job.status === 'blocked' ? 'active_ambiguous_calibration_scoring' : 'active_calibration_scoring'
  }
  if (job.type === 'sealed_response_scoring') {
    return job.status === 'blocked' ? 'active_ambiguous_scoring_outcome' : 'active_sealed_response_scoring'
  }
  return job.status === 'blocked' ? 'active_ambiguous_scoring_outcome' : 'active_mastery_scoring'
}

// Comprehensive transactional quiescence guard called by every blueprint/plan-displacing
// mutation. Combines the indexed D2/D4 guard & link tables with bounded indexed live-state
// verification across sessions, opportunities, scoring jobs, frozen measurement assignments,
// plan pins, and Today admissions. Never trusts a cached counter alone and fails closed on
// overflow, unverified tracking, or ambiguous/unsettled work.
export async function evaluateRevisionReplacementGuard(
  ctx: DatabaseCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    replacementKind: RevisionReplacementKind
    activeBlueprintRevisionId?: Id<'learnBlueprintRevisions'>
    expectedGuardRevision?: number
    now?: number
  },
): Promise<RevisionReplacementDecision> {
  const baseDecision = await readRevisionReplacementBlockers(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    replacementKind: input.replacementKind,
    activeBlueprintRevisionId: input.activeBlueprintRevisionId,
    expectedGuardRevision: input.expectedGuardRevision,
  })

  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const reasonCodes: string[] = [...baseDecision.reasonCodes]
  const blockingReferences: RevisionReplacementBlockerReference[] = [...baseDecision.blockingReferences]
  const targetBlueprintId = input.activeBlueprintRevisionId ?? learningVoid.activeBlueprintRevisionId

  // 1. Active study plan & live in-progress sessions (including sessions past scheduledEndAt).
  const plans = await ctx.db.query('studyPlans')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .take(2)
  if (plans.length > 1) {
    reasonCodes.push('study_plan_identity_ambiguous')
  }
  const planRoot = plans.length === 1 ? plans[0]! : null
  if (planRoot?.activeRevisionId) {
    const activePlan = await ctx.db.get(planRoot.activeRevisionId)
    if (!activePlan || activePlan.userId !== input.userId || activePlan.learningVoidId !== input.learningVoidId) {
      reasonCodes.push('active_plan_pointer_invalid')
    }
    else {
      const seenLiveSessionIds = new Set<Id<'studySessions'>>()
      const recordLiveSession = (studySessionId: Id<'studySessions'>, studyPlanRevisionId: Id<'studyPlanRevisions'>, status: Doc<'studySessions'>['status']) => {
        if (seenLiveSessionIds.has(studySessionId)) return
        seenLiveSessionIds.add(studySessionId)
        reasonCodes.push('active_in_progress_session')
        blockingReferences.push({
          kind: 'live_session',
          studySessionId,
          studyPlanRevisionId,
          status,
        })
      }

      const carriedPlanIdSet = new Set<Id<'studyPlanRevisions'>>([activePlan._id])
      const ancestorPlanIds: Id<'studyPlanRevisions'>[] = []
      if (planRoot.reflowAuthority) {
        if (
          planRoot.reflowAuthority.ancestors.length > MAX_GUARD_CARRIED_ANCESTORS_READ
          || planRoot.reflowAuthority.legacyParentRevisionId !== undefined
        ) {
          reasonCodes.push('carried_session_tracking_overflow')
        }
        for (const ancestor of planRoot.reflowAuthority.ancestors.slice(0, MAX_GUARD_CARRIED_ANCESTORS_READ)) {
          if (!carriedPlanIdSet.has(ancestor.id)) {
            carriedPlanIdSet.add(ancestor.id)
            ancestorPlanIds.push(ancestor.id)
          }
        }
      }

      const planSessions = await readLearnOrdinaryPlanSessions(ctx, input.userId, activePlan._id, MAX_GUARD_SESSION_SCAN, false)
      if (planSessions.length > MAX_GUARD_SESSION_SCAN) {
        reasonCodes.push('session_inventory_overflow')
      }
      for (const session of planSessions.slice(0, MAX_GUARD_SESSION_SCAN)) {
        if (session.status === 'in_progress') {
          recordLiveSession(session._id, activePlan._id, session.status)
        }
      }

      if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
        let remainingDedicatedBudget = MAX_LEARN_DEDICATED_CHECKS
        let dedicatedOverflow = false
        for (const planId of carriedPlanIdSet) {
          if (remainingDedicatedBudget <= 0) {
            const compactProbe = await ctx.db.query('learnSessionStates')
              .withIndex('by_userId_and_studyPlanRevisionId_and_fixed', q =>
                q.eq('userId', input.userId).eq('studyPlanRevisionId', planId).eq('fixed', true))
              .take(1)
            const unprojectedProbe = compactProbe.length > 0
              ? []
              : await ctx.db.query('studySessions')
                  .withIndex('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', q =>
                    q.eq('userId', input.userId)
                      .eq('hasCompactState', undefined)
                      .eq('studyPlanRevisionId', planId)
                      .eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION))
                  .take(1)
            if (compactProbe.length > 0 || unprojectedProbe.length > 0) {
              dedicatedOverflow = true
              break
            }
            continue
          }
          const dedicatedCompactStates = await ctx.db.query('learnSessionStates')
            .withIndex('by_userId_and_studyPlanRevisionId_and_fixed', q =>
              q.eq('userId', input.userId).eq('studyPlanRevisionId', planId).eq('fixed', true))
            .take(remainingDedicatedBudget + 1)
          if (dedicatedCompactStates.length > remainingDedicatedBudget) {
            dedicatedOverflow = true
          }
          for (const state of dedicatedCompactStates.slice(0, remainingDedicatedBudget)) {
            if (state.status === 'in_progress') {
              recordLiveSession(state.sessionId, state.studyPlanRevisionId, state.status)
            }
          }
          remainingDedicatedBudget = Math.max(0, remainingDedicatedBudget - dedicatedCompactStates.length)
          if (dedicatedOverflow) break

          const unprojectedDedicatedChecks = await ctx.db.query('studySessions')
            .withIndex('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', q =>
              q.eq('userId', input.userId)
                .eq('hasCompactState', undefined)
                .eq('studyPlanRevisionId', planId)
                .eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION))
            .take(remainingDedicatedBudget + 1)
          if (unprojectedDedicatedChecks.length > remainingDedicatedBudget) {
            dedicatedOverflow = true
          }
          for (const session of unprojectedDedicatedChecks.slice(0, remainingDedicatedBudget)) {
            if (session.status === 'in_progress') {
              recordLiveSession(session._id, session.studyPlanRevisionId, session.status)
            }
          }
          remainingDedicatedBudget = Math.max(0, remainingDedicatedBudget - unprojectedDedicatedChecks.length)
          if (dedicatedOverflow) break
        }
        if (dedicatedOverflow) {
          reasonCodes.push('dedicated_session_inventory_overflow')
        }
      }
      else if (ancestorPlanIds.length > 0) {
        let remainingAncestorBudget = MAX_GUARD_SESSION_SCAN
        let ancestorOverflow = false
        for (const ancestorId of ancestorPlanIds) {
          if (remainingAncestorBudget <= 0) {
            const probe = await readLearnOrdinaryPlanSessions(ctx, input.userId, ancestorId, 0, false)
            if (probe.length > 0) {
              ancestorOverflow = true
              break
            }
            continue
          }
          const ancestorSessions = await readLearnOrdinaryPlanSessions(ctx, input.userId, ancestorId, remainingAncestorBudget, false)
          if (ancestorSessions.length > remainingAncestorBudget) {
            ancestorOverflow = true
          }
          for (const session of ancestorSessions.slice(0, remainingAncestorBudget)) {
            if (session.status === 'in_progress') {
              recordLiveSession(session._id, session.studyPlanRevisionId, session.status)
            }
          }
          remainingAncestorBudget = Math.max(0, remainingAncestorBudget - ancestorSessions.length)
          if (ancestorOverflow) break
        }
        if (ancestorOverflow) {
          reasonCodes.push('session_inventory_overflow')
        }
      }

      for (const carriedPlanId of carriedPlanIdSet) {
        for (const fixed of [false, true] as const) {
          const compactCarried = await ctx.db.query('learnSessionStates')
            .withIndex('by_userId_and_status_and_fixed_and_carriedPlanRevisionId', q =>
              q.eq('userId', input.userId)
                .eq('status', 'in_progress')
                .eq('fixed', fixed)
                .eq('carriedPlanRevisionId', carriedPlanId))
            .take(MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ + 1)
          if (compactCarried.length > MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ) {
            reasonCodes.push('carried_session_tracking_overflow')
          }
          for (const state of compactCarried.slice(0, MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ)) {
            recordLiveSession(state.sessionId, state.studyPlanRevisionId, state.status)
          }
        }
        const unprojectedCarried = await ctx.db.query('studySessions')
          .withIndex('userIdHasCompactStateStatusCarriedPlanRevisionIdSchedulerVersion', q =>
            q.eq('userId', input.userId)
              .eq('hasCompactState', undefined)
              .eq('status', 'in_progress')
              .eq('carriedPlanRevisionId', carriedPlanId))
          .take(MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ + 1)
        if (unprojectedCarried.length > MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ) {
          reasonCodes.push('carried_session_tracking_overflow')
        }
        for (const session of unprojectedCarried.slice(0, MAX_GUARD_CARRIED_SESSIONS_PER_PLAN_READ)) {
          recordLiveSession(session._id, session.studyPlanRevisionId, session.status)
        }
      }
    }
  }

  // 2. Bounded indexed scan of assessment opportunities on this Void.
  const opportunities = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
    .take(MAX_GUARD_OPPORTUNITIES_READ + 1)
  if (opportunities.length > MAX_GUARD_OPPORTUNITIES_READ) {
    reasonCodes.push('assessment_opportunity_tracking_overflow')
  }
  const boundedOpportunities = opportunities.slice(0, MAX_GUARD_OPPORTUNITIES_READ)
  const opportunitiesById = new Map<Id<'learnAssessmentOpportunities'>, Doc<'learnAssessmentOpportunities'>>()
  const checkedJobIds = new Set<Id<'learnJobs'>>()

  for (const opp of boundedOpportunities) {
    opportunitiesById.set(opp._id, opp)
    const oppRef: RevisionReplacementBlockerReference = {
      kind: 'assessment_opportunity',
      assessmentOpportunityId: opp._id,
      blueprintRevisionId: opp.blueprintRevisionId,
      objectiveId: opp.objectiveId,
      phase: opp.phase,
      purposeKind: opp.purpose.kind,
      ...(opp.contextPins.kind === 'session' ? { studySessionId: opp.contextPins.studySessionId } : {}),
      ...(opp.submissionId ? { submissionId: opp.submissionId } : {}),
    }
    const activePhaseReason = ACTIVE_OPPORTUNITY_PHASE_REASONS[opp.phase]
    if (activePhaseReason) {
      reasonCodes.push(activePhaseReason)
      blockingReferences.push(oppRef)
    }
    else if (opp.submissionId !== undefined && opp.authoritativeAttemptId === undefined && !TERMINAL_OPPORTUNITY_PHASES.has(opp.phase)) {
      reasonCodes.push('unresolved_submission_without_attempt')
      blockingReferences.push(oppRef)
    }
    else if (opp.deliveryGrantId !== undefined && !TERMINAL_OPPORTUNITY_PHASES.has(opp.phase)) {
      reasonCodes.push('active_assessment_delivered')
      blockingReferences.push(oppRef)
    }
    else if ((opp.phase === 'scored_pass' || opp.phase === 'scored_fail') && !opp.authoritativeAttemptId) {
      reasonCodes.push('scored_opportunity_missing_attempt')
      blockingReferences.push(oppRef)
    }
    else if (
      input.replacementKind === 'blueprint_replacement'
      && targetBlueprintId !== undefined
      && opp.blueprintRevisionId === targetBlueprintId
      && (opp.purpose.kind === 'retained_transfer' || opp.purpose.kind === 'measurement_cold' || opp.purpose.kind === 'measurement_delayed')
      && !TERMINAL_OPPORTUNITY_PHASES.has(opp.phase)
    ) {
      reasonCodes.push(`outstanding_${opp.purpose.kind}`)
      blockingReferences.push(oppRef)
    }

    // Verify any scoring job referenced by an opportunity (even on terminalized opportunities!)
    // is fenced and not still live or holding an unresolved provider reservation.
    if (opp.scoringJobId && !checkedJobIds.has(opp.scoringJobId)) {
      checkedJobIds.add(opp.scoringJobId)
      const job = await ctx.db.get(opp.scoringJobId)
      if (job && job.userId === input.userId && isScoringJobType(job.type)) {
        const jobRef: RevisionReplacementBlockerReference = {
          kind: 'scoring_job',
          scoringJobId: job._id,
          jobType: job.type,
          status: job.status,
          ...(job.assessmentOpportunityId ? { assessmentOpportunityId: job.assessmentOpportunityId } : {}),
          ...(job.submissionId ? { submissionId: job.submissionId } : {}),
        }
        if ((ACTIVE_SCORING_JOB_STATUSES as readonly string[]).includes(job.status)) {
          reasonCodes.push(TERMINAL_OPPORTUNITY_PHASES.has(opp.phase) ? 'unfenced_scoring_job' : scoringJobBlockerReason(job))
          blockingReferences.push(jobRef)
        }
        else if (
          (job.providerReservationStatus === 'outstanding' || job.providerReservationStatus === 'ambiguous')
          && !isTerminalizedCancelledJob(job)
          && job.status !== 'succeeded'
        ) {
          reasonCodes.push('active_unresolved_provider_reservation')
          blockingReferences.push(jobRef)
        }
        else if (job.status === 'failed' && !TERMINAL_OPPORTUNITY_PHASES.has(opp.phase)) {
          reasonCodes.push('active_failed_unsettled_scoring_job')
          blockingReferences.push(jobRef)
        }
      }
    }
  }

  // 3. Bounded indexed scan of live/failed scoring jobs (mastery_scoring, calibration_scoring & sealed_response_scoring).
  const inspectScoringJob = async (job: Doc<'learnJobs'>) => {
    if (checkedJobIds.has(job._id)) return
    checkedJobIds.add(job._id)
    if (!isScoringJobType(job.type)) return
    const jobRef: RevisionReplacementBlockerReference = {
      kind: 'scoring_job',
      scoringJobId: job._id,
      jobType: job.type,
      status: job.status,
      ...(job.assessmentOpportunityId ? { assessmentOpportunityId: job.assessmentOpportunityId } : {}),
      ...(job.submissionId ? { submissionId: job.submissionId } : {}),
    }
    if ((ACTIVE_SCORING_JOB_STATUSES as readonly string[]).includes(job.status)) {
      reasonCodes.push(scoringJobBlockerReason(job))
      blockingReferences.push(jobRef)
      return
    }
    if (
      (job.providerReservationStatus === 'outstanding' || job.providerReservationStatus === 'ambiguous')
      && !isTerminalizedCancelledJob(job)
      && job.status !== 'succeeded'
    ) {
      reasonCodes.push('active_unresolved_provider_reservation')
      blockingReferences.push(jobRef)
      return
    }
    if (job.status === 'failed') {
      if (job.assessmentOpportunityId) {
        const opp = opportunitiesById.get(job.assessmentOpportunityId) ?? await ctx.db.get(job.assessmentOpportunityId)
        if (!opp || opp.userId !== input.userId || !TERMINAL_OPPORTUNITY_PHASES.has(opp.phase)) {
          reasonCodes.push('active_failed_unsettled_scoring_job')
          blockingReferences.push(jobRef)
        }
      }
      else if (job.type === 'calibration_scoring' && !job.terminalReason?.startsWith('terminalized_')) {
        reasonCodes.push('active_failed_unsettled_calibration_job')
        blockingReferences.push(jobRef)
      }
      else if (job.type === 'sealed_response_scoring' && !job.terminalReason?.startsWith('terminalized_')) {
        reasonCodes.push('active_failed_unsettled_scoring_job')
        blockingReferences.push(jobRef)
      }
    }
  }

  if (targetBlueprintId) {
    const scoringStatuses: Array<Doc<'learnJobs'>['status']> = [...ACTIVE_SCORING_JOB_STATUSES, 'failed']
    for (const jobType of SCORING_JOB_TYPES) {
      for (const status of scoringStatuses) {
        const rows = await ctx.db.query('learnJobs')
          .withIndex('by_userId_and_blueprintRevisionId_and_type_and_status', q =>
            q.eq('userId', input.userId).eq('blueprintRevisionId', targetBlueprintId).eq('type', jobType).eq('status', status))
          .take(MAX_GUARD_JOBS_PER_BUCKET_READ + 1)
        if (rows.length > MAX_GUARD_JOBS_PER_BUCKET_READ) {
          reasonCodes.push('scoring_job_tracking_overflow')
        }
        for (const job of rows.slice(0, MAX_GUARD_JOBS_PER_BUCKET_READ)) {
          if (job.learningVoidId !== input.learningVoidId) continue
          await inspectScoringJob(job)
        }
      }
    }
  }
  else {
    for (const jobType of SCORING_JOB_TYPES) {
      const rows = await ctx.db.query('learnJobs')
        .withIndex('by_userId_and_learningVoidId_and_type', q =>
          q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('type', jobType))
        .take(MAX_GUARD_OPPORTUNITIES_READ + 1)
      if (rows.length > MAX_GUARD_OPPORTUNITIES_READ) {
        reasonCodes.push('scoring_job_tracking_overflow')
      }
      for (const job of rows.slice(0, MAX_GUARD_OPPORTUNITIES_READ)) {
        await inspectScoringJob(job)
      }
    }
  }

  // 4. Cross-blueprint swap also checks frozen admitted measurement assignments across all
  // allocated horizons (cold, day7, day30). A day-7 miss/failure does NOT waive day-30.
  // Contingent/unadmitted capacity reservations are NOT blockers.
  if (input.replacementKind === 'blueprint_replacement' && targetBlueprintId) {
    const assignments = await ctx.db.query('learnMeasurementAssignments')
      .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId))
      .take(MAX_GUARD_ASSIGNMENTS_READ + 1)
    if (assignments.length > MAX_GUARD_ASSIGNMENTS_READ) {
      reasonCodes.push('measurement_assignment_tracking_overflow')
    }
    for (const assignment of assignments.slice(0, MAX_GUARD_ASSIGNMENTS_READ)) {
      if (
        assignment.blueprintRevisionId !== targetBlueprintId
        || assignment.status !== 'admitted'
        || assignment.protocolStatus !== 'frozen'
        || assignment.invalidatedAt !== undefined
      ) {
        continue
      }
      const assignmentOpps = boundedOpportunities.filter(opp => opp.assignmentId === assignment._id)
      const requiredHorizons: Array<'cold' | 'day7' | 'day30'> = assignment.allocation.kind === 'three_case'
        ? ['cold', 'day7', 'day30']
        : ['cold', assignment.allocation.horizonDays === 7 ? 'day7' : 'day30']

      for (const horizon of requiredHorizons) {
        const expectedHorizonDays = horizon === 'day7' ? 7 : 30
        const matching = assignmentOpps.filter(opp =>
          horizon === 'cold'
            ? opp.purpose.kind === 'measurement_cold'
            : opp.purpose.kind === 'measurement_delayed' && (opp.horizonDays ?? opp.purpose.horizonDays) === expectedHorizonDays)
        const hasTerminal = matching.some(opp => TERMINAL_OPPORTUNITY_PHASES.has(opp.phase))
        if (!hasTerminal) {
          reasonCodes.push(matching.length > 0 ? `outstanding_measurement_${horizon}` : `unmaterialized_measurement_${horizon}`)
          blockingReferences.push({
            kind: 'measurement_assignment',
            assignmentId: assignment._id,
            blueprintRevisionId: assignment.blueprintRevisionId,
            objectiveId: assignment.objectiveId,
            horizon,
          })
        }
      }
    }
  }

  // 5. Plan work pins & Today admission ledger entries.
  if (learningVoid.hasWorkPlanPins === true || planRoot?.hasWorkPlanPins === true) {
    const activePins = await ctx.db.query('learnPlanWorkPins')
      .withIndex('by_userId_and_learningVoidId_and_releasedAt', q =>
        q.eq('userId', input.userId).eq('learningVoidId', input.learningVoidId).eq('releasedAt', undefined))
      .take(MAX_GUARD_PLAN_PINS_READ + 1)
    if (activePins.length > MAX_GUARD_PLAN_PINS_READ) {
      reasonCodes.push('plan_work_pin_tracking_overflow')
    }
    for (const pin of activePins.slice(0, MAX_GUARD_PLAN_PINS_READ)) {
      reasonCodes.push('active_plan_work_pin')
      blockingReferences.push({
        kind: 'plan_work_pin',
        pinId: pin._id,
        ...(pin.studySessionId ? { studySessionId: pin.studySessionId } : {}),
        ...(pin.assessmentOpportunityId ? { assessmentOpportunityId: pin.assessmentOpportunityId } : {}),
      })
    }
  }

  if (learningVoid.hasTodayAuthorities) {
    const ledger = await readTodayAdmissionLedger(ctx, input.userId)
    if (ledger && ledger.entries.length > MAX_TODAY_ADMISSIONS) {
      reasonCodes.push('today_admission_tracking_overflow')
    }
    for (const entry of ledger?.entries ?? []) {
      if (entry.learningVoidId !== input.learningVoidId) continue
      reasonCodes.push('active_today_admission')
      blockingReferences.push({
        kind: 'today_admission',
        assessmentOpportunityId: entry.opportunityId,
        studySessionId: entry.studySessionId,
      })
    }
  }

  if (reasonCodes.length > 0 || blockingReferences.length > 0 || baseDecision.status !== 'allowed') {
    return buildRevisionReplacementDeferredDecision({
      learningVoidId: input.learningVoidId,
      replacementKind: input.replacementKind,
      guardRevision: baseDecision.guardRevision,
      reasonCodes,
      blockingReferences,
    })
  }

  return baseDecision
}

export async function assertRevisionReplacementQuiescent(
  ctx: DatabaseCtx,
  input: Parameters<typeof evaluateRevisionReplacementGuard>[1],
): Promise<Extract<RevisionReplacementDecision, { status: 'allowed' }>> {
  const decision = await evaluateRevisionReplacementGuard(ctx, input)
  if (decision.status !== 'allowed') {
    throw new ConvexError(decision)
  }
  return decision
}

// Fences queued, leased, running, or awaiting_approval session_content_generation jobs
// belonging to a superseded plan or blueprint revision. Preserves dispatch accounting
// (attempts, provider reservation fields) and never touches scoring jobs.
export async function fenceSessionContentGenerationJobs(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    studyPlanRevisionId?: Id<'studyPlanRevisions'>
    retiredSessionIds?: Set<Id<'studySessions'>>
    reason: RevisionReplacementKind
    now: number
  },
): Promise<{ fencedJobIds: Id<'learnJobs'>[] }> {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const jobsToFence = new Map<Id<'learnJobs'>, Doc<'learnJobs'>>()

  const matchesScope = (job: Doc<'learnJobs'>) => {
    if (job.learningVoidId !== input.learningVoidId || job.type !== 'session_content_generation') return false
    if (input.studyPlanRevisionId && job.studyPlanRevisionId === input.studyPlanRevisionId) return true
    if (input.retiredSessionIds && job.studySessionId && input.retiredSessionIds.has(job.studySessionId)) return true
    if (!input.studyPlanRevisionId && input.blueprintRevisionId && job.blueprintRevisionId === input.blueprintRevisionId) return true
    return false
  }

  if (input.blueprintRevisionId) {
    for (const status of ACTIVE_GENERATION_JOB_STATUSES) {
      const rows = await ctx.db.query('learnJobs')
        .withIndex('by_userId_and_blueprintRevisionId_and_type_and_status', q =>
          q.eq('userId', input.userId).eq('blueprintRevisionId', input.blueprintRevisionId!).eq('type', 'session_content_generation').eq('status', status))
        .take(MAX_GUARD_JOBS_PER_BUCKET_READ + 1)
      if (rows.length > MAX_GUARD_JOBS_PER_BUCKET_READ) {
        throw new ConvexError(buildRevisionReplacementDeferredDecision({
          learningVoidId: input.learningVoidId,
          replacementKind: input.reason,
          guardRevision: learningVoid.replacementGuardRevision ?? null,
          reasonCodes: ['generation_job_fencing_overflow'],
        }))
      }
      for (const job of rows) {
        if (matchesScope(job)) jobsToFence.set(job._id, job)
      }
    }
  }
  else if (input.retiredSessionIds) {
    for (const sessionId of input.retiredSessionIds) {
      for (const status of ACTIVE_GENERATION_JOB_STATUSES) {
        const rows = await ctx.db.query('learnJobs')
          .withIndex('by_userId_and_studySessionId_and_type_and_status', q =>
            q.eq('userId', input.userId).eq('studySessionId', sessionId).eq('type', 'session_content_generation').eq('status', status))
          .take(5)
        if (rows.length > 4) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: input.learningVoidId,
            replacementKind: input.reason,
            guardRevision: learningVoid.replacementGuardRevision ?? null,
            reasonCodes: ['generation_job_fencing_overflow'],
          }))
        }
        for (const job of rows) {
          if (matchesScope(job)) jobsToFence.set(job._id, job)
        }
      }
    }
  }

  const terminalReason = input.reason === 'blueprint_replacement' ? 'blueprint_replaced' : 'plan_superseded'
  const fencedJobIds: Id<'learnJobs'>[] = []
  for (const job of jobsToFence.values()) {
    if (job.fallbackScheduledId) {
      try {
        await ctx.scheduler.cancel(job.fallbackScheduledId)
      }
      catch {
        // Already executed or removed before retirement.
      }
    }
    await ctx.db.patch(job._id, {
      status: 'cancelled',
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      followUpJobId: undefined,
      fallbackScheduledId: undefined,
      terminalReason,
      revision: job.revision + 1,
      updatedAt: input.now,
    })
    fencedJobIds.push(job._id)
  }

  return { fencedJobIds }
}

// Retires ONLY unstarted shells on a superseded plan revision and fences their generation
// authority. Never touches completed or cancelled sessions and fails closed if any
// in_progress session is encountered.
export async function retireUnstartedPlanAuthority(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    planRevision: Doc<'studyPlanRevisions'>
    sessions?: Doc<'studySessions'>[]
    retirementStatus: 'cancelled' | 'needs_reschedule'
    reason: RevisionReplacementKind
    auditReasonCode: string
    skipSessionIds?: Set<Id<'studySessions'>>
    now: number
  },
): Promise<{ retiredSessionIds: Id<'studySessions'>[], fencedJobIds: Id<'learnJobs'>[] }> {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  ctx = await withStoredPilotMembership(ctx, { ...learningVoid, learningVoidId: learningVoid._id })
  const ordinarySessions = input.sessions
    ?? await readLearnOrdinaryPlanSessions(ctx, input.userId, input.planRevision._id, MAX_GUARD_SESSION_SCAN, false)
  if (ordinarySessions.length > MAX_GUARD_SESSION_SCAN) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: input.learningVoidId,
      replacementKind: input.reason,
      guardRevision: learningVoid.replacementGuardRevision ?? null,
      reasonCodes: ['session_inventory_overflow'],
    }))
  }

  const sessionsById = new Map<Id<'studySessions'>, Doc<'studySessions'>>()
  for (const session of ordinarySessions) {
    sessionsById.set(session._id, session)
  }
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const dedicatedCompactStates = await ctx.db.query('learnSessionStates')
      .withIndex('by_userId_and_studyPlanRevisionId_and_fixed', q =>
        q.eq('userId', input.userId).eq('studyPlanRevisionId', input.planRevision._id).eq('fixed', true))
      .take(MAX_LEARN_DEDICATED_CHECKS + 1)
    if (dedicatedCompactStates.length > MAX_LEARN_DEDICATED_CHECKS) {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: input.learningVoidId,
        replacementKind: input.reason,
        guardRevision: learningVoid.replacementGuardRevision ?? null,
        reasonCodes: ['dedicated_session_inventory_overflow'],
      }))
    }
    for (const state of dedicatedCompactStates) {
      const projected = projectLearnSessionState(state)
      if (!sessionsById.has(projected._id)) sessionsById.set(projected._id, projected)
    }
    const unprojectedDedicatedChecks = await ctx.db.query('studySessions')
      .withIndex('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', q =>
        q.eq('userId', input.userId)
          .eq('hasCompactState', undefined)
          .eq('studyPlanRevisionId', input.planRevision._id)
          .eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION))
      .take(MAX_LEARN_DEDICATED_CHECKS + 1)
    if (unprojectedDedicatedChecks.length > MAX_LEARN_DEDICATED_CHECKS) {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: input.learningVoidId,
        replacementKind: input.reason,
        guardRevision: learningVoid.replacementGuardRevision ?? null,
        reasonCodes: ['dedicated_session_inventory_overflow'],
      }))
    }
    for (const session of unprojectedDedicatedChecks) {
      if (!sessionsById.has(session._id)) sessionsById.set(session._id, session)
    }
  }
  const sessions = [...sessionsById.values()]

  for (const session of sessions) {
    if (session.status === 'in_progress') {
      throw new ConvexError(buildRevisionReplacementDeferredDecision({
        learningVoidId: input.learningVoidId,
        replacementKind: input.reason,
        guardRevision: learningVoid.replacementGuardRevision ?? null,
        reasonCodes: ['active_in_progress_session'],
        blockingReferences: [{
          kind: 'live_session',
          studySessionId: session._id,
          studyPlanRevisionId: input.planRevision._id,
          status: session.status,
        }],
      }))
    }
  }

  const retiredSessionIds: Id<'studySessions'>[] = []
  for (const session of sessions) {
    if (input.skipSessionIds?.has(session._id)) continue
    if (!RETIREABLE_UNSTARTED_SESSION_STATUSES.has(session.status)) continue
    await patchLearnSession(ctx, session, {
      status: input.retirementStatus,
      revision: session.revision + 1,
      auditReasonCode: input.auditReasonCode,
    })
    retiredSessionIds.push(session._id)
  }

  const { fencedJobIds } = await fenceSessionContentGenerationJobs(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.planRevision.blueprintRevisionId,
    studyPlanRevisionId: input.planRevision._id,
    retiredSessionIds: new Set(retiredSessionIds),
    reason: input.reason,
    now: input.now,
  })

  return { retiredSessionIds, fencedJobIds }
}

// Retires an active or draft study plan belonging to a replaced blueprint, fences all
// pending generation authority on that blueprint, supersedes old plan revisions, and clears
// studyPlans.activeRevisionId so the new blueprint calibrates cleanly and later reuses the
// same stable studyPlans root.
export async function retirePlanForBlueprintReplacement(
  ctx: MutationCtx,
  input: {
    userId: string
    learningVoid: Doc<'learningVoids'>
    previousBlueprintRevisionId: Id<'learnBlueprintRevisions'>
    now: number
  },
): Promise<{
  studyPlanId?: Id<'studyPlans'>
  previousPlanRevisionId?: Id<'studyPlanRevisions'>
  retiredSessionIds: Id<'studySessions'>[]
  fencedJobIds: Id<'learnJobs'>[]
}> {
  ctx = await withStoredPilotMembership(ctx, { ...input.learningVoid, learningVoidId: input.learningVoid._id })
  const plans = await ctx.db.query('studyPlans')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', input.learningVoid._id))
    .take(2)
  if (plans.length > 1) {
    throw new ConvexError(buildRevisionReplacementDeferredDecision({
      learningVoidId: input.learningVoid._id,
      replacementKind: 'blueprint_replacement',
      guardRevision: input.learningVoid.replacementGuardRevision ?? null,
      reasonCodes: ['study_plan_identity_ambiguous'],
    }))
  }

  const retiredSessionIds: Id<'studySessions'>[] = []
  const fencedJobIds: Id<'learnJobs'>[] = []
  let previousPlanRevisionId: Id<'studyPlanRevisions'> | undefined
  const planRoot = plans[0]

  if (planRoot) {
    if (planRoot.activeRevisionId) {
      const activePlan = await ctx.db.get(planRoot.activeRevisionId)
      if (!activePlan || activePlan.userId !== input.userId || activePlan.learningVoidId !== input.learningVoid._id) {
        throw new ConvexError(buildRevisionReplacementDeferredDecision({
          learningVoidId: input.learningVoid._id,
          replacementKind: 'blueprint_replacement',
          guardRevision: input.learningVoid.replacementGuardRevision ?? null,
          reasonCodes: ['active_plan_pointer_invalid'],
        }))
      }
      const retired = await retireUnstartedPlanAuthority(ctx, {
        userId: input.userId,
        learningVoidId: input.learningVoid._id,
        planRevision: activePlan,
        retirementStatus: 'cancelled',
        reason: 'blueprint_replacement',
        auditReasonCode: 'blueprint_replaced',
        now: input.now,
      })
      retiredSessionIds.push(...retired.retiredSessionIds)
      fencedJobIds.push(...retired.fencedJobIds)

      if (planRoot.reflowAuthority) {
        if (
          planRoot.reflowAuthority.ancestors.length > MAX_GUARD_CARRIED_ANCESTORS_READ
          || planRoot.reflowAuthority.legacyParentRevisionId !== undefined
        ) {
          throw new ConvexError(buildRevisionReplacementDeferredDecision({
            learningVoidId: input.learningVoid._id,
            replacementKind: 'blueprint_replacement',
            guardRevision: input.learningVoid.replacementGuardRevision ?? null,
            reasonCodes: ['carried_session_tracking_overflow'],
          }))
        }
        const retiredPlanIds = new Set<Id<'studyPlanRevisions'>>([activePlan._id])
        for (const ancestor of planRoot.reflowAuthority.ancestors.slice(0, MAX_GUARD_CARRIED_ANCESTORS_READ)) {
          if (retiredPlanIds.has(ancestor.id)) continue
          retiredPlanIds.add(ancestor.id)
          const ancestorPlan = await ctx.db.get(ancestor.id)
          if (!ancestorPlan || ancestorPlan.userId !== input.userId || ancestorPlan.learningVoidId !== input.learningVoid._id) continue
          const ancestorRetired = await retireUnstartedPlanAuthority(ctx, {
            userId: input.userId,
            learningVoidId: input.learningVoid._id,
            planRevision: ancestorPlan,
            retirementStatus: 'cancelled',
            reason: 'blueprint_replacement',
            auditReasonCode: 'blueprint_replaced',
            now: input.now,
          })
          for (const sessionId of ancestorRetired.retiredSessionIds) {
            if (!retiredSessionIds.includes(sessionId)) retiredSessionIds.push(sessionId)
          }
          for (const jobId of ancestorRetired.fencedJobIds) {
            if (!fencedJobIds.includes(jobId)) fencedJobIds.push(jobId)
          }
        }
      }

      await ctx.db.patch(activePlan._id, {
        status: 'superseded',
        recordRevision: (activePlan.recordRevision ?? 0) + 1,
        updatedAt: input.now,
      })
      await ctx.db.patch(planRoot._id, {
        activeRevisionId: undefined,
        reflowAuthority: undefined,
        hasCarriedApplications: undefined,
        revision: planRoot.revision + 1,
        updatedAt: input.now,
      })
      previousPlanRevisionId = activePlan._id
    }

    const latestPlanRevision = await ctx.db.query('studyPlanRevisions')
      .withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', input.userId).eq('studyPlanId', planRoot._id))
      .order('desc')
      .first()
    if (
      latestPlanRevision
      && latestPlanRevision.status === 'draft'
      && latestPlanRevision.blueprintRevisionId === input.previousBlueprintRevisionId
    ) {
      await ctx.db.patch(latestPlanRevision._id, {
        status: 'superseded',
        recordRevision: (latestPlanRevision.recordRevision ?? 0) + 1,
        updatedAt: input.now,
      })
    }
  }

  // Fence any remaining generation jobs pinned to the superseded blueprint (e.g. from older plan revisions).
  const remainingFenced = await fenceSessionContentGenerationJobs(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoid._id,
    blueprintRevisionId: input.previousBlueprintRevisionId,
    reason: 'blueprint_replacement',
    now: input.now,
  })
  for (const jobId of remainingFenced.fencedJobIds) {
    if (!fencedJobIds.includes(jobId)) fencedJobIds.push(jobId)
  }

  return {
    ...(planRoot ? { studyPlanId: planRoot._id } : {}),
    ...(previousPlanRevisionId ? { previousPlanRevisionId } : {}),
    retiredSessionIds,
    fencedJobIds,
  }
}

// Bounded, owner-scoped read-only historical projection across superseded blueprints and
// study plans. Never grants execution authority and never leaks rubrics, criterion keys,
// or internal teaching epoch pins.
export async function readCompletedHistoryProjection(
  ctx: DatabaseCtx,
  input: {
    userId: string
    learningVoidId: Id<'learningVoids'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
    allowPilotInternal?: boolean
    maxPlanRevisions?: number
    maxSessionsPerPlan?: number
    maxAttemptsPerBlueprint?: number
  },
) {
  const learningVoid = await ctx.db.get(input.learningVoidId)
  if (!learningVoid || learningVoid.userId !== input.userId) return null
  if (input.expectedTeachingExecutionRef) {
    const actual = learningVoid.teachingExecutionRef
    if (
      !actual
      || actual.version !== input.expectedTeachingExecutionRef.version
      || actual.kind !== input.expectedTeachingExecutionRef.kind
      || actual.epochId !== input.expectedTeachingExecutionRef.epochId
      || actual.digest !== input.expectedTeachingExecutionRef.digest
    ) {
      return null
    }
  }
  else if (!isLegacyTeachingAllowed([learningVoid.teachingExecutionRef])) {
    return null
  }
  const folder = await getLiveFolder(ctx, input.userId, learningVoid.folderId)
  if (!folder) return null
  if (!input.allowPilotInternal && (hasStoredPilotScope(learningVoid) || hasStoredPilotScope(folder))) {
    return null
  }
  if (await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, input.userId)) {
    return null
  }

  const maxPlans = Math.min(MAX_HISTORY_PLANS_READ, Math.max(1, input.maxPlanRevisions ?? MAX_HISTORY_PLANS_READ))
  const maxSessions = Math.min(MAX_GUARD_SESSION_SCAN, Math.max(1, input.maxSessionsPerPlan ?? 128))
  const maxAttempts = Math.min(MAX_HISTORY_ATTEMPTS_PER_BLUEPRINT_READ, Math.max(1, input.maxAttemptsPerBlueprint ?? MAX_HISTORY_ATTEMPTS_PER_BLUEPRINT_READ))

  const blueprintRevisions = await ctx.db.query('learnBlueprintRevisions')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', learningVoid._id))
    .take(MAX_HISTORY_BLUEPRINTS_READ)

  const plans = await ctx.db.query('studyPlans')
    .withIndex('by_userId_and_learningVoidId', q => q.eq('userId', input.userId).eq('learningVoidId', learningVoid._id))
    .take(2)
  const planRoot = plans.length === 1 ? plans[0]! : null
  const planRevisions = planRoot
    ? await ctx.db.query('studyPlanRevisions')
        .withIndex('by_userId_and_studyPlanId_and_revision', q => q.eq('userId', input.userId).eq('studyPlanId', planRoot._id))
        .order('desc')
        .take(maxPlans)
    : []

  const completedSessions: Array<{
    studySessionId: Id<'studySessions'>
    studyPlanRevisionId: Id<'studyPlanRevisions'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    primaryObjectiveId: Id<'learnObjectives'>
    scheduledStartAt: number
    scheduledEndAt?: number
    startedSessionContentId?: Id<'sessionContent'>
    startedSessionContentRevision?: number
    isActivePlanRevision: boolean
    executionAuthority: 'read_only_history'
  }> = []

  for (const planRev of planRevisions) {
    const rows = await readLearnOrdinaryPlanSessions(ctx, input.userId, planRev._id, maxSessions, false)
    for (const session of rows.slice(0, maxSessions)) {
      if (session.status !== 'completed') continue
      completedSessions.push({
        studySessionId: session._id,
        studyPlanRevisionId: planRev._id,
        ...(planRev.blueprintRevisionId ? { blueprintRevisionId: planRev.blueprintRevisionId } : {}),
        primaryObjectiveId: session.primaryObjectiveId,
        scheduledStartAt: session.scheduledStartAt,
        ...(session.scheduledEndAt !== undefined ? { scheduledEndAt: session.scheduledEndAt } : {}),
        ...(session.startedSessionContentId ? { startedSessionContentId: session.startedSessionContentId } : {}),
        ...(session.startedSessionContentRevision !== undefined ? { startedSessionContentRevision: session.startedSessionContentRevision } : {}),
        isActivePlanRevision: planRoot?.activeRevisionId === planRev._id,
        executionAuthority: 'read_only_history',
      })
    }
  }

  const attempts: Array<{
    attemptId: Id<'masteryAttempts'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    kind: Doc<'masteryAttempts'>['kind']
    attemptedAt: number
    serverScorePercent?: number
    masteryStateAfter?: Doc<'masteryAttempts'>['masteryStateAfter']
    isActiveBlueprintRevision: boolean
    executionAuthority: 'read_only_history'
  }> = []

  for (const bp of blueprintRevisions) {
    const bpAttempts = await ctx.db.query('masteryAttempts')
      .withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', input.userId).eq('blueprintRevisionId', bp._id))
      .take(maxAttempts)
    for (const attempt of bpAttempts) {
      attempts.push({
        attemptId: attempt._id,
        blueprintRevisionId: attempt.blueprintRevisionId,
        objectiveId: attempt.objectiveId,
        kind: attempt.kind,
        attemptedAt: attempt.attemptedAt,
        ...(attempt.serverScorePercent !== undefined ? { serverScorePercent: attempt.serverScorePercent } : {}),
        ...(attempt.masteryStateAfter !== undefined ? { masteryStateAfter: attempt.masteryStateAfter } : {}),
        isActiveBlueprintRevision: learningVoid.activeBlueprintRevisionId === bp._id,
        executionAuthority: 'read_only_history',
      })
    }
  }

  return {
    learningVoidId: learningVoid._id,
    activeBlueprintRevisionId: learningVoid.activeBlueprintRevisionId ?? null,
    studyPlanId: planRoot?._id ?? null,
    activeStudyPlanRevisionId: planRoot?.activeRevisionId ?? null,
    executionAuthority: 'read_only_history' as const,
    blueprintRevisions: blueprintRevisions.map(bp => ({
      blueprintRevisionId: bp._id,
      revision: bp.revision,
      status: bp.status,
      isActive: learningVoid.activeBlueprintRevisionId === bp._id,
      acceptedAt: bp.acceptedAt ?? null,
      executionAuthority: 'read_only_history' as const,
    })),
    planRevisions: planRevisions.map(planRev => ({
      studyPlanRevisionId: planRev._id,
      revision: planRev.revision,
      status: planRev.status,
      parentRevisionId: planRev.parentRevisionId ?? null,
      blueprintRevisionId: planRev.blueprintRevisionId ?? null,
      progressionChangeReason: planRev.progressionChangeReason ?? null,
      replacementGuardRevision: planRev.replacementGuardRevision ?? null,
      isActive: planRoot?.activeRevisionId === planRev._id,
      acceptedAt: planRev.acceptedAt ?? null,
      executionAuthority: 'read_only_history' as const,
    })),
    completedSessions,
    attempts,
  }
}
