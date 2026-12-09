import { v } from 'convex/values'
import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  LearnAccessError,
  LearnInputValidationError,
} from '../../shared/learn-v2-errors'
import {
  sha256LearnDigest,
  type LearnV2BriefStaleReason,
} from '../../shared/learn-v2-learner-brief'
import {
  LEARN_EXPLICIT_PREFERENCE_KEYS,
  LEARN_LEARNER_MODEL_LIMITS,
  learnExplicitPaceValidator,
  learnExplicitPreferenceKeyValidator,
  learnExplicitPreferenceSchema,
  learnExplicitPreferenceStateValidator,
  type LearnExplicitPace,
  type LearnExplicitPreferenceKey,
  type LearnExplicitPreferenceState,
} from '../../shared/learn-v2-learner-model'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { hasLearnV2Access } from './learnV2Access'
import {
  assertOwnerIdentityMatchInTx,
  isLearnerModelFeatureEnabled,
} from './learnV2LearnerModelIngestion'
import {
  drainLearnerModelRebuildBatchInTx,
  isAuthorityFenceActive,
} from './learnV2LearnerModelReplay'

export const LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE = Object.freeze({
  version: LEARN_V2_LEARNER_MODEL_VERSION,
  status: 'disabled' as const,
  reasonCodes: ['disabled' as const],
})

export const learnerModelControlsDisabledResponseValidator = v.object({
  version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  status: v.literal('disabled'),
  reasonCodes: v.array(v.literal('disabled')),
})

export const learnerModelControlDrainStageValidator = v.union(
  v.literal('brief_snapshots'),
  v.literal('brief_dependencies'),
  v.literal('projections'),
)
export type LearnerModelControlDrainStage = 'brief_snapshots' | 'brief_dependencies' | 'projections'

export const learnerModelBriefInvalidationReasonValidator = v.union(
  v.literal('preference_dependency_changed'),
  v.literal('authority_changed'),
)
export type LearnerModelBriefInvalidationReason = 'preference_dependency_changed' | 'authority_changed'

export const preferenceProvenanceSourceValidator = v.union(
  v.literal('thread_override'),
  v.literal('owner_profile'),
  v.literal('disabled_by_thread'),
  v.literal('none'),
)
export type PreferenceProvenanceSource =
  | 'thread_override'
  | 'owner_profile'
  | 'disabled_by_thread'
  | 'none'

const BATCH_SIZE = LEARN_PHASE_E_CLEANUP_BATCH_SIZE
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u
const REASON_CODE_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const MAX_IDEMPOTENCY_KEY_CODE_UNITS = 128

export function normalizeModelControlReasonCode(value: string | undefined, fallback: string): string {
  const code = (value ?? fallback).trim()
  if (!REASON_CODE_RE.test(code)) {
    throw new LearnInputValidationError('Invalid reasonCode format')
  }
  return code
}

export function normalizeModelIdempotencyKey(value: string): string {
  if (CONTROL_CHARS_RE.test(value)) {
    throw new LearnInputValidationError('idempotencyKey contains prohibited control or format characters')
  }
  const normalized = value.trim()
  if (normalized.length === 0) {
    throw new LearnInputValidationError('idempotencyKey must not be blank')
  }
  if (normalized.length > MAX_IDEMPOTENCY_KEY_CODE_UNITS) {
    throw new LearnInputValidationError(`idempotencyKey exceeds ${MAX_IDEMPOTENCY_KEY_CODE_UNITS} code units`)
  }
  return normalized
}

export function assertExpectedRevisionInt(value: number, field: string, min = 0): void {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new LearnInputValidationError(`${field} must be an integer >= ${min}`)
  }
}

export async function assertLiveOwnerInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<Doc<'users'>> {
  await assertOwnerIdentityMatchInTx(ctx, userId)
  if (await hasAccountDeletionTombstone(ctx, userId)) {
    throw new LearnAccessError('Account deletion is in progress')
  }
  if (!(await hasLearnV2Access(ctx, userId))) {
    throw new LearnAccessError('Learn V2 access denied')
  }
  const owner = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!owner) {
    throw new LearnAccessError('Authenticated owner not found')
  }
  return owner
}

export async function stampOwnerHasLearnerModelRecordsInTx(
  ctx: MutationCtx,
  owner: Doc<'users'>,
): Promise<void> {
  if (owner.hasLearnerModelRecords !== true) {
    await ctx.db.patch(owner._id, { hasLearnerModelRecords: true })
  }
}

export async function checkModelCommandIdempotencyInTx(
  ctx: MutationCtx,
  userId: string,
  idempotencyKey: string,
  requestDigest: string,
): Promise<{
  readonly idempotencyKeyHash: string
  readonly replayEvent: Doc<'learnLearnerModelEvents'> | null
}> {
  const normalizedKey = normalizeModelIdempotencyKey(idempotencyKey)
  const idempotencyKeyHash = sha256LearnDigest(normalizedKey)
  const existing = await ctx.db
    .query('learnLearnerModelEvents')
    .withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', userId).eq('idempotencyKeyHash', idempotencyKeyHash),
    )
    .take(2)

  if (existing.length === 0) {
    return { idempotencyKeyHash, replayEvent: null }
  }

  for (const event of existing) {
    if (event.requestDigest !== requestDigest) {
      throw new LearnInputValidationError('Idempotency key conflict: request payload does not match original command')
    }
  }

  return { idempotencyKeyHash, replayEvent: existing[0]! }
}

