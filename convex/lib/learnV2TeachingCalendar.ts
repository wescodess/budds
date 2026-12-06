import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from './pilotSpaceFunctions'
import { hasLearnV2Access } from './learnV2Access'
import { isDedicatedLearnCheck } from './learnV2FixedChecks'
import { getLiveFolder } from './folderAncestry'
import { hasStoredPilotScope, outsidePilotSpace } from './learnV2PilotBoundary'
import { getLearnSession } from './learnV2SessionStates'
import {
  resolveExistingTeaching,
  resolveInternalTeachingContinuation,
  type LearnTeachingRegistrationMode,
} from './learnV2TeachingExecution'

const REQUIRED_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events.owned',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
] as const
const MAX_PROJECTIONS = 100
const PROVIDER_CREATE_LEASE_MS = 60_000
const PROVIDER_CREATE_SETTLE_GRACE_MS = 2 * 60_000
const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60_000

type VersionedCalendarRegistration = Extract<LearnTeachingRegistrationMode, { kind: 'versioned' }>

function v2CalendarEnabled() {
  return process.env.LEARN_V2_CALENDAR_ENABLED === 'true'
}

function hasRequiredConsent(connection: Doc<'calendarConnections'> | null) {
  return connection?.status === 'connected'
    && connection.learnV2ConsentVersion === 1
    && REQUIRED_SCOPES.every(scope => connection.grantedScopes?.includes(scope))
}

async function verifyTreatmentCalendarSession(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  studySessionId: Id<'studySessions'>,
  registration: VersionedCalendarRegistration,
) {
  const session = await getLearnSession(ctx, studySessionId)
  if (!session || session.userId !== userId) return null
  const plan = await ctx.db.get(session.studyPlanRevisionId)
  if (!plan || plan.userId !== userId || session.studyPlanRevisionId !== plan._id) return null
  const studyPlan = await ctx.db.get(plan.studyPlanId)
  const learningVoid = await ctx.db.get(plan.learningVoidId)
  const folder = learningVoid ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  const blueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
  if (!studyPlan || studyPlan.userId !== userId || studyPlan.learningVoidId !== plan.learningVoidId
    || !learningVoid || learningVoid.userId !== userId || !folder
    || (plan.blueprintRevisionId && (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id))) {
    return null
  }
  const decision = resolveExistingTeaching({
    operation: 'continue',
    rawRefs: [
      session.teachingExecutionRef,
      plan.teachingExecutionRef,
      studyPlan.teachingExecutionRef,
      learningVoid.teachingExecutionRef,
      ...(blueprint ? [blueprint.teachingExecutionRef] : []),
    ],
    registration,
    pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan)
      && !hasStoredPilotScope(studyPlan) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  if (decision.kind !== 'treatment') return null
  return { session, plan, studyPlan, learningVoid }
}

async function resolveTreatmentProjectionContinuation(
  ctx: MutationCtx,
  projection: Doc<'calendarProjections'>,
) {
  const session = await getLearnSession(ctx, projection.studySessionId)
  const plan = projection.studyPlanRevisionId ? await ctx.db.get(projection.studyPlanRevisionId) : null
  if (!session || session.userId !== projection.userId || !plan || plan.userId !== projection.userId
    || session.studyPlanRevisionId !== plan._id) return null
  const studyPlan = await ctx.db.get(plan.studyPlanId)
  const learningVoid = await ctx.db.get(plan.learningVoidId)
  const folder = learningVoid ? await getLiveFolder(ctx, projection.userId, learningVoid.folderId) : null
  const blueprint = plan.blueprintRevisionId ? await ctx.db.get(plan.blueprintRevisionId) : null
  if (!studyPlan || studyPlan.userId !== projection.userId || studyPlan.learningVoidId !== plan.learningVoidId
    || !learningVoid || learningVoid.userId !== projection.userId || !folder
    || (plan.blueprintRevisionId && (!blueprint || blueprint.userId !== projection.userId || blueprint.learningVoidId !== learningVoid._id))) {
    return null
  }
  const decision = resolveInternalTeachingContinuation({
    rawRefs: [
      session.teachingExecutionRef,
      plan.teachingExecutionRef,
      studyPlan.teachingExecutionRef,
      learningVoid.teachingExecutionRef,
      ...(blueprint ? [blueprint.teachingExecutionRef] : []),
    ],
    pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan)
      && !hasStoredPilotScope(studyPlan) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder)
      && (!blueprint || !hasStoredPilotScope(blueprint)),
  })
  if (decision.kind !== 'treatment') return null
  return { session, plan, studyPlan, learningVoid }
}

