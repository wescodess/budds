<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { CircleAlert, CirclePause, Info } from '@lucide/vue'
import type { LearnExplicitPreferenceKey } from '~~/shared/learn-v2-learner-model'
import type {
  ConceptMappingControlSummaryV1,
  PreferenceControlEntryV1,
  PreferencesAndControlsViewV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type {
  ConceptMappingControlResult,
  HowYoureLearningActionKind,
  HowYoureLearningActionState,
  PreferenceActionStatesMap,
  SetPreferenceActionInput,
} from '~/composables/useHowYoureLearning'
import {
  formatCataloguePreferenceLabel,
  formatPaceLabel,
  formatPreferenceKeyLabel,
  formatThreadOverrideValue,
  formatUtcDateLabel,
  HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_GHOST,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  HOW_YOURE_LEARNING_BUTTON_PRIMARY,
  HOW_YOURE_LEARNING_CHOICE_CHIP_BASE,
  HOW_YOURE_LEARNING_CHOICE_CHIP_SELECTED,
  HOW_YOURE_LEARNING_CHOICE_CHIP_UNSELECTED,
  PACE_PREFERENCE_OPTIONS,
  PRACTICE_STYLE_PREFERENCE_OPTIONS,
  REPRESENTATION_PREFERENCE_OPTIONS,
} from '~/utils/learn-how-youre-learning'
import ConceptMappingReviewStrip from './ConceptMappingReviewStrip.vue'
import ExampleInterestsEditor from './ExampleInterestsEditor.vue'
import InlineConsequenceStrip from './InlineConsequenceStrip.vue'

const props = defineProps<{
  view: PreferencesAndControlsViewV1 | null
  loading?: boolean
  clearKnowledgeState: HowYoureLearningActionState<{ knowledgeResetEpoch: number }>
  personalizationState: HowYoureLearningActionState<{ enabled: boolean, useEpoch: number }>
  preferenceStates: PreferenceActionStatesMap
  mappingControlState: HowYoureLearningActionState<ConceptMappingControlResult>
}>()

const emit = defineEmits<{
  'set-preference': [input: SetPreferenceActionInput]
  'disable-preference': [key: LearnExplicitPreferenceKey]
  'clear-preference': [key: LearnExplicitPreferenceKey]
  'clear-knowledge': []
  'set-personalization': [enabled: boolean]
  'approve-mapping': [mapping: ConceptMappingControlSummaryV1]
  'dispute-mapping': [mapping: ConceptMappingControlSummaryV1]
  'revoke-mapping': [mapping: ConceptMappingControlSummaryV1]
  'clear-action-state': [kind: HowYoureLearningActionKind]
  'clear-preference-action-state': [key: LearnExplicitPreferenceKey]
}>()

type ChipPreferenceKey = 'representation' | 'practice_style' | 'pace'
type PaneStripKind =
  | { kind: 'personalization', targetEnabled: boolean }
  | { kind: 'clear-knowledge' }
  | { kind: 'pref-action', key: ChipPreferenceKey, operation: 'disable' | 'clear' }

const activeStrip = ref<PaneStripKind | null>(null)
const lastStripTriggerRef = ref<HTMLElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)

const modelEnabled = computed(() => props.view?.modelControlState.enabled ?? true)

function findEntry(key: LearnExplicitPreferenceKey): PreferenceControlEntryV1 | null {
  return props.view?.preferences.find(entry => entry.key === key) ?? null
}

const representationEntry = computed(() => findEntry('representation'))
const practiceStyleEntry = computed(() => findEntry('practice_style'))
const paceEntry = computed(() => findEntry('pace'))
const exampleInterestsEntry = computed(() => findEntry('example_interests'))

