import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { getFrozenLearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import { hasStoredPilotScope, isRetiringPilot, isRetiringPilotTarget, withStoredPilotMembership } from './learnV2PilotBoundary'

export const LEARN_DUE_WORK_MAX_ATTEMPTS = 8
export const LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS = 3
export const LEARN_DUE_WORK_LEASE_MS = 5 * 60_000
export const LEARN_DUE_WORK_HOUR_MS = 3_600_000
export const learnDueWorkBackoff = (attempts: number) => Math.min(60_000 * 2 ** Math.max(0, attempts - 1), LEARN_DUE_WORK_HOUR_MS)
export const learnDueWorkRecoveryBackoff = (recoveryAttempts: number) => Math.min(LEARN_DUE_WORK_HOUR_MS * 2 ** Math.max(0, recoveryAttempts - 1), 24 * LEARN_DUE_WORK_HOUR_MS)

export function learnDueWorkEnabled() {
  return LEARN_MEASUREMENT_CAPABILITIES.responses && LEARN_MEASUREMENT_CAPABILITIES.enrollment
    && LEARN_MEASUREMENT_CAPABILITIES.delivery && process.env.LEARN_V2_ENABLED === 'true' && getFrozenLearnMeasurementProtocol() !== null
}

function openingDispatchAt(work: Doc<'learnMeasurementDueWork'>) {
  if (work.kind !== 'open') return undefined
  return work.lastDispatchedAt ?? (work.generation > 0 || work.scheduledFunctionId || work.previousScheduledFunctionId || work.inFlight ? work.dueAt : undefined)
}

export function learnUnprocessedOpeningDispatchAt(work: Doc<'learnMeasurementDueWork'>) {
  const dispatchedAt = openingDispatchAt(work)
  const processed = work.lastProcessedGeneration === (work.lastDispatchedGeneration ?? work.generation) && work.lastProcessedAt !== undefined
  const at = Math.min(work.undeliveredDispatchAt ?? Infinity, processed ? Infinity : dispatchedAt ?? Infinity)
  return at === Infinity ? undefined : at
}

export function learnOpeningWorkFaultedInWindow(work: Doc<'learnMeasurementDueWork'>, closeAt: number, includeDeadline = true) {
  return [work.windowFaultAt, learnUnprocessedOpeningDispatchAt(work),
    work.lastProcessedAt !== undefined && work.lastProcessedAt >= closeAt ? openingDispatchAt(work) : undefined]
    .some(at => at !== undefined && (at < closeAt || includeDeadline && at === closeAt))
}

type WorkInput = Pick<Doc<'learnMeasurementDueWork'>, 'userId' | 'key' | 'kind' | 'dueAt'>
  & Partial<Pick<Doc<'learnMeasurementDueWork'>, 'assignmentId' | 'assessmentOpportunityId' | 'learningVoidId' | 'pilotScoped' | 'todayAuthorityId' | 'todayDeliveryInterrupted'>>

export async function isRetiringLearnDueWork(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  if (work.kind === 'owner' || work.pilotScoped !== true) return false
  return work.learningVoidId
    ? await isRetiringPilot(ctx, { learningVoidId: work.learningVoidId }, work.userId)
    : await isRetiringPilotTarget(ctx, work.userId, { table: 'learnMeasurementDueWork', id: work._id })
}

export async function enqueueLearnDueWork(ctx: MutationCtx, input: WorkInput, onQueued?: () => Promise<void>) {
  const closesDuringRollback = input.kind === 'today_authority' || input.kind === 'today_close'
  if (!closesDuringRollback && !learnDueWorkEnabled()) return
  const duringRollback = closesDuringRollback || input.kind === 'today_retry' ? true as const : undefined
  const previous = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', input.userId).eq('key', input.key)).unique()
  if (previous) {
    if (input.kind === 'owner' && previous.pilotScoped && !input.pilotScoped) await ctx.db.patch(previous._id, { pilotScoped: undefined })
    if (input.kind === 'today_close') {
      if (!['close', 'today_close'].includes(previous.kind) || previous.assessmentOpportunityId !== input.assessmentOpportunityId
        || previous.assignmentId !== input.assignmentId || previous.dueAt !== input.dueAt) throw new Error('Learn Today close work conflicts')
      if (previous.kind === 'close' || !previous.duringRollback) await ctx.db.patch(previous._id, { kind: 'today_close', duringRollback })
    }
    if (input.kind === 'today_retry' && previous.kind === 'today_retry' && !previous.duringRollback)
      await ctx.db.patch(previous._id, { duringRollback })
    return
  }
  await onQueued?.()
  const now = Date.now()
  ctx = await withStoredPilotMembership(ctx, input)
  await ctx.db.insert('learnMeasurementDueWork', { ...input, duringRollback, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now, updatedAt: now, state: input.dueAt <= now ? 'pending' : 'scheduled', nextAttemptAt: input.dueAt, attempts: 0, generation: 0 })
}

export async function retainTodayCloseWork(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>, assignmentId: Doc<'learnMeasurementAssignments'>['_id']) {
  await enqueueLearnDueWork(ctx, { userId: row.userId, learningVoidId: row.learningVoidId, assignmentId,
    pilotScoped: hasStoredPilotScope(row) ? true : undefined,
    assessmentOpportunityId: row._id, key: `${row._id}:close`, kind: 'today_close', dueAt: row.closeAt })
}

export async function enqueueLearnOpportunityEdges(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (!row.assignmentId) return
  const today = row.todayAdmission !== undefined && row.todayAdmission !== 'closed'
  if (learnDueWorkEnabled()) {
    for (const kind of (today ? ['open'] as const : ['open', 'close'] as const)) await enqueueLearnDueWork(ctx, {
      userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: row.assignmentId,
      pilotScoped: hasStoredPilotScope(row) ? true : undefined,
      assessmentOpportunityId: row._id, key: `${row._id}:${kind}`, kind, dueAt: kind === 'open' ? row.openAt : row.closeAt,
    })
  }
  if (today) await retainTodayCloseWork(ctx, row, row.assignmentId)
}

export async function retireLearnOpportunityDueWork(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (row.todayAdmission !== 'closed' && !learnDueWorkEnabled()
    || !row.submissionId && !['invalid', 'cancelled', 'abandoned', 'scored_pass', 'scored_fail'].includes(row.phase)) return false
  let faulted = false
  for (const kind of ['open', 'close'] as const) {
    const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', row.userId).eq('key', `${row._id}:${kind}`)).unique()
    if (work) {
      if (kind === 'open') faulted = learnOpeningWorkFaultedInWindow(work, row.closeAt, row.todayAdmission === undefined)
      await ctx.db.delete(work._id)
    }
  }
  return faulted
}

export async function retireLearnAssignmentFault(ctx: MutationCtx, assignment: Doc<'learnMeasurementAssignments'>) {
  if (!learnDueWorkEnabled()) return
  const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', assignment.userId).eq('key', `assignment:${assignment._id}`)).unique()
  if (work && ['parked', 'terminal'].includes(work.state)) await ctx.db.delete(work._id)
}

export async function retireLearnOwnerFault(ctx: MutationCtx, userId: string) {
  if (!learnDueWorkEnabled()) return
  const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', 'owner')).unique()
  if (work && ['parked', 'terminal'].includes(work.state)) await ctx.db.delete(work._id)
}

export async function learnOpportunityFaultedInWindow(ctx: QueryCtx | MutationCtx, row: Doc<'learnAssessmentOpportunities'>, includeDeadline = row.todayAdmission === undefined) {
  if (!row.todayAdmission && !learnDueWorkEnabled()) return false
  const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', row.userId).eq('key', `${row._id}:open`)).unique()
  return work?.kind === 'open' && work.assessmentOpportunityId === row._id && work.assignmentId === row.assignmentId
    && learnOpeningWorkFaultedInWindow(work, row.closeAt, includeDeadline)
}

export async function hasUnresolvedLearnDueWork(ctx: QueryCtx | MutationCtx, userId: string, cutoff: number) {
  if (!learnDueWorkEnabled() && !LEARN_MEASUREMENT_CAPABILITIES.reports) return false
  for (const state of ['pending', 'parked', 'terminal'] as const) {
    if (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q =>
      q.eq('userId', userId).eq('state', state)).first()) return true
  }
  return await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_state_and_dueAt', q =>
    q.eq('userId', userId).eq('state', 'scheduled').lte('dueAt', cutoff)).first() !== null
}
