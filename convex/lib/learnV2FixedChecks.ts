import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT, LEARN_LEGACY_TODAY_ADMISSION_MISSING, LEARN_SYSTEM_CHECK_CAPACITY } from '../../shared/learn-v2-delayed-check'
import type { TransactionMetrics } from 'convex/server'
import { LEARN_DELAYED_CONTENT_BYTES, LEARN_HOT_ROW_BYTES as rowBytes, LEARN_PLAN_METADATA_BYTES } from './learnV2StorageBounds'

export const LEARN_DELAYED_DELIVERY_VERSION = 'learn-v2.delayed-delivery.v1'
const MAX_REFLOWS = 32
const MAX_TODAY_DELAYED_CHECKS = 8
const TODAY_RANGES_PER_UNIT = 256
const TODAY_BYTES_PER_UNIT = 1024 * 1024
const TODAY_DOCS_PER_UNIT = 1024
export const MAX_LEARN_VOIDS = 32
export const MAX_LEARN_PLAN_SESSIONS = 600
export const MAX_LEARN_DEDICATED_CHECKS = 128
type ReadCtx = QueryCtx | MutationCtx
type Plan = Doc<'studyPlanRevisions'>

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

export function hasLegacyLearnReflowSnapshot(plan: Plan) {
  return plan.changeReason === 'future_incomplete_reflow' && (plan.inputSnapshot !== undefined || plan.resultSnapshot !== undefined)
}

export async function readLearnReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || plan.userId !== userId || plan.status !== 'superseded'
    || plan.acceptedAt === undefined || pinnedRecordRevision !== undefined && plan.recordRevision !== pinnedRecordRevision + 1) return false
  if (hasLegacyLearnReflowSnapshot(plan)) return LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT
  const root = await ctx.db.get(plan.studyPlanId)
  if (!root || root.userId !== userId || root.learningVoidId !== plan.learningVoidId || !root.activeRevisionId) return false
  let current = await ctx.db.get(root.activeRevisionId)
  if (current?.status !== 'accepted') return false
  const seen = new Set<string>()
  for (let count = 0; count < MAX_REFLOWS; count++) {
    if (!current || current.acceptedAt === undefined || seen.has(current._id) || !samePlanScope(plan, current, userId)
      || current.changeReason !== 'future_incomplete_reflow' || !current.parentRevisionId) return false
    if (hasLegacyLearnReflowSnapshot(current)) return LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT
    if (current.parentRevisionId === plan._id) return current.revision === plan.revision + 1
    seen.add(current._id)
    const parent: Plan | null = await ctx.db.get(current.parentRevisionId)
    if (parent?.status !== 'superseded' || current.revision !== parent.revision + 1) return false
    current = parent
  }
  return false
}

export async function hasLearnReflowPlanAuthority(ctx: ReadCtx, userId: string, plan: Plan, pinnedRecordRevision?: number) {
  return await readLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision) === true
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
  if (!isLearnCanvasColdContinuation(session) || session.userId !== userId || session.studyPlanRevisionId !== plan._id || !['in_progress', 'completed'].includes(session.status)
    || !session.startedSessionContentId || session.startedSessionContentRevision === undefined) return false
  const content = await ctx.db.get(session.startedSessionContentId)
  const objective = await ctx.db.get(session.primaryObjectiveId)
  if (!content || content.userId !== userId || content.status !== 'published' || content.studySessionId !== session._id
    || content.studyPlanRevisionId !== plan._id || content.blueprintRevisionId !== plan.blueprintRevisionId
    || content.objectiveId !== session.primaryObjectiveId || content.revision !== session.startedSessionContentRevision
    || content.assessmentPurpose !== undefined && content.assessmentPurpose !== session.assessmentPurpose
    || content.assessmentOpportunityId !== undefined && content.assessmentOpportunityId !== session.assessmentOpportunityId
    || !objective || objective.userId !== userId || objective.blueprintRevisionId !== plan.blueprintRevisionId) return false
  const opportunity = await ctx.db.get(session.assessmentOpportunityId!)
  const pins = opportunity?.contextPins
  if (!(opportunity?.userId === userId && opportunity.purpose.kind === 'independent_application' && opportunity.assessmentPins.kind === 'session_application'
    && pins?.kind === 'session' && pins.canvas
    && pins.studySessionId === session._id && pins.studyPlanRevisionId === plan._id && pins.sessionContentId === content._id
    && pins.contentRevision === content.revision && pins.contentInputDigest === content.inputDigest && pins.generatorVersion === content.generatorVersion
    && opportunity.objectiveId === session.primaryObjectiveId && opportunity.blueprintRevisionId === plan.blueprintRevisionId)) return false
  const cold = await ctx.db.get(session.canvasColdCheckId!)
  if (!cold || cold.userId !== userId || cold.purpose.kind !== 'measurement_cold' || !cold.assignmentId
    || cold.learningVoidId !== plan.learningVoidId || cold.blueprintRevisionId !== plan.blueprintRevisionId || cold.objectiveId !== session.primaryObjectiveId
    || cold.contextPins.kind !== 'session' || !cold.contextPins.canvas || cold.contextPins.studySessionId === session._id) return false
  const assignment = await ctx.db.get(cold.assignmentId)
  const check = await ctx.db.get(cold.contextPins.studySessionId)
  const source = await ctx.db.get(cold.contextPins.studyPlanRevisionId)
  return assignment?.userId === userId && assignment.status === 'admitted' && assignment.flow === 'v2_canvas'
    && assignment.learningVoidId === cold.learningVoidId && assignment.blueprintRevisionId === cold.blueprintRevisionId && assignment.objectiveId === cold.objectiveId
    && !!check && check.userId === userId && isDedicatedLearnCheck(check) && check.assessmentPurpose === 'measurement_cold'
    && check.assessmentOpportunityId === cold._id && check.studyPlanRevisionId === cold.contextPins.studyPlanRevisionId
    && check.primaryObjectiveId === cold.objectiveId && check.startedSessionContentId === cold.contextPins.sessionContentId
    && check.startedSessionContentRevision === cold.contextPins.contentRevision && !!source && samePlanScope(plan, source, userId)
    && source.revision <= plan.revision && (source._id === plan._id || await hasLearnReflowPlanAuthority(ctx, userId, source, cold.contextPins.planRecordRevision))
}

export async function hasLearnCarriedSessionAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  if (!isLearnCanvasColdContinuation(session) || !session.carriedPlanRevisionId || !await hasLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)) return false
  const destination = await ctx.db.get(session.carriedPlanRevisionId)
  const root = await ctx.db.get(plan.studyPlanId)
  return !!destination && samePlanScope(plan, destination, userId) && destination.revision > plan.revision
    && (destination._id === root?.activeRevisionId && destination.status === 'accepted' || await hasLearnReflowPlanAuthority(ctx, userId, destination))
    && await hasLearnStartedSessionBinding(ctx, userId, session, plan)
}

export async function hasLearnSessionReflowAuthority(ctx: ReadCtx, userId: string, session: Doc<'studySessions'>, plan: Plan, pinnedRecordRevision?: number) {
  return isDedicatedLearnCheck(session) && await hasLearnReflowPlanAuthority(ctx, userId, plan, pinnedRecordRevision)
    || await hasLearnCarriedSessionAuthority(ctx, userId, session, plan, pinnedRecordRevision)
}

export async function readLearnCarriedSessions(ctx: ReadCtx, userId: string, active: Plan, limit: number) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
  const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_carriedPlanRevisionId_and_canvasColdCheckId', q =>
    q.eq('userId', userId).eq('carriedPlanRevisionId', active._id).gt('canvasColdCheckId', undefined)).take(MAX_LEARN_PLAN_SESSIONS + 1)
  if (rows.length > MAX_LEARN_PLAN_SESSIONS) throw new Error('Carried sessions exceed the bounded Study Plan contract')
  const continuations: Doc<'studySessions'>[] = []
  for (const row of rows) {
    if (!isLearnCanvasColdContinuation(row)) continue
    const plan = await ctx.db.get(row.studyPlanRevisionId)
    if (!plan || !await hasLearnCarriedSessionAuthority(ctx, userId, row, plan)) continue
    continuations.push(row)
    if (continuations.length > limit) throw new Error('Carried sessions exceed the bounded Study Plan contract')
  }
  return continuations.sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
}

async function fixedPlanLineage(ctx: ReadCtx, userId: string, active: Plan) {
  const plans = [active]
  let current = active
  const seen = new Set<string>([active._id])
  while (current.changeReason === 'future_incomplete_reflow' && current.parentRevisionId) {
    if (hasLegacyLearnReflowSnapshot(current)) throw new Error(LEARN_LEGACY_INLINE_REFLOW_SNAPSHOT)
    const parent: Plan | null = await ctx.db.get(current.parentRevisionId)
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
  for (const plan of await fixedPlanLineage(ctx, userId, active)) {
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', plan._id).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remaining)
    remaining -= rows.length
    if (!remaining) return false
  }
  return true
}

export async function readLearnFixedPlanChecks(ctx: ReadCtx, userId: string, active: Plan) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return []
  const rows = await readFixedPlanRows(ctx, userId, active, MAX_LEARN_DEDICATED_CHECKS)
  return rows.filter(isDedicatedLearnCheck).sort((a, b) => a.scheduledStartAt - b.scheduledStartAt || String(a._id).localeCompare(String(b._id)))
}

async function readFixedPlanRows(ctx: ReadCtx, userId: string, active: Plan, limit: number) {
  const checks: Doc<'studySessions'>[] = []
  for (const plan of await fixedPlanLineage(ctx, userId, active)) {
    const remaining = limit - checks.length
    if (!remaining) break
    const rows = await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_schedulerVersion', q =>
      q.eq('userId', userId).eq('studyPlanRevisionId', plan._id).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).take(remaining)
    checks.push(...rows)
  }
  return checks
}

