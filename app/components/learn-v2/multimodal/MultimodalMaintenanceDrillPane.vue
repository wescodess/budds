<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  LoaderCircle,
  RotateCcw,
} from '@lucide/vue'
import {
  formatEstimatedRemainingMinutes,
  formatMultimodalMasteryRungLabel,
  type MultimodalDrillDeckItem,
  type MultimodalProvenanceBadgeMeta,
  type MultimodalSm2RatingId,
  type MultimodalSm2RatingOption,
  type PublicMultimodalDrillDeck,
} from '~/utils/learn-m4-multimodal-ui'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  deck: PublicMultimodalDrillDeck
  cardIndex: number
  activeItem: MultimodalDrillDeckItem | null
  cardRevealed: boolean
  drillComplete: boolean
  remainingSeconds: number
  sm2Options: readonly MultimodalSm2RatingOption[]
  ratedCount: number
  lastRatingNote: string
  checkingAccess: boolean
  controlsDisabled: boolean
  submittingRating: boolean
  ratingRetryable: boolean
  ratingError?: string | null
  provenanceMeta: MultimodalProvenanceBadgeMeta
}>()

const emit = defineEmits<{
  'reveal-card': []
  'rate-card': [rating: MultimodalSm2RatingId]
  'restart-drill': []
}>()

const paneRootRef = ref<HTMLElement | null>(null)
const revealButtonRef = ref<HTMLButtonElement | null>(null)
const restartButtonRef = ref<HTMLButtonElement | null>(null)
const sm2GoodButtonRef = ref<HTMLButtonElement | null>(null)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

let pendingFocusAfterRate = false

watch(
  [() => props.cardIndex, () => props.drillComplete],
  ([nextIndex, nextComplete], [prevIndex, prevComplete]) => {
    if (nextIndex === prevIndex && nextComplete === prevComplete) return
    const focusWasInside = typeof document !== 'undefined'
      && Boolean(paneRootRef.value && document.activeElement && paneRootRef.value.contains(document.activeElement))
    const shouldMoveFocus = pendingFocusAfterRate || focusWasInside
    pendingFocusAfterRate = false
    if (!shouldMoveFocus) return
    if (nextComplete) {
      restartButtonRef.value?.focus()
    }
    else if (!props.cardRevealed) {
      revealButtonRef.value?.focus()
    }
  },
  { flush: 'post' },
)

watch(
  () => props.ratingError,
  (nextError) => {
    if (nextError) {
      pendingFocusAfterRate = false
    }
  },
)

async function handleRevealClick(): Promise<void> {
  if (props.controlsDisabled || props.submittingRating || props.cardRevealed) return
  emit('reveal-card')
  await nextTick()
  sm2GoodButtonRef.value?.focus()
}

function handleRateClick(rating: MultimodalSm2RatingId): void {
  if (props.controlsDisabled || props.submittingRating || !props.cardRevealed) return
  pendingFocusAfterRate = true
  emit('rate-card', rating)
}

async function handleRestartClick(): Promise<void> {
  if (props.controlsDisabled || props.submittingRating) return
  pendingFocusAfterRate = false
  emit('restart-drill')
  await nextTick()
  revealButtonRef.value?.focus()
}
</script>

