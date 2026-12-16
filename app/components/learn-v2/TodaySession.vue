<script setup lang="ts">
import { useTeachingQuery } from '~/composables/useTeachingQuery'
import { useTreatmentTeachingQuery } from '~/composables/useTreatmentTeachingQuery'
import { assessmentAddress, studySessionAssistanceArgs } from '~/utils/learn-session-requests'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

import { computed, defineComponent, h, nextTick, onBeforeUnmount, ref, useSlots, watch, type Component, type ComputedRef, type Ref } from 'vue'
import { ArrowLeft, BookOpenCheck, ChevronRight, CircleCheck, Eye, Lightbulb, Lock, ShieldCheck } from '@lucide/vue'
import LearnV2SessionFlowPlayer from '~/components/learn-v2/SessionFlowPlayer.vue'
import {
  InSessionTutorEntry,
  LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED,
} from '~/lib/learn-m2-in-session-tutor-entry'
import {
  LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED,
  PhaseFGradedActivityEntry,
} from '~/lib/learn-phase-f-graded-activity-entry'
import {
  buildFinalApplicationSubmission,
  buildOpenIndependentApplicationRequest,
  createSessionCommandKey,
  getSurfaceByRole,
  isFormativeStageSatisfied,
  parseTodayTeachingProjection,
  type LearnEnsureSessionStartedResult,
  type LearnIndependentApplicationPromptResult,
  type LearnSessionApplicationGrant,
  type LearnSessionFlowCommands,
  type LearnSessionPrerequisiteRecoveryContext,
  type LearnSessionPrerequisiteRecoverySeam,
  type LearnSessionReplacementRecoveryContext,
  type LearnSessionReplacementRecoverySeam,
  type LearnSessionScoreOutcome,
} from '~/components/learn-v2/session-flow-seams'
import type { LearnResponseReceipt } from '#shared/learn-v2-responses'
import type {
  M2TutorCheckErrorDto,
  M2TutorCheckReasoningRequest,
  M2TutorCheckResultDto,
  M2TutorIndependentPromptActivation,
} from '~/utils/learn-in-session-tutor'
import type { LearnTodayTeachingProjection } from '#shared/learn-v2-teaching-api'
import type { LearnRichCitationSelectPayload, LearnRichDeliveryReport } from '~/utils/render-learn-mermaid'
import { learnTodayCheckPointerSchema, type LearnTodayCheckPointer } from '#shared/learn-v2-today-check'
import type { Infer } from 'convex/values'
import type { LearnV2ResponseState, todayCheckPointersValidator } from '~~/convex/lib/learnV2PublicContract'
import { api } from '#convex/api'
import { getErrorMessage } from '~~/shared/errors'
import { unwrapTeachingMutationResult } from '#shared/learn-v2-teaching-mutation'
import { createSsrMutationStub } from '~/utils/convexSsrMutation'
import { useOnlineStatus } from '~/composables/useOnlineStatus'
import { isVerificationIncomplete, useVerificationRetry } from '~/composables/useVerificationRetry'
import type { LearnTodayPlanNotice } from '~/utils/learn-today-plan'
import { adaptTreatmentSessionContent, isLearnTeachingRouteUnavailableError, readTeachingContract, routeTeachingCommand, unwrapTeachingResult } from '~/utils/learn-v2-teaching-router'

type Candidate = {
  studySessionId: string
  status?: string
  assessmentPurpose?: string
  assessmentOpportunityId?: string
  sessionRevision: number
  contentRevision: number
  planRecordRevision: number
  blueprintRecordRevision: number
  objectiveTitle: string
  capability?: string
  estimatedMinutes: number
  scheduledStartAt: number
  scheduledEndAt?: number
  timezone: string
  reason: string
  masteryState?: string
  nextScheduledAt?: number
  progress: { retained: number, independent: number, total: number }
}
type TodayCheckEnvelope = Infer<typeof todayCheckPointersValidator>
type Block = { kind: string, content: string, order?: number }
type SessionContent = { revision: number, blocks: Block[], adaptivePresentation?: { purpose: string, reasonCode: string, requiredAction: { kind: 'continue', label: string }, composition: { type: 'cited_explanation', testId: string, heading: string, explanation: string } } } | null
const SAVED_UNSCORED_CODES = new Set(['scoring_pending', 'retryable_failure', 'reconciliation_required', 'invalid', 'disabled', 'unavailable', 'provider_outcome_requires_reconciliation'])
const NON_PLAYABLE_CANDIDATE_STATUSES = new Set(['blocked', 'archived', 'cancelled', 'superseded'])
const READY_NATIVE_CHECK_PHASES = new Set(['ready', 'test_open'])

function hasActiveAssessmentCheck(assessment: unknown): boolean {
  if (!assessment || typeof assessment !== 'object') return false
  const record = assessment as {
    kind?: unknown
    check?: unknown
    state?: { status?: unknown, phase?: unknown, submissionId?: unknown } | null
  }
  if (record.kind !== 'check') return false
  if (record.check) {
    const parsed = learnTodayCheckPointerSchema.safeParse(record.check)
    if (parsed.success && parsed.data.state === 'ready') return true
  }
  return Boolean(
    record.state
    && record.state.status === 'available'
    && !record.state.submissionId
    && typeof record.state.phase === 'string'
    && READY_NATIVE_CHECK_PHASES.has(record.state.phase),
  )
}

function isRawContentBlockedOrUnavailable(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false
  const status = (raw as { status?: unknown }).status
  return status === 'blocked' || status === 'unavailable'
}
type SubmitResult =
  | Feedback & { status: 'completed' }
  | { status: 'in_progress' }
  | { status: 'denied' | 'blocked' | 'invalid', code: string, retryable: boolean }
type Feedback = {
  scorePercent?: number
  state?: string
  nextReviewAt?: number | null
  replayed?: boolean
  feedback?: { misconceptionFeedback: Array<{ tag: string, message: string }> }
}

const {
  candidate,
  checkPointers = null,
  checkLock = null,
  nativeCheckActive = null,
  planNotice = null,
  teachingProjection = null,
  flowCommands = null,
  initialApplicationGrant = null,
  initialAssistanceState = 'unassisted',
  teachingEpochId = null,
  forbiddenLinkOrigins = [],
  plainTextFallbackOnly = false,
  prerequisiteRecovery = null,
  replacementRecovery = null,
  inSessionTutorEnabled = null,
  inSessionTutorComponent = null,
  phaseFGradedActivity = null,
} = defineProps<{
  candidate: Candidate
  checkPointers?: TodayCheckEnvelope | null
  checkLock?: LearnTodayCheckPointer | null
  nativeCheckActive?: boolean | null
  planNotice?: LearnTodayPlanNotice | null
  teachingProjection?: LearnTodayTeachingProjection | null
  flowCommands?: LearnSessionFlowCommands | null
  initialApplicationGrant?: LearnSessionApplicationGrant | null
  initialAssistanceState?: 'unassisted' | 'assisted' | 'unknown'
  teachingEpochId?: string | null
  forbiddenLinkOrigins?: readonly string[]
  plainTextFallbackOnly?: boolean
  prerequisiteRecovery?: LearnSessionPrerequisiteRecoverySeam | null
  replacementRecovery?: LearnSessionReplacementRecoverySeam | null
  inSessionTutorEnabled?: boolean | null
  inSessionTutorComponent?: Component | null
  phaseFGradedActivity?: {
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
    readonly deliveredOptions?: ReadonlyArray<{ optionId: string, text: string }> | null
    readonly client?: Record<string, unknown>
    readonly component?: Component | null
  } | null
}>()
const emit = defineEmits<{
  leave: []
  started: []
  completed: []
  continueNext: []
  citationSelect: [payload: LearnRichCitationSelectPayload]
  deliveryChange: [report: LearnRichDeliveryReport]
}>()
const slots = useSlots()
const { isOnline } = useOnlineStatus()

// Treatment accounts send session commands to the versioned registrations; the
// contract is read at call time so a late access resolution never misroutes.
const { checkingAccess, treatmentContract } = typeof useLearnV2Access === 'function'
  ? useLearnV2Access()
  : { checkingAccess: ref(false), treatmentContract: ref(null) }
const treatment = computed(() => readTeachingContract(treatmentContract))
function tryUseConvex() {
  if (!import.meta.client) return null
  try {
    return useConvex()
  }
  catch {
    return null
  }
}
const convexClient = tryUseConvex()
const ordinaryStart = import.meta.client ? useConvexMutation(api.learnV2SessionContent.startStudySession) : { mutate: async () => ({}) }
const ordinaryMeaningfulStart = import.meta.client ? useConvexMutation(api.learnV2SessionContent.recordMeaningfulActivityStarted) : { mutate: async () => ({}) }
const ordinaryAssistance = import.meta.client ? useConvexMutation(api.learnV2Mastery.recordAssistanceUse) : createSsrMutationStub<typeof api.learnV2Mastery.recordAssistanceUse>()
const ordinarySubmit = import.meta.client ? useConvexAction(api.learnV2Mastery.submitMasteryAttempt) : { mutate: async () => ({}) }
const ordinaryOpenApplication = import.meta.client ? useConvexMutation(api.learnV2Mastery.openIndependentApplication) : { mutate: async () => null }
const ordinaryAcceptMasterySubmission = import.meta.client ? useConvexMutation(api.learnV2Mastery.acceptMasterySubmission) : { mutate: async () => null }
const ordinaryScoreMasterySubmission = import.meta.client ? useConvexAction(api.learnV2Mastery.scoreMasterySubmission) : { mutate: async () => null }
const treatmentStart = import.meta.client ? useConvexMutation(api.learnV2Teaching.startStudySession) : { mutate: async () => ({}) }
const treatmentMeaningfulStart = import.meta.client ? useConvexMutation(api.learnV2Teaching.recordMeaningfulActivityStarted) : { mutate: async () => ({}) }
const treatmentAssistance = import.meta.client ? useConvexMutation(api.learnV2Teaching.recordAssistanceUse) : { mutate: async () => ({}) }
const treatmentSubmit = import.meta.client ? useConvexAction(api.learnV2Teaching.submitMasteryAttempt) : { mutate: async () => ({}) }
const treatmentOpenApplication = import.meta.client ? useConvexMutation(api.learnV2Teaching.openIndependentApplication) : { mutate: async () => null }
const treatmentGrantDelivery = import.meta.client ? useConvexMutation(api.learnV2Teaching.grantAssessmentDelivery) : { mutate: async () => null }
const treatmentAcceptMasterySubmission = import.meta.client ? useConvexMutation(api.learnV2Teaching.acceptMasterySubmission) : { mutate: async () => null }
const treatmentScoreMasterySubmission = import.meta.client ? useConvexAction(api.learnV2Teaching.scoreMasterySubmission) : { mutate: async () => null }
type StartArgs = { studySessionId: never, expectedSessionRevision: number, expectedContentRevision: number, idempotencyKey: string, assessmentOpportunityId?: unknown }
type SubmitArgs = { studySessionId: never, expectedSessionRevision: number, expectedContentRevision: number, expectedPlanRecordRevision: number, expectedBlueprintRecordRevision: number, response: string, confidence: number, idempotencyKey: string, assessmentOpportunityId?: unknown }
const startMutation = { mutate: routeTeachingCommand(treatment,
  (args: StartArgs) => ordinaryStart.mutate(args as never) as Promise<unknown>,
  ({ contract, studySessionId, expectedSessionRevision, expectedContentRevision, idempotencyKey }) => treatmentStart.mutate({ contract, studySessionId, expectedSessionRevision, expectedContentRevision, idempotencyKey } as never),
  'result') }
const meaningfulStartMutation = { mutate: routeTeachingCommand(treatment,
  (args: { studySessionId: never, expectedContentRevision: number }) => ordinaryMeaningfulStart.mutate(args as never) as Promise<unknown>,
  args => treatmentMeaningfulStart.mutate(args as never),
  'result') }
const assistanceMutation = { mutate: routeTeachingCommand(treatment,
  (args: ReturnType<typeof studySessionAssistanceArgs>) => ordinaryAssistance.mutate(args),
  ({ contract, studySessionId, expectedSessionRevision, kind }) => treatmentAssistance.mutate({ contract, studySessionId, expectedSessionRevision, kind } as never),
  'result') }
const submitMutation = { mutate: routeTeachingCommand(treatment,
  (args: SubmitArgs) => ordinarySubmit.mutate(args as never) as Promise<unknown>,
  ({ assessmentOpportunityId: opportunityId, ...args }) => {
    if (opportunityId !== undefined) {
      throw new Error('Opportunity-bound submissions must use acceptMasterySubmission and scoreMasterySubmission')
    }
    return treatmentSubmit.mutate(args as never)
  },
  'attempt') }

