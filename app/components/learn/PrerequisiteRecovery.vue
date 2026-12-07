<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import {
  ArrowLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  ListOrdered,
  LoaderCircle,
  Lock,
  RefreshCw,
  RotateCcw,
  X,
} from '@lucide/vue'
import {
  createRecoveryIdempotencyKey,
  extractPayloadMetadata,
  formatHeaderInfo,
  parsePrerequisiteRecoveryModel,
  safePrerequisiteRecoveryHref,
  sanitizePrerequisiteLearnerText,
  subHeadingTagFor,
  type PrerequisiteRecoveryBlockerItem,
  type PrerequisiteRecoveryHeadingTag,
  type PrerequisiteRecoveryHost,
  type PrerequisiteSkipAheadCitation,
  type PrerequisiteSkipAheadController,
  type PrerequisiteSkipAheadQuestion,
  type PrerequisiteSkipAheadSubmissionOutcome,
} from '~/components/learn/prerequisite-recovery-model'

const props = withDefaults(defineProps<{
  host?: PrerequisiteRecoveryHost
  studySessionId?: string | null
  sessionRevision?: number | null
  contentRevision?: number | null
  payload?: unknown
  onRetry?: (() => void | Promise<void>) | null
  onLeave?: (() => void | Promise<void>) | null
  onReload?: (() => void | Promise<void>) | null
  onReviewSources?: ((blocker?: PrerequisiteRecoveryBlockerItem) => void | Promise<void>) | null
  onStudyPrerequisite?: ((blocker: PrerequisiteRecoveryBlockerItem) => void | Promise<void>) | null
  onResumeSession?: (() => void | Promise<void>) | null
  onStartSession?: (() => void | Promise<void>) | null
  skipAheadCheck?: PrerequisiteSkipAheadController | null
  reviewSourcesHref?: string | null
  resumeHref?: string | null
  studyTargets?: Readonly<Record<string, string | null | undefined>> | null
  objectiveTitles?: Readonly<Record<string, string | null | undefined>> | null
  throughTitles?: Readonly<Record<string, string | null | undefined>> | null
  sessionTitle?: string | null
  voidTitle?: string | null
  estimatedMinutes?: number | null
  hideTimeGuidance?: boolean
  showHeader?: boolean
  headingTag?: PrerequisiteRecoveryHeadingTag
  active?: boolean
}>(), {
  host: 'today',
  studySessionId: null,
  sessionRevision: null,
  contentRevision: null,
  onRetry: null,
  onLeave: null,
  onReload: null,
  onReviewSources: null,
  onStudyPrerequisite: null,
  onResumeSession: null,
  onStartSession: null,
  skipAheadCheck: null,
  reviewSourcesHref: null,
  resumeHref: null,
  studyTargets: null,
  objectiveTitles: null,
  throughTitles: null,
  sessionTitle: null,
  voidTitle: null,
  estimatedMinutes: null,
  hideTimeGuidance: false,
  showHeader: true,
  headingTag: 'h2',
  active: true,
})

type ActiveCheckStage =
  | 'question'
  | 'pending'
  | 'retryable_failure'
  | 'unconfirmed'
  | 'passed_ready'
  | 'failed'

interface ActiveCheckState {
  blocker: PrerequisiteRecoveryBlockerItem
  question: PrerequisiteSkipAheadQuestion
  stage: ActiveCheckStage
  answer: string
  confidence: 1 | 2 | 3 | 4 | 5 | null
  idempotencyKey: string
  submissionId: string | null
  savedWhenLabel: string | null
  recheckAtLabel: string | null
  feedback: string | null
  sourceLine: string | null
  citations: readonly PrerequisiteSkipAheadCitation[]
  readySummary: string | null
}

const MAX_CHECK_ANSWER_LENGTH = 12_000
const CONFIDENCE_OPTIONS = [1, 2, 3, 4, 5] as const

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const primaryButtonClass = `inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-center text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`
const secondaryButtonClass = `inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-border bg-background px-5 py-2 text-center text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 dark:border-input ${focusRingClass}`
const inlineActionClass = `inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-primary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`

const id = useId()
const headerTitleId = `${id}-session-title`
const seeAllHeadingId = `${id}-see-all-heading`
const confidenceEndsId = `${id}-confidence-ends`
const confidenceName = `${id}-confidence`

const rootRef = ref<HTMLElement | null>(null)
const cardHeadingRef = ref<HTMLElement | null>(null)
const checkHeadingRef = ref<HTMLElement | null>(null)
const checkTextareaRef = ref<HTMLTextAreaElement | null>(null)
const seeAllTriggerRef = ref<HTMLButtonElement | null>(null)
const dialogRef = ref<HTMLElement | null>(null)
const dialogHeadingRef = ref<HTMLElement | null>(null)
const dialogCloseRef = ref<HTMLButtonElement | null>(null)

const busy = ref(false)
const seeAllOpen = ref(false)
const cardActionError = ref<string | null>(null)
const dialogActionError = ref<string | null>(null)
const checkValidationError = ref<string | null>(null)
const recentPassedMessage = ref<string | null>(null)
const completedStepCount = ref(0)
const initialTotalBlockers = ref<number | null>(null)

const serverOverridePayload = shallowRef<unknown>(undefined)
const activeCheck = ref<ActiveCheckState | null>(null)

let seeAllOpener: HTMLElement | null = null
let disposed = false
let actionGeneration = 0
let payloadEpoch = 0

const VALID_SKIP_AHEAD_OUTCOME_STATUSES = new Set([
  'passed',
  'failed',
  'pending',
  'retryable_failure',
  'unconfirmed',
  'reconciliation_required',
  'stale_conflict',
  'evidence_unavailable',
])

function isValidSkipAheadOutcome(value: unknown): value is PrerequisiteSkipAheadSubmissionOutcome {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && typeof (value as { status?: unknown }).status === 'string'
    && VALID_SKIP_AHEAD_OUTCOME_STATUSES.has((value as { status: string }).status)
  )
}

function normalizeSubmissionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

// Learn Standard #16: polite live region resets after settlement so repeated actions re-announce cleanly.
const liveAnnouncement = ref('')
let announcementToken = 0
let announcementResetTimer: ReturnType<typeof setTimeout> | undefined

function clearAnnouncementTimer() {
  if (announcementResetTimer !== undefined) {
    clearTimeout(announcementResetTimer)
    announcementResetTimer = undefined
  }
}

function resetAnnouncement() {
  announcementToken++
  clearAnnouncementTimer()
  liveAnnouncement.value = ''
}

async function announce(message: string) {
  const cleaned = message.trim()
  if (!cleaned) return
  const token = ++announcementToken
  clearAnnouncementTimer()
  liveAnnouncement.value = ''
  await nextTick()
  if (disposed || token !== announcementToken) return
  liveAnnouncement.value = cleaned
  announcementResetTimer = setTimeout(() => {
    if (!disposed && token === announcementToken) {
      liveAnnouncement.value = ''
      announcementResetTimer = undefined
    }
  }, 1_000)
}

function mergeNullMaps<T>(...maps: Array<Readonly<Record<string, T>> | null | undefined>): Record<string, T> {
  const result = Object.create(null) as Record<string, T>
  for (const map of maps) {
    if (!map) continue
    for (const key of Object.keys(map)) {
      result[key] = map[key]!
    }
  }
  return result
}

const basePayloadMetadata = computed(() => extractPayloadMetadata(props.payload, props.host))
const propsOverrideMetadata = computed(() =>
  extractPayloadMetadata(null, props.host, {
    sessionTitle: props.sessionTitle,
    voidTitle: props.voidTitle,
    estimatedMinutes: props.estimatedMinutes,
    hideTimeGuidance: props.hideTimeGuidance,
    reviewSourcesHref: props.reviewSourcesHref,
    resumeHref: props.resumeHref,
    studyTargets: props.studyTargets,
    objectiveTitles: props.objectiveTitles,
    throughTitles: props.throughTitles,
    skipAheadCheck: props.skipAheadCheck,
  }),
)

function buildMergedMetadata(overrideSource: unknown) {
  const base = basePayloadMetadata.value
  const override = overrideSource !== undefined ? extractPayloadMetadata(overrideSource, props.host) : null
  const explicit = propsOverrideMetadata.value
  const sessionTitle = explicit.header.sessionTitle ?? override?.header.sessionTitle ?? base.header.sessionTitle
  const voidTitle = explicit.header.voidTitle ?? override?.header.voidTitle ?? base.header.voidTitle
  const estimatedMinutes = explicit.estimatedMinutes ?? override?.estimatedMinutes ?? base.estimatedMinutes
  const hideTimeGuidance = props.hideTimeGuidance || (override?.hideTimeGuidance ?? false) || base.hideTimeGuidance
  return {
    header: formatHeaderInfo({
      host: props.host,
      sessionTitle,
      voidTitle,
      estimatedMinutes,
      hideTimeGuidance,
    }),
    estimatedMinutes,
    hideTimeGuidance,
    reviewSourcesHref: explicit.reviewSourcesHref ?? override?.reviewSourcesHref ?? base.reviewSourcesHref,
    resumeHref: explicit.resumeHref ?? override?.resumeHref ?? base.resumeHref,
    studyTargets: mergeNullMaps(base.studyTargets, override?.studyTargets, explicit.studyTargets),
    objectiveTitles: mergeNullMaps(base.objectiveTitles, override?.objectiveTitles, explicit.objectiveTitles),
    throughTitles: mergeNullMaps(base.throughTitles, override?.throughTitles, explicit.throughTitles),
    skipAheadCheck: explicit.skipAheadCheck ?? override?.skipAheadCheck ?? base.skipAheadCheck,
    onStudyPrerequisite: props.onStudyPrerequisite ?? override?.onStudyPrerequisite ?? base.onStudyPrerequisite,
    onReviewSources: props.onReviewSources ?? override?.onReviewSources ?? base.onReviewSources,
    onReload: props.onReload ?? override?.onReload ?? base.onReload,
    onResumeSession: props.onResumeSession ?? override?.onResumeSession ?? base.onResumeSession,
    onStartSession: props.onStartSession ?? override?.onStartSession ?? base.onStartSession,
  }
}

