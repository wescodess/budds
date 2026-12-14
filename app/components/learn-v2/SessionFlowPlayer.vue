<script setup lang="ts">
import type { LearnTeachingContract } from '~/utils/learn-v2-teaching-router'
import { computed, nextTick, onMounted, onScopeDispose, reactive, ref, shallowRef, useId, watch } from 'vue'
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  HelpCircle,
  LoaderCircle,
  Pencil,
  RotateCw,
  TriangleAlert,
  WifiOff,
} from '@lucide/vue'
import LearnRichContent from '~/components/learn/RichContent.vue'
import SessionFlowHelpDrawer, { type HelpDrawerMode } from '~/components/learn-v2/SessionFlowHelpDrawer.vue'
import {
  LEARN_SESSION_PUBLIC_API_VERSION,
  LearnFormativeFeedbackDeliveryError,
  buildFinalApplicationSubmission,
  buildFormativeAcceptRequest,
  buildOpenIndependentApplicationRequest,
  buildStudyProgressSegments,
  buildStudySummaryItems,
  claimsForSurface,
  createDefaultConvexFlowCommands,
  createSessionCommandKey,
  deriveFeedbackIdempotencyKey,
  deriveInitialViewStep,
  extractSafeSurfaceTitle,
  formatTodayEyebrow,
  getSurfaceByRole,
  hasApplicableTeachBack,
  isDirectApplicationOnly,
  isFormativeStageSatisfied,
  isSurfaceWithheld,
  resolveApplicableStudySteps,
  surfaceProvenanceCaption,
  type LearnAvailableTeachingProjection,
  type LearnIndependentApplicationPromptResult,
  type LearnSessionApplicationGrant,
  type LearnSessionFlowCommands,
  type LearnSessionHostKind,
  type LearnSessionScoreOutcome,
  type LearnSessionViewStep,
  type LearnUnavailableTeachingProjection,
} from '~/components/learn-v2/session-flow-seams'
import { LEARN_V2_OPEN_APPLICATION_VERSION } from '#shared/learn-v2-assistance'
import { LEARN_RICH_CONTENT_VERSION, validateLearnRichContent, type LearnRichContentBody } from '#shared/learn-rich-content'
import { LEARN_V2_FORMATIVE_FEEDBACK_VERSION, type LearnV2FormativeStage } from '#shared/learn-v2-formative'
import type { LearnResponseReceipt } from '#shared/learn-v2-responses'
import { useOnlineStatus } from '~/composables/useOnlineStatus'
import { isVerificationIncomplete, useVerificationRetry } from '~/composables/useVerificationRetry'
import type { LearnRichCitationClaim, LearnRichCitationSelectPayload, LearnRichDeliveryReport } from '~/utils/render-learn-mermaid'

type FormativeStageKey = Exclude<LearnV2FormativeStage, 'teach_back'>
type SavedBodyState = {
  bodyAvailability: 'available' | 'unavailable' | 'purged'
  text: string | null
  submissionId?: string
}
type SubmitErrorState = {
  kind: 'offline' | 'request' | 'conflict' | 'rejected'
  title: string
  body: string
  canRefresh?: boolean
}
type ScoreUiState =
  | { kind: 'pending' }
  | { kind: 'retryable_failure' }
  | { kind: 'reconciliation_required' }
  | { kind: 'unavailable' }
  | { kind: 'invalid' }
  | { kind: 'scored', passed: boolean, assisted: boolean }

const MAX_RESPONSE_CODE_UNITS = 12_000
const DRAFT_TTL_MS = 24 * 60 * 60 * 1_000

const props = withDefaults(defineProps<{
  host: LearnSessionHostKind
  projection: LearnAvailableTeachingProjection | LearnUnavailableTeachingProjection
  studySessionId: string
  sessionRevision: number
  assessmentOpportunityId?: string | null
  ownerId?: string | null
  estimatedMinutes?: number
  hideTimeGuidance?: boolean
  showHeader?: boolean
  canvasIntent?: string
  canvasOutcome?: string
  initialApplicationGrant?: LearnSessionApplicationGrant | null
  initialAssistanceState?: 'unassisted' | 'assisted' | 'unknown'
  commands?: LearnSessionFlowCommands | null
  teachingEpochId?: string | null
  forbiddenLinkOrigins?: readonly string[]
  plainTextFallbackOnly?: boolean
  active?: boolean
  treatmentContract?: LearnTeachingContract | null
}>(), {
  assessmentOpportunityId: null,
  ownerId: null,
  estimatedMinutes: 20,
  hideTimeGuidance: false,
  showHeader: true,
  canvasIntent: 'understand',
  canvasOutcome: '',
  initialApplicationGrant: null,
  initialAssistanceState: 'unassisted',
  commands: null,
  teachingEpochId: null,
  forbiddenLinkOrigins: () => [],
  plainTextFallbackOnly: false,
  active: true,
  treatmentContract: null,
})

const emit = defineEmits<{
  leave: []
  completed: []
  citationSelect: [payload: LearnRichCitationSelectPayload]
  deliveryChange: [report: LearnRichDeliveryReport]
}>()

const { isOnline } = useOnlineStatus()
const id = useId()
// The contract getter is read per command so late access resolution never misroutes.
const defaultCommands = createDefaultConvexFlowCommands(props.host, () => props.treatmentContract)
const effectiveCommands = computed<LearnSessionFlowCommands>(() => ({
  ...defaultCommands,
  ...(props.commands ?? {}),
}))

type GrantedApplicationPromptState = {
  assessmentOpportunityId: string
  deliveryGrantId: string
  surfaceId: string
  body: LearnRichContentBody | null
  plainText: string
}

let flowGeneration = 0
let helpGeneration = 0
let promptRequestGeneration = 0
let isDisposed = false
function isFlowActive(generation: number): boolean {
  return !isDisposed && generation === flowGeneration
}
onScopeDispose(() => {
  isDisposed = true
  flowGeneration++
  helpGeneration++
  promptRequestGeneration++
})

const availableProjection = computed<LearnAvailableTeachingProjection | null>(() =>
  props.projection.status === 'available' ? props.projection : null,
)
const unavailableProjection = computed<LearnUnavailableTeachingProjection | null>(() =>
  props.projection.status === 'unavailable' ? props.projection : null,
)

const localSessionRevision = ref(props.sessionRevision)
const slotRevisions = reactive<Record<string, number>>({})
const hydratedSlotIds = new Set<string>()
const attemptedTeachBackRecoveryKeys = new Set<string>()
const grantedApplicationPrompt = shallowRef<GrantedApplicationPromptState | null>(null)
const cachedWorkedExampleTitle = ref<string | null>(null)
watch(() => props.sessionRevision, (rev) => {
  localSessionRevision.value = Math.max(localSessionRevision.value, rev)
})
watch(() => props.studySessionId, () => {
  flowGeneration++
  helpGeneration++
  promptRequestGeneration++
  localSessionRevision.value = props.sessionRevision
  grantedApplicationPrompt.value = null
  cachedWorkedExampleTitle.value = null
  hydratedSlotIds.clear()
  attemptedTeachBackRecoveryKeys.clear()
  for (const key of Object.keys(slotRevisions)) {
    Reflect.deleteProperty(slotRevisions, key)
  }
  pendingFeedbackGrant.retrieval = null
  pendingFeedbackGrant.prediction = null
  pendingFeedbackGrant.practice = null
  pendingOpenCaseCommand.value = null
  pendingHelpCommand.worked_example = null
  pendingHelpCommand.progressive_hint = null
})

const applicationGrant = shallowRef<LearnSessionApplicationGrant | null>(props.initialApplicationGrant ?? null)
const applicationRevision = ref<number | null>(props.initialApplicationGrant?.revision ?? null)
watch(() => props.initialApplicationGrant, (grant) => {
  if (grant) {
    applicationGrant.value = grant
    applicationRevision.value = Math.max(applicationRevision.value ?? 0, grant.revision)
  }
})

// Monotonic client mirror of server-recorded assistance. Never downgraded to unassisted.
const assistanceState = ref<'unassisted' | 'assisted' | 'unknown'>(props.initialAssistanceState)
function markAssistedFromServer() {
  assistanceState.value = 'assisted'
}
watch(() => props.initialAssistanceState, (next) => {
  if (next === 'assisted') markAssistedFromServer()
  else if (next === 'unknown' && assistanceState.value === 'unassisted') assistanceState.value = 'unknown'
})

const hadHelp = computed(() => assistanceState.value === 'assisted')

const notice = ref('')
const busy = ref(false)
const thresholdError = ref<SubmitErrorState | null>(null)

// Track locally accepted formative stages & canonical saved bodies (synced with server projection & getResponseState)
const localAcceptedFormative = reactive<Record<FormativeStageKey, boolean>>({
  retrieval: false,
  prediction: false,
  practice: false,
})
const formativeDrafts = reactive<Record<FormativeStageKey, string>>({
  retrieval: '',
  prediction: '',
  practice: '',
})
const formativeMissing = reactive<Record<FormativeStageKey, boolean>>({
  retrieval: false,
  prediction: false,
  practice: false,
})
const formativeErrors = reactive<Record<FormativeStageKey, SubmitErrorState | null>>({
  retrieval: null,
  prediction: null,
  practice: null,
})
const formativeSaved = reactive<Record<FormativeStageKey, SavedBodyState | null>>({
  retrieval: null,
  prediction: null,
  practice: null,
})
const formativeKeys = reactive<Record<FormativeStageKey, string | null>>({
  retrieval: null,
  prediction: null,
  practice: null,
})
type PendingFeedbackGrantState = {
  slotId: string
  expectedSlotRevision: number | null
  idempotencyKey: string
  bodyAvailability: SavedBodyState['bodyAvailability']
  text: string | null
  submissionId?: string
}
const pendingFeedbackGrant = reactive<Record<FormativeStageKey, PendingFeedbackGrantState | null>>({
  retrieval: null,
  prediction: null,
  practice: null,
})
const formativeUnwrittenPayloads = reactive<Record<FormativeStageKey, string | null>>({
  retrieval: null,
  prediction: null,
  practice: null,
})
const formativeRetry = useVerificationRetry(isOnline)

// Application + teach-back atomic bundle state
const applicationAnswer = ref('')
const teachBackAnswer = ref('')
const confidence = ref<number | null>(null)
const answerMissing = ref(false)
const teachBackMissing = ref(false)
const confidenceMissing = ref(false)
const draftRestored = ref(false)
const applicationSubmitError = ref<SubmitErrorState | null>(null)
const applicationSubmitKey = ref<string | null>(null)
let applicationUnwrittenPayload: string | null = null
const applicationSubmitRetry = useVerificationRetry(isOnline)
const pendingOpenCaseCommand = ref<{ key: string, expectedSessionRevision: number } | null>(null)
const pendingHelpCommand = reactive<Record<'worked_example' | 'progressive_hint', {
  key: string
  expectedSessionRevision: number
  opportunityId: string
} | null>>({
  worked_example: null,
  progressive_hint: null,
})
const localApplicationSealed = ref(false)
const sealedSubmissionId = ref<string | null>(null)
const sealedApplicationBody = shallowRef<SavedBodyState | null>(null)
const sealedTeachBackBody = shallowRef<SavedBodyState | null>(null)
const scoreUi = shallowRef<ScoreUiState>({ kind: 'pending' })
const scoreBusy = ref(false)

// Help drawer state
const helpDrawerOpen = ref(false)
const helpDrawerMode = ref<HelpDrawerMode>('options')
const helpDrawerPostSeal = ref(false)
const helpLoading = ref(false)
const helpError = ref<string | null>(null)
const serverHintContent = shallowRef<{
  body: LearnRichContentBody | null
  plainText: string | null
  claims: readonly LearnRichCitationClaim[]
  allowedClaimOrders?: readonly number[]
} | null>(null)
const serverWorkedExampleOverride = shallowRef<{
  body: LearnRichContentBody | null
  claims: readonly LearnRichCitationClaim[]
  allowedClaimOrders?: readonly number[]
} | null>(null)

// Focus management refs
const practiceFieldRef = ref<HTMLTextAreaElement | null>(null)
const retrievalFieldRef = ref<HTMLTextAreaElement | null>(null)
const predictionFieldRef = ref<HTMLTextAreaElement | null>(null)
const compareHeadingRef = ref<HTMLElement | null>(null)
const thresholdHeadingRef = ref<HTMLElement | null>(null)
const lookBackHeadingRef = ref<HTMLElement | null>(null)
const caseHeadingRef = ref<HTMLElement | null>(null)
const answerFieldRef = ref<HTMLTextAreaElement | null>(null)
const teachBackFieldRef = ref<HTMLTextAreaElement | null>(null)
const confidenceRadioRefs = ref<HTMLInputElement[]>([])
const helpButtonRef = ref<HTMLButtonElement | null>(null)
const postSealExampleButtonRef = ref<HTMLButtonElement | null>(null)
const submittedHeadingRef = ref<HTMLElement | null>(null)

const viewStep = ref<LearnSessionViewStep>(
  availableProjection.value
    ? deriveInitialViewStep(availableProjection.value, applicationGrant.value)
    : 'threshold',
)

// Derived projection views
const isApplicationSealed = computed(() =>
  Boolean(availableProjection.value?.stageState.applicationSealed || localApplicationSealed.value),
)
const activeSubmissionId = computed(() =>
  availableProjection.value?.stageState.applicationSubmissionId ?? sealedSubmissionId.value,
)
const directCanvasApplication = computed(() =>
  props.host === 'canvas' && Boolean(availableProjection.value && isDirectApplicationOnly(availableProjection.value)),
)
const applicableStudySteps = computed(() =>
  availableProjection.value ? resolveApplicableStudySteps(availableProjection.value) : [],
)
const teachBackApplicable = computed(() =>
  availableProjection.value ? hasApplicableTeachBack(availableProjection.value.stageState) : false,
)

const isOnYourOwnPhase = computed(() =>
  viewStep.value === 'opening' || viewStep.value === 'case' || viewStep.value === 'submitted',
)
const titleText = computed(() => {
  if (props.host === 'canvas' && props.canvasOutcome) return props.canvasOutcome
  return availableProjection.value?.objectiveMetadata.title ?? props.canvasOutcome ?? 'Study session'
})
const todayEyebrowText = computed(() => {
  if (!availableProjection.value) {
    return props.hideTimeGuidance ? 'Today' : `Today · about ${props.estimatedMinutes} minutes`
  }
  return formatTodayEyebrow({
    estimatedMinutes: props.estimatedMinutes,
    hideTimeGuidance: props.hideTimeGuidance,
    workload: availableProjection.value.workload,
    purpose: availableProjection.value.purpose,
  })
})
const studyProgressSegments = computed(() =>
  availableProjection.value ? buildStudyProgressSegments(availableProjection.value, viewStep.value) : [],
)
const studySummaryItems = computed(() =>
  availableProjection.value ? buildStudySummaryItems(availableProjection.value) : [],
)

// Surfaces (only authorized surfaces from projection)
const retrievalPromptSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'retrieval_prompt') : null)
const retrievalGuideSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'retrieval_guide') : null)
const predictionPromptSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'prediction_prompt') : null)
const predictionGuideSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'prediction_guide') : null)
const explanationSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'explanation_body') : null)
const workedExampleSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'worked_example_body') : null)
const practicePromptSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'practice_prompt') : null)
const practiceGuideSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'practice_guide') : null)
const applicationPromptSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'independent_application_prompt') : null)
const teachBackPromptSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'teach_back_prompt') : null)
const teachBackGuideSurface = computed(() => availableProjection.value ? getSurfaceByRole(availableProjection.value, 'teach_back_guide') : null)

