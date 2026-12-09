import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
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
  LEARN_LEARNER_MODEL_LIMITS,
  learnKnowledgeEstimateSchema,
  learnSupportEstimateSchema,
  type LearnKnowledgeEstimateContract,
  type LearnSupportEstimateContract,
} from '../../shared/learn-v2-learner-model'
import {
  computeKnowledgeEstimateV1,
  computeSupportEstimateV1,
  LEARNER_MODEL_KNOWLEDGE_WINDOW_MS,
  LEARNER_MODEL_SUPPORT_WINDOW_MS,
  type KnowledgeEstimateResult,
  type KnowledgeObservationInput,
  type LearnerModelEvaluationView,
  type SupportEstimateResult,
  type SupportObservationInput,
} from '../../shared/learn-v2-learner-model-math'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { buildConceptTargetKey } from './learnConceptIdentity'
import {
  assertOwnerIdentityMatchInTx,
  isLearnerModelFeatureEnabled,
} from './learnV2LearnerModelIngestion'

const REASON_CODE_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const KNOWLEDGE_REPLAY_LINK_CAP = 256
const HISTORICAL_KNOWLEDGE_LOOKUP_CAP = 16
const SUPPORT_REPLAY_LINK_CAP = 64
const DISPUTE_EVENT_SCAN_CAP = 16
const DISPUTED_LINK_SCAN_CAP = 8
const MAX_BATCH_SIZE = LEARN_PHASE_E_CLEANUP_BATCH_SIZE

function normalizeReasonCode(value: string, field = 'reasonCode'): string {
  const trimmed = value.trim()
  if (!REASON_CODE_RE.test(trimmed)) {
    throw new LearnInputValidationError(`Invalid ${field} format`)
  }
  return trimmed
}

export function isAuthorityFenceActive(
  state: Pick<Doc<'learnLearnerModelState'>, 'invalidationEpoch' | 'appliedInvalidationEpoch'>,
): boolean {
  return state.appliedInvalidationEpoch < state.invalidationEpoch
}

export type BeginAuthorityFenceInput = Readonly<{
  reasonCode: string
  targetKeys?: readonly string[]
  now?: number
}>

export type BeginAuthorityFenceResult =
  | { readonly status: 'disabled', readonly invalidationEpoch: null, readonly appliedInvalidationEpoch: null }
  | { readonly status: 'no_state', readonly invalidationEpoch: null, readonly appliedInvalidationEpoch: null }
  | {
    readonly status: 'fenced'
    readonly invalidationEpoch: number
    readonly appliedInvalidationEpoch: number
    readonly stateRevision: number
    readonly markedProjections: number
  }

/**
 * Atomically activates an authority fence for the owner by incrementing
 * `learnLearnerModelState.invalidationEpoch` while keeping
 * `appliedInvalidationEpoch` pinned to the prior epoch until bounded replay
 * finishes and `completeAuthorityFenceInTx` verifies completion.
 */
export async function beginAuthorityFenceInTx(
  ctx: MutationCtx,
  userId: string,
  input: BeginAuthorityFenceInput,
): Promise<BeginAuthorityFenceResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', invalidationEpoch: null, appliedInvalidationEpoch: null }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)
  const reasonCode = normalizeReasonCode(input.reasonCode)

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return { status: 'no_state', invalidationEpoch: null, appliedInvalidationEpoch: null }
  }

  const now = input.now ?? Date.now()
  const nextInvalidationEpoch = state.invalidationEpoch + 1
  const nextSequence = state.lastEventSequence + 1
  const nextStateRevision = state.stateRevision + 1

  await ctx.db.patch(state._id, {
    invalidationEpoch: nextInvalidationEpoch,
    stateRevision: nextStateRevision,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })
  await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: nextSequence,
    eventKind: 'invalidation_epoch_advanced',
    actor: 'server',
    reasonCode,
    createdAt: now,
  })

  let markedProjections = 0
  if (input.targetKeys && input.targetKeys.length > 0) {
    const boundedTargets = [...new Set(input.targetKeys)].slice(0, MAX_BATCH_SIZE)
    for (const targetKey of boundedTargets) {
      const projection = await ctx.db
        .query('learnLearnerModelProjections')
        .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
        .first()
      if (!projection) continue
      await ctx.db.patch(projection._id, {
        stale: true,
        knowledgeUncertainty: 'unavailable',
        knowledgeDirection: 'none',
        knowledgeReasonCode: reasonCode,
        supportAvailability: 'unavailable',
        supportHelpActionable: false,
        supportErrorActionable: false,
        supportActionableReasonCodes: [],
        supportRecurringMisconceptionTags: [],
        updatedAt: now,
      })
      markedProjections++
    }
  }

  return {
    status: 'fenced',
    invalidationEpoch: nextInvalidationEpoch,
    appliedInvalidationEpoch: state.appliedInvalidationEpoch,
    stateRevision: nextStateRevision,
    markedProjections,
  }
}

export type CompleteAuthorityFenceInput = Readonly<{
  expectedInvalidationEpoch: number
  now?: number
}>

export type CompleteAuthorityFenceResult =
  | { readonly status: 'disabled', readonly completed: false, readonly currentInvalidationEpoch: null, readonly appliedInvalidationEpoch: null }
  | { readonly status: 'no_state', readonly completed: false, readonly currentInvalidationEpoch: null, readonly appliedInvalidationEpoch: null }
  | {
    readonly status: 'completed' | 'epoch_mismatch' | 'projections_pending'
    readonly completed: boolean
    readonly currentInvalidationEpoch: number
    readonly appliedInvalidationEpoch: number
  }

/**
 * Lifts an active authority fence ONLY when `state.invalidationEpoch` still
 * matches `expectedInvalidationEpoch` and zero owner projections lag behind
 * that epoch. Any concurrent invalidation keeps the fence active.
 */
export async function completeAuthorityFenceInTx(
  ctx: MutationCtx,
  userId: string,
  input: CompleteAuthorityFenceInput,
): Promise<CompleteAuthorityFenceResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', completed: false, currentInvalidationEpoch: null, appliedInvalidationEpoch: null }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)
  if (!Number.isSafeInteger(input.expectedInvalidationEpoch) || input.expectedInvalidationEpoch < 0) {
    throw new LearnInputValidationError('expectedInvalidationEpoch must be a non-negative integer')
  }

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return { status: 'no_state', completed: false, currentInvalidationEpoch: null, appliedInvalidationEpoch: null }
  }

  if (state.invalidationEpoch !== input.expectedInvalidationEpoch) {
    return {
      status: 'epoch_mismatch',
      completed: false,
      currentInvalidationEpoch: state.invalidationEpoch,
      appliedInvalidationEpoch: state.appliedInvalidationEpoch,
    }
  }

  const laggingProjection = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_appliedInvalidationEpoch', q =>
      q.eq('userId', userId).lt('appliedInvalidationEpoch', input.expectedInvalidationEpoch),
    )
    .take(1)
  if (laggingProjection.length > 0) {
    return {
      status: 'projections_pending',
      completed: false,
      currentInvalidationEpoch: state.invalidationEpoch,
      appliedInvalidationEpoch: state.appliedInvalidationEpoch,
    }
  }

  const now = input.now ?? Date.now()
  if (state.appliedInvalidationEpoch !== input.expectedInvalidationEpoch) {
    await ctx.db.patch(state._id, {
      appliedInvalidationEpoch: input.expectedInvalidationEpoch,
      stateRevision: state.stateRevision + 1,
      updatedAt: now,
    })
  }

  return {
    status: 'completed',
    completed: true,
    currentInvalidationEpoch: state.invalidationEpoch,
    appliedInvalidationEpoch: input.expectedInvalidationEpoch,
  }
}

