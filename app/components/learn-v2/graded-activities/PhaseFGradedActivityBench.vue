<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { AlertCircle, ArrowLeft, LoaderCircle, Lock } from '@lucide/vue'
import type { PhaseFCitationLoadState } from '~/composables/useLearnPhaseFGradedActivity'
import type {
  PhaseFDeliveredActivityDto,
  PhaseFGradedActivityViewState,
  PhaseFNextStepCopy,
  PhaseFOpportunityMode,
  PhaseFPostSealFeedbackDto,
  PhaseFPostSealLessonDto,
  PhaseFRetryableScoringState,
  PhaseFSafeOutcomeDto,
  PhaseFSubmitFailureState,
} from '~/utils/learn-phase-f-graded-activity'
import PhaseFEntryBench from './PhaseFEntryBench.vue'
import PhaseFReadingSheet from './PhaseFReadingSheet.vue'
import PhaseFStudyBenchHeader from './PhaseFStudyBenchHeader.vue'
import PhaseFVerdictBench from './PhaseFVerdictBench.vue'

const props = defineProps<{
  viewState: PhaseFGradedActivityViewState
  subjectTitle: string
  sessionTitle: string
  activityTitle: string
  opportunityMode: PhaseFOpportunityMode
  deliveredActivity: PhaseFDeliveredActivityDto | null
  selectedOptionId: string | null
  selectedChoiceSummary: string | null
  numericInput: string
  numericLiveEcho: { readonly valid: boolean, readonly text: string, readonly hasInput: boolean } | null
  resumedFromDraft: boolean
  validationError: string | null
  submitFailure: PhaseFSubmitFailureState | null
  submitting: boolean
  retryingScore: boolean
  controlsDisabled: boolean
  isOnline: boolean
  sealedTimestampLabel: string
  sealedAnswerDisplay: { readonly primary: string, readonly detail: string, readonly evidenceWithdrawn: boolean }
  outcome: PhaseFSafeOutcomeDto | null
  excludedByEvidence: boolean
  retryableScoring: PhaseFRetryableScoringState | null
  postSealFeedback: PhaseFPostSealFeedbackDto | null
  postSealLesson: PhaseFPostSealLessonDto | null
  feedbackSuppressedNotice: string | null
  lessonSuppressedNotice: string | null
  guidedReviewOpen: boolean
  guidedReviewLoading: boolean
  feedbackPublishing: boolean
  expandedCitationRef: string | null
  citationStates: Record<string, PhaseFCitationLoadState>
  nextStepCopy: PhaseFNextStepCopy | null
  unavailableCopy: { readonly title: string, readonly description: string }
  liveAnnouncement: string
}>()

const emit = defineEmits<{
  'select-option': [optionId: string]
  'clear-selection': []
  'update-numeric': [value: string]
  'submit': []
  'refresh': []
  'open-scored-result': []
  'retry-scoring': []
  'toggle-citation': [sourceRef: string]
  'retry-citation': [sourceRef: string]
  'continue-teaching': []
  'open-review': []
  'leave': []
}>()

const uid = useId()
const unavailableHeadingId = `${uid}-unavail-heading`
const deniedHeadingId = `${uid}-denied-heading`

const readingSheetRef = ref<InstanceType<typeof PhaseFReadingSheet> | null>(null)
const entryBenchRef = ref<InstanceType<typeof PhaseFEntryBench> | null>(null)
const verdictBenchRef = ref<InstanceType<typeof PhaseFVerdictBench> | null>(null)
const unavailableHeadingRef = ref<HTMLHeadingElement | null>(null)
const deniedHeadingRef = ref<HTMLHeadingElement | null>(null)

let focusEpoch = 0

const isEntryPhase = computed(() =>
  props.viewState === 'entry_fresh'
  || props.viewState === 'entry_resumed'
  || props.viewState === 'entry_invalid',
)

const isVerdictPhase = computed(() =>
  props.viewState === 'sealed_pending'
  || props.viewState === 'already_submitted'
  || props.viewState === 'retryable_error'
  || props.viewState === 'scored_result',
)

const verdictViewMode = computed<'sealed_pending' | 'already_submitted' | 'retryable_error' | 'scored_result'>(() => {
  if (props.viewState === 'already_submitted') return 'already_submitted'
  if (props.viewState === 'retryable_error') return 'retryable_error'
  if (props.viewState === 'scored_result') return 'scored_result'
  return 'sealed_pending'
})

