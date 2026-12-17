import {
  computed,
  effectScope,
  getCurrentScope,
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
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import type { useLearnM4PhaseFPlanner } from '~/composables/useLearnM4PhaseFPlanner'
import type { LearnPhaseFGradedActivityClient } from '~/composables/useLearnPhaseFGradedActivity'
import { LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED } from '~/lib/learn-phase-f-graded-activity-entry'
import {
  LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED,
  loadLearnM4PhaseFPlanner,
} from '~/lib/learn-m4-phase-f-planner-entry'

const LEARN_V2_PUBLIC_API_VERSION = 'learn-v2.public-api.v1' as const
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

function isDelayedTestOnlyPurpose(value: unknown): boolean {
  return value === 'retained_transfer'
    || value === 'measurement_delayed'
    || value === 'measurement_cold'
}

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
  readonly sessionRevision?: number
  readonly sessionStatus?: string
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
      readonly revision?: number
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
    readonly ledgerRevision?: number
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

interface MatchedPhaseFTodayScope {
  readonly row: PhaseFTodayResultLike
  readonly candidate: PhaseFTodayCandidateLike
  readonly sessionId: string
  readonly voidId: string
  readonly blueprintRevisionId: string | null
  readonly objectiveId: string | null
}

interface BridgeExecutionScope {
  readonly sessionId: string
  readonly voidId: string
  readonly opportunityId: string
}

interface ProbedAssessmentDescriptor {
  readonly sessionId: string
  readonly voidId: string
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
  if (isDelayedTestOnlyPurpose(assessmentPurpose)) {
    return 'test_only'
  }
  return 'standard'
}

function resolveMatchedScope(
  row: PhaseFTodayResultLike | null | undefined,
  candidate: PhaseFTodayCandidateLike | null | undefined,
): MatchedPhaseFTodayScope | null {
  if (!row || row.status !== 'ready' || !candidate) return null
  const rowSessionId = normalizeOptionalString(row.sessionId)
  const candSessionId = normalizeOptionalString(candidate.studySessionId)
  if (!rowSessionId || !candSessionId || candSessionId !== rowSessionId) return null
  const rowVoidId = normalizeOptionalString(row.learningVoidId)
  const candVoidId = normalizeOptionalString(candidate.learningVoidId)
  if (!rowVoidId || !candVoidId || candVoidId !== rowVoidId) return null
  return {
    row,
    candidate,
    sessionId: rowSessionId,
    voidId: rowVoidId,
    blueprintRevisionId: normalizeOptionalString(row.plan?.blueprintRevisionId),
    objectiveId: normalizeOptionalString(row.objective?.id),
  }
}

function extractAuthoritativeOpportunityId(
  row: PhaseFTodayResultLike | null | undefined,
  candidate: PhaseFTodayCandidateLike | null | undefined,
): string | null {
  const scope = resolveMatchedScope(row, candidate)
  if (!scope) return null
  const explicitId = normalizeOptionalString(scope.row.phaseFGradedActivity?.assessmentOpportunityId)
  if (explicitId) return explicitId
  const candidateId = normalizeOptionalString(scope.candidate.assessmentOpportunityId)
  if (candidateId) return candidateId
  const matchingAdmission = scope.row.admittedChecks?.find(
    admission => admission.destination.kind === 'today' && admission.destination.studySessionId === scope.sessionId,
  )
  const admittedId = normalizeOptionalString(matchingAdmission?.assessmentOpportunityId)
  if (admittedId) return admittedId
  const treatmentId = normalizeOptionalString(scope.row.treatmentAssessmentOpportunityId)
  if (treatmentId) return treatmentId
  if (scope.row.assessment?.state?.status === 'available') {
    return normalizeOptionalString(scope.row.assessment.state.assessmentOpportunityId)
  }
  return null
}

function compactStablePart(part: string, maxLength: number): string {
  const clean = part.replace(/[^A-Za-z0-9._:-]/gu, '_')
  if (clean.length <= maxLength) return clean
  if (maxLength <= 4) return clean.slice(0, maxLength)
  const tailLen = Math.floor((maxLength - 1) / 2)
  const headLen = maxLength - 1 - tailLen
  return `${clean.slice(0, headLen)}_${clean.slice(-tailLen)}`
}

function toSafeStableKey(prefix: string, ...parts: readonly string[]): string {
  const nonEmpty = parts.filter(part => part.length > 0)
  const budget = Math.max(8, 128 - prefix.length - 1)
  const perPart = nonEmpty.length > 0
    ? Math.max(8, Math.floor((budget - Math.max(0, nonEmpty.length - 1)) / nonEmpty.length))
    : budget
  const sanitized = nonEmpty
    .map(part => compactStablePart(part, Math.min(40, perPart)))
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
  const admittedWork = shallowRef<BridgeExecutionScope | null>(null)
  const submittedWork = shallowRef<(BridgeExecutionScope & { readonly submissionId: string }) | null>(null)
  const deliveryGrantVersion = ref(0)
  let bridgeScope: EffectScope | null = null
  let disposed = false
  let scopeGeneration = 0
  let probeGeneration = 0
  let plannerLoadGeneration = 0

  const assignedMilestoneKeys = new Set<string>()
  const frozenKeys = new Set<string>()
  const admittedKeys = new Set<string>()
  const submittedKeys = new Set<string>()
  const recordedExposureKeys = new Set<string>()
  const scopedDecisionKeyByScope = new Map<string, string>()
  const verifiedPinnedDecisionKeyByScope = new Map<string, string>()
  const scopedFreezeVersion = ref(0)

  // Strictly require `result.status === 'ready'`, exact `candidate.studySessionId === result.sessionId`,
  // and matching available `learningVoidId`. If a retained session A differs from live result B,
  // fail closed so zero descriptors, probes, or planner work ever mix scopes.
  const matchedScope = computed<MatchedPhaseFTodayScope | null>(() =>
    resolveMatchedScope(toValue(options.result), toValue(options.candidate)),
  )
  const isAllowed = computed(() => Boolean(toValue(options.allowed)))
  const isCheckingAccess = computed(() => Boolean(toValue(options.checkingAccess)))
  const hasBlockingCanvasCheck = computed(() => Boolean(toValue(options.hasBlockingCanvasCheck)))
  const currentVoidId = computed(() => matchedScope.value?.voidId ?? null)
  const currentBlueprintRevisionId = computed(() => matchedScope.value?.blueprintRevisionId ?? null)
  const currentObjectiveId = computed(() => matchedScope.value?.objectiveId ?? null)
  const currentSessionId = computed(() => matchedScope.value?.sessionId ?? null)
  const authoritativeOpportunityId = computed(() =>
    matchedScope.value
      ? extractAuthoritativeOpportunityId(matchedScope.value.row, matchedScope.value.candidate)
      : null,
  )
  const assessmentDeliveryTriggerKey = computed<string | null>(() => {
    const scope = matchedScope.value
    const oppId = authoritativeOpportunityId.value
    if (!scope || !oppId) return null
    const rawState = scope.row.assessment?.state
    const matchingState = rawState && (!rawState.assessmentOpportunityId || rawState.assessmentOpportunityId === oppId)
      ? rawState
      : null
    const status = normalizeOptionalString(matchingState?.status) ?? ''
    const phase = normalizeOptionalString(matchingState?.phase) ?? ''
    const revision = typeof matchingState?.revision === 'number' && Number.isFinite(matchingState.revision)
      ? String(matchingState.revision)
      : ''
    const matchingAdmission = scope.row.admittedChecks?.find(
      admission => admission.assessmentOpportunityId === oppId,
    )
    const admissionState = normalizeOptionalString(matchingAdmission?.state) ?? ''
    const admissionLedgerRev = typeof matchingAdmission?.ledgerRevision === 'number' && Number.isFinite(matchingAdmission.ledgerRevision)
      ? String(matchingAdmission.ledgerRevision)
      : ''
    const sessionRev = typeof scope.row.sessionRevision === 'number' && Number.isFinite(scope.row.sessionRevision)
      ? String(scope.row.sessionRevision)
      : ''
    const sessionStatus = normalizeOptionalString(scope.row.sessionStatus) ?? ''
    return `${oppId}|${status}|${phase}|${revision}|${admissionState}|${admissionLedgerRev}|${sessionRev}|${sessionStatus}|${deliveryGrantVersion.value}`
  })

  function captureExecutionScope(
    expectedOpportunityId: string,
  ): { readonly scope: BridgeExecutionScope, readonly generation: number } | null {
    if (disposed || !isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return null
    const scope = matchedScope.value
    const currentOppId = authoritativeOpportunityId.value
    if (!scope || !currentOppId || currentOppId !== expectedOpportunityId) return null
    return {
      scope: {
        sessionId: scope.sessionId,
        voidId: scope.voidId,
        opportunityId: currentOppId,
      },
      generation: scopeGeneration,
    }
  }

  function isExecutionScopeCurrent(expected: BridgeExecutionScope, expectedGeneration: number): boolean {
    if (disposed || scopeGeneration !== expectedGeneration) return false
    if (!isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return false
    const scope = matchedScope.value
    if (!scope) return false
    if (scope.sessionId !== expected.sessionId || scope.voidId !== expected.voidId) return false
    return authoritativeOpportunityId.value === expected.opportunityId
  }

  function clearEphemeralHostState(): void {
    scopeGeneration += 1
    probeGeneration += 1
    probedAssessment.value = null
    admittedWork.value = null
    submittedWork.value = null
    deliveryGrantVersion.value = 0
    assignedMilestoneKeys.clear()
    frozenKeys.clear()
    admittedKeys.clear()
    submittedKeys.clear()
    recordedExposureKeys.clear()
    scopedDecisionKeyByScope.clear()
    verifiedPinnedDecisionKeyByScope.clear()
    scopedFreezeVersion.value = 0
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

  function findObjectiveBootstrapCandidate(planner: PhaseFPlannerController, objectiveId: string | null) {
    if (!objectiveId) return null
    return planner.bootstrapCandidates.value.find(
      candidate => String(candidate.objectiveId) === objectiveId,
    ) ?? null
  }

  function findPinnedDecisionForActivity(
    planner: PhaseFPlannerController,
    objectiveId: string | null,
    activityPinId: string | null,
  ) {
    if (!activityPinId) return null
    const available = planner.decisions.value.filter(
      decision => decision.availability === 'available' && !decision.supersededByDecisionKey,
    )
    const scoped = objectiveId
      ? available.filter(decision => String(decision.objectiveId) === objectiveId)
      : available
    return scoped.find(decision => decision.originalActivityPinId === activityPinId) ?? null
  }

  function buildScopedFreezeIdempotencyKey(
    sessionId: string | null,
    voidId: string | null,
    objectiveId: string | null,
    opportunityId: string | null,
    evidenceDigest: string | null | undefined,
  ): string | null {
    if (!sessionId || !voidId || !objectiveId) return null
    const normalizedDigest = normalizeOptionalString(evidenceDigest)
    if (!normalizedDigest) return null
    const freezeScopePin = opportunityId ?? 'session'
    return toSafeStableKey(
      'today-freeze',
      sessionId,
      freezeScopePin,
      objectiveId,
      normalizedDigest.slice(0, 16),
    )
  }

  function resolveExpectedFreezeIdempotencyKey(
    planner: PhaseFPlannerController,
    sessionId: string | null,
    voidId: string | null,
    objectiveId: string | null,
    opportunityId: string | null,
    bootstrapCandidate?: ReturnType<typeof findObjectiveBootstrapCandidate>,
  ): string | null {
    const candidate = bootstrapCandidate !== undefined
      ? bootstrapCandidate
      : findObjectiveBootstrapCandidate(planner, objectiveId)
    if (!candidate || candidate.availability !== 'available') return null
    return buildScopedFreezeIdempotencyKey(
      sessionId,
      voidId,
      objectiveId,
      opportunityId,
      candidate.evidenceDigest,
    )
  }

  function resolveScopedDecisionKey(
    sessionId: string | null,
    voidId: string | null,
    opportunityId: string | null,
  ): string | null {
    if (!sessionId || !voidId) return null
    const freezeScopePin = opportunityId ?? 'session'
    return scopedDecisionKeyByScope.get(`${sessionId}:${voidId}:${freezeScopePin}`) ?? null
  }

  function findActiveDecision(
    planner: PhaseFPlannerController,
    objectiveId: string | null,
    activityPinId: string | null,
    options?: {
      readonly allowSubmittedExactPin?: boolean
      readonly scopedDecisionKey?: string | null
      readonly expectedIdempotencyKey?: string | null
    },
  ) {
    const available = planner.decisions.value.filter(
      decision => decision.availability === 'available' && !decision.supersededByDecisionKey,
    )
    const scoped = objectiveId
      ? available.filter(decision => String(decision.objectiveId) === objectiveId)
      : available
    if (activityPinId) {
      const exactPin = scoped.find(
        decision =>
          decision.originalActivityPinId === activityPinId
          && (options?.allowSubmittedExactPin === true || decision.workState !== 'submitted'),
      )
      if (exactPin) return exactPin
    }
    const confirmedDecisionKey = options?.scopedDecisionKey ?? null
    const expectedIdempotencyKey = options?.expectedIdempotencyKey ?? null
    if (!confirmedDecisionKey && !expectedIdempotencyKey) return null
    return scoped.find(
      decision =>
        decision.originalActivityPinId === null
        && decision.workState === 'unstarted'
        && (
          (confirmedDecisionKey !== null && decision.decisionKey === confirmedDecisionKey)
          || (expectedIdempotencyKey !== null && decision.idempotencyKey === expectedIdempotencyKey)
        ),
    ) ?? null
  }

  function resolveVerifiedPinnedDecision(
    planner: PhaseFPlannerController,
    objectiveId: string | null,
    originScope: BridgeExecutionScope,
  ) {
    const directMatch = findPinnedDecisionForActivity(planner, objectiveId, originScope.opportunityId)
    if (directMatch) return directMatch

    const scopeKey = `${originScope.sessionId}:${originScope.voidId}:${originScope.opportunityId}`
    const confirmedDecisionKey = verifiedPinnedDecisionKeyByScope.get(scopeKey)
    if (!confirmedDecisionKey) return null

    const liveRow = planner.decisions.value.find(
      decision => decision.decisionKey === confirmedDecisionKey,
    )
    if (
      !liveRow
      || liveRow.availability !== 'available'
      || liveRow.supersededByDecisionKey
      || (objectiveId && String(liveRow.objectiveId) !== objectiveId)
      || (liveRow.originalActivityPinId !== null && liveRow.originalActivityPinId !== originScope.opportunityId)
    ) {
      return null
    }
    return liveRow
  }

  function findScopedAssignment(
    planner: PhaseFPlannerController,
    objectiveId: string | null,
    bootstrapCandidate?: ReturnType<typeof findObjectiveBootstrapCandidate>,
  ) {
    const assignments = planner.milestoneAssignments.value
    const candidate = bootstrapCandidate !== undefined
      ? bootstrapCandidate
      : findObjectiveBootstrapCandidate(planner, objectiveId)
    const targetMilestoneRevisionId = normalizeOptionalString(candidate?.milestoneRevisionId)
    const targetMilestoneId = candidate?.milestoneId ? String(candidate.milestoneId) : null

    if (targetMilestoneRevisionId) {
      const byRevision = assignments.find(
        assignment => assignment.milestoneRevisionId === targetMilestoneRevisionId,
      )
      if (byRevision) return byRevision
    }
    if (targetMilestoneId) {
      const byMilestone = assignments.find(
        assignment => String(assignment.milestoneId) === targetMilestoneId,
      )
      if (byMilestone) return byMilestone
    }
    if (targetMilestoneRevisionId || targetMilestoneId) {
      return null
    }
    if (objectiveId) {
      return assignments.find(
        assignment => String(assignment.measurementObjectiveId) === objectiveId,
      ) ?? null
    }
    return assignments[0] ?? null
  }

  async function ensureDeliveredExposureRecorded(
    originScope: BridgeExecutionScope,
    originGeneration: number,
  ): Promise<void> {
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    const planner = plannerRef.value
    const state = planner?.state.value
    if (!planner || !state || !planner.canRunSequencingActions.value) return
    if (String(state.learningVoidId) !== originScope.voidId) return

    const objectiveId = currentObjectiveId.value
    const objectiveBootstrap = findObjectiveBootstrapCandidate(planner, objectiveId)
    const assignment = findScopedAssignment(planner, objectiveId, objectiveBootstrap)
    if (!assignment) return

    const verifiedDecision = resolveVerifiedPinnedDecision(planner, objectiveId, originScope)
    const scopeKey = `${originScope.sessionId}:${originScope.voidId}:${originScope.opportunityId}`
    const trackedDecisionKey = scopedDecisionKeyByScope.get(scopeKey) ?? null
    const trackedDecision = trackedDecisionKey
      ? (planner.decisions.value.find(decision => decision.decisionKey === trackedDecisionKey) ?? null)
      : null

    const assignmentSuppressed = assignment.availability === 'source_withdrawn_suppressed'
    const bootstrapSuppressed = objectiveBootstrap?.availability === 'source_withdrawn_suppressed'
    const decisionSuppressed = trackedDecision?.availability === 'source_withdrawn_suppressed'
      || (
        !verifiedDecision
        && !objectiveBootstrap
        && Boolean(objectiveId)
        && planner.decisions.value.some(
          decision =>
            String(decision.objectiveId) === objectiveId
            && !decision.supersededByDecisionKey
            && decision.availability === 'source_withdrawn_suppressed',
        )
      )
    const suppressed = assignmentSuppressed || bootstrapSuppressed || decisionSuppressed

    if (!suppressed && state.capabilities.nextMovePlanner === true && !verifiedDecision) {
      return
    }

    const exposureKey = toSafeStableKey('exp', originScope.sessionId, originScope.opportunityId)
    const dedupKey = `${originScope.sessionId}:${originScope.voidId}:${exposureKey}`
    if (
      recordedExposureKeys.has(dedupKey)
      || planner.deliveredExposures.value.some(entry => entry.exposureKey === exposureKey)
    ) {
      recordedExposureKeys.add(dedupKey)
      return
    }
    recordedExposureKeys.add(dedupKey)
    const linkedDecisionKey = verifiedDecision?.decisionKey
      ?? (suppressed && trackedDecision ? trackedDecision.decisionKey : undefined)
    const result = await planner.recordDeliveredExposure({
      assignmentKey: assignment.assignmentKey,
      ...(linkedDecisionKey ? { decisionKey: linkedDecisionKey } : {}),
      exposureKey,
      exposureStatus: suppressed ? 'withdrawn_suppressed' : 'delivered',
      deliveredMove: suppressed ? null : (verifiedDecision?.plannedMove ?? 'held_out_transfer_check'),
      recordedAtMs: state.evaluatedAtMs,
      outcomeWindowClosedAtMs: null,
    })
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    if (!result || result.ok !== true) {
      recordedExposureKeys.delete(dedupKey)
    }
  }

  async function syncActivityAdmitted(
    originScope: BridgeExecutionScope,
    originGeneration: number,
  ): Promise<void> {
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    const planner = plannerRef.value
    const state = planner?.state.value
    if (!planner || !state || String(state.learningVoidId) !== originScope.voidId) return
    const objectiveId = currentObjectiveId.value
    const activeDecision = findActiveDecision(
      planner,
      objectiveId,
      originScope.opportunityId,
      {
        allowSubmittedExactPin: false,
        scopedDecisionKey: resolveScopedDecisionKey(
          originScope.sessionId,
          originScope.voidId,
          originScope.opportunityId,
        ),
        expectedIdempotencyKey: resolveExpectedFreezeIdempotencyKey(
          planner,
          originScope.sessionId,
          originScope.voidId,
          objectiveId,
          originScope.opportunityId,
        ),
      },
    )
    if (
      activeDecision
      && activeDecision.workState === 'unstarted'
      && planner.canRunNextMoveActions.value
    ) {
      const admitKey = `${originScope.sessionId}:${originScope.voidId}:${activeDecision.decisionKey}:${originScope.opportunityId}`
      if (!admittedKeys.has(admitKey)) {
        admittedKeys.add(admitKey)
        const res = await planner.evaluateOrAdvanceNextMoveDecision({
          decisionKey: activeDecision.decisionKey,
          targetWorkState: 'admitted',
          originalActivityPinId: originScope.opportunityId,
        })
        if (!isExecutionScopeCurrent(originScope, originGeneration)) return
        if (!res || res.ok !== true) {
          admittedKeys.delete(admitKey)
        }
        else {
          const scopeKey = `${originScope.sessionId}:${originScope.voidId}:${originScope.opportunityId}`
          scopedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          if (
            'originalActivityPinId' in res
            && res.originalActivityPinId === originScope.opportunityId
            && 'decisionKey' in res
            && res.decisionKey === activeDecision.decisionKey
          ) {
            verifiedPinnedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          }
        }
      }
    }
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    await ensureDeliveredExposureRecorded(originScope, originGeneration)
  }

  async function notifyActivityAdmitted(
    originScope: BridgeExecutionScope,
    originGeneration: number,
  ): Promise<void> {
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    if (
      admittedWork.value?.sessionId !== originScope.sessionId
      || admittedWork.value?.voidId !== originScope.voidId
      || admittedWork.value?.opportunityId !== originScope.opportunityId
    ) {
      admittedWork.value = originScope
    }
    await syncActivityAdmitted(originScope, originGeneration)
  }

  async function syncResponseSubmitted(
    originScope: BridgeExecutionScope,
    originGeneration: number,
    submissionId: string,
  ): Promise<void> {
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    const planner = plannerRef.value
    const state = planner?.state.value
    if (!planner || !state || String(state.learningVoidId) !== originScope.voidId) return
    const objectiveId = currentObjectiveId.value
    const activeDecision = findActiveDecision(
      planner,
      objectiveId,
      originScope.opportunityId,
      {
        allowSubmittedExactPin: false,
        scopedDecisionKey: resolveScopedDecisionKey(
          originScope.sessionId,
          originScope.voidId,
          originScope.opportunityId,
        ),
        expectedIdempotencyKey: resolveExpectedFreezeIdempotencyKey(
          planner,
          originScope.sessionId,
          originScope.voidId,
          objectiveId,
          originScope.opportunityId,
        ),
      },
    )
    if (activeDecision && planner.canRunNextMoveActions.value) {
      const submitKey = `${originScope.sessionId}:${originScope.voidId}:${activeDecision.decisionKey}:${submissionId}`
      if (!submittedKeys.has(submitKey)) {
        submittedKeys.add(submitKey)
        const scopeKey = `${originScope.sessionId}:${originScope.voidId}:${originScope.opportunityId}`
        if (activeDecision.workState === 'unstarted') {
          const admitRes = await planner.evaluateOrAdvanceNextMoveDecision({
            decisionKey: activeDecision.decisionKey,
            targetWorkState: 'admitted',
            originalActivityPinId: originScope.opportunityId,
          })
          if (!isExecutionScopeCurrent(originScope, originGeneration)) return
          if (!admitRes || admitRes.ok !== true) {
            submittedKeys.delete(submitKey)
            return
          }
          scopedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          if (
            'originalActivityPinId' in admitRes
            && admitRes.originalActivityPinId === originScope.opportunityId
            && 'decisionKey' in admitRes
            && admitRes.decisionKey === activeDecision.decisionKey
          ) {
            verifiedPinnedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          }
        }
        if (!isExecutionScopeCurrent(originScope, originGeneration)) return
        const submitRes = await planner.evaluateOrAdvanceNextMoveDecision({
          decisionKey: activeDecision.decisionKey,
          targetWorkState: 'submitted',
          originalActivityPinId: originScope.opportunityId,
          originalSubmissionPinId: submissionId,
        })
        if (!isExecutionScopeCurrent(originScope, originGeneration)) return
        if (!submitRes || submitRes.ok !== true) {
          submittedKeys.delete(submitKey)
        }
        else {
          scopedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          if (
            'originalActivityPinId' in submitRes
            && submitRes.originalActivityPinId === originScope.opportunityId
            && 'decisionKey' in submitRes
            && submitRes.decisionKey === activeDecision.decisionKey
          ) {
            verifiedPinnedDecisionKeyByScope.set(scopeKey, activeDecision.decisionKey)
          }
        }
      }
    }
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    await ensureDeliveredExposureRecorded(originScope, originGeneration)
  }

  async function notifyResponseSubmitted(
    originScope: BridgeExecutionScope,
    originGeneration: number,
    submissionId: string,
  ): Promise<void> {
    if (!isExecutionScopeCurrent(originScope, originGeneration)) return
    if (
      admittedWork.value?.sessionId !== originScope.sessionId
      || admittedWork.value?.voidId !== originScope.voidId
      || admittedWork.value?.opportunityId !== originScope.opportunityId
    ) {
      admittedWork.value = originScope
    }
    if (
      submittedWork.value?.sessionId !== originScope.sessionId
      || submittedWork.value?.voidId !== originScope.voidId
      || submittedWork.value?.opportunityId !== originScope.opportunityId
      || submittedWork.value?.submissionId !== submissionId
    ) {
      submittedWork.value = { ...originScope, submissionId }
    }
    await syncResponseSubmitted(originScope, originGeneration, submissionId)
  }

  // Bootstrap Phase F milestone sequencing & next-move decisions strictly from authoritative
  // server-derived `getPhaseFPlannerState().bootstrapCandidates`, and reconcile any already-admitted /
  // submitted graded activity bound strictly to the exact matched scope & generation.
  if (LEARN_M4_PHASE_F_PLANNER_ENTRY_ENABLED) {
    watch(
      [
        () => plannerRef.value?.canRunNextMoveActions.value ?? false,
        () => plannerRef.value?.canRunSequencingActions.value ?? false,
        () => plannerRef.value?.decisions.value,
        () => plannerRef.value?.milestoneAssignments.value,
        () => plannerRef.value?.bootstrapCandidates.value,
        () => currentObjectiveId.value,
        () => currentSessionId.value,
        () => currentVoidId.value,
        () => authoritativeOpportunityId.value,
        () => admittedWork.value,
        () => submittedWork.value,
        () => scopedFreezeVersion.value,
      ],
      ([canNextMove, canSeq, _decisions, _assignments, _bootstrapCandidates, objectiveId, sessionId, voidId, currentOppId, admitted, submitted]) => {
        if (disposed || !isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return
        const scope = matchedScope.value
        const planner = plannerRef.value
        const state = planner?.state.value
        if (!scope || !sessionId || !voidId || !planner || !state) return
        if (String(state.learningVoidId) !== voidId) return

        const capturedGeneration = scopeGeneration
        const objectiveBootstrap = findObjectiveBootstrapCandidate(planner, objectiveId)
        const bootstrapCandidate = objectiveBootstrap?.availability === 'available' ? objectiveBootstrap : null
        const activeAssignment = findScopedAssignment(planner, objectiveId, objectiveBootstrap)

        if (
          canSeq
          && objectiveId
          && !activeAssignment
          && bootstrapCandidate
          && bootstrapCandidate.milestoneId
          && bootstrapCandidate.milestoneRevisionId
        ) {
          const assignDedupKey = `${sessionId}:${voidId}:${bootstrapCandidate.milestoneRevisionId}:${bootstrapCandidate.evidenceDigest}`
          if (!assignedMilestoneKeys.has(assignDedupKey)) {
            assignedMilestoneKeys.add(assignDedupKey)
            void planner.assignMilestoneSequencing({
              milestoneId: bootstrapCandidate.milestoneId,
              milestoneRevisionId: bootstrapCandidate.milestoneRevisionId,
              measurementObjectiveId: bootstrapCandidate.objectiveId,
              preregistrationId: bootstrapCandidate.preregistrationId,
              ...(bootstrapCandidate.sourceCanonicalUrls.length > 0
                ? { sourceCanonicalUrls: [...bootstrapCandidate.sourceCanonicalUrls] }
                : {}),
            }).then((res) => {
              if (disposed || scopeGeneration !== capturedGeneration) return
              if (res && 'reason' in res && res.reason === 'stale_epoch_discarded') {
                assignedMilestoneKeys.delete(assignDedupKey)
              }
            })
            return
          }
        }

        const expectedIdempotencyKey = resolveExpectedFreezeIdempotencyKey(
          planner,
          sessionId,
          voidId,
          objectiveId,
          currentOppId,
          objectiveBootstrap,
        )
        const activeDecision = findActiveDecision(planner, objectiveId, currentOppId, {
          allowSubmittedExactPin: true,
          scopedDecisionKey: resolveScopedDecisionKey(sessionId, voidId, currentOppId),
          expectedIdempotencyKey,
        })
        if (
          canNextMove
          && objectiveId
          && !activeDecision
          && bootstrapCandidate
          && bootstrapCandidate.snapshotJson
          && expectedIdempotencyKey
        ) {
          const freezeScopePin = currentOppId ?? 'session'
          const freezeDedupKey = `${sessionId}:${voidId}:${objectiveId}:${freezeScopePin}:${bootstrapCandidate.evidenceDigest}`
          if (!frozenKeys.has(freezeDedupKey)) {
            frozenKeys.add(freezeDedupKey)
            const idempotencyKey = expectedIdempotencyKey
            void planner.freezeNextMoveDecision({
              objectiveId: bootstrapCandidate.objectiveId,
              idempotencyKey,
              snapshotJson: bootstrapCandidate.snapshotJson,
              ...(bootstrapCandidate.teachingEpochBinding
                ? { teachingEpochBinding: bootstrapCandidate.teachingEpochBinding }
                : {}),
            }).then((res) => {
              if (disposed || scopeGeneration !== capturedGeneration) return
              if (res && res.ok === true && 'decisionKey' in res && typeof res.decisionKey === 'string') {
                scopedDecisionKeyByScope.set(`${sessionId}:${voidId}:${freezeScopePin}`, res.decisionKey)
                scopedFreezeVersion.value += 1
                return
              }
              if (res && 'reason' in res && res.reason === 'stale_epoch_discarded') {
                frozenKeys.delete(freezeDedupKey)
              }
            })
            return
          }
        }

        if (
          submitted
          && currentOppId
          && submitted.sessionId === sessionId
          && submitted.voidId === voidId
          && submitted.opportunityId === currentOppId
        ) {
          const origin = captureExecutionScope(currentOppId)
          if (origin) {
            void syncResponseSubmitted(origin.scope, origin.generation, submitted.submissionId)
          }
        }
        else if (
          admitted
          && currentOppId
          && admitted.sessionId === sessionId
          && admitted.voidId === voidId
          && admitted.opportunityId === currentOppId
          && (canNextMove || canSeq)
        ) {
          const origin = captureExecutionScope(currentOppId)
          if (origin) {
            void syncActivityAdmitted(origin.scope, origin.generation)
          }
        }
      },
      { immediate: true },
    )
  }

  // ---- 2. Inline vs server-probed Phase F graded activity derivation ----
  const inlineDescriptor = computed<Omit<PhaseFTodayGradedActivityProp, 'client'> | null>(() => {
    if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) return null
    if (!isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return null
    const scope = matchedScope.value
    if (!scope) return null
    const { row, candidate: cand } = scope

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

  // Wipe ephemeral state & bump monotonic scope generation synchronously whenever access is revoked,
  // canvas check locks, scope mismatches (retained A vs live B), or session/void/objective/opportunity changes.
  watch(
    [
      () => isAllowed.value,
      () => isCheckingAccess.value,
      () => hasBlockingCanvasCheck.value,
      () => currentSessionId.value,
      () => currentVoidId.value,
      () => currentObjectiveId.value,
      () => authoritativeOpportunityId.value,
    ],
    (
      [allowedNow, checkingNow, canvasLocked, nextSessionId, nextVoidId, nextObjectiveId, nextOppId],
      [_prevAllowed, _prevChecking, _prevCanvasLocked, prevSessionId, prevVoidId, prevObjectiveId, prevOppId],
    ) => {
      if (
        !allowedNow
        || checkingNow
        || canvasLocked
        || !nextSessionId
        || !nextVoidId
        || nextSessionId !== prevSessionId
        || nextVoidId !== prevVoidId
        || nextObjectiveId !== prevObjectiveId
        || nextOppId !== prevOppId
      ) {
        clearEphemeralHostState()
      }
    },
    { flush: 'sync' },
  )

  // When an authoritative assessmentOpportunityId exists on an exact matched scope without inline format metadata,
  // probe read-only `api.learnV2Assessments.getAssessment` to discover numeric/keyed Phase F items safely.
  // Reactive key includes delivery state (`phase`, `revision`, `status`, admission ledger revision, grant bumps)
  // so transitioning pre-grant (`unavailable`) -> granted (`test_open` / delivered) on the same opportunityId
  // immediately re-triggers fresh discovery.
  if (LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) {
    watch(
      [
        () => isAllowed.value,
        () => isCheckingAccess.value,
        () => hasBlockingCanvasCheck.value,
        () => inlineDescriptor.value !== null,
        () => currentSessionId.value,
        () => currentVoidId.value,
        () => authoritativeOpportunityId.value,
        () => assessmentDeliveryTriggerKey.value,
      ],
      ([allowedNow, checkingNow, canvasLocked, hasInline, sessionId, voidId, oppId, deliveryKey]) => {
        const capturedProbe = ++probeGeneration
        const keepExistingDuringRefresh = Boolean(
          probedAssessment.value
          && sessionId
          && voidId
          && oppId
          && probedAssessment.value.sessionId === sessionId
          && probedAssessment.value.voidId === voidId
          && probedAssessment.value.assessmentOpportunityId === oppId,
        )
        if (
          disposed
          || !import.meta.client
          || !allowedNow
          || checkingNow
          || canvasLocked
          || hasInline
          || !sessionId
          || !voidId
          || !oppId
          || !deliveryKey
          || !convexClient
          || typeof convexClient.query !== 'function'
        ) {
          probedAssessment.value = null
          return
        }
        if (!keepExistingDuringRefresh) {
          probedAssessment.value = null
        }

        const origin = captureExecutionScope(oppId)
        if (!origin) {
          probedAssessment.value = null
          return
        }

        const invokeQuery = convexClient.query.bind(convexClient)
        void (async () => {
          try {
            if (capturedProbe !== probeGeneration || !isExecutionScopeCurrent(origin.scope, origin.generation)) {
              return
            }
            const raw = await invokeQuery<Record<string, unknown>>(api.learnV2Assessments.getAssessment, {
              version: LEARN_V2_PUBLIC_API_VERSION,
              assessmentOpportunityId: origin.scope.opportunityId as Id<'learnAssessmentOpportunities'>,
            })
            if (capturedProbe !== probeGeneration || !isExecutionScopeCurrent(origin.scope, origin.generation)) {
              return
            }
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
                sessionId: origin.scope.sessionId,
                voidId: origin.scope.voidId,
                assessmentOpportunityId: origin.scope.opportunityId,
                format: 'single_choice',
                deliveredOptions: raw.deliveredOptions,
              }
              void notifyActivityAdmitted(origin.scope, origin.generation)
              return
            }
            probedAssessment.value = {
              sessionId: origin.scope.sessionId,
              voidId: origin.scope.voidId,
              assessmentOpportunityId: origin.scope.opportunityId,
              format: 'numeric',
            }
            void notifyActivityAdmitted(origin.scope, origin.generation)
          }
          catch {
            if (capturedProbe === probeGeneration && isExecutionScopeCurrent(origin.scope, origin.generation)) {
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
        const origin = captureExecutionScope(args.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.mutation !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          expectedRevision: args.expectedRevision,
          idempotencyKey: args.idempotencyKey,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        if (isGrantedDeliveryResponse(raw)) {
          deliveryGrantVersion.value += 1
          await notifyActivityAdmitted(origin.scope, origin.generation)
          if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        }
        return raw
      },
      getAssessment: async (args) => {
        const origin = captureExecutionScope(args.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.query !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.query(api.learnV2Assessments.getAssessment, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        if (raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'delivered') {
          void notifyActivityAdmitted(origin.scope, origin.generation)
        }
        return raw
      },
      getAssessmentDelivery: async (args) => {
        const origin = captureExecutionScope(args.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.mutation !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.mutation(api.learnV2Assessments.getAssessmentDelivery, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          idempotencyKey: args.idempotencyKey,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        const delivered = raw && typeof raw === 'object' ? (raw as { value?: { status?: unknown } | null }).value : null
        if (delivered && delivered.status === 'delivered') {
          void notifyActivityAdmitted(origin.scope, origin.generation)
        }
        return raw
      },
      getAssessmentState: async (args) => {
        const origin = captureExecutionScope(args.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.query !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.query(api.learnV2Assessments.getAssessmentState, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        return raw
      },
      acceptResponse: async (args) => {
        const rejectedUnavailable = () => ({
          kind: 'rejected' as const,
          version: 'learn-v2.responses.v1' as const,
          reasonCode: 'unavailable' as const,
        })
        const targetOppId = 'assessmentOpportunityId' in args.response.target
          ? String(args.response.target.assessmentOpportunityId)
          : (authoritativeOpportunityId.value ?? '')
        const origin = targetOppId ? captureExecutionScope(targetOppId) : null
        if (!origin || !convexClient || typeof convexClient.mutation !== 'function') {
          return rejectedUnavailable()
        }
        const rawReceipt = 'responseSlotId' in args.response.target
          ? await convexClient.mutation(api.learnV2Responses.acceptResponse, args as never)
          : await convexClient.mutation(api.learnV2Mastery.acceptMasterySubmission, {
              submission: args,
            } as never)
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return rejectedUnavailable()
        const submissionId = extractAcceptedSubmissionId(rawReceipt)
        if (submissionId) {
          await notifyResponseSubmitted(origin.scope, origin.generation, submissionId)
          if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return rejectedUnavailable()
        }
        return rawReceipt
      },
      scoreSubmission: async (args) => {
        const currentOppId = authoritativeOpportunityId.value
        const origin = currentOppId ? captureExecutionScope(currentOppId) : null
        if (!origin || !convexClient || typeof convexClient.action !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.action(api.learnV2Mastery.scoreMasterySubmission, {
          version: args.version,
          submissionId: args.submissionId as Id<'learnResponses'>,
          idempotencyKey: args.idempotencyKey,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        return raw
      },
      getResponseState: async (args) => {
        const targetOppId = 'assessmentOpportunityId' in args.target
          ? String(args.target.assessmentOpportunityId)
          : (authoritativeOpportunityId.value ?? '')
        const origin = targetOppId ? captureExecutionScope(targetOppId) : null
        if (!origin || !convexClient || typeof convexClient.query !== 'function') {
          return unavailable()
        }
        const raw = await convexClient.query(api.learnV2Responses.getResponseState, args as never)
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return unavailable()
        return raw
      },
      getPostSealTeaching: async (args) => {
        const postSealUnavailable = () => ({
          version: 'learn-v2.post-seal-teaching.v1' as const,
          status: 'unavailable' as const,
          reasonCode: 'unavailable' as const,
        })
        const origin = captureExecutionScope(args.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.query !== 'function') {
          return postSealUnavailable()
        }
        const raw = await convexClient.query(api.learnV2Assessments.getPostSealTeaching, {
          version: args.version,
          assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return postSealUnavailable()
        return raw
      },
      getPostSealCitationSource: async (args) => {
        const postSealUnavailable = () => ({
          version: 'learn-v2.post-seal-teaching.v1' as const,
          status: 'unavailable' as const,
          reasonCode: 'unavailable' as const,
        })
        const origin = captureExecutionScope(args.postSealReference.assessmentOpportunityId)
        if (!origin || !convexClient || typeof convexClient.query !== 'function') {
          return postSealUnavailable()
        }
        const raw = await convexClient.query(api.learnV2PostSealTeaching.getPostSealCitationSource, {
          postSealReference: {
            version: args.postSealReference.version,
            assessmentOpportunityId: args.postSealReference.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
          },
          sourceRef: args.sourceRef,
        })
        if (!isExecutionScopeCurrent(origin.scope, origin.generation)) return postSealUnavailable()
        return raw
      },
    }
  }

  const bridgeClient = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED ? createBridgeClient() : null

  const gradedActivity = computed<PhaseFTodayGradedActivityProp | null>(() => {
    if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED || !bridgeClient) return null
    if (!isAllowed.value || isCheckingAccess.value || hasBlockingCanvasCheck.value) return null
    const scope = matchedScope.value
    if (!scope) return null

    if (inlineDescriptor.value) {
      return {
        ...inlineDescriptor.value,
        client: bridgeClient as unknown as Record<string, unknown>,
      }
    }

    const probed = probedAssessment.value
    const oppId = authoritativeOpportunityId.value
    if (
      !probed
      || !oppId
      || probed.sessionId !== scope.sessionId
      || probed.voidId !== scope.voidId
      || probed.assessmentOpportunityId !== oppId
    ) {
      return null
    }

    return {
      enabled: true,
      format: probed.format,
      assessmentOpportunityId: oppId,
      opportunityMode: resolveOpportunityMode(
        scope.row.assessment?.opportunityMode,
        scope.row.assessmentPurpose ?? scope.candidate.assessmentPurpose,
      ),
      sessionTitle: scope.candidate.objectiveTitle,
      activityTitle: scope.candidate.objectiveTitle,
      ...(probed.format === 'single_choice' && probed.deliveredOptions !== undefined
        ? { deliveredOptions: probed.deliveredOptions }
        : {}),
      client: bridgeClient as unknown as Record<string, unknown>,
    }
  })

  function onContinueNext(): void {
    const oppId = authoritativeOpportunityId.value
    const origin = oppId ? captureExecutionScope(oppId) : null
    if (origin) {
      void ensureDeliveredExposureRecorded(origin.scope, origin.generation)
    }
    submittedWork.value = null
    admittedWork.value = null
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

  if (getCurrentScope()) {
    onScopeDispose(dispose)
  }

  return {
    gradedActivity,
    planner: computed(() => plannerRef.value),
    plannerReady: readonly(plannerReady),
    onContinueNext,
    dispose,
  }
}
