import {
  LEARN_REVIEW_CLOCK_ALGORITHM,
  LEARN_REVIEW_CLOCK_CONFIG,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_REVIEW_CLOCK_LIBRARY_PIN,
  LEARN_REVIEW_CLOCK_STORAGE_LIMITS,
  mapLegacyReviewQuality,
  type LearnReviewClockGrade,
  type LearnReviewClockMemorySnapshot,
  type LearnReviewClockScheduleStatus,
  type LearnReviewClockState,
  type LearnReviewClockStream,
  type LearnReviewClockTargetKind,
  type LearnReviewClockTimeBasis,
} from '../../shared/learn-review-clock'
import { localDateAt } from '../../shared/learn-v2-mastery'
import { learnTimezoneSchema } from '../../shared/learn-v2-responses'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  FSRS7_DEFAULT_POLICY,
  FSRS7_DEFAULT_WEIGHTS,
  FSRS7_DEFAULT_WEIGHTS_DIGEST,
  FSRS7_POLICY_VERSION,
  FSRS7_STATES,
  advanceReviewClock,
  computeRetrievabilityAt,
  initializeReviewClock,
  replayReviewClock,
  type Fsrs7Grade,
  type Fsrs7ReviewClockState,
  type Fsrs7ScheduleStatus,
  type Fsrs7State,
} from './fsrs'
import { buildConceptTargetKey } from './learnConceptIdentity'

export const FSRS7_POLICY_KEY = `fsrs7:${FSRS7_POLICY_VERSION}:${FSRS7_DEFAULT_WEIGHTS_DIGEST}` as const
export const FSRS7_WEIGHTS_VERSION = 'fsrs7.defaults.v1' as const
export const FSRS7_RATING_ADAPTER_VERSION = 'fsrs7.rating.v1' as const
export const FSRS7_TIME_POLICY_VERSION = 'fsrs7.time.v1' as const

export type LearnReviewClockErrorCode =
  | 'INVALID_OWNER'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'STREAM_CONTAMINATION'
  | 'TIME_BASIS_MISMATCH'
  | 'POLICY_MISMATCH'
  | 'REPLAY_LIMIT_EXCEEDED'
  | 'CLOCK_SUSPENDED'

export class LearnReviewClockError extends Error {
  readonly code: LearnReviewClockErrorCode

  constructor(code: LearnReviewClockErrorCode, message: string) {
    super(message)
    this.name = 'LearnReviewClockError'
    this.code = code
  }
}

function assertValidOwnerUserId(userId: string): void {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new LearnReviewClockError('INVALID_OWNER', 'Review clock owner userId must be a non-empty string')
  }
}

function assertPositiveUtcMs(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new LearnReviewClockError('INVALID_INPUT', `${label} must be a positive UTC epoch millisecond integer`)
  }
  return value
}

function assertNonEmptyKey(value: string, label: string, maxLength = 256): string {
  if (typeof value !== 'string') {
    throw new LearnReviewClockError('INVALID_INPUT', `${label} must be a string`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new LearnReviewClockError('INVALID_INPUT', `${label} must be 1..${maxLength} characters`)
  }
  return trimmed
}

export function normalizeReviewClockTimezone(timezone?: string): string {
  if (typeof timezone === 'string') {
    const parsed = learnTimezoneSchema.safeParse(timezone)
    if (parsed.success) return parsed.data
  }
  return 'UTC'
}

export function projectClockLocalDate(utcMs: number | null, timezone: string): string | undefined {
  if (utcMs === null) return undefined
  return localDateAt(utcMs, normalizeReviewClockTimezone(timezone))
}

export function buildReviewItemTargetKey(reviewItemId: Id<'reviewItems'>): string {
  return `review_item:${reviewItemId}`
}

export function buildSelfRatedRecallEvidenceKey(input: {
  reviewItemId: Id<'reviewItems'>
  idempotencyKey?: string
  performedAtUtcMs: number
  repetitions?: number
  lastReviewedAt?: number
}): string {
  if (input.idempotencyKey) {
    return `self_rated_recall:${input.reviewItemId}:idem:${input.idempotencyKey}`
  }
  return `self_rated_recall:${input.reviewItemId}:at:${input.performedAtUtcMs}:reps:${input.repetitions ?? 0}:last:${input.lastReviewedAt ?? 0}`
}

export function buildConceptCapabilityTargetKey(
  conceptId: Id<'learnConcepts'>,
  capabilityId: Id<'learnConceptCapabilities'>,
): string {
  return buildConceptTargetKey(conceptId, capabilityId)
}

function fsrsStateToSchemaState(state: Fsrs7State): LearnReviewClockState {
  switch (state) {
    case FSRS7_STATES.New:
      return 'new'
    case FSRS7_STATES.Learning:
      return 'learning'
    case FSRS7_STATES.Review:
      return 'review'
    case FSRS7_STATES.Relearning:
      return 'relearning'
  }
}

function schemaStateToFsrsState(state: LearnReviewClockState): Fsrs7State {
  switch (state) {
    case 'new':
      return FSRS7_STATES.New
    case 'learning':
      return FSRS7_STATES.Learning
    case 'review':
      return FSRS7_STATES.Review
    case 'relearning':
      return FSRS7_STATES.Relearning
  }
}

export function clockDocToMemorySnapshot(clock: Doc<'learnReviewClocks'>): LearnReviewClockMemorySnapshot {
  return {
    stability: clock.stability,
    stabilityFast: clock.stabilityFast,
    difficulty: clock.difficulty,
    state: clock.state,
    scheduleStatus: clock.scheduleStatus,
    lastReviewAtUtcMs: clock.lastReviewAtUtcMs,
    dueAtUtcMs: clock.dueAtUtcMs,
    reps: clock.reps,
    lapses: clock.lapses,
    scheduledDays: clock.scheduledDays,
    step: clock.step,
  }
}

function fsrsStateToMemorySnapshot(
  clock: Fsrs7ReviewClockState,
  scheduleStatusOverride?: LearnReviewClockScheduleStatus,
): LearnReviewClockMemorySnapshot {
  if (clock.lastReviewAtUtcMs === null) {
    return {
      stability: null,
      stabilityFast: null,
      difficulty: null,
      state: 'new',
      scheduleStatus: scheduleStatusOverride ?? 'new',
      lastReviewAtUtcMs: null,
      dueAtUtcMs: clock.dueAtUtcMs,
      reps: 0,
      lapses: 0,
      scheduledDays: 0,
      step: null,
    }
  }
  return {
    stability: clock.stability,
    stabilityFast: clock.stabilityFast,
    difficulty: clock.difficulty,
    state: fsrsStateToSchemaState(clock.state),
    scheduleStatus: scheduleStatusOverride ?? 'scheduled',
    lastReviewAtUtcMs: clock.lastReviewAtUtcMs,
    dueAtUtcMs: clock.dueAtUtcMs,
    reps: clock.reps,
    lapses: clock.lapses,
    scheduledDays: clock.scheduledDays,
    step: clock.step,
  }
}

function emptyClockSnapshot(scheduleStatus: 'new' | 'retracted'): LearnReviewClockMemorySnapshot {
  return {
    stability: null,
    stabilityFast: null,
    difficulty: null,
    state: 'new',
    scheduleStatus,
    lastReviewAtUtcMs: null,
    dueAtUtcMs: null,
    reps: 0,
    lapses: 0,
    scheduledDays: 0,
    step: null,
  }
}

export function toFsrs7ClockState(
  clock: Doc<'learnReviewClocks'>,
  fallbackInitializedAtUtcMs?: number,
): Fsrs7ReviewClockState {
  if (
    clock.lastReviewAtUtcMs === null
    || clock.scheduleStatus === 'new'
    || clock.scheduleStatus === 'retracted'
    || clock.stability === null
    || clock.stabilityFast === null
    || clock.difficulty === null
    || clock.dueAtUtcMs === null
  ) {
    const initAt = fallbackInitializedAtUtcMs ?? clock.dueAtUtcMs ?? clock.createdAt
    return initializeReviewClock({ initializedAtUtcMs: assertPositiveUtcMs(initAt, 'initializedAtUtcMs') })
  }

  const state = schemaStateToFsrsState(clock.state)
  const scheduleStatus: Fsrs7ScheduleStatus = state === FSRS7_STATES.Review ? 'review' : 'learning'

  return {
    stability: clock.stability,
    stabilityFast: clock.stabilityFast,
    difficulty: clock.difficulty,
    state,
    scheduleStatus,
    lastReviewAtUtcMs: clock.lastReviewAtUtcMs,
    dueAtUtcMs: clock.dueAtUtcMs,
    reps: clock.reps,
    lapses: clock.lapses,
    scheduledDays: clock.scheduledDays,
    step: clock.step ?? 0,
    policyVersion: FSRS7_POLICY_VERSION,
    weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
  }
}

/**
 * Computes retrievability strictly on demand without ever persisting it.
 */
export function computeClockRetrievabilityAt(
  clock: Doc<'learnReviewClocks'>,
  asOfUtcMs: number,
): number | null {
  if (
    clock.lastReviewAtUtcMs === null
    || clock.scheduleStatus === 'new'
    || clock.scheduleStatus === 'retracted'
    || clock.stability === null
    || clock.stabilityFast === null
    || clock.difficulty === null
    || clock.dueAtUtcMs === null
  ) {
    return null
  }
  const fsrsState = toFsrs7ClockState(clock)
  return computeRetrievabilityAt(fsrsState, asOfUtcMs)
}

async function markUserHasReviewClockRecordsInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
): Promise<void> {
  const user = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (user && user.hasReviewClockRecords !== true) {
    await ctx.db.patch(user._id, { hasReviewClockRecords: true })
  }
}

