import { v } from 'convex/values'
import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  LearnAccessError,
  LearnInputValidationError,
} from '../../shared/learn-v2-errors'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import {
  LEARN_EXPLICIT_PREFERENCE_KEYS,
  learnExplicitPaceValidator,
  learnExplicitPreferenceKeyValidator,
  learnExplicitPreferenceStateValidator,
  learnKnowledgeDirectionValidator,
  learnKnowledgeUncertaintyValidator,
  learnLearnerModelDisputeLayerValidator,
  learnLearnerModelDisputeStatusValidator,
  learnSupportAvailabilityValidator,
  roundLearnerModelDecimal,
  type LearnExplicitPace,
  type LearnExplicitPreferenceKey,
  type LearnExplicitPreferenceState,
  type LearnKnowledgeDirection,
  type LearnKnowledgeUncertainty,
  type LearnSupportAvailability,
} from '../../shared/learn-v2-learner-model'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { buildConceptTargetKey } from './learnConceptIdentity'
import {
  assertExpectedRevisionInt,
  assertLiveOwnerInTx,
  checkModelCommandIdempotencyInTx,
  ensureControlModelStateInTx,
  invalidateAffectedFutureBriefsBatchInTx,
  normalizeModelControlReasonCode,
  ownerHasAnyProjectionsInTx,
  resolveEffectivePreferencesInTx,
  resolvedPreferenceEntryValidator,
  scheduleLearnerModelControlDrainInTx,
  type ResolvedPreferenceEntry,
} from './learnV2LearnerModelPreferences'
import {
  isAuthorityFenceActive,
  readFencedLearnerModelProjectionInTx,
} from './learnV2LearnerModelReplay'

const BATCH_SIZE = LEARN_PHASE_E_CLEANUP_BATCH_SIZE
const MAX_SUBMISSION_DISPUTE_LINKS = 16
const MAX_DISPUTE_OVERLAP_SCAN = 16
const MAX_OPEN_DISPUTES_READ = 32
const MAX_PROJECTION_READ_LIMIT = 32
const DEFAULT_PROJECTION_READ_LIMIT = 16
const PRIOR_DISPERSION = roundLearnerModelDecimal(1 / 12)

export const LEARN_DISPUTE_KINDS = Object.freeze([
  'result',
  'observation_link',
  'support',
  'assistance',
  'concept_target',
] as const)

export type LearnDisputeKind = typeof LEARN_DISPUTE_KINDS[number]
export type LearnDisputeLayer = 'knowledge' | 'support' | 'both'

export const learnDisputeKindValidator = v.union(
  v.literal('result'),
  v.literal('observation_link'),
  v.literal('support'),
  v.literal('assistance'),
  v.literal('concept_target'),
)

function shouldMarkLinkDisputed(
  useKind: Doc<'learnConceptObservationLinks'>['useKind'],
  disputeLayer: LearnDisputeLayer,
): boolean {
  if (useKind === 'support_only') {
    return disputeLayer === 'support' || disputeLayer === 'both'
  }
  // For `useKind === 'knowledge'`, E9's replay engine treats `status: 'disputed'`
  // as withholding BOTH Knowledge and Support. Only mark link-level `'disputed'`
  // when both layers are disputed; single-layer disputes use the open dispute
  // event (`disputedObservationLinkId` + `disputeLayer`) for strict layer isolation.
  return disputeLayer === 'both'
}

async function ensureTargetProjectionStaleInTx(
  ctx: MutationCtx,
  userId: string,
  state: Doc<'learnLearnerModelState'>,
  target: { conceptId: Id<'learnConcepts'>, capabilityId: Id<'learnConceptCapabilities'>, targetKey: string },
  reasonCode: string,
  now: number,
): Promise<void> {
  const existing = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', target.targetKey))
    .first()
  if (existing) {
    await ctx.db.patch(existing._id, {
      stale: true,
      updatedAt: now,
    })
    return
  }
  const placeholderDigest = sha256LearnDigest({
    kind: 'pending_control_rebuild',
    userId,
    targetKey: target.targetKey,
    invalidationEpoch: state.invalidationEpoch,
    reasonCode,
  })
  await ctx.db.insert('learnLearnerModelProjections', {
    userId,
    targetKey: target.targetKey,
    conceptId: target.conceptId,
    capabilityId: target.capabilityId,
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    supportPolicyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    appliedUseEpoch: state.useEpoch,
    appliedKnowledgeResetEpoch: state.knowledgeResetEpoch,
    appliedSupportResetEpoch: state.supportResetEpoch,
    appliedInvalidationEpoch: Math.max(0, state.invalidationEpoch - 1),
    inputRevision: 0,
    inputDigest: placeholderDigest,
    asOfUtcMs: now,
    knowledgeUncertainty: 'unknown',
    knowledgeDirection: 'none',
    knowledgePositiveWeightUnits: 0,
    knowledgeNegativeWeightUnits: 0,
    knowledgeFreshWeightUnits: 0,
    knowledgePosteriorMean: 0.5,
    knowledgePosteriorDispersion: PRIOR_DISPERSION,
    knowledgeGroupCount: 0,
    knowledgeDistinctCaseCount: 0,
    knowledgeFreshDistinctCaseCount: 0,
    knowledgeReasonCode: reasonCode,
    supportAvailability: 'unknown',
    supportObservationCount: 0,
    supportHelpObservationCount: 0,
    supportHelpUsedCount: 0,
    supportHelpActionable: false,
    supportErrorObservationCount: 0,
    supportErrorCount: 0,
    supportErrorActionable: false,
    supportConfidencePairCount: 0,
    supportRecurringMisconceptionTags: [],
    supportActionableReasonCodes: [],
    openDisputeCount: 0,
    stale: true,
    createdAt: now,
    updatedAt: now,
  })
}

async function stampSubmissionHasPhaseEDependenciesInTx(
  ctx: MutationCtx,
  submission: Doc<'learnResponses'>,
): Promise<void> {
  if (submission.hasPhaseEDependencies !== true) {
    await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
  }
}

// ============================================================================
// Reset Epochs: clearKnowledgeEstimates & clearSupportObservations (#474)
// ============================================================================

export const resetCommandReceiptValidator = v.object({
  eventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  eventKind: v.union(v.literal('knowledge_reset'), v.literal('support_reset')),
  knowledgeResetEpoch: v.number(),
  supportResetEpoch: v.number(),
  useEpoch: v.number(),
  invalidationEpoch: v.number(),
  stateRevision: v.number(),
  reasonCode: v.string(),
  clearedProjections: v.number(),
  invalidatedBriefSnapshots: v.number(),
  continuationScheduled: v.boolean(),
  createdAt: v.number(),
  replayed: v.boolean(),
})

export type ResetCommandReceipt = Readonly<{
  eventId: Id<'learnLearnerModelEvents'>
  sequence: number
  eventKind: 'knowledge_reset' | 'support_reset'
  knowledgeResetEpoch: number
  supportResetEpoch: number
  useEpoch: number
  invalidationEpoch: number
  stateRevision: number
  reasonCode: string
  clearedProjections: number
  invalidatedBriefSnapshots: number
  continuationScheduled: boolean
  createdAt: number
  replayed: boolean
}>