export async function getTreatmentProjectionInputInTx(
  ctx: QueryCtx,
  args: { userId: string, studySessionId: Id<'studySessions'> },
  registration: VersionedCalendarRegistration,
) {
  if (!v2CalendarEnabled() || !(await hasLearnV2Access(ctx, args.userId))) return { kind: 'teaching_unavailable' as const }
  const verified = await verifyTreatmentCalendarSession(ctx, args.userId, args.studySessionId, registration)
  if (!verified) return { kind: 'teaching_unavailable' as const }
  const connection = await ctx.db.query('calendarConnections').withIndex('by_userId', q => q.eq('userId', args.userId)).first()
  if (!connection || !hasRequiredConsent(connection)) throw new Error('Google Calendar re-consent is required')
  const { session, plan } = verified
  if (isDedicatedLearnCheck(session)) return { kind: 'unavailable' as const, reasonCode: 'fixed_assessment_window' as const, studySessionId: session._id }
  if (!['planned', 'ready'].includes(session.status) || session.scheduledStartAt <= Date.now()) throw new Error('Study session is not eligible for calendar projection')
  if (!['accepted', 'active'].includes(plan.status)) throw new Error('Accepted Study Plan revision not found')
  const existing = await ctx.db.query('calendarProjections').withIndex('by_userId_and_studySessionId', q => q.eq('userId', args.userId).eq('studySessionId', session._id)).unique()
  return {
    kind: 'ready' as const,
    connection,
    session: {
      _id: session._id,
      revision: session.revision,
      scheduledStartAt: session.scheduledStartAt,
      ...(session.scheduledEndAt !== undefined ? { scheduledEndAt: session.scheduledEndAt } : {}),
    },
    plan: {
      _id: plan._id,
      revision: plan.revision,
    },
    existing: existing
      ? {
          status: existing.status,
          _creationTime: existing._creationTime,
          ...(existing.updatedAt !== undefined ? { updatedAt: existing.updatedAt } : {}),
          ...(existing.providerCreateLeaseExpiresAt !== undefined ? { providerCreateLeaseExpiresAt: existing.providerCreateLeaseExpiresAt } : {}),
          ...(existing.providerCreateSettleAfter !== undefined ? { providerCreateSettleAfter: existing.providerCreateSettleAfter } : {}),
        }
      : null,
  }
}

export async function reserveTreatmentProjectionInTx(
  ctx: MutationCtx,
  args: { userId: string, studySessionId: Id<'studySessions'>, externalEventId: string },
  registration: VersionedCalendarRegistration,
) {
  if (!v2CalendarEnabled() || !(await hasLearnV2Access(ctx, args.userId))) return { kind: 'teaching_unavailable' as const }
  const verified = await verifyTreatmentCalendarSession(ctx, args.userId, args.studySessionId, registration)
  if (!verified) return { kind: 'teaching_unavailable' as const }
  const connection = await ctx.db.query('calendarConnections').withIndex('by_userId', q => q.eq('userId', args.userId)).first()
  if (!connection || !hasRequiredConsent(connection)) throw new Error('Google Calendar re-consent is required')
  const { session, plan } = verified
  if (isDedicatedLearnCheck(session)) return { kind: 'unavailable' as const, reasonCode: 'fixed_assessment_window' as const, studySessionId: session._id }
  if (!['planned', 'ready'].includes(session.status) || session.scheduledStartAt <= Date.now()) throw new Error('Study session is not eligible for calendar projection')
  if (!['accepted', 'active'].includes(plan.status)) throw new Error('Accepted Study Plan revision not found')
  if (!/^b[0-9a-v]{20,63}$/.test(args.externalEventId)) throw new Error('Google projection identity is invalid')
  const existing = await ctx.db.query('calendarProjections').withIndex('by_userId_and_studySessionId', q => q.eq('userId', args.userId).eq('studySessionId', session._id)).unique()
  if (existing?.status === 'projected') return { kind: 'already_projected' as const }
  if (existing?.status === 'reconciliation_needed') return { kind: 'conflict' as const }
  if ((existing?.status === 'reserving' && (existing.updatedAt ?? existing._creationTime) > Date.now() - 30_000)
    || (existing?.status === 'creating' && ((existing.providerCreateLeaseExpiresAt ?? 0) > Date.now() || (existing.providerCreateSettleAfter ?? 0) > Date.now()))) {
    return { kind: 'busy' as const }
  }
  const now = Date.now()
  const privateMetadata = JSON.stringify({
    projection: `budds.v1.${args.externalEventId}`,
    plan: plan.revision,
    sessionRevision: session.revision,
  })
  if (existing) {
    await ctx.db.patch(existing._id, {
      calendarConnectionId: connection._id,
      studyPlanRevisionId: plan._id,
      pinnedPlanRevision: plan.revision,
      pinnedSessionRevision: session.revision,
      provider: 'google',
      externalEventId: args.externalEventId,
      status: 'reserving',
      privateMetadata,
      createdAt: existing.createdAt ?? now,
      updatedAt: now,
      providerCreateLeaseToken: undefined,
      providerCreateLeaseExpiresAt: undefined,
      providerCreateSettleAfter: undefined,
    })
    return {
      kind: 'reserved' as const,
      projection: {
        _id: existing._id,
        externalEventId: args.externalEventId,
        privateMetadata,
      },
    }
  }
  const id = await ctx.db.insert('calendarProjections', {
    userId: args.userId,
    calendarConnectionId: connection._id,
    studySessionId: session._id,
    studyPlanRevisionId: plan._id,
    pinnedPlanRevision: plan.revision,
    pinnedSessionRevision: session.revision,
    provider: 'google',
    externalEventId: args.externalEventId,
    status: 'reserving',
    privateMetadata,
    createdAt: now,
    updatedAt: now,
  })
  return {
    kind: 'reserved' as const,
    projection: {
      _id: id,
      externalEventId: args.externalEventId,
      privateMetadata,
    },
  }
}

