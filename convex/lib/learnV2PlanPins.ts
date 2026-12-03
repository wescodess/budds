import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

type ReadCtx = MutationCtx | QueryCtx
type Plan = Doc<'studyPlanRevisions'>
type Assessment = Doc<'learnAssessmentOpportunities'>
type Session = Doc<'studySessions'>
type Pin = Doc<'learnPlanWorkPins'>
type PlanReference = Pick<Pin, 'studyPlanId' | 'studyPlanRevisionId' | 'planRevision' | 'planRecordRevision'>
type AssessmentReference = Pick<Assessment, '_id' | 'userId' | 'learningVoidId' | 'contextPins' | 'workPlanPinId'>

export function acceptedPlanRecordRevision(plan: Plan) {
  if (plan.acceptedAt === undefined || plan.recordRevision === undefined || plan.status === 'draft') return undefined
  const revision = plan.recordRevision - Number(plan.status === 'superseded')
  return revision > 0 ? revision : undefined
}

export function matchesLearnPlanReference(plan: Plan, userId: string, ref: PlanReference) {
  return plan.userId === userId && plan.studyPlanId === ref.studyPlanId && plan._id === ref.studyPlanRevisionId
    && plan.revision === ref.planRevision && acceptedPlanRecordRevision(plan) === ref.planRecordRevision
}

export function matchesLearnAssessmentPlanPin(row: AssessmentReference, pin: Pin, plan?: Plan, includeReleased = false) {
  if (row.workPlanPinId !== pin._id || row.contextPins.kind === 'calibration') return false
  const ref = row.contextPins
  return pin.userId === row.userId && pin.learningVoidId === row.learningVoidId && pin.assessmentOpportunityId === row._id
    && pin.studyPlanId === ref.studyPlanId && pin.studyPlanRevisionId === ref.studyPlanRevisionId
    && pin.planRevision === ref.planRevision && pin.planRecordRevision === ref.planRecordRevision
    && (ref.kind !== 'session' || pin.studySessionId === undefined || pin.studySessionId === ref.studySessionId && pin.threadId === ref.canvas?.threadId)
    && (includeReleased || pin.releasedAt === undefined)
    && (!plan || plan.learningVoidId === pin.learningVoidId && matchesLearnPlanReference(plan, row.userId, pin))
}

export async function readLearnAssessmentPlanPin(ctx: ReadCtx, row: AssessmentReference, plan?: Plan, includeReleased = false) {
  if (!row.workPlanPinId) return null
  const pin = await ctx.db.get(row.workPlanPinId)
  return pin && matchesLearnAssessmentPlanPin(row, pin, plan, includeReleased) ? pin : null
}

export function matchesEndedSealedCanvasThread(row: Assessment, thread: Doc<'learningThreads'> | null, submission: Doc<'learnResponses'> | null) {
  const context = row.contextPins
  if (context.kind !== 'session' || !context.canvas) return false
  const canvas = context.canvas
  return !!row.workPlanPinId && thread?.userId === row.userId && thread._id === canvas.threadId
    && thread.workPlanPinId === row.workPlanPinId && thread.lifecycle === 'ended'
    && thread.revision === canvas.threadRevision + 1 && thread.currentActivityId === canvas.activityId
    && submission?.userId === row.userId && submission._id === row.submissionId
    && 'assessmentOpportunityId' in submission && submission.assessmentOpportunityId === row._id
    && submission.contextPins.kind === 'session' && submission.contextPins.studySessionId === context.studySessionId
    && submission.contextPins.canvas?.threadId === canvas.threadId && submission.contextPins.canvas.threadRevision === canvas.threadRevision
    && submission.contextPins.canvas.activityId === canvas.activityId && submission.contextPins.canvas.activityRevision === canvas.activityRevision
    && (thread.lifecycleChangedAt ?? 0) >= submission.acceptedAt
}

export async function readLearnSessionPlanPin(ctx: ReadCtx, session: Session, plan: Plan, threadId?: Id<'learningThreads'>, includeReleased = false) {
  if (session.workPlanPinId) {
    const pin = await ctx.db.get(session.workPlanPinId)
    if (pin?.studySessionId === session._id && !pin.assessmentOpportunityId && pin.learningVoidId === plan.learningVoidId
      && session.studyPlanRevisionId === pin.studyPlanRevisionId && matchesLearnPlanReference(plan, session.userId, pin)
      && (includeReleased || pin.releasedAt === undefined) && (!threadId || pin.threadId === threadId)) return pin
  }
  if (!session.assessmentOpportunityId) return null
  const row = await ctx.db.get(session.assessmentOpportunityId)
  if (row?.userId !== session.userId || row.contextPins.kind !== 'session' || row.contextPins.studySessionId !== session._id
    || row.contextPins.studyPlanRevisionId !== session.studyPlanRevisionId || threadId && row.contextPins.canvas?.threadId !== threadId) return null
  const pin = await readLearnAssessmentPlanPin(ctx, row, plan, includeReleased)
  return pin?.studySessionId === session._id ? pin : null
}

