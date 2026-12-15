import { computed, isReadonly, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import type { FunctionReference } from 'convex/server'
import { api } from '#convex/api'
import {
  isLearnM3ByokVaultEnabled,
  isLearnM3HarnessEnabled,
  isLearnM3RemoteMcpEnabled,
} from '~~/shared/learn-m3-capabilities'
import {
  isByokProvider,
  type ByokConnectionSource,
  type ByokCredentialStatus,
  type ByokProvider,
} from '~~/shared/learn-m3-byok-crypto'
import type { BuddsHarnessLane } from '~~/shared/learn-m3-harness-mcp'
import { useLearnV2Access } from '~/composables/useLearnV2Access'
import { useSkippableConvexQuery } from '~/composables/useSkippableConvexQuery'
import {
  computeOpenRouterReturnDedupeKey,
  formatMaskedSuffixDisplay,
  formatProviderLabel,
  HARNESS_DEFAULT_PREFERENCES,
  HARNESS_OPENROUTER_CALLBACK_PATH,
  isAccessDeniedError,
  isCapabilityDisabledError,
  isFallbackEligibleNetworkOrBridgeError,
  isGenerationConflictError,
  isValidByokKeyIdForRevoke,
  isValidOAuthGrantIdForRevoke,
  isValidOpenRouterAuthorizationUrl,
  normalizeServerCredentialDto,
  parseOpenRouterReturnParams,
  sanitizeHarnessUiError,
  scrubOpenRouterOAuthParamsFromHistoryState,
  stripOpenRouterOAuthParamsFromRouteQuery,
  stripOpenRouterOAuthParamsFromUrl,
  validateDirectApiKeyInput,
  type HarnessAccessState,
  type HarnessActionBanner,
  type HarnessCredentialMetadataDto,
  type HarnessOAuthGrantDto,
  type HarnessPreferencesDto,
  type HarnessRevokeConfirmationTarget,
  type OpenRouterReturnQuery,
} from '~/utils/learn-m3-harness-settings'

interface ByokVaultSummaryResponse {
  readonly enabled: boolean
  readonly reason?: string
  readonly preferences?: HarnessPreferencesDto
  readonly credentials?: readonly HarnessCredentialMetadataDto[]
  readonly hasActiveByokCredential?: boolean
  readonly activeProviders?: readonly ByokProvider[]
}

interface HarnessPreferencesResponse {
  readonly enabled: boolean
  readonly reason?: string
  readonly preferences?: HarnessPreferencesDto
}

interface HarnessCredentialsResponse {
  readonly enabled: boolean
  readonly reason?: string
  readonly credentials?: readonly HarnessCredentialMetadataDto[]
}

interface HarnessOAuthGrantsResponse {
  readonly enabled: boolean
  readonly reason?: string
  readonly grants?: readonly HarnessOAuthGrantDto[]
}

interface ByokSaveCredentialApiResponse {
  readonly enabled: boolean
  readonly credential: {
    readonly keyId: string
    readonly provider: ByokProvider
    readonly connectionSource?: ByokConnectionSource
    readonly status: ByokCredentialStatus
    readonly keyVersion: string | number
    readonly credentialGeneration?: number
    readonly generation?: number
    readonly maskedSuffix: string
    readonly createdAt?: number
    readonly updatedAt?: number
    readonly revokedAt?: number | null
  }
  readonly rotatedCount: number
  readonly preferences: HarnessPreferencesDto
}

interface ByokRevokeApiResponse {
  readonly enabled: boolean
  readonly revokedCount: number
  readonly revokedCredentials: readonly {
    readonly keyId: string
    readonly provider: ByokProvider
    readonly connectionSource?: ByokConnectionSource
    readonly status: ByokCredentialStatus
    readonly keyVersion: string | number
    readonly credentialGeneration?: number
    readonly generation?: number
    readonly maskedSuffix: string
    readonly createdAt?: number
    readonly updatedAt?: number
    readonly revokedAt?: number | null
  }[]
  readonly preferences: HarnessPreferencesDto
  readonly hasActiveByokCredential: boolean
  readonly activeProviders: readonly ByokProvider[]
  readonly laneResetToOpenWeight: boolean
}

interface ByokOpenRouterStartApiResponse {
  readonly enabled: boolean
  readonly authorizationUrl: string
  readonly expiresAt: number
}

interface RevokeOAuthGrantMutationResponse {
  readonly enabled: boolean
  readonly revoked?: boolean
  readonly alreadyRevoked?: boolean
  readonly grantId?: string
  readonly revokedTokenCount?: number
}

type CapturedOpenRouterReturn = Exclude<OpenRouterReturnQuery, { readonly kind: 'none' }>

interface PendingOpenRouterReturn {
  readonly key: string
  readonly parsed: CapturedOpenRouterReturn
}

interface HarnessRouteLike {
  readonly path: string
  readonly fullPath: string
  readonly hash: string
  readonly query: Record<string, unknown>
}

interface HarnessRouterLike {
  readonly replace: (to: {
    readonly path: string
    readonly query: Record<string, string | null | readonly (string | null)[]>
    readonly hash: string
  }) => Promise<unknown>
}

interface ConvexMutationWrapperLike<TArgs, TResult> {
  readonly mutate: (args: TArgs) => Promise<TResult | undefined>
  readonly error?: Ref<unknown>
}

interface ConvexClientLike {
  readonly query?: <TResult = unknown>(queryRef: FunctionReference<'query'>, args: Record<string, unknown>) => Promise<TResult>
  readonly mutation?: <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => Promise<TResult>
}

function isOAuthGrantCurrentlyActive(grant: HarnessOAuthGrantDto, nowMs: number): boolean {
  return (
    grant.status === 'active'
    && typeof grant.expiresAt === 'number'
    && Number.isFinite(grant.expiresAt)
    && grant.expiresAt > nowMs
  )
}

export interface UseLearnM3HarnessSettingsOptions {
  readonly initialLane?: BuddsHarnessLane
  readonly navigateExternal?: (url: string) => void
  readonly fetchPost?: <TResponse>(url: string, body: Record<string, unknown>) => Promise<TResponse>
  readonly route?: HarnessRouteLike
  readonly router?: HarnessRouterLike | null
  readonly handledCallbackKeys?: Set<string>
}

export interface UseLearnM3HarnessSettingsReturn {
  readonly accessState: ComputedRef<HarnessAccessState>
  readonly allowed: ComputedRef<boolean>
  readonly checkingAccess: ComputedRef<boolean>
  readonly harnessFlagEnabled: ComputedRef<boolean>
  readonly byokVaultFlagEnabled: ComputedRef<boolean>
  readonly remoteMcpFlagEnabled: ComputedRef<boolean>
  readonly harnessPreferencesAvailable: ComputedRef<boolean>
  readonly byokVaultAvailable: ComputedRef<boolean>
  readonly remoteMcpAvailable: ComputedRef<boolean>
  readonly isCapabilityOffPreview: ComputedRef<boolean>
  readonly loading: ComputedRef<boolean>
  readonly actionsDisabled: ComputedRef<boolean>
  readonly busyAction: Ref<string | null>
  readonly openRouterExchanging: Ref<boolean>
  readonly selectedLane: Ref<BuddsHarnessLane>
  readonly preferences: ComputedRef<HarnessPreferencesDto>
  readonly credentials: ComputedRef<readonly HarnessCredentialMetadataDto[]>
  readonly activeCredentials: ComputedRef<readonly HarnessCredentialMetadataDto[]>
  readonly revokedCredentials: ComputedRef<readonly HarnessCredentialMetadataDto[]>
  readonly openRouterCredential: ComputedRef<HarnessCredentialMetadataDto | null>
  readonly hasActiveByokCredential: ComputedRef<boolean>
  readonly oauthGrants: ComputedRef<readonly HarnessOAuthGrantDto[]>
  readonly activeBridgeGrants: ComputedRef<readonly HarnessOAuthGrantDto[]>
  readonly activeRemoteMcpGrants: ComputedRef<readonly HarnessOAuthGrantDto[]>
  readonly actionBanner: Ref<HarnessActionBanner | null>
  readonly pendingRevokeTarget: Ref<HarnessRevokeConfirmationTarget | null>
  readonly liveAnnouncement: Ref<string>
  readonly selectLane: (lane: BuddsHarnessLane) => void
  readonly dismissBanner: () => void
  readonly requestRevokeConfirmation: (target: HarnessRevokeConfirmationTarget) => void
  readonly cancelRevokeConfirmation: () => void
  readonly setDefaultLane: (lane: BuddsHarnessLane) => Promise<boolean>
  readonly setStrictZeroDataRetention: (nextValue: boolean) => Promise<boolean>
  readonly setFallbackToOpenWeight: (nextValue: boolean) => Promise<boolean>
  readonly startOpenRouterPkce: () => Promise<boolean>
  readonly saveDirectApiKey: (input: {
    readonly provider: ByokProvider
    readonly apiKey: string
    readonly activateLane?: boolean
  }) => Promise<{ readonly ok: true, readonly maskedDisplay: string } | { readonly ok: false, readonly message: string }>
  readonly confirmPendingRevocation: () => Promise<boolean>
  readonly revokeByokCredentialNow: (input: {
    readonly keyId?: string
    readonly provider?: ByokProvider
  }) => Promise<boolean>
  readonly revokeOAuthGrantNow: (grantId: string, reason?: string) => Promise<boolean>
  readonly reloadServerState: () => Promise<void>
}

async function defaultFetchPost<TResponse>(
  url: string,
  body: Record<string, unknown>,
): Promise<TResponse> {
  return await $fetch<TResponse>(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body,
  })
}

