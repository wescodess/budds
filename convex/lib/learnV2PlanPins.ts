import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { matchesLearnCanvasThreadRevision } from './learnV2CanvasBinding'
import { hasStoredPilotScope, withPilotMembership, withStoredPilotMembership } from './learnV2PilotBoundary'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'

type ReadCtx = MutationCtx | QueryCtx
type Plan = Doc<'studyPlanRevisions'>
type Assessment = Doc<'learnAssessmentOpportunities'>
type Session = Doc<'studySessions'>
type Pin = Doc<'learnPlanWorkPins'>
type PlanReference = Pick<Pin, 'studyPlanId' | 'studyPlanRevisionId' | 'planRevision' | 'planRecordRevision'>
type AssessmentReference = Pick<Assessment, '_id' | 'userId' | 'learningVoidId' | 'contextPins' | 'workPlanPinId' | 'pilotScoped' | 'teachingExecutionRef'>
type Catalog = Doc<'learnAssessmentCatalogs'>
type AssessmentPinOptions = { plan?: Plan, boundSession?: boolean, sourceSnapshotIds?: Id<'learnSourceSnapshots'>[], catalog?: Catalog | null,
  legacyCarry?: NonNullable<Pin['legacyCarry']> }
type DueWork = Doc<'learnMeasurementDueWork'>

const MAX_WINDOW_END = 8_640_000_000_000_000
const PLAN_PIN_RELEASE_GRACE_MS = 24 * 60 * 60_000
const pinReleaseKey = (id: Pin['_id']) => `plan-pin-release:${id}`

export function isLiveLearnPlanWork(row: Pick<Assessment, 'phase' | 'submissionId'>) {
  return row.submissionId
    ? ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required'].includes(row.phase)
    : ['preparing', 'ready', 'test_open'].includes(row.phase)
}

export async function readLearnPlanPinCatalog(ctx: ReadCtx, userId: string, catalog?: Catalog | null) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.delivery
    || !LEARN_MEASUREMENT_CAPABILITIES.enrollment || process.env.LEARN_V2_ENABLED !== 'true') return null
  const current = catalog === undefined ? await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).unique() : catalog
  return current?.userId === userId && current.measurementCapability?.enabled === true ? current : null
}

function releaseDeadline(row: Pick<Assessment, 'openAt' | 'closeAt'>) {
  const end = row.closeAt < MAX_WINDOW_END ? row.closeAt : row.openAt
  return Math.min(end + PLAN_PIN_RELEASE_GRACE_MS, MAX_WINDOW_END)
}

async function enqueuePlanPinRelease(ctx: MutationCtx, pin: Pick<Pin, '_id' | 'userId' | 'learningVoidId' | 'teachingExecutionRef'>, deadline: number, now: number) {
  await ctx.db.insert('learnMeasurementDueWork', {
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, userId: pin.userId, learningVoidId: pin.learningVoidId,
    key: pinReleaseKey(pin._id), kind: 'plan_pin_release', state: 'maintenance', workPlanPinId: pin._id,
    duringRollback: true, dueAt: deadline, nextAttemptAt: now, createdAt: now, updatedAt: now, generation: 0, attempts: 0,
    ...(pin.teachingExecutionRef ? { teachingExecutionRef: pin.teachingExecutionRef } : {}),
  })
}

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
    && sameStoredTeachingRef(row.teachingExecutionRef, pin.teachingExecutionRef)
    && (includeReleased || pin.releasedAt === undefined)
    && (!plan || plan.learningVoidId === pin.learningVoidId && matchesLearnPlanReference(plan, row.userId, pin)
      && sameStoredTeachingRef(plan.teachingExecutionRef, pin.teachingExecutionRef))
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
    && matchesLearnCanvasThreadRevision(thread, canvas, thread.revision - 1)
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
      && sameStoredTeachingRef(session.teachingExecutionRef, pin.teachingExecutionRef)
      && sameStoredTeachingRef(plan.teachingExecutionRef, pin.teachingExecutionRef)
      && (includeReleased || pin.releasedAt === undefined) && (!threadId || pin.threadId === threadId)) return pin
  }
  const row = await readLearnSessionAssessment(ctx, session)
  if (!row || threadId && row.contextPins.canvas?.threadId !== threadId) return null
  const pin = await readLearnAssessmentPlanPin(ctx, row, plan, includeReleased)
  return pin?.studySessionId === session._id ? pin : null
}

