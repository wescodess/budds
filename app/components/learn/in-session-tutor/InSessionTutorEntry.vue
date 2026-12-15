<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useOnlineStatus } from '~/composables/useOnlineStatus'
import {
  useLearnInSessionTutor,
  type LearnInSessionTutorClient,
} from '~/composables/useLearnInSessionTutor'
import type { RenderLearnMermaidInput, RenderLearnMermaidResult } from '~/utils/render-learn-mermaid'
import {
  isLearnM2TutorEnabled,
  type M2TutorCheckErrorDto,
  type M2TutorCheckReasoningRequest,
  type M2TutorCheckResultDto,
  type M2TutorIndependentPromptActivation,
} from '~/utils/learn-in-session-tutor'
import MarginCompanionWorkspace from './MarginCompanionWorkspace.vue'

const props = withDefaults(defineProps<{
  studySessionId: string
  stepKey?: string
  submissionId?: string
  fallbackSubjectTitle?: string
  fallbackObjectiveTitle?: string
  fallbackCapability?: string
  fallbackPromptText?: string
  freshPromptText?: string
  independentPromptActivation?: M2TutorIndependentPromptActivation | null
  resolveFreshProblemPrompt?: (handoff: { handoffToken: string, attemptCycle: number }) => Promise<string | null | undefined>
  checkPending?: boolean
  checkResult?: M2TutorCheckResultDto | null
  checkError?: M2TutorCheckErrorDto | null
  checkingAccess?: boolean
  enabled?: boolean | null
  client?: Partial<LearnInSessionTutorClient>
  plainTextFallbackOnly?: boolean
  renderMermaid?: (input: RenderLearnMermaidInput) => Promise<RenderLearnMermaidResult>
}>(), {
  stepKey: 'primary',
  submissionId: undefined,
  fallbackSubjectTitle: 'Study session',
  fallbackObjectiveTitle: 'Focused study session',
  fallbackCapability: '',
  fallbackPromptText: '',
  freshPromptText: '',
  independentPromptActivation: null,
  resolveFreshProblemPrompt: undefined,
  checkPending: false,
  checkResult: null,
  checkError: null,
  checkingAccess: false,
  enabled: null,
  client: undefined,
  plainTextFallbackOnly: false,
  renderMermaid: undefined,
})

const emit = defineEmits<{
  leave: []
  'check-reasoning': [payload: M2TutorCheckReasoningRequest]
  'paused-partial': [payload: { activeMinutes: number, draftText: string }]
}>()

const { isOnline } = useOnlineStatus()

// Respect explicit nullable boolean prop without Vue undefined -> false coercion (G-08).
const effectiveEnabled = computed(() =>
  props.enabled !== null ? props.enabled : isLearnM2TutorEnabled(),
)

const tutor = useLearnInSessionTutor({
  studySessionId: () => props.studySessionId,
  stepKey: () => props.stepKey,
  submissionId: () => props.submissionId,
  freshPromptText: () => props.freshPromptText,
  resolveFreshProblemPrompt: props.resolveFreshProblemPrompt,
  enabled: props.enabled === false || (props.enabled === null && !isLearnM2TutorEnabled())
    ? false
    : effectiveEnabled,
  checkingAccess: () => props.checkingAccess,
  isOnline,
  client: props.client,
})

let lastIndependentActivationToken = 0
watch(
  () => props.independentPromptActivation,
  (activation) => {
    if (!activation || activation.token === lastIndependentActivationToken) return
    lastIndependentActivationToken = activation.token
    tutor.activateIndependentPrompt(activation.promptText, {
      preserveDraft: activation.preserveDraft,
    })
  },
  { immediate: true, flush: 'sync' },
)

const resolvedSubjectTitle = computed(() =>
  tutor.tutorContext.value?.subjectTitle || props.fallbackSubjectTitle,
)

const resolvedObjectiveTitle = computed(() =>
  tutor.tutorContext.value?.objective.title || props.fallbackObjectiveTitle,
)

const resolvedCapability = computed(() =>
  tutor.tutorContext.value?.objective.capability || props.fallbackCapability,
)

const resolvedPromptText = computed(() => {
  if (tutor.submissionEvidenceWithdrawn.value) {
    return 'Linked source evidence has been withdrawn. Review your workspace sources before continuing this step.'
  }
  const highlights = tutor.tutorContext.value?.safeLessonHighlights ?? []
  if (highlights.length > 0) return highlights[0]!
  if (props.fallbackPromptText.trim().length > 0) return props.fallbackPromptText
  const cap = resolvedCapability.value.trim()
  return cap.length > 0
    ? `Work through ${resolvedObjectiveTitle.value}: ${cap}. Show your reasoning in your own words before checking.`
    : `Work through ${resolvedObjectiveTitle.value} in your own words before checking.`
})

