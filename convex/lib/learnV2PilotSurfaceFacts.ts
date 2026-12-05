import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

type Opportunity = Doc<'learnAssessmentOpportunities'>

async function recordSurfaceLoss(ctx: MutationCtx, rows: Opportunity[], effectiveAt: number) {
  if (rows.length > 8) throw new Error('Pilot delivery surface exceeds its check inventory')
  for (const row of rows) {
    if (row.pilotScoped !== true || row.submissionId || effectiveAt >= row.closeAt || !['preparing', 'ready', 'test_open'].includes(row.phase)
      || row.pilotSurfaceLostAt !== undefined && (row.pilotSurfaceLostAt >= row.openAt || effectiveAt < row.openAt)) continue
    if (!row.pilotDeliveryWitness && row.contextPins.kind === 'session') {
      // Delayed checks can still carry the cold check's pins before they bind.
      const session = await ctx.db.get(row.contextPins.studySessionId)
      if (session?.userId !== row.userId || session.assessmentOpportunityId !== row._id) continue
    }
    await ctx.db.patch(row._id, { pilotSurfaceLostAt: effectiveAt })
  }
}

export async function recordPilotCanvasSurfaceLoss(ctx: MutationCtx, userId: string, activityId: Id<'learningThreadActivities'>, effectiveAt: number) {
  const rows = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_canvas_activityId', q =>
    q.eq('userId', userId).eq('contextPins.canvas.activityId', activityId)).take(9)
  await recordSurfaceLoss(ctx, rows, effectiveAt)
}

async function recordPilotSessionSurfaceLoss(ctx: MutationCtx, userId: string, sessionId: Id<'studySessions'>, effectiveAt: number) {
  const [bound, cold] = await Promise.all([
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_contextPins_studySessionId', q =>
      q.eq('userId', userId).eq('contextPins.studySessionId', sessionId)).take(9),
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_pilotDeliverySessionId', q =>
      q.eq('userId', userId).eq('pilotDeliverySessionId', sessionId)).take(9),
  ])
  await recordSurfaceLoss(ctx, [...bound, ...cold.filter(row => row.contextPins.kind === 'planned_measurement' && row.contextPins.checkSurface?.surface !== 'canvas')], effectiveAt)
}

export async function recordPilotSurfaceMutation(ctx: MutationCtx, userId: string, id: string, fields: Readonly<Record<string, unknown>> | null) {
  const now = Date.now()
  const threadId = ctx.db.normalizeId('learningThreads', id)
  if (threadId) {
    if (fields && !['revision', 'deletionStartedAt', 'lifecycle', 'currentActivityId'].some(key => key in fields)) return
    const row = await ctx.db.get(threadId)
    if (row?.userId === userId && row.currentActivityId && (!fields
      || 'revision' in fields && fields.revision !== row.revision || fields.deletionStartedAt !== undefined
      || 'currentActivityId' in fields && fields.currentActivityId !== row.currentActivityId
      || ['ended', 'rollback', 'paused'].includes(String(fields.lifecycle))))
      await recordPilotCanvasSurfaceLoss(ctx, userId, row.currentActivityId, now)
    return
  }
  const activityId = ctx.db.normalizeId('learningThreadActivities', id)
  if (activityId) {
    if (!fields || ['ended', 'blocked', 'replaced'].includes(String(fields.status)) || 'planRevision' in fields) {
      const row = await ctx.db.get(activityId)
      if (row?.userId === userId && (!fields || ['ended', 'blocked', 'replaced'].includes(String(fields.status)) || fields.planRevision !== row.planRevision))
        await recordPilotCanvasSurfaceLoss(ctx, userId, activityId, now)
    }
    return
  }
  const sessionId = ctx.db.normalizeId('studySessions', id)
  if (sessionId && (!fields || 'status' in fields && !['ready', 'in_progress'].includes(String(fields.status)))) {
    await recordPilotSessionSurfaceLoss(ctx, userId, sessionId, now)
    return
  }
  const contentId = ctx.db.normalizeId('sessionContent', id)
  if (contentId && (!fields || 'status' in fields && fields.status !== 'published')) {
    const row = await ctx.db.get(contentId)
    if (row?.userId === userId) await recordPilotSessionSurfaceLoss(ctx, userId, row.studySessionId, now)
  }
}
