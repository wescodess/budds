import { computed, getCurrentScope, inject, onScopeDispose, readonly, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import { isPhaseFMilestoneSequencingExperimentEnabled, isPhaseFNextMovePlannerEnabled } from '#shared/learn-m4-phase-f-planner'
import { useLearnV2Access } from '~/composables/useLearnV2Access'

export type PhaseFPlannerLiveStateDto = NonNullable<FunctionReturnType<typeof api.learnM4PhaseFPlanner.getPhaseFPlannerState>>
type ScopedArgs<T extends FunctionReference<'mutation'>> = Omit<FunctionArgs<T>, 'learningVoidId' | 'blueprintRevisionId'>

export interface PhaseFPlannerConvexClientLike {
  readonly onUpdate?: <TResult = unknown>(queryRef: FunctionReference<'query'>, args: Record<string, unknown>, onNext: (value: TResult) => void, onError?: (error: unknown) => void) => () => void
  readonly mutation?: <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => Promise<TResult>
}

export interface UseLearnM4PhaseFPlannerOptions {
  readonly learningVoidId: MaybeRefOrGetter<Id<'learningVoids'> | string | null | undefined>
  readonly blueprintRevisionId?: MaybeRefOrGetter<Id<'learnBlueprintRevisions'> | string | null | undefined>
  readonly allowed?: MaybeRefOrGetter<boolean>
  readonly checkingAccess?: MaybeRefOrGetter<boolean>
  readonly convexClient?: PhaseFPlannerConvexClientLike | null
}

const normalizeOptionalId = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null)
const toErrorMessage = (cause: unknown): string => (cause instanceof Error && cause.message.trim().length > 0 ? cause.message : 'Phase F Planner sync failed.')

const DEFINITIVE_PHASE_F_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'phase_f_next_move_planner_disabled',
  'phase_f_milestone_sequencing_disabled',
  'source_withdrawn_suppressed',
  'access_denied',
  'access_pending_or_denied',
  'unauthorized',
  'unauthenticated',
  'forbidden',
  'entitlement_denied',
  'pilot_access_revoked',
  'account_deleted',
  'account_deletion_active',
])

const DEFINITIVE_PHASE_F_REFUSAL_ERROR_RE = /(?:learnaccesserror|learn\s*v2\s*access\s*denied|resource\s+access\s+denied|access\s+denied|authentication\s+required|unauthenticated|unauthorized|forbidden|pilot\s+access\s+revoked|entitlement\s+(?:denied|revoked|required)|canonical\s+(?:source\s+)?authority\s+(?:denied|revoked)|cannot\s+pin\s+denied|teaching\s+epoch\s+authority\s+is\s+invalid|owner\s+user\s+record\s+is\s+required|account\s+deletion\s+is\s+(?:active|in\s+progress)|source[\s_-]*withdrawn|withdrawn[\s_-]*suppressed|phase_f_next_move_planner_disabled|phase_f_milestone_sequencing_disabled|capability\s+disabled|does\s+not\s+belong\s+to\s+owned|does\s+not\s+reference\s+an\s+owned)/i

export type PhaseFPlannerFailureKind = 'refusal' | 'transient'

export function classifyPhaseFPlannerError(cause: unknown): PhaseFPlannerFailureKind {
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
    if (code === 'disabled' || DEFINITIVE_PHASE_F_REFUSAL_REASONS.has(code)) return 'refusal'
    if (typeof rec.data === 'string') {
      const normalizedData = rec.data.toLowerCase()
      if (normalizedData === 'disabled' || DEFINITIVE_PHASE_F_REFUSAL_REASONS.has(normalizedData)) {
        return 'refusal'
      }
    }
    if (rec.data && typeof rec.data === 'object') {
      const dataRec = rec.data as { code?: unknown, reason?: unknown }
      for (const field of [dataRec.code, dataRec.reason]) {
        if (typeof field === 'string') {
          const lower = field.toLowerCase()
          if (lower === 'disabled' || DEFINITIVE_PHASE_F_REFUSAL_REASONS.has(lower)) return 'refusal'
        }
      }
    }
  }
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  return DEFINITIVE_PHASE_F_REFUSAL_ERROR_RE.test(message) ? 'refusal' : 'transient'
}

function isDefinitivePhaseFRefusalResult(
  result: { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string } | null | undefined,
): boolean {
  if (!result) return false
  if (result.enabled === false) return true
  if (result.ok === false && typeof result.reason === 'string' && DEFINITIVE_PHASE_F_REFUSAL_REASONS.has(result.reason)) {
    return true
  }
  return false
}