const started = ref(candidate.status === 'in_progress' || candidate.status === 'completed')
const sessionRevision = ref(candidate.sessionRevision)
const contentRevision = ref(candidate.contentRevision)
const grantedAssessmentId = ref<string | null>(initialApplicationGrant?.assessmentOpportunityId ?? null)
const grantedAssessmentRevision = ref<number | null>(initialApplicationGrant?.revision ?? null)
const grantedDeliveryId = ref<string | null>(initialApplicationGrant?.deliveryGrantId ?? null)
const assessmentOpportunityId = computed(() =>
  grantedAssessmentId.value
  ?? initialApplicationGrant?.assessmentOpportunityId
  ?? candidate.assessmentOpportunityId,
)
const phase = ref<'start' | 'retrieval' | 'prediction' | 'teaching' | 'fading' | 'transfer' | 'confidence' | 'feedback' | 'next_review'>('start')
const prediction = ref('')
const fadedResponse = ref('')
const transferResponse = ref('')
const teachBack = ref('')
const confidence = ref<number | null>(null)
const hint = ref<string | null>(null)
const reveal = ref<string | null>(null)
const busy = ref(false)
const error = ref<string | null>(null)
const notice = ref('')
const feedback = ref<Feedback | null>(null)
const scorePending = ref(false)
const startKey = ref<string | null>(null)
const submitKey = ref<string | null>(null)
const submitRetry = useVerificationRetry(isOnline)
let unwrittenSubmitPayload: string | null = null
const tutorCheckPending = ref(false)
const tutorCheckResult = shallowRef<M2TutorCheckResultDto | null>(null)
const tutorCheckError = shallowRef<M2TutorCheckErrorDto | null>(null)
const tutorCheckKey = ref<string | null>(null)
const tutorOpportunitySubmissionId = ref<string | null>(null)
const tutorOpportunityScoreKey = ref<string | null>(null)
let tutorCheckUnwrittenPayload: string | null = null
let tutorCheckGeneration = 0
const tutorLoadedFreshPrompt = ref<string | null>(null)
const tutorLoadedFreshPromptOppId = ref<string | null>(null)
const tutorIndependentPromptActivation = shallowRef<M2TutorIndependentPromptActivation | null>(null)
let tutorIndependentPromptActivationSeq = 0
const tutorFreshPromptCache = ref<{ sessionId: string, handoffToken: string, attemptCycle: number, prompt: string } | null>(null)
const tutorLastDeliveredFreshPrompt = ref<string | null>(null)
const tutorLastDeliveredHandoffKey = ref<string | null>(null)
const tutorOpenCasePendingCommand = ref<{ handoffKey: string, key: string, expectedSessionRevision: number } | null>(null)
let tutorFreshPromptGeneration = 0
let phaseDStartPromise: Promise<LearnEnsureSessionStartedResult> | null = null
let phaseDStartSessionId: string | null = null
let isUnmounted = false
watch(() => candidate.studySessionId, () => {
  started.value = candidate.status === 'in_progress' || candidate.status === 'completed'
  sessionRevision.value = candidate.sessionRevision
  contentRevision.value = candidate.contentRevision
  grantedAssessmentId.value = initialApplicationGrant?.assessmentOpportunityId ?? null
  grantedAssessmentRevision.value = initialApplicationGrant?.revision ?? null
  grantedDeliveryId.value = initialApplicationGrant?.deliveryGrantId ?? null
  startKey.value = null
  phaseDStartPromise = null
  phaseDStartSessionId = null
  submitRetry.cancel()
  submitKey.value = null
  unwrittenSubmitPayload = null
  tutorCheckGeneration += 1
  if (tutorCheckPending.value) busy.value = false
  tutorCheckPending.value = false
  tutorCheckResult.value = null
  tutorCheckError.value = null
  tutorCheckKey.value = null
  tutorOpportunitySubmissionId.value = null
  tutorOpportunityScoreKey.value = null
  tutorCheckUnwrittenPayload = null
  tutorFreshPromptGeneration += 1
  tutorLoadedFreshPrompt.value = null
  tutorLoadedFreshPromptOppId.value = null
  tutorIndependentPromptActivation.value = null
  tutorFreshPromptCache.value = null
  tutorLastDeliveredFreshPrompt.value = null
  tutorLastDeliveredHandoffKey.value = null
  tutorOpenCasePendingCommand.value = null
  nativeStartCheckActive.value = false
})
watch(() => candidate.status, (status) => {
  if (status === 'in_progress' || status === 'completed') {
    started.value = true
  }
})
watch(() => candidate.sessionRevision, (rev) => {
  sessionRevision.value = Math.max(sessionRevision.value, rev)
})
watch(() => candidate.contentRevision, (rev) => {
  contentRevision.value = Math.max(contentRevision.value, rev)
})
const reduceMotion = ref(false)
const enhancedContrast = ref(false)
const hideTimeGuidance = ref(false)
const meaningfulStartRecorded = ref(false)
const meaningfulStartPending = ref(false)
const meaningfulStartRetryTick = ref(0)
const adaptiveActionElement = ref<HTMLButtonElement | null>(null)
const meaningfulStartOperableSeen = ref(false)
const startLock = shallowRef<LearnTodayCheckPointer | null>(null)
const nativeStartCheckActive = ref(false)
let authoritativeVersion = 0
watch(() => [checkPointers, checkLock], () => {
  authoritativeVersion++
  startLock.value = null
})
const lessonLock = computed(() => started.value ? null : startLock.value ?? checkLock)
const checkLists = computed(() => checkPointers || lessonLock.value ? [lessonLock.value] : [])
const listedChecks = shallowRef<LearnTodayCheckPointer[]>([])
const lockHeader = computed(() => lessonLock.value ? listedChecks.value.find(check => check.reference === lessonLock.value!.reference) ?? lessonLock.value : null)
const lockHeaders = computed(() => lockHeader.value ? [lockHeader.value] : [])
const planNotices = computed(() => planNotice && !started.value ? [planNotice] : [])
watch(() => checkLists.value.length, (length) => { if (!length) listedChecks.value = [] })
const planContext = computed(() => checkLists.value.length && (lessonLock.value || listedChecks.value.some(check => check.state === 'ready')) ? 'check' as const : 'session' as const)
let meaningfulStartRetryAttempt = 0
let meaningfulStartRetryTimer: ReturnType<typeof setTimeout> | undefined
let meaningfulStartDisposed = false
let meaningfulStartTerminal = false

function makeKey(prefix: string) {
  return createSessionCommandKey(prefix)
}

const DELAYED_ASSESSMENT_PURPOSES = new Set(['retained_transfer', 'measurement_delayed', 'measurement_cold'])
const isLockedAssessmentPurpose = computed(() =>
  typeof candidate.assessmentPurpose === 'string' && DELAYED_ASSESSMENT_PURPOSES.has(candidate.assessmentPurpose),
)
const isTreatmentDelayedCheck = computed(() => Boolean(
  treatment.value
  && assessmentOpportunityId.value
  && isLockedAssessmentPurpose.value,
))
const delayedLoading = ref(false)
const delayedPrompt = ref<string | null>(null)
const delayedStimulus = ref<string | null>(null)
const delayedInstructions = ref<string | null>(null)
const delayedExpectedRevision = ref<number | null>(null)
const delayedSubmissionId = ref<string | null>(null)
const delayedError = ref<string | null>(null)
const delayedDeliveryKey = ref<string | null>(null)
const delayedSubmitKey = ref<string | null>(null)
const delayedScoreKey = ref<string | null>(null)
let delayedGeneration = 0

function resetDelayedAssessmentState() {
  delayedGeneration += 1
  delayedLoading.value = false
  delayedPrompt.value = null
  delayedStimulus.value = null
  delayedInstructions.value = null
  delayedExpectedRevision.value = null
  delayedSubmissionId.value = null
  delayedError.value = null
  delayedDeliveryKey.value = null
  delayedSubmitKey.value = null
  delayedScoreKey.value = null
}

const treatmentContentEnabled = computed(() => started.value && !!treatment.value && !isTreatmentDelayedCheck.value)
const ordinaryContentQuery = import.meta.client
  ? useTeachingQuery(api.learnV2SessionContent.getSessionContent, () => ({ studySessionId: candidate.studySessionId as never, ...assessmentAddress(assessmentOpportunityId.value) }), { enabled: computed(() => started.value && !treatment.value) })
  : { data: ref<SessionContent>(null), pending: ref(false), status: ref<'idle' | 'pending' | 'success' | 'error'>('idle'), failure: computed(() => null), refresh: async () => {} }
const treatmentContentQuery = import.meta.client
  ? useTreatmentTeachingQuery(api.learnV2Teaching.getSessionContent, () => ({ contract: treatment.value ?? 'learn-v2.teaching.v1' as const, studySessionId: candidate.studySessionId as never }), { enabled: treatmentContentEnabled })
  : { data: ref<unknown>(null), pending: ref(false), status: ref<'idle' | 'pending' | 'success' | 'error'>('idle'), failure: computed(() => null), refresh: async () => {} }
const activeContentQuery = () => treatment.value ? treatmentContentQuery : ordinaryContentQuery
const contentQuery = {
  data: computed(() => (treatment.value
    ? (treatmentContentEnabled.value ? adaptTreatmentSessionContent(treatmentContentQuery.data?.value) : undefined)
    : ordinaryContentQuery.data?.value) as SessionContent | undefined),
  pending: computed(() => Boolean(activeContentQuery().pending?.value)),
  status: computed(() => activeContentQuery().status?.value),
  failure: computed(() => activeContentQuery().failure.value),
  refresh: () => activeContentQuery().refresh(),
}
const contentFailure = computed(() => contentQuery.failure.value)
const contentPaused = computed(() => contentFailure.value && !contentFailure.value.retryable ? contentFailure.value : null)
const contentRevoked = computed(() => contentFailure.value?.revoked === true)
let contentGeneration = 0
onScopeDispose(() => { if (LEARN_MEASUREMENT_CAPABILITIES.responses) contentGeneration++ })
watch(contentRevoked, (revoked) => {
  if (!revoked) return
  contentGeneration++
  submitRetry.cancel()
  hint.value = null
  reveal.value = null
  tutorCheckGeneration += 1
  if (tutorCheckPending.value) busy.value = false
  tutorCheckPending.value = false
  tutorCheckResult.value = null
  tutorCheckError.value = null
  tutorOpportunitySubmissionId.value = null
  tutorOpportunityScoreKey.value = null
  tutorFreshPromptGeneration += 1
  tutorLoadedFreshPrompt.value = null
  tutorLoadedFreshPromptOppId.value = null
  tutorIndependentPromptActivation.value = null
  if (feedback.value?.feedback) feedback.value = { ...feedback.value, feedback: undefined }
}, { flush: 'sync' })

const retainedQueryProjection = shallowRef<{
  studySessionId: string
  projection: LearnTodayTeachingProjection
} | null>(null)
const candidateNonPlayable = computed(() =>
  typeof candidate.status === 'string' && NON_PLAYABLE_CANDIDATE_STATUSES.has(candidate.status),
)
const queryTodayProjection = computed<LearnTodayTeachingProjection | null>(() => {
  const parsed = parseTodayTeachingProjection(contentQuery.data?.value)
  if (!parsed) return null
  if (parsed.studySessionId !== null && parsed.studySessionId !== candidate.studySessionId) return null
  return parsed
})
const propTodayProjection = computed<LearnTodayTeachingProjection | null>(() => {
  const parsed = parseTodayTeachingProjection(teachingProjection)
  if (!parsed) return null
  if (parsed.studySessionId !== null && parsed.studySessionId !== candidate.studySessionId) return null
  return parsed
})
const contentEnvelopeBlocked = computed(() =>
  started.value && !queryTodayProjection.value && isRawContentBlockedOrUnavailable(contentQuery.data?.value),
)
const contentQueryPending = computed(() =>
  Boolean(contentQuery.pending?.value) || contentQuery.status?.value === 'pending',
)
const contentQuerySettledNull = computed(() =>
  started.value
  && !contentQueryPending.value
  && contentQuery.data?.value === null
  && contentQuery.status?.value === 'success',
)
const projectionHardRevoked = computed(() =>
  contentRevoked.value || contentEnvelopeBlocked.value || candidateNonPlayable.value,
)
watch(
  projectionHardRevoked,
  (revoked) => {
    if (!revoked) return
    retainedQueryProjection.value = null
    tutorCheckGeneration += 1
    if (tutorCheckPending.value) busy.value = false
    tutorCheckPending.value = false
    tutorCheckResult.value = null
    tutorCheckError.value = null
    tutorOpportunitySubmissionId.value = null
    tutorOpportunityScoreKey.value = null
    tutorFreshPromptGeneration += 1
    tutorLoadedFreshPrompt.value = null
    tutorLoadedFreshPromptOppId.value = null
    tutorIndependentPromptActivation.value = null
    tutorFreshPromptCache.value = null
    tutorLastDeliveredFreshPrompt.value = null
    tutorLastDeliveredHandoffKey.value = null
    tutorOpenCasePendingCommand.value = null
  },
  { immediate: true, flush: 'sync' },
)
watch(
  () => candidate.studySessionId,
  (studySessionId) => {
    if (retainedQueryProjection.value?.studySessionId !== studySessionId) {
      retainedQueryProjection.value = null
    }
    const nextQuery = queryTodayProjection.value
    if (nextQuery && !projectionHardRevoked.value) {
      retainedQueryProjection.value = { studySessionId, projection: nextQuery }
    }
  },
  { flush: 'sync' },
)
watch(
  [
    queryTodayProjection,
    () => contentQuery.data?.value,
    contentQueryPending,
    contentQuerySettledNull,
    projectionHardRevoked,
  ],
  ([nextQuery, rawData, isPending, isSettledNull, isHardRevoked]) => {
    if (isHardRevoked) {
      retainedQueryProjection.value = null
      return
    }
    if (nextQuery) {
      retainedQueryProjection.value = { studySessionId: candidate.studySessionId, projection: nextQuery }
      return
    }
    if (isSettledNull) {
      retainedQueryProjection.value = null
      return
    }
    if (
      !isPending
      && rawData !== undefined
      && contentQuery.status?.value !== 'idle'
      && contentQuery.status?.value !== 'error'
    ) {
      retainedQueryProjection.value = null
    }
  },
  { immediate: true, flush: 'sync' },
)

const resolvedTodayProjection = computed<LearnTodayTeachingProjection | null>(() => {
  if (projectionHardRevoked.value) return null
  if (queryTodayProjection.value) return queryTodayProjection.value
  if (contentQuerySettledNull.value) return null
  const retained = retainedQueryProjection.value
  if (
    retained
    && retained.studySessionId === candidate.studySessionId
    && (
      contentQueryPending.value
      || (contentQuery.status?.value === 'error' && !contentRevoked.value)
    )
  ) {
    return retained.projection
  }
  return propTodayProjection.value
})
const hasActiveCanvasCheck = computed(() => Boolean(
  lessonLock.value
  || checkLock
  || startLock.value,
))
const hasActiveContentCheck = computed(() => {
  const raw = contentQuery.data?.value as { assessment?: unknown } | null | undefined
  return Boolean(raw && hasActiveAssessmentCheck(raw.assessment))
})
const hasActiveNativeCheck = computed(() => Boolean(
  nativeCheckActive === true
  || nativeStartCheckActive.value
  || hasActiveContentCheck.value,
))
const hasActiveTodayCheck = computed(() => Boolean(
  hasActiveCanvasCheck.value
  || hasActiveNativeCheck.value,
))
const phaseDSessionProjection = computed(() => {
  if (hasActiveTodayCheck.value || isTreatmentDelayedCheck.value) return null
  const proj = resolvedTodayProjection.value
  if (!proj || proj.status === 'legacy_baseline') return null
  return proj
})
function isPrerequisiteRecoveryActive() {
  return Boolean(prerequisiteRecovery?.active && (slots['prerequisite-recovery'] || prerequisiteRecovery.component))
}
function isReplacementRecoveryActive() {
  return Boolean(replacementRecovery?.active && (slots['replacement-recovery'] || replacementRecovery.component))
}
const resolvedInSessionTutorEnabled = computed(() =>
  inSessionTutorEnabled !== null ? inSessionTutorEnabled : LEARN_M2_IN_SESSION_TUTOR_ENTRY_ENABLED,
)
const resolvedInSessionTutorComponent = computed<Component | null>(() =>
  inSessionTutorComponent ?? InSessionTutorEntry,
)
const phaseDActiveTestOpen = computed(() => Boolean(
  phaseDSessionProjection.value?.status === 'available'
  && phaseDSessionProjection.value.stageState.activeTestOpen,
))
watch(
  [phaseDActiveTestOpen, hasActiveTodayCheck],
  ([activeTest, activeCheck]) => {
    if (!activeTest && !activeCheck) return
    tutorCheckGeneration += 1
    if (tutorCheckPending.value) busy.value = false
    tutorCheckPending.value = false
    tutorFreshPromptGeneration += 1
    tutorLoadedFreshPrompt.value = null
    tutorLoadedFreshPromptOppId.value = null
    tutorIndependentPromptActivation.value = null
  },
  { flush: 'sync' },
)
const phaseDPreApplicationFormativePending = computed(() => {
  const proj = phaseDSessionProjection.value
  if (!proj) return false
  if (proj.status !== 'available') return true
  if (proj.stageState.applicationSealed) return false
  if (
    proj.stageState.retrievalApplicability === 'retrieval_target_unknown'
    || proj.stageState.retrievalApplicability === 'retrieval_evidence_unavailable'
  ) {
    return true
  }
  return (
    !isFormativeStageSatisfied(proj.stageState, 'retrieval')
    || !isFormativeStageSatisfied(proj.stageState, 'prediction')
    || !isFormativeStageSatisfied(proj.stageState, 'practice')
  )
})
const phaseFCompletedOpportunityId: Ref<string | null> | null = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED
  ? ref<string | null>(null)
  : null