const isSplitLayout = computed(() =>
  Boolean(props.deliveredActivity) && (isEntryPhase.value || isVerdictPhase.value),
)

// Monotonic focus handoff across async state transitions (G-08, Learn Standard #17)
watch(
  () => props.viewState,
  async (next, prev) => {
    if (next === prev) return
    const epoch = ++focusEpoch
    await nextTick()
    if (epoch !== focusEpoch) return

    if (next === 'entry_invalid') {
      entryBenchRef.value?.focusPrimaryInput()
      return
    }
    if (
      (next === 'sealed_pending' || next === 'already_submitted' || next === 'retryable_error' || next === 'scored_result')
      && prev !== undefined
    ) {
      verdictBenchRef.value?.focusVerdictHeading()
      return
    }
    if ((next === 'entry_fresh' || next === 'entry_resumed') && (prev === 'loading' || prev === 'checking_access')) {
      readingSheetRef.value?.focusPromptHeading()
      return
    }
    if (next === 'unavailable' && prev !== undefined) {
      unavailableHeadingRef.value?.focus()
      return
    }
    if (next === 'access_denied' && prev !== undefined) {
      deniedHeadingRef.value?.focus()
    }
  },
)

function handleSubmitClick(): void {
  emit('submit')
  // Focus invalid field immediately when inline validation fires within entry_invalid
  if (props.viewState === 'entry_invalid') {
    entryBenchRef.value?.focusPrimaryInput()
  }
}
</script>

