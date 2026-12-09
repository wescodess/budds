<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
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
import type {
  ConceptMappingControlSummaryV1,
  PreferencesAndControlsViewV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type {
  ConceptMappingControlResult,
  HowYoureLearningActionState,
} from '~/composables/useHowYoureLearning'
import {
  formatMappingStatePill,
  formatMappingSubjectKind,
  formatUtcDateLabel,
  getAllowedMappingActions,
  HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  type HowYoureLearningStatusIcon,
  type HowYoureLearningTone,
} from '~/utils/learn-how-youre-learning'
import InlineConsequenceStrip from './InlineConsequenceStrip.vue'

const props = defineProps<{
  mappings: PreferencesAndControlsViewV1['conceptMappings']
  actionState: HowYoureLearningActionState<ConceptMappingControlResult>
}>()

const emit = defineEmits<{
  'approve-mapping': [mapping: ConceptMappingControlSummaryV1]
  'dispute-mapping': [mapping: ConceptMappingControlSummaryV1]
  'revoke-mapping': [mapping: ConceptMappingControlSummaryV1]
  'clear-action-state': []
}>()

type MappingStripActionKind = 'approve' | 'dispute' | 'revoke'

const activeMappingSnapshot = ref<ConceptMappingControlSummaryV1 | null>(null)
const activeActionKind = ref<MappingStripActionKind | null>(null)
const lastStripTriggerRef = ref<HTMLElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)

const isStripOpen = computed(() =>
  activeMappingSnapshot.value !== null
  && activeActionKind.value !== null
  && (props.mappings.items.some(item => item.mappingId === activeMappingSnapshot.value?.mappingId)
    || props.actionState.pending
    || Boolean(props.actionState.result)
    || Boolean(props.actionState.error)),
)

const currentTargetMapping = computed(() => {
  const snapshot = activeMappingSnapshot.value
  if (!snapshot) return null
  return props.mappings.items.find(item => item.mappingId === snapshot.mappingId) ?? snapshot
})

