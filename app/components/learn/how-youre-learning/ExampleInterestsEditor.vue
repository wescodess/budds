<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CircleAlert, X } from '@lucide/vue'
import { LEARN_LEARNER_MODEL_LIMITS } from '~~/shared/learn-v2-learner-model'
import type { PreferenceControlEntryV1 } from '~~/shared/learn-v2-proof-of-learning'
import type {
  HowYoureLearningActionState,
  PreferenceActionResult,
} from '~/composables/useHowYoureLearning'
import {
  HOW_YOURE_LEARNING_BUTTON_GHOST,
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  HOW_YOURE_LEARNING_FOCUS_RING,
  HOW_YOURE_LEARNING_TEXT_INPUT,
  validateExampleInterestDraft,
} from '~/utils/learn-how-youre-learning'
import InlineConsequenceStrip from './InlineConsequenceStrip.vue'

const props = defineProps<{
  entry: PreferenceControlEntryV1
  actionState: HowYoureLearningActionState<PreferenceActionResult>
}>()

const emit = defineEmits<{
  'save-interests': [interests: string[]]
  'disable-preference': []
  'clear-preference': []
  'clear-action-state': []
}>()

type InterestStripAction =
  | { kind: 'add', topic: string, reactivatingDisabled: boolean }
  | { kind: 'remove', tag: string, reactivatingDisabled: boolean }
  | { kind: 'disable' }
  | { kind: 'clear', removedTag?: string }

const maxInterests = LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests
const maxCodeUnits = LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits

const draft = ref('')
const validationError = ref<string | null>(null)
const activeStripAction = ref<InterestStripAction | null>(null)
const lastStripTriggerRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const headingRef = ref<HTMLElement | null>(null)

const currentInterests = computed(() => props.entry.exampleInterests)
const atCap = computed(() => currentInterests.value.length >= maxInterests)
const normalizedDraft = computed(() => draft.value.trim().replace(/\s+/gu, ' '))
const draftCodeUnits = computed(() => normalizedDraft.value.length)
const isOverCharLimit = computed(() => draftCodeUnits.value > maxCodeUnits)

const ownerStateLabel = computed(() => {
  if (props.entry.ownerState === 'active') return 'Active'
  if (props.entry.ownerState === 'disabled') return 'Disabled · saved for later'
  return 'Not set'
})

const isStripOpen = computed(() => activeStripAction.value !== null)

const stripConfig = computed(() => {
  const action = activeStripAction.value
  if (!action) return null
  if (action.kind === 'disable') {
    return {
      tone: 'attention' as const,
      headline: 'Disable Example interests preference?',
      consequence: 'Keeps your saved example interests for later without using them in future teaching analogies. Affected future Briefs are refreshed; Knowledge history and Mastery Ladder stay intact.',
      confirmLabel: 'Disable now',
      confirmVariant: 'outline' as const,
      pendingLabel: 'Disabling…',
      successHeadline: 'Example interests disabled (saved for later)',
      successBody: 'Budds will ignore your saved example interests until you re-enable them. Your topics stay saved unless you choose Clear.',
    }
  }
  if (action.kind === 'clear') {
    return {
      tone: 'error' as const,
      headline: action.removedTag
        ? `Remove "${action.removedTag}" and clear Example interests?`
        : 'Clear Example interests?',
      consequence: 'Erases your saved example interests from your profile, purges dependent retained copies, and invalidates affected future Briefs. Your Knowledge history and Mastery Ladder stay intact.',
      confirmLabel: 'Clear interests',
      confirmVariant: 'danger' as const,
      pendingLabel: 'Clearing…',
      successHeadline: 'Example interests cleared',
      successBody: 'Erased from your profile, purged from dependent retained copies, and invalidated for future Briefs. Knowledge history and Mastery Ladder stay intact.',
    }
  }
  if (action.kind === 'add') {
    return {
      tone: 'attention' as const,
      headline: `Add "${action.topic}" and re-enable Example interests?`,
      consequence: 'Your saved Example interests are currently disabled. Adding this topic saves and re-enables Example interests (Active) for future teaching analogies and invalidates affected future Briefs. Kept strictly out of assessments and search.',
      confirmLabel: 'Add & re-enable',
      confirmVariant: 'outline' as const,
      pendingLabel: 'Saving & re-enabling…',
      successHeadline: `Added "${action.topic}" and re-enabled Example interests`,
      successBody: 'Your saved example interests are now active for future teaching analogies only. Kept strictly out of assessments and search.',
    }
  }
  if (action.reactivatingDisabled) {
    return {
      tone: 'attention' as const,
      headline: `Remove "${action.tag}" and re-enable Example interests?`,
      consequence: 'Your saved Example interests are currently disabled. Saving the remaining topic(s) re-enables Example interests (Active) for future teaching analogies and invalidates affected future Briefs. Assessments, search, Knowledge history, and Mastery Ladder stay untouched.',
      confirmLabel: 'Remove & re-enable',
      confirmVariant: 'outline' as const,
      pendingLabel: 'Updating & re-enabling…',
      successHeadline: `Removed "${action.tag}" and re-enabled Example interests`,
      successBody: 'Your remaining topics are now active for future teaching analogies only. Kept strictly out of assessments and search.',
    }
  }
  return {
    tone: 'attention' as const,
    headline: `Remove "${action.tag}" from example interests?`,
    consequence: 'Removes this topic from future teaching analogies and invalidates affected future Briefs. Assessments, search, Knowledge history, and Mastery Ladder stay untouched.',
    confirmLabel: 'Remove interest',
    confirmVariant: 'outline' as const,
    pendingLabel: 'Removing…',
    successHeadline: `Removed "${action.tag}" from example interests`,
    successBody: 'Updated for future teaching analogies only. Never affects assessments, search, or Knowledge history.',
  }
})