export type ClearEstimatesInput = Readonly<{
  expectedStateRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

/**
 * Advances `knowledgeResetEpoch` and `invalidationEpoch`, clears derived
 * Knowledge projection fields via bounded batch work without touching sealed
 * responses, Proof of learning, authoritative mastery rungs, or Support
 * estimates, and logs a timestamped `knowledge_reset` event so late scores
 * from pre-reset acceptances stay on the original side of the reset.
 */
export async function clearKnowledgeEstimatesInTx(
  ctx: MutationCtx,
  userId: string,
  input: ClearEstimatesInput,
): Promise<ResetCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedStateRevision, 'expectedStateRevision', 0)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_knowledge_reset')

  const requestDigest = sha256LearnDigest({
    op: 'clearKnowledgeEstimates',
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    expectedStateRevision: input.expectedStateRevision,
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
      eventKind: 'knowledge_reset',
      knowledgeResetEpoch: idempotency.replayEvent.targetRevision ?? (state?.knowledgeResetEpoch ?? 1),
      supportResetEpoch: state?.supportResetEpoch ?? 0,
      useEpoch: state?.useEpoch ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      stateRevision: state?.stateRevision ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      clearedProjections: 0,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  const currentStateRevision = existingState?.stateRevision ?? 0
  if (currentStateRevision !== input.expectedStateRevision) {
    throw new LearnInputValidationError(
      `Optimistic state revision conflict: expected ${input.expectedStateRevision}, found ${currentStateRevision}`,
    )
  }

  const now = input.now ?? Date.now()
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)
  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)

  const nextKnowledgeResetEpoch = state.knowledgeResetEpoch + 1
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  await ctx.db.patch(state._id, {
    knowledgeResetEpoch: nextKnowledgeResetEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'knowledge_reset',
    actor: 'owner',
    reasonCode,
    targetRevision: nextKnowledgeResetEpoch,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const laggingProjections = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_appliedInvalidationEpoch', q =>
      q.eq('userId', userId).lt('appliedInvalidationEpoch', nextInvalidationEpoch),
    )
    .take(BATCH_SIZE + 1)

  let clearedProjections = 0
  for (const projection of laggingProjections.slice(0, BATCH_SIZE)) {
    await ctx.db.patch(projection._id, {
      stale: true,
      knowledgeUncertainty: 'unknown',
      knowledgeDirection: 'none',
      knowledgePositiveWeightUnits: 0,
      knowledgeNegativeWeightUnits: 0,
      knowledgeFreshWeightUnits: 0,
      knowledgePosteriorMean: 0.5,
      knowledgePosteriorDispersion: PRIOR_DISPERSION,
      knowledgeGroupCount: 0,
      knowledgeDistinctCaseCount: 0,
      knowledgeFreshDistinctCaseCount: 0,
      knowledgeLatestAcceptedAtUtcMs: undefined,
      knowledgeReasonCode: 'knowledge_reset',
      updatedAt: now,
    })
    clearedProjections++
  }

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'authority_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'authority_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind: 'knowledge_reset',
    knowledgeResetEpoch: nextKnowledgeResetEpoch,
    supportResetEpoch: state.supportResetEpoch,
    useEpoch: state.useEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    stateRevision: nextStateRevision,
    reasonCode,
    clearedProjections,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

/**
 * Advances `supportResetEpoch` and `invalidationEpoch`, clears derived Support
 * projection fields via bounded batch work without touching sealed work,
 * mastery rungs, or Knowledge estimates, and logs a timestamped `support_reset`
 * event so pre-reset late Support scores stay on the original side of the reset.
 */
export async function clearSupportObservationsInTx(
  ctx: MutationCtx,
  userId: string,
  input: ClearEstimatesInput,
): Promise<ResetCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedStateRevision, 'expectedStateRevision', 0)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_support_reset')

  const requestDigest = sha256LearnDigest({
    op: 'clearSupportObservations',
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    expectedStateRevision: input.expectedStateRevision,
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
      eventKind: 'support_reset',
      knowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
      supportResetEpoch: idempotency.replayEvent.targetRevision ?? (state?.supportResetEpoch ?? 1),
      useEpoch: state?.useEpoch ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      stateRevision: state?.stateRevision ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      clearedProjections: 0,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  const currentStateRevision = existingState?.stateRevision ?? 0
  if (currentStateRevision !== input.expectedStateRevision) {
    throw new LearnInputValidationError(
      `Optimistic state revision conflict: expected ${input.expectedStateRevision}, found ${currentStateRevision}`,
    )
  }

  const now = input.now ?? Date.now()
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)
  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)

  const nextSupportResetEpoch = state.supportResetEpoch + 1
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  await ctx.db.patch(state._id, {
    supportResetEpoch: nextSupportResetEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'support_reset',
    actor: 'owner',
    reasonCode,
    targetRevision: nextSupportResetEpoch,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const laggingProjections = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_appliedInvalidationEpoch', q =>
      q.eq('userId', userId).lt('appliedInvalidationEpoch', nextInvalidationEpoch),
    )
    .take(BATCH_SIZE + 1)

  let clearedProjections = 0
  for (const projection of laggingProjections.slice(0, BATCH_SIZE)) {
    await ctx.db.patch(projection._id, {
      stale: true,
      supportAvailability: 'unknown',
      supportObservationCount: 0,
      supportHelpObservationCount: 0,
      supportHelpUsedCount: 0,
      supportHelpRate: undefined,
      supportHelpActionable: false,
      supportErrorObservationCount: 0,
      supportErrorCount: 0,
      supportErrorRate: undefined,
      supportErrorActionable: false,
      supportConfidencePairCount: 0,
      supportConfidenceMeanError: undefined,
      supportConfidenceMeanSquaredError: undefined,
      supportRecurringMisconceptionTags: [],
      supportActionableReasonCodes: [],
      updatedAt: now,
    })
    clearedProjections++
  }

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'authority_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'authority_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind: 'support_reset',
    knowledgeResetEpoch: state.knowledgeResetEpoch,
    supportResetEpoch: nextSupportResetEpoch,
    useEpoch: state.useEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    stateRevision: nextStateRevision,
    reasonCode,
    clearedProjections,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

// ============================================================================
// Pause / Re-enable Personalization: setPersonalizationEnabled (#474)
// ============================================================================

export const personalizationCommandReceiptValidator = v.object({
  eventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  eventKind: v.union(v.literal('model_disabled'), v.literal('model_reenabled')),
  enabled: v.boolean(),
  useEpoch: v.number(),
  knowledgeResetEpoch: v.number(),
  supportResetEpoch: v.number(),
  invalidationEpoch: v.number(),
  stateRevision: v.number(),
  disabledAtUtcMs: v.optional(v.number()),
  reenabledAtUtcMs: v.optional(v.number()),
  reasonCode: v.string(),
  invalidatedBriefSnapshots: v.number(),
  continuationScheduled: v.boolean(),
  createdAt: v.number(),
  replayed: v.boolean(),
})

export type PersonalizationCommandReceipt = Readonly<{
  eventId: Id<'learnLearnerModelEvents'>
  sequence: number
  eventKind: 'model_disabled' | 'model_reenabled'
  enabled: boolean
  useEpoch: number
  knowledgeResetEpoch: number
  supportResetEpoch: number
  invalidationEpoch: number
  stateRevision: number
  disabledAtUtcMs?: number
  reenabledAtUtcMs?: number
  reasonCode: string
  invalidatedBriefSnapshots: number
  continuationScheduled: boolean
  createdAt: number
  replayed: boolean
}>

export type SetPersonalizationEnabledInput = Readonly<{
  enabled: boolean
  expectedStateRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

/**
 * Toggles personalization on/off:
 * - `enabled: false`: pauses personalization, stops ingestion, marks derived
 *   projections unavailable, and invalidates future model-context Briefs while
 *   leaving saved explicit preferences intact for future reuse.
 * - `enabled: true`: starts a fresh epoch (`useEpoch + 1`, `knowledgeResetEpoch + 1`,
 *   `supportResetEpoch + 1`, `reenabledAtUtcMs = now`) with ZERO catch-up of
 *   paused-window or pre-pause events, reusing only active explicit preferences.
 */
export async function setPersonalizationEnabledInTx(
  ctx: MutationCtx,
  userId: string,
  input: SetPersonalizationEnabledInput,
): Promise<PersonalizationCommandReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedStateRevision, 'expectedStateRevision', 0)
  const eventKind = input.enabled ? 'model_reenabled' as const : 'model_disabled' as const
  const reasonCode = normalizeModelControlReasonCode(
    input.reasonCode,
    input.enabled ? 'owner_personalization_reenabled' : 'owner_personalization_paused',
  )

  const requestDigest = sha256LearnDigest({
    op: 'setPersonalizationEnabled',
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    enabled: input.enabled,
    expectedStateRevision: input.expectedStateRevision,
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
      eventKind,
      enabled: input.enabled,
      useEpoch: idempotency.replayEvent.targetRevision ?? (state?.useEpoch ?? 1),
      knowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
      supportResetEpoch: state?.supportResetEpoch ?? 0,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      stateRevision: state?.stateRevision ?? 1,
      ...(state?.disabledAtUtcMs !== undefined ? { disabledAtUtcMs: state.disabledAtUtcMs } : {}),
      ...(state?.reenabledAtUtcMs !== undefined ? { reenabledAtUtcMs: state.reenabledAtUtcMs } : {}),
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  const currentStateRevision = existingState?.stateRevision ?? 0
  if (currentStateRevision !== input.expectedStateRevision) {
    throw new LearnInputValidationError(
      `Optimistic state revision conflict: expected ${input.expectedStateRevision}, found ${currentStateRevision}`,
    )
  }
  const currentEnabled = existingState?.enabled ?? true
  if (currentEnabled === input.enabled) {
    throw new LearnInputValidationError(
      input.enabled ? 'Personalization is already enabled' : 'Personalization is already paused',
    )
  }

  const rawNow = input.now ?? Date.now()
  const effectiveNow = input.enabled && existingState?.disabledAtUtcMs !== undefined
    ? Math.max(rawNow, existingState.disabledAtUtcMs + 1)
    : !input.enabled && existingState?.reenabledAtUtcMs !== undefined
      ? Math.max(rawNow, existingState.reenabledAtUtcMs + 1)
      : rawNow
  const hadExistingState = existingState !== null
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, effectiveNow, input.enabled)
  const hasProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const wasFenced = isAuthorityFenceActive(state)

  const nextUseEpoch = input.enabled
    ? (hadExistingState ? state.useEpoch + 1 : 1)
    : state.useEpoch
  const nextKnowledgeResetEpoch = input.enabled && hadExistingState
    ? state.knowledgeResetEpoch + 1
    : state.knowledgeResetEpoch
  const nextSupportResetEpoch = input.enabled && hadExistingState
    ? state.supportResetEpoch + 1
    : state.supportResetEpoch
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!hasProjections && !wasFenced)
    ? nextInvalidationEpoch
    : state.appliedInvalidationEpoch
  const nextStateRevision = state.stateRevision + 1
  const nextSequence = state.lastEventSequence + 1

  const nextDisabledAtUtcMs = input.enabled ? state.disabledAtUtcMs : effectiveNow
  const nextReenabledAtUtcMs = input.enabled ? effectiveNow : state.reenabledAtUtcMs

  await ctx.db.patch(state._id, {
    enabled: input.enabled,
    useEpoch: nextUseEpoch,
    knowledgeResetEpoch: nextKnowledgeResetEpoch,
    supportResetEpoch: nextSupportResetEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: nextAppliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    ...(nextDisabledAtUtcMs !== undefined ? { disabledAtUtcMs: nextDisabledAtUtcMs } : {}),
    ...(nextReenabledAtUtcMs !== undefined ? { reenabledAtUtcMs: nextReenabledAtUtcMs } : {}),
    updatedAt: effectiveNow,
  })

  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind,
    actor: 'owner',
    reasonCode,
    targetRevision: nextUseEpoch,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: effectiveNow,
  })

  const laggingProjections = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_appliedInvalidationEpoch', q =>
      q.eq('userId', userId).lt('appliedInvalidationEpoch', nextInvalidationEpoch),
    )
    .take(BATCH_SIZE + 1)

  for (const projection of laggingProjections.slice(0, BATCH_SIZE)) {
    await ctx.db.patch(projection._id, {
      stale: true,
      knowledgeUncertainty: input.enabled ? 'unknown' : 'unavailable',
      knowledgeDirection: 'none',
      knowledgePositiveWeightUnits: 0,
      knowledgeNegativeWeightUnits: 0,
      knowledgeFreshWeightUnits: 0,
      knowledgePosteriorMean: 0.5,
      knowledgePosteriorDispersion: PRIOR_DISPERSION,
      knowledgeGroupCount: 0,
      knowledgeDistinctCaseCount: 0,
      knowledgeFreshDistinctCaseCount: 0,
      knowledgeLatestAcceptedAtUtcMs: undefined,
      knowledgeReasonCode: input.enabled ? 'personalization_reenabled' : 'personalization_paused',
      supportAvailability: input.enabled ? 'unknown' : 'unavailable',
      supportObservationCount: 0,
      supportHelpObservationCount: 0,
      supportHelpUsedCount: 0,
      supportHelpRate: undefined,
      supportHelpActionable: false,
      supportErrorObservationCount: 0,
      supportErrorCount: 0,
      supportErrorRate: undefined,
      supportErrorActionable: false,
      supportConfidencePairCount: 0,
      supportConfidenceMeanError: undefined,
      supportConfidenceMeanSquaredError: undefined,
      supportRecurringMisconceptionTags: [],
      supportActionableReasonCodes: [],
      updatedAt: effectiveNow,
    })
  }

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'authority_changed',
    effectiveNow,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'authority_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: hasProjections || wasFenced,
    now: effectiveNow,
  })

  return {
    eventId,
    sequence: nextSequence,
    eventKind,
    enabled: input.enabled,
    useEpoch: nextUseEpoch,
    knowledgeResetEpoch: nextKnowledgeResetEpoch,
    supportResetEpoch: nextSupportResetEpoch,
    invalidationEpoch: nextInvalidationEpoch,
    stateRevision: nextStateRevision,
    ...(nextDisabledAtUtcMs !== undefined ? { disabledAtUtcMs: nextDisabledAtUtcMs } : {}),
    ...(nextReenabledAtUtcMs !== undefined ? { reenabledAtUtcMs: nextReenabledAtUtcMs } : {}),
    reasonCode,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: effectiveNow,
    replayed: false,
  }
}

