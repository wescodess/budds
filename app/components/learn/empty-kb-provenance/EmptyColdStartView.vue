<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { ArrowRight, Folder, Library, Upload, X } from '@lucide/vue'
import {
  EMPTY_KB_FAMILIARITY_OPTIONS,
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_ICON,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_BTN_PRIMARY,
  EVIDENCE_STRIP_CHOICE_CHIP_BASE,
  EVIDENCE_STRIP_CHOICE_CHIP_SELECTED,
  EVIDENCE_STRIP_CHOICE_CHIP_UNSELECTED,
  EVIDENCE_STRIP_INPUT,
  EVIDENCE_STRIP_SEG_BTN_ACTIVE,
  EVIDENCE_STRIP_SEG_BTN_BASE,
  EVIDENCE_STRIP_SEG_BTN_INACTIVE,
  EVIDENCE_STRIP_SEG_CONTAINER,
  type EmptyKbEntryMode,
  type EmptyKbFamiliarity,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'

const props = withDefaults(defineProps<{
  entryMode: EmptyKbEntryMode
  intent: VoidIntentState
  uploadDrawerOpen?: boolean
  busy?: boolean
}>(), {
  uploadDrawerOpen: false,
  busy: false,
})

const emit = defineEmits<{
  'update:entryMode': [mode: EmptyKbEntryMode]
  'update:intent': [intent: VoidIntentState]
  'update:uploadDrawerOpen': [open: boolean]
  'start-discovery': []
  'upload-file': []
  'link-folder': []
}>()

const addFileToggleRef = ref<HTMLButtonElement | null>(null)
const uploadDrawerRef = ref<HTMLElement | null>(null)

watch(
  () => props.uploadDrawerOpen,
  (open, prevOpen) => {
    if (prevOpen === true && !open) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (active && uploadDrawerRef.value?.contains(active)) {
        void nextTick(() => {
          addFileToggleRef.value?.focus()
        })
      }
    }
  },
)

function updateTitle(value: string) {
  emit('update:intent', { ...props.intent, title: value })
}

function updateFamiliarity(familiarity: EmptyKbFamiliarity) {
  emit('update:intent', { ...props.intent, familiarity })
}

function updateFocus(value: string) {
  emit('update:intent', { ...props.intent, focus: value })
}

function submitDiscovery() {
  if (props.busy || !props.intent.title.trim()) return
  emit('start-discovery')
}
</script>