const stripCopy = computed(() => {
  const snapshot = activeMappingSnapshot.value
  const action = activeActionKind.value
  if (!snapshot || !action) return null

  const label = snapshot.objectiveTitle
    ? `${snapshot.conceptTitle} ↔ ${snapshot.objectiveTitle}`
    : snapshot.conceptTitle

  if (action === 'approve') {
    const isExact = snapshot.relation === 'exact'
    return {
      tone: 'attention' as const,
      headline: `Confirm concept association for ${label}?`,
      consequence: isExact
        ? 'Approving this exact association carries actual verified results without creating new ones. Future verified checks on this objective will count toward this concept capability.'
        : `Approving this ${snapshot.relation} association records the conceptual link for context without carrying cross-objective mastery evidence or creating new results.`,
      confirmLabel: 'Confirm association',
      confirmVariant: 'outline' as const,
      pendingLabel: 'Confirming association…',
      successHeadline: 'Concept association confirmed',
      successBody: isExact
        ? 'This exact association is now approved. Eligible verified evidence will replay without creating new results.'
        : `This ${snapshot.relation} association is now approved for context. Cross-objective mastery evidence remains limited to approved exact links.`,
    }
  }
  if (action === 'dispute') {
    return {
      tone: 'attention' as const,
      headline: `Flag concept association for ${label}?`,
      consequence: 'Disputing invalidates this link immediately, withholds dependent Knowledge and Support estimates while disputed, and replays eligible evidence without creating new results.',
      confirmLabel: 'Flag mapping',
      confirmVariant: 'outline' as const,
      pendingLabel: 'Flagging mapping…',
      successHeadline: 'Concept association flagged for review',
      successBody: 'The previous association was invalidated immediately and eligible evidence will replay without creating new results.',
    }
  }
  return {
    tone: 'error' as const,
    headline: `Revoke concept association for ${label}?`,
    consequence: 'Revoking ends this association immediately, excludes dependent evidence from future replay, and invalidates affected future Briefs. Your sealed responses remain preserved.',
    confirmLabel: 'Revoke association',
    confirmVariant: 'danger' as const,
    pendingLabel: 'Revoking association…',
    successHeadline: 'Concept association revoked',
    successBody: 'This link is revoked and excluded from future replay. Your sealed responses stay preserved.',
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

function isActionOpenFor(mapping: ConceptMappingControlSummaryV1, action: MappingStripActionKind): boolean {
  return isStripOpen.value
    && activeMappingSnapshot.value?.mappingId === mapping.mappingId
    && activeActionKind.value === action
}

function dismissStrip(options: { restoreFocus?: boolean } = { restoreFocus: true }) {
  if (props.actionState.pending) return
  const triggerToRestore = lastStripTriggerRef.value
  emit('clear-action-state')
  activeMappingSnapshot.value = null
  activeActionKind.value = null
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

function toggleMappingAction(
  mapping: ConceptMappingControlSummaryV1,
  action: MappingStripActionKind,
  event: Event,
) {
  if (props.actionState.pending) return
  if (isActionOpenFor(mapping, action)) {
    dismissStrip({ restoreFocus: false })
    return
  }
  emit('clear-action-state')
  activeMappingSnapshot.value = mapping
  activeActionKind.value = action
  lastStripTriggerRef.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
}

function onConfirmMappingAction() {
  const target = currentTargetMapping.value
  const action = activeActionKind.value
  if (!target || !action) return
  if (action === 'approve') {
    emit('approve-mapping', target)
    return
  }
  if (action === 'dispute') {
    emit('dispute-mapping', target)
    return
  }
  emit('revoke-mapping', target)
}

function onStripEscape(event: KeyboardEvent) {
  if (isStripOpen.value && !props.actionState.pending) {
    event.stopPropagation()
    dismissStrip({ restoreFocus: true })
  }
}

function formatMappingContextLine(item: ConceptMappingControlSummaryV1): string {
  const parts: string[] = []
  if (item.voidTitle) parts.push(item.voidTitle)
  if (item.objectiveTitle) {
    parts.push(item.objectiveTitle)
  } else {
    parts.push(formatMappingSubjectKind(item.subjectKind))
  }
  const dateLabel = formatUtcDateLabel(item.utcDate)
  if (dateLabel) parts.push(`Updated ${dateLabel} (UTC)`)
  return parts.join(' · ')
}
</script>

<template>
  <section
    aria-label="Concept associations"
    data-testid="concept-mapping-review-strip"
    class="flex min-w-0 flex-col gap-3 border-t border-border pt-5"
    @keydown.esc="onStripEscape"
  >
    <div class="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
      <div class="flex min-w-0 flex-col gap-0.5">
        <h3
          ref="headingRef"
          tabindex="-1"
          class="font-dm-sans text-base font-semibold leading-[1.45] text-foreground focus:outline-none"
        >
          Concept associations
        </h3>
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Confirming an association carries actual verified results without creating new ones. Flagging or revoking invalidates the link immediately and replays eligible evidence.
        </p>
      </div>
      <p
        data-testid="concept-mappings-counts"
        class="font-inter text-xs font-medium text-muted-foreground whitespace-nowrap"
      >
        {{ mappings.approvedCount }} approved · {{ mappings.suggestedCount }} suggested · {{ mappings.disputedCount }} disputed
      </p>
    </div>

    <div
      v-if="mappings.items.length === 0"
      data-testid="concept-mappings-empty"
      class="rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <p class="text-sm text-muted-foreground">
        No concept-to-objective associations recorded yet.
      </p>
    </div>

    <div
      v-else
      data-testid="concept-mappings-list"
      class="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border bg-card px-4 py-1 sm:px-5"
    >
      <div
        v-for="item in mappings.items"
        :key="item.mappingId"
        :data-testid="`mapping-row-${item.mappingId}`"
        :data-mapping-state="item.state"
        :data-mapping-relation="item.relation"
        class="flex min-w-0 flex-col gap-2.5 py-3.5"
      >
        <div class="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
              {{ item.conceptTitle }}
            </p>
            <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
              {{ item.capabilityTitle }}
            </p>
            <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
              {{ formatMappingContextLine(item) }}
            </p>
          </div>

          <span
            :data-testid="`mapping-status-${item.mappingId}`"
            class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground whitespace-nowrap"
          >
            <component
              :is="iconComponent(formatMappingStatePill(item.state, item.relation).iconKind)"
              :class="['size-4 shrink-0', toneClass(formatMappingStatePill(item.state, item.relation).tone)]"
              aria-hidden="true"
            />
            <span>{{ formatMappingStatePill(item.state, item.relation).label }}</span>
          </span>
        </div>

        <div
          v-if="getAllowedMappingActions(item.state).canConfirm || getAllowedMappingActions(item.state).canDispute || getAllowedMappingActions(item.state).canRevoke"
          class="flex flex-wrap items-center gap-2"
        >
          <button
            v-if="getAllowedMappingActions(item.state).canConfirm"
            type="button"
            :data-testid="`mapping-confirm-${item.mappingId}`"
            :disabled="actionState.pending"
            :aria-expanded="isActionOpenFor(item, 'approve') ? 'true' : 'false'"
            :aria-controls="isActionOpenFor(item, 'approve') ? 'consequence-concept-mapping' : undefined"
            :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
            @click="toggleMappingAction(item, 'approve', $event)"
          >
            Confirm association
          </button>

          <button
            v-if="getAllowedMappingActions(item.state).canDispute"
            type="button"
            :data-testid="`mapping-dispute-${item.mappingId}`"
            :disabled="actionState.pending"
            :aria-expanded="isActionOpenFor(item, 'dispute') ? 'true' : 'false'"
            :aria-controls="isActionOpenFor(item, 'dispute') ? 'consequence-concept-mapping' : undefined"
            :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
            @click="toggleMappingAction(item, 'dispute', $event)"
          >
            Flag mapping
          </button>

          <button
            v-if="getAllowedMappingActions(item.state).canRevoke"
            type="button"
            :data-testid="`mapping-revoke-${item.mappingId}`"
            :disabled="actionState.pending"
            :aria-expanded="isActionOpenFor(item, 'revoke') ? 'true' : 'false'"
            :aria-controls="isActionOpenFor(item, 'revoke') ? 'consequence-concept-mapping' : undefined"
            :class="HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE"
            @click="toggleMappingAction(item, 'revoke', $event)"
          >
            Revoke association
          </button>
        </div>

        <p
          v-else
          :data-testid="`mapping-inactive-note-${item.mappingId}`"
          class="font-inter text-xs font-medium text-muted-foreground"
        >
          {{ item.state === 'revoked'
            ? 'This association was revoked and dependent evidence is excluded from replay.'
            : 'This suggested association was rejected and does not carry evidence.' }}
        </p>
      </div>
    </div>

    <p
      v-if="mappings.hasMore"
      class="font-inter text-xs font-medium text-muted-foreground"
    >
      Showing the most recent concept associations.
    </p>

    <InlineConsequenceStrip
      v-if="stripCopy"
      :open="isStripOpen"
      strip-id="consequence-concept-mapping"
      :tone="stripCopy.tone"
      :headline="stripCopy.headline"
      :consequence="stripCopy.consequence"
      :confirm-label="stripCopy.confirmLabel"
      :confirm-variant="stripCopy.confirmVariant"
      :pending-label="stripCopy.pendingLabel"
      :pending="actionState.pending"
      :error="actionState.error"
      :success-headline="actionState.result ? stripCopy.successHeadline : null"
      :success-body="actionState.result ? stripCopy.successBody : null"
      @confirm="onConfirmMappingAction"
      @dismiss="dismissStrip({ restoreFocus: true })"
    />
  </section>
</template>
