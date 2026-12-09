<script setup lang="ts">
import { computed } from 'vue'
import {
  ArrowRight,
  Ban,
  CircleAlert,
  CirclePause,
  Clock,
  Flag,
} from '@lucide/vue'
import type { Id } from '~~/convex/_generated/dataModel'
import type {
  ConceptProofDetailV1,
  ProofUnavailableReasonV1,
} from '~~/shared/learn-v2-proof-of-learning'
import {
  buildUnavailableNoticeModel,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_PRIMARY,
  resolveProofOpenCheckHref,
} from '~/utils/learn-how-youre-learning'

const props = withDefaults(defineProps<{
  reason: ProofUnavailableReasonV1
  secondaryReasons?: readonly ProofUnavailableReasonV1[]
  detail: ConceptProofDetailV1
  withdrawStripOpen?: boolean
}>(), {
  withdrawStripOpen: false,
})

const emit = defineEmits<{
  'request-withdraw-dispute': [disputeEventId: Id<'learnLearnerModelEvents'>, triggerEl: HTMLElement | null]
}>()

const primaryModel = computed(() => buildUnavailableNoticeModel(props.reason, props.detail))
const secondaryModels = computed(() => {
  const seen = new Set<ProofUnavailableReasonV1>([props.reason])
  const list = []
  for (const extra of props.secondaryReasons ?? []) {
    if (seen.has(extra)) continue
    seen.add(extra)
    list.push(buildUnavailableNoticeModel(extra, props.detail))
  }
  return list
})

const openCheckHref = computed(() => resolveProofOpenCheckHref(props.detail.openCheck))
const primaryDispute = computed(() => props.detail.openDisputes[0] ?? null)

function iconFor(reason: ProofUnavailableReasonV1) {
  switch (reason) {
    case 'open_check':
    case 'model_paused':
      return CirclePause
    case 'open_dispute':
      return Flag
    case 'source_removed':
      return Ban
    case 'stale':
      return Clock
    default:
      return CircleAlert
  }
}
function onWithdrawClick(disputeEventId: Id<'learnLearnerModelEvents'>, event: Event) {
  emit(
    'request-withdraw-dispute',
    disputeEventId,
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
  )
}
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-3"
    data-testid="unavailable-evidence-notice"
    :data-unavailable-reason="reason"
  >
    <div
      role="status"
      :class="[
        'flex min-w-0 flex-col gap-2 rounded-r-lg border-l-2 bg-background px-3.5 py-3 forced-colors:border-current',
        primaryModel.tone === 'error'
          ? 'border-[var(--learn-error)]'
          : 'border-[var(--learn-attention)]',
      ]"
    >
      <div class="flex min-w-0 items-start gap-2.5">
        <component
          :is="iconFor(primaryModel.reason)"
          aria-hidden="true"
          :class="[
            'mt-0.5 size-4 shrink-0',
            primaryModel.tone === 'error'
              ? 'text-[var(--learn-error)]'
              : 'text-[var(--learn-attention)]',
          ]"
        />
        <div class="flex min-w-0 flex-col gap-1">
          <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
            {{ primaryModel.headline }}
          </p>
          <p class="text-sm leading-[1.6] text-muted-foreground break-words [overflow-wrap:anywhere]">
            {{ primaryModel.body }}
          </p>
        </div>
      </div>

      <div v-if="primaryModel.showOpenCheckLink" class="pt-1">
        <NuxtLink
          :to="openCheckHref"
          data-testid="unavailable-go-to-open-check"
          :class="HOW_YOURE_LEARNING_BUTTON_PRIMARY"
        >
          <span>Go to open check</span>
          <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
        </NuxtLink>
      </div>

      <div v-if="primaryModel.showWithdrawDisputeAction && primaryDispute" class="pt-1">
        <button
          type="button"
          data-testid="unavailable-withdraw-dispute-trigger"
          :aria-expanded="withdrawStripOpen ? 'true' : 'false'"
          :aria-controls="withdrawStripOpen ? 'consequence-withdraw-dispute' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="onWithdrawClick(primaryDispute.disputeEventId, $event)"
        >
          Withdraw dispute
        </button>
      </div>
    </div>

    <div
      v-for="extra in secondaryModels"
      :key="extra.reason"
      role="status"
      :data-testid="`unavailable-secondary-${extra.reason}`"
      :class="[
        'flex min-w-0 items-start gap-2.5 rounded-r-lg border-l-2 bg-background px-3.5 py-2.5 forced-colors:border-current',
        extra.tone === 'error'
          ? 'border-[var(--learn-error)]'
          : 'border-[var(--learn-attention)]',
      ]"
    >
      <component
        :is="iconFor(extra.reason)"
        aria-hidden="true"
        :class="[
          'mt-0.5 size-4 shrink-0',
          extra.tone === 'error'
            ? 'text-[var(--learn-error)]'
            : 'text-[var(--learn-attention)]',
        ]"
      />
      <div class="flex min-w-0 flex-col gap-0.5">
        <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
          {{ extra.headline }}
        </p>
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
          {{ extra.body }}
        </p>
      </div>
    </div>
  </div>
</template>