function assertPinnedPolicyDoc(policy: Doc<'learnReviewClockPolicies'>): void {
  if (
    policy.policyVersion !== LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION
    || policy.libraryPin !== LEARN_REVIEW_CLOCK_LIBRARY_PIN
    || policy.algorithm !== LEARN_REVIEW_CLOCK_ALGORITHM
    || policy.weightsDigest !== FSRS7_DEFAULT_WEIGHTS_DIGEST
    || policy.weights.length !== FSRS7_DEFAULT_WEIGHTS.length
    || !FSRS7_DEFAULT_WEIGHTS.every((value, idx) => Object.is(policy.weights[idx], value))
    || policy.desiredRetention !== LEARN_REVIEW_CLOCK_CONFIG.desiredRetention
    || policy.maximumInterval !== LEARN_REVIEW_CLOCK_CONFIG.maximumInterval
    || policy.enableFuzz !== LEARN_REVIEW_CLOCK_CONFIG.enableFuzz
    || policy.fractionalDays !== LEARN_REVIEW_CLOCK_CONFIG.fractionalDays
    || policy.enableShortTerm !== LEARN_REVIEW_CLOCK_CONFIG.enableShortTerm
    || policy.learningSteps.length !== 0
    || policy.relearningSteps.length !== 0
    || policy.graduatingInterval !== LEARN_REVIEW_CLOCK_CONFIG.graduatingInterval
    || policy.allowModelOverride !== LEARN_REVIEW_CLOCK_CONFIG.allowModelOverride
  ) {
    throw new LearnReviewClockError(
      'POLICY_MISMATCH',
      `Review clock policy ${policy._id} drifted from frozen ${FSRS7_DEFAULT_POLICY.policyVersion}`,
    )
  }
}

/**
 * Idempotently reads or inserts the owner's frozen FSRS-7 default policy row.
 * Zero personal parameter fitting is permitted in Phase E.
 */
export async function ensureReviewClockPolicyInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  now = Date.now(),
): Promise<Doc<'learnReviewClockPolicies'>> {
  assertValidOwnerUserId(userId)
  const timestamp = assertPositiveUtcMs(now, 'now')

  const existing = await ctx.db
    .query('learnReviewClockPolicies')
    .withIndex('by_userId_and_policyVersion_and_weightsDigest', q =>
      q
        .eq('userId', userId)
        .eq('policyVersion', LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION)
        .eq('weightsDigest', FSRS7_DEFAULT_WEIGHTS_DIGEST),
    )
    .first()

  if (existing) {
    assertPinnedPolicyDoc(existing)
    await markUserHasReviewClockRecordsInTx(ctx, userId)
    return existing
  }

  const policyId = await ctx.db.insert('learnReviewClockPolicies', {
    userId,
    policyKey: FSRS7_POLICY_KEY,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    libraryPin: LEARN_REVIEW_CLOCK_LIBRARY_PIN,
    algorithm: LEARN_REVIEW_CLOCK_ALGORITHM,
    weightsVersion: FSRS7_WEIGHTS_VERSION,
    weights: [...FSRS7_DEFAULT_WEIGHTS],
    weightsDigest: FSRS7_DEFAULT_WEIGHTS_DIGEST,
    ratingAdapterVersion: FSRS7_RATING_ADAPTER_VERSION,
    timePolicyVersion: FSRS7_TIME_POLICY_VERSION,
    desiredRetention: LEARN_REVIEW_CLOCK_CONFIG.desiredRetention,
    maximumInterval: LEARN_REVIEW_CLOCK_CONFIG.maximumInterval,
    enableFuzz: LEARN_REVIEW_CLOCK_CONFIG.enableFuzz,
    fractionalDays: LEARN_REVIEW_CLOCK_CONFIG.fractionalDays,
    enableShortTerm: LEARN_REVIEW_CLOCK_CONFIG.enableShortTerm,
    learningSteps: [],
    relearningSteps: [],
    graduatingInterval: LEARN_REVIEW_CLOCK_CONFIG.graduatingInterval,
    allowModelOverride: LEARN_REVIEW_CLOCK_CONFIG.allowModelOverride,
    createdAt: timestamp,
  })

  await markUserHasReviewClockRecordsInTx(ctx, userId)
  return (await ctx.db.get(policyId))!
}

