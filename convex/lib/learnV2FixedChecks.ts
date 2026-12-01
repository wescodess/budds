import { ConvexError } from 'convex/values'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { remainingPrivacyReadBudget } from './learnV2PrivacyReadContext'

export const LEARN_DELAYED_DELIVERY_VERSION = 'learn-v2.delayed-delivery.v1'
const MAX_REFLOWS = 32
export const MAX_LEARN_PLAN_SESSIONS = 600
export const MAX_LEARN_DEDICATED_CHECKS = 128
type ReadCtx = QueryCtx | MutationCtx
type Plan = Doc<'studyPlanRevisions'>
type ReadDocument = <Table extends TableNames>(id: Id<Table>) => Promise<Doc<Table> | null>

export class CarriedValidationBudgetError extends ConvexError<{ reason: 'carried_validation_budget' }> {
  constructor() { super({ reason: 'carried_validation_budget' }) }
}

export function isDedicatedLearnCheck(session: Doc<'studySessions'>) {
  return LEARN_MEASUREMENT_CAPABILITIES.responses && ['measurement_cold', 'measurement_delayed'].includes(session.assessmentPurpose ?? '')
    && session.assessmentOpportunityId !== undefined && session.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION
}

export function learnSessionReadLimit(ordinaryLimit: number, dedicatedLimit = MAX_LEARN_DEDICATED_CHECKS) {
  return ordinaryLimit + (LEARN_MEASUREMENT_CAPABILITIES.responses ? dedicatedLimit : 0) + 1
}

export async function readLearnOrdinaryPlanSessions(ctx: ReadCtx, userId: string, planId: Id<'studyPlanRevisions'>, limit: number) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
    q.eq('userId', userId).eq('studyPlanRevisionId', planId)).take(limit + 1)
  const before = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
    q.eq('userId', userId).eq('studyPlanRevisionId', planId).lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit + 1)
  const after = before.length > limit ? [] : await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
    q.eq('userId', userId).eq('studyPlanRevisionId', planId).gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit - before.length + 1)
  return [...before, ...after].sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || a._creationTime - b._creationTime || String(a._id).localeCompare(String(b._id)))
}

export async function readLearnOrdinaryStatusSessions(ctx: ReadCtx, userId: string, status: Doc<'studySessions'>['status'], limit: number) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_scheduledStartAt', q =>
    q.eq('userId', userId).eq('status', status)).take(limit + 1)
  const before = await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_schedulerVersion', q =>
    q.eq('userId', userId).eq('status', status).lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit + 1)
  const after = before.length > limit ? [] : await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_schedulerVersion', q =>
    q.eq('userId', userId).eq('status', status).gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit - before.length + 1)
  return [...before, ...after].sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || a._creationTime - b._creationTime || String(a._id).localeCompare(String(b._id)))
}

function samePlanScope(left: Plan, right: Plan, userId: string) {
  return left.userId === userId && right.userId === userId && left.studyPlanId === right.studyPlanId
    && left.learningVoidId === right.learningVoidId && left.blueprintRevisionId === right.blueprintRevisionId
    && left.blueprintRecordRevision === right.blueprintRecordRevision
}

async function* reflowAncestors(get: ReadDocument, userId: string, plan: Plan) {
  const root = await get(plan.studyPlanId)
  if (!root || root.userId !== userId || root.learningVoidId !== plan.learningVoidId || !root.activeRevisionId) return
  let current = await get(root.activeRevisionId)
  if (current?.status !== 'accepted') return
  const seen = new Set<string>()
  for (let count = 0; count < MAX_REFLOWS; count++) {
    if (!current || current.acceptedAt === undefined || seen.has(current._id) || !samePlanScope(plan, current, userId)
      || current.changeReason !== 'future_incomplete_reflow' || !current.parentRevisionId) return
    seen.add(current._id)
    if (seen.has(current.parentRevisionId)) return
    // The caller already has the target row. Read its parent link only if a later lookup needs it.
    yield { id: current.parentRevisionId, childRevision: current.revision }
    if (count + 1 === MAX_REFLOWS) return
    const parent: Plan | null = await get(current.parentRevisionId)
    if (parent?.status !== 'superseded' || current.revision !== parent.revision + 1) return
    current = parent
  }
}

