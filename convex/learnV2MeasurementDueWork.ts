import { ConvexError, v } from 'convex/values'
import { makeFunctionReference } from 'convex/server'
import { pilotInternalMutation as internalMutation, pilotInternalQuery as internalQuery, type MutationCtx } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import type { Doc, Id } from './_generated/dataModel'
import { closeUnplayableLearnCheck, finalizeExpiredPinnedCheck, finalizeExpiredTodayAdmission, materializeLearnMeasurementAssignment, materializeLearnMeasurementDueBatch, extendLearnDueWorkCoverage, processLearnMeasurementDueOpportunity, retryTodayAdmissionForOwner } from './lib/learnV2MeasurementDueWork'
import { enqueueLearnDueWork, isRetiringLearnDueWork, learnDueWorkEnabled, learnUnprocessedOpeningDispatchAt, learnDueWorkBackoff, learnDueWorkRecoveryBackoff, LEARN_DUE_WORK_HOUR_MS, LEARN_DUE_WORK_LEASE_MS, LEARN_DUE_WORK_MAX_ATTEMPTS, LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS } from './lib/learnV2DueWorkQueue'
import { retireLearnMeasurementDueWork } from './lib/learnV2Measurement'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { SEPARATION_VERIFICATION_INCOMPLETE } from './lib/learnV2SeparationPolicy'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { PILOT_STIMULUS_VERIFICATION_GRACE_MS } from './lib/learnV2PilotStimulusExposure'
import { applyTodayAuthorityChangeWork, applyTodayDeliveryInterruption, readTodayAdmissionLedger, usesTodayAdmissionClose } from './lib/learnV2TodayAdmission'
import { budgetLearnMutation, isLearnReadIncomplete, learnReadContext, throwLearnReadBudgetExceeded } from './lib/learnV2AuthorityReads'
import { finalizePinnedPlanWork } from './lib/learnV2PlanWorkExpiry'
import { readLearnPlanPinReleaseTarget, retireLearnPlanPinWork } from './lib/learnV2PlanPins'
import { resolveStoredMeasurementWork } from './lib/learnV2StoredWork'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'

export { LEARN_DUE_WORK_LEASE_MS } from './lib/learnV2DueWorkQueue'
export const LEARN_DUE_WORK_PAGE_SIZE = 16
export const LEARN_DUE_WORK_IDLE_PASSES = 8
const MAX_INCOMPLETE_TODAY_CLOSES = 4
const TODAY_CLOSE_RETRY_HORIZON_MS = 24 * LEARN_DUE_WORK_HOUR_MS
const ROLLBACK_WORK_KINDS = new Set<Doc<'learnMeasurementDueWork'>['kind']>(['today_authority', 'today_close', 'today_retry', 'close', 'plan_pin_release'])
type Chain = { leaseId: string, target: number, idlePasses?: number, queueCursor?: string, authorityOnly?: boolean, pinReclaimCursor?: string, pinReclaimStart?: boolean }
type WorkArgs = { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number, recovering?: boolean, todayWork?: boolean }
type SweepResult = { status: 'disabled' | 'busy' | 'stale' | 'scheduled' | 'complete', visited: number, scheduledLearners: number, continued: boolean }
const workArgs = { userId: v.string(), workId: v.id('learnMeasurementDueWork'), generation: v.number(), recovering: v.optional(v.boolean()), todayWork: v.optional(v.boolean()) }
const step = makeFunctionReference<'mutation', Chain, SweepResult>('learnV2MeasurementDueWork:continueDelayedCheckSweep')
const ownerWork = makeFunctionReference<'mutation', WorkArgs, null>('learnV2MeasurementDueWork:processDelayedCheckWork')
const applyWork = makeFunctionReference<'mutation', WorkArgs, null>('learnV2MeasurementDueWork:applyDelayedCheckWork')
const legacyClosePage = makeFunctionReference<'mutation', { through: number, cursor: string }>('learnV2MeasurementDueWork:continueLegacyDelayedCloseSweep')
const legacyClose = makeFunctionReference<'mutation', { opportunityId: Id<'learnAssessmentOpportunities'> }>('learnV2MeasurementDueWork:closeLegacyDelayedCheck')
const continuation = makeFunctionReference<'mutation', { userId: string, cursor?: string, through: number, expectedSequence?: number, coverageComplete?: boolean, fromCron?: boolean }>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility')
const sweepResult = v.object({ status: v.union(v.literal('disabled'), v.literal('busy'), v.literal('stale'), v.literal('scheduled'), v.literal('complete')),
  visited: v.number(), scheduledLearners: v.number(), continued: v.boolean() })
const idle = (status: SweepResult['status']): SweepResult => ({ status, visited: 0, scheduledLearners: 0, continued: false })
const readCursor = (ctx: MutationCtx) => ctx.db.query('learnMeasurementDueWorkCursors').withIndex('by_key', q => q.eq('key', 'delayed_checks')).unique()
function dueRange(ctx: MutationCtx, target: number, rollbackOnly: boolean) {
  const work = ctx.db.query('learnMeasurementDueWork')
  return rollbackOnly ? work.withIndex('by_duringRollback_and_nextAttemptAt', q => q.eq('duringRollback', true).lte('nextAttemptAt', target))
    : work.withIndex('by_nextAttemptAt', q => q.lte('nextAttemptAt', target))
}

