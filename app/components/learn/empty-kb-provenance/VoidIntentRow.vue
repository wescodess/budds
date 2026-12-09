<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Compass, Pencil, X } from '@lucide/vue'
import {
  EMPTY_KB_FAMILIARITY_OPTIONS,
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_ICON,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_CHOICE_CHIP_BASE,
  EVIDENCE_STRIP_CHOICE_CHIP_SELECTED,
  EVIDENCE_STRIP_CHOICE_CHIP_UNSELECTED,
  EVIDENCE_STRIP_INPUT,
  formatVoidFocusLine,
  type EmptyKbFamiliarity,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'

const props = withDefaults(defineProps<{
  stateId: string
  intent: VoidIntentState
  editorOpen?: boolean
  savedNotice?: boolean
  busy?: boolean
}>(), {
  editorOpen: false,
  savedNotice: false,
  busy: false,
})

const emit = defineEmits<{
  'update:editorOpen': [open: boolean]
  'save': [intent: VoidIntentState]
}>()

const draftFamiliarity = ref<EmptyKbFamiliarity>(props.intent.familiarity)
const draftFocus = ref<string>(props.intent.focus)
const editTriggerRef = ref<HTMLButtonElement | null>(null)
const focusInputRef = ref<HTMLInputElement | null>(null)

const editorId = computed(() => `c3-intent-editor-${props.stateId}`)
const focusLine = computed(() => formatVoidFocusLine(props.intent.focus))

watch(
  () => props.editorOpen,
  (open, prevOpen) => {
    if (open) {
      draftFamiliarity.value = props.intent.familiarity
      draftFocus.value = props.intent.focus
      if (prevOpen === false) {
        void nextTick(() => {
          focusInputRef.value?.focus()
        })
      }
    }
    else if (prevOpen === true) {
      void nextTick(() => {
        editTriggerRef.value?.focus()
      })
    }
  },
  { immediate: true },
)

watch(
  () => [props.intent.familiarity, props.intent.focus] as const,
  ([familiarity, focus]) => {
    if (!props.editorOpen) {
      draftFamiliarity.value = familiarity
      draftFocus.value = focus
    }
  },
)

function openEditor() {
  draftFamiliarity.value = props.intent.familiarity
  draftFocus.value = props.intent.focus
  emit('update:editorOpen', true)
}

function cancelEditor() {
  if (props.busy) return
  emit('update:editorOpen', false)
}

function submitEditor() {
  if (props.busy) return
  emit('save', {
    title: props.intent.title,
    familiarity: draftFamiliarity.value,
    focus: draftFocus.value.trim(),
  })
}
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-2.5"
    :data-testid="`void-intent-row-${stateId}`"
  >
    <div
      v-if="!editorOpen"
      class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border pt-0.5 pb-2.5"
      :data-testid="`void-intent-display-${stateId}`"
    >
      <div class="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
        <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span class="inline-flex shrink-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
            <Compass class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Void intent</span>
          </span>
          <span class="font-inter text-xs text-muted-foreground" aria-hidden="true">·</span>
          <span
            class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
            data-testid="void-intent-familiarity"
          >
            {{ intent.familiarity }}
          </span>
        </div>
        <span
          class="min-w-0 font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
          data-testid="void-intent-focus"
        >
          {{ focusLine }}
        </span>
      </div>

      <div class="inline-flex shrink-0 items-center gap-2">
        <span
          v-if="savedNotice"
          role="status"
          data-tone="neutral"
          data-testid="void-intent-saved"
          class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground"
        >
          Saved
        </span>
        <button
          ref="editTriggerRef"
          type="button"
          :class="EVIDENCE_STRIP_BTN_GHOST"
          :aria-expanded="editorOpen ? 'true' : 'false'"
          :aria-controls="editorId"
          data-testid="void-intent-edit-btn"
          @click="openEditor"
        >
          <Pencil class="size-4 shrink-0" aria-hidden="true" />
          <span>Edit intent</span>
        </button>
      </div>
    </div>

    <form
      v-else
      :id="editorId"
      class="rounded-xl border border-border bg-card px-4 py-3.5"
      data-testid="void-intent-editor"
      @submit.prevent="submitEditor"
    >
      <div class="flex min-w-0 flex-col gap-3">
        <div class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
          <span class="min-w-0 flex-1 text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">Edit Void intent</span>
          <button
            type="button"
            :disabled="busy"
            :class="['shrink-0', EVIDENCE_STRIP_BTN_ICON]"
            aria-label="Close intent editor"
            data-testid="void-intent-close-btn"
            @click="cancelEditor"
          >
            <X class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <div class="flex min-w-0 flex-col gap-2">
          <span class="font-inter text-xs font-medium leading-[1.5] text-foreground">Current familiarity</span>
          <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Current familiarity">
            <button
              v-for="option in EMPTY_KB_FAMILIARITY_OPTIONS"
              :key="option"
              type="button"
              :aria-pressed="draftFamiliarity === option ? 'true' : 'false'"
              :class="[
                EVIDENCE_STRIP_CHOICE_CHIP_BASE,
                draftFamiliarity === option
                  ? EVIDENCE_STRIP_CHOICE_CHIP_SELECTED
                  : EVIDENCE_STRIP_CHOICE_CHIP_UNSELECTED,
              ]"
              :data-testid="`void-intent-fam-${option.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`"
              @click="draftFamiliarity = option"
            >
              {{ option }}
            </button>
          </div>
        </div>

        <label class="flex min-w-0 flex-col gap-1.5">
          <span class="font-inter text-xs font-medium leading-[1.5] text-foreground">Specific focus or question (optional)</span>
          <input
            ref="focusInputRef"
            v-model="draftFocus"
            type="text"
            :class="EVIDENCE_STRIP_INPUT"
            placeholder="e.g., Why does Cas9 need a PAM sequence?"
            data-testid="void-intent-focus-input"
          >
        </label>

        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="submit"
            :disabled="busy"
            :class="EVIDENCE_STRIP_BTN_OUTLINE"
            data-testid="void-intent-save-btn"
          >
            Save intent
          </button>
          <button
            type="button"
            :disabled="busy"
            :class="EVIDENCE_STRIP_BTN_GHOST"
            data-testid="void-intent-cancel-btn"
            @click="cancelEditor"
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  </div>
</template>