export async function readLearnSessionAssessment(ctx: ReadCtx, session: Session) {
  if (!session.assessmentOpportunityId) return null
  const row = await ctx.db.get(session.assessmentOpportunityId)
  const pins = row?.contextPins
  if (!row || row.userId !== session.userId || row.objectiveId !== session.primaryObjectiveId || pins?.kind !== 'session'
    || pins.studySessionId !== session._id || pins.studyPlanRevisionId !== session.studyPlanRevisionId) return null
  return { ...row, contextPins: pins }
}

async function setThreadPlanPin(
  ctx: MutationCtx,
  threadId: Id<'learningThreads'>,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  pinId: Pin['_id'],
  expectedTeachingRef?: Pin['teachingExecutionRef'],
) {
  const thread = await ctx.db.get(threadId)
  if (thread?.userId !== userId || thread.learningVoidId !== learningVoidId || thread.deletionStartedAt !== undefined
    || !sameStoredTeachingRef(thread.teachingExecutionRef, expectedTeachingRef))
    throw new Error('Learn Canvas plan pin scope is unavailable')
  await ctx.db.patch(threadId, { workPlanPinId: pinId })
}

async function insertLearnPlanPin(ctx: MutationCtx, fields: Omit<Pin, '_id' | '_creationTime' | 'releaseDeadline'> & { releaseDeadline: number }) {
  const [root, learningVoid] = await Promise.all([ctx.db.get(fields.studyPlanId), ctx.db.get(fields.learningVoidId)])
  if (root?.userId !== fields.userId || root.learningVoidId !== fields.learningVoidId || learningVoid?.userId !== fields.userId) return undefined
  if (fields.teachingExecutionRef !== undefined || root.teachingExecutionRef !== undefined || learningVoid.teachingExecutionRef !== undefined) {
    if (!sameStoredTeachingRef(fields.teachingExecutionRef, root.teachingExecutionRef)
      || !sameStoredTeachingRef(fields.teachingExecutionRef, learningVoid.teachingExecutionRef)
      || hasStoredPilotScope(root) || hasStoredPilotScope(learningVoid)) return undefined
  }
  if (hasStoredPilotScope(learningVoid)) ctx = await withPilotMembership(ctx, learningVoid.userId, learningVoid._id)
  const id = await ctx.db.insert('learnPlanWorkPins', fields)
  if (!root.hasWorkPlanPins) await ctx.db.patch(root._id, { hasWorkPlanPins: true })
  if (!learningVoid.hasWorkPlanPins) await ctx.db.patch(learningVoid._id, { hasWorkPlanPins: true })
  if (fields.threadId) await setThreadPlanPin(ctx, fields.threadId, fields.userId, fields.learningVoidId, id, fields.teachingExecutionRef)
  if (fields.releasedAt === undefined) await enqueuePlanPinRelease(ctx, { _id: id, ...fields }, fields.releaseDeadline, Date.now())
  return id
}

