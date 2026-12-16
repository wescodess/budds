import {
  computed,
  getCurrentScope,
  inject,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { FunctionReference, FunctionReturnType } from 'convex/server'
import { api } from '#convex/api'
import {
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  canonicalizeCreatorTrackJson,
  detectCreatorTrackStandard20Violation,
  isLearnM5OpenTrackSchemaEnabled,
  isLearnM5PaidCreatorCommerceEnabled,
  isLearnM5TrackForkAndPublishEnabled,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDiscipline,
  type CreatorTrackDraft,
  type CreatorTrackPurchaseStatus,
} from '#shared/learn-m5-creator-tracks'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import {
  expandSuppressedDescendantTrackIds,
  useLearnM5CreatorTracks,
  type CreatorTrackEnrollEvent,
  type CreatorTrackForkEvent,
  type CreatorTrackMode,
  type CreatorTrackPublishEvent,
} from '~/composables/useLearnM5CreatorTracks'

export type CreatorTrackStudioLiveStateDto = NonNullable<
  FunctionReturnType<typeof api.learnM5CreatorTracks.getCreatorTrackStudioState>
>

export type PublishedCreatorTrackCatalogDto = NonNullable<
  FunctionReturnType<typeof api.learnM5CreatorTracks.listPublishedCreatorTracks>
>

export type PublishedCreatorTrackDetailDto = NonNullable<
  FunctionReturnType<typeof api.learnM5CreatorTracks.getPublishedCreatorTrack>
>

export type OwnerTrackAssessmentPackageLiveDto = NonNullable<
  FunctionReturnType<typeof api.learnM5CreatorTracks.getOwnerTrackAssessmentPackage>
>

export interface LiveMutationRefusalState {
  readonly reason: string
  readonly detail: string | null
}

export interface LiveCreatorTrackConvexClientLike {
  readonly onUpdate?: <TResult = unknown>(
    queryRef: FunctionReference<'query'>,
    args: Record<string, unknown>,
    onNext: (value: TResult) => void,
    onError?: (error: unknown) => void,
  ) => () => void
  readonly query?: <TResult = unknown>(
    queryRef: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ) => Promise<TResult>
  readonly mutation?: <TResult = unknown>(
    mutationRef: FunctionReference<'mutation'>,
    args: Record<string, unknown>,
  ) => Promise<TResult>
}

export interface UseLearnM5CreatorTracksLiveOptions {
  readonly discipline?: MaybeRefOrGetter<CreatorTrackDiscipline | 'all' | null | undefined>
  readonly searchQuery?: MaybeRefOrGetter<string | null | undefined>
  readonly selectedTrackId?: MaybeRefOrGetter<string | null | undefined>
  readonly draftId?: MaybeRefOrGetter<string | null | undefined>
  readonly allowed?: MaybeRefOrGetter<boolean>
  readonly checkingAccess?: MaybeRefOrGetter<boolean>
  readonly initialMode?: CreatorTrackMode
  readonly convexClient?: LiveCreatorTrackConvexClientLike | null
  readonly onModeChange?: (mode: CreatorTrackMode) => void
  readonly onEnroll?: (payload: CreatorTrackEnrollEvent) => void
  readonly onFork?: (payload: CreatorTrackForkEvent) => void
  readonly onPublish?: (payload: CreatorTrackPublishEvent) => void
  readonly onReplaceWithdrawn?: (payload: { readonly epoch: number }) => void
}

export interface LiveServerSuppressedState {
  readonly suppressed: true
  readonly source: 'selected_track' | 'active_draft'
  readonly withdrawnSourceCount: number
  readonly inheritedWithdrawalTriggered: boolean
  readonly suppressionTitle: typeof CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE
  readonly suppressionNotice: string
}

const STABLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,63}$/u
const STABLE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,95}$/u

const SUPPRESSION_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'source_withdrawn_suppressed',
  'standard_20_violation',
  'standard20_isolation_suppressed',
  'track_suppressed',
  'withdrawal_authority_unavailable',
])

const normalizeOptionalStableId = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 && STABLE_ID_RE.test(trimmed) ? trimmed : null
}

const normalizeOptionalSearch = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 120 ? trimmed : null
}

const toLiveErrorMessage = (cause: unknown): string =>
  (cause instanceof Error && cause.message.trim().length > 0 ? cause.message : 'Creator Tracks sync failed.')

