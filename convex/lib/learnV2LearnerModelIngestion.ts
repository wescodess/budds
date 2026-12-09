import { ADAPTIVE_MISCONCEPTION_TAGS } from '../../shared/adaptive-controlled-feedback'
import {
  HAS_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from '../../shared/learn-phase-e-capabilities'
import {
  LEARN_CONCEPT_IDENTITY_LIMITS,
  qualifiesConceptObservation,
} from '../../shared/learn-concept-identity'
import {
  LearnAccessError,
  LearnInputValidationError,
} from '../../shared/learn-v2-errors'
import {
  LEARN_LEARNER_MODEL_LIMITS,
  roundLearnerModelDecimal,
} from '../../shared/learn-v2-learner-model'
import { LEARN_V2_RETAINED_PROMOTION_INELIGIBLE } from '../../shared/learn-v2-responses'
import { sha256LearnDigest } from '../../shared/learn-v2-learner-brief'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import {
  buildConceptTargetKey,
  linkConceptObservationForOwnerInTx,
} from './learnConceptIdentity'
import { observeLearnTeachingMembership } from './learnV2TeachingEpochContract'
import {
  getFrozenLearnTeachingEpoch,
  LEARN_TEACHING_ADMISSION_CONTROLS,
} from './learnV2TeachingEpochRegistry'

const MAX_RESET_EPOCH_SCAN = 64
const MAX_CASE_LINK_CHECK = 16
const PRIOR_DISPERSION = roundLearnerModelDecimal(1 / 12)
const ALLOWED_MISCONCEPTION_TAG_INDEX: ReadonlyMap<string, number> = new Map(
  ADAPTIVE_MISCONCEPTION_TAGS.map((tag, index) => [tag, index]),
)

export const KNOWLEDGE_EXCLUDED_SIGNAL_KINDS = Object.freeze([
  'pending_score',
  'assisted_work',
  'legacy_guessed_assistance_calibration',
  'self_rating',
  'completion',
  'time_spent',
  'model_difficulty_judgment',
  'contribution_tag',
] as const)

export type KnowledgeExcludedSignalKind = typeof KNOWLEDGE_EXCLUDED_SIGNAL_KINDS[number]
export type KnowledgeSignalKind = 'canonical_scored_assessment' | KnowledgeExcludedSignalKind

const EXCLUDED_SIGNAL_REASON_BY_KIND: Readonly<Record<KnowledgeExcludedSignalKind, string>> = Object.freeze({
  pending_score: 'pending_score_excluded',
  assisted_work: 'assisted_excluded',
  legacy_guessed_assistance_calibration: 'legacy_guessed_assistance_excluded',
  self_rating: 'self_rating_excluded',
  completion: 'completion_signal_excluded',
  time_spent: 'time_spent_signal_excluded',
  model_difficulty_judgment: 'model_difficulty_judgment_excluded',
  contribution_tag: 'contribution_context_only',
})

/**
 * Module-level feature check. Returns `false` with zero DB reads/writes while
 * Phase E capabilities are dark-merged (`#642` parity invariant).
 */
export function isLearnerModelFeatureEnabled(): boolean {
  return HAS_PHASE_E_CAPABILITIES && LEARN_PHASE_E_CAPABILITIES.learnerModel
}

export async function assertOwnerIdentityMatchInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<string> {
  if (!userId || userId.trim().length === 0) {
    throw new LearnAccessError('Unauthenticated')
  }
  const identity = await ctx.auth.getUserIdentity()
  if (identity && identity.tokenIdentifier !== userId) {
    throw new LearnAccessError('Authenticated principal does not match target owner')
  }
  return userId
}

export async function requireAuthenticatedOwnerUserIdInTx(
  ctx: QueryCtx | MutationCtx,
): Promise<string> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity || !identity.tokenIdentifier || identity.tokenIdentifier.trim().length === 0) {
    throw new LearnAccessError('Unauthenticated')
  }
  return identity.tokenIdentifier
}

export type LearnerModelAdmissionResult =
  | { readonly admitted: true, readonly owner: Doc<'users'>, readonly epochId: string, readonly epochDigest: string }
  | { readonly admitted: false, readonly reasonCode: string }

/**
 * Verifies that the Learner Model capability flag is enabled, Phase E admission
 * is active, and the owner is bound to an approved Phase E treatment epoch that
 * pins the Learner Model policy versions.
 */
export async function verifyOwnerLearnerModelAdmissionInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<LearnerModelAdmissionResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { admitted: false, reasonCode: 'phase_e_disabled' }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)
  if (LEARN_TEACHING_ADMISSION_CONTROLS.phaseEAdmission !== true) {
    return { admitted: false, reasonCode: 'phase_e_admission_disabled' }
  }

  const owner = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!owner) {
    return { admitted: false, reasonCode: 'owner_not_found' }
  }

  const observed = observeLearnTeachingMembership(owner.learnTeachingMembership)
  if (observed.kind !== 'valid') {
    return { admitted: false, reasonCode: 'phase_e_epoch_not_bound' }
  }
  if (observed.membership.arm !== 'treatment') {
    return { admitted: false, reasonCode: 'phase_e_baseline_arm_excluded' }
  }

  const approvedEpoch = getFrozenLearnTeachingEpoch(
    observed.membership.ref.epochId,
    observed.membership.ref.digest,
  )
  if (!approvedEpoch || approvedEpoch.arm !== 'treatment') {
    return { admitted: false, reasonCode: 'phase_e_epoch_not_approved' }
  }

  const phaseE = approvedEpoch.phaseEPolicies
  if (
    !phaseE
    || phaseE.learnerModel !== LEARN_V2_LEARNER_MODEL_VERSION
    || phaseE.knowledgeEstimate !== LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION
    || phaseE.supportEstimate !== LEARN_V2_SUPPORT_ESTIMATE_VERSION
  ) {
    return { admitted: false, reasonCode: 'phase_e_policy_not_admitted' }
  }

  return {
    admitted: true,
    owner,
    epochId: approvedEpoch.epochId,
    epochDigest: approvedEpoch.digest,
  }
}