watch(workedExampleSurface, (surface) => {
  if (surface) {
    cachedWorkedExampleTitle.value = extractSafeSurfaceTitle(surface, 'Worked example from your sources')
  }
}, { immediate: true })

const workedExampleTitle = computed(() =>
  workedExampleSurface.value
    ? extractSafeSurfaceTitle(workedExampleSurface.value, 'Worked example from your sources')
    : (cachedWorkedExampleTitle.value ?? 'Worked example from your sources'),
)
const workedExampleAvailable = computed(() => {
  const proj = availableProjection.value
  if (!proj) return false
  if (workedExampleSurface.value) return true
  const withheld = isSurfaceWithheld(proj, 'worked_example_body')
  return withheld.withheld && withheld.reasonCode === 'test_open'
})
const releasedHintSurface = computed(() =>
  hadHelp.value
    ? (practiceGuideSurface.value ?? explanationSurface.value ?? workedExampleSurface.value)
    : null,
)

function normalizeComparisonText(value: string): string {
  return value.replace(/^#{1,6}\s+/, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/[*_`…]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function surfaceHeadingText(surface: typeof workedExampleSurface.value, title: string, fallbackHeading: string): string {
  if (!surface) return fallbackHeading
  const normalizedTitle = normalizeComparisonText(title)
  if (!normalizedTitle) return fallbackHeading
  const firstSegment = surface.body.segments[0]
  if (firstSegment?.kind === 'markdown') {
    const firstNonEmpty = firstSegment.source
      .split('\n')
      .map(line => line.trim())
      .find(Boolean)
    if (firstNonEmpty && normalizeComparisonText(firstNonEmpty).startsWith(normalizedTitle)) {
      return fallbackHeading
    }
  }
  const firstPlainLine = surface.plainText
    .split('\n')
    .map(line => line.trim())
    .find(Boolean)
  if (firstPlainLine && normalizeComparisonText(firstPlainLine).startsWith(normalizedTitle)) {
    return fallbackHeading
  }
  return title
}

const workedExampleHeadingText = computed(() =>
  surfaceHeadingText(workedExampleSurface.value, workedExampleTitle.value, 'Worked example'),
)
const explanationTitle = computed(() =>
  extractSafeSurfaceTitle(explanationSurface.value, 'Explanation'),
)
const explanationHeadingText = computed(() =>
  surfaceHeadingText(explanationSurface.value, explanationTitle.value, 'Explanation'),
)

const retrievalHonestNotice = computed(() => {
  const proj = availableProjection.value
  if (!proj) return null
  const app = proj.stageState.retrievalApplicability
  if (app === 'retrieval_target_unknown') {
    return 'Earlier recall was skipped because Budds couldn’t confirm a prior topic for this session.'
  }
  if (app === 'retrieval_evidence_unavailable') {
    return 'Earlier recall isn’t available because its source changed. Continuing with today’s topic.'
  }
  return null
})

function isFormativeCommitted(stage: FormativeStageKey): boolean {
  const proj = availableProjection.value
  if (!proj) return false
  return proj.stageState.stages[stage].status === 'response_accepted_guide_released' || localAcceptedFormative[stage]
}

const activeFormativeStage = computed<FormativeStageKey | null>(() => {
  if (viewStep.value === 'retrieval' || viewStep.value === 'prediction' || viewStep.value === 'practice') {
    return viewStep.value
  }
  return null
})

const activeFormativePrompt = computed(() => {
  if (viewStep.value === 'retrieval') return retrievalPromptSurface.value
  if (viewStep.value === 'prediction') return predictionPromptSurface.value
  if (viewStep.value === 'practice') return practicePromptSurface.value
  return null
})

const activeFormativeGuide = computed(() => {
  if (!activeFormativeStage.value || !isFormativeCommitted(activeFormativeStage.value)) return null
  if (viewStep.value === 'retrieval') return retrievalGuideSurface.value
  if (viewStep.value === 'prediction') return predictionGuideSurface.value
  if (viewStep.value === 'practice') return practiceGuideSurface.value
  return null
})

const activeFormativeGuideUnavailable = computed(() => {
  if (!activeFormativeStage.value || !isFormativeCommitted(activeFormativeStage.value)) return false
  return activeFormativeGuide.value === null
})

// Gate independent application prompt strictly behind verified server grant AND authorized projection or granted D4 prompt!
const matchingGrantedApplicationPrompt = computed(() => {
  const grant = applicationGrant.value
  const fetched = grantedApplicationPrompt.value
  if (!grant || !fetched) return null
  if (fetched.assessmentOpportunityId !== grant.assessmentOpportunityId || fetched.deliveryGrantId !== grant.deliveryGrantId) {
    return null
  }
  return fetched
})
const hasAuthorizedApplicationPrompt = computed(() =>
  Boolean(applicationGrant.value && !isApplicationSealed.value && (applicationPromptSurface.value || matchingGrantedApplicationPrompt.value)),
)
const authorizedApplicationSurface = computed(() => {
  if (!applicationGrant.value || isApplicationSealed.value || viewStep.value !== 'case') return null
  if (applicationPromptSurface.value) {
    return {
      surface: applicationPromptSurface.value,
      body: applicationPromptSurface.value.body,
      plainText: applicationPromptSurface.value.plainText,
      surfaceId: applicationPromptSurface.value.surfaceId,
      claimOrders: applicationPromptSurface.value.claimOrders,
    }
  }
  if (matchingGrantedApplicationPrompt.value) {
    return {
      surface: null,
      body: matchingGrantedApplicationPrompt.value.body,
      plainText: matchingGrantedApplicationPrompt.value.plainText,
      surfaceId: matchingGrantedApplicationPrompt.value.surfaceId,
      claimOrders: [] as number[],
    }
  }
  return null
})

// Gate teach-back comparison guide strictly AFTER application is sealed!
const authorizedTeachBackGuide = computed(() => {
  if (!isApplicationSealed.value) return null
  return teachBackGuideSurface.value
})

// Local draft persistence for refresh/tab safety (never becomes server evidence; cleared upon seal)
const caseDraftStorageKey = computed(() => {
  const oppId = applicationGrant.value?.assessmentOpportunityId
  if (!oppId) return null
  return `learn-d14-case:${props.ownerId ?? 'owner'}:${props.studySessionId}:${oppId}`
})

function loadCaseDraft() {
  const key = caseDraftStorageKey.value
  if (!key || isApplicationSealed.value) return
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    const parsed = JSON.parse(raw) as { answer?: unknown, teachBack?: unknown, confidence?: unknown, savedAt?: unknown } | null
    if (!parsed || typeof parsed.savedAt !== 'number' || Date.now() - parsed.savedAt > DRAFT_TTL_MS || parsed.savedAt > Date.now()) {
      sessionStorage.removeItem(key)
      return
    }
    let hadAny = false
    if (typeof parsed.answer === 'string' && parsed.answer.length <= MAX_RESPONSE_CODE_UNITS && !applicationAnswer.value) {
      applicationAnswer.value = parsed.answer
      if (parsed.answer.length > 0) hadAny = true
    }
    if (typeof parsed.teachBack === 'string' && parsed.teachBack.length <= MAX_RESPONSE_CODE_UNITS && !teachBackAnswer.value) {
      teachBackAnswer.value = parsed.teachBack
      if (parsed.teachBack.length > 0) hadAny = true
    }
    if (typeof parsed.confidence === 'number' && Number.isInteger(parsed.confidence) && parsed.confidence >= 1 && parsed.confidence <= 5 && confidence.value === null) {
      confidence.value = parsed.confidence
    }
    if (hadAny) draftRestored.value = true
  }
  catch {
    try { sessionStorage.removeItem(key) } catch { /* ignore */ }
  }
}

function persistCaseDraft() {
  const key = caseDraftStorageKey.value
  if (!key) return
  if (isApplicationSealed.value || (!applicationAnswer.value && !teachBackAnswer.value && confidence.value === null)) {
    try { sessionStorage.removeItem(key) } catch { /* ignore */ }
    return
  }
  if (applicationAnswer.value.length > MAX_RESPONSE_CODE_UNITS || teachBackAnswer.value.length > MAX_RESPONSE_CODE_UNITS) return
  try {
    sessionStorage.setItem(key, JSON.stringify({
      answer: applicationAnswer.value,
      teachBack: teachBackAnswer.value,
      confidence: confidence.value,
      savedAt: Date.now(),
    }))
  }
  catch { /* Keep in-memory draft */ }
}

function clearCaseDraft() {
  const key = caseDraftStorageKey.value
  if (!key) return
  try { sessionStorage.removeItem(key) } catch { /* ignore */ }
}

watch([applicationAnswer, teachBackAnswer, confidence, isApplicationSealed], () => {
  persistCaseDraft()
})
watch(caseDraftStorageKey, () => {
  loadCaseDraft()
})

// Clear field errors as learner edits
watch(applicationAnswer, (val) => { if (val.trim()) answerMissing.value = false })
watch(teachBackAnswer, (val) => { if (val.trim()) teachBackMissing.value = false })
watch(confidence, (val) => { if (val !== null) confidenceMissing.value = false })
watch(() => formativeDrafts.retrieval, (val) => { if (val.trim()) formativeMissing.retrieval = false })
watch(() => formativeDrafts.prediction, (val) => { if (val.trim()) formativeMissing.prediction = false })
watch(() => formativeDrafts.practice, (val) => { if (val.trim()) formativeMissing.practice = false })

// Focus helper
async function focusElement(target: HTMLElement | null | undefined) {
  await nextTick()
  if (props.active && target) target.focus()
}

function purgeHelpDrawer() {
  helpGeneration++
  helpLoading.value = false
  helpDrawerOpen.value = false
  helpDrawerMode.value = 'options'
  helpError.value = null
  serverWorkedExampleOverride.value = null
  serverHintContent.value = null
}

function resolveScoreUiFromResult(input: {
  feedbackCodes: readonly string[]
  currentEligibility?: string | null
  validityStatus?: string | null
}): ScoreUiState {
  const codes = input.feedbackCodes
  if (codes.includes('assisted_result')) {
    markAssistedFromServer()
  }
  if (
    codes.includes('excluded_result')
    || input.currentEligibility === 'excluded'
    || input.validityStatus === 'excluded'
  ) {
    return { kind: 'invalid' }
  }
  if (
    (input.currentEligibility !== undefined && input.currentEligibility !== null && input.currentEligibility !== 'eligible')
    || (input.validityStatus !== undefined && input.validityStatus !== null && input.validityStatus !== 'valid')
  ) {
    return { kind: 'reconciliation_required' }
  }
  const hasPass = codes.includes('pass')
  const hasNeedsReview = codes.includes('needs_review')
  if (hasPass && !hasNeedsReview) {
    return { kind: 'scored', passed: true, assisted: codes.includes('assisted_result') || hadHelp.value }
  }
  if (hasNeedsReview && !hasPass) {
    return { kind: 'scored', passed: false, assisted: codes.includes('assisted_result') || hadHelp.value }
  }
  return { kind: 'reconciliation_required' }
}

function recordSlotRevision(slotId: string, revision: number) {
  if (Number.isInteger(revision) && revision >= 1) {
    slotRevisions[slotId] = Math.max(slotRevisions[slotId] ?? 0, revision)
    hydratedSlotIds.add(slotId)
  }
}

async function resolveSlotRevision(gen: number, slotId: string): Promise<number> {
  const cached = slotRevisions[slotId]
  if (typeof cached === 'number' && cached >= 1) return cached
  if (hydratedSlotIds.has(slotId)) return 1
  const reader = effectiveCommands.value.readResponseState
  if (reader) {
    try {
      const res = await reader({
        version: LEARN_SESSION_PUBLIC_API_VERSION,
        target: { responseSlotId: slotId },
      })
      if (isFlowActive(gen)) {
        if (
          res?.status === 'available'
          && 'responseSlotId' in res.target
          && res.target.responseSlotId === slotId
          && typeof res.revision === 'number'
          && res.revision >= 1
        ) {
          recordSlotRevision(slotId, res.revision)
          return res.revision
        }
      }
    }
    catch { /* fallback to initial open slot revision */ }
  }
  return 1
}

async function ensureStartedForCommand(gen: number): Promise<boolean> {
  const starter = effectiveCommands.value.ensureSessionStarted
  if (!starter) return true
  try {
    const res = await starter()
    if (!isFlowActive(gen)) return false
    if (!res.started) return false
    if (typeof res.sessionRevision === 'number') {
      localSessionRevision.value = Math.max(localSessionRevision.value, res.sessionRevision)
    }
    return true
  }
  catch {
    return false
  }
}

function buildGrantedApplicationPromptState(
  res: Extract<LearnIndependentApplicationPromptResult, { status: 'available' }>,
): GrantedApplicationPromptState {
  const candidateBody: LearnRichContentBody = {
    version: LEARN_RICH_CONTENT_VERSION,
    segments: [{ kind: 'markdown', source: res.prompt, claimOrders: [] }],
  }
  const validated = validateLearnRichContent(candidateBody)
  return {
    assessmentOpportunityId: res.assessmentOpportunityId,
    deliveryGrantId: res.deliveryGrantId,
    surfaceId: `application_prompt:${res.assessmentOpportunityId}`,
    body: validated.ok ? validated.value : null,
    plainText: res.prompt,
  }
}

async function loadGrantedApplicationPrompt(gen: number, expectedOpportunityId?: string): Promise<boolean> {
  const promptReader = effectiveCommands.value.readIndependentApplicationPrompt
  if (!promptReader) return false
  const reqGen = ++promptRequestGeneration
  const requestedSessionId = props.studySessionId
  try {
    const res = await promptReader({
      studySessionId: requestedSessionId,
      ...(expectedOpportunityId ? { assessmentOpportunityId: expectedOpportunityId } : {}),
      flow: props.host,
    })
    if (
      reqGen !== promptRequestGeneration
      || !isFlowActive(gen)
      || props.studySessionId !== requestedSessionId
      || isApplicationSealed.value
      || availableProjection.value?.stageState.activeTestOpen
    ) {
      return false
    }
    if (res?.status === 'available' && res.phase === 'test_open') {
      if (res.studySessionId !== props.studySessionId) {
        return false
      }
      if (expectedOpportunityId && res.assessmentOpportunityId !== expectedOpportunityId) {
        return false
      }
      const existingGrant = applicationGrant.value
      if (existingGrant && !expectedOpportunityId && res.assessmentOpportunityId !== existingGrant.assessmentOpportunityId) {
        return false
      }
      if (
        !existingGrant
        || existingGrant.assessmentOpportunityId !== res.assessmentOpportunityId
        || existingGrant.deliveryGrantId !== res.deliveryGrantId
      ) {
        applicationGrant.value = {
          status: 'opened',
          version: LEARN_V2_OPEN_APPLICATION_VERSION,
          policyVersion: res.policyVersion as never,
          studySessionId: res.studySessionId as never,
          assessmentOpportunityId: res.assessmentOpportunityId as never,
          deliveryGrantId: res.deliveryGrantId as never,
          phase: 'test_open',
          openedAt: existingGrant?.openedAt ?? Date.now(),
          revision: res.revision,
          priorTeachingExposureIds: existingGrant?.priorTeachingExposureIds ?? [],
          replayed: true,
        }
      }
      if (res.assistanceState === 'assisted') {
        markAssistedFromServer()
      }
      else if (res.assistanceState === 'unknown' && assistanceState.value === 'unassisted') {
        assistanceState.value = 'unknown'
      }
      pendingOpenCaseCommand.value = null
      applicationRevision.value = Math.max(applicationRevision.value ?? 0, res.revision)
      grantedApplicationPrompt.value = buildGrantedApplicationPromptState(res)
      return true
    }
    if (res && res.status !== 'available' && expectedOpportunityId && grantedApplicationPrompt.value?.assessmentOpportunityId === expectedOpportunityId) {
      grantedApplicationPrompt.value = null
    }
  }
  catch { /* non-fatal prompt recovery */ }
  return false
}

