import { deleteLearnPlanPin, releaseLearnPlanPin } from './learnV2PlanPins'
import { getDocumentSize } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { hasTodayReadRoom, requireLearnAuthorityReadRoom, throwLearnReadBudgetExceeded } from './learnV2AuthorityReads'
import { hasStoredPilotScope, isPilotWriteContext } from './learnV2PilotBoundary'

export const LEARN_DELAYED_DELIVERY_VERSION = 'learn-v2.delayed-delivery.v1'
export const MAX_LEGACY_FIXED_SESSION_READS = 4
export const MAX_LEARN_SESSION_STATE_BYTES = 2048

type ReadCtx = QueryCtx | MutationCtx
type Session = Doc<'studySessions'>
type SessionFields = Omit<Session, '_id' | '_creationTime' | 'hasCompactState'>
type AssessmentBinding = Pick<Doc<'learnAssessmentOpportunities'>, '_id' | 'userId' | 'contextPins' | 'objectiveId' | 'revision'>
type Range = AsyncIterable<Session>
type LegacyReads = { remaining: number, incomplete: number, sessions: Map<Session['_id'], Session>, fixedInventory?: boolean, compactOrdinaryInventory?: boolean }

function bounded(value: string | undefined, limit = 128) {
  return value !== undefined && value.length <= limit ? value : undefined
}

function stateFields(row: SessionFields, sessionId: Session['_id'], sessionCreatedAt: number) {
  const state = {
    sessionId, sessionCreatedAt, fixed: row.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION,
    userId: row.userId, pilotScoped: row.pilotScoped, studyPlanRevisionId: row.studyPlanRevisionId, carriedPlanRevisionId: row.carriedPlanRevisionId,
    primaryObjectiveId: row.primaryObjectiveId, canvasColdCheckId: row.canvasColdCheckId,
    status: row.status, revision: row.revision, scheduledStartAt: row.scheduledStartAt, scheduledEndAt: row.scheduledEndAt,
    assessmentOpportunityId: row.assessmentOpportunityId, assessmentPurpose: row.assessmentPurpose, workPlanPinId: row.workPlanPinId,
    startedSessionContentId: row.startedSessionContentId, startedSessionContentRevision: row.startedSessionContentRevision,
    substantiveHintUsedAt: row.substantiveHintUsedAt, answerRevealedAt: row.answerRevealedAt,
    assistanceRevision: row.assistanceRevision, missedAt: row.missedAt, placementKind: row.placementKind, offsetMinutes: row.offsetMinutes,
    placementId: bounded(row.placementId, 256), timezone: bounded(row.timezone), schedulingPriority: bounded(row.schedulingPriority),
    schedulerVersion: bounded(row.schedulerVersion), auditReasonCode: bounded(row.auditReasonCode),
    effectiveDurationMinutes: row.effectiveDurationMinutes, originalEstimatedMinutes: row.originalEstimatedMinutes,
    workloadTreatment: row.workloadTreatment, workloadProofAttemptId: row.workloadProofAttemptId,
    workloadExpiresAt: row.workloadExpiresAt, readinessSnapshotId: row.readinessSnapshotId,
    teachingPurpose: row.teachingPurpose, followUpReason: row.followUpReason,
    basisAttemptId: row.basisAttemptId, activeBriefSnapshotId: row.activeBriefSnapshotId,
    formativeStageState: row.formativeStageState,
    teachingExecutionRef: row.teachingExecutionRef,
  }
  const definedFields = Object.fromEntries(Object.entries(state).flatMap(([key, value]) => value === undefined ? [] : [[key, value] as const]))
  if (getDocumentSize(definedFields) + 128 > MAX_LEARN_SESSION_STATE_BYTES) throw new Error('Learn session state is outside the bounded contract')
  return state
}

export function projectLearnSessionState(row: Doc<'learnSessionStates'>): Session {
  const { _id, _creationTime, sessionId, sessionCreatedAt, fixed, ...fields } = row
  return { ...fields, _id: sessionId, _creationTime: sessionCreatedAt, hasCompactState: true }
}

