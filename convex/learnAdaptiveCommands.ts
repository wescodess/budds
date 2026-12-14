import { assertPilotGenerationAllowed, hasStoredPilotScope, isRetiringPilot, pilotMarkerForMember, withStoredPilotMembership, type PilotTarget } from './lib/learnV2PilotBoundary'
import { recordPilotCanvasSurfaceLoss } from './lib/learnV2PilotSurfaceFacts'
import { releaseLearnPlanPin } from './lib/learnV2PlanPins'
import { preservesLearnCanvasLifecycleBinding } from './lib/learnV2CanvasBinding'
import { invalidateTodayAuthority } from './lib/learnV2TodayAdmission'
import { invalidateLearnerBriefDependenciesBatch } from './lib/learnV2LearnerBriefInvalidation'
import { readMeasurementThreadDescendants } from './lib/learnV2MeasurementRetention'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, pilotInternalMutation as retentionMutation, type MutationCtx } from './lib/pilotSpaceFunctions'
import { boundedAdaptiveCommandReference, prepareAdaptiveCommand } from '../shared/adaptive-command-authority'
import { requireAdaptiveMutationAccess } from './lib/adaptiveLearnAccess'
import { isLegacyTeachingAllowed } from './lib/learnV2TeachingLegacyGuard'
import type { VersionedTeachingTxGuard } from './lib/learnV2TeachingSlice4Guards'
import { queueAdaptiveArtifactDeletion } from './lib/learnAdaptiveArtifacts'

const RECEIPT_DETAIL_TTL_MS = 30 * 24 * 60 * 60 * 1000
const THREAD_DELETION_BATCH_SIZE = 8
const THREAD_DELETION_MAX_ATTEMPTS = 3
const THREAD_DELETION_RETRY_DELAYS_MS = [1_000, 5_000] as const

export const detachV2CanvasHistory = retentionMutation({
  args: { userId: v.string(), threadId: v.id('learningThreads'), table: v.union(v.literal('learnResponses'), v.literal('learnResponseSlots'), v.literal('learnAssessmentOpportunities')), cursor: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args): Promise<boolean> => {
    const thread = await ctx.db.get(args.threadId)
    if (!thread || thread.userId !== args.userId || !thread.learningVoidId || thread.deletionStartedAt === undefined
      || hasStoredPilotScope(thread) && await isRetiringPilot(ctx, { learningVoidId: thread.learningVoidId }, args.userId)) return false
    const page = await ctx.db.query(args.table).withIndex('by_userId_and_learningVoidId', q => q.eq('userId', args.userId).eq('learningVoidId', thread.learningVoidId)).paginate({ cursor: args.cursor ?? null, numItems: THREAD_DELETION_BATCH_SIZE })
    for (const row of page.page) {
      // Unfinished work retains its Canvas admission pins. Wrapper deletion
      // cannot turn it into a response admitted through Today instead.
      const retainedHistory = 'payloadDigest' in row || ('status' in row ? row.status !== 'open'
        : !['preparing', 'ready', 'test_open'].includes(row.phase))
      if (!retainedHistory) continue
      if (row.scopeKind === 'v2' && row.contextPins.kind === 'session' && row.contextPins.canvas?.threadId === thread._id) {
        await ctx.db.patch(row._id, { contextPins: { ...row.contextPins, canvas: undefined } })
      }
    }
    const nextTable = args.table === 'learnResponses' ? 'learnResponseSlots' : args.table === 'learnResponseSlots' ? 'learnAssessmentOpportunities' : null
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.learnAdaptiveCommands.detachV2CanvasHistory, { ...args, cursor: page.continueCursor })
      return false
    }
    if (nextTable) {
      const done: boolean = await ctx.runMutation(internal.learnAdaptiveCommands.detachV2CanvasHistory, { ...args, table: nextTable, cursor: undefined })
      return done
    }
    await ctx.db.patch(thread._id, { nextAction: { kind: 'deleted', label: '', reasonCode: 'canvas_history_detached', activityId: '' } })
    return true
  },
})

