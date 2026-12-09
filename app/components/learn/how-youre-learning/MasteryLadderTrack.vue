<script setup lang="ts">
import { computed } from 'vue'
import type { ConceptProofDetailV1 } from '~~/shared/learn-v2-proof-of-learning'
import {
  formatMasteryRungLabel,
  formatUtcShortDate,
} from '~/utils/learn-how-youre-learning'

type LadderProps = {
  ladder: ConceptProofDetailV1['masteryLadder']
}

const props = defineProps<LadderProps>()

type TrackStep = {
  key: 'unseen' | 'practising' | 'independent' | 'retained' | 'needs_review'
  label: string
  state: 'reached' | 'current' | 'upcoming' | 'revoked'
  dateLabel: string | null
}

const isRevoked = computed(() => props.ladder.rung === 'needs_review')

const standardOrder = ['unseen', 'practising', 'independent', 'retained'] as const

const steps = computed<TrackStep[]>(() => {
  if (isRevoked.value) {
    const practisingDate = formatUtcShortDate(props.ladder.practisingUtcDate)
    const revokedDate = formatUtcShortDate(props.ladder.revokedUtcDate)
    return [
      {
        key: 'practising',
        label: formatMasteryRungLabel('practising'),
        state: 'reached',
        dateLabel: practisingDate,
      },
      {
        key: 'needs_review',
        label: props.ladder.independentAttainedUtcDate
          ? 'Needs review (Independent revoked)'
          : 'Needs review',
        state: 'revoked',
        dateLabel: revokedDate,
      },
    ]
  }

  const activeIndex = standardOrder.indexOf(props.ladder.rung as typeof standardOrder[number])
  const dateByRung: Record<typeof standardOrder[number], string | null> = {
    unseen: null,
    practising: formatUtcShortDate(props.ladder.practisingUtcDate),
    independent: formatUtcShortDate(props.ladder.independentAttainedUtcDate),
    retained: formatUtcShortDate(props.ladder.retainedAttainedUtcDate),
  }

  return standardOrder.map((rung, idx) => ({
    key: rung,
    label: formatMasteryRungLabel(rung),
    state: idx < activeIndex ? 'reached' : idx === activeIndex ? 'current' : 'upcoming',
    dateLabel: dateByRung[rung],
  }))
})

const accessibleSummary = computed(() => {
  if (isRevoked.value) {
    const revokedDate = formatUtcShortDate(props.ladder.revokedUtcDate)
    return revokedDate
      ? `Mastery ladder: Needs review since ${revokedDate} UTC. Re-establish Independent with 3 fresh unseen passes with the 3rd after 24 hours.`
      : 'Mastery ladder: Needs review. Re-establish Independent with 3 fresh unseen passes with the 3rd after 24 hours.'
  }
  return `Mastery ladder: currently ${formatMasteryRungLabel(props.ladder.rung)}.`
})
</script>

<template>
  <div class="flex flex-col gap-1.5" data-testid="mastery-ladder-track">
    <p class="sr-only">
      {{ accessibleSummary }}
    </p>
    <ol
      role="list"
      aria-label="Mastery ladder"
      class="flex flex-wrap items-center gap-1.5"
    >
      <template v-for="(step, idx) in steps" :key="step.key">
        <li
          :data-testid="`ladder-step-${step.key}`"
          :data-ladder-state="step.state"
          :aria-current="step.state === 'current' || step.state === 'revoked' ? 'step' : undefined"
          :class="[
            'inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-inter text-xs font-medium leading-normal',
            step.state === 'current'
              ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
              : step.state === 'revoked'
                ? 'border-[var(--learn-attention)] bg-background text-foreground'
                : step.state === 'reached'
                  ? 'border-transparent text-foreground'
                  : 'border-transparent text-muted-foreground',
          ]"
        >
          <span
            aria-hidden="true"
            :class="[
              'size-[7px] shrink-0 rounded-full',
              step.state === 'current'
                ? 'bg-primary'
                : step.state === 'revoked'
                  ? 'bg-[var(--learn-attention)]'
                  : step.state === 'reached'
                    ? 'bg-[var(--learn-success)]'
                    : 'bg-border',
            ]"
          />
          <span>{{ step.label }}</span>
          <span
            v-if="step.dateLabel"
            class="text-muted-foreground"
            :data-testid="`ladder-step-date-${step.key}`"
          >
            · {{ step.dateLabel }} UTC
          </span>
        </li>
        <li
          v-if="idx < steps.length - 1"
          aria-hidden="true"
          class="font-inter text-xs font-medium text-muted-foreground select-none"
        >
          →
        </li>
      </template>
    </ol>
  </div>
</template>