const payloadMetadata = computed(() => buildMergedMetadata(serverOverridePayload.value))

const effectiveSkipAhead = computed(() => payloadMetadata.value.skipAheadCheck)
const effectiveStudyCallback = computed(() => payloadMetadata.value.onStudyPrerequisite)
const effectiveReviewSourcesCallback = computed(() => payloadMetadata.value.onReviewSources)
const effectiveReloadCallback = computed(() => payloadMetadata.value.onReload ?? props.onRetry)
const explicitResumeCallback = computed(() => payloadMetadata.value.onResumeSession)
const fallbackResumeCallback = computed(() => props.onRetry)
const effectiveResumeCallback = computed(() => explicitResumeCallback.value ?? fallbackResumeCallback.value)
const effectiveStartCallback = computed(() => payloadMetadata.value.onStartSession ?? props.onRetry)

const effectivePayload = computed(() =>
  serverOverridePayload.value !== undefined ? serverOverridePayload.value : props.payload,
)

const model = computed(() =>
  parsePrerequisiteRecoveryModel({
    host: props.host,
    payload: effectivePayload.value,
    hasStudyCallback: Boolean(effectiveStudyCallback.value),
    hasReviewSourcesCallback: Boolean(effectiveReviewSourcesCallback.value),
    hasResumeCallback: Boolean(effectiveResumeCallback.value),
    hasRetryCallback: Boolean(props.onRetry),
    hasReloadCallback: Boolean(effectiveReloadCallback.value),
    skipAheadCheck: effectiveSkipAhead.value,
    reviewSourcesHref: payloadMetadata.value.reviewSourcesHref,
    resumeHref: payloadMetadata.value.resumeHref,
    studyTargets: payloadMetadata.value.studyTargets,
    objectiveTitles: payloadMetadata.value.objectiveTitles,
    throughTitles: payloadMetadata.value.throughTitles,
    sessionTitle: payloadMetadata.value.header.sessionTitle,
    voidTitle: payloadMetadata.value.header.voidTitle,
    estimatedMinutes: payloadMetadata.value.estimatedMinutes,
    hideTimeGuidance: payloadMetadata.value.hideTimeGuidance,
  }),
)

const canRetrySavedCheckResult = computed(() => {
  const controller = effectiveSkipAhead.value
  const current = activeCheck.value
  if (!controller || !current || !current.submissionId) return false
  if (current.stage !== 'pending' && current.stage !== 'retryable_failure') return false
  return typeof controller.retryResult === 'function' || current.confidence !== null
})

const hasHeader = computed(() => Boolean(props.showHeader && model.value.header.sessionTitle))
const headerHeadingTag = computed(() => props.headingTag)
const cardHeadingTag = computed(() =>
  hasHeader.value ? subHeadingTagFor(props.headingTag) : props.headingTag,
)
const dialogHeadingTag = computed(() => cardHeadingTag.value)

const blockedStepCaption = computed(() => {
  if (model.value.kind !== 'blocked') return 'Next topic to review'
  const remaining = model.value.totalCount
  if (remaining <= 1 && completedStepCount.value === 0) {
    return 'Next topic to review'
  }
  const total = Math.max(remaining + completedStepCount.value, initialTotalBlockers.value ?? remaining)
  if (total <= 1) return 'Next topic to review'
  const currentStep = Math.min(total, completedStepCount.value + 1)
  return `Next topic to review · ${currentStep} of ${total}`
})

const leadHelperLine = computed(() => {
  if (model.value.kind !== 'blocked') return null
  const lead = model.value.lead
  if (lead.isSourceLoss) return null
  if (lead.canStudy && lead.canCheck) {
    return 'Study it first opens its own session. A check is one question, on your own.'
  }
  if (lead.canStudy) {
    return 'Study it first opens its own session.'
  }
  if (lead.canCheck) {
    return 'A check is one question, on your own.'
  }
  return null
})

const checkMaxLength = computed(() => {
  const declared = activeCheck.value?.question.maxLength
  if (typeof declared === 'number' && Number.isSafeInteger(declared) && declared >= 100) {
    return Math.min(declared, MAX_CHECK_ANSWER_LENGTH)
  }
  return MAX_CHECK_ANSWER_LENGTH
})

const sessionWord = computed(() => (props.host === 'canvas' ? 'this session' : 'today’s session'))
const sessionWordCap = computed(() => (props.host === 'canvas' ? 'This session' : 'Today’s session'))

// Reset server override & progress when parent delivers fresh server payload or session.
watch(() => [props.payload, props.studySessionId] as const, () => {
  payloadEpoch++
  const hadOwnedFocus = isFocusInsideRoot()
  const focusWasInDialog = Boolean(
    seeAllOpen.value
    && dialogRef.value
    && typeof document !== 'undefined'
    && document.activeElement
    && dialogRef.value.contains(document.activeElement),
  )
  serverOverridePayload.value = undefined
  activeCheck.value = null
  recentPassedMessage.value = null
  completedStepCount.value = 0
  initialTotalBlockers.value = null
  cardActionError.value = null
  dialogActionError.value = null
  checkValidationError.value = null
  const closingDialog = seeAllOpen.value && (model.value.kind !== 'blocked' || !model.value.hasMultiple)
  if (closingDialog) {
    seeAllOpen.value = false
  }
  if ((hadOwnedFocus || focusWasInDialog) && props.active) {
    void nextTick().then(() => {
      if (disposed) return
      if (closingDialog && focusWasInDialog && cardHeadingRef.value?.isConnected) {
        cardHeadingRef.value.focus()
        return
      }
      ensureSafeFocus()
    })
  }
})

watch(
  () => [model.value.kind, model.value.kind === 'blocked' ? model.value.hasMultiple : false] as const,
  async ([kind, hasMultiple]) => {
    const focusWasInDialog = Boolean(
      seeAllOpen.value
      && dialogRef.value
      && typeof document !== 'undefined'
      && document.activeElement
      && dialogRef.value.contains(document.activeElement),
    )
    if ((kind !== 'blocked' || !hasMultiple) && seeAllOpen.value) {
      seeAllOpen.value = false
      dialogActionError.value = null
      if (props.active && focusWasInDialog) {
        await nextTick()
        if (disposed) return
        if (cardHeadingRef.value?.isConnected) {
          cardHeadingRef.value.focus()
        }
        else {
          ensureSafeFocus()
        }
      }
      return
    }
    if (props.active && isFocusLostOrOutsideDuringTransition()) {
      await nextTick()
      if (!disposed) ensureSafeFocus()
    }
  },
  { flush: 'pre' },
)

watch(() => props.active, (isActive) => {
  if (!isActive && seeAllOpen.value) {
    void closeSeeAll(false)
  }
})

function isFocusInsideRoot(): boolean {
  if (typeof document === 'undefined' || !rootRef.value) return false
  const active = document.activeElement as HTMLElement | null
  return Boolean(active && rootRef.value.contains(active))
}

function isFocusOwnedOrLost(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement as HTMLElement | null
  return !active
    || active === document.body
    || active === document.documentElement
    || Boolean(rootRef.value?.contains(active))
}

function isFocusLostOrOutsideDuringTransition(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body || active === document.documentElement) return false
  return Boolean(rootRef.value?.contains(active))
}

function isUsableFocusable(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if ((el as HTMLButtonElement).disabled) return false
  if (el.getAttribute('aria-hidden') === 'true') return false
  if (el.closest('[inert]')) return false
  return true
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => {
    if (!isUsableFocusable(el)) return false
    const closedDetails = el.closest('details:not([open])')
    if (!closedDetails) return true
    if (el.tagName !== 'SUMMARY' || el.parentElement !== closedDetails) return false
    return !closedDetails.parentElement?.closest('details:not([open])')
  })
}

function findUsableByTestId(container: HTMLElement | null, testId: string | null | undefined): HTMLElement | null {
  if (!container || !testId) return null
  const candidate = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  return isUsableFocusable(candidate) ? candidate : null
}

// Learn Standard #17: focus handoff never drops to document.body or escapes an open modal dialog.
function ensureSafeFocus(preferredTestId?: string | null) {
  if (!props.active || typeof document === 'undefined') return

  if (seeAllOpen.value && dialogRef.value) {
    const preferredInDialog = findUsableByTestId(dialogRef.value, preferredTestId)
    if (preferredInDialog) {
      preferredInDialog.focus()
      return
    }
    const active = document.activeElement as HTMLElement | null
    if (active && dialogRef.value.contains(active) && isUsableFocusable(active)) {
      return
    }
    if (dialogHeadingRef.value?.isConnected) {
      dialogHeadingRef.value.focus()
      return
    }
    if (isUsableFocusable(dialogCloseRef.value)) {
      dialogCloseRef.value.focus()
    }
    return
  }

  const preferredInRoot = findUsableByTestId(rootRef.value, preferredTestId)
  if (preferredInRoot) {
    preferredInRoot.focus()
    return
  }

  const active = document.activeElement as HTMLElement | null
  const activeValid = Boolean(active && rootRef.value?.contains(active) && isUsableFocusable(active))
  if (activeValid) return

  if (activeCheck.value && checkHeadingRef.value?.isConnected) {
    checkHeadingRef.value.focus()
    return
  }
  if (cardHeadingRef.value?.isConnected) {
    cardHeadingRef.value.focus()
    return
  }
  if (rootRef.value) {
    const fallback = getFocusableElements(rootRef.value)[0]
    fallback?.focus()
  }
}