function defaultNavigateExternal(url: string): void {
  if (typeof window !== 'undefined' && typeof window.location?.assign === 'function') {
    window.location.assign(url)
  }
}

export function useLearnM3HarnessSettings(
  options: UseLearnM3HarnessSettingsOptions = {},
): UseLearnM3HarnessSettingsReturn {
  const route = options.route ?? (useRoute() as unknown as HarnessRouteLike)
  const router = options.router !== undefined
    ? options.router
    : (typeof useRouter === 'function' ? (useRouter() as unknown as HarnessRouterLike) : null)
  const { allowed, checkingAccess } = useLearnV2Access()
  const fetchPost = options.fetchPost ?? defaultFetchPost
  const navigateExternal = options.navigateExternal ?? defaultNavigateExternal

  const accessState = computed<HarnessAccessState>(() => {
    if (checkingAccess.value) return 'checking'
    if (allowed.value) return 'allowed'
    return 'denied'
  })

  // Evaluate flags dynamically via computed so test overrides and capability flips work cleanly.
  const harnessFlagEnabled = computed(() => isLearnM3HarnessEnabled())
  const byokVaultFlagEnabled = computed(() => isLearnM3ByokVaultEnabled())
  const remoteMcpFlagEnabled = computed(() => isLearnM3RemoteMcpEnabled())

  // Server-confirmed state patches ONLY written from actual 200 OK / mutation responses (G-06),
  // and immediately wiped on denial or `{ enabled: false }` (G-01).
  const serverConfirmedPreferences = shallowRef<HarnessPreferencesDto | null>(null)
  const serverConfirmedCredentials = shallowRef<readonly HarnessCredentialMetadataDto[] | null>(null)
  const serverConfirmedRevokedGrantIds = ref<Readonly<Record<string, boolean>>>({})
  const serverDisabledByok = ref(false)
  const serverDisabledHarness = ref(false)
  const serverDisabledRemoteMcp = ref(false)

  // Only subscribe to real Convex queries when client-side, access is 'allowed', AND flag is enabled.
  const byokSummaryArgs = computed(() =>
    import.meta.client && accessState.value === 'allowed' && byokVaultFlagEnabled.value
      ? {}
      : 'skip' as const,
  )
  const harnessPrefsArgs = computed(() =>
    import.meta.client
    && accessState.value === 'allowed'
    && harnessFlagEnabled.value
    && (!byokVaultFlagEnabled.value || serverDisabledByok.value)
      ? {}
      : 'skip' as const,
  )
  const credentialMetadataArgs = computed(() =>
    import.meta.client
    && accessState.value === 'allowed'
    && harnessFlagEnabled.value
    && (!byokVaultFlagEnabled.value || serverDisabledByok.value)
      ? {}
      : 'skip' as const,
  )
  const oauthGrantsArgs = computed(() =>
    import.meta.client && accessState.value === 'allowed' && remoteMcpFlagEnabled.value
      ? {}
      : 'skip' as const,
  )

  const byokSummaryQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnM3Byok.getByokVaultSummary, byokSummaryArgs)
    : { data: computed(() => null) }
  const harnessPrefsQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnM3HarnessFoundation.getHarnessPreferences, harnessPrefsArgs)
    : { data: computed(() => null) }
  const credentialMetadataQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnM3HarnessFoundation.listHarnessCredentialMetadata, credentialMetadataArgs)
    : { data: computed(() => null) }
  const oauthGrantsQuery = import.meta.client
    ? useSkippableConvexQuery(api.learnM3OAuth.listHarnessOAuthGrants, oauthGrantsArgs)
    : { data: computed(() => null) }

  const convexClient = (import.meta.client ? useConvex() : null) as ConvexClientLike | null

  function createThrowingConvexMutation<TArgs extends Record<string, unknown>, TResult>(
    mutationRef: FunctionReference<'mutation'>,
  ): (args: TArgs) => Promise<TResult | null> {
    if (!import.meta.client) {
      return async () => ({ enabled: false } as unknown as TResult)
    }

    let callbackError: unknown = null
    const wrappedMutation = useConvexMutation(mutationRef, {
      onError(err: unknown) {
        callbackError = err
      },
    }) as unknown as ConvexMutationWrapperLike<TArgs, TResult>

    return async (args: TArgs): Promise<TResult | null> => {
      // Prefer the throwing Convex client interface (`useConvex().mutation(...)`) when present
      // so production Convex rejections never get swallowed by `@convex-vue/core`.
      if (convexClient && typeof convexClient.mutation === 'function') {
        const directResult = await convexClient.mutation<TResult | null>(mutationRef, args)
        return directResult ?? null
      }

      // Fallback for wrapped/injected `useConvexMutation` adapters: clear stale error refs,
      // capture `onError`, and explicitly rethrow `error.value` when `mutate()` catches an error
      // internally and resolves `undefined`.
      callbackError = null
      if (wrappedMutation.error && 'value' in wrappedMutation.error && !isReadonly(wrappedMutation.error)) {
        wrappedMutation.error.value = undefined
      }

      const result = await wrappedMutation.mutate(args)
      if (callbackError !== null) {
        throw callbackError
      }
      if (result === undefined && wrappedMutation.error?.value !== undefined && wrappedMutation.error?.value !== null) {
        throw wrappedMutation.error.value
      }
      return result ?? null
    }
  }

  const runUpdateByokPreferences = createThrowingConvexMutation<Record<string, unknown>, HarnessPreferencesResponse>(
    api.learnM3Byok.updateByokPreferences,
  )
  const runUpdateHarnessPreferences = createThrowingConvexMutation<Record<string, unknown>, HarnessPreferencesResponse>(
    api.learnM3HarnessFoundation.updateHarnessPreferences,
  )
  const runRevokeByokCredential = createThrowingConvexMutation<Record<string, unknown>, ByokRevokeApiResponse>(
    api.learnM3Byok.revokeByokCredential,
  )
  const runRevokeOAuthGrant = createThrowingConvexMutation<Record<string, unknown>, RevokeOAuthGrantMutationResponse>(
    api.learnM3OAuth.revokeHarnessOAuthGrant,
  )

  // Monotonic generation token guarding all async completions (G-08).
  let controllerEpoch = 0
  const handledOpenRouterCallbackKeys = options.handledCallbackKeys ?? new Set<string>()
  const pendingOpenRouterReturn = shallowRef<PendingOpenRouterReturn | null>(null)

  const selectedLane = ref<BuddsHarnessLane>(options.initialLane ?? 'web_open_weight')
  const userHasSelectedLane = ref(options.initialLane !== undefined)
  const busyAction = ref<string | null>(null)
  const openRouterExchanging = ref(false)
  const actionBanner = ref<HarnessActionBanner | null>(null)
  const pendingRevokeTarget = ref<HarnessRevokeConfirmationTarget | null>(null)
  const liveAnnouncement = ref('')

  function wipeHydratedClientState() {
    controllerEpoch += 1
    serverConfirmedPreferences.value = null
    serverConfirmedCredentials.value = null
    serverConfirmedRevokedGrantIds.value = {}
    pendingRevokeTarget.value = null
    openRouterExchanging.value = false
    busyAction.value = null
  }

  const byokSummaryData = computed(() => byokSummaryQuery.data.value as ByokVaultSummaryResponse | null)
  const harnessPrefsData = computed(() => harnessPrefsQuery.data.value as HarnessPreferencesResponse | null)
  const credentialMetadataData = computed(() => credentialMetadataQuery.data.value as HarnessCredentialsResponse | null)
  const oauthGrantsData = computed(() => oauthGrantsQuery.data.value as HarnessOAuthGrantsResponse | null)

  // Reconcile server `{ enabled: false }` envelopes immediately (G-01).
  watch(byokSummaryData, (next) => {
    if (!next) return
    if (next.enabled === false) {
      serverDisabledByok.value = true
      serverConfirmedPreferences.value = null
      serverConfirmedCredentials.value = null
      pendingRevokeTarget.value = null
      return
    }
    serverDisabledByok.value = false
    if (
      next.preferences
      && serverConfirmedPreferences.value
      && next.preferences.generation >= serverConfirmedPreferences.value.generation
    ) {
      serverConfirmedPreferences.value = null
    }
    if (next.credentials && serverConfirmedCredentials.value) {
      // Clear local credential patch once reactive Convex query has synced
      // or superseded all confirmed rows (e.g., revoked/rotated in another tab).
      const patchByKey = new Map(serverConfirmedCredentials.value.map(item => [item.keyId, item]))
      const allSyncedOrSuperseded = [...patchByKey.entries()].every(([keyId, patched]) => {
        const live = next.credentials!.find(row => row.keyId === keyId)
        if (!live) return false
        if (live.generation > patched.generation) return true
        return live.generation === patched.generation && (live.status === patched.status || live.status === 'revoked')
      })
      if (allSyncedOrSuperseded) {
        serverConfirmedCredentials.value = null
      }
    }
  })

  watch(harnessPrefsData, (next) => {
    if (!next) return
    if (next.enabled === false) {
      serverDisabledHarness.value = true
      if (!byokVaultAvailable.value) {
        serverConfirmedPreferences.value = null
      }
      return
    }
    serverDisabledHarness.value = false
    if (
      next.preferences
      && serverConfirmedPreferences.value
      && next.preferences.generation >= serverConfirmedPreferences.value.generation
    ) {
      serverConfirmedPreferences.value = null
    }
  })

  watch(oauthGrantsData, (next) => {
    if (!next) return
    if (next.enabled === false) {
      serverDisabledRemoteMcp.value = true
      serverConfirmedRevokedGrantIds.value = {}
      if (pendingRevokeTarget.value?.kind === 'oauth_grant') {
        pendingRevokeTarget.value = null
      }
      return
    }
    serverDisabledRemoteMcp.value = false
  })

  watch(accessState, (next) => {
    if (next !== 'allowed') {
      if (next === 'denied' && pendingOpenRouterReturn.value) {
        handledOpenRouterCallbackKeys.add(pendingOpenRouterReturn.value.key)
        pendingOpenRouterReturn.value = null
      }
      wipeHydratedClientState()
      actionBanner.value = null
    }
  })

  const byokVaultAvailable = computed(() =>
    accessState.value === 'allowed'
    && byokVaultFlagEnabled.value
    && !serverDisabledByok.value
    && byokSummaryData.value?.enabled !== false,
  )

  const harnessPreferencesAvailable = computed(() =>
    accessState.value === 'allowed'
    && (
      byokVaultAvailable.value
      || (
        harnessFlagEnabled.value
        && !serverDisabledHarness.value
        && harnessPrefsData.value?.enabled !== false
      )
    ),
  )

  const remoteMcpAvailable = computed(() =>
    accessState.value === 'allowed'
    && remoteMcpFlagEnabled.value
    && !serverDisabledRemoteMcp.value
    && oauthGrantsData.value?.enabled !== false,
  )

  const isCapabilityOffPreview = computed(() =>
    accessState.value === 'allowed'
    && !harnessPreferencesAvailable.value
    && !byokVaultAvailable.value
    && !remoteMcpAvailable.value,
  )

  const loading = computed(() => {
    if (accessState.value !== 'allowed') return false
    if (byokSummaryArgs.value !== 'skip' && byokSummaryData.value === null) return true
    if (harnessPrefsArgs.value !== 'skip' && harnessPrefsData.value === null) return true
    if (oauthGrantsArgs.value !== 'skip' && oauthGrantsData.value === null) return true
    return false
  })

  const preferences = computed<HarnessPreferencesDto>(() => {
    if (accessState.value !== 'allowed' || isCapabilityOffPreview.value) {
      return HARNESS_DEFAULT_PREFERENCES
    }
    if (serverConfirmedPreferences.value) {
      return serverConfirmedPreferences.value
    }
    if (byokSummaryData.value?.enabled === true && byokSummaryData.value.preferences) {
      return byokSummaryData.value.preferences
    }
    if (harnessPrefsData.value?.enabled === true && harnessPrefsData.value.preferences) {
      return harnessPrefsData.value.preferences
    }
    return HARNESS_DEFAULT_PREFERENCES
  })

  const credentials = computed<readonly HarnessCredentialMetadataDto[]>(() => {
    if (accessState.value !== 'allowed' || (!byokVaultAvailable.value && !harnessPreferencesAvailable.value)) {
      return []
    }
    if (serverConfirmedCredentials.value) {
      return serverConfirmedCredentials.value
    }
    if (byokSummaryData.value?.enabled === true && Array.isArray(byokSummaryData.value.credentials)) {
      return byokSummaryData.value.credentials.map(normalizeServerCredentialDto)
    }
    if (credentialMetadataData.value?.enabled === true && Array.isArray(credentialMetadataData.value.credentials)) {
      return credentialMetadataData.value.credentials.map(normalizeServerCredentialDto)
    }
    return []
  })

  const activeCredentials = computed(() =>
    credentials.value.filter(cred => cred.status === 'active'),
  )

  const revokedCredentials = computed(() =>
    credentials.value.filter(cred => cred.status === 'revoked'),
  )

  const openRouterCredential = computed(() =>
    activeCredentials.value.find(
      cred => cred.provider === 'openrouter' && cred.connectionSource === 'openrouter_pkce',
    ) ?? null,
  )

  const hasActiveByokCredential = computed(() => activeCredentials.value.length > 0)

  const oauthGrants = computed<readonly HarnessOAuthGrantDto[]>(() => {
    if (accessState.value !== 'allowed' || !remoteMcpAvailable.value) {
      return []
    }
    if (oauthGrantsData.value?.enabled !== true || !Array.isArray(oauthGrantsData.value.grants)) {
      return []
    }
    const revokedMap = serverConfirmedRevokedGrantIds.value
    return oauthGrantsData.value.grants.map(grant =>
      revokedMap[grant.grantId]
        ? { ...grant, status: 'revoked' as const, revocationReason: grant.revocationReason ?? 'owner_revoked' }
        : grant,
    )
  })

  const activeBridgeGrants = computed(() => {
    const nowMs = Date.now()
    return oauthGrants.value.filter(
      grant => grant.lane === 'budds_bridge' && isOAuthGrantCurrentlyActive(grant, nowMs),
    )
  })

  const activeRemoteMcpGrants = computed(() => {
    const nowMs = Date.now()
    return oauthGrants.value.filter(
      grant => grant.lane === 'remote_mcp' && isOAuthGrantCurrentlyActive(grant, nowMs),
    )
  })

  const actionsDisabled = computed(() =>
    accessState.value !== 'allowed'
    || isCapabilityOffPreview.value
    || busyAction.value !== null
    || openRouterExchanging.value,
  )

  // Default selected lane tracks the user's configured default lane on initial hydration
  // once, then stays anchored so mid-session mutations (such as revoking the last BYOK key)
  // never unexpectedly yank the learner off the lane they are inspecting.
  watch(
    () => [preferences.value.configured, preferences.value.activeLane] as const,
    ([configured, nextLane]) => {
      if (!userHasSelectedLane.value && !openRouterExchanging.value) {
        selectedLane.value = nextLane
        if (configured) {
          userHasSelectedLane.value = true
        }
      }
    },
    { immediate: true },
  )

  function announce(message: string) {
    liveAnnouncement.value = message
  }

  function selectLane(lane: BuddsHarnessLane) {
    userHasSelectedLane.value = true
    selectedLane.value = lane
    announce(`Viewing ${lane.replace(/_/gu, ' ')} configuration`)
  }

  function dismissBanner() {
    actionBanner.value = null
  }

  function requestRevokeConfirmation(target: HarnessRevokeConfirmationTarget) {
    if (accessState.value !== 'allowed' || busyAction.value !== null) return
    pendingRevokeTarget.value = target
  }

  function cancelRevokeConfirmation() {
    pendingRevokeTarget.value = null
  }

  function mergeServerConfirmedCredential(
    saved: HarnessCredentialMetadataDto,
  ): readonly HarnessCredentialMetadataDto[] {
    const existing = credentials.value
    const nextList: HarnessCredentialMetadataDto[] = []
    for (const item of existing) {
      if (item.keyId === saved.keyId) continue
      if (item.provider === saved.provider && item.status !== 'revoked') {
        nextList.push({
          ...item,
          status: 'revoked',
          revokedAt: saved.updatedAt,
          updatedAt: saved.updatedAt,
          generation: item.generation + 1,
        })
      }
      else {
        nextList.push(item)
      }
    }
    nextList.unshift(saved)
    return nextList
  }

  function applyRevokedCredentialsPatch(
    revokedList: readonly HarnessCredentialMetadataDto[],
  ): readonly HarnessCredentialMetadataDto[] {
    const revokedByKey = new Map(revokedList.map(item => [item.keyId, item]))
    return credentials.value.map(item => revokedByKey.get(item.keyId) ?? item)
  }

  async function reloadServerState(): Promise<void> {
    if (!import.meta.client || accessState.value !== 'allowed') return
    const epoch = controllerEpoch
    try {
      if (convexClient && typeof convexClient.query === 'function') {
        if (byokVaultFlagEnabled.value) {
          const fresh = await convexClient.query(api.learnM3Byok.getByokVaultSummary, {}) as ByokVaultSummaryResponse | null
          if (epoch !== controllerEpoch || accessState.value !== 'allowed') return
          if (fresh && fresh.enabled === false) {
            serverDisabledByok.value = true
            wipeHydratedClientState()
            return
          }
          if (fresh && fresh.enabled === true) {
            serverDisabledByok.value = false
            const incomingGen = fresh.preferences?.generation ?? 0
            const currentPatchGen = serverConfirmedPreferences.value?.generation ?? -1
            if (fresh.preferences && incomingGen >= currentPatchGen) {
              serverConfirmedPreferences.value = fresh.preferences
              if (Array.isArray(fresh.credentials)) {
                serverConfirmedCredentials.value = fresh.credentials.map(normalizeServerCredentialDto)
              }
            }
          }
        }
        else if (harnessFlagEnabled.value) {
          const freshPrefs = await convexClient.query(api.learnM3HarnessFoundation.getHarnessPreferences, {}) as HarnessPreferencesResponse | null
          if (epoch !== controllerEpoch || accessState.value !== 'allowed') return
          if (freshPrefs && freshPrefs.enabled === false) {
            serverDisabledHarness.value = true
            wipeHydratedClientState()
            return
          }
          if (freshPrefs && freshPrefs.enabled === true && freshPrefs.preferences) {
            const currentPatchGen = serverConfirmedPreferences.value?.generation ?? -1
            if (freshPrefs.preferences.generation >= currentPatchGen) {
              serverConfirmedPreferences.value = freshPrefs.preferences
            }
          }
        }
      }
    }
    catch (error) {
      if (epoch !== controllerEpoch) return
      actionBanner.value = {
        tone: 'error',
        kind: 'sync_error',
        headline: 'Could not refresh harness settings',
        detail: sanitizeHarnessUiError(error, 'Please try reloading your harness settings.'),
        retryAction: 'reload',
      }
    }
  }

  async function mutatePreferences(patch: {
    readonly activeLane?: BuddsHarnessLane
    readonly strictZeroDataRetention?: boolean
    readonly fallbackToOpenWeight?: boolean
  }, actionTag: string, successHeadline: string, successDetail: string): Promise<boolean> {
    if (accessState.value !== 'allowed' || !harnessPreferencesAvailable.value || busyAction.value !== null) {
      return false
    }
    if (patch.activeLane === 'byok_openrouter' && !hasActiveByokCredential.value) {
      actionBanner.value = {
        tone: 'attention',
        kind: 'action_error',
        headline: 'Add a BYOK credential first',
        detail: 'Connect OpenRouter or save a direct API key before setting BYOK as your default lane.',
      }
      return false
    }

    const epoch = controllerEpoch
    busyAction.value = actionTag
    const current = preferences.value
    try {
      let response: HarnessPreferencesResponse | null = null
      if (byokVaultAvailable.value) {
        response = await runUpdateByokPreferences({
          ...(patch.activeLane !== undefined ? { activeLane: patch.activeLane } : {}),
          ...(patch.strictZeroDataRetention !== undefined ? { strictZeroDataRetention: patch.strictZeroDataRetention } : {}),
          ...(patch.fallbackToOpenWeight !== undefined ? { fallbackToOpenWeight: patch.fallbackToOpenWeight } : {}),
          expectedGeneration: current.generation,
        })
      }
      else {
        response = await runUpdateHarnessPreferences({
          activeLane: patch.activeLane ?? current.activeLane,
          strictZeroDataRetention: patch.strictZeroDataRetention ?? current.strictZeroDataRetention,
          fallbackToOpenWeight: patch.fallbackToOpenWeight ?? current.fallbackToOpenWeight,
          expectedGeneration: current.generation,
        })
      }

      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false

      if (!response || response.enabled !== true || !response.preferences) {
        if (response && response.enabled === false) {
          if (byokVaultAvailable.value) serverDisabledByok.value = true
          else serverDisabledHarness.value = true
          wipeHydratedClientState()
          actionBanner.value = {
            tone: 'attention',
            kind: 'action_error',
            headline: 'Harness settings unavailable',
            detail: 'This workspace disabled harness preference updates. Open-Weight Default remains active.',
          }
          return false
        }
        throw new Error('Could not save harness preference.')
      }

      serverConfirmedPreferences.value = response.preferences
      actionBanner.value = {
        tone: 'success',
        kind: 'preferences_saved',
        headline: successHeadline,
        detail: successDetail,
      }
      announce(successHeadline)
      return true
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false
      if (isGenerationConflictError(error)) {
        serverConfirmedPreferences.value = null
        await reloadServerState()
        if (epoch !== controllerEpoch) return false
        actionBanner.value = {
          tone: 'attention',
          kind: 'generation_conflict',
          headline: 'Preferences updated elsewhere',
          detail: sanitizeHarnessUiError(error, 'Latest preferences were reloaded. Please apply your change again.'),
          retryAction: 'reload',
        }
        announce('Preferences conflict detected; reloaded latest server settings.')
        return false
      }
      actionBanner.value = {
        tone: 'error',
        kind: 'action_error',
        headline: 'Could not save harness preference',
        detail: sanitizeHarnessUiError(error, 'Your previous harness settings remain unchanged.'),
      }
      return false
    }
    finally {
      if (epoch === controllerEpoch) {
        busyAction.value = null
      }
    }
  }

  async function setDefaultLane(lane: BuddsHarnessLane): Promise<boolean> {
    if (lane === preferences.value.activeLane && preferences.value.configured) {
      return true
    }
    const labelByLane: Record<BuddsHarnessLane, string> = {
      web_open_weight: 'Budds Open-Weight Default',
      budds_bridge: 'Local Companion & ACP Bridge',
      remote_mcp: 'Remote MCP Connector',
      byok_openrouter: 'BYOK & OpenRouter',
    }
    return await mutatePreferences(
      { activeLane: lane },
      `set-lane:${lane}`,
      `Default lane set to ${labelByLane[lane]}`,
      lane === 'web_open_weight'
        ? 'Sessions route through Budds Open-Weight Default with Convex authority.'
        : `New sessions prefer ${labelByLane[lane]} while Convex stays sole mastery and T0 evidence authority.`,
    )
  }

  async function setStrictZeroDataRetention(nextValue: boolean): Promise<boolean> {
    return await mutatePreferences(
      { strictZeroDataRetention: nextValue },
      'toggle-zdr',
      nextValue ? 'Strict Zero Data Retention enabled' : 'Strict Zero Data Retention turned off',
      nextValue
        ? 'BYOK requests will require zero-retention provider endpoints where supported.'
        : 'Standard provider routing is enabled for BYOK requests.',
    )
  }

  async function setFallbackToOpenWeight(nextValue: boolean): Promise<boolean> {
    return await mutatePreferences(
      { fallbackToOpenWeight: nextValue },
      'toggle-fallback',
      nextValue ? 'Automatic Open-Weight fallback enabled' : 'Automatic Open-Weight fallback turned off',
      nextValue
        ? 'Sessions continue on Budds Open-Weight Default whenever an external lane is unavailable.'
        : 'Sessions will pause and prompt you instead of falling back automatically.',
    )
  }

  async function startOpenRouterPkce(): Promise<boolean> {
    if (accessState.value !== 'allowed' || !byokVaultAvailable.value || busyAction.value !== null || openRouterExchanging.value) {
      return false
    }
    const epoch = controllerEpoch
    busyAction.value = 'openrouter-start'
    try {
      const response = await fetchPost<ByokOpenRouterStartApiResponse>(
        '/api/learn/m3/byok/openrouter/start',
        { callbackUrl: HARNESS_OPENROUTER_CALLBACK_PATH },
      )
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false

      if (!response || response.enabled !== true || !isValidOpenRouterAuthorizationUrl(response.authorizationUrl)) {
        actionBanner.value = {
          tone: 'error',
          kind: 'openrouter_error',
          headline: 'OpenRouter authorization link could not be verified',
          detail: 'Budds rejected an unexpected authorization redirect. Please try connecting again.',
          retryAction: 'openrouter-start',
        }
        return false
      }

      announce('Redirecting to OpenRouter to authorize PKCE connection')
      navigateExternal(response.authorizationUrl)
      return true
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false
      if (isCapabilityDisabledError(error)) {
        serverDisabledByok.value = true
        wipeHydratedClientState()
      }
      actionBanner.value = {
        tone: 'error',
        kind: 'openrouter_error',
        headline: 'Could not start OpenRouter connection',
        detail: sanitizeHarnessUiError(error, 'Budds could not reach the OpenRouter authorization service.'),
        retryAction: 'openrouter-start',
      }
      return false
    }
    finally {
      if (epoch === controllerEpoch) {
        busyAction.value = null
      }
    }
  }

  async function saveDirectApiKey(input: {
    readonly provider: ByokProvider
    readonly apiKey: string
    readonly activateLane?: boolean
  }): Promise<{ readonly ok: true, readonly maskedDisplay: string } | { readonly ok: false, readonly message: string }> {
    if (accessState.value !== 'allowed' || !byokVaultAvailable.value || busyAction.value !== null || openRouterExchanging.value) {
      return { ok: false, message: 'BYOK vault actions are currently unavailable.' }
    }
    if (!isByokProvider(input.provider)) {
      return { ok: false, message: 'Select a supported BYOK provider.' }
    }
    const validated = validateDirectApiKeyInput(input.apiKey)
    if (!validated.ok) {
      return validated
    }

    const epoch = controllerEpoch
    busyAction.value = `save-key:${input.provider}`
    try {
      const response = await fetchPost<ByokSaveCredentialApiResponse>(
        '/api/learn/m3/byok/credentials',
        {
          provider: input.provider,
          apiKey: validated.apiKey,
          activateLane: input.activateLane ?? true,
        },
      )

      if (epoch !== controllerEpoch || accessState.value !== 'allowed') {
        return { ok: false, message: 'Session changed before key save finished.' }
      }

      if (!response || response.enabled !== true || !response.credential) {
        return { ok: false, message: 'BYOK vault did not confirm credential storage.' }
      }

      const normalized = normalizeServerCredentialDto(response.credential)
      serverConfirmedCredentials.value = mergeServerConfirmedCredential(normalized)
      if (response.preferences) {
        serverConfirmedPreferences.value = response.preferences
      }

      const maskedDisplay = formatMaskedSuffixDisplay(normalized.maskedSuffix)
      const providerLabel = formatProviderLabel(normalized.provider)
      const actionVerb = response.rotatedCount > 0 ? 'rotated and encrypted' : 'encrypted and saved'
      actionBanner.value = {
        tone: 'success',
        kind: 'credential_saved',
        headline: `${providerLabel} key ${actionVerb} · ${maskedDisplay}`,
        detail: 'Stored write-only with server-side AES-256-GCM. Budds never displays or re-reads plaintext keys in the browser.',
      }
      announce(`${providerLabel} key ${actionVerb}`)
      return { ok: true, maskedDisplay }
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') {
        return { ok: false, message: 'Session changed before key save finished.' }
      }
      if (isCapabilityDisabledError(error)) {
        serverDisabledByok.value = true
        wipeHydratedClientState()
      }
      const message = sanitizeHarnessUiError(
        error,
        'Could not encrypt and save this API key. Please check the key and try again.',
        [validated.apiKey],
      )
      actionBanner.value = {
        tone: 'error',
        kind: 'action_error',
        headline: 'Could not save encrypted API key',
        detail: message,
      }
      return { ok: false, message }
    }
    finally {
      if (epoch === controllerEpoch) {
        busyAction.value = null
      }
    }
  }

  async function revokeByokCredentialNow(input: {
    readonly keyId?: string
    readonly provider?: ByokProvider
  }): Promise<boolean> {
    if (accessState.value !== 'allowed' || !byokVaultAvailable.value || busyAction.value !== null || openRouterExchanging.value) {
      return false
    }
    if (input.keyId === undefined && input.provider === undefined) {
      return false
    }
    if (input.keyId !== undefined && !isValidByokKeyIdForRevoke(input.keyId)) {
      return false
    }
    if (input.provider !== undefined && !isByokProvider(input.provider)) {
      return false
    }

    const payload: Record<string, unknown> = {
      ...(input.keyId !== undefined ? { keyId: input.keyId } : {}),
      ...(input.provider !== undefined ? { provider: input.provider } : {}),
    }

    const epoch = controllerEpoch
    busyAction.value = `revoke-key:${input.keyId ?? input.provider ?? 'byok'}`
    try {
      let response: ByokRevokeApiResponse | null = null
      try {
        response = await fetchPost<ByokRevokeApiResponse>(
          '/api/learn/m3/byok/credentials/revoke',
          payload,
        )
      }
      catch (routeError) {
        if (!isFallbackEligibleNetworkOrBridgeError(routeError) || isAccessDeniedError(routeError)) {
          throw routeError
        }
        // Fallback to direct authenticated Convex mutation when Nitro bridge is unreachable.
        response = await runRevokeByokCredential({
          ...(input.keyId !== undefined ? { keyId: input.keyId } : {}),
          ...(input.provider !== undefined ? { provider: input.provider } : {}),
        })
      }

      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false

      if (!response || response.enabled !== true) {
        if (response && response.enabled === false) {
          serverDisabledByok.value = true
          wipeHydratedClientState()
          return false
        }
        throw new Error('Could not revoke credential.')
      }

      const normalizedRevoked = (response.revokedCredentials ?? []).map(normalizeServerCredentialDto)
      if (normalizedRevoked.length > 0) {
        serverConfirmedCredentials.value = applyRevokedCredentialsPatch(normalizedRevoked)
      }
      if (response.preferences) {
        serverConfirmedPreferences.value = response.preferences
      }
      pendingRevokeTarget.value = null

      const headline = response.laneResetToOpenWeight
        ? 'Credential revoked · Switched back to Open-Weight Default'
        : 'Credential revoked fail-closed'
      const detail = response.laneResetToOpenWeight
        ? 'Encrypted key material was scrubbed immediately. Because no active BYOK credentials remain, future sessions automatically continue on Budds Open-Weight Default.'
        : 'Encrypted key material was scrubbed immediately and cannot be used for any further requests.'

      actionBanner.value = {
        tone: 'success',
        kind: 'credential_revoked',
        headline,
        detail,
      }
      announce(headline)
      return true
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false
      actionBanner.value = {
        tone: 'error',
        kind: 'action_error',
        headline: 'Could not revoke credential',
        detail: sanitizeHarnessUiError(error, 'Please retry revoking this credential.'),
      }
      return false
    }
    finally {
      if (epoch === controllerEpoch) {
        busyAction.value = null
      }
    }
  }

  async function revokeOAuthGrantNow(grantId: string, reason = 'owner_revoked'): Promise<boolean> {
    if (accessState.value !== 'allowed' || busyAction.value !== null || openRouterExchanging.value) {
      return false
    }
    if (!isValidOAuthGrantIdForRevoke(grantId)) {
      return false
    }

    const epoch = controllerEpoch
    busyAction.value = `revoke-grant:${grantId}`
    try {
      const response = await runRevokeOAuthGrant({
        grantId,
        reason,
      })

      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false

      if (!response || response.enabled !== true) {
        if (response && response.enabled === false) {
          serverDisabledRemoteMcp.value = true
          pendingRevokeTarget.value = null
          actionBanner.value = {
            tone: 'attention',
            kind: 'action_error',
            headline: 'Remote MCP revocation unavailable',
            detail: 'This workspace disabled Remote MCP OAuth controls.',
          }
          return false
        }
        throw new Error('Could not revoke OAuth connection.')
      }

      serverConfirmedRevokedGrantIds.value = {
        ...serverConfirmedRevokedGrantIds.value,
        [grantId]: true,
      }
      pendingRevokeTarget.value = null

      const count = response.revokedTokenCount ?? 0
      const tokenSummary = count === 1 ? '1 active token invalidated' : `${count} active tokens invalidated`
      actionBanner.value = {
        tone: 'success',
        kind: 'grant_revoked',
        headline: 'OAuth connection revoked fail-closed',
        detail: `Access and refresh tokens failed closed immediately (${tokenSummary}). Future sessions stay safe on Budds Open-Weight Default.`,
      }
      announce('OAuth connection revoked fail-closed')
      return true
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return false
      actionBanner.value = {
        tone: 'error',
        kind: 'action_error',
        headline: 'Could not revoke OAuth connection',
        detail: sanitizeHarnessUiError(error, 'Please retry revoking this OAuth connection.'),
      }
      return false
    }
    finally {
      if (epoch === controllerEpoch) {
        busyAction.value = null
      }
    }
  }

  async function confirmPendingRevocation(): Promise<boolean> {
    const target = pendingRevokeTarget.value
    if (!target) return false
    if (target.kind === 'byok_credential') {
      return await revokeByokCredentialNow({ keyId: target.keyId, provider: target.provider })
    }
    return await revokeOAuthGrantNow(target.grantId, 'owner_revoked')
  }

  // ============================================================================
  // Complete OpenRouter OAuth PKCE Browser Return Handoff
  // ============================================================================

  function scrubBrowserLocationAndHistoryState(): void {
    if (typeof window === 'undefined') return
    const cleanUrl = stripOpenRouterOAuthParamsFromUrl(window.location.href)
    const scrubbedState = scrubOpenRouterOAuthParamsFromHistoryState(window.history?.state)
    const stateChanged = scrubbedState !== window.history?.state
    if ((cleanUrl !== null || stateChanged) && typeof window.history?.replaceState === 'function') {
      const nextUrl = cleanUrl ?? `${window.location.pathname}${window.location.search}${window.location.hash}`
      window.history.replaceState(scrubbedState, '', nextUrl)
    }
  }

  function stripOAuthParamsNow(): void {
    // 1. Scrub browser URL and window.history.state synchronously right away so
    // code/state never linger in history or outbound Referer headers before
    // access checks or router navigation settle.
    scrubBrowserLocationAndHistoryState()

    // 2. Synchronize Vue Router's route, internal currentLocation, and historyState
    // so subsequent router.push() / router.back() transitions never restore ?code/&state.
    const { modified: routeQueryHasOAuthParams, query: cleanedQuery } = stripOpenRouterOAuthParamsFromRouteQuery(
      route.query as Record<string, unknown>,
    )
    const routeFullPathHasOAuthParams = stripOpenRouterOAuthParamsFromUrl(route.fullPath) !== null
    if ((routeQueryHasOAuthParams || routeFullPathHasOAuthParams) && router && typeof router.replace === 'function') {
      void router.replace({
        path: route.path,
        query: cleanedQuery,
        hash: route.hash,
      }).then(() => {
        scrubBrowserLocationAndHistoryState()
      }).catch(() => {
        scrubBrowserLocationAndHistoryState()
      })
    }
  }

  function captureIncomingOpenRouterReturn(): void {
    const incoming = parseOpenRouterReturnParams(
      route.query as Record<string, unknown>,
      typeof window !== 'undefined' ? window.location.search : '',
    )
    if (incoming.kind === 'none') return

    // Always strip sensitive OAuth parameters from browser history and Vue Router
    // state immediately on arrival — even while accessState is 'checking' — so
    // code/state never remain in browser history, history.state, or Referer headers.
    stripOAuthParamsNow()

    const incomingKey = computeOpenRouterReturnDedupeKey(incoming)
    if (handledOpenRouterCallbackKeys.has(incomingKey)) {
      return
    }
    if (pendingOpenRouterReturn.value?.key !== incomingKey) {
      pendingOpenRouterReturn.value = {
        key: incomingKey,
        parsed: incoming,
      }
    }
  }

  async function processOpenRouterBrowserReturn(): Promise<void> {
    if (!import.meta.client) return

    captureIncomingOpenRouterReturn()

    const pending = pendingOpenRouterReturn.value
    if (!pending) return

    // Wait while Learn V2 access is still resolving before making any callback decision.
    // Sensitive URL params have already been stripped into in-memory pendingOpenRouterReturn.
    if (accessState.value === 'checking') {
      return
    }

    // Mark every handled or discarded callback key BEFORE switching selectedLane,
    // writing actionBanner, or posting so stale route.query values never replay or yank lanes.
    if (accessState.value === 'denied') {
      handledOpenRouterCallbackKeys.add(pending.key)
      pendingOpenRouterReturn.value = null
      return
    }

    if (handledOpenRouterCallbackKeys.has(pending.key)) {
      pendingOpenRouterReturn.value = null
      return
    }

    if (pending.parsed.kind === 'callback' && openRouterExchanging.value) {
      return
    }

    handledOpenRouterCallbackKeys.add(pending.key)
    pendingOpenRouterReturn.value = null

    const parsed = pending.parsed

    // Focus the BYOK lane so confirmation or recovery feedback is immediately visible.
    userHasSelectedLane.value = true
    selectedLane.value = 'byok_openrouter'

    if (parsed.kind === 'provider_error') {
      const isCancelled = /access_denied|cancel/iu.test(parsed.errorCode)
      actionBanner.value = {
        tone: isCancelled ? 'attention' : 'error',
        kind: isCancelled ? 'openrouter_cancelled' : 'openrouter_error',
        headline: isCancelled ? 'OpenRouter connection cancelled' : 'OpenRouter authorization failed',
        detail: isCancelled
          ? 'No credentials were saved and your current default lane was unchanged. You can connect again anytime.'
          : sanitizeHarnessUiError(
              parsed.errorDescription ? new Error(parsed.errorDescription) : new Error(parsed.errorCode),
              'OpenRouter did not complete authorization. Try connecting again.',
            ),
        retryAction: byokVaultAvailable.value ? 'openrouter-start' : undefined,
      }
      announce(isCancelled ? 'OpenRouter connection cancelled' : 'OpenRouter authorization failed')
      return
    }

    // If BYOK vault is disabled on client or server, never POST to callback.
    if (!byokVaultAvailable.value) {
      actionBanner.value = {
        tone: 'attention',
        kind: 'openrouter_error',
        headline: 'BYOK vault is currently disabled',
        detail: 'OpenRouter OAuth cannot be completed while BYOK connections are disabled for this workspace.',
      }
      return
    }

    if (!parsed.valid) {
      actionBanner.value = {
        tone: 'error',
        kind: 'openrouter_error',
        headline: 'OpenRouter authorization response was incomplete',
        detail: 'The callback parameters were malformed or incomplete. Try connecting again.',
        retryAction: 'openrouter-start',
      }
      return
    }

    const epoch = controllerEpoch
    openRouterExchanging.value = true
    try {
      const response = await fetchPost<ByokSaveCredentialApiResponse>(
        '/api/learn/m3/byok/openrouter/callback',
        {
          code: parsed.code,
          state: parsed.state,
          callbackUrl: HARNESS_OPENROUTER_CALLBACK_PATH,
          activateLane: true,
        },
      )

      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return

      if (!response || response.enabled !== true || !response.credential) {
        actionBanner.value = {
          tone: 'error',
          kind: 'openrouter_error',
          headline: 'OpenRouter authorization did not complete',
          detail: 'Budds did not receive a confirmed credential from the vault. Try connecting again.',
          retryAction: byokVaultAvailable.value ? 'openrouter-start' : undefined,
        }
        return
      }

      const normalized = normalizeServerCredentialDto(response.credential)
      serverConfirmedCredentials.value = mergeServerConfirmedCredential(normalized)
      if (response.preferences) {
        serverConfirmedPreferences.value = response.preferences
      }

      const maskedDisplay = formatMaskedSuffixDisplay(normalized.maskedSuffix)
      actionBanner.value = {
        tone: 'success',
        kind: 'openrouter_connected',
        headline: `OpenRouter connected · ${maskedDisplay}`,
        detail: 'Encrypted with server-side AES-256-GCM and set as your active BYOK lane. Convex remains sole mastery and T0 evidence authority.',
      }
      announce(`OpenRouter connected ${maskedDisplay}`)
      // Reconcile reactive summary in background without clearing confirmed display on lag.
      void reloadServerState()
    }
    catch (error) {
      if (epoch !== controllerEpoch || accessState.value !== 'allowed') return
      if (isCapabilityDisabledError(error)) {
        serverDisabledByok.value = true
        wipeHydratedClientState()
      }
      actionBanner.value = {
        tone: 'error',
        kind: 'openrouter_error',
        headline: 'Could not complete OpenRouter connection',
        detail: sanitizeHarnessUiError(
          error,
          'Your OpenRouter authorization expired or could not be verified. Try connecting again.',
          [parsed.code, parsed.state],
        ),
        retryAction: byokVaultAvailable.value ? 'openrouter-start' : undefined,
      }
      announce('OpenRouter authorization failed')
    }
    finally {
      if (epoch === controllerEpoch) {
        openRouterExchanging.value = false
      }
    }
  }

  if (import.meta.client) {
    watch(
      [accessState, byokVaultAvailable, () => route.fullPath],
      () => {
        void processOpenRouterBrowserReturn()
      },
      { immediate: true },
    )
  }

  return {
    accessState,
    allowed,
    checkingAccess,
    harnessFlagEnabled,
    byokVaultFlagEnabled,
    remoteMcpFlagEnabled,
    harnessPreferencesAvailable,
    byokVaultAvailable,
    remoteMcpAvailable,
    isCapabilityOffPreview,
    loading,
    actionsDisabled,
    busyAction,
    openRouterExchanging,
    selectedLane,
    preferences,
    credentials,
    activeCredentials,
    revokedCredentials,
    openRouterCredential,
    hasActiveByokCredential,
    oauthGrants,
    activeBridgeGrants,
    activeRemoteMcpGrants,
    actionBanner,
    pendingRevokeTarget,
    liveAnnouncement,
    selectLane,
    dismissBanner,
    requestRevokeConfirmation,
    cancelRevokeConfirmation,
    setDefaultLane,
    setStrictZeroDataRetention,
    setFallbackToOpenWeight,
    startOpenRouterPkce,
    saveDirectApiKey,
    confirmPendingRevocation,
    revokeByokCredentialNow,
    revokeOAuthGrantNow,
    reloadServerState,
  }
}
