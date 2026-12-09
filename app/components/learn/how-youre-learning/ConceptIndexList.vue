<script setup lang="ts">
import { computed } from 'vue'
import {
  Ban,
  CheckCircle2,
  CircleAlert,
  CircleDot,
  CirclePause,
  Clock,
  FileText,
  Flag,
  ShieldCheck,
  SlidersHorizontal,
} from '@lucide/vue'
import type { HowYoureLearningIndexItemV1 } from '~~/shared/learn-v2-proof-of-learning'
import type { HowYoureLearningSelectedTarget } from '~/composables/useHowYoureLearning'
import {
  formatIndexItemSubtitle,
  formatKnowledgeUncertaintyLabel,
  formatMasteryRungLabel,
  HOW_YOURE_LEARNING_FOCUS_RING,
  indexItemTone,
  partitionConceptIndexItems,
  type HowYoureLearningSection,
  type HowYoureLearningTone,
} from '~/utils/learn-how-youre-learning'

const props = defineProps<{
  items: readonly HowYoureLearningIndexItemV1[]
  selectedTargetKey: string | null
  activeSection: HowYoureLearningSection
  loading?: boolean
  modelEnabled?: boolean
  hasMore?: boolean
}>()

const emit = defineEmits<{
  'select-concept': [target: HowYoureLearningSelectedTarget]
  'select-section': [section: HowYoureLearningSection]
}>()

const partitioned = computed(() => partitionConceptIndexItems(props.items))

function toneClass(tone: HowYoureLearningTone): string {
  switch (tone) {
    case 'success':
      return 'text-[var(--learn-success)]'
    case 'primary':
      return 'text-primary'
    case 'attention':
      return 'text-[var(--learn-attention)]'
    case 'error':
      return 'text-[var(--learn-error)]'
    case 'muted':
      return 'text-muted-foreground'
  }
}

function itemIcon(item: HowYoureLearningIndexItemV1) {
  if (item.badges.hasOpenCheck || item.badges.proofUnavailableReason === 'open_check' || item.badges.proofUnavailableReason === 'model_paused') {
    return CirclePause
  }
  if (item.badges.hasOpenDispute || item.badges.proofUnavailableReason === 'open_dispute') {
    return Flag
  }
  if (item.badges.sourceRemoved || item.badges.proofUnavailableReason === 'source_removed') {
    return Ban
  }
  if (item.badges.isStale || item.badges.proofUnavailableReason === 'stale') {
    return Clock
  }
  switch (item.ladderRung) {
    case 'retained':
      return CheckCircle2
    case 'independent':
      return ShieldCheck
    case 'needs_review':
      return CircleAlert
    default:
      return CircleDot
  }
}

function isConceptActive(item: HowYoureLearningIndexItemV1): boolean {
  return props.activeSection === 'knowledge' && props.selectedTargetKey === item.targetKey
}

function onSelectItem(item: HowYoureLearningIndexItemV1) {
  emit('select-concept', {
    targetKey: item.targetKey,
    conceptId: item.conceptId,
    capabilityId: item.capabilityId,
  })
}
</script>