async function deleteOwnedThreadResponses(ctx: MutationCtx, userId: string, threadId: Id<'learningThreads'>) {
  for (const table of ['learnResponseBodies', 'learnResponseEvidenceLinks', 'learnResponseIntegrityEvents', 'learnResponseCommandReceipts', 'learnResponses', 'learnResponseSlots'] as const) {
    const references = await readMeasurementThreadDescendants(ctx, userId, threadId, table)
    for (const reference of references) {
      const row = await ctx.db.get(reference.id)
      if (!row || row.userId !== userId) continue
      if ('learningVoidId' in row && row.learningVoidId !== undefined) await ctx.db.patch(row._id, { threadId: undefined })
      else await ctx.db.delete(row._id)
    }
    if (references.length) return true
  }
  const exposures = await ctx.db.query('learnAssessmentExposures').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
  for (const exposure of exposures) await ctx.db.patch(exposure._id, { threadId: undefined, activityId: undefined })
  return exposures.length > 0
}

export type AdaptiveResult<T> =
  | { kind: 'ok', value: T, revision: number, receiptId: string }
  | { kind: 'conflict', code: 'stale_revision' | 'duplicate_key' | 'activity_boundary_changed', expectedRevision: number, actualRevision: number, authority: 'convex' }
  | { kind: 'denied' | 'blocked' | 'invalid', code: string, message: string, retryable: boolean }

type CommandInput<T> = {
  threadId: Id<'learningThreads'>
  expectedRevision: number
  idempotencyKey: string
  commandName: string
  payload: Record<string, unknown>
  ordinaryTargets?: PilotTarget[]
  teachingGuard?: VersionedTeachingTxGuard
  allowNoop?: boolean
  returnBlockedWhenDeleting?: boolean
  replayExpiredResult?: (ctx: MutationCtx, receipt: Doc<'learnActivityCommandReceipts'>, userId: string) => Promise<AdaptiveResult<T> | null>
  apply: (ctx: MutationCtx, thread: Doc<'learningThreads'>, userId: string, command: { idempotencyKeyHash: string }) => Promise<{ value: T, revision: number }>
}

export class AdaptiveCommandConflict extends Error {
  constructor(public readonly code: 'activity_boundary_changed', public readonly actualRevision: number) {
    super(code)
  }
}

export class AdaptiveCommandRejection extends Error {
  constructor(public readonly kind: 'blocked' | 'invalid', public readonly code: string, message: string) {
    super(message)
  }
}