function linkVisibleInView(
  link: Pick<Doc<'learnConceptObservationLinks'>, 'heldOutMeasurement' | 'availableAt'>,
  view: LearnerModelEvaluationView,
  asOfUtcMs: number,
): boolean {
  if (link.availableAt > asOfUtcMs) return false
  if (view === 'live_teaching') return !link.heldOutMeasurement
  return true
}

function toKnowledgeObservationInput(link: Doc<'learnConceptObservationLinks'>): KnowledgeObservationInput | null {
  if (typeof link.passed !== 'boolean') return null
  return {
    observationId: String(link._id),
    submissionId: String(link.submissionId),
    caseId: link.caseId ? String(link.caseId) : null,
    componentKey: link.componentKey,
    componentRosterSize: link.componentRosterSize,
    passed: link.passed,
    status: link.status,
    heldOutMeasurement: link.heldOutMeasurement,
    acceptedAtUtcMs: link.acceptedAt,
    availableAtUtcMs: link.availableAt,
    knowledgeResetEpoch: link.knowledgeResetEpoch,
  }
}

function toSupportObservationInput(link: Doc<'learnConceptObservationLinks'>): SupportObservationInput {
  return {
    observationId: String(link._id),
    submissionId: String(link.submissionId),
    status: link.status,
    heldOutMeasurement: link.heldOutMeasurement,
    acceptedAtUtcMs: link.acceptedAt,
    availableAtUtcMs: link.availableAt,
    supportResetEpoch: link.supportResetEpoch,
    ...(link.usedSubstantiveHelp !== undefined ? { usedSubstantiveHelp: link.usedSubstantiveHelp } : {}),
    ...(link.passed !== undefined ? { passed: link.passed } : {}),
    ...(link.confidenceRating !== undefined ? { confidenceRating: link.confidenceRating } : {}),
    ...(link.misconceptionTags !== undefined ? { misconceptionTags: link.misconceptionTags } : {}),
  }
}

async function loadBoundedReplayInputsInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  state: Doc<'learnLearnerModelState'>,
  conceptId: Id<'learnConcepts'>,
  capabilityId: Id<'learnConceptCapabilities'>,
  targetKey: string,
  view: LearnerModelEvaluationView,
  asOfUtcMs: number,
): Promise<{
  readonly knowledgeResult: KnowledgeEstimateResult
  readonly supportResult: SupportEstimateResult
  readonly openDisputeCount: number
}> {
  const knowledgeWindowStart = asOfUtcMs - LEARNER_MODEL_KNOWLEDGE_WINDOW_MS
  const supportWindowStart = asOfUtcMs - LEARNER_MODEL_SUPPORT_WINDOW_MS
  const reenabledFloorUtcMs = state.reenabledAtUtcMs
  const knowledgeLowerExclusive = reenabledFloorUtcMs !== undefined
    ? Math.max(knowledgeWindowStart, reenabledFloorUtcMs - 1)
    : knowledgeWindowStart
  const supportLowerExclusive = reenabledFloorUtcMs !== undefined
    ? Math.max(supportWindowStart, reenabledFloorUtcMs - 1)
    : supportWindowStart
  const canHaveInWindowEvidence = reenabledFloorUtcMs === undefined || reenabledFloorUtcMs <= asOfUtcMs
  const canHaveHistoricalKnowledge = reenabledFloorUtcMs === undefined || reenabledFloorUtcMs <= knowledgeWindowStart

  const [
    inWindowKnowledgeLinksRaw,
    historicalKnowledgeLinksRaw,
    inWindowSupportOnlyLinksRaw,
    inWindowKnowledgeForSupportLinksRaw,
    disputedKnowledgeLinksRaw,
    disputedSupportOnlyLinksRaw,
    openTargetDisputeEventsRaw,
    disputedMappings,
  ] = await Promise.all([
    canHaveInWindowEvidence
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
            q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'knowledge')
              .eq('status', 'admitted')
              .gt('acceptedAt', knowledgeLowerExclusive)
              .lte('acceptedAt', asOfUtcMs),
          )
          .order('desc')
          .take(KNOWLEDGE_REPLAY_LINK_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    // Single indexed historical lookup so `> 90d` eligible evidence is reported
    // as `'stale'`, never misreported as `'unknown'`, respecting `reenabledAtUtcMs`.
    canHaveHistoricalKnowledge
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', (q) => {
            const scoped = q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'knowledge')
              .eq('status', 'admitted')
            return reenabledFloorUtcMs !== undefined
              ? scoped.gte('acceptedAt', reenabledFloorUtcMs).lte('acceptedAt', knowledgeWindowStart)
              : scoped.lte('acceptedAt', knowledgeWindowStart)
          })
          .order('desc')
          .take(HISTORICAL_KNOWLEDGE_LOOKUP_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    canHaveInWindowEvidence
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
            q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'support_only')
              .eq('status', 'admitted')
              .gt('acceptedAt', supportLowerExclusive)
              .lte('acceptedAt', asOfUtcMs),
          )
          .order('desc')
          .take(SUPPORT_REPLAY_LINK_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    canHaveInWindowEvidence
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
            q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'knowledge')
              .eq('status', 'admitted')
              .gt('acceptedAt', supportLowerExclusive)
              .lte('acceptedAt', asOfUtcMs),
          )
          .order('desc')
          .take(SUPPORT_REPLAY_LINK_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    canHaveInWindowEvidence
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
            q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'knowledge')
              .eq('status', 'disputed')
              .gt('acceptedAt', knowledgeLowerExclusive)
              .lte('acceptedAt', asOfUtcMs),
          )
          .order('desc')
          .take(DISPUTED_LINK_SCAN_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    canHaveInWindowEvidence
      ? ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', q =>
            q.eq('userId', userId)
              .eq('targetKey', targetKey)
              .eq('useKind', 'support_only')
              .eq('status', 'disputed')
              .gt('acceptedAt', supportLowerExclusive)
              .lte('acceptedAt', asOfUtcMs),
          )
          .order('desc')
          .take(DISPUTED_LINK_SCAN_CAP + 1)
      : Promise.resolve([] as Doc<'learnConceptObservationLinks'>[]),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', targetKey),
      )
      .order('desc')
      .take(DISPUTE_EVENT_SCAN_CAP + 1),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_conceptId_and_capabilityId_and_state', q =>
        q.eq('userId', userId)
          .eq('conceptId', conceptId)
          .eq('capabilityId', capabilityId)
          .eq('state', 'disputed'),
      )
      .take(1),
  ])

  const historicalKnowledgeOverflow = historicalKnowledgeLinksRaw.length > HISTORICAL_KNOWLEDGE_LOOKUP_CAP
  const disputedKnowledgeOverflow = disputedKnowledgeLinksRaw.length > DISPUTED_LINK_SCAN_CAP
  const disputedSupportOnlyOverflow = disputedSupportOnlyLinksRaw.length > DISPUTED_LINK_SCAN_CAP
  let openDisputeEventsOverflow = openTargetDisputeEventsRaw.length > DISPUTE_EVENT_SCAN_CAP

  const inWindowKnowledgeLinks = inWindowKnowledgeLinksRaw.slice(0, KNOWLEDGE_REPLAY_LINK_CAP)
  const historicalKnowledgeLinks = historicalKnowledgeLinksRaw.slice(0, HISTORICAL_KNOWLEDGE_LOOKUP_CAP)
  const inWindowSupportOnlyLinks = inWindowSupportOnlyLinksRaw.slice(0, SUPPORT_REPLAY_LINK_CAP)
  const inWindowKnowledgeForSupportLinks = inWindowKnowledgeForSupportLinksRaw.slice(0, SUPPORT_REPLAY_LINK_CAP)
  const disputedKnowledgeLinks = disputedKnowledgeLinksRaw.slice(0, DISPUTED_LINK_SCAN_CAP)
  const disputedSupportOnlyLinks = disputedSupportOnlyLinksRaw.slice(0, DISPUTED_LINK_SCAN_CAP)
  const openTargetDisputeEvents = openTargetDisputeEventsRaw.slice(0, DISPUTE_EVENT_SCAN_CAP)

  // Boundary-aware completeness check for Knowledge in-window overflow:
  // Only fails closed if `< 32` eligible canonical groups were found OR the 32nd
  // group's acceptedAt is `<=` the 257th overflow sentinel's acceptedAt.
  const eligibleKnowledgeGroupAcceptedAt = new Map<string, { acceptedAt: number, submissionId: Id<'learnResponses'> }>()
  for (const link of inWindowKnowledgeLinks) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    if (link.knowledgeResetEpoch !== state.knowledgeResetEpoch) continue
    if (typeof link.passed !== 'boolean') continue
    if (!linkVisibleInView(link, view, asOfUtcMs)) continue
    const groupKey = link.caseId ? `case:${link.caseId}` : `submission:${link.submissionId}`
    const existing = eligibleKnowledgeGroupAcceptedAt.get(groupKey)
    if (!existing || link.acceptedAt < existing.acceptedAt) {
      eligibleKnowledgeGroupAcceptedAt.set(groupKey, { acceptedAt: link.acceptedAt, submissionId: link.submissionId })
    }
  }
  const sortedKnowledgeGroupsDesc = [...eligibleKnowledgeGroupAcceptedAt.values()]
    .sort((left, right) => right.acceptedAt - left.acceptedAt)

  let inWindowKnowledgeCompletenessHazard = false
  if (inWindowKnowledgeLinksRaw.length > KNOWLEDGE_REPLAY_LINK_CAP) {
    const sentinelAcceptedAt = inWindowKnowledgeLinksRaw[KNOWLEDGE_REPLAY_LINK_CAP]!.acceptedAt
    const maxGroups = LEARN_LEARNER_MODEL_LIMITS.maxKnowledgeGroups
    if (
      sortedKnowledgeGroupsDesc.length < maxGroups
      || sortedKnowledgeGroupsDesc[maxGroups - 1]!.acceptedAt <= sentinelAcceptedAt
    ) {
      inWindowKnowledgeCompletenessHazard = true
    }
  }

  // Boundary-aware completeness check per Support stream (`support_only` and `knowledge`):
  // Only fails closed if `< 8` distinct eligible submissions were found OR the 8th
  // submission's acceptedAt is `<=` the 65th overflow sentinel's acceptedAt.
  const evaluateSupportStream = (rawLinks: readonly Doc<'learnConceptObservationLinks'>[]) => {
    const scanned = rawLinks.slice(0, SUPPORT_REPLAY_LINK_CAP)
    const eligibleBySubmission = new Map<string, { submissionId: Id<'learnResponses'>, acceptedAt: number }>()
    for (const link of scanned) {
      if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
      if (link.supportResetEpoch !== state.supportResetEpoch) continue
      if (!linkVisibleInView(link, view, asOfUtcMs)) continue
      const key = String(link.submissionId)
      const existing = eligibleBySubmission.get(key)
      if (!existing || link.acceptedAt > existing.acceptedAt) {
        eligibleBySubmission.set(key, { submissionId: link.submissionId, acceptedAt: link.acceptedAt })
      }
    }
    const sortedDesc = [...eligibleBySubmission.values()]
      .sort((left, right) => right.acceptedAt - left.acceptedAt)

    let completenessHazard = false
    if (rawLinks.length > SUPPORT_REPLAY_LINK_CAP) {
      const sentinelAcceptedAt = rawLinks[SUPPORT_REPLAY_LINK_CAP]!.acceptedAt
      const maxObs = LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations
      if (
        sortedDesc.length < maxObs
        || sortedDesc[maxObs - 1]!.acceptedAt <= sentinelAcceptedAt
      ) {
        completenessHazard = true
      }
    }
    return { sortedDesc, completenessHazard }
  }

  const supportOnlyStream = evaluateSupportStream(inWindowSupportOnlyLinksRaw)
  const knowledgeForSupportStream = evaluateSupportStream(inWindowKnowledgeForSupportLinksRaw)

  // Also check `by_userId_and_disputedSubmissionId` for active candidate submissions in-window
  // so submission-keyed disputes filed without `targetKey` are never silently missed.
  const candidateSubmissionIds = new Map<string, Id<'learnResponses'>>()
  for (const entry of sortedKnowledgeGroupsDesc.slice(0, LEARN_LEARNER_MODEL_LIMITS.maxKnowledgeGroups)) {
    candidateSubmissionIds.set(String(entry.submissionId), entry.submissionId)
  }
  for (const entry of supportOnlyStream.sortedDesc.slice(0, LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations)) {
    candidateSubmissionIds.set(String(entry.submissionId), entry.submissionId)
  }
  for (const entry of knowledgeForSupportStream.sortedDesc.slice(0, LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations)) {
    candidateSubmissionIds.set(String(entry.submissionId), entry.submissionId)
  }

  const submissionDisputeResults = await Promise.all(
    [...candidateSubmissionIds.values()].map(submissionId =>
      ctx.db
        .query('learnLearnerModelEvents')
        .withIndex('by_userId_and_disputedSubmissionId', q =>
          q.eq('userId', userId).eq('disputedSubmissionId', submissionId),
        )
        .order('desc')
        .take(DISPUTE_EVENT_SCAN_CAP + 1),
    ),
  )

  const mergedOpenDisputeEvents = new Map<string, Doc<'learnLearnerModelEvents'>>()
  for (const event of openTargetDisputeEvents) {
    mergedOpenDisputeEvents.set(String(event._id), event)
  }
  for (const batch of submissionDisputeResults) {
    if (batch.length > DISPUTE_EVENT_SCAN_CAP) {
      openDisputeEventsOverflow = true
    }
    for (const event of batch.slice(0, DISPUTE_EVENT_SCAN_CAP)) {
      if (event.disputeStatus !== 'open') continue
      if (event.targetKey !== undefined && event.targetKey !== targetKey) continue
      mergedOpenDisputeEvents.set(String(event._id), event)
    }
  }

  // Index already-loaded active target links by submissionId for fast dispute resolution.
  const loadedLinksBySubmissionId = new Map<string, Doc<'learnConceptObservationLinks'>[]>()
  const indexLoadedLink = (link: Doc<'learnConceptObservationLinks'>) => {
    const key = String(link.submissionId)
    let list = loadedLinksBySubmissionId.get(key)
    if (!list) {
      list = []
      loadedLinksBySubmissionId.set(key, list)
    }
    if (!list.some(existing => existing._id === link._id)) {
      list.push(link)
    }
  }
  for (const link of [
    ...inWindowKnowledgeLinks,
    ...inWindowSupportOnlyLinks,
    ...inWindowKnowledgeForSupportLinks,
    ...disputedKnowledgeLinks,
    ...disputedSupportOnlyLinks,
  ]) {
    indexLoadedLink(link)
  }

  // Determine open disputes touching Knowledge and/or Support without strengthening remaining evidence,
  // and track earliest finite dispute expiry for `nextAgeTransitionAtUtcMs`.
  let knowledgeDisputeCount = disputedMappings.length
  let supportDisputeCount = disputedMappings.length
  let hasNonExpiringKnowledgeDispute = disputedMappings.length > 0
  let hasNonExpiringSupportDispute = disputedMappings.length > 0
  let earliestKnowledgeDisputeExpiryUtcMs: number | null = null
  let earliestSupportDisputeExpiryUtcMs: number | null = null

  const recordKnowledgeDisputeExpiry = (acceptedAt: number) => {
    const expiry = acceptedAt + LEARNER_MODEL_KNOWLEDGE_WINDOW_MS
    if (expiry > asOfUtcMs && (earliestKnowledgeDisputeExpiryUtcMs === null || expiry < earliestKnowledgeDisputeExpiryUtcMs)) {
      earliestKnowledgeDisputeExpiryUtcMs = expiry
    }
  }
  const recordSupportDisputeExpiry = (acceptedAt: number) => {
    const expiry = acceptedAt + LEARNER_MODEL_SUPPORT_WINDOW_MS
    if (expiry > asOfUtcMs && (earliestSupportDisputeExpiryUtcMs === null || expiry < earliestSupportDisputeExpiryUtcMs)) {
      earliestSupportDisputeExpiryUtcMs = expiry
    }
  }

  for (const link of disputedKnowledgeLinks) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    if (!linkVisibleInView(link, view, asOfUtcMs)) continue
    if (link.knowledgeResetEpoch === state.knowledgeResetEpoch) {
      knowledgeDisputeCount++
      recordKnowledgeDisputeExpiry(link.acceptedAt)
    }
    if (link.supportResetEpoch === state.supportResetEpoch && link.acceptedAt > supportLowerExclusive) {
      supportDisputeCount++
      recordSupportDisputeExpiry(link.acceptedAt)
    }
  }
  for (const link of disputedSupportOnlyLinks) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    if (!linkVisibleInView(link, view, asOfUtcMs)) continue
    if (link.supportResetEpoch === state.supportResetEpoch) {
      supportDisputeCount++
      recordSupportDisputeExpiry(link.acceptedAt)
    }
  }

  for (const event of mergedOpenDisputeEvents.values()) {
    const layer = event.disputeLayer ?? 'both'
    let touchesKnowledge = layer === 'knowledge' || layer === 'both'
    let touchesSupport = layer === 'support' || layer === 'both'

    if (event.disputedObservationLinkId) {
      const disputedLink = await ctx.db.get(event.disputedObservationLinkId)
      if (
        !disputedLink
        || disputedLink.userId !== userId
        || disputedLink.targetKey !== targetKey
        || disputedLink.status === 'invalidated'
        || disputedLink.status === 'withdrawn'
      ) {
        touchesKnowledge = false
        touchesSupport = false
      } else if (
        (reenabledFloorUtcMs !== undefined && disputedLink.acceptedAt < reenabledFloorUtcMs)
        || !linkVisibleInView(disputedLink, view, asOfUtcMs)
      ) {
        touchesKnowledge = false
        touchesSupport = false
      } else {
        if (
          disputedLink.useKind !== 'knowledge'
          || disputedLink.knowledgeResetEpoch !== state.knowledgeResetEpoch
          || disputedLink.acceptedAt <= knowledgeLowerExclusive
          || disputedLink.acceptedAt > asOfUtcMs
        ) {
          touchesKnowledge = false
        }
        if (
          disputedLink.supportResetEpoch !== state.supportResetEpoch
          || disputedLink.acceptedAt <= supportLowerExclusive
          || disputedLink.acceptedAt > asOfUtcMs
        ) {
          touchesSupport = false
        }
        if (touchesKnowledge) recordKnowledgeDisputeExpiry(disputedLink.acceptedAt)
        if (touchesSupport) recordSupportDisputeExpiry(disputedLink.acceptedAt)
      }
    } else if (event.disputedSubmissionId) {
      const disputedSub = await ctx.db.get(event.disputedSubmissionId)
      if (!disputedSub || disputedSub.userId !== userId) {
        touchesKnowledge = false
        touchesSupport = false
      } else {
        // Resolve active eligible links for `(targetKey, disputedSub._id)` before withholding.
        const matchingByAcceptedAtRaw = await ctx.db
          .query('learnConceptObservationLinks')
          .withIndex('by_userId_and_targetKey_and_acceptedAt', q =>
            q.eq('userId', userId).eq('targetKey', targetKey).eq('acceptedAt', disputedSub.acceptedAt),
          )
          .take(DISPUTED_LINK_SCAN_CAP * 2 + 1)
        if (matchingByAcceptedAtRaw.length > DISPUTED_LINK_SCAN_CAP * 2) {
          openDisputeEventsOverflow = true
        }
        const activeSubLinksById = new Map<string, Doc<'learnConceptObservationLinks'>>()
        for (const link of [
          ...(loadedLinksBySubmissionId.get(String(disputedSub._id)) ?? []),
          ...matchingByAcceptedAtRaw.slice(0, DISPUTED_LINK_SCAN_CAP * 2),
        ]) {
          if (
            link.submissionId === disputedSub._id
            && link.targetKey === targetKey
            && (link.status === 'admitted' || link.status === 'disputed')
          ) {
            activeSubLinksById.set(String(link._id), link)
          }
        }

        let eligibleKnowledgeMatch = false
        let eligibleSupportMatch = false
        for (const link of activeSubLinksById.values()) {
          if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
          if (!linkVisibleInView(link, view, asOfUtcMs)) continue
          if (
            link.useKind === 'knowledge'
            && link.knowledgeResetEpoch === state.knowledgeResetEpoch
            && link.acceptedAt > knowledgeLowerExclusive
            && link.acceptedAt <= asOfUtcMs
          ) {
            eligibleKnowledgeMatch = true
            if (touchesKnowledge) recordKnowledgeDisputeExpiry(link.acceptedAt)
          }
          if (
            link.supportResetEpoch === state.supportResetEpoch
            && link.acceptedAt > supportLowerExclusive
            && link.acceptedAt <= asOfUtcMs
          ) {
            eligibleSupportMatch = true
            if (touchesSupport) recordSupportDisputeExpiry(link.acceptedAt)
          }
        }
        touchesKnowledge = touchesKnowledge && eligibleKnowledgeMatch
        touchesSupport = touchesSupport && eligibleSupportMatch
      }
    } else if (reenabledFloorUtcMs !== undefined && event.createdAt < reenabledFloorUtcMs) {
      touchesKnowledge = false
      touchesSupport = false
    } else {
      if (touchesKnowledge) hasNonExpiringKnowledgeDispute = true
      if (touchesSupport) hasNonExpiringSupportDispute = true
    }

    if (touchesKnowledge) knowledgeDisputeCount++
    if (touchesSupport) supportDisputeCount++
  }

  let historicalLatestEligibleAcceptedAtUtcMs: number | null = null
  for (const link of historicalKnowledgeLinks) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    if (link.knowledgeResetEpoch !== state.knowledgeResetEpoch) continue
    if (typeof link.passed !== 'boolean') continue
    if (!linkVisibleInView(link, view, asOfUtcMs)) continue
    historicalLatestEligibleAcceptedAtUtcMs = link.acceptedAt
    break
  }

  const knowledgeObservations: KnowledgeObservationInput[] = []
  const hasEligibleInWindowKnowledge = sortedKnowledgeGroupsDesc.length > 0
  for (const link of inWindowKnowledgeLinks) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    const converted = toKnowledgeObservationInput(link)
    if (!converted) continue
    knowledgeObservations.push(converted)
  }

  const supportObservations: SupportObservationInput[] = []
  for (const link of [...inWindowSupportOnlyLinks, ...inWindowKnowledgeForSupportLinks]) {
    if (reenabledFloorUtcMs !== undefined && link.acceptedAt < reenabledFloorUtcMs) continue
    supportObservations.push(toSupportObservationInput(link))
  }

  const historicalCompletenessUncertain = historicalKnowledgeOverflow
    && historicalLatestEligibleAcceptedAtUtcMs === null
    && !hasEligibleInWindowKnowledge
  const knowledgeScanCapExceeded = inWindowKnowledgeCompletenessHazard
    || historicalCompletenessUncertain
    || disputedKnowledgeOverflow
    || openDisputeEventsOverflow
  const supportScanCapExceeded = supportOnlyStream.completenessHazard
    || knowledgeForSupportStream.completenessHazard
    || disputedKnowledgeOverflow
    || disputedSupportOnlyOverflow
    || openDisputeEventsOverflow

  const knowledgeResult = computeKnowledgeEstimateV1({
    asOfUtcMs,
    view,
    activeKnowledgeResetEpoch: state.knowledgeResetEpoch,
    observations: knowledgeObservations,
    historicalLatestEligibleAcceptedAtUtcMs,
    authorityFenceActive: knowledgeScanCapExceeded,
    ...(knowledgeScanCapExceeded ? { unavailableReasonCode: 'replay_scan_cap_exceeded' } : {}),
    personalizationEnabled: state.enabled,
    openDisputeCount: knowledgeDisputeCount,
    openDisputeNextExpiryAtUtcMs: hasNonExpiringKnowledgeDispute ? null : earliestKnowledgeDisputeExpiryUtcMs,
  })

  const supportResult = computeSupportEstimateV1({
    asOfUtcMs,
    view,
    activeSupportResetEpoch: state.supportResetEpoch,
    observations: supportObservations,
    authorityFenceActive: supportScanCapExceeded,
    personalizationEnabled: state.enabled,
    openDisputeCount: supportDisputeCount,
    openDisputeNextExpiryAtUtcMs: hasNonExpiringSupportDispute ? null : earliestSupportDisputeExpiryUtcMs,
  })

  return {
    knowledgeResult,
    supportResult,
    openDisputeCount: Math.max(knowledgeDisputeCount, supportDisputeCount),
  }
}

