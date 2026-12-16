import { effectScope, nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FunctionReference } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import {
  LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
  LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
} from '~~/shared/learn-m4-phase-f-planner'
import {
  classifyPhaseFPlannerError,
  useLearnM4PhaseFPlanner,
  type PhaseFPlannerConvexClientLike,
  type PhaseFPlannerLiveStateDto,
} from '~/composables/useLearnM4PhaseFPlanner'

const phaseFLiveFlags = vi.hoisted(() => ({
  nextMovePlanner: false,
  milestoneSequencingExperiment: false,
}))

vi.mock('#shared/learn-m4-phase-f-planner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/shared/learn-m4-phase-f-planner')>()
  return {
    ...actual,
    get HAS_M4_PHASE_F_CAPABILITIES() { return phaseFLiveFlags.nextMovePlanner || phaseFLiveFlags.milestoneSequencingExperiment },
    get LEARN_M4_PHASE_F_CAPABILITIES() {
      return Object.freeze({
        nextMovePlanner: phaseFLiveFlags.nextMovePlanner,
        milestoneSequencingExperiment: phaseFLiveFlags.milestoneSequencingExperiment,
      })
    },
    isPhaseFNextMovePlannerEnabled: () => phaseFLiveFlags.nextMovePlanner,
    isPhaseFMilestoneSequencingExperimentEnabled: () => phaseFLiveFlags.milestoneSequencingExperiment,
  }
})

const BASE_NOW_MS = 1_765_800_000_000
const VOID_A_ID = 'void_a' as Id<'learningVoids'>
const VOID_B_ID = 'void_b' as Id<'learningVoids'>
const REV_A_ID = 'rev_a' as Id<'learnBlueprintRevisions'>
const OBJ_A_ID = 'obj_a' as Id<'learnObjectives'>
const MS_A_ID = 'ms_a' as Id<'learnMilestones'>

function buildLiveServerState(overrides: Partial<PhaseFPlannerLiveStateDto> = {}): PhaseFPlannerLiveStateDto {
  return {
    enabled: true,
    capabilities: { nextMovePlanner: true, milestoneSequencingExperiment: true },
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
    analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
    learningVoidId: VOID_A_ID,
    blueprintRevisionId: REV_A_ID,
    withdrawnSourceDetected: false,
    awardsMastery: false,
    evaluatedAtMs: BASE_NOW_MS,
    decisions: [],
    milestoneAssignments: [],
    deliveredExposures: [],
    ...overrides,
  }
}

