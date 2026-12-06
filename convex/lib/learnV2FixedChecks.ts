import type { Doc, Id } from '../_generated/dataModel'
import { getLiveFolder } from './folderAncestry'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getDocumentSize } from 'convex/values'
import { replayAdaptiveActivityPlan } from '../../shared/learn-adaptive-activity-plan'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { CANVAS_ASSESSMENT_ACTIVITY_BYTES, storedPlan } from './learnAdaptiveActivityPlan'
import { matchesLearnCanvasActivity } from './learnV2CanvasBinding'
import { isLearnV2ContentEvidenceReady, readLearnV2ContentEvidenceSources } from './learnV2ContentEvidenceReady'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { privacyRead } from './learnV2PrivacyReadContext'
import { acceptedPlanRecordRevision, activeLearnPinnedSessions, isLiveLearnPlanWork, readLearnAssessmentPlanPin, readLearnSessionAssessment, readLearnSessionPlanPin } from './learnV2PlanPins'
import { hasTodayReadRoom, isLearnReadIncomplete, learnReadContext, LearnAuthorityReadLimit, readLearnAuthorityDocument, readLearnAuthorityRows, readTodayPreparationRows,
  requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { getLearnSession, hasCompactOrdinarySessions, hasLegacyFixedSessionInventory, legacyLearnSessionReads, LEARN_DELAYED_DELIVERY_VERSION, projectLearnSessionState,
  readLearnSessionFromOriginal, readLegacyLearnSessionRange } from './learnV2SessionStates'

export { LEARN_DELAYED_DELIVERY_VERSION }
const MAX_REFLOWS = 32
export const MAX_LEARN_DEDICATED_CHECKS = 128
export const ACTIVE_LEARN_SESSION_STATUSES: Array<Doc<'studySessions'>['status']> = ['in_progress', 'ready', 'blocked', 'generation_failed', 'planned']
type ReadCtx = QueryCtx | MutationCtx
type Plan = Doc<'studyPlanRevisions'>
type PlanRoot = Doc<'studyPlans'>

export function isStoredDedicatedLearnCheck(session: Doc<'studySessions'>) {
  return ['measurement_cold', 'measurement_delayed'].includes(session.assessmentPurpose ?? '')
    && session.assessmentOpportunityId !== undefined && session.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION
}

export function isDedicatedLearnCheck(session: Doc<'studySessions'>) {
  return LEARN_MEASUREMENT_CAPABILITIES.responses && isStoredDedicatedLearnCheck(session)
}

export function learnSessionReadLimit(ordinaryLimit: number, dedicatedLimit = MAX_LEARN_DEDICATED_CHECKS) {
  return ordinaryLimit + (LEARN_MEASUREMENT_CAPABILITIES.responses ? dedicatedLimit : 0) + 1
}

function sessionOrder(a: Doc<'studySessions'>, b: Doc<'studySessions'>) {
  return a.scheduledStartAt - b.scheduledStartAt || a._creationTime - b._creationTime || String(a._id).localeCompare(String(b._id))
}

export async function readLearnOrdinaryPlanSessions(ctx: ReadCtx, userId: string, planId: Id<'studyPlanRevisions'>, limit: number, hasStoredAdmissions = false) {
  const result = await readLearnOrdinaryPlanSessionPage(ctx, userId, planId, limit, false, hasStoredAdmissions)
  if (!result.complete) throwLearnReadBudgetExceeded()
  return result.sessions
}

export async function readLearnOrdinaryPlanSessionPage(ctx: ReadCtx, userId: string, planId: Id<'studyPlanRevisions'>, limit: number,
  keepPrefix = false, hasStoredAdmissions = false) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !hasStoredAdmissions) {
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', planId)).take(limit + 1)
    return { sessions: await resolveIndexedSessionStates(ctx, rows), complete: true }
  }
  ctx = learnReadContext(ctx)
  const sessions: Doc<'studySessions'>[] = []
  const append = async <T>(query: AsyncIterable<T> & { take: (count: number) => Promise<T[]> }, project: (row: T) => Doc<'studySessions'>) => {
    if (sessions.length > limit) return true
    if (!keepPrefix) {
      sessions.push(...(await query.take(limit - sessions.length + 1)).map(project))
      return true
    }
    const range = query[Symbol.asyncIterator]()
    try {
      while (sessions.length <= limit) {
        if (!await hasTodayReadRoom(ctx, 1)) return false
        const next = await range.next()
        if (next.done) break
        sessions.push(project(next.value))
      }
      return true
    } catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      return false
    } finally { await range.return?.() }
  }
  const compact = ctx.db.query('learnSessionStates').withIndex('by_userId_and_studyPlanRevisionId_and_fixed', q =>
    q.eq('userId', userId).eq('studyPlanRevisionId', planId).eq('fixed', false))
  const legacy = (before: boolean) => ctx.db.query('studySessions').withIndex('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', q => {
    const plan = q.eq('userId', userId).eq('hasCompactState', undefined).eq('studyPlanRevisionId', planId)
    return before ? plan.lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION) : plan.gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)
  })
  const complete = await append(compact, projectLearnSessionState)
    && await append(legacy(true), row => row) && await append(legacy(false), row => row)
  return { sessions: sessions.sort(sessionOrder), complete }
}

async function resolveIndexedSessionStates(ctx: ReadCtx, rows: Doc<'studySessions'>[]) {
  const sessions: Doc<'studySessions'>[] = []
  for (const row of rows) {
    const session = await readLearnSessionFromOriginal(ctx, row)
    if (session?.userId === row.userId) sessions.push(session)
  }
  return sessions
}