const FULL_SESSION_BYTES = 1024 * 1024
const transactionLegacyReads = new WeakMap<ReadCtx['meta'], LegacyReads>()
const transactionStates = new WeakMap<ReadCtx['meta'], Map<Session['_id'], Promise<Doc<'learnSessionStates'> | null>>>()
const transactionOrdinarySessions = new WeakMap<ReadCtx['meta'], Set<Session['_id']>>()

export function legacyLearnSessionReads(ctx: ReadCtx): LegacyReads {
  const existing = transactionLegacyReads.get(ctx.meta)
  if (existing) return existing
  const legacy = { remaining: MAX_LEGACY_FIXED_SESSION_READS, incomplete: 0, sessions: new Map<Session['_id'], Session>() }
  transactionLegacyReads.set(ctx.meta, legacy)
  return legacy
}

async function compactSession(ctx: ReadCtx, id: Id<'studySessions'>) {
  let states = transactionStates.get(ctx.meta)
  if (!states) {
    states = new Map()
    transactionStates.set(ctx.meta, states)
  }
  let state = states.get(id)
  if (!state) {
    state = ctx.db.query('learnSessionStates').withIndex('by_sessionId', q => q.eq('sessionId', id)).unique()
    states.set(id, state)
  }
  return await state
}

function clearReadSessionState(ctx: MutationCtx, id: Session['_id']) {
  transactionStates.get(ctx.meta)?.delete(id)
  transactionOrdinarySessions.get(ctx.meta)?.delete(id)
}

function rememberOrdinarySession(ctx: ReadCtx, id: Session['_id']) {
  const ids = transactionOrdinarySessions.get(ctx.meta) ?? new Set()
  ids.add(id)
  transactionOrdinarySessions.set(ctx.meta, ids)
}

export async function readLearnSessionFromOriginal(ctx: ReadCtx, row: Session) {
  if (!row.hasCompactState) return row
  const state = await compactSession(ctx, row._id)
  return state ? projectLearnSessionState(state) : null
}

export async function readPreviouslyLoadedLearnSessionState(ctx: ReadCtx, id: Session['_id']) {
  return await transactionStates.get(ctx.meta)?.get(id) ?? null
}

export async function getLearnSession(ctx: ReadCtx, id: Id<'studySessions'>, legacy?: LegacyReads) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const raw = await ctx.db.get(id)
    if (raw && !raw.hasCompactState) rememberOrdinarySession(ctx, raw._id)
    return raw && await readLearnSessionFromOriginal(ctx, raw)
  }
  const state = await compactSession(ctx, id)
  if (state) return projectLearnSessionState(state)
  const cached = legacy?.sessions.get(id)
  if (cached) return cached
  if (legacy) {
    if (!await canReadLegacySession(ctx, legacy)) return null
    legacy.remaining--
  }
  const row = await ctx.db.get(id)
  if (row && !row.hasCompactState && (legacy || row.canvasColdCheckId || row.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION))
    (legacy ?? legacyLearnSessionReads(ctx)).sessions.set(id, row)
  return row?.hasCompactState ? null : row
}

async function reserveLegacySessionRead(ctx: ReadCtx) {
  return await hasTodayReadRoom(ctx, 1, FULL_SESSION_BYTES)
}

async function canReadLegacySession(ctx: ReadCtx, legacy: LegacyReads, reserve = 0) {
  if (legacy.remaining > reserve && await reserveLegacySessionRead(ctx)) return true
  legacy.incomplete++
  return false
}

export async function* readLegacyLearnSessionRange(ctx: ReadCtx, range: Range, legacy: LegacyReads, reserve = 0) {
  const rows = range[Symbol.asyncIterator]()
  try {
    while (await canReadLegacySession(ctx, legacy, reserve)) {
      const next = await rows.next()
      if (next.done) return
      legacy.remaining--
      legacy.sessions.set(next.value._id, next.value)
      yield next.value
    }
  } finally {
    await rows.return?.()
  }
}

