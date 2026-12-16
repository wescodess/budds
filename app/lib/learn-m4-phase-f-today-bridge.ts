import {
  computed,
  effectScope,
  inject,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type EffectScope,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { FunctionReference } from 'convex/server'
import type { Id } from '~~/convex/_generated/dataModel'
import type { useLearnM4PhaseFPlanner } from '~/composables/useLearnM4PhaseFPlanner'
import type { LearnPhaseFGradedActivityClient } from '~/composables/useLearnPhaseFGradedActivity'
import { LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED } from '~/lib/learn-phase-f-graded-activity-entry'
import {
  LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED,
  loadLearnM4PhaseFPlanner,
} from '~/lib/learn-m4-phase-f-planner-entry'

const LEARN_V2_PUBLIC_API_VERSION = 'learn-v2.public-api.v1' as const
const DELAYED_TEST_ONLY_PURPOSES: ReadonlySet<string> = new Set([
  'retained_transfer',
  'measurement_delayed',
  'measurement_cold',
])
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

export type PhaseFTodayDeliveredOption = {
  readonly optionId: string
  readonly text: string
}

export interface PhaseFTodayGradedActivityProp {
  readonly enabled: boolean
  readonly format: 'numeric' | 'single_choice'
  readonly assessmentOpportunityId: string
  readonly responseSlotId?: string | null
  readonly opportunityMode: 'standard' | 'test_only'
  readonly subjectTitle?: string
  readonly sessionTitle?: string
  readonly activityTitle?: string
  readonly stimulusTitle?: string
  readonly nextTeachingTitle?: string | null
  readonly nextTeachingDescription?: string | null
  readonly deliveredOptions?: ReadonlyArray<PhaseFTodayDeliveredOption> | null
  readonly client?: Record<string, unknown>
}

export interface PhaseFTodayResultLike {
  readonly status?: string
  readonly learningVoidId?: string
  readonly sessionId?: string
  readonly objective?: {
    readonly id?: string
    readonly title: string
    readonly capability?: string | null
    readonly estimatedMinutes?: number | null
  }
  readonly plan?: {
    readonly revisionId?: string
    readonly recordRevision: number
    readonly blueprintRevisionId?: string
    readonly blueprintRecordRevision: number
  }
  readonly assessment?: {
    readonly kind?: string
    readonly check?: unknown
    readonly state?: {
      readonly status?: string
      readonly assessmentOpportunityId?: string
      readonly phase?: string
      readonly submissionId?: string | null
    } | null
    readonly format?: string
    readonly responseSpec?: {
      readonly kind?: string
      readonly maxSelections?: number
      readonly unit?: string
    } | null
    readonly responseSlotId?: string | null
    readonly opportunityMode?: 'standard' | 'test_only'
    readonly deliveredOptions?: ReadonlyArray<PhaseFTodayDeliveredOption> | null
    readonly subjectTitle?: string
    readonly sessionTitle?: string
    readonly activityTitle?: string
    readonly stimulusTitle?: string
    readonly nextTeachingTitle?: string | null
    readonly nextTeachingDescription?: string | null
  } | null
  readonly phaseFGradedActivity?: {
    readonly enabled?: boolean
    readonly format?: string
    readonly assessmentOpportunityId?: string
    readonly responseSlotId?: string | null
    readonly opportunityMode?: 'standard' | 'test_only'
    readonly subjectTitle?: string
    readonly sessionTitle?: string
    readonly activityTitle?: string
    readonly stimulusTitle?: string
    readonly nextTeachingTitle?: string | null
    readonly nextTeachingDescription?: string | null
    readonly deliveredOptions?: ReadonlyArray<PhaseFTodayDeliveredOption> | null
  } | null
  readonly phaseFPlanner?: {
    readonly snapshotJson?: string | null
    readonly idempotencyKey?: string | null
    readonly replacesDecisionKey?: string | null
  } | null
  readonly assessmentPurpose?: string
  readonly admittedChecks?: ReadonlyArray<{
    readonly assessmentOpportunityId: string
    readonly state?: string
    readonly destination: {
      readonly kind: string
      readonly studySessionId?: string
    }
  }>
  readonly treatmentAssessmentOpportunityId?: string
}

export interface PhaseFTodayCandidateLike {
  readonly learningVoidId?: string
  readonly studySessionId: string
  readonly assessmentOpportunityId?: string
  readonly assessmentPurpose?: string
  readonly objectiveTitle: string
  readonly reason: string
}

export interface PhaseFTodayConvexClientLike {
  readonly query?: <TResult = unknown>(queryRef: FunctionReference<'query'>, args: Record<string, unknown>) => Promise<TResult>
  readonly mutation?: <TResult = unknown>(mutationRef: FunctionReference<'mutation'>, args: Record<string, unknown>) => Promise<TResult>
  readonly action?: <TResult = unknown>(actionRef: FunctionReference<'action'>, args: Record<string, unknown>) => Promise<TResult>
  readonly onUpdate?: <TResult = unknown>(
    queryRef: FunctionReference<'query'>,
    args: Record<string, unknown>,
    onNext: (value: TResult) => void,
    onError?: (error: unknown) => void,
  ) => () => void
}

type PhaseFPlannerController = ReturnType<typeof useLearnM4PhaseFPlanner>

interface ProbedAssessmentDescriptor {
  readonly assessmentOpportunityId: string
  readonly format: 'numeric' | 'single_choice'
  readonly deliveredOptions?: ReadonlyArray<PhaseFTodayDeliveredOption>
}

export interface CreateLearnM4PhaseFTodayBridgeOptions {
  readonly result: MaybeRefOrGetter<PhaseFTodayResultLike | null | undefined>
  readonly candidate: MaybeRefOrGetter<PhaseFTodayCandidateLike | null | undefined>
  readonly allowed: MaybeRefOrGetter<boolean>
  readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly hasBlockingCanvasCheck: MaybeRefOrGetter<boolean>
  readonly convexClient?: PhaseFTodayConvexClientLike | null
}

export interface LearnM4PhaseFTodayBridge {
  readonly gradedActivity: ComputedRef<PhaseFTodayGradedActivityProp | null>
  readonly planner: ComputedRef<PhaseFPlannerController | null>
  readonly plannerReady: Readonly<Ref<boolean>>
  readonly onContinueNext: () => void
  readonly dispose: () => void
}

export const loadLearnM4PhaseFTodayConvexApi = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED
  ? () => import('#convex/api')
  : null

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isValidDeliveredOptions(options: unknown): options is ReadonlyArray<PhaseFTodayDeliveredOption> {
  if (!Array.isArray(options) || options.length < 2 || options.length > 12) return false
  const seen = new Set<string>()
  for (const opt of options) {
    if (!opt || typeof opt !== 'object') return false
    const optionId = typeof (opt as { optionId?: unknown }).optionId === 'string' ? (opt as { optionId: string }).optionId : ''
    const text = typeof (opt as { text?: unknown }).text === 'string' ? (opt as { text: string }).text : ''
    const trimmedId = optionId.trim()
    const trimmedText = text.trim()
    if (!trimmedId || trimmedId !== optionId || trimmedId.length > 200 || !trimmedText || text.length > 1000 || seen.has(trimmedId)) {
      return false
    }
    seen.add(trimmedId)
  }
  return true
}

function normalizePhaseFFormat(
  rawFormat: unknown,
  responseSpec: { readonly kind?: string, readonly maxSelections?: number } | null | undefined,
): 'numeric' | 'single_choice' | null {
  if (rawFormat === 'numeric' || responseSpec?.kind === 'numeric') return 'numeric'
  if (rawFormat === 'single_choice') return 'single_choice'
  if (rawFormat === 'keyed' || responseSpec?.kind === 'keyed') {
    if (responseSpec?.maxSelections !== undefined && responseSpec.maxSelections !== 1) return null
    return 'single_choice'
  }
  return null
}

function resolveOpportunityMode(
  explicitMode: unknown,
  assessmentPurpose: unknown,
): 'standard' | 'test_only' {
  if (explicitMode === 'test_only' || explicitMode === 'standard') return explicitMode
  if (typeof assessmentPurpose === 'string' && DELAYED_TEST_ONLY_PURPOSES.has(assessmentPurpose)) {
    return 'test_only'
  }
  return 'standard'
}

function extractAuthoritativeOpportunityId(
  row: PhaseFTodayResultLike | null | undefined,
  candidate: PhaseFTodayCandidateLike | null | undefined,
): string | null {
  if (!row || row.status !== 'ready') return null
  const explicitId = normalizeOptionalString(row.phaseFGradedActivity?.assessmentOpportunityId)
  if (explicitId) return explicitId
  const candidateId = normalizeOptionalString(candidate?.assessmentOpportunityId)
  if (candidateId) return candidateId
  const matchingAdmission = row.admittedChecks?.find(
    admission => admission.destination.kind === 'today' && admission.destination.studySessionId === row.sessionId,
  )
  const admittedId = normalizeOptionalString(matchingAdmission?.assessmentOpportunityId)
  if (admittedId) return admittedId
  const treatmentId = normalizeOptionalString(row.treatmentAssessmentOpportunityId)
  if (treatmentId) return treatmentId
  if (row.assessment?.state?.status === 'available') {
    return normalizeOptionalString(row.assessment.state.assessmentOpportunityId)
  }
  return null
}

function toSafeStableKey(prefix: string, ...parts: readonly string[]): string {
  const sanitized = parts
    .map(part => part.replace(/[^A-Za-z0-9._:-]/gu, '_').slice(0, 40))
    .filter(Boolean)
    .join(':')
  const raw = `${prefix}:${sanitized || 'today'}`.slice(0, 128)
  return STABLE_ID_RE.test(raw) ? raw : `${prefix}:today`
}

function extractAcceptedSubmissionId(rawReceipt: unknown): string | null {
  if (!rawReceipt || typeof rawReceipt !== 'object') return null
  const rec = rawReceipt as { kind?: unknown, submissionId?: unknown, receipt?: { submissionId?: unknown } | null }
  if (rec.kind !== 'accepted') return null
  return normalizeOptionalString(rec.submissionId) ?? normalizeOptionalString(rec.receipt?.submissionId)
}

function isGrantedDeliveryResponse(rawGrant: unknown): boolean {
  if (!rawGrant || typeof rawGrant !== 'object') return false
  const status = (rawGrant as { status?: unknown }).status
  return status === 'granted' || status === 'already_delivered' || status === 'available' || status === 'delivered'
}

/**
 * Capability-gated Phase F Today host bridge.
 *
 * Strictly tree-shaken off when `LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED` and
 * `LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED` are literal `false`.
 */
export function createLearnM4PhaseFTodayBridge(
  options: CreateLearnM4PhaseFTodayBridgeOptions,
): LearnM4PhaseFTodayBridge {
  const convexClient: PhaseFTodayConvexClientLike | null = options.convexClient !== undefined
    ? options.convexClient
    : (import.meta.client ? (inject(CONVEX_INJECTION_KEY, null) as PhaseFTodayConvexClientLike | null) : null)

  const plannerRef = shallowRef<PhaseFPlannerController | null>(null)
  const plannerReady = ref(false)
  const probedAssessment = shallowRef<ProbedAssessmentDescriptor | null>(null)
  const admittedOpportunityId = ref<string | null>(null)
  const submittedWork = shallowRef<{ readonly opportunityId: string, readonly submissionId: string } | null>(null)
  let bridgeScope: EffectScope | null = null
  let disposed = false
  let probeGeneration = 0
  let plannerLoadGeneration = 0
  let cachedConvexApi: Awaited<ReturnType<NonNullable<typeof loadLearnM4PhaseFTodayConvexApi>>>['api'] | null = null

  const frozenKeys = new Set<string>()
  const admittedKeys = new Set<string>()
  const submittedKeys = new Set<string>()
  const recordedExposureKeys = new Set<string>()

  async function resolveConvexApi() {
    if (cachedConvexApi) return cachedConvexApi
    if (!loadLearnM4PhaseFTodayConvexApi) return null
    const mod = await loadLearnM4PhaseFTodayConvexApi()
    cachedConvexApi = mod.api
    return cachedConvexApi
  }

  const readyRow = computed<PhaseFTodayResultLike | null>(() => {
    const row = toValue(options.result)
    return row && row.status === 'ready' ? row : null
  })
  const currentCandidate = computed<PhaseFTodayCandidateLike | null>(() => toValue(options.candidate) ?? null)
  const isAllowed = computed(() => Boolean(toValue(options.allowed)))
  const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const hasBlockingCanvasCheck = computed(() => Boolean(toValue(options.hasBlockingCanvasCheck)))
  const currentVoidId = computed(() =>
    normalizeOptionalString(readyRow.value?.learningVoidId)
    ?? normalizeOptionalString(currentCandidate.value?.learningVoidId),
  )
  const currentBlueprintRevisionId = computed(() =>
    normalizeOptionalString(readyRow.value?.plan?.blueprintRevisionId),
  )
  const currentObjectiveId = computed(() =>
    normalizeOptionalString(readyRow.value?.objective?.id),
  )
  const currentSessionId = computed(() =>
    normalizeOptionalString(readyRow.value?.sessionId)
    ?? normalizeOptionalString(currentCandidate.value?.studySessionId),
  )
  const authoritativeOpportunityId = computed(() =>
    extractAuthoritativeOpportunityId(readyRow.value, currentCandidate.value),
  )

  function clearEphemeralHostState(): void {
    probeGeneration += 1
    probedAssessment.value = null
    admittedOpportunityId.value = null
    submittedWork.value = null
    frozenKeys.clear()
    admittedKeys.clear()
    submittedKeys.clear()
    recordedExposureKeys.clear()
  }

  // ---- 1. Lazy gated Phase F Planner construction (ZERO planner code when flag is false) ----
  if (LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED && loadLearnM4PhaseFPlanner && import.meta.client) {
    const capturedLoad = ++plannerLoadGeneration
    bridgeScope = effectScope(true)
    void loadLearnM4PhaseFPlanner()
      .then((mod) => {
        if (disposed || capturedLoad !== plannerLoadGeneration || !bridgeScope) return
        const ctrl = bridgeScope.run(() => mod.useLearnM4PhaseFPlanner({
          learningVoidId: currentVoidId,
          blueprintRevisionId: currentBlueprintRevisionId,
          allowed: isAllowed,
          checkingAccess: isCheckingAccess,
          convexClient,
        }))
        if (!ctrl || disposed || capturedLoad !== plannerLoadGeneration) return
        plannerRef.value = ctrl
        plannerReady.value = true
      })
      .catch(() => {
        if (!disposed && capturedLoad === plannerLoadGeneration) {
          plannerRef.value = null
          plannerReady.value = false
        }
      })
  }

  function findActiveDecision(planner: PhaseFPlannerController, objectiveId: string | null) {
    const available = planner.decisions.value.filter(
      decision => decision.availability === 'available' && !decision.supersededByDecisionKey,
    )
    if (objectiveId) {
      return available.find(decision => String(decision.objectiveId) === objectiveId) ?? null
    }
    return available[0] ?? null
  }

  function findActiveAssignment(planner: PhaseFPlannerController, objectiveId: string | null) {
    const available = planner.milestoneAssignments.value.filter(
      assignment => assignment.availability === 'available',
    )
    if (objectiveId) {
      return available.find(assignment => String(assignment.measurementObjectiveId) === objectiveId) ?? null
    }
    return available[0] ?? null
  }

  async function ensureDeliveredExposureRecorded(assessmentOpportunityId: string): Promise<void> {
    const planner = plannerRef.value
    const state = planner?.state.value
    if (disposed || !planner || !state || !planner.canRunSequencingActions.value) return
    const assignment = findActiveAssignment(planner, currentObjectiveId.value)
    if (!assignment) return
    const sessionId = currentSessionId.value ?? 'today'
    const exposureKey = toSafeStableKey('exp', sessionId, assessmentOpportunityId)
    if (
      recordedExposureKeys.has(exposureKey)
      || planner.deliveredExposures.value.some(entry => entry.exposureKey === exposureKey)
    ) {
      recordedExposureKeys.add(exposureKey)
      return
    }
    recordedExposureKeys.add(exposureKey)
    const activeDecision = findActiveDecision(planner, currentObjectiveId.value)
    const suppressed = planner.withdrawnSourceDetected.value === true
    const result = await planner.recordDeliveredExposure({
      assignmentKey: assignment.assignmentKey,
      ...(activeDecision ? { decisionKey: activeDecision.decisionKey } : {}),
      exposureKey,
      exposureStatus: suppressed ? 'withdrawn_suppressed' : 'delivered',
      deliveredMove: suppressed ? null : (activeDecision?.plannedMove ?? 'held_out_transfer_check'),
      recordedAtMs: state.evaluatedAtMs,
      outcomeWindowClosedAtMs: null,
    })
    if (!result || result.ok !== true) {
      recordedExposureKeys.delete(exposureKey)
    }
  }

  async function syncActivityAdmitted(assessmentOpportunityId: string): Promise<void> {
    const planner = plannerRef.value
    if (disposed || !planner || !planner.state.value) return
    if (!authoritativeOpportunityId.value || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    const activeDecision = findActiveDecision(planner, currentObjectiveId.value)
    if (
      activeDecision
      && activeDecision.workState === 'unstarted'
      && planner.canRunNextMoveActions.value
    ) {
      const admitKey = `${activeDecision.decisionKey}:${assessmentOpportunityId}`
      if (!admittedKeys.has(admitKey)) {
        admittedKeys.add(admitKey)
        const res = await planner.evaluateOrAdvanceNextMoveDecision({
          decisionKey: activeDecision.decisionKey,
          targetWorkState: 'admitted',
          originalActivityPinId: assessmentOpportunityId,
        })
        if (!res || res.ok !== true) {
          admittedKeys.delete(admitKey)
        }
      }
    }
    if (disposed || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    await ensureDeliveredExposureRecorded(assessmentOpportunityId)
  }

  async function notifyActivityAdmitted(assessmentOpportunityId: string): Promise<void> {
    if (disposed || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    if (admittedOpportunityId.value !== assessmentOpportunityId) {
      admittedOpportunityId.value = assessmentOpportunityId
    }
    await syncActivityAdmitted(assessmentOpportunityId)
  }

  async function syncResponseSubmitted(assessmentOpportunityId: string, submissionId: string): Promise<void> {
    const planner = plannerRef.value
    if (disposed || !planner || !planner.state.value) return
    if (!authoritativeOpportunityId.value || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    const activeDecision = findActiveDecision(planner, currentObjectiveId.value)
    if (activeDecision && planner.canRunNextMoveActions.value) {
      const submitKey = `${activeDecision.decisionKey}:${submissionId}`
      if (!submittedKeys.has(submitKey)) {
        submittedKeys.add(submitKey)
        if (activeDecision.workState === 'unstarted') {
          const admitRes = await planner.evaluateOrAdvanceNextMoveDecision({
            decisionKey: activeDecision.decisionKey,
            targetWorkState: 'admitted',
            originalActivityPinId: assessmentOpportunityId,
          })
          if (!admitRes || admitRes.ok !== true) {
            submittedKeys.delete(submitKey)
            return
          }
          if (disposed || authoritativeOpportunityId.value !== assessmentOpportunityId) return
        }
        const submitRes = await planner.evaluateOrAdvanceNextMoveDecision({
          decisionKey: activeDecision.decisionKey,
          targetWorkState: 'submitted',
          originalActivityPinId: assessmentOpportunityId,
          originalSubmissionPinId: submissionId,
        })
        if (!submitRes || submitRes.ok !== true) {
          submittedKeys.delete(submitKey)
        }
      }
    }
    if (disposed || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    await ensureDeliveredExposureRecorded(assessmentOpportunityId)
  }

  async function notifyResponseSubmitted(assessmentOpportunityId: string, submissionId: string): Promise<void> {
    if (disposed || authoritativeOpportunityId.value !== assessmentOpportunityId) return
    if (admittedOpportunityId.value !== assessmentOpportunityId) {
      admittedOpportunityId.value = assessmentOpportunityId
    }
    if (
      submittedWork.value?.opportunityId !== assessmentOpportunityId
      || submittedWork.value?.submissionId !== submissionId
    ) {
      submittedWork.value = { opportunityId: assessmentOpportunityId, submissionId }
    }
    await syncResponseSubmitted(assessmentOpportunityId, submissionId)
  }

  // Auto-freeze a planner decision when an explicit planner snapshot is supplied by Today and planner is ready,
  // and reconcile any already-admitted / submitted graded activity once the planner module & decision hydrate.
  if (LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED) {
    watch(
      [
        () => plannerRef.value?.canRunNextMoveActions.value ?? false,
        () => plannerRef.value?.canRunSequencingActions.value ?? false,
        () => plannerRef.value?.decisions.value,
        () => plannerRef.value?.milestoneAssignments.value,
        () => readyRow.value?.phaseFPlanner?.snapshotJson ?? null,
        () => currentObjectiveId.value,
        () => currentSessionId.value,
        () => authoritativeOpportunityId.value,
        () => admittedOpportunityId.value,
        () => submittedWork.value,
      ],
      ([canNextMove, canSeq, _decisions, _assignments, snapshotJson, objectiveId, sessionId, currentOppId, admittedOppId, submitted]) => {
        if (disposed) return
        const planner = plannerRef.value
        if (!planner || !planner.state.value) return

        const activeDecision = findActiveDecision(planner, objectiveId)
        if (canNextMove && snapshotJson && objectiveId && sessionId && !activeDecision) {
          const freezeDedupKey = `${sessionId}:${objectiveId}`
          if (!frozenKeys.has(freezeDedupKey)) {
            frozenKeys.add(freezeDedupKey)
            const idempotencyKey = normalizeOptionalString(readyRow.value?.phaseFPlanner?.idempotencyKey)
              ?? toSafeStableKey('today-freeze', sessionId, objectiveId)
            const replacesDecisionKey = normalizeOptionalString(readyRow.value?.phaseFPlanner?.replacesDecisionKey)
            void planner.freezeNextMoveDecision({
              objectiveId: objectiveId as Id<'learnObjectives'>,
              idempotencyKey,
              snapshotJson,
              ...(replacesDecisionKey ? { replacesDecisionKey } : {}),
            }).then((res) => {
              if (!res || res.ok !== true) {
                frozenKeys.delete(freezeDedupKey)
              }
            })
            return
          }
        }

        if (submitted && currentOppId && submitted.opportunityId === currentOppId) {
          void syncResponseSubmitted(submitted.opportunityId, submitted.submissionId)
        }
        else if (admittedOppId && currentOppId && admittedOppId === currentOppId && (canNextMove || canSeq)) {
          void syncActivityAdmitted(admittedOppId)
        }
      },
      { immediate: true },
    )
  }

  // ---- 2. Inline vs server-probed Phase F graded activity derivation ----
  const inlineDescriptor = computed<Omit<PhaseFTodayGradedActivityProp, 'client'> | null>(() => {
    if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) return null
    if (!isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return null
    const row = readyRow.value
    const cand = currentCandidate.value
    if (!row || !cand) return null

    const explicit = row.phaseFGradedActivity
    if (explicit && explicit.enabled === false) return null

    const oppId = extractAuthoritativeOpportunityId(row, cand)
    if (!oppId) return null

    const format = normalizePhaseFFormat(
      explicit?.format ?? row.assessment?.format,
      row.assessment?.responseSpec,
    )
    if (!format) return null

    const rawOptions = explicit?.deliveredOptions !== undefined
      ? explicit.deliveredOptions
      : row.assessment?.deliveredOptions
    if (format === 'single_choice' && rawOptions !== undefined) {
      if (!isValidDeliveredOptions(rawOptions)) return null
    }

    const opportunityMode = resolveOpportunityMode(
      explicit?.opportunityMode ?? row.assessment?.opportunityMode,
      row.assessmentPurpose ?? cand.assessmentPurpose,
    )
    const responseSlotId = normalizeOptionalString(explicit?.responseSlotId ?? row.assessment?.responseSlotId)
    const subjectTitle = normalizeOptionalString(explicit?.subjectTitle ?? row.assessment?.subjectTitle) ?? undefined
    const sessionTitle = normalizeOptionalString(explicit?.sessionTitle ?? row.assessment?.sessionTitle) ?? cand.objectiveTitle
    const activityTitle = normalizeOptionalString(explicit?.activityTitle ?? row.assessment?.activityTitle) ?? cand.objectiveTitle
    const stimulusTitle = normalizeOptionalString(explicit?.stimulusTitle ?? row.assessment?.stimulusTitle) ?? undefined
    const nextTeachingTitle = explicit?.nextTeachingTitle ?? row.assessment?.nextTeachingTitle ?? null
    const nextTeachingDescription = explicit?.nextTeachingDescription ?? row.assessment?.nextTeachingDescription ?? null

    return {
      enabled: true,
      format,
      assessmentOpportunityId: oppId,
      ...(responseSlotId ? { responseSlotId } : {}),
      opportunityMode,
      ...(subjectTitle ? { subjectTitle } : {}),
      sessionTitle,
      activityTitle,
      ...(stimulusTitle ? { stimulusTitle } : {}),
      nextTeachingTitle,
      nextTeachingDescription,
      ...(format === 'single_choice' && rawOptions !== undefined ? { deliveredOptions: rawOptions } : {}),
    }
  })

  // Wipe ephemeral state synchronously whenever access is revoked, canvas check locks, or session/void/opportunity changes.
  watch(
    [
      () => isAllowed.value,
      () => isCheckingAccess.value,
      () => hasBlockingCanvasCheck.value,
      () => currentSessionId.value,
      () => currentVoidId.value,
      () => authoritativeOpportunityId.value,
    ],
    (
      [allowedNow, checkingNow, canvasLocked, nextSessionId, nextVoidId, nextOppId],
      [_prevAllowed, _prevChecking, _prevCanvasLocked, prevSessionId, prevVoidId, prevOppId],
    ) => {
      if (
        !allowedNow
        || checkingNow
        || canvasLocked
        || nextSessionId !== prevSessionId
        || nextVoidId !== prevVoidId
        || nextOppId !== prevOppId
      ) {
        clearEphemeralHostState()
      }
    },
    { flush: 'sync' },
  )

  // When an authoritative assessmentOpportunityId exists without inline format metadata,
  // probe read-only `api.learnV2Assessments.getAssessment` to discover numeric/keyed Phase F items safely.
  if (LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) {
    watch(
      [
        () => isAllowed.value,
        () => isCheckingAccess.value,
        () => hasBlockingCanvasCheck.value,
        () => inlineDescriptor.value !== null,
        () => authoritativeOpportunityId.value,
      ],
      ([allowedNow, checkingNow, canvasLocked, hasInline, oppId]) => {
        const captured = ++probeGeneration
        probedAssessment.value = null
        if (
          disposed
          || !import.meta.client
          || !allowedNow
          || checkingNow
          || canvasLocked
          || hasInline
          || !oppId
          || !convexClient
          || typeof convexClient.query !== 'function'
        ) {
          return
        }

        const invokeQuery = convexClient.query.bind(convexClient)
        void (async () => {
          try {
            const api = await resolveConvexApi()
            if (disposed || captured !== probeGeneration || !api) return
            const raw = await invokeQuery<Record<string, unknown>>(api.learnV2Assessments.getAssessment, {
              version: LEARN_V2_PUBLIC_API_VERSION,
              assessmentOpportunityId: oppId as Id<'learnAssessmentOpportunities'>,
            })
            if (disposed || captured !== probeGeneration) return
            if (!raw || raw.status !== 'delivered') {
              probedAssessment.value = null
              return
            }
            const spec = raw.responseSpec as { kind?: string, maxSelections?: number } | null | undefined
            const format = normalizePhaseFFormat(undefined, spec)
            if (!format) {
              probedAssessment.value = null
              return
            }
            if (format === 'single_choice') {
              if (!isValidDeliveredOptions(raw.deliveredOptions)) {
                probedAssessment.value = null
                return
              }
              probedAssessment.value = {
                assessmentOpportunityId: oppId,
                format: 'single_choice',
                deliveredOptions: raw.deliveredOptions,
              }
              return
            }
            probedAssessment.value = {
              assessmentOpportunityId: oppId,
              format: 'numeric',
            }
          }
          catch {
            if (!disposed && captured === probeGeneration) {
              probedAssessment.value = null
            }
          }
        })()
      },
      { immediate: true },
    )
  }

  function createBridgeClient(): Partial<LearnPhaseFGradedActivityClient> {
    const unavailable = () => ({
      version: LEARN_V2_PUBLIC_API_VERSION,
      status: 'unavailable' as const,
      reasonCodes: ['client_unavailable'],
    })

    return {
      grantAssessmentDelivery: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.mutation !== 'function' || !api) return unavailable()
        const raw = await convexClient.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          expectedRevision: args.expectedRevision,
          idempotencyKey: args.idempotencyKey,
        })
        if (isGrantedDeliveryResponse(raw)) {
          await notifyActivityAdmitted(args.assessmentOpportunityId)
        }
        return raw
      },
      getAssessment: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.query !== 'function' || !api) return unavailable()
        const raw = await convexClient.query(api.learnV2Assessments.getAssessment, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
        if (raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'delivered') {
          void notifyActivityAdmitted(args.assessmentOpportunityId)
        }
        return raw
      },
      getAssessmentDelivery: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.mutation !== 'function' || !api) return unavailable()
        const raw = await convexClient.mutation(api.learnV2Assessments.getAssessmentDelivery, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          idempotencyKey: args.idempotencyKey,
        })
        const delivered = raw && typeof raw === 'object' ? (raw as { value?: { status?: unknown } | null }).value : null
        if (delivered && delivered.status === 'delivered') {
          void notifyActivityAdmitted(args.assessmentOpportunityId)
        }
        return raw
      },
      getAssessmentState: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.query !== 'function' || !api) return unavailable()
        return await convexClient.query(api.learnV2Assessments.getAssessmentState, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
      },
      acceptResponse: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.mutation !== 'function' || !api) {
          return { kind: 'rejected' as const, version: 'learn-v2.responses.v1' as const, reasonCode: 'unavailable' as const }
        }
        const rawReceipt = 'responseSlotId' in args.response.target
          ? await convexClient.mutation(api.learnV2Responses.acceptResponse, args as never)
          : await convexClient.mutation(api.learnV2Mastery.acceptMasterySubmission, {
              submission: args,
            } as never)
        const submissionId = extractAcceptedSubmissionId(rawReceipt)
        if (submissionId) {
          const targetOppId = 'assessmentOpportunityId' in args.response.target
            ? String(args.response.target.assessmentOpportunityId)
            : (authoritativeOpportunityId.value ?? '')
          if (targetOppId) {
            await notifyResponseSubmitted(targetOppId, submissionId)
          }
        }
        return rawReceipt
      },
      scoreSubmission: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.action !== 'function' || !api) return unavailable()
        return await convexClient.action(api.learnV2Mastery.scoreMasterySubmission, {
          version: args.version,
          submissionId: args.submissionId as Id<'learnResponses'>,
          idempotencyKey: args.idempotencyKey,
        })
      },
      getResponseState: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.query !== 'function' || !api) return unavailable()
        return await convexClient.query(api.learnV2Responses.getResponseState, args as never)
      },
      getPostSealTeaching: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.query !== 'function' || !api) {
          return { version: 'learn-v2.post-seal-teaching.v1' as const, status: 'unavailable' as const, reasonCode: 'unavailable' as const }
        }
        return await convexClient.query(api.learnV2Assessments.getPostSealTeaching, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
      },
      getPostSealCitationSource: async (args) => {
        const api = await resolveConvexApi()
        if (!convexClient || typeof convexClient.query !== 'function' || !api) {
          return { version: 'learn-v2.post-seal-teaching.v1' as const, status: 'unavailable' as const, reasonCode: 'unavailable' as const }
        }
        return await convexClient.query(api.learnV2PostSealTeaching.getPostSealCitationSource, {
          postSealReference: {
            version: args.postSealReference.version,
            assessmentOpportunityId: args.postSealReference.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          },
          sourceRef: args.sourceRef,
        })
      },
    }
  }

  const bridgeClient = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED ? createBridgeClient() : null

  const gradedActivity = computed<PhaseFTodayGradedActivityProp | null>(() => {
    if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED || !bridgeClient) return null
    if (!isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return null
    const row = readyRow.value
    const cand = currentCandidate.value
    if (!row || !cand) return null

    if (inlineDescriptor.value) {
      return {
        ...inlineDescriptor.value,
        client: bridgeClient as unknown as Record<string, unknown>,
      }
    }

    const probed = probedAssessment.value
    const oppId = authoritativeOpportunityId.value
    if (!probed || !oppId || probed.assessmentOpportunityId !== oppId) return null

    return {
      enabled: true,
      format: probed.format,
      assessmentOpportunityId: oppId,
      opportunityMode: resolveOpportunityMode(
        row.assessment?.opportunityMode,
        row.assessmentPurpose ?? cand.assessmentPurpose,
      ),
      sessionTitle: cand.objectiveTitle,
      activityTitle: cand.objectiveTitle,
      ...(probed.format === 'single_choice' && probed.deliveredOptions !== undefined
        ? { deliveredOptions: probed.deliveredOptions }
        : {}),
      client: bridgeClient as unknown as Record<string, unknown>,
    }
  })

  function onContinueNext(): void {
    const oppId = authoritativeOpportunityId.value
    if (oppId) {
      void ensureDeliveredExposureRecorded(oppId)
    }
    submittedWork.value = null
    admittedOpportunityId.value = null
  }

  function dispose(): void {
    disposed = true
    plannerLoadGeneration += 1
    clearEphemeralHostState()
    if (bridgeScope) {
      bridgeScope.stop()
      bridgeScope = null
    }
    plannerRef.value = null
    plannerReady.value = false
  }

  onScopeDispose(dispose)

  return {
    gradedActivity,
    planner: computed(() => plannerRef.value),
    plannerReady: readonly(plannerReady),
    onContinueNext,
    dispose,
  }
}