function reflowPlanAuthority(get: ReadDocument, userId: string) {
  const lineages = new Map<string, { walk: ReturnType<typeof reflowAncestors>, ancestors: Map<Plan['_id'], number> }>()
  return async (plan: Plan, pinnedRecordRevision?: number) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || plan.userId !== userId || plan.status !== 'superseded'
      || plan.acceptedAt === undefined || pinnedRecordRevision !== undefined && plan.recordRevision !== pinnedRecordRevision + 1) return false
    const key = JSON.stringify([plan.studyPlanId, plan.learningVoidId, plan.blueprintRevisionId, String(plan.blueprintRecordRevision)])
    let lineage = lineages.get(key)
    if (!lineage) {
      lineage = { walk: reflowAncestors(get, userId, plan), ancestors: new Map() }
      lineages.set(key, lineage)
    }
    while (!lineage.ancestors.has(plan._id)) {
      const next = await lineage.walk.next()
      if (next.done) return false
      lineage.ancestors.set(next.value.id, next.value.childRevision)
    }
    return lineage.ancestors.get(plan._id) === plan.revision + 1
  }
}

export async function hasLearnReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number) {
  return await reflowPlanAuthority(id => ctx.db.get(id), userId)(plan, pinnedRecordRevision)
}

export async function requireLearnActiveWorkPlan(ctx: ReadCtx, userId: string, source: Plan) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return source
  const [root, learningVoid, blueprint] = await Promise.all([ctx.db.get(source.studyPlanId), ctx.db.get(source.learningVoidId),
    source.blueprintRevisionId ? ctx.db.get(source.blueprintRevisionId) : null])
  const active = root?.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : null
  const folder = learningVoid && await ctx.db.get(learningVoid.folderId)
  if (!root || root.userId !== userId || !learningVoid || learningVoid.userId !== userId || learningVoid.status === 'archived'
    || !folder || folder.userId !== userId || !blueprint || blueprint.userId !== userId || blueprint.status !== 'accepted'
    || blueprint.learningVoidId !== learningVoid._id || learningVoid.activeBlueprintRevisionId !== blueprint._id
    || root.learningVoidId !== learningVoid._id || !active || active.status !== 'accepted' || !samePlanScope(source, active, userId)
    || active.blueprintRecordRevision !== blueprint.recordRevision
    || active._id !== source._id && !await hasLearnReflowPlanAuthority(ctx, userId, source)) throw new Error('Learn follow-up active plan unavailable')
  const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q =>
    q.eq('userId', userId).eq('studyPlanId', root._id)).order('desc').first()
  if (!latest || latest._id !== active._id && latest.status !== 'draft') throw new Error('Learn follow-up active plan unavailable')
  return active
}

export function isLearnCanvasColdContinuation(session: Doc<'studySessions'>) {
  return LEARN_MEASUREMENT_CAPABILITIES.responses && session.assessmentPurpose === 'independent_application'
    && session.assessmentOpportunityId !== undefined && session.canvasColdCheckId !== undefined
}

export async function hasLearnStartedSessionBinding(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan) {
  const get: ReadDocument = id => ctx.db.get(id)
  return await hasStartedSessionBinding(get, reflowPlanAuthority(get, userId), userId, session, plan)
}