export async function hasCompactOrdinarySessions(ctx: ReadCtx, userId: string) {
  const reads = legacyLearnSessionReads(ctx)
  reads.compactOrdinaryInventory ??= !!await ctx.db.query('learnSessionStates').withIndex('by_userId_and_fixed', q =>
    q.eq('userId', userId).eq('fixed', false)).first()
  return reads.compactOrdinaryInventory
}

export async function hasLegacyFixedSessionInventory(ctx: ReadCtx, userId: string, legacy: LegacyReads, reserve = 0) {
  if (legacy.fixedInventory !== undefined) return legacy.fixedInventory
  if (!await canReadLegacySession(ctx, legacy, reserve)) return false
  const row = await ctx.db.query('studySessions').withIndex('by_owner_pilot_hasCompactState_schedulerVersion', q =>
    q.eq('userId', userId).eq('pilotScoped', undefined).eq('hasCompactState', undefined).eq('schedulerVersion', LEARN_DELAYED_DELIVERY_VERSION)).first()
  if (row) {
    legacy.remaining--
    legacy.sessions.set(row._id, row)
  }
  legacy.fixedInventory = row !== null
  return legacy.fixedInventory
}

export async function promoteReadLearnLegacySessions(ctx: MutationCtx, userId: string, revisions: ReadonlyMap<Id<'studyPlanRevisions'>, unknown>) {
  for (const row of legacyLearnSessionReads(ctx).sessions.values()) {
    if (row.userId === userId && revisions.has(row.studyPlanRevisionId)
      && (row.carriedPlanRevisionId || row.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION) && await reserveLegacySessionRead(ctx))
      await promoteLearnSession(ctx, row)
  }
}

export async function promoteLearnSession(ctx: MutationCtx, row: Session) {
  if (hasStoredPilotScope(row) || isPilotWriteContext(ctx) || row.hasCompactState || await compactSession(ctx, row._id)) return
  await ctx.db.insert('learnSessionStates', stateFields(row, row._id, row._creationTime))
  await ctx.db.patch(row._id, { hasCompactState: true })
  clearReadSessionState(ctx, row._id)
}

export async function insertLearnSession(ctx: MutationCtx, fields: SessionFields) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || hasStoredPilotScope(fields) || isPilotWriteContext(ctx)
    || fields.schedulerVersion !== LEARN_DELAYED_DELIVERY_VERSION && !fields.canvasColdCheckId && !fields.carriedPlanRevisionId)
    return await ctx.db.insert('studySessions', fields)
  const sessionId = await ctx.db.insert('studySessions', { ...fields, hasCompactState: true })
  const row = (await ctx.db.get(sessionId))!
  await ctx.db.insert('learnSessionStates', stateFields({ ...fields, pilotScoped: row.pilotScoped }, sessionId, row._creationTime))
  clearReadSessionState(ctx, sessionId)
  return sessionId
}