export async function readLearnOrdinaryStatusSessions(ctx: ReadCtx, userId: string, status: Doc<'studySessions'>['status'], limit: number, skipCarried = false) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const rows = await ctx.db.query('studySessions').withIndex('by_owner_status_pilot_scheduledStartAt', q =>
      q.eq('userId', userId).eq('status', status).eq('pilotScoped', undefined)).take(limit + 1)
    if (!rows.some(row => row.hasCompactState)) return rows
    const active = (await resolveIndexedSessionStates(ctx, rows)).filter(row => ACTIVE_LEARN_SESSION_STATUSES.includes(row.status))
    return rows.length > limit && active.length <= limit ? undefined : active
  }
  ctx = learnReadContext(ctx)
  const states = await hasCompactOrdinarySessions(ctx, userId) ? await ctx.db.query('learnSessionStates').withIndex('by_owner_pilot_status_fixed_carriedPlanRevisionId', q => {
    const range = q.eq('userId', userId).eq('pilotScoped', undefined).eq('status', status).eq('fixed', false)
    return skipCarried ? range.eq('carriedPlanRevisionId', undefined) : range
  }).take(limit + 1) : []
  const compact = states.map(projectLearnSessionState)
  if (compact.length > limit) return compact
  limit -= compact.length
  if (skipCarried) {
    const before = await readTodayPreparationRows(ctx, ctx.db.query('studySessions')
      .withIndex('ownerPilotHasCompactStatusCarriedSchedulerVersion', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', status).eq('carriedPlanRevisionId', undefined).lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)), limit + 1)
    if (!before || before.length > limit) return before && [...compact, ...before]
    const after = await readTodayPreparationRows(ctx, ctx.db.query('studySessions')
      .withIndex('ownerPilotHasCompactStatusCarriedSchedulerVersion', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', status).eq('carriedPlanRevisionId', undefined).gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)), limit - before.length + 1)
    return after && [...compact, ...before, ...after]
  }
  const before = await ctx.db.query('studySessions').withIndex('by_owner_pilot_hasCompactState_status_schedulerVersion', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', status).lt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit + 1)
  const after = before.length > limit ? [] : await ctx.db.query('studySessions').withIndex('by_owner_pilot_hasCompactState_status_schedulerVersion', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', status).gt('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(limit - before.length + 1)
  return [...compact, ...before, ...after].sort(sessionOrder)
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
  if ((!LEARN_MEASUREMENT_CAPABILITIES.responses && !root.reflowAuthority && !root.hasWorkPlanPins && !root.hasCarriedApplications)
    || !previous.blueprintRevisionId || previous.blueprintRecordRevision === undefined
    || previous.recordRevision === undefined || previous.acceptedAt === undefined) return undefined
  const authority = currentReflowAuthority(root, previous)
  const ancestors = [...(authority?.ancestors ?? []),
    { id: previous._id, revision: previous.revision, acceptedRecordRevision: previous.recordRevision }].slice(-MAX_REFLOWS)
  const legacyParentRevisionId = ancestors.length < MAX_REFLOWS
    ? authority ? authority.legacyParentRevisionId : previous.changeReason === 'future_incomplete_reflow' ? previous.parentRevisionId : undefined
    : undefined
  return { headRevisionId: successorId, blueprintRevisionId: previous.blueprintRevisionId, blueprintRecordRevision: previous.blueprintRecordRevision,
    ancestors, legacyParentRevisionId }
}

async function readReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number, dependencies?: Set<string>) {
  const accepted = acceptedPlanRecordRevision(plan)
  if (plan.userId !== userId || accepted === undefined || pinnedRecordRevision !== undefined && accepted !== pinnedRecordRevision) return null
  const root = await ctx.db.get(plan.studyPlanId)
  if (!root || root.userId !== userId || root.learningVoidId !== plan.learningVoidId) return null
  const head = root.activeRevisionId
  if (!head) return null
  if (dependencies && !await hasTodayReadRoom(ctx, 1)) throwLearnReadBudgetExceeded()
  const active = await ctx.db.get(head)
  if (!active || !samePlanScope(plan, active, userId) || active.status !== 'accepted' || active.acceptedAt === undefined) return null
  const lineage = await readLearnPlanLineage(ctx, root, active)
  const pin = lineage?.revisions.get(plan._id)
  if (!pin && lineage?.legacyParentRevisionId) throwLearnReadBudgetExceeded()
  if (!lineage || !pin || pin.id === lineage.activeId || pin.revision !== plan.revision || pin.acceptedRecordRevision !== accepted) return null
  dependencies?.add(head)
  return { root, lineage, active }
}

export async function hasLearnReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number, dependencies?: Set<string>, storedTodayAdmission = false) {
  return (LEARN_MEASUREMENT_CAPABILITIES.responses || storedTodayAdmission)
    && !!await readReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision, dependencies)
}

async function hasLearnSupersededWorkAuthority(ctx: ReadCtx, userId: string, source: Plan, work?: Doc<'studySessions'> | Assessment) {
  if (!work) return hasLearnReflowPlanAuthority(ctx, userId, source)
  if (!('contextPins' in work)) return hasLearnSessionReflowAuthority(ctx, userId, work, source)
  const pins = work.contextPins
  if (work.userId !== userId || work.learningVoidId !== source.learningVoidId || pins.kind === 'calibration'
    || pins.studyPlanId !== source.studyPlanId || pins.studyPlanRevisionId !== source._id || pins.planRevision !== source.revision) return false
  if (work.workPlanPinId) return !!await readLearnAssessmentPlanPin(ctx, work, source, true)
  if (work.purpose.kind === 'measurement_cold' || work.purpose.kind === 'measurement_delayed')
    return hasLearnReflowPlanAuthority(ctx, userId, source, pins.planRecordRevision, undefined, work.todayAdmission !== undefined)
  if (pins.kind !== 'session' || work.purpose.kind !== 'independent_application') return false
  const session = await getLearnSession(ctx, pins.studySessionId)
  return session?.assessmentOpportunityId === work._id
    && await hasLearnSessionReflowAuthority(ctx, userId, session, source, pins.planRecordRevision)
}

export async function readLearnActiveWorkPlan(ctx: ReadCtx, userId: string, source: Plan, work?: Doc<'studySessions'> | Assessment, verifiedStoredWork = false) {
  const storedAssessment = work && 'contextPins' in work && (work.submissionId !== undefined || work.todayAdmission !== undefined)
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !verifiedStoredWork && !storedAssessment && !work?.workPlanPinId && !(work && source.status === 'superseded')) return source
  const [root, learningVoid, blueprint] = await Promise.all([ctx.db.get(source.studyPlanId), ctx.db.get(source.learningVoidId),
    source.blueprintRevisionId ? ctx.db.get(source.blueprintRevisionId) : null])
  const active = root?.activeRevisionId ? await ctx.db.get(root.activeRevisionId) : null
  const folder = learningVoid && await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!root || root.userId !== userId || !learningVoid || learningVoid.userId !== userId || learningVoid.status === 'archived'
    || !folder || folder.userId !== userId || !blueprint || blueprint.userId !== userId || blueprint.status !== 'accepted'
    || blueprint.learningVoidId !== learningVoid._id || learningVoid.activeBlueprintRevisionId !== blueprint._id
    || root.learningVoidId !== learningVoid._id || !active || active.status !== 'accepted' || !samePlanScope(source, active, userId)
    || active.blueprintRecordRevision !== blueprint.recordRevision
    || active._id !== source._id && (source.revision >= active.revision
      || !await hasLearnSupersededWorkAuthority(ctx, userId, source, work)
      || work && !currentReflowAuthority(root, active) && !await hasLearnReflowPlanAuthority(ctx, userId, source, undefined, undefined, true)))
    return null
  const latest = await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q =>
    q.eq('userId', userId).eq('studyPlanId', root._id)).order('desc').first()
  if (!latest || latest._id !== active._id && latest.status !== 'draft') return null
  return active
}

