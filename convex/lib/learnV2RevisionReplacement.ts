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
// Never returns a successful stub when epochs or admission controls are off.
export function isPhaseDProgressionEnabled(flow: 'today' | 'canvas' = 'today'): boolean {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return false
  return flow === 'canvas'
    ? LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === true
    : LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission === true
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
  const trackingMode = input.trackingMode ?? existing?.trackingMode ?? 'indexed_v1'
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
  const blueprintRevision = await ctx.db.get(input.blueprintRevisionId)
  if (!blueprintRevision || blueprintRevision.userId !== input.userId || blueprintRevision.learningVoidId !== input.learningVoidId) {
    throw new Error('Protected work blueprint revision does not belong to the owned Learning Void')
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
  const [blueprintRevision, objective] = await Promise.all([
    ctx.db.get(input.blueprintRevisionId),
    ctx.db.get(input.objectiveId),
  ])
  if (!blueprintRevision || blueprintRevision.userId !== input.userId || blueprintRevision.learningVoidId !== input.learningVoidId) {
    throw new Error('Earned obligation blueprint revision does not belong to the owned Learning Void')
  }
  if (!objective || objective.userId !== input.userId || objective.blueprintRevisionId !== input.blueprintRevisionId) {
    throw new Error('Earned obligation objective does not belong to the scoped blueprint revision')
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
  await requireOwnedVoid(ctx, input.userId, input.snapshot.learningVoidId)
  const session = await ctx.db.get(input.snapshot.studySessionId)
  if (!session || session.userId !== input.userId) {
    throw new Error('Readiness admission snapshot session is not owned by the authenticated user')
  }

  for (const sourceSnapshotId of input.snapshot.sourceSnapshotIds) {
    const sourceSnapshot = await ctx.db.get(sourceSnapshotId)
    if (!sourceSnapshot || sourceSnapshot.userId !== input.userId || sourceSnapshot.learningVoidId !== input.snapshot.learningVoidId) {
      throw new Error('Readiness admission snapshot references a foreign source snapshot')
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
): Promise<RevisionReplacementDecision> {
  return await readRevisionReplacementBlockers(ctx, input)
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
> {
  const replay = await readRevisionHandoffReceipt(ctx, {
    userId: input.userId,
    learningVoidId: input.learningVoidId,
    command: input.command,
    idempotencyKeyHash: input.idempotencyKeyHash,
    requestDigest: input.requestDigest,
  })
  if (replay.status !== 'absent') return replay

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