export async function transitionTreatmentProjectionInTx(
  ctx: MutationCtx,
  args: {
    projectionId: Id<'calendarProjections'>
    userId: string
    action: 'claim' | 'commit' | 'fail' | 'ambiguous' | 'conflict'
    leaseToken?: string
    providerEtag?: string
    providerVersion?: string
  },
): Promise<boolean> {
  const row = await ctx.db.get(args.projectionId)
  if (!row || row.userId !== args.userId) return false
  if (!await resolveTreatmentProjectionContinuation(ctx, row)) return false
  const now = Date.now()
  if (args.action === 'claim') {
    if (row.status !== 'reserving' || !args.leaseToken) return false
    const connection = row.calendarConnectionId ? await ctx.db.get(row.calendarConnectionId) : null
    if (!connection || connection.userId !== args.userId || !hasRequiredConsent(connection)) return false
    await ctx.db.patch(row._id, {
      status: 'creating',
      providerCreateLeaseToken: args.leaseToken,
      providerCreateLeaseExpiresAt: now + PROVIDER_CREATE_LEASE_MS,
      updatedAt: now,
    })
    return true
  }
  if (args.action === 'conflict') {
    await ctx.db.patch(row._id, {
      status: 'reconciliation_needed',
      providerCreateLeaseToken: undefined,
      providerCreateLeaseExpiresAt: undefined,
      updatedAt: now,
    })
    return true
  }
  if (row.status !== 'creating' || !args.leaseToken || row.providerCreateLeaseToken !== args.leaseToken) return false
  if (args.action === 'commit') {
    const providerUpdatedAt = args.providerVersion ? Date.parse(args.providerVersion) : NaN
    await ctx.db.patch(row._id, {
      status: 'projected',
      projectedAt: now,
      updatedAt: now,
      lastProviderUpdatedAt: Number.isFinite(providerUpdatedAt) ? providerUpdatedAt : now,
      providerCreateLeaseToken: undefined,
      providerCreateLeaseExpiresAt: undefined,
      providerCreateSettleAfter: undefined,
      ...(args.providerEtag ? { providerEtag: args.providerEtag } : {}),
      ...(args.providerVersion ? { providerVersion: args.providerVersion } : {}),
    })
    return true
  }
  if (args.action === 'fail') {
    await ctx.db.patch(row._id, {
      status: 'failed',
      providerCreateLeaseToken: undefined,
      providerCreateLeaseExpiresAt: undefined,
      updatedAt: now,
    })
    return true
  }
  await ctx.db.patch(row._id, {
    providerCreateLeaseToken: undefined,
    providerCreateLeaseExpiresAt: undefined,
    providerCreateSettleAfter: now + PROVIDER_CREATE_SETTLE_GRACE_MS,
    updatedAt: now,
  })
  return true
}

