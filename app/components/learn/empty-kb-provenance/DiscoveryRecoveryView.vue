<script setup lang="ts">
import { computed } from 'vue'
import { Ban, CircleAlert, Clock, Upload } from '@lucide/vue'
import {
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_BTN_PRIMARY,
  EVIDENCE_STRIP_SEG_BTN_ACTIVE,
  EVIDENCE_STRIP_SEG_BTN_BASE,
  EVIDENCE_STRIP_SEG_BTN_INACTIVE,
  EVIDENCE_STRIP_SEG_CONTAINER,
  formatVoidTitle,
  type RecoveryContentModel,
  type RecoveryScenario,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import VoidIntentRow from './VoidIntentRow.vue'

const props = withDefaults(defineProps<{
  intent: VoidIntentState
  intentEditorOpen?: boolean
  intentSavedNotice?: boolean
  scenario: RecoveryScenario
  recovery: RecoveryContentModel
  showScenarioToggle?: boolean
  busy?: boolean
}>(), {
  intentEditorOpen: false,
  intentSavedNotice: false,
  showScenarioToggle: false,
  busy: false,
})

const emit = defineEmits<{
  'update:intentEditorOpen': [open: boolean]
  'update:scenario': [scenario: RecoveryScenario]
  'save-intent': [intent: VoidIntentState]
  'upload-file': []
  'continue-exploratory': []
  'retry-discovery': []
}>()

const voidTitle = computed(() => formatVoidTitle(props.intent.title))
</script>

<template>
  <section
    class="flex min-w-0 flex-col gap-4"
    aria-label="Discovery and source recovery"
    data-testid="empty-kb-stage-recovery"
  >
    <div class="flex min-w-0 flex-col gap-2">
      <h1
        class="font-dm-sans text-2xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]"
        data-testid="empty-kb-void-title"
      >
        {{ voidTitle }}
      </h1>
      <VoidIntentRow
        state-id="recovery"
        :intent="intent"
        :editor-open="intentEditorOpen"
        :saved-notice="intentSavedNotice"
        :busy="busy"
        @update:editor-open="emit('update:intentEditorOpen', $event)"
        @save="emit('save-intent', $event)"
      />
    </div>

    <div
      v-if="showScenarioToggle"
      :class="EVIDENCE_STRIP_SEG_CONTAINER"
      role="group"
      aria-label="Recovery scenario"
    >
      <button
        type="button"
        :aria-pressed="scenario === 'budget' ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          scenario === 'budget' ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="recovery-scenario-budget-btn"
        @click="emit('update:scenario', 'budget')"
      >
        Discovery budget reached
      </button>
      <button
        type="button"
        :aria-pressed="scenario === 'timeout' ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          scenario === 'timeout' ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="recovery-scenario-timeout-btn"
        @click="emit('update:scenario', 'timeout')"
      >
        Search timed out
      </button>
      <button
        type="button"
        :aria-pressed="scenario === 'rights' ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          scenario === 'rights' ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="recovery-scenario-rights-btn"
        @click="emit('update:scenario', 'rights')"
      >
        Accepted source removed
      </button>
    </div>

    <!-- Budget Cap Reached Recovery -->
    <div v-if="scenario === 'budget'" class="flex min-w-0 flex-col gap-4" data-testid="recovery-panel-budget">
      <div
        role="status"
        class="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5"
        data-testid="provenance-primary-surface"
      >
        <span class="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
          <CircleAlert class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>Discovery paused · web search budget reached</span>
        </span>
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          Exploratory study stays open
        </span>
      </div>

      <div class="rounded-xl border border-border bg-card p-[18px]">
        <div class="flex min-w-0 flex-col gap-3">
          <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
            Keep learning without waiting on search
          </h2>
          <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            Budds checked open databases and reached the web discovery limit for now. Add your own PDF, notes, or link to verify facts immediately—or keep exploring with clearly labelled model bridges (not source-checked).
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_PRIMARY"
              data-testid="recovery-budget-upload-btn"
              @click="emit('upload-file')"
            >
              <Upload class="size-4 shrink-0" aria-hidden="true" />
              <span>Add your own source</span>
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_OUTLINE"
              data-testid="recovery-budget-exploratory-btn"
              @click="emit('continue-exploratory')"
            >
              Continue exploratory study
            </button>
            <button
              type="button"
              :disabled="busy"
              :class="EVIDENCE_STRIP_BTN_GHOST"
              data-testid="recovery-budget-retry-btn"
              @click="emit('retry-discovery')"
            >
              <Clock class="size-4 shrink-0" aria-hidden="true" />
              <span>Retry open libraries later</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Timeout / Offline Recovery -->
    <div v-else-if="scenario === 'timeout'" class="flex min-w-0 flex-col gap-4" data-testid="recovery-panel-timeout">
      <div
        role="status"
        class="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5"
        data-testid="provenance-primary-surface"
      >
        <span class="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
          <CircleAlert class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>Search timed out · connection interrupted</span>
        </span>
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          Exploratory study stays open
        </span>
      </div>

      <div class="rounded-xl border border-border bg-card p-[18px]">
        <div class="flex min-w-0 flex-col gap-3">
          <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
            Continue while source search reconnects
          </h2>
          <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            Source discovery timed out or could not reach open libraries. You can attach your own PDF or notes right away, retry discovery, or keep exploring with clearly labelled model bridges (not source-checked, never awards mastery).
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_PRIMARY"
              data-testid="recovery-timeout-upload-btn"
              @click="emit('upload-file')"
            >
              <Upload class="size-4 shrink-0" aria-hidden="true" />
              <span>Add your own source</span>
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_OUTLINE"
              data-testid="recovery-timeout-exploratory-btn"
              @click="emit('continue-exploratory')"
            >
              Continue exploratory study (not source-checked)
            </button>
            <button
              type="button"
              :disabled="busy"
              :class="EVIDENCE_STRIP_BTN_GHOST"
              data-testid="recovery-timeout-retry-btn"
              @click="emit('retry-discovery')"
            >
              <Clock class="size-4 shrink-0" aria-hidden="true" />
              <span>Retry discovery</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Rights Revoked / Accepted Source Removed Recovery -->
    <div v-else class="flex min-w-0 flex-col gap-4" data-testid="recovery-panel-rights">
      <div
        role="alert"
        class="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-error)] bg-card px-3.5 py-2.5"
        data-testid="provenance-primary-surface"
      >
        <span class="inline-flex min-w-0 items-center gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
          <Ban class="size-4 shrink-0 text-[var(--learn-error)]" aria-hidden="true" />
          <span>1 accepted source removed · checks excluded</span>
        </span>
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
          {{ recovery.removedSourceName }}
        </span>
      </div>

      <div class="rounded-xl border border-border bg-card p-[18px]">
        <div class="flex min-w-0 flex-col gap-3">
          <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
            Replace the withdrawn source to resume checks
          </h2>
          <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
            {{ recovery.removedSourceName }} is no longer available due to a rights or retention change. Checks that depended on it are excluded until you attach a replacement source, while your notes and exploratory study stay available.
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_PRIMARY"
              data-testid="recovery-rights-upload-btn"
              @click="emit('upload-file')"
            >
              <Upload class="size-4 shrink-0" aria-hidden="true" />
              <span>Attach replacement source</span>
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_OUTLINE"
              data-testid="recovery-rights-exploratory-btn"
              @click="emit('continue-exploratory')"
            >
              Continue exploratory study (not source-checked)
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