export async function retainLearnAssessmentPlanPin(ctx: MutationCtx, row: AssessmentReference & Pick<Assessment, 'purpose' | 'assessmentPins' | 'phase' | 'openAt' | 'closeAt' | 'submissionId'>,
  { plan, boundSession = true, sourceSnapshotIds, catalog, legacyCarry }: AssessmentPinOptions = {}) {
  if (row.purpose.kind === 'calibration' || row.contextPins.kind === 'calibration' || ['invalid', 'cancelled', 'abandoned'].includes(row.phase)) return undefined
  if (legacyCarry) {
    if (row.assessmentPins.kind === 'calibration' || row.contextPins.kind !== 'session' || !boundSession || !plan) return undefined
  } else if (!await readLearnPlanPinCatalog(ctx, row.userId, catalog)) return undefined
  const ref = row.contextPins
  const now = Date.now()
  const waiting = row.purpose.kind === 'measurement_delayed' && (!boundSession || !row.submissionId && (now < row.openAt || now >= row.closeAt))
  const session = boundSession && ref.kind === 'session' ? {
    studySessionId: ref.studySessionId, threadId: ref.canvas?.threadId,
    fixed: row.purpose.kind === 'measurement_delayed' || row.purpose.kind === 'measurement_cold',
  } : {}
  if (row.workPlanPinId) {
    ctx = await withStoredPilotMembership(ctx, row)
    const prior = await ctx.db.get(row.workPlanPinId)
    if (!prior || prior.assessmentOpportunityId !== row._id || prior.userId !== row.userId || prior.learningVoidId !== row.learningVoidId
      || prior.studyPlanId !== ref.studyPlanId || prior.studyPlanRevisionId !== ref.studyPlanRevisionId
      || prior.planRevision !== ref.planRevision || prior.planRecordRevision !== ref.planRecordRevision
      || !sameStoredTeachingRef(prior.teachingExecutionRef, row.teachingExecutionRef)) return undefined
    const activate = prior.releasedAt !== undefined && row.purpose.kind === 'measurement_delayed'
      && !waiting && !row.submissionId && session.studySessionId !== undefined
    if (prior.releasedAt !== undefined && !activate && !waiting) return undefined
    if (prior.studySessionId !== session.studySessionId || prior.threadId !== session.threadId || prior.fixed !== session.fixed) {
      if (prior.studySessionId && session.studySessionId !== prior.studySessionId || prior.threadId && session.threadId !== prior.threadId)
        throw new Error('Learn work plan pin conflicts with the existing binding')
      await ctx.db.patch(prior._id, session)
      if (session.threadId) await setThreadPlanPin(ctx, session.threadId, row.userId, row.learningVoidId, prior._id, prior.teachingExecutionRef)
    }
    const enqueue = activate || prior.releaseDeadline === undefined && prior.releasedAt === undefined
    const addSources = prior.sourceSnapshotIds === undefined && sourceSnapshotIds?.length
    if (enqueue || addSources) {
      const deadline = prior.releaseDeadline ?? releaseDeadline(row)
      await ctx.db.patch(prior._id, { releaseDeadline: deadline, ...(activate ? { releasedAt: undefined } : {}), ...(addSources ? { sourceSnapshotIds } : {}) })
      if (enqueue) await enqueuePlanPinRelease(ctx, prior, deadline, now)
    }
    return prior._id
  }
  const accepted = plan ?? await ctx.db.get(ref.studyPlanRevisionId)
  if (!accepted || accepted.learningVoidId !== row.learningVoidId || !matchesLearnPlanReference(accepted, row.userId, ref)
    || !sameStoredTeachingRef(accepted.teachingExecutionRef, row.teachingExecutionRef)) return undefined
  const id = await insertLearnPlanPin(ctx, {
    userId: row.userId, learningVoidId: row.learningVoidId, studyPlanId: ref.studyPlanId, studyPlanRevisionId: ref.studyPlanRevisionId,
    planRevision: ref.planRevision, planRecordRevision: ref.planRecordRevision, assessmentOpportunityId: row._id, releaseDeadline: releaseDeadline(row), ...session,
    ...(sourceSnapshotIds?.length ? { sourceSnapshotIds } : {}),
    ...(legacyCarry ? { legacyCarry } : {}),
    ...(waiting ? { releasedAt: now } : {}),
    ...(row.teachingExecutionRef ? { teachingExecutionRef: row.teachingExecutionRef } : {}),
  })
  if (id) await ctx.db.patch(row._id, { workPlanPinId: id })
  return id
}

export async function hasPublishedLearnAssessmentFeedback(ctx: ReadCtx, row: Assessment) {
  const { submissionId, authoritativeAttemptId } = row
  if (!submissionId || !authoritativeAttemptId) return false
  const feedback = await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId_and_submissionId', q =>
    q.eq('userId', row.userId).eq('submissionId', submissionId)).first()
  return feedback?.assessmentOpportunityId === row._id && feedback.attemptId === authoritativeAttemptId
    && feedback.content.status !== 'pending' && sameStoredTeachingRef(row.teachingExecutionRef, feedback.teachingExecutionRef)
}

export async function insertLearnPinnedAssessment(ctx: MutationCtx, fields: Omit<Assessment, '_id' | '_creationTime' | 'workPlanPinId'>,
  { boundSession = fields.purpose.kind !== 'measurement_delayed', ...options }: Omit<AssessmentPinOptions, 'legacyCarry'> = {}) {
  const id = await ctx.db.insert('learnAssessmentOpportunities', fields)
  await retainLearnAssessmentPlanPin(ctx, { ...fields, _id: id }, { ...options, boundSession })
  return id
}

type PinOwner =
  | { assessmentOpportunityId: Id<'learnAssessmentOpportunities'>, teachingExecutionRef?: Pin['teachingExecutionRef'] }
  | { studySessionId: Id<'studySessions'>, teachingExecutionRef?: Pin['teachingExecutionRef'] }
  | { threadId: Id<'learningThreads'>, sessionOnly?: true, teachingExecutionRef?: Pin['teachingExecutionRef'] }