export function isLearnTodayDelayedCheck(row: Doc<'learnAssessmentOpportunities'>) {
  return row.purpose.kind === 'measurement_delayed' && row.contextPins.kind === 'session'
    && row.contextPins.generatorVersion === LEARN_DELAYED_DELIVERY_VERSION && !row.contextPins.canvas
}

export function hasLearnTodayAdmission(row: Doc<'learnAssessmentOpportunities'>) {
  return row.todayAdmission?.state === 'admitted'
}

export function learnTodayAdmissionBlock(row: Doc<'learnAssessmentOpportunities'>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !isLearnTodayDelayedCheck(row) || hasLearnTodayAdmission(row)) return null
  if (row.reasonCode === LEARN_SYSTEM_CHECK_CAPACITY) return LEARN_SYSTEM_CHECK_CAPACITY
  return row.operationalEligibility === 'eligible' || row.eligibleAt !== undefined || row.deliveryGrantId !== undefined
    || row.submissionId !== undefined || row.phase === 'test_open'
    ? LEARN_LEGACY_TODAY_ADMISSION_MISSING : null
}

export async function learnTodayCheckInvalidated(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (row.invalidatedAt !== undefined || row.evidenceStatus !== 'available') return true
  if (!row.assignmentId || row.assessmentPins.kind !== 'measurement') return false
  const [assignment, family] = await Promise.all([ctx.db.get(row.assignmentId), ctx.db.get(row.assessmentPins.itemPins.familyId)])
  return Boolean(assignment?.userId === row.userId && (assignment.invalidatedAt !== undefined || assignment.evidenceStatus !== 'available')
    || family?.userId === row.userId && (family.invalidatedAt !== undefined || family.evidenceStatus !== 'available'
      || family.status === 'retired' || family.status === 'quarantined'))
}

export async function readLearnTodayDelayedChecks(ctx: ReadCtx, userId: string, now: number) {
  const rows: Doc<'learnAssessmentOpportunities'>[] = []
  for (const phase of ['test_open', 'ready'] as const) {
    rows.push(...await ctx.db.query('learnAssessmentOpportunities').withIndex('by_user_admitted_phase_eligibility_validity_submission_close_ref', q =>
      q.eq('userId', userId).eq('todayAdmission.state', 'admitted').eq('phase', phase).eq('operationalEligibility', 'eligible')
        .eq('invalidatedAt', undefined).eq('submissionId', undefined).gt('closeAt', now)).take(MAX_TODAY_DELAYED_CHECKS + 1 - rows.length))
    if (rows.length > MAX_TODAY_DELAYED_CHECKS) break
  }
  return rows
}

export function hasLearnTodayDelayedCheckRoom(slots: Doc<'learnAssessmentOpportunities'>[], readUnits: number) {
  return Number.isSafeInteger(readUnits) && readUnits >= 1
    && slots.reduce((sum, check) => sum + check.todayAdmission!.readUnits, readUnits) <= MAX_TODAY_DELAYED_CHECKS
}

export function learnTodayFamilyReadUnits(before: TransactionMetrics, after: TransactionMetrics, sourceCount: number) {
  // The published family is immutable. Current source envelopes and case history can grow independently.
  const selectedSourceBytes = rowBytes.learnSourceExcerpts + rowBytes.documents + rowBytes.folders
  const exposureBytes = 65 * rowBytes.learnAssessmentExposures
  const scopeBytes = rowBytes.studyPlanRevisions + MAX_REFLOWS * LEARN_PLAN_METADATA_BYTES + LEARN_DELAYED_CONTENT_BYTES
    + rowBytes.studySessions + rowBytes.folders + 65 * rowBytes.learnMeasurementSupports + 32 * 1024
  return Math.max(1,
    Math.ceil((after.databaseQueries.used - before.databaseQueries.used + 160 + 2 * sourceCount) / TODAY_RANGES_PER_UNIT),
    Math.ceil((after.bytesRead.used - before.bytesRead.used + scopeBytes + exposureBytes + sourceCount * selectedSourceBytes) / TODAY_BYTES_PER_UNIT),
    Math.ceil((after.documentsRead.used - before.documentsRead.used + 384 + 2 * sourceCount) / TODAY_DOCS_PER_UNIT))
}

export async function learnTodayCheckReadUnits(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (row.todayAdmission) return row.todayAdmission.readUnits
  if (row.assessmentPins.kind !== 'measurement' || row.contextPins.kind !== 'session') return MAX_TODAY_DELAYED_CHECKS
  const family = await ctx.db.get(row.assessmentPins.itemPins.familyId)
  return family?.userId === row.userId && family.todayReadUnits !== undefined ? family.todayReadUnits : MAX_TODAY_DELAYED_CHECKS
}