export async function initializeReviewItemClockInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  input: {
    reviewItemId: Id<'reviewItems'>
    initialDueAtUtcMs: number
    timezone?: string
    now?: number
  },
): Promise<Doc<'learnReviewClocks'>> {
  assertValidOwnerUserId(userId)
  const initialDueAtUtcMs = assertPositiveUtcMs(input.initialDueAtUtcMs, 'initialDueAtUtcMs')
  const now = assertPositiveUtcMs(input.now ?? Date.now(), 'now')
  const timezone = normalizeReviewClockTimezone(input.timezone)

  const reviewItem = await ctx.db.get(input.reviewItemId)
  if (!reviewItem || reviewItem.userId !== userId) {
    throw new LearnReviewClockError('NOT_FOUND', 'Review item not found for authenticated owner')
  }
  if (reviewItem.reviewEngine !== 'fsrs7') {
    throw new LearnReviewClockError(
      'STREAM_CONTAMINATION',
      'Cannot initialize an FSRS-7 clock for a legacy SM-2 review item',
    )
  }

  const targetKey = buildReviewItemTargetKey(reviewItem._id)
  const existing = await ctx.db
    .query('learnReviewClocks')
    .withIndex('by_userId_and_targetKey_and_evidenceKind', q =>
      q.eq('userId', userId).eq('targetKey', targetKey).eq('evidenceKind', 'self_rated_recall'),
    )
    .unique()

  if (existing) {
    if (existing.targetKind !== 'review_item' || existing.reviewItemId !== reviewItem._id) {
      throw new LearnReviewClockError('STREAM_CONTAMINATION', 'Existing review clock target binding mismatch')
    }
    if (reviewItem.reviewClockId !== existing._id) {
      await ctx.db.patch(reviewItem._id, {
        reviewClockId: existing._id,
        dueAtUtcMs: existing.dueAtUtcMs ?? undefined,
      })
    }
    return existing
  }

  const policy = await ensureReviewClockPolicyInTx(ctx, userId, now)
  const projectedDueLocalDate = projectClockLocalDate(initialDueAtUtcMs, timezone)

  const clockId = await ctx.db.insert('learnReviewClocks', {
    userId,
    policyId: policy._id,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    targetKind: 'review_item',
    targetKey,
    targetRevision: 1,
    evidenceKind: 'self_rated_recall',
    reviewItemId: reviewItem._id,
    clockRevision: 1,
    resetEpoch: 0,
    initializationProvenance: 'prospective_new',
    pinnedTimezone: timezone,
    stability: null,
    stabilityFast: null,
    difficulty: null,
    state: 'new',
    scheduleStatus: 'new',
    lastReviewAtUtcMs: null,
    dueAtUtcMs: initialDueAtUtcMs,
    projectedDueLocalDate,
    reps: 0,
    lapses: 0,
    scheduledDays: 0,
    step: null,
    lastEventSequence: 0,
    createdAt: now,
    updatedAt: now,
  })

  await ctx.db.patch(reviewItem._id, {
    reviewClockId: clockId,
    dueAtUtcMs: initialDueAtUtcMs,
  })

  return (await ctx.db.get(clockId))!
}

export type ApplySelfRatedRecallEvidenceInput = Readonly<{
  evidenceKind: 'self_rated_recall'
  target: Readonly<{
    targetKind: 'review_item'
    reviewItemId: Id<'reviewItems'>
  }>
  existingClockId?: Id<'learnReviewClocks'>
  originalQuality: number
  timeBasis?: LearnReviewClockTimeBasis
  performedAtUtcMs: number
  committedAtUtcMs?: number
  canonicalEvidenceKey: string
  timezone?: string
}>

export type ApplyConceptAssessmentEvidenceInput = Readonly<{
  evidenceKind: 'concept_assessment'
  target: Readonly<{
    targetKind: 'concept_capability'
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
  }>
  existingClockId?: Id<'learnReviewClocks'>
  grade: 1 | 3
  timeBasis?: LearnReviewClockTimeBasis
  performedAtUtcMs: number
  committedAtUtcMs: number
  canonicalEvidenceKey: string
  submissionId: Id<'learnResponses'>
  attemptId?: Id<'masteryAttempts'>
  validityDigest?: string
  timezone?: string
}>

export type ApplyReviewClockEvidenceInput =
  | ApplySelfRatedRecallEvidenceInput
  | ApplyConceptAssessmentEvidenceInput

export type ApplyReviewClockEvidenceResult = Readonly<{
  status: 'applied' | 'deduplicated'
  created: boolean
  replayed: boolean
  clock: Doc<'learnReviewClocks'>
  event: Doc<'learnReviewClockEvents'>
}>

