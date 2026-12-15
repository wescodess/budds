<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import {
  AlertCircle,
  AlertTriangle,
  AlignLeft,
  Check,
  CheckCircle2,
  Clock,
  GitBranch,
  HelpCircle,
  Layers,
  LoaderCircle,
  Lock,
  LogOut,
  ShieldCheck,
  WifiOff,
} from '@lucide/vue'
import type {
  M2CurrentHintTier,
  M2DisclosedHintTier,
  M2TutorAction,
  M2TutorStepStateDto,
  M2TutorTurnAllowlistDto,
} from '#shared/learn-m2-tutor'
import type { M2ResumePhase, M2SessionPhase } from '#shared/learn-m2-timetable'
import type { RenderLearnMermaidInput, RenderLearnMermaidResult } from '~/utils/render-learn-mermaid'
import {
  MC_BTN_GHOST_SM,
  MC_BTN_OUTLINE,
  MC_BTN_OUTLINE_SM,
  MC_BTN_PRIMARY,
  MC_FOCUS_RING,
  MC_MODE_BTN,
  SESSION_PHASE_STEPS,
  formatLearnerBriefSummary,
  formatTutorProvenanceBanner,
  getHintTierUi,
  getTutorResponseHeading,
  resolveActiveResumePhase,
  type M2TutorCheckErrorDto,
  type M2TutorCheckResultDto,
  type M2TutorErrorState,
  type M2TutorLearnerBriefDto,
  type M2TutorPinnedSourceDto,
  type TutorExplanationMode,
} from '~/utils/learn-in-session-tutor'
import TutorCitationText from './TutorCitationText.vue'
import TutorDiagramFigure from './TutorDiagramFigure.vue'
import TutorHintLadder, { type RevealedHintEntry } from './TutorHintLadder.vue'
import TutorSafeExitPanel from './TutorSafeExitPanel.vue'

const props = withDefaults(defineProps<{
  subjectTitle: string
  objectiveTitle: string
  capability?: string
  promptText: string
  freshPromptText?: string
  learnerBrief?: M2TutorLearnerBriefDto | null
  phase: M2SessionPhase
  resumePhase: M2ResumePhase
  activeMinutes: number
  isTimerPaused?: boolean
  draftText: string
  draftSaveStatus?: 'idle' | 'saving' | 'saved' | 'local_only' | 'error'
  draftSaveError?: string | null
  pinnedSources: readonly M2TutorPinnedSourceDto[]
  omittedWithdrawnSourceCount?: number
  submissionEvidenceWithdrawn?: boolean
  stepState: M2TutorStepStateDto
  revealedHints: readonly RevealedHintEntry[]
  nextHintTier: M2DisclosedHintTier | null
  activeTutorTurn?: M2TutorTurnAllowlistDto | null
  activeExplanationMode?: TutorExplanationMode | null
  revisionCheckpoints?: readonly string[]
  freshModeActive?: boolean
  freshHandoffToken?: string | null
  freshPromptUnavailable?: boolean
  freshPromptError?: string | null
  checkPending?: boolean
  checkResult?: M2TutorCheckResultDto | null
  checkError?: M2TutorCheckErrorDto | null
  actionPending?: boolean
  pendingActionKind?: M2TutorAction | null
  tutorError?: M2TutorErrorState | null
  freshProblemPending?: boolean
  exitPanelOpen?: boolean
  exitPending?: boolean
  exitConfirmed?: boolean
  exitError?: string | null
  checkingAccess?: boolean
  accessWithdrawn?: boolean
  accessWithdrawnMessage?: string | null
  controlsDisabled?: boolean
  freshProblemDisabled?: boolean
  liveAnnouncement?: string
  initialSourcesDrawerOpen?: boolean
  plainTextFallbackOnly?: boolean
  renderMermaid?: (input: RenderLearnMermaidInput) => Promise<RenderLearnMermaidResult>
}>(), {
  capability: '',
  freshPromptText: '',
  learnerBrief: null,
  isTimerPaused: false,
  draftSaveStatus: 'saved',
  draftSaveError: null,
  omittedWithdrawnSourceCount: 0,
  submissionEvidenceWithdrawn: false,
  activeTutorTurn: null,
  activeExplanationMode: null,
  revisionCheckpoints: () => [],
  freshModeActive: false,
  freshHandoffToken: null,
  freshPromptUnavailable: false,
  freshPromptError: null,
  checkPending: false,
  checkResult: null,
  checkError: null,
  actionPending: false,
  pendingActionKind: null,
  tutorError: null,
  freshProblemPending: false,
  exitPanelOpen: false,
  exitPending: false,
  exitConfirmed: false,
  exitError: null,
  checkingAccess: false,
  accessWithdrawn: false,
  accessWithdrawnMessage: null,
  controlsDisabled: false,
  freshProblemDisabled: true,
  liveAnnouncement: '',
  initialSourcesDrawerOpen: false,
  plainTextFallbackOnly: false,
  renderMermaid: undefined,
})

const emit = defineEmits<{
  'update:draft-text': [value: string]
  'blur-draft': []
  'toggle-timer': []
  'open-exit': []
  'close-exit': []
  'confirm-exit': []
  'leave-to-today': []
  'request-explanation': [mode: TutorExplanationMode]
  'reveal-next-hint': []
  'revise-before-answer': []
  'retry-tutor': []
  'request-fresh-problem': []
  'retry-fresh-prompt': []
  'return-guided': []
  'check-reasoning': []
}>()

const uid = useId()
const draftInputId = `mc-learner-draft-${uid}`
const sourcesDrawerOpen = ref(props.initialSourcesDrawerOpen)
const highlightedSourceId = ref<string | null>(null)
const revisionNoteText = ref('No time limit · Draft stays saved if you pause or leave')