// Recover canonical saved state, slot revisions, and any open granted application prompt from server
async function hydrateCanonicalResponses() {
  const gen = flowGeneration
  const proj = availableProjection.value
  if (!proj) return
  const reader = effectiveCommands.value.readResponseState

  if (reader) {
    const stages: FormativeStageKey[] = ['retrieval', 'prediction', 'practice']
    for (const stage of stages) {
      if (!isFlowActive(gen)) return
      const entry = proj.stageState.stages[stage]
      const slotId = entry.responseSlotId
      const needsBody = entry.status === 'response_accepted_guide_released' && !formativeSaved[stage]
      const needsRevision = Boolean(slotId) && slotRevisions[slotId!] === undefined && !hydratedSlotIds.has(slotId!)
      if (slotId && (needsBody || needsRevision)) {
        try {
          const res = await reader({
            version: LEARN_SESSION_PUBLIC_API_VERSION,
            target: { responseSlotId: slotId },
          })
          if (!isFlowActive(gen)) return
          if (res?.status === 'available' && 'responseSlotId' in res.target && res.target.responseSlotId === slotId) {
            if (typeof res.revision === 'number') {
              recordSlotRevision(slotId, res.revision)
            }
            const savedText = res.work?.body.bodyAvailability === 'available' && res.work.body.payload.kind === 'text'
              ? res.work.body.payload.text
              : null
            if (needsBody && res.work) {
              formativeSaved[stage] = {
                bodyAvailability: res.work.body.bodyAvailability,
                text: savedText,
                submissionId: res.work.submissionId,
              }
            }
            else if (
              res.state === 'accepted'
              && entry.status !== 'response_accepted_guide_released'
              && !pendingFeedbackGrant[stage]
            ) {
              const recoveredBodyAvailability = res.work?.body.bodyAvailability ?? 'unavailable'
              if (savedText !== null && !formativeDrafts[stage]) {
                formativeDrafts[stage] = savedText
              }
              if (res.work) {
                formativeSaved[stage] = {
                  bodyAvailability: recoveredBodyAvailability,
                  text: savedText,
                  submissionId: res.work.submissionId,
                }
              }
              pendingFeedbackGrant[stage] = {
                slotId,
                expectedSlotRevision: typeof res.revision === 'number' && res.revision >= 1 ? res.revision : null,
                idempotencyKey: createSessionCommandKey(`learn-fb-${stage}`),
                bodyAvailability: recoveredBodyAvailability,
                text: savedText ?? (formativeDrafts[stage].trim() || null),
                submissionId: res.work?.submissionId,
              }
            }
          }
        }
        catch { /* Non-fatal recovery miss; keep server state authoritative */ }
      }
    }

    if (!isFlowActive(gen)) return
    const teachBackEntry = proj.stageState.stages.teach_back
    const teachBackSlotId = teachBackEntry.responseSlotId
    const needsTeachBackBody = isApplicationSealed.value && !sealedTeachBackBody.value
    const needsTeachBackRevision = Boolean(teachBackSlotId) && slotRevisions[teachBackSlotId!] === undefined && !hydratedSlotIds.has(teachBackSlotId!)
    const needsTeachBackGuideRecovery = Boolean(
      teachBackSlotId
      && isApplicationSealed.value
      && teachBackApplicable.value
      && !teachBackGuideSurface.value
      && teachBackEntry.status !== 'response_accepted_guide_released'
      && effectiveCommands.value.deliverFormativeFeedback,
    )
    if (teachBackSlotId && (needsTeachBackBody || needsTeachBackRevision || needsTeachBackGuideRecovery)) {
      try {
        const res = await reader({
          version: LEARN_SESSION_PUBLIC_API_VERSION,
          target: { responseSlotId: teachBackSlotId },
        })
        if (!isFlowActive(gen)) return
        if (res?.status === 'available' && 'responseSlotId' in res.target && res.target.responseSlotId === teachBackSlotId) {
          if (typeof res.revision === 'number') {
            recordSlotRevision(teachBackSlotId, res.revision)
          }
          if (needsTeachBackBody && res.work) {
            sealedTeachBackBody.value = {
              bodyAvailability: res.work.body.bodyAvailability,
              text: res.work.body.bodyAvailability === 'available' && res.work.body.payload.kind === 'text'
                ? res.work.body.payload.text
                : null,
              submissionId: res.work.submissionId,
            }
          }
          if (needsTeachBackGuideRecovery && res.state === 'accepted' && effectiveCommands.value.deliverFormativeFeedback) {
            const expectedSlotRevision = typeof res.revision === 'number' && res.revision >= 1
              ? res.revision
              : (slotRevisions[teachBackSlotId] ?? 2)
            const rawRecoveryKey = `tb_recover_${teachBackSlotId}_r${expectedSlotRevision}`.replace(/[^A-Za-z0-9._~-]/g, '_')
            const recoveryKey = rawRecoveryKey.length >= 16 ? rawRecoveryKey.slice(0, 128) : rawRecoveryKey.padEnd(16, '0')
            if (!attemptedTeachBackRecoveryKeys.has(recoveryKey)) {
              attemptedTeachBackRecoveryKeys.add(recoveryKey)
              try {
                const fbRes = await effectiveCommands.value.deliverFormativeFeedback({
                  version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
                  idempotencyKey: recoveryKey,
                  responseSlotId: teachBackSlotId,
                  expectedSlotRevision,
                  flow: props.host,
                })
                if (!isFlowActive(gen)) return
                if (fbRes.status === 'granted') {
                  try {
                    await effectiveCommands.value.refreshProjection?.()
                  }
                  catch { /* non-fatal post-recovery refresh */ }
                  if (!isFlowActive(gen)) return
                }
              }
              catch { /* non-fatal teach-back guide recovery */ }
            }
          }
        }
      }
      catch { /* ignore */ }
    }
  }

  if (!isFlowActive(gen)) return
  if (
    !isApplicationSealed.value
    && !proj.stageState.activeTestOpen
    && !hasAuthorizedApplicationPrompt.value
    && effectiveCommands.value.readIndependentApplicationPrompt
    && (
      applicationGrant.value !== null
      || props.assessmentOpportunityId !== null
      || viewStep.value === 'opening'
      || proj.stageState.currentStage === 'independent_application'
      || proj.withheldSurfaces.some(surface => surface.reasonCode === 'test_open')
    )
  ) {
    const recovered = await loadGrantedApplicationPrompt(
      gen,
      applicationGrant.value?.assessmentOpportunityId ?? props.assessmentOpportunityId ?? undefined,
    )
    if (!isFlowActive(gen)) return
    if (recovered && !isApplicationSealed.value && !proj.stageState.activeTestOpen && viewStep.value !== 'case') {
      loadCaseDraft()
      viewStep.value = 'case'
      notice.value = 'New case ready.'
    }
  }

  if (!isFlowActive(gen) || !reader) return
  const oppId = applicationGrant.value?.assessmentOpportunityId ?? props.assessmentOpportunityId ?? null
  if (oppId) {
    try {
      const res = await reader({
        version: LEARN_SESSION_PUBLIC_API_VERSION,
        target: { assessmentOpportunityId: oppId },
      })
      if (!isFlowActive(gen)) return
      if (res?.status === 'available') {
        if (typeof res.revision === 'number') {
          applicationRevision.value = Math.max(applicationRevision.value ?? 0, res.revision)
        }
        if (res.work) {
          if (res.work.assistanceSnapshot.state === 'assisted') {
            markAssistedFromServer()
          }
          else if (res.work.assistanceSnapshot.state === 'unknown' && assistanceState.value === 'unassisted') {
            assistanceState.value = 'unknown'
          }
          if (res.state === 'accepted' || proj.stageState.applicationSealed) {
            localApplicationSealed.value = true
            sealedSubmissionId.value = res.work.submissionId
            sealedApplicationBody.value = {
              bodyAvailability: res.work.body.bodyAvailability,
              text: res.work.body.bodyAvailability === 'available' && res.work.body.payload.kind === 'text'
                ? res.work.body.payload.text
                : null,
              submissionId: res.work.submissionId,
            }
            clearCaseDraft()
            if (res.work.result) {
              scoreUi.value = resolveScoreUiFromResult({
                feedbackCodes: res.work.result.feedbackCodes,
                currentEligibility: res.work.currentEligibility,
                validityStatus: res.work.validitySnapshot.status,
              })
            }
            viewStep.value = 'submitted'
          }
        }
      }
    }
    catch { /* ignore */ }
  }
}

async function syncApplicationRevisionFromServer(gen: number, oppId: string): Promise<boolean> {
  const reader = effectiveCommands.value.readResponseState
  if (!reader) return false
  try {
    const res = await reader({
      version: LEARN_SESSION_PUBLIC_API_VERSION,
      target: { assessmentOpportunityId: oppId },
    })
    if (!isFlowActive(gen)) return false
    if (res?.status === 'available' && typeof res.revision === 'number') {
      applicationRevision.value = Math.max(applicationRevision.value ?? 0, res.revision)
      return true
    }
  }
  catch { /* non-fatal revision sync */ }
  return false
}

onMounted(() => {
  loadCaseDraft()
  void hydrateCanonicalResponses()
})

// React to authoritative server projection & grant updates (refresh / cross-tab / post-commit / async prompt arrival)
watch(
  [() => props.projection, applicationGrant, grantedApplicationPrompt],
  ([proj, grant], prev) => {
    if (proj.status !== 'available') {
      grantedApplicationPrompt.value = null
      purgeHelpDrawer()
      return
    }
    for (const stage of ['retrieval', 'prediction', 'practice'] as const) {
      if (proj.stageState.stages[stage].status === 'response_accepted_guide_released' && pendingFeedbackGrant[stage]) {
        pendingFeedbackGrant[stage] = null
      }
    }
    if (proj.stageState.activeTestOpen) {
      grantedApplicationPrompt.value = null
      purgeHelpDrawer()
    }
    if (proj.stageState.applicationSealed) {
      grantedApplicationPrompt.value = null
      pendingOpenCaseCommand.value = null
      pendingHelpCommand.worked_example = null
      pendingHelpCommand.progressive_hint = null
      if (!localApplicationSealed.value) {
        purgeHelpDrawer()
      }
      localApplicationSealed.value = true
      if (proj.stageState.applicationSubmissionId) {
        sealedSubmissionId.value = proj.stageState.applicationSubmissionId
      }
      clearCaseDraft()
      if (viewStep.value !== 'submitted') {
        viewStep.value = 'submitted'
      }
    }
    else if (grant && !proj.stageState.activeTestOpen) {
      if (
        hasAuthorizedApplicationPrompt.value
        && (viewStep.value === 'opening' || viewStep.value === 'threshold' || viewStep.value === 'look_back')
      ) {
        loadCaseDraft()
        viewStep.value = 'case'
        notice.value = 'New case ready.'
      }
      else if (
        !hasAuthorizedApplicationPrompt.value
        && (viewStep.value === 'threshold' || viewStep.value === 'look_back')
      ) {
        viewStep.value = 'opening'
      }
    }
    if (prev !== undefined && prev.length > 0) {
      void hydrateCanonicalResponses()
    }
  },
  { deep: true, immediate: true },
)

// Focus shifts when viewStep changes (matching approved.html focus specs)
watch(viewStep, (next, prev) => {
  if (next === prev) return
  if (next === 'practice' && !isFormativeCommitted('practice')) {
    void focusElement(practiceFieldRef.value)
  }
  else if (next === 'threshold') {
    void focusElement(thresholdHeadingRef.value)
  }
  else if (next === 'look_back') {
    void focusElement(lookBackHeadingRef.value)
  }
  else if (next === 'opening') {
    notice.value = 'Opening a new case'
  }
  else if (next === 'case') {
    void focusElement(caseHeadingRef.value)
  }
  else if (next === 'submitted') {
    void focusElement(submittedHeadingRef.value)
  }
})

// Step navigation within Study (only advances once server stage requirements are satisfied)
function nextStepAfter(current: LearnSessionViewStep): LearnSessionViewStep {
  const proj = availableProjection.value
  if (!proj) return 'threshold'
  const steps = applicableStudySteps.value
  const index = steps.indexOf(current as (typeof steps)[number])
  if (index >= 0 && index + 1 < steps.length) {
    return steps[index + 1]!
  }
  if (proj.assessmentEligibility === 'ineligible_no_t0') {
    return 'teaching_only_done'
  }
  return 'threshold'
}

function advanceStudyStep() {
  const proj = availableProjection.value
  if (!proj) return
  if (activeFormativeStage.value && !isFormativeCommitted(activeFormativeStage.value)) {
    return
  }
  // Ensure no prerequisite study formative stage was bypassed
  const target = nextStepAfter(viewStep.value)
  if (target === 'threshold') {
    const retrievalDone = isFormativeStageSatisfied(proj.stageState, 'retrieval') || localAcceptedFormative.retrieval
    const predictionDone = isFormativeStageSatisfied(proj.stageState, 'prediction') || localAcceptedFormative.prediction
    const practiceDone = isFormativeStageSatisfied(proj.stageState, 'practice') || localAcceptedFormative.practice
    if (!retrievalDone || !predictionDone || !practiceDone) {
      return
    }
  }
  thresholdError.value = null
  viewStep.value = target
}

function formativeFieldMeta(stage: FormativeStageKey) {
  if (stage === 'retrieval') {
    return {
      captionPrefix: 'Retrieve',
      heading: 'Recall from earlier',
      label: 'Your answer',
      missingError: 'Write your answer before you continue.',
      compareHeading: 'Compare with your sources',
    }
  }
  if (stage === 'prediction') {
    return {
      captionPrefix: 'Predict',
      heading: 'Make a prediction',
      label: 'Your prediction',
      missingError: 'Write your prediction before you continue.',
      compareHeading: 'What your sources say',
    }
  }
  return {
    captionPrefix: 'Practice',
    heading: 'Finish this one',
    label: 'Your step',
    missingError: 'Write your step before you save.',
    compareHeading: 'One way to finish it',
  }
}