const chipPreferenceGroups = computed(() => {
  const groups: Array<{
    key: ChipPreferenceKey
    title: string
    entry: PreferenceControlEntryV1
    options: ReadonlyArray<{ value: string, label: string }>
  }> = []

  if (representationEntry.value) {
    groups.push({
      key: 'representation',
      title: 'Representation',
      entry: representationEntry.value,
      options: REPRESENTATION_PREFERENCE_OPTIONS.map(opt => ({ value: opt.id, label: opt.label })),
    })
  }
  if (practiceStyleEntry.value) {
    groups.push({
      key: 'practice_style',
      title: 'Practice style',
      entry: practiceStyleEntry.value,
      options: PRACTICE_STYLE_PREFERENCE_OPTIONS.map(opt => ({ value: opt.id, label: opt.label })),
    })
  }
  if (paceEntry.value) {
    groups.push({
      key: 'pace',
      title: 'Instructional pace',
      entry: paceEntry.value,
      options: PACE_PREFERENCE_OPTIONS.map(opt => ({ value: opt.value, label: opt.label })),
    })
  }
  return groups
})

const isPersonalizationStripOpen = computed(() =>
  activeStrip.value?.kind === 'personalization'
  && (props.view !== null
    || props.personalizationState.pending
    || Boolean(props.personalizationState.result)
    || Boolean(props.personalizationState.error)),
)

const isClearKnowledgeStripOpen = computed(() =>
  activeStrip.value?.kind === 'clear-knowledge'
  && (props.view !== null
    || props.clearKnowledgeState.pending
    || Boolean(props.clearKnowledgeState.result)
    || Boolean(props.clearKnowledgeState.error)),
)

const personalizationStripTarget = computed(() =>
  activeStrip.value?.kind === 'personalization'
    ? activeStrip.value.targetEnabled
    : !modelEnabled.value,
)

const isActiveStripPending = computed(() => {
  const strip = activeStrip.value
  if (!strip) return false
  if (strip.kind === 'personalization') return props.personalizationState.pending
  if (strip.kind === 'clear-knowledge') return props.clearKnowledgeState.pending
  return props.preferenceStates[strip.key].pending
})

function isPrefStripOpen(key: ChipPreferenceKey, operation?: 'disable' | 'clear'): boolean {
  const strip = activeStrip.value
  if (!strip || strip.kind !== 'pref-action' || strip.key !== key) return false
  if (operation && strip.operation !== operation) return false
  return true
}

function ownerStateBadge(entry: PreferenceControlEntryV1): string {
  if (entry.ownerState === 'active') return 'Active'
  if (entry.ownerState === 'disabled') return 'Disabled · saved for later'
  return 'Not set'
}

function savedValueLabel(entry: PreferenceControlEntryV1): string | null {
  if (entry.key === 'pace') {
    return entry.paceValue ? formatPaceLabel(entry.paceValue) : null
  }
  if (entry.key === 'representation' || entry.key === 'practice_style') {
    return entry.cataloguePreferenceId
      ? formatCataloguePreferenceLabel(entry.key, entry.cataloguePreferenceId)
      : null
  }
  return null
}

function isChipSelected(entry: PreferenceControlEntryV1, optionValue: string): boolean {
  if (entry.ownerState !== 'active') return false
  if (entry.key === 'pace') return entry.paceValue === optionValue
  return entry.cataloguePreferenceId === optionValue
}

function formatSavedFeedbackLabel(key: ChipPreferenceKey, summaryValue: string | undefined): string {
  if (!summaryValue) return formatPreferenceKeyLabel(key)
  if (key === 'pace') return formatPaceLabel(summaryValue as 'shorter_steps' | 'standard' | 'more_detail')
  return formatCataloguePreferenceLabel(key, summaryValue)
}

function clearStripActionState(strip: PaneStripKind) {
  if (strip.kind === 'personalization') {
    emit('clear-action-state', 'personalization')
    return
  }
  if (strip.kind === 'clear-knowledge') {
    emit('clear-action-state', 'clear-knowledge')
    return
  }
  emit('clear-preference-action-state', strip.key)
}