export type LearnerModelAcceptanceEpochPin = Readonly<{
  knowledgeResetEpoch: number
  supportResetEpoch: number
  personalizationEpoch: number
  personalizationEnabledAtAcceptance: boolean
}>

/**
 * Captures the owner's Learner Model reset & personalization epochs at canonical
 * response acceptance time so late scores cannot cross reset or pause boundaries.
 */
export async function captureLearnerModelEpochsAtAcceptanceInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<LearnerModelAcceptanceEpochPin | null> {
  if (!isLearnerModelFeatureEnabled()) return null
  await assertOwnerIdentityMatchInTx(ctx, userId)
  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return Object.freeze({
      knowledgeResetEpoch: 0,
      supportResetEpoch: 0,
      personalizationEpoch: 1,
      personalizationEnabledAtAcceptance: true,
    })
  }
  return Object.freeze({
    knowledgeResetEpoch: state.knowledgeResetEpoch,
    supportResetEpoch: state.supportResetEpoch,
    personalizationEpoch: state.useEpoch,
    personalizationEnabledAtAcceptance: state.enabled,
  })
}

function pickLatestModelEvent(
  events: readonly Doc<'learnLearnerModelEvents'>[],
): Doc<'learnLearnerModelEvents'> | null {
  let latest: Doc<'learnLearnerModelEvents'> | null = null
  for (const event of events) {
    if (
      latest === null
      || event.createdAt > latest.createdAt
      || (event.createdAt === latest.createdAt && event.sequence > latest.sequence)
    ) {
      latest = event
    }
  }
  return latest
}

async function resolveAcceptancePinnedEpochsInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  state: Doc<'learnLearnerModelState'> | null,
  acceptedAtUtcMs: number,
  explicitPin?: LearnerModelAcceptanceEpochPin,
): Promise<{
  readonly knowledgeResetEpoch: number
  readonly supportResetEpoch: number
  readonly acceptedWhilePaused: boolean
  readonly crossedPauseBoundary: boolean
  readonly scanCapExceeded: boolean
}> {
  if (!state) {
    return {
      knowledgeResetEpoch: explicitPin?.knowledgeResetEpoch ?? 0,
      supportResetEpoch: explicitPin?.supportResetEpoch ?? 0,
      acceptedWhilePaused: explicitPin?.personalizationEnabledAtAcceptance === false,
      crossedPauseBoundary: false,
      scanCapExceeded: false,
    }
  }

  const [
    knowledgeResetsAfterRaw,
    supportResetsAfterRaw,
    disabledBefore,
    reenabledBefore,
    disabledAfter,
  ] = await Promise.all([
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', userId).eq('eventKind', 'knowledge_reset').gt('createdAt', acceptedAtUtcMs),
      )
      .take(MAX_RESET_EPOCH_SCAN + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', userId).eq('eventKind', 'support_reset').gt('createdAt', acceptedAtUtcMs),
      )
      .take(MAX_RESET_EPOCH_SCAN + 1),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', userId).eq('eventKind', 'model_disabled').lte('createdAt', acceptedAtUtcMs),
      )
      .order('desc')
      .take(8),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', userId).eq('eventKind', 'model_reenabled').lte('createdAt', acceptedAtUtcMs),
      )
      .order('desc')
      .take(8),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', userId).eq('eventKind', 'model_disabled').gt('createdAt', acceptedAtUtcMs),
      )
      .take(1),
  ])

  const scanOverflow = knowledgeResetsAfterRaw.length > MAX_RESET_EPOCH_SCAN
    || supportResetsAfterRaw.length > MAX_RESET_EPOCH_SCAN
  if (explicitPin === undefined && scanOverflow) {
    return {
      knowledgeResetEpoch: 0,
      supportResetEpoch: 0,
      acceptedWhilePaused: false,
      crossedPauseBoundary: false,
      scanCapExceeded: true,
    }
  }

  const knowledgeResetsAfter = knowledgeResetsAfterRaw.slice(0, MAX_RESET_EPOCH_SCAN)
  const supportResetsAfter = supportResetsAfterRaw.slice(0, MAX_RESET_EPOCH_SCAN)

  const derivedKnowledgeResetEpoch = Math.max(0, state.knowledgeResetEpoch - knowledgeResetsAfter.length)
  const derivedSupportResetEpoch = Math.max(0, state.supportResetEpoch - supportResetsAfter.length)

  const knowledgeResetEpoch = explicitPin
    ? Math.min(explicitPin.knowledgeResetEpoch, derivedKnowledgeResetEpoch)
    : derivedKnowledgeResetEpoch
  const supportResetEpoch = explicitPin
    ? Math.min(explicitPin.supportResetEpoch, derivedSupportResetEpoch)
    : derivedSupportResetEpoch

  const latestDisabledBefore = pickLatestModelEvent(disabledBefore)
  const latestReenabledBefore = pickLatestModelEvent(reenabledBefore)
  const pausedAtAcceptedByEvents = latestDisabledBefore !== null
    && (
      latestReenabledBefore === null
      || latestDisabledBefore.createdAt > latestReenabledBefore.createdAt
      || (
        latestDisabledBefore.createdAt === latestReenabledBefore.createdAt
        && latestDisabledBefore.sequence > latestReenabledBefore.sequence
      )
    )
  const pausedAtAcceptedByState = !state.enabled
    && state.disabledAtUtcMs !== undefined
    && state.disabledAtUtcMs <= acceptedAtUtcMs
    && (state.reenabledAtUtcMs === undefined || state.reenabledAtUtcMs <= state.disabledAtUtcMs)
  const acceptedWhilePaused = (explicitPin?.personalizationEnabledAtAcceptance === false)
    || pausedAtAcceptedByEvents
    || pausedAtAcceptedByState

  const crossedPauseBoundary = (explicitPin !== undefined && explicitPin.personalizationEpoch < state.useEpoch)
    || disabledAfter.length > 0
    || (state.reenabledAtUtcMs !== undefined && acceptedAtUtcMs < state.reenabledAtUtcMs)

  return {
    knowledgeResetEpoch,
    supportResetEpoch,
    acceptedWhilePaused,
    crossedPauseBoundary,
    scanCapExceeded: false,
  }
}