const inlineSaveFeedback = computed(() => {
  if (activeStripAction.value !== null) return null
  const result = props.actionState.result
  if (!result || result.operation !== 'set') return null
  return {
    headline: 'Example interests updated for teaching analogies',
    body: 'Used only to frame examples inside lessons. Kept strictly out of assessments and search.',
  }
})

const inlineSaveError = computed(() => {
  if (activeStripAction.value !== null) return null
  return props.actionState.error
})

watch(
  () => props.actionState.result,
  (result) => {
    if (result && result.operation === 'set' && (activeStripAction.value === null || activeStripAction.value.kind === 'add')) {
      draft.value = ''
      validationError.value = null
    }
  },
)

function isFocusableControl(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false
  if ('disabled' in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
    return false
  }
  return true
}

function dismissStrip(options: { restoreFocus?: boolean } = { restoreFocus: true }) {
  if (props.actionState.pending) return
  const triggerToRestore = lastStripTriggerRef.value
  emit('clear-action-state')
  activeStripAction.value = null
  lastStripTriggerRef.value = null
  if (options.restoreFocus !== false) {
    void nextTick(() => {
      if (isFocusableControl(triggerToRestore)) {
        triggerToRestore.focus()
      } else if (isFocusableControl(inputRef.value)) {
        inputRef.value.focus()
      } else {
        headingRef.value?.focus()
      }
    })
  }
}

function openStrip(action: InterestStripAction, event?: Event) {
  if (props.actionState.pending) return
  const current = activeStripAction.value
  const sameAction = current !== null
    && current.kind === action.kind
    && (action.kind !== 'remove' || (current.kind === 'remove' && current.tag === action.tag))
    && (action.kind !== 'add' || (current.kind === 'add' && current.topic === action.topic))
  if (sameAction) {
    dismissStrip({ restoreFocus: false })
    return
  }
  validationError.value = null
  emit('clear-action-state')
  lastStripTriggerRef.value = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  activeStripAction.value = action
}

function onRequestRemoveTag(tag: string, index: number, event: Event) {
  const remaining = currentInterests.value.filter((_, idx) => idx !== index)
  if (remaining.length === 0) {
    openStrip({ kind: 'clear', removedTag: tag }, event)
    return
  }
  openStrip({
    kind: 'remove',
    tag,
    reactivatingDisabled: props.entry.ownerState === 'disabled',
  }, event)
}

function onConfirmStrip() {
  const action = activeStripAction.value
  if (!action) return
  if (action.kind === 'disable') {
    emit('disable-preference')
    return
  }
  if (action.kind === 'clear') {
    emit('clear-preference')
    return
  }
  if (action.kind === 'add') {
    const checked = validateExampleInterestDraft(action.topic, currentInterests.value)
    if (!checked.ok) {
      validationError.value = checked.message
      dismissStrip({ restoreFocus: true })
      return
    }
    emit('save-interests', [...currentInterests.value, checked.normalized])
    return
  }
  if (!currentInterests.value.includes(action.tag)) {
    dismissStrip({ restoreFocus: true })
    return
  }
  const remaining = currentInterests.value.filter(item => item !== action.tag)
  if (remaining.length === 0) {
    activeStripAction.value = { kind: 'clear', removedTag: action.tag }
    emit('clear-preference')
    return
  }
  emit('save-interests', remaining)
}