// Focus management refs (G-08: preserve keyboard focus across async swaps)
const draftTextareaRef = ref<HTMLTextAreaElement | null>(null)
const marginRailRef = ref<HTMLElement | null>(null)
const firstModeBtnRef = ref<HTMLButtonElement | null>(null)
const endSessionBtnRef = ref<HTMLButtonElement | null>(null)
const tutorResponseHeadingRef = ref<HTMLElement | null>(null)
const freshHeadingRef = ref<HTMLElement | null>(null)
const freshUnavailableHeadingRef = ref<HTMLElement | null>(null)
const checkFeedbackHeadingRef = ref<HTMLElement | null>(null)
const hintLadderRef = ref<InstanceType<typeof TutorHintLadder> | null>(null)
const exitPanelRef = ref<InstanceType<typeof TutorSafeExitPanel> | null>(null)
const sourceCardRefs = ref<Record<string, HTMLElement | null>>({})

function setSourceCardRef(sourceSnapshotId: string, el: unknown) {
  sourceCardRefs.value[sourceSnapshotId] = el instanceof HTMLElement ? el : null
}

const activeResumePhase = computed<M2ResumePhase>(() =>
  resolveActiveResumePhase(props.phase, props.resumePhase),
)

const activePhaseIndex = computed(() =>
  SESSION_PHASE_STEPS.findIndex(step => step.phase === activeResumePhase.value),
)

const acceptedT0Count = computed(() =>
  props.pinnedSources.filter(src => src.provenanceTier === 'T0').length,
)

const hasT1Sources = computed(() =>
  props.pinnedSources.some(src => src.provenanceTier === 'T1'),
)

const scopeTag = computed(() => {
  if (props.pinnedSources.length === 0) return 'Illustrative only (T2)'
  if (hasT1Sources.value && acceptedT0Count.value > 0) return 'T0 + T1 scope'
  if (acceptedT0Count.value > 0) return 'T0 scope only'
  return 'T1 attributed scope'
})

const pinnedCountPhrase = computed(() => {
  const count = acceptedT0Count.value
  return `${count} accepted ${count === 1 ? 'T0 source' : 'T0 sources'}`
})

const hasServerFreshPrompt = computed(() =>
  props.freshPromptText.trim().length > 0,
)

const effectiveFreshModeActive = computed(() => Boolean(
  props.freshModeActive
  && hasServerFreshPrompt.value
  && !props.submissionEvidenceWithdrawn
  && !props.accessWithdrawn,
))

const promptStageLabel = computed(() => {
  if (props.submissionEvidenceWithdrawn) {
    return 'Source evidence withdrawn · Grounded tutor paused'
  }
  if (effectiveFreshModeActive.value) {
    return props.stepState.assistedAttemptContaminated
      ? `Independent application · Assisted step · ${pinnedCountPhrase.value}`
      : `Independent check · Unassisted proof · ${pinnedCountPhrase.value}`
  }
  return `Guided practice · Grounded in ${pinnedCountPhrase.value}`
})

const displayedPromptText = computed(() => {
  if (effectiveFreshModeActive.value) {
    return props.freshPromptText.trim()
  }
  return props.promptText
})

const promptCitedIds = computed(() =>
  props.pinnedSources
    .slice(0, effectiveFreshModeActive.value ? 1 : 2)
    .map(src => src.sourceSnapshotId),
)

const briefSummaryText = computed(() =>
  formatLearnerBriefSummary(props.learnerBrief, props.capability),
)

const showAssistedPill = computed(() =>
  !props.stepState.sealedAssessmentLocked
  && !props.accessWithdrawn
  && props.stepState.assistedAttemptContaminated
  && props.stepState.currentHintTier > 0,
)

const assistedTierLabel = computed(() => {
  const tier = props.stepState.currentHintTier
  if (tier === 0) return ''
  return getHintTierUi(tier as M2DisclosedHintTier).heading
})

const draftStatusLabel = computed(() => {
  if (props.draftSaveStatus === 'saving') return 'Saving draft…'
  if (props.draftSaveStatus === 'local_only') {
    return props.draftSaveError ?? 'Saved locally · safe on reload'
  }
  if (props.draftSaveStatus === 'error') {
    return props.draftSaveError ?? 'Draft kept locally · retry sync'
  }
  return 'Draft saved · safe on reload'
})

const exitDraftPreviewLabel = computed(() => {
  if (props.draftSaveStatus === 'local_only') return 'Saved locally · will sync on reconnect'
  if (!props.draftText.trim()) return 'No draft entered yet · safe on reload'
  return 'Safe on reload and synced to your session'
})

const activeTurnProvenanceBanner = computed(() =>
  props.activeTutorTurn ? formatTutorProvenanceBanner(props.activeTutorTurn) : null,
)

const activeTurnHeading = computed(() =>
  props.activeTutorTurn ? getTutorResponseHeading(props.activeTutorTurn) : '',
)

const isEmptyTutor = computed(() =>
  !props.activeTutorTurn
  && !props.actionPending
  && !props.stepState.sealedAssessmentLocked
  && !props.accessWithdrawn,
)

const showTutorErrorBanner = computed(() =>
  Boolean(
    props.tutorError
    && props.tutorError.kind !== 'aborted'
    && props.tutorError.kind !== 'sealed_assessment'
    && props.tutorError.kind !== 'disabled'
    && props.tutorError.kind !== 'access_denied',
  ),
)

const checkPrimaryDisabled = computed(() => Boolean(
  props.checkingAccess
  || props.accessWithdrawn
  || props.exitPending
  || props.checkPending
  || !props.draftText.trim(),
))

function toggleSourcesDrawer() {
  sourcesDrawerOpen.value = !sourcesDrawerOpen.value
  if (!sourcesDrawerOpen.value) {
    highlightedSourceId.value = null
  }
}

