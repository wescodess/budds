import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { hasLearnV2Access } from './learnV2Access'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { hasStoredPilotScope } from './learnV2PilotBoundary'
import { getLearnSession } from './learnV2SessionStates'
import { readLearnPlanPinReleaseTarget, releaseLearnPlanPinRecord } from './learnV2PlanPins'
import { finalizePinnedPlanWork } from './learnV2PlanWorkExpiry'
import { LEARN_DUE_WORK_LEASE_MS } from './learnV2DueWorkQueue'
import {
  grantLearnAssessmentDeliveryForOwner,
  readLearnAssessmentForOwner,
  readLearnAssessmentStateForOwner,
} from './learnV2AssessmentDelivery'
import { acceptPhaseDFormativeResponseForOwner } from './learnV2FormativeFeedback'
import {
  acceptLearnResponseForOwner,
  getLearnResponseStateForOwner,
  terminalizeLearnResponseForOwner,
} from './learnV2Responses'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef } from './learnV2TeachingErrors'
import type {
  InternalTeachingContinuationGuard,
  VersionedTeachingEnrollmentGuard,
  VersionedTeachingTxGuard,
} from './learnV2TeachingSlice5Guards'
import type { LearnResponseTarget } from '../../shared/learn-v2-responses'
import type { LearnV2AcceptResponseCommand } from './learnV2PublicContract'

/**
 * Owner Decision #30 boundary: treatment measurement enrollment refuses by default
 * until #362 approves protocol parameters (`ownerPolicy.treatmentMeasurementEnrollment === 'allow'`).
 * Even if an epoch permits enrollment, all parent refs and live non-pilot folder scope must agree.
 */
export async function enrollTreatmentMeasurementProspectInTx(
  ctx: MutationCtx,
  userId: string,
  target:
    | { kind: 'session', studySessionId: Id<'studySessions'> }
    | { kind: 'canvas', threadId: Id<'learningThreads'>, activityId: Id<'learningThreadActivities'> },
  guard: VersionedTeachingEnrollmentGuard,
): Promise<{ status: 'admitted' | 'excluded' | 'unavailable', reasonCode?: string } | null> {
  if (!await hasLearnV2Access(ctx, userId)) return null
  if (target.kind === 'session') {
    const session = await getLearnSession(ctx, target.studySessionId)
    if (!session || session.userId !== userId) return null
    const plan = await ctx.db.get(session.studyPlanRevisionId)
    if (!plan || plan.userId !== userId) return null
    const studyPlan = await ctx.db.get(plan.studyPlanId)
    const learningVoid = await ctx.db.get(plan.learningVoidId)
    const blueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
    const folder = learningVoid ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
    if (!studyPlan || studyPlan.userId !== userId || !learningVoid || learningVoid.userId !== userId
      || !blueprint || blueprint.userId !== userId || !folder) {
      return null
    }
    const decision = guard.resolveEnrollment({
      rawRefs: [
        session.teachingExecutionRef,
        plan.teachingExecutionRef,
        studyPlan.teachingExecutionRef,
        blueprint.teachingExecutionRef,
        learningVoid.teachingExecutionRef,
      ],
      pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan)
        && !hasStoredPilotScope(studyPlan) && !hasStoredPilotScope(blueprint)
        && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder),
      surface: 'other',
    })
    if (!decision.allowed) return null
    return { status: 'unavailable', reasonCode: 'protocol_not_frozen' }
  }
  if (!await hasAdaptiveExperienceAccess(ctx, userId)) return null
  const [thread, activity] = await Promise.all([
    ctx.db.get(target.threadId),
    ctx.db.get(target.activityId),
  ])
  if (!thread || thread.userId !== userId || !activity || activity.userId !== userId || activity.threadId !== thread._id) {
    return null
  }
  const rawRefs: unknown[] = [thread.teachingExecutionRef, activity.teachingExecutionRef]
  let pilotAllows = !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity)
  if (thread.learningVoidId) {
    const learningVoid = await ctx.db.get(thread.learningVoidId)
    const folder = learningVoid ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
    if (!learningVoid || learningVoid.userId !== userId || !folder) return null
    rawRefs.push(learningVoid.teachingExecutionRef)
    pilotAllows &&= !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
  }
  const decision = guard.resolveEnrollment({
    rawRefs,
    pilotAllows,
    surface: 'canvas',
  })
  if (!decision.allowed) return null
  return { status: 'unavailable', reasonCode: 'protocol_not_frozen' }
}

