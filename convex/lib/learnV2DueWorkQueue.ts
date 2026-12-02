import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../shared/learn-v2-measurement-storage-manifest'
import { getFrozenLearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import { isRetiringPilot, ownerPilotMarker, pilotMarkerReadContext, withPilotMembership } from './learnV2PilotBoundary'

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

export function learnOpeningWorkFaultedInWindow(work: Doc<'learnMeasurementDueWork'>, closeAt: number) {
  return [work.windowFaultAt, learnUnprocessedOpeningDispatchAt(work),
    work.lastProcessedAt !== undefined && work.lastProcessedAt > closeAt ? openingDispatchAt(work) : undefined]
    .some(at => at !== undefined && at <= closeAt)
}

type WorkInput = Pick<Doc<'learnMeasurementDueWork'>, 'userId' | 'key' | 'kind' | 'dueAt'>
  & Partial<Pick<Doc<'learnMeasurementDueWork'>, 'assignmentId' | 'assessmentOpportunityId' | 'learningVoidId'>>

export async function isRetiringLearnDueWork(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  if (work.kind === 'owner') return false
  ctx = pilotMarkerReadContext(ctx)
  if (!(await ownerPilotMarker(ctx, work.userId))?.retirement) return false
  let learningVoidId = work.learningVoidId
  if (!learningVoidId && work.assignmentId) {
    const assignment = await ctx.db.get(work.assignmentId)
    if (assignment?.userId === work.userId) learningVoidId = assignment.learningVoidId
  }
  if (!learningVoidId && work.assessmentOpportunityId) {
    const opportunity = await ctx.db.get(work.assessmentOpportunityId)
    if (opportunity?.userId === work.userId) learningVoidId = opportunity.learningVoidId
  }
  return !!learningVoidId && await isRetiringPilot(ctx, { learningVoidId }, work.userId)
}

export async function enqueueLearnDueWork(ctx: MutationCtx, input: WorkInput) {
  if (!learnDueWorkEnabled()) return
  const previous = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', input.userId).eq('key', input.key)).unique()
  if (previous) return
  const now = Date.now()
  if (input.learningVoidId) ctx = await withPilotMembership(ctx, input.userId, input.learningVoidId)
  await ctx.db.insert('learnMeasurementDueWork', { ...input, storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
    createdAt: now, updatedAt: now, state: input.dueAt <= now ? 'pending' : 'scheduled', nextAttemptAt: input.dueAt, attempts: 0, generation: 0 })
}

export async function enqueueLearnOpportunityEdges(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (!learnDueWorkEnabled() || !row.assignmentId) return
  for (const kind of ['open', 'close'] as const) await enqueueLearnDueWork(ctx, {
    userId: row.userId, learningVoidId: row.learningVoidId, assignmentId: row.assignmentId,
    assessmentOpportunityId: row._id, key: `${row._id}:${kind}`, kind, dueAt: kind === 'open' ? row.openAt : row.closeAt,
  })
}

export async function retireLearnOpportunityDueWork(ctx: MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (!learnDueWorkEnabled() || !row.submissionId && !['invalid', 'cancelled', 'abandoned', 'scored_pass', 'scored_fail'].includes(row.phase)) return false
  let faulted = false
  for (const kind of ['open', 'close'] as const) {
    const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
      q.eq('userId', row.userId).eq('key', `${row._id}:${kind}`)).unique()
    if (work) {
      if (kind === 'open') faulted = learnOpeningWorkFaultedInWindow(work, row.closeAt)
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

export async function learnOpportunityFaultedInWindow(ctx: QueryCtx | MutationCtx, row: Doc<'learnAssessmentOpportunities'>) {
  if (!learnDueWorkEnabled()) return false
  const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', row.userId).eq('key', `${row._id}:open`)).unique()
  return work !== null && learnOpeningWorkFaultedInWindow(work, row.closeAt)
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