async function hasStartedSessionBinding(get: ReadDocument, hasReflowAuthority: ReturnType<typeof reflowPlanAuthority>,
  userId: string, session: Doc<'studySessions'>, plan: Plan) {
  if (!isLearnCanvasColdContinuation(session) || session.userId !== userId || session.studyPlanRevisionId !== plan._id || !['in_progress', 'completed'].includes(session.status)
    || !session.startedSessionContentId || session.startedSessionContentRevision === undefined) return false
  const content = await get(session.startedSessionContentId)
  const objective = await get(session.primaryObjectiveId)
  if (!content || content.userId !== userId || content.status !== 'published' || content.studySessionId !== session._id
    || content.studyPlanRevisionId !== plan._id || content.blueprintRevisionId !== plan.blueprintRevisionId
    || content.objectiveId !== session.primaryObjectiveId || content.revision !== session.startedSessionContentRevision
    || content.assessmentPurpose !== undefined && content.assessmentPurpose !== session.assessmentPurpose
    || content.assessmentOpportunityId !== undefined && content.assessmentOpportunityId !== session.assessmentOpportunityId
    || !objective || objective.userId !== userId || objective.blueprintRevisionId !== plan.blueprintRevisionId) return false
  const opportunity = await get(session.assessmentOpportunityId!)
  const pins = opportunity?.contextPins
  if (!(opportunity?.userId === userId && opportunity.purpose.kind === 'independent_application' && opportunity.assessmentPins.kind === 'session_application'
    && pins?.kind === 'session' && pins.canvas
    && pins.studySessionId === session._id && pins.studyPlanRevisionId === plan._id && pins.sessionContentId === content._id
    && pins.contentRevision === content.revision && pins.contentInputDigest === content.inputDigest && pins.generatorVersion === content.generatorVersion
    && opportunity.objectiveId === session.primaryObjectiveId && opportunity.blueprintRevisionId === plan.blueprintRevisionId)) return false
  const cold = await get(session.canvasColdCheckId!)
  if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold' || !cold.assignmentId
    || cold.learningVoidId !== plan.learningVoidId || cold.blueprintRevisionId !== plan.blueprintRevisionId || cold.objectiveId !== session.primaryObjectiveId
    || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas || cold.contextPins.studySessionId === session._id) return false
  const assignment = await get(cold.assignmentId)
  const check = await get(cold.contextPins.studySessionId)
  const source = await get(cold.contextPins.studyPlanRevisionId)
  return assignment?.userId === userId && assignment.status === 'admitted' && assignment.flow === 'v2_canvas'
    && assignment.learningVoidId === cold.learningVoidId && assignment.blueprintRevisionId === cold.blueprintRevisionId && assignment.objectiveId === cold.objectiveId
    && !!check && check.userId === userId && isDedicatedLearnCheck(check) && check.assessmentPurpose === 'measurement_cold'
    && check.assessmentOpportunityId === cold._id && check.studyPlanRevisionId === cold.contextPins.studyPlanRevisionId
    && check.primaryObjectiveId === cold.objectiveId && check.startedSessionContentId === cold.contextPins.sessionContentId
    && check.startedSessionContentRevision === cold.contextPins.contentRevision && !!source && samePlanScope(plan, source, userId)
    && source.revision <= plan.revision && (source._id === plan._id || await hasReflowAuthority(source, cold.contextPins.planRecordRevision))
}

export async function hasLearnCarriedSessionAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  const get: ReadDocument = id => ctx.db.get(id)
  return await hasCarriedSessionAuthority(get, reflowPlanAuthority(get, userId), userId, session, plan, pinnedRecordRevision)
}

async function hasCarriedSessionAuthority(get: ReadDocument, hasReflowAuthority: ReturnType<typeof reflowPlanAuthority>,
  userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  if (!isLearnCanvasColdContinuation(session) || !session.carriedPlanRevisionId || !await hasReflowAuthority(plan, pinnedRecordRevision)) return false
  const destination = await get(session.carriedPlanRevisionId)
  const root = await get(plan.studyPlanId)
  return !!destination && samePlanScope(plan, destination, userId) && destination.revision > plan.revision
    && (destination._id === root?.activeRevisionId && destination.status === 'accepted' || await hasReflowAuthority(destination))
    && await hasStartedSessionBinding(get, hasReflowAuthority, userId, session, plan)
}

export async function hasLearnSessionReflowAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  return isDedicatedLearnCheck(session) && await hasLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
    || await hasLearnCarriedSessionAuthority(ctx, userId, session, plan, pinnedRecordRevision)
}

// The maximum Convex document size plus overhead for the read.
const CARRIED_DOCUMENT_READ_BYTES = 1024 * 1024 + 64