async function ensureUserLearnerModelFlagInTx(
  ctx: MutationCtx,
  owner: Doc<'users'>,
): Promise<void> {
  if (owner.hasLearnerModelRecords !== true) {
    await ctx.db.patch(owner._id, { hasLearnerModelRecords: true })
  }
}

export type EnsureLearnerModelStateOptions = Readonly<{
  initialEnabled?: boolean
  now?: number
}>

export type EnsureLearnerModelStateResult =
  | { readonly status: 'disabled', readonly reasonCode: 'phase_e_disabled', readonly state: null, readonly created: false }
  | { readonly status: 'not_admitted', readonly reasonCode: string, readonly state: null, readonly created: false }
  | { readonly status: 'ready', readonly state: Doc<'learnLearnerModelState'>, readonly created: boolean }

/**
 * Initializes or returns the owner's `learnLearnerModelState` document and
 * stamps `users.hasLearnerModelRecords = true`. Performs zero DB reads/writes
 * while Phase E capabilities are off.
 */
export async function ensureLearnerModelStateInTx(
  ctx: MutationCtx,
  userId: string,
  options: EnsureLearnerModelStateOptions = {},
): Promise<EnsureLearnerModelStateResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', reasonCode: 'phase_e_disabled', state: null, created: false }
  }

  const admission = await verifyOwnerLearnerModelAdmissionInTx(ctx, userId)
  if (!admission.admitted) {
    return { status: 'not_admitted', reasonCode: admission.reasonCode, state: null, created: false }
  }

  const existing = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (existing) {
    await ensureUserLearnerModelFlagInTx(ctx, admission.owner)
    return { status: 'ready', state: existing, created: false }
  }

  const now = options.now ?? Date.now()
  const initialEnabled = options.initialEnabled ?? true
  const stateId = await ctx.db.insert('learnLearnerModelState', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    enabled: initialEnabled,
    useEpoch: initialEnabled ? 1 : 0,
    knowledgeResetEpoch: 0,
    supportResetEpoch: 0,
    invalidationEpoch: 0,
    appliedInvalidationEpoch: 0,
    stateRevision: 1,
    lastEventSequence: 0,
    ...(initialEnabled ? {} : { disabledAtUtcMs: now }),
    createdAt: now,
    updatedAt: now,
  })
  await ensureUserLearnerModelFlagInTx(ctx, admission.owner)
  const createdState = (await ctx.db.get(stateId))!
  return { status: 'ready', state: createdState, created: true }
}

export type EnqueueLearnerModelRebuildInput = Readonly<{
  targetKey: string
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  now?: number
}>

export type EnqueueLearnerModelRebuildResult =
  | { readonly status: 'disabled', readonly queued: false, readonly deduplicated: false, readonly projectionId: null }
  | { readonly status: 'not_admitted', readonly reasonCode: string, readonly queued: false, readonly deduplicated: false, readonly projectionId: null }
  | { readonly status: 'queued' | 'deduplicated', readonly queued: boolean, readonly deduplicated: boolean, readonly projectionId: Id<'learnLearnerModelProjections'> }

/**
 * Deduplicates bounded rebuild work for `(userId, targetKey)` by marking an
 * existing projection `stale: true` (or inserting a stale placeholder projection
 * if none exists yet) without creating duplicate queue rows.
 */