if (LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) {
  watch(
    () => phaseFGradedActivity?.assessmentOpportunityId ?? null,
    (nextId, prevId) => {
      if (nextId !== prevId && phaseFCompletedOpportunityId) {
        phaseFCompletedOpportunityId.value = null
      }
    },
  )
}
const resolvedPhaseFGradedActivityComponent: ComputedRef<Component | null> | null = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED
  ? computed<Component | null>(() => phaseFGradedActivity?.component ?? PhaseFGradedActivityEntry)
  : null
const showPhaseFGradedActivity: ComputedRef<boolean> | null = LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED
  ? computed(() => {
      if (!phaseFGradedActivity || !phaseFGradedActivity.enabled) return false
      const oppId = phaseFGradedActivity.assessmentOpportunityId?.trim()
      if (!oppId) return false
      if (phaseFCompletedOpportunityId?.value === oppId) return false
      if (phaseFGradedActivity.format === 'single_choice') {
        if (phaseFGradedActivity.deliveredOptions !== undefined) {
          const opts = phaseFGradedActivity.deliveredOptions
          if (!Array.isArray(opts) || opts.length < 2 || opts.length > 12) return false
          const seen = new Set<string>()
          for (const opt of opts) {
            const id = typeof opt?.optionId === 'string' ? opt.optionId.trim() : ''
            const text = typeof opt?.text === 'string' ? opt.text.trim() : ''
            if (!id || id !== opt?.optionId || id.length > 200 || !text || opt.text.length > 1000 || seen.has(id)) return false
            seen.add(id)
          }
        }
      }
      else if (phaseFGradedActivity.format !== 'numeric') {
        return false
      }
      return Boolean(
        resolvedPhaseFGradedActivityComponent?.value
        && !hasActiveCanvasCheck.value
        && !isPrerequisiteRecoveryActive()
        && !isReplacementRecoveryActive()
        && !candidateNonPlayable.value
        && !phaseDPreApplicationFormativePending.value,
      )
    })
  : null
function isPhaseFGradedActivityVisible() {
  if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) return false
  return Boolean(showPhaseFGradedActivity?.value && phaseFGradedActivity)
}
function resolvePhaseFEntryComponent() {
  if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) return null
  return resolvedPhaseFGradedActivityComponent?.value ?? null
}
function resolvePhaseFEntryProps() {
  if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED || !phaseFGradedActivity) return {}
  return {
    assessmentOpportunityId: phaseFGradedActivity.assessmentOpportunityId,
    responseSlotId: phaseFGradedActivity.responseSlotId ?? null,
    opportunityMode: phaseFGradedActivity.opportunityMode,
    enabled: phaseFGradedActivity.enabled,
    checkingAccess: checkingAccess.value,
    subjectTitle: phaseFGradedActivity.subjectTitle ?? (candidate.reason === 'today' ? 'Today’s study session' : 'Focused study session'),
    sessionTitle: phaseFGradedActivity.sessionTitle ?? candidate.objectiveTitle,
    activityTitle: phaseFGradedActivity.activityTitle ?? candidate.objectiveTitle,
    stimulusTitle: phaseFGradedActivity.stimulusTitle,
    nextTeachingTitle: phaseFGradedActivity.nextTeachingTitle ?? null,
    nextTeachingDescription: phaseFGradedActivity.nextTeachingDescription ?? null,
    deliveredOptions: phaseFGradedActivity.deliveredOptions ?? null,
    client: phaseFGradedActivity.client,
  }
}
function handlePhaseFContinueNext() {
  if (!LEARN_PHASE_F_GRADED_ACTIVITY_ENTRY_ENABLED) return
  if (phaseFCompletedOpportunityId) {
    phaseFCompletedOpportunityId.value = phaseFGradedActivity?.assessmentOpportunityId?.trim() || null
  }
  emit('continueNext')
}
const showInSessionTutor = computed(() => Boolean(
  resolvedInSessionTutorEnabled.value
  && resolvedInSessionTutorComponent.value
  && !hasActiveTodayCheck.value
  && !isTreatmentDelayedCheck.value
  && !isLockedAssessmentPurpose.value
  && !isPrerequisiteRecoveryActive()
  && !isReplacementRecoveryActive()
  && !candidateNonPlayable.value
  && !(candidate.status === 'ready' && !started.value)
  && !(started.value && !phaseDSessionProjection.value && contentQueryPending.value)
  && !phaseDActiveTestOpen.value
  && !phaseDPreApplicationFormativePending.value,
))
watch(
  showInSessionTutor,
  (visible) => {
    if (!visible) tutorIndependentPromptActivation.value = null
  },
  { flush: 'sync' },
)
const prerequisiteRecoveryContext = computed<LearnSessionPrerequisiteRecoveryContext>(() => ({
  host: 'today',
  studySessionId: candidate.studySessionId,
  sessionRevision: sessionRevision.value,
  contentRevision: contentRevision.value,
  payload: prerequisiteRecovery?.payload ?? null,
  onRetry: () => { void contentQuery.refresh() },
  onLeave: () => emit('leave'),
}))
const replacementRecoveryContext = computed<LearnSessionReplacementRecoveryContext>(() => ({
  host: 'today',
  studySessionId: candidate.studySessionId,
  sessionRevision: sessionRevision.value,
  contentRevision: contentRevision.value,
  assessmentOpportunityId: assessmentOpportunityId.value ?? null,
  submissionId: phaseDSessionProjection.value?.status === 'available'
    ? (phaseDSessionProjection.value.stageState.applicationSubmissionId ?? null)
    : null,
  payload: replacementRecovery?.payload ?? null,
  onResume: () => { void contentQuery.refresh() },
  onRetry: () => { void contentQuery.refresh() },
  onLeave: () => emit('leave'),
}))
const TodayLegacySectionHost = defineComponent({
  name: 'TodayLegacySectionHost',
  setup(_, { slots: frameSlots }) {
    return () => {
      const content = frameSlots.default?.() ?? []
      const children = isReplacementRecoveryActive()
        ? [
            h('div', {
              'key': 'replacement-recovery',
              'data-host-seam': 'replacement-recovery',
              'data-testid': 'learn-host-seam-replacement-recovery',
              'class': 'mb-4',
            }, (slots['replacement-recovery']
              ? slots['replacement-recovery'](replacementRecoveryContext.value)
              : (replacementRecovery?.component ? h(replacementRecovery.component, replacementRecoveryContext.value) : null)) ?? undefined),
            ...content,
          ]
        : content
      return h('section', {
        'aria-labelledby': 'today-session-title',
        'data-testid': 'learn-v2-session',
        'class': [
          'learn-v2-session mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pb-8 pt-4 sm:px-6 sm:pt-6',
          {
            'learn-v2-reduced-motion motion-reduce:transition-none': reduceMotion.value,
            'learn-v2-enhanced-contrast contrast-125': enhancedContrast.value,
          },
        ],
      }, children)
    }
  },
})
function sessionStartGuard(sessionId: string) {
  const generation = tutorCheckGeneration
  return () => isUnmounted
    || candidate.studySessionId !== sessionId
    || generation !== tutorCheckGeneration
    || projectionHardRevoked.value
    || phaseDActiveTestOpen.value
}

async function ensurePhaseDSessionStarted(): Promise<LearnEnsureSessionStartedResult> {
  if (isUnmounted) {
    return { started: false, reason: 'unmounted' }
  }
  if (candidate.status !== 'ready' || started.value) {
    return {
      started: true,
      sessionRevision: sessionRevision.value,
      contentRevision: contentRevision.value,
    }
  }
  if (checkingAccess.value) {
    return { started: false, reason: 'checking_access' }
  }
  if (!isOnline.value) {
    return { started: false, reason: 'offline' }
  }
  if (lessonLock.value) {
    return { started: false, reason: 'check_lock' }
  }
  const targetSessionId = candidate.studySessionId
  if (phaseDStartPromise && phaseDStartSessionId === targetSessionId) {
    return await phaseDStartPromise
  }
  startKey.value ??= makeKey('learn-v2-start')
  const requestedVersion = authoritativeVersion
  const dispatchedRevision = sessionRevision.value
  const isStale = sessionStartGuard(targetSessionId)
  const pending = (async (): Promise<LearnEnsureSessionStartedResult> => {
    try {
      const result = await startMutation.mutate({
        studySessionId: targetSessionId as never,
        expectedSessionRevision: dispatchedRevision,
        expectedContentRevision: contentRevision.value,
        idempotencyKey: startKey.value!,
        ...assessmentAddress(assessmentOpportunityId.value),
      }) as {
        sessionContentRevision?: number
        status?: string
        code?: string
        reasonCode?: string
        assessment?: { kind?: string, reasonCode?: string, check?: unknown, state?: { status?: unknown, phase?: unknown, submissionId?: unknown } | null }
        deliveryGrant?: { status: string, assessmentOpportunityId?: string } | null
      } | null
      if (isUnmounted) {
        return { started: false, reason: 'unmounted' }
      }
      if (isStale()) {
        return { started: false, reason: 'session_changed' }
      }
      const lock = result ? canvasLock(result) : null
      if (lock) {
        startKey.value = null
        if (requestedVersion === authoritativeVersion) {
          startLock.value = lock
          notice.value = 'Your check comes first. Today’s session opens after your check.'
        }
        return { started: false, reason: 'check_lock' }
      }
      if (result?.status === 'assessment' && hasActiveAssessmentCheck(result.assessment)) {
        nativeStartCheckActive.value = true
      }
      if (result?.status === 'blocked' || result?.status === 'unavailable' || result?.status === 'assessment') {
        startKey.value = null
        return {
          started: false,
          reason: result.reasonCode ?? result.code ?? result.assessment?.reasonCode ?? result.assessment?.kind ?? result.status,
        }
      }
      const nextSessionRevision = Math.max(sessionRevision.value, dispatchedRevision + 1)
      sessionRevision.value = nextSessionRevision
      contentRevision.value = result?.sessionContentRevision ?? contentRevision.value
      if (result?.deliveryGrant?.status === 'granted') {
        grantedAssessmentId.value = result.deliveryGrant.assessmentOpportunityId ?? null
      }
      started.value = true
      emit('started')
      return {
        started: true,
        sessionRevision: nextSessionRevision,
        contentRevision: contentRevision.value,
      }
    }
    catch {
      return { started: false, reason: 'error' }
    }
    finally {
      if (phaseDStartSessionId === targetSessionId) {
        phaseDStartPromise = null
        phaseDStartSessionId = null
      }
    }
  })()
  phaseDStartSessionId = targetSessionId
  phaseDStartPromise = pending
  return await pending
}

watch(
  [
    phaseDSessionProjection,
    () => candidate.studySessionId,
    () => candidate.status,
    started,
    checkingAccess,
    isOnline,
    lessonLock,
    () => initialApplicationGrant,
    () => prerequisiteRecovery?.active,
  ],
  ([proj, , status, hasStarted, isCheckingAccess, online, lock, initialGrant]) => {
    if (
      proj?.status === 'available'
      && status === 'ready'
      && !hasStarted
      && !isCheckingAccess
      && online
      && !lock
      && !initialGrant
      && !isPrerequisiteRecoveryActive()
      && !proj.stageState.activeTestOpen
      && !proj.stageState.applicationSealed
    ) {
      void ensurePhaseDSessionStarted()
    }
  },
  { immediate: true },
)

async function loadTreatmentDelayedAssessment() {
  const activeContract = readTeachingContract(treatmentContract)
  const oppId = assessmentOpportunityId.value
  if (!activeContract || !oppId || !convexClient || !started.value || checkingAccess.value || !isTreatmentDelayedCheck.value) return
  const gen = ++delayedGeneration
  delayedLoading.value = true
  delayedError.value = null
  try {
    const readState = async () => unwrapTeachingResult<{
      status: string
      revision?: number
      phase?: string
      submissionId?: string | null
      capabilities?: { canDeliver?: boolean, canSubmit?: boolean }
    }>(await convexClient.query(api.learnV2Teaching.getAssessmentState, {
      contract: activeContract,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: oppId as never,
      flow: 'today',
    }), 'assessmentState')
    let state = await readState()
    if (gen !== delayedGeneration || isUnmounted) return
    if (state.status !== 'available') {
      delayedError.value = 'This delayed check is not available right now. Refresh or try again.'
      return
    }
    if (state.phase === 'ready' && state.capabilities?.canDeliver && state.revision !== undefined) {
      delayedDeliveryKey.value ??= makeKey('learn-v2-delayed-deliver')
      const delivery = unwrapTeachingResult<{ status: string }>(await treatmentGrantDelivery.mutate({
        contract: activeContract,
        version: 'learn-v2.public-api.v1',
        assessmentOpportunityId: oppId as never,
        expectedRevision: state.revision,
        idempotencyKey: delayedDeliveryKey.value,
        flow: 'today',
      } as never), 'delivery')
      if (gen !== delayedGeneration || isUnmounted) return
      if (delivery.status !== 'granted') {
        delayedError.value = 'This delayed check could not be opened right now. Try again.'
        return
      }
      state = await readState()
      if (gen !== delayedGeneration || isUnmounted) return
      if (state.status !== 'available') {
        delayedError.value = 'This delayed check is not available right now. Refresh or try again.'
        return
      }
    }
    if (state.submissionId) {
      delayedSubmissionId.value = state.submissionId
      const responseState = unwrapTeachingResult<{
        status: string
        state?: string
        work?: { result?: { scorePercent?: number } | null } | null
      }>(await convexClient.query(api.learnV2Teaching.getResponseState, {
        contract: activeContract,
        target: { assessmentOpportunityId: oppId as never },
        submissionId: state.submissionId as never,
      }), 'state')
      if (gen !== delayedGeneration || isUnmounted) return
      if (responseState.status === 'available' && responseState.work?.result) {
        feedback.value = { scorePercent: responseState.work.result.scorePercent }
        scorePending.value = false
        emit('completed')
        move('feedback')
        return
      }
      if (responseState.status === 'available' && responseState.state === 'accepted') {
        scorePending.value = true
        phase.value = 'transfer'
        notice.value = 'Scoring is still in progress. Use retry to reconcile this attempt.'
        return
      }
    }
    const assessment = unwrapTeachingResult<{
      status: string
      prompt?: string
      declaredStimulus?: string | null
      instructions?: string | null
    }>(await convexClient.query(api.learnV2Teaching.getAssessment, {
      contract: activeContract,
      version: 'learn-v2.public-api.v1',
      assessmentOpportunityId: oppId as never,
      flow: 'today',
    }), 'assessment')
    if (gen !== delayedGeneration || isUnmounted) return
    if (assessment.status !== 'delivered' || !assessment.prompt) {
      delayedError.value = 'This delayed check prompt could not be loaded. Try again.'
      return
    }
    delayedPrompt.value = assessment.prompt
    delayedStimulus.value = assessment.declaredStimulus ?? null
    delayedInstructions.value = assessment.instructions ?? null
    delayedExpectedRevision.value = state.revision ?? null
    phase.value = 'transfer'
    notice.value = 'Delayed check ready.'
  }
  catch (cause) {
    if (gen !== delayedGeneration || isUnmounted) return
    delayedError.value = getErrorMessage(cause, 'Could not load this delayed check. Try again.')
  }
  finally {
    if (gen === delayedGeneration && !isUnmounted) delayedLoading.value = false
  }
}