export async function requireLearnActiveWorkPlan(ctx: ReadCtx, userId: string, source: Plan, work?: Doc<'studySessions'> | Assessment) {
  const plan = await readLearnActiveWorkPlan(ctx, userId, source, work)
  if (!plan) throw new Error('Learn follow-up active plan unavailable')
  return plan
}

export function isStoredLearnApplication(session: Doc<'studySessions'>) {
  return session.assessmentPurpose === 'independent_application' && session.assessmentOpportunityId !== undefined
}

type Assessment = Doc<'learnAssessmentOpportunities'>
type CanvasPin = NonNullable<Extract<Assessment['contextPins'], { kind: 'session' }>['canvas']>

async function readPinnedCanvasRows(ctx: ReadCtx, canvas: CanvasPin) {
  const [thread, activity] = await Promise.all([
    readLearnAuthorityDocument(ctx, canvas.threadId), readLearnAuthorityDocument(ctx, canvas.activityId),
  ])
  return { thread, activity }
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
    blueprintRecordRevision: active?.blueprintRecordRevision ?? proof?.blueprintRecordRevision, revisions,
    hasWorkPlanPins: root.hasWorkPlanPins, legacyParentRevisionId: proof?.legacyParentRevisionId }
}

const transactionLineages = new WeakMap<ReadCtx['meta'], Map<Plan['_id'], Promise<LearnPlanLineage | null>>>()

export function readLearnPlanLineage(ctx: ReadCtx, root: PlanRoot, active: Plan) {
  const lineages = transactionLineages.get(ctx.meta) ?? new Map<Plan['_id'], Promise<LearnPlanLineage | null>>()
  if (!transactionLineages.has(ctx.meta)) transactionLineages.set(ctx.meta, lineages)
  let lineage = lineages.get(active._id)
  if (!lineage) {
    lineage = walkLearnPlanLineage(learnReadContext(ctx), root, active)
    lineages.set(active._id, lineage)
  }
  return lineage
}

async function walkLearnPlanLineage(ctx: ReadCtx, root: PlanRoot, active: Plan) {
  const lineage = resolveLearnPlanLineage(root, active)
  if (!lineage || root.reflowAuthority && !lineage.legacyParentRevisionId
    || active.changeReason !== 'future_incomplete_reflow' || root.activeRevisionId !== active._id) return lineage
  const ancestors: Array<{ id: Plan['_id'], revision: number, acceptedRecordRevision: number }> = []
  const oldest = lineage.revisions.values().next().value!
  let parentId = lineage.legacyParentRevisionId ?? active.parentRevisionId
  let expectedRevision = oldest.revision - 1
  while (parentId && ancestors.length + lineage.revisions.size <= MAX_REFLOWS) {
    if (!await hasTodayReadRoom(ctx, 1)) break
    const parent = await ctx.db.get(parentId)
    const accepted = parent && acceptedPlanRecordRevision(parent)
    if (!parent || !accepted || parent.revision !== expectedRevision || !samePlanScope(parent, active, root.userId)) {
      parentId = undefined
      break
    }
    ancestors.push({ id: parent._id, revision: parent.revision, acceptedRecordRevision: accepted })
    expectedRevision--
    parentId = parent.changeReason === 'future_incomplete_reflow' ? parent.parentRevisionId : undefined
  }
  return { ...lineage, legacyParentRevisionId: ancestors.length + lineage.revisions.size <= MAX_REFLOWS ? parentId : undefined,
    revisions: new Map([...ancestors.reverse().map(pin => [pin.id, pin] as const), ...lineage.revisions]) }
}