async function setThreadPlanPin(ctx: MutationCtx, threadId: Id<'learningThreads'>, userId: string, learningVoidId: Id<'learningVoids'>, pinId: Pin['_id']) {
  const thread = await ctx.db.get(threadId)
  if (thread?.userId !== userId || thread.learningVoidId !== learningVoidId || thread.deletionStartedAt !== undefined)
    throw new Error('Learn Canvas plan pin scope is unavailable')
  await ctx.db.patch(threadId, { workPlanPinId: pinId })
}

async function insertLearnPlanPin(ctx: MutationCtx, fields: Omit<Pin, '_id' | '_creationTime'>) {
  const [root, learningVoid] = await Promise.all([ctx.db.get(fields.studyPlanId), ctx.db.get(fields.learningVoidId)])
  if (root?.userId !== fields.userId || root.learningVoidId !== fields.learningVoidId || learningVoid?.userId !== fields.userId) return undefined
  const id = await ctx.db.insert('learnPlanWorkPins', fields)
  if (!root.hasWorkPlanPins) await ctx.db.patch(root._id, { hasWorkPlanPins: true })
  if (!learningVoid.hasWorkPlanPins) await ctx.db.patch(learningVoid._id, { hasWorkPlanPins: true })
  if (fields.threadId) await setThreadPlanPin(ctx, fields.threadId, fields.userId, fields.learningVoidId, id)
  return id
}

export async function retainLearnAssessmentPlanPin(ctx: MutationCtx, row: AssessmentReference & Pick<Assessment, 'purpose' | 'phase' | 'openAt' | 'closeAt' | 'submissionId'>,
  source?: Plan, boundSession = true) {
  if (row.contextPins.kind === 'calibration' || ['invalid', 'cancelled', 'abandoned'].includes(row.phase)) return undefined
  const ref = row.contextPins
  const now = Date.now()
  const waiting = row.purpose.kind === 'measurement_delayed' && (!boundSession || now < row.openAt || now >= row.closeAt)
  const session = boundSession && ref.kind === 'session' ? {
    studySessionId: ref.studySessionId, threadId: ref.canvas?.threadId,
    fixed: row.purpose.kind === 'measurement_delayed' || row.purpose.kind === 'measurement_cold',
  } : {}
  if (row.workPlanPinId) {
    const prior = await ctx.db.get(row.workPlanPinId)
    if (!prior || prior.assessmentOpportunityId !== row._id || prior.userId !== row.userId || prior.learningVoidId !== row.learningVoidId
      || prior.studyPlanId !== ref.studyPlanId || prior.studyPlanRevisionId !== ref.studyPlanRevisionId
      || prior.planRevision !== ref.planRevision || prior.planRecordRevision !== ref.planRecordRevision) return undefined
    const activate = prior.releasedAt !== undefined && row.purpose.kind === 'measurement_delayed'
      && !waiting && !row.submissionId && session.studySessionId !== undefined
    if (prior.releasedAt !== undefined && !activate && !waiting) return undefined
    if (prior.studySessionId !== session.studySessionId || prior.threadId !== session.threadId || prior.fixed !== session.fixed) {
      if (prior.studySessionId && session.studySessionId !== prior.studySessionId || prior.threadId && session.threadId !== prior.threadId)
        throw new Error('Learn work plan pin conflicts with the existing binding')
      await ctx.db.patch(prior._id, session)
      if (session.threadId) await setThreadPlanPin(ctx, session.threadId, row.userId, row.learningVoidId, prior._id)
    }
    if (activate) await ctx.db.patch(prior._id, { releasedAt: undefined })
    return prior._id
  }
  const plan = source ?? await ctx.db.get(ref.studyPlanRevisionId)
  if (!plan || plan.learningVoidId !== row.learningVoidId || !matchesLearnPlanReference(plan, row.userId, ref)) return undefined
  const id = await insertLearnPlanPin(ctx, {
    userId: row.userId, learningVoidId: row.learningVoidId, studyPlanId: ref.studyPlanId, studyPlanRevisionId: ref.studyPlanRevisionId,
    planRevision: ref.planRevision, planRecordRevision: ref.planRecordRevision, assessmentOpportunityId: row._id, ...session,
    ...(waiting ? { releasedAt: now } : {}),
  })
  if (id) await ctx.db.patch(row._id, { workPlanPinId: id })
  return id
}

