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

  function teardownAndWipe(): void {
    subscriptionEpoch += 1; mutationEpoch += 1
    if (unsubscribe) { try { unsubscribe() } catch { /* ignore teardown errors */ } unsubscribe = undefined }
    liveState.value = null; status.value = 'idle'; error.value = null; busy.value = false
    lastMutationReason.value = null; lastMutationError.value = null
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
        (payload) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) { liveState.value = payload && payload.enabled === true ? payload : null; error.value = null; status.value = 'ready' } },
        (cause) => { if (!disposed && capturedEpoch === subscriptionEpoch && canSubscribe.value) { liveState.value = null; error.value = toErrorMessage(cause); status.value = 'error' } },
      )
      if (disposed || capturedEpoch !== subscriptionEpoch) stop()
      else unsubscribe = stop
    }
    catch (cause) { if (!disposed && capturedEpoch === subscriptionEpoch) { liveState.value = null; error.value = toErrorMessage(cause); status.value = 'error' } }
  }

  watch([() => nextMovePlannerEnabled.value, () => milestoneSequencingEnabled.value, () => isAllowed.value, () => isCheckingAccess.value, () => resolvedVoidId.value, () => resolvedBlueprintRevisionId.value], () => syncSubscription(), { immediate: true, flush: 'sync' })
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; teardownAndWipe() })

  async function runGuardedMutation<TResult extends { readonly ok?: boolean, readonly enabled?: boolean, readonly reason?: string }>(
    kind: 'nextMove' | 'sequencing', mutationRef: FunctionReference<'mutation'>, extraArgs: Record<string, unknown>,
  ): Promise<TResult | { readonly ok: false, readonly reason: string }> {
    const capEnabled = kind === 'nextMove' ? nextMovePlannerEnabled.value : milestoneSequencingEnabled.value
    const disabledReason = kind === 'nextMove' ? 'phase_f_next_move_planner_disabled' : 'phase_f_milestone_sequencing_disabled'
    if (!capEnabled) { lastMutationReason.value = disabledReason; return { ok: false, reason: disabledReason } }
    if (!canSubscribe.value || effectiveCheckingAccess.value) { lastMutationReason.value = 'access_pending_or_denied'; return { ok: false, reason: 'access_pending_or_denied' } }
    const state = liveState.value
    const serverCapEnabled = kind === 'nextMove' ? state?.capabilities.nextMovePlanner === true : state?.capabilities.milestoneSequencingExperiment === true
    if (!state || state.enabled !== true || !serverCapEnabled) {
      const reason = state?.enabled === true ? disabledReason : 'planner_state_unavailable'
      lastMutationReason.value = reason; return { ok: false, reason }
    }
    if (!client || typeof client.mutation !== 'function') { lastMutationReason.value = 'convex_client_unavailable'; return { ok: false, reason: 'convex_client_unavailable' } }

    const capturedEpoch = mutationEpoch
    busy.value = true
    lastMutationError.value = null
    lastMutationReason.value = null
    try {
      const result = await client.mutation<TResult>(mutationRef, { learningVoidId: state.learningVoidId, blueprintRevisionId: state.blueprintRevisionId, ...extraArgs })
      if (disposed || capturedEpoch !== mutationEpoch) return { ok: false, reason: 'stale_epoch_discarded' }
      if (result && result.enabled === false) liveState.value = null
      if (result && result.ok === false && typeof result.reason === 'string') lastMutationReason.value = result.reason
      return result
    }
    catch (cause) {
      if (!disposed && capturedEpoch === mutationEpoch) { lastMutationError.value = toErrorMessage(cause); lastMutationReason.value = 'mutation_failed' }
      return { ok: false, reason: 'mutation_failed' }
    }
    finally { if (!disposed && capturedEpoch === mutationEpoch) busy.value = false }
  }

  return {
    nextMovePlannerEnabled, milestoneSequencingEnabled, anyCapabilityEnabled, canSubscribe,
    checkingAccess: effectiveCheckingAccess, canRunNextMoveActions, canRunSequencingActions,
    state: computed(() => liveState.value), status: readonly(status), error: readonly(error), busy: readonly(busy),
    lastMutationReason: readonly(lastMutationReason), lastMutationError: readonly(lastMutationError),
    decisions: computed(() => liveState.value?.decisions ?? []),
    milestoneAssignments: computed(() => liveState.value?.milestoneAssignments ?? []),
    deliveredExposures: computed(() => liveState.value?.deliveredExposures ?? []),
    withdrawnSourceDetected: computed(() => liveState.value?.withdrawnSourceDetected ?? false),
    freezeNextMoveDecision: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.freezeNextMoveDecision>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.freezeNextMoveDecision>>('nextMove', api.learnM4PhaseFPlanner.freezeNextMoveDecision, params),
    evaluateOrAdvanceNextMoveDecision: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision>>('nextMove', api.learnM4PhaseFPlanner.evaluateOrAdvanceNextMoveDecision, params),
    assignMilestoneSequencing: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.assignMilestoneSequencing>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.assignMilestoneSequencing>>('sequencing', api.learnM4PhaseFPlanner.assignMilestoneSequencing, params),
    recordDeliveredExposure: (params: ScopedArgs<typeof api.learnM4PhaseFPlanner.recordDeliveredExposure>) => runGuardedMutation<FunctionReturnType<typeof api.learnM4PhaseFPlanner.recordDeliveredExposure>>('sequencing', api.learnM4PhaseFPlanner.recordDeliveredExposure, params),
  }
}
