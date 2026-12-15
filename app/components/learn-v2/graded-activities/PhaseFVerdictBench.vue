<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import {
  BookOpen,
  ChevronRight,
  CircleCheck,
  LoaderCircle,
  Lock,
  RotateCw,
  TriangleAlert,
} from '@lucide/vue'
import type { PhaseFCitationLoadState } from '~/composables/useLearnPhaseFGradedActivity'
import {
  splitTrailingCitationAnchor,
  type PhaseFNextStepCopy,
  type PhaseFOpportunityMode,
  type PhaseFPostSealFeedbackDto,
  type PhaseFPostSealLessonDto,
  type PhaseFRetryableScoringState,
  type PhaseFSafeOutcomeDto,
} from '~/utils/learn-phase-f-graded-activity'

const props = defineProps<{
  verdictView: 'sealed_pending' | 'already_submitted' | 'retryable_error' | 'scored_result'
  opportunityMode: PhaseFOpportunityMode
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
  retryingScore: boolean
  controlsDisabled: boolean
  isOnline: boolean
}>()

const emit = defineEmits<{
  'open-scored-result': []
  'retry-scoring': []
  'toggle-citation': [sourceRef: string]
  'retry-citation': [sourceRef: string]
  'continue-teaching': []
  'open-review': []
  'leave': []
}>()

const uid = useId()
const verdictHeadingRef = ref<HTMLHeadingElement | null>(null)
const feedbackWithdrawnRef = ref<HTMLParagraphElement | null>(null)
const guidedReviewHeadingRef = ref<HTMLHeadingElement | null>(null)
const lessonWithdrawnRef = ref<HTMLParagraphElement | null>(null)
const isTestOnly = computed(() => props.opportunityMode === 'test_only')

let benchFocusEpoch = 0

watch(
  () => props.guidedReviewOpen,
  async (open, wasOpen) => {
    if (!open || wasOpen || isTestOnly.value) return
    const epoch = ++benchFocusEpoch
    await nextTick()
    if (epoch !== benchFocusEpoch) return
    guidedReviewHeadingRef.value?.focus()
  },
)

watch(
  () => props.feedbackSuppressedNotice,
  async (notice, prev) => {
    if (!notice || prev || props.verdictView !== 'scored_result') return
    const epoch = ++benchFocusEpoch
    await nextTick()
    if (epoch !== benchFocusEpoch) return
    feedbackWithdrawnRef.value?.focus()
  },
)

watch(
  () => props.lessonSuppressedNotice,
  async (notice, prev) => {
    if (!notice || prev || !props.guidedReviewOpen || isTestOnly.value || props.verdictView !== 'scored_result') return
    const epoch = ++benchFocusEpoch
    await nextTick()
    if (epoch !== benchFocusEpoch) return
    lessonWithdrawnRef.value?.focus()
  },
)

const verdictCopy = computed(() => {
  if (props.verdictView === 'sealed_pending') {
    return {
      title: 'Answer saved',
      sub: 'Getting your result. It will appear here automatically; you can leave and come back.',
      iconKind: 'spinner' as const,
      isNeutral: false,
    }
  }
  if (props.verdictView === 'already_submitted') {
    const timePrefix = props.sealedTimestampLabel ? `Recorded ${props.sealedTimestampLabel}. ` : ''
    return {
      title: 'Already submitted',
      sub: `${timePrefix}This activity accepts one sealed response and can’t be edited.`,
      iconKind: 'lock' as const,
      isNeutral: true,
    }
  }
  if (props.verdictView === 'retryable_error') {
    return {
      title: props.retryableScoring?.title ?? 'Scoring didn’t finish',
      sub: props.retryableScoring?.detail ?? 'This wasn’t your answer’s fault. Your sealed answer is safe on the server.',
      iconKind: 'warning' as const,
      isNeutral: false,
    }
  }

  const outcome = props.outcome?.outcome ?? 'needs_review'
  if (outcome === 'pass') {
    return {
      title: 'Passed',
      sub: 'Recorded for this check.',
      iconKind: 'success' as const,
      isNeutral: false,
    }
  }
  if (outcome === 'assisted_result') {
    return {
      title: 'Recorded as assisted',
      sub: 'Support was open during this check, so it won’t count as an independent pass.',
      iconKind: 'warning' as const,
      isNeutral: false,
    }
  }
  if (outcome === 'excluded_result') {
    return {
      title: 'This check won’t count',
      sub: props.excludedByEvidence
        ? 'A source this question relied on changed before scoring finished. It won’t count for or against you.'
        : 'It won’t count for or against you. Your other progress is untouched.',
      iconKind: 'warning' as const,
      isNeutral: false,
    }
  }
  return {
    title: 'Not yet',
    sub: 'That’s common, and it’s why we check.',
    iconKind: 'review' as const,
    isNeutral: false,
  }
})