async function handleSelectSource(payload: { sourceSnapshotId: string, displayNumber: number }) {
  sourcesDrawerOpen.value = true
  highlightedSourceId.value = payload.sourceSnapshotId
  await nextTick()
  const el = sourceCardRefs.value[payload.sourceSnapshotId]
  if (el) {
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'auto', block: 'nearest' })
    }
    el.focus()
  }
}

function handleDraftInput(event: Event) {
  const target = event.target as HTMLTextAreaElement
  emit('update:draft-text', target.value)
}

function handleReviseBeforeAnswer() {
  draftTextareaRef.value?.focus()
  const el = draftTextareaRef.value
  if (el) {
    const end = el.value.length
    el.setSelectionRange(end, end)
  }
  revisionNoteText.value = props.draftText.trim().length > 0
    ? 'Revising your draft before checking the next hint · Saved automatically'
    : 'Write a quick first attempt in your draft before requesting revision feedback'
  emit('revise-before-answer')
}

function handleCheckReasoning() {
  if (checkPrimaryDisabled.value) return
  emit('check-reasoning')
}

function handleJumpToMargin() {
  const rail = marginRailRef.value
  if (rail && typeof rail.scrollIntoView === 'function') {
    rail.scrollIntoView({ behavior: 'auto', block: 'start' })
  }
  firstModeBtnRef.value?.focus()
}

function handleToggleExitPanel() {
  if (props.exitPanelOpen) {
    emit('close-exit')
  }
  else {
    emit('open-exit')
  }
}

// Focus retention across async state swaps (G-08)
watch(
  () => props.activeTutorTurn?.turnId,
  async (nextId, prevId) => {
    if (nextId && nextId !== prevId && !props.exitPanelOpen) {
      await nextTick()
      tutorResponseHeadingRef.value?.focus()
    }
  },
)

watch(
  () => props.stepState.currentHintTier,
  async (nextTier: M2CurrentHintTier, prevTier: M2CurrentHintTier) => {
    if (nextTier > prevTier && nextTier >= 1 && !props.exitPanelOpen) {
      await hintLadderRef.value?.focusTierHeading(nextTier as M2DisclosedHintTier)
    }
  },
)

watch(
  effectiveFreshModeActive,
  async (active, prev) => {
    if (active === prev) return
    await nextTick()
    if (active) {
      freshHeadingRef.value?.focus()
    }
    else {
      draftTextareaRef.value?.focus()
    }
  },
)

watch(
  () => props.freshPromptUnavailable,
  async (unavailable, prev) => {
    if (unavailable && !prev && !props.exitPanelOpen) {
      await nextTick()
      freshUnavailableHeadingRef.value?.focus()
    }
  },
)

watch(
  () => [props.checkPending, props.checkResult, props.checkError] as const,
  async ([pending, result, err], [prevPending, prevResult, prevErr]) => {
    if (pending || props.exitPanelOpen) return
    const resultArrived = Boolean(result) && (result !== prevResult || prevPending)
    const errorArrived = Boolean(err) && (err !== prevErr || prevPending)
    if (resultArrived || errorArrived) {
      await nextTick()
      checkFeedbackHeadingRef.value?.focus()
    }
  },
)

watch(
  () => props.exitPanelOpen,
  async (open, prev) => {
    if (open === prev) return
    await nextTick()
    if (open) {
      await exitPanelRef.value?.focusHeading()
    }
    else {
      endSessionBtnRef.value?.focus()
    }
  },
)

watch(
  () => props.exitConfirmed,
  async (confirmed, prev) => {
    if (confirmed && !prev) {
      await exitPanelRef.value?.focusConfirmedNotice()
    }
  },
)
</script>