function onSubmitAdd(event?: Event) {
  if (props.actionState.pending) return
  const checked = validateExampleInterestDraft(draft.value, currentInterests.value)
  if (!checked.ok) {
    validationError.value = checked.message
    return
  }
  validationError.value = null
  if (props.entry.ownerState === 'disabled') {
    const submitTrigger = event?.target instanceof HTMLFormElement
      ? event.target.querySelector<HTMLElement>('[data-testid="example-interest-add-btn"]')
      : null
    emit('clear-action-state')
    lastStripTriggerRef.value = submitTrigger ?? inputRef.value
    activeStripAction.value = {
      kind: 'add',
      topic: checked.normalized,
      reactivatingDisabled: true,
    }
    return
  }
  activeStripAction.value = null
  emit('clear-action-state')
  emit('save-interests', [...currentInterests.value, checked.normalized])
}

function onReenable() {
  if (props.actionState.pending || currentInterests.value.length === 0) return
  validationError.value = null
  activeStripAction.value = null
  emit('clear-action-state')
  emit('save-interests', [...currentInterests.value])
}

function onEditorEscape(event: KeyboardEvent) {
  if (activeStripAction.value !== null && !props.actionState.pending) {
    event.stopPropagation()
    dismissStrip({ restoreFocus: true })
  }
}
</script>