export async function listTreatmentCalendarProjectionsInTx(
  ctx: QueryCtx,
  userId: string,
  registration: VersionedCalendarRegistration,
) {
  if (!v2CalendarEnabled()) return []
  const rows = await ctx.db.query('calendarProjections').withIndex('by_userId', q => q.eq('userId', userId)).take(MAX_PROJECTIONS)
  const visible = await outsidePilotSpace(ctx, 'calendarProjections', rows)
  const out = []
  for (const row of visible) {
    const verified = await verifyTreatmentCalendarSession(ctx, userId, row.studySessionId, registration)
    if (!verified) continue
    out.push({
      _id: row._id,
      studySessionId: row.studySessionId,
      status: row.status,
      ...(row.pinnedPlanRevision !== undefined ? { pinnedPlanRevision: row.pinnedPlanRevision } : {}),
      ...(row.pinnedSessionRevision !== undefined ? { pinnedSessionRevision: row.pinnedSessionRevision } : {}),
      ...(row.projectedAt !== undefined ? { projectedAt: row.projectedAt } : {}),
      ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
    })
  }
  return out
}

async function verifyTreatmentProposal(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  row: Doc<'calendarReconciliationProposals'>,
  registration: VersionedCalendarRegistration,
) {
  const projection = await ctx.db.get(row.projectionId)
  if (!projection || projection.userId !== userId) return null
  const session = await getLearnSession(ctx, projection.studySessionId)
  const plan = projection.studyPlanRevisionId ? await ctx.db.get(projection.studyPlanRevisionId) : null
  if (!session || session.userId !== userId || !plan || plan.userId !== userId) return null
  const studyPlan = await ctx.db.get(plan.studyPlanId)
  const learningVoid = await ctx.db.get(plan.learningVoidId)
  const folder = learningVoid ? await getLiveFolder(ctx, userId, learningVoid.folderId) : null
  if (!studyPlan || studyPlan.userId !== userId || !learningVoid || learningVoid.userId !== userId || !folder) return null
  const decision = resolveExistingTeaching({
    operation: 'continue',
    rawRefs: [session.teachingExecutionRef, plan.teachingExecutionRef, studyPlan.teachingExecutionRef, learningVoid.teachingExecutionRef],
    registration,
    pilotAllows: !hasStoredPilotScope(session) && !hasStoredPilotScope(plan)
      && !hasStoredPilotScope(studyPlan) && !hasStoredPilotScope(learningVoid) && !hasStoredPilotScope(folder),
  })
  if (decision.kind !== 'treatment') return null
  return { projection, session, plan }
}

export async function listTreatmentCalendarProposalsInTx(
  ctx: QueryCtx,
  userId: string,
  registration: VersionedCalendarRegistration,
) {
  if (!v2CalendarEnabled()) return []
  const rows = await ctx.db.query('calendarReconciliationProposals')
    .withIndex('by_userId_and_status_and_expiresAt', q => q.eq('userId', userId).eq('status', 'open').gt('expiresAt', Date.now()))
    .take(50)
  const visible = await outsidePilotSpace(ctx, 'calendarReconciliationProposals', rows)
  const out = []
  for (const row of visible) {
    if (!await verifyTreatmentProposal(ctx, userId, row, registration)) continue
    out.push({
      _id: row._id,
      kind: row.kind,
      ...(row.proposedStartAt !== undefined ? { proposedStartAt: row.proposedStartAt } : {}),
      ...(row.proposedEndAt !== undefined ? { proposedEndAt: row.proposedEndAt } : {}),
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    })
  }
  return out
}

export async function rejectTreatmentCalendarProposalInTx(
  ctx: MutationCtx,
  proposalId: Id<'calendarReconciliationProposals'>,
  userId: string,
  registration: VersionedCalendarRegistration,
) {
  const row = await ctx.db.get(proposalId)
  if (!row || row.userId !== userId || row.status !== 'open') return null
  const verified = await verifyTreatmentProposal(ctx, userId, row, registration)
  if (!verified) return null
  if (row.expiresAt <= Date.now()) throw new Error('Calendar proposal is expired; review the current Budds plan')
  const { session, plan } = verified
  if (session.revision !== row.expectedSessionRevision || (plan.recordRevision ?? 1) !== row.expectedPlanRecordRevision) {
    throw new Error('Calendar proposal is stale; review the current Budds plan')
  }
  await ctx.db.patch(row._id, { status: 'rejected', resolvedAt: Date.now(), updatedAt: Date.now() })
  return { resolved: 'rejected' as const }
}

