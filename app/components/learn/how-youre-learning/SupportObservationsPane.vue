<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Ban,
  CheckCircle2,
  CircleAlert,
  CircleDot,
  CirclePause,
  Clock,
  Flag,
  ShieldCheck,
} from '@lucide/vue'
import type { Id } from '~~/convex/_generated/dataModel'
import type {
  ProofOpenDisputeItemV1,
  SupportObservationsViewV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type {
  HowYoureLearningActionKind,
  HowYoureLearningActionState,
} from '~/composables/useHowYoureLearning'
import {
  buildSupportUnavailableNotice,
  formatConfidenceCalibration,
  formatDisputeReasonLabel,
  formatMisconceptionTagLabel,
  formatSupportAvailabilityBadge,
  formatSupportErrorPatternSignal,
  formatSupportHelpSignal,
  formatUtcDateLabel,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  type HowYoureLearningStatusIcon,
  type HowYoureLearningTone,
} from '~/utils/learn-how-youre-learning'
import InlineConsequenceStrip from './InlineConsequenceStrip.vue'

const props = defineProps<{
  view: SupportObservationsViewV1 | null
  loading?: boolean
  clearSupportState: HowYoureLearningActionState<{ supportResetEpoch: number }>
  withdrawDisputeState: HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>
}>()

const emit = defineEmits<{
  'clear-support': []
  'withdraw-dispute': [disputeEventId: Id<'learnLearnerModelEvents'>]
  'clear-action-state': [kind: HowYoureLearningActionKind]
}>()

type SupportStripKind = 'clear-support' | 'support-withdraw-dispute'

const activeStrip = ref<SupportStripKind | null>(null)
const pendingWithdrawDisputeId = ref<Id<'learnLearnerModelEvents'> | null>(null)
const pendingWithdrawDisputeSnapshot = ref<ProofOpenDisputeItemV1 | null>(null)
const lastStripTriggerRef = ref<HTMLElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)

const selectedDisputeForWithdraw = computed(() => {
  const id = pendingWithdrawDisputeId.value
  if (!id) return null
  return (props.view?.openDisputes ?? []).find(item => item.disputeEventId === id) ?? null
})

const isClearStripOpen = computed(() =>
  activeStrip.value === 'clear-support'
  && (props.view !== null
    || props.clearSupportState.pending
    || Boolean(props.clearSupportState.result)
    || Boolean(props.clearSupportState.error)),
)

const isWithdrawStripOpen = computed(() =>
  activeStrip.value === 'support-withdraw-dispute'
  && pendingWithdrawDisputeId.value !== null
  && (selectedDisputeForWithdraw.value !== null
    || props.withdrawDisputeState.pending
    || Boolean(props.withdrawDisputeState.result)
    || Boolean(props.withdrawDisputeState.error)),
)

const withdrawStripHeadline = computed(() => {
  const target = selectedDisputeForWithdraw.value ?? pendingWithdrawDisputeSnapshot.value
  if (target?.conceptTitle) {
    return `Withdraw open Support dispute for ${target.conceptTitle}?`
  }
  return 'Withdraw this open Support dispute?'
})

const isActiveStripPending = computed(() => {
  if (activeStrip.value === 'clear-support') return props.clearSupportState.pending
  if (activeStrip.value === 'support-withdraw-dispute') return props.withdrawDisputeState.pending
  return false
})

watch(
  isWithdrawStripOpen,
  (open) => {
    if (!open && activeStrip.value === 'support-withdraw-dispute' && !props.withdrawDisputeState.pending) {
      activeStrip.value = null
      pendingWithdrawDisputeId.value = null
      pendingWithdrawDisputeSnapshot.value = null
      lastStripTriggerRef.value = null
    }
  },
)

const globalUnavailableNotice = computed(() => {
  const view = props.view
  if (!view) return null
  if (view.availability === 'unavailable') {
    return buildSupportUnavailableNotice(view.unavailableReason, view.availability)
  }
  if (view.availability === 'unknown' && view.items.length === 0) {
    return buildSupportUnavailableNotice(null, 'unknown')
  }
  return null
})

const showConceptItems = computed(() => {
  const view = props.view
  if (!view || view.items.length === 0) return false
  if (view.unavailableReason === 'model_paused' || view.unavailableReason === 'authority_fence' || view.unavailableReason === 'feature_disabled') {
    return false
  }
  return true
})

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