async function dispatchLegacyClosePage(ctx: MutationCtx, through: number, cursor: string | null) {
  const page = await ctx.db.query('learnAssessmentOpportunities')
    .withIndex('byTodayAdmissionWorkPlanPinIdPhaseContextKindPurposeKindCloseAt', q => q
      .eq('todayAdmission', undefined).eq('workPlanPinId', undefined).eq('phase', 'test_open').eq('contextPins.kind', 'session')
      .eq('purpose.kind', 'measurement_delayed').lte('closeAt', through))
    .paginate({ cursor, numItems: LEARN_DUE_WORK_PAGE_SIZE, maximumBytesRead: 1024 * 1024 })
  for (const row of page.page) {
    if (!isLegacyTeachingAllowed([row.teachingExecutionRef])) continue
    await ctx.scheduler.runAfter(0, legacyClose, { opportunityId: row._id })
  }
  if (!page.isDone) await ctx.scheduler.runAfter(0, legacyClosePage, { through, cursor: page.continueCursor })
  return { visited: page.page.length, continued: !page.isDone }
}

export const continueLegacyDelayedCloseSweep = internalMutation({
  args: { through: v.number(), cursor: v.string() },
  handler: async (ctx, args) => { await dispatchLegacyClosePage(ctx, args.through, args.cursor) },
})

export const closeLegacyDelayedCheck = internalMutation({
  args: { opportunityId: v.id('learnAssessmentOpportunities') },
  handler: async (ctx, { opportunityId }) => {
    ctx = learnReadContext(ctx)
    const row = await ctx.db.get(opportunityId)
    if (!row || !isLegacyTeachingAllowed([row.teachingExecutionRef]) || row.phase !== 'test_open' || row.todayAdmission !== undefined || row.workPlanPinId || row.closeAt > Date.now()
      || await hasAccountDeletionTombstone(ctx, row.userId)) return
    const work = await resolveStoredMeasurementWork(ctx, { userId: row.userId, assessment: row })
    if (work?.fixed) await finalizeExpiredPinnedCheck(ctx, row.userId, row, false, work)
  },
})

function dispatchArgs(work: Doc<'learnMeasurementDueWork'>): WorkArgs {
  return { userId: work.userId, workId: work._id, generation: work.generation + 1,
    recovering: work.state === 'parked' || work.state === 'terminal' || work.attempts >= LEARN_DUE_WORK_MAX_ATTEMPTS }
}

async function dispatchDueWork(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>, now: number) {
  const input = dispatchArgs(work)
  const { generation, recovering } = input
  const scheduledFunctionId = await ctx.scheduler.runAfter(0, ownerWork, input)
  const state = work.state === 'maintenance' || work.state === 'terminal' ? work.state : recovering ? 'parked' : 'pending'
  await ctx.db.patch(work._id, { state, generation, scheduledFunctionId, inFlight: true,
    previousScheduledFunctionId: work.inFlight ? work.scheduledFunctionId : undefined,
    ...(work.kind === 'open' ? { lastDispatchedAt: now, lastDispatchedGeneration: generation, lastDispatchedFunctionId: scheduledFunctionId,
      undeliveredDispatchAt: learnUnprocessedOpeningDispatchAt(work) } : {}),
    nextAttemptAt: now + LEARN_DUE_WORK_LEASE_MS, updatedAt: now })
}

async function dispatchTreatmentDueWork(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  if (work.kind !== 'plan_pin_release') return false
  await ctx.scheduler.runAfter(0, internal.learnV2Teaching.recoverTreatmentDueWork, {
    userId: work.userId,
    workId: work._id,
  })
  return true
}

async function reclaimExpiredPlanPinWork(
  ctx: MutationCtx,
  now: number,
  cursor: string | null = null,
  canPaginate = true,
): Promise<{ reclaimed: number, continueCursor?: string, usedPaginate?: boolean, needsPinReclaim?: boolean }> {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
    const expired = await ctx.db.query('learnMeasurementDueWork').withIndex('by_kind_and_inFlight_and_dueAt', q =>
      q.eq('kind', 'plan_pin_release').eq('inFlight', true).lte('dueAt', now)).take(LEARN_DUE_WORK_PAGE_SIZE)
    let reclaimed = 0
    for (const work of expired) {
      if (!isLegacyTeachingAllowed([work.teachingExecutionRef]) || work.updatedAt > now) continue
      const receipt = work.scheduledFunctionId ? await ctx.db.system.get(work.scheduledFunctionId) : null
      if (receipt?.state.kind === 'pending' || receipt?.state.kind === 'inProgress' || !receipt && work.updatedAt === now) continue
      await dispatchDueWork(ctx, work, now)
      reclaimed++
    }
    return { reclaimed }
  }
  if (!canPaginate) {
    const first = await ctx.db.query('learnMeasurementDueWork')
      .withIndex('by_kind_and_inFlight_and_dueAt', q => q.eq('kind', 'plan_pin_release').eq('inFlight', true).lte('dueAt', now))
      .first()
    return first ? { reclaimed: 0, usedPaginate: false, needsPinReclaim: true } : { reclaimed: 0, usedPaginate: false }
  }
  if (cursor === null) {
    const first = await ctx.db.query('learnMeasurementDueWork')
      .withIndex('by_kind_and_inFlight_and_dueAt', q => q.eq('kind', 'plan_pin_release').eq('inFlight', true).lte('dueAt', now))
      .first()
    if (!first) return { reclaimed: 0, usedPaginate: false }
  }
  const page = await ctx.db.query('learnMeasurementDueWork')
    .withIndex('by_kind_and_inFlight_and_dueAt', q => q.eq('kind', 'plan_pin_release').eq('inFlight', true).lte('dueAt', now))
    .paginate({ cursor, numItems: LEARN_DUE_WORK_PAGE_SIZE })
  let reclaimed = 0
  for (const work of page.page) {
    if (work.updatedAt > now) continue
    const receipt = work.scheduledFunctionId ? await ctx.db.system.get(work.scheduledFunctionId) : null
    if (receipt?.state.kind === 'pending' || receipt?.state.kind === 'inProgress' || !receipt && work.updatedAt === now) continue
    if (!isLegacyTeachingAllowed([work.teachingExecutionRef])) {
      await dispatchTreatmentDueWork(ctx, work)
      continue
    }
    await dispatchDueWork(ctx, work, now)
    reclaimed++
  }
  return { reclaimed, usedPaginate: true, continueCursor: !page.isDone ? page.continueCursor : undefined }
}