<template>
  <div
    ref="paneRootRef"
    data-testid="multimodal-drill-pane"
    class="flex flex-col gap-4"
  >
    <div
      v-if="checkingAccess"
      role="status"
      aria-live="polite"
      data-testid="multimodal-pending-access-banner"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <LoaderCircle
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          Checking Studio access
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          Maintenance drill controls stay disabled until access is confirmed.
        </p>
      </div>
    </div>

    <div
      v-if="submittingRating"
      role="status"
      aria-live="polite"
      data-testid="multimodal-drill-submitting"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <LoaderCircle
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          Saving review schedule
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          Confirming your next review date before advancing this card.
        </p>
      </div>
    </div>

    <div
      v-else-if="ratingError"
      role="alert"
      data-testid="multimodal-drill-rating-error"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-destructive bg-card px-3.5 py-3 text-foreground"
    >
      <AlertTriangle
        class="mt-0.5 size-4 shrink-0 text-destructive"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          Review date was not saved yet
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground break-words">
          {{ ratingError }}<template v-if="ratingRetryable"> Choose a rating again to retry.</template>
        </p>
      </div>
    </div>

    <div
      v-if="lastRatingNote"
      role="status"
      data-tone="neutral"
      data-testid="multimodal-drill-rating-note"
      class="font-inter text-xs font-medium text-muted-foreground break-words"
    >
      {{ lastRatingNote }}
    </div>

    <div
      v-if="deck.withdrawnExcludedCount > 0"
      role="status"
      data-tone="neutral"
      data-testid="multimodal-drill-excluded-note"
      class="font-inter text-xs font-medium text-muted-foreground"
    >
      {{ deck.withdrawnExcludedCount }} {{ deck.withdrawnExcludedCount === 1 ? 'card' : 'cards' }} excluded pending canonical rights review.
    </div>

    <!-- Completion panel -->
    <section
      v-if="drillComplete"
      role="status"
      aria-live="polite"
      data-testid="multimodal-drill-complete"
      class="flex flex-col gap-3.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-success)] bg-card p-5"
    >
      <div class="flex items-start gap-2.5">
        <CheckCircle2
          class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <h2 class="font-dm-sans text-lg font-semibold leading-snug text-foreground">
            Maintenance check finished
          </h2>
          <p class="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            Reviewed {{ ratedCount || deck.cards.length }} retained concepts. Next review dates updated calmly without changing mastery grades.
          </p>
        </div>
      </div>

      <div>
        <button
          ref="restartButtonRef"
          type="button"
          data-testid="multimodal-drill-restart"
          :disabled="controlsDisabled || submittingRating"
          :aria-disabled="controlsDisabled || submittingRating ? 'true' : undefined"
          :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-input bg-background px-4 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="handleRestartClick"
        >
          <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
          <span>Review deck again</span>
        </button>
      </div>
    </section>

    <!-- Active maintenance flashcard -->
    <section
      v-else-if="activeItem"
      aria-label="Maintenance drill flashcard"
      data-testid="multimodal-drill-frame"
      class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3.5 py-3 sm:px-[18px]">
        <span
          data-testid="multimodal-drill-counter"
          class="font-inter text-[12.5px] font-medium text-foreground tabular-nums break-words"
        >
          Card {{ cardIndex + 1 }} of {{ deck.cards.length }} · {{ activeItem.conceptLabel }}
        </span>

        <div class="flex flex-wrap items-center gap-2">
          <span
            data-testid="multimodal-drill-rung"
            class="inline-flex items-center rounded-sm border border-border bg-background px-2.5 py-0.5 font-inter text-xs font-medium text-muted-foreground"
          >
            Phase E: {{ formatMultimodalMasteryRungLabel(activeItem.card.masteryRung) }}
          </span>
          <span
            data-tone="neutral"
            class="font-inter text-xs font-medium text-muted-foreground tabular-nums"
          >
            {{ formatEstimatedRemainingMinutes(remainingSeconds) }}
          </span>
        </div>
      </div>

      <div class="flex flex-col gap-4 px-3.5 py-6 sm:px-6">
        <div class="flex flex-col gap-3">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Recall prompt
          </p>
          <h2
            data-testid="multimodal-drill-prompt"
            class="font-dm-sans text-[19px] font-semibold leading-snug tracking-tight text-foreground break-words"
          >
            {{ activeItem.card.prompt }}
          </h2>
        </div>

        <div
          v-if="cardRevealed"
          aria-live="polite"
          data-testid="multimodal-drill-revealed"
          class="flex flex-col gap-3 border-t border-border pt-4"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Concept explanation &amp; source
          </p>

          <p
            v-if="activeItem.explanation"
            data-testid="multimodal-drill-explanation"
            class="text-[14.5px] leading-relaxed text-foreground break-words"
          >
            {{ activeItem.explanation }}
          </p>

          <div
            v-if="activeItem.card.sourceDependencies.length > 0"
            class="flex flex-col gap-2"
          >
            <div
              v-for="(dep, depIdx) in activeItem.card.sourceDependencies"
              :key="dep.canonicalUrl"
              class="flex flex-col gap-1 rounded-lg border border-border border-l-[3px] border-l-primary bg-source-highlight px-3.5 py-3"
            >
              <div class="font-mono text-[13px] leading-relaxed text-foreground break-words">
                [{{ depIdx + 1 }}] {{ dep.attribution }}
              </div>
              <div class="font-inter text-xs font-medium text-muted-foreground break-all">
                {{ dep.license }} · {{ dep.canonicalUrl }}
              </div>
            </div>
          </div>

          <p
            v-else
            class="font-inter text-xs font-medium leading-relaxed text-muted-foreground"
          >
            {{ provenanceMeta.note }}
          </p>

          <p class="font-inter text-xs font-medium text-muted-foreground tabular-nums">
            SM-2 state · Interval {{ activeItem.card.intervalDays }}d · Ease {{ activeItem.card.easeFactor.toFixed(2) }} · Repetitions {{ activeItem.card.repetitions }}
          </p>
        </div>
      </div>

      <!-- Docked reveal or SM-2 self-rating strip -->
      <div
        aria-label="Maintenance drill controls"
        data-testid="multimodal-drill-dock"
        class="flex flex-col gap-3 border-t border-border bg-background px-3.5 py-4 sm:px-[18px]"
      >
        <template v-if="cardRevealed">
          <div
            data-tone="neutral"
            class="font-inter text-xs font-medium text-muted-foreground"
          >
            How easily did you recall this concept?
          </div>

          <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <button
              v-for="opt in sm2Options"
              :key="opt.id"
              :ref="el => { if (opt.id === 'good') sm2GoodButtonRef = el as HTMLButtonElement | null }"
              type="button"
              :data-testid="`multimodal-drill-rate-${opt.id}`"
              :disabled="controlsDisabled || submittingRating"
              :aria-disabled="controlsDisabled || submittingRating ? 'true' : undefined"
              :class="`flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl border border-input bg-background px-3 py-2 text-center transition-colors hover:border-primary hover:bg-source-highlight disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="handleRateClick(opt.id)"
            >
              <span class="text-sm font-semibold text-foreground">{{ opt.label }}</span>
              <span class="font-inter text-xs font-medium text-muted-foreground tabular-nums">{{ opt.subtitle }}</span>
            </button>
          </div>
        </template>

        <div
          v-else
          class="flex flex-wrap items-center justify-between gap-3"
        >
          <span class="font-inter text-xs font-medium text-muted-foreground">
            Ungraded spaced recall for retained Phase E concepts.
          </span>
          <button
            ref="revealButtonRef"
            type="button"
            data-testid="multimodal-drill-reveal"
            :disabled="controlsDisabled || submittingRating"
            :aria-disabled="controlsDisabled || submittingRating ? 'true' : undefined"
            :class="`inline-flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handleRevealClick"
          >
            <span>Reveal explanation &amp; source</span>
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
