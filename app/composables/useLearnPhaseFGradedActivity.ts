import {
  computed,
  inject,
  nextTick,
  onScopeDispose,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { api } from '#convex/api'
import type { Id } from '~~/convex/_generated/dataModel'
import type { LearnAssessmentPhase } from '#shared/learn-v2-delayed-check'
import type { LearnResponsePayload, LearnResponseTarget } from '#shared/learn-v2-responses'
import {
  buildAcceptResponseRequest,
  buildAssessmentReferenceRequest,
  buildGrantAssessmentDeliveryRequest,
  buildLocalDraftStorageKey,
  buildPostSealCitationRequest,
  buildPostSealTeachingRequest,
  buildResponseStateRequest,
  buildScoreSubmissionRequest,
  classifyPhaseFSubmitRejection,
  clearAllPhaseFLocalDrafts,
  clearPhaseFLocalDraft,
  clearPhaseFLocalDraftsForOpportunity,
  createDeterministicPhaseFScoreKey,
  createPhaseFAbortError,
  createPhaseFIdempotencyKey,
  formatSealedAnswerDisplay,
  formatSealedTimestamp,
  isAccessDeniedOrDisabledError,
  isPhaseFAbortError,
  isValidPhaseFId,
  projectAssessmentStateDto,
  projectDeliveredAssessmentDto,
  projectPostSealCitationSourceDto,
  projectPostSealTeachingDto,
  projectResponseReceiptDto,
  projectResponseStateDto,
  projectSafeOutcomeDto,
  readPhaseFLocalDraft,
  resolvePhaseFNextStepCopy,
  resolveUnavailableCopy,
  validatePhaseFKeyedSelection,
  validatePhaseFNumericInput,
  writePhaseFLocalDraft,
  type PhaseFAssessmentStateDto,
  type PhaseFCitationClaimDto,
  type PhaseFDeliveredActivityDto,
  type PhaseFGradedActivityViewState,
  type PhaseFNextStepCopy,
  type PhaseFOpportunityMode,
  type PhaseFPostSealLessonDto,
  type PhaseFPostSealTeachingDto,
  type PhaseFResponseWorkDto,
  type PhaseFRetryableScoringState,
  type PhaseFSafeOutcomeDto,
  type PhaseFSealedBodyDto,
  type PhaseFServerOptionInput,
  type PhaseFSubmitFailureState,
} from '~/utils/learn-phase-f-graded-activity'

const RECONCILE_SCORE_PHASES = new Set<LearnAssessmentPhase>([
  'submitted_sealed',
  'scoring_pending',
  'retryable_failure',
  'scored_pass',
  'scored_fail',
])

export interface LearnPhaseFGradedActivityClient {
  grantAssessmentDelivery: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly assessmentOpportunityId: string
    readonly expectedRevision: number
    readonly idempotencyKey: string
  }) => Promise<unknown>
  getAssessment: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly assessmentOpportunityId: string
  }) => Promise<unknown>
  getAssessmentDelivery?: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly assessmentOpportunityId: string
    readonly idempotencyKey: string
  }) => Promise<unknown>
  getAssessmentState: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly assessmentOpportunityId: string
  }) => Promise<unknown>
  acceptResponse: (args: {
    readonly version: 'learn-v2.responses.v1'
    readonly idempotencyKey: string
    readonly response: {
      readonly target: LearnResponseTarget
      readonly expectedRevision: number
      readonly payload: LearnResponsePayload
    }
  }) => Promise<unknown>
  scoreSubmission?: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly submissionId: string
    readonly idempotencyKey: string
  }) => Promise<unknown>
  getResponseState: (args: {
    readonly version: 'learn-v2.public-api.v1'
    readonly target: LearnResponseTarget
  }) => Promise<unknown>
  getPostSealTeaching: (args: {
    readonly version: 'learn-v2.post-seal-teaching.v1'
    readonly assessmentOpportunityId: string
  }) => Promise<unknown>
  getPostSealCitationSource: (args: {
    readonly postSealReference: {
      readonly version: 'learn-v2.post-seal-teaching.v1'
      readonly assessmentOpportunityId: string
    }
    readonly sourceRef: string
  }) => Promise<unknown>
}

export type PhaseFCitationLoadState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'available', readonly claims: readonly PhaseFCitationClaimDto[] }
  | { readonly status: 'withdrawn', readonly message: string }
  | { readonly status: 'retryable', readonly message: string }

export interface UseLearnPhaseFGradedActivityOptions {
  readonly assessmentOpportunityId: MaybeRefOrGetter<string>
  readonly responseSlotId?: MaybeRefOrGetter<string | null | undefined>
  readonly opportunityMode: MaybeRefOrGetter<PhaseFOpportunityMode>
  readonly enabled: MaybeRefOrGetter<boolean>
  readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly isOnline: MaybeRefOrGetter<boolean>
  readonly subjectTitle?: MaybeRefOrGetter<string | undefined>
  readonly stimulusTitle?: MaybeRefOrGetter<string | undefined>
  readonly nextTeachingTitle?: MaybeRefOrGetter<string | null | undefined>
  readonly nextTeachingDescription?: MaybeRefOrGetter<string | null | undefined>
  readonly deliveredOptions?: MaybeRefOrGetter<readonly PhaseFServerOptionInput[] | null | undefined>
  readonly client?: Partial<LearnPhaseFGradedActivityClient>
  readonly pollIntervalMs?: number
  readonly maxScoringPolls?: number
}

function tryUseConvexClient() {
  if (!import.meta.client) return null
  return inject(CONVEX_INJECTION_KEY, null)
}

function createDefaultConvexClient(): LearnPhaseFGradedActivityClient {
  const convex = tryUseConvexClient()
  const unavailable = () => ({ version: 'learn-v2.public-api.v1' as const, status: 'unavailable' as const, reasonCodes: ['client_unavailable'] })

  return {
    grantAssessmentDelivery: async (args) => {
      if (!convex) return unavailable()
      return await convex.mutation(api.learnV2Assessments.grantAssessmentDelivery, {
        version: args.version,
        assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        expectedRevision: args.expectedRevision,
        idempotencyKey: args.idempotencyKey,
      })
    },
    getAssessment: async (args) => {
      if (!convex) return unavailable()
      return await convex.query(api.learnV2Assessments.getAssessment, {
        version: args.version,
        assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
      })
    },
    getAssessmentDelivery: async (args) => {
      if (!convex) return unavailable()
      return await convex.mutation(api.learnV2Assessments.getAssessmentDelivery, {
        version: args.version,
        assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        idempotencyKey: args.idempotencyKey,
      })
    },
    getAssessmentState: async (args) => {
      if (!convex) return unavailable()
      return await convex.query(api.learnV2Assessments.getAssessmentState, {
        version: args.version,
        assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
      })
    },
    acceptResponse: async (args) => {
      if (!convex) {
        return { kind: 'rejected' as const, version: 'learn-v2.responses.v1' as const, reasonCode: 'unavailable' as const }
      }
      if ('responseSlotId' in args.response.target) {
        return await convex.mutation(api.learnV2Responses.acceptResponse, args as never)
      }
      return await convex.mutation(api.learnV2Mastery.acceptMasterySubmission, {
        submission: args,
      } as never)
    },
    scoreSubmission: async (args) => {
      if (!convex) return unavailable()
      return await convex.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: args.version,
        submissionId: args.submissionId as Id<'learnResponses'>,
        idempotencyKey: args.idempotencyKey,
      })
    },
    getResponseState: async (args) => {
      if (!convex) return unavailable()
      return await convex.query(api.learnV2Responses.getResponseState, args as never)
    },
    getPostSealTeaching: async (args) => {
      if (!convex) {
        return { version: 'learn-v2.post-seal-teaching.v1' as const, status: 'unavailable' as const, reasonCode: 'unavailable' as const }
      }
      return await convex.query(api.learnV2Assessments.getPostSealTeaching, {
        version: args.version,
        assessmentOpportunityId: args.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
      })
    },
    getPostSealCitationSource: async (args) => {
      if (!convex) {
        return { version: 'learn-v2.post-seal-teaching.v1' as const, status: 'unavailable' as const, reasonCode: 'unavailable' as const }
      }
      return await convex.query(api.learnV2PostSealTeaching.getPostSealCitationSource, {
        postSealReference: {
          version: args.postSealReference.version,
          assessmentOpportunityId: args.postSealReference.assessmentOpportunityId as Id<'learnAssessmentOpportunities'>,
        },
        sourceRef: args.sourceRef,
      })
    },
  }
}