async function runSweepStep(
  ctx: MutationCtx,
  chain: Chain,
  reclaimed = 0,
  nextPinReclaimCursor?: string,
  usedPaginate = false,
  needsPinReclaim = false,
  precheckedCursor?: Doc<'learnMeasurementDueWorkCursors'> | null,
): Promise<SweepResult> {
  const cursor = precheckedCursor !== undefined ? precheckedCursor : await readCursor(ctx)
  if (!cursor || cursor.leaseId !== chain.leaseId) return idle('stale')
  const rollbackOnly = !learnDueWorkEnabled()
  const limit = LEARN_DUE_WORK_PAGE_SIZE - reclaimed
  let rows: Doc<'learnMeasurementDueWork'>[] = []
  let isDone = true
  let continueCursor = ''
  let skipped = !!chain.queueCursor
  let scheduled = 0
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
    const page = !limit ? { page: [] as Doc<'learnMeasurementDueWork'>[], isDone: true, continueCursor: '' }
      : rollbackOnly ? { page: await dueRange(ctx, chain.target, rollbackOnly).take(limit), isDone: true, continueCursor: '' }
        : await dueRange(ctx, chain.target, rollbackOnly).paginate({ cursor: chain.queueCursor ?? null, numItems: limit })
    rows = page.page
    isDone = page.isDone
    continueCursor = page.continueCursor
    for (const work of rows) {
      if (!isLegacyTeachingAllowed([work.teachingExecutionRef]) || await isRetiringLearnDueWork(ctx, work)) { skipped = true; continue }
      await dispatchDueWork(ctx, work, Date.now())
      scheduled++
    }
  } else if (usedPaginate || needsPinReclaim) {
    const leaseId = crypto.randomUUID()
    const idlePasses = reclaimed ? 0 : (chain.idlePasses ?? 0)
    await ctx.db.patch(cursor._id, { leaseId, leaseExpiresAt: Date.now() + LEARN_DUE_WORK_LEASE_MS, updatedAt: Date.now() })
    await ctx.scheduler.runAfter(0, step, {
      leaseId,
      target: chain.target,
      ...(chain.queueCursor ? { queueCursor: chain.queueCursor } : {}),
      ...(nextPinReclaimCursor ? { pinReclaimCursor: nextPinReclaimCursor } : {}),
      ...(needsPinReclaim ? { pinReclaimStart: true } : {}),
      idlePasses,
      authorityOnly: rollbackOnly,
    })
    return { status: reclaimed ? 'scheduled' : 'busy', visited: reclaimed, scheduledLearners: reclaimed, continued: true }
  } else if (limit > 0) {
    const page = await dueRange(ctx, chain.target, rollbackOnly).paginate({ cursor: chain.queueCursor ?? null, numItems: limit })
    rows = page.page
    isDone = page.isDone
    continueCursor = page.continueCursor
    for (const work of rows) {
      if (!isLegacyTeachingAllowed([work.teachingExecutionRef])) {
        await dispatchTreatmentDueWork(ctx, work)
        skipped = true
        continue
      }
      if (await isRetiringLearnDueWork(ctx, work)) { skipped = true; continue }
      await dispatchDueWork(ctx, work, Date.now())
      scheduled++
    }
  }
  const scheduledLearners = reclaimed + scheduled
  const moreDue = (await dueRange(ctx, chain.target, rollbackOnly).first()) !== null
  const work = () => ctx.db.query('learnMeasurementDueWork')
  const inFlight = rollbackOnly
    ? await work().withIndex('by_duringRollback_and_inFlight', q => q.eq('duringRollback', true).eq('inFlight', true)).first() !== null
    : await work().withIndex('by_inFlight', q => q.eq('inFlight', true)).first() !== null
  const idlePasses = scheduledLearners ? 0 : (chain.idlePasses ?? 0) + 1
  const queueCursor = skipped && !isDone ? continueCursor : undefined
  const pinReclaimCursor = nextPinReclaimCursor
  const continued = !!queueCursor || !!pinReclaimCursor || !skipped && moreDue || inFlight && idlePasses < LEARN_DUE_WORK_IDLE_PASSES
  if (continued) {
    const leaseId = crypto.randomUUID()
    await ctx.db.patch(cursor._id, { leaseId, leaseExpiresAt: Date.now() + LEARN_DUE_WORK_LEASE_MS, updatedAt: Date.now() })
    await ctx.scheduler.runAfter(0, step, queueCursor || pinReclaimCursor
      ? { leaseId, target: chain.target, ...(queueCursor ? { queueCursor } : {}), ...(pinReclaimCursor ? { pinReclaimCursor } : {}), idlePasses, authorityOnly: rollbackOnly }
      : { leaseId, target: Date.now(), idlePasses, authorityOnly: rollbackOnly })
  } else await ctx.db.patch(cursor._id, { ...(!moreDue ? { through: chain.target } : {}), leaseId: null, leaseExpiresAt: 0, updatedAt: Date.now() })
  return { status: scheduledLearners ? 'scheduled' : continued || moreDue ? 'busy' : 'complete', visited: reclaimed + rows.length, scheduledLearners, continued }
}