async function focusElement(
  resolveTarget: () => HTMLElement | null | undefined,
  hadOwnedFocus = isFocusOwnedOrLost(),
) {
  await nextTick()
  if (disposed || !props.active || !hadOwnedFocus || !isFocusOwnedOrLost()) return
  const target = resolveTarget()
  if (target?.isConnected && isUsableFocusable(target)) {
    target.focus()
    return
  }
  ensureSafeFocus()
}

async function runBoundedAction(options: {
  scope: 'card' | 'dialog'
  sourceTestId?: string | null
  fallbackError: string
  run: () => Promise<void> | void
}): Promise<boolean> {
  if (busy.value) return false

  const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
  const focusWasOwned = Boolean(activeEl && rootRef.value?.contains(activeEl))
  const originTestId = options.sourceTestId ?? activeEl?.dataset.testid ?? null
  const inDialog = options.scope === 'dialog' && seeAllOpen.value

  resetAnnouncement()
  if (options.scope === 'dialog') {
    dialogActionError.value = null
  }
  else {
    cardActionError.value = null
  }

  // Hand off focus before disabling buttons so Chromium never drops activeElement to document.body.
  if (focusWasOwned && props.active) {
    if (inDialog) {
      dialogHeadingRef.value?.focus()
    }
    else if (activeCheck.value) {
      checkHeadingRef.value?.focus()
    }
    else {
      cardHeadingRef.value?.focus()
    }
  }

  busy.value = true
  const generation = ++actionGeneration
  const startPayloadEpoch = payloadEpoch
  try {
    await options.run()
    if (disposed || generation !== actionGeneration || payloadEpoch !== startPayloadEpoch) return false
    return true
  }
  catch {
    if (disposed || generation !== actionGeneration || payloadEpoch !== startPayloadEpoch) return false
    if (options.scope === 'dialog' && seeAllOpen.value) {
      dialogActionError.value = options.fallbackError
    }
    else {
      cardActionError.value = options.fallbackError
    }
    return false
  }
  finally {
    if (!disposed && generation === actionGeneration) {
      busy.value = false
      await nextTick()
      if (!disposed && focusWasOwned && props.active && isFocusOwnedOrLost()) {
        ensureSafeFocus(originTestId)
      }
    }
  }
}

async function openSeeAll() {
  if (model.value.kind !== 'blocked' || !model.value.hasMultiple) return
  if (!busy.value) {
    dialogActionError.value = null
  }
  const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
  seeAllOpener = active && rootRef.value?.contains(active) ? active : seeAllTriggerRef.value
  seeAllOpen.value = true
  await nextTick()
  if (disposed || !props.active) return
  if (dialogHeadingRef.value?.isConnected) {
    dialogHeadingRef.value.focus()
  }
  else if (isUsableFocusable(dialogCloseRef.value)) {
    dialogCloseRef.value.focus()
  }
}

async function closeSeeAll(restoreFocus = true) {
  if (!seeAllOpen.value) return
  if (!busy.value) {
    dialogActionError.value = null
  }
  seeAllOpen.value = false
  if (!restoreFocus) return
  await nextTick()
  if (disposed || !props.active) return
  if (isUsableFocusable(seeAllOpener)) {
    seeAllOpener.focus()
  }
  else if (isUsableFocusable(seeAllTriggerRef.value)) {
    seeAllTriggerRef.value.focus()
  }
  else {
    cardHeadingRef.value?.focus()
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (!props.active || !seeAllOpen.value || !dialogRef.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    if (!busy.value) {
      void closeSeeAll(true)
    }
    return
  }
  if (event.key === 'Tab') {
    const focusables = getFocusableElements(dialogRef.value)
    if (focusables.length === 0) {
      event.preventDefault()
      dialogHeadingRef.value?.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement as HTMLElement | null
    const currentIndex = active ? focusables.indexOf(active) : -1
    if (event.shiftKey) {
      if (currentIndex <= 0) {
        event.preventDefault()
        last.focus()
      }
    }
    else if (currentIndex === -1 || currentIndex >= focusables.length - 1) {
      event.preventDefault()
      first.focus()
    }
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown)
  }
})

onBeforeUnmount(() => {
  disposed = true
  actionGeneration++
  clearAnnouncementTimer()
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown)
  }
})

async function handleRetry(sourceTestId = 'prerequisite-recovery-retry') {
  if (!props.onRetry) return
  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId,
    fallbackError: 'Couldn’t check right now. Try again in a moment.',
    run: async () => {
      await props.onRetry?.()
    },
  })
  if (ok) {
    void announce('Checked what this session builds on.')
  }
}

async function handleReload() {
  if (!effectiveReloadCallback.value) return
  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-recovery-reload',
    fallbackError: 'Couldn’t reload right now. Try again in a moment.',
    run: async () => {
      await effectiveReloadCallback.value?.()
    },
  })
  if (ok) {
    void announce('Reloaded your plan.')
  }
}

async function handleLeave() {
  if (!props.onLeave) return
  await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-recovery-leave',
    fallbackError: 'Couldn’t leave right now. Try again.',
    run: async () => {
      await props.onLeave?.()
    },
  })
}

async function handleResumeSession() {
  if (!effectiveResumeCallback.value) return
  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-recovery-resume',
    fallbackError: 'Couldn’t open your session right now. Try again in a moment.',
    run: async () => {
      await effectiveResumeCallback.value?.()
    },
  })
  if (ok) {
    void announce('Opening your session.')
  }
}

async function handleStartSession() {
  if (!effectiveStartCallback.value) return
  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-recovery-start-session',
    fallbackError: 'Couldn’t start this session right now. Try again in a moment.',
    run: async () => {
      await effectiveStartCallback.value?.()
    },
  })
  if (ok) {
    void announce('Checking session readiness.')
  }
}

async function handleStudyBlocker(
  blocker: PrerequisiteRecoveryBlockerItem,
  scope: 'card' | 'dialog',
  sourceTestId: string,
) {
  if (!effectiveStudyCallback.value) return
  const ok = await runBoundedAction({
    scope,
    sourceTestId,
    fallbackError: 'Couldn’t open that study session right now. Try again in a moment.',
    run: async () => {
      await effectiveStudyCallback.value?.(blocker)
    },
  })
  if (ok) {
    void announce(`Opening ${blocker.title}.`)
  }
}

async function handleReviewSources(
  blocker: PrerequisiteRecoveryBlockerItem | undefined,
  scope: 'card' | 'dialog',
  sourceTestId: string,
) {
  if (!effectiveReviewSourcesCallback.value) return
  const ok = await runBoundedAction({
    scope,
    sourceTestId,
    fallbackError: 'Couldn’t open your sources right now. Try again in a moment.',
    run: async () => {
      await effectiveReviewSourcesCallback.value?.(blocker)
    },
  })
  if (ok) {
    void announce('Opening sources.')
  }
}

async function startSkipAheadCheck(
  blocker: PrerequisiteRecoveryBlockerItem,
  scope: 'card' | 'dialog',
  sourceTestId: string,
) {
  const controller = effectiveSkipAhead.value
  if (!controller || !blocker.canCheck || blocker.isSourceLoss) return

  if (model.value.kind === 'blocked' && initialTotalBlockers.value === null) {
    initialTotalBlockers.value = model.value.totalCount
  }

  const startEpoch = payloadEpoch
  let loadedQuestion: PrerequisiteSkipAheadQuestion | null = null
  const ok = await runBoundedAction({
    scope,
    sourceTestId,
    fallbackError: 'Couldn’t open this check right now. Try again in a moment.',
    run: async () => {
      const result = await controller.loadQuestion(blocker.objectiveId)
      if (!result || !sanitizePrerequisiteLearnerText(result.prompt, 2_000) || !result.checkId) {
        throw new Error('Check question unavailable')
      }
      loadedQuestion = {
        ...result,
        prompt: sanitizePrerequisiteLearnerText(result.prompt, 2_000)!,
      }
    },
  })
  if (!ok || !loadedQuestion || disposed || payloadEpoch !== startEpoch) return

  const hadOwnedFocus = isFocusOwnedOrLost()
  if (seeAllOpen.value) {
    await closeSeeAll(false)
  }
  cardActionError.value = null
  dialogActionError.value = null
  checkValidationError.value = null
  activeCheck.value = {
    blocker,
    question: loadedQuestion,
    stage: 'question',
    answer: '',
    confidence: null,
    idempotencyKey: createRecoveryIdempotencyKey('prereq_check'),
    submissionId: null,
    savedWhenLabel: null,
    recheckAtLabel: null,
    feedback: null,
    sourceLine: null,
    citations: [],
    readySummary: null,
  }
  void announce(`Check opened for ${blocker.title}.`)
  await focusElement(() => checkHeadingRef.value ?? checkTextareaRef.value, hadOwnedFocus)
}

function sanitizeCitations(
  raw: readonly PrerequisiteSkipAheadCitation[] | undefined,
): PrerequisiteSkipAheadCitation[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(item => Number.isSafeInteger(item.order) && item.order >= 1)
    .slice(0, 12)
    .map(item => ({
      order: item.order,
      label: sanitizePrerequisiteLearnerText(item.label, 80) ?? `Source ${item.order}`,
      href: safePrerequisiteRecoveryHref(item.href),
    }))
}

