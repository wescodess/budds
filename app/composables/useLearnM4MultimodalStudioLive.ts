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
import type { Id } from '~~/convex/_generated/dataModel'
import { isLearnM4MultimodalStudioBackendEnabled } from '#shared/learn-m4-multimodal-capabilities'
import {
  isM4StudioDefinitiveRefusalReason,
  type AudioMilestoneQuotaResult,
  type PublicCachedConceptMicroLab,
} from '#shared/learn-m4-multimodal-voids'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import { useLearnM4MultimodalStudio } from '~/composables/useLearnM4MultimodalStudio'
import type {
  MultimodalAudioMediaAdapter,
  MultimodalDrillRatedEvent,
  MultimodalSm2RatingId,
  MultimodalStudioMode,
} from '~/utils/learn-m4-multimodal-ui'

export type MultimodalStudioLiveStateDto = NonNullable<
  FunctionReturnType<typeof api.learnM4MultimodalStudio.getMultimodalStudioState>
>

export interface LiveMultimodalConvexClientLike {
  readonly onUpdate?: <TResult = unknown>(
    queryRef: FunctionReference<'query'>, args: Record<string, unknown>,
    onNext: (value: TResult) => void, onError?: (error: unknown) => void,
  ) => () => void
  readonly mutation?: <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => Promise<TResult>
}

export interface UseLearnM4MultimodalStudioLiveOptions {
  readonly learningVoidId: MaybeRefOrGetter<Id<'learningVoids'> | string | null | undefined>
  readonly blueprintRevisionId?: MaybeRefOrGetter<Id<'learnBlueprintRevisions'> | string | null | undefined>
  readonly allowed?: MaybeRefOrGetter<boolean>
  readonly checkingAccess?: MaybeRefOrGetter<boolean>
  readonly initialMode?: MultimodalStudioMode
  readonly playbackTickMs?: number
  readonly mediaAdapter?: MultimodalAudioMediaAdapter | null
  readonly convexClient?: LiveMultimodalConvexClientLike | null
  readonly onModeChange?: (mode: MultimodalStudioMode) => void
  readonly onDrillRated?: (event: MultimodalDrillRatedEvent) => void
}

const LIVE_RATING_TO_SM2_QUALITY: Readonly<Record<MultimodalSm2RatingId, 1 | 4 | 5>> = Object.freeze({ again: 1, good: 4, easy: 5 })
const normalizeOptionalId = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null)
const toLiveErrorMessage = (cause: unknown): string => (cause instanceof Error && cause.message.trim().length > 0 ? cause.message : 'Multimodal Studio sync failed.')

const DEFINITIVE_STUDIO_REFUSAL_ERROR_RE = /(?:learnaccesserror|learn\s*v2\s*access\s*denied|resource\s+access\s+denied|access\s+denied|authentication\s+required|unauthenticated|unauthorized|forbidden|pilot\s+access\s+revoked|entitlement\s+(?:denied|revoked|required)|canonical\s+(?:source\s+)?authority\s+(?:denied|revoked)|cannot\s+pin\s+denied|owner\s+user\s+record\s+is\s+required|account\s+deletion\s+is\s+(?:active|in\s+progress)|source[\s_-]*withdrawn|withdrawn[\s_-]*suppressed|standard20[\s_-]*isolation(?:[\s_-]*suppressed)?|multimodal_studio_disabled|capability\s+disabled|does\s+not\s+match\s+owning|does\s+not\s+belong\s+to\s+owned)/i

export type MultimodalLiveFailureKind = 'refusal' | 'transient'