export const sweepDelayedCheckEligibility = internalMutation({
  args: {}, returns: sweepResult,
  handler: async (ctx): Promise<SweepResult> => {
    const now = Date.now()
    const rollbackOnly = !learnDueWorkEnabled()
    const allOff = !Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(Boolean)
    const legacyTick = Math.floor(now / 60_000) % 2 === 1
    // Include still-leased work when checking for overdue pin releases.
    const rollbackWork = rollbackOnly && (!allOff || !legacyTick) ? await dueRange(ctx, now + LEARN_DUE_WORK_LEASE_MS, true).first() : null
    const legacyUsedPaginate = rollbackOnly && (!allOff || legacyTick)
    const legacy = legacyUsedPaginate ? await dispatchLegacyClosePage(ctx, now, null) : { visited: 0, continued: false }
    const rollbackResult = legacy.visited || legacy.continued
      ? { ...legacy, status: 'scheduled' as const, scheduledLearners: legacy.visited } : idle('disabled')
    const reclaimResult = !rollbackOnly || rollbackWork ? await reclaimExpiredPlanPinWork(ctx, now, null, !legacyUsedPaginate) : { reclaimed: 0 }
    const reclaimed = reclaimResult.reclaimed
    if (rollbackOnly && !reclaimed && !reclaimResult.continueCursor && !reclaimResult.needsPinReclaim && (!rollbackWork || rollbackWork.nextAttemptAt > now)) {
      if (!LEARN_MEASUREMENT_CAPABILITIES.reports) return rollbackResult
      if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
        const retry = await ctx.db.query('learnMeasurementDueWork').withIndex('by_kind_and_nextAttemptAt', q =>
          q.eq('kind', 'today_retry').lte('nextAttemptAt', now)).first()
        if (!retry) return rollbackResult
        await ctx.db.patch(retry._id, { duringRollback: true })
      } else {
        let legacyRetry: Doc<'learnMeasurementDueWork'> | null = null
        let scanned = 0
        for await (const candidate of ctx.db.query('learnMeasurementDueWork').withIndex('by_kind_and_nextAttemptAt', q =>
          q.eq('kind', 'today_retry').lte('nextAttemptAt', now))) {
          scanned++
          if (isLegacyTeachingAllowed([candidate.teachingExecutionRef])) {
            legacyRetry = candidate
            break
          }
          if (scanned >= 4 * LEARN_DUE_WORK_PAGE_SIZE) break
        }
        if (!legacyRetry) return rollbackResult
        await ctx.db.patch(legacyRetry._id, { duringRollback: true })
      }
    }
    const cursor = await readCursor(ctx)
    if (cursor?.leaseId && cursor.leaseExpiresAt > now) {
      return reclaimed ? { ...idle('scheduled'), visited: reclaimed, scheduledLearners: reclaimed } : idle('busy')
    }
    const leaseId = crypto.randomUUID()
    const lease = { leaseId, leaseExpiresAt: now + LEARN_DUE_WORK_LEASE_MS, updatedAt: now }
    if (cursor) await ctx.db.patch(cursor._id, lease)
    else await ctx.db.insert('learnMeasurementDueWorkCursors', { key: 'delayed_checks', through: null, ...lease })
    return runSweepStep(ctx, { leaseId, target: now }, reclaimed, reclaimResult.continueCursor, Boolean(legacyUsedPaginate || reclaimResult.usedPaginate), Boolean(reclaimResult.needsPinReclaim))
  },
})

export const continueDelayedCheckSweep = internalMutation({
  args: { leaseId: v.string(), target: v.number(), idlePasses: v.optional(v.number()), queueCursor: v.optional(v.string()), authorityOnly: v.optional(v.boolean()), pinReclaimCursor: v.optional(v.string()), pinReclaimStart: v.optional(v.boolean()) }, returns: sweepResult,
  handler: async (ctx, chain): Promise<SweepResult> => {
    if (!learnDueWorkEnabled() && chain.authorityOnly === undefined) return idle('disabled')
    const needsPinReclaimStep = HAS_APPROVED_LEARN_TEACHING_EPOCHS && Boolean(chain.pinReclaimCursor || chain.pinReclaimStart)
    const precheckedCursor = needsPinReclaimStep ? await readCursor(ctx) : undefined
    if (needsPinReclaimStep && (!precheckedCursor || precheckedCursor.leaseId !== chain.leaseId)) {
      return idle('stale')
    }
    const reclaim = needsPinReclaimStep
      ? await reclaimExpiredPlanPinWork(ctx, Date.now(), chain.pinReclaimCursor ?? null, true)
      : { reclaimed: 0, usedPaginate: false, needsPinReclaim: false }
    return runSweepStep(ctx, chain, reclaim.reclaimed, reclaim.continueCursor, Boolean(reclaim.usedPaginate), Boolean(reclaim.needsPinReclaim), precheckedCursor)
  },
})

const retryAdmission = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:retryAdmissionWithinBudget'), args), {
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    await retryTodayAdmissionForOwner(ctx, userId)
    return null
  },
}, null)
export const retryAdmissionWithinBudget = internalMutation({ ...retryAdmission.internal, returns: v.null() })
export const retryTodayCheckAdmission = internalMutation({ ...retryAdmission.public, returns: v.null() })