export async function patchLearnSession(ctx: MutationCtx, target: Id<'studySessions'> | Pick<Session, '_id' | 'hasCompactState' | 'workPlanPinId' | 'userId'>,
  patch: Partial<Omit<SessionFields, 'teachingExecutionRef'>>) {
  if ('teachingExecutionRef' in patch) throw new Error('Cannot rebind teachingExecutionRef on study session')
  const id = typeof target === 'string' ? target : target._id
  const terminal = patch.status === 'completed' || patch.status === 'missed' || patch.status === 'cancelled'
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && typeof target !== 'string' && !target.hasCompactState) {
    await ctx.db.patch(id, patch)
    if (terminal) await releaseLearnPlanPin(ctx, target.workPlanPinId, target.userId, { studySessionId: id })
    return
  }
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses && typeof target === 'string' && transactionOrdinarySessions.get(ctx.meta)?.has(id)
    && !transactionLegacyReads.get(ctx.meta)?.sessions.has(id)) {
    await ctx.db.patch(id, patch)
    return
  }
  const state = await compactSession(ctx, id)
  if (state) {
    if (patch.status !== undefined && patch.status !== state.status || patch.workPlanPinId !== undefined) {
      await requireLearnAuthorityReadRoom(ctx)
      if ((await ctx.meta.getTransactionMetrics()).bytesWritten.remaining < FULL_SESSION_BYTES + MAX_LEARN_SESSION_STATE_BYTES)
        throwLearnReadBudgetExceeded()
      await ctx.db.patch(id, { status: patch.status ?? state.status,
        ...(patch.workPlanPinId ? { workPlanPinId: patch.workPlanPinId } : {}) })
    }
    await ctx.db.patch(state._id, stateFields({ ...state, ...patch }, id, state.sessionCreatedAt))
    if (terminal) await releaseLearnPlanPin(ctx, state.workPlanPinId, state.userId, { studySessionId: id })
    clearReadSessionState(ctx, id)
    return
  }
  const reads = transactionLegacyReads.get(ctx.meta)
  const previous = typeof target === 'string' ? reads?.sessions.get(id) : target
  const original = reads?.sessions.get(id)
  const updated = original ? { ...original, ...patch } : null
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && updated && !hasStoredPilotScope(updated) && !isPilotWriteContext(ctx)
    && (updated.canvasColdCheckId || updated.carriedPlanRevisionId || updated.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION)) {
    await ctx.db.insert('learnSessionStates', stateFields(updated, id, updated._creationTime))
    await ctx.db.patch(id, { hasCompactState: true, status: updated.status })
    clearReadSessionState(ctx, id)
    return
  }
  await ctx.db.patch(id, patch)
  if (terminal && previous) await releaseLearnPlanPin(ctx, previous.workPlanPinId, previous.userId, { studySessionId: id })
  if (updated) reads?.sessions.set(id, updated)
  if (LEARN_MEASUREMENT_CAPABILITIES.responses && (patch.canvasColdCheckId || patch.carriedPlanRevisionId || patch.schedulerVersion === LEARN_DELAYED_DELIVERY_VERSION)) {
    const row = await ctx.db.get(id)
    if (row) await promoteLearnSession(ctx, row)
  }
}

export async function advanceLearnSessionBinding(ctx: MutationCtx, session: Session, patch: Partial<Omit<SessionFields, 'revision' | 'teachingExecutionRef'>>,
  assessments: AssessmentBinding[], advanceAssessment = false) {
  const revision = session.revision + 1
  const contentId = patch.startedSessionContentId ?? session.startedSessionContentId
  const contentRevision = patch.startedSessionContentRevision ?? session.startedSessionContentRevision
  const bindings = assessments.map(assessment => {
    const pins = assessment.contextPins
    if (assessment.userId !== session.userId || assessment.objectiveId !== session.primaryObjectiveId || pins.kind !== 'session'
      || pins.studySessionId !== session._id || pins.studyPlanRevisionId !== session.studyPlanRevisionId || pins.sessionRevision !== session.revision
      || pins.sessionContentId !== contentId || pins.contentRevision !== contentRevision) throw new Error('Learn application revision conflict')
    return { id: assessment._id, contextPins: { ...pins, sessionRevision: revision }, revision: assessment.revision }
  })
  await patchLearnSession(ctx, session, { ...patch, revision })
  for (const binding of bindings) await ctx.db.patch(binding.id, { contextPins: binding.contextPins,
    ...(advanceAssessment ? { revision: binding.revision + 1 } : {}) })
  return revision
}

export async function deleteLearnSession(ctx: MutationCtx, target: Id<'studySessions'> | Session, owner?: string) {
  const id = typeof target === 'string' ? target : target._id
  const state = typeof target === 'string' || target.hasCompactState ? await compactSession(ctx, id) : null
  if (state && (owner === undefined || state.userId === owner)) await ctx.db.delete(state._id)
  const row = typeof target === 'string' ? state : target
  if (row && (owner === undefined || row.userId === owner))
    await deleteLearnPlanPin(ctx, row.workPlanPinId, row.userId, { studySessionId: id })
  await ctx.db.delete(id)
  clearReadSessionState(ctx, id)
  transactionLegacyReads.get(ctx.meta)?.sessions.delete(id)
}