// ============================================================================
// Evidence Disputes: openEvidenceDispute & withdrawEvidenceDispute (#474)
// ============================================================================

export const openEvidenceDisputeReceiptValidator = v.object({
  disputeEventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  disputeKind: learnDisputeKindValidator,
  disputeLayer: learnLearnerModelDisputeLayerValidator,
  disputeStatus: learnLearnerModelDisputeStatusValidator,
  targetKey: v.optional(v.string()),
  disputedSubmissionId: v.optional(v.id('learnResponses')),
  disputedObservationLinkId: v.optional(v.id('learnConceptObservationLinks')),
  markedObservationLinks: v.number(),
  stateRevision: v.number(),
  invalidationEpoch: v.number(),
  reasonCode: v.string(),
  invalidatedBriefSnapshots: v.number(),
  continuationScheduled: v.boolean(),
  createdAt: v.number(),
  replayed: v.boolean(),
})

export type OpenEvidenceDisputeReceipt = Readonly<{
  disputeEventId: Id<'learnLearnerModelEvents'>
  sequence: number
  disputeKind: LearnDisputeKind
  disputeLayer: LearnDisputeLayer
  disputeStatus: 'open' | 'withdrawn'
  targetKey?: string
  disputedSubmissionId?: Id<'learnResponses'>
  disputedObservationLinkId?: Id<'learnConceptObservationLinks'>
  markedObservationLinks: number
  stateRevision: number
  invalidationEpoch: number
  reasonCode: string
  invalidatedBriefSnapshots: number
  continuationScheduled: boolean
  createdAt: number
  replayed: boolean
}>