async function applyTodayAuthorityEvent(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  await applyTodayAuthorityChangeWork(ctx, work)
  if (work.todayAuthorityChange?.keys.includes('learn-entitlement')
    && (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', work.userId)).first()
      || await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', work.userId)).first()))
    await ctx.scheduler.runAfter(0, internal.learnV2PostSealTeaching.purgeAccess, { userId: work.userId, table: 0, cursor: null })
}

export const applyTodayAuthorityChange = internalMutation({
  args: { workId: v.id('learnMeasurementDueWork') }, returns: v.null(),
  handler: async (ctx, { workId }) => {
    ctx = learnReadContext(ctx)
    const work = await ctx.db.get(workId)
    if (work?.kind === 'today_authority' && (work.todayAuthorityChange || work.todayAuthorityId)) {
      if (await hasAccountDeletionTombstone(ctx, work.userId)) await ctx.db.delete(work._id)
      else if (isLegacyTeachingAllowed([work.teachingExecutionRef])) await applyTodayAuthorityEvent(ctx, work)
    }
    return null
  },
})

export const retireVoidCheckWork = internalMutation({
  args: { userId: v.string(), learningVoidId: v.id('learningVoids'), workId: v.id('learnMeasurementDueWork') },
  returns: v.null(),
  handler: async (ctx, { userId, learningVoidId, workId }) => {
    try {
      ctx = learnReadContext(ctx)
      const work = await ctx.db.get(workId)
      if (work?.userId === userId && work.learningVoidId === learningVoidId) await retireLearnMeasurementDueWork(ctx, work)
      return null
    } catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      throwLearnReadBudgetExceeded()
    }
  },
})

export const closeInvalidatedTodayAdmission = internalMutation({
  args: { userId: v.string(), opportunityId: v.id('learnAssessmentOpportunities'), authorityId: v.id('learnMeasurementTodayAuthorities') },
  returns: v.null(),
  handler: async (ctx, { userId, opportunityId, authorityId }) => {
    if (await hasAccountDeletionTombstone(ctx, userId)) return null
    const authority = await ctx.db.get(authorityId)
    if (authority?.userId !== userId || authority.opportunityId !== opportunityId || authority.invalidatedAt === undefined) return null
    await enqueueLearnDueWork(ctx, { userId, key: `today-authority-close:${opportunityId}`, kind: 'today_authority',
      assessmentOpportunityId: opportunityId, learningVoidId: authority.learningVoidId, dueAt: Date.now() })
    return null
  },
})

async function closeInvalidatedToday(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>) {
  const ledger = await readTodayAdmissionLedger(ctx, work.userId)
  const entry = ledger?.entries.find(entry => entry.opportunityId === work.assessmentOpportunityId)
  if (!entry || work.assignmentId !== undefined && work.assignmentId !== entry.assignmentId) return
  const row = await ctx.db.get(entry.opportunityId)
  if (row?.userId !== work.userId || row.todayAdmission !== 'open' || row.assignmentId !== entry.assignmentId) return
  if (Date.now() >= row.closeAt) {
    await finalizeExpiredTodayAdmission(ctx, work.userId, row)
    return
  }
  const [authority, assignment] = await Promise.all([ctx.db.get(entry.authorityId), ctx.db.get(entry.assignmentId)])
  if (authority?.userId !== work.userId || authority.opportunityId !== entry.opportunityId || authority.invalidatedAt === undefined
    || assignment?.userId !== work.userId || assignment.status !== 'admitted') return
  await closeUnplayableLearnCheck(ctx, assignment, row, 'assessment_unavailable')
}

async function waitForDomain(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>, retryBy = Infinity, incomplete = false, lastVerificationFailed = false) {
  const domainChecks = Math.min((work.domainChecks ?? 0) + 1, 7)
  const now = Date.now()
  await ctx.db.patch(work._id, { state: 'pending', inFlight: false, scheduledFunctionId: undefined, previousScheduledFunctionId: undefined,
    domainChecks, ...(incomplete ? { incompleteChecks: Math.min((work.incompleteChecks ?? 0) + 1, MAX_INCOMPLETE_TODAY_CLOSES) } : {}),
    ...(lastVerificationFailed ? { todayVerificationExhausted: true as const } : {}),
    nextAttemptAt: lastVerificationFailed && !work.todayVerificationExhausted ? now
      : Math.min(now + learnDueWorkBackoff(domainChecks), retryBy > now ? retryBy : Infinity), updatedAt: now })
}

async function deferPinRelease(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>, verificationIncomplete = false) {
  const now = Date.now()
  const exhausted = verificationIncomplete && now >= work.dueAt && !work.todayVerificationExhausted
  await ctx.db.patch(work._id, { inFlight: false, scheduledFunctionId: undefined, previousScheduledFunctionId: undefined,
    ...(exhausted ? { todayVerificationExhausted: true as const } : {}),
    nextAttemptAt: exhausted ? now : Math.min(now + 60_000, work.dueAt > now ? work.dueAt : Infinity), updatedAt: now })
}

async function hasOpenTodayRetry(ctx: MutationCtx, userId: string, now: number) {
  const ledger = await readTodayAdmissionLedger(ctx, userId)
  if (ledger?.entries.some(entry => entry.closeAt > now)) return true
  for (const state of ['queued', 'waiting'] as const) {
    const pending = await ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', q =>
      q.eq('userId', userId).eq('todayAdmission', state).gt('closeAt', now)).first()
    if (pending) return true
  }
  return false
}

const errorClass = (error: unknown) => {
  if (!(error instanceof Error)) return typeof error
  if (error instanceof ConvexError) return 'ConvexError'
  return error.name !== 'Error' ? error.name : /^(?:Uncaught )?([A-Z][A-Za-z]{0,63}Error):/u.exec(error.message)?.[1] ?? 'Error'
}