export async function checkpointLearnPlanLineage(ctx: MutationCtx, root: PlanRoot, lineage: LearnPlanLineage) {
  if (!lineage.blueprintRevisionId || lineage.blueprintRecordRevision === undefined) return
  const ancestors = [...lineage.revisions.values()].filter(pin => pin.id !== lineage.activeId)
  if (!ancestors.length) return
  await ctx.db.patch(root._id, { reflowAuthority: { headRevisionId: lineage.activeId, blueprintRevisionId: lineage.blueprintRevisionId,
    blueprintRecordRevision: lineage.blueprintRecordRevision, ancestors, legacyParentRevisionId: lineage.legacyParentRevisionId } })
}

type ApplicationPlanScope = Pick<LearnPlanLineage, 'studyPlanId' | 'learningVoidId' | 'blueprintRevisionId' | 'blueprintRecordRevision' | 'revisions'>

function currentPlanPins(lineage: ApplicationPlanScope, pins: { studyPlanId: Id<'studyPlans'>, studyPlanRevisionId: Id<'studyPlanRevisions'>,
  planRevision: number, planRecordRevision: number }) {
  const expected = lineage.revisions.get(pins.studyPlanRevisionId)
  return pins.studyPlanId === lineage.studyPlanId && expected?.revision === pins.planRevision
    && expected.acceptedRecordRevision === pins.planRecordRevision
}

export async function readLearnStartedSessionScope(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>,
  opportunity: Assessment, lineage: ApplicationPlanScope, source?: Plan) {
  const pins = opportunity.contextPins
  const assessment = opportunity.assessmentPins
  if (!(session.userId === userId && ['ready', 'in_progress', 'completed'].includes(session.status)
    && opportunity._id === session.assessmentOpportunityId && opportunity.userId === userId
    && opportunity.purpose.kind === session.assessmentPurpose && assessment.kind !== 'calibration'
    && opportunity.evidenceStatus === 'available' && opportunity.invalidatedAt === undefined
    && isLiveLearnPlanWork(opportunity) && opportunity.phase !== 'preparing'
    && pins.kind === 'session'
    && pins.studySessionId === session._id && pins.studyPlanRevisionId === session.studyPlanRevisionId
    && (opportunity.submissionId || pins.sessionRevision === session.revision)
    && opportunity.objectiveId === session.primaryObjectiveId && opportunity.blueprintRevisionId === lineage.blueprintRevisionId
    && opportunity.blueprintRecordRevision === lineage.blueprintRecordRevision && opportunity.learningVoidId === lineage.learningVoidId
    && (opportunity.workPlanPinId ? await readLearnAssessmentPlanPin(ctx, opportunity, source, true) : currentPlanPins(lineage, pins)))) return null
  const started = session.status !== 'ready' && pins.sessionContentId === session.startedSessionContentId
    && pins.contentRevision === session.startedSessionContentRevision
  const preparedCanvas = opportunity.purpose.kind === 'measurement_cold' && assessment.kind === 'measurement' && !!pins.canvas
    && session.status === 'ready' && opportunity.phase === 'ready' && !opportunity.submissionId && !opportunity.deliveryGrantId
  let grant: Doc<'learnAssessmentExposures'> | null = null
  if (!preparedCanvas && (!started || assessment.kind === 'measurement')) {
    grant = opportunity.deliveryGrantId ? await readLearnAuthorityDocument(ctx, opportunity.deliveryGrantId) : null
    const expected = assessment.kind === 'measurement' ? assessment.itemPins : assessment
    if (!grant || !opportunity.submissionId && opportunity.phase !== 'test_open' || grant.userId !== userId || grant.assessmentOpportunityId !== opportunity._id
      || grant.studySessionId !== session._id || grant.threadId !== pins.canvas?.threadId || grant.activityId !== pins.canvas?.activityId
      || grant.caseId !== expected.caseId || grant.projectionDigest !== expected.promptDigest
      || !['granted', 'acknowledged'].includes(grant.status)) return null
  }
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
  let activity: Doc<'learningThreadActivities'> | null = null
  if (pins.canvas) {
    const canvas = await readPinnedCanvasRows(ctx, pins.canvas)
    if (!canvas.activity || !matchesLearnCanvasActivity(opportunity, userId, pins, canvas.thread, canvas.activity)
      || preparedCanvas && canvas.activity.status !== 'eligible'
      || getDocumentSize(canvas.activity) > CANVAS_ASSESSMENT_ACTIVITY_BYTES) return null
    activity = canvas.activity
  }
  return { content, pins, activity, grant, preparedCanvas, learningVoid }
}