export type RebuildLearnerModelProjectionInput = Readonly<{
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  expectedInvalidationEpoch?: number
  asOfUtcMs?: number
  now?: number
}>

export type RebuildLearnerModelProjectionResult =
  | { readonly status: 'disabled', readonly published: false, readonly projectionId: null }
  | { readonly status: 'no_state', readonly published: false, readonly projectionId: null }
  | {
    readonly status: 'epoch_mismatch'
    readonly published: false
    readonly projectionId: null
    readonly currentInvalidationEpoch: number
    readonly expectedInvalidationEpoch: number
  }
  | {
    readonly status: 'published'
    readonly published: true
    readonly projectionId: Id<'learnLearnerModelProjections'>
    readonly targetKey: string
    readonly appliedInvalidationEpoch: number
    readonly inputRevision: number
    readonly inputDigest: string
    readonly knowledge: LearnKnowledgeEstimateContract
    readonly support: LearnSupportEstimateContract
    readonly openDisputeCount: number
  }

/**
 * Deterministically replays live-teaching Knowledge & Support projections for
 * one `(userId, conceptId, capabilityId)` target from bounded indexed queries
 * on `learnConceptObservationLinks` + `learnLearnerModelState`.
 *
 * Enforces atomic epoch-matched publication: refuses to publish if
 * `state.invalidationEpoch` advanced past `expectedInvalidationEpoch`.
 */