function assertStreamAndTargetSeparation(
  input: ApplyReviewClockEvidenceInput,
): {
  evidenceKind: LearnReviewClockStream
  expectedTargetKind: LearnReviewClockTargetKind
  expectedTimeBasis: LearnReviewClockTimeBasis
  otherStream: LearnReviewClockStream
} {
  if (input.evidenceKind === 'self_rated_recall') {
    if (input.target.targetKind !== 'review_item') {
      throw new LearnReviewClockError(
        'STREAM_CONTAMINATION',
        'self_rated_recall evidence can only target review_item clocks and never concept_capability clocks',
      )
    }
    if (input.timeBasis !== undefined && input.timeBasis !== 'server_received_self_rating') {
      throw new LearnReviewClockError(
        'TIME_BASIS_MISMATCH',
        'self_rated_recall evidence must use timeBasis "server_received_self_rating"',
      )
    }
    return {
      evidenceKind: 'self_rated_recall',
      expectedTargetKind: 'review_item',
      expectedTimeBasis: 'server_received_self_rating',
      otherStream: 'concept_assessment',
    }
  }

  if (input.evidenceKind === 'concept_assessment') {
    if (input.target.targetKind !== 'concept_capability') {
      throw new LearnReviewClockError(
        'STREAM_CONTAMINATION',
        'concept_assessment evidence can only target concept_capability clocks and never review_item clocks',
      )
    }
    if (input.timeBasis !== undefined && input.timeBasis !== 'sealed_server_accepted_at') {
      throw new LearnReviewClockError(
        'TIME_BASIS_MISMATCH',
        'concept_assessment evidence must use timeBasis "sealed_server_accepted_at"',
      )
    }
    if (input.grade !== 1 && input.grade !== 3) {
      throw new LearnReviewClockError(
        'INVALID_INPUT',
        `concept_assessment evidence only supports grade 1 (Again) or 3 (Good); received ${String(input.grade)}`,
      )
    }
    return {
      evidenceKind: 'concept_assessment',
      expectedTargetKind: 'concept_capability',
      expectedTimeBasis: 'sealed_server_accepted_at',
      otherStream: 'self_rated_recall',
    }
  }

  throw new LearnReviewClockError('INVALID_INPUT', 'Unsupported review clock evidenceKind')
}

async function syncReviewItemDueInstantInTx(
  ctx: Pick<MutationCtx, 'db'>,
  clock: Doc<'learnReviewClocks'>,
): Promise<void> {
  if (clock.targetKind !== 'review_item' || !clock.reviewItemId) return
  const reviewItem = await ctx.db.get(clock.reviewItemId)
  if (!reviewItem || reviewItem.userId !== clock.userId || reviewItem.reviewEngine !== 'fsrs7') return
  const nextDue = clock.scheduleStatus === 'scheduled' || clock.scheduleStatus === 'new'
    ? (clock.dueAtUtcMs ?? undefined)
    : undefined
  await ctx.db.patch(reviewItem._id, {
    reviewClockId: clock._id,
    dueAtUtcMs: nextDue,
  })
}

/**
 * Applies one canonical review-clock evidence event inside the current Convex
 * transaction with permanent stream separation, canonical deduplication,
 * presence flagging, and deterministic replay for out-of-order sealed arrivals.
 */
export async function applyReviewClockEvidenceInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  input: ApplyReviewClockEvidenceInput,
): Promise<ApplyReviewClockEvidenceResult> {
  assertValidOwnerUserId(userId)
  const { evidenceKind, expectedTargetKind, expectedTimeBasis, otherStream } =
    assertStreamAndTargetSeparation(input)

  const canonicalEvidenceKey = assertNonEmptyKey(input.canonicalEvidenceKey, 'canonicalEvidenceKey')
  const rawPerformedAtUtcMs = assertPositiveUtcMs(input.performedAtUtcMs, 'performedAtUtcMs')
  const committedAtUtcMs = assertPositiveUtcMs(
    input.committedAtUtcMs ?? rawPerformedAtUtcMs,
    'committedAtUtcMs',
  )
  const timezone = normalizeReviewClockTimezone(input.timezone)

  let targetKey: string
  let reviewItemId: Id<'reviewItems'> | undefined
  let conceptId: Id<'learnConcepts'> | undefined
  let capabilityId: Id<'learnConceptCapabilities'> | undefined
  let submissionId: Id<'learnResponses'> | undefined
  let attemptId: Id<'masteryAttempts'> | undefined
  let originalQuality: 0 | 3 | 4 | 5 | undefined
  let mappedGrade: LearnReviewClockGrade
  let validityDigest: string | undefined

  if (input.evidenceKind === 'self_rated_recall') {
    const mapped = mapLegacyReviewQuality(input.originalQuality)
    originalQuality = mapped.originalQuality
    mappedGrade = mapped.grade

    const reviewItem = await ctx.db.get(input.target.reviewItemId)
    if (!reviewItem || reviewItem.userId !== userId) {
      throw new LearnReviewClockError('NOT_FOUND', 'Review item not found for authenticated owner')
    }
    if (reviewItem.reviewEngine !== 'fsrs7') {
      throw new LearnReviewClockError(
        'STREAM_CONTAMINATION',
        'Legacy SM-2 review items cannot be mutated by the FSRS-7 review clock ledger',
      )
    }
    reviewItemId = reviewItem._id
    targetKey = buildReviewItemTargetKey(reviewItem._id)
  } else {
    mappedGrade = input.grade
    submissionId = input.submissionId
    attemptId = input.attemptId
    validityDigest = input.validityDigest

    const [concept, capability, submission] = await Promise.all([
      ctx.db.get(input.target.conceptId),
      ctx.db.get(input.target.capabilityId),
      ctx.db.get(input.submissionId),
    ])
    if (!concept || concept.userId !== userId || concept.status !== 'active') {
      throw new LearnReviewClockError('NOT_FOUND', 'Active concept not found for authenticated owner')
    }
    if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
      throw new LearnReviewClockError('NOT_FOUND', 'Concept capability not found for authenticated owner')
    }
    if (!submission || submission.userId !== userId) {
      throw new LearnReviewClockError('NOT_FOUND', 'Sealed submission not found for authenticated owner')
    }
    conceptId = concept._id
    capabilityId = capability._id
    targetKey = buildConceptCapabilityTargetKey(concept._id, capability._id)
  }

  // Enforce permanent cross-stream isolation if an explicit clockId was passed.
  if (input.existingClockId) {
    const explicitClock = await ctx.db.get(input.existingClockId)
    if (!explicitClock || explicitClock.userId !== userId) {
      throw new LearnReviewClockError('NOT_FOUND', 'Specified review clock not found for authenticated owner')
    }
    if (
      explicitClock.evidenceKind !== evidenceKind
      || explicitClock.targetKind !== expectedTargetKind
      || explicitClock.targetKey !== targetKey
    ) {
      throw new LearnReviewClockError(
        'STREAM_CONTAMINATION',
        `Clock ${explicitClock._id} (${explicitClock.evidenceKind}/${explicitClock.targetKind}) cannot receive ${evidenceKind}/${expectedTargetKind} evidence`,
      )
    }
  }

  // Reject if a clock for the same targetKey exists under the opposite stream.
  const crossStreamClock = await ctx.db
    .query('learnReviewClocks')
    .withIndex('by_userId_and_targetKey_and_evidenceKind', q =>
      q.eq('userId', userId).eq('targetKey', targetKey).eq('evidenceKind', otherStream),
    )
    .first()
  if (crossStreamClock) {
    throw new LearnReviewClockError(
      'STREAM_CONTAMINATION',
      `Target ${targetKey} is already bound to stream "${otherStream}" and cannot receive "${evidenceKind}"`,
    )
  }

  const policy = await ensureReviewClockPolicyInTx(ctx, userId, committedAtUtcMs)

  let clock = await ctx.db
    .query('learnReviewClocks')
    .withIndex('by_userId_and_targetKey_and_evidenceKind', q =>
      q.eq('userId', userId).eq('targetKey', targetKey).eq('evidenceKind', evidenceKind),
    )
    .unique()

  if (!clock) {
    const clockId = await ctx.db.insert('learnReviewClocks', {
      userId,
      policyId: policy._id,
      policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
      targetKind: expectedTargetKind,
      targetKey,
      targetRevision: 1,
      evidenceKind,
      ...(reviewItemId ? { reviewItemId } : {}),
      ...(conceptId ? { conceptId } : {}),
      ...(capabilityId ? { capabilityId } : {}),
      clockRevision: 1,
      resetEpoch: 0,
      initializationProvenance: 'prospective_new',
      pinnedTimezone: timezone,
      stability: null,
      stabilityFast: null,
      difficulty: null,
      state: 'new',
      scheduleStatus: 'new',
      lastReviewAtUtcMs: null,
      dueAtUtcMs: null,
      reps: 0,
      lapses: 0,
      scheduledDays: 0,
      step: null,
      lastEventSequence: 0,
      createdAt: committedAtUtcMs,
      updatedAt: committedAtUtcMs,
    })
    clock = (await ctx.db.get(clockId))!
  } else {
    if (clock.evidenceKind !== evidenceKind || clock.targetKind !== expectedTargetKind) {
      throw new LearnReviewClockError('STREAM_CONTAMINATION', 'Existing review clock stream mismatch')
    }
    if (clock.policyVersion !== LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION || clock.policyId !== policy._id) {
      const existingPolicy = await ctx.db.get(clock.policyId)
      if (existingPolicy && existingPolicy.userId === userId) {
        assertPinnedPolicyDoc(existingPolicy)
      }
      throw new LearnReviewClockError(
        'POLICY_MISMATCH',
        `Review clock ${clock._id} policy binding drifted from active pinned policy ${policy._id}`,
      )
    }
    if (clock.scheduleStatus === 'suspended') {
      throw new LearnReviewClockError('CLOCK_SUSPENDED', `Review clock ${clock._id} is suspended`)
    }
  }

  const clockId = clock._id
  const reconciliationWatermark = clock.lastReplayedAtUtcMs ?? -1

  // Canonical evidence deduplication: return existing safe receipt without double-applying.
  const duplicateEvent = await ctx.db
    .query('learnReviewClockEvents')
    .withIndex('by_userId_and_clockId_and_canonicalEvidenceKey', q =>
      q.eq('userId', userId).eq('clockId', clockId).eq('canonicalEvidenceKey', canonicalEvidenceKey),
    )
    .first()
  if (duplicateEvent) {
    return {
      status: 'deduplicated',
      created: false,
      replayed: false,
      clock,
      event: duplicateEvent,
    }
  }

  // Mark linked learnResponses with hasPhaseEDependencies for post-rollback retention/retraction parity.
  if (submissionId) {
    const response = await ctx.db.get(submissionId)
    if (response && response.userId === userId && response.hasPhaseEDependencies !== true) {
      await ctx.db.patch(submissionId, { hasPhaseEDependencies: true })
    }
  }

  const nextSequence = clock.lastEventSequence + 1
  const effectiveTimezone = input.timezone ? timezone : clock.pinnedTimezone

  // O(1) indexed check for any unreconciled external event retractions (e.g., from
  // retention purges) with retractedAtUtcMs strictly greater than the clock's
  // lastReplayedAtUtcMs watermark so we never advance forward from stale state
  // and never spuriously re-replay already reconciled retractions.
  const hasUnreconciledRetraction = clock.lastEventSequence > 0
    && (await ctx.db
      .query('learnReviewClockEvents')
      .withIndex('by_userId_and_clockId_and_status_and_retractedAtUtcMs', q =>
        q.eq('userId', userId)
          .eq('clockId', clockId)
          .eq('status', 'retracted')
          .gt('retractedAtUtcMs', reconciliationWatermark),
      )
      .first()) !== null

  // Out-of-order sealed arrival (performedAtUtcMs < clock.lastReviewAtUtcMs)
  // or unreconciled external retraction on a sealed clock:
  // run bounded deterministic replay over all active sealed ledger events.
  if (
    expectedTimeBasis === 'sealed_server_accepted_at'
    && (
      (clock.lastReviewAtUtcMs !== null && rawPerformedAtUtcMs < clock.lastReviewAtUtcMs)
      || hasUnreconciledRetraction
    )
  ) {
    const existingEvents = await ctx.db
      .query('learnReviewClockEvents')
      .withIndex('by_userId_and_clockId_and_sequence', q =>
        q.eq('userId', userId).eq('clockId', clockId),
      )
      .take(LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch)

    if (existingEvents.length >= LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch) {
      throw new LearnReviewClockError(
        'REPLAY_LIMIT_EXCEEDED',
        `Clock ${clock._id} exceeded bounded replay limit of ${LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch} events`,
      )
    }

    type ReplayCandidate = {
      readonly sequence: number
      readonly canonicalEvidenceKey: string
      readonly grade: Fsrs7Grade
      readonly performedAtUtcMs: number
      readonly isIncoming: boolean
    }

    const activeSealed: ReplayCandidate[] = existingEvents
      .filter(row => row.status === 'applied' && row.timeBasis === 'sealed_server_accepted_at')
      .map(row => ({
        sequence: row.sequence,
        canonicalEvidenceKey: row.canonicalEvidenceKey,
        grade: row.mappedGrade,
        performedAtUtcMs: row.performedAtUtcMs,
        isIncoming: false,
      }))

    activeSealed.push({
      sequence: nextSequence,
      canonicalEvidenceKey,
      grade: mappedGrade,
      performedAtUtcMs: rawPerformedAtUtcMs,
      isIncoming: true,
    })

    activeSealed.sort((a, b) => a.performedAtUtcMs - b.performedAtUtcMs || a.sequence - b.sequence)

    let running = initializeReviewClock({ initializedAtUtcMs: activeSealed[0]!.performedAtUtcMs })
    let incomingPreSnapshot: LearnReviewClockMemorySnapshot = fsrsStateToMemorySnapshot(running, 'new')
    let incomingPostSnapshot: LearnReviewClockMemorySnapshot = incomingPreSnapshot
    let incomingElapsedDays = 0
    let incomingScheduledDays = 0

    for (const entry of activeSealed) {
      const pre = fsrsStateToMemorySnapshot(running, running.lastReviewAtUtcMs === null ? 'new' : 'scheduled')
      const step = advanceReviewClock(running, {
        eventId: entry.canonicalEvidenceKey,
        grade: entry.grade,
        reviewedAtUtcMs: entry.performedAtUtcMs,
      })
      running = step.nextClock
      const post = fsrsStateToMemorySnapshot(running, 'scheduled')
      if (entry.isIncoming) {
        incomingPreSnapshot = pre
        incomingPostSnapshot = post
        incomingElapsedDays = step.revlog.elapsedDays
        incomingScheduledDays = step.revlog.nextScheduledDays
      }
    }

    const finalSnapshot = fsrsStateToMemorySnapshot(running, 'scheduled')
    const eventId = await ctx.db.insert('learnReviewClockEvents', {
      userId,
      clockId: clock._id,
      policyId: policy._id,
      policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
      evidenceKind,
      sequence: nextSequence,
      status: 'applied',
      canonicalEvidenceKey,
      ...(reviewItemId ? { reviewItemId } : {}),
      ...(submissionId ? { submissionId } : {}),
      ...(attemptId ? { attemptId } : {}),
      ...(originalQuality !== undefined ? { originalQuality } : {}),
      mappedGrade,
      timeBasis: expectedTimeBasis,
      performedAtUtcMs: rawPerformedAtUtcMs,
      committedAtUtcMs,
      elapsedDays: incomingElapsedDays,
      scheduledDays: incomingScheduledDays,
      preSnapshot: incomingPreSnapshot,
      postSnapshot: incomingPostSnapshot,
      ...(validityDigest ? { validityDigest } : {}),
      createdAt: committedAtUtcMs,
    })

    let maxRetractedAtUtcMs = reconciliationWatermark
    for (const row of existingEvents) {
      if (row.status === 'retracted' && typeof row.retractedAtUtcMs === 'number' && row.retractedAtUtcMs > maxRetractedAtUtcMs) {
        maxRetractedAtUtcMs = row.retractedAtUtcMs
      }
    }
    const nextLastReplayedAtUtcMs = Math.max(committedAtUtcMs, maxRetractedAtUtcMs)

    const projectedDueLocalDate = projectClockLocalDate(finalSnapshot.dueAtUtcMs, effectiveTimezone)
    await ctx.db.patch(clock._id, {
      policyId: policy._id,
      pinnedTimezone: effectiveTimezone,
      stability: finalSnapshot.stability,
      stabilityFast: finalSnapshot.stabilityFast,
      difficulty: finalSnapshot.difficulty,
      state: finalSnapshot.state,
      scheduleStatus: finalSnapshot.scheduleStatus,
      lastReviewAtUtcMs: finalSnapshot.lastReviewAtUtcMs,
      dueAtUtcMs: finalSnapshot.dueAtUtcMs,
      projectedDueLocalDate,
      reps: finalSnapshot.reps,
      lapses: finalSnapshot.lapses,
      scheduledDays: finalSnapshot.scheduledDays,
      step: finalSnapshot.step,
      clockRevision: clock.clockRevision + 1,
      lastEventSequence: nextSequence,
      lastCanonicalEvidenceKey: activeSealed[activeSealed.length - 1]!.canonicalEvidenceKey,
      lastReplayedAtUtcMs: nextLastReplayedAtUtcMs,
      updatedAt: committedAtUtcMs,
    })

    const updatedClock = (await ctx.db.get(clock._id))!
    const event = (await ctx.db.get(eventId))!
    await syncReviewItemDueInstantInTx(ctx, updatedClock)

    return {
      status: 'applied',
      created: true,
      replayed: true,
      clock: updatedClock,
      event,
    }
  }

  // Forward in-order application.
  // If an external retraction occurred on a self_rated_recall clock, establish a
  // clean reset_boundary before applying the new self-rating so retracted events
  // are never carried forward.
  if (expectedTimeBasis === 'server_received_self_rating' && hasUnreconciledRetraction) {
    const reconciled = await replayClockFromLedgerInTx(ctx, userId, {
      clockId: clock._id,
      now: committedAtUtcMs,
      markUnsealedSuperseded: true,
    })
    clock = reconciled.clock
  }

  // For offline-capable server_received_self_rating, never backdate elapsed time
  // before the clock's last server-received review instant.
  const effectivePerformedAtUtcMs = expectedTimeBasis === 'server_received_self_rating'
    && clock.lastReviewAtUtcMs !== null
    && rawPerformedAtUtcMs < clock.lastReviewAtUtcMs
    ? clock.lastReviewAtUtcMs
    : rawPerformedAtUtcMs

  const preSnapshot = clockDocToMemorySnapshot(clock)
  const priorFsrsState = toFsrs7ClockState(clock, effectivePerformedAtUtcMs)
  const advance = advanceReviewClock(priorFsrsState, {
    eventId: canonicalEvidenceKey,
    grade: mappedGrade,
    reviewedAtUtcMs: effectivePerformedAtUtcMs,
  })
  const postSnapshot = fsrsStateToMemorySnapshot(advance.nextClock, 'scheduled')

  const eventId = await ctx.db.insert('learnReviewClockEvents', {
    userId,
    clockId: clock._id,
    policyId: policy._id,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    evidenceKind,
    sequence: nextSequence,
    status: 'applied',
    canonicalEvidenceKey,
    ...(reviewItemId ? { reviewItemId } : {}),
    ...(submissionId ? { submissionId } : {}),
    ...(attemptId ? { attemptId } : {}),
    ...(originalQuality !== undefined ? { originalQuality } : {}),
    mappedGrade,
    timeBasis: expectedTimeBasis,
    performedAtUtcMs: effectivePerformedAtUtcMs,
    committedAtUtcMs,
    elapsedDays: advance.revlog.elapsedDays,
    scheduledDays: advance.revlog.nextScheduledDays,
    preSnapshot,
    postSnapshot,
    ...(validityDigest ? { validityDigest } : {}),
    createdAt: committedAtUtcMs,
  })

  const projectedDueLocalDate = projectClockLocalDate(postSnapshot.dueAtUtcMs, effectiveTimezone)
  await ctx.db.patch(clock._id, {
    policyId: policy._id,
    pinnedTimezone: effectiveTimezone,
    stability: postSnapshot.stability,
    stabilityFast: postSnapshot.stabilityFast,
    difficulty: postSnapshot.difficulty,
    state: postSnapshot.state,
    scheduleStatus: postSnapshot.scheduleStatus,
    lastReviewAtUtcMs: postSnapshot.lastReviewAtUtcMs,
    dueAtUtcMs: postSnapshot.dueAtUtcMs,
    projectedDueLocalDate,
    reps: postSnapshot.reps,
    lapses: postSnapshot.lapses,
    scheduledDays: postSnapshot.scheduledDays,
    step: postSnapshot.step,
    clockRevision: clock.clockRevision + 1,
    lastEventSequence: nextSequence,
    lastCanonicalEvidenceKey: canonicalEvidenceKey,
    updatedAt: committedAtUtcMs,
  })

  const updatedClock = (await ctx.db.get(clock._id))!
  const event = (await ctx.db.get(eventId))!
  await syncReviewItemDueInstantInTx(ctx, updatedClock)

  return {
    status: 'applied',
    created: true,
    replayed: false,
    clock: updatedClock,
    event,
  }
}