async function ownedPin(ctx: ReadCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  if (!id) return null
  const pin = await ctx.db.get(id)
  if (!pin || pin.userId !== userId) return null
  const matches = 'assessmentOpportunityId' in owner ? pin.assessmentOpportunityId === owner.assessmentOpportunityId
    : 'threadId' in owner ? pin.threadId === owner.threadId && (!owner.sessionOnly || !pin.assessmentOpportunityId)
      : !pin.assessmentOpportunityId && pin.studySessionId === owner.studySessionId
  if (!matches) return null
  if ('teachingExecutionRef' in owner) {
    if (!sameStoredTeachingRef(owner.teachingExecutionRef, pin.teachingExecutionRef)) return null
  } else if (HAS_APPROVED_LEARN_TEACHING_EPOCHS || pin.teachingExecutionRef !== undefined) {
    const ownerDoc = 'assessmentOpportunityId' in owner
      ? await ctx.db.get(owner.assessmentOpportunityId)
      : 'threadId' in owner
        ? await ctx.db.get(owner.threadId)
        : await ctx.db.get(owner.studySessionId)
    if (!ownerDoc || ownerDoc.userId !== userId || !sameStoredTeachingRef(ownerDoc.teachingExecutionRef, pin.teachingExecutionRef)) return null
  }
  return pin
}

export async function releaseLearnPlanPin(ctx: MutationCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  const pin = await ownedPin(ctx, id, userId, owner)
  if (pin) await releaseLearnPlanPinRecord(ctx, pin, Date.now())
}

function matchesPlanPinReleaseWork(pin: Pin, work: DueWork) {
  return work.kind === 'plan_pin_release' && work.userId === pin.userId && work.learningVoidId === pin.learningVoidId
    && work.workPlanPinId === pin._id && work.key === pinReleaseKey(pin._id) && work.dueAt === pin.releaseDeadline
    && sameStoredTeachingRef(pin.teachingExecutionRef, work.teachingExecutionRef)
}

async function removePlanPinRelease(ctx: MutationCtx, pin: Pin, work?: DueWork) {
  if (pin.releaseDeadline === undefined || pin.releasedAt !== undefined) return
  const scheduled = work ?? await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', pin.userId).eq('key', pinReleaseKey(pin._id))).unique()
  if (scheduled && matchesPlanPinReleaseWork(pin, scheduled)) await ctx.db.delete(scheduled._id)
}

export async function releaseLearnPlanPinRecord(ctx: MutationCtx, pin: Pin, now: number, work?: DueWork) {
  if (pin.releasedAt !== undefined) return
  await ctx.db.patch(pin._id, { releasedAt: now })
  await removePlanPinRelease(ctx, pin, work)
}

export async function readLearnPlanPinReleaseTarget(ctx: ReadCtx, work: DueWork) {
  if (work.kind !== 'plan_pin_release' || !work.workPlanPinId) return null
  const pin = await ctx.db.get(work.workPlanPinId)
  return pin && pin.releasedAt === undefined && matchesPlanPinReleaseWork(pin, work) ? pin : null
}

export async function retireLearnPlanPinWork(ctx: MutationCtx, work: DueWork) {
  const pin = await readLearnPlanPinReleaseTarget(ctx, work)
  if (pin) await releaseLearnPlanPinRecord(ctx, pin, Date.now(), work)
  else await ctx.db.delete(work._id)
}

export async function deleteLearnPlanPin(ctx: MutationCtx, id: Id<'learnPlanWorkPins'> | undefined, userId: string, owner: PinOwner) {
  const pin = await ownedPin(ctx, id, userId, owner)
  if (pin) {
    await removePlanPinRelease(ctx, pin)
    await ctx.db.delete(pin._id)
  }
}

export async function patchLearnAssessment(ctx: MutationCtx, row: Pick<Assessment, '_id' | 'userId' | 'workPlanPinId'> & { teachingExecutionRef?: Assessment['teachingExecutionRef'] },
  patch: Partial<Omit<Assessment, '_id' | '_creationTime'>>) {
  await ctx.db.patch(row._id, patch)
  if (patch.phase === 'invalid' || patch.phase === 'cancelled' || patch.phase === 'abandoned')
    await releaseLearnPlanPin(ctx, row.workPlanPinId, row.userId, { assessmentOpportunityId: row._id, teachingExecutionRef: row.teachingExecutionRef })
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