<template>
  <div
    data-testid="phase-f-study-bench"
    :data-state="props.viewState"
    :data-mode="props.opportunityMode"
    class="w-full bg-background text-foreground"
  >
    <PhaseFStudyBenchHeader
      :subject-title="props.subjectTitle"
      :session-title="props.sessionTitle"
      :opportunity-mode="props.opportunityMode"
      :is-scored="props.viewState === 'scored_result'"
      :leave-disabled="props.viewState === 'checking_access'"
      @leave="emit('leave')"
    />

    <p
      data-testid="phase-f-live-region"
      aria-live="polite"
      class="sr-only"
    >
      {{ props.liveAnnouncement }}
    </p>

    <main
      v-if="isSplitLayout && props.deliveredActivity"
      data-testid="phase-f-bench-grid"
      class="mx-auto grid min-h-[760px] w-full max-w-[1160px] grid-cols-1 min-[880px]:min-h-[844px] min-[880px]:grid-cols-[minmax(0,1.38fr)_minmax(320px,430px)]"
    >
      <PhaseFReadingSheet
        ref="readingSheetRef"
        :activity="props.deliveredActivity"
        :activity-title="props.activityTitle"
        :opportunity-mode="props.opportunityMode"
        :is-entry-phase="isEntryPhase"
      />

      <PhaseFEntryBench
        v-if="isEntryPhase"
        ref="entryBenchRef"
        :activity="props.deliveredActivity"
        :opportunity-mode="props.opportunityMode"
        :selected-option-id="props.selectedOptionId"
        :selected-choice-summary="props.selectedChoiceSummary"
        :numeric-input="props.numericInput"
        :numeric-live-echo="props.numericLiveEcho"
        :resumed-from-draft="props.resumedFromDraft"
        :validation-error="props.validationError"
        :submit-failure="props.submitFailure"
        :submitting="props.submitting"
        :controls-disabled="props.controlsDisabled"
        :is-online="props.isOnline"
        @select-option="emit('select-option', $event)"
        @clear-selection="emit('clear-selection')"
        @update-numeric="emit('update-numeric', $event)"
        @submit="handleSubmitClick"
        @refresh="emit('refresh')"
      />

      <PhaseFVerdictBench
        v-else
        ref="verdictBenchRef"
        :verdict-view="verdictViewMode"
        :opportunity-mode="props.opportunityMode"
        :sealed-timestamp-label="props.sealedTimestampLabel"
        :sealed-answer-display="props.sealedAnswerDisplay"
        :outcome="props.outcome"
        :excluded-by-evidence="props.excludedByEvidence"
        :retryable-scoring="props.retryableScoring"
        :post-seal-feedback="props.postSealFeedback"
        :post-seal-lesson="props.postSealLesson"
        :feedback-suppressed-notice="props.feedbackSuppressedNotice"
        :lesson-suppressed-notice="props.lessonSuppressedNotice"
        :guided-review-open="props.guidedReviewOpen"
        :guided-review-loading="props.guidedReviewLoading"
        :feedback-publishing="props.feedbackPublishing"
        :expanded-citation-ref="props.expandedCitationRef"
        :citation-states="props.citationStates"
        :next-step-copy="props.nextStepCopy"
        :retrying-score="props.retryingScore"
        :controls-disabled="props.controlsDisabled"
        :is-online="props.isOnline"
        @open-scored-result="emit('open-scored-result')"
        @retry-scoring="emit('retry-scoring')"
        @toggle-citation="emit('toggle-citation', $event)"
        @retry-citation="emit('retry-citation', $event)"
        @continue-teaching="emit('continue-teaching')"
        @open-review="emit('open-review')"
        @leave="emit('leave')"
      />
    </main>

    <main
      v-else-if="props.viewState === 'checking_access' || props.viewState === 'loading'"
      data-testid="phase-f-loading-state"
      class="mx-auto grid min-h-[760px] w-full max-w-[1160px] grid-cols-1 justify-items-center px-3 py-6 sm:px-6 sm:py-10"
    >
      <section
        role="status"
        class="flex w-full max-w-[720px] flex-col gap-4 self-start rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <LoaderCircle
            class="mt-0.5 size-5 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
            aria-hidden="true"
          />
          <div class="min-w-0 flex-1">
            <h1 class="font-dm-sans text-[19px] font-semibold leading-[1.35] text-foreground">
              {{ props.viewState === 'checking_access' ? 'Checking access…' : 'Loading graded activity…' }}
            </h1>
            <p class="mt-1 text-[13px] leading-[1.55] text-muted-foreground">
              Preparing your delivered question from the server.
            </p>
          </div>
        </div>
      </section>
    </main>

    <main
      v-else-if="props.viewState === 'access_denied'"
      data-testid="phase-f-access-denied-state"
      class="mx-auto grid min-h-[760px] w-full max-w-[1160px] grid-cols-1 justify-items-center px-3 py-6 sm:px-6 sm:py-10"
    >
      <section
        :aria-labelledby="deniedHeadingId"
        class="flex w-full max-w-[720px] flex-col gap-4 self-start rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3" role="status" data-tone="neutral">
          <Lock class="mt-0.5 size-5 shrink-0 text-foreground" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <h1
              :id="deniedHeadingId"
              ref="deniedHeadingRef"
              tabindex="-1"
              class="rounded-sm font-dm-sans text-[19px] font-semibold leading-[1.35] text-foreground focus:outline-none"
            >
              This graded activity isn’t enabled right now
            </h1>
            <p class="mt-1 text-[13px] leading-[1.55] text-muted-foreground">
              Access to this activity is currently closed. Any local draft for this check has been cleared.
            </p>
          </div>
        </div>
        <div>
          <button
            type="button"
            data-testid="phase-f-denied-back-today"
            class="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none"
            @click="emit('leave')"
          >
            <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
            <span>Back to Today</span>
          </button>
        </div>
      </section>
    </main>

    <main
      v-else
      data-testid="phase-f-unavailable-state"
      class="mx-auto grid min-h-[760px] w-full max-w-[1160px] grid-cols-1 justify-items-center px-3 py-6 sm:px-6 sm:py-10"
    >
      <section
        :aria-labelledby="unavailableHeadingId"
        class="flex w-full max-w-[720px] flex-col gap-4 self-start rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3" role="status">
          <AlertCircle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <h1
              :id="unavailableHeadingId"
              ref="unavailableHeadingRef"
              tabindex="-1"
              class="rounded-sm font-dm-sans text-[19px] font-semibold leading-[1.35] text-foreground focus:outline-none"
            >
              {{ props.unavailableCopy.title }}
            </h1>
            <p class="mt-1 text-[13px] leading-[1.55] text-muted-foreground">
              {{ props.unavailableCopy.description }}
            </p>
          </div>
        </div>
        <div>
          <button
            type="button"
            data-testid="phase-f-back-today"
            class="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none"
            @click="emit('leave')"
          >
            <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
            <span>Back to Today</span>
          </button>
        </div>
      </section>
    </main>
  </div>
</template>