export type ReplayReviewClockLedgerResult = Readonly<{
  status: 'replayed' | 'retracted' | 'reset_boundary' | 'excluded_unsealed_only' | 'empty'
  clock: Doc<'learnReviewClocks'>
  appliedCount: number
  excludedUnsealedCount: number
}>

/**
 * Bounded deterministic replay from the append-only `learnReviewClockEvents`
 * ledger sorted by `(performedAtUtcMs, sequence)`.
 * - Excludes retracted/superseded events.
 * - Excludes `timeBasis === 'server_received_self_rating'` events from
 *   historical elapsed-time reconstruction per #475.
 */
export async function replayClockFromLedgerInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  input: {
    clockId: Id<'learnReviewClocks'>
    now?: number
    markUnsealedSuperseded?: boolean
  },
): Promise<ReplayReviewClockLedgerResult> {
  assertValidOwnerUserId(userId)
  const now = assertPositiveUtcMs(input.now ?? Date.now(), 'now')

  const clock = await ctx.db.get(input.clockId)
  if (!clock || clock.userId !== userId) {
    throw new LearnReviewClockError('NOT_FOUND', 'Review clock not found for authenticated owner')
  }

  const policy = await ctx.db.get(clock.policyId)
  if (!policy || policy.userId !== userId) {
    throw new LearnReviewClockError('NOT_FOUND', 'Review clock policy not found for authenticated owner')
  }
  assertPinnedPolicyDoc(policy)

  const events = await ctx.db
    .query('learnReviewClockEvents')
    .withIndex('by_userId_and_clockId_and_sequence', q =>
      q.eq('userId', userId).eq('clockId', clock._id),
    )
    .take(LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch + 1)

  if (events.length > LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch) {
    throw new LearnReviewClockError(
      'REPLAY_LIMIT_EXCEEDED',
      `Clock ${clock._id} exceeds bounded replay limit of ${LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxReplayEventsPerBatch} events`,
    )
  }

  let maxRetractedAtUtcMs = clock.lastReplayedAtUtcMs ?? -1
  for (const row of events) {
    if (row.status === 'retracted' && typeof row.retractedAtUtcMs === 'number' && row.retractedAtUtcMs > maxRetractedAtUtcMs) {
      maxRetractedAtUtcMs = row.retractedAtUtcMs
    }
  }
  const nextLastReplayedAtUtcMs = Math.max(now, maxRetractedAtUtcMs)

  const activeEvents = events.filter(row => row.status === 'applied')
  const sealedEvents = activeEvents
    .filter(row => row.timeBasis === 'sealed_server_accepted_at')
    .sort((a, b) => a.performedAtUtcMs - b.performedAtUtcMs || a.sequence - b.sequence)
  const unsealedEvents = activeEvents.filter(row => row.timeBasis === 'server_received_self_rating')
  const preserveSuspended = clock.scheduleStatus === 'suspended'

  if (sealedEvents.length > 0) {
    const initialClock = initializeReviewClock({
      initializedAtUtcMs: sealedEvents[0]!.performedAtUtcMs,
    })
    const replay = replayReviewClock(
      initialClock,
      sealedEvents.map(event => ({
        eventId: event.canonicalEvidenceKey,
        grade: event.mappedGrade,
        reviewedAtUtcMs: event.performedAtUtcMs,
      })),
    )
    const snapshot = fsrsStateToMemorySnapshot(
      replay.finalClock,
      preserveSuspended ? 'suspended' : 'scheduled',
    )
    const projectedDueLocalDate = projectClockLocalDate(snapshot.dueAtUtcMs, clock.pinnedTimezone)
    const latestEvent = sealedEvents[sealedEvents.length - 1]!

    await ctx.db.patch(clock._id, {
      stability: snapshot.stability,
      stabilityFast: snapshot.stabilityFast,
      difficulty: snapshot.difficulty,
      state: snapshot.state,
      scheduleStatus: snapshot.scheduleStatus,
      lastReviewAtUtcMs: snapshot.lastReviewAtUtcMs,
      dueAtUtcMs: snapshot.dueAtUtcMs,
      projectedDueLocalDate,
      reps: snapshot.reps,
      lapses: snapshot.lapses,
      scheduledDays: snapshot.scheduledDays,
      step: snapshot.step,
      clockRevision: clock.clockRevision + 1,
      lastCanonicalEvidenceKey: latestEvent.canonicalEvidenceKey,
      lastReplayedAtUtcMs: nextLastReplayedAtUtcMs,
      updatedAt: now,
    })

    const updatedClock = (await ctx.db.get(clock._id))!
    await syncReviewItemDueInstantInTx(ctx, updatedClock)
    return {
      status: 'replayed',
      clock: updatedClock,
      appliedCount: replay.appliedCount,
      excludedUnsealedCount: unsealedEvents.length,
    }
  }

  if (unsealedEvents.length > 0) {
    if (input.markUnsealedSuperseded === true) {
      for (const unsealed of unsealedEvents) {
        await ctx.db.patch(unsealed._id, { status: 'superseded' })
      }
      const resetSnapshot = emptyClockSnapshot('new')
      await ctx.db.patch(clock._id, {
        resetEpoch: clock.resetEpoch + 1,
        initializationProvenance: 'reset_boundary',
        stability: resetSnapshot.stability,
        stabilityFast: resetSnapshot.stabilityFast,
        difficulty: resetSnapshot.difficulty,
        state: resetSnapshot.state,
        scheduleStatus: preserveSuspended ? 'suspended' : resetSnapshot.scheduleStatus,
        lastReviewAtUtcMs: resetSnapshot.lastReviewAtUtcMs,
        dueAtUtcMs: resetSnapshot.dueAtUtcMs,
        projectedDueLocalDate: undefined,
        reps: resetSnapshot.reps,
        lapses: resetSnapshot.lapses,
        scheduledDays: resetSnapshot.scheduledDays,
        step: resetSnapshot.step,
        clockRevision: clock.clockRevision + 1,
        lastReplayedAtUtcMs: nextLastReplayedAtUtcMs,
        updatedAt: now,
      })
      const updatedClock = (await ctx.db.get(clock._id))!
      await syncReviewItemDueInstantInTx(ctx, updatedClock)
      return {
        status: 'reset_boundary',
        clock: updatedClock,
        appliedCount: 0,
        excludedUnsealedCount: unsealedEvents.length,
      }
    }

    return {
      status: 'excluded_unsealed_only',
      clock,
      appliedCount: 0,
      excludedUnsealedCount: unsealedEvents.length,
    }
  }

  const hasRetracted = events.some(row => row.status === 'retracted')
  const emptyStatus: 'retracted' | 'new' = hasRetracted ? 'retracted' : 'new'
  const snapshot = emptyClockSnapshot(emptyStatus)

  await ctx.db.patch(clock._id, {
    stability: snapshot.stability,
    stabilityFast: snapshot.stabilityFast,
    difficulty: snapshot.difficulty,
    state: snapshot.state,
    scheduleStatus: preserveSuspended ? 'suspended' : snapshot.scheduleStatus,
    lastReviewAtUtcMs: snapshot.lastReviewAtUtcMs,
    dueAtUtcMs: snapshot.dueAtUtcMs,
    projectedDueLocalDate: undefined,
    reps: snapshot.reps,
    lapses: snapshot.lapses,
    scheduledDays: snapshot.scheduledDays,
    step: snapshot.step,
    clockRevision: clock.clockRevision + 1,
    lastReplayedAtUtcMs: nextLastReplayedAtUtcMs,
    updatedAt: now,
  })

  const updatedClock = (await ctx.db.get(clock._id))!
  await syncReviewItemDueInstantInTx(ctx, updatedClock)
  return {
    status: hasRetracted ? 'retracted' : 'empty',
    clock: updatedClock,
    appliedCount: 0,
    excludedUnsealedCount: 0,
  }
}