export type OpenEvidenceDisputeInput = Readonly<{
  disputeKind: LearnDisputeKind
  disputeLayer?: LearnDisputeLayer
  disputedSubmissionId?: Id<'learnResponses'>
  disputedObservationLinkId?: Id<'learnConceptObservationLinks'>
  conceptId?: Id<'learnConcepts'>
  capabilityId?: Id<'learnConceptCapabilities'>
  expectedStateRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

function resolveDefaultDisputeLayer(
  disputeKind: LearnDisputeKind,
  requestedLayer: LearnDisputeLayer | undefined,
  linkUseKind: Doc<'learnConceptObservationLinks'>['useKind'] | null,
): LearnDisputeLayer {
  if (disputeKind === 'support') {
    if (requestedLayer !== undefined && requestedLayer !== 'support') {
      throw new LearnInputValidationError("Support dispute can only target the 'support' layer")
    }
    return 'support'
  }
  if (linkUseKind === 'support_only') {
    if (requestedLayer !== undefined && requestedLayer !== 'support') {
      throw new LearnInputValidationError("Support-only observation link can only be disputed on the 'support' layer")
    }
    return 'support'
  }
  return requestedLayer ?? 'both'
}

/**
 * Opens an owner evidence dispute (Result, Observation Link, Support,
 * Assistance, or Concept/Target). Validates ownership & scope, stamps
 * `learnResponses.hasPhaseEDependencies = true`, marks affected observation
 * links when full-link coverage applies, inserts an open `evidence_disputed`
 * event, advances `invalidationEpoch`, and enqueues bounded rebuilds so
 * affected layer(s) are immediately withheld while open without ever
 * strengthening remaining evidence or awarding mastery.
 */
export async function openEvidenceDisputeInTx(
  ctx: MutationCtx,
  userId: string,
  input: OpenEvidenceDisputeInput,
): Promise<OpenEvidenceDisputeReceipt> {
  const owner = await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedStateRevision, 'expectedStateRevision', 0)
  const reasonCode = normalizeModelControlReasonCode(
    input.reasonCode,
    `owner_dispute_${input.disputeKind}`,
  )

  if ((input.conceptId !== undefined) !== (input.capabilityId !== undefined)) {
    throw new LearnInputValidationError('Both conceptId and capabilityId are required when scoping a dispute to a target')
  }

  if (input.disputeKind === 'observation_link' && !input.disputedObservationLinkId) {
    throw new LearnInputValidationError("disputeKind 'observation_link' requires disputedObservationLinkId")
  }
  if (
    (input.disputeKind === 'result' || input.disputeKind === 'assistance')
    && !input.disputedSubmissionId
    && !input.disputedObservationLinkId
  ) {
    throw new LearnInputValidationError(
      `disputeKind '${input.disputeKind}' requires disputedSubmissionId or disputedObservationLinkId`,
    )
  }
  if (input.disputeKind === 'concept_target') {
    if (!input.conceptId || !input.capabilityId) {
      throw new LearnInputValidationError("disputeKind 'concept_target' requires conceptId and capabilityId")
    }
    if (input.disputedSubmissionId || input.disputedObservationLinkId) {
      throw new LearnInputValidationError("disputeKind 'concept_target' cannot include submission or observation link IDs")
    }
  }
  if (!input.disputedObservationLinkId && !input.disputedSubmissionId && !input.conceptId) {
    throw new LearnInputValidationError('Dispute must identify a submission, observation link, or (conceptId, capabilityId) target')
  }

  const requestDigest = sha256LearnDigest({
    op: 'openEvidenceDispute',
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    disputeKind: input.disputeKind,
    disputeLayer: input.disputeLayer ?? null,
    disputedSubmissionId: input.disputedSubmissionId ? String(input.disputedSubmissionId) : null,
    disputedObservationLinkId: input.disputedObservationLinkId ? String(input.disputedObservationLinkId) : null,
    conceptId: input.conceptId ? String(input.conceptId) : null,
    capabilityId: input.capabilityId ? String(input.capabilityId) : null,
    expectedStateRevision: input.expectedStateRevision,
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
      disputeEventId: idempotency.replayEvent._id,
      sequence: idempotency.replayEvent.sequence,
      disputeKind: input.disputeKind,
      disputeLayer: idempotency.replayEvent.disputeLayer ?? (input.disputeLayer ?? 'both'),
      disputeStatus: idempotency.replayEvent.disputeStatus ?? 'open',
      ...(idempotency.replayEvent.targetKey !== undefined ? { targetKey: idempotency.replayEvent.targetKey } : {}),
      ...(idempotency.replayEvent.disputedSubmissionId !== undefined
        ? { disputedSubmissionId: idempotency.replayEvent.disputedSubmissionId }
        : {}),
      ...(idempotency.replayEvent.disputedObservationLinkId !== undefined
        ? { disputedObservationLinkId: idempotency.replayEvent.disputedObservationLinkId }
        : {}),
      markedObservationLinks: 0,
      stateRevision: state?.stateRevision ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  // Validate ownership & scope of all referenced documents BEFORE state writes.
  let scopedTarget: {
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
    targetKey: string
  } | null = null
  if (input.conceptId && input.capabilityId) {
    const concept = await ctx.db.get(input.conceptId)
    if (!concept || concept.userId !== userId) {
      throw new LearnAccessError('Concept not found for authenticated owner')
    }
    const capability = await ctx.db.get(input.capabilityId)
    if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
      throw new LearnAccessError('Capability contract not found for authenticated owner')
    }
    scopedTarget = {
      conceptId: concept._id,
      capabilityId: capability._id,
      targetKey: buildConceptTargetKey(concept._id, capability._id),
    }
  }

  let disputedLink: Doc<'learnConceptObservationLinks'> | null = null
  if (input.disputedObservationLinkId) {
    const link = await ctx.db.get(input.disputedObservationLinkId)
    if (!link || link.userId !== userId) {
      throw new LearnAccessError('Observation link not found for authenticated owner')
    }
    if (link.status === 'invalidated' || link.status === 'withdrawn') {
      throw new LearnInputValidationError('Cannot dispute an invalidated or withdrawn observation link')
    }
    if (input.disputedSubmissionId && link.submissionId !== input.disputedSubmissionId) {
      throw new LearnInputValidationError('disputedObservationLinkId does not belong to disputedSubmissionId')
    }
    if (scopedTarget && link.targetKey !== scopedTarget.targetKey) {
      throw new LearnInputValidationError('disputedObservationLinkId does not match (conceptId, capabilityId)')
    }
    disputedLink = link
    scopedTarget = {
      conceptId: link.conceptId,
      capabilityId: link.capabilityId,
      targetKey: link.targetKey,
    }
  }

  let disputedSubmission: Doc<'learnResponses'> | null = null
  const submissionIdToLoad = input.disputedSubmissionId ?? disputedLink?.submissionId
  if (submissionIdToLoad) {
    const submission = await ctx.db.get(submissionIdToLoad)
    if (!submission || submission.userId !== userId) {
      throw new LearnAccessError('Response submission not found for authenticated owner')
    }
    disputedSubmission = submission
  }

  const effectiveDisputeLayer = resolveDefaultDisputeLayer(
    input.disputeKind,
    input.disputeLayer,
    disputedLink?.useKind ?? null,
  )

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  const currentStateRevision = existingState?.stateRevision ?? 0
  if (currentStateRevision !== input.expectedStateRevision) {
    throw new LearnInputValidationError(
      `Optimistic state revision conflict: expected ${input.expectedStateRevision}, found ${currentStateRevision}`,
    )
  }

  // Gather candidate observation links cleanly via bounded indexed query.
  const affectedLinks: Doc<'learnConceptObservationLinks'>[] = []
  const affectedTargets = new Map<string, {
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
    targetKey: string
  }>()

  if (scopedTarget) {
    affectedTargets.set(scopedTarget.targetKey, scopedTarget)
  }

  if (disputedLink) {
    affectedLinks.push(disputedLink)
  } else if (disputedSubmission) {
    const subLinksRaw = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', disputedSubmission._id),
      )
      .take(MAX_SUBMISSION_DISPUTE_LINKS + 1)
    if (subLinksRaw.length > MAX_SUBMISSION_DISPUTE_LINKS) {
      throw new LearnInputValidationError('Submission has too many observation links to dispute in a single transaction')
    }
    for (const link of subLinksRaw) {
      if (link.status === 'invalidated' || link.status === 'withdrawn') continue
      if (scopedTarget && link.targetKey !== scopedTarget.targetKey) continue
      affectedLinks.push(link)
      affectedTargets.set(link.targetKey, {
        conceptId: link.conceptId,
        capabilityId: link.capabilityId,
        targetKey: link.targetKey,
      })
    }
  }

  const now = input.now ?? Date.now()
  const { state } = await ensureControlModelStateInTx(ctx, userId, owner, now)

  // Stamp `learnResponses.hasPhaseEDependencies = true` on any referenced response doc.
  if (disputedSubmission) {
    await stampSubmissionHasPhaseEDependenciesInTx(ctx, disputedSubmission)
  }

  let markedObservationLinks = 0
  for (const link of affectedLinks) {
    if (link.status === 'admitted' && shouldMarkLinkDisputed(link.useKind, effectiveDisputeLayer)) {
      await ctx.db.patch(link._id, {
        status: 'disputed',
        invalidatedAt: link.invalidatedAt ?? now,
        invalidationReason: reasonCode,
      })
      markedObservationLinks++
    }
  }

  const hasExistingProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const willHaveProjections = hasExistingProjections || affectedTargets.size > 0
  const wasFenced = isAuthorityFenceActive(state)

  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!willHaveProjections && !wasFenced)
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

  const updatedState = (await ctx.db.get(state._id))!

  const eventTargetKey = scopedTarget?.targetKey
  const eventLinkId = disputedLink?._id
  // Link-scoped disputes already store `targetKey` + `disputedObservationLinkId`
  // (read by E9 via `by_userId_and_disputeStatus_and_targetKey`); omit
  // `disputedSubmissionId` on those rows so link churn never pollutes
  // `by_userId_and_disputedSubmissionId`.
  const eventSubmissionId = eventLinkId !== undefined ? undefined : disputedSubmission?._id

  const disputeEventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'evidence_disputed',
    actor: 'owner',
    reasonCode,
    ...(eventTargetKey !== undefined ? { targetKey: eventTargetKey } : {}),
    disputeLayer: effectiveDisputeLayer,
    disputeStatus: 'open',
    ...(eventSubmissionId !== undefined ? { disputedSubmissionId: eventSubmissionId } : {}),
    ...(eventLinkId !== undefined ? { disputedObservationLinkId: eventLinkId } : {}),
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  for (const target of affectedTargets.values()) {
    await ensureTargetProjectionStaleInTx(ctx, userId, updatedState, target, reasonCode, now)
  }

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'authority_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'authority_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: willHaveProjections || wasFenced,
    now,
  })

  return {
    disputeEventId,
    sequence: nextSequence,
    disputeKind: input.disputeKind,
    disputeLayer: effectiveDisputeLayer,
    disputeStatus: 'open',
    ...(eventTargetKey !== undefined ? { targetKey: eventTargetKey } : {}),
    ...(eventSubmissionId !== undefined ? { disputedSubmissionId: eventSubmissionId } : {}),
    ...(eventLinkId !== undefined ? { disputedObservationLinkId: eventLinkId } : {}),
    markedObservationLinks,
    stateRevision: nextStateRevision,
    invalidationEpoch: nextInvalidationEpoch,
    reasonCode,
    invalidatedBriefSnapshots: briefInvalidation.invalidatedBriefSnapshots,
    continuationScheduled,
    createdAt: now,
    replayed: false,
  }
}