<template>
  <section
    class="flex min-w-0 flex-col gap-4"
    aria-label="Folderless cold-start study workspace"
    data-testid="empty-kb-stage-empty"
  >
    <div
      class="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5"
      data-tone="neutral"
      data-testid="provenance-primary-surface"
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <span class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          <Library class="size-4 shrink-0" aria-hidden="true" />
          <span>0 study sources</span>
        </span>
        <span class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          Folder optional
        </span>
      </div>

      <button
        ref="addFileToggleRef"
        type="button"
        :class="EVIDENCE_STRIP_BTN_GHOST"
        :aria-expanded="uploadDrawerOpen ? 'true' : 'false'"
        aria-controls="empty-kb-upload-drawer"
        data-testid="empty-kb-add-file-toggle"
        @click="emit('update:uploadDrawerOpen', !uploadDrawerOpen)"
      >
        <Upload class="size-4 shrink-0" aria-hidden="true" />
        <span>Add file</span>
      </button>
    </div>

    <div
      v-if="uploadDrawerOpen"
      id="empty-kb-upload-drawer"
      ref="uploadDrawerRef"
      class="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="empty-kb-upload-drawer"
    >
      <div class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
        <span class="min-w-0 flex-1 text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">Optional: add your own material</span>
        <button
          type="button"
          :class="['shrink-0', EVIDENCE_STRIP_BTN_ICON]"
          aria-label="Close file panel"
          data-testid="empty-kb-upload-drawer-close"
          @click="emit('update:uploadDrawerOpen', false)"
        >
          <X class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>
      <p class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
        You don't need a folder to start. Upload a PDF, slide deck, or notes anytime to ground lessons in your own coursework.
      </p>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          :class="EVIDENCE_STRIP_BTN_OUTLINE"
          data-testid="empty-kb-upload-file-btn"
          @click="emit('upload-file')"
        >
          <Upload class="size-4 shrink-0" aria-hidden="true" />
          <span>Upload file</span>
        </button>
        <button
          type="button"
          :class="EVIDENCE_STRIP_BTN_GHOST"
          data-testid="empty-kb-link-folder-btn"
          @click="emit('link-folder')"
        >
          <Folder class="size-4 shrink-0" aria-hidden="true" />
          <span>Link folder later</span>
        </button>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-2 pt-1.5">
      <h1 class="font-dm-sans text-2xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]">
        What would you like to learn today?
      </h1>
      <p class="text-sm font-normal leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">
        Start right away with any topic, or answer two quick scoping questions that stay visible and editable as your Void intent.
      </p>
    </div>

    <div
      :class="EVIDENCE_STRIP_SEG_CONTAINER"
      role="group"
      aria-label="Entry path"
    >
      <button
        type="button"
        :aria-pressed="entryMode === 'direct' ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          entryMode === 'direct' ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="empty-kb-entry-direct"
        @click="emit('update:entryMode', 'direct')"
      >
        Start right away
      </button>
      <button
        type="button"
        :aria-pressed="entryMode === 'scope' ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          entryMode === 'scope' ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="empty-kb-entry-scope"
        @click="emit('update:entryMode', 'scope')"
      >
        Help me scope this
      </button>
    </div>

    <form
      class="rounded-xl border border-border bg-card p-[18px]"
      @submit.prevent="submitDiscovery"
    >
      <div class="flex min-w-0 flex-col gap-4">
        <label class="flex min-w-0 flex-col gap-1.5">
          <span class="text-sm font-medium leading-[1.6] text-foreground">Topic or goal</span>
          <input
            type="text"
            :value="intent.title"
            :class="EVIDENCE_STRIP_INPUT"
            placeholder="e.g., How CRISPR-Cas9 targets DNA"
            data-testid="empty-kb-topic-input"
            @input="updateTitle(($event.target as HTMLInputElement).value)"
          >
        </label>

        <div
          v-if="entryMode === 'scope'"
          class="flex min-w-0 flex-col gap-3 border-t border-border pt-3"
          data-testid="empty-kb-scope-panel"
        >
          <div class="flex min-w-0 flex-col gap-2">
            <span class="text-sm font-medium leading-[1.6] text-foreground">Current familiarity</span>
            <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Current familiarity">
              <button
                v-for="option in EMPTY_KB_FAMILIARITY_OPTIONS"
                :key="option"
                type="button"
                :aria-pressed="intent.familiarity === option ? 'true' : 'false'"
                :class="[
                  EVIDENCE_STRIP_CHOICE_CHIP_BASE,
                  intent.familiarity === option
                    ? EVIDENCE_STRIP_CHOICE_CHIP_SELECTED
                    : EVIDENCE_STRIP_CHOICE_CHIP_UNSELECTED,
                ]"
                :data-testid="`empty-kb-fam-${option.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`"
                @click="updateFamiliarity(option)"
              >
                {{ option }}
              </button>
            </div>
          </div>

          <label class="flex min-w-0 flex-col gap-1.5">
            <span class="text-sm font-medium leading-[1.6] text-foreground">Specific question or focus (optional)</span>
            <input
              type="text"
              :value="intent.focus"
              :class="EVIDENCE_STRIP_INPUT"
              placeholder="e.g., Why does Cas9 need a PAM sequence?"
              data-testid="empty-kb-focus-input"
              @input="updateFocus(($event.target as HTMLInputElement).value)"
            >
          </label>

          <p class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            Saved as your Void intent across discovery, lessons, and recovery. Edit it anytime.
          </p>
        </div>

        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            Budds checks open libraries before web search
          </span>
          <button
            type="submit"
            :disabled="busy || !intent.title.trim()"
            :class="EVIDENCE_STRIP_BTN_PRIMARY"
            data-testid="empty-kb-start-discovery-btn"
          >
            <span>Find sources &amp; start</span>
            <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  </section>
</template>
