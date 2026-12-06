import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import { getLearnSession } from './learnV2SessionStates'
import { getLiveFolder } from './folderAncestry'
import { LearnAccessError } from '../../shared/learn-v2-errors'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx, MutationCtx } from '../_generated/server'
import type { LearnResponseTarget } from '../../shared/learn-v2-responses'
import { requireAuth } from './auth'
import { hasLearnV2Access } from './learnV2Access'
import { hasAdaptiveExperienceAccess } from './adaptiveLearnAccess'
import { isLegacyTeachingAllowed } from './learnV2TeachingLegacyGuard'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { LearnTeachingUnavailableError, requireTreatmentTeachingRef } from './learnV2TeachingErrors'
import type { StoredLearnTeachingExecutionRef } from './learnV2TeachingExecution'
import type { AnyTeachingTxGuard } from './learnV2TeachingSlice5Guards'

type ReadContext = QueryCtx | MutationCtx
type ResponseScope = Doc<'learnAssessmentOpportunities'> | Doc<'learnResponseSlots'> | Doc<'learnResponses'>
export class TeachingScopeBlockedError extends LearnAccessError {
  readonly teachingScopeBlocked = true
  constructor() { super('Learn access denied') }
}

export function isTeachingScopeBlockedError(error: unknown): boolean {
  return error instanceof TeachingScopeBlockedError
    || (typeof error === 'object' && error !== null && 'teachingScopeBlocked' in error && error.teachingScopeBlocked === true)
}

export async function isLegacyOpportunityChainAllowed(
  ctx: ReadContext,
  row: Doc<'learnAssessmentOpportunities'> | null | undefined,
): Promise<boolean> {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS || !row) return true
  if (!isLegacyTeachingAllowed([row.teachingExecutionRef])) return false
  const [learningVoid, blueprint, exposure, pin] = await Promise.all([
    ctx.db.get(row.learningVoidId),
    ctx.db.get(row.blueprintRevisionId),
    row.deliveryGrantId ? ctx.db.get(row.deliveryGrantId) : null,
    row.workPlanPinId ? ctx.db.get(row.workPlanPinId) : null,
  ])
  if (!isLegacyTeachingAllowed([
    learningVoid?.teachingExecutionRef,
    blueprint?.teachingExecutionRef,
    exposure?.teachingExecutionRef,
    pin?.teachingExecutionRef,
  ])) {
    return false
  }
  if (row.contextPins.kind !== 'calibration') {
    const [plan, revision] = await Promise.all([
      ctx.db.get(row.contextPins.studyPlanId),
      ctx.db.get(row.contextPins.studyPlanRevisionId),
    ])
    if (!isLegacyTeachingAllowed([plan?.teachingExecutionRef, revision?.teachingExecutionRef])) {
      return false
    }
    if (row.contextPins.kind === 'session') {
      const [session, content] = await Promise.all([
        getLearnSession(ctx, row.contextPins.studySessionId),
        ctx.db.get(row.contextPins.sessionContentId),
      ])
      if (!isLegacyTeachingAllowed([session?.teachingExecutionRef, content?.teachingExecutionRef])) {
        return false
      }
      if (row.contextPins.canvas) {
        const [thread, activity] = await Promise.all([
          ctx.db.get(row.contextPins.canvas.threadId),
          ctx.db.get(row.contextPins.canvas.activityId),
        ])
        if (!isLegacyTeachingAllowed([thread?.teachingExecutionRef, activity?.teachingExecutionRef], { surface: 'canvas' })) {
          return false
        }
      }
    }
  }
  return true
}

function deny(): never { throw new LearnAccessError('Learn access denied') }