watch(
  [isTreatmentDelayedCheck, () => candidate.studySessionId, assessmentOpportunityId],
  ([active]) => {
    resetDelayedAssessmentState()
    if (active && started.value && !checkingAccess.value) {
      void loadTreatmentDelayedAssessment()
    }
  },
  { flush: 'sync' },
)

watch(
  [started, isTreatmentDelayedCheck, checkingAccess],
  ([hasStarted, active, isChecking]) => {
    if (hasStarted && active && !isChecking && !delayedPrompt.value && !delayedLoading.value && !delayedSubmissionId.value && phase.value !== 'feedback' && phase.value !== 'next_review') {
      void loadTreatmentDelayedAssessment()
    }
  },
  { immediate: true },
)

const canSubmitTreatmentDelayed = computed(() =>
  isOnline.value
  && !busy.value
  && !delayedLoading.value
  && Boolean(delayedPrompt.value)
  && delayedExpectedRevision.value !== null
  && transferResponse.value.trim().length > 0
  && confidence.value !== null,
)

async function scoreDelayedSubmission(submissionId: string) {
  const activeContract = readTeachingContract(treatmentContract)
  if (!activeContract) {
    error.value = 'This delayed check is unavailable right now. Refresh and try again.'
    return
  }
  delayedScoreKey.value ??= makeKey('learn-v2-delayed-score')
  const scoring = unwrapTeachingResult<{
    status: string
    result?: { scorePercent?: number }
    reasonCodes?: string[]
  }>(await treatmentScoreMasterySubmission.mutate({
    contract: activeContract,
    version: 'learn-v2.public-api.v1',
    submissionId: submissionId as never,
    idempotencyKey: delayedScoreKey.value,
  } as never), 'scoring')
  if (scoring.status === 'scored') {
    feedback.value = { scorePercent: scoring.result?.scorePercent }
    scorePending.value = false
    emit('completed')
    move('feedback')
    return
  }
  if (scoring.status === 'scoring_pending' || scoring.status === 'retryable_failure' || scoring.status === 'reconciliation_required') {
    scorePending.value = true
    notice.value = 'Scoring is still in progress. Use retry to reconcile this attempt.'
    return
  }
  error.value = 'Could not score your delayed check response. Try again.'
}

async function submitTreatmentDelayed() {
  const activeContract = readTeachingContract(treatmentContract)
  const oppId = assessmentOpportunityId.value
  if (!activeContract || !oppId || !isOnline.value || busy.value) return
  if (!delayedSubmissionId.value && !canSubmitTreatmentDelayed.value) return
  busy.value = true
  error.value = null
  const gen = delayedGeneration
  try {
    if (delayedSubmissionId.value) {
      await scoreDelayedSubmission(delayedSubmissionId.value)
      return
    }
    const responseText = transferResponse.value.trim()
    delayedSubmitKey.value ??= makeKey('learn-v2-delayed-submit')
    const receipt = unwrapTeachingResult<{
      kind: string
      submissionId?: string
      reasonCode?: string
    }>(await treatmentAcceptMasterySubmission.mutate({
      contract: activeContract,
      submission: {
        version: 'learn-v2.responses.v1',
        idempotencyKey: delayedSubmitKey.value,
        response: {
          target: { assessmentOpportunityId: oppId as never },
          expectedRevision: delayedExpectedRevision.value!,
          payload: { kind: 'text', text: responseText },
          confidence: confidence.value!,
        },
      },
    } as never), 'receipt')
    if (gen !== delayedGeneration || isUnmounted) return
    if (receipt.kind !== 'accepted' || !receipt.submissionId) {
      if (receipt.kind === 'rejected') delayedSubmitKey.value = null
      error.value = 'Could not submit your delayed check response. Try again.'
      return
    }
    delayedSubmissionId.value = receipt.submissionId
    await scoreDelayedSubmission(receipt.submissionId)
  }
  catch (cause) {
    if (gen !== delayedGeneration || isUnmounted) return
    error.value = getErrorMessage(cause, 'Could not submit your delayed check response. Try again.')
  }
  finally {
    if (gen === delayedGeneration && !isUnmounted) busy.value = false
  }
}

const phaseDFlowCommands = computed<LearnSessionFlowCommands | null>(() => {
  const base: LearnSessionFlowCommands = {
    refreshProjection: () => contentQuery.refresh(),
    ...(candidate.status === 'ready' && !started.value ? { ensureSessionStarted: ensurePhaseDSessionStarted } : {}),
  }
  if (!flowCommands) return base
  return {
    ...base,
    ...flowCommands,
  }
})

const blocks = computed(() => {
  const fromQuery = (contentQuery.data?.value as SessionContent)?.blocks
  if (fromQuery?.length) return fromQuery.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const proj = resolvedTodayProjection.value
  if (proj?.status === 'legacy_baseline') return proj.blocks.slice().sort((a, b) => a.order - b.order)
  return []
})
const adaptivePresentation = computed(() => (contentQuery.data?.value as SessionContent)?.adaptivePresentation ?? null)
function block(kind: string) { return blocks.value.find(item => item.kind === kind)?.content ?? '' }
const blockKind = computed(() => ({ retrieval: 'retrieval', prediction: 'cold_attempt', teaching: 'explanation', transfer: 'independent_application', confidence: 'confidence_teach_back' } as const)[phase.value as 'retrieval' | 'prediction' | 'teaching' | 'transfer' | 'confidence'])
const currentContent = computed(() => phase.value === 'fading' ? 'Try a faded practice response with as little support as you can. A server-recorded hint is available if you need it.' : blockKind.value ? block(blockKind.value) : '')
const phaseLabel = computed(() => ({ retrieval: 'Retrieval', prediction: 'Prediction', teaching: 'Teaching', fading: 'Fading practice', transfer: 'Transfer', confidence: 'Confidence and teach-back' } as const)[phase.value as 'retrieval' | 'prediction' | 'teaching' | 'fading' | 'transfer' | 'confidence'] ?? '')
const sessionStages = [
  { id: 'retrieval', label: 'Retrieve' },
  { id: 'prediction', label: 'Predict' },
  { id: 'teaching', label: 'Learn' },
  { id: 'fading', label: 'Practice' },
  { id: 'transfer', label: 'Apply' },
  { id: 'confidence', label: 'Reflect' },
] as const
const currentStageIndex = computed(() => sessionStages.findIndex(stage => stage.id === phase.value))
const progressValue = computed(() => Math.max(0, currentStageIndex.value + 1))
const currentStageLabel = computed(() => currentStageIndex.value < 0 ? 'Ready when you are' : sessionStages[currentStageIndex.value]!.label)
const contentReady = computed(() => blocks.value.length > 0 && (phase.value === 'fading' || phase.value === 'feedback' || phase.value === 'next_review' || !!currentContent.value))
const canContinue = computed(() => {
  if (!contentReady.value) return false
  if (phase.value === 'prediction') return prediction.value.trim().length > 0
  if (phase.value === 'fading') return fadedResponse.value.trim().length > 0
  if (phase.value === 'transfer') return transferResponse.value.trim().length > 0
  if (phase.value === 'confidence') return confidence.value !== null && teachBack.value.trim().length > 0
  return true
})

function scheduleMeaningfulStartRetry() {
  const delays = [25, 50, 100, 250, 1_000, 4_000, 15_000, 60_000] as const
  if (meaningfulStartDisposed || meaningfulStartRetryTimer) return
  const delay = delays[Math.min(meaningfulStartRetryAttempt++, delays.length - 1)]!
  meaningfulStartRetryTimer = setTimeout(() => {
    meaningfulStartRetryTimer = undefined
    meaningfulStartRetryTick.value += 1
  }, delay)
}

function isTerminalMeaningfulStartError(cause: unknown) {
  if (isLearnTeachingRouteUnavailableError(cause)) return true
  const message = getErrorMessage(cause, '')
  return [
    'Adaptive Learn access denied',
    'Learn V2 access denied',
    'Authentication required',
    'Adaptive activity is not ready',
    'Study session is not in progress',
    'Published session content is unavailable',
  ].some(value => message.includes(value))
}

onBeforeUnmount(() => {
  isUnmounted = true
  tutorCheckGeneration += 1
  tutorFreshPromptGeneration += 1
  meaningfulStartDisposed = true
  if (meaningfulStartRetryTimer) clearTimeout(meaningfulStartRetryTimer)
})

watch([started, contentReady, adaptivePresentation, isOnline, sessionRevision, meaningfulStartRetryTick, phase, canContinue, busy], async ([hasStarted, isReady, presentation, online]) => {
  if (!hasStarted || !online || meaningfulStartTerminal || meaningfulStartRecorded.value || meaningfulStartPending.value) return
  meaningfulStartPending.value = true
  try {
    await nextTick()
    if (!meaningfulStartOperableSeen.value) {
      if (!isReady || !presentation || !adaptiveActionElement.value || adaptiveActionElement.value.disabled
        || adaptiveActionElement.value.textContent?.trim() !== presentation.requiredAction.label) return
      meaningfulStartOperableSeen.value = true
    }
    await meaningfulStartMutation.mutate({
      studySessionId: candidate.studySessionId as never,
      expectedContentRevision: contentRevision.value,
    })
    meaningfulStartRecorded.value = true
  } catch (cause) {
    // This acknowledgement is conservative telemetry. The usable session must
    // remain available if the metric write is denied or temporarily fails.
    if (isTerminalMeaningfulStartError(cause)) meaningfulStartTerminal = true
    else scheduleMeaningfulStartRetry()
  } finally {
    meaningfulStartPending.value = false
  }
}, { flush: 'post' })

function move(next: typeof phase.value) {
  error.value = null
  phase.value = next
  notice.value = `Now in ${next.replaceAll('_', ' ')}.`
}
function canvasLock(result: { status?: string, assessment?: { kind?: string, check?: unknown } }) {
  if (result.status !== 'assessment' || result.assessment?.kind !== 'check' || !result.assessment.check) return null
  const parsed = learnTodayCheckPointerSchema.safeParse(result.assessment.check)
  return parsed.success && parsed.data.state === 'ready' ? parsed.data : null
}
async function start() {
  if (checkingAccess.value || !isOnline.value || busy.value || started.value || lessonLock.value) return
  busy.value = true; error.value = null
  startKey.value ??= makeKey('learn-v2-start')
  const requestedVersion = authoritativeVersion
  const dispatchedRevision = sessionRevision.value
  const isStale = sessionStartGuard(candidate.studySessionId)
  try {
    const result = await startMutation.mutate({ studySessionId: candidate.studySessionId as never, expectedSessionRevision: dispatchedRevision, expectedContentRevision: contentRevision.value, idempotencyKey: startKey.value, ...assessmentAddress(assessmentOpportunityId.value) }) as { sessionContentRevision?: number, status?: string, code?: string, reasonCode?: string, assessment?: { kind?: string, check?: unknown, state?: { status?: unknown, phase?: unknown, submissionId?: unknown } | null }, deliveryGrant?: { status: string, assessmentOpportunityId?: string } | null }
    if (isStale()) return
    const lock = canvasLock(result)
    if (lock) {
      startKey.value = null
      if (requestedVersion !== authoritativeVersion) return
      startLock.value = lock
      notice.value = 'Your check comes first. Today’s session opens after your check.'
      return
    }
    if (result?.status === 'assessment' && hasActiveAssessmentCheck(result.assessment)) {
      nativeStartCheckActive.value = true
    }
    if (result?.status === 'blocked' || result?.status === 'unavailable') {
      startKey.value = null
      error.value = 'This session isn’t ready to start yet. Review prerequisites or try again.'
      return
    }
    sessionRevision.value = Math.max(sessionRevision.value, dispatchedRevision + 1)
    contentRevision.value = result.sessionContentRevision ?? contentRevision.value
    if (result.deliveryGrant?.status === 'granted') grantedAssessmentId.value = result.deliveryGrant.assessmentOpportunityId ?? null
    started.value = true
    emit('started')
    move(isTreatmentDelayedCheck.value ? 'transfer' : 'retrieval')
  } catch (cause) { error.value = getErrorMessage(cause, 'Could not start this study session. Try again.') }
  finally { busy.value = false }
}
async function assistance(kind: 'substantive_hint' | 'answer_reveal') {
  if (!isOnline.value || busy.value || contentRevoked.value || (kind === 'substantive_hint' && hint.value) || (kind === 'answer_reveal' && reveal.value)) return
  busy.value = true; error.value = null
  const generation = contentGeneration
  try {
    const result = unwrapTeachingMutationResult(await assistanceMutation.mutate(studySessionAssistanceArgs(candidate.studySessionId, sessionRevision.value, kind, assessmentOpportunityId.value)))
    if (!result || ('status' in result && result.status === 'denied')) {
      throw new Error('Could not load that support. Try again.')
    }
    sessionRevision.value = Math.max(sessionRevision.value, result.revision)
    if (generation !== contentGeneration || contentRevoked.value) return
    if (kind === 'substantive_hint') hint.value = result.assistance.content
    else reveal.value = result.assistance.content
    notice.value = kind === 'substantive_hint' ? 'Hint added to this session.' : 'Worked example revealed for this session.'
  } catch (cause) { error.value = getErrorMessage(cause, 'Could not load that support. Try again.') }
  finally { busy.value = false }
}
async function submit() {
  if (!isOnline.value || busy.value || !canContinue.value) return
  busy.value = true; error.value = null
  const generation = contentGeneration
  const sessionId = candidate.studySessionId
  const stale = () => submitRetry.disposed() || generation !== contentGeneration || contentRevoked.value || candidate.studySessionId !== sessionId
  const response = transferResponse.value.trim()
  const payload = JSON.stringify([response, confidence.value])
  if (unwrittenSubmitPayload !== null && unwrittenSubmitPayload !== payload) submitKey.value = null
  unwrittenSubmitPayload = null
  submitKey.value ??= makeKey('learn-v2-attempt')
  try {
    const args = { studySessionId: sessionId as never, expectedSessionRevision: sessionRevision.value, expectedContentRevision: contentRevision.value, expectedPlanRecordRevision: candidate.planRecordRevision, expectedBlueprintRecordRevision: candidate.blueprintRecordRevision, response, confidence: confidence.value as number, idempotencyKey: submitKey.value, ...assessmentAddress(assessmentOpportunityId.value) }
    const result = await submitRetry.run(() => submitMutation.mutate(args)) as SubmitResult
    if (stale()) return
    if (isVerificationIncomplete(result)) {
      unwrittenSubmitPayload = payload
      error.value = 'Could not submit your response. Try again.'
      return
    }
    if (result.status === 'in_progress' || (result.status === 'blocked' && SAVED_UNSCORED_CODES.has(result.code))) { scorePending.value = true; notice.value = 'Scoring is still in progress. Use retry to reconcile this attempt.'; return }
    if (result.status !== 'completed') {
      if (!result.retryable) submitKey.value = null
      error.value = 'Could not submit your response. Try again.'
      return
    }
    feedback.value = result; scorePending.value = false; emit('completed'); move('feedback')
  } catch (cause) {
    if (stale()) return
    error.value = getErrorMessage(cause, 'Could not submit your response. Try again.')
  }
  finally { busy.value = false }
}
async function retryScore() {
  if (isTreatmentDelayedCheck.value && delayedSubmissionId.value) {
    await submitTreatmentDelayed()
    return
  }
  await submit()
}