const feedbackParts = computed(() =>
  props.postSealFeedback ? splitTrailingCitationAnchor(props.postSealFeedback.text) : null,
)

const activeCitationState = computed<PhaseFCitationLoadState | null>(() => {
  if (!props.expandedCitationRef) return null
  return props.citationStates[props.expandedCitationRef] ?? { status: 'idle' }
})

function citationPanelId(sourceRef: string, scope: 'feedback' | 'lesson' = 'feedback'): string {
  const safe = sourceRef.replace(/[^A-Za-z0-9_-]/g, '-')
  return `${uid}-${scope}-source-${safe}`
}

function handleNextStepClick(): void {
  const action = props.nextStepCopy?.actionKind
  if (action === 'continue_teaching') emit('continue-teaching')
  else if (action === 'open_review') emit('open-review')
  else emit('leave')
}

function focusVerdictHeading(): void {
  verdictHeadingRef.value?.focus()
}

function focusGuidedReviewHeading(): void {
  guidedReviewHeadingRef.value?.focus()
}

defineExpose({ focusVerdictHeading, focusGuidedReviewHeading })
</script>

<template>
  <aside
    data-testid="phase-f-verdict-bench"
    :data-mode="props.opportunityMode"
    :data-verdict-view="props.verdictView"
    :data-outcome="props.outcome?.outcome ?? 'none'"
    aria-label="Result and feedback bench"
    :class="[
      'flex min-w-0 flex-col gap-[18px] bg-card px-3 pb-12 pt-5 sm:px-4 min-[880px]:px-6 min-[880px]:pb-14 min-[880px]:pt-7',
      isTestOnly
        ? 'border-t-2 border-input min-[880px]:border-l-2 min-[880px]:border-t-0'
        : 'border-t border-border min-[880px]:border-l min-[880px]:border-t-0',
    ]"
  >
    <div class="flex items-center justify-between gap-2 border-b border-border pb-3.5">
      <span class="font-dm-sans text-base font-semibold text-foreground">
        {{ isTestOnly ? 'Check receipt' : 'Result & review' }}
      </span>
      <span
        v-if="props.sealedTimestampLabel"
        data-testid="phase-f-sealed-timestamp"
        class="font-inter text-xs font-medium text-muted-foreground tabular-nums"
      >
        {{ props.sealedTimestampLabel }}
      </span>
    </div>

    <div
      data-testid="phase-f-verdict-head"
      role="status"
      :data-tone="verdictCopy.isNeutral ? 'neutral' : undefined"
      class="flex items-start gap-3"
    >
      <LoaderCircle
        v-if="verdictCopy.iconKind === 'spinner'"
        class="mt-0.5 size-5 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
        aria-hidden="true"
      />
      <Lock
        v-else-if="verdictCopy.iconKind === 'lock'"
        class="mt-0.5 size-5 shrink-0 text-foreground"
        aria-hidden="true"
      />
      <CircleCheck
        v-else-if="verdictCopy.iconKind === 'success'"
        class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
        aria-hidden="true"
      />
      <BookOpen
        v-else-if="verdictCopy.iconKind === 'review'"
        class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <TriangleAlert
        v-else
        class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />

      <div class="min-w-0 flex-1">
        <h2
          ref="verdictHeadingRef"
          data-testid="phase-f-verdict-heading"
          tabindex="-1"
          class="rounded-sm font-dm-sans text-[19px] font-semibold leading-[1.35] text-foreground focus:outline-none"
        >
          {{ verdictCopy.title }}
        </h2>
        <p
          data-testid="phase-f-verdict-sub"
          class="mt-1 text-[13px] leading-[1.55] text-muted-foreground"
        >
          {{ verdictCopy.sub }}
        </p>
      </div>
    </div>

    <button
      v-if="props.verdictView === 'already_submitted'"
      type="button"
      data-testid="phase-f-open-scored-result"
      :disabled="props.controlsDisabled"
      class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-input bg-background px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none"
      @click="emit('open-scored-result')"
    >
      <span>Open scored result</span>
    </button>

    <button
      v-if="props.verdictView === 'retryable_error'"
      type="button"
      data-testid="phase-f-retry-scoring"
      :disabled="props.controlsDisabled || props.retryingScore || !props.isOnline"
      class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
      @click="emit('retry-scoring')"
    >
      <RotateCw class="size-4 shrink-0" aria-hidden="true" />
      <span>{{ props.retryingScore ? 'Checking result…' : (props.retryableScoring?.ctaLabel ?? 'Try scoring again') }}</span>
    </button>

    <div
      data-testid="phase-f-sealed-answer-block"
      class="flex flex-col gap-1.5 border-t border-border pt-3.5"
    >
      <span class="inline-flex items-center gap-1.5 font-inter text-xs font-medium text-muted-foreground">
        <Lock class="size-3.5 shrink-0" aria-hidden="true" />
        <span>Your sealed answer</span>
      </span>
      <div class="flex flex-col gap-1 rounded-[10px] border border-border bg-background px-3.5 py-3">
        <span
          data-testid="phase-f-sealed-answer-primary"
          class="break-words text-[15px] font-semibold text-foreground tabular-nums"
        >
          {{ props.sealedAnswerDisplay.primary }}
        </span>
        <span
          v-if="props.sealedAnswerDisplay.detail"
          data-testid="phase-f-sealed-answer-detail"
          class="break-words text-[13px] leading-[1.5] text-muted-foreground"
        >
          {{ props.sealedAnswerDisplay.detail }}
        </span>
      </div>
    </div>

    <div
      v-if="props.verdictView === 'scored_result' && (props.postSealFeedback || props.feedbackSuppressedNotice || props.feedbackPublishing)"
      data-testid="phase-f-feedback-pane"
      class="flex flex-col gap-2.5 border-t border-border pt-3.5"
    >
      <p class="font-inter text-xs font-medium text-muted-foreground">
        Feedback on your answer<template v-if="props.postSealFeedback?.isWebUnverified"> · <span class="text-foreground">from the web, not yet verified</span></template>
      </p>

      <div
        v-if="props.feedbackSuppressedNotice"
        data-testid="phase-f-feedback-withdrawn"
        class="rounded-r-lg border-l-2 border-primary bg-background px-3 py-2.5"
      >
        <p
          ref="feedbackWithdrawnRef"
          data-testid="phase-f-citation-withdrawn"
          role="status"
          tabindex="-1"
          class="flex items-start gap-2 rounded-sm text-[13px] leading-[1.55] text-foreground focus:outline-none"
        >
          <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>{{ props.feedbackSuppressedNotice }}</span>
        </p>
      </div>

      <template v-else-if="props.postSealFeedback && feedbackParts">
        <p
          data-testid="phase-f-feedback-prose"
          class="break-words text-sm leading-[1.65] text-foreground"
        >
          {{ feedbackParts.lead }}<span class="whitespace-nowrap">{{ feedbackParts.tail }}<button
            v-for="(cite, index) in props.postSealFeedback.citations.slice(0, 1)"
            :key="cite.sourceRef"
            type="button"
            :data-testid="`phase-f-cite-inline-${index + 1}`"
            :disabled="props.controlsDisabled"
            :aria-expanded="props.expandedCitationRef === cite.sourceRef ? 'true' : 'false'"
            :aria-controls="citationPanelId(cite.sourceRef)"
            :aria-label="`Source ${index + 1}: ${cite.label}`"
            class="ml-1 inline-flex min-h-6 min-w-6 items-center justify-center rounded-lg bg-primary px-1.5 font-inter text-xs font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('toggle-citation', cite.sourceRef)"
          >{{ index + 1 }}</button></span><button
            v-for="(cite, index) in props.postSealFeedback.citations.slice(1)"
            :key="cite.sourceRef"
            type="button"
            :data-testid="`phase-f-cite-inline-${index + 2}`"
            :disabled="props.controlsDisabled"
            :aria-expanded="props.expandedCitationRef === cite.sourceRef ? 'true' : 'false'"
            :aria-controls="citationPanelId(cite.sourceRef)"
            :aria-label="`Source ${index + 2}: ${cite.label}`"
            class="ml-1 inline-flex min-h-6 min-w-6 items-center justify-center rounded-lg bg-primary px-1.5 font-inter text-xs font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('toggle-citation', cite.sourceRef)"
          >{{ index + 2 }}</button>
        </p>

        <div
          v-for="(cite, index) in props.postSealFeedback.citations"
          :key="`source-row-${cite.sourceRef}`"
          class="flex flex-col gap-2"
        >
          <button
            type="button"
            :data-testid="`phase-f-source-toggle-${index + 1}`"
            :disabled="props.controlsDisabled"
            :aria-expanded="props.expandedCitationRef === cite.sourceRef ? 'true' : 'false'"
            :aria-controls="citationPanelId(cite.sourceRef)"
            class="inline-flex min-h-11 items-center gap-2 rounded-sm text-left text-[13px] font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('toggle-citation', cite.sourceRef)"
          >
            <span
              aria-hidden="true"
              class="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-lg bg-primary px-1.5 font-inter text-xs font-semibold text-primary-foreground no-underline"
            >{{ index + 1 }}</span>
            <span class="break-words">{{ cite.label }}</span>
          </button>

          <div
            v-if="props.expandedCitationRef === cite.sourceRef && activeCitationState"
            :id="citationPanelId(cite.sourceRef)"
            data-testid="phase-f-citation-passage"
            class="flex flex-col gap-2 rounded-r-lg border-l-2 border-primary bg-source-highlight px-3 py-2.5"
          >
            <p
              v-if="activeCitationState.status === 'loading'"
              role="status"
              class="flex items-center gap-2 text-[13px] text-foreground"
            >
              <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
              <span>Loading cited source…</span>
            </p>

            <template v-else-if="activeCitationState.status === 'available'">
              <div
                v-for="claim in activeCitationState.claims"
                :key="claim.claimId"
                class="flex flex-col gap-1"
              >
                <p class="break-words text-[13px] leading-[1.6] text-foreground">
                  {{ claim.claimText }}
                </p>
                <p
                  v-if="claim.locator"
                  class="break-words font-inter text-xs font-medium text-muted-foreground"
                >
                  {{ claim.locator }}
                </p>
              </div>
            </template>

            <p
              v-else-if="activeCitationState.status === 'withdrawn'"
              data-testid="phase-f-citation-withdrawn"
              role="status"
              class="flex items-start gap-2 text-[13px] leading-[1.5] text-foreground"
            >
              <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <span>{{ activeCitationState.message }}</span>
            </p>

            <div
              v-else-if="activeCitationState.status === 'retryable'"
              data-testid="phase-f-citation-retryable"
              role="status"
              class="flex flex-col gap-2"
            >
              <p class="flex items-start gap-2 text-[13px] leading-[1.5] text-foreground">
                <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <span>{{ activeCitationState.message }}</span>
              </p>
              <button
                type="button"
                data-testid="phase-f-citation-retry-button"
                :disabled="props.controlsDisabled || !props.isOnline"
                class="inline-flex min-h-11 self-start items-center gap-1.5 rounded-xl border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                @click="emit('retry-citation', cite.sourceRef)"
              >
                <RotateCw class="size-3.5 shrink-0" aria-hidden="true" />
                <span>Try again</span>
              </button>
            </div>
          </div>
        </div>
      </template>

      <p
        v-else-if="props.feedbackPublishing"
        data-testid="phase-f-feedback-publishing"
        role="status"
        class="flex items-center gap-2 text-[13px] leading-[1.5] text-foreground"
      >
        <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
        <span>Getting feedback on your answer.</span>
      </p>
    </div>

    <section
      v-if="!isTestOnly && props.verdictView === 'scored_result' && props.guidedReviewOpen"
      data-testid="phase-f-guided-review"
      aria-label="Guided review"
      class="flex flex-col gap-3 border-t border-border pt-4"
    >
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h3
          ref="guidedReviewHeadingRef"
          data-testid="phase-f-guided-review-heading"
          tabindex="-1"
          class="rounded-sm font-dm-sans text-base font-semibold text-foreground focus:outline-none"
        >
          Guided review
        </h3>
        <span
          v-if="props.postSealLesson?.isWebUnverified"
          class="font-inter text-xs font-medium text-muted-foreground"
        >
          From the web, not yet verified
        </span>
      </div>

      <p
        v-if="props.guidedReviewLoading"
        data-testid="phase-f-guided-review-loading"
        role="status"
        class="flex items-center gap-2 text-[13px] leading-[1.5] text-foreground"
      >
        <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
        <span>Loading guided review…</span>
      </p>

      <div
        v-else-if="props.lessonSuppressedNotice"
        data-testid="phase-f-lesson-withdrawn-wrap"
        class="rounded-r-lg border-l-2 border-primary bg-background px-3 py-2.5"
      >
        <p
          ref="lessonWithdrawnRef"
          data-testid="phase-f-lesson-withdrawn"
          role="status"
          tabindex="-1"
          class="flex items-start gap-2 rounded-sm text-[13px] leading-[1.55] text-foreground focus:outline-none"
        >
          <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>{{ props.lessonSuppressedNotice }}</span>
        </p>
      </div>

      <template v-else-if="props.postSealLesson">
        <p
          v-for="(paragraph, pIndex) in props.postSealLesson.paragraphs"
          :key="`lesson-p-${pIndex}`"
          data-testid="phase-f-guided-review-paragraph"
          class="break-words text-sm leading-[1.65] text-foreground"
        >
          {{ paragraph }}
        </p>

        <div
          v-for="(cite, index) in props.postSealLesson.citations"
          :key="`lesson-source-row-${cite.sourceRef}`"
          class="flex flex-col gap-2"
        >
          <button
            type="button"
            :data-testid="`phase-f-lesson-source-toggle-${index + 1}`"
            :disabled="props.controlsDisabled"
            :aria-expanded="props.expandedCitationRef === cite.sourceRef ? 'true' : 'false'"
            :aria-controls="citationPanelId(cite.sourceRef, 'lesson')"
            class="inline-flex min-h-11 items-center gap-2 rounded-sm text-left text-[13px] font-medium text-foreground underline decoration-primary decoration-2 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
            @click="emit('toggle-citation', cite.sourceRef)"
          >
            <span
              aria-hidden="true"
              class="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-lg bg-primary px-1.5 font-inter text-xs font-semibold text-primary-foreground no-underline"
            >{{ index + 1 }}</span>
            <span class="break-words">{{ cite.label }}</span>
          </button>

          <div
            v-if="props.expandedCitationRef === cite.sourceRef && activeCitationState"
            :id="citationPanelId(cite.sourceRef, 'lesson')"
            data-testid="phase-f-lesson-citation-passage"
            class="flex flex-col gap-2 rounded-r-lg border-l-2 border-primary bg-source-highlight px-3 py-2.5"
          >
            <p
              v-if="activeCitationState.status === 'loading'"
              role="status"
              class="flex items-center gap-2 text-[13px] text-foreground"
            >
              <LoaderCircle class="size-4 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none" aria-hidden="true" />
              <span>Loading cited source…</span>
            </p>

            <template v-else-if="activeCitationState.status === 'available'">
              <div
                v-for="claim in activeCitationState.claims"
                :key="claim.claimId"
                class="flex flex-col gap-1"
              >
                <p class="break-words text-[13px] leading-[1.6] text-foreground">
                  {{ claim.claimText }}
                </p>
                <p
                  v-if="claim.locator"
                  class="break-words font-inter text-xs font-medium text-muted-foreground"
                >
                  {{ claim.locator }}
                </p>
              </div>
            </template>

            <p
              v-else-if="activeCitationState.status === 'withdrawn'"
              data-testid="phase-f-citation-withdrawn"
              role="status"
              class="flex items-start gap-2 text-[13px] leading-[1.5] text-foreground"
            >
              <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
              <span>{{ activeCitationState.message }}</span>
            </p>

            <div
              v-else-if="activeCitationState.status === 'retryable'"
              data-testid="phase-f-citation-retryable"
              role="status"
              class="flex flex-col gap-2"
            >
              <p class="flex items-start gap-2 text-[13px] leading-[1.5] text-foreground">
                <TriangleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
                <span>{{ activeCitationState.message }}</span>
              </p>
              <button
                type="button"
                data-testid="phase-f-citation-retry-button"
                :disabled="props.controlsDisabled || !props.isOnline"
                class="inline-flex min-h-11 self-start items-center gap-1.5 rounded-xl border border-input bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                @click="emit('retry-citation', cite.sourceRef)"
              >
                <RotateCw class="size-3.5 shrink-0" aria-hidden="true" />
                <span>Try again</span>
              </button>
            </div>
          </div>
        </div>
      </template>

      <p
        v-else
        data-testid="phase-f-guided-review-unavailable"
        role="status"
        class="rounded-[10px] border border-border bg-background px-3 py-2.5 text-[13px] leading-[1.55] text-muted-foreground"
      >
        Guided review isn’t available for this check yet. Your sealed answer and feedback remain saved.
      </p>
    </section>

    <div
      v-if="props.verdictView === 'scored_result' && props.nextStepCopy"
      data-testid="phase-f-next-step-box"
      class="flex flex-col gap-2.5 border-t border-border pt-4"
    >
      <span class="font-inter text-xs font-medium text-muted-foreground">
        {{ props.nextStepCopy.caption }}
      </span>
      <p
        data-testid="phase-f-next-step-title"
        class="break-words text-[15px] font-semibold text-foreground"
      >
        {{ props.nextStepCopy.title }}
      </p>
      <p class="break-words text-[13px] leading-[1.55] text-muted-foreground">
        {{ props.nextStepCopy.description }}
      </p>
      <button
        type="button"
        data-testid="phase-f-next-step-cta"
        :disabled="props.controlsDisabled"
        class="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50"
        @click="handleNextStepClick"
      >
        <span>{{ props.nextStepCopy.ctaLabel }}</span>
        <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
      </button>
    </div>
  </aside>
</template>