function dismissStrip(options: { restoreFocus?: boolean } = { restoreFocus: true }) {
  if (isActiveStripPending.value) return
  const current = activeStrip.value
  const triggerToRestore = lastStripTriggerRef.value
  if (current) {
    clearStripActionState(current)
  }
  activeStrip.value = null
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

function openPaneStrip(next: PaneStripKind, event: Event) {
  if (isActiveStripPending.value) return
  const current = activeStrip.value
  const isSame = current !== null
    && current.kind === next.kind
    && (next.kind !== 'personalization'
      || (current.kind === 'personalization' && current.targetEnabled === next.targetEnabled))
    && (next.kind !== 'pref-action'
      || (current.kind === 'pref-action' && current.key === next.key && current.operation === next.operation))
  if (isSame) {
    dismissStrip({ restoreFocus: false })
    return
  }
  if (current) {
    clearStripActionState(current)
  }
  clearStripActionState(next)
  lastStripTriggerRef.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  activeStrip.value = next
}

function onSelectChip(key: ChipPreferenceKey, optionValue: string) {
  if (props.preferenceStates[key].pending) return
  const entry = findEntry(key)
  if (entry && isChipSelected(entry, optionValue)) return
  if (activeStrip.value?.kind === 'pref-action' && activeStrip.value.key === key) {
    activeStrip.value = null
    lastStripTriggerRef.value = null
  }
  emit('clear-preference-action-state', key)
  if (key === 'pace') {
    emit('set-preference', {
      key: 'pace',
      paceValue: optionValue as 'shorter_steps' | 'standard' | 'more_detail',
    })
    return
  }
  emit('set-preference', {
    key,
    cataloguePreferenceId: optionValue,
  })
}

function onReenableChipPreference(entry: PreferenceControlEntryV1) {
  const key = entry.key as ChipPreferenceKey
  if (props.preferenceStates[key].pending) return
  if (key === 'pace' && entry.paceValue) {
    onSelectChip('pace', entry.paceValue)
    return
  }
  if ((key === 'representation' || key === 'practice_style') && entry.cataloguePreferenceId) {
    onSelectChip(key, entry.cataloguePreferenceId)
  }
}

function onConfirmPrefStrip(key: ChipPreferenceKey) {
  const strip = activeStrip.value
  if (!strip || strip.kind !== 'pref-action' || strip.key !== key) return
  if (strip.operation === 'disable') {
    emit('disable-preference', key)
    return
  }
  emit('clear-preference', key)
}

function onConfirmPersonalization() {
  emit('set-personalization', personalizationStripTarget.value)
}

function onPaneEscape(event: KeyboardEvent) {
  if (activeStrip.value !== null && !isActiveStripPending.value) {
    event.stopPropagation()
    dismissStrip({ restoreFocus: true })
  }
}
</script>

<template>
  <article
    data-testid="preferences-controls-pane"
    class="flex min-w-0 flex-col gap-5"
    @keydown.esc="onPaneEscape"
  >
    <header class="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Layer 3 · Learner-controlled choices
        </span>
        <h2
          ref="headingRef"
          tabindex="-1"
          class="font-dm-sans text-[22px] font-bold leading-[1.33] tracking-[-0.015em] text-foreground focus:outline-none"
        >
          Preferences &amp; Learner Model controls
        </h2>
      </div>

      <button
        v-if="view && !loading"
        type="button"
        data-testid="action-toggle-personalization"
        :disabled="isActiveStripPending"
        :aria-expanded="isPersonalizationStripOpen && personalizationStripTarget === !modelEnabled ? 'true' : 'false'"
        :aria-controls="isPersonalizationStripOpen && personalizationStripTarget === !modelEnabled ? 'consequence-personalization' : undefined"
        :class="modelEnabled ? HOW_YOURE_LEARNING_BUTTON_DANGER_OUTLINE : HOW_YOURE_LEARNING_BUTTON_PRIMARY"
        @click="openPaneStrip({ kind: 'personalization', targetEnabled: !modelEnabled }, $event)"
      >
        {{ modelEnabled ? 'Pause personalization' : 'Resume personalization' }}
      </button>
    </header>

    <p
      data-testid="preferences-policy-statement"
      class="font-inter text-xs font-medium leading-normal text-muted-foreground"
    >
      Content fit picks the default format. Knowledge and Support shape optional help. Explicit preferences break ties within the admitted catalogue, never skip retrieval, and example interests stay strictly out of assessments and search.
    </p>

    <InlineConsequenceStrip
      :open="isPersonalizationStripOpen"
      strip-id="consequence-personalization"
      :tone="personalizationStripTarget ? 'attention' : 'error'"
      :headline="personalizationStripTarget ? 'Resume Learner Model personalization?' : 'Pause Learner Model personalization?'"
      :consequence="personalizationStripTarget
        ? 'Starts a fresh epoch with no catch-up over paused activity, reusing only your active explicit preferences. Past work and Mastery Ladder rungs stay unchanged.'
        : 'Stops new Model ingestion and removes Model context from future Learner Briefs. Re-enabling later starts a fresh epoch with no catch-up reusing only active explicit preferences. Past work and Mastery Ladder rungs stay unchanged.'"
      :confirm-label="personalizationStripTarget ? 'Confirm resume' : 'Confirm pause'"
      :confirm-variant="personalizationStripTarget ? 'outline' : 'danger'"
      :pending-label="personalizationStripTarget ? 'Resuming personalization…' : 'Pausing personalization…'"
      :pending="personalizationState.pending"
      :error="personalizationState.error"
      :success-headline="personalizationState.result && personalizationState.result.enabled === personalizationStripTarget
        ? (personalizationState.result.enabled ? 'Learner Model personalization resumed (fresh epoch started)' : 'Learner Model personalization paused')
        : null"
      :success-body="personalizationState.result && personalizationState.result.enabled === personalizationStripTarget
        ? (personalizationState.result.enabled
            ? 'A fresh epoch started with no catch-up, reusing only your active explicit preferences. Past work and Mastery Ladder rungs stay unchanged.'
            : 'Budds stopped new Model ingestion and removed Model context from future Briefs. Re-enabling starts a fresh epoch with no catch-up.')
        : null"
      @confirm="onConfirmPersonalization"
      @dismiss="dismissStrip({ restoreFocus: true })"
    />

    <div
      v-if="loading"
      data-testid="preferences-controls-loading"
      aria-live="polite"
      class="rounded-xl border border-border bg-card p-5"
    >
      <p class="text-sm font-medium text-foreground">
        Loading preferences and controls…
      </p>
    </div>

    <template v-else-if="view">
      <div
        v-if="!view.modelControlState.enabled"
        role="status"
        data-testid="personalization-paused-banner"
        class="flex min-w-0 items-start gap-2.5 rounded-r-lg border-l-2 border-[var(--learn-attention)] bg-background px-3.5 py-3 forced-colors:border-current"
      >
        <CirclePause class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm font-medium leading-[1.5] text-foreground">
            Personalization is paused{{ view.modelControlState.disabledUtcDate ? ` since ${formatUtcDateLabel(view.modelControlState.disabledUtcDate)} (UTC)` : '' }}
          </p>
          <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
            Model ingestion is stopped and Model context is excluded from future Briefs. Your sealed responses and authoritative Mastery Ladder rungs stay intact.
          </p>
        </div>
      </div>

      <div
        data-testid="preferences-card"
        class="flex min-w-0 flex-col gap-5 rounded-xl border border-border bg-card px-4 py-4 sm:px-5"
      >
        <section
          v-for="(group, index) in chipPreferenceGroups"
          :key="group.key"
          :aria-label="group.title"
          :data-testid="`pref-section-${group.key}`"
          :class="[
            'flex min-w-0 flex-col gap-2.5',
            index > 0 ? 'border-t border-border pt-4' : '',
          ]"
        >
          <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-sm font-medium leading-[1.6] text-foreground">
                {{ group.title }}
              </h3>
              <span
                :data-testid="`pref-state-${group.key}`"
                class="inline-flex items-center rounded-md border border-border bg-background px-2 py-0.5 font-inter text-xs font-medium text-muted-foreground"
              >
                {{ ownerStateBadge(group.entry) }}
              </span>
            </div>

            <div v-if="group.entry.ownerState !== 'unset'" class="flex flex-wrap items-center gap-2">
              <button
                v-if="group.entry.canDisable"
                type="button"
                :data-testid="`pref-disable-${group.key}`"
                :disabled="preferenceStates[group.key].pending || isActiveStripPending"
                :aria-expanded="isPrefStripOpen(group.key, 'disable') ? 'true' : 'false'"
                :aria-controls="isPrefStripOpen(group.key, 'disable') ? `consequence-pref-${group.key}` : undefined"
                :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
                @click="openPaneStrip({ kind: 'pref-action', key: group.key, operation: 'disable' }, $event)"
              >
                Disable
              </button>

              <button
                v-else-if="group.entry.ownerState === 'disabled' && savedValueLabel(group.entry)"
                type="button"
                :data-testid="`pref-reenable-${group.key}`"
                :disabled="preferenceStates[group.key].pending || isActiveStripPending"
                :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
                @click="onReenableChipPreference(group.entry)"
              >
                Re-enable
              </button>

              <button
                v-if="group.entry.canClear"
                type="button"
                :data-testid="`pref-clear-${group.key}`"
                :disabled="preferenceStates[group.key].pending || isActiveStripPending"
                :aria-expanded="isPrefStripOpen(group.key, 'clear') ? 'true' : 'false'"
                :aria-controls="isPrefStripOpen(group.key, 'clear') ? `consequence-pref-${group.key}` : undefined"
                :class="HOW_YOURE_LEARNING_BUTTON_GHOST"
                @click="openPaneStrip({ kind: 'pref-action', key: group.key, operation: 'clear' }, $event)"
              >
                Clear
              </button>
            </div>
          </div>

          <p
            v-if="group.entry.ownerState === 'disabled' && savedValueLabel(group.entry)"
            :data-testid="`pref-saved-disabled-note-${group.key}`"
            class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]"
          >
            Saved for later: {{ savedValueLabel(group.entry) }} — currently paused from future lessons.
          </p>

          <div
            v-if="group.entry.effectiveSource === 'thread_override' || group.entry.effectiveSource === 'disabled_by_thread'"
            role="status"
            :data-testid="`thread-override-notice-${group.key}`"
            :data-override-source="group.entry.effectiveSource"
            class="flex min-w-0 items-start gap-2 rounded-r-lg border-l-2 border-primary bg-background px-3 py-2.5 forced-colors:border-current"
          >
            <Info class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div class="flex min-w-0 flex-col gap-0.5">
              <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
                {{ group.entry.effectiveSource === 'thread_override'
                  ? `Active study thread overrides this setting (${formatThreadOverrideValue(group.entry)})`
                  : 'Active study thread suppresses your profile default for this setting' }}
              </p>
              <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
                {{ group.entry.effectiveSource === 'thread_override'
                  ? 'Thread overrides take precedence inside the current study thread without copying legacy values into your profile.'
                  : 'This thread explicitly disabled this preference while leaving your saved profile default unchanged.' }}
              </p>
            </div>
          </div>

          <div
            role="group"
            :aria-label="group.title"
            class="flex flex-wrap gap-2"
          >
            <button
              v-for="option in group.options"
              :key="option.value"
              type="button"
              :data-testid="`pref-chip-${group.key}-${option.value}`"
              :disabled="preferenceStates[group.key].pending"
              :aria-pressed="isChipSelected(group.entry, option.value) ? 'true' : 'false'"
              :class="[
                HOW_YOURE_LEARNING_CHOICE_CHIP_BASE,
                isChipSelected(group.entry, option.value)
                  ? HOW_YOURE_LEARNING_CHOICE_CHIP_SELECTED
                  : HOW_YOURE_LEARNING_CHOICE_CHIP_UNSELECTED,
              ]"
              @click="onSelectChip(group.key, option.value)"
            >
              {{ option.label }}
            </button>
          </div>

          <div
            v-if="!isPrefStripOpen(group.key) && preferenceStates[group.key].error"
            role="alert"
            :data-testid="`pref-error-${group.key}`"
            class="flex min-w-0 items-start gap-2"
          >
            <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
            <p class="font-inter text-xs font-medium leading-normal text-foreground break-words [overflow-wrap:anywhere]">
              {{ preferenceStates[group.key].error }}
            </p>
          </div>

          <div
            v-if="!isPrefStripOpen(group.key) && preferenceStates[group.key].result?.operation === 'set'"
            role="status"
            aria-live="polite"
            :data-testid="`pref-feedback-${group.key}`"
            class="flex min-w-0 flex-col gap-0.5 rounded-r-lg border-l-2 border-[var(--learn-success)] bg-background px-3.5 py-2.5 forced-colors:border-current"
          >
            <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
              Preference updated: {{ formatSavedFeedbackLabel(group.key, preferenceStates[group.key].result?.summaryValue) }}
            </p>
            <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
              Applies to future lessons when content fit allows a choice. Retrieval checks and mastery rules stay unchanged.
            </p>
          </div>

          <InlineConsequenceStrip
            :open="isPrefStripOpen(group.key)"
            :strip-id="`consequence-pref-${group.key}`"
            :tone="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear' ? 'error' : 'attention'"
            :headline="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear'
              ? `Clear ${group.title} preference?`
              : `Disable ${group.title} preference?`"
            :consequence="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear'
              ? `Erases your saved ${group.title} value, purges dependent retained copies, and invalidates future Briefs. Your Knowledge history and Mastery Ladder stay intact.`
              : `Keeps your saved ${group.title} selection for later while stopping its active use in future lessons and invalidating affected future Briefs.`"
            :confirm-label="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear' ? 'Confirm clear' : 'Disable now'"
            :confirm-variant="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear' ? 'danger' : 'outline'"
            :pending-label="activeStrip?.kind === 'pref-action' && activeStrip.operation === 'clear' ? 'Clearing…' : 'Disabling…'"
            :pending="preferenceStates[group.key].pending"
            :error="preferenceStates[group.key].error"
            :success-headline="preferenceStates[group.key].result
              ? (preferenceStates[group.key].result?.operation === 'clear'
                  ? `${group.title} preference cleared`
                  : `${group.title} preference disabled (saved for later)`)
              : null"
            :success-body="preferenceStates[group.key].result
              ? (preferenceStates[group.key].result?.operation === 'clear'
                  ? 'Erased from your profile, purged from dependent retained copies, and invalidated for future Briefs. Knowledge history and Mastery Ladder stay intact.'
                  : 'Budds will ignore this preference until you turn it back on. Your saved selection stays stored unless you choose Clear.')
              : null"
            @confirm="onConfirmPrefStrip(group.key)"
            @dismiss="dismissStrip({ restoreFocus: true })"
          />
        </section>

        <div
          v-if="exampleInterestsEntry"
          class="border-t border-border pt-4"
        >
          <ExampleInterestsEditor
            :entry="exampleInterestsEntry"
            :action-state="preferenceStates.example_interests"
            @save-interests="emit('set-preference', { key: 'example_interests', exampleInterests: $event })"
            @disable-preference="emit('disable-preference', 'example_interests')"
            @clear-preference="emit('clear-preference', 'example_interests')"
            @clear-action-state="emit('clear-preference-action-state', 'example_interests')"
          />
        </div>

        <div class="flex flex-col border-t border-border pt-4">
          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="action-clear-knowledge"
              :disabled="isActiveStripPending"
              :aria-expanded="isClearKnowledgeStripOpen ? 'true' : 'false'"
              :aria-controls="isClearKnowledgeStripOpen ? 'consequence-clear-knowledge' : undefined"
              :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
              @click="openPaneStrip({ kind: 'clear-knowledge' }, $event)"
            >
              Clear Knowledge estimates
            </button>
          </div>

          <InlineConsequenceStrip
            :open="isClearKnowledgeStripOpen"
            strip-id="consequence-clear-knowledge"
            tone="attention"
            headline="Clear derived Knowledge estimates?"
            consequence="Advances the Knowledge reset epoch for future derived teaching estimates. Your sealed responses, Proof of learning, and authoritative Mastery Ladder rungs remain intact."
            confirm-label="Confirm clear"
            confirm-variant="danger"
            pending-label="Clearing Knowledge estimates…"
            :pending="clearKnowledgeState.pending"
            :error="clearKnowledgeState.error"
            :success-headline="clearKnowledgeState.result ? 'Knowledge estimates cleared for future teaching' : null"
            :success-body="clearKnowledgeState.result ? 'Budds advanced the Knowledge reset epoch. Sealed responses, Proof of learning, and authoritative Mastery Ladder rungs remain intact.' : null"
            @confirm="emit('clear-knowledge')"
            @dismiss="dismissStrip({ restoreFocus: true })"
          />
        </div>
      </div>

      <ConceptMappingReviewStrip
        :mappings="view.conceptMappings"
        :action-state="mappingControlState"
        @approve-mapping="emit('approve-mapping', $event)"
        @dispute-mapping="emit('dispute-mapping', $event)"
        @revoke-mapping="emit('revoke-mapping', $event)"
        @clear-action-state="emit('clear-action-state', 'mapping-control')"
      />
    </template>
  </article>
</template>