export async function rebuildLearnerModelProjectionInTx(
  ctx: MutationCtx,
  userId: string,
  input: RebuildLearnerModelProjectionInput,
): Promise<RebuildLearnerModelProjectionResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', published: false, projectionId: null }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return { status: 'no_state', published: false, projectionId: null }
  }

  // When an authority fence is active, callers MUST explicitly supply the
  // expectedInvalidationEpoch they are draining; unfenced callers cannot bypass the fence.
  if (isAuthorityFenceActive(state) && input.expectedInvalidationEpoch === undefined) {
    return {
      status: 'epoch_mismatch',
      published: false,
      projectionId: null,
      currentInvalidationEpoch: state.invalidationEpoch,
      expectedInvalidationEpoch: state.appliedInvalidationEpoch,
    }
  }

  const expectedEpoch = input.expectedInvalidationEpoch ?? state.invalidationEpoch
  if (state.invalidationEpoch !== expectedEpoch) {
    return {
      status: 'epoch_mismatch',
      published: false,
      projectionId: null,
      currentInvalidationEpoch: state.invalidationEpoch,
      expectedInvalidationEpoch: expectedEpoch,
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

  const targetKey = buildConceptTargetKey(concept._id, capability._id)
  const now = input.now ?? Date.now()
  const asOfUtcMs = input.asOfUtcMs ?? now

  const { knowledgeResult, supportResult, openDisputeCount } = await loadBoundedReplayInputsInTx(
    ctx,
    userId,
    state,
    concept._id,
    capability._id,
    targetKey,
    'live_teaching',
    asOfUtcMs,
  )

  // Atomic epoch-matched publication check right before write.
  const freshState = await ctx.db.get(state._id)
  if (!freshState || freshState.invalidationEpoch !== expectedEpoch) {
    return {
      status: 'epoch_mismatch',
      published: false,
      projectionId: null,
      currentInvalidationEpoch: freshState?.invalidationEpoch ?? state.invalidationEpoch,
      expectedInvalidationEpoch: expectedEpoch,
    }
  }

  const k = knowledgeResult.estimate
  const s = supportResult.estimate

  const inputDigest = sha256LearnDigest({
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    targetKey,
    epochs: {
      useEpoch: freshState.useEpoch,
      knowledgeResetEpoch: freshState.knowledgeResetEpoch,
      supportResetEpoch: freshState.supportResetEpoch,
      invalidationEpoch: freshState.invalidationEpoch,
    },
    knowledgeReplayDigest: knowledgeResult.replayDigest,
    supportReplayDigest: supportResult.replayDigest,
    openDisputeCount,
  })

  const existing = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
    .first()

  const nextInputRevision = (existing?.inputRevision ?? 0) + 1

  const sharedFields = {
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    supportPolicyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    appliedUseEpoch: freshState.useEpoch,
    appliedKnowledgeResetEpoch: freshState.knowledgeResetEpoch,
    appliedSupportResetEpoch: freshState.supportResetEpoch,
    appliedInvalidationEpoch: freshState.invalidationEpoch,
    inputRevision: nextInputRevision,
    inputDigest,
    asOfUtcMs,
    knowledgeUncertainty: k.uncertainty,
    knowledgeDirection: k.direction,
    knowledgePositiveWeightUnits: k.positiveWeightUnits,
    knowledgeNegativeWeightUnits: k.negativeWeightUnits,
    knowledgeFreshWeightUnits: k.freshWeightUnits,
    knowledgePosteriorMean: k.posteriorMean,
    knowledgePosteriorDispersion: k.posteriorDispersion,
    knowledgeGroupCount: k.groupCount,
    knowledgeDistinctCaseCount: k.distinctCaseCount,
    knowledgeFreshDistinctCaseCount: k.freshDistinctCaseCount,
    knowledgeReasonCode: k.reasonCode,
    supportAvailability: s.availability,
    supportObservationCount: s.observationCount,
    supportHelpObservationCount: s.helpObservationCount,
    supportHelpUsedCount: s.helpUsedCount,
    supportHelpActionable: s.helpSignalActionable,
    supportErrorObservationCount: s.errorObservationCount,
    supportErrorCount: s.errorCount,
    supportErrorActionable: s.errorSignalActionable,
    supportConfidencePairCount: s.confidencePairCount,
    supportRecurringMisconceptionTags: [...s.recurringMisconceptionTags],
    supportActionableReasonCodes: [...s.actionableReasonCodes],
    openDisputeCount,
    stale: false,
    updatedAt: now,
  }

  // Combine Knowledge age-weight transition and Support 30-day expiry so neither layer is served stale.
  const combinedNextAgeTransitionAtUtcMs = k.nextAgeTransitionAtUtcMs !== null && supportResult.nextAgeTransitionAtUtcMs !== null
    ? Math.min(k.nextAgeTransitionAtUtcMs, supportResult.nextAgeTransitionAtUtcMs)
    : (k.nextAgeTransitionAtUtcMs ?? supportResult.nextAgeTransitionAtUtcMs)

  let projectionId: Id<'learnLearnerModelProjections'>
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...sharedFields,
      nextAgeTransitionAtUtcMs: combinedNextAgeTransitionAtUtcMs ?? undefined,
      knowledgeLatestAcceptedAtUtcMs: k.latestAcceptedAtUtcMs ?? undefined,
      supportHelpRate: s.helpRate ?? undefined,
      supportErrorRate: s.errorRate ?? undefined,
      supportConfidenceMeanError: s.confidenceMeanError ?? undefined,
      supportConfidenceMeanSquaredError: s.confidenceMeanSquaredError ?? undefined,
    })
    projectionId = existing._id
  } else {
    projectionId = await ctx.db.insert('learnLearnerModelProjections', {
      userId,
      targetKey,
      conceptId: concept._id,
      capabilityId: capability._id,
      ...sharedFields,
      ...(combinedNextAgeTransitionAtUtcMs !== null ? { nextAgeTransitionAtUtcMs: combinedNextAgeTransitionAtUtcMs } : {}),
      ...(k.latestAcceptedAtUtcMs !== null ? { knowledgeLatestAcceptedAtUtcMs: k.latestAcceptedAtUtcMs } : {}),
      ...(s.helpRate !== null ? { supportHelpRate: s.helpRate } : {}),
      ...(s.errorRate !== null ? { supportErrorRate: s.errorRate } : {}),
      ...(s.confidenceMeanError !== null ? { supportConfidenceMeanError: s.confidenceMeanError } : {}),
      ...(s.confidenceMeanSquaredError !== null ? { supportConfidenceMeanSquaredError: s.confidenceMeanSquaredError } : {}),
      createdAt: now,
    })
  }

  return {
    status: 'published',
    published: true,
    projectionId,
    targetKey,
    appliedInvalidationEpoch: freshState.invalidationEpoch,
    inputRevision: nextInputRevision,
    inputDigest,
    knowledge: k,
    support: s,
    openDisputeCount,
  }
}