export function useLearnPhaseFGradedActivity(options: UseLearnPhaseFGradedActivityOptions) {
  const defaultClient = createDefaultConvexClient()
  const client: LearnPhaseFGradedActivityClient = {
    grantAssessmentDelivery: options.client?.grantAssessmentDelivery ?? defaultClient.grantAssessmentDelivery,
    getAssessment: options.client?.getAssessment ?? defaultClient.getAssessment,
    getAssessmentDelivery: options.client?.getAssessmentDelivery ?? defaultClient.getAssessmentDelivery,
    getAssessmentState: options.client?.getAssessmentState ?? defaultClient.getAssessmentState,
    acceptResponse: options.client?.acceptResponse ?? defaultClient.acceptResponse,
    scoreSubmission: options.client?.scoreSubmission ?? defaultClient.scoreSubmission,
    getResponseState: options.client?.getResponseState ?? defaultClient.getResponseState,
    getPostSealTeaching: options.client?.getPostSealTeaching ?? defaultClient.getPostSealTeaching,
    getPostSealCitationSource: options.client?.getPostSealCitationSource ?? defaultClient.getPostSealCitationSource,
  }

  const pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 2000)
  const maxScoringPolls = Math.max(1, options.maxScoringPolls ?? 30)

  const opportunityId = computed(() => (toValue(options.assessmentOpportunityId) ?? '').trim())
  const responseSlotId = computed(() => (toValue(options.responseSlotId) ?? '').trim())
  const opportunityMode = computed<PhaseFOpportunityMode>(() => toValue(options.opportunityMode))

  function resolveResponseTarget(targetOpportunityId: string): LearnResponseTarget {
    if (responseSlotId.value.length > 0) {
      return { responseSlotId: responseSlotId.value as Id<'learnResponseSlots'> }
    }
    return { assessmentOpportunityId: targetOpportunityId as Id<'learnAssessmentOpportunities'> }
  }
  const isEnabled = computed(() => toValue(options.enabled) === true)
  const checkingAccess = computed(() => toValue(options.checkingAccess) === true)
  const isOnline = computed(() => toValue(options.isOnline) === true)
  const subjectTitle = computed(() => toValue(options.subjectTitle)?.trim() || 'Study session')
  const stimulusTitle = computed(() => toValue(options.stimulusTitle)?.trim() || 'Assay observation')
  const deliveredOptionsInput = computed(() => toValue(options.deliveredOptions) ?? null)

  // Monotonic generation token (G-08, Learn Standard #14)
  let controllerEpoch = 0
  let disposed = false
  let activeAbortController: AbortController | null = null
  let pollTimer: ReturnType<typeof setTimeout> | null = null
  let pollAttempts = 0
  let grantKeyRecord: { opportunityId: string, revision: number, key: string } | null = null
  let submitKeyRecord: { fingerprint: string, key: string } | null = null
  let currentDraftStorageKey: string | null = null
  // Per-citation monotonic generation counters (G-01 / G-08): every collapse or expand
  // increments the sourceRef's generation so late responses from collapsed/prior reads
  // can never overwrite fresher state or render withdrawn passages.
  const citationExpandGenerations = new Map<string, number>()

  // Reactive state — strictly allowlisted DTOs only (Learn Standard #20)
  const loading = ref(false)
  const busy = ref(false)
  const submitting = ref(false)
  const retryingScore = ref(false)
  const accessDenied = ref(false)
  const accessDeniedReason = ref<string | null>(null)
  const unavailableReason = ref<string | null>(null)

  const assessmentState = shallowRef<Extract<PhaseFAssessmentStateDto, { status: 'available' }> | null>(null)
  const deliveredActivity = shallowRef<PhaseFDeliveredActivityDto | null>(null)
  const responseWork = shallowRef<PhaseFResponseWorkDto | null>(null)
  const postSealTeaching = shallowRef<PhaseFPostSealTeachingDto | null>(null)

  const localSubmissionId = ref<string | null>(null)
  const localAcceptedAt = ref<number | null>(null)
  const localSealedBody = shallowRef<PhaseFSealedBodyDto | null>(null)
  const scoredOutcomeOverride = shallowRef<PhaseFSafeOutcomeDto | null>(null)
  const alreadySubmittedGate = ref(false)

  const selectedOptionId = ref<string | null>(null)
  const numericInput = ref('')
  const resumedFromDraft = ref(false)
  const validationError = ref<string | null>(null)
  const submitFailure = shallowRef<PhaseFSubmitFailureState | null>(null)
  const retryableScoring = shallowRef<PhaseFRetryableScoringState | null>(null)

  const expandedCitationRef = ref<string | null>(null)
  const citationStates = ref<Record<string, PhaseFCitationLoadState>>({})
  const feedbackSuppressedNotice = ref<string | null>(null)
  const lessonSuppressedNotice = ref<string | null>(null)
  const guidedReviewOpen = ref(false)
  const guidedReviewLoading = ref(false)
  const liveAnnouncement = ref('')

  function isCurrentEpoch(epoch: number): boolean {
    return !disposed && epoch === controllerEpoch
  }

  function bumpCitationGeneration(sourceRef: string): number {
    const next = (citationExpandGenerations.get(sourceRef) ?? 0) + 1
    citationExpandGenerations.set(sourceRef, next)
    return next
  }

  function isCurrentCitationExpand(epoch: number, sourceRef: string, generation: number): boolean {
    return isCurrentEpoch(epoch) && citationExpandGenerations.get(sourceRef) === generation
  }

  function collapseCitation(sourceRef: string): void {
    bumpCitationGeneration(sourceRef)
    if (sourceRef in citationStates.value) {
      const next = { ...citationStates.value }
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete next[sourceRef]
      citationStates.value = next
    }
    if (expandedCitationRef.value === sourceRef) {
      expandedCitationRef.value = null
    }
  }

  function clearPollTimer(): void {
    if (pollTimer !== null) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function abortInFlight(): void {
    if (activeAbortController) {
      activeAbortController.abort(createPhaseFAbortError())
      activeAbortController = null
    }
  }

  function nextEpoch(): number {
    clearPollTimer()
    abortInFlight()
    controllerEpoch += 1
    activeAbortController = new AbortController()
    return controllerEpoch
  }

  function announce(message: string): void {
    liveAnnouncement.value = ''
    liveAnnouncement.value = message
  }

  function wipeHydratedState(
    mode: 'access_denied' | 'disabled' | 'reset',
    reason: string | null = null,
    targetOpportunityId: string | null = opportunityId.value,
  ): void {
    nextEpoch()
    clearPhaseFLocalDraft(currentDraftStorageKey)
    if (mode === 'access_denied' || mode === 'disabled') {
      clearAllPhaseFLocalDrafts()
    }
    else {
      clearPhaseFLocalDraftsForOpportunity(targetOpportunityId)
    }
    currentDraftStorageKey = null
    pollAttempts = 0
    grantKeyRecord = null
    submitKeyRecord = null
    citationExpandGenerations.clear()

    loading.value = false
    busy.value = false
    submitting.value = false
    retryingScore.value = false
    assessmentState.value = null
    deliveredActivity.value = null
    responseWork.value = null
    postSealTeaching.value = null
    localSubmissionId.value = null
    localAcceptedAt.value = null
    localSealedBody.value = null
    scoredOutcomeOverride.value = null
    alreadySubmittedGate.value = false
    selectedOptionId.value = null
    numericInput.value = ''
    resumedFromDraft.value = false
    validationError.value = null
    submitFailure.value = null
    retryableScoring.value = null
    expandedCitationRef.value = null
    citationStates.value = {}
    feedbackSuppressedNotice.value = null
    lessonSuppressedNotice.value = null
    guidedReviewOpen.value = false
    guidedReviewLoading.value = false
    unavailableReason.value = null

    if (mode === 'access_denied') {
      accessDenied.value = true
      accessDeniedReason.value = reason ?? 'disabled'
      announce('This graded activity is no longer accessible.')
    }
    else if (mode === 'disabled') {
      accessDenied.value = false
      accessDeniedReason.value = 'disabled'
    }
    else {
      accessDenied.value = false
      accessDeniedReason.value = null
    }
  }

  const effectiveSubmissionId = computed<string | null>(() =>
    responseWork.value?.submissionId
    ?? assessmentState.value?.submissionId
    ?? localSubmissionId.value
    ?? null,
  )

  const effectiveOutcome = computed<PhaseFSafeOutcomeDto | null>(() => {
    if (responseWork.value?.result) return responseWork.value.result
    if (scoredOutcomeOverride.value) {
      if (
        responseWork.value?.currentEligibility === 'excluded'
        || responseWork.value?.validityStatus === 'excluded'
        || assessmentState.value?.phase === 'invalid'
      ) {
        return Object.freeze({
          outcome: 'excluded_result' as const,
          feedbackCodes: Object.freeze(['excluded_result'] as const),
          scoreCommittedAt: scoredOutcomeOverride.value.scoreCommittedAt,
        })
      }
      return scoredOutcomeOverride.value
    }
    if (assessmentState.value?.phase === 'invalid' && effectiveSubmissionId.value) {
      return Object.freeze({
        outcome: 'excluded_result' as const,
        feedbackCodes: Object.freeze(['excluded_result'] as const),
        scoreCommittedAt: responseWork.value?.acceptedAt ?? localAcceptedAt.value ?? 0,
      })
    }
    return null
  })

  const isSealed = computed(() => Boolean(effectiveSubmissionId.value))

  const sealedBody = computed<PhaseFSealedBodyDto | null>(() =>
    responseWork.value?.body ?? localSealedBody.value ?? null,
  )

  const sealedAcceptedAt = computed<number | null>(() =>
    responseWork.value?.acceptedAt ?? localAcceptedAt.value ?? null,
  )

  const sealedTimestampLabel = computed(() => formatSealedTimestamp(sealedAcceptedAt.value))

  const sealedAnswerDisplay = computed(() =>
    formatSealedAnswerDisplay(sealedBody.value, deliveredActivity.value),
  )

  const numericLiveEcho = computed(() => {
    const activity = deliveredActivity.value
    if (!activity || activity.format !== 'numeric') return null
    const trimmed = numericInput.value.trim()
    if (!trimmed) {
      return { valid: false as const, text: 'Enter a number above', hasInput: false }
    }
    const result = validatePhaseFNumericInput(numericInput.value, activity.unit)
    if (result.valid) {
      return {
        valid: true as const,
        text: `${result.normalized} ${activity.unit}`,
        hasInput: true,
      }
    }
    return { valid: false as const, text: 'Fix number format to submit', hasInput: true }
  })

  const selectedChoiceSummary = computed(() => {
    const activity = deliveredActivity.value
    if (!activity || activity.format !== 'keyed' || !selectedOptionId.value) return null
    const matched = activity.options.find(opt => opt.optionId === selectedOptionId.value)
    return matched ? `Option ${matched.displayPrefix}` : null
  })

  const postSealFeedback = computed(() => {
    if (!isSealed.value || !effectiveOutcome.value) return null
    if (effectiveOutcome.value.outcome === 'excluded_result') return null
    if (feedbackSuppressedNotice.value) return null
    if (postSealTeaching.value?.status !== 'available') return null
    return postSealTeaching.value.feedback
  })

  const postSealLesson = computed<PhaseFPostSealLessonDto | null>(() => {
    // Strictly standard mode only — never disclose guided lesson in test_only mode.
    if (opportunityMode.value === 'test_only') return null
    if (!isSealed.value || !effectiveOutcome.value) return null
    if (effectiveOutcome.value.outcome === 'excluded_result') return null
    if (lessonSuppressedNotice.value) return null
    if (postSealTeaching.value?.status !== 'available') return null
    return postSealTeaching.value.lesson
  })

  const feedbackPublishing = computed(() =>
    isSealed.value
    && effectiveOutcome.value !== null
    && effectiveOutcome.value.outcome !== 'excluded_result'
    && !feedbackSuppressedNotice.value
    && postSealTeaching.value?.status === 'available'
    && postSealTeaching.value.feedback === null
    && postSealTeaching.value.feedbackAvailability === 'feedback_publishing',
  )

  const nextStepCopy = computed<PhaseFNextStepCopy | null>(() => {
    if (!effectiveOutcome.value) return null
    const base = resolvePhaseFNextStepCopy({
      mode: opportunityMode.value,
      outcome: effectiveOutcome.value.outcome,
      subjectTitle: subjectTitle.value,
      nextTeachingTitle: toValue(options.nextTeachingTitle),
      nextTeachingDescription: toValue(options.nextTeachingDescription),
    })
    if (
      opportunityMode.value === 'standard'
      && guidedReviewOpen.value
      && base.actionKind === 'open_review'
    ) {
      return Object.freeze({
        caption: 'After guided review',
        title: 'Continue today’s session',
        description: `Move on to the next part of your ${subjectTitle.value} study plan when you’re ready.`,
        ctaLabel: 'Continue to next part',
        actionKind: 'continue_teaching' as const,
      })
    }
    return base
  })

  const unavailableCopy = computed(() => resolveUnavailableCopy(unavailableReason.value))

  const controlsDisabled = computed(() =>
    checkingAccess.value || !isEnabled.value || accessDenied.value || busy.value || loading.value,
  )

  const viewState = computed<PhaseFGradedActivityViewState>(() => {
    if (checkingAccess.value) return 'checking_access'
    if (accessDenied.value || !isEnabled.value) return 'access_denied'
    if (loading.value && !deliveredActivity.value && !isSealed.value) return 'loading'
    if (unavailableReason.value) return 'unavailable'
    if (alreadySubmittedGate.value) return 'already_submitted'
    if (retryableScoring.value && isSealed.value) return 'retryable_error'
    if (effectiveOutcome.value && isSealed.value) return 'scored_result'
    if (isSealed.value) return 'sealed_pending'
    if (!deliveredActivity.value) return loading.value ? 'loading' : 'unavailable'
    if (validationError.value) return 'entry_invalid'
    if (resumedFromDraft.value) return 'entry_resumed'
    return 'entry_fresh'
  })

  function persistCurrentDraft(): void {
    const activity = deliveredActivity.value
    if (!activity || isSealed.value || !currentDraftStorageKey || accessDenied.value || !isEnabled.value) return
    const hasDraft = activity.format === 'keyed'
      ? selectedOptionId.value !== null
      : numericInput.value.trim().length > 0
    if (!hasDraft) {
      clearPhaseFLocalDraft(currentDraftStorageKey)
      return
    }
    writePhaseFLocalDraft(currentDraftStorageKey, {
      format: activity.format,
      selectedOptionId: activity.format === 'keyed' ? selectedOptionId.value : null,
      numericText: activity.format === 'numeric' ? numericInput.value : '',
      savedAt: Date.now(),
    })
  }

  function hydrateDraftForDeliveredActivity(activity: PhaseFDeliveredActivityDto): void {
    const key = buildLocalDraftStorageKey(
      activity.assessmentOpportunityId,
      activity.deliveryGrantId,
      activity.identity.promptDigest,
    )
    currentDraftStorageKey = key
    const saved = readPhaseFLocalDraft(key)
    if (!saved || saved.format !== activity.format) {
      resumedFromDraft.value = false
      return
    }
    if (activity.format === 'keyed') {
      if (saved.selectedOptionId && activity.options.some(opt => opt.optionId === saved.selectedOptionId)) {
        selectedOptionId.value = saved.selectedOptionId
        resumedFromDraft.value = true
      }
      else {
        clearPhaseFLocalDraft(key)
        resumedFromDraft.value = false
      }
    }
    else if (saved.numericText.trim().length > 0) {
      numericInput.value = saved.numericText
      resumedFromDraft.value = true
    }
    else {
      resumedFromDraft.value = false
    }
  }

  async function loadPostSealTeachingIfSealed(epoch: number): Promise<void> {
    if (!isCurrentEpoch(epoch) || !isSealed.value) return
    const refBuilt = buildPostSealTeachingRequest(opportunityId.value)
    if (!refBuilt.ok) return
    try {
      const raw = await client.getPostSealTeaching(refBuilt.request)
      if (!isCurrentEpoch(epoch)) return
      const projected = projectPostSealTeachingDto(raw)
      if (projected.status === 'unavailable' && projected.reasonCode === 'disabled') {
        wipeHydratedState('access_denied', 'disabled')
        return
      }
      if (projected.status === 'available' && (feedbackSuppressedNotice.value || lessonSuppressedNotice.value)) {
        const nextLesson = lessonSuppressedNotice.value ? null : projected.lesson
        postSealTeaching.value = Object.freeze({
          ...projected,
          feedback: feedbackSuppressedNotice.value ? null : projected.feedback,
          lesson: nextLesson,
          hasLesson: nextLesson !== null,
        })
        return
      }
      postSealTeaching.value = projected
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentEpoch(epoch)) return
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
      }
    }
  }

  function scheduleScoringPoll(epoch: number): void {
    clearPollTimer()
    if (!isCurrentEpoch(epoch) || !isSealed.value || effectiveOutcome.value || retryableScoring.value) return
    if (pollAttempts >= maxScoringPolls) {
      retryableScoring.value = {
        kind: 'polling_exhausted',
        title: 'Still waiting on your result',
        detail: 'Your sealed answer is safe on the server, but scoring is taking longer than expected. Check again when you’re ready.',
        ctaLabel: 'Check result again',
      }
      announce('Scoring is taking longer than expected. Use Check result again to refresh your result.')
      return
    }
    if (!isOnline.value) {
      retryableScoring.value = {
        kind: 'network',
        title: 'You’re offline',
        detail: 'Your sealed answer is safe on the server. Check your result again once you’re back online.',
        ctaLabel: 'Check result again',
      }
      return
    }
    pollTimer = setTimeout(() => {
      pollTimer = null
      if (!isCurrentEpoch(epoch) || !isSealed.value || effectiveOutcome.value || retryableScoring.value) return
      if (!isOnline.value) {
        retryableScoring.value = {
          kind: 'network',
          title: 'You’re offline',
          detail: 'Your sealed answer is safe on the server. Check your result again once you’re back online.',
          ctaLabel: 'Check result again',
        }
        return
      }
      pollAttempts += 1
      void reconcileSealedState(epoch, { allowScoreReconcile: true })
    }, pollIntervalMs)
  }

  type ScoreExecutionStatus =
    | 'scored'
    | 'invalid'
    | 'scoring_pending'
    | 'retryable_failure'
    | 'reconciliation_required'
    | 'unavailable'
    | 'disabled'
    | 'aborted'
    | 'error'

  async function executeScoring(
    submissionId: string,
    epoch: number,
    execOptions: { readonly reconcileAfter: boolean } = { reconcileAfter: true },
  ): Promise<ScoreExecutionStatus> {
    if (!isCurrentEpoch(epoch)) return 'aborted'
    if (!isOnline.value) {
      retryableScoring.value = {
        kind: 'network',
        title: 'You’re offline',
        detail: 'Your sealed answer is safe on the server. Check your result again once you’re back online.',
        ctaLabel: 'Check result again',
      }
      return 'error'
    }
    if (!client.scoreSubmission) {
      if (execOptions.reconcileAfter) {
        await reconcileSealedState(epoch, { allowScoreReconcile: false })
      }
      return 'unavailable'
    }

    const reqBuilt = buildScoreSubmissionRequest({
      submissionId,
      idempotencyKey: createDeterministicPhaseFScoreKey(submissionId),
    })
    if (!reqBuilt.ok) return 'unavailable'

    try {
      const rawScore = await client.scoreSubmission(reqBuilt.request)
      if (!isCurrentEpoch(epoch)) return 'aborted'
      if (rawScore && typeof rawScore === 'object' && 'status' in rawScore) {
        const status = (rawScore as { status?: unknown }).status
        if (status === 'disabled') {
          wipeHydratedState('access_denied', 'disabled')
          return 'disabled'
        }
        if (status === 'scored' && 'result' in rawScore) {
          const safe = projectSafeOutcomeDto((rawScore as { result?: unknown }).result, {
            phase: assessmentState.value?.phase,
            currentEligibility: responseWork.value?.currentEligibility,
            validityStatus: responseWork.value?.validityStatus,
          })
          if (safe) {
            scoredOutcomeOverride.value = safe
            retryableScoring.value = null
            clearPollTimer()
            if (execOptions.reconcileAfter) {
              await reconcileSealedState(epoch, { allowScoreReconcile: false })
              if (!isCurrentEpoch(epoch)) return 'aborted'
            }
            announce(safe.outcome === 'pass' ? 'Result received: Passed.' : 'Result received.')
            return 'scored'
          }
        }
        if (status === 'scoring_pending') {
          retryableScoring.value = null
          if (execOptions.reconcileAfter) {
            await reconcileSealedState(epoch, { allowScoreReconcile: false })
            if (!isCurrentEpoch(epoch)) return 'aborted'
          }
          return 'scoring_pending'
        }
        if (status === 'retryable_failure') {
          clearPollTimer()
          retryableScoring.value = {
            kind: 'retryable_failure',
            title: 'Scoring didn’t finish',
            detail: 'This wasn’t your answer’s fault. Your sealed answer is safe on the server.',
            ctaLabel: 'Try scoring again',
          }
          announce('Scoring did not finish. Your sealed answer is safe on the server.')
          return 'retryable_failure'
        }
        if (status === 'reconciliation_required') {
          clearPollTimer()
          retryableScoring.value = {
            kind: 'reconciliation_required',
            title: 'We couldn’t confirm your result yet',
            detail: 'Budds won’t guess. Your sealed answer is safe on the server — try checking again.',
            ctaLabel: 'Check result again',
          }
          announce('Could not confirm your result yet. Your sealed answer is safe on the server.')
          return 'reconciliation_required'
        }
        if (status === 'invalid') {
          scoredOutcomeOverride.value = Object.freeze({
            outcome: 'excluded_result' as const,
            feedbackCodes: Object.freeze(['excluded_result'] as const),
            scoreCommittedAt: Date.now(),
          })
          retryableScoring.value = null
          clearPollTimer()
          if (execOptions.reconcileAfter) {
            await reconcileSealedState(epoch, { allowScoreReconcile: false })
            if (!isCurrentEpoch(epoch)) return 'aborted'
          }
          return 'invalid'
        }
      }
      if (execOptions.reconcileAfter) {
        await reconcileSealedState(epoch, { allowScoreReconcile: false })
      }
      return 'unavailable'
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentEpoch(epoch)) return 'aborted'
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
        return 'disabled'
      }
      retryableScoring.value = {
        kind: 'network',
        title: 'Scoring didn’t finish',
        detail: 'This wasn’t your answer’s fault. Your sealed answer is safe on the server.',
        ctaLabel: 'Try scoring again',
      }
      announce('Scoring did not finish. Try scoring again.')
      return 'error'
    }
  }

  async function reconcileSealedState(
    epoch: number,
    reconcileOptions: { readonly allowScoreReconcile?: boolean } = {},
  ): Promise<void> {
    if (!isCurrentEpoch(epoch)) return
    const refBuilt = buildAssessmentReferenceRequest(opportunityId.value)
    const stateBuilt = buildResponseStateRequest(resolveResponseTarget(opportunityId.value))
    if (!refBuilt.ok || !stateBuilt.ok) return

    try {
      const [rawState, rawResponse] = await Promise.all([
        client.getAssessmentState(refBuilt.request),
        client.getResponseState(stateBuilt.request),
      ])
      if (!isCurrentEpoch(epoch)) return

      const nextState = projectAssessmentStateDto(rawState)
      const nextResponse = projectResponseStateDto(rawResponse)
      if (nextState.status === 'disabled' || nextResponse.status === 'disabled') {
        wipeHydratedState('access_denied', 'disabled')
        return
      }
      if (nextState.status === 'available') {
        assessmentState.value = nextState
        if (nextState.submissionId) {
          localSubmissionId.value = nextState.submissionId
        }
      }
      if (nextResponse.status === 'available' && nextResponse.work) {
        responseWork.value = nextResponse.work
        localSubmissionId.value = nextResponse.work.submissionId
      }

      if (nextState.status === 'available' && nextState.phase === 'reconciliation_required') {
        clearPollTimer()
        retryableScoring.value = {
          kind: 'reconciliation_required',
          title: 'We couldn’t confirm your result yet',
          detail: 'Budds won’t guess. Your sealed answer is safe on the server — try checking again.',
          ctaLabel: 'Check result again',
        }
        return
      }

      // Real `getResponseState` returns `work.result: null` by contract; reconcile sealed
      // submissions through idempotent `scoreMasterySubmission` to obtain authoritative outcome.
      const submissionIdForScore = effectiveSubmissionId.value
      const hasSealedPhaseOrAcceptedWork =
        nextState.status !== 'available'
        || RECONCILE_SCORE_PHASES.has(nextState.phase)
        || (nextResponse.status === 'available' && nextResponse.state === 'accepted' && nextResponse.work !== null)
      const shouldReconcileViaScore = Boolean(
        reconcileOptions.allowScoreReconcile
        && !effectiveOutcome.value
        && submissionIdForScore
        && client.scoreSubmission
        && hasSealedPhaseOrAcceptedWork,
      )
      if (shouldReconcileViaScore && submissionIdForScore) {
        const scoreStatus = await executeScoring(submissionIdForScore, epoch, { reconcileAfter: false })
        if (!isCurrentEpoch(epoch)) return
        if (
          scoreStatus === 'disabled'
          || scoreStatus === 'aborted'
          || scoreStatus === 'retryable_failure'
          || scoreStatus === 'reconciliation_required'
          || scoreStatus === 'error'
        ) {
          return
        }
      }

      if (!effectiveOutcome.value && nextState.status === 'available' && nextState.phase === 'retryable_failure') {
        clearPollTimer()
        retryableScoring.value = {
          kind: 'retryable_failure',
          title: 'Scoring didn’t finish',
          detail: 'This wasn’t your answer’s fault. Your sealed answer is safe on the server.',
          ctaLabel: 'Try scoring again',
        }
        return
      }

      if (effectiveOutcome.value) {
        clearPollTimer()
        retryableScoring.value = null
        await loadPostSealTeachingIfSealed(epoch)
        await nextTick()
        if (!isCurrentEpoch(epoch)) return
        return
      }

      if (isSealed.value) {
        scheduleScoringPoll(epoch)
      }
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentEpoch(epoch)) return
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
        return
      }
      clearPollTimer()
      retryableScoring.value = {
        kind: 'network',
        title: 'Scoring didn’t finish',
        detail: 'Could not confirm your result right now. Your sealed answer is safe on the server.',
        ctaLabel: 'Check result again',
      }
    }
  }

  async function hydrate(): Promise<void> {
    if (disposed || checkingAccess.value) return
    if (!isEnabled.value) {
      wipeHydratedState('disabled', 'disabled')
      return
    }
    const id = opportunityId.value
    if (!isValidPhaseFId(id)) {
      wipeHydratedState('reset')
      unavailableReason.value = 'unavailable'
      return
    }

    const epoch = nextEpoch()
    loading.value = true
    unavailableReason.value = null
    accessDenied.value = false
    accessDeniedReason.value = null
    submitFailure.value = null
    retryableScoring.value = null
    alreadySubmittedGate.value = false
    pollAttempts = 0

    try {
      const refBuilt = buildAssessmentReferenceRequest(id)
      if (!refBuilt.ok) {
        if (isCurrentEpoch(epoch)) unavailableReason.value = 'unavailable'
        return
      }

      const rawState = await client.getAssessmentState(refBuilt.request)
      if (!isCurrentEpoch(epoch)) return
      let stateDto = projectAssessmentStateDto(rawState)

      if (stateDto.status === 'disabled') {
        wipeHydratedState('access_denied', 'disabled')
        return
      }
      if (stateDto.status === 'unavailable') {
        clearPhaseFLocalDraftsForOpportunity(id)
        unavailableReason.value = stateDto.reasonCodes[0] ?? 'unavailable'
        return
      }

      // Grant delivery if ready and deliverable
      if (stateDto.phase === 'ready' && stateDto.capabilities.canDeliver) {
        if (!grantKeyRecord || grantKeyRecord.opportunityId !== id || grantKeyRecord.revision !== stateDto.revision) {
          grantKeyRecord = {
            opportunityId: id,
            revision: stateDto.revision,
            key: createPhaseFIdempotencyKey('phase-f-grant'),
          }
        }
        const grantBuilt = buildGrantAssessmentDeliveryRequest({
          assessmentOpportunityId: id,
          expectedRevision: stateDto.revision,
          idempotencyKey: grantKeyRecord.key,
        })
        if (!grantBuilt.ok) {
          if (isCurrentEpoch(epoch)) unavailableReason.value = 'unavailable'
          return
        }
        const rawGrant = await client.grantAssessmentDelivery(grantBuilt.request)
        if (!isCurrentEpoch(epoch)) return

        if (rawGrant && typeof rawGrant === 'object' && 'status' in rawGrant) {
          const grantStatus = (rawGrant as { status?: unknown, reasonCodes?: unknown }).status
          if (grantStatus === 'disabled') {
            wipeHydratedState('access_denied', 'disabled')
            return
          }
          if (grantStatus !== 'granted') {
            const rawReasonCodes = (rawGrant as { reasonCodes?: unknown }).reasonCodes
            const reasons = Array.isArray(rawReasonCodes) && typeof rawReasonCodes[0] === 'string'
              ? rawReasonCodes[0]
              : undefined
            unavailableReason.value = reasons ?? 'unavailable'
            return
          }
        }
        else {
          unavailableReason.value = 'unavailable'
          return
        }

        const refreshedState = projectAssessmentStateDto(await client.getAssessmentState(refBuilt.request))
        if (!isCurrentEpoch(epoch)) return
        if (refreshedState.status === 'disabled') {
          wipeHydratedState('access_denied', 'disabled')
          return
        }
        if (refreshedState.status === 'unavailable') {
          clearPhaseFLocalDraftsForOpportunity(id)
          unavailableReason.value = refreshedState.reasonCodes[0] ?? 'unavailable'
          return
        }
        stateDto = refreshedState
      }

      if (['preparing', 'cancelled', 'abandoned'].includes(stateDto.phase)) {
        if (stateDto.phase !== 'preparing') {
          clearPhaseFLocalDraftsForOpportunity(id)
        }
        unavailableReason.value = stateDto.phase
        return
      }

      assessmentState.value = stateDto

      const rawAssessment = options.client?.getAssessmentDelivery && !options.client?.getAssessment
        ? await options.client.getAssessmentDelivery({
            ...refBuilt.request,
            idempotencyKey: createPhaseFIdempotencyKey('phase-f-deliver'),
          })
        : await client.getAssessment(refBuilt.request)
      if (!isCurrentEpoch(epoch)) return
      const deliveryDto = projectDeliveredAssessmentDto(
        rawAssessment,
        deliveredOptionsInput.value,
        stimulusTitle.value,
      )
      if (deliveryDto.status === 'disabled') {
        wipeHydratedState('access_denied', 'disabled')
        return
      }
      if (deliveryDto.status === 'unavailable') {
        clearPhaseFLocalDraftsForOpportunity(id)
        unavailableReason.value = deliveryDto.reasonCode
        return
      }

      // Sealed opportunity — hydrate canonical response work & post-seal teaching BEFORE revealing the bench
      if (stateDto.submissionId || ['submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail', 'retryable_failure', 'reconciliation_required', 'invalid'].includes(stateDto.phase)) {
        localSubmissionId.value = stateDto.submissionId
        clearPhaseFLocalDraft(buildLocalDraftStorageKey(
          deliveryDto.activity.assessmentOpportunityId,
          deliveryDto.activity.deliveryGrantId,
          deliveryDto.activity.identity.promptDigest,
        ))
        clearPhaseFLocalDraftsForOpportunity(deliveryDto.activity.assessmentOpportunityId)
        await reconcileSealedState(epoch, { allowScoreReconcile: true })
        if (!isCurrentEpoch(epoch)) return
        deliveredActivity.value = deliveryDto.activity
      }
      else {
        deliveredActivity.value = deliveryDto.activity
        hydrateDraftForDeliveredActivity(deliveryDto.activity)
      }

      loading.value = false
      await nextTick()
      if (!isCurrentEpoch(epoch)) return
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentEpoch(epoch)) return
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
        return
      }
      unavailableReason.value = 'unavailable'
    }
    finally {
      if (isCurrentEpoch(epoch)) {
        loading.value = false
      }
    }
  }

  function selectOption(optionId: string): void {
    if (controlsDisabled.value || isSealed.value) return
    const activity = deliveredActivity.value
    if (!activity || activity.format !== 'keyed') return
    if (!activity.options.some(opt => opt.optionId === optionId)) return
    selectedOptionId.value = optionId
    validationError.value = null
    submitFailure.value = null
    persistCurrentDraft()
  }

  function clearSelection(): void {
    if (controlsDisabled.value || isSealed.value) return
    const activity = deliveredActivity.value
    if (!activity) return
    if (activity.format === 'keyed') {
      selectedOptionId.value = null
      announce('Selection cleared.')
    }
    else {
      numericInput.value = ''
      announce('Number cleared.')
    }
    validationError.value = null
    submitFailure.value = null
    persistCurrentDraft()
  }

  function updateNumericInput(value: string): void {
    if (controlsDisabled.value || isSealed.value) return
    const activity = deliveredActivity.value
    if (!activity || activity.format !== 'numeric') return
    numericInput.value = value
    submitFailure.value = null
    if (validationError.value) {
      const check = validatePhaseFNumericInput(value, activity.unit)
      if (check.valid) validationError.value = null
    }
    persistCurrentDraft()
  }

  async function submitAnswer(): Promise<{ readonly ok: boolean, readonly reason: string }> {
    if (checkingAccess.value || !isEnabled.value || accessDenied.value) {
      return { ok: false, reason: 'blocked' }
    }
    if (busy.value || submitting.value || loading.value || isSealed.value) {
      return { ok: false, reason: 'busy_or_sealed' }
    }
    const activity = deliveredActivity.value
    const state = assessmentState.value
    if (!activity || !state) {
      return { ok: false, reason: 'unavailable' }
    }

    // Strict pre-network validation (G-02 pre-DB short-circuit)
    let payload: LearnResponsePayload
    if (activity.format === 'keyed') {
      const check = validatePhaseFKeyedSelection(selectedOptionId.value, activity.options)
      if (!check.valid) {
        validationError.value = check.message
        announce(check.message)
        return { ok: false, reason: 'validation' }
      }
      payload = check.payload
    }
    else {
      const check = validatePhaseFNumericInput(numericInput.value, activity.unit)
      if (!check.valid) {
        validationError.value = check.message
        announce(check.message)
        return { ok: false, reason: 'validation' }
      }
      payload = check.payload
    }

    validationError.value = null

    if (!isOnline.value) {
      submitFailure.value = {
        kind: 'offline',
        title: 'You’re offline',
        detail: 'Your answer is still here on this device. Submit again when you’re back online.',
        retryable: true,
        needsRefresh: false,
      }
      announce('You are offline. Your draft stays on this device.')
      return { ok: false, reason: 'offline' }
    }

    const fingerprint = JSON.stringify([activity.assessmentOpportunityId, responseSlotId.value, state.revision, payload])
    if (submitKeyRecord?.fingerprint !== fingerprint) {
      submitKeyRecord = {
        fingerprint,
        key: createPhaseFIdempotencyKey('phase-f-submit'),
      }
    }

    const reqBuilt = buildAcceptResponseRequest({
      target: resolveResponseTarget(activity.assessmentOpportunityId),
      expectedRevision: state.revision,
      idempotencyKey: submitKeyRecord.key,
      payload,
    })
    if (!reqBuilt.ok) {
      validationError.value = 'Could not prepare this response for submission.'
      return { ok: false, reason: 'invalid_request' }
    }

    const epoch = controllerEpoch
    busy.value = true
    submitting.value = true
    submitFailure.value = null

    try {
      const rawReceipt = await client.acceptResponse(reqBuilt.request)
      if (!isCurrentEpoch(epoch)) return { ok: false, reason: 'stale_epoch' }

      const receipt = projectResponseReceiptDto(rawReceipt)
      if (!receipt) {
        submitFailure.value = {
          kind: 'network',
          title: 'Your answer wasn’t confirmed yet',
          detail: 'Your draft is still here on this device. Try submitting again.',
          retryable: true,
          needsRefresh: false,
        }
        return { ok: false, reason: 'invalid_receipt' }
      }

      if (receipt.kind === 'retryable') {
        submitFailure.value = classifyPhaseFSubmitRejection(receipt.reasonCode)
        announce(submitFailure.value.title)
        return { ok: false, reason: 'retryable' }
      }

      if (receipt.kind === 'rejected') {
        if (receipt.reasonCode === 'disabled' || receipt.reasonCode === 'unauthorized') {
          wipeHydratedState('access_denied', receipt.reasonCode)
          return { ok: false, reason: receipt.reasonCode }
        }
        if (receipt.reasonCode === 'already_accepted') {
          clearPhaseFLocalDraft(currentDraftStorageKey)
          submitKeyRecord = null
          alreadySubmittedGate.value = true
          await reconcileSealedState(epoch, { allowScoreReconcile: true })
          if (!isCurrentEpoch(epoch)) return { ok: false, reason: 'stale_epoch' }
          announce('This activity was already submitted.')
          return { ok: false, reason: 'already_accepted' }
        }
        if (receipt.reasonCode === 'outside_window' || receipt.reasonCode === 'evidence_unavailable') {
          submitKeyRecord = null
          unavailableReason.value = receipt.reasonCode
          announce('This activity is no longer available.')
          return { ok: false, reason: receipt.reasonCode }
        }
        if (receipt.reasonCode !== 'verification_incomplete') {
          submitKeyRecord = null
        }
        submitFailure.value = classifyPhaseFSubmitRejection(receipt.reasonCode)
        announce(submitFailure.value.title)
        return { ok: false, reason: receipt.reasonCode }
      }

      // Accepted and sealed on server
      clearPhaseFLocalDraft(currentDraftStorageKey)
      submitKeyRecord = null
      resumedFromDraft.value = false
      localSubmissionId.value = receipt.submissionId
      localAcceptedAt.value = receipt.acceptedAt
      localSealedBody.value = Object.freeze({ bodyAvailability: 'available', payload })
      assessmentState.value = Object.freeze({
        ...state,
        revision: receipt.revision,
        phase: 'submitted_sealed',
        submissionId: receipt.submissionId,
        capabilities: Object.freeze({
          ...state.capabilities,
          canDeliver: false,
          canSubmit: false,
        }),
      })
      announce('Answer saved and locked. Getting your result.')

      await nextTick()
      if (!isCurrentEpoch(epoch)) return { ok: false, reason: 'stale_epoch' }

      await executeScoring(receipt.submissionId, epoch, { reconcileAfter: true })
      if (!isCurrentEpoch(epoch)) return { ok: false, reason: 'stale_epoch' }
      submitting.value = false
      busy.value = false
      return { ok: true, reason: 'accepted' }
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentEpoch(epoch)) return { ok: false, reason: 'stale_epoch' }
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
        return { ok: false, reason: 'access_denied' }
      }
      submitFailure.value = {
        kind: 'network',
        title: 'Your answer wasn’t submitted',
        detail: 'Your draft is still here on this device. Try submitting again.',
        retryable: true,
        needsRefresh: false,
      }
      announce('Your answer was not submitted. Try again.')
      return { ok: false, reason: 'network_error' }
    }
    finally {
      if (isCurrentEpoch(epoch)) {
        submitting.value = false
        busy.value = false
      }
    }
  }

  async function retryScoring(): Promise<void> {
    if (checkingAccess.value || !isEnabled.value || accessDenied.value || busy.value || retryingScore.value) return
    const submissionId = effectiveSubmissionId.value
    if (!submissionId) return
    if (!isOnline.value) {
      retryableScoring.value = {
        kind: 'network',
        title: 'You’re offline',
        detail: 'Your sealed answer is safe on the server. Try scoring again once you’re back online.',
        ctaLabel: 'Check result again',
      }
      return
    }

    const epoch = controllerEpoch
    pollAttempts = 0
    busy.value = true
    retryingScore.value = true
    announce('Retrying scoring on your saved answer.')

    try {
      await executeScoring(submissionId, epoch, { reconcileAfter: true })
      if (!isCurrentEpoch(epoch)) return
      retryingScore.value = false
      busy.value = false
      await nextTick()
      if (!isCurrentEpoch(epoch)) return
    }
    finally {
      if (isCurrentEpoch(epoch)) {
        retryingScore.value = false
        busy.value = false
      }
    }
  }

  async function openScoredResult(): Promise<void> {
    if (checkingAccess.value || !isEnabled.value || accessDenied.value) return
    const epoch = controllerEpoch
    alreadySubmittedGate.value = false
    if (!effectiveOutcome.value) {
      await reconcileSealedState(epoch, { allowScoreReconcile: true })
    }
    else if (!postSealTeaching.value) {
      await loadPostSealTeachingIfSealed(epoch)
    }
    if (!isCurrentEpoch(epoch)) return
    announce('Opened scored result.')
  }

  async function openGuidedReview(): Promise<void> {
    if (checkingAccess.value || !isEnabled.value || accessDenied.value) return
    if (opportunityMode.value === 'test_only') return
    if (!isSealed.value || !effectiveOutcome.value || effectiveOutcome.value.outcome === 'excluded_result') return

    const epoch = controllerEpoch
    guidedReviewOpen.value = true

    if (!postSealLesson.value && !lessonSuppressedNotice.value) {
      guidedReviewLoading.value = true
      try {
        await loadPostSealTeachingIfSealed(epoch)
        if (!isCurrentEpoch(epoch)) return
      }
      finally {
        if (isCurrentEpoch(epoch)) {
          guidedReviewLoading.value = false
        }
      }
    }
    if (!isCurrentEpoch(epoch)) return
    announce(postSealLesson.value ? 'Guided review opened.' : 'Guided review is not available yet.')
  }

  function suppressWithdrawnCitation(sourceRef: string): void {
    bumpCitationGeneration(sourceRef)
    const teaching = postSealTeaching.value
    const feedbackDepends = Boolean(
      teaching?.status === 'available'
      && teaching.feedback?.citations.some(cite => cite.sourceRef === sourceRef),
    )
    const lessonDepends = Boolean(
      teaching?.status === 'available'
      && teaching.lesson?.citations.some(cite => cite.sourceRef === sourceRef),
    )

    if (teaching?.status === 'available' && (feedbackDepends || lessonDepends)) {
      const nextLesson = lessonDepends ? null : teaching.lesson
      postSealTeaching.value = Object.freeze({
        ...teaching,
        feedback: feedbackDepends ? null : teaching.feedback,
        lesson: nextLesson,
        hasLesson: nextLesson !== null,
      })
    }

    if (feedbackDepends) {
      feedbackSuppressedNotice.value = 'This feedback is no longer available because a cited source was withdrawn or changed.'
    }
    if (lessonDepends) {
      lessonSuppressedNotice.value = 'This guided review is no longer available because a cited source was withdrawn or changed.'
    }

    citationStates.value = {
      ...citationStates.value,
      [sourceRef]: {
        status: 'withdrawn',
        message: 'This cited source is no longer available because it was withdrawn or changed.',
      },
    }

    if (feedbackDepends || lessonDepends) {
      expandedCitationRef.value = null
    }
    announce('A cited source was withdrawn. Dependent text has been cleared.')
  }

  async function toggleCitation(sourceRef: string): Promise<void> {
    if (checkingAccess.value || !isEnabled.value || accessDenied.value) return
    // Strictly post-seal only: never call getPostSealCitationSource before seal + scored teaching
    if (!isSealed.value) return
    const inFeedback = Boolean(postSealFeedback.value?.citations.some(cite => cite.sourceRef === sourceRef))
    const inLesson = Boolean(
      opportunityMode.value === 'standard'
      && guidedReviewOpen.value
      && postSealLesson.value?.citations.some(cite => cite.sourceRef === sourceRef),
    )
    if (!inFeedback && !inLesson) return

    if (expandedCitationRef.value === sourceRef) {
      collapseCitation(sourceRef)
      return
    }

    if (expandedCitationRef.value !== null) {
      collapseCitation(expandedCitationRef.value)
    }

    const generation = bumpCitationGeneration(sourceRef)
    expandedCitationRef.value = sourceRef

    const reqBuilt = buildPostSealCitationRequest({
      assessmentOpportunityId: opportunityId.value,
      sourceRef,
    })
    if (!reqBuilt.ok) {
      suppressWithdrawnCitation(sourceRef)
      return
    }

    const epoch = controllerEpoch
    citationStates.value = {
      ...citationStates.value,
      [sourceRef]: { status: 'loading' },
    }

    try {
      const raw = await client.getPostSealCitationSource(reqBuilt.request)
      if (!isCurrentCitationExpand(epoch, sourceRef, generation)) return
      const projected = projectPostSealCitationSourceDto(raw)

      if (projected.status === 'unavailable') {
        if (projected.reasonCode === 'disabled') {
          wipeHydratedState('access_denied', 'disabled')
          return
        }
        if (projected.reasonCode === 'verification_incomplete') {
          citationStates.value = {
            ...citationStates.value,
            [sourceRef]: { status: 'retryable', message: 'Couldn’t verify this cited source right now. Try again.' },
          }
          return
        }
        suppressWithdrawnCitation(sourceRef)
        return
      }

      citationStates.value = {
        ...citationStates.value,
        [sourceRef]: { status: 'available', claims: projected.claims },
      }
    }
    catch (cause) {
      if (isPhaseFAbortError(cause) || !isCurrentCitationExpand(epoch, sourceRef, generation)) return
      if (isAccessDeniedOrDisabledError(cause)) {
        wipeHydratedState('access_denied', 'unauthorized')
        return
      }
      citationStates.value = {
        ...citationStates.value,
        [sourceRef]: { status: 'retryable', message: 'Couldn’t load this cited source right now. Try again.' },
      }
    }
  }

  async function retryCitation(sourceRef: string): Promise<void> {
    collapseCitation(sourceRef)
    await toggleCitation(sourceRef)
  }

  // Flag flip / access / opportunity identity watchers (G-01, G-08)
  watch(
    isEnabled,
    (enabledNow) => {
      if (!enabledNow) {
        wipeHydratedState('disabled', 'disabled')
      }
      else if (!checkingAccess.value) {
        void hydrate()
      }
    },
    { flush: 'sync' },
  )

  watch(
    [opportunityId, responseSlotId, checkingAccess],
    ([nextId, nextSlotId, isChecking], prev) => {
      const prevId = prev?.[0]
      const prevSlotId = prev?.[1]
      if (prev !== undefined && (nextId !== prevId || nextSlotId !== prevSlotId)) {
        wipeHydratedState('reset', null, prevId ?? null)
      }
      if (isChecking) {
        nextEpoch()
        loading.value = false
        busy.value = false
        submitting.value = false
        retryingScore.value = false
        return
      }
      if (!isEnabled.value) {
        wipeHydratedState('disabled', 'disabled')
        return
      }
      void hydrate()
    },
    { immediate: true, flush: 'sync' },
  )

  onScopeDispose(() => {
    disposed = true
    nextEpoch()
  })

  return {
    viewState,
    loading,
    busy,
    submitting,
    retryingScore,
    checkingAccess,
    isOnline,
    isEnabled,
    accessDenied,
    accessDeniedReason,
    unavailableReason,
    unavailableCopy,
    opportunityMode,
    assessmentState,
    deliveredActivity,
    responseWork,
    effectiveSubmissionId,
    effectiveOutcome,
    isSealed,
    sealedTimestampLabel,
    sealedAnswerDisplay,
    selectedOptionId,
    selectedChoiceSummary,
    numericInput,
    numericLiveEcho,
    resumedFromDraft,
    validationError,
    submitFailure,
    retryableScoring,
    postSealTeaching,
    postSealFeedback,
    postSealLesson,
    feedbackSuppressedNotice,
    lessonSuppressedNotice,
    guidedReviewOpen,
    guidedReviewLoading,
    feedbackPublishing,
    expandedCitationRef,
    citationStates,
    nextStepCopy,
    controlsDisabled,
    liveAnnouncement,
    hydrate,
    selectOption,
    clearSelection,
    updateNumericInput,
    submitAnswer,
    retryScoring,
    openScoredResult,
    openGuidedReview,
    toggleCitation,
    retryCitation,
    wipeHydratedState,
    getControllerEpoch: () => controllerEpoch,
  }
}
