<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Plus,
  Upload,
  X,
} from '@lucide/vue'
import {
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_ICON,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_BTN_PRIMARY,
  EVIDENCE_STRIP_FOCUS_RING,
  EVIDENCE_STRIP_TEXTAREA,
  canPromoteSourceToT0,
  formatCountLabel,
  formatVoidTitle,
  type ExploratoryPracticeModel,
  type LessonSourceItem,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import VoidIntentRow from './VoidIntentRow.vue'

const props = withDefaults(defineProps<{
  intent: VoidIntentState
  intentEditorOpen?: boolean
  intentSavedNotice?: boolean
  candidateSource: LessonSourceItem | null
  candidatePromoted?: boolean
  acceptedSourceCount?: number
  masteryMeasurementAllowed?: boolean
  sourceTrayOpen?: boolean
  practice: ExploratoryPracticeModel
  reflection: string
  reflectionSaved?: boolean
  reflectionRedacted?: boolean
  allowUndoPreview?: boolean
  busy?: boolean
  resetEpoch?: number
}>(), {
  intentEditorOpen: false,
  intentSavedNotice: false,
  candidatePromoted: false,
  acceptedSourceCount: 0,
  masteryMeasurementAllowed: false,
  sourceTrayOpen: false,
  reflectionSaved: false,
  reflectionRedacted: false,
  allowUndoPreview: true,
  busy: false,
  resetEpoch: 0,
})

const emit = defineEmits<{
  'update:intentEditorOpen': [open: boolean]
  'update:sourceTrayOpen': [open: boolean]
  'update:reflection': [value: string]
  'save-intent': [intent: VoidIntentState]
  'promote-source': [sourceId: string]
  'undo-promote-source': [sourceId: string]
  'save-reflection': []
  'upload-file': []
}>()

const voidTitle = computed(() => formatVoidTitle(props.intent.title))
const canAcceptCandidate = computed(() =>
  Boolean(props.candidateSource && !props.candidatePromoted && canPromoteSourceToT0(props.candidateSource.tier)),
)

const rootSectionRef = ref<HTMLElement | null>(null)
const statusStripRef = ref<HTMLElement | null>(null)
const inspectSourcesBtnRef = ref<HTMLButtonElement | null>(null)
const sourceTrayRef = ref<HTMLElement | null>(null)
const pendingFocusRestore = ref<{
  kind: 'strip-promote' | 'strip-undo' | 'tray-promote' | 'tray-undo'
  sourceId: string
  baselineAcceptedCount: number
  triggerEl: HTMLElement | null
} | null>(null)

watch(
  () => props.candidateSource,
  (candidate, prevCandidate) => {
    if (prevCandidate && !candidate && props.sourceTrayOpen) {
      emit('update:sourceTrayOpen', false)
    }
  },
)

watch(
  () => props.sourceTrayOpen && Boolean(props.candidateSource),
  (trayVisible, prevTrayVisible) => {
    if (prevTrayVisible === true && !trayVisible) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (active && sourceTrayRef.value?.contains(active)) {
        void nextTick(() => {
          ;(inspectSourcesBtnRef.value ?? statusStripRef.value)?.focus()
        })
      }
    }
  },
)

function isFocusInsideIntentEditor(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body) return false
  return Boolean(active.closest('[data-testid="void-intent-editor"], [data-testid^="void-intent-editor-"]'))
}

function shouldRestoreFocusAfterReplacement(triggerEl: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  if (isFocusInsideIntentEditor()) return false
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body || active === document.documentElement || !active.isConnected) {
    return true
  }
  if (triggerEl && (active === triggerEl || triggerEl.contains(active))) {
    return true
  }
  return false
}