export async function readLearnStartedSessionBinding(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, lineage: ApplicationPlanScope,
  source?: Plan, legacy = legacyLearnSessionReads(ctx), plans?: Map<Plan['_id'], Plan | null>, knownOpportunity?: Assessment) {
  if (!session.assessmentOpportunityId || session.userId !== userId || !['ready', 'in_progress', 'completed'].includes(session.status)) return null
  const opportunity = knownOpportunity ?? await readLearnAuthorityDocument(ctx, session.assessmentOpportunityId)
  if (opportunity?.assessmentPins.kind !== 'session_application') return null
  const assessment = opportunity.assessmentPins
  return await privacyRead(ctx, userId, ['carried-application', opportunity._id, opportunity.revision, session.canvasColdCheckId], null, async ctx => {
    const scope = await readLearnStartedSessionScope(ctx, userId, session, opportunity, lineage, source)
    if (!scope) return null
    const { content, pins, activity } = scope
    if (session.canvasColdCheckId && !pins.canvas || pins.canvas && !session.canvasColdCheckId && opportunity.purpose.kind === 'independent_application'
      || activity && !(await replayAdaptiveActivityPlan(storedPlan(activity))).ok) return null
    let coldPlan: NonNullable<Doc<'learnPlanWorkPins'>['legacyCarry']>['coldPlan']
    if (session.canvasColdCheckId) {
      const cold = await readLearnAuthorityDocument(ctx, session.canvasColdCheckId)
      if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold' || !cold.assignmentId
        || cold.learningVoidId !== lineage.learningVoidId || cold.blueprintRevisionId !== lineage.blueprintRevisionId || cold.objectiveId !== session.primaryObjectiveId
        || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas || cold.contextPins.studySessionId === session._id
        || cold.contextPins.planRevision > pins.planRevision) return null
      if (cold.workPlanPinId) {
        const historical = await readLearnAuthorityDocument(ctx, cold.contextPins.studyPlanRevisionId)
        if (!historical || !await readLearnAssessmentPlanPin(ctx, cold, historical, true)) return null
      } else {
        if (!currentPlanPins(lineage, cold.contextPins)) return null
        coldPlan = lineage.revisions.get(cold.contextPins.studyPlanRevisionId)
      }
      const assignment = await readLearnAuthorityDocument(ctx, cold.assignmentId)
      const check = await getLearnSession(ctx, cold.contextPins.studySessionId, legacy)
      if (assignment?.userId !== userId || assignment.status !== 'admitted' || assignment.flow !== 'v2_canvas'
        || assignment.learningVoidId !== cold.learningVoidId || assignment.blueprintRevisionId !== cold.blueprintRevisionId || assignment.objectiveId !== cold.objectiveId
        || !check || check.userId !== userId || !isStoredDedicatedLearnCheck(check) || check.assessmentPurpose !== 'measurement_cold'
        || check.assessmentOpportunityId !== cold._id || check.studyPlanRevisionId !== cold.contextPins.studyPlanRevisionId
        || check.primaryObjectiveId !== cold.objectiveId || check.startedSessionContentId !== cold.contextPins.sessionContentId
        || check.startedSessionContentRevision !== cold.contextPins.contentRevision) return null
    }
    if (!content.assessmentRubricSnapshot) return null
    let rubric: unknown
    try { rubric = JSON.parse(content.assessmentRubricSnapshot) }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; return null }
    if (!rubric || await privacyDigest(rubric) !== assessment.rubricDigest) return null
    const blocks = await readLearnAuthorityRows(ctx, ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
      q.eq('userId', userId).eq('sessionContentId', content._id)), 16, 256 * 1024)
    if (!blocks) return null
    const prompts = blocks.filter(block => (block.kind === 'independent_application' || block.kind === 'transfer_challenge') && block.content)
    if (prompts.length !== 1 || await privacyDigest(prompts[0]!.content) !== assessment.promptDigest) return null
    const sources = await readLearnV2ContentEvidenceSources(ctx, userId, content, lineage.learningVoidId, assessment.supportManifestDigest)
    if (!sources) return null
    if (!source && plans && !plans.has(session.studyPlanRevisionId))
      plans.set(session.studyPlanRevisionId, await readLearnAuthorityDocument(ctx, session.studyPlanRevisionId))
    const plan = source ?? (plans ? plans.get(session.studyPlanRevisionId) : await readLearnAuthorityDocument(ctx, session.studyPlanRevisionId))
    if (!plan || plan._id !== pins.studyPlanRevisionId || plan.userId !== userId || plan.learningVoidId !== lineage.learningVoidId
      || plan.studyPlanId !== lineage.studyPlanId || plan.blueprintRevisionId !== lineage.blueprintRevisionId
      || plan.blueprintRecordRevision !== lineage.blueprintRecordRevision || plan.revision !== pins.planRevision
      || acceptedPlanRecordRevision(plan) !== pins.planRecordRevision) return null
    return { coldPlan, sourceSnapshotIds: [...sources] }
  })
}

export async function hasLearnCarriedSessionAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !isStoredLearnApplication(session) || !session.carriedPlanRevisionId || plan._id !== session.studyPlanRevisionId) return false
  const reflow = await readReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
  if (!reflow) return false
  if (session.carriedPlanRevisionId !== reflow.active._id && (!session.canvasColdCheckId && session.status !== 'completed'
    || (reflow.lineage.revisions.get(session.carriedPlanRevisionId)?.revision ?? 0) <= plan.revision)) return false
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  try {
    const binding = await readLearnStartedSessionBinding(ctx, userId, session, reflow.lineage, plan, legacy)
    if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
    return !!binding
  } catch (error) {
    if (!(error instanceof LearnAuthorityReadLimit)) throw error
    throwLearnReadBudgetExceeded()
  }
}