beforeEach(() => {
  phaseFLiveFlags.nextMovePlanner = false
  phaseFLiveFlags.milestoneSequencingExperiment = false
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('app/composables/useLearnM4PhaseFPlanner (headless live wiring)', () => {
  it('makes zero Convex calls when capabilities are default-off and returns disabled reasons', async () => {
    const onUpdate = vi.fn(() => vi.fn())
    const mutation = vi.fn()
    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: VOID_A_ID, allowed: true, checkingAccess: false,
      convexClient: { onUpdate, mutation },
    }))!

    expect(ctrl.anyCapabilityEnabled.value).toBe(false)
    expect(ctrl.canSubscribe.value).toBe(false)
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.canRunSequencingActions.value).toBe(false)
    expect(onUpdate).not.toHaveBeenCalled()

    expect(await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-1', snapshotJson: '{}',
    })).toEqual({ ok: false, reason: 'phase_f_next_move_planner_disabled' })
    expect(await ctrl.assignMilestoneSequencing({
      milestoneId: MS_A_ID, measurementObjectiveId: OBJ_A_ID, preregistrationId: 'prereg-1',
    })).toEqual({ ok: false, reason: 'phase_f_milestone_sequencing_disabled' })
    expect(mutation).not.toHaveBeenCalled()
    scope.stop()
  })

  it('blocks subscriptions and mutations while checkingAccess is pending or allowed is false', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    phaseFLiveFlags.milestoneSequencingExperiment = true
    const allowed = ref(true)
    const checkingAccess = ref(true)
    const onUpdate = vi.fn(() => vi.fn())
    const mutation = vi.fn()
    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: VOID_A_ID, allowed, checkingAccess, convexClient: { onUpdate, mutation },
    }))!

    expect(ctrl.canSubscribe.value).toBe(false)
    expect(ctrl.checkingAccess.value).toBe(true)
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.canRunSequencingActions.value).toBe(false)
    expect(onUpdate).not.toHaveBeenCalled()
    expect(await ctrl.evaluateOrAdvanceNextMoveDecision({ decisionKey: 'pfd_1' })).toEqual({ ok: false, reason: 'access_pending_or_denied' })
    expect(mutation).not.toHaveBeenCalled()

    allowed.value = false
    checkingAccess.value = false
    await nextTick()
    expect(onUpdate).not.toHaveBeenCalled()
    expect(await ctrl.recordDeliveredExposure({
      assignmentKey: 'mseq_1', exposureKey: 'exp_1', exposureStatus: 'not_delivered', deliveredMove: null, recordedAtMs: BASE_NOW_MS, outcomeWindowClosedAtMs: null,
    })).toEqual({ ok: false, reason: 'access_pending_or_denied' })
    scope.stop()
  })

  it('hydrates server-confirmed state, executes all 4 mutations cleanly, and wipes immediately on denial/disable/void-switch', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    phaseFLiveFlags.milestoneSequencingExperiment = true

    const listeners: Array<{ onNext: (v: unknown) => void, onError?: (e: unknown) => void, stop: ReturnType<typeof vi.fn>, args: Record<string, unknown> }> = []
    const client: PhaseFPlannerConvexClientLike = {
      onUpdate: vi.fn((_ref: FunctionReference<'query'>, args: Record<string, unknown>, onNext, onError) => {
        const stop = vi.fn()
        listeners.push({ onNext, onError, stop, args })
        return stop
      }),
      mutation: vi.fn(async (_ref, args) => ({ ok: true, enabled: true, echoed: args })),
    }

    const voidId = ref<Id<'learningVoids'>>(VOID_A_ID)
    const allowed = ref(true)
    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: voidId, blueprintRevisionId: REV_A_ID, allowed, checkingAccess: false, convexClient: client,
    }))!

    expect(ctrl.status.value).toBe('pending')
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(listeners).toHaveLength(1)
    expect(listeners[0]!.args).toEqual({ learningVoidId: VOID_A_ID, blueprintRevisionId: REV_A_ID })

    // Deliver server state
    const serverSnapshot = buildLiveServerState({ withdrawnSourceDetected: true })
    listeners[0]!.onNext(serverSnapshot)
    expect(ctrl.status.value).toBe('ready')
    expect(ctrl.state.value).toEqual(serverSnapshot)
    expect(ctrl.withdrawnSourceDetected.value).toBe(true)
    expect(ctrl.canRunNextMoveActions.value).toBe(true)
    expect(ctrl.canRunSequencingActions.value).toBe(true)

    // Execute all 4 mutations and verify server-scoped arguments
    await ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'idem-a', snapshotJson: '{}' })
    await ctrl.evaluateOrAdvanceNextMoveDecision({ decisionKey: 'pfd_a', targetWorkState: 'admitted', originalActivityPinId: 'act-1' })
    await ctrl.assignMilestoneSequencing({ milestoneId: MS_A_ID, measurementObjectiveId: OBJ_A_ID, preregistrationId: 'prereg-1' })
    await ctrl.recordDeliveredExposure({ assignmentKey: 'mseq_1', exposureKey: 'exp-1', exposureStatus: 'delivered', deliveredMove: 'worked_example', recordedAtMs: BASE_NOW_MS, outcomeWindowClosedAtMs: null })
    expect(client.mutation).toHaveBeenCalledTimes(4)
    expect(ctrl.busy.value).toBe(false)

    // Server returning { enabled: false } or null wipes state immediately
    listeners[0]!.onNext({ enabled: false } as unknown)
    expect(ctrl.state.value).toBeNull()
    listeners[0]!.onNext(serverSnapshot)
    expect(ctrl.state.value).toEqual(serverSnapshot)

    // Void switch tears down old listener, wipes state, and ignores stale listener updates
    voidId.value = VOID_B_ID
    expect(listeners[0]!.stop).toHaveBeenCalledTimes(1)
    expect(ctrl.state.value).toBeNull()
    expect(listeners).toHaveLength(2)
    listeners[0]!.onNext(buildLiveServerState({ learningVoidId: VOID_A_ID }))
    expect(ctrl.state.value).toBeNull()

    // Access revocation wipes hydrated state immediately
    listeners[1]!.onNext(buildLiveServerState({ learningVoidId: VOID_B_ID }))
    expect(ctrl.state.value?.learningVoidId).toBe(VOID_B_ID)
    allowed.value = false
    expect(ctrl.state.value).toBeNull()
    expect(ctrl.status.value).toBe('idle')
    expect(listeners[1]!.stop).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('discards stale in-flight mutation completions and surfaces mutation errors truthfully', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    let resolvePending!: (val: unknown) => void
    const mutation = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePending = resolve }))
      .mockRejectedValueOnce(new Error('Canonical authority denied'))
    const listeners: Array<{ onNext: (v: unknown) => void }> = []
    const client: PhaseFPlannerConvexClientLike = {
      onUpdate: vi.fn((_ref, _args, onNext) => { listeners.push({ onNext }); return vi.fn() }),
      mutation,
    }

    const voidId = ref<Id<'learningVoids'>>(VOID_A_ID)
    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: voidId, allowed: true, checkingAccess: false, convexClient: client,
    }))!
    listeners[0]!.onNext(buildLiveServerState())

    const pendingPromise = ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'idem-stale', snapshotJson: '{}' })
    expect(ctrl.busy.value).toBe(true)

    // Switch void before mutation settles -> wipes busy and discards stale result
    voidId.value = VOID_B_ID
    expect(ctrl.busy.value).toBe(false)
    resolvePending({ ok: false, reason: 'stale_should_not_stick' })
    expect(await pendingPromise).toEqual({ ok: false, reason: 'stale_epoch_discarded' })
    expect(ctrl.lastMutationReason.value).toBeNull()

    // Error handling on active epoch
    listeners[1]!.onNext(buildLiveServerState({ learningVoidId: VOID_B_ID }))
    const failed = await ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'idem-err', snapshotJson: '{}' })
    expect(failed).toEqual({ ok: false, reason: 'mutation_failed' })
    expect(ctrl.lastMutationError.value).toBe('Canonical authority denied')
    expect(ctrl.lastMutationReason.value).toBe('mutation_failed')
    expect(ctrl.busy.value).toBe(false)
    scope.stop()
  })

  it('requires server-confirmed capabilities before enabling/dispatching mutations and immediately wipes liveState on { enabled: false } mutation responses (Stage 0 #4)', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    phaseFLiveFlags.milestoneSequencingExperiment = true
    const listeners: Array<{ onNext: (v: unknown) => void, onError?: (e: unknown) => void }> = []
    const mutation = vi.fn()
      .mockResolvedValueOnce({ ok: true, enabled: true })
      .mockResolvedValueOnce({ ok: false, enabled: false, reason: 'phase_f_next_move_planner_disabled' })
    const client: PhaseFPlannerConvexClientLike = {
      onUpdate: vi.fn((_ref, _args, onNext, onError) => { listeners.push({ onNext, onError }); return vi.fn() }),
      mutation,
    }

    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: VOID_A_ID, allowed: true, checkingAccess: false, convexClient: client,
    }))!

    // 1. Server sends null payload -> status is ready, but liveState is null so BOTH actions stay gated!
    listeners[0]!.onNext(null)
    expect(ctrl.status.value).toBe('ready')
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.canRunSequencingActions.value).toBe(false)
    expect(await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-unconfirmed', snapshotJson: '{}',
    })).toEqual({ ok: false, reason: 'planner_state_unavailable' })
    expect(mutation).not.toHaveBeenCalled()

    // 2. Server confirms sequencing ONLY (nextMovePlanner: false) -> nextMove stays disabled & blocked, sequencing allowed!
    listeners[0]!.onNext(buildLiveServerState({
      capabilities: { nextMovePlanner: false, milestoneSequencingExperiment: true },
    }))
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.canRunSequencingActions.value).toBe(true)
    expect(await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-srv-off', snapshotJson: '{}',
    })).toEqual({ ok: false, reason: 'phase_f_next_move_planner_disabled' })
    expect(mutation).not.toHaveBeenCalled()
    expect(await ctrl.assignMilestoneSequencing({
      milestoneId: MS_A_ID, measurementObjectiveId: OBJ_A_ID, preregistrationId: 'prereg-1',
    })).toEqual({ ok: true, enabled: true })
    expect(mutation).toHaveBeenCalledTimes(1)

    // 3. Server enables both, then mid-session mutation returns { enabled: false } -> IMMEDIATELY wipes liveState!
    listeners[0]!.onNext(buildLiveServerState())
    expect(ctrl.state.value).not.toBeNull()
    expect(ctrl.canRunNextMoveActions.value).toBe(true)
    const disabledResp = await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-mid-off', snapshotJson: '{}',
    })
    expect(disabledResp).toEqual({ ok: false, enabled: false, reason: 'phase_f_next_move_planner_disabled' })
    expect(ctrl.state.value).toBeNull()
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.canRunSequencingActions.value).toBe(false)
    expect(ctrl.lastMutationReason.value).toBe('phase_f_next_move_planner_disabled')

    // Subsequent mutation is blocked before touching Convex client!
    expect(await ctrl.evaluateOrAdvanceNextMoveDecision({ decisionKey: 'pfd_after_wipe' })).toEqual({
      ok: false, reason: 'planner_state_unavailable',
    })
    expect(mutation).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('Finding #7: wipes hydrated Planner state immediately on thrown access refusal or withdrawn suppression while preserving retry on ordinary transient errors', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    phaseFLiveFlags.milestoneSequencingExperiment = true

    const listeners: Array<{ onNext: (v: unknown) => void, onError?: (e: unknown) => void }> = []
    const mutation = vi.fn()
      // 1. Ordinary transient error -> MUST preserve hydrated state for retry!
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      // 2. Thrown definitive access refusal -> MUST wipe hydrated state immediately!
      .mockRejectedValueOnce(Object.assign(new Error('Phase F Planner resource access denied'), { name: 'LearnAccessError' }))
      // 3. Withdrawn suppression result -> MUST wipe hydrated state immediately!
      .mockResolvedValueOnce({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })

    const client: PhaseFPlannerConvexClientLike = {
      onUpdate: vi.fn((_ref, _args, onNext, onError) => {
        listeners.push({ onNext, onError })
        return vi.fn()
      }),
      mutation,
    }

    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed: true,
      checkingAccess: false,
      convexClient: client,
    }))!

    const hydratedSnapshot = buildLiveServerState({
      decisions: [{
        decisionId: 'dec_1' as never,
        decisionKey: 'pfd_hydrated_1',
        objectiveId: OBJ_A_ID,
        policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
        snapshotDigest: 'a'.repeat(64),
        workState: 'unstarted',
        plannedMove: 'worked_example',
        reasonCode: 'default_next_move',
        availability: 'available',
        decision: null,
        pointOfUse: null,
        replay: null,
        originalActivityPinId: null,
        originalSubmissionPinId: null,
        awardsMastery: false,
        revision: 1,
        createdAt: BASE_NOW_MS,
        updatedAt: BASE_NOW_MS,
      }],
    })

    // 1. Ordinary transient error keeps hydrated state intact for retry
    listeners[0]!.onNext(hydratedSnapshot)
    expect(ctrl.decisions.value).toHaveLength(1)
    const transientRes = await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-transient', snapshotJson: '{}',
    })
    expect(transientRes).toEqual({ ok: false, reason: 'mutation_failed' })
    expect(ctrl.lastMutationError.value).toBe('503 Service Unavailable')
    expect(ctrl.state.value).not.toBeNull()
    expect(ctrl.decisions.value).toHaveLength(1)

    // 2. Thrown access refusal immediately wipes ALL hydrated state!
    const refusalRes = await ctrl.freezeNextMoveDecision({
      objectiveId: OBJ_A_ID, idempotencyKey: 'idem-refusal', snapshotJson: '{}',
    })
    expect(refusalRes).toEqual({ ok: false, reason: 'mutation_failed' })
    expect(ctrl.state.value).toBeNull()
    expect(ctrl.decisions.value).toEqual([])
    expect(ctrl.canRunNextMoveActions.value).toBe(false)
    expect(ctrl.lastMutationError.value).toBe('Phase F Planner resource access denied')

    // 3. Re-hydrate, then mutation returning source_withdrawn_suppressed immediately wipes hydrated state!
    listeners[0]!.onNext(hydratedSnapshot)
    expect(ctrl.decisions.value).toHaveLength(1)
    const withdrawnRes = await ctrl.evaluateOrAdvanceNextMoveDecision({
      decisionKey: 'pfd_hydrated_1', targetWorkState: 'admitted', originalActivityPinId: 'opp_1',
    })
    expect(withdrawnRes).toEqual({ ok: false, enabled: true, reason: 'source_withdrawn_suppressed' })
    expect(ctrl.state.value).toBeNull()
    expect(ctrl.decisions.value).toEqual([])
    expect(ctrl.lastMutationReason.value).toBe('source_withdrawn_suppressed')
    expect(classifyPhaseFPlannerError(new Error('Account deletion is active'))).toBe('refusal')
    expect(classifyPhaseFPlannerError(new Error('Account deletion is in progress'))).toBe('refusal')

    scope.stop()
  })

  it('Finding #7: serializes concurrent Planner mutations strictly FIFO and discards queued calls after thrown refusal wipe', async () => {
    phaseFLiveFlags.nextMovePlanner = true
    const events: string[] = []
    const resolvers: Array<{ resolve: (v: unknown) => void, reject: (e: unknown) => void }> = []
    const listeners: Array<{ onNext: (v: unknown) => void }> = []

    const client: PhaseFPlannerConvexClientLike = {
      onUpdate: vi.fn((_ref, _args, onNext) => {
        listeners.push({ onNext })
        return vi.fn()
      }),
      mutation: vi.fn((_ref, args: Record<string, unknown>) => {
        const label = String(args.idempotencyKey ?? args.decisionKey ?? 'mut')
        events.push(`start:${label}`)
        return new Promise((resolve, reject) => {
          resolvers.push({
            resolve: (v) => { events.push(`end:${label}`); resolve(v) },
            reject: (e) => { events.push(`err:${label}`); reject(e) },
          })
        })
      }),
    }

    const scope = effectScope()
    const ctrl = scope.run(() => useLearnM4PhaseFPlanner({
      learningVoidId: VOID_A_ID,
      blueprintRevisionId: REV_A_ID,
      allowed: true,
      checkingAccess: false,
      convexClient: client,
    }))!
    listeners[0]!.onNext(buildLiveServerState())

    const p1 = ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'm1', snapshotJson: '{}' })
    const p2 = ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'm2', snapshotJson: '{}' })
    const p3 = ctrl.freezeNextMoveDecision({ objectiveId: OBJ_A_ID, idempotencyKey: 'm3', snapshotJson: '{}' })

    expect(ctrl.busy.value).toBe(true)
    expect(events).toEqual(['start:m1'])

    // m1 succeeds -> m2 starts strictly after m1 finishes
    resolvers[0]!.resolve({ ok: true, enabled: true })
    expect(await p1).toEqual({ ok: true, enabled: true })
    await Promise.resolve()
    expect(events).toEqual(['start:m1', 'end:m1', 'start:m2'])
    expect(ctrl.busy.value).toBe(true)

    // m2 throws access refusal -> wipes state AND immediately discards queued m3 before hitting Convex!
    resolvers[1]!.reject(new Error('Learn V2 access denied'))
    expect(await p2).toEqual({ ok: false, reason: 'mutation_failed' })
    expect(await p3).toEqual({ ok: false, reason: 'stale_epoch_discarded' })
    expect(events).toEqual(['start:m1', 'end:m1', 'start:m2', 'err:m2'])
    expect(ctrl.state.value).toBeNull()
    expect(ctrl.busy.value).toBe(false)

    scope.stop()
  })
})