export async function insertLearnPinnedAssessment(ctx: MutationCtx, fields: Omit<Assessment, '_id' | '_creationTime' | 'workPlanPinId'>, source?: Plan,
  boundSession = fields.purpose.kind !== 'measurement_delayed') {
  const id = await ctx.db.insert('learnAssessmentOpportunities', fields)
  await retainLearnAssessmentPlanPin(ctx, { ...fields, _id: id }, source, boundSession)
  return id
}

export async function retainLearnSessionPlanPin(ctx: MutationCtx, session: Session, plan: Plan, threadId?: Id<'learningThreads'>) {
  if (session.assessmentOpportunityId) return undefined
  if (session.workPlanPinId) {
    const pin = await readLearnSessionPlanPin(ctx, session, plan)
    if (pin && threadId && !pin.threadId) {
      await ctx.db.patch(pin._id, { threadId })
      await setThreadPlanPin(ctx, threadId, pin.userId, pin.learningVoidId, pin._id)
    }
    return pin?._id
  }
  const planRecordRevision = acceptedPlanRecordRevision(plan)
  if (!planRecordRevision || session.userId !== plan.userId || session.studyPlanRevisionId !== plan._id) return undefined
  return await insertLearnPlanPin(ctx, { userId: session.userId, learningVoidId: plan.learningVoidId, studyPlanId: plan.studyPlanId,
    studyPlanRevisionId: plan._id, planRevision: plan.revision, planRecordRevision, studySessionId: session._id,
    fixed: false, threadId })
}

type PinOwner = { assessmentOpportunityId: Id<'learnAssessmentOpportunities'> } | { studySessionId: Id<'studySessions'> }
  | { threadId: Id<'learningThreads'>, sessionOnly?: true }

async function ownedPin(ctx: ReadCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  if (!id) return null
  const pin = await ctx.db.get(id)
  if (!pin || pin.userId !== userId) return null
  const matches = 'assessmentOpportunityId' in owner ? pin.assessmentOpportunityId === owner.assessmentOpportunityId
    : 'threadId' in owner ? pin.threadId === owner.threadId && (!owner.sessionOnly || !pin.assessmentOpportunityId)
      : !pin.assessmentOpportunityId && pin.studySessionId === owner.studySessionId
  return matches ? pin : null
}

export async function releaseLearnPlanPin(ctx: MutationCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  const pin = await ownedPin(ctx, id, userId, owner)
  if (pin && pin.releasedAt === undefined) await ctx.db.patch(pin._id, { releasedAt: Date.now() })
}

export async function deleteLearnPlanPin(ctx: MutationCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  const pin = await ownedPin(ctx, id, userId, owner)
  if (pin) await ctx.db.delete(pin._id)
}

export async function patchLearnAssessment(ctx: MutationCtx, row: Pick<Assessment, '_id' | 'userId' | 'workPlanPinId'>,
  patch: Partial<Omit<Assessment, '_id' | '_creationTime'>>) {
  await ctx.db.patch(row._id, patch)
  if (patch.phase === 'invalid' || patch.phase === 'cancelled' || patch.phase === 'abandoned')
    await releaseLearnPlanPin(ctx, row.workPlanPinId, row.userId, { assessmentOpportunityId: row._id })
}

export function activeLearnVoidPlanPins(ctx: ReadCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  return ctx.db.query('learnPlanWorkPins').withIndex('by_userId_and_learningVoidId_and_releasedAt', q =>
    q.eq('userId', userId).eq('learningVoidId', learningVoidId).eq('releasedAt', undefined))
}

export function activeLearnPinnedSessions(ctx: ReadCtx, userId: string, fixed: boolean, studyPlanId?: Plan['studyPlanId']) {
  return studyPlanId === undefined
    ? ctx.db.query('learnPlanWorkPins').withIndex('by_userId_and_releasedAt_and_fixed', q =>
      q.eq('userId', userId).eq('releasedAt', undefined).eq('fixed', fixed))
    : ctx.db.query('learnPlanWorkPins').withIndex('by_userId_and_studyPlanId_and_releasedAt_and_fixed', q =>
      q.eq('userId', userId).eq('studyPlanId', studyPlanId).eq('releasedAt', undefined).eq('fixed', fixed))
}