export async function ensureControlModelStateInTx(
  ctx: MutationCtx,
  userId: string,
  owner: Doc<'users'>,
  now: number,
  initialEnabled = true,
): Promise<{ readonly state: Doc<'learnLearnerModelState'>, readonly created: boolean }> {
  const existing = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (existing) {
    await stampOwnerHasLearnerModelRecordsInTx(ctx, owner)
    return { state: existing, created: false }
  }

  const stateId = await ctx.db.insert('learnLearnerModelState', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    enabled: initialEnabled,
    useEpoch: 1,
    knowledgeResetEpoch: 0,
    supportResetEpoch: 0,
    invalidationEpoch: 0,
    appliedInvalidationEpoch: 0,
    stateRevision: 0,
    lastEventSequence: 0,
    ...(initialEnabled ? {} : { disabledAtUtcMs: now }),
    createdAt: now,
    updatedAt: now,
  })
  await stampOwnerHasLearnerModelRecordsInTx(ctx, owner)
  const created = (await ctx.db.get(stateId))!
  return { state: created, created: true }
}

export async function ownerHasAnyProjectionsInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<boolean> {
  const rows = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(1)
  return rows.length > 0
}

function isModelContextBriefSnapshot(snapshot: Doc<'learnLearnerBriefSnapshots'>): boolean {
  return snapshot.modelContextVersion !== undefined || snapshot.modelContextDigest !== undefined
}

async function invalidateSingleFrozenBriefSnapshotBoundedInTx(
  ctx: MutationCtx,
  userId: string,
  snapshot: Doc<'learnLearnerBriefSnapshots'>,
  reason: LearnV2BriefStaleReason,
  now: number,
): Promise<{ readonly invalidated: boolean, readonly hasMoreBriefDeps: boolean }> {
  if (snapshot.userId !== userId || snapshot.status !== 'frozen') {
    return { invalidated: false, hasMoreBriefDeps: false }
  }
  await ctx.db.patch(snapshot._id, {
    status: 'invalidated',
    invalidationReason: reason,
    invalidatedAt: snapshot.invalidatedAt ?? now,
    updatedAt: now,
  })

  const briefDeps = await ctx.db
    .query('learnLearnerBriefDependencies')
    .withIndex('by_userId_and_briefSnapshotId', q =>
      q.eq('userId', userId).eq('briefSnapshotId', snapshot._id),
    )
    .take(BATCH_SIZE + 1)
  const hasMoreBriefDeps = briefDeps.length > BATCH_SIZE
  for (const briefDep of briefDeps.slice(0, BATCH_SIZE)) {
    if (briefDep.invalidatedAt === undefined) {
      await ctx.db.patch(briefDep._id, {
        invalidatedAt: now,
        invalidationReason: reason,
      })
    }
  }

  if (snapshot.generationJobId) {
    const job = await ctx.db.get(snapshot.generationJobId)
    if (job && job.userId === userId && (job.status === 'queued' || job.status === 'leased')) {
      await ctx.db.patch(job._id, {
        status: 'blocked',
        leaseToken: undefined,
        leaseExpiresAt: undefined,
        terminalReason: 'stale_brief_input',
        revision: job.revision + 1,
        updatedAt: now,
      })
    }
  }

  return { invalidated: true, hasMoreBriefDeps }
}

export async function invalidateAffectedFutureBriefsBatchInTx(
  ctx: MutationCtx,
  userId: string,
  reason: LearnerModelBriefInvalidationReason,
  now: number,
): Promise<{
  readonly invalidatedBriefSnapshots: number
  readonly hasMoreBriefSnapshots: boolean
  readonly pendingBriefDepSnapshotIds: Id<'learnLearnerBriefSnapshots'>[]
}> {
  // Read bounded page BEFORE mutating any snapshot.status so no cursor shifts mid-iteration.
  const frozenSnapshots = await ctx.db
    .query('learnLearnerBriefSnapshots')
    .withIndex('by_userId_and_status', q => q.eq('userId', userId).eq('status', 'frozen'))
    .take(BATCH_SIZE + 1)

  const hasMoreBriefSnapshots = frozenSnapshots.length > BATCH_SIZE
  let invalidatedBriefSnapshots = 0
  const pendingBriefDepSnapshotIds: Id<'learnLearnerBriefSnapshots'>[] = []

  for (const snapshot of frozenSnapshots.slice(0, BATCH_SIZE)) {
    if (snapshot.createdAt > now || !isModelContextBriefSnapshot(snapshot)) continue
    const result = await invalidateSingleFrozenBriefSnapshotBoundedInTx(ctx, userId, snapshot, reason, now)
    if (result.invalidated) invalidatedBriefSnapshots++
    if (result.hasMoreBriefDeps) pendingBriefDepSnapshotIds.push(snapshot._id)
  }

  return {
    invalidatedBriefSnapshots,
    hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds,
  }
}

export async function scheduleLearnerModelControlDrainInTx(
  ctx: MutationCtx,
  input: {
    userId: string
    stateId: Id<'learnLearnerModelState'>
    targetInvalidationEpoch: number
    briefInvalidationReason: LearnerModelBriefInvalidationReason
    hasMoreBriefSnapshots: boolean
    pendingBriefDepSnapshotIds: readonly Id<'learnLearnerBriefSnapshots'>[]
    drainProjections: boolean
    now: number
  },
): Promise<boolean> {
  const firstStage: LearnerModelControlDrainStage | null = input.hasMoreBriefSnapshots
    ? 'brief_snapshots'
    : input.pendingBriefDepSnapshotIds.length > 0
      ? 'brief_dependencies'
      : input.drainProjections
        ? 'projections'
        : null

  if (firstStage === null) {
    return false
  }

  await ctx.scheduler.runAfter(0, internal.learnV2LearnerModelControls.drainLearnerModelControlBatch, {
    userId: input.userId,
    stateId: input.stateId,
    targetInvalidationEpoch: input.targetInvalidationEpoch,
    stage: firstStage,
    briefInvalidationReason: input.briefInvalidationReason,
    cursor: null,
    pendingBriefDepSnapshotIds: [...input.pendingBriefDepSnapshotIds],
    drainProjections: input.drainProjections,
    now: input.now,
  })
  return true
}