async function readLearnSessionReflowRevision(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  if (session.userId !== userId || session.studyPlanRevisionId !== plan._id) return undefined
  if (session.workPlanPinId || session.assessmentOpportunityId) {
    const assessment = await readLearnSessionAssessment(ctx, session)
    const pinned = assessment
      ? await readLearnAssessmentPlanPin(ctx, assessment, plan, assessment.submissionId !== undefined || session.status === 'completed')
      : session.workPlanPinId ? await readLearnSessionPlanPin(ctx, session, plan, undefined, session.status === 'completed') : null
    if (pinned?.studySessionId === session._id) {
      if (pinnedRecordRevision !== undefined && pinned.planRecordRevision !== pinnedRecordRevision) return undefined
      if (!isStoredLearnApplication(session)) return pinned.planRecordRevision
      const legacy = legacyLearnSessionReads(ctx)
      const incomplete = legacy.incomplete
      const coldPlan = pinned.legacyCarry?.coldPlan
      if (coldPlan && coldPlan.id !== plan._id) {
        const historical = await readLearnAuthorityDocument(ctx, coldPlan.id)
        if (!historical || !samePlanScope(historical, plan, userId) || historical.revision !== coldPlan.revision
          || acceptedPlanRecordRevision(historical) !== coldPlan.acceptedRecordRevision) return undefined
      }
      const binding = await readLearnStartedSessionBinding(ctx, userId, session, {
        studyPlanId: plan.studyPlanId, learningVoidId: plan.learningVoidId,
        blueprintRevisionId: plan.blueprintRevisionId, blueprintRecordRevision: plan.blueprintRecordRevision,
        revisions: new Map([...(coldPlan ? [[coldPlan.id, coldPlan] as const] : []),
          [plan._id, { id: plan._id, revision: plan.revision, acceptedRecordRevision: pinned.planRecordRevision }]]),
      }, plan, legacy, undefined, assessment ?? undefined)
      if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
      return binding ? pinned.planRecordRevision : undefined
    }
  }
  const verified = isDedicatedLearnCheck(session) && await hasLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
    || await hasLearnCarriedSessionAuthority(ctx, userId, session, plan, pinnedRecordRevision)
  return verified ? acceptedPlanRecordRevision(plan) : undefined
}

export async function hasLearnSessionReflowAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  return (await readLearnSessionReflowRevision(ctx, userId, session, plan, pinnedRecordRevision)) !== undefined
}

export async function readLearnSessionPlanAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, root?: PlanRoot) {
  if (session.userId !== userId || session.studyPlanRevisionId !== plan._id || plan.userId !== userId) return null
  let historicalRevision: number | undefined
  if (!root && plan.status !== 'accepted') {
    historicalRevision = await readLearnSessionReflowRevision(ctx, userId, session, plan)
    if (historicalRevision === undefined) return null
  }
  const planRoot = root ?? await ctx.db.get(plan.studyPlanId)
  if (!planRoot || planRoot.userId !== userId || planRoot._id !== plan.studyPlanId || planRoot.learningVoidId !== plan.learningVoidId) return null
  if (planRoot.activeRevisionId === plan._id && plan.status === 'accepted') return { recordRevision: plan.recordRevision }
  const revision = historicalRevision ?? await readLearnSessionReflowRevision(ctx, userId, session, plan)
  return revision === undefined ? null : { recordRevision: revision }
}

async function* compactSessions(rows: AsyncIterable<Doc<'learnSessionStates'>>) {
  for await (const row of rows) yield projectLearnSessionState(row)
}

async function* carriedSessionRows(ctx: ReadCtx, userId: string, activeId: Plan['_id'], legacy: ReturnType<typeof legacyLearnSessionReads>) {
  yield* compactSessions(ctx.db.query('learnSessionStates').withIndex('by_userId_and_carriedPlanRevisionId', q =>
    q.eq('userId', userId).eq('carriedPlanRevisionId', activeId)))
  yield* readLegacyLearnSessionRange(ctx, ctx.db.query('studySessions').withIndex('by_userId_and_hasCompactState_and_carriedPlanRevisionId', q =>
    q.eq('userId', userId).eq('hasCompactState', undefined).eq('carriedPlanRevisionId', activeId)), legacy)
}

async function* pinnedSessionRows(ctx: ReadCtx, userId: string, fixed: boolean, legacy: ReturnType<typeof legacyLearnSessionReads>, planId?: Plan['studyPlanId']) {
  for await (const pin of activeLearnPinnedSessions(ctx, userId, fixed, planId)) {
    const row = pin.studySessionId && await getLearnSession(ctx, pin.studySessionId, legacy)
    if (row && row.userId === userId && row.studyPlanRevisionId === pin.studyPlanRevisionId
      && (pin.assessmentOpportunityId ? row.assessmentOpportunityId === pin.assessmentOpportunityId : row.workPlanPinId === pin._id)) yield row
  }
}