/**
 * Recovers due or expired treatment `learnMeasurementDueWork` rows (such as `plan_pin_release`)
 * under fail-closed cross-parent `teachingExecutionRef` agreement without rebinding.
 */
export async function recoverTreatmentDueWorkInTx(
  ctx: MutationCtx,
  args: { userId: string, workId: Id<'learnMeasurementDueWork'> },
  guard: InternalTeachingContinuationGuard,
): Promise<{ status: 'released' | 'rescheduled' | 'skipped' }> {
  const work = await ctx.db.get(args.workId)
  if (!work || work.userId !== args.userId || work.kind !== 'plan_pin_release') {
    return { status: 'skipped' }
  }
  if (work.inFlight && work.scheduledFunctionId) {
    const receipt = await ctx.db.system.get(work.scheduledFunctionId)
    if (receipt?.state.kind === 'pending' || receipt?.state.kind === 'inProgress') {
      return { status: 'skipped' }
    }
  }
  const pin = work.workPlanPinId ? await ctx.db.get(work.workPlanPinId) : null
  const learningVoidId = pin?.learningVoidId ?? work.learningVoidId
  const learningVoid = learningVoidId ? await ctx.db.get(learningVoidId) : null
  const folder = learningVoid ? await getLiveFolder(ctx, args.userId, learningVoid.folderId) : null
  if (!learningVoid || learningVoid.userId !== args.userId || !folder) {
    return { status: 'skipped' }
  }
  const studyPlan = pin ? await ctx.db.get(pin.studyPlanId) : null
  const planRevision = pin ? await ctx.db.get(pin.studyPlanRevisionId) : null
  const opportunity = pin?.assessmentOpportunityId ? await ctx.db.get(pin.assessmentOpportunityId) : null
  const session = pin?.studySessionId ? await getLearnSession(ctx, pin.studySessionId) : null
  const thread = pin?.threadId ? await ctx.db.get(pin.threadId) : null
  const canvasActivityId = opportunity?.contextPins.kind === 'session' ? opportunity.contextPins.canvas?.activityId : undefined
  const activity = canvasActivityId ? await ctx.db.get(canvasActivityId) : null
  const submission = opportunity?.submissionId ? await ctx.db.get(opportunity.submissionId) : null
  if ((pin && (pin.userId !== args.userId || !studyPlan || studyPlan.userId !== args.userId || !planRevision || planRevision.userId !== args.userId))
    || (opportunity && opportunity.userId !== args.userId)
    || (session && session.userId !== args.userId)
    || (thread && thread.userId !== args.userId)
    || (activity && activity.userId !== args.userId)
    || (submission && submission.userId !== args.userId)) {
    return { status: 'skipped' }
  }
  const rawRefs: unknown[] = [
    work.teachingExecutionRef,
    learningVoid.teachingExecutionRef,
    ...(pin ? [pin.teachingExecutionRef] : []),
    ...(studyPlan ? [studyPlan.teachingExecutionRef] : []),
    ...(planRevision ? [planRevision.teachingExecutionRef] : []),
    ...(opportunity ? [opportunity.teachingExecutionRef] : []),
    ...(session ? [session.teachingExecutionRef] : []),
    ...(thread ? [thread.teachingExecutionRef] : []),
    ...(activity ? [activity.teachingExecutionRef] : []),
    ...(submission ? [submission.teachingExecutionRef] : []),
  ]
  const pilotAllows = !hasStoredPilotScope(work) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
    && (!pin || !hasStoredPilotScope(pin))
    && (!studyPlan || !hasStoredPilotScope(studyPlan))
    && (!planRevision || !hasStoredPilotScope(planRevision))
    && (!opportunity || !hasStoredPilotScope(opportunity))
    && (!session || !hasStoredPilotScope(session))
    && (!thread || !hasStoredPilotScope(thread))
    && (!activity || !hasStoredPilotScope(activity))
    && (!submission || !hasStoredPilotScope(submission))
  const surface = thread || activity ? 'canvas' as const : 'other' as const
  try {
    requireTreatmentTeachingRef(guard, { rawRefs, pilotAllows, surface })
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return { status: 'skipped' }
    throw error
  }
  const now = Date.now()
  const activeTarget = await readLearnPlanPinReleaseTarget(ctx, work)
  if (!activeTarget) {
    await ctx.db.delete(work._id)
    return { status: 'released' }
  }
  const outcome = await finalizePinnedPlanWork(ctx, activeTarget, now, {
    ...(session ? { session } : {}),
    ...(opportunity ? { assessment: opportunity } : {}),
    sweep: true,
  })
  const refreshed = await ctx.db.get(activeTarget._id)
  if (outcome !== null || !refreshed || refreshed.releasedAt !== undefined) {
    if (refreshed && refreshed.releasedAt === undefined) {
      await releaseLearnPlanPinRecord(ctx, refreshed, now, work)
    } else if (await ctx.db.get(work._id)) {
      await ctx.db.delete(work._id)
    }
    return { status: 'released' }
  }
  const nextAttemptAt = Math.min(work.dueAt, now + LEARN_DUE_WORK_LEASE_MS)
  await ctx.db.patch(work._id, {
    inFlight: false,
    scheduledFunctionId: undefined,
    nextAttemptAt: Math.max(now + 60_000, nextAttemptAt),
    updatedAt: now,
  })
  return { status: 'rescheduled' }
}