<template>
  <section
    aria-label="Example interests"
    data-testid="example-interests-editor"
    class="flex min-w-0 flex-col gap-3"
    @keydown.esc="onEditorEscape"
  >
    <div class="flex min-w-0 flex-wrap items-start justify-between gap-2">
      <div class="flex min-w-0 flex-col gap-0.5">
        <div class="flex flex-wrap items-center gap-2">
          <h3
            ref="headingRef"
            tabindex="-1"
            class="text-sm font-medium leading-[1.6] text-foreground focus:outline-none"
          >
            Example interests
          </h3>
          <span
            data-testid="pref-state-example_interests"
            class="inline-flex items-center rounded-md border border-border bg-background px-2 py-0.5 font-inter text-xs font-medium text-muted-foreground"
          >
            {{ ownerStateLabel }}
          </span>
        </div>
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground">
          Up to {{ maxInterests }} topics (max {{ maxCodeUnits }} characters each). Used only for teaching analogies — kept out of assessments and search.
        </p>
      </div>

      <div v-if="entry.ownerState !== 'unset'" class="flex flex-wrap items-center gap-2">
        <button
          v-if="entry.canDisable"
          type="button"
          data-testid="pref-disable-example_interests"
          :disabled="actionState.pending"
          :aria-expanded="activeStripAction?.kind === 'disable' ? 'true' : 'false'"
          :aria-controls="activeStripAction?.kind === 'disable' ? 'consequence-example-interests' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="openStrip({ kind: 'disable' }, $event)"
        >
          Disable
        </button>

        <button
          v-else-if="entry.ownerState === 'disabled' && currentInterests.length > 0"
          type="button"
          data-testid="pref-reenable-example_interests"
          :disabled="actionState.pending"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
          @click="onReenable"
        >
          Re-enable
        </button>

        <button
          v-if="entry.canClear"
          type="button"
          data-testid="pref-clear-example_interests"
          :disabled="actionState.pending"
          :aria-expanded="activeStripAction?.kind === 'clear' && !activeStripAction.removedTag ? 'true' : 'false'"
          :aria-controls="activeStripAction?.kind === 'clear' && !activeStripAction.removedTag ? 'consequence-example-interests' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_GHOST"
          @click="openStrip({ kind: 'clear' }, $event)"
        >
          Clear
        </button>
      </div>
    </div>

    <div
      v-if="currentInterests.length > 0"
      data-testid="example-interests-list"
      class="flex flex-wrap gap-2"
    >
      <span
        v-for="(tag, idx) in currentInterests"
        :key="`${tag}-${idx}`"
        :data-testid="`interest-tag-${idx}`"
        class="inline-flex min-h-11 max-w-full items-center gap-1 rounded-xl border border-input bg-background py-0 pr-0.5 pl-3 text-[13px] text-foreground"
      >
        <span class="py-2 break-words [overflow-wrap:anywhere]">{{ tag }}</span>
        <button
          type="button"
          :data-testid="`remove-interest-${idx}`"
          :disabled="actionState.pending"
          :aria-label="`Remove ${tag}`"
          :aria-expanded="activeStripAction && ((activeStripAction.kind === 'remove' && activeStripAction.tag === tag) || (activeStripAction.kind === 'clear' && activeStripAction.removedTag === tag)) ? 'true' : 'false'"
          :aria-controls="activeStripAction && ((activeStripAction.kind === 'remove' && activeStripAction.tag === tag) || (activeStripAction.kind === 'clear' && activeStripAction.removedTag === tag)) ? 'consequence-example-interests' : undefined"
          :class="[
            'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none',
            HOW_YOURE_LEARNING_FOCUS_RING,
          ]"
          @click="onRequestRemoveTag(tag, idx, $event)"
        >
          <X class="size-4" aria-hidden="true" />
        </button>
      </span>
    </div>

    <form
      data-testid="example-interests-form"
      class="flex min-w-0 flex-col gap-2"
      @submit.prevent="onSubmitAdd($event)"
    >
      <div class="flex min-w-0 flex-wrap items-start gap-2">
        <div class="flex min-w-0 flex-1 flex-col gap-1 sm:max-w-sm">
          <label for="hyl-example-interest-input" class="sr-only">
            Add example interest
          </label>
          <input
            id="hyl-example-interest-input"
            ref="inputRef"
            v-model="draft"
            data-testid="example-interest-input"
            type="text"
            :disabled="atCap || actionState.pending"
            :aria-invalid="validationError || isOverCharLimit ? 'true' : undefined"
            :aria-describedby="validationError ? 'example-interest-validation-error' : 'example-interest-char-count'"
            :class="HOW_YOURE_LEARNING_TEXT_INPUT"
            placeholder="Add interest (e.g. coffee roasting, orbital mechanics)"
            @input="validationError = null"
          >
          <div class="flex items-center justify-between gap-2">
            <span
              id="example-interest-char-count"
              data-testid="example-interest-char-count"
              class="font-inter text-xs font-medium text-muted-foreground"
            >
              {{ draftCodeUnits }} / {{ maxCodeUnits }}
            </span>
            <span
              v-if="isOverCharLimit"
              class="font-inter text-xs font-medium text-foreground"
            >
              Over {{ maxCodeUnits }}-character limit
            </span>
          </div>
        </div>

        <button
          type="submit"
          data-testid="example-interest-add-btn"
          :disabled="atCap || actionState.pending"
          :aria-expanded="entry.ownerState === 'disabled' ? (activeStripAction?.kind === 'add' ? 'true' : 'false') : undefined"
          :aria-controls="activeStripAction?.kind === 'add' ? 'consequence-example-interests' : undefined"
          :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE"
        >
          {{ actionState.pending && activeStripAction === null ? 'Saving…' : 'Add' }}
        </button>
      </div>

      <p
        v-if="atCap"
        data-testid="example-interest-cap-notice"
        role="status"
        class="font-inter text-xs font-medium text-muted-foreground"
      >
        Limit of {{ maxInterests }} example interests reached. Remove one before adding another.
      </p>

      <div
        v-if="validationError"
        id="example-interest-validation-error"
        role="alert"
        data-testid="example-interest-validation-error"
        class="flex min-w-0 items-start gap-2"
      >
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
        <p class="font-inter text-xs font-medium leading-normal text-foreground break-words [overflow-wrap:anywhere]">
          {{ validationError }}
        </p>
      </div>

      <div
        v-if="inlineSaveError"
        role="alert"
        data-testid="example-interests-error"
        class="flex min-w-0 items-start gap-2"
      >
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
        <p class="font-inter text-xs font-medium leading-normal text-foreground break-words [overflow-wrap:anywhere]">
          {{ inlineSaveError }}
        </p>
      </div>

      <div
        v-if="inlineSaveFeedback"
        role="status"
        aria-live="polite"
        data-testid="example-interests-feedback"
        class="flex min-w-0 flex-col gap-0.5 rounded-r-lg border-l-2 border-[var(--learn-success)] bg-background px-3.5 py-2.5 forced-colors:border-current"
      >
        <p class="text-sm font-medium leading-[1.5] text-foreground break-words [overflow-wrap:anywhere]">
          {{ inlineSaveFeedback.headline }}
        </p>
        <p class="font-inter text-xs font-medium leading-normal text-muted-foreground break-words [overflow-wrap:anywhere]">
          {{ inlineSaveFeedback.body }}
        </p>
      </div>
    </form>

    <InlineConsequenceStrip
      v-if="stripConfig"
      :open="isStripOpen"
      strip-id="consequence-example-interests"
      :tone="stripConfig.tone"
      :headline="stripConfig.headline"
      :consequence="stripConfig.consequence"
      :confirm-label="stripConfig.confirmLabel"
      :confirm-variant="stripConfig.confirmVariant"
      :pending-label="stripConfig.pendingLabel"
      :pending="actionState.pending"
      :error="actionState.error"
      :success-headline="actionState.result ? stripConfig.successHeadline : null"
      :success-body="actionState.result ? stripConfig.successBody : null"
      @confirm="onConfirmStrip"
      @dismiss="dismissStrip({ restoreFocus: true })"
    />
  </section>
</template>
