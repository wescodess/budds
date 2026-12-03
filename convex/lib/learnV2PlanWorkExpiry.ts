import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { LEARN_SYSTEM_DUE_WORK_LATE } from '../../shared/learn-v2-delayed-check'
import { closeUnplayableLearnCheck, finalizeExpiredPinnedCheck } from './learnV2MeasurementDueWork'
import { matchesLearnAssessmentPlanPin, patchLearnAssessment, releaseLearnPlanPinRecord } from './learnV2PlanPins'
import { getLearnSession, patchLearnSession } from './learnV2SessionStates'

const activePhases = new Set(['preparing', 'ready', 'test_open'])
const activeSessions = new Set(['planned', 'ready', 'in_progress', 'blocked', 'generation_failed'])

async function isCanvasPlanWork(ctx: MutationCtx, pin: Doc<'learnPlanWorkPins'>, row?: Doc<'learnAssessmentOpportunities'> | null) {
  if (pin.threadId || row?.contextPins.kind === 'session' && row.contextPins.canvas) return true
  if (!row || row.contextPins.kind === 'calibration') return false
  if (row.contextPins.checkSurface) return row.contextPins.checkSurface.surface === 'canvas'
  const assignment = row.assignmentId && await ctx.db.get(row.assignmentId)
  return assignment?.userId === pin.userId && assignment.learningVoidId === pin.learningVoidId && assignment.status === 'admitted'
    && (assignment.checkSurface?.surface ? assignment.checkSurface.surface === 'canvas' : assignment.flow === 'v2_canvas')
}

async function planWorkScopeLoss(ctx: MutationCtx, pin: Doc<'learnPlanWorkPins'>, unanswered?: { row: Doc<'learnAssessmentOpportunities'> | null }) {
  const owner = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', pin.userId)).unique()
  if (owner?.learnV2Entitlement?.enabled !== true) return LEARN_SYSTEM_DUE_WORK_LATE
  if (unanswered && owner.learnAdaptiveExperienceEntitlement?.enabled !== true && await isCanvasPlanWork(ctx, pin, unanswered.row))
    return 'canvas_not_admitted'
  const learningVoid = await ctx.db.get(pin.learningVoidId)
  if (learningVoid?.userId !== pin.userId || learningVoid.status === 'archived') return LEARN_SYSTEM_DUE_WORK_LATE
  return (await ctx.db.get(learningVoid.folderId))?.userId === pin.userId ? null : LEARN_SYSTEM_DUE_WORK_LATE
}

async function lostAssessmentAuthority(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, pin: Doc<'learnPlanWorkPins'>) {
  if (row.evidenceStatus === 'evidence_unavailable' || row.invalidatedAt !== undefined) return true
  if (row.assessmentPins.kind === 'measurement') {
    const { itemId, familyId, scoringSpecId } = row.assessmentPins.itemPins
    const [item, family, spec] = await Promise.all([ctx.db.get(itemId), ctx.db.get(familyId), ctx.db.get(scoringSpecId)])
    if (item?.userId !== row.userId || item.evidenceStatus !== 'available' || family?.userId !== row.userId
      || family.evidenceStatus !== 'available' || family.status === 'retired' || family.status === 'quarantined'
      || spec?.userId !== row.userId || spec.evidenceStatus !== 'available') return true
  }
  if (row.submissionId) {
    const response = await ctx.db.get(row.submissionId)
    if (response?.userId !== row.userId || response.scopeKind !== 'v2' || !('assessmentOpportunityId' in response)
      || response.assessmentOpportunityId !== row._id || response.evidenceStatus !== 'available' || response.bodyAvailability === 'purged') return true
  }
  for (const sourceId of pin.sourceSnapshotIds ?? []) {
    const source = await ctx.db.get(sourceId)
    if (source?.userId !== pin.userId || source.learningVoidId !== pin.learningVoidId || source.evidencePurgedAt !== undefined
      || source.effectiveStatus === 'unavailable' || source.status === 'unavailable') return true
  }
  return false
}

async function closedWorkThread(ctx: MutationCtx, pin: Doc<'learnPlanWorkPins'>, sealed: boolean) {
  if (!pin.threadId) return false
  const thread = await ctx.db.get(pin.threadId)
  return thread?.userId !== pin.userId || thread.learningVoidId !== pin.learningVoidId
    || thread.deletionStartedAt !== undefined || !sealed && thread.lifecycle === 'ended'
}