async function applySkipAheadOutcome(
  current: ActiveCheckState,
  outcome: PrerequisiteSkipAheadSubmissionOutcome,
) {
  const hadOwnedFocus = isFocusOwnedOrLost()

  if (outcome.status === 'stale_conflict') {
    activeCheck.value = null
    serverOverridePayload.value = { status: 'stale_conflict', code: 'stale_plan' }
    void announce(
      effectiveReloadCallback.value
        ? 'Your plan changed while this page was open. Reload to see what’s next.'
        : 'Your plan changed while this page was open.',
    )
    await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status === 'evidence_unavailable') {
    initialTotalBlockers.value = null
    completedStepCount.value = 0
    recentPassedMessage.value = null
    activeCheck.value = null
    serverOverridePayload.value = {
      status: 'blocked',
      code: 'prerequisites_not_ready',
      blockingPrerequisites: [{
        objectiveId: current.blocker.objectiveId,
        state: current.blocker.state,
        reason: 'evidence_unavailable',
        title: current.blocker.title,
      }],
    }
    void announce('A source this was taught from was removed. Review sources.')
    await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status === 'pending') {
    activeCheck.value = {
      ...current,
      stage: 'pending',
      submissionId: normalizeSubmissionId(outcome.submissionId),
      savedWhenLabel: sanitizePrerequisiteLearnerText(outcome.savedWhenLabel, 60),
    }
    void announce('Your answer is saved. Its result isn’t in yet.')
    await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status === 'retryable_failure') {
    const normalizedSubmissionId = normalizeSubmissionId(outcome.submissionId)
    const canRetryResult = Boolean(
      normalizedSubmissionId
      && effectiveSkipAhead.value
      && (typeof effectiveSkipAhead.value.retryResult === 'function' || current.confidence !== null),
    )
    activeCheck.value = {
      ...current,
      stage: 'retryable_failure',
      submissionId: normalizedSubmissionId,
      savedWhenLabel: sanitizePrerequisiteLearnerText(outcome.savedWhenLabel, 60),
    }
    void announce(
      canRetryResult
        ? 'The result is taking longer than usual. Try again to fetch its result.'
        : 'The result is taking longer than usual. Your answer is saved.',
    )
    await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status === 'unconfirmed' || outcome.status === 'reconciliation_required') {
    activeCheck.value = {
      ...current,
      stage: 'unconfirmed',
      submissionId: normalizeSubmissionId(outcome.submissionId),
      savedWhenLabel: sanitizePrerequisiteLearnerText(outcome.savedWhenLabel, 60),
      recheckAtLabel: sanitizePrerequisiteLearnerText(outcome.recheckAtLabel, 80),
    }
    void announce('Budds couldn’t confirm your result. Your answer is saved.')
    await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status === 'failed') {
    let nextBlocker = current.blocker
    if (outcome.nextBlock !== undefined) {
      const mergedMeta = buildMergedMetadata(outcome.nextBlock)
      const parsedNext = parsePrerequisiteRecoveryModel({
        host: props.host,
        payload: outcome.nextBlock,
        hasStudyCallback: Boolean(mergedMeta.onStudyPrerequisite),
        hasReviewSourcesCallback: Boolean(mergedMeta.onReviewSources),
        hasResumeCallback: Boolean(mergedMeta.onResumeSession ?? props.onRetry),
        hasRetryCallback: Boolean(props.onRetry),
        hasReloadCallback: Boolean(mergedMeta.onReload ?? props.onRetry),
        skipAheadCheck: mergedMeta.skipAheadCheck,
        reviewSourcesHref: mergedMeta.reviewSourcesHref,
        resumeHref: mergedMeta.resumeHref,
        studyTargets: mergedMeta.studyTargets,
        objectiveTitles: mergedMeta.objectiveTitles,
        throughTitles: mergedMeta.throughTitles,
        sessionTitle: mergedMeta.header.sessionTitle,
        voidTitle: mergedMeta.header.voidTitle,
        estimatedMinutes: mergedMeta.estimatedMinutes,
        hideTimeGuidance: mergedMeta.hideTimeGuidance,
      })
      serverOverridePayload.value = outcome.nextBlock
      if (parsedNext.kind !== 'blocked') {
        if (parsedNext.kind === 'source_loss') {
          initialTotalBlockers.value = null
          completedStepCount.value = 0
          recentPassedMessage.value = null
        }
        activeCheck.value = null
        if (parsedNext.kind === 'stale_conflict') {
          void announce(
            (mergedMeta.onReload ?? props.onRetry)
              ? 'Your plan changed while this page was open. Reload to see what’s next.'
              : 'Your plan changed while this page was open.',
          )
        }
        else if (parsedNext.kind === 'source_loss') {
          void announce('A source this was taught from was removed. Review sources.')
        }
        else if (parsedNext.kind === 'already_admitted') {
          void announce('Your session is ready to resume.')
        }
        else if (parsedNext.kind === 'ready') {
          void announce(`${sessionWordCap.value} is ready.`)
        }
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
      nextBlocker = parsedNext.blockers.find(item => item.objectiveId === current.blocker.objectiveId)
        ?? parsedNext.lead
    }
    activeCheck.value = {
      ...current,
      blocker: nextBlocker,
      stage: 'failed',
      submissionId: normalizeSubmissionId(outcome.submissionId),
      feedback: sanitizePrerequisiteLearnerText(outcome.feedback, 600)
        ?? 'Review this topic first, then come back to this session.',
      sourceLine: sanitizePrerequisiteLearnerText(outcome.sourceLine, 200),
      citations: sanitizeCitations(outcome.citations),
    }
    void announce(`Not yet for ${nextBlocker.title}.`)
    await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
    return
  }

  if (outcome.status !== 'passed') {
    cardActionError.value = 'Couldn’t check your answer right now. Your answer is still here — try again.'
    return
  }

  // outcome.status === 'passed'
  // Never infer readiness client-side: only advance based on server's updated nextBlock or explicit admissionReady.
  if (outcome.nextBlock !== undefined) {
    const mergedMeta = buildMergedMetadata(outcome.nextBlock)
    const parsedNext = parsePrerequisiteRecoveryModel({
      host: props.host,
      payload: outcome.nextBlock,
      hasStudyCallback: Boolean(mergedMeta.onStudyPrerequisite),
      hasReviewSourcesCallback: Boolean(mergedMeta.onReviewSources),
      hasResumeCallback: Boolean(mergedMeta.onResumeSession ?? props.onRetry),
      hasRetryCallback: Boolean(props.onRetry),
      hasReloadCallback: Boolean(mergedMeta.onReload ?? props.onRetry),
      skipAheadCheck: mergedMeta.skipAheadCheck,
      reviewSourcesHref: mergedMeta.reviewSourcesHref,
      resumeHref: mergedMeta.resumeHref,
      studyTargets: mergedMeta.studyTargets,
      objectiveTitles: mergedMeta.objectiveTitles,
      throughTitles: mergedMeta.throughTitles,
      sessionTitle: mergedMeta.header.sessionTitle,
      voidTitle: mergedMeta.header.voidTitle,
      estimatedMinutes: mergedMeta.estimatedMinutes,
      hideTimeGuidance: mergedMeta.hideTimeGuidance,
    })
    switch (parsedNext.kind) {
      case 'blocked': {
        completedStepCount.value += 1
        recentPassedMessage.value = `${current.blocker.title} held in today’s check.`
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = null
        void announce(`${current.blocker.title} held in today’s check. Next topic to review: ${parsedNext.lead.title}.`)
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
      case 'ready': {
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = {
          ...current,
          stage: 'passed_ready',
          submissionId: normalizeSubmissionId(outcome.submissionId),
          feedback: sanitizePrerequisiteLearnerText(outcome.feedback, 600)
            ?? 'Your answer held on its own.',
          sourceLine: sanitizePrerequisiteLearnerText(outcome.sourceLine, 200),
          citations: sanitizeCitations(outcome.citations),
          readySummary: sanitizePrerequisiteLearnerText(outcome.readySummary, 240)
            ?? parsedNext.summary,
        }
        void announce(`That holds. ${sessionWordCap.value} is ready.`)
        await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
        return
      }
      case 'stale_conflict': {
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = null
        void announce(
          (mergedMeta.onReload ?? props.onRetry)
            ? 'Your plan changed while this page was open. Reload to see what’s next.'
            : 'Your plan changed while this page was open.',
        )
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
      case 'source_loss': {
        initialTotalBlockers.value = null
        completedStepCount.value = 0
        recentPassedMessage.value = null
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = null
        void announce('A source this was taught from was removed. Review sources.')
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
      case 'already_admitted': {
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = null
        void announce('Your session is ready to resume.')
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
      case 'read_error': {
        serverOverridePayload.value = outcome.nextBlock
        activeCheck.value = null
        await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
        return
      }
    }
  }

  if (outcome.admissionReady === true) {
    activeCheck.value = {
      ...current,
      stage: 'passed_ready',
      submissionId: normalizeSubmissionId(outcome.submissionId),
      feedback: sanitizePrerequisiteLearnerText(outcome.feedback, 600)
        ?? 'Your answer held on its own.',
      sourceLine: sanitizePrerequisiteLearnerText(outcome.sourceLine, 200),
      citations: sanitizeCitations(outcome.citations),
      readySummary: sanitizePrerequisiteLearnerText(outcome.readySummary, 240)
        ?? 'Everything this session builds on holds.',
    }
    void announce(`That holds. ${sessionWordCap.value} is ready.`)
    await focusElement(() => checkHeadingRef.value, hadOwnedFocus)
    return
  }

  // Pass recorded without explicit admissionReady or nextBlock: ask server to re-evaluate live readiness.
  completedStepCount.value += 1
  recentPassedMessage.value = `${current.blocker.title} held in today’s check.`
  activeCheck.value = null
  if (props.onRetry) {
    const refreshOk = await runBoundedAction({
      scope: 'card',
      sourceTestId: null,
      fallbackError: 'Couldn’t refresh this session right now. Try again in a moment.',
      run: async () => {
        await props.onRetry?.()
      },
    })
    if (refreshOk) {
      void announce(`${current.blocker.title} held in today’s check.`)
    }
  }
  else {
    void announce(`${current.blocker.title} held in today’s check.`)
  }
  await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
}

async function submitSkipAheadCheck() {
  const controller = effectiveSkipAhead.value
  const current = activeCheck.value
  if (!controller || !current || current.stage !== 'question') return

  const trimmedAnswer = current.answer.trim()
  if (!trimmedAnswer) {
    checkValidationError.value = 'Write your answer before submitting.'
    await focusElement(() => checkTextareaRef.value)
    return
  }
  if (trimmedAnswer.length > checkMaxLength.value) {
    checkValidationError.value = `Shorten your answer to ${checkMaxLength.value.toLocaleString()} characters or fewer.`
    await focusElement(() => checkTextareaRef.value)
    return
  }
  if (current.confidence === null) {
    checkValidationError.value = 'Choose how sure you are of this answer before submitting.'
    return
  }

  checkValidationError.value = null
  const confidenceValue = current.confidence
  const startEpoch = payloadEpoch
  let outcome: PrerequisiteSkipAheadSubmissionOutcome | null = null

  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-check-submit',
    fallbackError: 'Couldn’t check your answer right now. Your answer is still here — try again.',
    run: async () => {
      const result: unknown = await controller.submitCheck({
        objectiveId: current.blocker.objectiveId,
        checkId: current.question.checkId,
        answer: trimmedAnswer,
        confidence: confidenceValue,
        idempotencyKey: current.idempotencyKey,
      })
      if (!isValidSkipAheadOutcome(result)) {
        throw new Error('Unexpected check submission outcome')
      }
      outcome = result
    },
  })
  if (!ok || !outcome || disposed || payloadEpoch !== startEpoch) return
  await applySkipAheadOutcome({ ...current, answer: trimmedAnswer }, outcome)
}

async function retrySavedCheckResult() {
  const controller = effectiveSkipAhead.value
  const current = activeCheck.value
  if (!controller || !current || !current.submissionId) return
  if (current.stage !== 'pending' && current.stage !== 'retryable_failure') return
  const hasRetryHandler = typeof controller.retryResult === 'function'
  // Fail closed: never fabricate a confidence score when retrying via submitCheck.
  if (!hasRetryHandler && current.confidence === null) return

  const startEpoch = payloadEpoch
  let outcome: PrerequisiteSkipAheadSubmissionOutcome | null = null
  const ok = await runBoundedAction({
    scope: 'card',
    sourceTestId: 'prerequisite-check-retry-result',
    fallbackError: 'Still couldn’t fetch your result. Your answer is saved — try again in a moment.',
    run: async () => {
      const result: unknown = hasRetryHandler
        ? await controller.retryResult!({
          objectiveId: current.blocker.objectiveId,
          submissionId: current.submissionId!,
        })
        : await controller.submitCheck({
          objectiveId: current.blocker.objectiveId,
          checkId: current.question.checkId,
          answer: current.answer,
          confidence: current.confidence!,
          idempotencyKey: current.idempotencyKey,
        })
      if (!isValidSkipAheadOutcome(result)) {
        throw new Error('Unexpected check retry outcome')
      }
      outcome = result
    },
  })
  if (!ok || !outcome || disposed || payloadEpoch !== startEpoch) return
  await applySkipAheadOutcome(current, outcome)
}

async function exitCheckToBlockerCard() {
  if (busy.value) return
  const hadOwnedFocus = isFocusOwnedOrLost()
  activeCheck.value = null
  cardActionError.value = null
  checkValidationError.value = null
  await focusElement(() => cardHeadingRef.value, hadOwnedFocus)
}

function setCheckConfidence(value: 1 | 2 | 3 | 4 | 5) {
  if (!activeCheck.value) return
  if (activeCheck.value.stage === 'question' && activeCheck.value.confidence !== value) {
    activeCheck.value.idempotencyKey = createRecoveryIdempotencyKey('prereq_check')
  }
  activeCheck.value.confidence = value
  if (checkValidationError.value && activeCheck.value.answer.trim()) {
    checkValidationError.value = null
  }
}

function onCheckAnswerInput(event: Event) {
  if (!activeCheck.value) return
  const target = event.target as HTMLTextAreaElement
  if (activeCheck.value.stage === 'question' && activeCheck.value.answer !== target.value) {
    activeCheck.value.idempotencyKey = createRecoveryIdempotencyKey('prereq_check')
  }
  activeCheck.value.answer = target.value
  if (checkValidationError.value && target.value.trim()) {
    checkValidationError.value = null
  }
}
</script>

<template>
  <div
    ref="rootRef"
    data-testid="prerequisite-recovery"
    :data-recovery-host="host"
    :data-recovery-kind="activeCheck ? `check-${activeCheck.stage}` : model.kind"
    class="relative w-full"
  >
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="prerequisite-recovery-live"
      class="sr-only"
    >
      {{ liveAnnouncement }}
    </p>

    <div :inert="seeAllOpen || undefined" data-testid="prerequisite-recovery-body">
      <!-- Header (matches Today and Canvas in approved.html) -->
      <header
        v-if="hasHeader"
        :class="host === 'today' ? 'border-b border-border pb-5' : ''"
        data-testid="prerequisite-recovery-header"
      >
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <p
              v-if="activeCheck && activeCheck.stage === 'question'"
              class="font-inter text-xs font-medium text-muted-foreground"
            >
              Check · {{ activeCheck.blocker.title }}
            </p>
            <p
              v-else
              class="font-inter text-xs font-medium text-muted-foreground"
            >
              {{ model.header.eyebrow }}
            </p>
            <component
              :is="headerHeadingTag"
              :id="headerTitleId"
              class="mt-2 font-dm-sans text-2xl font-bold tracking-tight text-foreground sm:text-3xl"
            >
              {{ activeCheck && activeCheck.stage === 'question' ? activeCheck.blocker.title : model.header.sessionTitle }}
            </component>
            <p
              v-if="host === 'today' && model.header.voidTitle && !(activeCheck && activeCheck.stage === 'question')"
              class="mt-2 text-sm leading-6 text-muted-foreground"
            >
              {{ model.header.voidTitle }}
            </p>
          </div>
          <button
            v-if="host === 'today' && onLeave && !(activeCheck && activeCheck.stage === 'question')"
            type="button"
            data-testid="prerequisite-recovery-leave"
            :disabled="busy"
            :class="`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleLeave"
          >
            <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
            <span class="hidden sm:inline">Back to workspace</span>
            <span class="sm:hidden">Leave</span>
          </button>
        </div>
      </header>

      <div :class="hasHeader ? (host === 'canvas' ? 'mt-6 space-y-4' : 'mt-5 space-y-4') : 'space-y-4'">
        <!-- Scoped card action error (never populated by See all dialog row errors) -->
        <div
          v-if="cardActionError"
          role="alert"
          data-testid="prerequisite-recovery-card-error"
          class="flex items-start gap-3 rounded-xl border border-border bg-card p-4"
        >
          <CircleAlert class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
          <p class="text-sm leading-6 text-foreground">
            {{ cardActionError }}
          </p>
        </div>

        <!-- ================================================================ -->
        <!-- Active Skip-Ahead Check Flow (ONLY when authorized controller)   -->
        <!-- ================================================================ -->
        <template v-if="activeCheck">
          <!-- State 5: Unassisted Single-Question Check -->
          <div
            v-if="activeCheck.stage === 'question'"
            data-separation="card"
            data-testid="prerequisite-check-card"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <p
              v-if="!hasHeader"
              class="font-inter text-xs font-medium text-muted-foreground"
            >
              Check · {{ activeCheck.blocker.title }}
            </p>
            <component
              :is="cardHeadingTag"
              ref="checkHeadingRef"
              tabindex="-1"
              data-testid="prerequisite-check-heading"
              :class="[
                'font-dm-sans text-xl font-semibold text-foreground focus:outline-none',
                hasHeader ? 'sr-only' : 'mt-2',
              ]"
            >
              {{ activeCheck.blocker.title }}
            </component>
            <p class="text-sm leading-6 text-foreground">
              One question, on your own. No hints or examples. Answer it, then say how sure you are of your answer. If it holds, {{ sessionWord }} opens.
            </p>
            <p
              data-testid="prerequisite-check-prompt"
              class="mt-4 text-[15px] leading-7 text-foreground"
            >
              {{ activeCheck.question.prompt }}
            </p>

            <label class="mt-5 block text-sm font-medium text-foreground">
              Your answer
              <textarea
                ref="checkTextareaRef"
                :value="activeCheck.answer"
                rows="4"
                :maxlength="checkMaxLength"
                :disabled="busy"
                data-testid="prerequisite-check-answer"
                :placeholder="activeCheck.question.placeholder || 'Write it in your own words.'"
                :class="`mt-2 block min-h-24 w-full field-sizing-content rounded-lg border border-input bg-background px-3 py-3 text-sm leading-6 text-foreground placeholder:text-muted-foreground disabled:opacity-50 ${focusRingClass}`"
                @input="onCheckAnswerInput"
              />
            </label>

            <fieldset class="mt-5" :aria-describedby="confidenceEndsId">
              <legend class="text-sm font-medium text-foreground">
                How sure are you of this answer?
              </legend>
              <div class="mt-2 grid grid-cols-5 gap-2">
                <label
                  v-for="level in CONFIDENCE_OPTIONS"
                  :key="level"
                  class="cursor-pointer"
                >
                  <input
                    type="radio"
                    :name="confidenceName"
                    :value="level"
                    :checked="activeCheck.confidence === level"
                    :disabled="busy"
                    :data-testid="`prerequisite-check-confidence-${level}`"
                    class="peer sr-only"
                    @change="setCheckConfidence(level)"
                  >
                  <span class="flex min-h-11 items-center justify-center rounded-lg border border-input bg-background text-sm font-medium text-muted-foreground transition-colors peer-checked:border-primary peer-checked:bg-primary/15 peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--learn-focus-ring)] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background">
                    {{ level }}
                  </span>
                  <span class="sr-only">{{ level }} out of 5</span>
                </label>
              </div>
              <p
                :id="confidenceEndsId"
                class="mt-1.5 flex justify-between gap-3 font-inter text-xs font-medium text-foreground"
              >
                <span>1 · Not sure</span>
                <span>5 · Very sure</span>
              </p>
            </fieldset>

            <div
              v-if="checkValidationError"
              role="alert"
              data-testid="prerequisite-check-validation-error"
              class="mt-4 flex items-start gap-2 text-sm leading-6 text-foreground"
            >
              <CircleAlert class="mt-1 size-4 shrink-0 text-destructive" aria-hidden="true" />
              <span>{{ checkValidationError }}</span>
            </div>

            <div class="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                data-testid="prerequisite-check-submit"
                :disabled="busy"
                :class="primaryButtonClass"
                @click="submitSkipAheadCheck"
              >
                <LoaderCircle
                  v-if="busy"
                  class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{{ busy ? 'Checking…' : 'Submit answer' }}</span>
                <ChevronRight v-if="!busy" class="size-4 shrink-0" aria-hidden="true" />
              </button>

              <template v-if="activeCheck.blocker.canStudy">
                <button
                  v-if="effectiveStudyCallback"
                  type="button"
                  data-testid="prerequisite-check-study-instead"
                  :disabled="busy"
                  :class="inlineActionClass"
                  @click="handleStudyBlocker(activeCheck.blocker, 'card', 'prerequisite-check-study-instead')"
                >
                  Study it first instead
                </button>
                <a
                  v-else-if="activeCheck.blocker.studyHref"
                  :href="activeCheck.blocker.studyHref"
                  data-testid="prerequisite-check-study-instead"
                  :class="inlineActionClass"
                >
                  Study it first instead
                </a>
              </template>
              <button
                v-else
                type="button"
                data-testid="prerequisite-check-back"
                :disabled="busy"
                :class="inlineActionClass"
                @click="exitCheckToBlockerCard"
              >
                Back
              </button>
            </div>
          </div>

          <!-- Check Pending Outcome -->
          <div
            v-else-if="activeCheck.stage === 'pending'"
            data-testid="prerequisite-check-pending"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <div role="status" class="flex items-start gap-3">
              <LoaderCircle
                class="mt-0.5 size-5 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
                aria-hidden="true"
              />
              <div class="min-w-0 flex-1">
                <component
                  :is="cardHeadingTag"
                  ref="checkHeadingRef"
                  tabindex="-1"
                  class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
                >
                  {{ activeCheck.savedWhenLabel ? `Your answer from ${activeCheck.savedWhenLabel} is saved` : 'Your answer is saved' }}
                </component>
                <p class="mt-2 max-w-xl text-sm leading-6 text-foreground">
                  Its result isn’t in yet.
                </p>
                <div v-if="canRetrySavedCheckResult" class="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="prerequisite-check-retry-result"
                    :disabled="busy"
                    :class="secondaryButtonClass"
                    @click="retrySavedCheckResult"
                  >
                    <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
                    <span>Check again</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Check Retryable Failure Outcome -->
          <div
            v-else-if="activeCheck.stage === 'retryable_failure'"
            data-testid="prerequisite-check-retryable"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <div role="status" class="flex items-start gap-3">
              <CircleAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <component
                  :is="cardHeadingTag"
                  ref="checkHeadingRef"
                  tabindex="-1"
                  class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
                >
                  The result is taking longer than usual
                </component>
                <p class="mt-2 max-w-xl text-sm leading-6 text-foreground">
                  <template v-if="canRetrySavedCheckResult">
                    {{ activeCheck.savedWhenLabel ? `Your answer from ${activeCheck.savedWhenLabel} is saved. Try again to fetch its result.` : 'Your answer is saved. Try again to fetch its result.' }}
                  </template>
                  <template v-else>
                    {{ activeCheck.savedWhenLabel ? `Your answer from ${activeCheck.savedWhenLabel} is saved.` : 'Your answer is saved.' }}
                  </template>
                </p>
                <div v-if="canRetrySavedCheckResult" class="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    data-testid="prerequisite-check-retry-result"
                    :disabled="busy"
                    :class="primaryButtonClass"
                    @click="retrySavedCheckResult"
                  >
                    <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
                    <span>Try again</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Check Unconfirmed / Reconciliation Required Outcome -->
          <div
            v-else-if="activeCheck.stage === 'unconfirmed'"
            data-testid="prerequisite-check-unconfirmed"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <div role="status" class="flex items-start gap-3">
              <CircleAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <component
                  :is="cardHeadingTag"
                  ref="checkHeadingRef"
                  tabindex="-1"
                  class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
                >
                  Budds couldn’t confirm your result
                </component>
                <p class="mt-2 max-w-xl text-sm leading-6 text-foreground">
                  Your answer is saved and Budds won’t guess. You don’t need to do anything.
                </p>
                <p class="mt-2 max-w-xl text-sm font-medium leading-6 text-foreground">
                  Look again {{ activeCheck.recheckAtLabel || 'tomorrow' }}. Nothing is lost while you wait.
                </p>
              </div>
            </div>
          </div>

          <!-- State 6: Check Holds & Admission Ready -->
          <template v-else-if="activeCheck.stage === 'passed_ready'">
            <div
              data-testid="prerequisite-check-passed"
              class="rounded-xl border border-border bg-card p-4 sm:p-6"
            >
              <div class="flex items-start gap-3">
                <CircleCheck class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                <div class="min-w-0 flex-1">
                  <component
                    :is="cardHeadingTag"
                    ref="checkHeadingRef"
                    tabindex="-1"
                    class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
                  >
                    That holds
                  </component>
                  <p class="mt-1 text-sm leading-6 text-foreground">
                    {{ activeCheck.feedback }}
                    <template v-if="activeCheck.citations.length > 0">
                      <span class="ml-1 inline-flex gap-1 align-middle">
                        <template v-for="citation in activeCheck.citations" :key="citation.order">
                          <a
                            v-if="citation.href"
                            :href="citation.href"
                            :aria-label="citation.label"
                            :class="`inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1 align-middle font-inter text-xs font-medium text-primary-foreground no-underline ${focusRingClass}`"
                          >
                            {{ citation.order }}
                          </a>
                          <span
                            v-else
                            :aria-label="citation.label"
                            class="inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1 align-middle font-inter text-xs font-medium text-primary-foreground"
                          >
                            {{ citation.order }}
                          </span>
                        </template>
                      </span>
                    </template>
                  </p>
                  <p
                    v-if="activeCheck.sourceLine"
                    class="mt-1 font-inter text-xs font-medium text-muted-foreground"
                  >
                    {{ activeCheck.sourceLine }}
                  </p>
                  <details class="group mt-4 border-t border-border pt-3">
                    <summary :class="`flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium text-foreground ${focusRingClass}`">
                      <ChevronRight class="size-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
                      <span>Your answer</span>
                    </summary>
                    <p class="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
                      {{ activeCheck.answer }}
                    </p>
                  </details>
                </div>
              </div>
            </div>

            <div
              data-testid="prerequisite-check-ready-card"
              class="rounded-xl border border-border bg-card p-4 sm:p-6"
            >
              <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="min-w-0">
                  <p class="font-dm-sans text-lg font-semibold text-foreground">
                    {{ sessionWordCap }} is ready
                  </p>
                  <p v-if="activeCheck.readySummary" class="mt-1 text-sm leading-6 text-foreground">
                    {{ activeCheck.readySummary }}
                  </p>
                </div>
                <button
                  v-if="effectiveStartCallback"
                  type="button"
                  data-testid="prerequisite-recovery-start-session"
                  :disabled="busy"
                  :class="primaryButtonClass"
                  @click="handleStartSession"
                >
                  <span>Start session</span>
                  <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>
          </template>

          <!-- State 8: Check Does Not Hold -->
          <template v-else-if="activeCheck.stage === 'failed'">
            <div
              data-testid="prerequisite-check-failed"
              class="rounded-xl border border-border bg-card p-4 sm:p-6"
            >
              <div class="flex items-start gap-3">
                <CircleAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <div class="min-w-0 flex-1">
                  <component
                    :is="cardHeadingTag"
                    ref="checkHeadingRef"
                    tabindex="-1"
                    class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
                  >
                    Not yet
                  </component>
                  <p class="mt-1 text-sm leading-6 text-foreground">
                    {{ activeCheck.feedback }}
                    <template v-if="activeCheck.citations.length > 0">
                      <span class="ml-1 inline-flex gap-1 align-middle">
                        <template v-for="citation in activeCheck.citations" :key="citation.order">
                          <a
                            v-if="citation.href"
                            :href="citation.href"
                            :aria-label="citation.label"
                            :class="`inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1 align-middle font-inter text-xs font-medium text-primary-foreground no-underline ${focusRingClass}`"
                          >
                            {{ citation.order }}
                          </a>
                          <span
                            v-else
                            :aria-label="citation.label"
                            class="inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1 align-middle font-inter text-xs font-medium text-primary-foreground"
                          >
                            {{ citation.order }}
                          </span>
                        </template>
                      </span>
                    </template>
                  </p>
                  <p
                    v-if="activeCheck.sourceLine"
                    class="mt-1 font-inter text-xs font-medium text-muted-foreground"
                  >
                    {{ activeCheck.sourceLine }}
                  </p>
                  <details class="group mt-4 border-t border-border pt-3" open>
                    <summary :class="`flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium text-foreground ${focusRingClass}`">
                      <ChevronRight class="size-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
                      <span>Your answer</span>
                    </summary>
                    <p class="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
                      {{ activeCheck.answer }}
                    </p>
                  </details>
                </div>
              </div>

              <div class="mt-5 flex flex-wrap items-center gap-3">
                <template v-if="activeCheck.blocker.canStudy">
                  <button
                    v-if="effectiveStudyCallback"
                    type="button"
                    data-testid="prerequisite-recovery-study-lead"
                    :disabled="busy"
                    :class="primaryButtonClass"
                    @click="handleStudyBlocker(activeCheck.blocker, 'card', 'prerequisite-recovery-study-lead')"
                  >
                    <span>Study it first</span>
                    <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                  </button>
                  <a
                    v-else-if="activeCheck.blocker.studyHref"
                    :href="activeCheck.blocker.studyHref"
                    data-testid="prerequisite-recovery-study-lead"
                    :class="primaryButtonClass"
                  >
                    <span>Study it first</span>
                    <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                  </a>
                </template>
                <button
                  v-if="model.kind === 'blocked' && model.hasMultiple"
                  type="button"
                  data-testid="prerequisite-recovery-back-to-list"
                  :disabled="busy"
                  :class="inlineActionClass"
                  @click="exitCheckToBlockerCard"
                >
                  Back to topics
                </button>
                <button
                  v-else-if="!activeCheck.blocker.canStudy"
                  type="button"
                  data-testid="prerequisite-check-back"
                  :disabled="busy"
                  :class="inlineActionClass"
                  @click="exitCheckToBlockerCard"
                >
                  Back
                </button>
              </div>
            </div>
            <p class="flex items-center gap-2 px-1 text-sm leading-6 text-foreground">
              <Lock class="size-4 shrink-0" aria-hidden="true" />
              <span>{{ sessionWordCap }} opens after {{ model.kind === 'blocked' && model.hasMultiple ? 'these' : 'this' }}.</span>
            </p>
          </template>
        </template>

        <!-- ================================================================ -->
        <!-- States 1, 2, 4, 7, 9: Blocked Prerequisites Card                 -->
        <!-- ================================================================ -->
        <template v-else-if="model.kind === 'blocked'">
          <div
            data-testid="prerequisite-recovery-card"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <!-- State 7: One holds, more to go -->
            <p
              v-if="recentPassedMessage"
              role="status"
              data-testid="prerequisite-recovery-passed-banner"
              class="mb-4 flex items-center gap-2 border-b border-border pb-4 text-sm leading-6 text-foreground"
            >
              <CircleCheck class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
              <span>{{ recentPassedMessage }}</span>
            </p>

            <div class="flex items-start gap-3">
              <CircleAlert
                v-if="model.lead.isSourceLoss"
                class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
                aria-hidden="true"
              />
              <div class="min-w-0 flex-1">
                <p
                  data-testid="prerequisite-recovery-caption"
                  class="font-inter text-xs font-medium text-foreground"
                >
                  {{ blockedStepCaption }}
                </p>
                <component
                  :is="cardHeadingTag"
                  ref="cardHeadingRef"
                  tabindex="-1"
                  data-testid="prerequisite-recovery-lead-title"
                  class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
                >
                  {{ model.lead.title }}
                </component>
                <p
                  data-testid="prerequisite-recovery-lead-reason"
                  class="mt-2 max-w-xl text-sm leading-6 text-foreground"
                >
                  {{ model.lead.cardReason }}
                </p>

                <!-- State 9: Source loss (ONLY Review sources — never check or study!) -->
                <div
                  v-if="model.lead.isSourceLoss"
                  class="mt-5 flex flex-wrap items-center gap-3"
                >
                  <template v-if="model.lead.canReviewSources">
                    <button
                      v-if="effectiveReviewSourcesCallback"
                      type="button"
                      data-testid="prerequisite-recovery-review-sources"
                      :disabled="busy"
                      :class="primaryButtonClass"
                      @click="handleReviewSources(model.lead, 'card', 'prerequisite-recovery-review-sources')"
                    >
                      <span>Review sources</span>
                      <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                    </button>
                    <a
                      v-else-if="model.lead.reviewSourcesHref"
                      :href="model.lead.reviewSourcesHref"
                      data-testid="prerequisite-recovery-review-sources"
                      :class="primaryButtonClass"
                    >
                      <span>Review sources</span>
                      <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                    </a>
                  </template>
                </div>

                <!-- Standard prerequisite actions (fail closed when unauthorized or no study target) -->
                <div
                  v-else-if="model.lead.canStudy || model.lead.canCheck"
                  class="mt-5 flex flex-wrap items-center gap-3"
                >
                  <template v-if="model.lead.canStudy">
                    <button
                      v-if="effectiveStudyCallback"
                      type="button"
                      data-testid="prerequisite-recovery-study-lead"
                      :disabled="busy"
                      :class="primaryButtonClass"
                      @click="handleStudyBlocker(model.lead, 'card', 'prerequisite-recovery-study-lead')"
                    >
                      <span>Study it first</span>
                      <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                    </button>
                    <a
                      v-else-if="model.lead.studyHref"
                      :href="model.lead.studyHref"
                      data-testid="prerequisite-recovery-study-lead"
                      :class="primaryButtonClass"
                    >
                      <span>Study it first</span>
                      <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                    </a>
                  </template>

                  <button
                    v-if="model.lead.canCheck"
                    type="button"
                    data-testid="prerequisite-recovery-check-lead"
                    :disabled="busy"
                    :class="secondaryButtonClass"
                    @click="startSkipAheadCheck(model.lead, 'card', 'prerequisite-recovery-check-lead')"
                  >
                    I know it, check me
                  </button>
                </div>

                <p
                  v-if="leadHelperLine"
                  data-testid="prerequisite-recovery-helper"
                  class="mt-4 font-inter text-xs font-medium text-foreground"
                >
                  {{ leadHelperLine }}
                </p>

                <!-- Multi-blocker "See all" footer -->
                <div
                  v-if="model.hasMultiple && model.seeAllSummary"
                  data-testid="prerequisite-recovery-see-all-row"
                  class="mt-4 flex flex-wrap items-center gap-x-3 border-t border-border pt-3"
                >
                  <p class="min-w-0 flex-1 basis-48 text-sm leading-6 text-foreground">
                    {{ model.seeAllSummary }}
                  </p>
                  <button
                    ref="seeAllTriggerRef"
                    type="button"
                    data-testid="prerequisite-recovery-see-all"
                    aria-haspopup="dialog"
                    :aria-expanded="seeAllOpen"
                    :disabled="busy"
                    :class="inlineActionClass"
                    @click="openSeeAll"
                  >
                    <ListOrdered class="size-4 shrink-0" aria-hidden="true" />
                    <span>See all</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <p
            data-testid="prerequisite-recovery-lock-line"
            class="flex items-center gap-2 px-1 text-sm leading-6 text-foreground"
          >
            <Lock class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ model.lockLine }}</span>
          </p>
        </template>

        <!-- ================================================================ -->
        <!-- State 9 (Authority Source Loss): ONLY Review sources             -->
        <!-- ================================================================ -->
        <template v-else-if="model.kind === 'source_loss'">
          <div
            data-testid="prerequisite-recovery-source-loss"
            class="rounded-xl border border-border bg-card p-4 sm:p-6"
          >
            <div class="flex items-start gap-3">
              <CircleAlert class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <p class="font-inter text-xs font-medium text-foreground">
                  Next topic to review
                </p>
                <component
                  :is="cardHeadingTag"
                  ref="cardHeadingRef"
                  tabindex="-1"
                  class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
                >
                  {{ model.title }}
                </component>
                <p class="mt-2 max-w-xl text-sm leading-6 text-foreground">
                  {{ model.body }}
                </p>
                <div v-if="model.canReviewSources" class="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    v-if="effectiveReviewSourcesCallback"
                    type="button"
                    data-testid="prerequisite-recovery-review-sources"
                    :disabled="busy"
                    :class="primaryButtonClass"
                    @click="handleReviewSources(undefined, 'card', 'prerequisite-recovery-review-sources')"
                  >
                    <span>Review sources</span>
                    <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                  </button>
                  <a
                    v-else-if="model.reviewSourcesHref"
                    :href="model.reviewSourcesHref"
                    data-testid="prerequisite-recovery-review-sources"
                    :class="primaryButtonClass"
                  >
                    <span>Review sources</span>
                    <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>
          </div>
          <p
            data-testid="prerequisite-recovery-lock-line"
            class="flex items-center gap-2 px-1 text-sm leading-6 text-foreground"
          >
            <Lock class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ model.lockLine }}</span>
          </p>
        </template>

        <!-- ================================================================ -->
        <!-- State 11: Stale Plan / Revision Conflict ("Reload")              -->
        <!-- ================================================================ -->
        <div
          v-else-if="model.kind === 'stale_conflict'"
          data-testid="prerequisite-recovery-stale"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div role="status" class="flex items-start gap-3">
            <RefreshCw class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <component
                :is="cardHeadingTag"
                ref="cardHeadingRef"
                tabindex="-1"
                class="font-medium text-foreground focus:outline-none"
              >
                {{ model.title }}
              </component>
              <p v-if="model.body" class="mt-1 text-sm leading-6 text-foreground">
                {{ model.body }}
              </p>
              <div v-if="effectiveReloadCallback" class="mt-4">
                <button
                  type="button"
                  data-testid="prerequisite-recovery-reload"
                  :disabled="busy"
                  :class="secondaryButtonClass"
                  @click="handleReload"
                >
                  <RefreshCw
                    class="size-4 shrink-0"
                    :class="{ 'animate-spin motion-reduce:animate-none': busy }"
                    aria-hidden="true"
                  />
                  <span>Reload</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- ================================================================ -->
        <!-- Already-Admitted Pinned Work Remains Resumable                   -->
        <!-- ================================================================ -->
        <div
          v-else-if="model.kind === 'already_admitted'"
          data-testid="prerequisite-recovery-resumable"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div class="flex items-start gap-3">
            <CircleCheck class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <p class="font-inter text-xs font-medium text-foreground">
                Session in progress
              </p>
              <component
                :is="cardHeadingTag"
                ref="cardHeadingRef"
                tabindex="-1"
                class="mt-2 font-dm-sans text-xl font-semibold text-foreground focus:outline-none"
              >
                {{ model.title }}
              </component>
              <p class="mt-2 max-w-xl text-sm leading-6 text-foreground">
                {{ model.body }}
              </p>
              <div v-if="model.canResume" class="mt-5 flex flex-wrap items-center gap-3">
                <button
                  v-if="explicitResumeCallback"
                  type="button"
                  data-testid="prerequisite-recovery-resume"
                  :disabled="busy"
                  :class="primaryButtonClass"
                  @click="handleResumeSession"
                >
                  <span>Resume session</span>
                  <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                </button>
                <a
                  v-else-if="model.resumeHref"
                  :href="model.resumeHref"
                  data-testid="prerequisite-recovery-resume"
                  :class="primaryButtonClass"
                >
                  <span>Resume session</span>
                  <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                </a>
                <button
                  v-else-if="fallbackResumeCallback"
                  type="button"
                  data-testid="prerequisite-recovery-resume"
                  :disabled="busy"
                  :class="primaryButtonClass"
                  @click="handleResumeSession"
                >
                  <span>Resume session</span>
                  <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- ================================================================ -->
        <!-- Server Reports Ready                                             -->
        <!-- ================================================================ -->
        <div
          v-else-if="model.kind === 'ready'"
          data-testid="prerequisite-recovery-ready"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <component
                :is="cardHeadingTag"
                ref="cardHeadingRef"
                tabindex="-1"
                class="font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
              >
                {{ model.title }}
              </component>
              <p class="mt-1 text-sm leading-6 text-foreground">
                {{ model.summary }}
              </p>
            </div>
            <button
              v-if="effectiveStartCallback"
              type="button"
              data-testid="prerequisite-recovery-start-session"
              :disabled="busy"
              :class="primaryButtonClass"
              @click="handleStartSession"
            >
              <span>Start session</span>
              <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
            </button>
          </div>
        </div>

        <!-- ================================================================ -->
        <!-- State 10: Read Error (ONLY "Try again", never failed lesson!)    -->
        <!-- ================================================================ -->
        <div
          v-else
          data-testid="prerequisite-recovery-error"
          class="rounded-xl border border-border bg-card p-4 sm:p-6"
        >
          <div role="alert" class="flex items-start gap-3">
            <CircleAlert class="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <component
                :is="cardHeadingTag"
                ref="cardHeadingRef"
                tabindex="-1"
                class="font-medium text-foreground focus:outline-none"
              >
                {{ model.title }}
              </component>
              <p v-if="model.body" class="mt-1 text-sm leading-6 text-foreground">
                {{ model.body }}
              </p>
              <div v-if="onRetry" class="mt-4">
                <button
                  type="button"
                  data-testid="prerequisite-recovery-retry"
                  :disabled="busy"
                  :class="secondaryButtonClass"
                  @click="handleRetry('prerequisite-recovery-retry')"
                >
                  <RotateCcw
                    class="size-4 shrink-0"
                    :class="{ 'animate-spin motion-reduce:animate-none': busy }"
                    aria-hidden="true"
                  />
                  <span>Try again</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ================================================================== -->
    <!-- State 3: "See all" Desktop Modal Dialog / Mobile Bottom Sheet      -->
    <!-- ================================================================== -->
    <template v-if="seeAllOpen && model.kind === 'blocked' && model.hasMultiple">
      <div
        data-testid="prerequisite-see-all-backdrop"
        class="fixed inset-0 z-40 bg-black/80"
        aria-hidden="true"
        @click="!busy && closeSeeAll(true)"
      />
      <div
        ref="dialogRef"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="seeAllHeadingId"
        data-testid="prerequisite-see-all-dialog"
        class="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col gap-3 rounded-t-2xl border border-border bg-background px-4 pt-3 pb-5 shadow-lg sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6"
      >
        <span
          class="mx-auto h-2 w-[100px] shrink-0 rounded-full bg-muted sm:hidden"
          aria-hidden="true"
        />
        <div class="flex shrink-0 items-start justify-between gap-3">
          <component
            :is="dialogHeadingTag"
            :id="seeAllHeadingId"
            ref="dialogHeadingRef"
            tabindex="-1"
            data-testid="prerequisite-see-all-heading"
            class="pt-2 font-dm-sans text-lg font-semibold text-foreground focus:outline-none"
          >
            What {{ sessionWord }} builds on
          </component>
          <button
            ref="dialogCloseRef"
            type="button"
            data-testid="prerequisite-see-all-close"
            aria-label="Close"
            :disabled="busy"
            :class="`inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-foreground hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="closeSeeAll(true)"
          >
            <X class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <p class="shrink-0 text-sm leading-6 text-foreground">
          Start with the one marked Up next. You can do the others in any order. The session opens when all of them hold.
        </p>

        <!-- Scoped dialog error (cleared on openSeeAll / closeSeeAll when not busy) -->
        <div
          v-if="dialogActionError"
          role="alert"
          data-testid="prerequisite-see-all-error"
          class="flex shrink-0 items-start gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-sm leading-6 text-foreground"
        >
          <CircleAlert class="mt-1 size-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>{{ dialogActionError }}</span>
        </div>

        <div
          role="region"
          :aria-labelledby="seeAllHeadingId"
          tabindex="0"
          data-testid="prerequisite-see-all-list-region"
          :class="`min-h-0 flex-1 overflow-y-auto border-y border-border ${focusRingClass}`"
        >
          <ol data-testid="prerequisite-see-all-list" class="divide-y divide-border">
            <li
              v-for="(blocker, index) in model.blockers"
              :key="blocker.objectiveId"
              :data-testid="`prerequisite-see-all-item-${index}`"
              class="py-4"
            >
              <div class="flex flex-wrap items-start gap-x-3 gap-y-3">
                <span class="mt-0.5 shrink-0">
                  <CircleAlert
                    v-if="blocker.isSourceLoss"
                    class="size-5 shrink-0 text-[var(--learn-attention)]"
                    aria-hidden="true"
                  />
                  <CircleDashed
                    v-else
                    class="size-5 shrink-0 text-[var(--learn-attention)]"
                    aria-hidden="true"
                  />
                </span>

                <div class="min-w-0 flex-1 basis-48">
                  <p class="text-[15px] font-medium text-foreground">
                    {{ blocker.title }}
                  </p>
                  <p class="mt-1 text-sm leading-6 text-foreground">
                    {{ index === 0 ? `Up next. ${blocker.stateLabel}` : blocker.stateLabel }}
                  </p>
                </div>

                <div
                  v-if="blocker.canReviewSources || blocker.canCheck || blocker.canStudy"
                  class="flex w-full flex-wrap items-center gap-2 pl-8 sm:w-auto sm:pl-0"
                >
                  <template v-if="blocker.isSourceLoss && blocker.canReviewSources">
                    <button
                      v-if="effectiveReviewSourcesCallback"
                      type="button"
                      :data-testid="`prerequisite-see-all-review-sources-${index}`"
                      :aria-label="`Review sources: ${blocker.title}`"
                      :disabled="busy"
                      :class="`${secondaryButtonClass} px-4`"
                      @click="handleReviewSources(blocker, 'dialog', `prerequisite-see-all-review-sources-${index}`)"
                    >
                      Review sources
                    </button>
                    <a
                      v-else-if="blocker.reviewSourcesHref"
                      :href="blocker.reviewSourcesHref"
                      :data-testid="`prerequisite-see-all-review-sources-${index}`"
                      :aria-label="`Review sources: ${blocker.title}`"
                      :class="`${secondaryButtonClass} px-4`"
                    >
                      Review sources
                    </a>
                  </template>

                  <template v-else>
                    <button
                      v-if="blocker.canCheck"
                      type="button"
                      :data-testid="`prerequisite-see-all-check-${index}`"
                      :aria-label="`Check me: ${blocker.title}`"
                      :disabled="busy"
                      :class="`${secondaryButtonClass} px-4`"
                      @click="startSkipAheadCheck(blocker, 'dialog', `prerequisite-see-all-check-${index}`)"
                    >
                      Check me
                    </button>

                    <template v-if="blocker.canStudy">
                      <button
                        v-if="effectiveStudyCallback"
                        type="button"
                        :data-testid="`prerequisite-see-all-study-${index}`"
                        :aria-label="`Study it: ${blocker.title}`"
                        :disabled="busy"
                        :class="inlineActionClass"
                        @click="handleStudyBlocker(blocker, 'dialog', `prerequisite-see-all-study-${index}`)"
                      >
                        Study it
                      </button>
                      <a
                        v-else-if="blocker.studyHref"
                        :href="blocker.studyHref"
                        :data-testid="`prerequisite-see-all-study-${index}`"
                        :aria-label="`Study it: ${blocker.title}`"
                        :class="inlineActionClass"
                      >
                        Study it
                      </a>
                    </template>
                  </template>
                </div>
              </div>
            </li>
          </ol>
        </div>

        <div class="flex shrink-0 justify-end">
          <button
            type="button"
            data-testid="prerequisite-see-all-done"
            :disabled="busy"
            :class="secondaryButtonClass"
            @click="closeSeeAll(true)"
          >
            Done
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