export type DrainLearnerModelControlBatchInput = Readonly<{
  userId: string
  stateId: Id<'learnLearnerModelState'>
  targetInvalidationEpoch: number
  stage: LearnerModelControlDrainStage
  briefInvalidationReason: LearnerModelBriefInvalidationReason
  cursor: string | null
  pendingBriefDepSnapshotIds: readonly Id<'learnLearnerBriefSnapshots'>[]
  resumeBriefSnapshotsCursor?: string | null
  drainProjections: boolean
  now: number
}>

export type DrainLearnerModelControlBatchResult = Readonly<{
  done: boolean
  patched: number
  scheduledNext: boolean
}>

/**
 * Bounded resumable continuation for Learner Model control invalidations and
 * fenced projection rebuilds. Uses at most one `.paginate()` call per
 * invocation over an immutable index key (`by_userId` or
 * `by_userId_and_briefSnapshotId`) and delegates projection rebuilds to E9's
 * `drainLearnerModelRebuildBatchInTx`.
 */
export async function drainLearnerModelControlBatchInTx(
  ctx: MutationCtx,
  input: DrainLearnerModelControlBatchInput,
): Promise<DrainLearnerModelControlBatchResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { done: true, patched: 0, scheduledNext: false }
  }
  if (await hasAccountDeletionTombstone(ctx, input.userId)) {
    return { done: true, patched: 0, scheduledNext: false }
  }
  const state = await ctx.db.get(input.stateId)
  if (!state || state.userId !== input.userId) {
    return { done: true, patched: 0, scheduledNext: false }
  }

  const scheduleNext = async (next: {
    stage: LearnerModelControlDrainStage
    cursor: string | null
    pendingBriefDepSnapshotIds: readonly Id<'learnLearnerBriefSnapshots'>[]
    resumeBriefSnapshotsCursor?: string | null
  }): Promise<boolean> => {
    await ctx.scheduler.runAfter(0, internal.learnV2LearnerModelControls.drainLearnerModelControlBatch, {
      userId: input.userId,
      stateId: input.stateId,
      targetInvalidationEpoch: input.targetInvalidationEpoch,
      stage: next.stage,
      briefInvalidationReason: input.briefInvalidationReason,
      cursor: next.cursor,
      pendingBriefDepSnapshotIds: [...next.pendingBriefDepSnapshotIds],
      ...(next.resumeBriefSnapshotsCursor !== undefined
        ? { resumeBriefSnapshotsCursor: next.resumeBriefSnapshotsCursor }
        : {}),
      drainProjections: input.drainProjections,
      now: input.now,
    })
    return true
  }

  let patched = 0

  if (input.stage === 'brief_snapshots') {
    const page = await ctx.db
      .query('learnLearnerBriefSnapshots')
      .withIndex('by_userId', q => q.eq('userId', input.userId))
      .paginate({ numItems: BATCH_SIZE, cursor: input.cursor })

    const nextPending = new Set<Id<'learnLearnerBriefSnapshots'>>(input.pendingBriefDepSnapshotIds)
    for (const snapshot of page.page) {
      if (snapshot.status !== 'frozen' || snapshot.createdAt > input.now || !isModelContextBriefSnapshot(snapshot)) {
        continue
      }
      const result = await invalidateSingleFrozenBriefSnapshotBoundedInTx(
        ctx,
        input.userId,
        snapshot,
        input.briefInvalidationReason,
        input.now,
      )
      if (result.invalidated) patched++
      if (result.hasMoreBriefDeps) nextPending.add(snapshot._id)
    }

    if (!page.isDone) {
      if (nextPending.size >= BATCH_SIZE) {
        const scheduledNext = await scheduleNext({
          stage: 'brief_dependencies',
          cursor: null,
          pendingBriefDepSnapshotIds: [...nextPending],
          resumeBriefSnapshotsCursor: page.continueCursor,
        })
        return { done: false, patched, scheduledNext }
      }
      const scheduledNext = await scheduleNext({
        stage: 'brief_snapshots',
        cursor: page.continueCursor,
        pendingBriefDepSnapshotIds: [...nextPending],
      })
      return { done: false, patched, scheduledNext }
    }

    if (nextPending.size > 0) {
      const scheduledNext = await scheduleNext({
        stage: 'brief_dependencies',
        cursor: null,
        pendingBriefDepSnapshotIds: [...nextPending],
      })
      return { done: false, patched, scheduledNext }
    }

    if (input.drainProjections) {
      const scheduledNext = await scheduleNext({
        stage: 'projections',
        cursor: null,
        pendingBriefDepSnapshotIds: [],
      })
      return { done: false, patched, scheduledNext }
    }

    return { done: true, patched, scheduledNext: false }
  }

  if (input.stage === 'brief_dependencies') {
    const [activeSnapshotId, ...remainingSnapshotIds] = input.pendingBriefDepSnapshotIds
    if (!activeSnapshotId) {
      if (input.resumeBriefSnapshotsCursor !== undefined && input.resumeBriefSnapshotsCursor !== null) {
        const scheduledNext = await scheduleNext({
          stage: 'brief_snapshots',
          cursor: input.resumeBriefSnapshotsCursor,
          pendingBriefDepSnapshotIds: [],
        })
        return { done: false, patched, scheduledNext }
      }
      if (input.drainProjections) {
        const scheduledNext = await scheduleNext({
          stage: 'projections',
          cursor: null,
          pendingBriefDepSnapshotIds: [],
        })
        return { done: false, patched, scheduledNext }
      }
      return { done: true, patched, scheduledNext: false }
    }

    const page = await ctx.db
      .query('learnLearnerBriefDependencies')
      .withIndex('by_userId_and_briefSnapshotId', q =>
        q.eq('userId', input.userId).eq('briefSnapshotId', activeSnapshotId),
      )
      .paginate({ numItems: BATCH_SIZE, cursor: input.cursor })

    for (const dep of page.page) {
      if (dep.invalidatedAt !== undefined) continue
      await ctx.db.patch(dep._id, {
        invalidatedAt: input.now,
        invalidationReason: input.briefInvalidationReason,
      })
      patched++
    }

    if (!page.isDone) {
      const scheduledNext = await scheduleNext({
        stage: 'brief_dependencies',
        cursor: page.continueCursor,
        pendingBriefDepSnapshotIds: input.pendingBriefDepSnapshotIds,
        resumeBriefSnapshotsCursor: input.resumeBriefSnapshotsCursor,
      })
      return { done: false, patched, scheduledNext }
    }

    if (remainingSnapshotIds.length > 0) {
      const scheduledNext = await scheduleNext({
        stage: 'brief_dependencies',
        cursor: null,
        pendingBriefDepSnapshotIds: remainingSnapshotIds,
        resumeBriefSnapshotsCursor: input.resumeBriefSnapshotsCursor,
      })
      return { done: false, patched, scheduledNext }
    }

    if (input.resumeBriefSnapshotsCursor !== undefined && input.resumeBriefSnapshotsCursor !== null) {
      const scheduledNext = await scheduleNext({
        stage: 'brief_snapshots',
        cursor: input.resumeBriefSnapshotsCursor,
        pendingBriefDepSnapshotIds: [],
      })
      return { done: false, patched, scheduledNext }
    }

    if (input.drainProjections) {
      const scheduledNext = await scheduleNext({
        stage: 'projections',
        cursor: null,
        pendingBriefDepSnapshotIds: [],
      })
      return { done: false, patched, scheduledNext }
    }

    return { done: true, patched, scheduledNext: false }
  }

  // Stage: 'projections'
  if (state.invalidationEpoch !== input.targetInvalidationEpoch) {
    return { done: true, patched: 0, scheduledNext: false }
  }
  const drainNow = Math.max(input.now, Date.now())
  const drained = await drainLearnerModelRebuildBatchInTx(ctx, input.userId, {
    batchSize: BATCH_SIZE,
    completeFenceWhenDone: true,
    asOfUtcMs: drainNow,
    now: drainNow,
  })
  if (drained.status !== 'drained') {
    return { done: true, patched: 0, scheduledNext: false }
  }
  patched = drained.rebuiltCount
  if (drained.hasMore && drained.invalidationEpoch === input.targetInvalidationEpoch) {
    const scheduledNext = await scheduleNext({
      stage: 'projections',
      cursor: null,
      pendingBriefDepSnapshotIds: [],
    })
    return { done: false, patched, scheduledNext }
  }
  return { done: true, patched, scheduledNext: false }
}