export async function finalizePinnedPlanWork(ctx: MutationCtx, pin: Doc<'learnPlanWorkPins'>, now: number, options: {
  session?: Doc<'studySessions'>, assessment?: Doc<'learnAssessmentOpportunities'>, sweep?: boolean, verificationExhausted?: boolean,
} = {}): Promise<'missed' | 'closed' | null> {
  if (pin.releasedAt !== undefined) return 'closed'
  const release = async () => {
    await releaseLearnPlanPinRecord(ctx, pin, now)
    return 'closed' as const
  }
  const sweep = options.sweep === true
  const expired = sweep && pin.releaseDeadline !== undefined && now >= pin.releaseDeadline
  const row = pin.assessmentOpportunityId ? options.assessment ?? await ctx.db.get(pin.assessmentOpportunityId) : null
  if (pin.assessmentOpportunityId && (!row || !matchesLearnAssessmentPlanPin(row, pin))) return options.sweep ? await release() : null
  if (row?.submissionId) {
    if (!options.sweep) return null
    if (expired || !['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required'].includes(row.phase))
      return await release()
    const feedback = row.authoritativeAttemptId && await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', pin.userId).eq('submissionId', row.submissionId!)).first()
    const published = feedback && feedback.assessmentOpportunityId === row._id && feedback.attemptId === row.authoritativeAttemptId
      && feedback.content.status !== 'pending'
    return published || await closedWorkThread(ctx, pin, true) || await planWorkScopeLoss(ctx, pin) || await lostAssessmentAuthority(ctx, row, pin)
      ? await release() : null
  }

  if (row && !activePhases.has(row.phase)) return options.sweep ? await release() : null
  const fixed = row?.purpose.kind === 'measurement_cold' || row?.purpose.kind === 'measurement_delayed'
  const closedTodayWindow = row?.todayAdmission !== undefined && now >= row.closeAt
  const inspectAuthority = sweep && !options.verificationExhausted && !(closedTodayWindow && expired)
  const threadClosed = inspectAuthority && await closedWorkThread(ctx, pin, false)
  const scopeLoss = inspectAuthority && !threadClosed ? await planWorkScopeLoss(ctx, pin, { row }) : null
  const authorityLost = inspectAuthority && (threadClosed || !!scopeLoss || !!row && await lostAssessmentAuthority(ctx, row, pin))
  const unavailable = expired || authorityLost
  if (row && fixed) {
    if (now >= row.closeAt && (!sweep || closedTodayWindow && unavailable || expired && !authorityLost && !options.verificationExhausted)) {
      const outcome = await finalizeExpiredPinnedCheck(ctx, pin.userId, row, options.verificationExhausted)
      if (outcome) return outcome
    }
    if (!unavailable) return null
    const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
    if (assignment?.userId === pin.userId && assignment.learningVoidId === pin.learningVoidId && assignment.status === 'admitted') {
      await closeUnplayableLearnCheck(ctx, assignment, row, scopeLoss ?? LEARN_SYSTEM_DUE_WORK_LATE)
      return 'closed'
    }
    if (row.todayAdmission !== undefined) return await release()
  }

  const session = options.session ?? (pin.studySessionId ? await getLearnSession(ctx, pin.studySessionId) : null)
  const ownsSession = session?.userId === pin.userId && session._id === pin.studySessionId && session.studyPlanRevisionId === pin.studyPlanRevisionId
    && (row ? session.assessmentOpportunityId === row._id && row.contextPins.kind === 'session' && row.contextPins.studySessionId === session._id
      : session.workPlanPinId === pin._id && !session.assessmentOpportunityId)
  if (!unavailable && (!ownsSession || !activeSessions.has(session.status))) return !row && options.sweep ? await release() : null
  const sessionEnd = ownsSession ? session.scheduledEndAt ?? session.scheduledStartAt : undefined
  if (!unavailable && (row ? now < row.closeAt : sessionEnd === undefined || now <= sessionEnd)) return null
  const reasonCode = threadClosed ? 'thread_ended' : scopeLoss ?? (unavailable ? LEARN_SYSTEM_DUE_WORK_LATE : 'session_expired')
  if (row) await patchLearnAssessment(ctx, row, { phase: unavailable ? 'cancelled' : 'abandoned', reasonCode,
    operationalEligibility: 'blocked', revision: row.revision + 1 })
  if (ownsSession && activeSessions.has(session.status)) {
    await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, carriedPlanRevisionId: undefined, auditReasonCode: reasonCode })
    await ctx.db.insert('learnPlanAuditEvents', { userId: pin.userId, learningVoidId: pin.learningVoidId, studyPlanRevisionId: session.studyPlanRevisionId,
      studySessionId: session._id, reasonCode, details: JSON.stringify({ priorStatus: session.status, scheduledEndAt: sessionEnd }), createdAt: now })
  }
  return row ? 'closed' : await release()
}