export type RetractReviewClockEventResult = Readonly<{
  status: 'retracted'
  alreadyRetracted: boolean
  eventId: Id<'learnReviewClockEvents'>
  clock: Doc<'learnReviewClocks'>
  replay: ReplayReviewClockLedgerResult
}>

/**
 * Retracts an append-only review-clock event for integrity/purge reasons and
 * deterministically replays the owning clock from its remaining valid ledger.
 */
export async function retractReviewClockEventInTx(
  ctx: Pick<MutationCtx, 'db'>,
  userId: string,
  input: {
    eventId: Id<'learnReviewClockEvents'>
    reason: string
    now?: number
  },
): Promise<RetractReviewClockEventResult> {
  assertValidOwnerUserId(userId)
  const reason = assertNonEmptyKey(input.reason, 'reason', 160)
  const now = assertPositiveUtcMs(input.now ?? Date.now(), 'now')

  const event = await ctx.db.get(input.eventId)
  if (!event || event.userId !== userId) {
    throw new LearnReviewClockError('NOT_FOUND', 'Review clock event not found for authenticated owner')
  }

  const alreadyRetracted = event.status === 'retracted'
  if (!alreadyRetracted) {
    await ctx.db.patch(event._id, {
      status: 'retracted',
      retractedAtUtcMs: now,
      retractionReason: reason,
    })
  }

  const replay = await replayClockFromLedgerInTx(ctx, userId, {
    clockId: event.clockId,
    now,
    markUnsealedSuperseded: true,
  })

  return {
    status: 'retracted',
    alreadyRetracted,
    eventId: event._id,
    clock: replay.clock,
    replay,
  }
}