export async function readLearnTodayCarriedSessions(ctx: ReadCtx, userId: string, limit: number, legacy = legacyLearnSessionReads(ctx)) {
  ctx = learnReadContext(ctx)
  const sessions: Doc<'studySessions'>[] = []
  const incomplete = legacy.incomplete
  const compact = compactSessions(ctx.db.query('learnSessionStates').withIndex('by_owner_pilot_status_fixed_carriedPlanRevisionId', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('status', 'in_progress').eq('fixed', false).gt('carriedPlanRevisionId', undefined)))
  const lineages = new Map<Id<'studyPlanRevisions'>, LearnPlanLineage | null>()
  const plans = new Map<Plan['_id'], Plan | null>()
  const lineageFor = async (destination: Id<'studyPlanRevisions'>) => {
    if (!lineages.has(destination)) {
      const root = await ctx.db.query('studyPlans').withIndex('by_userId_and_activeRevisionId', q =>
        q.eq('userId', userId).eq('activeRevisionId', destination)).unique()
      const compactLineage = root && resolveLearnPlanLineage(root)
      const active = root && (!compactLineage || compactLineage.legacyParentRevisionId) ? await readLearnAuthorityDocument(ctx, destination) : null
      lineages.set(destination, root && active ? await readLearnPlanLineage(ctx, root, active) : compactLineage)
    }
    return lineages.get(destination)
  }
  const unprojected = async function* () {
    let after: Id<'studyPlanRevisions'> | undefined
    for (;;) {
      const range = ctx.db.query('studySessions').withIndex('ownerPilotHasCompactStatusCarriedSchedulerVersion', q =>
        q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', 'in_progress').gt('carriedPlanRevisionId', after))
      let brokenDestination: typeof after
      for await (const session of readLegacyLearnSessionRange(ctx, range, legacy)) {
        const destination = session.carriedPlanRevisionId!
        const lineage = await lineageFor(destination)
        if (!lineage || !lineage.legacyParentRevisionId && lineage.revisions.size === 1) {
          brokenDestination = destination
          break
        }
        yield session
      }
      if (!brokenDestination) return
      after = brokenDestination
    }
  }
  try {
    const pinnedIds = new Set<Id<'studySessions'>>()
    for await (const session of pinnedSessionRows(ctx, userId, false, legacy)) {
      if (session.pilotScoped || !session.carriedPlanRevisionId || session.status !== 'in_progress' || !isStoredLearnApplication(session)) continue
      const plan = await readLearnAuthorityDocument(ctx, session.studyPlanRevisionId)
      if (plan && await hasLearnSessionReflowAuthority(ctx, userId, session, plan)) {
        pinnedIds.add(session._id)
        sessions.push(session)
        if (sessions.length > limit) return sessions
      }
    }
    const ranges = await hasCompactOrdinarySessions(ctx, userId) ? [compact, unprojected()] : [unprojected()]
    for (const range of ranges) for await (const session of range) {
      if (pinnedIds.has(session._id)) continue
      const destination = session.carriedPlanRevisionId
      if (!destination || destination === session.studyPlanRevisionId || !isStoredLearnApplication(session) || !session.startedSessionContentId) continue
      const lineage = await lineageFor(destination)
      if (lineage?.legacyParentRevisionId && !lineage.revisions.has(session.studyPlanRevisionId)) return null
      if (lineage && lineage.revisions.has(session.studyPlanRevisionId)
        && await readLearnStartedSessionBinding(ctx, userId, session, lineage, undefined, legacy, plans)) sessions.push(session)
      if (sessions.length > limit) return sessions
    }
  } catch (error) {
    if (!(error instanceof LearnAuthorityReadLimit)) throw error
    return null
  }
  return legacy.incomplete === incomplete ? sessions : null
}

export async function readLearnCarriedSessions(ctx: ReadCtx, userId: string, lineage: LearnPlanLineage, limit: number,
  legacy = legacyLearnSessionReads(ctx)) {
  ctx = learnReadContext(ctx)
  const incomplete = legacy.incomplete
  const sessions: Doc<'studySessions'>[] = []
  const seen = new Set<Id<'studySessions'>>()
  const plans = new Map<Plan['_id'], Plan | null>()
  let skipped = false
  let readLimited = false
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses
    || !lineage.hasWorkPlanPins && !lineage.legacyParentRevisionId && lineage.revisions.size === 1)
    return { sessions, skipped, readLimited }
  try {
    const ranges = [carriedSessionRows(ctx, userId, lineage.activeId, legacy)]
    if (lineage.hasWorkPlanPins) ranges.unshift(pinnedSessionRows(ctx, userId, false, legacy, lineage.studyPlanId))
    for (const range of ranges) for await (const row of range) {
      if (seen.has(row._id) || row.studyPlanRevisionId === lineage.activeId) continue
      seen.add(row._id)
      let verified = false
      if (isStoredLearnApplication(row)) {
        verified = !!await readLearnStartedSessionBinding(ctx, userId, row, lineage, undefined, legacy, plans)
      } else if (ACTIVE_LEARN_SESSION_STATUSES.includes(row.status)) {
        if (!plans.has(row.studyPlanRevisionId)) plans.set(row.studyPlanRevisionId, await readLearnAuthorityDocument(ctx, row.studyPlanRevisionId))
        const source = plans.get(row.studyPlanRevisionId)
        if (source?.studyPlanId === lineage.studyPlanId && source.blueprintRevisionId === lineage.blueprintRevisionId
          && source.blueprintRecordRevision === lineage.blueprintRecordRevision && await readLearnSessionPlanPin(ctx, row, source)) {
          const content = row.startedSessionContentId ? await readLearnAuthorityDocument(ctx, row.startedSessionContentId)
            : await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q =>
              q.eq('userId', userId).eq('studySessionId', row._id)).order('desc').first()
          verified = !!content && content.studySessionId === row._id && content.studyPlanRevisionId === source._id
            && content.blueprintRevisionId === source.blueprintRevisionId && content.objectiveId === row.primaryObjectiveId
            && (!row.startedSessionContentId || content.revision === row.startedSessionContentRevision)
            && await isLearnV2ContentEvidenceReady(ctx, userId, content, lineage.learningVoidId, undefined, true)
        }
      }
      if (!verified) {
        skipped = true
        continue
      }
      if (sessions.length === limit) return { sessions, skipped, readLimited: true }
      sessions.push(row)
    }
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    skipped = true
    readLimited = true
  }
  sessions.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
  return { sessions, skipped, readLimited: readLimited || legacy.incomplete !== incomplete }
}