async function recordFault(ctx: MutationCtx, work: Doc<'learnMeasurementDueWork'>, recovering: boolean, cause: string, faultAt = Date.now()) {
  const now = Date.now()
  const attempts = recovering ? work.attempts : Math.min(work.attempts + 1, LEARN_DUE_WORK_MAX_ATTEMPTS)
  const parked = recovering || attempts >= LEARN_DUE_WORK_MAX_ATTEMPTS
  const row = work.assessmentOpportunityId ? await ctx.db.get(work.assessmentOpportunityId) : null
  const closeAt = row?.userId === work.userId ? row.closeAt : null
  const inWindow = closeAt !== null && now < closeAt
  const recoveryAttempts = (work.recoveryAttempts ?? 0) + (recovering && !inWindow ? 1 : 0)
  const state = recoveryAttempts >= LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS ? 'terminal' : parked ? 'parked' : 'pending'
  const delay = !parked ? learnDueWorkBackoff(attempts) : inWindow ? LEARN_DUE_WORK_HOUR_MS : learnDueWorkRecoveryBackoff(recoveryAttempts + 1)
  const nextAttemptAt = inWindow ? Math.min(now + delay, closeAt) : now + delay
  await ctx.db.patch(work._id, { state, attempts, recoveryAttempts, inFlight: false, scheduledFunctionId: undefined, previousScheduledFunctionId: undefined,
    nextAttemptAt, reasonCode: parked ? 'retries_exhausted' : undefined,
    windowFaultAt: work.windowFaultAt ?? (inWindow ? now : work.kind === 'open' && closeAt !== null && faultAt <= closeAt ? faultAt : undefined), updatedAt: now })
  console.error(`learn_due_work_fault ${JSON.stringify({ workId: work._id, kind: work.kind, assignmentId: work.assignmentId ?? null,
    assessmentOpportunityId: work.assessmentOpportunityId ?? null, errorClass: cause, state, attempts, recoveryAttempts, nextAttemptAt })}`)
}

export const processDelayedCheckWork = internalMutation({
  args: workArgs, returns: v.null(),
  handler: async (ctx, input): Promise<null> => {
    const work = await ctx.db.get(input.workId)
    if (!work || work.userId !== input.userId || !work.inFlight || work.generation !== input.generation) return null
    if (!isLegacyTeachingAllowed([work.teachingExecutionRef])) return null
    if (await isRetiringLearnDueWork(ctx, work)) return null
    if (!learnDueWorkEnabled() && !ROLLBACK_WORK_KINDS.has(work.kind)) {
      await ctx.db.patch(work._id, { inFlight: false, scheduledFunctionId: undefined, previousScheduledFunctionId: undefined,
        nextAttemptAt: Date.now(), updatedAt: Date.now() })
      return null
    }
    if (work.previousScheduledFunctionId && work.kind !== 'plan_pin_release') {
      const previous = await ctx.db.system.get(work.previousScheduledFunctionId)
      if (previous?.state.kind === 'failed') {
        await recordFault(ctx, work, input.recovering === true, 'scheduled_function_failed', previous.scheduledTime)
        return null
      }
    }
    try { await ctx.runMutation(applyWork, input) }
    catch (error) {
      if (work.kind === 'plan_pin_release' && isLearnReadIncomplete(error)) {
        await deferPinRelease(ctx, work, true)
        return null
      }
      if (work.kind === 'plan_pin_release') throw error
      if (isLearnReadIncomplete(error)) {
        const closing = work.kind === 'close' || work.kind === 'today_close'
        const attempts = work.incompleteChecks ?? 0
        const now = Date.now()
        const lastVerificationFailed = closing && now >= work.dueAt
          && (attempts >= MAX_INCOMPLETE_TODAY_CLOSES || now >= work.dueAt + TODAY_CLOSE_RETRY_HORIZON_MS)
        await waitForDomain(ctx, work, closing ? work.dueAt + TODAY_CLOSE_RETRY_HORIZON_MS : Infinity, closing, lastVerificationFailed)
        return null
      }
      const job = work.kind === 'open' && work.scheduledFunctionId ? await ctx.db.system.get(work.scheduledFunctionId) : null
      await recordFault(ctx, work, input.recovering === true, errorClass(error), job?.scheduledTime)
    }
    return null
  },
})

export const processTodayWorkBatch = internalMutation({
  args: { items: v.array(v.object(workArgs)) }, returns: v.null(),
  handler: async (ctx, { items }) => {
    if (items.length > LEARN_DUE_WORK_PAGE_SIZE) throw new Error('Today due work exceeds its batch bound')
    for (const input of items) {
      const work = await ctx.db.get(input.workId)
      if (!work || work.userId !== input.userId || !work.inFlight || work.generation !== input.generation || !isLegacyTeachingAllowed([work.teachingExecutionRef])) continue
      const scheduledFunctionId = await ctx.scheduler.runAfter(0, ownerWork, input)
      await ctx.db.patch(work._id, { scheduledFunctionId })
    }
    return null
  },
})