export type ReadFencedLearnerModelProjectionInput = Readonly<{
  targetKey: string
  now?: number
}>

export type ReadFencedLearnerModelProjectionResult =
  | { readonly status: 'disabled', readonly fenced: false, readonly reasonCode: 'phase_e_disabled', readonly knowledge: null, readonly support: null, readonly projection: null }
  | {
    readonly status: 'unavailable'
    readonly fenced: true
    readonly reasonCode: string
    readonly needsReplay: boolean
    readonly knowledge: LearnKnowledgeEstimateContract
    readonly support: LearnSupportEstimateContract
    readonly projection: Doc<'learnLearnerModelProjections'> | null
  }
  | {
    readonly status: 'unknown'
    readonly fenced: false
    readonly reasonCode: 'no_projection'
    readonly needsReplay: false
    readonly knowledge: LearnKnowledgeEstimateContract
    readonly support: LearnSupportEstimateContract
    readonly projection: null
  }
  | {
    readonly status: 'available'
    readonly fenced: false
    readonly reasonCode: 'available'
    readonly needsReplay: false
    readonly knowledge: LearnKnowledgeEstimateContract
    readonly support: LearnSupportEstimateContract
    readonly projection: Doc<'learnLearnerModelProjections'>
  }

function buildFencedUnavailableRead(
  asOfUtcMs: number,
  reasonCode: string,
  needsReplay: boolean,
  projection: Doc<'learnLearnerModelProjections'> | null,
): ReadFencedLearnerModelProjectionResult {
  const knowledge = computeKnowledgeEstimateV1({
    asOfUtcMs,
    view: 'live_teaching',
    activeKnowledgeResetEpoch: 0,
    observations: [],
    authorityFenceActive: true,
    unavailableReasonCode: reasonCode,
  }).estimate
  const support = computeSupportEstimateV1({
    asOfUtcMs,
    view: 'live_teaching',
    activeSupportResetEpoch: 0,
    observations: [],
    authorityFenceActive: true,
  }).estimate
  return {
    status: 'unavailable',
    fenced: true,
    reasonCode,
    needsReplay,
    knowledge,
    support,
    projection,
  }
}

