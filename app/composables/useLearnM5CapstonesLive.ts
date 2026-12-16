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
import {
  capstoneLearnerDefenseSummarySchema,
  detectCapstoneStandard20Violation,
  isAppliedCapstonesEnabled,
  isVerifiableCompetenceLinksEnabled,
  PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS,
  type PublicCompetenceVerificationProjection,
} from '#shared/learn-m5-capstones'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import {
  useLearnM5Capstones,
  type CapstoneDeliverableTab,
  type CapstoneStation,
} from '~/composables/useLearnM5Capstones'

export type CapstoneWorkspaceLiveStateDto = NonNullable<
  FunctionReturnType<typeof api.learnM5Capstones.getCapstoneWorkspaceState>
>

export interface LiveCapstoneConvexClientLike {
  readonly onUpdate?: <TResult = unknown>(
    queryRef: FunctionReference<'query'>, args: Record<string, unknown>,
    onNext: (value: TResult) => void, onError?: (error: unknown) => void,
  ) => () => void
  readonly mutation?: <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => Promise<TResult>
}

export interface UseLearnM5CapstonesLiveOptions {
  readonly learningVoidId: MaybeRefOrGetter<Id<'learningVoids'> | string | null | undefined>
  readonly blueprintRevisionId?: MaybeRefOrGetter<Id<'learnBlueprintRevisions'> | string | null | undefined>
  readonly capstoneId?: MaybeRefOrGetter<string | null | undefined>
  readonly defenseOpportunityId?: MaybeRefOrGetter<Id<'learnAssessmentOpportunities'> | string | null | undefined>
  readonly allowed?: MaybeRefOrGetter<boolean>
  readonly checkingAccess?: MaybeRefOrGetter<boolean>
  readonly showBackAction?: MaybeRefOrGetter<boolean>
  readonly initialStation?: CapstoneStation
  readonly initialDeliverableTab?: CapstoneDeliverableTab
  readonly convexClient?: LiveCapstoneConvexClientLike | null
  readonly fetchImpl?: typeof fetch
  readonly onStationChange?: (station: CapstoneStation) => void
  readonly onAttachDeliverable?: () => void
  readonly onBeginSealedDefense?: () => void
  readonly onCopyLink?: (opaqueUrl: string) => void
}

const CREDENTIAL_REF_RE = /^cred_[A-Za-z0-9_-]{16,96}$/u
const ALLOWED_PUBLIC_VERIFY_KEYS: ReadonlySet<string> = new Set(PUBLIC_COMPETENCE_VERIFICATION_ALLOWED_KEYS)
const normalizeOptionalId = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null)
const toLiveErrorMessage = (cause: unknown): string => (cause instanceof Error && cause.message.trim().length > 0 ? cause.message : 'Applied Capstones sync failed.')

function isAllowlistedPublicVerificationPayload(raw: unknown): raw is PublicCompetenceVerificationProjection {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const rec = raw as Record<string, unknown>
  if (Object.keys(rec).some(key => !ALLOWED_PUBLIC_VERIFY_KEYS.has(key))) return false
  return typeof rec.verified === 'boolean' && typeof rec.status === 'string' && typeof rec.reason === 'string'
}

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
    || msg.includes('pilot access')
    || msg.includes('source_withdrawn')
    || msg.includes('backing_source_withdrawn')
    || msg.includes('withdrawn')
    || msg.includes('cannot pin denied')
    || msg.includes('tombstoned')
    || msg.includes('evidence purged')
}

