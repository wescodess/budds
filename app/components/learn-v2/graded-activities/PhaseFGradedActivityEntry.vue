<script setup lang="ts">
import { computed } from 'vue'
import { useOnlineStatus } from '~/composables/useOnlineStatus'
import {
  useLearnPhaseFGradedActivity,
  type LearnPhaseFGradedActivityClient,
} from '~/composables/useLearnPhaseFGradedActivity'
import type {
  PhaseFOpportunityMode,
  PhaseFServerOptionInput,
} from '~/utils/learn-phase-f-graded-activity'
import PhaseFGradedActivityBench from './PhaseFGradedActivityBench.vue'

// Zero optional boolean props (G-08): enabled and checkingAccess are explicit booleans.
const props = withDefaults(defineProps<{
  assessmentOpportunityId: string
  responseSlotId?: string | null
  opportunityMode: PhaseFOpportunityMode
  enabled: boolean
  checkingAccess: boolean
  subjectTitle?: string
  sessionTitle?: string
  activityTitle?: string
  stimulusTitle?: string
  nextTeachingTitle?: string | null
  nextTeachingDescription?: string | null
  deliveredOptions?: readonly PhaseFServerOptionInput[] | null
  client?: Partial<LearnPhaseFGradedActivityClient>
  pollIntervalMs?: number
  maxScoringPolls?: number
}>(), {
  responseSlotId: null,
  subjectTitle: 'Study session',
  sessionTitle: 'Graded activity',
  activityTitle: 'Graded activity',
  stimulusTitle: 'Assay observation',
  nextTeachingTitle: null,
  nextTeachingDescription: null,
  deliveredOptions: null,
  client: undefined,
  pollIntervalMs: 2000,
  maxScoringPolls: 30,
})

const emit = defineEmits<{
  leave: []
  'continue-teaching': []
  'open-review': []
}>()

const { isOnline } = useOnlineStatus()

const controller = useLearnPhaseFGradedActivity({
  assessmentOpportunityId: () => props.assessmentOpportunityId,
  responseSlotId: () => props.responseSlotId,
  opportunityMode: () => props.opportunityMode,
  enabled: () => props.enabled,
  checkingAccess: () => props.checkingAccess,
  isOnline,
  subjectTitle: () => props.subjectTitle,
  stimulusTitle: () => props.stimulusTitle,
  nextTeachingTitle: () => props.nextTeachingTitle,
  nextTeachingDescription: () => props.nextTeachingDescription,
  deliveredOptions: () => props.deliveredOptions,
  client: props.client,
  pollIntervalMs: props.pollIntervalMs,
  maxScoringPolls: props.maxScoringPolls,
})

const resolvedActivityTitle = computed(() =>
  props.activityTitle.trim().length > 0 ? props.activityTitle : 'Graded activity',
)

function handleOpenReview(): void {
  void controller.openGuidedReview()
  emit('open-review')
}

defineExpose({ controller })
</script>

<template>
  <PhaseFGradedActivityBench
    v-if="props.enabled || controller.accessDenied.value"
    :view-state="controller.viewState.value"
    :subject-title="props.subjectTitle"
    :session-title="props.sessionTitle"
    :activity-title="resolvedActivityTitle"
    :opportunity-mode="controller.opportunityMode.value"
    :delivered-activity="controller.deliveredActivity.value"
    :selected-option-id="controller.selectedOptionId.value"
    :selected-choice-summary="controller.selectedChoiceSummary.value"
    :numeric-input="controller.numericInput.value"
    :numeric-live-echo="controller.numericLiveEcho.value"
    :resumed-from-draft="controller.resumedFromDraft.value"
    :validation-error="controller.validationError.value"
    :submit-failure="controller.submitFailure.value"
    :submitting="controller.submitting.value"
    :retrying-score="controller.retryingScore.value"
    :controls-disabled="controller.controlsDisabled.value"
    :is-online="isOnline"
    :sealed-timestamp-label="controller.sealedTimestampLabel.value"
    :sealed-answer-display="controller.sealedAnswerDisplay.value"
    :outcome="controller.effectiveOutcome.value"
    :excluded-by-evidence="controller.responseWork.value?.excludedByEvidence === true"
    :retryable-scoring="controller.retryableScoring.value"
    :post-seal-feedback="controller.postSealFeedback.value"
    :post-seal-lesson="controller.postSealLesson.value"
    :feedback-suppressed-notice="controller.feedbackSuppressedNotice.value"
    :lesson-suppressed-notice="controller.lessonSuppressedNotice.value"
    :guided-review-open="controller.guidedReviewOpen.value"
    :guided-review-loading="controller.guidedReviewLoading.value"
    :feedback-publishing="controller.feedbackPublishing.value"
    :expanded-citation-ref="controller.expandedCitationRef.value"
    :citation-states="controller.citationStates.value"
    :next-step-copy="controller.nextStepCopy.value"
    :unavailable-copy="controller.unavailableCopy.value"
    :live-announcement="controller.liveAnnouncement.value"
    @select-option="controller.selectOption($event)"
    @clear-selection="controller.clearSelection()"
    @update-numeric="controller.updateNumericInput($event)"
    @submit="void controller.submitAnswer()"
    @refresh="void controller.hydrate()"
    @open-scored-result="void controller.openScoredResult()"
    @retry-scoring="void controller.retryScoring()"
    @toggle-citation="void controller.toggleCitation($event)"
    @retry-citation="void controller.retryCitation($event)"
    @continue-teaching="emit('continue-teaching')"
    @open-review="handleOpenReview"
    @leave="emit('leave')"
  />
</template>