export async function executeAdaptiveThreadCommand<T, Early = never>(ctx: MutationCtx, input: CommandInput<T>,
  beforeCommand?: (userId: string) => Promise<Early | null>): Promise<AdaptiveResult<T> | Early> {
  const userId = await requireAdaptiveMutationAccess(ctx)
  if (input.ordinaryTargets) await assertPilotGenerationAllowed(ctx, input.ordinaryTargets, userId)
  const early = await beforeCommand?.(userId)
  if (early !== null && early !== undefined) return early
  const prepared = await prepareAdaptiveCommand({
    userId, commandName: input.commandName, targetId: String(input.threadId), expectedRevision: input.expectedRevision,
    idempotencyKey: input.idempotencyKey, payload: input.payload,
  })
  const prior = await ctx.db.query('learnActivityCommandReceipts')
    .withIndex('by_userId_and_idempotencyKeyHash', q => q.eq('userId', userId).eq('idempotencyKeyHash', prepared.idempotencyKeyHash))
    .unique()
  if (prior) {
    const priorAllowed = input.teachingGuard
      ? input.teachingGuard.resolveContinue({ rawRefs: [prior.teachingExecutionRef], pilotAllows: !hasStoredPilotScope(prior), surface: 'canvas' }).allowed
      : isLegacyTeachingAllowed([prior.teachingExecutionRef], { surface: 'canvas' })
    if (!priorAllowed) return { kind: 'blocked', code: 'unavailable', message: 'Thread is unavailable', retryable: false }
    if (prior.requestFingerprint !== prepared.requestFingerprint) return { kind: 'conflict', code: 'duplicate_key', expectedRevision: input.expectedRevision, actualRevision: prior.targetRevision, authority: 'convex' }
    if (prior.resultRedactedAt !== undefined || prior.resultReference === null) {
      const durable = await input.replayExpiredResult?.(ctx, prior, userId)
      return durable ?? { kind: 'invalid', code: 'result_expired', message: 'The original command result has expired', retryable: false }
    }
    return JSON.parse(prior.resultReference) as AdaptiveResult<T>
  }
  const thread = await ctx.db.get(input.threadId)
  if (!thread || thread.userId !== userId) {
    if (input.teachingGuard) return { kind: 'blocked', code: 'unavailable', message: 'Thread is unavailable', retryable: false }
    throw new Error('Thread not found')
  }
  let receiptTeachingPatch: Record<string, unknown> = {}
  if (input.teachingGuard) {
    const threadDecision = input.teachingGuard.resolveContinue({
      rawRefs: [thread.teachingExecutionRef],
      pilotAllows: !hasStoredPilotScope(thread),
      surface: 'canvas',
    })
    if (!threadDecision.allowed) return { kind: 'blocked', code: 'unavailable', message: 'Thread is unavailable', retryable: false }
    receiptTeachingPatch = threadDecision.patch
  }
  else if (!isLegacyTeachingAllowed([thread.teachingExecutionRef], { surface: 'canvas' })) {
    return { kind: 'blocked', code: 'unavailable', message: 'Thread is unavailable', retryable: false }
  }
  const now = Date.now()
  const persistConflict = async (code: 'stale_revision' | 'activity_boundary_changed', actualRevision: number): Promise<AdaptiveResult<T>> => {
    const receiptId = await ctx.db.insert('learnActivityCommandReceipts', {
      userId, threadId: thread._id, idempotencyKeyHash: prepared.idempotencyKeyHash,
      requestFingerprint: prepared.requestFingerprint, commandName: input.commandName,
      targetRevision: input.expectedRevision, resultKind: 'conflict', resultReference: null,
      errorReference: boundedAdaptiveCommandReference({ code, actualRevision }),
      ...receiptTeachingPatch,
      createdAt: now, resultExpiresAt: now + RECEIPT_DETAIL_TTL_MS, redactionStatus: 'pending',
    })
    const result = { kind: 'conflict' as const, code, expectedRevision: input.expectedRevision, actualRevision, authority: 'convex' as const }
    await ctx.db.patch(receiptId, { resultReference: boundedAdaptiveCommandReference(result) })
    return result
  }
  const persistRejection = async (rejection: AdaptiveCommandRejection): Promise<AdaptiveResult<T>> => {
    const result = { kind: rejection.kind, code: rejection.code, message: rejection.message, retryable: false }
    await ctx.db.insert('learnActivityCommandReceipts', {
      userId, threadId: thread._id, idempotencyKeyHash: prepared.idempotencyKeyHash,
      requestFingerprint: prepared.requestFingerprint, commandName: input.commandName,
      targetRevision: input.expectedRevision, resultKind: rejection.kind,
      resultReference: boundedAdaptiveCommandReference(result), errorReference: boundedAdaptiveCommandReference({ code: rejection.code }),
      ...receiptTeachingPatch,
      createdAt: now, resultExpiresAt: now + RECEIPT_DETAIL_TTL_MS, redactionStatus: 'pending',
    })
    return result
  }
  if (thread.deletionStartedAt !== undefined) {
    if (input.returnBlockedWhenDeleting) return await persistRejection(new AdaptiveCommandRejection('blocked', 'thread_deleting', 'Thread deletion is in progress'))
    throw new Error('Thread deletion is in progress')
  }
  if (thread.revision !== input.expectedRevision) return await persistConflict('stale_revision', thread.revision)
  if ((thread.lifecycle === 'paused' || thread.lifecycle === 'ended')
    && ['continueStandaloneDiagnostic', 'submitStandaloneDiagnostic', 'commitActivityPlan', 'convertContributionToActivity',
      'submitCanvasResponse', 'saveArtifact', 'deleteArtifact', 'applyOverride'].includes(input.commandName)) {
    return await persistRejection(new AdaptiveCommandRejection('blocked', 'thread_not_active', 'Thread lifecycle does not accept this command'))
  }

  let committed: { value: T, revision: number }
  try {
    committed = await input.apply(ctx, thread, userId, { idempotencyKeyHash: prepared.idempotencyKeyHash })
  }
  catch (error) {
    if (error instanceof AdaptiveCommandConflict) return await persistConflict(error.code, error.actualRevision)
    if (error instanceof AdaptiveCommandRejection) return await persistRejection(error)
    throw error
  }
  const authoritativeThread = await ctx.db.get(thread._id)
  if (!authoritativeThread || authoritativeThread.userId !== userId || committed.revision < input.expectedRevision || (!input.allowNoop && committed.revision === input.expectedRevision) || authoritativeThread.revision !== committed.revision) {
    throw new Error('Adaptive command reported a non-authoritative revision')
  }
  if (hasStoredPilotScope(thread) && thread.currentActivityId && authoritativeThread.revision !== thread.revision)
    await recordPilotCanvasSurfaceLoss(ctx, userId, thread.currentActivityId, now)
  if (ownsTodayCanvasActivity(thread) && thread.revision !== committed.revision
    && !preservesLearnCanvasLifecycleBinding(thread, authoritativeThread)) await invalidateTodayAuthority(ctx, userId, [thread._id])
  const receiptId = await ctx.db.insert('learnActivityCommandReceipts', {
    userId, threadId: thread._id, idempotencyKeyHash: prepared.idempotencyKeyHash,
    requestFingerprint: prepared.requestFingerprint, commandName: input.commandName,
    targetRevision: input.expectedRevision, resultKind: 'ok', resultReference: null,
    errorReference: null, ...receiptTeachingPatch, createdAt: now, resultExpiresAt: now + RECEIPT_DETAIL_TTL_MS, redactionStatus: 'pending',
  })
  const result = { kind: 'ok' as const, value: committed.value, revision: committed.revision, receiptId: String(receiptId) }
  await ctx.db.patch(receiptId, { resultReference: boundedAdaptiveCommandReference(result) })
  return result
}