// Share this reader across a scan in one transaction before any authority writes.
export function createLearnCarriedSessionReader(ctx: ReadCtx, userId: string) {
  const documents = new Map<string, { _id: string } | null>()
  const checkBudget = async (ranges: number) => {
    const { databaseQueries, bytesRead } = await ctx.meta.getTransactionMetrics()
    if (databaseQueries.remaining < ranges || remainingPrivacyReadBudget(ctx) < ranges
      || bytesRead.remaining < CARRIED_DOCUMENT_READ_BYTES) throw new CarriedValidationBudgetError()
  }
  const get: ReadDocument = async <Table extends TableNames>(id: Id<Table>) => {
    const cached = documents.get(id)
    // The ID determines the document's table, including for a cached miss.
    if (cached !== undefined) return cached as Doc<Table> | null
    await checkBudget(1)
    const row = await ctx.db.get(id)
    documents.set(id, row)
    return row
  }
  const hasReflowAuthority = reflowPlanAuthority(get, userId)
  return {
    get,
    checkBudget,
    async hasAuthority(session: Doc<'studySessions'>) {
      if (!isLearnCanvasColdContinuation(session) || session.carriedPlanRevisionId === undefined) return false
      const plan = await get(session.studyPlanRevisionId)
      return !!plan && await hasCarriedSessionAuthority(get, hasReflowAuthority, userId, session, plan)
    },
  }
}

export async function readLearnCarriedSessions(ctx: ReadCtx, userId: string, active: Plan, limit: number,
  reader = createLearnCarriedSessionReader(ctx, userId)) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
  await reader.checkBudget(1)
  const query = ctx.db.query('studySessions').withIndex('by_userId_and_carriedPlanRevisionId_and_canvasColdCheckId', q =>
    q.eq('userId', userId).eq('carriedPlanRevisionId', active._id).gt('canvasColdCheckId', undefined))
  const rows: Doc<'studySessions'>[] = []
  for await (const row of query) {
    rows.push(row)
    if (rows.length > MAX_LEARN_PLAN_SESSIONS) throw new Error('Carried sessions exceed the bounded Study Plan contract')
    await reader.checkBudget(0)
  }
  const continuations: Doc<'studySessions'>[] = []
  for (const row of rows) {
    if (!await reader.hasAuthority(row)) continue
    continuations.push(row)
    if (continuations.length > limit) throw new Error('Carried sessions exceed the bounded Study Plan contract')
  }
  return continuations.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
}

async function fixedPlanLineage(get: ReadDocument, userId: string, active: Plan) {
  const plans = [active]
  let current = active
  const seen = new Set<string>([active._id])
  while (current.changeReason === 'future_incomplete_reflow' && current.parentRevisionId) {
    const parent: Plan | null = await get(current.parentRevisionId)
    if (!parent || parent.status !== 'superseded' || current.revision !== parent.revision + 1 || !samePlanScope(active, parent, userId)
      || seen.has(parent._id) || plans.length >= MAX_REFLOWS) throw new Error('Study plan reflow lineage is unavailable')
    plans.push(parent); seen.add(parent._id); current = parent
  }
  return plans
}

export async function hasLearnDedicatedCheckCapacity(ctx: ReadCtx, userId: string, source: Plan) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return true
  const active = await requireLearnActiveWorkPlan(ctx, userId, source)
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  for (const plan of await fixedPlanLineage(id => ctx.db.get(id), userId, active)) {
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', plan._id).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remaining)
    remaining -= rows.length
    if (!remaining) return false
  }
  return true
}

export async function readLearnFixedPlanChecks(ctx: ReadCtx, userId: string, active: Plan, get: ReadDocument = id => ctx.db.get(id)) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
  const checks: Doc<'studySessions'>[] = []
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  for (const plan of await fixedPlanLineage(get, userId, active)) {
    if (!remaining) break
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', plan._id).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remaining)
    remaining -= rows.length
    checks.push(...rows.filter(isDedicatedLearnCheck))
  }
  return checks.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
}