function readCurrentServerFreshPrompt(): string {
  if (contentRevoked.value || projectionHardRevoked.value) return ''
  const proj = phaseDSessionProjection.value
  if (proj?.status === 'available') {
    const surface = getSurfaceByRole(proj, 'independent_application_prompt')
    const surfaceText = surface?.plainText?.trim() ?? ''
    if (surfaceText.length > 0) return surfaceText
  }
  const transferBlock = blocks.value.find(item => item.kind === 'independent_application')?.content?.trim() ?? ''
  return transferBlock
}

function recordGrantedOpportunityMetadata(meta: {
  assessmentOpportunityId: string
  revision?: number | null
  deliveryGrantId?: string | null
}) {
  if (grantedAssessmentId.value !== meta.assessmentOpportunityId) {
    grantedAssessmentRevision.value = null
    tutorOpportunitySubmissionId.value = null
    tutorOpportunityScoreKey.value = null
    tutorCheckKey.value = null
    tutorCheckUnwrittenPayload = null
  }
  grantedAssessmentId.value = meta.assessmentOpportunityId
  if (typeof meta.revision === 'number' && Number.isFinite(meta.revision)) {
    grantedAssessmentRevision.value = meta.revision
  }
  if (typeof meta.deliveryGrantId === 'string' && meta.deliveryGrantId.trim().length > 0) {
    grantedDeliveryId.value = meta.deliveryGrantId
  }
}

type TutorPromptReadOutcome
  = | { ok: true, result: LearnIndependentApplicationPromptResult }
    | { ok: false, reason: 'error' | 'no_transport' }

async function readTutorIndependentApplicationPrompt(
  sessionId: string,
  oppId?: string,
): Promise<TutorPromptReadOutcome> {
  const handlePromptResult = (res: LearnIndependentApplicationPromptResult | null): TutorPromptReadOutcome => {
    if (!res) return { ok: false, reason: 'error' }
    if (res.status === 'available') {
      if (res.studySessionId && res.studySessionId !== sessionId) return { ok: false, reason: 'error' }
      if (oppId && res.assessmentOpportunityId !== oppId) return { ok: false, reason: 'error' }
    }
    return { ok: true, result: res }
  }

  const promptReader = flowCommands?.readIndependentApplicationPrompt
  if (promptReader) {
    try {
      const res = await promptReader({
        studySessionId: sessionId,
        ...(oppId ? { assessmentOpportunityId: oppId } : {}),
        flow: 'today',
      })
      return handlePromptResult(res)
    }
    catch {
      return { ok: false, reason: 'error' }
    }
  }
  if (convexClient && phaseDSessionProjection.value?.status === 'available') {
    try {
      const activeContract = readTeachingContract(treatmentContract)
      const res = activeContract
        ? unwrapTeachingResult<LearnIndependentApplicationPromptResult>(
            await convexClient.query(api.learnV2Teaching.getIndependentApplicationPrompt, {
              contract: activeContract,
              studySessionId: sessionId as never,
              ...(oppId ? { assessmentOpportunityId: oppId as never } : {}),
              flow: 'today',
            } as never),
            'result',
          )
        : await convexClient.query(api.learnV2Mastery.getIndependentApplicationPrompt, {
            studySessionId: sessionId as never,
            ...(oppId ? { assessmentOpportunityId: oppId as never } : {}),
            flow: 'today',
          } as never) as LearnIndependentApplicationPromptResult
      return handlePromptResult(res)
    }
    catch {
      return { ok: false, reason: 'error' }
    }
  }
  return { ok: false, reason: 'no_transport' }
}

function needsTutorDeliveryGrant(outcome: TutorPromptReadOutcome): boolean {
  return outcome.ok
    ? outcome.result.status === 'withheld' && outcome.result.reasonCode === 'delivery_grant_required'
    : outcome.reason === 'no_transport'
}

function reconcileTutorPromptRead(outcome: TutorPromptReadOutcome, handoffKey: string) {
  // Keep the original command across transport errors and required-grant retries.
  if (!outcome.ok || needsTutorDeliveryGrant(outcome)) return
  if (outcome.result.status === 'available' && outcome.result.assessmentOpportunityId) {
    recordGrantedOpportunityMetadata(outcome.result)
  }
  if (tutorOpenCasePendingCommand.value?.handoffKey === handoffKey) {
    tutorOpenCasePendingCommand.value = null
  }
}

function activateDisplayedTutorIndependentPrompt(
  promptText: string,
  opts: { preserveDraft?: boolean, handoffKey?: string, assessmentOpportunityId?: string | null } = {},
): boolean {
  const trimmed = promptText.trim()
  if (trimmed.length === 0) return false
  tutorLoadedFreshPrompt.value = trimmed
  tutorLoadedFreshPromptOppId.value = opts.assessmentOpportunityId ?? assessmentOpportunityId.value ?? null
  tutorLastDeliveredFreshPrompt.value = trimmed
  if (opts.handoffKey) {
    tutorLastDeliveredHandoffKey.value = opts.handoffKey
  }
  tutorCheckResult.value = null
  tutorCheckError.value = null
  tutorIndependentPromptActivation.value = {
    token: ++tutorIndependentPromptActivationSeq,
    promptText: trimmed,
    preserveDraft: opts.preserveDraft === true,
  }
  return true
}

function resolveTutorPendingScoringCopy(
  status: 'scoring_pending' | 'retryable_failure' | 'reconciliation_required',
): { summaryTitle: string, summaryDetail: string } {
  if (status === 'retryable_failure') {
    return {
      summaryTitle: 'Response saved · scoring needs retry',
      summaryDetail: 'Your response is safely saved on the server, but scoring could not finish on that attempt. Retry scoring without resubmitting your answer.',
    }
  }
  if (status === 'reconciliation_required') {
    return {
      summaryTitle: 'Response saved · checking final score',
      summaryDetail: 'Your response is safely saved on the server, and the final scoring receipt still needs reconciliation. Retry scoring safely to confirm the result.',
    }
  }
  return {
    summaryTitle: 'Response saved · scoring still in progress',
    summaryDetail: 'Your reasoning was received by the server, and scoring is still running. Keep this page open or retry safely.',
  }
}

async function readTutorOpportunityState(oppId: string): Promise<LearnV2ResponseState | null> {
  if (flowCommands?.readResponseState) {
    try {
      return await flowCommands.readResponseState({
        version: 'learn-v2.public-api.v1',
        target: { assessmentOpportunityId: oppId },
      })
    }
    catch {
      return null
    }
  }
  if (!convexClient) return null
  try {
    const activeContract = readTeachingContract(treatmentContract)
    if (activeContract) {
      return unwrapTeachingResult<LearnV2ResponseState>(
        await convexClient.query(api.learnV2Teaching.getResponseState, {
          contract: activeContract,
          target: { assessmentOpportunityId: oppId as never },
        } as never),
        'state',
      )
    }
    return await convexClient.query(api.learnV2Responses.getResponseState, {
      version: 'learn-v2.public-api.v1',
      target: { assessmentOpportunityId: oppId as never },
    } as never) as LearnV2ResponseState
  }
  catch {
    return null
  }
}

async function openTutorDeliveryGrant(
  sessionId: string,
  handoffKey: string,
  isStale: () => boolean,
): Promise<string | null> {
  const opener: NonNullable<LearnSessionFlowCommands['openIndependentApplication']> | null
    = flowCommands?.openIndependentApplication
      ?? (import.meta.client && convexClient
        ? async (request) => {
            const activeContract = readTeachingContract(treatmentContract)
            if (!activeContract) {
              return await ordinaryOpenApplication.mutate(request as never) as Awaited<ReturnType<NonNullable<LearnSessionFlowCommands['openIndependentApplication']>>>
            }
            return unwrapTeachingResult<Awaited<ReturnType<NonNullable<LearnSessionFlowCommands['openIndependentApplication']>>>>(
              await treatmentOpenApplication.mutate({ contract: activeContract, ...request } as never),
              'result',
            )
          }
        : null)
  if (!opener) return null

  if (tutorOpenCasePendingCommand.value?.handoffKey !== handoffKey) {
    tutorOpenCasePendingCommand.value = {
      handoffKey,
      key: createSessionCommandKey('learn-open-case'),
      expectedSessionRevision: sessionRevision.value,
    }
  }
  const dispatched = tutorOpenCasePendingCommand.value
  const proj = phaseDSessionProjection.value?.status === 'available' ? phaseDSessionProjection.value : null
  const expectedContentRev = proj?.contentRevision ?? contentRevision.value
  const candidateCaseRef = (proj ? getSurfaceByRole(proj, 'independent_application_prompt')?.surfaceId : null)
    ?? `case:${proj?.sessionContentId ?? sessionId}:${expectedContentRev}`
  const teachingEpisodeId = `episode:${sessionId}:${expectedContentRev}`

  try {
    const result = await opener(buildOpenIndependentApplicationRequest({
      idempotencyKey: dispatched.key,
      studySessionId: sessionId,
      expectedSessionRevision: dispatched.expectedSessionRevision,
      expectedContentRevision: expectedContentRev,
      teachingEpisodeId,
      candidateCaseRef,
      flow: 'today',
    }))
    if (isStale()) return null
    if (result?.status === 'opened') {
      recordGrantedOpportunityMetadata({
        assessmentOpportunityId: result.assessmentOpportunityId,
        revision: result.revision,
        deliveryGrantId: result.deliveryGrantId,
      })
      sessionRevision.value = Math.max(sessionRevision.value, dispatched.expectedSessionRevision + 1)
      tutorOpenCasePendingCommand.value = null
      return result.assessmentOpportunityId
    }
    tutorOpenCasePendingCommand.value = null
    return null
  }
  catch {
    return null
  }
}

async function resolveTutorFreshProblemPrompt(handoff: { handoffToken: string, attemptCycle: number }): Promise<string | null> {
  if (isUnmounted || checkingAccess.value || contentRevoked.value || projectionHardRevoked.value || phaseDActiveTestOpen.value) return null
  const sessionId = candidate.studySessionId
  const handoffToken = handoff.handoffToken.trim()
  const attemptCycle = handoff.attemptCycle
  const handoffKey = `${sessionId}:${handoffToken}:${attemptCycle}`

  const cached = tutorFreshPromptCache.value
  if (
    cached
    && cached.sessionId === sessionId
    && cached.handoffToken === handoffToken
    && cached.attemptCycle === attemptCycle
    && cached.prompt.trim().length > 0
  ) {
    tutorLoadedFreshPrompt.value = cached.prompt.trim()
    tutorCheckResult.value = null
    tutorCheckError.value = null
    return tutorLoadedFreshPrompt.value
  }

  const isNewHandoffCycle = tutorLastDeliveredHandoffKey.value !== null && tutorLastDeliveredHandoffKey.value !== handoffKey
  const priorPrompt = isNewHandoffCycle ? tutorLastDeliveredFreshPrompt.value : null
  tutorLoadedFreshPrompt.value = null
  tutorLoadedFreshPromptOppId.value = null
  tutorFreshPromptCache.value = null

  const acceptPrompt = (rawPrompt: string | null | undefined, oppId?: string | null): string | null => {
    const trimmed = rawPrompt?.trim() ?? ''
    if (trimmed.length === 0) return null
    if (priorPrompt && trimmed === priorPrompt) return null
    tutorFreshPromptCache.value = { sessionId, handoffToken, attemptCycle, prompt: trimmed }
    tutorLoadedFreshPrompt.value = trimmed
    tutorLoadedFreshPromptOppId.value = oppId ?? assessmentOpportunityId.value ?? null
    tutorLastDeliveredFreshPrompt.value = trimmed
    tutorLastDeliveredHandoffKey.value = handoffKey
    tutorCheckResult.value = null
    tutorCheckError.value = null
    return trimmed
  }

  if (!isNewHandoffCycle && tutorOpenCasePendingCommand.value?.handoffKey !== handoffKey) {
    const immediate = acceptPrompt(readCurrentServerFreshPrompt())
    if (immediate) return immediate
  }
  if (!isOnline.value) return null

  const gen = ++tutorFreshPromptGeneration
  const contentGen = contentGeneration
  const isStale = () =>
    isUnmounted
    || gen !== tutorFreshPromptGeneration
    || contentGen !== contentGeneration
    || contentRevoked.value
    || projectionHardRevoked.value
    || phaseDActiveTestOpen.value
    || candidate.studySessionId !== sessionId

  if (candidate.status === 'ready' && !started.value) {
    const startedRes = await ensurePhaseDSessionStarted()
    if (isStale() || !startedRes.started) return null
  }

  let outcome = await readTutorIndependentApplicationPrompt(sessionId, assessmentOpportunityId.value ?? undefined)
  if (isStale()) return null
  reconcileTutorPromptRead(outcome, handoffKey)
  if (needsTutorDeliveryGrant(outcome)) {
    const grantedOppId = await openTutorDeliveryGrant(sessionId, handoffKey, isStale)
    if (isStale() || tutorOpenCasePendingCommand.value?.handoffKey === handoffKey) return null
    if (grantedOppId) {
      outcome = await readTutorIndependentApplicationPrompt(sessionId, grantedOppId)
      if (isStale()) return null
      reconcileTutorPromptRead(outcome, handoffKey)
    }
  }
  if (outcome.ok && outcome.result.status === 'available') {
    const accepted = acceptPrompt(outcome.result.prompt, outcome.result.assessmentOpportunityId)
    if (accepted) return accepted
  }
  else if (!needsTutorDeliveryGrant(outcome)) {
    tutorIndependentPromptActivation.value = null
    return null
  }

  try {
    await nextTick()
    if (isStale()) return null
    await contentQuery.refresh()
    await nextTick()
  }
  catch {
    if (isStale()) return null
  }
  if (isStale()) return null

  return acceptPrompt(readCurrentServerFreshPrompt())
}

function projectOpportunityScoreOutcomeToTutorResult(outcome: Extract<LearnSessionScoreOutcome, { status: 'scored' }>): {
  scorePercent: number | null
  stateLabel: string | null
  excluded: boolean
  summaryTitle: string
  summaryDetail: string
} {
  // Strict Learn Standard #20 projection: NEVER read or render criterionResults, rubrics, or grading criteria.
  const codes = Array.isArray(outcome.result?.feedbackCodes) ? outcome.result.feedbackCodes : []
  const excluded = codes.includes('excluded_result')
  const assisted = codes.includes('assisted_result')
  const passed = codes.includes('pass') && !codes.includes('needs_review')
  const scorePercent = typeof outcome.result?.scorePercent === 'number' && Number.isFinite(outcome.result.scorePercent)
    ? Math.max(0, Math.min(100, Math.round(outcome.result.scorePercent)))
    : null
  const stateLabel = excluded
    ? 'excluded'
    : passed
      ? (assisted ? 'guided' : 'independent')
      : 'guided'
  return {
    scorePercent,
    stateLabel,
    excluded,
    summaryTitle: scorePercent !== null
      ? `Reasoning checked · ${scorePercent}%`
      : 'Reasoning checked by the server',
    summaryDetail: assisted
      ? 'Recorded as a guided check. Complete a distinct unassisted application to earn independent mastery.'
      : passed
        ? 'Your independent response was checked and recorded on the server.'
        : 'Review your reasoning and try another practice step before re-attempting.',
  }
}

