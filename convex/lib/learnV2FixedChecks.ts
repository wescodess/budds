import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { isLearnV2ContentEvidenceReady } from './learnV2ContentEvidenceReady'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { privacyRead, remainingPrivacyReadBudget } from './learnV2PrivacyReadContext'
import { hasTodayReadRoom, LearnAuthorityReadLimit, readLearnAuthorityDocument, readLearnAuthorityRows, readTodayPreparationRows,
  requireLearnAuthorityReadRoom, TODAY_WRITE_HEADROOM } from './learnV2AuthorityReads'

export const LEARN_DELAYED_DELIVERY_VERSION = 'learn-v2.delayed-delivery.v1'
const MAX_REFLOWS = 32
export const MAX_LEARN_DEDICATED_CHECKS = 128
type ReadCtx = QueryCtx | MutationCtx
type Plan = Doc<'studyPlanRevisions'>
type PlanRoot = Doc<'studyPlans'>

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

export async function readLearnOrdinaryStatusSessions(ctx: ReadCtx, userId: string, status: Doc<'studySessions'>['status'], limit: number, skipCarried = false) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await ctx.db.query('studySessions').withIndex('by_userId_and_status_and_scheduledStartAt', q =>
    q.eq('userId', userId).eq('status', status)).take(limit + 1)
  if (skipCarried) {
    const before = await readTodayPreparationRows(ctx, ctx.db.query('studySessions')
      .withIndex('by_userId_status_carriedPlanRevisionId_schedulerVersion', q =>
        q.eq('userId', userId).eq('status', status).eq('carriedPlanRevisionId', undefined).lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)), limit + 1)
    if (!before || before.length > limit) return before
    const after = await readTodayPreparationRows(ctx, ctx.db.query('studySessions')
      .withIndex('by_userId_status_carriedPlanRevisionId_schedulerVersion', q =>
        q.eq('userId', userId).eq('status', status).eq('carriedPlanRevisionId', undefined).gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)), limit - before.length + 1)
    return after && [...before, ...after]
  }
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

function currentReflowAuthority(root: PlanRoot, active?: Plan) {
  const authority = root.reflowAuthority
  if (!authority || authority.headRevisionId !== root.activeRevisionId || !authority.ancestors.length || authority.ancestors.length > MAX_REFLOWS) return null
  if (active && (active._id !== authority.headRevisionId || active.studyPlanId !== root._id || active.userId !== root.userId
    || active.learningVoidId !== root.learningVoidId || active.status !== 'accepted' || active.acceptedAt === undefined
    || active.blueprintRevisionId !== authority.blueprintRevisionId || active.blueprintRecordRevision !== authority.blueprintRecordRevision
    || active.changeReason !== 'future_incomplete_reflow' || active.parentRevisionId !== authority.ancestors.at(-1)?.id
    || active.revision !== (authority.ancestors.at(-1)?.revision ?? 0) + 1)) return null
  return authority
}

export function advanceLearnReflowAuthority(root: PlanRoot, previous: Plan, successorId: Plan['_id']): PlanRoot['reflowAuthority'] {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !previous.blueprintRevisionId || previous.blueprintRecordRevision === undefined
    || previous.recordRevision === undefined || previous.acceptedAt === undefined) return undefined
  const prior = currentReflowAuthority(root, previous)
  return { headRevisionId: successorId, blueprintRevisionId: previous.blueprintRevisionId, blueprintRecordRevision: previous.blueprintRecordRevision,
    ancestors: [...(prior?.ancestors ?? []).slice(1 - MAX_REFLOWS),
      { id: previous._id, revision: previous.revision, acceptedRecordRevision: previous.recordRevision }] }
}

export function evictedLearnReflowPin(root: PlanRoot, previous: Plan) {
  const ancestors = currentReflowAuthority(root, previous)?.ancestors
  return ancestors?.length === MAX_REFLOWS ? ancestors[0]!.id : undefined
}

async function readReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number, dependencies?: Set<string>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || plan.userId !== userId || plan.status !== 'superseded'
    || plan.acceptedAt === undefined || pinnedRecordRevision !== undefined && plan.recordRevision !== pinnedRecordRevision + 1) return null
  const root = await ctx.db.get(plan.studyPlanId)
  if (!root || root.userId !== userId || root.learningVoidId !== plan.learningVoidId) return null
  const authority = currentReflowAuthority(root)
  if (!authority || authority.blueprintRevisionId !== plan.blueprintRevisionId || authority.blueprintRecordRevision !== plan.blueprintRecordRevision
    || !authority.ancestors.some(entry => entry.id === plan._id && entry.revision === plan.revision
      && entry.acceptedRecordRevision + 1 === plan.recordRevision)) return null
  if (dependencies && !await hasTodayReadRoom(ctx, 1)) return null
  const active = await ctx.db.get(authority.headRevisionId)
  if (!active || !currentReflowAuthority(root, active)) return null
  dependencies?.add(authority.headRevisionId)
  return { root, authority, active }
}