export function classifyMultimodalLiveError(cause: unknown): MultimodalLiveFailureKind {
  if (cause && typeof cause === 'object') {
    const rec = cause as {
      name?: unknown
      statusCode?: unknown
      status?: unknown
      code?: unknown
      data?: unknown
    }
    if (rec.name === 'LearnAccessError') return 'refusal'
    if (rec.statusCode === 401 || rec.statusCode === 403 || rec.status === 401 || rec.status === 403) {
      return 'refusal'
    }
    const code = typeof rec.code === 'string' ? rec.code.toLowerCase() : ''
    if (code === 'disabled' || isM4StudioDefinitiveRefusalReason(code)) return 'refusal'
    if (typeof rec.data === 'string') {
      const normalizedData = rec.data.toLowerCase()
      if (normalizedData === 'disabled' || isM4StudioDefinitiveRefusalReason(normalizedData)) {
        return 'refusal'
      }
    }
    if (rec.data && typeof rec.data === 'object') {
      const dataRec = rec.data as { code?: unknown, reason?: unknown }
      for (const field of [dataRec.code, dataRec.reason]) {
        if (typeof field === 'string') {
          const lower = field.toLowerCase()
          if (lower === 'disabled' || isM4StudioDefinitiveRefusalReason(lower)) return 'refusal'
        }
      }
    }
  }
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return DEFINITIVE_STUDIO_REFUSAL_ERROR_RE.test(message) ? 'refusal' : 'transient'
}

function isDefinitiveStudioRefusalResult(
  result: { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string } | null | undefined,
): boolean {
  if (!result) return false
  if (result.enabled === false) return true
  if (result.ok === false && isM4StudioDefinitiveRefusalReason(result.reason)) {
    return true
  }
  return false
}