async function handleTutorCheckReasoning(payload: M2TutorCheckReasoningRequest) {
  if (isUnmounted || checkingAccess.value || tutorCheckPending.value || busy.value) return
  if (contentRevoked.value || projectionHardRevoked.value || phaseDActiveTestOpen.value) {
    tutorCheckResult.value = null
    tutorCheckError.value = {
      kind: 'blocked',
      title: phaseDActiveTestOpen.value ? 'Check paused while another check is open' : 'Source evidence changed',
      detail: phaseDActiveTestOpen.value
        ? 'Finish your open check before submitting reasoning in this session.'
        : 'Checking is paused because linked source evidence is unavailable. Review your sources before trying again.',
      retryable: false,
    }
    return
  }

  const existingSubmissionId = tutorOpportunitySubmissionId.value
    ?? (phaseDSessionProjection.value?.status === 'available'
      ? (phaseDSessionProjection.value.stageState.applicationSubmissionId ?? null)
      : null)

  const response = payload.draftText.trim()
  if (!existingSubmissionId) {
    if (!response) {
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: 'validation',
        title: 'Write your reasoning first',
        detail: 'Enter your working response before checking it with the server.',
        retryable: false,
      }
      return
    }
    if (response.length > 12_000) {
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: 'validation',
        title: 'Response is too long to check',
        detail: 'Shorten your reasoning to 12,000 characters or fewer and try again.',
        retryable: false,
      }
      return
    }
  }
  if (!isOnline.value) {
    tutorCheckResult.value = null
    tutorCheckError.value = {
      kind: 'offline',
      title: 'You are offline',
      detail: 'Server-scored checking requires a connection. Your draft stays saved locally — retry once reconnected.',
      retryable: true,
    }
    return
  }

  const confidenceValue = typeof payload.confidence === 'number'
    && Number.isInteger(payload.confidence)
    && payload.confidence >= 1
    && payload.confidence <= 5
    ? payload.confidence
    : 3

  const generation = ++tutorCheckGeneration
  const contentGen = contentGeneration
  const sessionId = candidate.studySessionId
  const isStale = () =>
    isUnmounted
    || submitRetry.disposed()
    || generation !== tutorCheckGeneration
    || contentGen !== contentGeneration
    || contentRevoked.value
    || projectionHardRevoked.value
    || phaseDActiveTestOpen.value
    || candidate.studySessionId !== sessionId

  const activeContract = readTeachingContract(treatmentContract)
  const scoreSubmission = async (submissionId: string, idempotencyKey: string): Promise<LearnSessionScoreOutcome> => {
    const scoreInput = {
      version: 'learn-v2.public-api.v1' as const,
      submissionId,
      idempotencyKey,
    }
    if (flowCommands?.scoreSubmission) {
      return await flowCommands.scoreSubmission(scoreInput)
    }
    if (activeContract) {
      return unwrapTeachingResult<LearnSessionScoreOutcome>(
        await treatmentScoreMasterySubmission.mutate({ contract: activeContract, ...scoreInput } as never),
        'scoring',
      )
    }
    return await ordinaryScoreMasterySubmission.mutate(scoreInput as never) as LearnSessionScoreOutcome
  }
  const scoreAndProjectOpportunitySubmission = async (submissionId: string): Promise<void> => {
    tutorOpportunityScoreKey.value ??= makeKey('learn-v2-tutor-score')
    const scoring = await scoreSubmission(submissionId, tutorOpportunityScoreKey.value)
    if (isStale()) return

    if (
      scoring.status === 'scoring_pending'
      || scoring.status === 'retryable_failure'
      || scoring.status === 'reconciliation_required'
    ) {
      const pendingCopy = resolveTutorPendingScoringCopy(scoring.status)
      scorePending.value = true
      tutorCheckError.value = null
      tutorCheckResult.value = {
        status: 'scoring_pending',
        scorePercent: null,
        state: null,
        nextReviewAt: null,
        replayed: false,
        misconceptionFeedback: [],
        summaryTitle: pendingCopy.summaryTitle,
        summaryDetail: pendingCopy.summaryDetail,
      }
      return
    }
    if (scoring.status !== 'scored') {
      tutorOpportunitySubmissionId.value = null
      tutorOpportunityScoreKey.value = null
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: 'blocked',
        title: 'Could not check your reasoning right now',
        detail: 'Refresh or review this session before checking again.',
        retryable: false,
      }
      return
    }

    const projected = projectOpportunityScoreOutcomeToTutorResult(scoring)
    if (projected.excluded) {
      tutorOpportunitySubmissionId.value = null
      tutorOpportunityScoreKey.value = null
      scorePending.value = false
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: 'blocked',
        title: 'Check could not be counted',
        detail: 'This submission could not be counted toward mastery. Review your session before trying again.',
        retryable: false,
      }
      return
    }

    feedback.value = {
      scorePercent: projected.scorePercent ?? undefined,
      state: projected.stateLabel ?? undefined,
    }
    scorePending.value = false
    tutorCheckError.value = null
    tutorCheckKey.value = null
    tutorOpportunitySubmissionId.value = null
    tutorOpportunityScoreKey.value = null
    tutorCheckResult.value = {
      status: 'completed',
      scorePercent: projected.scorePercent,
      state: projected.stateLabel,
      nextReviewAt: null,
      replayed: false,
      misconceptionFeedback: [],
      summaryTitle: projected.summaryTitle,
      summaryDetail: projected.summaryDetail,
    }
    emit('completed')
  }

  tutorCheckPending.value = true
  busy.value = true
  tutorCheckError.value = null

  try {
    if (candidate.status === 'ready' && !started.value) {
      const startedResult = await ensurePhaseDSessionStarted()
      if (isStale()) return
      if (!startedResult.started) {
        tutorCheckResult.value = null
        tutorCheckError.value = {
          kind: startedResult.reason === 'offline' ? 'offline' : 'blocked',
          title: 'Session is not ready to check yet',
          detail: startedResult.reason === 'check_lock'
            ? 'Complete your scheduled check first before submitting this session.'
            : 'Could not start this study session before checking. Try again.',
          retryable: startedResult.reason !== 'check_lock',
        }
        return
      }
    }

    // Reconcile any already-accepted/sealed submission ID FIRST (even when
    // candidate.assessmentOpportunityId is absent on ordinary reload) without
    // ever calling openIndependentApplication or acceptMasterySubmission.
    if (existingSubmissionId) {
      tutorOpportunitySubmissionId.value = existingSubmissionId
      await scoreAndProjectOpportunitySubmission(existingSubmissionId)
      return
    }

    const isPhaseDSession = phaseDSessionProjection.value?.status === 'available'
    let targetOppId = assessmentOpportunityId.value ?? null
    const hasDisplayedIndependentPrompt = Boolean(
      payload.freshModeActive
      && tutorLoadedFreshPrompt.value
      && tutorLoadedFreshPrompt.value.trim().length > 0
      && (!targetOppId || !tutorLoadedFreshPromptOppId.value || tutorLoadedFreshPromptOppId.value === targetOppId),
    )
    const mustDisplayIndependentPromptFirst = isPhaseDSession
      ? !hasDisplayedIndependentPrompt
      : Boolean(!payload.freshModeActive && tutorLoadedFreshPrompt.value)

    if (isPhaseDSession || mustDisplayIndependentPromptFirst) {
      // 1. If we already know targetOppId while still outside displayed independent mode,
      //    check response state first so an already-accepted submission reconciles cleanly.
      if (targetOppId && mustDisplayIndependentPromptFirst) {
        const existingState = await readTutorOpportunityState(targetOppId)
        if (isStale()) return
        if (existingState?.status === 'available') {
          if (typeof existingState.revision === 'number' && Number.isFinite(existingState.revision)) {
            grantedAssessmentRevision.value = existingState.revision
          }
          const acceptedId = existingState.work?.submissionId
          if (typeof acceptedId === 'string' && acceptedId.length > 0) {
            tutorOpportunitySubmissionId.value = acceptedId
            await scoreAndProjectOpportunitySubmission(acceptedId)
            return
          }
        }
      }

      const openHandoffKey = `${sessionId}:check:${payload.handoffToken ?? 'direct'}`
      let resolvedPromptOutcome: TutorPromptReadOutcome | null = null
      let openedBrandNewOpportunity = false

      const failClosedForPromptOutcome = (outcome: TutorPromptReadOutcome): boolean => {
        if (!outcome.ok) {
          if (outcome.reason !== 'error') return false
          tutorCheckResult.value = null
          tutorCheckError.value = {
            kind: 'request',
            title: 'Could not load independent prompt',
            detail: 'Could not reach the server to verify the authorized independent prompt. Try again.',
            retryable: true,
          }
          return true
        }
        const res = outcome.result
        if (res.status === 'available') return false
        if (res.status === 'withheld' && res.reasonCode === 'delivery_grant_required') return false
        tutorLoadedFreshPrompt.value = null
        tutorLoadedFreshPromptOppId.value = null
        tutorIndependentPromptActivation.value = null
        tutorFreshPromptCache.value = null
        const evidenceUnavailable = res.status === 'withheld' && res.reasonCode === 'evidence_unavailable'
        tutorCheckResult.value = null
        tutorCheckError.value = {
          kind: 'blocked',
          title: evidenceUnavailable ? 'Source evidence changed' : 'Independent application is unavailable',
          detail: evidenceUnavailable
            ? 'Checking is paused because linked source evidence is unavailable. Review your sources before trying again.'
            : 'This independent application cannot be opened right now.',
          retryable: false,
        }
        return true
      }

      // 2. Recover any already-open grant from the session-scoped prompt reader BEFORE
      //    attempting openIndependentApplication (prevents duplicate-open failure on ordinary reload).
      if (isPhaseDSession && (!targetOppId || mustDisplayIndependentPromptFirst)) {
        resolvedPromptOutcome = await readTutorIndependentApplicationPrompt(sessionId, targetOppId ?? undefined)
        if (isStale()) return
        reconcileTutorPromptRead(resolvedPromptOutcome, openHandoffKey)
        if (failClosedForPromptOutcome(resolvedPromptOutcome)) return
        if (resolvedPromptOutcome.ok && resolvedPromptOutcome.result.status === 'available') {
          targetOppId = resolvedPromptOutcome.result.assessmentOpportunityId
          if (resolvedPromptOutcome.result.phase !== 'test_open') {
            const sealedState = await readTutorOpportunityState(targetOppId)
            if (isStale()) return
            const sealedSubmissionId = sealedState?.status === 'available' ? sealedState.work?.submissionId : null
            if (typeof sealedSubmissionId === 'string' && sealedSubmissionId.length > 0) {
              tutorOpportunitySubmissionId.value = sealedSubmissionId
              await scoreAndProjectOpportunitySubmission(sealedSubmissionId)
              return
            }
          }
        }
      }

      // 3. If still no open opportunity on a Phase D session, open the independent application now
      //    and fetch its authorized server prompt — NEVER sealing a guided draft against an unseen prompt.
      if (!targetOppId && isPhaseDSession && resolvedPromptOutcome && needsTutorDeliveryGrant(resolvedPromptOutcome)) {
        const openedOppId = await openTutorDeliveryGrant(sessionId, openHandoffKey, isStale)
        if (isStale()) return
        if (!openedOppId) {
          tutorCheckResult.value = null
          tutorCheckError.value = {
            kind: 'blocked',
            title: 'Independent application is not open yet',
            detail: 'Complete required session practice before checking your independent response.',
            retryable: true,
          }
          return
        }
        targetOppId = openedOppId
        openedBrandNewOpportunity = true
        resolvedPromptOutcome = await readTutorIndependentApplicationPrompt(sessionId, openedOppId)
        if (isStale()) return
        reconcileTutorPromptRead(resolvedPromptOutcome, openHandoffKey)
        if (failClosedForPromptOutcome(resolvedPromptOutcome)) return
      }

      // 4. Display the authorized independent prompt FIRST whenever the learner has not yet
      //    seen and entered independent mode for it (preserving the guided draft separately).
      const resolvedPromptText = resolvedPromptOutcome?.ok && resolvedPromptOutcome.result.status === 'available'
        ? resolvedPromptOutcome.result.prompt.trim()
        : ''
      const authorizedPromptText = resolvedPromptText
        || (isPhaseDSession ? readCurrentServerFreshPrompt() : (tutorLoadedFreshPrompt.value?.trim() ?? ''))
      const promptChangedFromDisplayed = Boolean(
        (resolvedPromptText && resolvedPromptText !== (tutorLoadedFreshPrompt.value?.trim() ?? ''))
        || (openedBrandNewOpportunity && authorizedPromptText && authorizedPromptText !== (tutorLoadedFreshPrompt.value?.trim() ?? ''))
        || (targetOppId && tutorLoadedFreshPromptOppId.value && tutorLoadedFreshPromptOppId.value !== targetOppId),
      )

      if (mustDisplayIndependentPromptFirst || openedBrandNewOpportunity || promptChangedFromDisplayed) {
        if (authorizedPromptText.length > 0) {
          const preserveIndependentDraft = !openedBrandNewOpportunity && payload.workingPhase === 'independent_check'
          activateDisplayedTutorIndependentPrompt(authorizedPromptText, {
            preserveDraft: preserveIndependentDraft,
            handoffKey: openHandoffKey,
            assessmentOpportunityId: targetOppId,
          })
          return
        }
        tutorCheckResult.value = null
        tutorCheckError.value = {
          kind: 'blocked',
          title: 'Independent prompt is not ready yet',
          detail: 'Your guided draft is preserved. Try again to load the authorized independent prompt before checking.',
          retryable: true,
        }
        return
      }
    }

    const payloadFingerprint = JSON.stringify([
      response,
      confidenceValue,
      payload.freshModeActive,
      payload.handoffToken ?? null,
      targetOppId,
      sessionRevision.value,
      contentRevision.value,
      candidate.planRecordRevision,
      candidate.blueprintRecordRevision,
      grantedDeliveryId.value ?? null,
    ])
    if (tutorCheckUnwrittenPayload !== null && tutorCheckUnwrittenPayload !== payloadFingerprint) {
      tutorCheckKey.value = null
    }
    tutorCheckUnwrittenPayload = null
    tutorCheckKey.value ??= makeKey('learn-v2-attempt')

    // Opportunity-bound path (Phase D & treatment/ordinary opportunity applications):
    // ALWAYS use acceptMasterySubmission -> scoreMasterySubmission, never legacy submitMasteryAttempt.
    if (targetOppId) {
      const acceptSubmission = async (submission: ReturnType<typeof buildFinalApplicationSubmission>): Promise<LearnResponseReceipt> => {
        if (flowCommands?.submitFinalBundle) {
          return await flowCommands.submitFinalBundle(submission)
        }
        if (activeContract) {
          return unwrapTeachingResult<LearnResponseReceipt>(
            await treatmentAcceptMasterySubmission.mutate({ contract: activeContract, submission } as never),
            'receipt',
          )
        }
        return await ordinaryAcceptMasterySubmission.mutate({ submission } as never) as LearnResponseReceipt
      }

      let submissionId = tutorOpportunitySubmissionId.value
        ?? (phaseDSessionProjection.value?.status === 'available'
          ? (phaseDSessionProjection.value.stageState.applicationSubmissionId ?? null)
          : null)
      if (submissionId && !tutorOpportunitySubmissionId.value) {
        tutorOpportunitySubmissionId.value = submissionId
      }
      if (!submissionId) {
        let expectedOppRevision = grantedAssessmentRevision.value
        if (expectedOppRevision === null) {
          const state = await readTutorOpportunityState(targetOppId)
          if (isStale()) return
          if (state?.status === 'available') {
            if (typeof state.revision === 'number' && Number.isFinite(state.revision)) {
              expectedOppRevision = state.revision
              grantedAssessmentRevision.value = state.revision
            }
            const existingSubId = state.work?.submissionId
            if (typeof existingSubId === 'string' && existingSubId.length > 0) {
              submissionId = existingSubId
              tutorOpportunitySubmissionId.value = submissionId
            }
          }
        }
        if (!submissionId) {
          const finalSubmission = buildFinalApplicationSubmission({
            idempotencyKey: tutorCheckKey.value,
            assessmentOpportunityId: targetOppId,
            expectedApplicationRevision: expectedOppRevision ?? 1,
            applicationText: response,
            confidence: confidenceValue,
          })
          const receipt = await submitRetry.run(() => acceptSubmission(finalSubmission)) as LearnResponseReceipt
          if (isStale()) return

          if (isVerificationIncomplete(receipt) || receipt.kind === 'retryable') {
            tutorCheckUnwrittenPayload = payloadFingerprint
            tutorCheckResult.value = null
            tutorCheckError.value = {
              kind: 'request',
              title: 'Could not confirm your check yet',
              detail: 'The server could not finish saving your response. Your draft is saved — try checking again.',
              retryable: true,
            }
            return
          }
          if (receipt.kind === 'rejected' && receipt.reasonCode === 'already_accepted') {
            const reconciledState = await readTutorOpportunityState(targetOppId)
            if (isStale()) return
            const reconciledSubmissionId = reconciledState?.status === 'available'
              ? reconciledState.work?.submissionId
              : null
            if (typeof reconciledSubmissionId === 'string' && reconciledSubmissionId.length > 0) {
              submissionId = reconciledSubmissionId
              tutorOpportunitySubmissionId.value = submissionId
              tutorCheckKey.value = null
            }
          }
          if (!submissionId) {
            if (receipt.kind !== 'accepted' || !receipt.submissionId) {
              const reasonCode = receipt.kind === 'rejected' ? receipt.reasonCode : 'unavailable'
              if (reasonCode === 'stale_revision') {
                grantedAssessmentRevision.value = null
              }
              tutorCheckKey.value = null
              tutorCheckResult.value = null
              tutorCheckError.value = {
                kind: reasonCode === 'evidence_unavailable' ? 'blocked' : 'denied',
                title: 'Check could not be accepted',
                detail: reasonCode === 'evidence_unavailable'
                  ? 'Source evidence changed for this application. Review your sources before trying again.'
                  : 'Your draft is safe locally. Refresh this session before trying again.',
                retryable: reasonCode === 'stale_revision',
              }
              return
            }
            submissionId = receipt.submissionId
            tutorOpportunitySubmissionId.value = submissionId
            tutorCheckKey.value = null
          }
        }
      }

      await scoreAndProjectOpportunitySubmission(submissionId)
      return
    }

    // Legacy non-opportunity path (only when no assessmentOpportunityId and not a Phase D session).
    const args: SubmitArgs = {
      studySessionId: sessionId as never,
      expectedSessionRevision: sessionRevision.value,
      expectedContentRevision: contentRevision.value,
      expectedPlanRecordRevision: candidate.planRecordRevision,
      expectedBlueprintRecordRevision: candidate.blueprintRecordRevision,
      response,
      confidence: confidenceValue,
      idempotencyKey: tutorCheckKey.value,
    }

    const result = await submitRetry.run(() => submitMutation.mutate(args)) as SubmitResult
    if (isStale()) return

    if (isVerificationIncomplete(result)) {
      tutorCheckUnwrittenPayload = payloadFingerprint
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: 'request',
        title: 'Could not confirm your check yet',
        detail: 'The server could not finish verifying your response. Your draft is saved — try checking again.',
        retryable: true,
      }
      return
    }
    if (result.status === 'in_progress' || (result.status === 'blocked' && SAVED_UNSCORED_CODES.has(result.code))) {
      scorePending.value = true
      tutorCheckError.value = null
      tutorCheckResult.value = {
        status: 'scoring_pending',
        scorePercent: null,
        state: null,
        nextReviewAt: null,
        replayed: false,
        misconceptionFeedback: [],
        summaryTitle: 'Response saved · scoring still in progress',
        summaryDetail: 'Your reasoning was received by the server, and scoring is still running. Keep this page open or retry safely.',
      }
      return
    }
    if (result.status !== 'completed') {
      if (!result.retryable) tutorCheckKey.value = null
      tutorCheckResult.value = null
      tutorCheckError.value = {
        kind: result.status === 'denied' ? 'denied' : 'blocked',
        title: result.status === 'denied' ? 'Check could not be accepted' : 'Could not check your reasoning right now',
        detail: result.retryable
          ? 'Your draft is safe locally. Try checking again in a moment.'
          : 'Refresh or review this session before checking again.',
        retryable: result.retryable,
      }
      return
    }

    // Strict Learn Standard #20 projection: NEVER project rubric criterionResults.
    const safeMisconceptions = Array.isArray(result.feedback?.misconceptionFeedback)
      ? result.feedback.misconceptionFeedback
          .filter((item): item is { tag: string, message: string } =>
            Boolean(item && typeof item.tag === 'string' && typeof item.message === 'string' && item.message.trim().length > 0))
          .map(item => ({ tag: item.tag, message: item.message.trim() }))
      : []
    const scorePercent = typeof result.scorePercent === 'number' && Number.isFinite(result.scorePercent)
      ? Math.max(0, Math.min(100, Math.round(result.scorePercent)))
      : null
    const stateLabel = typeof result.state === 'string' && result.state.trim().length > 0
      ? result.state.trim()
      : null

    feedback.value = result
    scorePending.value = false
    tutorCheckError.value = null
    tutorCheckKey.value = null
    tutorCheckResult.value = {
      status: 'completed',
      scorePercent,
      state: stateLabel,
      nextReviewAt: typeof result.nextReviewAt === 'number' && Number.isFinite(result.nextReviewAt)
        ? result.nextReviewAt
        : null,
      replayed: result.replayed === true,
      misconceptionFeedback: safeMisconceptions,
      summaryTitle: scorePercent !== null
        ? `Reasoning checked · ${scorePercent}%`
        : 'Reasoning checked by the server',
      summaryDetail: safeMisconceptions.length > 0
        ? 'Review the targeted feedback below before moving on or trying a fresh independent problem.'
        : 'Your response was checked and recorded on the server.',
    }
    emit('completed')
  }
  catch (cause) {
    if (isStale()) return
    tutorCheckResult.value = null
    tutorCheckError.value = {
      kind: 'request',
      title: 'Could not check your reasoning',
      detail: getErrorMessage(cause, 'Could not submit your response. Try again.'),
      retryable: true,
    }
  }
  finally {
    if (!isUnmounted && generation === tutorCheckGeneration) {
      tutorCheckPending.value = false
      busy.value = false
    }
  }
}
</script>