export async function hasLearnReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number, dependencies?: Set<string>) {
  return !!await readReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision, dependencies)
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

type LearnPlanLineage = NonNullable<ReturnType<typeof resolveLearnPlanLineage>>

export function resolveLearnPlanLineage(root: PlanRoot, active?: Plan) {
  const proof = currentReflowAuthority(root, active)
  const activeId = active?._id ?? proof?.headRevisionId
  if (!activeId || root.activeRevisionId !== undefined && root.activeRevisionId !== activeId
    || active && (active.userId !== root.userId || active.learningVoidId !== root.learningVoidId || active.studyPlanId !== root._id)) return null
  const revisions = new Map(proof?.ancestors.map(pin => [pin.id, pin]))
  revisions.set(activeId, { id: activeId, revision: active?.revision ?? proof!.ancestors.at(-1)!.revision + 1,
    acceptedRecordRevision: active ? active.recordRevision ?? 0 : 1 })
  return { studyPlanId: root._id, activeId, learningVoidId: root.learningVoidId,
    blueprintRevisionId: active?.blueprintRevisionId ?? proof?.blueprintRevisionId,
    blueprintRecordRevision: active?.blueprintRecordRevision ?? proof?.blueprintRecordRevision, revisions }
}

function currentPlanPins(lineage: LearnPlanLineage, pins: { studyPlanId: Id<'studyPlans'>, studyPlanRevisionId: Id<'studyPlanRevisions'>,
  planRevision: number, planRecordRevision: number }) {
  const expected = lineage.revisions.get(pins.studyPlanRevisionId)
  return pins.studyPlanId === lineage.studyPlanId && expected?.revision === pins.planRevision
    && expected.acceptedRecordRevision === pins.planRecordRevision
}