export async function enqueueLearnerModelRebuildInTx(
  ctx: MutationCtx,
  userId: string,
  input: EnqueueLearnerModelRebuildInput,
): Promise<EnqueueLearnerModelRebuildResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', queued: false, deduplicated: false, projectionId: null }
  }

  const ensured = await ensureLearnerModelStateInTx(ctx, userId, { now: input.now })
  if (ensured.status !== 'ready') {
    return {
      status: 'not_admitted',
      reasonCode: ensured.reasonCode,
      queued: false,
      deduplicated: false,
      projectionId: null,
    }
  }

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner')
  }

  const expectedTargetKey = buildConceptTargetKey(concept._id, capability._id)
  if (input.targetKey !== expectedTargetKey) {
    throw new LearnInputValidationError('targetKey does not match (conceptId, capabilityId)')
  }

  const now = input.now ?? Date.now()
  const existing = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', expectedTargetKey))
    .first()

  if (existing) {
    if (existing.stale) {
      return {
        status: 'deduplicated',
        queued: false,
        deduplicated: true,
        projectionId: existing._id,
      }
    }
    await ctx.db.patch(existing._id, {
      stale: true,
      updatedAt: now,
    })
    return {
      status: 'queued',
      queued: true,
      deduplicated: false,
      projectionId: existing._id,
    }
  }

  const state = ensured.state
  const placeholderDigest = sha256LearnDigest({
    kind: 'pending_rebuild',
    userId,
    targetKey: expectedTargetKey,
    invalidationEpoch: state.invalidationEpoch,
  })

  const projectionId = await ctx.db.insert('learnLearnerModelProjections', {
    userId,
    targetKey: expectedTargetKey,
    conceptId: concept._id,
    capabilityId: capability._id,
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
    knowledgeReasonCode: 'rebuild_queued',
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

  return {
    status: 'queued',
    queued: true,
    deduplicated: false,
    projectionId,
  }
}

export type RecordKnowledgeObservationInput = Readonly<{
  signalKind: KnowledgeSignalKind
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision?: number
  submissionId: Id<'learnResponses'>
  scoringExecutionId?: Id<'learnScoringExecutions'>
  attemptId?: Id<'masteryAttempts'>
  caseId?: Id<'learnAssessmentCases'>
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  threadId?: Id<'learningThreads'>
  componentKey: string
  componentRosterSize: number
  passed?: boolean
  t0Backed: boolean
  assessedCapability: boolean
  completePins: boolean
  compoundTotalOnly?: boolean
  heldOutMeasurement: boolean
  availableAtUtcMs?: number
  confidenceRating?: number
  misconceptionTags?: readonly string[]
  pinnedEpochsAtAcceptance?: LearnerModelAcceptanceEpochPin
  now?: number
}>

export type RecordKnowledgeObservationResult =
  | { readonly status: 'disabled', readonly reasonCode: 'phase_e_disabled', readonly observationLinkId: null, readonly targetKey: null, readonly rebuildQueued: false }
  | { readonly status: 'excluded', readonly reasonCode: string, readonly observationLinkId: null, readonly targetKey: null, readonly rebuildQueued: false }
  | {
    readonly status: 'admitted' | 'admitted_pre_reset_epoch' | 'deduplicated'
    readonly reasonCode: string
    readonly observationLinkId: Id<'learnConceptObservationLinks'>
    readonly targetKey: string
    readonly pinnedKnowledgeResetEpoch: number
    readonly currentKnowledgeResetEpoch: number
    readonly rebuildQueued: boolean
  }

function extractSubmissionCaseId(submission: Doc<'learnResponses'>): Id<'learnAssessmentCases'> | null {
  if (!('assessmentPins' in submission)) return null
  return submission.assessmentPins.kind === 'measurement'
    ? submission.assessmentPins.itemPins.caseId
    : submission.assessmentPins.caseId
}

function deriveVerifiedAssistance(submission: Doc<'learnResponses'>): boolean | 'unknown' {
  const assistance = submission.assistanceSnapshot
  if (
    assistance.state === 'assisted'
    || assistance.substantiveHintUsedAt !== null
    || assistance.answerRevealedAt !== null
    || assistance.outsideHelp === 'reported'
  ) {
    return false
  }
  if (
    assistance.state === 'unassisted'
    && assistance.substantiveHintUsedAt === null
    && assistance.answerRevealedAt === null
    && assistance.outsideHelp === 'not_reported'
  ) {
    return true
  }
  return 'unknown'
}

/**
 * Restricts persisted misconception tags strictly to canonical `ADAPTIVE_MISCONCEPTION_TAGS`
 * that were actually emitted in `scoringExecution.verdict.misconceptionTags`, stripping any
 * arbitrary or unverified caller-supplied strings.
 */
function resolveVerifiedScorerMisconceptionTags(
  verdict: NonNullable<Doc<'learnScoringExecutions'>['verdict']>,
  requestedTags: readonly string[] | undefined,
): string[] | undefined {
  const verdictTagSet = new Set<string>()
  for (const raw of verdict.misconceptionTags) {
    const normalized = raw.trim().toLowerCase()
    if (ALLOWED_MISCONCEPTION_TAG_INDEX.has(normalized)) {
      verdictTagSet.add(normalized)
    }
  }
  if (verdictTagSet.size === 0) return undefined

  const candidates = requestedTags !== undefined
    ? requestedTags.map(raw => raw.trim().toLowerCase()).filter(tag => verdictTagSet.has(tag))
    : [...verdictTagSet]

  const unique = [...new Set(candidates)].sort(
    (left, right) => (ALLOWED_MISCONCEPTION_TAG_INDEX.get(left) ?? Number.MAX_SAFE_INTEGER)
      - (ALLOWED_MISCONCEPTION_TAG_INDEX.get(right) ?? Number.MAX_SAFE_INTEGER),
  )
  return unique.length > 0 ? unique : undefined
}

/**
 * Transactionally ingests a qualifying Knowledge observation for an owner.
 *
 * Enforces:
 * - Zero DB reads/writes while `HAS_PHASE_E_CAPABILITIES === false` (`learnerModel === false`).
 * - Approved Phase E treatment epoch & `personalizationEnabled === true`.
 * - Strict exclusion of non-qualifying signals (pending scores, assisted work,
 *   legacy guessed-assistance calibration, self-ratings, completion, time spent,
 *   model difficulty judgments, contribution tags).
 * - Acceptance-time pinning of `knowledgeResetEpoch`, `supportResetEpoch`, and
 *   `personalizationEpoch` so late scores never cross reset or pause boundaries.
 * - 1 evidence unit per canonical assessment with frozen `1/m` (`m in 1..8`)
 *   component roster and 1 observation group per `(targetKey, caseId)`.
 * - Stamps `users.hasLearnerModelRecords = true` and `learnResponses.hasPhaseEDependencies = true`.
 */
export async function recordKnowledgeObservationInTx(
  ctx: MutationCtx,
  userId: string,
  input: RecordKnowledgeObservationInput,
): Promise<RecordKnowledgeObservationResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return {
      status: 'disabled',
      reasonCode: 'phase_e_disabled',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Strictly reject non-qualifying signal kinds before touching mutable Learner Model state.
  if (input.signalKind !== 'canonical_scored_assessment') {
    await assertOwnerIdentityMatchInTx(ctx, userId)
    return {
      status: 'excluded',
      reasonCode: EXCLUDED_SIGNAL_REASON_BY_KIND[input.signalKind],
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Verify Phase E admission and read existing state without writing any state rows until eligibility passes.
  const admission = await verifyOwnerLearnerModelAdmissionInTx(ctx, userId)
  if (!admission.admitted) {
    return {
      status: 'excluded',
      reasonCode: admission.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (existingState && !existingState.enabled) {
    return {
      status: 'excluded',
      reasonCode: 'personalization_paused',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  if (
    !Number.isSafeInteger(input.componentRosterSize)
    || input.componentRosterSize < 1
    || input.componentRosterSize > LEARN_LEARNER_MODEL_LIMITS.maxComponentsPerGroup
  ) {
    throw new LearnInputValidationError(
      `componentRosterSize must be an integer between 1 and ${LEARN_LEARNER_MODEL_LIMITS.maxComponentsPerGroup}`,
    )
  }

  const submission = await ctx.db.get(input.submissionId)
  if (!submission || submission.userId !== userId) {
    throw new LearnAccessError('Response submission not found for authenticated owner')
  }

  const now = input.now ?? Date.now()
  const acceptedAtUtcMs = submission.acceptedAt
  const availableAtUtcMs = input.availableAtUtcMs ?? now

  const pinned = await resolveAcceptancePinnedEpochsInTx(
    ctx,
    userId,
    existingState,
    acceptedAtUtcMs,
    input.pinnedEpochsAtAcceptance,
  )

  if (pinned.scanCapExceeded) {
    return {
      status: 'excluded',
      reasonCode: 'reset_epoch_scan_cap_exceeded',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  if (pinned.acceptedWhilePaused) {
    return {
      status: 'excluded',
      reasonCode: 'accepted_while_personalization_paused',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  if (pinned.crossedPauseBoundary) {
    return {
      status: 'excluded',
      reasonCode: 'pre_pause_acceptance_epoch',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Must be a canonical assessed response with intact evidence & body availability.
  const submissionCaseId = extractSubmissionCaseId(submission)
  const effectiveCaseId = input.caseId ?? submissionCaseId
  if (
    !submissionCaseId
    || !effectiveCaseId
    || (input.caseId !== undefined && input.caseId !== submissionCaseId)
  ) {
    return {
      status: 'excluded',
      reasonCode: 'missing_canonical_assessment_case',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  if (
    submission.evidenceStatus !== 'available'
    || submission.bodyAvailability !== 'available'
    || submission.invalidatedAt !== undefined
  ) {
    return {
      status: 'excluded',
      reasonCode: 'submission_evidence_unavailable',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const assessmentCase = await ctx.db.get(effectiveCaseId)
  if (!assessmentCase || assessmentCase.userId !== userId) {
    throw new LearnAccessError('Assessment case not found for authenticated owner')
  }

  // Require a non-null validated, available, non-invalidated scoringExecution.
  let scoringExecution: Doc<'learnScoringExecutions'> | null
  if (input.scoringExecutionId) {
    scoringExecution = await ctx.db.get(input.scoringExecutionId)
    if (!scoringExecution || scoringExecution.userId !== userId || scoringExecution.submissionId !== submission._id) {
      throw new LearnAccessError('Scoring execution not found for authenticated owner and submission')
    }
  } else {
    const latestExecutions = await ctx.db
      .query('learnScoringExecutions')
      .withIndex('by_userId_and_submissionId', q =>
        q.eq('userId', userId).eq('submissionId', submission._id),
      )
      .order('desc')
      .take(1)
    scoringExecution = latestExecutions[0] ?? null
  }

  if (
    !scoringExecution
    || scoringExecution.outcome !== 'validated'
    || scoringExecution.evidenceStatus !== 'available'
    || scoringExecution.invalidatedAt !== undefined
    || scoringExecution.verdict === undefined
  ) {
    return {
      status: 'excluded',
      reasonCode: 'pending_score_excluded',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }

  const unassisted = deriveVerifiedAssistance(submission)
  const caseClean: boolean | 'unknown' = assessmentCase.usageClass === 'unknown'
    ? 'unknown'
    : submission.assistanceSnapshot.priorExposure === 'prospectively_unexposed'
      ? true
      : submission.assistanceSnapshot.priorExposure === 'known'
        ? false
        : 'unknown'

  const exclusionReasons = submission.validitySnapshot.exclusionReasons
  const validityEligible = submission.validitySnapshot.status === 'valid'
    && submission.currentEligibility === 'eligible'
    && (
      (submission.validitySnapshot.masteryEligible === true && exclusionReasons.length === 0)
      || (
        input.heldOutMeasurement
        && submission.validitySnapshot.measurementEligible === true
        && (
          exclusionReasons.length === 0
          || exclusionReasons.every(reason => reason === LEARN_V2_RETAINED_PROMOTION_INELIGIBLE)
        )
      )
    )
  const serverScoredValid = validityEligible
    && scoringExecution.outcome === 'validated'
    && scoringExecution.evidenceStatus === 'available'
    && scoringExecution.invalidatedAt === undefined

  const qualification = qualifiesConceptObservation({
    mappingState: mapping.state,
    mappingRelation: mapping.relation,
    subjectKind: mapping.subjectKind,
    assessedCapability: input.assessedCapability,
    t0Backed: input.t0Backed,
    unassisted,
    serverScoredValid,
    completePins: input.completePins,
    caseClean,
    disputed: mapping.state === 'disputed',
    revoked: mapping.state === 'revoked',
    factualContributionOnly: mapping.subjectKind === 'cross_feature_contribution',
    compoundTotalOnly: input.compoundTotalOnly ?? false,
  })
  if (!qualification.eligible) {
    return {
      status: 'excluded',
      reasonCode: qualification.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  if (typeof input.passed !== 'boolean') {
    return {
      status: 'excluded',
      reasonCode: 'missing_pass_fail_outcome',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)
  const normalizedComponentKey = input.componentKey.trim().replace(/\s+/gu, ' ')

  // Enforce cross-target component exclusivity (`by_userId_and_submissionId_and_componentKey`)
  // and canonical assessment `1/m` budget across all targets (`by_userId_and_caseId`) with
  // fail-closed overflow protection.
  const [componentLinksRaw, allCaseLinksRaw] = await Promise.all([
    ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', submission._id).eq('componentKey', normalizedComponentKey),
      )
      .take(MAX_CASE_LINK_CHECK + 1),
    ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_caseId', q =>
        q.eq('userId', userId).eq('caseId', effectiveCaseId),
      )
      .take(MAX_CASE_LINK_CHECK + 1),
  ])

  if (componentLinksRaw.length > MAX_CASE_LINK_CHECK) {
    return {
      status: 'excluded',
      reasonCode: 'component_link_scan_cap_exceeded',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  if (allCaseLinksRaw.length > MAX_CASE_LINK_CHECK) {
    return {
      status: 'excluded',
      reasonCode: 'case_link_scan_cap_exceeded',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // A withdrawn `1/m` component slot cannot be refilled on this or another target (mapping `invalidated` stays distinct).
  const withdrawnComponentSlot = componentLinksRaw.find(link =>
    link.useKind === 'knowledge'
    && link.knowledgeResetEpoch === pinned.knowledgeResetEpoch
    && link.status === 'withdrawn',
  )
  if (withdrawnComponentSlot) {
    return {
      status: 'excluded',
      reasonCode: 'component_slot_withdrawn',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Same `(submissionId, componentKey)` cannot be mapped to multiple Knowledge targets in the same epoch.
  const crossTargetComponentConflict = componentLinksRaw.find(link =>
    link.useKind === 'knowledge'
    && link.knowledgeResetEpoch === pinned.knowledgeResetEpoch
    && link.targetKey !== targetKey
    && (link.status === 'admitted' || link.status === 'disputed'),
  )
  if (crossTargetComponentConflict) {
    return {
      status: 'excluded',
      reasonCode: 'component_mapped_to_other_target',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const allSameEpochKnowledgeLinks = allCaseLinksRaw.filter(link =>
    link.useKind === 'knowledge'
    && link.knowledgeResetEpoch === pinned.knowledgeResetEpoch,
  )

  const currentKnowledgeResetEpoch = existingState?.knowledgeResetEpoch ?? 0

  // Per-target `(targetKey, caseId)` uniqueness and same-target component dedup/withdrawal guard.
  const sameTargetLinks = allSameEpochKnowledgeLinks.filter(link => link.targetKey === targetKey)
  const foreignSubmissionLink = sameTargetLinks.find(link =>
    link.submissionId !== submission._id
    && (link.status === 'admitted' || link.status === 'disputed'),
  )
  if (foreignSubmissionLink) {
    return {
      status: 'excluded',
      reasonCode: 'duplicate_case_observation_group',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const sameTargetSameSubLinks = sameTargetLinks.filter(link => link.submissionId === submission._id)
  if (sameTargetSameSubLinks.length > 0) {
    const existingAdmittedComponent = sameTargetSameSubLinks.find(link =>
      link.componentKey === normalizedComponentKey && link.status === 'admitted',
    )
    if (existingAdmittedComponent) {
      return {
        status: 'deduplicated',
        reasonCode: 'canonical_observation_exists',
        observationLinkId: existingAdmittedComponent._id,
        targetKey,
        pinnedKnowledgeResetEpoch: existingAdmittedComponent.knowledgeResetEpoch,
        currentKnowledgeResetEpoch,
        rebuildQueued: false,
      }
    }
    const existingNonAdmittedComponent = sameTargetSameSubLinks.find(link =>
      link.componentKey === normalizedComponentKey && link.status !== 'admitted',
    )
    if (existingNonAdmittedComponent) {
      return {
        status: 'excluded',
        reasonCode: 'component_slot_withdrawn',
        observationLinkId: null,
        targetKey: null,
        rebuildQueued: false,
      }
    }
  }

  // Canonical assessment `1/m` budget across ALL targets for `submission._id` (including withdrawn/disputed slots).
  const allTargetsSameSubLinks = allSameEpochKnowledgeLinks.filter(link => link.submissionId === submission._id)
  if (allTargetsSameSubLinks.length > 0) {
    const frozenRoster = allTargetsSameSubLinks[0]!.componentRosterSize
    if (input.componentRosterSize !== frozenRoster) {
      return {
        status: 'excluded',
        reasonCode: 'component_roster_mismatch',
        observationLinkId: null,
        targetKey: null,
        rebuildQueued: false,
      }
    }
    const occupiedComponentKeys = new Set(allTargetsSameSubLinks.map(link => link.componentKey))
    if (!occupiedComponentKeys.has(normalizedComponentKey) && occupiedComponentKeys.size >= frozenRoster) {
      return {
        status: 'excluded',
        reasonCode: 'component_roster_exhausted',
        observationLinkId: null,
        targetKey: null,
        rebuildQueued: false,
      }
    }
  }

  const sanitizedTags = resolveVerifiedScorerMisconceptionTags(
    scoringExecution.verdict,
    input.misconceptionTags,
  )

  // Multi-component assessments (`m > 1`) must supply target-specific confidence rather than submission-level fallback.
  const effectiveConfidenceRating = input.confidenceRating !== undefined
    ? input.confidenceRating
    : input.componentRosterSize === 1
      ? submission.confidence
      : undefined

  const linkResult = await linkConceptObservationForOwnerInTx(ctx, userId, {
    mappingId: mapping._id,
    expectedMappingRevision: input.expectedMappingRevision,
    useKind: 'knowledge',
    submissionId: submission._id,
    scoringExecutionId: scoringExecution._id,
    attemptId: input.attemptId,
    caseId: effectiveCaseId,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    threadId: input.threadId,
    componentKey: normalizedComponentKey,
    componentRosterSize: input.componentRosterSize,
    passed: input.passed,
    usedSubstantiveHelp: false,
    confidenceRating: effectiveConfidenceRating,
    misconceptionTags: sanitizedTags,
    heldOutMeasurement: input.heldOutMeasurement,
    acceptedAt: acceptedAtUtcMs,
    availableAt: availableAtUtcMs,
    assessedCapability: input.assessedCapability,
    t0Backed: input.t0Backed,
    unassisted,
    serverScoredValid,
    completePins: input.completePins,
    caseClean,
    compoundTotalOnly: input.compoundTotalOnly,
    now,
  })

  if (linkResult.status === 'excluded') {
    return {
      status: 'excluded',
      reasonCode: linkResult.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Materialize state & owner presence only after observation link admission succeeds.
  const ensured = await ensureLearnerModelStateInTx(ctx, userId, { now })
  if (ensured.status !== 'ready') {
    return {
      status: 'excluded',
      reasonCode: ensured.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  const state = ensured.state

  // Pin acceptance-time reset epochs atomically on the observation link so late
  // scores stay on the original side of any reset.
  const createdLink = await ctx.db.get(linkResult.observationLinkId)
  if (
    createdLink
    && (
      createdLink.knowledgeResetEpoch !== pinned.knowledgeResetEpoch
      || createdLink.supportResetEpoch !== pinned.supportResetEpoch
    )
  ) {
    await ctx.db.patch(createdLink._id, {
      knowledgeResetEpoch: pinned.knowledgeResetEpoch,
      supportResetEpoch: pinned.supportResetEpoch,
    })
  }

  if (submission.hasPhaseEDependencies !== true) {
    await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
  }

  const isPreReset = pinned.knowledgeResetEpoch < state.knowledgeResetEpoch
  let rebuildQueued = false
  if (linkResult.status === 'admitted' && !isPreReset && !input.heldOutMeasurement) {
    const queued = await enqueueLearnerModelRebuildInTx(ctx, userId, {
      targetKey,
      conceptId: mapping.conceptId,
      capabilityId: mapping.capabilityId,
      now,
    })
    rebuildQueued = queued.queued
  }

  return {
    status: linkResult.status === 'deduplicated'
      ? 'deduplicated'
      : isPreReset
        ? 'admitted_pre_reset_epoch'
        : 'admitted',
    reasonCode: isPreReset ? 'pre_reset_acceptance_epoch' : linkResult.reasonCode,
    observationLinkId: linkResult.observationLinkId,
    targetKey,
    pinnedKnowledgeResetEpoch: pinned.knowledgeResetEpoch,
    currentKnowledgeResetEpoch: state.knowledgeResetEpoch,
    rebuildQueued,
  }
}

export type RecordSupportObservationInput = Readonly<{
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision?: number
  submissionId: Id<'learnResponses'>
  scoringExecutionId?: Id<'learnScoringExecutions'>
  attemptId?: Id<'masteryAttempts'>
  caseId?: Id<'learnAssessmentCases'>
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  threadId?: Id<'learningThreads'>
  componentKey: string
  componentRosterSize?: number
  usedSubstantiveHelp?: boolean | 'unknown'
  passed?: boolean
  confidenceRating?: number
  misconceptionTags?: readonly string[]
  heldOutMeasurement: boolean
  availableAtUtcMs?: number
  pinnedEpochsAtAcceptance?: LearnerModelAcceptanceEpochPin
  now?: number
}>

export type RecordSupportObservationResult =
  | { readonly status: 'disabled', readonly reasonCode: 'phase_e_disabled', readonly observationLinkId: null, readonly targetKey: null, readonly rebuildQueued: false }
  | { readonly status: 'excluded', readonly reasonCode: string, readonly observationLinkId: null, readonly targetKey: null, readonly rebuildQueued: false }
  | {
    readonly status: 'admitted' | 'admitted_pre_reset_epoch' | 'deduplicated'
    readonly reasonCode: string
    readonly observationLinkId: Id<'learnConceptObservationLinks'>
    readonly targetKey: string
    readonly pinnedSupportResetEpoch: number
    readonly currentSupportResetEpoch: number
    readonly rebuildQueued: boolean
  }

/**
 * Transactionally ingests an authorized Support observation (delivered help,
 * instructional error outcome, confidence rating, and verified scorer
 * misconception tags). Never records or infers any learning style.
 */
export async function recordSupportObservationInTx(
  ctx: MutationCtx,
  userId: string,
  input: RecordSupportObservationInput,
): Promise<RecordSupportObservationResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return {
      status: 'disabled',
      reasonCode: 'phase_e_disabled',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Verify admission and inspect existing state read-only until eligibility passes.
  const admission = await verifyOwnerLearnerModelAdmissionInTx(ctx, userId)
  if (!admission.admitted) {
    return {
      status: 'excluded',
      reasonCode: admission.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const existingState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (existingState && !existingState.enabled) {
    return {
      status: 'excluded',
      reasonCode: 'personalization_paused',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const submission = await ctx.db.get(input.submissionId)
  if (!submission || submission.userId !== userId) {
    throw new LearnAccessError('Response submission not found for authenticated owner')
  }

  if (
    submission.evidenceStatus !== 'available'
    || submission.bodyAvailability !== 'available'
    || submission.invalidatedAt !== undefined
  ) {
    return {
      status: 'excluded',
      reasonCode: 'submission_evidence_unavailable',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const now = input.now ?? Date.now()
  const acceptedAtUtcMs = submission.acceptedAt
  const availableAtUtcMs = input.availableAtUtcMs ?? now

  const pinned = await resolveAcceptancePinnedEpochsInTx(
    ctx,
    userId,
    existingState,
    acceptedAtUtcMs,
    input.pinnedEpochsAtAcceptance,
  )

  if (pinned.scanCapExceeded) {
    return {
      status: 'excluded',
      reasonCode: 'reset_epoch_scan_cap_exceeded',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  if (pinned.acceptedWhilePaused) {
    return {
      status: 'excluded',
      reasonCode: 'accepted_while_personalization_paused',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  if (pinned.crossedPauseBoundary) {
    return {
      status: 'excluded',
      reasonCode: 'pre_pause_acceptance_epoch',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }
  if (mapping.state !== 'approved') {
    return {
      status: 'excluded',
      reasonCode: mapping.state === 'revoked'
        ? 'mapping_revoked'
        : mapping.state === 'disputed'
          ? 'mapping_disputed'
          : 'mapping_not_approved',
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  const rosterSize = input.componentRosterSize ?? 1
  if (
    !Number.isSafeInteger(rosterSize)
    || rosterSize < 1
    || rosterSize > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent
  ) {
    throw new LearnInputValidationError(
      `componentRosterSize must be an integer between 1 and ${LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent}`,
    )
  }

  // Derive substantive help authoritatively from canonical `submission.assistanceSnapshot`.
  // Caller `input.usedSubstantiveHelp: false` can never override canonical `'assisted'` or `'unknown'`.
  const verifiedAssistance = deriveVerifiedAssistance(submission)
  const canonicalHelp: boolean | 'unknown' = verifiedAssistance === 'unknown' ? 'unknown' : !verifiedAssistance
  const usedSubstantiveHelp: boolean | 'unknown' = canonicalHelp === true
    ? true
    : canonicalHelp === 'unknown'
      ? (input.usedSubstantiveHelp === true ? true : 'unknown')
      : (input.usedSubstantiveHelp === true ? true : false)

  // Multi-component assessments (`m > 1`) omit submission-level confidence fallback.
  const effectiveConfidenceRating = input.confidenceRating !== undefined
    ? input.confidenceRating
    : rosterSize === 1
      ? submission.confidence
      : undefined

  // Validate scoringExecution, canonical verdict, & submission validity whenever score-derived fields are supplied.
  let effectivePassed = input.passed
  let effectiveMisconceptionTags: string[] | undefined
  let effectiveScoringExecutionId = input.scoringExecutionId

  const hasScoreDerivedFields = input.passed !== undefined || (input.misconceptionTags?.length ?? 0) > 0
  if (hasScoreDerivedFields || input.scoringExecutionId !== undefined) {
    let scoringExecution: Doc<'learnScoringExecutions'> | null
    if (input.scoringExecutionId) {
      scoringExecution = await ctx.db.get(input.scoringExecutionId)
      if (!scoringExecution || scoringExecution.userId !== userId || scoringExecution.submissionId !== submission._id) {
        throw new LearnAccessError('Scoring execution not found for authenticated owner and submission')
      }
    } else {
      const latestExecutions = await ctx.db
        .query('learnScoringExecutions')
        .withIndex('by_userId_and_submissionId', q =>
          q.eq('userId', userId).eq('submissionId', submission._id),
        )
        .order('desc')
        .take(1)
      scoringExecution = latestExecutions[0] ?? null
    }

    const scoreVerified = scoringExecution !== null
      && scoringExecution.outcome === 'validated'
      && scoringExecution.evidenceStatus === 'available'
      && scoringExecution.invalidatedAt === undefined
      && scoringExecution.verdict !== undefined
      && submission.validitySnapshot.status === 'valid'

    if (scoreVerified && scoringExecution && scoringExecution.verdict) {
      effectiveScoringExecutionId = scoringExecution._id
      effectiveMisconceptionTags = resolveVerifiedScorerMisconceptionTags(
        scoringExecution.verdict,
        input.misconceptionTags,
      )
      if (
        hasScoreDerivedFields
        && effectivePassed === undefined
        && effectiveMisconceptionTags === undefined
        && usedSubstantiveHelp === 'unknown'
        && effectiveConfidenceRating === undefined
      ) {
        return {
          status: 'excluded',
          reasonCode: 'unverified_support_score_excluded',
          observationLinkId: null,
          targetKey: null,
          rebuildQueued: false,
        }
      }
    } else {
      effectiveScoringExecutionId = undefined
      if (hasScoreDerivedFields) {
        effectivePassed = undefined
        effectiveMisconceptionTags = undefined
        if (usedSubstantiveHelp === 'unknown' && effectiveConfidenceRating === undefined) {
          return {
            status: 'excluded',
            reasonCode: 'unverified_support_score_excluded',
            observationLinkId: null,
            targetKey: null,
            rebuildQueued: false,
          }
        }
      }
    }
  }

  const linkResult = await linkConceptObservationForOwnerInTx(ctx, userId, {
    mappingId: mapping._id,
    expectedMappingRevision: input.expectedMappingRevision,
    useKind: 'support_only',
    submissionId: submission._id,
    scoringExecutionId: effectiveScoringExecutionId,
    attemptId: input.attemptId,
    caseId: input.caseId ?? extractSubmissionCaseId(submission) ?? undefined,
    learningVoidId: input.learningVoidId,
    blueprintRevisionId: input.blueprintRevisionId,
    objectiveId: input.objectiveId,
    threadId: input.threadId,
    componentKey: input.componentKey,
    componentRosterSize: rosterSize,
    passed: effectivePassed,
    usedSubstantiveHelp,
    confidenceRating: effectiveConfidenceRating,
    misconceptionTags: effectiveMisconceptionTags,
    heldOutMeasurement: input.heldOutMeasurement,
    acceptedAt: acceptedAtUtcMs,
    availableAt: availableAtUtcMs,
    assessedCapability: false,
    t0Backed: false,
    unassisted: verifiedAssistance,
    serverScoredValid: false,
    completePins: true,
    caseClean: 'unknown',
    now,
  })

  if (linkResult.status === 'excluded') {
    return {
      status: 'excluded',
      reasonCode: linkResult.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }

  // Materialize state & owner presence only after observation link admission succeeds.
  const ensured = await ensureLearnerModelStateInTx(ctx, userId, { now })
  if (ensured.status !== 'ready') {
    return {
      status: 'excluded',
      reasonCode: ensured.reasonCode,
      observationLinkId: null,
      targetKey: null,
      rebuildQueued: false,
    }
  }
  const state = ensured.state

  const createdLink = await ctx.db.get(linkResult.observationLinkId)
  if (
    createdLink
    && (
      createdLink.knowledgeResetEpoch !== pinned.knowledgeResetEpoch
      || createdLink.supportResetEpoch !== pinned.supportResetEpoch
    )
  ) {
    await ctx.db.patch(createdLink._id, {
      knowledgeResetEpoch: pinned.knowledgeResetEpoch,
      supportResetEpoch: pinned.supportResetEpoch,
    })
  }

  if (submission.hasPhaseEDependencies !== true) {
    await ctx.db.patch(submission._id, { hasPhaseEDependencies: true })
  }

  const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)
  const isPreReset = pinned.supportResetEpoch < state.supportResetEpoch
  let rebuildQueued = false
  if (linkResult.status === 'admitted' && !isPreReset && !input.heldOutMeasurement) {
    const queued = await enqueueLearnerModelRebuildInTx(ctx, userId, {
      targetKey,
      conceptId: mapping.conceptId,
      capabilityId: mapping.capabilityId,
      now,
    })
    rebuildQueued = queued.queued
  }

  return {
    status: linkResult.status === 'deduplicated'
      ? 'deduplicated'
      : isPreReset
        ? 'admitted_pre_reset_epoch'
        : 'admitted',
    reasonCode: isPreReset ? 'pre_reset_acceptance_epoch' : linkResult.reasonCode,
    observationLinkId: linkResult.observationLinkId,
    targetKey,
    pinnedSupportResetEpoch: pinned.supportResetEpoch,
    currentSupportResetEpoch: state.supportResetEpoch,
    rebuildQueued,
  }
}