/**
 * Fenced read helper for Learner Model projections.
 *
 * Strictly returns `'unavailable'` (never stale/withdrawn evidence) whenever:
 * - Personalization is paused (`state.enabled === false`),
 * - An authority fence is active (`state.appliedInvalidationEpoch < state.invalidationEpoch`),
 * - The projection lags behind the owner's `invalidationEpoch`, `useEpoch`,
 *   `knowledgeResetEpoch`, or `supportResetEpoch`,
 * - The projection is marked `stale: true`, or
 * - An age-weight transition boundary (`nextAgeTransitionAtUtcMs`) has elapsed.
 */
export async function readFencedLearnerModelProjectionInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  input: ReadFencedLearnerModelProjectionInput,
): Promise<ReadFencedLearnerModelProjectionResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return {
      status: 'disabled',
      fenced: false,
      reasonCode: 'phase_e_disabled',
      knowledge: null,
      support: null,
      projection: null,
    }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)
  const now = input.now ?? Date.now()

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return buildFencedUnavailableRead(now, 'state_missing', false, null)
  }
  if (!state.enabled) {
    return buildFencedUnavailableRead(now, 'personalization_paused', false, null)
  }
  if (isAuthorityFenceActive(state)) {
    return buildFencedUnavailableRead(now, 'authority_fence_active', true, null)
  }

  const projection = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', input.targetKey))
    .first()

  if (!projection) {
    const knowledge = computeKnowledgeEstimateV1({
      asOfUtcMs: now,
      view: 'live_teaching',
      activeKnowledgeResetEpoch: state.knowledgeResetEpoch,
      observations: [],
    }).estimate
    const support = computeSupportEstimateV1({
      asOfUtcMs: now,
      view: 'live_teaching',
      activeSupportResetEpoch: state.supportResetEpoch,
      observations: [],
    }).estimate
    return {
      status: 'unknown',
      fenced: false,
      reasonCode: 'no_projection',
      needsReplay: false,
      knowledge,
      support,
      projection: null,
    }
  }

  if (projection.appliedInvalidationEpoch < state.invalidationEpoch) {
    return buildFencedUnavailableRead(now, 'invalidation_epoch_stale', true, projection)
  }
  if (projection.appliedUseEpoch < state.useEpoch) {
    return buildFencedUnavailableRead(now, 'use_epoch_stale', true, projection)
  }
  if (projection.appliedKnowledgeResetEpoch < state.knowledgeResetEpoch) {
    return buildFencedUnavailableRead(now, 'knowledge_reset_epoch_stale', true, projection)
  }
  if (projection.appliedSupportResetEpoch < state.supportResetEpoch) {
    return buildFencedUnavailableRead(now, 'support_reset_epoch_stale', true, projection)
  }
  if (projection.stale) {
    return buildFencedUnavailableRead(now, 'projection_stale', true, projection)
  }
  if (projection.nextAgeTransitionAtUtcMs !== undefined && now >= projection.nextAgeTransitionAtUtcMs) {
    return buildFencedUnavailableRead(now, 'age_transition_elapsed', true, projection)
  }

  const knowledge = learnKnowledgeEstimateSchema.parse({
    policyVersion: projection.knowledgePolicyVersion,
    uncertainty: projection.knowledgeUncertainty,
    direction: projection.knowledgeDirection,
    positiveWeightUnits: projection.knowledgePositiveWeightUnits,
    negativeWeightUnits: projection.knowledgeNegativeWeightUnits,
    freshWeightUnits: projection.knowledgeFreshWeightUnits,
    weightDenominator: LEARN_LEARNER_MODEL_LIMITS.knowledgeWeightDenominator,
    posteriorMean: projection.knowledgePosteriorMean,
    posteriorDispersion: projection.knowledgePosteriorDispersion,
    groupCount: projection.knowledgeGroupCount,
    distinctCaseCount: projection.knowledgeDistinctCaseCount,
    freshDistinctCaseCount: projection.knowledgeFreshDistinctCaseCount,
    latestAcceptedAtUtcMs: projection.knowledgeLatestAcceptedAtUtcMs ?? null,
    asOfUtcMs: projection.asOfUtcMs,
    nextAgeTransitionAtUtcMs: projection.nextAgeTransitionAtUtcMs ?? null,
    reasonCode: projection.knowledgeReasonCode,
  })

  const support = learnSupportEstimateSchema.parse({
    policyVersion: projection.supportPolicyVersion,
    availability: projection.supportAvailability,
    observationCount: projection.supportObservationCount,
    helpObservationCount: projection.supportHelpObservationCount,
    helpUsedCount: projection.supportHelpUsedCount,
    helpRate: projection.supportHelpRate ?? null,
    helpSignalActionable: projection.supportHelpActionable,
    errorObservationCount: projection.supportErrorObservationCount,
    errorCount: projection.supportErrorCount,
    errorRate: projection.supportErrorRate ?? null,
    errorSignalActionable: projection.supportErrorActionable,
    confidencePairCount: projection.supportConfidencePairCount,
    confidenceMeanError: projection.supportConfidenceMeanError ?? null,
    confidenceMeanSquaredError: projection.supportConfidenceMeanSquaredError ?? null,
    recurringMisconceptionTags: projection.supportRecurringMisconceptionTags,
    actionableReasonCodes: projection.supportActionableReasonCodes,
    asOfUtcMs: projection.asOfUtcMs,
  })

  return {
    status: 'available',
    fenced: false,
    reasonCode: 'available',
    needsReplay: false,
    knowledge,
    support,
    projection,
  }
}