async function requireResponseScope(
  ctx: ReadContext,
  userId: string,
  row: ResponseScope,
  teachingGuard?: AnyTeachingTxGuard,
): Promise<StoredLearnTeachingExecutionRef | undefined> {
  if (row.userId !== userId) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  if (row.scopeKind === 'standalone') {
    const [thread, activity] = await Promise.all([ctx.db.get(row.threadId), ctx.db.get(row.activityId)])
    if (!teachingGuard && !isLegacyTeachingAllowed([row.teachingExecutionRef, thread?.teachingExecutionRef, activity?.teachingExecutionRef], { surface: 'canvas' })) {
      throw new TeachingScopeBlockedError()
    }
    if (!thread || thread.userId !== userId || thread.authorityKind !== 'standalone'
      || hasStoredPilotScope(thread) || hasStoredPilotScope(activity)
      || !activity || activity.userId !== userId || activity.threadId !== thread._id
      || !(await hasAdaptiveExperienceAccess(ctx, userId))) {
      if (teachingGuard) throw new LearnTeachingUnavailableError()
      deny()
    }
    const rawRefs = [row.teachingExecutionRef, thread.teachingExecutionRef, activity.teachingExecutionRef]
    if (!teachingGuard) {
      if (!isLegacyTeachingAllowed(rawRefs, { surface: 'canvas' })) throw new TeachingScopeBlockedError()
      return undefined
    }
    return requireTreatmentTeachingRef(teachingGuard, {
      rawRefs,
      pilotAllows: !hasStoredPilotScope(row) && !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity),
      surface: 'canvas',
    })
  }
  const [learningVoid, blueprint, objective] = await Promise.all([
    ctx.db.get(row.learningVoidId), ctx.db.get(row.blueprintRevisionId), ctx.db.get(row.objectiveId),
  ])
  if (!teachingGuard && !isLegacyTeachingAllowed([row.teachingExecutionRef, learningVoid?.teachingExecutionRef, blueprint?.teachingExecutionRef])) {
    throw new TeachingScopeBlockedError()
  }
  if (!learningVoid || learningVoid.userId !== userId || !blueprint || blueprint.userId !== userId
    || hasStoredPilotScope(learningVoid) && await isRetiringPilot(ctx, { learningVoidId: row.learningVoidId }, userId)
    || blueprint.learningVoidId !== learningVoid._id || !objective || objective.userId !== userId
    || objective.blueprintRevisionId !== blueprint._id || !(await hasLearnV2Access(ctx, userId))) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  const rawRefs: unknown[] = [row.teachingExecutionRef, learningVoid.teachingExecutionRef, blueprint.teachingExecutionRef]
  let pilotAllows = !hasStoredPilotScope(row) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(blueprint)
  let surface: 'canvas' | 'other' = 'other'
  if (teachingGuard) {
    const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
    if (!folder) throw new LearnTeachingUnavailableError()
    pilotAllows &&= !hasStoredPilotScope(folder)
  }
  if (row.contextPins.kind !== 'calibration') {
    const pins = row.contextPins
    const [plan, revision] = await Promise.all([ctx.db.get(pins.studyPlanId), ctx.db.get(pins.studyPlanRevisionId)])
    if (!teachingGuard && !isLegacyTeachingAllowed([plan?.teachingExecutionRef, revision?.teachingExecutionRef])) {
      throw new TeachingScopeBlockedError()
    }
    if (!plan || plan.userId !== userId || plan.learningVoidId !== learningVoid._id
      || !revision || revision.userId !== userId || revision.studyPlanId !== plan._id || revision.learningVoidId !== learningVoid._id) {
      if (teachingGuard) throw new LearnTeachingUnavailableError()
      deny()
    }
    rawRefs.push(plan.teachingExecutionRef, revision.teachingExecutionRef)
    pilotAllows &&= !hasStoredPilotScope(plan) && !hasStoredPilotScope(revision)
    if (pins.kind === 'session') {
      const [session, content] = await Promise.all([getLearnSession(ctx, pins.studySessionId), ctx.db.get(pins.sessionContentId)])
      if (!teachingGuard && !isLegacyTeachingAllowed([session?.teachingExecutionRef, content?.teachingExecutionRef])) {
        throw new TeachingScopeBlockedError()
      }
      if (!session || session.userId !== userId || session.studyPlanRevisionId !== revision._id
        || !content || content.userId !== userId || content.studySessionId !== session._id
        || content.blueprintRevisionId !== blueprint._id) {
        if (teachingGuard) throw new LearnTeachingUnavailableError()
        deny()
      }
      rawRefs.push(session.teachingExecutionRef, content.teachingExecutionRef)
      pilotAllows &&= !hasStoredPilotScope(session) && !hasStoredPilotScope(content)
      if (pins.canvas) {
        const [thread, activity] = await Promise.all([ctx.db.get(pins.canvas.threadId), ctx.db.get(pins.canvas.activityId)])
        if (!teachingGuard && !isLegacyTeachingAllowed([thread?.teachingExecutionRef, activity?.teachingExecutionRef], { surface: 'canvas' })) {
          throw new TeachingScopeBlockedError()
        }
        if (!thread || thread.userId !== userId || thread.authorityKind !== 'v2_mission' || thread.learningVoidId !== learningVoid._id
          || !activity || activity.userId !== userId || activity.threadId !== thread._id || activity.sessionContentId !== content._id
          || !(await hasAdaptiveExperienceAccess(ctx, userId))) {
          if (teachingGuard) throw new LearnTeachingUnavailableError()
          deny()
        }
        rawRefs.push(thread.teachingExecutionRef, activity.teachingExecutionRef)
        pilotAllows &&= !hasStoredPilotScope(thread) && !hasStoredPilotScope(activity)
        surface = 'canvas'
      }
    }
  }
  if (!teachingGuard) {
    if (!isLegacyTeachingAllowed(rawRefs, { surface })) throw new TeachingScopeBlockedError()
    return undefined
  }
  return requireTreatmentTeachingRef(teachingGuard, { rawRefs, pilotAllows, surface })
}

