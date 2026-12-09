<script setup lang="ts">
import { computed } from 'vue'
import type {
  ProofVerdictIntactSummaryV1,
  ProofWorkExcerptV1,
} from '~~/shared/learn-v2-proof-of-learning'
import {
  buildWhatChangedSummary,
  formatExcerptHeader,
  formatUtcDateLabel,
  formatVerdictLabel,
} from '~/utils/learn-how-youre-learning'

const props = defineProps<{
  coldWork: ProofWorkExcerptV1 | null
  laterWork: ProofWorkExcerptV1 | null
  verdictIntactSummary?: ProofVerdictIntactSummaryV1 | null
  showHeading?: boolean
}>()

const whatChanged = computed(() => {
  if (!props.coldWork || !props.laterWork) return null
  return buildWhatChangedSummary(props.coldWork, props.laterWork)
})

const cards = computed(() => {
  const list: Array<{
    role: 'cold' | 'later'
    work: ProofWorkExcerptV1
    header: string
    isLaterHighlight: boolean
  }> = []
  if (props.coldWork) {
    list.push({
      role: 'cold',
      work: props.coldWork,
      header: formatExcerptHeader(props.coldWork),
      isLaterHighlight: false,
    })
  }
  if (props.laterWork) {
    list.push({
      role: 'later',
      work: props.laterWork,
      header: formatExcerptHeader(props.laterWork),
      isLaterHighlight: props.laterWork.verdict === 'passed',
    })
  }
  return list
})

const coldIntactDate = computed(() => formatUtcDateLabel(props.verdictIntactSummary?.coldUtcDate))
const laterIntactDate = computed(() => formatUtcDateLabel(props.verdictIntactSummary?.laterUtcDate))
</script>

<template>
  <section
    aria-label="Proof of learning comparison"
    data-testid="proof-of-learning-comparison"
    class="flex min-w-0 flex-col gap-3"
  >
    <div v-if="showHeading !== false" class="flex flex-col gap-0.5">
      <h3 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground">
        Proof of learning
      </h3>
      <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
        Your own permitted responses after each check was sealed. No held-out keys, private rubrics, or sibling forms are ever shown.
      </p>
    </div>

    <div
      v-if="cards.length > 0"
      :class="[
        'grid min-w-0 gap-4',
        cards.length > 1 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1',
      ]"
    >
      <div
        v-for="card in cards"
        :key="card.role"
        :data-testid="`proof-work-card-${card.role}`"
        class="flex min-w-0 flex-col gap-1.5"
      >
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
          {{ card.header }}
        </p>

        <div
          :class="[
            'min-w-0 rounded-r-lg border-l-2 px-3.5 py-3',
            card.isLaterHighlight
              ? 'border-primary bg-[var(--learn-evidence)]'
              : 'border-border bg-background',
          ]"
        >
          <p
            v-if="card.work.promptSummary"
            class="mb-2 font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
          >
            {{ card.work.promptSummary }}
          </p>

          <p
            v-if="card.work.bodyStatus === 'available' && card.work.responseExcerpt"
            :data-testid="`proof-work-excerpt-${card.role}`"
            class="font-mono text-[13px] font-normal leading-[1.54] text-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          >
            {{ card.work.responseExcerpt }}
          </p>

          <div
            v-else-if="card.work.bodyStatus === 'purged'"
            :data-testid="`proof-work-purged-${card.role}`"
            class="flex flex-col gap-1"
          >
            <p class="text-sm font-medium leading-[1.6] text-foreground">
              Written response text purged under retention settings
            </p>
            <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
              Verified verdict intact: {{ formatVerdictLabel(card.work.verdict) }} on {{ formatUtcDateLabel(card.work.utcDate) ?? card.work.utcDate }} (UTC).
            </p>
          </div>

          <p
            v-else
            :data-testid="`proof-work-unavailable-${card.role}`"
            class="font-inter text-xs font-medium leading-normal text-muted-foreground"
          >
            Response text is not available for display. Verified verdict: {{ formatVerdictLabel(card.work.verdict) }} on {{ formatUtcDateLabel(card.work.utcDate) ?? card.work.utcDate }} (UTC).
          </p>
        </div>
      </div>
    </div>

    <div
      v-else-if="verdictIntactSummary && (coldIntactDate || laterIntactDate)"
      data-testid="proof-verdict-intact-summary"
      class="min-w-0 rounded-r-lg border-l-2 border-[var(--learn-attention)] bg-background px-3.5 py-3"
    >
      <p class="text-sm font-medium leading-[1.6] text-foreground">
        Verified verdicts retained without stored response text
      </p>
      <p class="mt-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
        <span v-if="coldIntactDate && verdictIntactSummary.coldVerdict">
          Cold check: {{ formatVerdictLabel(verdictIntactSummary.coldVerdict) }} ({{ coldIntactDate }} UTC).
        </span>
        <span v-if="laterIntactDate && verdictIntactSummary.laterVerdict">
          Later check: {{ formatVerdictLabel(verdictIntactSummary.laterVerdict) }} ({{ laterIntactDate }} UTC).
        </span>
      </p>
    </div>

    <p
      v-if="whatChanged"
      data-testid="proof-what-changed"
      class="text-sm leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]"
    >
      <strong class="font-medium text-foreground">What changed:</strong>
      {{ whatChanged }}
    </p>
  </section>
</template>