export async function readLearnExpiringCarries(ctx: ReadCtx, userId: string, lineage: LearnPlanLineage, now: number,
  legacy: ReturnType<typeof legacyLearnSessionReads>, pinnedSessions: ReadonlySet<Id<'studySessions'>>) {
  ctx = learnReadContext(ctx)
  const incomplete = legacy.incomplete
  const sessions: Doc<'studySessions'>[] = []
  const plans = new Map<Plan['_id'], Plan | null>()
  for await (const row of carriedSessionRows(ctx, userId, lineage.activeId, legacy)) {
    if (pinnedSessions.has(row._id)) continue
    if (isStoredLearnApplication(row) && row.status === 'in_progress' && row.studyPlanRevisionId !== lineage.activeId
      && row.scheduledEndAt !== undefined && row.scheduledEndAt < now
      && await readLearnStartedSessionBinding(ctx, userId, row, lineage, undefined, legacy, plans)) sessions.push(row)
  }
  return { sessions, complete: legacy.incomplete === incomplete }
}

async function fixedPlanLineage(ctx: ReadCtx, userId: string, active: Plan | LearnPlanLineage) {
  if ('revisions' in active) return active
  const root = await ctx.db.get(active.studyPlanId)
  return root?.userId === userId ? await readLearnPlanLineage(ctx, root, active) : null
}

async function* fixedPlanSessions(ctx: ReadCtx, userId: string, activeId: Plan['_id'], lineage: LearnPlanLineage | null, legacy: ReturnType<typeof legacyLearnSessionReads>, reserve = 0) {
  const plans = lineage ? [...lineage.revisions.keys()].reverse() : [activeId]
  if (lineage?.hasWorkPlanPins) for await (const row of pinnedSessionRows(ctx, userId, true, legacy, lineage.studyPlanId)) {
    if (!lineage.revisions.has(row.studyPlanRevisionId)) yield row
  }
  for (const id of plans) yield* compactSessions(ctx.db.query('learnSessionStates').withIndex('by_userId_and_studyPlanRevisionId_and_fixed', q =>
    q.eq('userId', userId).eq('studyPlanRevisionId', id).eq('fixed', true)))
  if (!await hasLegacyFixedSessionInventory(ctx, userId, legacy, reserve)) return
  for (const id of plans) yield* readLegacyLearnSessionRange(ctx, ctx.db.query('studySessions').withIndex('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', q =>
    q.eq('userId', userId).eq('hasCompactState', undefined).eq('studyPlanRevisionId', id).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)), legacy, reserve)
}

export type LearnDedicatedCheckCapacity = 'available' | 'at_capacity' | 'plan_unavailable'

export async function readLearnDedicatedCheckCapacity(ctx: ReadCtx, userId: string, source: Plan, activePlan?: Plan): Promise<LearnDedicatedCheckCapacity> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return 'available'
  ctx = learnReadContext(ctx)
  const active = activePlan ?? await readLearnActiveWorkPlan(ctx, userId, source)
  if (!active) return 'plan_unavailable'
  const legacy = legacyLearnSessionReads(ctx)
  const incomplete = legacy.incomplete
  const lineage = await fixedPlanLineage(ctx, userId, active)
  if (lineage?.legacyParentRevisionId) throwLearnReadBudgetExceeded()
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  for await (const _ of fixedPlanSessions(ctx, userId, active._id, lineage, legacy)) {
    if (--remaining === 0) return 'at_capacity'
  }
  if (legacy.incomplete !== incomplete) throwLearnReadBudgetExceeded()
  return 'available'
}

export async function readLearnFixedPlanChecks(ctx: ReadCtx, userId: string, active: Plan | LearnPlanLineage,
  legacy = legacyLearnSessionReads(ctx), reserve = 0, hasStoredAdmissions = false) {
  ctx = learnReadContext(ctx)
  const checks: Doc<'studySessions'>[] = []
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && !hasStoredAdmissions) return { checks, complete: true }
  const incomplete = legacy.incomplete
  let remaining = MAX_LEARN_DEDICATED_CHECKS
  let complete: boolean
  try {
    const lineage = await fixedPlanLineage(ctx, userId, active)
    for await (const row of fixedPlanSessions(ctx, userId, 'activeId' in active ? active.activeId : active._id, lineage, legacy, reserve)) {
      if (isStoredDedicatedLearnCheck(row)) checks.push(row)
      if (--remaining === 0) break
    }
    complete = legacy.incomplete === incomplete && !lineage?.legacyParentRevisionId
  } catch (error) {
    if (!isLearnReadIncomplete(error)) throw error
    complete = false
  }
  checks.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
  return { checks, complete }
}

export async function readLearnFixedStatusSessions(ctx: ReadCtx, userId: string, status: Doc<'studySessions'>['status'], limit: number,
  legacy: ReturnType<typeof legacyLearnSessionReads>) {
  ctx = learnReadContext(ctx)
  const incomplete = legacy.incomplete
  const rows = (await ctx.db.query('learnSessionStates').withIndex('by_owner_pilot_status_fixed_carriedPlanRevisionId', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('status', status).eq('fixed', true)).take(limit)).map(projectLearnSessionState)
  const previous = ctx.db.query('studySessions').withIndex('by_owner_pilot_hasCompactState_status_schedulerVersion', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('status', status).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION))
  if (rows.length < limit && await hasLegacyFixedSessionInventory(ctx, userId, legacy)) for await (const row of readLegacyLearnSessionRange(ctx, previous, legacy)) {
    rows.push(row)
    if (rows.length === limit) break
  }
  return legacy.incomplete === incomplete ? rows : null
}