export async function grantTreatmentAssessmentDeliveryInTx(
  ctx: MutationCtx,
  userId: string,
  args: {
    assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
    expectedRevision: number
    idempotencyKey: string
    flow: 'today' | 'canvas'
  },
  guard: VersionedTeachingTxGuard,
) {
  try {
    return await grantLearnAssessmentDeliveryForOwner(ctx, userId, args, undefined, undefined, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function getTreatmentAssessmentInTx(
  ctx: QueryCtx,
  userId: string,
  args: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, flow: 'today' | 'canvas' },
  guard: VersionedTeachingTxGuard,
) {
  try {
    return await readLearnAssessmentForOwner(ctx, userId, args.assessmentOpportunityId, args.flow, undefined, undefined, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function getTreatmentAssessmentStateInTx(
  ctx: QueryCtx,
  userId: string,
  args: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, flow: 'today' | 'canvas' },
  guard: VersionedTeachingTxGuard,
) {
  try {
    return await readLearnAssessmentStateForOwner(ctx, userId, args.assessmentOpportunityId, args.flow, undefined, undefined, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function acceptTreatmentResponseInTx(
  ctx: MutationCtx,
  userId: string,
  submission: LearnV2AcceptResponseCommand,
  guard: VersionedTeachingTxGuard,
) {
  if (!('response' in submission) || !('responseSlotId' in submission.response.target)) {
    throw new Error('Invalid Learn request')
  }
  try {
    return await acceptPhaseDFormativeResponseForOwner(ctx, userId, submission, acceptLearnResponseForOwner, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function getTreatmentResponseStateInTx(
  ctx: QueryCtx,
  userId: string,
  target: LearnResponseTarget,
  submissionId: Id<'learnResponses'> | undefined,
  guard: VersionedTeachingTxGuard,
) {
  try {
    return await getLearnResponseStateForOwner(ctx, userId, target, submissionId, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}

export async function terminalizeTreatmentResponseInTx(
  ctx: MutationCtx,
  userId: string,
  command: {
    version: 'learn-v2.public-api.v1'
    idempotencyKey: string
    target: LearnResponseTarget
    expectedRevision: number
    reason: 'cancelled' | 'abandoned'
  },
  guard: VersionedTeachingTxGuard,
) {
  try {
    return await terminalizeLearnResponseForOwner(ctx, userId, command, guard)
  }
  catch (error) {
    if (error instanceof LearnTeachingUnavailableError) return null
    throw error
  }
}