// ============================================================================
// Explicit Preferences (Layer 3) — Validation, Sanitization & Mutations (#474)
// ============================================================================

export function sanitizeExampleInterests(raw: readonly string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new LearnInputValidationError('example_interests must include between 1 and 3 non-empty strings')
  }
  if (raw.length > LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests) {
    throw new LearnInputValidationError(
      `example_interests cannot exceed ${LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests} items`,
    )
  }

  const seenLower = new Set<string>()
  const sanitized: string[] = []

  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx]!
    if (typeof item !== 'string') {
      throw new LearnInputValidationError(`example_interests[${idx}] must be a string`)
    }
    if (CONTROL_CHARS_RE.test(item)) {
      throw new LearnInputValidationError(`example_interests[${idx}] contains prohibited control or format characters`)
    }
    const normalized = item.trim().replace(/\s+/gu, ' ')
    if (normalized.length === 0) {
      throw new LearnInputValidationError(`example_interests[${idx}] must not be blank`)
    }
    if (normalized.length > LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits) {
      throw new LearnInputValidationError(
        `example_interests[${idx}] exceeds ${LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits} UTF-16 code units`,
      )
    }
    const dedupKey = normalized.toLowerCase()
    if (!seenLower.has(dedupKey)) {
      seenLower.add(dedupKey)
      sanitized.push(normalized)
    }
  }

  if (sanitized.length === 0) {
    throw new LearnInputValidationError('example_interests must include at least 1 non-empty string')
  }
  return sanitized
}