async function commitFormative(stage: FormativeStageKey) {
  const proj = availableProjection.value
  if (!proj || busy.value) return

  const pendingGrant = pendingFeedbackGrant[stage]
  if (pendingGrant) {
    if (!isOnline.value) {
      formativeErrors[stage] = {
        kind: 'offline',
        title: 'Your answer was saved, but the guide couldn’t load',
        body: 'You’re offline. Reconnect and try loading the guide again.',
      }
      return
    }
    const deliverFeedback = effectiveCommands.value.deliverFormativeFeedback
    if (!deliverFeedback) {
      formativeErrors[stage] = {
        kind: 'request',
        title: 'Your answer was saved, but the guide couldn’t load',
        body: 'Refresh the session to load the comparison guide.',
        canRefresh: true,
      }
      return
    }
    const gen = flowGeneration
    busy.value = true
    formativeErrors[stage] = null
    try {
      if (effectiveCommands.value.ensureSessionStarted) {
        const startedOk = await ensureStartedForCommand(gen)
        if (!isFlowActive(gen)) return
        if (!startedOk) {
          formativeErrors[stage] = {
            kind: 'request',
            title: 'Your answer was saved, but the guide couldn’t load',
            body: 'Refresh or try loading the guide again.',
            canRefresh: true,
          }
          return
        }
      }
      const expectedSlotRevision = pendingGrant.expectedSlotRevision
        ?? await resolveSlotRevision(gen, pendingGrant.slotId)
      if (!isFlowActive(gen)) return
      const feedbackResult = await deliverFeedback({
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        idempotencyKey: pendingGrant.idempotencyKey,
        responseSlotId: pendingGrant.slotId,
        expectedSlotRevision,
        flow: props.host,
      })
      if (!isFlowActive(gen)) return
      if (feedbackResult.status !== 'granted') {
        if (feedbackResult.reasonCode === 'stale_stage_state' || feedbackResult.reasonCode === 'guide_pins_mismatch') {
          Reflect.deleteProperty(slotRevisions, pendingGrant.slotId)
          hydratedSlotIds.delete(pendingGrant.slotId)
          pendingFeedbackGrant[stage] = { ...pendingGrant, expectedSlotRevision: null }
        }
        formativeErrors[stage] = {
          kind: feedbackResult.reasonCode === 'stale_stage_state' ? 'conflict' : 'request',
          title: 'Your answer was saved, but the guide couldn’t load',
          body: 'Refresh or try loading the guide again.',
          canRefresh: true,
        }
        return
      }
      pendingFeedbackGrant[stage] = null
      localAcceptedFormative[stage] = true
      const existingSaved = formativeSaved[stage]
      const resolvedBodyAvailability = existingSaved?.bodyAvailability ?? pendingGrant.bodyAvailability
      const resolvedText = resolvedBodyAvailability === 'available'
        ? ((pendingGrant.text && pendingGrant.text.length > 0 ? pendingGrant.text : existingSaved?.text) ?? null)
        : (existingSaved?.text ?? null)
      formativeSaved[stage] = {
        bodyAvailability: resolvedBodyAvailability,
        text: resolvedText,
        submissionId: pendingGrant.submissionId ?? existingSaved?.submissionId,
      }
      notice.value = 'Answer saved. Read the source-backed guide next to yours.'
      try {
        await effectiveCommands.value.refreshProjection?.()
      }
      catch { /* non-fatal post-commit refresh */ }
      if (!isFlowActive(gen)) return
      await nextTick()
      if (!isFlowActive(gen)) return
      void focusElement(compareHeadingRef.value)
    }
    catch {
      if (!isFlowActive(gen)) return
      formativeErrors[stage] = {
        kind: 'request',
        title: 'Your answer was saved, but the guide couldn’t load',
        body: 'Refresh or try loading the guide again.',
        canRefresh: true,
      }
    }
    finally {
      if (isFlowActive(gen)) busy.value = false
    }
    return
  }

  const trimmed = formativeDrafts[stage].trim()
  if (!trimmed) {
    formativeMissing[stage] = true
    const field = stage === 'practice' ? practiceFieldRef.value : stage === 'prediction' ? predictionFieldRef.value : retrievalFieldRef.value
    void focusElement(field)
    return
  }
  if (trimmed.length > MAX_RESPONSE_CODE_UNITS) {
    formativeErrors[stage] = {
      kind: 'rejected',
      title: 'Your response wasn’t saved',
      body: 'Shorten your answer to 12,000 characters or fewer, then save again.',
    }
    return
  }
  if (!isOnline.value) {
    formativeErrors[stage] = {
      kind: 'offline',
      title: 'Your response wasn’t saved',
      body: 'You’re offline. Your answer is still here on this device. Save again when you’re back online.',
    }
    return
  }

  const slotId = proj.stageState.stages[stage].responseSlotId
  if (!slotId || !effectiveCommands.value.commitFormativeResponse) {
    formativeErrors[stage] = {
      kind: 'rejected',
      title: 'Your response wasn’t saved',
      body: 'This step isn’t ready to save right now. Refresh the session and try again.',
      canRefresh: true,
    }
    return
  }

  const payloadFingerprint = JSON.stringify([stage, slotId, trimmed])
  if (formativeUnwrittenPayloads[stage] !== null && formativeUnwrittenPayloads[stage] !== payloadFingerprint) {
    formativeKeys[stage] = null
  }
  formativeUnwrittenPayloads[stage] = null
  formativeKeys[stage] ??= createSessionCommandKey(`learn-formative-${stage}`)

  const dispatchedFormativeKey = formativeKeys[stage]!
  let acceptedFallbackRevision = (slotRevisions[slotId] ?? 1) + 1
  const gen = flowGeneration
  busy.value = true
  formativeErrors[stage] = null
  try {
    if (effectiveCommands.value.ensureSessionStarted) {
      const startedOk = await ensureStartedForCommand(gen)
      if (!isFlowActive(gen)) return
      if (!startedOk) {
        formativeErrors[stage] = {
          kind: 'request',
          title: 'Your response wasn’t saved',
          body: 'This session isn’t ready to save right now. Refresh and try again.',
          canRefresh: true,
        }
        return
      }
    }
    const expectedSlotRevision = slotRevisions[slotId] !== undefined || hydratedSlotIds.has(slotId) || !effectiveCommands.value.readResponseState
      ? (slotRevisions[slotId] ?? 1)
      : await resolveSlotRevision(gen, slotId)
    if (!isFlowActive(gen)) return
    acceptedFallbackRevision = expectedSlotRevision + 1
    const request = buildFormativeAcceptRequest({
      idempotencyKey: dispatchedFormativeKey,
      responseSlotId: slotId,
      expectedRevision: expectedSlotRevision,
      text: trimmed,
    })
    const receipt = await formativeRetry.run(() => effectiveCommands.value.commitFormativeResponse!(request)) as LearnResponseReceipt
    if (formativeRetry.disposed() || !isFlowActive(gen)) return

    if (isVerificationIncomplete(receipt) || receipt.kind === 'retryable') {
      formativeUnwrittenPayloads[stage] = payloadFingerprint
      formativeErrors[stage] = {
        kind: 'request',
        title: 'Your response wasn’t saved',
        body: 'It’s still here on this device. Save again.',
      }
      return
    }

    if (receipt.kind === 'rejected') {
      if (receipt.reasonCode === 'stale_revision' || receipt.reasonCode === 'already_accepted' || receipt.reasonCode === 'idempotency_conflict') {
        formativeKeys[stage] = null
        Reflect.deleteProperty(slotRevisions, slotId)
        hydratedSlotIds.delete(slotId)
        formativeErrors[stage] = {
          kind: 'conflict',
          title: 'This session changed in another tab',
          body: 'Refresh to load your saved answer before continuing.',
        }
        return
      }
      if (receipt.reasonCode === 'payload_too_large') {
        formativeKeys[stage] = null
        formativeErrors[stage] = {
          kind: 'rejected',
          title: 'Your response wasn’t saved',
          body: 'Your answer is too large to save. Shorten it and try again.',
        }
        return
      }
      formativeKeys[stage] = null
      formativeErrors[stage] = {
        kind: 'rejected',
        title: 'Your response wasn’t saved',
        body: receipt.reasonCode === 'evidence_unavailable'
          ? 'A source this step relies on isn’t available right now. Your answer is still here.'
          : 'It’s still here on this device. Try saving again.',
      }
      return
    }

    recordSlotRevision(slotId, typeof receipt.revision === 'number' ? receipt.revision : expectedSlotRevision + 1)
    pendingFeedbackGrant[stage] = null
    localAcceptedFormative[stage] = true
    formativeSaved[stage] = {
      bodyAvailability: 'available',
      text: trimmed,
      submissionId: receipt.submissionId,
    }
    formativeKeys[stage] = null
    notice.value = 'Answer saved. Read the source-backed guide next to yours.'
    try {
      await effectiveCommands.value.refreshProjection?.()
    }
    catch { /* non-fatal post-commit refresh */ }
    if (!isFlowActive(gen)) return
    await nextTick()
    if (!isFlowActive(gen)) return
    void focusElement(compareHeadingRef.value)
  }
  catch (cause) {
    if (formativeRetry.disposed() || !isFlowActive(gen)) return
    if (cause instanceof LearnFormativeFeedbackDeliveryError) {
      if (cause.receipt.kind === 'accepted') {
        const acceptedRevision = cause.expectedSlotRevision
          ?? (typeof cause.receipt.revision === 'number' && cause.receipt.revision >= 1
            ? cause.receipt.revision
            : acceptedFallbackRevision)
        const feedbackSlotId = cause.responseSlotId ?? slotId
        const feedbackKey = cause.feedbackIdempotencyKey ?? deriveFeedbackIdempotencyKey(dispatchedFormativeKey)
        formativeDrafts[stage] = trimmed
        formativeSaved[stage] = {
          bodyAvailability: 'available',
          text: trimmed,
          submissionId: cause.receipt.submissionId,
        }
        formativeKeys[stage] = null
        if (cause.reasonCode === 'stale_stage_state' || cause.reasonCode === 'guide_pins_mismatch') {
          Reflect.deleteProperty(slotRevisions, feedbackSlotId)
          hydratedSlotIds.delete(feedbackSlotId)
          pendingFeedbackGrant[stage] = {
            slotId: feedbackSlotId,
            expectedSlotRevision: null,
            idempotencyKey: feedbackKey,
            bodyAvailability: 'available',
            text: trimmed,
            submissionId: cause.receipt.submissionId,
          }
        }
        else {
          recordSlotRevision(feedbackSlotId, acceptedRevision)
          pendingFeedbackGrant[stage] = {
            slotId: feedbackSlotId,
            expectedSlotRevision: acceptedRevision,
            idempotencyKey: feedbackKey,
            bodyAvailability: 'available',
            text: trimmed,
            submissionId: cause.receipt.submissionId,
          }
        }
      }
      else if (cause.reasonCode === 'stale_stage_state' || cause.reasonCode === 'guide_pins_mismatch') {
        formativeKeys[stage] = null
        Reflect.deleteProperty(slotRevisions, slotId)
        hydratedSlotIds.delete(slotId)
      }
      formativeErrors[stage] = {
        kind: cause.reasonCode === 'stale_stage_state' ? 'conflict' : 'request',
        title: 'Your answer was saved, but the guide couldn’t load',
        body: 'Refresh or try loading the guide again.',
        canRefresh: true,
      }
      return
    }
    formativeErrors[stage] = {
      kind: 'request',
      title: 'Your response wasn’t saved',
      body: 'It’s still here on this device. Save again.',
    }
  }
  finally {
    if (isFlowActive(gen)) busy.value = false
  }
}

async function startNewCase() {
  const proj = availableProjection.value
  if (!proj || busy.value) return
  if (!isOnline.value) {
    thresholdError.value = {
      kind: 'offline',
      title: 'Couldn’t open a new case',
      body: 'You’re offline. Reconnect and try again.',
    }
    return
  }
  if (!effectiveCommands.value.openIndependentApplication) {
    viewStep.value = 'no_case'
    return
  }

  const gen = flowGeneration
  busy.value = true
  thresholdError.value = null
  viewStep.value = 'opening'
  const candidateCaseRef = applicationPromptSurface.value?.surfaceId ?? `case:${proj.sessionContentId}:${proj.contentRevision}`
  const teachingEpisodeId = `episode:${props.studySessionId}:${proj.contentRevision}`

  try {
    if (effectiveCommands.value.ensureSessionStarted) {
      const startedOk = await ensureStartedForCommand(gen)
      if (!isFlowActive(gen)) return
      if (!startedOk) {
        thresholdError.value = {
          kind: 'request',
          title: 'Couldn’t open a new case',
          body: 'This session isn’t ready to start yet. Refresh and try again.',
          canRefresh: true,
        }
        viewStep.value = 'threshold'
        return
      }
    }
    pendingOpenCaseCommand.value ??= {
      key: createSessionCommandKey('learn-open-case'),
      expectedSessionRevision: localSessionRevision.value,
    }
    const dispatchedCommand = pendingOpenCaseCommand.value
    const dispatchedSessionRevision = dispatchedCommand.expectedSessionRevision
    const request = buildOpenIndependentApplicationRequest({
      idempotencyKey: dispatchedCommand.key,
      studySessionId: props.studySessionId,
      expectedSessionRevision: dispatchedSessionRevision,
      expectedContentRevision: proj.contentRevision,
      teachingEpisodeId,
      candidateCaseRef,
      flow: props.host,
    })
    const result = await effectiveCommands.value.openIndependentApplication(request)
    if (!isFlowActive(gen)) return
    if (result.status === 'opened') {
      promptRequestGeneration++
      applicationGrant.value = result
      applicationRevision.value = Math.max(applicationRevision.value ?? 0, result.revision)
      localSessionRevision.value = Math.max(localSessionRevision.value, dispatchedSessionRevision + 1)
      pendingOpenCaseCommand.value = null
      if (!applicationPromptSurface.value) {
        await loadGrantedApplicationPrompt(gen, result.assessmentOpportunityId)
        if (!isFlowActive(gen)) return
        try {
          await effectiveCommands.value.refreshProjection?.()
        }
        catch { /* non-fatal post-grant refresh */ }
        if (!isFlowActive(gen)) return
        await nextTick()
        if (!isFlowActive(gen)) return
      }
      if (hasAuthorizedApplicationPrompt.value) {
        loadCaseDraft()
        viewStep.value = 'case'
      }
      // Once opened by the server, stay on 'opening' until the async projection or granted prompt arrives.
      return
    }

    pendingOpenCaseCommand.value = null
    if (result.status === 'blocked') {
      if (result.code === 'already_sealed') {
        try {
          await effectiveCommands.value.refreshProjection?.()
        }
        catch { /* non-fatal post-seal refresh */ }
        if (!isFlowActive(gen)) return
        await hydrateCanonicalResponses()
        if (!isFlowActive(gen)) return
        viewStep.value = 'submitted'
        return
      }
      if (result.code === 'case_exposed' || result.code === 'case_paraphrase_exposed' || result.code === 'novelty_uncertain') {
        viewStep.value = 'no_case'
        return
      }
      if (result.code === 'stale_revision') {
        thresholdError.value = {
          kind: 'conflict',
          title: 'This session changed in another tab',
          body: 'Refresh to load the latest session state before starting.',
        }
        viewStep.value = 'threshold'
        return
      }
      thresholdError.value = {
        kind: 'rejected',
        title: 'Couldn’t open a new case',
        body: result.code === 'evidence_unavailable'
          ? 'A source this topic relies on isn’t available right now.'
          : result.code === 'teaching_not_closed'
            ? 'Finish the study steps before starting the new case.'
            : 'This case isn’t available right now. Try again later.',
      }
      viewStep.value = 'threshold'
      return
    }

    if (result.code === 'novel_case_unavailable') {
      viewStep.value = 'no_case'
      return
    }
    thresholdError.value = {
      kind: 'rejected',
      title: 'Couldn’t open a new case',
      body: 'This case isn’t available right now. Try again later.',
    }
    viewStep.value = 'threshold'
  }
  catch {
    if (!isFlowActive(gen)) return
    thresholdError.value = {
      kind: 'request',
      title: 'Couldn’t open a new case',
      body: 'Try again. Your study work is saved.',
    }
    viewStep.value = 'threshold'
  }
  finally {
    if (isFlowActive(gen)) busy.value = false
  }
}

// Help drawer interactions: opening records NOTHING; choosing example/hint calls server authority first.
function openHelpSheet() {
  if (availableProjection.value?.stageState.activeTestOpen) return
  helpError.value = null
  helpDrawerPostSeal.value = false
  helpDrawerMode.value = 'options'
  helpDrawerOpen.value = true
}

function openPostSealExampleFreely() {
  if (!isApplicationSealed.value || !workedExampleSurface.value) return
  helpError.value = null
  helpDrawerPostSeal.value = true
  helpDrawerMode.value = 'worked_example'
  helpDrawerOpen.value = true
}