function iconComponent(iconKind: HowYoureLearningStatusIcon) {
  switch (iconKind) {
    case 'check-circle':
      return CheckCircle2
    case 'shield-check':
      return ShieldCheck
    case 'circle-alert':
      return CircleAlert
    case 'circle-dot':
      return CircleDot
    case 'circle-pause':
      return CirclePause
    case 'flag':
      return Flag
    case 'ban':
      return Ban
    case 'clock':
      return Clock
  }
}

function dismissStrip(options: { restoreFocus?: boolean } = { restoreFocus: true }) {
  if (isActiveStripPending.value) return
  const current = activeStrip.value
  const triggerToRestore = lastStripTriggerRef.value
  if (current) {
    emit('clear-action-state', current)
  }
  activeStrip.value = null
  pendingWithdrawDisputeId.value = null
  pendingWithdrawDisputeSnapshot.value = null
  lastStripTriggerRef.value = null
  if (options.restoreFocus !== false) {
    void nextTick(() => {
      if (triggerToRestore?.isConnected) {
        triggerToRestore.focus()
      } else {
        headingRef.value?.focus()
      }
    })
  }
}

function toggleClearStrip(event: Event) {
  if (isActiveStripPending.value) return
  if (activeStrip.value === 'clear-support') {
    dismissStrip({ restoreFocus: false })
    return
  }
  if (activeStrip.value) {
    emit('clear-action-state', activeStrip.value)
  }
  emit('clear-action-state', 'clear-support')
  pendingWithdrawDisputeId.value = null
  pendingWithdrawDisputeSnapshot.value = null
  lastStripTriggerRef.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  activeStrip.value = 'clear-support'
}

function onWithdrawRowClick(dispute: ProofOpenDisputeItemV1, event: Event) {
  if (isActiveStripPending.value) return
  if (
    activeStrip.value === 'support-withdraw-dispute'
    && pendingWithdrawDisputeId.value === dispute.disputeEventId
  ) {
    dismissStrip({ restoreFocus: false })
    return
  }
  if (activeStrip.value && activeStrip.value !== 'support-withdraw-dispute') {
    emit('clear-action-state', activeStrip.value)
  }
  emit('clear-action-state', 'support-withdraw-dispute')
  pendingWithdrawDisputeId.value = dispute.disputeEventId
  pendingWithdrawDisputeSnapshot.value = dispute
  lastStripTriggerRef.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  activeStrip.value = 'support-withdraw-dispute'
}

function confirmWithdrawDispute() {
  const dispute = selectedDisputeForWithdraw.value
  if (!dispute || dispute.disputeEventId !== pendingWithdrawDisputeId.value) return
  emit('withdraw-dispute', dispute.disputeEventId)
}

function onPaneEscape(event: KeyboardEvent) {
  if ((isClearStripOpen.value || isWithdrawStripOpen.value) && !isActiveStripPending.value) {
    event.stopPropagation()
    dismissStrip({ restoreFocus: true })
  }
}
</script>