export type SetExplicitPreferenceInput = Readonly<{
  key: LearnExplicitPreferenceKey
  cataloguePreferenceId?: string
  paceValue?: LearnExplicitPace
  exampleInterests?: readonly string[]
  expectedRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

type ValidatedPreferenceValue =
  | { readonly key: 'representation' | 'practice_style', readonly cataloguePreferenceId: string, readonly valueDigest: string }
  | { readonly key: 'pace', readonly paceValue: LearnExplicitPace, readonly valueDigest: string }
  | { readonly key: 'example_interests', readonly exampleInterests: readonly string[], readonly valueDigest: string }

export function validateExplicitPreferenceInput(input: {
  key: LearnExplicitPreferenceKey
  cataloguePreferenceId?: string
  paceValue?: LearnExplicitPace
  exampleInterests?: readonly string[]
}): ValidatedPreferenceValue {
  if (input.key === 'representation' || input.key === 'practice_style') {
    if (input.paceValue !== undefined || input.exampleInterests !== undefined) {
      throw new LearnInputValidationError(`Preference key '${input.key}' only accepts cataloguePreferenceId`)
    }
    if (typeof input.cataloguePreferenceId !== 'string') {
      throw new LearnInputValidationError(`Preference key '${input.key}' requires cataloguePreferenceId`)
    }
    if (CONTROL_CHARS_RE.test(input.cataloguePreferenceId)) {
      throw new LearnInputValidationError('cataloguePreferenceId contains prohibited control or format characters')
    }
    const trimmed = input.cataloguePreferenceId.trim()
    const parsed = learnExplicitPreferenceSchema.safeParse({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: input.key,
      state: 'active',
      cataloguePreferenceId: trimmed,
      revision: 1,
    })
    if (!parsed.success) {
      throw new LearnInputValidationError(`Invalid cataloguePreferenceId for '${input.key}'`)
    }
    return {
      key: input.key,
      cataloguePreferenceId: trimmed,
      valueDigest: sha256LearnDigest({
        policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
        key: input.key,
        cataloguePreferenceId: trimmed,
      }),
    }
  }

  if (input.key === 'pace') {
    if (input.cataloguePreferenceId !== undefined || input.exampleInterests !== undefined) {
      throw new LearnInputValidationError("Preference key 'pace' only accepts paceValue")
    }
    const parsed = learnExplicitPreferenceSchema.safeParse({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: 'pace',
      state: 'active',
      paceValue: input.paceValue,
      revision: 1,
    })
    if (!parsed.success || !input.paceValue) {
      throw new LearnInputValidationError("Invalid paceValue: expected 'shorter_steps', 'standard', or 'more_detail'")
    }
    return {
      key: 'pace',
      paceValue: input.paceValue,
      valueDigest: sha256LearnDigest({
        policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
        key: 'pace',
        paceValue: input.paceValue,
      }),
    }
  }

  if (input.cataloguePreferenceId !== undefined || input.paceValue !== undefined) {
    throw new LearnInputValidationError("Preference key 'example_interests' only accepts exampleInterests")
  }
  if (!input.exampleInterests) {
    throw new LearnInputValidationError("Preference key 'example_interests' requires exampleInterests")
  }
  const sanitized = sanitizeExampleInterests(input.exampleInterests)
  const parsed = learnExplicitPreferenceSchema.safeParse({
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    key: 'example_interests',
    state: 'active',
    exampleInterests: sanitized,
    revision: 1,
  })
  if (!parsed.success) {
    throw new LearnInputValidationError('Invalid exampleInterests value')
  }
  return {
    key: 'example_interests',
    exampleInterests: sanitized,
    valueDigest: sha256LearnDigest({
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: 'example_interests',
      exampleInterests: sanitized,
    }),
  }
}

export const preferenceCommandReceiptValidator = v.object({
  eventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  eventKind: v.union(
    v.literal('preference_set'),
    v.literal('preference_disabled'),
    v.literal('preference_cleared'),
  ),
  key: learnExplicitPreferenceKeyValidator,
  state: v.union(learnExplicitPreferenceStateValidator, v.literal('cleared')),
  preferenceRevision: v.number(),
  stateRevision: v.number(),
  invalidationEpoch: v.number(),
  reasonCode: v.string(),
  invalidatedBriefSnapshots: v.number(),
  continuationScheduled: v.boolean(),
  createdAt: v.number(),
  replayed: v.boolean(),
})

export type PreferenceCommandReceipt = Readonly<{
  eventId: Id<'learnLearnerModelEvents'>
  sequence: number
  eventKind: 'preference_set' | 'preference_disabled' | 'preference_cleared'
  key: LearnExplicitPreferenceKey
  state: LearnExplicitPreferenceState | 'cleared'
  preferenceRevision: number
  stateRevision: number
  invalidationEpoch: number
  reasonCode: string
  invalidatedBriefSnapshots: number
  continuationScheduled: boolean
  createdAt: number
  replayed: boolean
}>

export async function setExplicitPreferenceInTx(
  ctx: MutationCtx,
  userId: string,
  input: SetExplicitPreferenceInput,
): Promise<PreferenceCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedRevision, 'expectedRevision', 0)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_preference_set')
  const validated = validateExplicitPreferenceInput({
    key: input.key,
    cataloguePreferenceId: input.cataloguePreferenceId,
    paceValue: input.paceValue,
    exampleInterests: input.exampleInterests,
  })

  const requestDigest = sha256LearnDigest({
    op: 'setPreference',
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    key: input.key,
    valueDigest: validated.valueDigest,
    expectedRevision: input.expectedRevision,
    reasonCode,
  })

  const idempotency = await checkModelCommandIdempotencyInTx(
    ctx,
    userId,
    input.idempotencyKey,
    requestDigest,
  )
  if (idempotency.replayEvent) {
    const state = await ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first()
    return {
      eventId: idempotency.replayEvent._id,
      sequence: idempotency.replayEvent.sequence,
      eventKind: 'preference_set',
      key: input.key,
      state: 'active',
      preferenceRevision: idempotency.replayEvent.targetRevision ?? (input.expectedRevision + 1),
      stateRevision: state?.stateRevision ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingPref = await ctx.db
    .query('learnLearnerModelPreferences')
    .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', input.key))
    .first()
  const currentRevision = existingPref?.revision ?? 0
  if (currentRevision !== input.expectedRevision) {
    throw new LearnInputValidationError(
      `Optimistic preference revision conflict for '${input.key}': expected ${input.expectedRevision}, found ${currentRevision}`,
    )
  }

  const now = input.now ?? Date.now()
  const nextRevision = currentRevision + 1
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)

  const valuePatch = validated.key === 'pace'
    ? { cataloguePreferenceId: undefined, paceValue: validated.paceValue, exampleInterests: undefined }
    : validated.key === 'example_interests'
      ? { cataloguePreferenceId: undefined, paceValue: undefined, exampleInterests: [...validated.exampleInterests] }
      : { cataloguePreferenceId: validated.cataloguePreferenceId, paceValue: undefined, exampleInterests: undefined }

  if (existingPref) {
    await ctx.db.patch(existingPref._id, {
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      state: 'active',
      revision: nextRevision,
      ...valuePatch,
      valueDigest: validated.valueDigest,
      updatedAt: now,
    })
  } else {
    await ctx.db.insert('learnLearnerModelPreferences', {
      userId,
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      key: input.key,
      state: 'active',
      revision: nextRevision,
      ...(validated.key === 'pace' ? { paceValue: validated.paceValue } : {}),
      ...(validated.key === 'example_interests' ? { exampleInterests: [...validated.exampleInterests] } : {}),
      ...(validated.key === 'representation' || validated.key === 'practice_style'
        ? { cataloguePreferenceId: validated.cataloguePreferenceId }
        : {}),
      valueDigest: validated.valueDigest,
      createdAt: now,
      updatedAt: now,
    })
  }

  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  await ctx.db.patch(state._id, {
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  // Append metadata-only audit event — NEVER persist preference text or values.
  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'preference_set',
    actor: 'owner',
    reasonCode,
    targetRevision: nextRevision,
    preferenceKey: input.key,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'preference_dependency_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'preference_dependency_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind: 'preference_set',
    key: input.key,
    state: 'active',
    preferenceRevision: nextRevision,
    stateRevision: nextStateRevision,
    invalidationEpoch: nextInvalidationEpoch,
    reasonCode,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

export type DisableExplicitPreferenceInput = Readonly<{
  key: LearnExplicitPreferenceKey
  expectedRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

/**
 * Marks a saved owner preference `state: 'disabled'` while strictly preserving
 * its saved value (`cataloguePreferenceId`, `paceValue`, or `exampleInterests`)
 * so it is excluded from teaching and Briefs until re-enabled or edited.
 */
export async function disableExplicitPreferenceInTx(
  ctx: MutationCtx,
  userId: string,
  input: DisableExplicitPreferenceInput,
): Promise<PreferenceCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedRevision, 'expectedRevision', 1)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_preference_disabled')

  const requestDigest = sha256LearnDigest({
    op: 'disablePreference',
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    key: input.key,
    expectedRevision: input.expectedRevision,
    reasonCode,
  })

  const idempotency = await checkModelCommandIdempotencyInTx(
    ctx,
    userId,
    input.idempotencyKey,
    requestDigest,
  )
  if (idempotency.replayEvent) {
    const state = await ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first()
    return {
      eventId: idempotency.replayEvent._id,
      sequence: idempotency.replayEvent.sequence,
      eventKind: 'preference_disabled',
      key: input.key,
      state: 'disabled',
      preferenceRevision: idempotency.replayEvent.targetRevision ?? (input.expectedRevision + 1),
      stateRevision: state?.stateRevision ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingPref = await ctx.db
    .query('learnLearnerModelPreferences')
    .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', input.key))
    .first()
  if (!existingPref) {
    throw new LearnInputValidationError(`Preference '${input.key}' is not set`)
  }
  if (existingPref.revision !== input.expectedRevision) {
    throw new LearnInputValidationError(
      `Optimistic preference revision conflict for '${input.key}': expected ${input.expectedRevision}, found ${existingPref.revision}`,
    )
  }

  const now = input.now ?? Date.now()
  const nextRevision = existingPref.revision + 1
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)

  // Patch ONLY state/revision/updatedAt — preserve saved value fields intact.
  await ctx.db.patch(existingPref._id, {
    state: 'disabled',
    revision: nextRevision,
    updatedAt: now,
  })

  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  await ctx.db.patch(state._id, {
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  // Append metadata-only audit event — NEVER persist preference text or values.
  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'preference_disabled',
    actor: 'owner',
    reasonCode,
    targetRevision: nextRevision,
    preferenceKey: input.key,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'preference_dependency_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'preference_dependency_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind: 'preference_disabled',
    key: input.key,
    state: 'disabled',
    preferenceRevision: nextRevision,
    stateRevision: nextStateRevision,
    invalidationEpoch: nextInvalidationEpoch,
    reasonCode,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

export type ClearExplicitPreferenceInput = Readonly<{
  key: LearnExplicitPreferenceKey
  expectedRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

/**
 * Erases the owner's saved preference row for `key`, advances
 * `invalidationEpoch`, invalidates affected future (`frozen`) Learner Briefs
 * and their reverse dependencies via bounded indexed work, and appends a
 * zero-PII `preference_cleared` audit event.
 */
export async function clearExplicitPreferenceInTx(
  ctx: MutationCtx,
  userId: string,
  input: ClearExplicitPreferenceInput,
): Promise<PreferenceCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedRevision, 'expectedRevision', 1)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_preference_cleared')

  const requestDigest = sha256LearnDigest({
    op: 'clearPreference',
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    key: input.key,
    expectedRevision: input.expectedRevision,
    reasonCode,
  })

  const idempotency = await checkModelCommandIdempotencyInTx(
    ctx,
    userId,
    input.idempotencyKey,
    requestDigest,
  )
  if (idempotency.replayEvent) {
    const state = await ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first()
    return {
      eventId: idempotency.replayEvent._id,
      sequence: idempotency.replayEvent.sequence,
      eventKind: 'preference_cleared',
      key: input.key,
      state: 'cleared',
      preferenceRevision: idempotency.replayEvent.targetRevision ?? input.expectedRevision,
      stateRevision: state?.stateRevision ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingPref = await ctx.db
    .query('learnLearnerModelPreferences')
    .withIndex('by_userId_and_key', q => q.eq('userId', userId).eq('key', input.key))
    .first()
  if (!existingPref) {
    throw new LearnInputValidationError(`Preference '${input.key}' is not set`)
  }
  if (existingPref.revision !== input.expectedRevision) {
    throw new LearnInputValidationError(
      `Optimistic preference revision conflict for '${input.key}': expected ${input.expectedRevision}, found ${existingPref.revision}`,
    )
  }

  const now = input.now ?? Date.now()
  const clearedRevision = existingPref.revision
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)

  // Erase saved preference row cleanly (no retained value left behind).
  await ctx.db.delete(existingPref._id)

  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  await ctx.db.patch(state._id, {
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  // Append metadata-only audit event — strictly ZERO prior preference text or valueDigest.
  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'preference_cleared',
    actor: 'owner',
    reasonCode,
    targetRevision: clearedRevision,
    preferenceKey: input.key,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'preference_dependency_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'preference_dependency_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind: 'preference_cleared',
    key: input.key,
    state: 'cleared',
    preferenceRevision: clearedRevision,
    stateRevision: nextStateRevision,
    invalidationEpoch: nextInvalidationEpoch,
    reasonCode,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

// ============================================================================
// Deterministic Void / Thread Override Precedence Resolver (for E11 Briefs)
// ============================================================================

export type ResolveEffectivePreferencesInput = Readonly<{
  learningVoidId?: Id<'learningVoids'>
  threadId?: Id<'learningThreads'>
}>

export type ResolvedPreferenceEntry = Readonly<{
  key: LearnExplicitPreferenceKey
  source: PreferenceProvenanceSource
  cataloguePreferenceId?: string
  paceValue?: LearnExplicitPace
  exampleInterests?: readonly string[]
  threadValue?: string
  ownerState: LearnExplicitPreferenceState | 'unset'
  ownerRevision: number | null
  ownerPreferenceId: Id<'learnLearnerModelPreferences'> | null
  threadState: 'active' | 'disabled' | 'unset'
  threadRevision: number | null
  threadPreferenceId: Id<'learningThreadPreferences'> | null
}>

export type ActiveBriefOwnerPreferences = Readonly<{
  representation?: string
  practiceStyle?: string
  pace?: LearnExplicitPace
  exampleInterests?: readonly string[]
}>

export type ActiveThreadOverridePreference = Readonly<{
  key: 'representation' | 'pace' | 'practice_style'
  value: string
  revision: number
  preferenceId: Id<'learningThreadPreferences'>
  valueDigest: string
}>

export type ResolveEffectivePreferencesResult =
  | {
    readonly status: 'disabled'
    readonly policyVersion: typeof LEARN_V2_EXPLICIT_PREFERENCES_VERSION
    readonly learningVoidId: null
    readonly threadId: null
    readonly entries: readonly []
    readonly activeOwnerPreferences: ActiveBriefOwnerPreferences
    readonly threadOverrides: readonly []
    readonly preferenceRevisionsDigest: null
  }
  | {
    readonly status: 'ok'
    readonly policyVersion: typeof LEARN_V2_EXPLICIT_PREFERENCES_VERSION
    readonly learningVoidId: Id<'learningVoids'> | null
    readonly threadId: Id<'learningThreads'> | null
    readonly entries: readonly ResolvedPreferenceEntry[]
    readonly activeOwnerPreferences: ActiveBriefOwnerPreferences
    readonly threadOverrides: readonly ActiveThreadOverridePreference[]
    readonly preferenceRevisionsDigest: string
  }

export const resolvedPreferenceEntryValidator = v.object({
  key: learnExplicitPreferenceKeyValidator,
  source: preferenceProvenanceSourceValidator,
  cataloguePreferenceId: v.optional(v.string()),
  paceValue: v.optional(learnExplicitPaceValidator),
  exampleInterests: v.optional(v.array(v.string())),
  threadValue: v.optional(v.string()),
  ownerState: v.union(learnExplicitPreferenceStateValidator, v.literal('unset')),
  ownerRevision: v.union(v.number(), v.null()),
  ownerPreferenceId: v.union(v.id('learnLearnerModelPreferences'), v.null()),
  threadState: v.union(v.literal('active'), v.literal('disabled'), v.literal('unset')),
  threadRevision: v.union(v.number(), v.null()),
  threadPreferenceId: v.union(v.id('learningThreadPreferences'), v.null()),
})

/**
 * Pure read-only deterministic precedence resolver combining owner-profile
 * `learnLearnerModelPreferences` and originating-thread `learningThreadPreferences`:
 * - Active thread preference wins for its key (`source: 'thread_override'`).
 * - Explicitly disabled thread preference suppresses owner fallback for that key
 *   (`source: 'disabled_by_thread'`).
 * - Active owner profile preference applies otherwise (`source: 'owner_profile'`).
 * - Disabled or unset owner preferences yield `source: 'none'`.
 * - NEVER copies legacy `learningThreadPreferences` into owner `learnLearnerModelPreferences`.
 */
export async function resolveEffectivePreferencesInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  input: ResolveEffectivePreferencesInput = {},
): Promise<ResolveEffectivePreferencesResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return {
      status: 'disabled',
      policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
      learningVoidId: null,
      threadId: null,
      entries: [],
      activeOwnerPreferences: {},
      threadOverrides: [],
      preferenceRevisionsDigest: null,
    }
  }

  await assertLiveOwnerInTx(ctx, userId)

  let verifiedVoidId: Id<'learningVoids'> | null = null
  if (input.learningVoidId) {
    const learningVoid = await ctx.db.get(input.learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
    verifiedVoidId = learningVoid._id
  }

  let verifiedThreadId: Id<'learningThreads'> | null = null
  if (input.threadId) {
    const thread = await ctx.db.get(input.threadId)
    if (!thread || thread.userId !== userId) {
      throw new LearnAccessError('Learning thread not found for authenticated owner')
    }
    if (thread.deletionStartedAt !== undefined) {
      throw new LearnAccessError('Learning thread is being deleted')
    }
    if (verifiedVoidId && thread.learningVoidId && thread.learningVoidId !== verifiedVoidId) {
      throw new LearnAccessError('Learning thread does not belong to the scoped Learning Void')
    }
    verifiedThreadId = thread._id
  }

  const [ownerRows, threadRows] = await Promise.all([
    ctx.db
      .query('learnLearnerModelPreferences')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(LEARN_EXPLICIT_PREFERENCE_KEYS.length + 1),
    verifiedThreadId
      ? ctx.db
          .query('learningThreadPreferences')
          .withIndex('by_userId_and_threadId_and_key', q =>
            q.eq('userId', userId).eq('threadId', verifiedThreadId),
          )
          .take(4)
      : Promise.resolve([] as Doc<'learningThreadPreferences'>[]),
  ])

  if (ownerRows.length > LEARN_EXPLICIT_PREFERENCE_KEYS.length) {
    throw new LearnInputValidationError('Owner explicit preference inventory exceeded canonical key bound')
  }
  if (threadRows.length > 3) {
    throw new LearnInputValidationError('Thread preference inventory exceeded canonical key bound')
  }

  const ownerByKey = new Map<LearnExplicitPreferenceKey, Doc<'learnLearnerModelPreferences'>>()
  for (const row of ownerRows) {
    ownerByKey.set(row.key, row)
  }

  const threadByKey = new Map<'representation' | 'pace' | 'practice_style', Doc<'learningThreadPreferences'>>()
  for (const row of threadRows) {
    threadByKey.set(row.key, row)
  }

  const entries: ResolvedPreferenceEntry[] = []
  const threadOverrides: ActiveThreadOverridePreference[] = []
  const activeOwner: {
    representation?: string
    practiceStyle?: string
    pace?: LearnExplicitPace
    exampleInterests?: readonly string[]
  } = {}
  const digestSeed: Array<Record<string, unknown>> = []

  for (const key of LEARN_EXPLICIT_PREFERENCE_KEYS) {
    const ownerPref = ownerByKey.get(key) ?? null
    const threadPref = key !== 'example_interests' ? (threadByKey.get(key) ?? null) : null

    const ownerState: LearnExplicitPreferenceState | 'unset' = ownerPref ? ownerPref.state : 'unset'
    const threadState: 'active' | 'disabled' | 'unset' = threadPref ? threadPref.state : 'unset'

    if (threadPref && threadPref.state === 'disabled') {
      entries.push({
        key,
        source: 'disabled_by_thread',
        ownerState,
        ownerRevision: ownerPref?.revision ?? null,
        ownerPreferenceId: ownerPref?._id ?? null,
        threadState: 'disabled',
        threadRevision: threadPref.revision,
        threadPreferenceId: threadPref._id,
      })
      digestSeed.push({
        key,
        source: 'disabled_by_thread',
        threadPreferenceId: String(threadPref._id),
        threadRevision: threadPref.revision,
      })
      continue
    }

    const trimmedThreadVal = threadPref && threadPref.state === 'active' && typeof threadPref.value === 'string'
      ? threadPref.value.trim()
      : ''
    if (threadPref && threadPref.state === 'active' && trimmedThreadVal.length > 0 && key !== 'example_interests') {
      const threadValueDigest = sha256LearnDigest({
        scope: 'thread_override',
        key,
        value: trimmedThreadVal,
      })
      entries.push({
        key,
        source: 'thread_override',
        threadValue: trimmedThreadVal,
        ownerState,
        ownerRevision: ownerPref?.revision ?? null,
        ownerPreferenceId: ownerPref?._id ?? null,
        threadState: 'active',
        threadRevision: threadPref.revision,
        threadPreferenceId: threadPref._id,
      })
      threadOverrides.push({
        key,
        value: trimmedThreadVal,
        revision: threadPref.revision,
        preferenceId: threadPref._id,
        valueDigest: threadValueDigest,
      })
      digestSeed.push({
        key,
        source: 'thread_override',
        threadPreferenceId: String(threadPref._id),
        threadRevision: threadPref.revision,
        valueDigest: threadValueDigest,
      })
      continue
    }

    if (ownerPref && ownerPref.state === 'active') {
      const valueFields: {
        cataloguePreferenceId?: string
        paceValue?: LearnExplicitPace
        exampleInterests?: readonly string[]
      } = {}

      if (key === 'representation' && ownerPref.cataloguePreferenceId !== undefined) {
        valueFields.cataloguePreferenceId = ownerPref.cataloguePreferenceId
        activeOwner.representation = ownerPref.cataloguePreferenceId
      } else if (key === 'practice_style' && ownerPref.cataloguePreferenceId !== undefined) {
        valueFields.cataloguePreferenceId = ownerPref.cataloguePreferenceId
        activeOwner.practiceStyle = ownerPref.cataloguePreferenceId
      } else if (key === 'pace' && ownerPref.paceValue !== undefined) {
        valueFields.paceValue = ownerPref.paceValue
        activeOwner.pace = ownerPref.paceValue
      } else if (key === 'example_interests' && ownerPref.exampleInterests !== undefined && ownerPref.exampleInterests.length > 0) {
        valueFields.exampleInterests = [...ownerPref.exampleInterests]
        activeOwner.exampleInterests = [...ownerPref.exampleInterests]
      }

      entries.push({
        key,
        source: 'owner_profile',
        ...valueFields,
        ownerState: 'active',
        ownerRevision: ownerPref.revision,
        ownerPreferenceId: ownerPref._id,
        threadState,
        threadRevision: threadPref?.revision ?? null,
        threadPreferenceId: threadPref?._id ?? null,
      })
      digestSeed.push({
        key,
        source: 'owner_profile',
        ownerPreferenceId: String(ownerPref._id),
        ownerRevision: ownerPref.revision,
        valueDigest: ownerPref.valueDigest,
      })
      continue
    }

    entries.push({
      key,
      source: 'none',
      ownerState,
      ownerRevision: ownerPref?.revision ?? null,
      ownerPreferenceId: ownerPref?._id ?? null,
      threadState,
      threadRevision: threadPref?.revision ?? null,
      threadPreferenceId: threadPref?._id ?? null,
    })
    digestSeed.push({
      key,
      source: 'none',
    })
  }

  const preferenceRevisionsDigest = sha256LearnDigest({
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    entries: digestSeed,
  })

  return {
    status: 'ok',
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    learningVoidId: verifiedVoidId,
    threadId: verifiedThreadId,
    entries,
    activeOwnerPreferences: activeOwner,
    threadOverrides,
    preferenceRevisionsDigest,
  }
}