function closeHelpDrawer() {
  const wasPostSeal = helpDrawerPostSeal.value
  helpDrawerOpen.value = false
  helpError.value = null
  if (wasPostSeal) {
    void focusElement(postSealExampleButtonRef.value)
  }
  else {
    void focusElement(helpButtonRef.value)
  }
}

async function requestHelpFromServer(supportKind: 'worked_example' | 'progressive_hint') {
  if (helpLoading.value) return
  if (!isOnline.value) {
    helpError.value = 'You’re offline. Reconnect to load support.'
    return
  }
  const grant = applicationGrant.value
  const requester = effectiveCommands.value.requestApplicationHelp
  if (!grant || !requester) {
    helpError.value = 'Could not load support. Try again.'
    return
  }

  const gen = flowGeneration
  const hGen = helpGeneration
  const helpRequestStale = () =>
    !isFlowActive(gen)
    || hGen !== helpGeneration
    || !availableProjection.value
    || availableProjection.value.stageState.activeTestOpen
    || isApplicationSealed.value

  helpLoading.value = true
  helpError.value = null
  try {
    if (effectiveCommands.value.ensureSessionStarted) {
      const startedOk = await ensureStartedForCommand(gen)
      if (helpRequestStale()) return
      if (!startedOk) {
        helpError.value = 'Could not load support. Try again.'
        return
      }
    }
    const existingPendingHelp = pendingHelpCommand[supportKind]
    const dispatchedHelp = existingPendingHelp && existingPendingHelp.opportunityId === grant.assessmentOpportunityId
      ? existingPendingHelp
      : {
          key: createSessionCommandKey(`learn-help-${supportKind}`),
          expectedSessionRevision: localSessionRevision.value,
          opportunityId: grant.assessmentOpportunityId,
        }
    pendingHelpCommand[supportKind] = dispatchedHelp
    const dispatchedSessionRevision = dispatchedHelp.expectedSessionRevision
    const response = await requester({
      assessmentOpportunityId: grant.assessmentOpportunityId,
      studySessionId: props.studySessionId,
      expectedSessionRevision: dispatchedSessionRevision,
      supportKind,
      idempotencyKey: dispatchedHelp.key,
    })
    if (helpRequestStale()) return

    if (response.result.status !== 'delivered') {
      pendingHelpCommand[supportKind] = null
      // Denied or unavailable help NEVER adds the "Had help" marker!
      helpError.value = 'Could not load support. Try again.'
      return
    }

    pendingHelpCommand[supportKind] = null
    // Server recorded substantive support: monotonically mark assisted
    markAssistedFromServer()
    localSessionRevision.value = Math.max(localSessionRevision.value, dispatchedSessionRevision + 1)
    notice.value = 'You had help with this case.'

    if (supportKind === 'worked_example') {
      if (response.content?.body) {
        serverWorkedExampleOverride.value = {
          body: response.content.body,
          claims: response.content.claims ?? [],
          allowedClaimOrders: response.content.allowedClaimOrders,
        }
      }
      helpDrawerMode.value = 'worked_example'
    }
    else {
      serverHintContent.value = {
        body: response.content?.body ?? null,
        plainText: response.content?.plainText ?? null,
        claims: response.content?.claims ?? [],
        allowedClaimOrders: response.content?.allowedClaimOrders,
      }
      helpDrawerMode.value = 'hint'
    }
    const needsProjectionRefresh = supportKind === 'worked_example'
      ? (!response.content?.body && !workedExampleSurface.value)
      : (!response.content?.body && !response.content?.plainText)
    if (needsProjectionRefresh) {
      try {
        await effectiveCommands.value.refreshProjection?.()
      }
      catch { /* non-fatal post-assistance refresh */ }
      if (helpRequestStale()) return
    }
    const syncedRevision = await syncApplicationRevisionFromServer(gen, grant.assessmentOpportunityId)
    if (!syncedRevision && !response.result.replayed && isFlowActive(gen)) {
      applicationRevision.value = (applicationRevision.value ?? grant.revision) + 1
    }
  }
  catch {
    if (helpRequestStale()) return
    helpError.value = 'Could not load support. Try again.'
  }
  finally {
    if (isFlowActive(gen) && hGen === helpGeneration) helpLoading.value = false
  }
}

async function runScoring(submissionId: string) {
  const scorer = effectiveCommands.value.scoreSubmission
  if (!scorer) {
    scoreUi.value = { kind: 'pending' }
    return
  }
  if (!isOnline.value) {
    scoreUi.value = { kind: 'retryable_failure' }
    return
  }
  const gen = flowGeneration
  scoreBusy.value = true
  scoreUi.value = { kind: 'pending' }
  try {
    const outcome: LearnSessionScoreOutcome = await scorer({
      version: LEARN_SESSION_PUBLIC_API_VERSION,
      submissionId,
      idempotencyKey: `learn-session-score-${submissionId}`,
    })
    if (!isFlowActive(gen)) return
    if (outcome.status === 'scored') {
      const nextScore = resolveScoreUiFromResult({
        feedbackCodes: outcome.result.feedbackCodes,
      })
      scoreUi.value = nextScore
      if (nextScore.kind === 'scored') {
        notice.value = nextScore.passed ? 'Result ready: passed.' : 'Result ready: not yet.'
      }
      else if (nextScore.kind === 'invalid') {
        notice.value = 'Result couldn’t be counted.'
      }
      else {
        notice.value = 'Checking your result.'
      }
    }
    else if (outcome.status === 'scoring_pending') {
      scoreUi.value = { kind: 'pending' }
    }
    else if (outcome.status === 'retryable_failure') {
      scoreUi.value = { kind: 'retryable_failure' }
    }
    else if (outcome.status === 'reconciliation_required') {
      scoreUi.value = { kind: 'reconciliation_required' }
    }
    else if (outcome.status === 'invalid') {
      scoreUi.value = { kind: 'invalid' }
    }
    else {
      scoreUi.value = { kind: 'unavailable' }
    }
  }
  catch {
    if (!isFlowActive(gen)) return
    scoreUi.value = { kind: 'retryable_failure' }
  }
  finally {
    if (isFlowActive(gen)) scoreBusy.value = false
  }
}

async function submitCase() {
  if (busy.value) return
  const trimmedAnswer = applicationAnswer.value.trim()
  const trimmedTeachBack = teachBackAnswer.value.trim()

  answerMissing.value = trimmedAnswer.length === 0
  teachBackMissing.value = teachBackApplicable.value && trimmedTeachBack.length === 0
  confidenceMissing.value = confidence.value === null

  if (answerMissing.value || teachBackMissing.value || confidenceMissing.value) {
    if (answerMissing.value) void focusElement(answerFieldRef.value)
    else if (teachBackMissing.value) void focusElement(teachBackFieldRef.value)
    else if (confidenceMissing.value) void focusElement(confidenceRadioRefs.value[0])
    return
  }

  if (trimmedAnswer.length > MAX_RESPONSE_CODE_UNITS || trimmedTeachBack.length > MAX_RESPONSE_CODE_UNITS) {
    applicationSubmitError.value = {
      kind: 'rejected',
      title: 'Your answer wasn’t submitted',
      body: 'Shorten your text to 12,000 characters or fewer, then submit again.',
    }
    return
  }

  if (!isOnline.value) {
    applicationSubmitError.value = {
      kind: 'offline',
      title: 'Your answer wasn’t submitted',
      body: 'You’re offline. It’s still here on this device. Submit again when you’re back online.',
    }
    return
  }

  const proj = availableProjection.value
  const grant = applicationGrant.value
  const submitter = effectiveCommands.value.submitFinalBundle
  if (!proj || !grant || !submitter) {
    applicationSubmitError.value = {
      kind: 'rejected',
      title: 'Your answer wasn’t submitted',
      body: 'It’s still here on this device. Refresh the session and try again.',
      canRefresh: true,
    }
    return
  }

  const teachBackSlotId = proj.stageState.stages.teach_back.responseSlotId
  if (teachBackApplicable.value && !teachBackSlotId) {
    applicationSubmitError.value = {
      kind: 'rejected',
      title: 'Your answer wasn’t submitted',
      body: 'This session isn’t ready to save your explanation yet. Your draft is still here on this device. Refresh the session and try again.',
      canRefresh: true,
    }
    return
  }
  const payloadFingerprint = JSON.stringify([trimmedAnswer, teachBackApplicable.value ? trimmedTeachBack : null, confidence.value])
  if (applicationUnwrittenPayload !== null && applicationUnwrittenPayload !== payloadFingerprint) {
    applicationSubmitKey.value = null
  }
  applicationUnwrittenPayload = null
  applicationSubmitKey.value ??= createSessionCommandKey('learn-final-bundle')

  const gen = flowGeneration
  busy.value = true
  applicationSubmitError.value = null
  try {
    if (effectiveCommands.value.ensureSessionStarted) {
      const startedOk = await ensureStartedForCommand(gen)
      if (!isFlowActive(gen)) return
      if (!startedOk) {
        applicationSubmitError.value = {
          kind: 'request',
          title: 'Your answer wasn’t submitted',
          body: 'This session isn’t ready to submit right now. Refresh and try again.',
          canRefresh: true,
        }
        return
      }
    }
    const teachBackExpectedRevision = teachBackApplicable.value && teachBackSlotId
      ? (slotRevisions[teachBackSlotId] !== undefined || hydratedSlotIds.has(teachBackSlotId) || !effectiveCommands.value.readResponseState
          ? (slotRevisions[teachBackSlotId] ?? 1)
          : await resolveSlotRevision(gen, teachBackSlotId))
      : null
    if (!isFlowActive(gen)) return
    const submission = buildFinalApplicationSubmission({
      idempotencyKey: applicationSubmitKey.value,
      assessmentOpportunityId: grant.assessmentOpportunityId,
      expectedApplicationRevision: applicationRevision.value ?? grant.revision,
      applicationText: trimmedAnswer,
      confidence: confidence.value!,
      teachBack: teachBackApplicable.value && teachBackSlotId && teachBackExpectedRevision !== null
        ? {
            responseSlotId: teachBackSlotId,
            expectedRevision: teachBackExpectedRevision,
            text: trimmedTeachBack,
          }
        : null,
    })

    const receipt = await applicationSubmitRetry.run(() => submitter(submission)) as LearnResponseReceipt
    if (applicationSubmitRetry.disposed() || !isFlowActive(gen)) return

    if (isVerificationIncomplete(receipt) || receipt.kind === 'retryable') {
      applicationUnwrittenPayload = payloadFingerprint
      applicationSubmitError.value = {
        kind: 'request',
        title: 'Your answer wasn’t submitted',
        body: 'It’s still here on this device. Submit again.',
      }
      return
    }

    if (receipt.kind === 'rejected') {
      if (receipt.reasonCode === 'stale_revision' || receipt.reasonCode === 'already_accepted' || receipt.reasonCode === 'idempotency_conflict') {
        applicationSubmitKey.value = null
        if (teachBackSlotId) {
          Reflect.deleteProperty(slotRevisions, teachBackSlotId)
          hydratedSlotIds.delete(teachBackSlotId)
        }
        applicationSubmitError.value = {
          kind: 'conflict',
          title: 'This session changed in another tab',
          body: 'Refresh to see your saved answer.',
        }
        return
      }
      applicationSubmitKey.value = null
      applicationSubmitError.value = {
        kind: 'rejected',
        title: 'Your answer wasn’t submitted',
        body: receipt.reasonCode === 'evidence_unavailable'
          ? 'A source this case relies on changed. Your draft is still here on this device.'
          : 'It’s still here on this device. Submit again.',
      }
      return
    }

    // Sealed by server!
    localApplicationSealed.value = true
    sealedSubmissionId.value = receipt.submissionId
    sealedApplicationBody.value = { bodyAvailability: 'available', text: trimmedAnswer, submissionId: receipt.submissionId }
    if (teachBackApplicable.value) {
      sealedTeachBackBody.value = { bodyAvailability: 'available', text: trimmedTeachBack }
    }
    applicationSubmitKey.value = null
    purgeHelpDrawer()
    clearCaseDraft()
    viewStep.value = 'submitted'
    notice.value = 'Answer submitted and locked.'
    emit('completed')
    try {
      await effectiveCommands.value.refreshProjection?.()
    }
    catch { /* non-fatal post-seal refresh */ }
    if (!isFlowActive(gen)) return
    await runScoring(receipt.submissionId)
  }
  catch {
    if (applicationSubmitRetry.disposed() || !isFlowActive(gen)) return
    applicationSubmitError.value = {
      kind: 'request',
      title: 'Your answer wasn’t submitted',
      body: 'It’s still here on this device. Submit again.',
    }
  }
  finally {
    if (isFlowActive(gen)) busy.value = false
  }
}

async function refreshSession() {
  const gen = flowGeneration
  thresholdError.value = null
  applicationSubmitError.value = null
  formativeErrors.retrieval = null
  formativeErrors.prediction = null
  formativeErrors.practice = null
  hydratedSlotIds.clear()
  attemptedTeachBackRecoveryKeys.clear()
  for (const key of Object.keys(slotRevisions)) {
    Reflect.deleteProperty(slotRevisions, key)
  }
  try {
    await effectiveCommands.value.refreshProjection?.()
  }
  catch { /* allow canonical response recovery even if projection refresh fails */ }
  if (!isFlowActive(gen)) return
  await hydrateCanonicalResponses()
}

const unavailableCopy = computed(() => {
  const u = unavailableProjection.value
  if (!u) return null
  if (u.reasonCode === 'test_open' || u.recoveryAction === 'complete_open_test') {
    return {
      title: 'Paused while your check is open',
      body: 'Finish your open check, then come back to this session.',
      canRetry: false,
    }
  }
  if (u.recoveryAction === 'restore_evidence') {
    return {
      title: 'Sources need attention',
      body: 'Some source material for this session isn’t available right now. Nothing was lost.',
      canRetry: false,
    }
  }
  if (u.retryable) {
    return {
      title: 'This session isn’t ready yet',
      body: isOnline.value ? 'Nothing was lost. Try loading it again.' : 'Nothing was lost. Reconnect to try again.',
      canRetry: true,
    }
  }
  return {
    title: 'This session isn’t available right now',
    body: 'Nothing was lost. Return to Learn and try again later.',
    canRetry: false,
  }
})

const leaveLabel = computed(() => props.host === 'today' ? 'Back to Today' : 'Back to Learn')

const primaryButtonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const secondaryButtonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
</script>