<template>
  <div
    data-testid="margin-companion-workspace"
    class="min-h-full bg-background text-foreground"
  >
    <p
      aria-live="polite"
      data-testid="margin-companion-live-region"
      class="sr-only"
    >
      {{ liveAnnouncement }}
    </p>

    <!-- Budds Session Void Header -->
    <header class="border-b border-border bg-background">
      <div class="mx-auto flex max-w-[1180px] flex-wrap items-center justify-between gap-x-[18px] gap-y-2.5 px-3 py-2.5 sm:px-3.5 lg:px-6 lg:py-3">
        <div class="flex min-w-0 flex-1 basis-[260px] flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <span class="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
            <span
              data-testid="mc-subject-title"
              class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
            >
              {{ subjectTitle }}
            </span>
          </div>
          <span class="hidden font-inter text-xs font-medium text-muted-foreground sm:inline" aria-hidden="true">/</span>
          <ol
            aria-label="Session phase"
            data-testid="mc-phase-strip"
            class="flex list-none flex-wrap items-center gap-1.5"
          >
            <template v-for="(step, idx) in SESSION_PHASE_STEPS" :key="step.phase">
              <li
                v-if="idx > 0"
                class="font-inter text-xs text-muted-foreground/60"
                aria-hidden="true"
              >
                ·
              </li>
              <li
                :aria-current="idx === activePhaseIndex ? 'step' : undefined"
                :data-testid="`mc-phase-${step.phase}`"
                class="inline-flex items-center gap-1.5 font-inter text-xs"
                :class="idx === activePhaseIndex ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'"
              >
                <span
                  class="size-[7px] shrink-0 rounded-full"
                  :class="idx < activePhaseIndex ? 'bg-green-700 dark:bg-green-400' : idx === activePhaseIndex ? 'bg-primary' : 'bg-border'"
                  aria-hidden="true"
                />
                <span>{{ step.label }}</span>
              </li>
            </template>
          </ol>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="mc-timer-toggle"
            :aria-pressed="isTimerPaused"
            :disabled="checkingAccess || accessWithdrawn"
            :class="`inline-flex min-h-11 items-center gap-1.5 rounded-[10px] border bg-card px-3 py-1.5 font-inter text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none ${isTimerPaused ? 'border-dashed border-input' : 'border-border'} ${MC_FOCUS_RING}`"
            @click="emit('toggle-timer')"
          >
            <Clock class="size-3.5 shrink-0" aria-hidden="true" />
            <span data-testid="mc-timer-label" class="tabular-nums">
              {{ isTimerPaused ? `Paused · ${activeMinutes} min saved` : `${activeMinutes} min active` }}
            </span>
            <span data-testid="mc-timer-action" class="text-muted-foreground">
              {{ isTimerPaused ? '· Resume' : '· Pause' }}
            </span>
            <span class="sr-only">study timer</span>
          </button>

          <button
            ref="endSessionBtnRef"
            type="button"
            data-testid="mc-end-session-btn"
            :aria-expanded="exitPanelOpen"
            :disabled="checkingAccess || accessWithdrawn"
            :class="MC_BTN_OUTLINE_SM"
            @click="handleToggleExitPanel"
          >
            <LogOut class="size-3.5 shrink-0" aria-hidden="true" />
            <span>End session</span>
          </button>
        </div>
      </div>
    </header>

    <!-- Access Withdrawn / Disabled Full-Shell Notice (G-01) -->
    <section
      v-if="accessWithdrawn"
      role="status"
      data-testid="mc-access-withdrawn"
      class="mx-auto flex max-w-2xl flex-col gap-3 px-4 py-8 sm:px-6"
    >
      <div class="flex items-start gap-2.5 rounded-xl border border-border border-l-2 border-l-[var(--learn-attention)] bg-card px-4 py-3.5">
        <AlertCircle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="min-w-0">
          <h1 class="font-dm-sans text-lg font-semibold text-foreground">
            Grounded tutor unavailable
          </h1>
          <p class="mt-1 text-sm leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">
            {{ accessWithdrawnMessage || 'In-session tutor access is unavailable for this session. Any saved notes and sources are hidden.' }}
          </p>
        </div>
      </div>
      <div>
        <button
          type="button"
          data-testid="mc-withdrawn-leave-btn"
          :class="MC_BTN_OUTLINE"
          @click="emit('leave-to-today')"
        >
          Back to Today
        </button>
      </div>
    </section>

    <!-- Main Asymmetric Editorial Layout: Left Editorial Study Void + Right Margin Companion Rail -->
    <div
      v-else
      id="main-workspace"
      class="mx-auto grid max-w-[1180px] grid-cols-1 lg:min-h-[760px] lg:grid-cols-[minmax(0,1.48fr)_minmax(300px,390px)]"
    >
      <!-- Left Editorial Study Void -->
      <section
        aria-labelledby="mc-session-title"
        data-testid="mc-editorial-void"
        class="flex min-w-0 flex-col gap-[18px] px-3 pb-5 pt-4 sm:px-4 sm:pb-6 sm:pt-5 lg:gap-[22px] lg:pb-14 lg:pl-6 lg:pr-9 lg:pt-7"
      >
        <div class="flex min-w-0 flex-col gap-1.5">
          <h1
            id="mc-session-title"
            data-testid="mc-session-title"
            class="font-dm-sans text-[20px] font-bold leading-[1.3] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere] [text-wrap:balance] sm:text-2xl"
          >
            {{ objectiveTitle }}
          </h1>
          <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border pb-3 pt-2">
            <span
              data-testid="mc-brief-line"
              class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]"
            >
              {{ briefSummaryText }}
            </span>
            <button
              type="button"
              data-testid="mc-jump-margin-btn"
              :class="`lg:hidden ${MC_BTN_GHOST_SM}`"
              @click="handleJumpToMargin"
            >
              Jump to tutor margin
            </button>
          </div>
        </div>

        <!-- Fresh Independent Problem Active Notice (strictly server-issued prompt only) -->
        <div
          v-if="effectiveFreshModeActive"
          role="status"
          data-testid="mc-fresh-banner"
          class="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-border border-l-2 border-l-green-700 bg-card px-3.5 py-3 dark:border-l-green-400"
        >
          <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
            <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <div class="min-w-0">
              <p
                ref="freshHeadingRef"
                tabindex="-1"
                data-testid="mc-fresh-heading"
                :class="`rounded font-inter text-xs font-medium text-foreground ${MC_FOCUS_RING}`"
              >
                {{ stepState.assistedAttemptContaminated ? 'Independent application open' : 'Fresh independent problem active' }}
              </p>
              <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground">
                {{ stepState.assistedAttemptContaminated
                  ? 'Review this authorized independent prompt and write a distinct response before checking. Earlier guided help remains recorded on this step.'
                  : 'Hints are reset and unseen. Solving this on your own counts toward independent proof.' }}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="mc-return-guided-btn"
            :class="MC_BTN_OUTLINE_SM"
            @click="emit('return-guided')"
          >
            Back to guided case
          </button>
        </div>

        <!-- Truthful Loading / Unavailable Notice while waiting on a server-issued unseen problem -->
        <div
          v-else-if="freshProblemPending"
          role="status"
          aria-live="polite"
          data-testid="mc-fresh-loading-notice"
          class="flex items-center gap-2.5 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
        >
          <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
          <p class="font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere]">
            Loading a server-issued unseen problem… Your guided draft stays preserved.
          </p>
        </div>

        <div
          v-else-if="freshPromptUnavailable || (freshModeActive && !hasServerFreshPrompt)"
          role="status"
          data-testid="mc-fresh-unavailable-notice"
          class="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
        >
          <div class="flex min-w-0 flex-1 basis-[220px] items-start gap-2.5">
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <div class="min-w-0">
              <p
                ref="freshUnavailableHeadingRef"
                tabindex="-1"
                data-testid="mc-fresh-unavailable-heading"
                :class="`rounded font-inter text-xs font-medium text-foreground ${MC_FOCUS_RING}`"
              >
                Unseen problem not ready yet
              </p>
              <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]">
                {{ freshPromptError || 'No server-issued unseen problem is available yet. Your guided draft stays preserved.' }}
              </p>
            </div>
          </div>
          <button
            v-if="freshHandoffToken"
            type="button"
            data-testid="mc-retry-fresh-prompt-btn"
            :disabled="checkingAccess || accessWithdrawn || freshProblemPending || submissionEvidenceWithdrawn"
            :class="MC_BTN_OUTLINE_SM"
            @click="emit('retry-fresh-prompt')"
          >
            Retry unseen problem
          </button>
        </div>

        <!-- Active Prompt Sheet -->
        <article
          data-testid="mc-prompt-sheet"
          class="flex min-w-0 flex-col gap-3.5 border-b border-border pb-[18px]"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span
              data-testid="mc-prompt-stage-label"
              class="inline-flex items-center gap-1.5 font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere]"
            >
              <ShieldCheck
                v-if="acceptedT0Count > 0 && !submissionEvidenceWithdrawn"
                class="size-3.5 shrink-0 text-green-700 dark:text-green-400"
                aria-hidden="true"
              />
              <AlertTriangle
                v-else
                class="size-3.5 shrink-0 text-[var(--learn-attention)]"
                aria-hidden="true"
              />
              <span>{{ promptStageLabel }}</span>
            </span>

            <span
              v-if="showAssistedPill"
              role="status"
              data-tone="neutral"
              data-testid="mc-had-help-pill"
              class="had-help-pill inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-0.5 font-inter text-xs font-medium text-foreground"
            >
              <HelpCircle class="size-[13px] shrink-0 text-muted-foreground" aria-hidden="true" />
              <span data-testid="mc-had-help-text">Assisted · {{ assistedTierLabel }} used</span>
            </span>
          </div>

          <TutorCitationText
            data-testid="mc-prompt-text"
            :text="displayedPromptText"
            :pinned-sources="pinnedSources"
            :cited-source-snapshot-ids="promptCitedIds"
            :sources-open="sourcesDrawerOpen"
            text-class="text-[15px] leading-[1.65] text-foreground [overflow-wrap:anywhere]"
            test-id-prefix="mc-prompt-cite"
            @select-source="handleSelectSource"
          />

          <!-- Fail-closed Withdrawn Sources Notice -->
          <div
            v-if="submissionEvidenceWithdrawn || omittedWithdrawnSourceCount > 0"
            role="alert"
            data-testid="mc-withdrawn-sources-notice"
            class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
          >
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <p class="font-inter text-xs font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]">
              {{ submissionEvidenceWithdrawn
                ? 'Linked source evidence has been withdrawn. Grounded tutor actions are paused until sources are reviewed.'
                : `${omittedWithdrawnSourceCount} withdrawn or unavailable ${omittedWithdrawnSourceCount === 1 ? 'source was' : 'sources were'} excluded from this session.` }}
            </p>
          </div>

          <!-- Collapsible Pinned T0 Source Excerpts Drawer -->
          <div
            v-if="sourcesDrawerOpen"
            data-testid="mc-sources-drawer"
            class="flex min-w-0 flex-col gap-2.5"
          >
            <template v-if="pinnedSources.length > 0">
              <div
                v-for="(source, idx) in pinnedSources"
                :key="source.sourceSnapshotId"
                :ref="el => setSourceCardRef(source.sourceSnapshotId, el)"
                tabindex="-1"
                :data-testid="`mc-source-quote-${idx + 1}`"
                :data-highlighted="highlightedSourceId === source.sourceSnapshotId ? 'true' : 'false'"
                :class="`flex min-w-0 flex-col gap-1.5 rounded-r-lg border-l-2 border-l-primary bg-[var(--source-highlight)] px-3.5 py-3 ${highlightedSourceId === source.sourceSnapshotId ? 'ring-1 ring-primary' : ''} ${MC_FOCUS_RING}`"
              >
                <span class="font-inter text-xs font-medium leading-[1.45] text-foreground [overflow-wrap:anywhere]">
                  [{{ idx + 1 }}] {{ source.title }} · {{ source.provenanceTier === 'T0' ? 'T0 accepted' : 'T1 attributed' }}
                </span>
                <template v-if="source.verifiedExcerpts.length > 0">
                  <p
                    v-for="excerpt in source.verifiedExcerpts"
                    :key="excerpt.excerptId"
                    class="font-mono text-[13px] leading-[1.54] text-foreground [overflow-wrap:anywhere]"
                  >
                    {{ excerpt.excerpt }}
                  </p>
                </template>
                <p
                  v-else
                  class="font-inter text-xs font-medium text-muted-foreground"
                >
                  Source snapshot verified ({{ source.provenanceTier }}). Excerpt preview is not attached for this source.
                </p>
              </div>
            </template>
            <div
              v-else
              data-testid="mc-sources-empty"
              class="rounded-r-lg border-l-2 border-l-border bg-card px-3.5 py-3"
            >
              <p class="font-inter text-xs font-medium text-muted-foreground">
                No accepted T0 source excerpts are currently pinned to this step.
              </p>
            </div>
          </div>
        </article>

        <!-- Learner Working Draft Workspace -->
        <div
          data-testid="mc-draft-area"
          class="flex min-w-0 flex-col gap-2.5"
        >
          <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
            <label
              :for="draftInputId"
              class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground"
            >
              Your working response
            </label>
            <span
              role="status"
              :data-tone="draftSaveStatus === 'local_only' || draftSaveStatus === 'error' ? undefined : 'neutral'"
              data-testid="mc-draft-status"
              class="inline-flex items-start gap-1.5 font-inter text-xs font-medium"
              :class="draftSaveStatus === 'local_only' || draftSaveStatus === 'error' ? 'text-foreground' : 'text-muted-foreground'"
            >
              <LoaderCircle
                v-if="draftSaveStatus === 'saving'"
                class="mt-[1px] size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                aria-hidden="true"
              />
              <AlertTriangle
                v-else-if="draftSaveStatus === 'local_only' || draftSaveStatus === 'error'"
                class="mt-[1px] size-3.5 shrink-0 text-[var(--learn-attention)]"
                aria-hidden="true"
              />
              <Check
                v-else
                class="mt-[1px] size-3.5 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span data-testid="mc-draft-status-text" class="[overflow-wrap:anywhere]">{{ draftStatusLabel }}</span>
            </span>
          </div>

          <textarea
            :id="draftInputId"
            ref="draftTextareaRef"
            data-testid="mc-learner-draft"
            :value="draftText"
            :placeholder="effectiveFreshModeActive
              ? 'Solve this unseen case on your own to demonstrate independent mastery...'
              : 'Work through the counts or formula in your own words...'"
            :class="`min-h-[148px] w-full resize-y rounded-xl border border-input bg-card px-4 py-3.5 text-sm leading-[1.62] text-foreground placeholder:text-muted-foreground ${MC_FOCUS_RING}`"
            @input="handleDraftInput"
            @blur="emit('blur-draft')"
          />

          <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span
              data-testid="mc-revision-note"
              class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]"
            >
              {{ revisionNoteText }}
            </span>

            <div class="flex flex-wrap items-center gap-2 max-[420px]:w-full">
              <button
                type="button"
                data-testid="mc-inspect-sources-btn"
                :aria-expanded="sourcesDrawerOpen"
                :class="MC_BTN_OUTLINE"
                @click="toggleSourcesDrawer"
              >
                Pinned T0 sources ({{ acceptedT0Count }})
              </button>

              <!-- One filled primary CTA per view: downgrades to outline while Safe Exit panel owns primary CTA -->
              <button
                type="button"
                data-testid="mc-submit-draft-btn"
                :disabled="checkPrimaryDisabled"
                :aria-busy="checkPending ? 'true' : undefined"
                :class="`${exitPanelOpen ? MC_BTN_OUTLINE : MC_BTN_PRIMARY} max-[420px]:w-full`"
                @click="handleCheckReasoning"
              >
                <LoaderCircle
                  v-if="checkPending"
                  class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                <span>{{ checkPending ? 'Checking reasoning…' : 'Check my reasoning' }}</span>
              </button>
            </div>
          </div>

          <!-- Strictly server-confirmed Check Reasoning status, error, or feedback (G-06 / Blocker 2) -->
          <div
            v-if="checkPending"
            role="status"
            aria-live="polite"
            data-testid="mc-check-pending"
            class="flex items-center gap-2.5 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-attention)] bg-card px-3.5 py-3"
          >
            <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
            <p class="font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere]">
              Checking your reasoning with the server…
            </p>
          </div>

          <div
            v-else-if="checkError"
            role="alert"
            data-testid="mc-check-error"
            class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 bg-card px-3.5 py-3"
            :class="checkError.kind === 'offline' || checkError.kind === 'blocked' ? 'border-l-[var(--learn-attention)]' : 'border-l-[var(--learn-error)]'"
          >
            <WifiOff
              v-if="checkError.kind === 'offline'"
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <AlertTriangle
              v-else-if="checkError.kind === 'blocked'"
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <AlertCircle
              v-else
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-col gap-2">
              <p
                ref="checkFeedbackHeadingRef"
                tabindex="-1"
                data-testid="mc-check-error-title"
                :class="`rounded font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere] ${MC_FOCUS_RING}`"
              >
                {{ checkError.title }}
              </p>
              <p
                data-testid="mc-check-error-detail"
                class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]"
              >
                {{ checkError.detail }}
              </p>
              <div v-if="checkError.retryable">
                <button
                  type="button"
                  data-testid="mc-check-retry-btn"
                  :disabled="checkPrimaryDisabled"
                  :class="MC_BTN_OUTLINE_SM"
                  @click="handleCheckReasoning"
                >
                  Try checking again
                </button>
              </div>
            </div>
          </div>

          <div
            v-else-if="checkResult"
            role="status"
            data-testid="mc-check-feedback"
            class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 bg-card px-3.5 py-3"
            :class="checkResult.status === 'scoring_pending' ? 'border-l-[var(--learn-attention)]' : 'border-l-green-700 dark:border-l-green-400'"
          >
            <Clock
              v-if="checkResult.status === 'scoring_pending'"
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <CheckCircle2
              v-else
              class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-col gap-2">
              <p
                ref="checkFeedbackHeadingRef"
                tabindex="-1"
                data-testid="mc-check-feedback-title"
                :class="`rounded font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere] ${MC_FOCUS_RING}`"
              >
                {{ checkResult.summaryTitle }}
              </p>
              <p
                data-testid="mc-check-feedback-detail"
                class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]"
              >
                {{ checkResult.summaryDetail }}
              </p>
              <p
                v-if="checkResult.state"
                data-testid="mc-check-feedback-state"
                class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
              >
                Current capability state: <span class="text-foreground">{{ checkResult.state }}</span>
              </p>
              <ul
                v-if="checkResult.misconceptionFeedback.length > 0"
                data-testid="mc-check-misconceptions"
                class="flex list-disc flex-col gap-1 pl-4 text-xs leading-[1.5] text-foreground"
              >
                <li
                  v-for="item in checkResult.misconceptionFeedback"
                  :key="item.tag"
                  class="[overflow-wrap:anywhere]"
                >
                  {{ item.message }}
                </li>
              </ul>
              <div v-if="checkResult.status === 'scoring_pending'">
                <button
                  type="button"
                  data-testid="mc-check-retry-btn"
                  :disabled="checkPrimaryDisabled"
                  :class="MC_BTN_OUTLINE_SM"
                  @click="handleCheckReasoning"
                >
                  Retry scoring
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Right Editorial Margin Companion Rail -->
      <aside
        id="margin-rail"
        ref="marginRailRef"
        aria-label="Grounded tutor companion"
        data-testid="mc-margin-rail"
        class="flex min-w-0 flex-col gap-[18px] border-t border-border bg-card px-3 pb-9 pt-4 sm:px-4 sm:pb-10 sm:pt-5 lg:border-l lg:border-t-0 lg:px-[22px] lg:pb-12 lg:pt-6"
      >
        <!-- Normal Grounded Tutor Margin View -->
        <div
          v-if="!exitPanelOpen"
          data-testid="mc-tutor-margin-view"
          class="flex min-w-0 flex-col gap-4"
        >
          <div class="flex flex-col gap-2 border-b border-border pb-3.5">
            <div class="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
              <h2 class="font-dm-sans text-lg font-semibold leading-[1.4] text-foreground">
                Grounded tutor
              </h2>
              <span
                data-testid="mc-tutor-scope-tag"
                class="font-inter text-xs font-medium text-muted-foreground"
              >
                {{ scopeTag }}
              </span>
            </div>
            <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]">
              Pinned to {{ acceptedT0Count }} accepted source {{ acceptedT0Count === 1 ? 'snapshot' : 'snapshots' }} + Learner Brief. Guided help never awards independent mastery credit.
            </p>

            <div
              role="group"
              aria-label="Tutor explanation controls"
              class="flex flex-wrap gap-2 pt-0.5"
            >
              <button
                ref="firstModeBtnRef"
                type="button"
                data-testid="tutor-mode-explain_simpler"
                :aria-pressed="activeExplanationMode === 'explain_simpler'"
                :disabled="controlsDisabled"
                :class="MC_MODE_BTN"
                @click="emit('request-explanation', 'explain_simpler')"
              >
                <AlignLeft class="size-3.5 shrink-0" aria-hidden="true" />
                <span>Explain simpler</span>
              </button>

              <button
                type="button"
                data-testid="tutor-mode-go_deeper"
                :aria-pressed="activeExplanationMode === 'go_deeper'"
                :disabled="controlsDisabled"
                :class="MC_MODE_BTN"
                @click="emit('request-explanation', 'go_deeper')"
              >
                <Layers class="size-3.5 shrink-0" aria-hidden="true" />
                <span>Go deeper</span>
              </button>

              <button
                type="button"
                data-testid="tutor-mode-show_diagram"
                :aria-pressed="activeExplanationMode === 'show_diagram'"
                :disabled="controlsDisabled"
                :class="MC_MODE_BTN"
                @click="emit('request-explanation', 'show_diagram')"
              >
                <GitBranch class="size-3.5 shrink-0" aria-hidden="true" />
                <span>Show diagram</span>
              </button>
            </div>
          </div>

          <!-- Sealed Assessment Lock Banner (Learn #20) -->
          <div
            v-if="stepState.sealedAssessmentLocked"
            role="status"
            data-testid="tutor-sealed-lock-banner"
            class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 border-l-[var(--learn-attention)] bg-background px-3.5 py-3"
          >
            <Lock class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <div class="min-w-0">
              <p class="font-inter text-xs font-medium text-foreground">
                Tutor paused during independent check
              </p>
              <p class="mt-1 font-inter text-xs font-medium leading-[1.45] text-muted-foreground">
                Tutor assistance is unavailable while a locked or held-out assessment is active.
              </p>
            </div>
          </div>

          <!-- Offline / Error Recovery Banner -->
          <div
            v-if="showTutorErrorBanner && tutorError"
            role="alert"
            data-testid="tutor-error-banner"
            class="flex items-start gap-2.5 rounded-[10px] border border-border border-l-2 bg-background px-3.5 py-3"
            :class="tutorError.kind === 'transient_network' || tutorError.kind === 'conflict' || tutorError.kind === 'source_withdrawn' ? 'border-l-[var(--learn-attention)]' : 'border-l-[var(--learn-error)]'"
          >
            <WifiOff
              v-if="tutorError.kind === 'transient_network'"
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <AlertTriangle
              v-else-if="tutorError.kind === 'conflict' || tutorError.kind === 'source_withdrawn'"
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <AlertCircle
              v-else
              class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-col gap-2">
              <p class="font-inter text-xs font-medium text-foreground [overflow-wrap:anywhere]">
                {{ tutorError.title }}
              </p>
              <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]">
                {{ tutorError.detail }}
              </p>
              <div v-if="tutorError.retryable">
                <button
                  type="button"
                  data-testid="tutor-retry-btn"
                  :disabled="controlsDisabled"
                  :class="MC_BTN_OUTLINE_SM"
                  @click="emit('retry-tutor')"
                >
                  Retry tutor now
                </button>
              </div>
            </div>
          </div>

          <!-- In-Flight Pending Status -->
          <div
            v-if="actionPending"
            role="status"
            aria-live="polite"
            data-testid="tutor-loading-status"
            class="flex items-center gap-2.5 rounded-[10px] border border-border bg-background px-3.5 py-3"
          >
            <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
            <span class="font-inter text-xs font-medium text-foreground">
              Preparing grounded tutor response…
            </span>
          </div>

          <!-- Empty Tutor State -->
          <div
            v-if="isEmptyTutor"
            data-testid="tutor-empty-note"
            class="flex flex-col gap-3 border-b border-border pb-4 pt-3.5"
          >
            <h3
              tabindex="-1"
              class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground"
            >
              Quiet until you ask
            </h3>
            <p class="text-sm leading-[1.62] text-foreground [overflow-wrap:anywhere]">
              Try the problem on your own first. When you want a nudge, choose Explain simpler, Go deeper, Show diagram, or reveal Hint 1 below. Every response stays pinned to your {{ pinnedCountPhrase }}.
            </p>
          </div>

          <!-- Active Tutor Explanation / Diagram / Revision Checkpoints Block -->
          <div
            v-else-if="activeTutorTurn && !stepState.sealedAssessmentLocked"
            data-testid="tutor-response-block"
            class="flex min-w-0 flex-col gap-3 border-b border-border pb-4 pt-3.5"
          >
            <h3
              ref="tutorResponseHeadingRef"
              tabindex="-1"
              data-testid="tutor-response-title"
              :class="`rounded font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground [overflow-wrap:anywhere] ${MC_FOCUS_RING}`"
            >
              {{ activeTurnHeading }}
            </h3>

            <!-- Explicit ADR-0009 T2 Provenance Label -->
            <div
              v-if="activeTurnProvenanceBanner"
              role="status"
              data-testid="tutor-t2-provenance-banner"
              class="flex items-start gap-2 rounded-lg border border-border border-l-2 border-l-[var(--learn-attention)] bg-background px-3 py-2"
            >
              <AlertTriangle class="mt-0.5 size-3.5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <span class="font-inter text-xs font-medium leading-[1.45] text-foreground [overflow-wrap:anywhere]">
                {{ activeTurnProvenanceBanner }}
              </span>
            </div>

            <p
              v-if="activeTutorTurn.sourceWithdrawnRedacted"
              data-testid="tutor-turn-redacted"
              class="text-sm leading-[1.6] text-muted-foreground"
            >
              This tutor response was redacted because a cited source is no longer available.
            </p>
            <TutorCitationText
              v-else
              data-testid="tutor-response-body"
              :text="activeTutorTurn.tutorResponse"
              :pinned-sources="pinnedSources"
              :cited-source-snapshot-ids="activeTutorTurn.mermaidSource ? [] : activeTutorTurn.citedSourceSnapshotIds"
              :sources-open="sourcesDrawerOpen"
              test-id-prefix="tutor-response-cite"
              @select-source="handleSelectSource"
            />

            <!-- Revision Checkpoints (Revise before answer) -->
            <div
              v-if="revisionCheckpoints.length > 0 && !activeTutorTurn.sourceWithdrawnRedacted"
              data-testid="tutor-revision-checkpoints"
              class="flex flex-col gap-2 rounded-[10px] border border-border bg-background px-3.5 py-3"
            >
              <p class="font-inter text-xs font-medium text-foreground">
                Check these before submitting
              </p>
              <ul class="flex list-disc flex-col gap-1.5 pl-4 text-sm leading-[1.55] text-foreground">
                <li
                  v-for="(item, index) in revisionCheckpoints"
                  :key="index"
                  class="[overflow-wrap:anywhere]"
                >
                  {{ item }}
                </li>
              </ul>
            </div>

            <!-- Safe Validated Mermaid Diagram Frame -->
            <TutorDiagramFigure
              v-if="activeTutorTurn.mermaidSource && !activeTutorTurn.sourceWithdrawnRedacted"
              :source="activeTutorTurn.mermaidSource"
              :description="activeTutorTurn.mermaidDescription ?? ''"
              :provenance-tier="activeTutorTurn.provenanceTier"
              :provenance-label="activeTutorTurn.provenanceLabel"
              :t2-teaching-use="activeTutorTurn.t2TeachingUse"
              :caption="`${objectiveTitle} · flow diagram`"
              :pinned-sources="pinnedSources"
              :cited-source-snapshot-ids="activeTutorTurn.citedSourceSnapshotIds"
              :sources-open="sourcesDrawerOpen"
              :plain-text-fallback-only="plainTextFallbackOnly"
              :render-mermaid="renderMermaid"
              @select-source="handleSelectSource"
            />
          </div>

          <!-- 4-Tier Progressive Hint Ladder + Uncontaminated Proof Ramp -->
          <TutorHintLadder
            v-if="!stepState.sealedAssessmentLocked"
            ref="hintLadderRef"
            :current-hint-tier="stepState.currentHintTier"
            :next-hint-tier="nextHintTier"
            :revealed-hints="revealedHints"
            :pinned-sources="pinnedSources"
            :sources-open="sourcesDrawerOpen"
            :controls-disabled="controlsDisabled"
            :hint-pending="actionPending && pendingActionKind === 'progressive_hint'"
            :revise-pending="actionPending && pendingActionKind === 'revise_before_answer'"
            :fresh-problem-eligible="stepState.freshProblemEligible"
            :fresh-problem-disabled="freshProblemDisabled"
            :fresh-problem-pending="freshProblemPending"
            @reveal-next-hint="emit('reveal-next-hint')"
            @revise-before-answer="handleReviseBeforeAnswer"
            @request-fresh-problem="emit('request-fresh-problem')"
            @select-source="handleSelectSource"
          />
        </div>

        <!-- Calm In-Place Safe Partial End Session Panel -->
        <TutorSafeExitPanel
          v-else
          ref="exitPanelRef"
          :resume-phase="activeResumePhase"
          :active-minutes="activeMinutes"
          :draft-save-label="exitDraftPreviewLabel"
          :pending="exitPending"
          :checking-access="checkingAccess"
          :confirmed="exitConfirmed"
          :error="exitError"
          @confirm-exit="emit('confirm-exit')"
          @cancel-exit="emit('close-exit')"
          @leave-to-today="emit('leave-to-today')"
        />
      </aside>
    </div>
  </div>
</template>