async function applyDelayedCheckWorkWithinBudget(ctx: MutationCtx, input: WorkArgs): Promise<null> {
  ctx = learnReadContext(ctx)
  const work = await ctx.db.get(input.workId)
  if (!work || work.userId !== input.userId || !work.inFlight || work.generation !== input.generation) return null
  if (await isRetiringLearnDueWork(ctx, work)) return null
  if (await hasAccountDeletionTombstone(ctx, work.userId)) {
    if (work.kind === 'plan_pin_release') await retireLearnPlanPinWork(ctx, work)
    else await ctx.db.delete(work._id)
    return null
  }
  if (!isLegacyTeachingAllowed([work.teachingExecutionRef])) return null
  if (work.kind === 'plan_pin_release') {
    const pin = await readLearnPlanPinReleaseTarget(ctx, work)
    if (pin && !isLegacyTeachingAllowed([pin.teachingExecutionRef])) return null
    if (!pin) await ctx.db.delete(work._id)
    else if (await finalizePinnedPlanWork(ctx, pin, Date.now(), { sweep: true, verificationExhausted: work.todayVerificationExhausted })) {
      if (await ctx.db.get(work._id)) await ctx.db.delete(work._id)
    }
    else await deferPinRelease(ctx, work)
    return null
  }
  if (work.kind === 'today_authority') {
    if (work.todayDeliveryInterrupted) await applyTodayDeliveryInterruption(ctx, work)
    else if (work.todayAuthorityChange || work.todayAuthorityId) await applyTodayAuthorityEvent(ctx, work)
    else {
      await closeInvalidatedToday(ctx, work)
      await ctx.db.delete(work._id)
    }
    return null
  }
  const enabled = learnDueWorkEnabled()
  if (work.kind === 'today_retry') {
    if (!enabled && await hasOpenTodayRetry(ctx, work.userId, Date.now())) {
      await waitForDomain(ctx, work, Infinity)
      return null
    }
    await ctx.db.delete(work._id)
    if (enabled) await retryTodayAdmissionForOwner(ctx, work.userId)
    return null
  }
  if (!enabled && work.kind !== 'today_close' && work.kind !== 'close') return null
  if (work.kind === 'open') await ctx.db.patch(work._id, { lastProcessedGeneration: input.generation, lastProcessedAt: Date.now() })
  if (work.kind === 'owner') {
    const through = work.through ?? Date.now()
    const result = await materializeLearnMeasurementDueBatch(ctx, work.userId, { cursor: work.cursor ?? null, through,
      expectedSequence: work.expectedSequence, coverageComplete: work.coverageComplete })
    if (result.status === SEPARATION_VERIFICATION_INCOMPLETE) {
      await ctx.db.patch(work._id, { cursor: result.cursor ?? undefined, through, expectedSequence: result.sequence, coverageComplete: result.coverageComplete })
      await waitForDomain(ctx, work)
      return null
    }
    if (result.cursor) {
      const generation = work.generation + 1
      const scheduledFunctionId = await ctx.scheduler.runAfter(0, ownerWork, { userId: work.userId, workId: work._id, generation, recovering: input.recovering })
      await ctx.db.patch(work._id, { cursor: result.cursor, through, expectedSequence: result.sequence, coverageComplete: result.coverageComplete,
        generation, scheduledFunctionId, previousScheduledFunctionId: undefined, nextAttemptAt: Date.now() + LEARN_DUE_WORK_LEASE_MS, updatedAt: Date.now() })
      return null
    }
    if (!result.complete) throw new Error('Learn due-work owner scan is incomplete')
  } else {
    const assignment = work.assignmentId ? await ctx.db.get(work.assignmentId) : null
    if (assignment && assignment.userId !== work.userId) throw new Error('Learn due-work assignment scope conflicts')
    if (assignment?.status === 'admitted') {
      const opportunity = work.assessmentOpportunityId ? await ctx.db.get(work.assessmentOpportunityId) : null
      if (opportunity && !isLegacyTeachingAllowed([opportunity.teachingExecutionRef])) return null
      if (opportunity && (opportunity.userId !== work.userId || opportunity.assignmentId !== assignment._id)) throw new Error('Learn due-work opportunity scope conflicts')
      const isClose = work.kind === 'today_close' || work.kind === 'close'
      const stored = isClose && opportunity && opportunity.todayAdmission === undefined
        ? await resolveStoredMeasurementWork(ctx, { userId: work.userId, assessment: opportunity, assignment }) : null
      const journalClose = isClose && opportunity && (!!stored?.today || await usesTodayAdmissionClose(ctx, opportunity, assignment))
      let result: unknown
      if (work.kind === 'today_close' || journalClose) {
        if (journalClose && opportunity && opportunity.todayAdmission !== 'closed' && work.dueAt === opportunity.closeAt) {
          const now = Date.now()
          if (now < opportunity.closeAt) { await waitForDomain(ctx, work, opportunity.closeAt); return null }
          const protocol = getFrozenLearnMeasurementProtocol()
          if (!protocol || work.todayVerificationExhausted || stored?.authority === 'legacy')
            await finalizeExpiredTodayAdmission(ctx, work.userId, opportunity, work.todayVerificationExhausted, stored ?? undefined)
          else result = await processLearnMeasurementDueOpportunity(ctx, assignment, protocol, opportunity, now)
        }
      } else if (!enabled) {
        if (!stored?.fixed || !opportunity || Date.now() < opportunity.closeAt) {
          await waitForDomain(ctx, work, opportunity?.closeAt ?? Infinity)
          return null
        }
        const outcome = await finalizeExpiredPinnedCheck(ctx, work.userId, opportunity, work.todayVerificationExhausted, stored)
        if (!outcome && hasStoredPilotScope(opportunity) && !opportunity.submissionId
          && ['preparing', 'ready', 'test_open'].includes(opportunity.phase)) {
          result = SEPARATION_VERIFICATION_INCOMPLETE
        }
      }
      else if (opportunity?.purpose.kind === 'measurement_delayed') {
        const now = Date.now()
        const closeUnverified = work.kind === 'close' && work.todayVerificationExhausted
          && work.dueAt === opportunity.closeAt && now >= opportunity.closeAt
        if (closeUnverified && await usesTodayAdmissionClose(ctx, opportunity, assignment))
          await finalizeExpiredTodayAdmission(ctx, work.userId, opportunity, true)
        else result = await processLearnMeasurementDueOpportunity(ctx, assignment, getFrozenLearnMeasurementProtocol()!, opportunity, now)
      } else result = await materializeLearnMeasurementAssignment(ctx, assignment, getFrozenLearnMeasurementProtocol()!, Date.now())
      if (result === SEPARATION_VERIFICATION_INCOMPLETE) {
        if (work.kind === 'open') await ctx.db.patch(work._id, { lastProcessedGeneration: work.lastProcessedGeneration, lastProcessedAt: work.lastProcessedAt })
        const deadline = (opportunity?.purpose.kind === 'measurement_delayed' || opportunity?.purpose.kind === 'measurement_cold') && !opportunity.deliveryGrantId
          ? opportunity.closeAt + PILOT_STIMULUS_VERIFICATION_GRACE_MS : Infinity
        await waitForDomain(ctx, work, Date.now() < deadline ? deadline : Infinity)
        return null
      }
      const current = opportunity ? await ctx.db.get(opportunity._id) : null
      if (current && !current.submissionId && ['preparing', 'ready', 'test_open'].includes(current.phase)
        && current.operationalEligibility === 'blocked' && Date.now() < current.closeAt) { await waitForDomain(ctx, work, current.closeAt); return null }
    }
  }
  await retireLearnMeasurementDueWork(ctx, work)
  const watermark = await ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', work.userId)).unique()
  if (watermark) await extendLearnDueWorkCoverage(ctx, watermark, Date.now())
  return null
}