<template>
  <div
    data-testid="learn-session-flow"
    :data-session-host="host"
    :data-session-step="viewStep"
    class="relative w-full"
  >
    <div :inert="helpDrawerOpen || undefined" data-testid="learn-session-flow-body">
      <p aria-live="polite" data-testid="learn-session-flow-live" class="sr-only">{{ notice }}</p>

    <!-- Header (Today or Canvas when showHeader is true) -->
    <header
      v-if="showHeader"
      :class="host === 'today' ? 'border-b border-border pb-5' : ''"
    >
      <div class="flex items-start justify-between gap-4">
        <div class="min-w-0">
          <p data-testid="learn-session-eyebrow" class="font-inter text-xs font-medium text-muted-foreground">
            <template v-if="host === 'today'">{{ todayEyebrowText }}</template>
            <template v-else>Void · {{ canvasIntent }}</template>
          </p>
          <h1
            :id="host === 'today' ? 'today-session-title' : 'learn-canvas-title'"
            data-testid="learn-session-title"
            :class="[
              'mt-2 font-dm-sans text-foreground',
              isOnYourOwnPhase
                ? 'text-base font-semibold'
                : 'text-xl font-bold tracking-tight sm:text-2xl',
            ]"
          >
            {{ titleText }}
          </h1>
        </div>
        <button
          v-if="host === 'today'"
          type="button"
          data-testid="learn-v2-leave"
          aria-label="Leave session"
          class="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          @click="emit('leave')"
        >
          <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Leave</span>
        </button>
      </div>

      <!-- Split progress bar: Study | On your own (omitted for direct Canvas application & unavailable projections) -->
      <div
        v-if="availableProjection && studyProgressSegments.length > 0"
        data-testid="learn-session-progress"
        class="mt-5 grid grid-cols-[3fr_1fr] gap-3"
        aria-label="Session progress"
        role="group"
      >
        <div class="min-w-0">
          <ol
            class="grid gap-1.5"
            :class="{
              'grid-cols-1': studyProgressSegments.length === 1,
              'grid-cols-2': studyProgressSegments.length === 2,
              'grid-cols-3': studyProgressSegments.length === 3,
              'grid-cols-4': studyProgressSegments.length >= 4,
            }"
          >
            <li v-for="segment in studyProgressSegments" :key="segment.id" class="min-w-0">
              <span
                class="block h-1.5 rounded-full"
                :class="segment.completed ? 'bg-primary' : 'bg-muted'"
              />
              <span class="sr-only">{{ segment.label }}<template v-if="segment.current">, current</template></span>
            </li>
          </ol>
          <p
            data-testid="learn-progress-study-label"
            class="mt-1.5 font-inter text-xs font-medium"
            :class="!isOnYourOwnPhase ? 'text-foreground' : 'text-muted-foreground'"
          >
            Study
          </p>
        </div>
        <div class="min-w-0 border-l border-border pl-3">
          <span
            class="block h-1.5 rounded-full"
            :class="isOnYourOwnPhase ? 'bg-primary' : 'bg-muted'"
          />
          <p
            data-testid="learn-progress-own-label"
            class="mt-1.5 font-inter text-xs font-medium leading-4"
            :class="isOnYourOwnPhase ? 'text-foreground' : 'text-muted-foreground'"
          >
            On your own<span v-if="isOnYourOwnPhase" class="sr-only">, current</span>
          </p>
        </div>
      </div>
    </header>

    <div class="mt-5 space-y-4">
      <!-- Offline status notice -->
      <div
        v-if="!isOnline"
        role="status"
        data-testid="learn-session-offline"
        class="flex items-start gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm leading-6 text-foreground"
      >
        <WifiOff class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <span>You’re offline. Your unfinished work stays on this device until you reconnect.</span>
      </div>

      <!-- Unavailable projection card -->
      <section
        v-if="unavailableProjection && unavailableCopy"
        data-testid="learn-session-unavailable"
        :data-unavailable-reason="unavailableProjection.reasonCode"
        class="rounded-xl border border-border bg-card p-4 sm:p-6"
      >
        <h2 class="flex items-start gap-2 font-dm-sans text-xl font-semibold text-foreground">
          <CircleAlert class="mt-1 h-5 w-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>{{ unavailableCopy.title }}</span>
        </h2>
        <p class="mt-2 text-[15px] leading-7 text-foreground">{{ unavailableCopy.body }}</p>
        <div class="mt-6 flex flex-wrap gap-3">
          <button
            v-if="unavailableCopy.canRetry && isOnline"
            type="button"
            data-testid="learn-session-unavailable-retry"
            :disabled="busy"
            :class="primaryButtonClass"
            @click="refreshSession"
          >
            <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            data-testid="learn-session-unavailable-leave"
            :class="unavailableCopy.canRetry && isOnline ? secondaryButtonClass : primaryButtonClass"
            @click="emit('leave')"
          >
            <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
            {{ leaveLabel }}
          </button>
        </div>
      </section>

      <!-- Active test-open pause inside an available projection -->
      <section
        v-else-if="availableProjection && availableProjection.stageState.activeTestOpen"
        data-testid="learn-session-test-open-paused"
        class="rounded-xl border border-border bg-card p-4 sm:p-6"
      >
        <h2 class="flex items-start gap-2 font-dm-sans text-xl font-semibold text-foreground">
          <CircleAlert class="mt-1 h-5 w-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>Paused while your check is open</span>
        </h2>
        <p class="mt-2 text-[15px] leading-7 text-foreground">
          Finish your open check, then come back to continue studying.
        </p>
        <div class="mt-6">
          <button type="button" data-testid="learn-session-paused-leave" :class="secondaryButtonClass" @click="emit('leave')">
            <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
            {{ leaveLabel }}
          </button>
        </div>
      </section>

      <!-- Main available session flow -->
      <template v-else-if="availableProjection">
        <!-- Honest retrieval skipped / unknown / evidence-unavailable notice (no fake retrieval task!) -->
        <div
          v-if="retrievalHonestNotice && (viewStep === 'prediction' || viewStep === 'explanation')"
          role="status"
          data-tone="neutral"
          data-testid="learn-session-retrieval-notice"
          class="flex items-start gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm leading-6 text-foreground"
        >
          <CircleAlert class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{{ retrievalHonestNotice }}</span>
        </div>

        <!-- 1. Formative study stages: retrieval, prediction, practice -->
        <section
          v-if="activeFormativeStage"
          :data-testid="`learn-session-stage-${activeFormativeStage}`"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            {{ formativeFieldMeta(activeFormativeStage).captionPrefix }} ·
            <span :class="surfaceProvenanceCaption(activeFormativePrompt).emphasized ? 'text-foreground' : ''">
              {{ surfaceProvenanceCaption(activeFormativePrompt).text }}
            </span>
          </p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">
            {{ formativeFieldMeta(activeFormativeStage).heading }}
          </h2>

          <template v-if="!activeFormativePrompt && !isFormativeCommitted(activeFormativeStage)">
            <div
              role="status"
              data-testid="learn-session-step-unavailable"
              class="mt-4 space-y-4"
            >
              <p class="text-[15px] leading-7 text-foreground">
                {{ isOnline ? 'This step is still loading. Refresh the session to continue.' : 'This step isn’t loaded yet. Reconnect to try again.' }}
              </p>
              <button
                v-if="isOnline"
                type="button"
                data-testid="learn-session-step-refresh"
                :disabled="busy"
                :class="secondaryButtonClass"
                @click="refreshSession"
              >
                <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                Refresh session
              </button>
            </div>
          </template>
          <template v-else>
            <div v-if="activeFormativePrompt" class="mt-3" data-testid="learn-session-stage-prompt">
              <LearnRichContent
                :body="activeFormativePrompt.body"
                :claims="claimsForSurface(availableProjection, activeFormativePrompt)"
                :allowed-claim-orders="activeFormativePrompt.claimOrders"
                :surface-id="activeFormativePrompt.surfaceId"
                :content-revision="availableProjection.contentRevision"
                :teaching-epoch-id="teachingEpochId"
                :forbidden-link-origins="forbiddenLinkOrigins"
                :plain-text-fallback-only="plainTextFallbackOnly"
                @citation-select="emit('citationSelect', $event)"
                @delivery-change="emit('deliveryChange', $event)"
              />
            </div>

            <p
              v-if="activeFormativeStage === 'practice' && activeFormativePrompt?.fadedPracticePrompt"
              data-testid="learn-session-faded-step-cue"
              class="mt-3 font-inter text-xs font-medium text-muted-foreground"
            >
              {{ activeFormativePrompt.fadedPracticePrompt.suppliedStepCount }} of {{ activeFormativePrompt.fadedPracticePrompt.totalSteps }} steps shown. Finish the remaining {{ Math.max(1, activeFormativePrompt.fadedPracticePrompt.totalSteps - activeFormativePrompt.fadedPracticePrompt.suppliedStepCount) === 1 ? 'step' : `${activeFormativePrompt.fadedPracticePrompt.totalSteps - activeFormativePrompt.fadedPracticePrompt.suppliedStepCount} steps` }}.
            </p>

            <!-- Before commit: text input + Save and compare -->
            <template v-if="!isFormativeCommitted(activeFormativeStage)">
              <div class="mt-5">
                <label :for="`${id}-${activeFormativeStage}`" class="block text-sm font-medium text-foreground">
                  {{ formativeFieldMeta(activeFormativeStage).label }}
                </label>
                <p :id="`${id}-${activeFormativeStage}-hint`" class="mt-1 text-sm leading-6 text-muted-foreground">
                  Writing “I’m not sure” is fine.
                </p>
                <textarea
                  :id="`${id}-${activeFormativeStage}`"
                  :ref="(el) => {
                    const target = el as HTMLTextAreaElement | null
                    if (activeFormativeStage === 'practice') practiceFieldRef = target
                    else if (activeFormativeStage === 'prediction') predictionFieldRef = target
                    else retrievalFieldRef = target
                  }"
                  v-model="formativeDrafts[activeFormativeStage]"
                  :data-testid="`learn-session-${activeFormativeStage}-input`"
                  rows="4"
                  :readonly="Boolean(pendingFeedbackGrant[activeFormativeStage])"
                  :maxlength="MAX_RESPONSE_CODE_UNITS"
                  :aria-invalid="formativeMissing[activeFormativeStage] || undefined"
                  :aria-describedby="formativeMissing[activeFormativeStage] ? `${id}-${activeFormativeStage}-hint ${id}-${activeFormativeStage}-error` : `${id}-${activeFormativeStage}-hint`"
                  :class="[
                    'mt-2 w-full rounded-lg border bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                    formativeMissing[activeFormativeStage] ? 'border-destructive' : 'border-input',
                  ]"
                />
                <p
                  v-if="formativeMissing[activeFormativeStage]"
                  :id="`${id}-${activeFormativeStage}-error`"
                  :data-testid="`learn-session-${activeFormativeStage}-missing`"
                  class="mt-2 flex items-start gap-2 text-sm font-medium text-foreground"
                >
                  <CircleAlert class="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
                  {{ formativeFieldMeta(activeFormativeStage).missingError }}
                </p>
              </div>

              <div
                v-if="formativeErrors[activeFormativeStage]"
                role="alert"
                :data-testid="`learn-session-${activeFormativeStage}-save-error`"
                class="mt-4 flex items-start gap-3 border-t border-border pt-4"
              >
                <WifiOff v-if="formativeErrors[activeFormativeStage]!.kind === 'offline'" class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
                <CircleAlert v-else class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
                <div class="min-w-0">
                  <p class="font-medium text-foreground">{{ formativeErrors[activeFormativeStage]!.title }}</p>
                  <p class="mt-1 text-sm leading-6 text-muted-foreground">{{ formativeErrors[activeFormativeStage]!.body }}</p>
                  <button
                    v-if="(formativeErrors[activeFormativeStage]!.kind === 'conflict' || formativeErrors[activeFormativeStage]!.canRefresh) && isOnline"
                    type="button"
                    data-testid="learn-session-conflict-refresh"
                    :class="[secondaryButtonClass, 'mt-3']"
                    @click="refreshSession"
                  >
                    <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                    Refresh session
                  </button>
                </div>
              </div>

              <div class="mt-6">
                <button
                  type="button"
                  :data-testid="`learn-session-${activeFormativeStage}-commit`"
                  :aria-disabled="busy || undefined"
                  :class="[primaryButtonClass, busy && 'cursor-not-allowed opacity-50']"
                  @click="commitFormative(activeFormativeStage)"
                >
                  {{ busy
                    ? (pendingFeedbackGrant[activeFormativeStage] ? 'Loading guide…' : 'Saving…')
                    : (pendingFeedbackGrant[activeFormativeStage] ? 'Load guide again' : 'Save and compare') }}
                  <ChevronRight v-if="!busy" class="h-4 w-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </template>

            <!-- After commit: locked quote + reference-comparison guide (never graded!) -->
            <template v-else>
              <figure class="mt-4" :data-testid="`learn-session-${activeFormativeStage}-saved`">
                <figcaption class="font-inter text-xs font-medium text-muted-foreground">Your answer</figcaption>
                <blockquote
                  v-if="formativeSaved[activeFormativeStage]?.bodyAvailability === 'available' && formativeSaved[activeFormativeStage]?.text"
                  class="mt-2 whitespace-pre-wrap break-words border-l-2 border-border pl-4 text-[15px] leading-7 text-foreground"
                >
                  {{ formativeSaved[activeFormativeStage]!.text }}
                </blockquote>
                <p
                  v-else-if="formativeSaved[activeFormativeStage]"
                  class="mt-2 text-sm leading-6 text-muted-foreground"
                >
                  Your saved answer isn’t available to display right now.
                </p>
                <blockquote
                  v-else-if="formativeDrafts[activeFormativeStage].trim()"
                  class="mt-2 whitespace-pre-wrap break-words border-l-2 border-border pl-4 text-[15px] leading-7 text-foreground"
                >
                  {{ formativeDrafts[activeFormativeStage].trim() }}
                </blockquote>
                <p v-else class="mt-2 text-sm leading-6 text-muted-foreground">
                  Your saved answer is recorded.
                </p>
              </figure>

            <div
              v-if="activeFormativeGuide"
              :data-testid="`learn-session-${activeFormativeStage}-guide`"
              :data-evaluation-status="activeFormativeGuide.comparisonGuide?.evaluationStatus ?? 'not_evaluated'"
              class="mt-6 border-t border-border pt-5"
            >
              <h3
                ref="compareHeadingRef"
                tabindex="-1"
                class="font-dm-sans text-base font-semibold text-foreground focus:outline-none"
              >
                {{ formativeFieldMeta(activeFormativeStage).compareHeading }}
              </h3>
              <p class="mt-1 font-inter text-xs font-medium text-muted-foreground">
                Read it next to yours.
              </p>
              <div class="mt-3">
                <LearnRichContent
                  :body="activeFormativeGuide.body"
                  :claims="claimsForSurface(availableProjection, activeFormativeGuide)"
                  :allowed-claim-orders="activeFormativeGuide.claimOrders"
                  :surface-id="activeFormativeGuide.surfaceId"
                  :content-revision="availableProjection.contentRevision"
                  :teaching-epoch-id="teachingEpochId"
                  :forbidden-link-origins="forbiddenLinkOrigins"
                  :plain-text-fallback-only="plainTextFallbackOnly"
                  @citation-select="emit('citationSelect', $event)"
                  @delivery-change="emit('deliveryChange', $event)"
                />
              </div>
              <template v-if="activeFormativeGuide.comparisonGuide?.essentialPoints.length">
                <p class="mt-4 text-sm font-medium text-foreground">Key ideas</p>
                <ul class="mt-2 list-disc space-y-1.5 pl-5 text-[15px] leading-7 text-foreground marker:text-muted-foreground">
                  <li v-for="(point, index) in activeFormativeGuide.comparisonGuide.essentialPoints" :key="index">
                    {{ point }}
                  </li>
                </ul>
              </template>
            </div>

            <div
              v-else-if="activeFormativeGuideUnavailable"
              role="status"
              data-testid="learn-session-guide-unavailable"
              class="mt-6 flex items-start gap-2 border-t border-border pt-5 text-sm leading-6 text-foreground"
            >
              <CircleAlert class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <span>Your answer is saved, but the comparison guide isn’t available right now.</span>
            </div>

            <div class="mt-6">
              <button
                type="button"
                data-testid="learn-session-continue"
                :class="primaryButtonClass"
                @click="advanceStudyStep"
              >
                Continue
                <ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
            </template>
          </template>
        </section>

        <!-- 2. Explanation stage -->
        <section
          v-else-if="viewStep === 'explanation'"
          data-testid="learn-session-stage-explanation"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Explanation ·
            <span :class="surfaceProvenanceCaption(explanationSurface).emphasized ? 'text-foreground' : ''">
              {{ surfaceProvenanceCaption(explanationSurface).text }}
            </span>
          </p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">{{ explanationHeadingText }}</h2>
          <template v-if="explanationSurface">
            <div class="mt-3">
              <LearnRichContent
                :body="explanationSurface.body"
                :claims="claimsForSurface(availableProjection, explanationSurface)"
                :allowed-claim-orders="explanationSurface.claimOrders"
                :surface-id="explanationSurface.surfaceId"
                :content-revision="availableProjection.contentRevision"
                :teaching-epoch-id="teachingEpochId"
                :forbidden-link-origins="forbiddenLinkOrigins"
                :plain-text-fallback-only="plainTextFallbackOnly"
                @citation-select="emit('citationSelect', $event)"
                @delivery-change="emit('deliveryChange', $event)"
              />
            </div>
            <div class="mt-6">
              <button type="button" data-testid="learn-session-continue" :class="primaryButtonClass" @click="advanceStudyStep">
                Continue
                <ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </template>
          <div v-else role="status" data-testid="learn-session-step-unavailable" class="mt-4 space-y-4">
            <p class="text-[15px] leading-7 text-foreground">
              {{ isOnline ? 'This explanation is still loading. Refresh the session to continue.' : 'This explanation isn’t loaded yet. Reconnect to try again.' }}
            </p>
            <button
              v-if="isOnline"
              type="button"
              data-testid="learn-session-step-refresh"
              :disabled="busy"
              :class="secondaryButtonClass"
              @click="refreshSession"
            >
              <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
              Refresh session
            </button>
          </div>
        </section>

        <!-- 3. Worked example study stage (ordinary study; zero assistance penalty) -->
        <section
          v-else-if="viewStep === 'worked_example'"
          data-testid="learn-session-stage-worked_example"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Worked example ·
            <span :class="surfaceProvenanceCaption(workedExampleSurface).emphasized ? 'text-foreground' : ''">
              {{ surfaceProvenanceCaption(workedExampleSurface).text }}
            </span>
          </p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">{{ workedExampleHeadingText }}</h2>
          <template v-if="workedExampleSurface">
            <div class="mt-3">
              <LearnRichContent
                :body="workedExampleSurface.body"
                :claims="claimsForSurface(availableProjection, workedExampleSurface)"
                :allowed-claim-orders="workedExampleSurface.claimOrders"
                :surface-id="workedExampleSurface.surfaceId"
                :content-revision="availableProjection.contentRevision"
                :teaching-epoch-id="teachingEpochId"
                :forbidden-link-origins="forbiddenLinkOrigins"
                :plain-text-fallback-only="plainTextFallbackOnly"
                @citation-select="emit('citationSelect', $event)"
                @delivery-change="emit('deliveryChange', $event)"
              />
            </div>
            <div class="mt-6">
              <button type="button" data-testid="learn-session-continue" :class="primaryButtonClass" @click="advanceStudyStep">
                Continue
                <ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </template>
          <div v-else role="status" data-testid="learn-session-step-unavailable" class="mt-4 space-y-4">
            <p class="text-[15px] leading-7 text-foreground">
              {{ isOnline ? 'This worked example is still loading. Refresh the session to continue.' : 'This worked example isn’t loaded yet. Reconnect to try again.' }}
            </p>
            <button
              v-if="isOnline"
              type="button"
              data-testid="learn-session-step-refresh"
              :disabled="busy"
              :class="secondaryButtonClass"
              @click="refreshSession"
            >
              <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
              Refresh session
            </button>
          </div>
        </section>

        <!-- 4. Teaching-only lower-tier completion (T1/T2, ineligible_no_t0: no fake application!) -->
        <section
          v-else-if="viewStep === 'teaching_only_done'"
          data-testid="learn-session-teaching-only-done"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">Study done</p>
          <h2 class="mt-2 font-dm-sans text-xl font-semibold text-foreground">
            No source-checked case yet
          </h2>
          <p class="mt-2 text-[15px] leading-7 text-foreground">
            This session used unverified study material only, so there isn’t a scored case to answer yet. Add accepted sources to try a checked case on this topic.
          </p>
          <div class="mt-6 flex flex-wrap gap-3">
            <button type="button" data-testid="learn-session-teaching-only-leave" :class="primaryButtonClass" @click="emit('leave')">
              <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ leaveLabel }}
            </button>
            <button
              v-if="workedExampleSurface"
              type="button"
              data-testid="learn-session-look-back"
              :class="secondaryButtonClass"
              @click="viewStep = 'worked_example'"
            >
              <BookOpen class="h-4 w-4 shrink-0" aria-hidden="true" />
              Look at the example again
            </button>
          </div>
        </section>

        <!-- 5. The Threshold (States 4 & 14: case names only, ZERO new-case prompt text!) -->
        <section
          v-else-if="viewStep === 'threshold'"
          data-testid="learn-session-threshold"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <template v-if="directCanvasApplication">
            <p class="font-inter text-xs font-medium text-muted-foreground">On your own</p>
            <h2
              ref="thresholdHeadingRef"
              tabindex="-1"
              class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
            >
              Next: a case you haven’t seen
            </h2>
            <p class="mt-2 text-[15px] leading-7 text-foreground">
              Answer it on your own. Help is there if you need it, and Budds notes it if you use it. There’s no time limit.
            </p>
          </template>
          <template v-else>
            <p class="font-inter text-xs font-medium text-muted-foreground">Study done</p>
            <h2
              ref="thresholdHeadingRef"
              tabindex="-1"
              class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
            >
              Next: a case you haven’t seen
            </h2>
            <p class="mt-2 text-[15px] leading-7 text-foreground">
              It uses the same idea on something different. Answer it on your own.
            </p>

            <template v-if="studySummaryItems.length > 0">
              <p class="mt-5 text-sm font-medium text-foreground">What you studied</p>
              <ul data-testid="learn-session-studied-list" class="mt-1 divide-y divide-border border-y border-border">
                <li
                  v-for="item in studySummaryItems"
                  :key="item.kind"
                  class="flex items-start gap-3 py-3"
                >
                  <BookOpen v-if="item.kind === 'worked_example'" class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <Pencil v-else class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-foreground">{{ item.label }}</p>
                    <p class="text-sm leading-6 text-muted-foreground">{{ item.title }}</p>
                  </div>
                </li>
              </ul>
            </template>

            <p class="mt-5 text-sm font-medium text-foreground">When you start</p>
            <ul class="mt-2 list-disc space-y-1.5 pl-5 text-[15px] leading-7 text-foreground marker:text-muted-foreground">
              <li>The lesson closes while you answer.</li>
              <li>Help is still there. If you use it, Budds notes that you had help.</li>
              <li>There’s no time limit.</li>
            </ul>
          </template>

          <div
            v-if="thresholdError"
            role="alert"
            data-testid="learn-session-threshold-error"
            class="mt-5 flex items-start gap-3 border-t border-border pt-4"
          >
            <WifiOff v-if="thresholdError.kind === 'offline'" class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <CircleAlert v-else class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <div class="min-w-0">
              <p class="font-medium text-foreground">{{ thresholdError.title }}</p>
              <p class="mt-1 text-sm leading-6 text-muted-foreground">{{ thresholdError.body }}</p>
              <button
                v-if="thresholdError.kind === 'conflict'"
                type="button"
                data-testid="learn-session-conflict-refresh"
                :class="[secondaryButtonClass, 'mt-3']"
                @click="refreshSession"
              >
                <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                Refresh session
              </button>
            </div>
          </div>

          <div class="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              data-testid="learn-session-start-case"
              :disabled="busy"
              :class="primaryButtonClass"
              @click="startNewCase"
            >
              Start the new case
              <ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>
            <button
              v-if="workedExampleSurface && !directCanvasApplication && !applicationGrant"
              type="button"
              data-testid="learn-session-look-back"
              :class="secondaryButtonClass"
              @click="viewStep = 'look_back'"
            >
              <BookOpen class="h-4 w-4 shrink-0" aria-hidden="true" />
              Look at the example again
            </button>
          </div>
        </section>

        <!-- 6. Looking back before starting (State 5: still studying, records NOTHING!) -->
        <section
          v-else-if="viewStep === 'look_back'"
          data-testid="learn-session-look-back-view"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">Worked example · still studying</p>
          <h2
            ref="lookBackHeadingRef"
            tabindex="-1"
            class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
          >
            {{ workedExampleHeadingText }}
          </h2>
          <div v-if="workedExampleSurface" class="mt-3">
            <LearnRichContent
              :body="workedExampleSurface.body"
              :claims="claimsForSurface(availableProjection, workedExampleSurface)"
              :allowed-claim-orders="workedExampleSurface.claimOrders"
              :surface-id="workedExampleSurface.surfaceId"
              :content-revision="availableProjection.contentRevision"
              :teaching-epoch-id="teachingEpochId"
              :forbidden-link-origins="forbiddenLinkOrigins"
              :plain-text-fallback-only="plainTextFallbackOnly"
              @citation-select="emit('citationSelect', $event)"
              @delivery-change="emit('deliveryChange', $event)"
            />
          </div>
          <div class="mt-6 border-t border-border pt-5">
            <p class="text-sm leading-6 text-foreground">
              Take as long as you like. The new case opens only when you start it.
            </p>
            <div class="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                data-testid="learn-session-start-case"
                :disabled="busy"
                :class="primaryButtonClass"
                @click="startNewCase"
              >
                Start the new case
                <ChevronRight class="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="learn-session-back-to-threshold"
                :class="secondaryButtonClass"
                @click="viewStep = 'threshold'"
              >
                Back
              </button>
            </div>
          </div>
        </section>

        <!-- 7. Opening the new case (State 6: server grant in flight, ZERO prompt text!) -->
        <section
          v-else-if="viewStep === 'opening'"
          data-testid="learn-session-opening"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p role="status" class="flex items-start gap-2 text-sm leading-6 text-foreground">
            <LoaderCircle class="mt-1 h-4 w-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
            <span class="min-w-0">Opening a new case…</span>
          </p>
          <div class="mt-4 space-y-2" aria-hidden="true">
            <div class="h-4 w-11/12 rounded bg-foreground/10" />
            <div class="h-4 w-9/12 rounded bg-foreground/10" />
          </div>
        </section>

        <!-- 8. No new case ready (State 13: novel case unavailable / exposed) -->
        <section
          v-else-if="viewStep === 'no_case'"
          data-testid="learn-session-no-case"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">Study done</p>
          <div class="mt-2">
            <h2 class="flex items-start gap-2 font-dm-sans text-xl font-semibold text-foreground">
              <CircleAlert class="mt-1 h-5 w-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <span>There isn’t a new case ready yet</span>
            </h2>
            <p class="mt-2 text-[15px] leading-7 text-foreground">
              <template v-if="host === 'today'">
                Your next case has to be one you haven’t seen. Budds couldn’t find one for this topic right now. Your practice is saved, and the case will be on Today when it’s ready.
              </template>
              <template v-else>
                Your next case has to be one you haven’t seen. Budds couldn’t find one for this topic right now. Your progress is saved.
              </template>
            </p>
          </div>
          <template v-if="studySummaryItems.length > 0">
            <p class="mt-5 text-sm font-medium text-foreground">What you studied</p>
            <ul class="mt-1 divide-y divide-border border-y border-border">
              <li v-for="item in studySummaryItems" :key="item.kind" class="flex items-start gap-3 py-3">
                <BookOpen v-if="item.kind === 'worked_example'" class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <Pencil v-else class="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div class="min-w-0">
                  <p class="text-sm font-medium text-foreground">{{ item.label }}</p>
                  <p class="text-sm leading-6 text-muted-foreground">{{ item.title }}</p>
                </div>
              </li>
            </ul>
          </template>
          <div class="mt-6 flex flex-wrap gap-3">
            <button type="button" data-testid="learn-session-no-case-leave" :class="primaryButtonClass" @click="emit('leave')">
              <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ leaveLabel }}
            </button>
            <button
              v-if="workedExampleSurface && !applicationGrant"
              type="button"
              data-testid="learn-session-look-back"
              :class="secondaryButtonClass"
              @click="viewStep = 'look_back'"
            >
              <BookOpen class="h-4 w-4 shrink-0" aria-hidden="true" />
              Look at the example again
            </button>
          </div>
        </section>

        <!-- 9. The new case, on your own (States 7, 8, 9, 10, 11: ONLY after verified server grant!) -->
        <section
          v-else-if="viewStep === 'case' && authorizedApplicationSurface"
          data-testid="learn-session-case"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div
            v-if="draftRestored"
            role="status"
            data-tone="neutral"
            data-testid="learn-session-draft-restored"
            class="mb-5 flex items-start gap-3 border-b border-border pb-4"
          >
            <RotateCw class="mt-0.5 h-5 w-5 shrink-0 text-foreground" aria-hidden="true" />
            <div class="min-w-0">
              <p class="font-medium text-foreground">Same case, same draft</p>
              <p class="mt-1 text-sm leading-6 text-muted-foreground">We brought back your unfinished answer from this device. Nothing was sent.</p>
            </div>
          </div>

          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex flex-wrap items-center gap-3">
              <h2
                ref="caseHeadingRef"
                tabindex="-1"
                class="font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
              >
                A new case
              </h2>
              <span
                v-if="hadHelp"
                data-testid="learn-session-had-help"
                class="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-inter text-xs font-medium text-foreground"
              >
                <HelpCircle class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                Had help
              </span>
            </div>
            <button
              ref="helpButtonRef"
              type="button"
              data-testid="learn-session-help-button"
              :class="secondaryButtonClass"
              @click="openHelpSheet"
            >
              <HelpCircle class="h-4 w-4 shrink-0" aria-hidden="true" />
              Help
            </button>
          </div>

          <div class="mt-3" data-testid="learn-session-case-prompt">
            <LearnRichContent
              v-if="authorizedApplicationSurface.body"
              :body="authorizedApplicationSurface.body"
              :claims="authorizedApplicationSurface.surface ? claimsForSurface(availableProjection, authorizedApplicationSurface.surface) : []"
              :allowed-claim-orders="authorizedApplicationSurface.claimOrders"
              :surface-id="authorizedApplicationSurface.surfaceId"
              :content-revision="availableProjection.contentRevision"
              :teaching-epoch-id="teachingEpochId"
              :forbidden-link-origins="forbiddenLinkOrigins"
              :plain-text-fallback-only="plainTextFallbackOnly"
              @citation-select="emit('citationSelect', $event)"
              @delivery-change="emit('deliveryChange', $event)"
            />
            <p v-else class="whitespace-pre-wrap text-[15px] leading-7 text-foreground">
              {{ authorizedApplicationSurface.plainText }}
            </p>
          </div>

          <!-- Your answer -->
          <div class="mt-5">
            <label :for="`${id}-answer`" class="block text-sm font-medium text-foreground">Your answer</label>
            <textarea
              :id="`${id}-answer`"
              ref="answerFieldRef"
              v-model="applicationAnswer"
              data-testid="learn-session-answer"
              rows="5"
              :maxlength="MAX_RESPONSE_CODE_UNITS"
              placeholder="Work it out in your own words."
              :aria-invalid="answerMissing || undefined"
              :aria-describedby="answerMissing ? `${id}-answer-error` : undefined"
              :class="[
                'mt-2 w-full rounded-lg border bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                answerMissing ? 'border-destructive' : 'border-input',
              ]"
            />
            <p
              v-if="answerMissing"
              :id="`${id}-answer-error`"
              data-testid="learn-session-answer-error"
              class="mt-2 flex items-start gap-2 text-sm font-medium text-foreground"
            >
              <CircleAlert class="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              Write your answer before you submit.
            </p>
          </div>

          <!-- Teach-back (Explain the idea to a friend) when applicable -->
          <div v-if="teachBackApplicable" class="mt-5">
            <label :for="`${id}-teach-back`" class="block text-sm font-medium text-foreground">
              Explain the idea to a friend
            </label>
            <div v-if="teachBackPromptSurface" class="mt-1 text-sm leading-6 text-muted-foreground" data-testid="learn-session-teach-back-prompt">
              <LearnRichContent
                :body="teachBackPromptSurface.body"
                :claims="claimsForSurface(availableProjection, teachBackPromptSurface)"
                :allowed-claim-orders="teachBackPromptSurface.claimOrders"
                :surface-id="teachBackPromptSurface.surfaceId"
                :content-revision="availableProjection.contentRevision"
                :teaching-epoch-id="teachingEpochId"
                :forbidden-link-origins="forbiddenLinkOrigins"
                :plain-text-fallback-only="plainTextFallbackOnly"
                :show-sources-row="false"
                @citation-select="emit('citationSelect', $event)"
                @delivery-change="emit('deliveryChange', $event)"
              />
            </div>
            <textarea
              :id="`${id}-teach-back`"
              ref="teachBackFieldRef"
              v-model="teachBackAnswer"
              data-testid="learn-session-teach-back"
              rows="3"
              :maxlength="MAX_RESPONSE_CODE_UNITS"
              placeholder="How would you explain the method?"
              :aria-invalid="teachBackMissing || undefined"
              :aria-describedby="teachBackMissing ? `${id}-teach-back-error` : undefined"
              :class="[
                'mt-2 w-full rounded-lg border bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                teachBackMissing ? 'border-destructive' : 'border-input',
              ]"
            />
            <p
              v-if="teachBackMissing"
              :id="`${id}-teach-back-error`"
              data-testid="learn-session-teach-back-error"
              class="mt-2 flex items-start gap-2 text-sm font-medium text-foreground"
            >
              <CircleAlert class="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              Write your explanation before you submit.
            </p>
          </div>

          <!-- Confidence 1-5 -->
          <fieldset
            class="mt-5"
            :aria-describedby="confidenceMissing ? `${id}-conf-help ${id}-conf-error` : `${id}-conf-help`"
          >
            <legend class="text-sm font-medium text-foreground">How sure are you?</legend>
            <p :id="`${id}-conf-help`" class="mt-1 text-sm leading-6 text-muted-foreground">
              There’s no right answer to this one.
            </p>
            <div class="mt-3 grid grid-cols-5 gap-2">
              <label v-for="value in [1, 2, 3, 4, 5]" :key="value" class="cursor-pointer">
                <input
                  ref="confidenceRadioRefs"
                  v-model.number="confidence"
                  type="radio"
                  :name="`${id}-confidence`"
                  :value="value"
                  :data-testid="`learn-session-confidence-${value}`"
                  class="peer sr-only"
                >
                <span
                  :class="[
                    'flex min-h-11 items-center justify-center rounded-lg border bg-background text-sm font-medium text-muted-foreground peer-checked:border-primary peer-checked:bg-primary/15 peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--learn-focus-ring)] hover:border-foreground/40',
                    confidenceMissing ? 'border-destructive' : 'border-input',
                  ]"
                >
                  {{ value }}
                </span>
                <span class="sr-only"> out of 5</span>
              </label>
            </div>
            <div class="mt-1.5 flex justify-between font-inter text-xs font-medium text-muted-foreground" aria-hidden="true">
              <span>Guessing</span>
              <span>Certain</span>
            </div>
            <p
              v-if="confidenceMissing"
              :id="`${id}-conf-error`"
              data-testid="learn-session-confidence-error"
              class="mt-2 flex items-start gap-2 text-sm font-medium text-foreground"
            >
              <CircleAlert class="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              Choose how sure you are.
            </p>
          </fieldset>

          <p class="mt-5 text-sm leading-6 text-foreground">
            {{ teachBackApplicable ? 'Answer all three parts to submit. Writing “I’m not sure” is fine.' : 'Answer both parts to submit. Writing “I’m not sure” is fine.' }}
          </p>

          <div
            v-if="applicationSubmitError"
            role="alert"
            data-testid="learn-session-submit-error"
            class="mt-5 flex items-start gap-3 border-t border-border pt-4"
          >
            <WifiOff v-if="applicationSubmitError.kind === 'offline'" class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <CircleAlert v-else class="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <div class="min-w-0">
              <p class="font-medium text-foreground">{{ applicationSubmitError.title }}</p>
              <p class="mt-1 text-sm leading-6 text-muted-foreground">{{ applicationSubmitError.body }}</p>
              <button
                v-if="(applicationSubmitError.kind === 'conflict' || applicationSubmitError.canRefresh) && isOnline"
                type="button"
                data-testid="learn-session-conflict-refresh"
                :class="[secondaryButtonClass, 'mt-3']"
                @click="refreshSession"
              >
                <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                Refresh session
              </button>
            </div>
          </div>

          <div class="mt-6">
            <button
              type="button"
              data-testid="learn-session-submit"
              :aria-disabled="busy || undefined"
              :class="[primaryButtonClass, busy && 'cursor-not-allowed opacity-50']"
              @click="submitCase"
            >
              {{ busy ? 'Submitting…' : 'Submit' }}
            </button>
          </div>
        </section>

        <!-- Fallback when case prompt is unavailable or revoked mid-attempt -->
        <section
          v-else-if="viewStep === 'case'"
          data-testid="learn-session-case-unavailable"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <h2 class="flex items-start gap-2 font-dm-sans text-xl font-semibold text-foreground">
            <CircleAlert class="mt-1 h-5 w-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span>This case isn’t available right now</span>
          </h2>
          <p class="mt-2 text-[15px] leading-7 text-foreground">
            {{ isOnline ? 'Nothing was lost. Try reloading this session, or return later.' : 'Nothing was lost. Reconnect to try again.' }}
          </p>
          <div class="mt-6 flex flex-wrap gap-3">
            <button v-if="isOnline" type="button" data-testid="learn-session-case-retry" :disabled="busy" :class="primaryButtonClass" @click="refreshSession">
              <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
              Try again
            </button>
            <button type="button" data-testid="learn-session-case-leave" :class="secondaryButtonClass" @click="emit('leave')">
              <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ leaveLabel }}
            </button>
          </div>
        </section>

        <!-- 10. Submitted & sealed (State 12 + scoring/recovery states + post-seal teach-back guide + free example reopen) -->
        <template v-else-if="viewStep === 'submitted'">
          <section data-testid="learn-session-submitted" class="rounded-xl border border-border bg-card p-4 sm:p-6">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <h2
                ref="submittedHeadingRef"
                tabindex="-1"
                class="font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
              >
                Submitted
              </h2>
              <span
                v-if="hadHelp"
                data-testid="learn-session-had-help"
                class="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-inter text-xs font-medium text-foreground"
              >
                <HelpCircle class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                Had help
              </span>
            </div>

            <!-- Scoring status / recovery / result -->
            <div data-testid="learn-session-score-status" :data-score-state="scoreUi.kind" class="mt-2">
              <p v-if="scoreUi.kind === 'pending'" role="status" class="flex items-start gap-2 text-sm leading-6 text-foreground">
                <LoaderCircle class="mt-1 h-4 w-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
                <span class="min-w-0">Budds is reading your answer. Feedback on it will appear here; you can leave and come back.</span>
              </p>

              <div v-else-if="scoreUi.kind === 'retryable_failure'" role="status" class="space-y-3">
                <p class="flex items-start gap-2 text-sm font-medium leading-6 text-foreground">
                  <TriangleAlert class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                  <span>Scoring stopped before it finished. This wasn’t your answer’s fault. Your answer is saved.</span>
                </p>
                <button
                  v-if="activeSubmissionId"
                  type="button"
                  data-testid="learn-session-retry-score"
                  :disabled="scoreBusy || !isOnline"
                  :class="secondaryButtonClass"
                  @click="runScoring(activeSubmissionId)"
                >
                  <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                  Try scoring again
                </button>
              </div>

              <p v-else-if="scoreUi.kind === 'reconciliation_required'" role="status" class="flex items-start gap-2 text-sm leading-6 text-foreground">
                <Clock class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <span class="min-w-0">We couldn’t confirm your result. Budds won’t guess. Your saved answer will be checked again and the result will appear here. You don’t need to answer again.</span>
              </p>

              <div v-else-if="scoreUi.kind === 'unavailable'" role="status" class="space-y-3">
                <p class="flex items-start gap-2 text-sm leading-6 text-foreground">
                  <Clock class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                  <span class="min-w-0">Scoring isn’t available right now. Your answer is saved and hasn’t been excluded. Check back later.</span>
                </p>
                <button
                  v-if="activeSubmissionId && isOnline"
                  type="button"
                  data-testid="learn-session-retry-score"
                  :disabled="scoreBusy"
                  :class="secondaryButtonClass"
                  @click="runScoring(activeSubmissionId)"
                >
                  <RotateCw class="h-4 w-4 shrink-0" aria-hidden="true" />
                  Try scoring again
                </button>
              </div>

              <p v-else-if="scoreUi.kind === 'invalid'" role="status" class="flex items-start gap-2 text-sm leading-6 text-foreground">
                <TriangleAlert class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <span class="min-w-0">This answer couldn’t be scored. It won’t count for or against you.</span>
              </p>

              <div v-else-if="scoreUi.kind === 'scored'" role="status" class="space-y-1">
                <p v-if="scoreUi.passed" class="flex items-start gap-2 text-sm font-medium leading-6 text-foreground">
                  <CircleCheck class="mt-1 h-4 w-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                  <span>{{ scoreUi.assisted ? 'Passed with help' : 'Passed' }}</span>
                </p>
                <p v-else class="flex items-start gap-2 text-sm font-medium leading-6 text-foreground">
                  <BookOpen class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                  <span>Not yet. That’s common, and it’s why we check.</span>
                </p>
              </div>
            </div>

            <!-- Sealed answer quote -->
            <figure class="mt-4" data-testid="learn-session-sealed-answer">
              <figcaption class="font-inter text-xs font-medium text-muted-foreground">Your answer</figcaption>
              <blockquote
                v-if="sealedApplicationBody?.bodyAvailability === 'available' && sealedApplicationBody.text"
                class="mt-2 whitespace-pre-wrap break-words border-l-2 border-border pl-4 text-[15px] leading-7 text-foreground"
              >
                {{ sealedApplicationBody.text }}
              </blockquote>
              <p v-else class="mt-2 text-sm leading-6 text-muted-foreground">
                Your saved answer is locked and recorded.
              </p>
            </figure>

            <!-- Post-seal teach-back comparison guide (ONLY shown AFTER application is sealed!) -->
            <div
              v-if="authorizedTeachBackGuide"
              data-testid="learn-session-teach-back-guide"
              :data-evaluation-status="authorizedTeachBackGuide.comparisonGuide?.evaluationStatus ?? 'not_evaluated'"
              class="mt-6 border-t border-border pt-5"
            >
              <h3 class="font-dm-sans text-base font-semibold text-foreground">
                {{ scoreUi.kind === 'scored' ? 'Compare your explanation' : 'While you wait: compare your explanation' }}
              </h3>
              <p class="mt-1 font-inter text-xs font-medium text-muted-foreground">
                A general guide from your sources, not feedback on your answer.
              </p>

              <figure v-if="sealedTeachBackBody?.bodyAvailability === 'available' && sealedTeachBackBody.text" class="mt-4">
                <figcaption class="font-inter text-xs font-medium text-muted-foreground">You wrote</figcaption>
                <blockquote class="mt-2 whitespace-pre-wrap break-words border-l-2 border-border pl-4 text-[15px] leading-7 text-foreground">
                  {{ sealedTeachBackBody.text }}
                </blockquote>
              </figure>

              <div class="mt-4">
                <LearnRichContent
                  :body="authorizedTeachBackGuide.body"
                  :claims="claimsForSurface(availableProjection, authorizedTeachBackGuide)"
                  :allowed-claim-orders="authorizedTeachBackGuide.claimOrders"
                  :surface-id="authorizedTeachBackGuide.surfaceId"
                  :content-revision="availableProjection.contentRevision"
                  :teaching-epoch-id="teachingEpochId"
                  :forbidden-link-origins="forbiddenLinkOrigins"
                  :plain-text-fallback-only="plainTextFallbackOnly"
                  @citation-select="emit('citationSelect', $event)"
                  @delivery-change="emit('deliveryChange', $event)"
                />
              </div>

              <template v-if="authorizedTeachBackGuide.comparisonGuide?.essentialPoints.length">
                <ul class="mt-2 list-disc space-y-1.5 pl-5 text-[15px] leading-7 text-foreground marker:text-muted-foreground">
                  <li v-for="(point, index) in authorizedTeachBackGuide.comparisonGuide.essentialPoints" :key="index">
                    {{ point }}
                  </li>
                </ul>
              </template>
            </div>
          </section>

          <div class="flex flex-wrap gap-3">
            <button type="button" data-testid="learn-session-submitted-leave" :class="secondaryButtonClass" @click="emit('leave')">
              <ArrowLeft class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ leaveLabel }}
            </button>
            <button
              v-if="workedExampleSurface"
              ref="postSealExampleButtonRef"
              type="button"
              data-testid="learn-session-post-seal-example"
              :class="secondaryButtonClass"
              @click="openPostSealExampleFreely"
            >
              <BookOpen class="h-4 w-4 shrink-0" aria-hidden="true" />
              Look at the example again
            </button>
          </div>
        </template>
      </template>
      </div>
    </div>

    <!-- Approved dimmed Help drawer (and free post-seal example drawer) -->
    <SessionFlowHelpDrawer
      v-if="availableProjection"
      :open="helpDrawerOpen"
      :mode="helpDrawerMode"
      :post-seal-free-reopen="helpDrawerPostSeal"
      :loading="helpLoading"
      :error="helpError"
      :worked-example-available="workedExampleAvailable"
      :worked-example-title="workedExampleTitle"
      :worked-example-body="(helpDrawerPostSeal || hadHelp) ? (serverWorkedExampleOverride?.body ?? workedExampleSurface?.body ?? null) : null"
      :worked-example-claims="(helpDrawerPostSeal || hadHelp) ? (serverWorkedExampleOverride?.claims ?? claimsForSurface(availableProjection, workedExampleSurface)) : []"
      :worked-example-allowed-claim-orders="(helpDrawerPostSeal || hadHelp) ? (serverWorkedExampleOverride?.allowedClaimOrders ?? workedExampleSurface?.claimOrders) : undefined"
      :worked-example-surface-id="workedExampleSurface?.surfaceId ?? null"
      :content-revision="availableProjection.contentRevision"
      :hint-available="!helpDrawerPostSeal"
      :hint-body="serverHintContent?.body ?? (serverHintContent?.plainText ? null : (releasedHintSurface?.body ?? null))"
      :hint-plain-text="serverHintContent?.plainText ?? null"
      :hint-claims="serverHintContent?.body ? serverHintContent.claims : (serverHintContent?.plainText ? [] : (releasedHintSurface ? claimsForSurface(availableProjection, releasedHintSurface) : []))"
      :hint-allowed-claim-orders="serverHintContent?.body ? serverHintContent.allowedClaimOrders : (serverHintContent?.plainText ? undefined : releasedHintSurface?.claimOrders)"
      :teaching-epoch-id="teachingEpochId"
      :forbidden-link-origins="forbiddenLinkOrigins"
      :plain-text-fallback-only="plainTextFallbackOnly"
      @close="closeHelpDrawer"
      @select-example="requestHelpFromServer('worked_example')"
      @select-hint="requestHelpFromServer('progressive_hint')"
      @citation-select="emit('citationSelect', $event)"
      @delivery-change="emit('deliveryChange', $event)"
    />
  </div>
</template>
