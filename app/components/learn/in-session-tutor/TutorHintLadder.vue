<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { Pencil, RotateCw } from '@lucide/vue'
import type {
  M2CurrentHintTier,
  M2DisclosedHintTier,
  M2TutorTurnAllowlistDto,
} from '#shared/learn-m2-tutor'
import {
  MC_BTN_GHOST_SM,
  MC_BTN_OUTLINE,
  MC_BTN_OUTLINE_SM,
  MC_FOCUS_RING,
  formatTutorProvenanceBanner,
  getHintTierUi,
  type M2TutorPinnedSourceDto,
} from '~/utils/learn-in-session-tutor'
import TutorCitationText from './TutorCitationText.vue'

export interface RevealedHintEntry {
  tier: M2DisclosedHintTier
  turn: M2TutorTurnAllowlistDto | null
}

withDefaults(defineProps<{
  currentHintTier: M2CurrentHintTier
  nextHintTier: M2DisclosedHintTier | null
  revealedHints: readonly RevealedHintEntry[]
  pinnedSources: readonly M2TutorPinnedSourceDto[]
  sourcesOpen?: boolean
  controlsDisabled?: boolean
  hintPending?: boolean
  revisePending?: boolean
  freshProblemEligible?: boolean
  freshProblemDisabled?: boolean
  freshProblemPending?: boolean
}>(), {
  sourcesOpen: false,
  controlsDisabled: false,
  hintPending: false,
  revisePending: false,
  freshProblemEligible: false,
  freshProblemDisabled: true,
  freshProblemPending: false,
})

const emit = defineEmits<{
  'reveal-next-hint': []
  'revise-before-answer': []
  'request-fresh-problem': []
  'select-source': [payload: { sourceSnapshotId: string, displayNumber: number }]
}>()

const rungHeadingRefs = ref<Record<number, HTMLElement | null>>({})

function setRungHeadingRef(tier: number, el: unknown) {
  rungHeadingRefs.value[tier] = el instanceof HTMLElement ? el : null
}

async function focusTierHeading(tier: M2DisclosedHintTier) {
  await nextTick()
  rungHeadingRefs.value[tier]?.focus()
}

defineExpose({
  focusTierHeading,
})
</script>

<template>
  <section
    aria-labelledby="tutor-ladder-heading"
    data-testid="tutor-hint-ladder"
    class="flex min-w-0 flex-col gap-2.5"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
      <h3
        id="tutor-ladder-heading"
        class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground [overflow-wrap:anywhere]"
      >
        Progressive hint ladder
      </h3>
      <span
        data-testid="tutor-hint-tier-count"
        class="font-inter text-xs font-medium tabular-nums text-muted-foreground"
      >
        {{ currentHintTier }} of 4 revealed
      </span>
    </div>

    <ol
      v-if="revealedHints.length > 0"
      data-testid="tutor-hint-rung-list"
      class="flex list-none flex-col gap-2"
    >
      <li
        v-for="entry in revealedHints"
        :key="entry.tier"
        :data-tier="entry.tier"
        :data-testid="`tutor-hint-rung-${entry.tier}`"
        class="flex flex-col gap-1.5 border-l-2 border-l-primary py-2 pl-3"
      >
        <div class="flex items-center justify-between gap-2">
          <span
            :ref="el => setRungHeadingRef(entry.tier, el)"
            tabindex="-1"
            :data-testid="`tutor-hint-heading-${entry.tier}`"
            :class="`rounded font-inter text-xs font-medium text-foreground ${MC_FOCUS_RING}`"
          >
            {{ getHintTierUi(entry.tier).heading }}
          </span>
          <span class="font-inter text-xs font-medium text-muted-foreground">
            {{ entry.tier === 4 ? 'Revealed · Assisted' : 'Revealed' }}
          </span>
        </div>

        <p
          v-if="entry.turn && formatTutorProvenanceBanner(entry.turn)"
          :data-testid="`tutor-hint-provenance-${entry.tier}`"
          class="font-inter text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]"
        >
          {{ formatTutorProvenanceBanner(entry.turn) }}
        </p>

        <p
          v-if="entry.turn?.sourceWithdrawnRedacted"
          class="font-inter text-xs font-medium text-muted-foreground"
        >
          This hint was redacted because a linked source was withdrawn.
        </p>
        <TutorCitationText
          v-else-if="entry.turn?.tutorResponse"
          :text="entry.turn.tutorResponse"
          :pinned-sources="pinnedSources"
          :cited-source-snapshot-ids="entry.turn.citedSourceSnapshotIds"
          :sources-open="sourcesOpen"
          :test-id-prefix="`tutor-hint-${entry.tier}-cite`"
          @select-source="emit('select-source', $event)"
        />
        <p v-else class="text-sm leading-[1.6] text-muted-foreground">
          Hint {{ entry.tier }} unlocked for this guided attempt.
        </p>
      </li>
    </ol>

    <p
      v-else
      data-testid="tutor-hint-empty"
      class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground"
    >
      No hints revealed yet. Unlock one tier at a time if you get stuck — hints mark this attempt as assisted.
    </p>

    <div class="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-background px-3 py-2.5">
      <button
        type="button"
        data-testid="tutor-revise-draft-btn"
        :disabled="controlsDisabled"
        :class="MC_BTN_GHOST_SM"
        @click="emit('revise-before-answer')"
      >
        <Pencil class="size-3.5 shrink-0" aria-hidden="true" />
        <span>{{ revisePending ? 'Checking draft…' : 'Revise before answer' }}</span>
      </button>

      <button
        v-if="nextHintTier !== null"
        type="button"
        data-testid="tutor-next-hint-btn"
        :disabled="controlsDisabled"
        :class="MC_BTN_OUTLINE_SM"
        @click="emit('reveal-next-hint')"
      >
        {{ hintPending ? 'Unlocking hint…' : `Reveal ${getHintTierUi(nextHintTier).heading}` }}
      </button>
    </div>

    <div
      data-testid="tutor-fresh-ramp"
      class="flex flex-col gap-2.5 border-t border-border pt-3.5"
    >
      <div class="flex flex-col gap-1">
        <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
          Ready for independent proof?
        </h3>
        <p class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground [overflow-wrap:anywhere]">
          Assisted hints build understanding; independent mastery requires a fresh unseen problem without help.
        </p>
      </div>
      <button
        type="button"
        data-testid="tutor-try-fresh-btn"
        :disabled="freshProblemDisabled"
        :class="MC_BTN_OUTLINE"
        @click="emit('request-fresh-problem')"
      >
        <RotateCw class="size-3.5 shrink-0" aria-hidden="true" />
        <span>{{ freshProblemPending ? 'Preparing fresh problem…' : 'Try a fresh independent problem' }}</span>
      </button>
      <p
        v-if="!freshProblemEligible"
        data-testid="tutor-fresh-ineligible-note"
        class="font-inter text-xs font-medium leading-[1.45] text-muted-foreground"
      >
        Available after using guided hints on this step.
      </p>
    </div>
  </section>
</template>