function isDefinitiveRefusalError(cause: unknown): boolean {
  if (!cause) return false
  if (cause instanceof Error && cause.name === 'LearnAccessError') return true
  if (typeof cause === 'object') {
    const rec = cause as Record<string, unknown>
    if (rec.name === 'LearnAccessError') return true
    if (rec.status === 401 || rec.status === 403 || rec.statusCode === 401 || rec.statusCode === 403) return true
  }
  const msg = (cause instanceof Error
    ? cause.message
    : (typeof cause === 'object' && cause !== null && 'message' in cause && typeof (cause as { message?: unknown }).message === 'string'
        ? (cause as { message: string }).message
        : String(cause))).toLowerCase()
  return msg.includes('learnaccesserror')
    || msg.includes('access denied')
    || msg.includes('403')
    || msg.includes('401')
    || msg.includes('forbidden')
    || msg.includes('unauthorized')
    || msg.includes('not authenticated')
    || msg.includes('owner user record is required')
    || msg.includes('account deletion')
    || msg.includes('source_withdrawn')
    || msg.includes('withdrawn')
    || msg.includes('belongs to another creator')
    || msg.includes('belongs to a different buyer')
}

/**
 * Opt-in live Convex connector for M5-02B Creator & Community Track Publishing (`budds.track.v1`).
 * Gated strictly by `isLearnM5OpenTrackSchemaEnabled()`, `allowed`, and `!checkingAccess` with zero
 * default-off Convex reads or access subscriptions.
 */