export async function readLearnStartedSessionBinding(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, lineage: LearnPlanLineage, source?: Plan) {
  if (!isLearnCanvasColdContinuation(session) || session.userId !== userId || !['in_progress', 'completed'].includes(session.status)
    || !session.startedSessionContentId || session.startedSessionContentRevision === undefined) return null
  const opportunity = await readLearnAuthorityDocument(ctx, session.assessmentOpportunityId!)
  const pins = opportunity?.contextPins
  if (!(opportunity?.userId === userId && opportunity.purpose.kind === 'independent_application' && opportunity.assessmentPins.kind === 'session_application'
    && opportunity.evidenceStatus === 'available' && opportunity.invalidatedAt === undefined
    && !['invalid', 'cancelled', 'abandoned', 'preparing'].includes(opportunity.phase)
    && pins?.kind === 'session' && pins.canvas && pins.studySessionId === session._id && pins.studyPlanRevisionId === session.studyPlanRevisionId
    && pins.sessionContentId === session.startedSessionContentId && pins.contentRevision === session.startedSessionContentRevision
    && opportunity.objectiveId === session.primaryObjectiveId && opportunity.blueprintRevisionId === lineage.blueprintRevisionId
    && opportunity.blueprintRecordRevision === lineage.blueprintRecordRevision && opportunity.learningVoidId === lineage.learningVoidId
    && currentPlanPins(lineage, pins))) return null
  return await privacyRead(ctx, userId, ['carried-application', opportunity._id, opportunity.revision, session.canvasColdCheckId], null, async ctx => {
    await requireLearnAuthorityReadRoom(ctx, 4)
    const [content, objective, learningVoid, blueprint] = await Promise.all([
      ctx.db.get(pins.sessionContentId), ctx.db.get(session.primaryObjectiveId), ctx.db.get(lineage.learningVoidId),
      ctx.db.get(opportunity.blueprintRevisionId),
    ])
    if (!content || content.userId !== userId || content.status !== 'published' || content.studySessionId !== session._id
      || content.studyPlanRevisionId !== session.studyPlanRevisionId || content.blueprintRevisionId !== lineage.blueprintRevisionId
      || content.objectiveId !== session.primaryObjectiveId || content.revision !== pins.contentRevision
      || content.inputDigest !== pins.contentInputDigest || content.generatorVersion !== pins.generatorVersion
      || content.assessmentPurpose !== undefined && content.assessmentPurpose !== session.assessmentPurpose
      || content.assessmentOpportunityId !== undefined && content.assessmentOpportunityId !== opportunity._id
      || !objective || objective.userId !== userId || objective.blueprintRevisionId !== lineage.blueprintRevisionId
      || typeof objective.assessmentContract !== 'object' || await privacyDigest(objective.assessmentContract) !== opportunity.assessmentContractDigest
      || !learningVoid || learningVoid.userId !== userId || learningVoid.status === 'archived'
      || learningVoid.activeBlueprintRevisionId !== blueprint?._id || blueprint?.userId !== userId || blueprint.status !== 'accepted'
      || blueprint.learningVoidId !== learningVoid._id || blueprint.recordRevision !== lineage.blueprintRecordRevision) return null
    const cold = await readLearnAuthorityDocument(ctx, session.canvasColdCheckId!)
    if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold' || !cold.assignmentId
      || cold.learningVoidId !== lineage.learningVoidId || cold.blueprintRevisionId !== lineage.blueprintRevisionId || cold.objectiveId !== session.primaryObjectiveId
      || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas || cold.contextPins.studySessionId === session._id
      || cold.contextPins.planRevision > pins.planRevision || !currentPlanPins(lineage, cold.contextPins)) return null
    const assignment = await readLearnAuthorityDocument(ctx, cold.assignmentId)
    const check = await readLearnAuthorityDocument(ctx, cold.contextPins.studySessionId)
    if (assignment?.userId !== userId || assignment.status !== 'admitted' || assignment.flow !== 'v2_canvas'
      || assignment.learningVoidId !== cold.learningVoidId || assignment.blueprintRevisionId !== cold.blueprintRevisionId || assignment.objectiveId !== cold.objectiveId
      || !check || check.userId !== userId || !isDedicatedLearnCheck(check) || check.assessmentPurpose !== 'measurement_cold'
      || check.assessmentOpportunityId !== cold._id || check.studyPlanRevisionId !== cold.contextPins.studyPlanRevisionId
      || check.primaryObjectiveId !== cold.objectiveId || check.startedSessionContentId !== cold.contextPins.sessionContentId
      || check.startedSessionContentRevision !== cold.contextPins.contentRevision) return null
    if (opportunity.assessmentPins.kind !== 'session_application' || !content.assessmentRubricSnapshot) return null
    let rubric: unknown
    try { rubric = JSON.parse(content.assessmentRubricSnapshot) }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; return null }
    if (!rubric || await privacyDigest(rubric) !== opportunity.assessmentPins.rubricDigest) return null
    const blocks = await readLearnAuthorityRows(ctx, ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id)), 16, 256 * 1024)
    if (!blocks) return null
    const prompts = blocks.filter(block => block.kind === 'independent_application' && block.content)
    if (prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== opportunity.assessmentPins.promptDigest
      || !await isLearnV2ContentEvidenceReady(ctx, userId, content, lineage.learningVoidId, opportunity.assessmentPins.supportManifestDigest)) return null
    const plan = source ?? await readLearnAuthorityDocument(ctx, session.studyPlanRevisionId)
    const active = pins.studyPlanRevisionId === lineage.activeId
    if (!plan || plan._id !== pins.studyPlanRevisionId || plan.userId !== userId || plan.learningVoidId !== lineage.learningVoidId
      || plan.studyPlanId !== lineage.studyPlanId || plan.blueprintRevisionId !== lineage.blueprintRevisionId
      || plan.blueprintRecordRevision !== lineage.blueprintRecordRevision || plan.acceptedAt === undefined
      || plan.revision !== pins.planRevision || plan.recordRevision !== pins.planRecordRevision + Number(!active)
      || plan.status !== (active ? 'accepted' : 'superseded')) return null
    return { coldPlanRevisionId: cold.contextPins.studyPlanRevisionId }
  })
}

export async function hasLearnCarriedSessionAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  if (!isLearnCanvasColdContinuation(session) || !session.carriedPlanRevisionId || plan._id !== session.studyPlanRevisionId) return false
  const reflow = await readReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
  if (!reflow) return false
  if (session.carriedPlanRevisionId !== reflow.active._id && (session.status !== 'completed'
    || !reflow.authority.ancestors.some(entry => entry.id === session.carriedPlanRevisionId && entry.revision > plan.revision))) return false
  const lineage = resolveLearnPlanLineage(reflow.root, reflow.active)
  try { return lineage !== null && !!await readLearnStartedSessionBinding(ctx, userId, session, lineage, plan) }
  catch (error) { if (!(error instanceof LearnAuthorityReadLimit)) throw error; return false }
}

export async function hasLearnSessionReflowAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  return isDedicatedLearnCheck(session) && await hasLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
    || await hasLearnCarriedSessionAuthority(ctx, userId, session, plan, pinnedRecordRevision)
}