export const redactExpiredReceiptResults = internalMutation({
  args: { now: v.number() },
  handler: async (ctx, args) => {
    const expired = await ctx.db.query('learnActivityCommandReceipts')
      .withIndex('by_redactionStatus_and_resultExpiresAt', q => q.eq('redactionStatus', 'pending').lte('resultExpiresAt', args.now))
      .take(32)
    let redacted = 0
    for (const receipt of expired) {
      await ctx.db.patch(receipt._id, { resultReference: null, errorReference: null, resultRedactedAt: args.now, redactionStatus: 'redacted' })
      redacted++
    }
    return { scanned: expired.length, redacted }
  },
})

function ownsTodayCanvasActivity(thread: Doc<'learningThreads'>) {
  return thread.hasTodayAuthorities === true
}

async function markAdaptiveThreadDeleting(ctx: MutationCtx, thread: Doc<'learningThreads'>, now: number) {
  if (hasStoredPilotScope(thread) && thread.currentActivityId)
    await recordPilotCanvasSurfaceLoss(ctx, thread.userId, thread.currentActivityId, now)
  if (ownsTodayCanvasActivity(thread))
    await invalidateTodayAuthority(ctx, thread.userId, [thread._id], now)
  await ctx.db.patch(thread._id, { deletionStartedAt: now })
}

