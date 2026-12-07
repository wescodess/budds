import { ConvexError } from 'convex/values'
import {
  LEARN_V2_OPEN_APPLICATION_VERSION,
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
import { LEARN_V2_CALIBRATION_WORKLOAD_VERSION } from '../../shared/learn-v2-scheduling'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'

type DatabaseCtx = MutationCtx | QueryCtx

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