export async function verifyTreatmentResponseScope(
  ctx: ReadContext,
  userId: string,
  row: ResponseScope,
  teachingGuard: AnyTeachingTxGuard,
): Promise<StoredLearnTeachingExecutionRef> {
  const ref = await requireResponseScope(ctx, userId, row, teachingGuard)
  if (!ref) throw new LearnTeachingUnavailableError()
  return ref
}

export async function requireOwnedResponseTarget(ctx: ReadContext, userId: string, target: LearnResponseTarget,
  onOwnedTarget?: (row: Doc<'learnAssessmentOpportunities'> | Doc<'learnResponseSlots'>) => void,
  teachingGuard?: AnyTeachingTxGuard) {
  if (await requireAuth(ctx) !== userId) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  return await requireResponseTargetForOwner(ctx, userId, target, onOwnedTarget, teachingGuard)
}

export async function requireResponseTargetForOwner(ctx: ReadContext, userId: string, target: LearnResponseTarget,
  onOwnedTarget?: (row: Doc<'learnAssessmentOpportunities'> | Doc<'learnResponseSlots'>) => void,
  teachingGuard?: AnyTeachingTxGuard) {
  const row = 'assessmentOpportunityId' in target
    ? await ctx.db.get(target.assessmentOpportunityId) : await ctx.db.get(target.responseSlotId)
  if (!row || row.userId !== userId) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  if (!teachingGuard && !isLegacyTeachingAllowed([row.teachingExecutionRef])) throw new TeachingScopeBlockedError()
  try {
    await requireResponseScope(ctx, userId, row, teachingGuard)
  } catch (error) {
    if (error instanceof TeachingScopeBlockedError) throw error
    if (!teachingGuard && error instanceof LearnAccessError) onOwnedTarget?.(row)
    throw error
  }
  if (!teachingGuard) onOwnedTarget?.(row)
  return row
}

export async function requireOwnedSubmission(
  ctx: ReadContext,
  submissionId: Id<'learnResponses'>,
  teachingGuard?: AnyTeachingTxGuard,
) {
  const userId = await requireAuth(ctx)
  const submission = await ctx.db.get(submissionId)
  if (!submission || submission.userId !== userId || !('assessmentOpportunityId' in submission)) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  const submissionRef = await requireResponseScope(ctx, userId, submission, teachingGuard)
  const target = await requireOwnedResponseTarget(ctx, userId, { assessmentOpportunityId: submission.assessmentOpportunityId }, undefined, teachingGuard)
  if ('stage' in target || target.submissionId !== submission._id) {
    if (teachingGuard) throw new LearnTeachingUnavailableError()
    deny()
  }
  if (teachingGuard) {
    requireTreatmentTeachingRef(teachingGuard, {
      rawRefs: [submissionRef, submission.teachingExecutionRef, target.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(submission) && !hasStoredPilotScope(target),
    })
  }
  return { userId, submission, opportunity: target }
}

function activeReportGrant(grant: Doc<'learnMeasurementReportViewerGrants'>, userId: string) {
  const now = Date.now()
  return grant.userId === userId && grant.status === 'active' && grant.revokedAt === undefined
    && grant.grantedAt <= now && grant.expiresAt > now
    && grant.principalBindingVersion.trim().length > 0 && grant.grantVersion.trim().length > 0
}

export async function requireOwnedReportGrant(ctx: ReadContext, grantId: Id<'learnMeasurementReportViewerGrants'>) {
  const userId = await requireAuth(ctx)
  const grant = await ctx.db.get(grantId)
  if (!grant || !activeReportGrant(grant, userId)) deny()
  return grant
}

export async function requireOwnedReport(ctx: ReadContext, reportRunId: Id<'learnMeasurementReportRuns'>) {
  const userId = await requireAuth(ctx)
  const run = await ctx.db.get(reportRunId)
  if (!run || run.userId !== userId) deny()
  const grants = await ctx.db.query('learnMeasurementReportViewerGrants')
    .withIndex('by_userId_and_cohortVersion_and_epoch', q => q.eq('userId', userId).eq('cohortVersion', run.cohortVersion).eq('epoch', run.epoch))
    .take(8)
  if (!grants.some(grant => activeReportGrant(grant, userId))) deny()
}