/** Opt-in live Convex + public verification connector gated by `isAppliedCapstonesEnabled()`, `allowed`, and `!checkingAccess`. */
export function useLearnM5CapstonesLive(options: UseLearnM5CapstonesLiveOptions) {
  const initialCapabilityEnabled = isAppliedCapstonesEnabled()
  // Never initialize access queries or Convex injection when M5 Applied Capstones are disabled (zero-read default-off parity).
  const defaultAccess = initialCapabilityEnabled && (options.allowed === undefined || options.checkingAccess === undefined)
    ? useLearnV2Access()
    : null
  const allowedSource: MaybeRefOrGetter<boolean> = options.allowed ?? (() => defaultAccess?.allowed.value ?? false)
  const checkingAccessSource: MaybeRefOrGetter<boolean> = options.checkingAccess ?? (() => (defaultAccess ? defaultAccess.checkingAccess.value : false))
  const injectedClient = options.convexClient !== undefined
    ? options.convexClient
    : (!initialCapabilityEnabled || import.meta.server ? null : (inject(CONVEX_INJECTION_KEY, null) as LiveCapstoneConvexClientLike | null))

  const liveState = shallowRef<CapstoneWorkspaceLiveStateDto | null>(null)
  const liveStatus = ref<'idle' | 'pending' | 'ready' | 'error'>('idle')
  const liveError = ref<string | null>(null)
  const submittingMutation = ref(false)
  const lastMutationReason = ref<string | null>(null)
  const lastMutationError = ref<string | null>(null)
  const publicVerifyLoading = ref(false)
  const publicVerifyResult = shallowRef<PublicCompetenceVerificationProjection | null>(null)
  const publicVerifyError = ref<string | null>(null)

  let unsubscribe: (() => void) | undefined
  let verifyAbortController: AbortController | null = null
  let subscriptionEpoch = 0
  let mutationEpoch = 0
  let verifyFetchEpoch = 0
  let disposed = false

  const backendEnabled = computed(() => isAppliedCapstonesEnabled())
  const resolvedVoidId = computed(() => normalizeOptionalId(toValue(options.learningVoidId)))
  const resolvedBlueprintRevisionId = computed(() => options.blueprintRevisionId ? normalizeOptionalId(toValue(options.blueprintRevisionId)) : null)
  const resolvedCapstoneId = computed(() => options.capstoneId ? normalizeOptionalId(toValue(options.capstoneId)) : null)
  const resolvedDefenseOpportunityId = computed(() => options.defenseOpportunityId ? normalizeOptionalId(toValue(options.defenseOpportunityId)) : null)
  const isAllowed = computed(() => Boolean(toValue(allowedSource)))
  const isCheckingAccess = computed(() => Boolean(toValue(checkingAccessSource)))
  const canSubscribe = computed(() => backendEnabled.value && isAllowed.value && !isCheckingAccess.value && resolvedVoidId.value !== null)

  function abortInFlightVerify(): void {
    if (!verifyAbortController) return
    const controller = verifyAbortController
    verifyAbortController = null
    try { controller.abort(new DOMException('Aborted', 'AbortError')) }
    catch { /* ignore abort errors */ }
  }

  function teardownSubscriptionAndWipe(): void {
    subscriptionEpoch += 1
    mutationEpoch += 1
    verifyFetchEpoch += 1
    abortInFlightVerify()
    if (unsubscribe) {
      try { unsubscribe() }
      catch { /* ignore teardown errors */ }
      unsubscribe = undefined
    }
    liveState.value = null
    liveStatus.value = 'idle'
    liveError.value = null
    submittingMutation.value = false
    lastMutationReason.value = null
    lastMutationError.value = null
    publicVerifyLoading.value = false
    publicVerifyResult.value = null
    publicVerifyError.value = null
  }

  function wipeHydratedAndPublicVerify(): void {
    verifyFetchEpoch += 1
    abortInFlightVerify()
    liveState.value = null
    publicVerifyLoading.value = false
    publicVerifyResult.value = null
    publicVerifyError.value = null
  }

  function applyServerState(next: CapstoneWorkspaceLiveStateDto | null): void {
    if (!next || next.enabled !== true) {
      wipeHydratedAndPublicVerify()
      liveError.value = null
      liveStatus.value = 'ready'
      return
    }
    if (
      next.sealedDefense !== null
      && (
        !capstoneLearnerDefenseSummarySchema.safeParse(next.sealedDefense).success
        || detectCapstoneStandard20Violation(next.sealedDefense).length > 0
      )
    ) {
      recordSyncError(new Error('Learn Standard #20 violation: prohibited scoring metadata rejected on learner workspace state.'))
      return
    }
    liveState.value = next
    liveError.value = null
    liveStatus.value = 'ready'
  }

  function recordSyncError(cause: unknown): void {
    wipeHydratedAndPublicVerify()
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
    const queryArgs: Record<string, unknown> = {
      learningVoidId: voidId,
      ...(resolvedBlueprintRevisionId.value ? { blueprintRevisionId: resolvedBlueprintRevisionId.value } : {}),
      ...(resolvedCapstoneId.value ? { capstoneId: resolvedCapstoneId.value } : {}),
    }
    try {
      const stop = injectedClient.onUpdate<CapstoneWorkspaceLiveStateDto | null>(
        api.learnM5Capstones.getCapstoneWorkspaceState,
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
    [() => backendEnabled.value, () => isAllowed.value, () => isCheckingAccess.value, () => resolvedVoidId.value, () => resolvedBlueprintRevisionId.value, () => resolvedCapstoneId.value],
    () => syncSubscription(),
    { immediate: true, flush: 'sync' },
  )
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; teardownSubscriptionAndWipe() })

  const effectiveEnabled = computed(() => backendEnabled.value && (isAllowed.value || isCheckingAccess.value))
  const effectiveCheckingAccess = computed(() => isCheckingAccess.value || (canSubscribe.value && liveStatus.value === 'pending'))

  async function runGuardedMutation<TResult extends { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string }>(
    mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>,
  ): Promise<TResult | { readonly ok: false, readonly reason: string }> {
    if (!canSubscribe.value || effectiveCheckingAccess.value) {
      const reason = !backendEnabled.value ? 'm5_applied_capstones_disabled' : 'access_pending_or_denied'
      lastMutationReason.value = reason
      return { ok: false, reason }
    }
    if (!injectedClient || typeof injectedClient.mutation !== 'function') {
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
        wipeHydratedAndPublicVerify()
      }
      if (result && result.ok === false && typeof result.reason === 'string') lastMutationReason.value = result.reason
      return result
    }
    catch (cause) {
      if (disposed || capturedEpoch !== mutationEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      const refusal = isDefinitiveRefusalError(cause)
      if (refusal) wipeHydratedAndPublicVerify()
      lastMutationError.value = toLiveErrorMessage(cause)
      lastMutationReason.value = refusal ? 'access_refused' : 'mutation_failed'
      return { ok: false, reason: refusal ? 'access_refused' : 'mutation_failed' }
    }
    finally {
      if (!disposed && capturedEpoch === mutationEpoch) submittingMutation.value = false
    }
  }

  const attachDeliverable = (args: Record<string, unknown>) =>
    runGuardedMutation(api.learnM5Capstones.attachCapstoneDeliverable, {
      ...(resolvedVoidId.value ? { learningVoidId: resolvedVoidId.value } : {}),
      ...(resolvedBlueprintRevisionId.value ? { blueprintRevisionId: resolvedBlueprintRevisionId.value } : {}),
      ...args,
    })

  const recordBridgeReceipt = (args: { readonly capstoneArtifactId?: Id<'learnM5CapstoneArtifacts'>, readonly localLabSummaryJson: string, readonly workstationLabel?: string, readonly bridgeVersion?: string, readonly commandLabel?: string }) => {
    const capstoneArtifactId = args.capstoneArtifactId ?? liveState.value?.capstoneArtifactId
    if (!capstoneArtifactId) return Promise.resolve({ ok: false as const, reason: 'capstone_artifact_unavailable' as const })
    return runGuardedMutation(api.learnM5Capstones.recordBridgeLocalReceipt, { ...args, capstoneArtifactId })
  }

  const openDefenseHandoff = (
    capstoneArtifactId?: Id<'learnM5CapstoneArtifacts'>,
    defenseOpportunityId?: Id<'learnAssessmentOpportunities'>,
  ) => {
    const targetId = capstoneArtifactId ?? liveState.value?.capstoneArtifactId
    if (!targetId) return Promise.resolve({ ok: false as const, reason: 'capstone_artifact_unavailable' as const })
    const opportunityId = defenseOpportunityId ?? resolvedDefenseOpportunityId.value ?? liveState.value?.defenseOpportunityId
    if (!opportunityId) return Promise.resolve({ ok: false as const, reason: 'defense_opportunity_unavailable' as const })
    return runGuardedMutation(api.learnM5Capstones.openSealedDefenseHandoff, {
      capstoneArtifactId: targetId,
      defenseOpportunityId: opportunityId,
    })
  }

  const awardFromSealedDefense = (args: { readonly capstoneArtifactId?: Id<'learnM5CapstoneArtifacts'>, readonly defenseSubmissionId: Id<'learnResponses'>, readonly defenseAttemptId: Id<'masteryAttempts'> }) => {
    const capstoneArtifactId = args.capstoneArtifactId ?? liveState.value?.capstoneArtifactId
    if (!capstoneArtifactId) return Promise.resolve({ ok: false as const, reason: 'capstone_artifact_unavailable' as const })
    return runGuardedMutation(api.learnM5Capstones.awardCapstoneFromSealedDefense, { ...args, capstoneArtifactId })
  }

  const issueLink = (args: { readonly capstoneArtifactId?: Id<'learnM5CapstoneArtifacts'>, readonly learnerConsentGranted: boolean, readonly ttlDays?: number }) => {
    const capstoneArtifactId = args.capstoneArtifactId ?? liveState.value?.capstoneArtifactId
    if (!capstoneArtifactId) return Promise.resolve({ ok: false as const, reason: 'capstone_artifact_unavailable' as const })
    return runGuardedMutation(api.learnM5Capstones.issueCompetenceLink, { ...args, capstoneArtifactId })
  }

  const revokeLink = (credentialRef?: string, reason?: string) => {
    const targetRef = credentialRef ?? liveState.value?.activeCredentialRef
    if (!targetRef) return Promise.resolve({ ok: false as const, reason: 'competence_link_unavailable' as const })
    return runGuardedMutation(api.learnM5Capstones.revokeCompetenceLink, { credentialRef: targetRef, ...(reason ? { reason } : {}) })
  }

  async function verifyPublicCredential(credentialRef: string): Promise<{ readonly ok: boolean, readonly projection: PublicCompetenceVerificationProjection | null, readonly reason: string }> {
    if (!backendEnabled.value || !isVerifiableCompetenceLinksEnabled()) {
      return { ok: false, projection: null, reason: 'm5_verifiable_competence_links_disabled' }
    }
    if (!CREDENTIAL_REF_RE.test(credentialRef)) {
      return { ok: false, projection: null, reason: 'invalid_credential_ref' }
    }
    const fetchFn = options.fetchImpl ?? globalThis.fetch
    if (import.meta.server || typeof fetchFn !== 'function') {
      return { ok: false, projection: null, reason: 'fetch_unavailable' }
    }
    abortInFlightVerify()
    verifyFetchEpoch += 1
    const capturedEpoch = verifyFetchEpoch
    const controller = new AbortController()
    verifyAbortController = controller
    publicVerifyLoading.value = true
    publicVerifyError.value = null
    try {
      const response = await fetchFn(`/api/learn/v2/competence/verify?ref=${encodeURIComponent(credentialRef)}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
      })
      if (disposed || capturedEpoch !== verifyFetchEpoch) return { ok: false, projection: null, reason: 'stale_epoch_discarded' }
      const rawPayload: unknown = await response.json()
      if (disposed || capturedEpoch !== verifyFetchEpoch) return { ok: false, projection: null, reason: 'stale_epoch_discarded' }
      if (!isAllowlistedPublicVerificationPayload(rawPayload)) {
        publicVerifyResult.value = null
        publicVerifyError.value = 'Verification response failed allowlist validation.'
        return { ok: false, projection: null, reason: 'invalid_verification_response' }
      }
      publicVerifyResult.value = rawPayload
      if (response.status === 429) {
        publicVerifyError.value = 'Too many verification requests. Please try again shortly.'
        return { ok: false, projection: rawPayload, reason: 'rate_limited' }
      }
      return { ok: response.ok && rawPayload.verified === true, projection: rawPayload, reason: rawPayload.verified ? 'verified' : rawPayload.reason }
    }
    catch (cause) {
      if (cause && typeof cause === 'object' && 'name' in cause && (cause as { name?: unknown }).name === 'AbortError') {
        return { ok: false, projection: null, reason: 'aborted' }
      }
      if (!disposed && capturedEpoch === verifyFetchEpoch) {
        publicVerifyResult.value = null
        publicVerifyError.value = toLiveErrorMessage(cause)
      }
      return { ok: false, projection: null, reason: 'verify_request_failed' }
    }
    finally {
      if (verifyAbortController === controller) verifyAbortController = null
      if (!disposed && capturedEpoch === verifyFetchEpoch) publicVerifyLoading.value = false
    }
  }

  const folioProps = computed(() => {
    const s = liveState.value
    const checking = effectiveCheckingAccess.value
    return {
      enabled: effectiveEnabled.value,
      checkingAccess: checking,
      showBackAction: Boolean(options.showBackAction !== undefined ? toValue(options.showBackAction) : false),
      linkConsentEnabled: s?.linkConsentEnabled ?? false,
      previouslyRevokedOrWithdrawn: s?.previouslyRevokedOrWithdrawn ?? false,
      capabilities: s?.capabilities ?? null,
      lifecycleState: s?.lifecycleState ?? null,
      subjectTitle: s?.subjectTitle ?? null,
      milestoneTitle: s?.milestoneTitle ?? null,
      capstoneTitle: s?.capstoneTitle ?? null,
      capabilityLabel: s?.capabilityLabel ?? null,
      deliverable: s?.deliverable ?? null,
      writeup: s?.writeup ?? null,
      localLabSummary: s?.localLabSummary ?? null,
      localBridgeMeta: s?.localBridgeMeta ?? null,
      prerequisites: s?.prerequisites ?? null,
      sealedDefense: s?.sealedDefense ?? null,
      publicVerification: s?.publicVerification ?? null,
      withdrawalAuthority: s?.withdrawalAuthority ?? (checking ? { status: 'complete' as const, withdrawnCanonicalUrls: [] as string[] } : { status: 'unavailable' as const, reason: 'live_state_unavailable' }),
      backingSourceUrls: s?.backingSourceUrls ?? null,
      revocationState: s?.revocationState ?? null,
      nowMs: s?.evaluatedAtMs ?? (checking ? Date.now() : undefined),
    }
  })

  const controller = useLearnM5Capstones({
    enabled: () => folioProps.value.enabled, capabilities: () => folioProps.value.capabilities, checkingAccess: () => folioProps.value.checkingAccess,
    lifecycleState: () => folioProps.value.lifecycleState, subjectTitle: () => folioProps.value.subjectTitle, milestoneTitle: () => folioProps.value.milestoneTitle,
    capstoneTitle: () => folioProps.value.capstoneTitle, capabilityLabel: () => folioProps.value.capabilityLabel, deliverable: () => folioProps.value.deliverable,
    writeup: () => folioProps.value.writeup, localLabSummary: () => folioProps.value.localLabSummary, localBridgeMeta: () => folioProps.value.localBridgeMeta,
    prerequisites: () => folioProps.value.prerequisites, sealedDefense: () => folioProps.value.sealedDefense, publicVerification: () => folioProps.value.publicVerification,
    withdrawalAuthority: () => folioProps.value.withdrawalAuthority, backingSourceUrls: () => folioProps.value.backingSourceUrls,
    revocationState: () => folioProps.value.revocationState, previouslyRevokedOrWithdrawn: () => folioProps.value.previouslyRevokedOrWithdrawn,
    linkConsentEnabled: () => folioProps.value.linkConsentEnabled, nowMs: () => folioProps.value.nowMs,
    initialStation: options.initialStation, initialDeliverableTab: options.initialDeliverableTab,
    onStationChange: options.onStationChange, onAttachDeliverable: options.onAttachDeliverable, onBeginSealedDefense: options.onBeginSealedDefense, onCopyLink: options.onCopyLink,
    onEnterDefenseHandoff: () => { void openDefenseHandoff() },
    onToggleLinkConsent: (nextEnabled) => { if (nextEnabled) void issueLink({ learnerConsentGranted: true }); else void revokeLink() },
    onRevokeLink: () => { void revokeLink() }, onReissueLink: () => { void issueLink({ learnerConsentGranted: true }) },
  })

  return {
    controller,
    folioProps,
    backendEnabled,
    canSubscribe,
    effectiveCheckingAccess,
    liveState: computed(() => liveState.value),
    liveStatus: readonly(liveStatus),
    liveError: readonly(liveError),
    submittingMutation: readonly(submittingMutation),
    lastMutationReason: readonly(lastMutationReason),
    lastMutationError: readonly(lastMutationError),
    publicVerifyLoading: readonly(publicVerifyLoading),
    publicVerifyResult: computed(() => publicVerifyResult.value),
    publicVerifyError: readonly(publicVerifyError),
    attachDeliverable,
    recordBridgeReceipt,
    openDefenseHandoff,
    awardFromSealedDefense,
    issueLink,
    revokeLink,
    verifyPublicCredential,
  }
}