export type DrainLearnerModelRebuildBatchOptions = Readonly<{
  batchSize?: number
  completeFenceWhenDone?: boolean
  asOfUtcMs?: number
  now?: number
}>

export type DrainLearnerModelRebuildBatchResult =
  | { readonly status: 'disabled', readonly rebuiltCount: 0, readonly rebuiltTargetKeys: readonly string[], readonly hasMore: false, readonly fenceCompleted: false }
  | { readonly status: 'no_state', readonly rebuiltCount: 0, readonly rebuiltTargetKeys: readonly string[], readonly hasMore: false, readonly fenceCompleted: false }
  | {
    readonly status: 'drained'
    readonly invalidationEpoch: number
    readonly rebuiltCount: number
    readonly rebuiltTargetKeys: readonly string[]
    readonly hasMore: boolean
    readonly fenceCompleted: boolean
  }

/**
 * Drains up to `batchSize` (bounded `<= 8`) lagging projections behind
 * `state.invalidationEpoch` in a single transaction, optionally completing the
 * authority fence when the final batch finishes without an epoch race.
 */
export async function drainLearnerModelRebuildBatchInTx(
  ctx: MutationCtx,
  userId: string,
  options: DrainLearnerModelRebuildBatchOptions = {},
): Promise<DrainLearnerModelRebuildBatchResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return {
      status: 'disabled',
      rebuiltCount: 0,
      rebuiltTargetKeys: [],
      hasMore: false,
      fenceCompleted: false,
    }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return {
      status: 'no_state',
      rebuiltCount: 0,
      rebuiltTargetKeys: [],
      hasMore: false,
      fenceCompleted: false,
    }
  }

  const rawBatchSize = options.batchSize ?? MAX_BATCH_SIZE
  const finiteBatchSize = Number.isFinite(rawBatchSize) ? Math.trunc(rawBatchSize) : MAX_BATCH_SIZE
  const batchSize = Math.max(1, Math.min(MAX_BATCH_SIZE, finiteBatchSize))
  const targetEpoch = state.invalidationEpoch
  const now = options.now ?? Date.now()
  const asOfUtcMs = options.asOfUtcMs ?? now

  const lagging = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_appliedInvalidationEpoch', q =>
      q.eq('userId', userId).lt('appliedInvalidationEpoch', targetEpoch),
    )
    .take(batchSize + 1)

  const hasMore = lagging.length > batchSize
  const toRebuild = lagging.slice(0, batchSize)
  const rebuiltTargetKeys: string[] = []

  for (const projection of toRebuild) {
    const result = await rebuildLearnerModelProjectionInTx(ctx, userId, {
      conceptId: projection.conceptId,
      capabilityId: projection.capabilityId,
      expectedInvalidationEpoch: targetEpoch,
      asOfUtcMs,
      now,
    })
    if (result.status === 'epoch_mismatch') {
      return {
        status: 'drained',
        invalidationEpoch: result.currentInvalidationEpoch,
        rebuiltCount: rebuiltTargetKeys.length,
        rebuiltTargetKeys,
        hasMore: true,
        fenceCompleted: false,
      }
    }
    if (result.status === 'published') {
      rebuiltTargetKeys.push(result.targetKey)
    }
  }

  let fenceCompleted = false
  if (!hasMore && options.completeFenceWhenDone === true) {
    const completion = await completeAuthorityFenceInTx(ctx, userId, {
      expectedInvalidationEpoch: targetEpoch,
      now,
    })
    fenceCompleted = completion.completed
  }

  return {
    status: 'drained',
    invalidationEpoch: targetEpoch,
    rebuiltCount: rebuiltTargetKeys.length,
    rebuiltTargetKeys,
    hasMore,
    fenceCompleted,
  }
}

export type OfflineEvaluationEstimateInput = Readonly<{
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  asOfUtcMs: number
}>

export type OfflineEvaluationEstimateResult =
  | { readonly status: 'disabled', readonly knowledge: null, readonly support: null }
  | { readonly status: 'no_state', readonly knowledge: null, readonly support: null }
  | {
    readonly status: 'computed'
    readonly targetKey: string
    readonly knowledge: KnowledgeEstimateResult
    readonly support: SupportEstimateResult
    readonly openDisputeCount: number
  }

/**
 * Protected offline-evaluation read view (`view: 'offline_eval'`).
 * Admits held-out measurement outcomes ONLY after `availableAt <= asOfUtcMs`
 * and never mutates live teaching projections.
 */
export async function computeOfflineEvaluationEstimateInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  input: OfflineEvaluationEstimateInput,
): Promise<OfflineEvaluationEstimateResult> {
  if (!isLearnerModelFeatureEnabled()) {
    return { status: 'disabled', knowledge: null, support: null }
  }
  await assertOwnerIdentityMatchInTx(ctx, userId)

  const state = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (!state) {
    return { status: 'no_state', knowledge: null, support: null }
  }

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner')
  }

  const targetKey = buildConceptTargetKey(concept._id, capability._id)
  if (isAuthorityFenceActive(state)) {
    return {
      status: 'computed',
      targetKey,
      knowledge: computeKnowledgeEstimateV1({
        asOfUtcMs: input.asOfUtcMs,
        view: 'offline_eval',
        activeKnowledgeResetEpoch: state.knowledgeResetEpoch,
        observations: [],
        authorityFenceActive: true,
        unavailableReasonCode: 'authority_fence_active',
      }),
      support: computeSupportEstimateV1({
        asOfUtcMs: input.asOfUtcMs,
        view: 'offline_eval',
        activeSupportResetEpoch: state.supportResetEpoch,
        observations: [],
        authorityFenceActive: true,
      }),
      openDisputeCount: 0,
    }
  }

  const { knowledgeResult, supportResult, openDisputeCount } = await loadBoundedReplayInputsInTx(
    ctx,
    userId,
    state,
    concept._id,
    capability._id,
    targetKey,
    'offline_eval',
    input.asOfUtcMs,
  )

  return {
    status: 'computed',
    targetKey,
    knowledge: knowledgeResult,
    support: supportResult,
    openDisputeCount,
  }
}