export const withdrawEvidenceDisputeReceiptValidator = v.object({
  eventId: v.id('learnLearnerModelEvents'),
  withdrawnDisputeEventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  disputeStatus: v.literal('withdrawn'),
  restoredObservationLinks: v.number(),
  stateRevision: v.number(),
  invalidationEpoch: v.number(),
  reasonCode: v.string(),
  invalidatedBriefSnapshots: v.number(),
  continuationScheduled: v.boolean(),
  createdAt: v.number(),
  replayed: v.boolean(),
})

export type WithdrawEvidenceDisputeReceipt = Readonly<{
  eventId: Id<'learnLearnerModelEvents'>
  withdrawnDisputeEventId: Id<'learnLearnerModelEvents'>
  sequence: number
  disputeStatus: 'withdrawn'
  restoredObservationLinks: number
  stateRevision: number
  invalidationEpoch: number
  reasonCode: string
  invalidatedBriefSnapshots: number
  continuationScheduled: boolean
  createdAt: number
  replayed: boolean
}>

export type WithdrawEvidenceDisputeInput = Readonly<{
  disputeEventId: Id<'learnLearnerModelEvents'>
  expectedStateRevision: number
  reasonCode?: string
  idempotencyKey: string
  now?: number
}>

async function hasOtherCoveringLinkDisputeInTx(
  ctx: MutationCtx,
  userId: string,
  link: Doc<'learnConceptObservationLinks'>,
  excludingEventId: Id<'learnLearnerModelEvents'>,
): Promise<boolean> {
  // Check underlying mapping authority first: never restore if the mapping itself is disputed/revoked.
  const mapping = await ctx.db.get(link.mappingId)
  if (!mapping || mapping.userId !== userId || mapping.state !== 'approved') {
    return true
  }

  const [targetEventsRaw, globalEventsRaw] = await Promise.all([
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', link.targetKey),
      )
      .take(MAX_DISPUTE_OVERLAP_SCAN + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
      )
      .take(MAX_DISPUTE_OVERLAP_SCAN + 1),
  ])

  // Fail closed on scan cap overflow so an overlapping open dispute is never silently cleared.
  if (targetEventsRaw.length > MAX_DISPUTE_OVERLAP_SCAN || globalEventsRaw.length > MAX_DISPUTE_OVERLAP_SCAN) {
    return true
  }

  const combined = new Map<string, Doc<'learnLearnerModelEvents'>>()
  for (const event of [...targetEventsRaw, ...globalEventsRaw]) {
    combined.set(String(event._id), event)
  }

  for (const event of combined.values()) {
    if (event._id === excludingEventId) continue
    if (event.disputeStatus !== 'open') continue
    const layer: LearnDisputeLayer = event.disputeLayer ?? 'both'
    if (!shouldMarkLinkDisputed(link.useKind, layer)) continue
    if (event.disputedObservationLinkId === link._id) {
      return true
    }
    if (
      event.disputedObservationLinkId === undefined
      && event.disputedSubmissionId === link.submissionId
      && (event.targetKey === undefined || event.targetKey === link.targetKey)
    ) {
      return true
    }
  }

  return false
}

/**
 * Withdraws an open evidence dispute anytime by its owner, restores affected
 * `learnConceptObservationLinks` back to `'admitted'` ONLY when their mapping
 * is still `'approved'` and no other open link-disputing event covers them,
 * advances `invalidationEpoch`, and enqueues bounded projection rebuilds.
 */