export async function readLearnTodayCarriedSessions(ctx: ReadCtx, userId: string, limit: number) {
  const sessions: Doc<'studySessions'>[] = []
  const range = ctx.db.query('studySessions').withIndex('by_userId_status_carriedPlanRevisionId_schedulerVersion', q =>
    q.eq('userId', userId).eq('status', 'in_progress').gt('carriedPlanRevisionId', undefined))
  const iterator = range[Symbol.asyncIterator]()
  const roots = new Map<Id<'studyPlanRevisions'>, PlanRoot | null>()
  try {
    while (sessions.length <= limit) {
      const { bytesRead, documentsRead, databaseQueries } = await ctx.meta.getTransactionMetrics()
      if (bytesRead.remaining < 2 * 1024 * 1024 + TODAY_WRITE_HEADROOM || documentsRead.remaining < 16 || databaseQueries.remaining < 16
        || remainingPrivacyReadBudget(ctx) < 16) return null
      const next = await iterator.next()
      if (next.done) break
      const session = next.value
      const destination = session.carriedPlanRevisionId
      if (!destination || !isLearnCanvasColdContinuation(session) || !session.startedSessionContentId) continue
      if (!roots.has(destination)) roots.set(destination, await ctx.db.query('studyPlans').withIndex('by_userId_and_activeRevisionId', q =>
        q.eq('userId', userId).eq('activeRevisionId', destination)).unique())
      const root = roots.get(destination)
      const authority = root && currentReflowAuthority(root)
      if (!authority?.ancestors.some(entry => entry.id === session.studyPlanRevisionId)) continue
      if (!await hasTodayReadRoom(ctx, 10)) return null
      const plan = await ctx.db.get(session.studyPlanRevisionId)
      if (plan && await hasLearnCarriedSessionAuthority(ctx, userId, session, plan)) sessions.push(session)
    }
    return sessions
  } finally {
    await iterator.return?.()
  }
}

export async function readLearnCarriedSessions(ctx: ReadCtx, userId: string, lineage: LearnPlanLineage, limit: number) {
  const sessions: Doc<'studySessions'>[] = []
  const livePlanIds = new Set<Plan['_id']>()
  let skipped = false
  let readLimited = false
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { sessions, skipped, readLimited, livePlanIds }
  const rows = ctx.db.query('studySessions').withIndex('by_userId_and_carriedPlanRevisionId_and_canvasColdCheckId', q =>
    q.eq('userId', userId).eq('carriedPlanRevisionId', lineage.activeId))
  const iterator = rows[Symbol.asyncIterator]()
  try {
    for (;;) {
      await requireLearnAuthorityReadRoom(ctx)
      const next = await iterator.next()
      if (next.done) break
      const row = next.value
      const binding = row.studyPlanRevisionId === lineage.activeId ? null : await readLearnStartedSessionBinding(ctx, userId, row, lineage)
      if (!binding) {
        skipped = true
        continue
      }
      if (sessions.length === limit) throw new Error('Carried sessions exceed the bounded Study Plan contract')
      if (row.status === 'in_progress') {
        livePlanIds.add(row.studyPlanRevisionId)
        livePlanIds.add(binding.coldPlanRevisionId)
      }
      sessions.push(row)
    }
  } catch (error) {
    if (!(error instanceof LearnAuthorityReadLimit)) throw error
    skipped = true
    readLimited = true
  } finally {
    await iterator.return?.()
  }
  sessions.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
  return { sessions, skipped, readLimited, livePlanIds }
}

async function fixedPlanLineage(ctx: ReadCtx, userId: string, active: Plan | LearnPlanLineage) {
  if ('revisions' in active) return [...active.revisions.keys()].reverse()
  const root = await ctx.db.get(active.studyPlanId)
  const lineage = root?.userId === userId ? resolveLearnPlanLineage(root, active) : null
  return lineage ? [...lineage.revisions.keys()].reverse() : [active._id]
}

export async function hasLearnDedicatedCheckCapacity(ctx: ReadCtx, userId: string, source: Plan, activePlan?: Plan) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return true
  const active = activePlan ?? await requireLearnActiveWorkPlan(ctx, userId, source)
  const plans = await fixedPlanLineage(ctx, userId, active)
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  for (const planId of plans) {
    const query = ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', planId).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION))
    const rows = activePlan ? await readTodayPreparationRows(ctx, query, remaining) : await query.take(remaining)
    if (!rows) return null
    remaining -= rows.length
    if (!remaining) return false
  }
  return true
}

export async function readLearnFixedPlanChecks(ctx: ReadCtx, userId: string, active: Plan | LearnPlanLineage) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
  const checks: Doc<'studySessions'>[] = []
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  for (const planId of await fixedPlanLineage(ctx, userId, active)) {
    if (!remaining) break
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', planId).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remaining)
    remaining -= rows.length
    checks.push(...rows.filter(isDedicatedLearnCheck))
  }
  return checks.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
}