<template>
  <component
    :is="resolvePhaseFEntryComponent()"
    v-if="isPhaseFGradedActivityVisible()"
    v-bind="resolvePhaseFEntryProps()"
    @leave="emit('leave')"
    @continue-teaching="handlePhaseFContinueNext"
  />
  <component
    :is="resolvedInSessionTutorComponent"
    v-else-if="showInSessionTutor"
    :study-session-id="candidate.studySessionId"
    :fallback-subject-title="candidate.reason === 'today' ? 'Today’s study session' : 'Focused study session'"
    :fallback-objective-title="candidate.objectiveTitle"
    :fallback-capability="candidate.capability ?? ''"
    :fresh-prompt-text="tutorLoadedFreshPrompt ?? ''"
    :independent-prompt-activation="tutorIndependentPromptActivation"
    :resolve-fresh-problem-prompt="resolveTutorFreshProblemPrompt"
    :check-pending="tutorCheckPending"
    :check-result="tutorCheckResult"
    :check-error="tutorCheckError"
    :checking-access="checkingAccess"
    :enabled="resolvedInSessionTutorEnabled"
    :plain-text-fallback-only="plainTextFallbackOnly"
    @check-reasoning="handleTutorCheckReasoning"
    @leave="emit('leave')"
  />
  <section
    v-else-if="isPrerequisiteRecoveryActive() || (!isTreatmentDelayedCheck && phaseDSessionProjection)"
    :aria-labelledby="isPrerequisiteRecoveryActive() ? undefined : 'today-session-title'"
    :aria-label="isPrerequisiteRecoveryActive() ? 'Session recovery' : undefined"
    data-testid="learn-v2-session"
    class="learn-v2-session mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pb-8 pt-4 sm:px-6 sm:pt-6"
    :class="{ 'learn-v2-reduced-motion motion-reduce:transition-none': reduceMotion, 'learn-v2-enhanced-contrast contrast-125': enhancedContrast }"
  >
    <div
      v-if="isReplacementRecoveryActive()"
      data-host-seam="replacement-recovery"
      data-testid="learn-host-seam-replacement-recovery"
      class="mb-4"
    >
      <slot name="replacement-recovery" v-bind="replacementRecoveryContext">
        <component
          :is="replacementRecovery!.component"
          v-if="replacementRecovery?.active && replacementRecovery.component"
          v-bind="replacementRecoveryContext"
        />
      </slot>
    </div>

    <div
      v-if="isPrerequisiteRecoveryActive()"
      data-host-seam="prerequisite-recovery"
      data-testid="learn-host-seam-prerequisite-recovery"
    >
      <slot name="prerequisite-recovery" v-bind="prerequisiteRecoveryContext">
        <component
          :is="prerequisiteRecovery!.component"
          v-if="prerequisiteRecovery?.active && prerequisiteRecovery.component"
          v-bind="prerequisiteRecoveryContext"
        />
      </slot>
    </div>

    <LearnV2SessionFlowPlayer
      v-else
      :key="candidate.studySessionId"
      host="today"
      :projection="phaseDSessionProjection!"
      :study-session-id="candidate.studySessionId"
      :assessment-opportunity-id="candidate.assessmentOpportunityId ?? null"
      :session-revision="sessionRevision"
      :estimated-minutes="candidate.estimatedMinutes"
      :hide-time-guidance="hideTimeGuidance"
      :initial-application-grant="initialApplicationGrant"
      :initial-assistance-state="initialAssistanceState"
      :commands="phaseDFlowCommands"
      :treatment-contract="treatment"
      :teaching-epoch-id="teachingEpochId"
      :forbidden-link-origins="forbiddenLinkOrigins"
      :plain-text-fallback-only="plainTextFallbackOnly"
      @leave="emit('leave')"
      @completed="emit('completed')"
      @citation-select="emit('citationSelect', $event)"
      @delivery-change="emit('deliveryChange', $event)"
    />
  </section>
  <TodayLegacySectionHost v-else>
    <p aria-live="polite" data-testid="learn-v2-live" class="sr-only">{{ notice }}</p>
    <header class="border-b border-border pb-5">
      <div class="flex items-start justify-between gap-4">
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Today<span v-if="!hideTimeGuidance"> · about {{ candidate.estimatedMinutes }} minutes</span></p>
          <h1 id="today-session-title" class="mt-2 font-dm-sans text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{{ candidate.objectiveTitle }}</h1>
          <p v-if="candidate.capability" class="mt-2 text-sm leading-6 text-muted-foreground">{{ candidate.capability }}</p>
          <p data-testid="learn-v2-session-reason" class="mt-2 text-sm leading-6 text-muted-foreground">{{ candidate.reason }}</p>
          <LearnV2MeasurementTodayCheckHeader v-for="pointer in lockHeaders" :key="pointer.reference" :pointer />
        </div>
        <button type="button" data-testid="learn-v2-leave" class="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:border-stone-600 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] motion-reduce:transition-none forced-colors:border-current" @click="emit('leave')">
          <ArrowLeft class="h-4 w-4" aria-hidden="true" />
          <span class="hidden sm:inline">Back to workspace</span><span class="sm:hidden">Leave</span>
        </button>
      </div>
      <div class="mt-5 flex items-center justify-between gap-3">
        <p id="learn-v2-current-stage" data-testid="learn-v2-current-stage" class="text-sm font-medium text-foreground">{{ currentStageLabel }}</p>
        <p class="font-inter text-xs text-muted-foreground"><span v-if="currentStageIndex >= 0">{{ progressValue }} of {{ sessionStages.length }}</span><span v-else>Focused practice</span></p>
      </div>
      <ol data-testid="learn-v2-session-path" aria-label="Session progress" class="mt-3 grid grid-cols-6 gap-1.5 sm:gap-2">
        <li v-for="(stage, index) in sessionStages" :key="stage.id" class="min-w-0">
          <span class="block h-1.5 rounded-full" :class="index <= currentStageIndex ? 'bg-primary' : 'bg-muted'" />
          <span class="mt-1.5 block truncate text-[10px] font-medium" :class="index === currentStageIndex ? 'text-foreground' : 'text-muted-foreground'">{{ stage.label }}</span>
        </li>
      </ol>
    </header>

    <div class="mt-5 space-y-4">
      <LearnV2MeasurementTodayChecks v-for="(lock, index) in checkLists" :key="index" :envelope="checkPointers" :lock @checks="listedChecks = $event" />
      <LearnV2TodayPlanNotice v-for="plan in planNotices" :key="plan.kind" :notice="plan" :context="planContext" />
      <p v-if="!isOnline" id="learn-v2-offline-notice" data-testid="learn-v2-offline-notice" role="status" class="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm leading-6 text-amber-100 forced-colors:border-current">Server-scored sessions require a connection. No offline attempt is queued.</p>
      <LearnOpenCheckNotice v-if="contentPaused" :failure="contentPaused" density="page" data-testid="learn-v2-content-paused" />
      <p v-if="error" role="alert" data-testid="learn-v2-error" class="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive forced-colors:border-current">{{ error }}</p>

      <details data-testid="learn-v2-evidence-context" class="rounded-lg border border-border bg-card/50 px-4 text-sm text-muted-foreground forced-colors:border-current">
        <summary class="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]"><ShieldCheck class="h-4 w-4 text-primary" aria-hidden="true" />Evidence in this session</summary>
        <p class="mt-1 pb-3 leading-6">Budds only publishes this session from evidence accepted for this learning plan. Source details appear with supported material when they are available.</p>
      </details>

      <details data-testid="learn-v2-accessibility-preferences" class="rounded-lg border border-border px-4 text-sm forced-colors:border-current">
        <summary class="min-h-11 cursor-pointer content-center font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)]">Session preferences</summary>
        <div class="mt-1 grid gap-2 pb-3 text-muted-foreground">
          <label class="flex items-center gap-2"><input v-model="reduceMotion" type="checkbox" data-testid="learn-v2-reduce-motion" class="accent-primary"> Reduce motion</label>
          <label class="flex items-center gap-2"><input v-model="enhancedContrast" type="checkbox" data-testid="learn-v2-enhanced-contrast" class="accent-primary"> Increase contrast</label>
          <label class="flex items-center gap-2"><input v-model="hideTimeGuidance" type="checkbox" data-testid="learn-v2-hide-time" class="accent-primary"> Hide time guidance</label>
        </div>
      </details>

      <article v-if="!started && phase === 'start'" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current">
        <BookOpenCheck class="h-6 w-6 text-primary" aria-hidden="true" />
        <h2 class="mt-4 font-dm-sans text-xl font-semibold text-foreground">{{ isTreatmentDelayedCheck ? 'Delayed retention check' : 'A focused, evidence-grounded session' }}</h2>
        <p class="mt-2 max-w-xl leading-7 text-muted-foreground">{{ isTreatmentDelayedCheck ? 'Answer independently without hints or lesson notes to check what stayed durable.' : 'You will retrieve what you know, work through one capability, and finish with an independent application. Take the time you need.' }}</p>
        <p v-if="lessonLock" data-testid="learn-v2-session-locked" class="mt-6 inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground forced-colors:border-current"><Lock class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Opens after your check</p>
        <button v-else type="button" data-testid="learn-v2-start" :disabled="busy || checkingAccess || !isOnline" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none" @click="start">{{ busy ? 'Starting…' : 'Start' }}<ChevronRight v-if="!busy" class="h-4 w-4" aria-hidden="true" /></button>
      </article>

      <template v-else-if="isTreatmentDelayedCheck">
        <article v-if="phase !== 'feedback' && phase !== 'next_review'" data-testid="learn-v2-delayed-check" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current">
          <p class="font-inter text-xs font-medium text-primary">Delayed check</p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">Demonstrate what stayed durable</h2>
          <div v-if="delayedError" role="alert" data-testid="learn-v2-delayed-error" class="mt-5 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive forced-colors:border-current">
            <p>{{ delayedError }}</p>
            <button type="button" data-testid="learn-v2-delayed-retry" :disabled="delayedLoading || !isOnline" class="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" @click="loadTreatmentDelayedAssessment">Try again</button>
          </div>
          <p v-else-if="delayedLoading || (!delayedPrompt && !scorePending)" role="status" data-testid="learn-v2-delayed-loading" class="mt-5 text-sm leading-6 text-muted-foreground">Loading your delayed check…</p>
          <template v-else-if="delayedPrompt && !scorePending">
            <p v-if="delayedStimulus" data-testid="learn-v2-delayed-stimulus" class="mt-4 whitespace-pre-wrap rounded-lg border border-border bg-background/60 p-4 text-sm leading-6 text-foreground">{{ delayedStimulus }}</p>
            <p data-testid="learn-v2-delayed-prompt" class="mt-5 whitespace-pre-wrap text-[15px] leading-7 text-foreground">{{ delayedPrompt }}</p>
            <p v-if="delayedInstructions && delayedInstructions !== delayedPrompt" class="mt-2 text-sm leading-6 text-muted-foreground">{{ delayedInstructions }}</p>
            <label class="mt-6 block text-sm font-medium text-foreground">Your response<textarea v-model="transferResponse" data-testid="learn-v2-delayed-response" aria-label="Your delayed check response" placeholder="Write your independent answer in your own words." class="mt-2 min-h-36 w-full rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-current" /></label>
            <fieldset class="mt-5" aria-describedby="delayed-confidence-help">
              <legend class="text-sm font-medium text-foreground">How confident do you feel?</legend>
              <p id="delayed-confidence-help" class="mt-1 text-sm leading-6 text-muted-foreground">This helps Budds tailor review. It does not change your score.</p>
              <div class="mt-3 grid grid-cols-5 gap-2" role="radiogroup" aria-label="Confidence from one to five">
                <label v-for="value in 5" :key="value" :data-testid="`learn-v2-confidence-${value}`" class="cursor-pointer"><input v-model="confidence" type="radio" name="delayed-confidence" :value="value" class="peer sr-only"><span class="flex min-h-11 items-center justify-center rounded-lg border border-input bg-background text-sm font-medium text-muted-foreground transition-colors peer-checked:border-primary peer-checked:bg-primary/15 peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring hover:border-stone-600 motion-reduce:transition-none forced-colors:border-current">{{ value }}</span><span class="sr-only">{{ value }} out of 5</span></label>
              </div>
            </fieldset>
            <button type="button" data-testid="learn-v2-delayed-submit" :disabled="!canSubmitTreatmentDelayed" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-7 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none" @click="submitTreatmentDelayed">{{ busy ? 'Submitting…' : 'Submit check' }}<ChevronRight v-if="!busy" class="h-4 w-4" aria-hidden="true" /></button>
          </template>
        </article>

        <article v-if="scorePending" data-testid="learn-v2-score-pending" class="rounded-xl border border-border bg-card p-5 text-sm leading-6 text-muted-foreground forced-colors:border-current" role="status"><p class="font-medium text-foreground">Your response is being scored.</p><p class="mt-1">Keep this page open, or retry safely when you are ready.</p><button type="button" data-testid="learn-v2-score-retry" :disabled="busy || !isOnline" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-4 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" @click="retryScore">Retry scoring</button></article>

        <article v-if="phase === 'feedback'" data-testid="learn-v2-feedback" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current"><CircleCheck class="h-6 w-6 text-primary" aria-hidden="true" /><p class="mt-4 font-inter text-xs font-medium text-muted-foreground">Session reflection</p><h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">Here is what you demonstrated</h2><div v-if="feedback?.scorePercent !== undefined" class="mt-5 rounded-lg border border-border bg-background/60 px-4 py-3 forced-colors:border-current"><p class="text-sm text-muted-foreground">Score</p><p class="mt-1 text-2xl font-semibold text-foreground">Score: {{ feedback.scorePercent }}%</p></div><button type="button" data-testid="learn-v2-complete-leave" class="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-stone-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none forced-colors:border-current" @click="emit('leave')"><ArrowLeft class="h-4 w-4" aria-hidden="true" />Back to workspace</button></article>
      </template>

      <template v-else>
        <div v-if="adaptivePresentation" data-testid="learn-v2-adaptive-context" class="rounded-lg border border-border bg-card/50 px-4 py-3 text-sm leading-6 forced-colors:border-current">
          <p class="font-medium text-foreground">{{ adaptivePresentation.purpose }}</p>
          <p class="mt-1 text-muted-foreground">Reason: {{ adaptivePresentation.reasonCode.replaceAll('_', ' ') }}</p>
          <p class="mt-1 text-muted-foreground">Next action: {{ adaptivePresentation.requiredAction.label }}</p>
          <section :data-testid="adaptivePresentation.composition.testId" class="mt-3 rounded-md bg-background/60 p-3">
            <h2 class="font-medium text-foreground">{{ adaptivePresentation.composition.heading }}</h2>
            <p class="mt-1 text-muted-foreground">{{ adaptivePresentation.composition.explanation }}</p>
          </section>
        </div>
        <article v-if="phase !== 'feedback' && phase !== 'next_review'" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current" :data-testid="`learn-v2-phase-${phase}`">
          <p class="font-inter text-xs font-medium uppercase tracking-[0.16em] text-primary">{{ phaseLabel }}</p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">{{ phase === 'transfer' ? 'Apply it to a new case' : phase === 'confidence' ? 'Reflect on your answer' : phaseLabel }}</h2>
          <div v-if="contentFailure?.retryable" role="alert" data-testid="learn-v2-content-error" class="mt-5 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive forced-colors:border-current"><p>Could not load this part of your session.</p><button type="button" data-testid="learn-v2-content-retry" :disabled="!isOnline" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" @click="contentQuery.refresh()">Try again</button></div>
          <p v-else-if="currentContent && !contentPaused" class="mt-5 whitespace-pre-wrap text-[15px] leading-7 text-foreground">{{ currentContent }}</p>
          <p v-else-if="!contentPaused" role="status" class="mt-5 text-sm leading-6 text-muted-foreground">Preparing the supported material for this part of your session…</p>

          <label v-if="phase === 'prediction'" class="mt-6 block text-sm font-medium text-foreground">Your prediction<textarea v-model="prediction" aria-label="Your prediction" placeholder="Write what you think before seeing the explanation." class="mt-2 min-h-32 w-full rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-current" /></label>

          <template v-if="phase === 'teaching'">
            <div data-testid="learn-v2-assistance-consequence" class="mt-6 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm leading-6 text-amber-100 forced-colors:border-current"><Eye class="mr-2 inline h-4 w-4 text-primary" aria-hidden="true" />A worked example supports learning. Using it records this attempt as guided, not independent.</div>
            <button type="button" data-testid="learn-v2-reveal" :disabled="busy || !isOnline || !!reveal || contentRevoked" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-stone-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none forced-colors:border-current" @click="assistance('answer_reveal')"><Eye class="h-4 w-4" aria-hidden="true" />{{ reveal ? 'Worked example shown' : 'Show worked example' }}</button>
            <p v-if="reveal" data-testid="learn-v2-reveal-content" class="mt-4 whitespace-pre-wrap rounded-lg border border-border bg-background/60 p-4 text-sm leading-7 text-foreground forced-colors:border-current">{{ reveal }}</p>
          </template>

          <template v-if="phase === 'fading'">
            <label class="mt-6 block text-sm font-medium text-foreground">Your faded-practice response<textarea v-model="fadedResponse" aria-label="Your faded-practice response" placeholder="Try it independently first. You can ask for a hint if needed." class="mt-2 min-h-32 w-full rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-current" /></label>
            <div data-testid="learn-v2-assistance-consequence" class="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm leading-6 text-amber-100 forced-colors:border-current"><Lightbulb class="mr-2 inline h-4 w-4 text-primary" aria-hidden="true" />A hint keeps this attempt in the guided lane. It is useful support, not a penalty.</div>
            <button type="button" data-testid="learn-v2-hint" :disabled="busy || !isOnline || !!hint || contentRevoked" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-stone-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none forced-colors:border-current" @click="assistance('substantive_hint')"><Lightbulb class="h-4 w-4" aria-hidden="true" />{{ hint ? 'Hint shown' : 'Get a hint' }}</button>
            <p v-if="hint" data-testid="learn-v2-hint-content" class="mt-4 whitespace-pre-wrap rounded-lg border border-border bg-background/60 p-4 text-sm leading-7 text-foreground forced-colors:border-current">{{ hint }}</p>
          </template>

          <label v-if="phase === 'transfer'" class="mt-6 block text-sm font-medium text-foreground">Your transfer response<textarea v-model="transferResponse" aria-label="Your transfer response" placeholder="Apply the idea to this new situation in your own words." class="mt-2 min-h-36 w-full rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-current" /></label>

          <template v-if="phase === 'confidence'">
            <label class="mt-6 block text-sm font-medium text-foreground">Teach it back<textarea v-model="teachBack" aria-label="Teach it back" placeholder="Explain the idea as you would to someone else." class="mt-2 min-h-32 w-full rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring forced-colors:border-current" /></label>
            <fieldset class="mt-5" aria-describedby="confidence-help">
              <legend class="text-sm font-medium text-foreground">How confident do you feel?</legend>
              <p id="confidence-help" class="mt-1 text-sm leading-6 text-muted-foreground">This helps Budds tailor review. It does not change your score.</p>
              <div class="mt-3 grid grid-cols-5 gap-2" role="radiogroup" aria-label="Confidence from one to five">
                <label v-for="value in 5" :key="value" :data-testid="`learn-v2-confidence-${value}`" class="cursor-pointer"><input v-model="confidence" type="radio" name="confidence" :value="value" class="peer sr-only"><span class="flex min-h-11 items-center justify-center rounded-lg border border-input bg-background text-sm font-medium text-muted-foreground transition-colors peer-checked:border-primary peer-checked:bg-primary/15 peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring hover:border-stone-600 motion-reduce:transition-none forced-colors:border-current">{{ value }}</span><span class="sr-only">{{ value }} out of 5</span></label>
              </div>
            </fieldset>
          </template>

          <button v-if="phase !== 'confidence'" ref="adaptiveActionElement" type="button" data-testid="learn-v2-continue" :disabled="busy || !canContinue" class="mt-7 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none" @click="phase === 'retrieval' ? move('prediction') : phase === 'prediction' ? move('teaching') : phase === 'teaching' ? move('fading') : phase === 'fading' ? move('transfer') : move('confidence')">{{ phase === 'retrieval' && adaptivePresentation ? adaptivePresentation.requiredAction.label : 'Continue' }}</button>
          <button v-else type="button" data-testid="learn-v2-submit" :disabled="busy || !isOnline || !canContinue" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-7 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none" @click="submit">{{ busy ? 'Submitting…' : 'Submit for feedback' }}<ChevronRight v-if="!busy" class="h-4 w-4" aria-hidden="true" /></button>
        </article>

        <article v-if="scorePending" data-testid="learn-v2-score-pending" class="rounded-xl border border-border bg-card p-5 text-sm leading-6 text-muted-foreground forced-colors:border-current" role="status"><p class="font-medium text-foreground">Your response is being scored.</p><p class="mt-1">Keep this page open, or retry safely when you are ready.</p><button type="button" data-testid="learn-v2-score-retry" :disabled="busy || !isOnline" :aria-describedby="!isOnline ? 'learn-v2-offline-notice' : undefined" class="mt-4 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50" @click="retryScore">Retry scoring</button></article>

        <article v-if="phase === 'feedback'" data-testid="learn-v2-feedback" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current"><CircleCheck class="h-6 w-6 text-primary" aria-hidden="true" /><p class="mt-4 font-inter text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">Session reflection</p><h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">Here is what you demonstrated</h2><div v-if="feedback?.scorePercent !== undefined" class="mt-5 rounded-lg border border-border bg-background/60 px-4 py-3 forced-colors:border-current"><p class="text-sm text-muted-foreground">Score</p><p class="mt-1 text-2xl font-semibold text-foreground">Score: {{ feedback.scorePercent }}%</p><p v-if="feedback?.state" class="mt-1 text-sm text-muted-foreground">Current capability state: <span class="font-medium text-foreground">{{ feedback.state }}</span></p></div><ul v-if="feedback?.feedback?.misconceptionFeedback.length" class="mt-5 space-y-2 rounded-lg bg-amber-500/10 px-4 py-3 text-sm leading-6 text-foreground"><li v-for="item in feedback.feedback.misconceptionFeedback" :key="item.tag">{{ item.message }}</li></ul><button type="button" data-testid="learn-v2-next-review" class="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] motion-reduce:transition-none" @click="move('next_review')">See next review<ChevronRight class="h-4 w-4" aria-hidden="true" /></button></article>

        <article v-if="phase === 'next_review'" data-testid="learn-v2-next-review-panel" class="rounded-xl border border-border bg-card p-5 sm:p-6 forced-colors:border-current"><p class="font-inter text-xs font-medium uppercase tracking-[0.16em] text-primary">What comes next</p><h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">Your next review</h2><p class="mt-3 leading-7 text-muted-foreground">{{ feedback?.nextReviewAt ? new Date(feedback.nextReviewAt).toLocaleString() : 'No further review is scheduled yet.' }}</p><button type="button" data-testid="learn-v2-complete-leave" class="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-stone-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none forced-colors:border-current" @click="emit('leave')"><ArrowLeft class="h-4 w-4" aria-hidden="true" />Back to workspace</button></article>
      </template>
    </div>
  </TodayLegacySectionHost>
</template>