export async function withdrawEvidenceDisputeInTx(
  ctx: MutationCtx,
  userId: string,
  input: WithdrawEvidenceDisputeInput,
): Promise<WithdrawEvidenceDisputeReceipt> {
  await assertLiveOwnerInTx(ctx, userId)
  assertExpectedRevisionInt(input.expectedStateRevision, 'expectedStateRevision', 1)
  const reasonCode = normalizeModelControlReasonCode(input.reasonCode, 'owner_dispute_withdrawn')

  const requestDigest = sha256LearnDigest({
    op: 'withdrawEvidenceDispute',
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    disputeEventId: String(input.disputeEventId),
    expectedStateRevision: input.expectedStateRevision,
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
      withdrawnDisputeEventId: idempotency.replayEvent.withdrawnDisputeEventId ?? input.disputeEventId,
      sequence: idempotency.replayEvent.sequence,
      disputeStatus: 'withdrawn',
      restoredObservationLinks: 0,
      stateRevision: state?.stateRevision ?? 1,
      invalidationEpoch: state?.invalidationEpoch ?? 1,
      reasonCode: idempotency.replayEvent.reasonCode,
      invalidatedBriefSnapshots: 0,
      continuationScheduled: false,
      createdAt: idempotency.replayEvent.createdAt,
      replayed: true,
    }
  }

  const disputeEvent = await ctx.db.get(input.disputeEventId)
  if (!disputeEvent || disputeEvent.userId !== userId) {
    throw new LearnAccessError('Evidence dispute not found for authenticated owner')
  }
  if (disputeEvent.eventKind !== 'evidence_disputed') {
    throw new LearnInputValidationError('Referenced event is not an evidence dispute')
  }
  if (disputeEvent.disputeStatus !== 'open') {
    throw new LearnInputValidationError('Evidence dispute is already withdrawn')
  }

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    throw new LearnInputValidationError('Learner model state is not initialized')
  }
  if (state.stateRevision !== input.expectedStateRevision) {
    throw new LearnInputValidationError(
      `Optimistic state revision conflict: expected ${input.expectedStateRevision}, found ${state.stateRevision}`,
    )
  }

  // Collect & bound-check candidate links BEFORE patching `disputeEvent` so overflow fails closed atomically.
  const candidateLinks: Doc<'learnConceptObservationLinks'>[] = []
  const affectedTargets = new Map<string, {
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
    targetKey: string
  }>()

  if (disputeEvent.disputedObservationLinkId) {
    const link = await ctx.db.get(disputeEvent.disputedObservationLinkId)
    if (link && link.userId === userId) {
      candidateLinks.push(link)
      affectedTargets.set(link.targetKey, {
        conceptId: link.conceptId,
        capabilityId: link.capabilityId,
        targetKey: link.targetKey,
      })
    }
  } else if (disputeEvent.disputedSubmissionId) {
    const subLinksRaw = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', disputeEvent.disputedSubmissionId!),
      )
      .take(MAX_SUBMISSION_DISPUTE_LINKS + 1)
    if (subLinksRaw.length > MAX_SUBMISSION_DISPUTE_LINKS) {
      throw new LearnInputValidationError('Submission has too many observation links to withdraw dispute in a single transaction')
    }
    for (const link of subLinksRaw) {
      if (disputeEvent.targetKey !== undefined && link.targetKey !== disputeEvent.targetKey) continue
      candidateLinks.push(link)
      affectedTargets.set(link.targetKey, {
        conceptId: link.conceptId,
        capabilityId: link.capabilityId,
        targetKey: link.targetKey,
      })
    }
  } else if (disputeEvent.targetKey) {
    const existingProjection = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_targetKey', q =>
        q.eq('userId', userId).eq('targetKey', disputeEvent.targetKey!),
      )
      .first()
    if (existingProjection) {
      affectedTargets.set(existingProjection.targetKey, {
        conceptId: existingProjection.conceptId,
        capabilityId: existingProjection.capabilityId,
        targetKey: existingProjection.targetKey,
      })
    }
  }

  const now = input.now ?? Date.now()

  // Close the open dispute event now that all fail-closed checks passed.
  await ctx.db.patch(disputeEvent._id, {
    disputeStatus: 'withdrawn',
  })

  let restoredObservationLinks = 0
  for (const link of candidateLinks) {
    if (link.status !== 'disputed') continue
    const stillCovered = await hasOtherCoveringLinkDisputeInTx(ctx, userId, link, disputeEvent._id)
    if (!stillCovered) {
      await ctx.db.patch(link._id, {
        status: 'admitted',
        invalidatedAt: undefined,
        invalidationReason: undefined,
      })
      restoredObservationLinks++
    }
  }

  const hasExistingProjections = await ownerHasAnyProjectionsInTx(ctx, userId)
  const willHaveProjections = hasExistingProjections || affectedTargets.size > 0
  const wasFenced = isAuthorityFenceActive(state)

  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextAppliedInvalidationEpoch = (!willHaveProjections && !wasFenced)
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

  const updatedState = (await ctx.db.get(state._id))!

  // Omit `disputedSubmissionId` on `dispute_withdrawn` rows so withdrawals
  // never pollute `by_userId_and_disputedSubmissionId` (`withdrawnDisputeEventId`
  // preserves full audit lineage).
  const eventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'dispute_withdrawn',
    actor: 'owner',
    reasonCode,
    ...(disputeEvent.targetKey !== undefined ? { targetKey: disputeEvent.targetKey } : {}),
    ...(disputeEvent.disputeLayer !== undefined ? { disputeLayer: disputeEvent.disputeLayer } : {}),
    ...(disputeEvent.disputedObservationLinkId !== undefined
      ? { disputedObservationLinkId: disputeEvent.disputedObservationLinkId }
      : {}),
    withdrawnDisputeEventId: disputeEvent._id,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  for (const target of affectedTargets.values()) {
    await ensureTargetProjectionStaleInTx(ctx, userId, updatedState, target, reasonCode, now)
  }

  const briefInvalidation = await invalidateAffectedFutureBriefsBatchInTx(
    ctx,
    userId,
    'authority_changed',
    now,
  )
  const continuationScheduled = await scheduleLearnerModelControlDrainInTx(ctx, {
    userId,
    stateId: state._id,
    targetInvalidationEpoch: nextInvalidationEpoch,
    briefInvalidationReason: 'authority_changed',
    hasMoreBriefSnapshots: briefInvalidation.hasMoreBriefSnapshots,
    pendingBriefDepSnapshotIds: briefInvalidation.pendingBriefDepSnapshotIds,
    drainProjections: willHaveProjections || wasFenced,
    now,
  })

  return {
    eventId,
    withdrawnDisputeEventId: disputeEvent._id,
    sequence: nextSequence,
    disputeStatus: 'withdrawn',
    restoredObservationLinks,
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
// Payload-Safe Authenticated Owner Queries (#474)
// ============================================================================

export const ownerPreferenceSummaryValidator = v.object({
  preferenceId: v.id('learnLearnerModelPreferences'),
  policyVersion: v.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
  key: learnExplicitPreferenceKeyValidator,
  state: learnExplicitPreferenceStateValidator,
  revision: v.number(),
  cataloguePreferenceId: v.optional(v.string()),
  paceValue: v.optional(learnExplicitPaceValidator),
  exampleInterests: v.optional(v.array(v.string())),
  updatedAt: v.number(),
})

export const learnerModelStateResponsePayloadValidator = v.object({
  version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  status: v.literal('ok'),
  materialized: v.boolean(),
  enabled: v.boolean(),
  useEpoch: v.number(),
  knowledgeResetEpoch: v.number(),
  supportResetEpoch: v.number(),
  invalidationEpoch: v.number(),
  appliedInvalidationEpoch: v.number(),
  authorityFenceActive: v.boolean(),
  stateRevision: v.number(),
  disabledAtUtcMs: v.optional(v.number()),
  reenabledAtUtcMs: v.optional(v.number()),
  openDisputeCount: v.number(),
  hasMoreOpenDisputes: v.boolean(),
  preferences: v.array(ownerPreferenceSummaryValidator),
  effectivePreferences: v.array(resolvedPreferenceEntryValidator),
})

export type OwnerPreferenceSummary = Readonly<{
  preferenceId: Id<'learnLearnerModelPreferences'>
  policyVersion: typeof LEARN_V2_EXPLICIT_PREFERENCES_VERSION
  key: LearnExplicitPreferenceKey
  state: LearnExplicitPreferenceState
  revision: number
  cataloguePreferenceId?: string
  paceValue?: LearnExplicitPace
  exampleInterests?: string[]
  updatedAt: number
}>

export type LearnerModelStateResponse = Readonly<{
  version: typeof LEARN_V2_LEARNER_MODEL_VERSION
  status: 'ok'
  materialized: boolean
  enabled: boolean
  useEpoch: number
  knowledgeResetEpoch: number
  supportResetEpoch: number
  invalidationEpoch: number
  appliedInvalidationEpoch: number
  authorityFenceActive: boolean
  stateRevision: number
  disabledAtUtcMs?: number
  reenabledAtUtcMs?: number
  openDisputeCount: number
  hasMoreOpenDisputes: boolean
  preferences: OwnerPreferenceSummary[]
  effectivePreferences: Array<{
    key: ResolvedPreferenceEntry['key']
    source: ResolvedPreferenceEntry['source']
    cataloguePreferenceId?: string
    paceValue?: LearnExplicitPace
    exampleInterests?: string[]
    threadValue?: string
    ownerState: ResolvedPreferenceEntry['ownerState']
    ownerRevision: number | null
    ownerPreferenceId: Id<'learnLearnerModelPreferences'> | null
    threadState: ResolvedPreferenceEntry['threadState']
    threadRevision: number | null
    threadPreferenceId: Id<'learningThreadPreferences'> | null
  }>
}>

export async function getLearnerModelStateInTx(
  ctx: QueryCtx,
  userId: string,
  input: {
    learningVoidId?: Id<'learningVoids'>
    threadId?: Id<'learningThreads'>
  } = {},
): Promise<LearnerModelStateResponse> {
  await assertLiveOwnerInTx(ctx, userId)

  const [state, prefRows, openDisputeRows, resolved] = await Promise.all([
    ctx.db
      .query('learnLearnerModelState')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .first(),
    ctx.db
      .query('learnLearnerModelPreferences')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(LEARN_EXPLICIT_PREFERENCE_KEYS.length + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open'),
      )
      .take(MAX_OPEN_DISPUTES_READ + 1),
    resolveEffectivePreferencesInTx(ctx, userId, {
      learningVoidId: input.learningVoidId,
      threadId: input.threadId,
    }),
  ])

  if (prefRows.length > LEARN_EXPLICIT_PREFERENCE_KEYS.length) {
    throw new LearnInputValidationError('Owner explicit preference inventory exceeded canonical key bound')
  }

  const keyOrder = new Map<LearnExplicitPreferenceKey, number>(
    LEARN_EXPLICIT_PREFERENCE_KEYS.map((key, idx) => [key, idx]),
  )
  const preferences: OwnerPreferenceSummary[] = prefRows
    .sort((left, right) => (keyOrder.get(left.key) ?? 99) - (keyOrder.get(right.key) ?? 99))
    .map(row => ({
      preferenceId: row._id,
      policyVersion: row.policyVersion,
      key: row.key,
      state: row.state,
      revision: row.revision,
      ...(row.cataloguePreferenceId !== undefined ? { cataloguePreferenceId: row.cataloguePreferenceId } : {}),
      ...(row.paceValue !== undefined ? { paceValue: row.paceValue } : {}),
      ...(row.exampleInterests !== undefined ? { exampleInterests: [...row.exampleInterests] } : {}),
      updatedAt: row.updatedAt,
    }))

  const effectivePreferences = resolved.entries.map(entry => ({
    key: entry.key,
    source: entry.source,
    ...(entry.cataloguePreferenceId !== undefined ? { cataloguePreferenceId: entry.cataloguePreferenceId } : {}),
    ...(entry.paceValue !== undefined ? { paceValue: entry.paceValue } : {}),
    ...(entry.exampleInterests !== undefined ? { exampleInterests: [...entry.exampleInterests] } : {}),
    ...(entry.threadValue !== undefined ? { threadValue: entry.threadValue } : {}),
    ownerState: entry.ownerState,
    ownerRevision: entry.ownerRevision,
    ownerPreferenceId: entry.ownerPreferenceId,
    threadState: entry.threadState,
    threadRevision: entry.threadRevision,
    threadPreferenceId: entry.threadPreferenceId,
  }))

  const hasMoreOpenDisputes = openDisputeRows.length > MAX_OPEN_DISPUTES_READ
  const openDisputeCount = Math.min(openDisputeRows.length, MAX_OPEN_DISPUTES_READ)

  return {
    version: LEARN_V2_LEARNER_MODEL_VERSION,
    status: 'ok',
    materialized: state !== null,
    enabled: state?.enabled ?? true,
    useEpoch: state?.useEpoch ?? 1,
    knowledgeResetEpoch: state?.knowledgeResetEpoch ?? 0,
    supportResetEpoch: state?.supportResetEpoch ?? 0,
    invalidationEpoch: state?.invalidationEpoch ?? 0,
    appliedInvalidationEpoch: state?.appliedInvalidationEpoch ?? 0,
    authorityFenceActive: state ? isAuthorityFenceActive(state) : false,
    stateRevision: state?.stateRevision ?? 0,
    ...(state?.disabledAtUtcMs !== undefined ? { disabledAtUtcMs: state.disabledAtUtcMs } : {}),
    ...(state?.reenabledAtUtcMs !== undefined ? { reenabledAtUtcMs: state.reenabledAtUtcMs } : {}),
    openDisputeCount,
    hasMoreOpenDisputes,
    preferences,
    effectivePreferences,
  }
}

export const qualitativeProjectionSummaryValidator = v.object({
  targetKey: v.string(),
  conceptId: v.id('learnConcepts'),
  capabilityId: v.id('learnConceptCapabilities'),
  fenced: v.boolean(),
  availabilityStatus: v.union(v.literal('available'), v.literal('unknown'), v.literal('unavailable')),
  availabilityReasonCode: v.string(),
  needsReplay: v.boolean(),
  knowledge: v.object({
    uncertainty: learnKnowledgeUncertaintyValidator,
    direction: learnKnowledgeDirectionValidator,
    reasonCode: v.string(),
    groupCount: v.number(),
    distinctCaseCount: v.number(),
    freshDistinctCaseCount: v.number(),
    latestAcceptedAtUtcMs: v.union(v.number(), v.null()),
    asOfUtcMs: v.number(),
    nextAgeTransitionAtUtcMs: v.union(v.number(), v.null()),
  }),
  support: v.object({
    availability: learnSupportAvailabilityValidator,
    observationCount: v.number(),
    helpSignalActionable: v.boolean(),
    errorSignalActionable: v.boolean(),
    recurringMisconceptionTags: v.array(v.string()),
    actionableReasonCodes: v.array(v.string()),
    asOfUtcMs: v.number(),
  }),
  openDisputeCount: v.number(),
  inputRevision: v.number(),
})

export const openDisputeSummaryValidator = v.object({
  disputeEventId: v.id('learnLearnerModelEvents'),
  sequence: v.number(),
  reasonCode: v.string(),
  targetKey: v.optional(v.string()),
  disputeLayer: learnLearnerModelDisputeLayerValidator,
  disputedSubmissionId: v.optional(v.id('learnResponses')),
  disputedObservationLinkId: v.optional(v.id('learnConceptObservationLinks')),
  createdAt: v.number(),
})

export const learnerModelProjectionsResponsePayloadValidator = v.object({
  version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  status: v.literal('ok'),
  enabled: v.boolean(),
  authorityFenceActive: v.boolean(),
  invalidationEpoch: v.number(),
  appliedInvalidationEpoch: v.number(),
  projections: v.array(qualitativeProjectionSummaryValidator),
  hasMoreProjections: v.boolean(),
  openDisputes: v.array(openDisputeSummaryValidator),
  hasMoreOpenDisputes: v.boolean(),
})

export type QualitativeProjectionSummary = Readonly<{
  targetKey: string
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  fenced: boolean
  availabilityStatus: 'available' | 'unknown' | 'unavailable'
  availabilityReasonCode: string
  needsReplay: boolean
  knowledge: {
    uncertainty: LearnKnowledgeUncertainty
    direction: LearnKnowledgeDirection
    reasonCode: string
    groupCount: number
    distinctCaseCount: number
    freshDistinctCaseCount: number
    latestAcceptedAtUtcMs: number | null
    asOfUtcMs: number
    nextAgeTransitionAtUtcMs: number | null
  }
  support: {
    availability: LearnSupportAvailability
    observationCount: number
    helpSignalActionable: boolean
    errorSignalActionable: boolean
    recurringMisconceptionTags: string[]
    actionableReasonCodes: string[]
    asOfUtcMs: number
  }
  openDisputeCount: number
  inputRevision: number
}>

export type OpenDisputeSummary = Readonly<{
  disputeEventId: Id<'learnLearnerModelEvents'>
  sequence: number
  reasonCode: string
  targetKey?: string
  disputeLayer: LearnDisputeLayer
  disputedSubmissionId?: Id<'learnResponses'>
  disputedObservationLinkId?: Id<'learnConceptObservationLinks'>
  createdAt: number
}>

export type LearnerModelProjectionsResponse = Readonly<{
  version: typeof LEARN_V2_LEARNER_MODEL_VERSION
  status: 'ok'
  enabled: boolean
  authorityFenceActive: boolean
  invalidationEpoch: number
  appliedInvalidationEpoch: number
  projections: QualitativeProjectionSummary[]
  hasMoreProjections: boolean
  openDisputes: OpenDisputeSummary[]
  hasMoreOpenDisputes: boolean
}>

/**
 * Authenticated owner-scoped qualitative projections & open disputes read.
 * Strictly fences EVERY projection through E9's `readFencedLearnerModelProjectionInTx`
 * and strips ALL numeric percentages, posterior means/dispersions, rates,
 * calibration errors, gain scores, learning styles, held-out data, and internal digests.
 */
export async function getLearnerModelProjectionsInTx(
  ctx: QueryCtx,
  userId: string,
  input: {
    conceptId?: Id<'learnConcepts'>
    capabilityId?: Id<'learnConceptCapabilities'>
    limit?: number
    now?: number
  } = {},
): Promise<LearnerModelProjectionsResponse> {
  await assertLiveOwnerInTx(ctx, userId)

  if (input.capabilityId !== undefined && input.conceptId === undefined) {
    throw new LearnInputValidationError('capabilityId requires conceptId')
  }

  let scopedTargetKey: string | null = null
  let scopedConceptId: Id<'learnConcepts'> | null = null
  let scopedCapabilityId: Id<'learnConceptCapabilities'> | null = null

  if (input.conceptId) {
    const concept = await ctx.db.get(input.conceptId)
    if (!concept || concept.userId !== userId) {
      throw new LearnAccessError('Concept not found for authenticated owner')
    }
    scopedConceptId = concept._id
    if (input.capabilityId) {
      const capability = await ctx.db.get(input.capabilityId)
      if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
        throw new LearnAccessError('Capability contract not found for authenticated owner')
      }
      scopedCapabilityId = capability._id
      scopedTargetKey = buildConceptTargetKey(concept._id, capability._id)
    }
  }

  const rawLimit = input.limit ?? DEFAULT_PROJECTION_READ_LIMIT
  if (!Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PROJECTION_READ_LIMIT) {
    throw new LearnInputValidationError(`limit must be an integer between 1 and ${MAX_PROJECTION_READ_LIMIT}`)
  }

  const now = input.now ?? Date.now()
  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()

  let rawProjections: Doc<'learnLearnerModelProjections'>[]
  let hasMoreProjections = false

  if (scopedTargetKey) {
    rawProjections = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', scopedTargetKey!))
      .take(1)
  } else if (scopedConceptId) {
    const fetched = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId_and_conceptId_and_capabilityId', q =>
        q.eq('userId', userId).eq('conceptId', scopedConceptId!),
      )
      .take(rawLimit + 1)
    hasMoreProjections = fetched.length > rawLimit
    rawProjections = fetched.slice(0, rawLimit)
  } else {
    const fetched = await ctx.db
      .query('learnLearnerModelProjections')
      .withIndex('by_userId', q => q.eq('userId', userId))
      .take(rawLimit + 1)
    hasMoreProjections = fetched.length > rawLimit
    rawProjections = fetched.slice(0, rawLimit)
  }

  const targetsToRead: Array<{
    targetKey: string
    conceptId: Id<'learnConcepts'>
    capabilityId: Id<'learnConceptCapabilities'>
  }> = rawProjections.map(row => ({
    targetKey: row.targetKey,
    conceptId: row.conceptId,
    capabilityId: row.capabilityId,
  }))

  // If the caller explicitly asked for one `(conceptId, capabilityId)` target
  // that has no projection row yet, still return its fenced qualitative state.
  if (targetsToRead.length === 0 && scopedTargetKey && scopedConceptId && scopedCapabilityId) {
    targetsToRead.push({
      targetKey: scopedTargetKey,
      conceptId: scopedConceptId,
      capabilityId: scopedCapabilityId,
    })
  }

  const projections: QualitativeProjectionSummary[] = []
  for (const target of targetsToRead) {
    const fencedRead = await readFencedLearnerModelProjectionInTx(ctx, userId, {
      targetKey: target.targetKey,
      now,
    })
    if (fencedRead.status === 'disabled') continue
    projections.push({
      targetKey: target.targetKey,
      conceptId: target.conceptId,
      capabilityId: target.capabilityId,
      fenced: fencedRead.fenced,
      availabilityStatus: fencedRead.status,
      availabilityReasonCode: fencedRead.reasonCode,
      needsReplay: fencedRead.needsReplay,
      knowledge: {
        uncertainty: fencedRead.knowledge.uncertainty,
        direction: fencedRead.knowledge.direction,
        reasonCode: fencedRead.knowledge.reasonCode,
        groupCount: fencedRead.knowledge.groupCount,
        distinctCaseCount: fencedRead.knowledge.distinctCaseCount,
        freshDistinctCaseCount: fencedRead.knowledge.freshDistinctCaseCount,
        latestAcceptedAtUtcMs: fencedRead.knowledge.latestAcceptedAtUtcMs,
        asOfUtcMs: fencedRead.knowledge.asOfUtcMs,
        nextAgeTransitionAtUtcMs: fencedRead.knowledge.nextAgeTransitionAtUtcMs,
      },
      support: {
        availability: fencedRead.support.availability,
        observationCount: fencedRead.support.observationCount,
        helpSignalActionable: fencedRead.support.helpSignalActionable,
        errorSignalActionable: fencedRead.support.errorSignalActionable,
        recurringMisconceptionTags: [...fencedRead.support.recurringMisconceptionTags],
        actionableReasonCodes: [...fencedRead.support.actionableReasonCodes],
        asOfUtcMs: fencedRead.support.asOfUtcMs,
      },
      openDisputeCount: fencedRead.status === 'available' ? fencedRead.projection.openDisputeCount : 0,
      inputRevision: fencedRead.projection?.inputRevision ?? 0,
    })
  }

  const submissionMatchesScope = async (
    submissionId: Id<'learnResponses'>,
    match: { targetKey?: string, conceptId?: Id<'learnConcepts'> },
  ): Promise<boolean> => {
    const linksRaw = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', submissionId),
      )
      .take(MAX_SUBMISSION_DISPUTE_LINKS + 1)
    // Fail closed if submission exceeds link cap so a real dispute is never hidden.
    if (linksRaw.length > MAX_SUBMISSION_DISPUTE_LINKS) return true
    return linksRaw.some(link =>
      link.status !== 'invalidated'
      && link.status !== 'withdrawn'
      && (match.targetKey !== undefined
        ? link.targetKey === match.targetKey
        : match.conceptId !== undefined
          ? link.conceptId === match.conceptId
          : true),
    )
  }

  let openDisputesRaw: Doc<'learnLearnerModelEvents'>[]
  let hasMoreOpenDisputes: boolean
  if (scopedTargetKey) {
    const [targetDisputes, globalSubmissionDisputes] = await Promise.all([
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
          q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', scopedTargetKey!),
        )
        .take(MAX_OPEN_DISPUTES_READ + 1),
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
          q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
        )
        .take(MAX_OPEN_DISPUTES_READ + 1),
    ])
    const merged = [...targetDisputes.slice(0, MAX_OPEN_DISPUTES_READ)]
    for (const event of globalSubmissionDisputes.slice(0, MAX_OPEN_DISPUTES_READ)) {
      if (event.disputedSubmissionId === undefined) continue
      if (await submissionMatchesScope(event.disputedSubmissionId, { targetKey: scopedTargetKey })) {
        merged.push(event)
      }
    }
    hasMoreOpenDisputes = targetDisputes.length > MAX_OPEN_DISPUTES_READ
      || globalSubmissionDisputes.length > MAX_OPEN_DISPUTES_READ
      || merged.length > MAX_OPEN_DISPUTES_READ
    openDisputesRaw = merged.slice(0, MAX_OPEN_DISPUTES_READ)
  } else if (scopedConceptId) {
    const conceptPrefix = `concept:${scopedConceptId}:capability:`
    const [conceptTargetDisputes, globalSubmissionDisputes] = await Promise.all([
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
          q.eq('userId', userId)
            .eq('disputeStatus', 'open')
            .gte('targetKey', conceptPrefix)
            .lt('targetKey', `${conceptPrefix}\uffff`),
        )
        .take(MAX_OPEN_DISPUTES_READ + 1),
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
          q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
        )
        .take(MAX_OPEN_DISPUTES_READ + 1),
    ])
    const merged = [...conceptTargetDisputes.slice(0, MAX_OPEN_DISPUTES_READ)]
    for (const event of globalSubmissionDisputes.slice(0, MAX_OPEN_DISPUTES_READ)) {
      if (event.disputedSubmissionId === undefined) continue
      if (await submissionMatchesScope(event.disputedSubmissionId, { conceptId: scopedConceptId })) {
        merged.push(event)
      }
    }
    hasMoreOpenDisputes = conceptTargetDisputes.length > MAX_OPEN_DISPUTES_READ
      || globalSubmissionDisputes.length > MAX_OPEN_DISPUTES_READ
      || merged.length > MAX_OPEN_DISPUTES_READ
    openDisputesRaw = merged.slice(0, MAX_OPEN_DISPUTES_READ)
  } else {
    const fetched = await ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open'),
      )
      .take(MAX_OPEN_DISPUTES_READ + 1)
    hasMoreOpenDisputes = fetched.length > MAX_OPEN_DISPUTES_READ
    openDisputesRaw = fetched.slice(0, MAX_OPEN_DISPUTES_READ)
  }

  const openDisputes: OpenDisputeSummary[] = openDisputesRaw
    .map(event => ({
      disputeEventId: event._id,
      sequence: event.sequence,
      reasonCode: event.reasonCode,
      ...(event.targetKey !== undefined ? { targetKey: event.targetKey } : {}),
      disputeLayer: event.disputeLayer ?? 'both',
      ...(event.disputedSubmissionId !== undefined ? { disputedSubmissionId: event.disputedSubmissionId } : {}),
      ...(event.disputedObservationLinkId !== undefined
        ? { disputedObservationLinkId: event.disputedObservationLinkId }
        : {}),
      createdAt: event.createdAt,
    }))

  return {
    version: LEARN_V2_LEARNER_MODEL_VERSION,
    status: 'ok',
    enabled: state?.enabled ?? true,
    authorityFenceActive: state ? isAuthorityFenceActive(state) : false,
    invalidationEpoch: state?.invalidationEpoch ?? 0,
    appliedInvalidationEpoch: state?.appliedInvalidationEpoch ?? 0,
    projections,
    hasMoreProjections,
    openDisputes,
    hasMoreOpenDisputes,
  }
}