export function useLearnM5CreatorTracksLive(options: UseLearnM5CreatorTracksLiveOptions = {}) {
  const initialCapabilityEnabled = isLearnM5OpenTrackSchemaEnabled()
  // Never initialize access queries or Convex injection when M5 Creator Tracks are disabled (zero-read off-mode parity).
  const defaultAccess = initialCapabilityEnabled && (options.allowed === undefined || options.checkingAccess === undefined)
    ? useLearnV2Access()
    : null
  const allowedSource: MaybeRefOrGetter<boolean> = options.allowed ?? (() => defaultAccess?.allowed.value ?? false)
  const checkingAccessSource: MaybeRefOrGetter<boolean> = options.checkingAccess ?? (() => (defaultAccess ? defaultAccess.checkingAccess.value : false))
  const injectedClient = options.convexClient !== undefined
    ? options.convexClient
    : (!initialCapabilityEnabled || import.meta.server ? null : (inject(CONVEX_INJECTION_KEY, null) as LiveCreatorTrackConvexClientLike | null))

  const liveState = shallowRef<CreatorTrackStudioLiveStateDto | null>(null)
  const liveStatus = ref<'idle' | 'pending' | 'ready' | 'error'>('idle')
  const liveError = ref<string | null>(null)
  const submittingMutation = ref(false)
  const lastMutationReason = ref<string | null>(null)
  const lastMutationError = ref<string | null>(null)
  const activeMutationRefusal = ref<LiveMutationRefusalState | null>(null)
  const refusedSuppressedTrackIds = ref<readonly string[]>([])
  const liveSyncGeneration = ref(0)
  const fetchingRead = ref(false)
  const loadingOwnerAssessmentPackage = ref(false)

  let unsubscribe: (() => void) | undefined
  let subscriptionEpoch = 0
  let mutationEpoch = 0
  let readEpoch = 0
  let assessmentReadEpoch = 0
  let disposed = false

  const backendEnabled = computed(() => isLearnM5OpenTrackSchemaEnabled())
  const forkAndPublishEnabled = computed(() => isLearnM5TrackForkAndPublishEnabled())
  const paidCommerceEnabled = computed(() => isLearnM5PaidCreatorCommerceEnabled())
  const resolvedDiscipline = computed<CreatorTrackDiscipline | null>(() => {
    const raw = options.discipline ? toValue(options.discipline) : null
    return !raw || raw === 'all' ? null : raw
  })
  const resolvedSearchQuery = computed(() => (options.searchQuery ? normalizeOptionalSearch(toValue(options.searchQuery)) : null))
  const resolvedSelectedTrackId = computed(() => (options.selectedTrackId ? normalizeOptionalStableId(toValue(options.selectedTrackId)) : null))
  const resolvedDraftId = computed(() => (options.draftId ? normalizeOptionalStableId(toValue(options.draftId)) : null))
  const isAllowed = computed(() => Boolean(toValue(allowedSource)))
  const isCheckingAccess = computed(() => Boolean(toValue(checkingAccessSource)))
  const hasLiveClient = computed(() => Boolean(injectedClient && typeof injectedClient.onUpdate === 'function'))
  const canSubscribe = computed(() => backendEnabled.value && isAllowed.value && !isCheckingAccess.value && hasLiveClient.value)

  function wipeHydratedState(): void {
    liveState.value = null
    refusedSuppressedTrackIds.value = []
    liveSyncGeneration.value += 1
  }

  function invalidateInFlightMutations(): void {
    mutationEpoch += 1
    submittingMutation.value = false
    lastMutationReason.value = null
    lastMutationError.value = null
    activeMutationRefusal.value = null
  }

  function teardownSubscriptionAndWipe(opts: { readonly invalidateMutations: boolean }): void {
    subscriptionEpoch += 1
    readEpoch += 1
    assessmentReadEpoch += 1
    if (unsubscribe) {
      try { unsubscribe() }
      catch { /* ignore teardown errors */ }
      unsubscribe = undefined
    }
    wipeHydratedState()
    liveStatus.value = 'idle'
    liveError.value = null
    fetchingRead.value = false
    loadingOwnerAssessmentPackage.value = false
    if (opts.invalidateMutations) {
      invalidateInFlightMutations()
    }
  }

  function recordSyncError(cause: unknown): void {
    wipeHydratedState()
    if (isDefinitiveRefusalError(cause)) {
      invalidateInFlightMutations()
    }
    liveError.value = toLiveErrorMessage(cause)
    liveStatus.value = 'error'
  }

  function applyServerState(next: CreatorTrackStudioLiveStateDto | null): void {
    if (!next || next.enabled !== true) {
      wipeHydratedState()
      invalidateInFlightMutations()
      liveError.value = null
      liveStatus.value = 'ready'
      return
    }
    // Defense-in-depth client Learn Standard #20 scan across all received revisions, projections, and draft.
    for (const rev of next.publishedRevisions) {
      if (detectCreatorTrackStandard20Violation(rev).length > 0) {
        recordSyncError(new Error('Learn Standard #20 violation: prohibited metadata rejected on published creator track payload.'))
        return
      }
    }
    for (const proj of next.catalogProjections) {
      if (detectCreatorTrackStandard20Violation(proj).length > 0) {
        recordSyncError(new Error('Learn Standard #20 violation: prohibited metadata rejected on catalog projection.'))
        return
      }
    }
    if (next.activeDraft) {
      if (
        detectCreatorTrackStandard20Violation(next.activeDraft.manifest).length > 0
        || (next.activeDraft.forkLineage !== null && detectCreatorTrackStandard20Violation(next.activeDraft.forkLineage).length > 0)
      ) {
        recordSyncError(new Error('Learn Standard #20 violation: prohibited metadata rejected on private draft manifest.'))
        return
      }
    }
    liveState.value = next
    activeMutationRefusal.value = null
    refusedSuppressedTrackIds.value = []
    liveSyncGeneration.value += 1
    liveError.value = null
    liveStatus.value = 'ready'
  }

  function syncSubscription(invalidateMutations: boolean): void {
    if (disposed) return
    teardownSubscriptionAndWipe({ invalidateMutations: invalidateMutations || !canSubscribe.value })
    if (!canSubscribe.value || import.meta.server || !injectedClient || typeof injectedClient.onUpdate !== 'function') return

    const capturedEpoch = subscriptionEpoch
    liveStatus.value = 'pending'
    const queryArgs: Record<string, unknown> = {
      ...(resolvedDiscipline.value ? { discipline: resolvedDiscipline.value } : {}),
      ...(resolvedSearchQuery.value ? { searchQuery: resolvedSearchQuery.value } : {}),
      ...(resolvedSelectedTrackId.value ? { selectedTrackId: resolvedSelectedTrackId.value } : {}),
      ...(resolvedDraftId.value ? { draftId: resolvedDraftId.value } : {}),
    }
    try {
      const stop = injectedClient.onUpdate<CreatorTrackStudioLiveStateDto | null>(
        api.learnM5CreatorTracks.getCreatorTrackStudioState,
        queryArgs,
        (payload) => {
          if (disposed || capturedEpoch !== subscriptionEpoch || !canSubscribe.value) return
          applyServerState(payload)
        },
        (cause) => {
          if (disposed || capturedEpoch !== subscriptionEpoch || !canSubscribe.value) return
          recordSyncError(cause)
        },
      )
      if (disposed || capturedEpoch !== subscriptionEpoch) stop()
      else unsubscribe = stop
    }
    catch (cause) {
      if (!disposed && capturedEpoch === subscriptionEpoch) recordSyncError(cause)
    }
  }

  watch(
    [
      () => backendEnabled.value,
      () => isAllowed.value,
      () => isCheckingAccess.value,
      () => resolvedDiscipline.value,
      () => resolvedSearchQuery.value,
      () => resolvedSelectedTrackId.value,
      () => resolvedDraftId.value,
    ],
    (nextVals, prevVals) => {
      const disabledOrRefused = prevVals !== undefined && (
        (nextVals[0] !== prevVals[0] && !nextVals[0])
        || (nextVals[1] !== prevVals[1] && !nextVals[1])
        || (nextVals[2] !== prevVals[2] && nextVals[2])
      )
      syncSubscription(disabledOrRefused)
    },
    { immediate: true, flush: 'sync' },
  )
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; teardownSubscriptionAndWipe({ invalidateMutations: true }) })

  const effectiveEnabled = computed(() => backendEnabled.value && (isAllowed.value || isCheckingAccess.value))
  const effectiveCheckingAccess = computed(() => isCheckingAccess.value || (canSubscribe.value && liveStatus.value === 'pending'))

  async function runGuardedMutation<TResult extends { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string }>(
    mutationRef: FunctionReference<'mutation'>,
    args: Record<string, unknown>,
    opts: { readonly requiresForkAndPublish?: boolean, readonly requiresPaidCommerce?: boolean } = {},
  ): Promise<TResult | { readonly ok: false, readonly reason: string }> {
    if (!backendEnabled.value) {
      lastMutationReason.value = 'm5_creator_tracks_disabled'
      return { ok: false, reason: 'm5_creator_tracks_disabled' }
    }
    if (opts.requiresForkAndPublish && !forkAndPublishEnabled.value) {
      lastMutationReason.value = 'm5_creator_tracks_disabled'
      return { ok: false, reason: 'm5_creator_tracks_disabled' }
    }
    if (opts.requiresPaidCommerce && !paidCommerceEnabled.value) {
      lastMutationReason.value = 'm5_paid_creator_commerce_disabled'
      return { ok: false, reason: 'm5_paid_creator_commerce_disabled' }
    }
    if (!isAllowed.value || effectiveCheckingAccess.value) {
      lastMutationReason.value = 'access_pending_or_denied'
      return { ok: false, reason: 'access_pending_or_denied' }
    }
    if (import.meta.server || !injectedClient || typeof injectedClient.mutation !== 'function') {
      lastMutationReason.value = 'convex_client_unavailable'
      return { ok: false, reason: 'convex_client_unavailable' }
    }
    if (submittingMutation.value) {
      return { ok: false, reason: 'mutation_in_progress' }
    }
    mutationEpoch += 1
    const capturedEpoch = mutationEpoch
    submittingMutation.value = true
    lastMutationError.value = null
    lastMutationReason.value = null
    try {
      const result = await injectedClient.mutation<TResult>(mutationRef, args)
      if (disposed || capturedEpoch !== mutationEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      if (result && result.enabled === false) {
        wipeHydratedState()
        mutationEpoch += 1
        submittingMutation.value = false
      }
      if (result && result.ok === false && typeof result.reason === 'string') {
        lastMutationReason.value = result.reason
        const detail = 'detail' in result && typeof (result as { detail?: unknown }).detail === 'string'
          ? (result as { detail: string }).detail
          : null
        activeMutationRefusal.value = { reason: result.reason, detail }
        if (SUPPRESSION_REFUSAL_REASONS.has(result.reason)) {
          const refusedTrackId = typeof args.trackId === 'string'
            ? args.trackId
            : (typeof args.parentTrackId === 'string'
                ? args.parentTrackId
                : (typeof args.draftId === 'string' && liveState.value?.activeDraft?.draftId === args.draftId
                    ? liveState.value.activeDraft.trackId
                    : null))
          if (refusedTrackId && !refusedSuppressedTrackIds.value.includes(refusedTrackId)) {
            refusedSuppressedTrackIds.value = [...refusedSuppressedTrackIds.value, refusedTrackId]
          }
        }
        liveSyncGeneration.value += 1
      }
      else if (result && result.ok === true) {
        activeMutationRefusal.value = null
      }
      return result
    }
    catch (cause) {
      if (disposed || capturedEpoch !== mutationEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      const refusal = isDefinitiveRefusalError(cause)
      if (refusal) {
        wipeHydratedState()
        mutationEpoch += 1
        submittingMutation.value = false
      }
      const message = toLiveErrorMessage(cause)
      lastMutationError.value = message
      lastMutationReason.value = refusal ? 'access_refused' : 'mutation_failed'
      activeMutationRefusal.value = { reason: refusal ? 'access_refused' : 'mutation_failed', detail: message }
      liveSyncGeneration.value += 1
      return { ok: false, reason: refusal ? 'access_refused' : 'mutation_failed' }
    }
    finally {
      if (!disposed && capturedEpoch === mutationEpoch) submittingMutation.value = false
    }
  }

  async function runGuardedQuery<TResult>(
    queryRef: FunctionReference<'query'>,
    args: Record<string, unknown>,
  ): Promise<{ readonly ok: true, readonly data: TResult } | { readonly ok: false, readonly reason: string }> {
    if (!backendEnabled.value) return { ok: false, reason: 'm5_creator_tracks_disabled' }
    if (!isAllowed.value || effectiveCheckingAccess.value) return { ok: false, reason: 'access_pending_or_denied' }
    if (import.meta.server || !injectedClient || typeof injectedClient.query !== 'function') {
      return { ok: false, reason: 'convex_client_unavailable' }
    }
    readEpoch += 1
    const capturedEpoch = readEpoch
    fetchingRead.value = true
    try {
      const data = await injectedClient.query<TResult>(queryRef, args)
      if (disposed || capturedEpoch !== readEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      return { ok: true, data }
    }
    catch (cause) {
      if (disposed || capturedEpoch !== readEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      if (isDefinitiveRefusalError(cause)) {
        wipeHydratedState()
        invalidateInFlightMutations()
      }
      return { ok: false, reason: isDefinitiveRefusalError(cause) ? 'access_refused' : 'query_failed' }
    }
    finally {
      if (!disposed && capturedEpoch === readEpoch) fetchingRead.value = false
    }
  }

  // Client-to-validator pre-checks prevent unnecessary RPC calls on malformed payloads (G-02).
  const saveDraft = (args: {
    readonly draftId: string
    readonly trackId: string
    readonly manifestJson: string
    readonly privateAuthorNotes?: string | null
    readonly basePublishedRevisionNumber?: number | null
  }) => {
    if (!STABLE_ID_RE.test(args.draftId) || !STABLE_ID_RE.test(args.trackId)) {
      lastMutationReason.value = 'invalid_draft_identifier'
      return Promise.resolve({ ok: false as const, reason: 'invalid_draft_identifier' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.saveCreatorTrackDraft,
      {
        draftId: args.draftId,
        trackId: args.trackId,
        manifestJson: args.manifestJson,
        ...(args.privateAuthorNotes !== undefined ? { privateAuthorNotes: args.privateAuthorNotes } : {}),
        ...(args.basePublishedRevisionNumber !== undefined ? { basePublishedRevisionNumber: args.basePublishedRevisionNumber } : {}),
      },
      { requiresForkAndPublish: true },
    )
  }

  const forkTrack = (args: {
    readonly parentTrackId: string
    readonly parentRevisionNumber?: number
    readonly newDraftId: string
    readonly newTrackId: string
    readonly newSlug: string
    readonly newTitle?: string
  }) => {
    if (
      !STABLE_ID_RE.test(args.parentTrackId)
      || !STABLE_ID_RE.test(args.newDraftId)
      || !STABLE_ID_RE.test(args.newTrackId)
      || !STABLE_SLUG_RE.test(args.newSlug)
    ) {
      lastMutationReason.value = 'invalid_fork_arguments'
      return Promise.resolve({ ok: false as const, reason: 'invalid_fork_arguments' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.forkPublishedCreatorTrack,
      {
        parentTrackId: args.parentTrackId,
        ...(args.parentRevisionNumber !== undefined ? { parentRevisionNumber: args.parentRevisionNumber } : {}),
        newDraftId: args.newDraftId,
        newTrackId: args.newTrackId,
        newSlug: args.newSlug,
        ...(args.newTitle !== undefined ? { newTitle: args.newTitle } : {}),
      },
      { requiresForkAndPublish: true },
    )
  }

  const publishDraft = (draftId?: string) => {
    const targetDraftId = draftId ?? liveState.value?.activeDraft?.draftId
    if (!targetDraftId || !STABLE_ID_RE.test(targetDraftId)) {
      lastMutationReason.value = 'draft_unavailable'
      return Promise.resolve({ ok: false as const, reason: 'draft_unavailable' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.publishCreatorTrackDraft,
      { draftId: targetDraftId },
      { requiresForkAndPublish: true },
    )
  }

  const enrollTrack = (trackId: string, revisionNumber?: number) => {
    if (!STABLE_ID_RE.test(trackId)) {
      lastMutationReason.value = 'invalid_track_id'
      return Promise.resolve({ ok: false as const, reason: 'invalid_track_id' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.enrollInPublishedTrack,
      {
        trackId,
        ...(revisionNumber !== undefined ? { revisionNumber } : {}),
      },
    )
  }

  const upsertAssessmentPackage = (args: {
    readonly assessmentPackageId: string
    readonly trackId: string
    readonly revisionNumber: number
    readonly status: 'draft' | 'authorized' | 'revoked'
    readonly heldOutItemsJson: string
  }) => {
    if (!STABLE_ID_RE.test(args.assessmentPackageId) || !STABLE_ID_RE.test(args.trackId)) {
      lastMutationReason.value = 'invalid_assessment_arguments'
      return Promise.resolve({ ok: false as const, reason: 'invalid_assessment_arguments' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.upsertPrivateTrackAssessmentPackage,
      { ...args },
      { requiresForkAndPublish: true },
    )
  }

  const configureProduct = (args: {
    readonly productId: string
    readonly trackId: string
    readonly priceCents: number
    readonly status: 'active' | 'paused' | 'archived'
  }) => {
    if (!STABLE_ID_RE.test(args.productId) || !STABLE_ID_RE.test(args.trackId)) {
      lastMutationReason.value = 'invalid_product_arguments'
      return Promise.resolve({ ok: false as const, reason: 'invalid_product_arguments' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.configureCreatorTrackProduct,
      { ...args },
      { requiresPaidCommerce: true },
    )
  }

  const recordPurchaseEntitlement = (args: {
    readonly productId: string
    readonly idempotencyKey: string
    readonly expiresAtMs?: number | null
  }) => {
    if (!STABLE_ID_RE.test(args.productId) || !IDEMPOTENCY_KEY_RE.test(args.idempotencyKey)) {
      lastMutationReason.value = 'invalid_entitlement_arguments'
      return Promise.resolve({ ok: false as const, reason: 'invalid_entitlement_arguments' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.recordCreatorTrackPurchaseEntitlement,
      {
        productId: args.productId,
        idempotencyKey: args.idempotencyKey,
        ...(args.expiresAtMs !== undefined ? { expiresAtMs: args.expiresAtMs } : {}),
      },
      { requiresPaidCommerce: true },
    )
  }

  const transitionEntitlement = (args: {
    readonly entitlementId: string
    readonly nextStatus: CreatorTrackPurchaseStatus
    readonly idempotencyKey: string
  }) => {
    if (!STABLE_ID_RE.test(args.entitlementId) || !IDEMPOTENCY_KEY_RE.test(args.idempotencyKey)) {
      lastMutationReason.value = 'invalid_entitlement_arguments'
      return Promise.resolve({ ok: false as const, reason: 'invalid_entitlement_arguments' as const })
    }
    return runGuardedMutation(
      api.learnM5CreatorTracks.transitionCreatorTrackEntitlement,
      { ...args },
      { requiresPaidCommerce: true },
    )
  }

  const fetchPublishedCatalog = (args: {
    readonly discipline?: CreatorTrackDiscipline
    readonly searchQuery?: string
    readonly limit?: number
  } = {}) => runGuardedQuery<PublishedCreatorTrackCatalogDto | null>(api.learnM5CreatorTracks.listPublishedCreatorTracks, { ...args })

  const fetchPublishedTrack = (trackId: string, revisionNumber?: number) => {
    if (!STABLE_ID_RE.test(trackId)) return Promise.resolve({ ok: false as const, reason: 'invalid_track_id' as const })
    return runGuardedQuery<PublishedCreatorTrackDetailDto | null>(api.learnM5CreatorTracks.getPublishedCreatorTrack, {
      trackId,
      ...(revisionNumber !== undefined ? { revisionNumber } : {}),
    })
  }

  // Separately guarded owner-only Learn Standard #20 assessment package loader (strictly isolated from public track state).
  const loadOwnerAssessmentPackage = async (
    assessmentPackageId: string,
  ): Promise<
    | { readonly ok: true, readonly data: OwnerTrackAssessmentPackageLiveDto | null }
    | { readonly ok: false, readonly reason: string, readonly data: null }
  > => {
    if (!backendEnabled.value) return { ok: false, reason: 'm5_creator_tracks_disabled', data: null }
    if (!STABLE_ID_RE.test(assessmentPackageId)) return { ok: false, reason: 'invalid_assessment_package_id', data: null }
    if (!isAllowed.value || effectiveCheckingAccess.value) return { ok: false, reason: 'access_pending_or_denied', data: null }
    if (import.meta.server || !injectedClient || typeof injectedClient.query !== 'function') {
      return { ok: false, reason: 'convex_client_unavailable', data: null }
    }
    assessmentReadEpoch += 1
    const capturedEpoch = assessmentReadEpoch
    loadingOwnerAssessmentPackage.value = true
    try {
      const data = await injectedClient.query<OwnerTrackAssessmentPackageLiveDto | null>(
        api.learnM5CreatorTracks.getOwnerTrackAssessmentPackage,
        { assessmentPackageId },
      )
      if (disposed || capturedEpoch !== assessmentReadEpoch) return { ok: false, reason: 'stale_epoch_discarded', data: null }
      if (data === null || data === undefined) return { ok: true, data: null }
      if (data.enabled !== true) return { ok: false, reason: 'm5_creator_tracks_disabled', data: null }
      return { ok: true, data }
    }
    catch (cause) {
      if (disposed || capturedEpoch !== assessmentReadEpoch) return { ok: false, reason: 'stale_epoch_discarded', data: null }
      const refusal = isDefinitiveRefusalError(cause)
      if (refusal) {
        wipeHydratedState()
        invalidateInFlightMutations()
      }
      return { ok: false, reason: refusal ? 'access_refused' : 'query_failed', data: null }
    }
    finally {
      if (!disposed && capturedEpoch === assessmentReadEpoch) loadingOwnerAssessmentPackage.value = false
    }
  }

  const serverSuppressedState = computed<LiveServerSuppressedState | null>(() => {
    const s = liveState.value
    if (!s) return null
    if (s.suppressedSelectedTrack) {
      return {
        suppressed: true,
        source: 'selected_track',
        withdrawnSourceCount: s.suppressedSelectedTrack.withdrawnSourceCount,
        inheritedWithdrawalTriggered: s.suppressedSelectedTrack.inheritedWithdrawalTriggered,
        suppressionTitle: s.suppressedSelectedTrack.suppressionTitle,
        suppressionNotice: s.suppressedSelectedTrack.suppressionNotice,
      }
    }
    if (s.activeDraftWithdrawal?.withdrawn) {
      return {
        suppressed: true,
        source: 'active_draft',
        withdrawnSourceCount: Math.max(1, s.activeDraftWithdrawal.totalCount),
        inheritedWithdrawalTriggered: s.activeDraftWithdrawal.inheritedTriggered,
        suppressionTitle: CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
        suppressionNotice: s.activeDraftWithdrawal.suppressionNotice ?? CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
      }
    }
    return null
  })

  const monographProps = computed(() => {
    const s = liveState.value
    const checking = effectiveCheckingAccess.value || submittingMutation.value
    const resolvedAuthority: CanonicalWithdrawalAuthority = s?.withdrawalAuthority
      ?? (checking
        ? { status: 'complete', withdrawnCanonicalUrls: [] }
        : { status: 'unavailable', reason: liveError.value ? 'live_sync_error' : 'live_state_unavailable' })
    const openSchemaOn = s ? s.capabilities.openTrackSchema : (checking && backendEnabled.value)
    const allPublished = s?.publishedRevisions ?? []
    const suppressedSet = expandSuppressedDescendantTrackIds(
      allPublished,
      new Set<string>([
        ...refusedSuppressedTrackIds.value,
        ...(s?.suppressedSelectedTrack ? [s.suppressedSelectedTrack.trackId] : []),
      ]),
    )
    const suppressedIds = [...suppressedSet]
    const filteredRevisions = allPublished.filter(rev => !suppressedSet.has(rev.trackId))
    const filteredEnrolled = (s?.enrolledTrackIds ?? []).filter(id => !suppressedSet.has(id))
    const draftLineage = s?.activeDraft?.forkLineage ?? null
    const draftInheritsSuppressed = Boolean(
      draftLineage && (
        suppressedSet.has(draftLineage.parentTrackId)
        || suppressedSet.has(draftLineage.rootTrackId)
        || draftLineage.ancestorTrackIds.some(id => suppressedSet.has(id))
      ),
    )
    const filteredDraft = s?.activeDraft && !suppressedSet.has(s.activeDraft.trackId) && !draftInheritsSuppressed
      ? s.activeDraft
      : null
    return {
      enabled: effectiveEnabled.value,
      checkingAccess: checking,
      openTrackSchemaEnabled: openSchemaOn,
      trackForkAndPublishEnabled: s ? s.capabilities.trackForkAndPublish : (checking && forkAndPublishEnabled.value),
      paidCreatorCommerceEnabled: s ? s.capabilities.paidCreatorCommerce : (checking && paidCommerceEnabled.value),
      publishedRevisions: filteredRevisions,
      draft: filteredDraft,
      withdrawalAuthority: resolvedAuthority,
      enrolledTrackIds: filteredEnrolled,
      purchaseEntitlements: s?.purchaseEntitlements ?? {},
      creatorIdentity: s?.creatorIdentity ?? null,
      nowMs: s?.evaluatedAtMs ?? (checking ? Date.now() : undefined),
      liveSync: {
        authoritative: true as const,
        generation: liveSyncGeneration.value,
        suppressedState: serverSuppressedState.value
          ? {
              ...serverSuppressedState.value,
              trackId: s?.suppressedSelectedTrack?.trackId ?? null,
            }
          : null,
        suppressedTrackIds: suppressedIds,
        mutationRefusal: activeMutationRefusal.value,
      },
    }
  })

  const persistDraftToServer = (draft: CreatorTrackDraft): void => {
    void saveDraft({
      draftId: draft.draftId,
      trackId: draft.trackId,
      manifestJson: canonicalizeCreatorTrackJson(draft.manifest),
      privateAuthorNotes: draft.privateAuthorNotes,
      basePublishedRevisionNumber: draft.basePublishedRevisionNumber,
    })
  }

  const controller = useLearnM5CreatorTracks({
    enabled: () => monographProps.value.enabled,
    checkingAccess: () => monographProps.value.checkingAccess,
    capabilities: () => ({
      openTrackSchema: monographProps.value.openTrackSchemaEnabled,
      trackForkAndPublish: monographProps.value.trackForkAndPublishEnabled,
      paidCreatorCommerce: monographProps.value.paidCreatorCommerceEnabled,
    }),
    publishedRevisions: () => monographProps.value.publishedRevisions,
    draft: () => monographProps.value.draft,
    withdrawalAuthority: () => monographProps.value.withdrawalAuthority,
    enrolledTrackIds: () => monographProps.value.enrolledTrackIds,
    purchaseEntitlements: () => monographProps.value.purchaseEntitlements,
    billingServiceAvailable: () => liveState.value?.billingServiceAvailable ?? false,
    creatorIdentity: () => monographProps.value.creatorIdentity,
    initialMode: options.initialMode,
    nowMs: () => monographProps.value.nowMs,
    liveSync: () => monographProps.value.liveSync,
    onModeChange: options.onModeChange,
    onEnroll: (payload) => {
      options.onEnroll?.(payload)
      void enrollTrack(payload.trackId, payload.revisionNumber)
    },
    onFork: (payload) => {
      options.onFork?.(payload)
      void forkTrack({
        parentTrackId: payload.parentTrackId,
        ...(payload.draft.forkLineage?.parentRevisionNumber !== undefined
          ? { parentRevisionNumber: payload.draft.forkLineage.parentRevisionNumber }
          : {}),
        newDraftId: payload.draft.draftId,
        newTrackId: payload.draft.trackId,
        newSlug: payload.draft.manifest.slug,
        newTitle: payload.draft.manifest.title,
      })
    },
    onPublish: (payload) => {
      options.onPublish?.(payload)
      const draftId = controller.workingDraft.value?.draftId ?? liveState.value?.activeDraft?.draftId
      if (draftId) void publishDraft(draftId)
    },
    onDraftChange: (draft) => {
      persistDraftToServer(draft)
    },
    onReplaceWithdrawn: (payload) => {
      options.onReplaceWithdrawn?.(payload)
      if (controller.workingDraft.value) persistDraftToServer(controller.workingDraft.value)
    },
  })

  return {
    controller,
    monographProps,
    serverSuppressedState,
    backendEnabled,
    forkAndPublishEnabled,
    paidCommerceEnabled,
    canSubscribe,
    effectiveCheckingAccess,
    liveState: computed(() => liveState.value),
    liveStatus: readonly(liveStatus),
    liveError: readonly(liveError),
    submittingMutation: readonly(submittingMutation),
    fetchingRead: readonly(fetchingRead),
    loadingOwnerAssessmentPackage: readonly(loadingOwnerAssessmentPackage),
    lastMutationReason: readonly(lastMutationReason),
    lastMutationError: readonly(lastMutationError),
    lastMutationRefusal: readonly(activeMutationRefusal),
    saveDraft,
    forkTrack,
    publishDraft,
    enrollTrack,
    upsertAssessmentPackage,
    configureProduct,
    recordPurchaseEntitlement,
    transitionEntitlement,
    fetchPublishedCatalog,
    fetchPublishedTrack,
    loadOwnerAssessmentPackage,
  }
}