<template>
  <article
    data-testid="support-observations-pane"
    class="flex min-w-0 flex-col gap-5"
    @keydown.esc="onPaneEscape"
  >
    <header class="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Layer 2 · Optional scaffolding only
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="font-dm-sans text-[22px] font-bold leading-[1.33] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          What support Budds noticed
        </h2>
      </div>

      <button
        v-if="view && !loading"
        type="button"
        data-testid="action-clear-support"
        :disabled="isActiveStripPending"
        :aria-expanded="isClearStripOpen ? 'true' : 'false'"
        :aria-controls="isClearStripOpen ? 'consequence-clear-support' : undefined"
        :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
        @click="toggleClearStrip($event)"
      >
        Clear Support observations
      </button>
    </header>

    <p class="text-sm leading-[1.6] text-muted-foreground">
      Factual observations from your recent instructional steps (up to {{ view?.maxObservationsPerConcept ?? 8 }} per concept in {{ view?.observationWindowDays ?? 30 }} days). Budds never infers a learning style and never uses Support observations to alter mastery.
    </p>

    <InlineConsequenceStrip
      :open="isClearStripOpen"
      strip-id="consequence-clear-support"
      tone="attention"
      headline="Clear inferred Support observations?"
      consequence="Advances the Support reset epoch and clears Layer 2 teaching support signals for future scaffolding. Your Layer 1 Knowledge estimates, sealed responses, Proof of learning, and Mastery Ladder stay intact."
      confirm-label="Confirm clear"
      confirm-variant="danger"
      pending-label="Clearing Support observations…"
      :pending="clearSupportState.pending"
      :error="clearSupportState.error"
      :success-headline="clearSupportState.result ? 'Inferred Support observations cleared (new reset epoch started)' : null"
      :success-body="clearSupportState.result ? 'Only newly accepted practice after this reset will inform future scaffolding. Your Layer 1 Knowledge estimates, sealed responses, Proof of learning, and Mastery Ladder are untouched.' : null"
      @confirm="emit('clear-support')"
      @dismiss="dismissStrip({ restoreFocus: true })"
    />

    <div
      v-if="loading"
      data-testid="support-observations-loading"
      aria-live="polite"
      class="rounded-xl border border-border bg-card p-5"
    >
      <p class="text-sm font-medium text-foreground">
        Loading Support observations…
      </p>
    </div>

    <template v-else-if="view">
      <div
        v-if="globalUnavailableNotice"
        role="status"
        data-testid="support-unavailable-notice"
        :data-unavailable-reason="view.unavailableReason ?? view.availability"
        :class="[
          'flex min-w-0 items-start gap-2.5 rounded-r-lg border-l-2 bg-background px-3.5 py-3 forced-colors:border-current',
          globalUnavailableNotice.tone === 'error'
            ? 'border-[var(--learn-error)]'
            : 'border-[var(--learn-attention)]',
        ]"
      >
        <component
          :is="iconComponent(globalUnavailableNotice.iconKind)"
          aria-hidden="true"
          :class="[
            'mt-0.5 size-4 shrink-0',
            globalUnavailableNotice.tone === 'error'
              ? 'text-[var(--learn-error)]'
              : 'text-[var(--learn-attention)]',
          ]"
        />
        <div class="flex min-w-0 flex-col gap-1">
          <p class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]">
            {{ globalUnavailableNotice.headline }}
          </p>
          <p class="text-sm leading-[1.6] text-muted-foreground break-words [overflow-wrap:anywhere]">
            {{ globalUnavailableNotice.body }}
          </p>
        </div>
      </div>

      <div
        v-if="showConceptItems"
        data-testid="support-observations-list"
        class="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border bg-card px-4 py-2 sm:px-5"
      >
        <section
          v-for="item in view.items"
          :key="item.targetKey"
          :data-testid="`support-item-${item.targetKey}`"
          class="flex min-w-0 flex-col gap-3 py-4"
        >
          <div class="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <p
                v-if="item.voidTitle"
                class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
              >
                {{ item.voidTitle }}
              </p>
              <h3 class="text-sm font-semibold leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
                {{ item.conceptTitle }}
              </h3>
              <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ item.capabilityTitle }}
              </p>
            </div>

            <span
              :data-testid="`support-item-status-${item.targetKey}`"
              class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground whitespace-nowrap"
            >
              <component
                :is="iconComponent(formatSupportAvailabilityBadge(item.availability, item.unavailableReason).iconKind)"
                :class="['size-4 shrink-0', toneClass(formatSupportAvailabilityBadge(item.availability, item.unavailableReason).tone)]"
                aria-hidden="true"
              />
              <span>{{ formatSupportAvailabilityBadge(item.availability, item.unavailableReason).label }}</span>
            </span>
          </div>

          <div
            v-if="item.availability === 'unavailable'"
            role="status"
            :data-testid="`support-item-unavailable-${item.targetKey}`"
            :data-unavailable-reason="item.unavailableReason ?? 'unavailable'"
            :class="[
              'flex min-w-0 items-start gap-2 rounded-r-lg border-l-2 bg-background px-3 py-2.5 forced-colors:border-current',
              item.unavailableReason === 'open_dispute'
                ? 'border-[var(--learn-error)]'
                : 'border-[var(--learn-attention)]',
            ]"
          >
            <component
              :is="iconComponent(buildSupportUnavailableNotice(item.unavailableReason, item.availability)?.iconKind ?? 'circle-alert')"
              aria-hidden="true"
              :class="[
                'mt-0.5 size-4 shrink-0',
                item.unavailableReason === 'open_dispute'
                  ? 'text-[var(--learn-error)]'
                  : 'text-[var(--learn-attention)]',
              ]"
            />
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
                {{ buildSupportUnavailableNotice(item.unavailableReason, item.availability)?.headline }}
              </p>
              <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ buildSupportUnavailableNotice(item.unavailableReason, item.availability)?.body }}
              </p>
            </div>
          </div>

          <div v-else class="flex min-w-0 flex-col gap-3">
            <div :data-testid="`support-help-${item.targetKey}`" class="flex min-w-0 flex-col gap-0.5">
              <p class="text-sm font-medium leading-[1.5] text-foreground">
                Pre-seal help used · {{ formatSupportHelpSignal(item.helpDependence, item.observationCount).label }}
              </p>
              <p class="text-sm leading-[1.6] text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ formatSupportHelpSignal(item.helpDependence, item.observationCount).description }}
              </p>
            </div>

            <div
              :data-testid="`support-errors-${item.targetKey}`"
              class="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2.5"
            >
              <p class="text-sm font-medium leading-[1.5] text-foreground">
                Recurring error patterns · {{ formatSupportErrorPatternSignal(item.errorPatternSignal, item.recurringMisconceptionTags).label }}
              </p>
              <p class="text-sm leading-[1.6] text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ formatSupportErrorPatternSignal(item.errorPatternSignal, item.recurringMisconceptionTags).description }}
              </p>
              <ul
                v-if="item.recurringMisconceptionTags.length > 0"
                role="list"
                :aria-label="`Recurring error patterns for ${item.conceptTitle}`"
                class="flex flex-wrap gap-1.5 pt-0.5"
              >
                <li
                  v-for="tag in item.recurringMisconceptionTags"
                  :key="tag"
                  :data-testid="`misconception-tag-${tag}`"
                  class="inline-flex items-center rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"
                >
                  {{ formatMisconceptionTagLabel(tag) }}
                </li>
              </ul>
            </div>

            <div
              :data-testid="`support-calibration-${item.targetKey}`"
              class="flex min-w-0 flex-col gap-0.5 border-t border-border pt-2.5"
            >
              <p class="text-sm font-medium leading-[1.5] text-foreground">
                Confidence calibration (diagnostic only) · {{ formatConfidenceCalibration(item.confidenceCalibration, item.confidenceCheckCount).label }}
              </p>
              <p class="text-sm leading-[1.6] text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ formatConfidenceCalibration(item.confidenceCalibration, item.confidenceCheckCount).description }}
              </p>
            </div>
          </div>
        </section>
      </div>

      <p
        v-if="view.hasMoreItems"
        class="font-inter text-xs font-medium text-muted-foreground"
      >
        Showing the most recent concept Support observations.
      </p>

      <section
        v-if="view.openDisputes.length > 0 || isWithdrawStripOpen"
        aria-label="Open Support disputes"
        data-testid="support-open-disputes"
        class="flex min-w-0 flex-col gap-2 border-t border-border pt-4"
      >
        <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
          Open Support disputes
        </h3>

        <div
          v-for="dispute in view.openDisputes"
          :key="dispute.disputeEventId"
          :data-testid="`support-dispute-row-${dispute.disputeEventId}`"
          class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">
              {{ dispute.conceptTitle ? `${dispute.conceptTitle} · ` : '' }}Opened {{ formatUtcDateLabel(dispute.utcDate) ?? dispute.utcDate }} (UTC)
            </p>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">
              Layer withheld: {{ dispute.disputeLayer }} · {{ formatDisputeReasonLabel(dispute.reasonCode) }}
            </p>
          </div>

          <button
            type="button"
            :data-testid="`support-withdraw-dispute-btn-${dispute.disputeEventId}`"
            :disabled="isActiveStripPending"
            :aria-expanded="isWithdrawStripOpen && pendingWithdrawDisputeId === dispute.disputeEventId ? 'true' : 'false'"
            :aria-controls="isWithdrawStripOpen && pendingWithdrawDisputeId === dispute.disputeEventId ? 'consequence-support-withdraw-dispute' : undefined"
            :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
            @click="onWithdrawRowClick(dispute, $event)"
          >
            Withdraw dispute
          </button>
        </div>

        <InlineConsequenceStrip
          :open="isWithdrawStripOpen"
          strip-id="consequence-support-withdraw-dispute"
          tone="attention"
          :headline="withdrawStripHeadline"
          consequence="Withdrawing returns this record to normal Support replay on the next projection. Authoritative mastery remains governed by unassisted checks."
          confirm-label="Withdraw dispute"
          pending-label="Withdrawing dispute…"
          :pending="withdrawDisputeState.pending"
          :error="withdrawDisputeState.error"
          :success-headline="withdrawDisputeState.result ? 'Dispute withdrawn' : null"
          :success-body="withdrawDisputeState.result ? 'This record returns to normal replay on the next projection. Authoritative mastery remains governed by unassisted checks.' : null"
          @confirm="confirmWithdrawDispute"
          @dismiss="dismissStrip({ restoreFocus: true })"
        />
      </section>
    </template>
  </article>
</template>