const localCheckDispatching = ref(false)
const effectiveCheckPending = computed(() => Boolean(props.checkPending || localCheckDispatching.value))

async function handleCheckReasoning() {
  if (effectiveCheckPending.value || props.checkingAccess || tutor.accessWithdrawn.value) return
  localCheckDispatching.value = true
  try {
    await tutor.flushWorkingState({ force: true })
    if (tutor.accessWithdrawn.value || !effectiveEnabled.value) return
    emit('check-reasoning', {
      draftText: tutor.draftText.value,
      freshModeActive: tutor.freshModeActive.value,
      handoffToken: tutor.freshHandoffToken.value,
      workingPhase: tutor.phase.value,
    })
  }
  finally {
    localCheckDispatching.value = false
  }
}

async function handleConfirmExit() {
  const ok = await tutor.confirmPartialExit()
  if (ok) {
    emit('paused-partial', {
      activeMinutes: tutor.activeMinutes.value,
      draftText: tutor.draftText.value,
    })
  }
}
</script>

<template>
  <MarginCompanionWorkspace
    v-if="effectiveEnabled"
    :subject-title="resolvedSubjectTitle"
    :objective-title="resolvedObjectiveTitle"
    :capability="resolvedCapability"
    :prompt-text="resolvedPromptText"
    :fresh-prompt-text="tutor.resolvedFreshPromptText.value"
    :learner-brief="tutor.tutorContext.value?.learnerBrief ?? null"
    :phase="tutor.phase.value"
    :resume-phase="tutor.resumePhase.value"
    :active-minutes="tutor.activeMinutes.value"
    :is-timer-paused="tutor.isTimerPaused.value"
    :draft-text="tutor.draftText.value"
    :draft-save-status="tutor.draftSaveStatus.value"
    :draft-save-error="tutor.draftSaveError.value"
    :pinned-sources="tutor.pinnedSources.value"
    :omitted-withdrawn-source-count="tutor.omittedWithdrawnSourceCount.value"
    :submission-evidence-withdrawn="tutor.submissionEvidenceWithdrawn.value"
    :step-state="tutor.stepState.value"
    :revealed-hints="tutor.revealedHints.value"
    :next-hint-tier="tutor.nextHintTier.value"
    :active-tutor-turn="tutor.activeTutorTurn.value"
    :active-explanation-mode="tutor.activeExplanationMode.value"
    :revision-checkpoints="tutor.revisionCheckpoints.value"
    :fresh-mode-active="tutor.freshModeActive.value"
    :fresh-handoff-token="tutor.freshHandoffToken.value"
    :fresh-prompt-unavailable="tutor.freshPromptUnavailable.value"
    :fresh-prompt-error="tutor.freshPromptError.value"
    :check-pending="effectiveCheckPending"
    :check-result="checkResult"
    :check-error="checkError"
    :action-pending="tutor.actionPending.value"
    :pending-action-kind="tutor.pendingActionKind.value"
    :tutor-error="tutor.tutorError.value"
    :fresh-problem-pending="tutor.freshProblemPending.value"
    :exit-panel-open="tutor.exitPanelOpen.value"
    :exit-pending="tutor.exitPending.value"
    :exit-confirmed="tutor.exitConfirmed.value"
    :exit-error="tutor.exitError.value"
    :checking-access="checkingAccess"
    :access-withdrawn="tutor.accessWithdrawn.value"
    :access-withdrawn-message="tutor.accessWithdrawnMessage.value"
    :controls-disabled="tutor.controlsDisabled.value"
    :fresh-problem-disabled="tutor.freshProblemDisabled.value"
    :live-announcement="tutor.liveAnnouncement.value"
    :plain-text-fallback-only="plainTextFallbackOnly"
    :render-mermaid="renderMermaid"
    @update:draft-text="tutor.updateDraftText"
    @blur-draft="tutor.flushWorkingState()"
    @toggle-timer="tutor.toggleTimerPaused()"
    @open-exit="tutor.openExitPanel()"
    @close-exit="tutor.closeExitPanel()"
    @confirm-exit="handleConfirmExit"
    @leave-to-today="emit('leave')"
    @request-explanation="tutor.requestExplanation($event)"
    @reveal-next-hint="tutor.revealNextHint()"
    @revise-before-answer="tutor.requestRevisionFeedback()"
    @retry-tutor="tutor.retryLastTutorAction()"
    @request-fresh-problem="tutor.requestFreshIndependentProblem()"
    @retry-fresh-prompt="tutor.retryFreshProblemPrompt()"
    @return-guided="tutor.returnToGuidedCase()"
    @check-reasoning="handleCheckReasoning"
  />
</template>