export const applyDelayedCheckWork = internalMutation({
  args: workArgs, returns: v.null(),
  handler: async (ctx, input) => {
    try { return await applyDelayedCheckWorkWithinBudget(ctx, input) }
    catch (error) {
      if (!isLearnReadIncomplete(error)) throw error
      throwLearnReadBudgetExceeded()
    }
  },
})

const materializeDue = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeEligibilityWithinBudget'), args), {
  args: { userId: v.string(), cursor: v.optional(v.union(v.string(), v.null())), through: v.optional(v.number()), expectedSequence: v.optional(v.number()), coverageComplete: v.optional(v.boolean()), fromCron: v.optional(v.boolean()) },
  handler: async (ctx, input) => {
    if (input.fromCron && !learnDueWorkEnabled()) return { status: 'disabled' as const, cursor: null, processed: 0, sequence: 0, complete: false }
    if (input.fromCron) {
      const catalog = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', input.userId)).take(2)
      if (catalog.length !== 1 || catalog[0]?.measurementCapability?.enabled !== true)
        return { status: 'disabled' as const, cursor: null, processed: 0, sequence: 0, complete: false }
    }
    const through = input.through ?? Date.now()
    const result = await materializeLearnMeasurementDueBatch(ctx, input.userId, { cursor: input.cursor ?? null, through, expectedSequence: input.expectedSequence, coverageComplete: input.coverageComplete })
    if (result.status !== SEPARATION_VERIFICATION_INCOMPLETE && result.cursor) await ctx.scheduler.runAfter(0, continuation, { userId: input.userId, cursor: result.cursor, through, expectedSequence: result.sequence, coverageComplete: result.coverageComplete, ...(input.fromCron ? { fromCron: true } : {}) })
    return result
  },
}, { status: 'unavailable' as const, cursor: null, processed: 0, sequence: 0, complete: false })
export const materializeEligibilityWithinBudget = internalMutation(materializeDue.internal)
export const materializeDelayedCheckEligibility = internalMutation(materializeDue.public)

const faultState = v.union(v.literal('parked'), v.literal('terminal'))
const OPERATOR_PAGE = 100

export const listDelayedCheckFaults = internalQuery({
  args: { state: faultState, limit: v.optional(v.number()) },
  returns: v.array(v.object({ workId: v.id('learnMeasurementDueWork'), kind: v.union(v.literal('owner'), v.literal('assignment'), v.literal('open'), v.literal('close'), v.literal('today_authority'), v.literal('today_close'), v.literal('today_retry')),
    state: faultState, assignmentId: v.union(v.id('learnMeasurementAssignments'), v.null()), assessmentOpportunityId: v.union(v.id('learnAssessmentOpportunities'), v.null()),
    attempts: v.number(), recoveryAttempts: v.number(), dueAt: v.number(), nextAttemptAt: v.number(), windowFaultAt: v.union(v.number(), v.null()), updatedAt: v.number() })),
  handler: async (ctx, input) => {
    const rows = await ctx.db.query('learnMeasurementDueWork').withIndex('by_state_and_nextAttemptAt', q => q.eq('state', input.state))
      .take(Math.max(1, Math.min(Math.floor(input.limit ?? OPERATOR_PAGE), OPERATOR_PAGE)))
    return rows.flatMap(row => row.kind === 'today_dependency' || row.kind === 'plan_pin_release' || !isLegacyTeachingAllowed([row.teachingExecutionRef]) ? [] : [{ workId: row._id, kind: row.kind, state: input.state, assignmentId: row.assignmentId ?? null,
      assessmentOpportunityId: row.assessmentOpportunityId ?? null, attempts: row.attempts, recoveryAttempts: row.recoveryAttempts ?? 0,
      dueAt: row.dueAt, nextAttemptAt: row.nextAttemptAt, windowFaultAt: row.windowFaultAt ?? null, updatedAt: row.updatedAt }])
  },
})

export const requeueDelayedCheckWork = internalMutation({
  args: { workIds: v.array(v.id('learnMeasurementDueWork')) }, returns: v.object({ requeued: v.number() }),
  handler: async (ctx, input) => {
    if (input.workIds.length > OPERATOR_PAGE) throw new Error('Requeue at most 100 records per call')
    const enabled = learnDueWorkEnabled()
    let requeued = 0
    for (const workId of new Set(input.workIds)) {
      const work = await ctx.db.get(workId)
      if (!work || !isLegacyTeachingAllowed([work.teachingExecutionRef]) || !['parked', 'terminal'].includes(work.state) || await isRetiringLearnDueWork(ctx, work)) continue
      if (!enabled && work.kind !== 'today_authority' && work.kind !== 'today_close') continue
      await ctx.db.patch(work._id, { state: 'pending', attempts: 0, recoveryAttempts: 0, incompleteChecks: undefined,
        todayVerificationExhausted: undefined, reasonCode: undefined, generation: work.generation + 1,
        ...(work.kind === 'open' ? { undeliveredDispatchAt: learnUnprocessedOpeningDispatchAt(work) } : {}),
        inFlight: false, scheduledFunctionId: undefined, previousScheduledFunctionId: undefined, nextAttemptAt: Date.now(), updatedAt: Date.now() })
      requeued++
    }
    return { requeued }
  },
})