export async function recordTreatmentExternalChangeInTx(
  ctx: MutationCtx,
  args: {
    calendarConnectionId: Id<'calendarConnections'>
    externalEventId: string
    kind: 'moved' | 'deleted' | 'conflict'
    providerUpdatedAt?: number
    proposedStartAt?: number
    proposedEndAt?: number
  },
): Promise<Id<'calendarReconciliationProposals'> | null> {
  const connection = await ctx.db.get(args.calendarConnectionId)
  if (!connection) return null
  const projection = await ctx.db.query('calendarProjections')
    .withIndex('by_userId_and_provider_and_externalEventId', q => q.eq('userId', connection.userId).eq('provider', 'google').eq('externalEventId', args.externalEventId))
    .unique()
  if (!projection || projection.calendarConnectionId !== connection._id || !['projected', 'reconciliation_needed'].includes(projection.status)) return null
  const providerUpdatedAt = args.providerUpdatedAt ?? Date.now()
  if ((projection.lastProviderUpdatedAt ?? 0) >= providerUpdatedAt) return null
  const resolved = await resolveTreatmentProjectionContinuation(ctx, projection)
  if (!resolved) return null
  const { session, plan } = resolved
  if (isDedicatedLearnCheck(session)) return null
  if (args.kind === 'moved' && (args.proposedStartAt === undefined || args.proposedEndAt === undefined || args.proposedEndAt <= args.proposedStartAt)) return null
  const authoritativeEnd = session.scheduledEndAt ?? session.scheduledStartAt + 30 * 60_000
  if (args.kind === 'moved' && args.proposedStartAt === session.scheduledStartAt && args.proposedEndAt === authoritativeEnd) {
    await ctx.db.patch(projection._id, { lastProviderUpdatedAt: providerUpdatedAt, updatedAt: Date.now() })
    return null
  }
  const existing = await ctx.db.query('calendarReconciliationProposals')
    .withIndex('by_projectionId_and_status', q => q.eq('projectionId', projection._id).eq('status', 'open'))
    .first()
  if (existing && existing.expiresAt <= Date.now()) {
    await ctx.db.patch(existing._id, { status: 'expired', resolvedAt: Date.now(), updatedAt: Date.now() })
  }
  if (existing && existing.expiresAt > Date.now()) {
    await ctx.db.patch(existing._id, {
      kind: args.kind,
      providerUpdatedAt,
      proposedStartAt: args.kind === 'moved' ? args.proposedStartAt : undefined,
      proposedEndAt: args.kind === 'moved' ? args.proposedEndAt : undefined,
      updatedAt: Date.now(),
    })
    await ctx.db.patch(projection._id, { status: 'reconciliation_needed', lastProviderUpdatedAt: providerUpdatedAt, updatedAt: Date.now() })
    return existing._id
  }
  const now = Date.now()
  await ctx.db.patch(projection._id, { status: 'reconciliation_needed', updatedAt: now, lastProviderUpdatedAt: providerUpdatedAt })
  return await ctx.db.insert('calendarReconciliationProposals', {
    userId: connection.userId,
    calendarConnectionId: connection._id,
    projectionId: projection._id,
    kind: args.kind,
    status: 'open',
    expectedPlanRecordRevision: plan.recordRevision ?? 1,
    expectedSessionRevision: projection.pinnedSessionRevision ?? 1,
    providerUpdatedAt,
    ...(args.kind === 'moved' ? { proposedStartAt: args.proposedStartAt, proposedEndAt: args.proposedEndAt } : {}),
    expiresAt: now + PROPOSAL_TTL_MS,
    createdAt: now,
    updatedAt: now,
  })
}

export async function expireTreatmentProposalInTx(
  ctx: MutationCtx,
  userId: string,
  proposalId: Id<'calendarReconciliationProposals'>,
): Promise<boolean> {
  const row = await ctx.db.get(proposalId)
  if (!row || row.userId !== userId || row.status !== 'open' || row.expiresAt >= Date.now()) return false
  const projection = await ctx.db.get(row.projectionId)
  if (!projection || projection.userId !== row.userId) return false
  if (!await resolveTreatmentProjectionContinuation(ctx, projection)) return false
  await ctx.db.patch(row._id, { status: 'expired', resolvedAt: Date.now(), updatedAt: Date.now() })
  return true
}