export async function deleteAdaptiveThreadAuthorityBatch(ctx: MutationCtx, job: Doc<'learnAdaptiveThreadDeletionJobs'>) {
  const { userId, threadId } = job
  const thread = await ctx.db.get(threadId)
  if (thread && thread.userId !== userId) throw new Error('Thread deletion authority mismatch')

  if (thread && thread.deletionStartedAt === undefined) await markAdaptiveThreadDeleting(ctx, thread, Date.now())
  if (thread?.hasLearnerBriefDependencies) {
    if (await invalidateLearnerBriefDependenciesBatch(ctx, userId, { kind: 'thread', id: threadId }, 'thread_dependency_deleted')) {
      await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
      return { phase: 'brief_dependencies' as const, deleted: 0, done: false, jobId: job._id }
    }
  }
  if (thread?.authorityKind === 'v2_mission' && thread.nextAction?.reasonCode !== 'canvas_history_detached') {
    const detached: boolean = await ctx.runMutation(internal.learnAdaptiveCommands.detachV2CanvasHistory, { userId, threadId, table: 'learnResponses' })
    if (!detached) return { phase: 'responses' as const, deleted: 0, done: false, waitingExternal: true, jobId: job._id }
  }
  if (await deleteOwnedThreadResponses(ctx, userId, threadId)) return { phase: 'responses' as const, deleted: 0, done: false, jobId: job._id }
  const contributions = await ctx.db.query('learningThreadContributions')
    .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', threadId))
    .take(THREAD_DELETION_BATCH_SIZE)
  if (contributions.length > 0) {
    for (const contribution of contributions) await ctx.db.delete(contribution._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'contributions' as const, deleted: contributions.length, done: false, jobId: job._id }
  }
  const proposals = await ctx.db.query('learningThreadPromotionProposals')
    .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', threadId))
    .take(THREAD_DELETION_BATCH_SIZE)
  if (proposals.length > 0) {
    for (const proposal of proposals) await ctx.db.delete(proposal._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'promotion_proposals' as const, deleted: proposals.length, done: false, jobId: job._id }
  }
  const artifacts = await ctx.db.query('learningThreadArtifacts')
    .withIndex('by_userId_and_threadId_and_updatedAt', q => q.eq('userId', userId).eq('threadId', threadId))
    .take(THREAD_DELETION_BATCH_SIZE)
  if (artifacts.length > 0) {
    let awaitingRemote = false
    for (const artifact of artifacts) if (!await queueAdaptiveArtifactDeletion(ctx, artifact)) awaitingRemote = true
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'artifacts' as const, deleted: artifacts.length, done: false, waitingExternal: awaitingRemote, jobId: job._id }
  }
  const preferences = await ctx.db.query('learningThreadPreferences')
    .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', threadId))
    .take(THREAD_DELETION_BATCH_SIZE)
  if (preferences.length > 0) {
    for (const preference of preferences) {
      if (preference.hasLearnerBriefDependencies) {
        if (await invalidateLearnerBriefDependenciesBatch(ctx, userId, { kind: 'preference', id: preference._id }, 'preference_dependency_changed')) {
          await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
          return { phase: 'brief_dependencies' as const, deleted: 0, done: false, jobId: job._id }
        }
      }
      await ctx.db.delete(preference._id)
    }
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'preferences' as const, deleted: preferences.length, done: false, jobId: job._id }
  }
  const overrides = await ctx.db.query('learnActivityOverrides').withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
  if (overrides.length > 0) {
    for (const override of overrides) await ctx.db.delete(override._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'overrides' as const, deleted: overrides.length, done: false, jobId: job._id }
  }
  const evidenceLinks = await ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
  if (evidenceLinks.length > 0) {
    for (const link of evidenceLinks) await ctx.db.delete(link._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'evidence_links' as const, deleted: evidenceLinks.length, done: false, jobId: job._id }
  }
  const decisions = await ctx.db.query('learnActivityDecisions')
    .withIndex('by_userId_and_threadId_and_createdAt', q => q.eq('userId', userId).eq('threadId', threadId))
    .take(THREAD_DELETION_BATCH_SIZE)
  if (decisions.length > 0) {
    for (const decision of decisions) await ctx.db.delete(decision._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'decisions' as const, deleted: decisions.length, done: false, jobId: job._id }
  }
  const events = await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
  if (events.length > 0) {
    for (const event of events) await ctx.db.delete(event._id)
    await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
    return { phase: 'events' as const, deleted: events.length, done: false, jobId: job._id }
  }

  if (thread) {
    const activities = await ctx.db.query('learningThreadActivities').withIndex('by_userId_and_threadId_and_boundaryOrdinal', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
    if (activities.length > 0) {
      for (const activity of activities) await ctx.db.delete(activity._id)
      await ctx.db.patch(job._id, { phase: 'children', updatedAt: Date.now() })
      return { phase: 'activities' as const, deleted: activities.length, done: false, jobId: job._id }
    }

    // Parent ownership and the first bounded receipt batch end atomically.
    const firstReceipts = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
    await releaseLearnPlanPin(ctx, thread.workPlanPinId, userId, { threadId, sessionOnly: true })
    await ctx.db.delete(threadId)
    for (const receipt of firstReceipts) await ctx.db.delete(receipt._id)
    const remaining = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).first()
    if (remaining) {
      await ctx.db.patch(job._id, { phase: 'receipts', updatedAt: Date.now() })
      return { phase: 'parent_and_receipts' as const, deleted: firstReceipts.length + 1, done: false, jobId: job._id }
    }
    await ctx.db.delete(job._id)
    return { phase: 'parent_and_receipts' as const, deleted: firstReceipts.length + 1, done: true, jobId: job._id }
  }

  const receipts = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).take(THREAD_DELETION_BATCH_SIZE)
  for (const receipt of receipts) await ctx.db.delete(receipt._id)
  const remaining = await ctx.db.query('learnActivityCommandReceipts').withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId)).first()
  if (remaining) {
    await ctx.db.patch(job._id, { phase: 'receipts', updatedAt: Date.now() })
    return { phase: 'receipts' as const, deleted: receipts.length, done: false, jobId: job._id }
  }
  await ctx.db.delete(job._id)
  return { phase: 'receipts' as const, deleted: receipts.length, done: true, jobId: job._id }
}