/**
 * Bounded indexed query for scheduled due review clocks in a single stream.
 * Strictly compares UTC epoch ms (`dueAtUtcMs <= serverNowUtcMs`) and never
 * consults `projectedDueLocalDate`.
 */
export async function listDueReviewClocksForUserInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  options: {
    evidenceKind: LearnReviewClockStream
    serverNowUtcMs?: number
    limit?: number
  },
): Promise<Doc<'learnReviewClocks'>[]> {
  assertValidOwnerUserId(userId)
  const serverNowUtcMs = assertPositiveUtcMs(options.serverNowUtcMs ?? Date.now(), 'serverNowUtcMs')
  const requestedLimit = options.limit ?? LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxDueCandidatesPerLane
  const boundedLimit = Math.max(
    1,
    Math.min(Math.floor(requestedLimit), LEARN_REVIEW_CLOCK_STORAGE_LIMITS.maxDueCandidatesPerLane),
  )

  const rows = await ctx.db
    .query('learnReviewClocks')
    .withIndex('by_userId_and_evidenceKind_and_scheduleStatus_and_dueAtUtcMs', q =>
      q
        .eq('userId', userId)
        .eq('evidenceKind', options.evidenceKind)
        .eq('scheduleStatus', 'scheduled')
        .gte('dueAtUtcMs', 0)
        .lte('dueAtUtcMs', serverNowUtcMs),
    )
    .take(boundedLimit)

  return rows
    .filter(row =>
      row.userId === userId
      && row.evidenceKind === options.evidenceKind
      && row.scheduleStatus === 'scheduled'
      && row.dueAtUtcMs !== null
      && row.dueAtUtcMs <= serverNowUtcMs,
    )
    .sort((a, b) => (a.dueAtUtcMs! - b.dueAtUtcMs!) || String(a._id).localeCompare(String(b._id)))
}