/** Headless server-confirmed live connector for Phase F Next-Move Planner (ADR-0015) & Milestone Sequencing (ADR-0016). */
export function useLearnM4PhaseFPlanner(options: UseLearnM4PhaseFPlannerOptions) {
  const defaultAccess = options.allowed === undefined || options.checkingAccess === undefined ? useLearnV2Access() : null
  const allowedSource: MaybeRefOrGetter<boolean> = options.allowed ?? (() => defaultAccess?.allowed.value ?? false)
  const checkingAccessSource: MaybeRefOrGetter<boolean> = options.checkingAccess ?? (() => defaultAccess?.checkingAccess.value ?? true)
  const client = options.convexClient !== undefined ? options.convexClient : (import.meta.server ? null : (inject(CONVEX_INJECTION_KEY, null) as PhaseFPlannerConvexClientLike | null))

  const liveState = shallowRef<PhaseFPlannerLiveStateDto | null>(null)
  const status = ref<'idle' | 'pending' | 'ready' | 'error'>('idle')
  const error = ref<string | null>(null)
  const busy = ref(false)
  const lastMutationReason = ref<string | null>(null)
  const lastMutationError = ref<string | null>(null)
  let unsubscribe: (() => void) | undefined
  let subscriptionEpoch = 0
  let mutationEpoch = 0
  let activeMutationCount = 0
  let mutationQueueTail: Promise<void> | null = null
  let disposed = false

  const nextMovePlannerEnabled = computed(() => isPhaseFNextMovePlannerEnabled())
  const milestoneSequencingEnabled = computed(() => isPhaseFMilestoneSequencingExperimentEnabled())
  const anyCapabilityEnabled = computed(() => nextMovePlannerEnabled.value || milestoneSequencingEnabled.value)
  const resolvedVoidId = computed(() => normalizeOptionalId(toValue(options.learningVoidId)))
  const resolvedBlueprintRevisionId = computed(() => options.blueprintRevisionId ? normalizeOptionalId(toValue(options.blueprintRevisionId)) : null)
  const isAllowed = computed(() => Boolean(toValue(allowedSource)))
  const isCheckingAccess = computed(() => Boolean(toValue(checkingAccessSource)))
  const canSubscribe = computed(() => anyCapabilityEnabled.value && isAllowed.value && !isCheckingAccess.value && resolvedVoidId.value !== null)
  const effectiveCheckingAccess = computed(() => isCheckingAccess.value || (canSubscribe.value && status.value === 'pending'))
  const canRunNextMoveActions = computed(() => nextMovePlannerEnabled.value && canSubscribe.value && !effectiveCheckingAccess.value && liveState.value?.enabled === true && liveState.value.capabilities.nextMovePlanner === true && !busy.value)
  const canRunSequencingActions = computed(() => milestoneSequencingEnabled.value && canSubscribe.value && !effectiveCheckingAccess.value && liveState.value?.enabled === true && liveState.value.capabilities.milestoneSequencingExperiment === true && !busy.value)

  function wipeHydratedStateForRefusal(reason: string, errorMessage: string | null = null): void {
    mutationEpoch += 1
    activeMutationCount = 0
    busy.value = false
    liveState.value = null
    lastMutationReason.value = reason
    lastMutationError.value = errorMessage
  }

  function teardownAndWipe(): void {
    subscriptionEpoch += 1
    mutationEpoch += 1
    activeMutationCount = 0
    if (unsubscribe) { try { unsubscribe() } catch { /* ignore teardown errors */ } unsubscribe = undefined }
    liveState.value = null; status.value = 'idle'; error.value = null; busy.value = false
    lastMutationReason.value = null; lastMutationError.value = null
  }

  function applyQueryPayload(payload: PhaseFPlannerLiveStateDto | null): void {
    if (!payload || payload.enabled !== true) {
      mutationEpoch += 1
      activeMutationCount = 0
      busy.value = false
      liveState.value = null
      return
    }
    liveState.value = payload
  }

  function recordQueryError(cause: unknown): void {
    mutationEpoch += 1
    activeMutationCount = 0
    busy.value = false
    liveState.value = null
    error.value = toErrorMessage(cause)
    status.value = 'error'
  }

  function syncSubscription(): void {
    if (disposed) return
    teardownAndWipe()
    const voidId = resolvedVoidId.value
    if (!canSubscribe.value || import.meta.server || !voidId || !client || typeof client.onUpdate !== 'function') return
    const capturedEpoch = subscriptionEpoch
    status.value = 'pending'
    const queryArgs: Record<string, unknown> = { learningVoidId: voidId, ...(resolvedBlueprintRevisionId.value ? { blueprintRevisionId: resolvedBlueprintRevisionId.value } : {}) }
    try {
      const stop = client.onUpdate<PhaseFPlannerLiveStateDto | null>(
        api.learnM4PhaseFPlanner.getPhaseFPlannerState, queryArgs,
        (payload) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) { applyQueryPayload(payload); error.value = null; status.value = 'ready' } },
        (cause) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) recordQueryError(cause) },
      )
      if (disposed || capturedEpoch !== subscriptionEpoch) stop()
      else unsubscribe = stop
    }
    catch (cause) { if (!disposed && capturedEpoch === subscriptionEpoch) recordQueryError(cause) }
  }

  watch([() => nextMovePlannerEnabled.value, () => milestoneSequencingEnabled.value, () => isAllowed.value, () => isCheckingAccess.value, () => resolvedVoidId.value, () => resolvedBlueprintRevisionId.value], () => syncSubscription(), { immediate: true, flush: 'sync' })
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; teardownAndWipe() })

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
    kind: 'nextMove' | 'sequencing', mutationRef: FunctionReference<'mutation'>, extraArgs: Record<string, unknown>,
  ): Promise<TResult | { readonly ok: false, readonly reason: string }> {
    const capEnabled = kind === 'nextMove' ? nextMovePlannerEnabled.value : milestoneSequencingEnabled.value
    const disabledReason = kind === 'nextMove' ? 'phase_f_next_move_planner_disabled' : 'phase_f_milestone_sequencing_disabled'
    if (!capEnabled) { lastMutationReason.value = disabledReason; return { ok: false, reason: disabledReason } }
    if (!canSubscribe.value || effectiveCheckingAccess.value) { lastMutationReason.value = 'access_pending_or_denied'; return { ok: false, reason: 'access_pending_or_denied' } }
    const initialState = liveState.value
    const initialServerCap = kind === 'nextMove' ? initialState?.capabilities.nextMovePlanner === true : initialState?.capabilities.milestoneSequencingExperiment === true
    if (!initialState || initialState.enabled !== true || !initialServerCap) {
      const reason = initialState?.enabled === true ? disabledReason : 'planner_state_unavailable'
      lastMutationReason.value = reason; return { ok: false, reason }
    }
    if (!client || typeof client.mutation !== 'function') { lastMutationReason.value = 'convex_client_unavailable'; return { ok: false, reason: 'convex_client_unavailable' } }

    const invokeMutation = client.mutation.bind(client)
    const capturedEpoch = mutationEpoch
    activeMutationCount += 1
    busy.value = true

    return await enqueueSerialized(async () => {
      try {
        if (disposed || capturedEpoch !== mutationEpoch) {
          return { ok: false, reason: 'stale_epoch_discarded' }
        }
        const liveCapEnabled = kind === 'nextMove' ? nextMovePlannerEnabled.value : milestoneSequencingEnabled.value
        if (!liveCapEnabled) {
          lastMutationReason.value = disabledReason
          return { ok: false, reason: disabledReason }
        }
        if (!canSubscribe.value || effectiveCheckingAccess.value) {
          lastMutationReason.value = 'access_pending_or_denied'
          return { ok: false, reason: 'access_pending_or_denied' }
        }
        const currentState = liveState.value
        const liveServerCap = kind === 'nextMove' ? currentState?.capabilities.nextMovePlanner === true : currentState?.capabilities.milestoneSequencingExperiment === true
        if (!currentState || currentState.enabled !== true || !liveServerCap) {
          const reason = currentState?.enabled === true ? disabledReason : 'planner_state_unavailable'
          lastMutationReason.value = reason
          return { ok: false, reason }
        }

        lastMutationError.value = null
        lastMutationReason.value = null

        const result = await invokeMutation<TResult>(mutationRef, {
          learningVoidId: currentState.learningVoidId,
          blueprintRevisionId: currentState.blueprintRevisionId,
          ...extraArgs,
        })
        if (disposed || capturedEpoch !== mutationEpoch) {
          return { ok: false, reason: 'stale_epoch_discarded' }
        }
        if (isDefinitivePhaseFRefusalResult(result)) {
          const reason = typeof result?.reason === 'string' ? result.reason : disabledReason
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
        const message = toErrorMessage(cause)
        if (classifyPhaseFPlannerError(cause) === 'refusal') {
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
            busy.value = false
          }
        }
      }
    })
  }

  return {
    nextMovePlannerEnabled, milestoneSequencingEnabled, anyCapabilityEnabled, canSubscribe,
    checkingAccess: effectiveCheckingAccess, canRunNextMoveActions, canRunSequencingActions,
    state: computed(() => liveState.value), status: readonly(status), error: readonly(error), busy: readonly(busy),
    lastMutationReason: readonly(lastMutationReason), lastMutationError: readonly(lastMutationError),
    decisions: computed(() => liveState.value?.decisions ?? []),
    milestoneAssignments: computed(() => liveState.value?.milestoneAssignments ?? []),
    deliveredExposures: computed(() => liveState.value?.deliveredExposures ?? []),
    bootstrapCandidates: computed(() => liveState.value?.bootstrapCandidates ?? []),
    withdrawnSourceDetected: computed(() => liveState.value?.withdrawnSourceDetected ?? false),
    freezeNextMoveDecision: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.freezeNextMoveDecision>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.freezeNextMoveDecision>>('nextMove', api.learnM4PhaseFPlanner.freezeNextMoveDecision, params),
    evaluateOrAdvanceNextMoveDecision: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision>>('nextMove', api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, params),
    assignMilestoneSequencing: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.assignMilestoneSequencing>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.assignMilestoneSequencing>>('sequencing', api.learnM4PhaseFPlanner.assignMilestoneSequencing, params),
    recordDeliveredExposure: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.recordDeliveredExposure>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.recordDeliveredExposure>>('sequencing', api.learnM4PhaseFPlanner.recordDeliveredExposure, params),
  }
}