export async function initiateAdaptiveThreadDeletion(ctx: MutationCtx, userId: string, threadId: Id<'learningThreads'>) {
  const existing = await ctx.db.query('learnAdaptiveThreadDeletionJobs')
    .withIndex('by_userId_and_threadId', q => q.eq('userId', userId).eq('threadId', threadId))
    .unique()
  const thread = await ctx.db.get(threadId)
  if (!thread || thread.userId !== userId) throw new Error('Thread not found')
  if (thread.learningVoidId && hasStoredPilotScope(thread) && await isRetiringPilot(ctx, { learningVoidId: thread.learningVoidId }, userId)) throw new Error('Thread not found')
  if (existing) {
    if (existing.status === 'failed') {
      await ctx.db.patch(existing._id, { status: 'queued', attempts: 0, terminalReason: undefined, updatedAt: Date.now() })
      await ctx.scheduler.runAfter(0, internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: existing._id })
      return { jobId: existing._id, status: 'queued' as const }
    }
    return { jobId: existing._id, status: existing.status }
  }
  const now = Date.now()
  ctx = await withStoredPilotMembership(ctx, thread)
  const jobId = await ctx.db.insert('learnAdaptiveThreadDeletionJobs', {
    userId, threadId: thread._id, phase: 'children', status: 'queued', attempts: 0, createdAt: now, updatedAt: now,
  })
  await markAdaptiveThreadDeleting(ctx, thread, now)
  await releaseLearnPlanPin(ctx, thread.workPlanPinId, userId, { threadId: thread._id, sessionOnly: true })
  await ctx.scheduler.runAfter(0, internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId })
  return { jobId, status: 'queued' as const }
}

export const runThreadDeletionJob = retentionMutation({
  args: { jobId: v.id('learnAdaptiveThreadDeletionJobs') },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId)
    if (!job) return { state: 'complete' as const }
    if (hasStoredPilotScope(job)) {
      const marker = await pilotMarkerForMember(ctx, job.userId, { table: 'learnAdaptiveThreadDeletionJobs', id: job._id })
      if (!marker || marker.retirement) return { state: 'queued' as const, phase: job.phase }
    }
    if (job.status === 'failed') return { state: 'failed' as const, attempts: job.attempts }

    try {
      await ctx.db.patch(job._id, { status: 'running', updatedAt: Date.now() })
      const result = await deleteAdaptiveThreadAuthorityBatch(ctx, job)
      const remainingJob = await ctx.db.get(job._id)
      if (!remainingJob || result.done) return { state: 'complete' as const }

      await ctx.db.patch(job._id, { status: 'queued', attempts: 0, terminalReason: undefined, updatedAt: Date.now() })
      await ctx.scheduler.runAfter('waitingExternal' in result && result.waitingExternal ? 60_000 : 0,
        internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: job._id })
      return { state: 'queued' as const, phase: result.phase }
    }
    catch (error) {
      const attempts = job.attempts + 1
      const terminalReason = error instanceof Error && error.message === 'Thread deletion authority mismatch'
        ? 'authority_mismatch' as const
        : 'batch_failed' as const
      if (attempts >= THREAD_DELETION_MAX_ATTEMPTS) {
        await ctx.db.patch(job._id, { status: 'failed', attempts, terminalReason, updatedAt: Date.now() })
        return { state: 'failed' as const, attempts, terminalReason }
      }
      const retryAfterMs = THREAD_DELETION_RETRY_DELAYS_MS[attempts - 1] ?? THREAD_DELETION_RETRY_DELAYS_MS.at(-1)!
      await ctx.db.patch(job._id, { status: 'retrying', attempts, terminalReason, updatedAt: Date.now() })
      await ctx.scheduler.runAfter(retryAfterMs, internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: job._id })
      return { state: 'retrying' as const, attempts, retryAfterMs }
    }
  },
})