/** Opt-in live Convex connector gated by `isLearnM4MultimodalStudioBackendEnabled()`, `allowed`, and `!checkingAccess`. */
export function useLearnM4MultimodalStudioLive(options: UseLearnM4MultimodalStudioLiveOptions) {
  const defaultAccess = options.allowed === undefined || options.checkingAccess === undefined ? useLearnV2Access() : null
  const allowedSource: MaybeRefOrGetter<boolean> = options.allowed ?? (() => defaultAccess?.allowed.value ?? false)
  const checkingAccessSource: MaybeRefOrGetter<boolean> = options.checkingAccess ?? (() => defaultAccess?.checkingAccess.value ?? true)
  const injectedClient = options.convexClient !== undefined
    ? options.convexClient
    : (import.meta.server ? null : (inject(CONVEX_INJECTION_KEY, null) as LiveMultimodalConvexClientLike | null))

  const liveState = shallowRef<MultimodalStudioLiveStateDto | null>(null)
  const liveStatus = ref<'idle' | 'pending' | 'ready' | 'error'>('idle')
  const liveError = ref<string | null>(null)
  const serverRefused = ref(false)
  const submittingMutation = ref(false)
  const lastMutationReason = ref<string | null>(null)
  const lastMutationError = ref<string | null>(null)

  let unsubscribe: (() => void) | undefined
  let subscriptionEpoch = 0
  let mutationEpoch = 0
  let activeMutationCount = 0
  let mutationQueueTail: Promise<void> | null = null
  let disposed = false
  let objectiveIdByCardId = new Map<string, Id<'learnObjectives'>>()

  const backendEnabled = computed(() => isLearnM4MultimodalStudioBackendEnabled())
  const resolvedVoidId = computed(() => normalizeOptionalId(toValue(options.learningVoidId)))
  const resolvedBlueprintRevisionId = computed(() => options.blueprintRevisionId ? normalizeOptionalId(toValue(options.blueprintRevisionId)) : null)
  const isAllowed = computed(() => Boolean(toValue(allowedSource)))
  const isCheckingAccess = computed(() => Boolean(toValue(checkingAccessSource)))
  const canSubscribe = computed(() => backendEnabled.value && isAllowed.value && !isCheckingAccess.value && resolvedVoidId.value !== null)

  function wipeHydratedStateForRefusal(reason: string, errorMessage: string | null = null): void {
    mutationEpoch += 1
    activeMutationCount = 0
    submittingMutation.value = false
    liveState.value = null
    objectiveIdByCardId = new Map()
    serverRefused.value = true
    lastMutationReason.value = reason
    lastMutationError.value = errorMessage
  }

  function teardownSubscriptionAndWipe(): void {
    subscriptionEpoch += 1
    mutationEpoch += 1
    activeMutationCount = 0
    if (unsubscribe) {
      try { unsubscribe() }
      catch { /* ignore teardown errors */ }
      unsubscribe = undefined
    }
    liveState.value = null
    liveStatus.value = 'idle'
    liveError.value = null
    serverRefused.value = false
    submittingMutation.value = false
    lastMutationReason.value = null
    lastMutationError.value = null
    objectiveIdByCardId = new Map()
  }

  function applyServerState(next: MultimodalStudioLiveStateDto | null): void {
    const enabledField = next && typeof next === 'object' ? (next as { enabled?: unknown }).enabled : undefined
    if (!next || enabledField !== true) {
      mutationEpoch += 1
      activeMutationCount = 0
      submittingMutation.value = false
      liveState.value = null
      objectiveIdByCardId = new Map()
      if (enabledField === false) {
        serverRefused.value = true
      }
      return
    }
    serverRefused.value = false
    const nextMap = new Map<string, Id<'learnObjectives'>>()
    for (const item of next.maintenanceDrillItems) nextMap.set(item.card.cardId, item.objectiveId)
    for (const item of next.eligibleMaintenanceDrillItems ?? []) {
      if (!nextMap.has(item.card.cardId)) {
        nextMap.set(item.card.cardId, item.objectiveId)
      }
    }
    objectiveIdByCardId = nextMap
    liveState.value = next
  }

  function recordSyncError(cause: unknown): void {
    mutationEpoch += 1
    activeMutationCount = 0
    submittingMutation.value = false
    liveState.value = null
    objectiveIdByCardId = new Map()
    if (classifyMultimodalLiveError(cause) === 'refusal') {
      serverRefused.value = true
    }
    liveError.value = toLiveErrorMessage(cause)
    liveStatus.value = 'error'
  }

  function syncSubscription(): void {
    if (disposed) return
    teardownSubscriptionAndWipe()
    const voidId = resolvedVoidId.value
    if (!canSubscribe.value || import.meta.server || !voidId || !injectedClient || typeof injectedClient.onUpdate !== 'function') return

    const capturedEpoch = subscriptionEpoch
    liveStatus.value = 'pending'
    const queryArgs: Record<string, unknown> = { learningVoidId: voidId, ...(resolvedBlueprintRevisionId.value ? { blueprintRevisionId: resolvedBlueprintRevisionId.value } : {}) }
    try {
      const stop = injectedClient.onUpdate<MultimodalStudioLiveStateDto | null>(
        api.learnM4MultimodalStudio.getMultimodalStudioState, queryArgs,
        (payload) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) { applyServerState(payload); liveError.value = null; liveStatus.value = 'ready' } },
        (cause) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) recordSyncError(cause) },
      )
      if (disposed || capturedEpoch !== subscriptionEpoch) stop()
      else unsubscribe = stop
    }
    catch (cause) { if (!disposed && capturedEpoch === subscriptionEpoch) recordSyncError(cause) }
  }

  watch([() => backendEnabled.value, () => isAllowed.value, () => isCheckingAccess.value, () => resolvedVoidId.value, () => resolvedBlueprintRevisionId.value], () => syncSubscription(), { immediate: true, flush: 'sync' })
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; teardownSubscriptionAndWipe() })

  const effectiveEnabled = computed(() => backendEnabled.value && !serverRefused.value && (isAllowed.value || isCheckingAccess.value))
  const effectiveCheckingAccess = computed(() => isCheckingAccess.value || (canSubscribe.value && liveStatus.value === 'pending'))
  const mapAvailableLiveDrillItems = (items: MultimodalStudioLiveStateDto['maintenanceDrillItems']) =>
    items.flatMap((item) => {
      const c = item.card
      if (c.availability !== 'available' || c.prompt === null) return []
      return [{
        card: {
          contractVersion: c.contractVersion, mode: c.mode, cardId: c.cardId, conceptId: c.conceptId,
          masteryRung: c.masteryRung, evidenceAvailability: 'available' as const, prompt: c.prompt,
          estimatedSeconds: c.estimatedSeconds, dueAtMs: c.dueAtMs, stabilityDays: c.stabilityDays,
          easeFactor: c.easeFactor, repetitions: c.repetitions, intervalDays: c.intervalDays,
          provenanceTier: c.provenanceTier, rightsDependent: c.rightsDependent, sourceDependencies: c.sourceDependencies,
          awardsMastery: false as const,
        },
        ...(item.conceptLabel !== undefined ? { conceptLabel: item.conceptLabel } : {}),
        ...(item.explanation !== undefined ? { explanation: item.explanation } : {}),
      }]
    })

  const mappedDrillItems = computed(() => {
    const state = liveState.value
    if (!state) return null
    const items = mapAvailableLiveDrillItems(state.maintenanceDrillItems)
    if (items.length > 0) return items
    const suppressed = state.maintenanceDrillQueue.excludedReasons.filter(r => r.reason === 'source_withdrawn_suppressed')
    if (suppressed.length === 0) return null
    return suppressed.map(r => ({
      contractVersion: state.contractVersion, mode: 'maintenance_drill' as const, cardId: r.cardId, conceptId: r.conceptId,
      masteryRung: 'independent' as const, evidenceAvailability: 'source_withdrawn_suppressed' as const,
      prompt: 'Source material withdrawn.', estimatedSeconds: 30, dueAtMs: state.evaluatedAtMs, stabilityDays: 1,
      easeFactor: 2.5, repetitions: 0, intervalDays: 1, isWithdrawn: true, provenanceTier: 'T2' as const,
      rightsDependent: false, sourceDependencies: [], awardsMastery: false as const,
    }))
  })

  const mappedEligibleDrillItems = computed(() => {
    const state = liveState.value
    if (!state) return null
    return mapAvailableLiveDrillItems(state.eligibleMaintenanceDrillItems ?? state.maintenanceDrillItems)
  })

  function enqueueSerialized<T>(task: () => Promise<T>): Promise<T> {
    const prevTail = mutationQueueTail
    let releaseCurrent!: () => void
    const currentTail = new Promise<void>((resolve) => {
      releaseCurrent = resolve
    })
    mutationQueueTail = currentTail

    const execute = async (): Promise<T> => {
      if (prevTail) {
        await prevTail
      }
      try {
        return await task()
      }
      finally {
        if (mutationQueueTail === currentTail) {
          mutationQueueTail = null
        }
        releaseCurrent()
      }
    }
    return execute()
  }

  async function runGuardedMutation<TResult extends { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string }>(
    mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>,
  ): Promise<TResult | { readonly ok: false, readonly reason: string }> {
    if (!canSubscribe.value || effectiveCheckingAccess.value || serverRefused.value) {
      const reason = !backendEnabled.value ? 'multimodal_studio_disabled' : 'access_pending_or_denied'
      lastMutationReason.value = reason
      return { ok: false, reason }
    }
    if (!injectedClient || typeof injectedClient.mutation !== 'function') {
      lastMutationReason.value = 'convex_client_unavailable'
      return { ok: false, reason: 'convex_client_unavailable' }
    }

    const invokeMutation = injectedClient.mutation.bind(injectedClient)
    const capturedEpoch = mutationEpoch
    activeMutationCount += 1
    submittingMutation.value = true

    return await enqueueSerialized(async () => {
      try {
        if (disposed || capturedEpoch !== mutationEpoch) {
          return { ok: false, reason: 'stale_epoch_discarded' }
        }
        if (!canSubscribe.value || effectiveCheckingAccess.value || serverRefused.value || !liveState.value) {
          const reason = !backendEnabled.value
            ? 'multimodal_studio_disabled'
            : (!liveState.value ? 'studio_state_unavailable' : 'access_pending_or_denied')
          lastMutationReason.value = reason
          return { ok: false, reason }
        }

        lastMutationError.value = null
        lastMutationReason.value = null

        const result = await invokeMutation<TResult>(mutationRef, args)
        if (disposed || capturedEpoch !== mutationEpoch) {
          return { ok: false, reason: 'stale_epoch_discarded' }
        }
        if (isDefinitiveStudioRefusalResult(result)) {
          const reason = typeof result?.reason === 'string' ? result.reason : 'multimodal_studio_disabled'
          wipeHydratedStateForRefusal(reason, null)
          return result
        }
        if (result && result.ok === false && typeof result.reason === 'string') {
          lastMutationReason.value = result.reason
        }
        return result
      }
      catch (cause) {
        if (disposed || capturedEpoch !== mutationEpoch) {
          return { ok: false, reason: 'stale_epoch_discarded' }
        }
        const message = toLiveErrorMessage(cause)
        if (classifyMultimodalLiveError(cause) === 'refusal') {
          wipeHydratedStateForRefusal('mutation_failed', message)
        }
        else {
          lastMutationError.value = message
          lastMutationReason.value = 'mutation_failed'
        }
        return { ok: false, reason: 'mutation_failed' }
      }
      finally {
        if (!disposed && capturedEpoch === mutationEpoch) {
          activeMutationCount = Math.max(0, activeMutationCount - 1)
          if (activeMutationCount === 0) {
            submittingMutation.value = false
          }
        }
      }
    })
  }

  async function runScopedMutation(mutationRef: FunctionReference<'mutation'>, extraArgs: Record<string, unknown>) {
    const state = liveState.value
    if (!state) return { ok: false as const, reason: 'studio_state_unavailable' as const }
    return await runGuardedMutation(mutationRef, { learningVoidId: state.learningVoidId, blueprintRevisionId: state.blueprintRevisionId, ...extraArgs })
  }

  async function submitDrillRating(cardId: string, rating: MultimodalSm2RatingId) {
    const objectiveId = objectiveIdByCardId.get(cardId)
    if (!liveState.value || !objectiveId) return { ok: false as const, reason: 'drill_card_not_found' as const }
    return await runScopedMutation(api.learnM4MultimodalStudio.recordMaintenanceDrillRating, { objectiveId, cardId, quality: LIVE_RATING_TO_SM2_QUALITY[rating] })
  }
  const submitOralTeachBackFeedback = (payloadJson: string) => runScopedMutation(api.learnM4MultimodalStudio.recordOralTeachBackFeedback, { payloadJson })
  const saveConceptLabCacheEntry = (payloadJson: string) => runScopedMutation(api.learnM4MultimodalStudio.upsertConceptLabCacheEntry, { payloadJson })

  const studio = useLearnM4MultimodalStudio({
    enabled: effectiveEnabled, checkingAccess: effectiveCheckingAccess,
    audioLecture: () => liveState.value?.audioLecture ?? null, activeViewingLesson: () => liveState.value?.activeViewingLesson ?? null,
    drillItems: mappedDrillItems, liveEligibleDrillItems: mappedEligibleDrillItems, oralTeachBackPrompt: () => liveState.value?.oralTeachBackPrompt ?? null,
    oralTeachBackFeedback: () => liveState.value?.oralTeachBackFeedback ?? null, quotaInput: () => liveState.value?.quotaInput ?? null,
    subjectTitle: () => liveState.value?.subjectTitle ?? null, milestoneTitle: () => liveState.value?.milestoneTitle ?? null,
    initialMode: options.initialMode, nowMs: () => liveState.value?.evaluatedAtMs, playbackTickMs: options.playbackTickMs,
    mediaAdapter: options.mediaAdapter, onModeChange: options.onModeChange, onDrillRated: options.onDrillRated,
    confirmDrillRating: async (event) => {
      const result = await submitDrillRating(event.cardId, event.rating)
      if (result && result.ok === true) {
        return { ok: true }
      }
      const reason = result && typeof result.reason === 'string' ? result.reason : 'mutation_failed'
      const refused = isDefinitiveStudioRefusalResult(result as { ok?: boolean, enabled?: boolean, reason?: string })
        || serverRefused.value
        || reason === 'stale_epoch_discarded'
      return {
        ok: false,
        reason,
        message: refused
          ? undefined
          : (lastMutationError.value ?? 'Could not save this review rating. Please try again.'),
        retryable: !refused,
      }
    },
  })

  return {
    studio, backendEnabled, canSubscribe, liveState: computed(() => liveState.value),
    liveStatus: readonly(liveStatus), liveError: readonly(liveError), submittingMutation: readonly(submittingMutation),
    lastMutationReason: readonly(lastMutationReason), lastMutationError: readonly(lastMutationError),
    conceptLabCacheEntries: computed<readonly PublicCachedConceptMicroLab[]>(() => liveState.value?.conceptLabCacheEntries ?? []),
    audioQuota: computed<AudioMilestoneQuotaResult | null>(() => liveState.value?.audioQuota ?? null),
    submitDrillRating, submitOralTeachBackFeedback, saveConceptLabCacheEntry,
  }
}