watch(
  () => [props.candidatePromoted, props.acceptedSourceCount, props.candidateSource?.id ?? null, props.busy] as const,
  ([promoted, acceptedCount, currentCandidateId, busy]) => {
    const pending = pendingFocusRestore.value
    if (!pending || busy) return
    const targetDisappeared = currentCandidateId !== pending.sourceId
    const isPromotedOrPersisted = promoted || acceptedCount > pending.baselineAcceptedCount || targetDisappeared
    if ((pending.kind === 'strip-promote' || pending.kind === 'tray-promote') && !isPromotedOrPersisted) return
    if ((pending.kind === 'strip-undo' || pending.kind === 'tray-undo') && promoted && !targetDisappeared) return

    pendingFocusRestore.value = null
    if (!shouldRestoreFocusAfterReplacement(pending.triggerEl)) return
    const capturedResetEpoch = props.resetEpoch
    void nextTick(() => {
      if (props.resetEpoch !== capturedResetEpoch) return
      if (!shouldRestoreFocusAfterReplacement(pending.triggerEl)) return
      const root = rootSectionRef.value
      const selectors = targetDisappeared && acceptedCount <= pending.baselineAcceptedCount
        ? ['[data-testid="not-measurable-upload-primary-btn"]', '[data-testid="not-measurable-inspect-sources-btn"]']
        : pending.kind === 'strip-promote'
          ? ['[data-testid="not-measurable-undo-btn"]', '[data-testid="not-measurable-inspect-sources-btn"]']
          : pending.kind === 'strip-undo'
            ? ['[data-testid="not-measurable-accept-btn"]', '[data-testid="not-measurable-inspect-sources-btn"]']
            : pending.kind === 'tray-promote'
              ? ['[data-testid="not-measurable-tray-undo-btn"]', '[data-testid="not-measurable-tray-close"]', '[data-testid="not-measurable-inspect-sources-btn"]']
              : ['[data-testid="not-measurable-tray-accept-btn"]', '[data-testid="not-measurable-inspect-sources-btn"]']

      for (const selector of selectors) {
        const el = root?.querySelector<HTMLElement>(selector)
        if (el) {
          el.focus()
          return
        }
      }
      ;(inspectSourcesBtnRef.value ?? statusStripRef.value)?.focus()
    })
  },
)

watch(
  () => props.resetEpoch,
  () => {
    pendingFocusRestore.value = null
  },
  { flush: 'sync' },
)

watch(
  () => props.busy,
  (busy, prevBusy) => {
    if (prevBusy === true && !busy) {
      pendingFocusRestore.value = null
    }
  },
)

function requestPromoteCandidate(sourceId: string, origin: 'strip' | 'tray', event?: Event) {
  pendingFocusRestore.value = {
    kind: origin === 'strip' ? 'strip-promote' : 'tray-promote',
    sourceId,
    baselineAcceptedCount: props.acceptedSourceCount,
    triggerEl: (event?.currentTarget as HTMLElement | null) ?? null,
  }
  emit('promote-source', sourceId)
}

function requestUndoCandidate(sourceId: string, origin: 'strip' | 'tray', event?: Event) {
  pendingFocusRestore.value = {
    kind: origin === 'strip' ? 'strip-undo' : 'tray-undo',
    sourceId,
    baselineAcceptedCount: props.acceptedSourceCount,
    triggerEl: (event?.currentTarget as HTMLElement | null) ?? null,
  }
  emit('undo-promote-source', sourceId)
}
</script>

