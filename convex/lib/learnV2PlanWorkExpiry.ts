import type { Doc } from '../_generated/dataModel'
import { getLiveFolder } from './folderAncestry'
import type { MutationCtx } from '../_generated/server'
import { LEARN_SYSTEM_DUE_WORK_LATE } from '../../shared/learn-v2-delayed-check'
import { usesTodayAdmissionClose } from './learnV2TodayAdmission'
import { matchesLearnCanvasActivity } from './learnV2CanvasBinding'
import { requireLearnAuthorityReadRoom } from './learnV2AuthorityReads'
import { closeUnplayableLearnCheck, finalizeExpiredPinnedCheck } from './learnV2MeasurementDueWork'
import { observePilotTodayRouteLoss } from './learnV2PilotDeliveryWindow'
import { hasPublishedLearnAssessmentFeedback, isLiveLearnPlanWork, matchesEndedSealedCanvasThread, matchesLearnAssessmentPlanPin, releaseLearnPlanPinRecord } from './learnV2PlanPins'
import { patchOrdinaryLearnCheckClosure, writePilotCheckDisposition } from './learnV2PilotCheckDisposition'
import { hasStoredPilotScope, withPilotMembership } from './learnV2PilotBoundary'
import { getLearnSession, patchLearnSession } from './learnV2SessionStates'
import { resolveStoredMeasurementWork } from './learnV2StoredWork'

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
  if (unanswered && (!pin.legacyCarry || pin.fixed) && owner.learnAdaptiveExperienceEntitlement?.enabled !== true && await isCanvasPlanWork(ctx, pin, unanswered.row))
    return 'canvas_not_admitted'
  const learningVoid = await ctx.db.get(pin.learningVoidId)
  if (learningVoid?.userId !== pin.userId || learningVoid.status === 'archived') return LEARN_SYSTEM_DUE_WORK_LATE
  return await getLiveFolder(ctx, pin.userId, learningVoid.folderId) ? null : LEARN_SYSTEM_DUE_WORK_LATE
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

async function canvasWorkLoss(ctx: MutationCtx, pin: Doc<'learnPlanWorkPins'>, row: Doc<'learnAssessmentOpportunities'> | null) {
  if (!pin.threadId) return null
  const thread = await ctx.db.get(pin.threadId)
  if (thread?.userId !== pin.userId || thread.learningVoidId !== pin.learningVoidId
    || thread.deletionStartedAt !== undefined || !row?.submissionId && thread.lifecycle === 'ended') return 'thread_ended'
  if (row?.contextPins.kind !== 'session' || !row.contextPins.canvas) return null
  await requireLearnAuthorityReadRoom(ctx, 2)
  const activity = await ctx.db.get(row.contextPins.canvas.activityId)
  const endedAfterSeal = thread.lifecycle === 'ended' && !!row.submissionId
    && matchesEndedSealedCanvasThread(row, thread, await ctx.db.get(row.submissionId))
  return matchesLearnCanvasActivity(row, pin.userId, row.contextPins, thread, activity, endedAfterSeal) ? null : 'canvas_not_admitted'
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
  if (row && !isLiveLearnPlanWork(row)) return options.sweep ? await release() : null
  if (row?.submissionId) {
    if (!options.sweep) return null
    if (expired) return await release()
    return await hasPublishedLearnAssessmentFeedback(ctx, row) || await canvasWorkLoss(ctx, pin, row) || await planWorkScopeLoss(ctx, pin) || await lostAssessmentAuthority(ctx, row, pin)
      ? await release() : null
  }

  const fixed = row?.purpose.kind === 'measurement_cold' || row?.purpose.kind === 'measurement_delayed'
  const work = fixed && row ? await resolveStoredMeasurementWork(ctx, { userId: pin.userId, assessment: row, pin, session: options.session }) : null
  const closedTodayWindow = row && now >= row.closeAt && (work?.today || await usesTodayAdmissionClose(ctx, row))
  const inspectAuthority = sweep && !options.verificationExhausted && !(closedTodayWindow && expired)
  const scopeLoss = inspectAuthority ? await canvasWorkLoss(ctx, pin, row) ?? await planWorkScopeLoss(ctx, pin, { row }) : null
  const authorityLost = inspectAuthority && (!!scopeLoss || !!row && await lostAssessmentAuthority(ctx, row, pin))
  const unavailable = expired || authorityLost
  if (row && fixed) {
    const pilot = hasStoredPilotScope(row)
    if (now >= row.closeAt && (pilot ? !sweep || unavailable
      : !sweep || closedTodayWindow && unavailable || expired && !authorityLost && !options.verificationExhausted)) {
      const outcome = await finalizeExpiredPinnedCheck(ctx, pin.userId, row, options.verificationExhausted, work)
      if (outcome || pilot) return outcome
    }
    if (!unavailable) return null
    const assignment = row.assignmentId ? await ctx.db.get(row.assignmentId) : null
    if (assignment?.userId === pin.userId && assignment.learningVoidId === pin.learningVoidId && assignment.status === 'admitted') {
      const settled = await closeUnplayableLearnCheck(ctx, assignment, row, scopeLoss ?? LEARN_SYSTEM_DUE_WORK_LATE)
      return pilot && settled?.kind !== 'closed' ? null : 'closed'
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
  const reasonCode = scopeLoss ?? (unavailable ? LEARN_SYSTEM_DUE_WORK_LATE : 'session_expired')
  if (row) {
    if (hasStoredPilotScope(row)) {
      const settled = await writePilotCheckDisposition(ctx, row, authorityLost ? 'evidence_lost' : unavailable ? 'delivery_window_unavailable' : 'playable_window_ended', true)
      if (settled?.kind === 'retry') return null
    } else {
      await patchOrdinaryLearnCheckClosure(ctx, row, { phase: unavailable ? 'cancelled' : 'abandoned', reasonCode,
        operationalEligibility: 'blocked', revision: row.revision + 1 })
    }
  }
  if (ownsSession && activeSessions.has(session.status)) {
    const inPilot = hasStoredPilotScope(session) || !!row && hasStoredPilotScope(row) || hasStoredPilotScope(pin)
    if (!inPilot) await observePilotTodayRouteLoss(ctx, pin.userId)
    const auditCtx = inPilot
      ? await withPilotMembership(ctx, pin.userId, pin.learningVoidId) : ctx
    await patchLearnSession(ctx, session, { status: 'cancelled', revision: session.revision + 1, carriedPlanRevisionId: undefined, auditReasonCode: reasonCode })
    await auditCtx.db.insert('learnPlanAuditEvents', { userId: pin.userId, learningVoidId: pin.learningVoidId, studyPlanRevisionId: session.studyPlanRevisionId,
      studySessionId: session._id, reasonCode, details: JSON.stringify({ priorStatus: session.status, scheduledEndAt: sessionEnd }), createdAt: now })
  }
  return row ? 'closed' : await release()
}