<template>
  <nav
    aria-label="Concepts and learner layers"
    data-testid="concept-index-list"
    class="flex min-w-0 flex-col gap-4 bg-background p-4 min-[860px]:px-3.5 min-[860px]:pt-5 min-[860px]:pb-8"
  >
    <div class="flex min-w-0 flex-col gap-1 px-1.5">
      <h1 class="font-dm-sans text-xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground">
        How you're learning
      </h1>
      <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
        Select a concept to inspect proof, or open Support &amp; Preferences.
      </p>
    </div>

    <div
      v-if="loading"
      data-testid="concept-index-loading"
      aria-live="polite"
      class="flex flex-col gap-2 px-1.5 py-2"
    >
      <p class="font-inter text-xs font-medium text-muted-foreground">
        Loading concepts…
      </p>
    </div>

    <template v-else-if="items.length === 0">
      <div
        data-testid="concept-index-empty"
        class="rounded-xl border border-border bg-card p-3.5"
      >
        <p class="text-sm font-medium leading-[1.5] text-foreground">
          No concept evidence yet
        </p>
        <p class="mt-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
          Concepts appear here once you practise and complete verified checks backed by accepted sources in your Voids.
        </p>
      </div>
    </template>

    <template v-else>
      <div
        v-if="partitioned.demonstrated.length > 0"
        data-testid="concept-index-group-demonstrated"
        class="flex min-w-0 flex-col gap-1"
      >
        <p class="px-2.5 py-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
          Demonstrated knowledge
        </p>
        <button
          v-for="item in partitioned.demonstrated"
          :key="item.targetKey"
          type="button"
          :data-testid="`concept-index-item-${item.targetKey}`"
          :aria-current="isConceptActive(item) ? 'true' : undefined"
          :class="[
            'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
            HOW_YOURE_LEARNING_FOCUS_RING,
            isConceptActive(item)
              ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
              : 'border-transparent text-foreground hover:bg-secondary',
          ]"
          @click="onSelectItem(item)"
        >
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="line-clamp-2 text-[13px] font-medium leading-[1.4] text-foreground break-words [overflow-wrap:anywhere]">
              {{ item.title }}
            </span>
            <span class="line-clamp-2 font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
              {{ formatIndexItemSubtitle(item) }}
            </span>
            <span class="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-foreground">
                {{ formatMasteryRungLabel(item.ladderRung) }}
              </span>
              <span class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-muted-foreground">
                {{ formatKnowledgeUncertaintyLabel(item.knowledgeUncertainty) }}
              </span>
            </span>
          </span>
          <span
            :class="['mt-0.5 shrink-0', toneClass(indexItemTone(item))]"
            :title="formatMasteryRungLabel(item.ladderRung)"
          >
            <component :is="itemIcon(item)" class="size-4" aria-hidden="true" />
          </span>
        </button>
      </div>

      <div
        v-if="partitioned.unavailableAndSparse.length > 0"
        data-testid="concept-index-group-unavailable"
        class="flex min-w-0 flex-col gap-1"
      >
        <p class="px-2.5 py-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
          Unavailable &amp; sparse concepts
        </p>
        <button
          v-for="item in partitioned.unavailableAndSparse"
          :key="item.targetKey"
          type="button"
          :data-testid="`concept-index-item-${item.targetKey}`"
          :aria-current="isConceptActive(item) ? 'true' : undefined"
          :class="[
            'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
            HOW_YOURE_LEARNING_FOCUS_RING,
            isConceptActive(item)
              ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
              : 'border-transparent text-foreground hover:bg-secondary',
          ]"
          @click="onSelectItem(item)"
        >
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="line-clamp-2 text-[13px] font-medium leading-[1.4] text-foreground break-words [overflow-wrap:anywhere]">
              {{ item.title }}
            </span>
            <span class="line-clamp-2 font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
              {{ formatIndexItemSubtitle(item) }}
            </span>
            <span class="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-foreground">
                {{ formatMasteryRungLabel(item.ladderRung) }}
              </span>
              <span class="inline-flex items-center rounded-md border border-border bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-muted-foreground">
                {{ formatKnowledgeUncertaintyLabel(item.knowledgeUncertainty) }}
              </span>
              <span
                v-if="item.badges.hasOpenCheck"
                data-testid="index-badge-open-check"
                class="inline-flex items-center rounded-md border border-[var(--learn-attention)] bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-foreground"
              >
                Check open
              </span>
              <span
                v-if="item.badges.hasOpenDispute"
                data-testid="index-badge-open-dispute"
                class="inline-flex items-center rounded-md border border-[var(--learn-error)] bg-background px-1.5 py-0.5 font-inter text-[11px] font-medium text-foreground"
              >
                Disputed
              </span>
            </span>
          </span>
          <span
            :class="['mt-0.5 shrink-0', toneClass(indexItemTone(item))]"
            :title="formatMasteryRungLabel(item.ladderRung)"
          >
            <component :is="itemIcon(item)" class="size-4" aria-hidden="true" />
          </span>
        </button>
      </div>

      <p
        v-if="hasMore"
        class="px-2.5 font-inter text-xs font-medium text-muted-foreground"
      >
        Showing the most recently updated concepts.
      </p>
    </template>

    <div
      data-testid="concept-index-group-adaptation"
      class="flex min-w-0 flex-col gap-1 border-t border-border pt-2.5"
    >
      <p class="px-2.5 py-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
        Adaptation &amp; controls
      </p>
      <button
        type="button"
        data-testid="index-section-support"
        :aria-current="activeSection === 'support' ? 'true' : undefined"
        :class="[
          'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
          HOW_YOURE_LEARNING_FOCUS_RING,
          activeSection === 'support'
            ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
            : 'border-transparent text-foreground hover:bg-secondary',
        ]"
        @click="emit('select-section', 'support')"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[13px] font-medium leading-[1.4] text-foreground">
            Support Budds noticed
          </span>
          <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
            Help use, error patterns, calibration
          </span>
        </span>
        <FileText class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      <button
        type="button"
        data-testid="index-section-preferences"
        :aria-current="activeSection === 'preferences' ? 'true' : undefined"
        :class="[
          'flex min-h-11 w-full min-w-0 items-start justify-between gap-2 rounded-lg border px-2.5 py-2.5 text-left transition-colors motion-reduce:transition-none',
          HOW_YOURE_LEARNING_FOCUS_RING,
          activeSection === 'preferences'
            ? 'border-primary bg-[var(--learn-evidence)] text-foreground'
            : 'border-transparent text-foreground hover:bg-secondary',
        ]"
        @click="emit('select-section', 'preferences')"
      >
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-[13px] font-medium leading-[1.4] text-foreground">
            Preferences &amp; Model controls
          </span>
          <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
            {{ modelEnabled === false ? 'Personalization paused' : 'Edit, disable, clear, pause' }}
          </span>
        </span>
        <SlidersHorizontal class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </div>
  </nav>
</template>