<template>
  <section
    ref="rootSectionRef"
    class="flex min-w-0 flex-col gap-4"
    aria-label="Not yet measurable exploratory practice"
    data-testid="empty-kb-stage-not-measurable"
  >
    <div class="flex min-w-0 flex-col gap-2">
      <h1
        class="font-dm-sans text-2xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]"
        data-testid="empty-kb-void-title"
      >
        {{ voidTitle }}
      </h1>
      <VoidIntentRow
        state-id="not-measurable"
        :intent="intent"
        :editor-open="intentEditorOpen"
        :saved-notice="intentSavedNotice"
        :busy="busy"
        @update:editor-open="emit('update:intentEditorOpen', $event)"
        @save="emit('save-intent', $event)"
      />
    </div>

    <!-- Top Status Strip: Attention (0 accepted sources) vs Success (>=1 accepted sources) -->
    <div
      v-if="acceptedSourceCount === 0"
      ref="statusStripRef"
      tabindex="-1"
      role="status"
      :class="['flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5', EVIDENCE_STRIP_FOCUS_RING]"
      data-testid="provenance-primary-surface"
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <span
          class="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium leading-[1.6] text-foreground"
          data-testid="not-measurable-status-text"
        >
          <CircleAlert class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>Not yet measurable · 0 accepted sources</span>
        </span>
      </div>

      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <button
          v-if="candidateSource"
          ref="inspectSourcesBtnRef"
          type="button"
          :class="EVIDENCE_STRIP_BTN_OUTLINE"
          :aria-expanded="sourceTrayOpen ? 'true' : 'false'"
          aria-controls="not-measurable-source-panel"
          data-testid="not-measurable-inspect-sources-btn"
          @click="emit('update:sourceTrayOpen', !sourceTrayOpen)"
        >
          <span>Inspect sources</span>
          <ChevronUp v-if="sourceTrayOpen" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>

        <button
          v-if="canAcceptCandidate && candidateSource"
          type="button"
          :disabled="busy"
          :class="EVIDENCE_STRIP_BTN_PRIMARY"
          data-testid="not-measurable-accept-btn"
          @click="requestPromoteCandidate(candidateSource.id, 'strip', $event)"
        >
          Accept into study sources
        </button>
        <button
          v-else
          type="button"
          :class="EVIDENCE_STRIP_BTN_PRIMARY"
          data-testid="not-measurable-upload-primary-btn"
          @click="emit('upload-file')"
        >
          <Upload class="size-4 shrink-0" aria-hidden="true" />
          <span>Upload a file</span>
        </button>
      </div>
    </div>

    <div
      v-else
      ref="statusStripRef"
      tabindex="-1"
      role="status"
      :class="['flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-success)] bg-card px-3.5 py-2.5', EVIDENCE_STRIP_FOCUS_RING]"
      data-testid="provenance-primary-surface"
    >
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <span
          class="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium leading-[1.6] text-foreground"
          data-testid="not-measurable-ready-text"
        >
          <CheckCircle2 class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
          <span>
            {{ formatCountLabel(acceptedSourceCount, 'accepted source') }} · {{ masteryMeasurementAllowed ? 'ready for grounded checks' : 'not yet measurable until verified evidence loads' }}
          </span>
        </span>
      </div>

      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <button
          v-if="candidateSource"
          ref="inspectSourcesBtnRef"
          type="button"
          :class="EVIDENCE_STRIP_BTN_OUTLINE"
          :aria-expanded="sourceTrayOpen ? 'true' : 'false'"
          aria-controls="not-measurable-source-panel"
          data-testid="not-measurable-inspect-sources-btn"
          @click="emit('update:sourceTrayOpen', !sourceTrayOpen)"
        >
          <span>Inspect sources</span>
          <ChevronUp v-if="sourceTrayOpen" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>

        <button
          v-if="allowUndoPreview && candidatePromoted && candidateSource"
          type="button"
          :disabled="busy"
          :class="EVIDENCE_STRIP_BTN_GHOST"
          data-testid="not-measurable-undo-btn"
          @click="requestUndoCandidate(candidateSource.id, 'strip', $event)"
        >
          Undo preview
        </button>
      </div>
    </div>

    <!-- Pending Candidate Source Tray -->
    <div
      v-if="sourceTrayOpen && candidateSource"
      id="not-measurable-source-panel"
      ref="sourceTrayRef"
      class="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid="not-measurable-source-tray"
    >
      <div class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
        <span class="min-w-0 flex-1 text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">Pending candidate source</span>
        <button
          type="button"
          :class="['shrink-0', EVIDENCE_STRIP_BTN_ICON]"
          aria-label="Close pending source tray"
          data-testid="not-measurable-tray-close"
          @click="emit('update:sourceTrayOpen', false)"
        >
          <X class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <div
        v-if="!candidatePromoted"
        class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2"
        data-testid="not-measurable-tray-pending-row"
      >
        <div class="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
          <div class="flex min-w-0 items-start gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
            <span
              class="inline-flex min-h-[26px] min-w-[28px] shrink-0 items-center justify-center rounded-lg border border-input bg-background px-2 font-inter text-xs font-medium leading-none text-foreground"
              aria-hidden="true"
            >
              {{ candidateSource.citationLabel }}
            </span>
            <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">{{ candidateSource.title }}</span>
          </div>
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
            {{ candidateSource.statusNote }}
          </span>
        </div>

        <button
          v-if="canAcceptCandidate"
          type="button"
          :disabled="busy"
          :class="EVIDENCE_STRIP_BTN_OUTLINE"
          data-testid="not-measurable-tray-accept-btn"
          @click="requestPromoteCandidate(candidateSource.id, 'tray', $event)"
        >
          <Plus class="size-4 shrink-0" aria-hidden="true" />
          <span>Accept into study sources</span>
        </button>
      </div>

      <div
        v-else
        class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2"
        data-testid="not-measurable-tray-accepted-row"
      >
        <div class="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
          <div class="flex min-w-0 items-start gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
            <span
              class="inline-flex min-h-[26px] min-w-[28px] shrink-0 items-center justify-center rounded-lg bg-primary px-[7px] font-inter text-xs font-semibold leading-none text-primary-foreground"
              aria-hidden="true"
            >
              [{{ Math.max(1, acceptedSourceCount) }}]
            </span>
            <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">{{ candidateSource.title }}</span>
          </div>
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
            {{ masteryMeasurementAllowed ? 'Accepted study source · grounded checks enabled' : 'Accepted study source · not yet measurable until verified evidence loads' }}
          </span>
        </div>

        <button
          v-if="allowUndoPreview"
          type="button"
          :disabled="busy"
          :class="EVIDENCE_STRIP_BTN_GHOST"
          data-testid="not-measurable-tray-undo-btn"
          @click="requestUndoCandidate(candidateSource.id, 'tray', $event)"
        >
          Undo
        </button>
      </div>
    </div>

    <!-- Exploratory Practice (Ungraded) -->
    <div class="rounded-xl border border-border bg-card p-[18px]">
      <div class="flex min-w-0 flex-col gap-3">
        <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
          {{ practice.heading }}
        </h2>
        <p class="text-sm font-normal leading-[1.6] text-muted-foreground [overflow-wrap:anywhere]">
          {{ practice.description }}
        </p>

        <label
          for="empty-kb-exploratory-response"
          class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]"
        >
          {{ practice.prompt }}
        </label>
        <div
          v-if="reflectionRedacted"
          role="status"
          data-testid="not-measurable-reflection-redacted"
          class="flex min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-background px-3.5 py-2.5 text-sm font-medium text-foreground"
        >
          <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span class="min-w-0 [overflow-wrap:anywhere]">Your saved exploratory reflection is hidden while an assessment is open. Finish your check to view or edit it.</span>
        </div>

        <textarea
          id="empty-kb-exploratory-response"
          :value="reflection"
          :disabled="reflectionRedacted"
          :class="EVIDENCE_STRIP_TEXTAREA"
          :placeholder="reflectionRedacted ? 'Hidden while an assessment is open…' : practice.placeholder"
          data-testid="not-measurable-reflection-input"
          @input="emit('update:reflection', ($event.target as HTMLTextAreaElement).value)"
        />

        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            :disabled="busy || reflectionRedacted"
            :class="EVIDENCE_STRIP_BTN_OUTLINE"
            data-testid="not-measurable-save-reflection-btn"
            @click="emit('save-reflection')"
          >
            Save ungraded reflection
          </button>
          <button
            type="button"
            :class="EVIDENCE_STRIP_BTN_GHOST"
            data-testid="not-measurable-upload-file-btn"
            @click="emit('upload-file')"
          >
            <Upload class="size-4 shrink-0" aria-hidden="true" />
            <span>Upload a file instead</span>
          </button>
        </div>

        <div
          v-if="reflectionSaved"
          role="status"
          data-tone="neutral"
          class="flex flex-col gap-2 rounded-r-lg border-l-2 border-l-input [border-left-style:dashed] bg-secondary px-3.5 py-3"
          data-testid="not-measurable-reflection-saved"
        >
          <span class="font-inter text-xs font-medium leading-[1.5] text-foreground">
            {{ practice.savedLabel }}
          </span>
          <p class="text-sm font-normal leading-[1.6] text-foreground">
            {{ practice.savedBody }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
