<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowRight,
  Ban,
  CheckCircle2,
  CircleAlert,
  CircleDot,
  CirclePause,
  Clock,
  Flag,
  RotateCcw,
  ShieldCheck,
} from '@lucide/vue'
import type { Id } from '~~/convex/_generated/dataModel'
import type {
  ConceptProofDetailV1,
  FreshConceptCheckResultV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type {
  HowYoureLearningActionKind,
  HowYoureLearningActionState,
  OpenConceptDisputeInput,
} from '~/composables/useHowYoureLearning'
import {
  formatDetailStatusPill,
  formatDisputeReasonLabel,
  formatEvidenceBasisHeading,
  formatEvidenceBasisSummary,
  formatFreshCheckUnavailableMessage,
  formatKnowledgeEstimateSummary,
  formatUtcDateLabel,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_PRIMARY,
  resolveProofOpenCheckHref,
  type HowYoureLearningStatusIcon,
  type HowYoureLearningTone,
} from '~/utils/learn-how-youre-learning'
import { safeOpenCheckHref } from '#shared/learn-open-check-destination'
import InlineConsequenceStrip from './InlineConsequenceStrip.vue'
import MasteryLadderTrack from './MasteryLadderTrack.vue'
import ProofOfLearningComparison from './ProofOfLearningComparison.vue'
import UnavailableEvidenceNotice from './UnavailableEvidenceNotice.vue'

const props = defineProps<{
  detail: ConceptProofDetailV1
  freshCheckState: HowYoureLearningActionState<FreshConceptCheckResultV1>
  disputeState: HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>
  withdrawDisputeState: HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>
  flagMappingState: HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>
}>()

const emit = defineEmits<{
  'request-fresh-check': []
  'open-dispute': [input: OpenConceptDisputeInput]
  'withdraw-dispute': [disputeEventId: Id<'learnLearnerModelEvents'>]
  'flag-mapping': []
  'clear-action-state': [kind: HowYoureLearningActionKind]
}>()

const activeStrip = ref<HowYoureLearningActionKind | null>(null)
const pendingWithdrawDisputeId = ref<Id<'learnLearnerModelEvents'> | null>(null)
const lastStripTriggerRef = ref<HTMLElement | null>(null)

watch(
  () => props.detail.targetKey,
  () => {
    activeStrip.value = null
    pendingWithdrawDisputeId.value = null
    lastStripTriggerRef.value = null
  },
)

const statusPill = computed(() => formatDetailStatusPill(props.detail))

const provenanceLine = computed(() => {
  const parts: string[] = []
  if (props.detail.mapping.voidTitle) parts.push(props.detail.mapping.voidTitle)
  if (props.detail.mapping.objectiveTitle) parts.push(props.detail.mapping.objectiveTitle)
  return parts.length > 0 ? parts.join(' · ') : props.detail.capability.title
})

const lastVerifiedLabel = computed(() => {
  const formatted = formatUtcDateLabel(props.detail.masteryLadder.lastVerifiedResultUtcDate)
  if (!formatted) return 'Not yet checked'
  if (props.detail.masteryLadder.rung === 'needs_review') {
    return `${formatted} UTC (did not pass)`
  }
  return `${formatted} UTC`
})

const evidenceBasisHeading = computed(() => formatEvidenceBasisHeading(props.detail))
const evidenceBasisValue = computed(() => formatEvidenceBasisSummary(props.detail))
const knowledgeEstimateValue = computed(() => formatKnowledgeEstimateSummary(props.detail.knowledgeEstimate))

const isOpenCheckShieldActive = computed(() =>
  props.detail.openCheck.isOpen || props.detail.proofComparison.unavailableReason === 'open_check',
)

const showProofComparison = computed(() => {
  if (isOpenCheckShieldActive.value) return false
  if (props.detail.proofComparison.availability === 'available') return true
  const reason = props.detail.proofComparison.unavailableReason
  if (reason === 'open_dispute' || reason === 'source_removed' || reason === 'no_t0_source') {
    return false
  }
  return Boolean(props.detail.proofComparison.coldWork || props.detail.proofComparison.laterWork)
})

const canFlagMapping = computed(() =>
  props.detail.mapping.primaryMappingId !== null
  && props.detail.mapping.primaryMappingRevision !== null
  && (props.detail.mapping.approvedMappingCount > 0 || props.detail.mapping.status === 'suggested'),
)

const selectedDisputeForWithdraw = computed(() => {
  if (!pendingWithdrawDisputeId.value) return props.detail.openDisputes[0] ?? null
  return props.detail.openDisputes.find(d => d.disputeEventId === pendingWithdrawDisputeId.value)
    ?? props.detail.openDisputes[0]
    ?? null
})

const isFreshCheckStripOpen = computed(() =>
  activeStrip.value === 'fresh-check'
  && (!isOpenCheckShieldActive.value
    || props.freshCheckState.pending
    || Boolean(props.freshCheckState.result)
    || Boolean(props.freshCheckState.error)),
)

const isDisputeStripOpen = computed(() => activeStrip.value === 'dispute')

const isWithdrawStripOpen = computed(() =>
  activeStrip.value === 'withdraw-dispute'
  && (selectedDisputeForWithdraw.value !== null
    || props.withdrawDisputeState.pending
    || Boolean(props.withdrawDisputeState.result)
    || Boolean(props.withdrawDisputeState.error)),
)

const isFlagMappingStripOpen = computed(() =>
  activeStrip.value === 'flag-mapping'
  && (canFlagMapping.value
    || props.flagMappingState.pending
    || Boolean(props.flagMappingState.result)
    || Boolean(props.flagMappingState.error)),
)

const isActiveStripPending = computed(() => {
  switch (activeStrip.value) {
    case 'fresh-check':
      return props.freshCheckState.pending
    case 'dispute':
      return props.disputeState.pending
    case 'withdraw-dispute':
      return props.withdrawDisputeState.pending
    case 'flag-mapping':
      return props.flagMappingState.pending
    default:
      return false
  }
})

const freshCheckButtonLabel = computed(() =>
  props.detail.masteryLadder.rung === 'needs_review'
    ? 'Request unassisted re-check'
    : 'Request fresh check',
)

const disputeButtonLabel = computed(() => {
  const latestDate = formatUtcDateLabel(
    props.detail.proofComparison.laterWork?.utcDate
    ?? props.detail.masteryLadder.lastVerifiedResultUtcDate,
  )
  return latestDate ? `Dispute ${latestDate} record` : 'Dispute record'
})

const freshCheckConsequence = computed(() => {
  if (props.detail.masteryLadder.rung === 'needs_review') {
    return 'Opens after the 24-hour gap from prior teaching or practice on this concept. Requesting a check never changes your ladder rung until passed unassisted.'
  }
  return 'A valid failure on an unassisted check moves this concept to Needs review until re-established. Requesting a check never changes your ladder rung until passed unassisted.'
})

const freshCheckOutcome = computed(() => {
  const res = props.freshCheckState.result
  if (!res) return null
  if (res.status === 'eligible') {
    const checkKindLabel = res.handoff.nextCheckKind === 'retained_transfer'
      ? 'spaced retention check'
      : 'unassisted application check'
    const href = safeOpenCheckHref(`/app/learn/${encodeURIComponent(res.handoff.learningVoidId)}`) ?? '/app/learn'
    return {
      headline: 'Eligible for a fresh unseen check',
      body: `A fresh ${checkKindLabel} is eligible in your Learning Void. Requesting a check never changes your ladder rung until you pass unassisted.`,
      href,
      linkLabel: 'Open Learning Void',
    }
  }
  const msg = formatFreshCheckUnavailableMessage(res)
  const href = res.reasonCode === 'open_check_exists' && res.openCheck
    ? resolveProofOpenCheckHref(res.openCheck)
    : null
  return {
    headline: msg.headline,
    body: msg.body,
    href,
    linkLabel: href ? 'Go to open check' : null,
  }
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

function pillIconComponent(iconKind: HowYoureLearningStatusIcon) {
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
  lastStripTriggerRef.value = null
  if (options.restoreFocus !== false && triggerToRestore) {
    void nextTick(() => {
      if (triggerToRestore.isConnected) {
        triggerToRestore.focus()
      }
    })
  }
}

function toggleStrip(strip: HowYoureLearningActionKind, event?: Event) {
  const previous = activeStrip.value
  if (previous === strip) {
    dismissStrip({ restoreFocus: false })
    return
  }
  if (previous) {
    emit('clear-action-state', previous)
  }
  emit('clear-action-state', strip)
  lastStripTriggerRef.value = event?.currentTarget instanceof HTMLElement
    ? event.currentTarget
    : null
  activeStrip.value = strip
}

function openWithdrawStrip(
  disputeEventId: Id<'learnLearnerModelEvents'>,
  options: { toggle?: boolean, triggerEl?: HTMLElement | null } = {},
) {
  const toggle = options.toggle ?? true
  if (
    toggle
    && activeStrip.value === 'withdraw-dispute'
    && pendingWithdrawDisputeId.value === disputeEventId
  ) {
    dismissStrip({ restoreFocus: false })
    return
  }
  const previous = activeStrip.value
  if (previous && previous !== 'withdraw-dispute') {
    emit('clear-action-state', previous)
  }
  emit('clear-action-state', 'withdraw-dispute')
  lastStripTriggerRef.value = options.triggerEl ?? null
  pendingWithdrawDisputeId.value = disputeEventId
  activeStrip.value = 'withdraw-dispute'
}

function onWithdrawRowClick(disputeEventId: Id<'learnLearnerModelEvents'>, event: Event) {
  openWithdrawStrip(disputeEventId, {
    toggle: true,
    triggerEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
  })
}

function onPaneEscape(event: KeyboardEvent) {
  if (activeStrip.value !== null && !isActiveStripPending.value) {
    event.stopPropagation()
    dismissStrip({ restoreFocus: true })
  }
}

function confirmDispute() {
  const submissionId = props.detail.proofComparison.laterWork?.submissionId
    ?? props.detail.proofComparison.coldWork?.submissionId
  emit('open-dispute', {
    disputeKind: submissionId ? 'result' : 'concept_target',
    disputeLayer: 'both',
    ...(submissionId ? { disputedSubmissionId: submissionId } : {}),
  })
}

function confirmWithdrawDispute() {
  const dispute = selectedDisputeForWithdraw.value
  if (!dispute) return
  emit('withdraw-dispute', dispute.disputeEventId)
}
</script>

<template>
  <article
    data-testid="concept-detail-pane"
    :data-concept-target-key="detail.targetKey"
    class="flex min-w-0 flex-col gap-5"
    @keydown.esc="onPaneEscape"
  >
    <header class="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <p
          data-testid="concept-provenance"
          class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ provenanceLine }}
        </p>
        <h2
          data-testid="concept-title"
          class="font-dm-sans text-[22px] font-bold leading-[1.33] tracking-[-0.015em] text-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ detail.concept.title }}
        </h2>
        <p
          data-testid="capability-title"
          class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
        >
          Capability: {{ detail.capability.title }}
        </p>
      </div>

      <span
        data-testid="concept-status-pill"
        :data-status-icon="statusPill.iconKind"
        class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground whitespace-nowrap"
      >
        <component
          :is="pillIconComponent(statusPill.iconKind)"
          :class="['size-4 shrink-0', toneClass(statusPill.tone)]"
          aria-hidden="true"
        />
        <span>{{ statusPill.label }}</span>
      </span>
    </header>

    <MasteryLadderTrack :ladder="detail.masteryLadder" />

    <div
      data-testid="concept-evidence-summary"
      class="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-border bg-card px-4 py-3.5 sm:grid-cols-3"
    >
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Last verified check
        </span>
        <span
          data-testid="evidence-last-verified"
          class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ lastVerifiedLabel }}
        </span>
      </div>

      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          {{ evidenceBasisHeading }}
        </span>
        <span
          data-testid="evidence-basis"
          class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ evidenceBasisValue }}
        </span>
      </div>

      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Knowledge estimate
        </span>
        <span
          data-testid="evidence-knowledge-estimate"
          class="text-sm font-medium leading-[1.6] text-foreground break-words [overflow-wrap:anywhere]"
        >
          {{ knowledgeEstimateValue }}
        </span>
      </div>
    </div>

    <UnavailableEvidenceNotice
      v-if="isOpenCheckShieldActive"
      reason="open_check"
      :detail="detail"
    />

    <template v-else>
      <UnavailableEvidenceNotice
        v-if="detail.proofComparison.unavailableReason"
        :reason="detail.proofComparison.unavailableReason"
        :secondary-reasons="detail.proofComparison.secondaryReasons"
        :detail="detail"
        :withdraw-strip-open="isWithdrawStripOpen"
        @request-withdraw-dispute="(id, triggerEl) => openWithdrawStrip(id, { toggle: false, triggerEl })"
      />

      <ProofOfLearningComparison
        v-if="showProofComparison"
        :cold-work="detail.proofComparison.coldWork"
        :later-work="detail.proofComparison.laterWork"
        :verdict-intact-summary="detail.proofComparison.verdictIntactSummary"
      />
    </template>

    <section
      v-if="detail.openDisputes.length > 0"
      aria-label="Open disputes for this concept"
      data-testid="concept-open-disputes"
      class="flex min-w-0 flex-col gap-2 border-t border-border pt-4"
    >
      <h3 class="font-dm-sans text-[15px] font-semibold leading-[1.45] text-foreground">
        Open disputes
      </h3>
      <div
        v-for="dispute in detail.openDisputes"
        :key="dispute.disputeEventId"
        :data-testid="`open-dispute-row-${dispute.disputeEventId}`"
        class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-4 py-3"
      >
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">
            Opened {{ formatUtcDateLabel(dispute.utcDate) ?? dispute.utcDate }} (UTC)
          </p>
          <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">
            Layer withheld: {{ dispute.disputeLayer }} · {{ formatDisputeReasonLabel(dispute.reasonCode) }}
          </p>
        </div>
        <button
          type="button"
          :data-testid="`withdraw-dispute-btn-${dispute.disputeEventId}`"
          :aria-expanded="isWithdrawStripOpen && selectedDisputeForWithdraw?.disputeEventId === dispute.disputeEventId ? 'true' : 'false'"
          :aria-controls="isWithdrawStripOpen && selectedDisputeForWithdraw?.disputeEventId === dispute.disputeEventId ? 'consequence-withdraw-dispute' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="onWithdrawRowClick(dispute.disputeEventId, $event)"
        >
          Withdraw dispute
        </button>
      </div>
    </section>

    <section
      aria-label="Concept actions"
      data-testid="concept-actions"
      class="flex min-w-0 flex-col border-t border-border pt-4"
    >
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-if="!isOpenCheckShieldActive"
          type="button"
          data-testid="action-request-fresh-check"
          :aria-expanded="isFreshCheckStripOpen ? 'true' : 'false'"
          :aria-controls="isFreshCheckStripOpen ? 'consequence-fresh-check' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_PRIMARY"
          @click="toggleStrip('fresh-check', $event)"
        >
          <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ freshCheckButtonLabel }}</span>
        </button>

        <button
          type="button"
          data-testid="action-dispute-record"
          :aria-expanded="isDisputeStripOpen ? 'true' : 'false'"
          :aria-controls="isDisputeStripOpen ? 'consequence-dispute' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="toggleStrip('dispute', $event)"
        >
          <Flag class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ disputeButtonLabel }}</span>
        </button>

        <button
          v-if="canFlagMapping"
          type="button"
          data-testid="action-check-mapping"
          :aria-expanded="isFlagMappingStripOpen ? 'true' : 'false'"
          :aria-controls="isFlagMappingStripOpen ? 'consequence-flag-mapping' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="toggleStrip('flag-mapping', $event)"
        >
          Check concept mapping
        </button>
      </div>

      <InlineConsequenceStrip
        :open="isFreshCheckStripOpen"
        strip-id="consequence-fresh-check"
        tone="attention"
        headline="Queue an optional unassisted check on a new case?"
        :consequence="freshCheckConsequence"
        confirm-label="Queue check"
        pending-label="Checking eligibility…"
        :pending="freshCheckState.pending"
        :error="freshCheckState.error"
        :success-headline="freshCheckOutcome?.headline ?? null"
        :success-body="freshCheckOutcome?.body ?? null"
        @confirm="emit('request-fresh-check')"
        @dismiss="dismissStrip({ restoreFocus: true })"
      >
        <template v-if="freshCheckOutcome?.href && freshCheckOutcome?.linkLabel" #outcome>
          <div class="pt-1">
            <NuxtLink
              :to="freshCheckOutcome.href"
              data-testid="fresh-check-outcome-link"
              :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
            >
              <span>{{ freshCheckOutcome.linkLabel }}</span>
              <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
            </NuxtLink>
          </div>
        </template>
      </InlineConsequenceStrip>

      <InlineConsequenceStrip
        :open="isDisputeStripOpen"
        strip-id="consequence-dispute"
        tone="error"
        headline="Dispute this result or assistance record?"
        consequence="Withholds Knowledge and Support context for this concept while open. Disputing a failure never grants manual mastery or makes remaining evidence stronger. You can withdraw this dispute anytime."
        confirm-label="Record dispute"
        confirm-variant="danger"
        pending-label="Recording dispute…"
        :pending="disputeState.pending"
        :error="disputeState.error"
        :success-headline="disputeState.result ? 'Dispute recorded — Model context withheld for this concept' : null"
        :success-body="disputeState.result ? 'While this dispute is open, Budds withholds Knowledge and Support estimates for this concept. You can withdraw this dispute anytime.' : null"
        @confirm="confirmDispute"
        @dismiss="dismissStrip({ restoreFocus: true })"
      />

      <InlineConsequenceStrip
        :open="isWithdrawStripOpen"
        strip-id="consequence-withdraw-dispute"
        tone="attention"
        headline="Withdraw this open dispute?"
        consequence="Withdrawing returns the record to normal replay on the next projection. Authoritative mastery remains governed by unassisted checks."
        confirm-label="Withdraw dispute"
        pending-label="Withdrawing dispute…"
        :pending="withdrawDisputeState.pending"
        :error="withdrawDisputeState.error"
        :success-headline="withdrawDisputeState.result ? 'Dispute withdrawn' : null"
        :success-body="withdrawDisputeState.result ? 'This record returns to normal replay on the next projection. Authoritative mastery remains governed by unassisted checks.' : null"
        @confirm="confirmWithdrawDispute"
        @dismiss="dismissStrip({ restoreFocus: true })"
      />

      <InlineConsequenceStrip
        :open="isFlagMappingStripOpen"
        strip-id="consequence-flag-mapping"
        tone="attention"
        headline="Review exact concept association?"
        consequence="Remapping invalidates the old link immediately and replays eligible evidence without creating new results."
        confirm-label="Flag mapping"
        pending-label="Flagging mapping…"
        :pending="flagMappingState.pending"
        :error="flagMappingState.error"
        :success-headline="flagMappingState.result ? 'Concept association flagged for review' : null"
        :success-body="flagMappingState.result ? 'The previous association was invalidated immediately and eligible evidence will replay without creating new results.' : null"
        @confirm="emit('flag-mapping')"
        @dismiss="dismissStrip({ restoreFocus: true })"
      />
    </section>
  </article>
</template>
