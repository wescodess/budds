<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { CheckCircle2, CircleAlert, CircleDot, Lightbulb, LoaderCircle, Pause } from '@lucide/vue'
import {
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_BTN_PRIMARY,
  EVIDENCE_STRIP_SEG_BTN_ACTIVE,
  EVIDENCE_STRIP_SEG_BTN_BASE,
  EVIDENCE_STRIP_SEG_BTN_INACTIVE,
  EVIDENCE_STRIP_SEG_CONTAINER,
  formatVoidTitle,
  validateRenderableT2Block,
  type DiscoveryLaneState,
  type DiscoveryPhase,
  type T2TeachingBlock,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import VoidIntentRow from './VoidIntentRow.vue'

const props = withDefaults(defineProps<{
  intent: VoidIntentState
  intentEditorOpen?: boolean
  intentSavedNotice?: boolean
  discoveryPhase: DiscoveryPhase
  autoOpenPaused?: boolean
  reducedMotion?: boolean
  lanes: readonly DiscoveryLaneState[]
  exploratoryBridge: T2TeachingBlock | null
  showPhaseToggle?: boolean
  busy?: boolean
}>(), {
  intentEditorOpen: false,
  intentSavedNotice: false,
  autoOpenPaused: false,
  reducedMotion: false,
  showPhaseToggle: false,
  busy: false,
})

const emit = defineEmits<{
  'update:intentEditorOpen': [open: boolean]
  'save-intent': [intent: VoidIntentState]
  'select-phase': [phase: DiscoveryPhase]
  'toggle-pause-auto-open': []
  'pause-and-hide': []
  'open-overview-now': []
  'continue-to-lesson': []
}>()

const voidTitle = computed(() => formatVoidTitle(props.intent.title))
const isAutoOpened = computed(() => props.discoveryPhase === 'auto-opened')
const bridgeValidation = computed(() => validateRenderableT2Block(props.exploratoryBridge))
const showBridge = computed(() => isAutoOpened.value && props.exploratoryBridge !== null && bridgeValidation.value.ok)
const rootSectionRef = ref<HTMLElement | null>(null)
const footerRef = ref<HTMLElement | null>(null)

watch(
  isAutoOpened,
  (autoOpened, prevAutoOpened) => {
    if (prevAutoOpened === undefined || autoOpened === prevAutoOpened) return
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (!active || !footerRef.value?.contains(active)) return

    const activeTestId = active.getAttribute('data-testid')
    void nextTick(() => {
      const root = rootSectionRef.value
      const selectors = activeTestId === 'discovery-continue-lesson-btn'
        ? ['[data-testid="discovery-continue-lesson-btn"]']
        : autoOpened
          ? ['[data-testid="discovery-pause-and-hide-btn"]', '[data-testid="discovery-continue-lesson-btn"]']
          : ['[data-testid="discovery-pause-toggle-btn"]', '[data-testid="discovery-open-overview-now-btn"]', '[data-testid="discovery-continue-lesson-btn"]']

      for (const selector of selectors) {
        const el = root?.querySelector<HTMLElement>(selector)
        if (el) {
          el.focus()
          return
        }
      }
    })
  },
)

const discoveryHeadline = computed(() => {
  if (isAutoOpened.value) {
    return showBridge.value
      ? 'Still finding sources · exploratory overview open below'
      : 'Still finding sources'
  }
  if (props.autoOpenPaused) {
    return 'Running budgeted source discovery · waiting for sources'
  }
  return 'Running budgeted source discovery'
})

const discoverySubstatus = computed(() => {
  if (isAutoOpened.value) {
    return 'Upgrades automatically when sources land'
  }
  if (props.reducedMotion) {
    return 'Auto-open off (reduced motion)'
  }
  if (props.autoOpenPaused) {
    return 'Auto-open paused'
  }
  return 'Opening exploratory overview shortly'
})

const searchingNote = computed(() => {
  if (props.reducedMotion) {
    return 'Auto-open is off because reduced motion is enabled. Open the exploratory overview anytime or wait for study sources.'
  }
  if (props.autoOpenPaused) {
    return 'Auto-open paused. Budds will open your lesson as soon as study sources land.'
  }
  return 'Opening a clearly labelled model-bridge overview shortly while discovery continues.'
})

const searchingSub = computed(() => {
  if (props.reducedMotion) {
    return 'Not source-checked · upgrades automatically as soon as study sources land.'
  }
  if (props.autoOpenPaused) {
    return 'No model bridge shown while paused.'
  }
  return 'Not source-checked · upgrades automatically as soon as study sources land.'
})

function laneDetail(lane: DiscoveryLaneState): string {
  if (!isAutoOpened.value && lane.searchingDetail) {
    return lane.searchingDetail
  }
  return lane.detail
}
</script>

<template>
  <section
    ref="rootSectionRef"
    class="flex min-w-0 flex-col gap-4"
    aria-label="Active source discovery"
    data-testid="empty-kb-stage-discovery"
  >
    <div class="flex min-w-0 flex-col gap-2">
      <h1
        class="font-dm-sans text-2xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]"
        data-testid="empty-kb-void-title"
      >
        {{ voidTitle }}
      </h1>
      <VoidIntentRow
        state-id="discovery"
        :intent="intent"
        :editor-open="intentEditorOpen"
        :saved-notice="intentSavedNotice"
        :busy="busy"
        @update:editor-open="emit('update:intentEditorOpen', $event)"
        @save="emit('save-intent', $event)"
      />
    </div>

    <div
      v-if="showPhaseToggle"
      :class="EVIDENCE_STRIP_SEG_CONTAINER"
      role="group"
      aria-label="Discovery wait phase"
    >
      <button
        type="button"
        :aria-pressed="!isAutoOpened ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          !isAutoOpened ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="discovery-phase-searching-btn"
        @click="emit('select-phase', 'searching')"
      >
        Searching for study sources
      </button>
      <button
        type="button"
        :aria-pressed="isAutoOpened ? 'true' : 'false'"
        :class="[
          EVIDENCE_STRIP_SEG_BTN_BASE,
          isAutoOpened ? EVIDENCE_STRIP_SEG_BTN_ACTIVE : EVIDENCE_STRIP_SEG_BTN_INACTIVE,
        ]"
        data-testid="discovery-phase-auto-opened-btn"
        @click="emit('select-phase', 'auto-opened')"
      >
        Auto-opened exploratory overview · still finding sources
      </button>
    </div>

    <div
      class="rounded-xl border border-border bg-card p-4"
      data-testid="provenance-primary-surface"
    >
      <div class="flex min-w-0 flex-col gap-3">
        <div
          class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2"
          role="status"
          aria-live="polite"
          data-testid="discovery-status-row"
        >
          <div class="inline-flex min-w-0 items-start gap-2">
            <LoaderCircle
              class="mt-1 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            <span class="text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]" data-testid="discovery-headline">
              {{ discoveryHeadline }}
            </span>
          </div>
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground" data-testid="discovery-substatus">
            {{ discoverySubstatus }}
          </span>
        </div>

        <ol
          class="grid grid-cols-1 overflow-hidden rounded-[var(--radius-md)] border border-border bg-background min-[361px]:grid-cols-2 min-[641px]:grid-cols-4"
          aria-label="Ordered source discovery lanes"
          data-testid="discovery-waterfall-track"
        >
          <li
            v-for="(lane, index) in lanes"
            :key="lane.id"
            :class="[
              'flex min-w-0 flex-col gap-1 px-3 py-2.5',
              index > 0 ? 'border-t border-border min-[641px]:border-t-0 min-[641px]:border-l' : '',
              index === 1 ? 'min-[361px]:border-t-0 min-[361px]:border-l' : '',
              index === 3 ? 'min-[361px]:border-l' : '',
              lane.status === 'active'
                ? 'border-b-2 border-b-primary bg-[var(--learn-evidence)]'
                : 'bg-background',
            ]"
            :data-testid="`discovery-lane-${lane.id}`"
          >
            <div class="inline-flex min-w-0 items-start gap-2">
              <CheckCircle2
                v-if="lane.status === 'completed'"
                class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400"
                aria-hidden="true"
              />
              <LoaderCircle
                v-else-if="lane.status === 'active'"
                class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <CircleAlert
                v-else-if="lane.status === 'error'"
                class="mt-0.5 size-4 shrink-0 text-[var(--learn-error)]"
                aria-hidden="true"
                data-testid="discovery-lane-icon-error"
              />
              <CircleAlert
                v-else-if="lane.status === 'exhausted'"
                class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
                aria-hidden="true"
                data-testid="discovery-lane-icon-exhausted"
              />
              <CircleDot
                v-else
                class="mt-0.5 size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span
                :class="[
                  'font-inter text-xs font-medium leading-[1.5] [overflow-wrap:anywhere]',
                  lane.status === 'completed' || lane.status === 'active'
                    ? 'text-foreground'
                    : 'text-muted-foreground',
                ]"
              >
                {{ lane.label }}
              </span>
            </div>
            <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
              {{ laneDetail(lane) }}
            </span>
          </li>
        </ol>

        <div
          v-if="!isAutoOpened"
          ref="footerRef"
          class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2.5 border-t border-border pt-2.5"
          data-testid="discovery-searching-footer"
        >
          <div class="flex min-w-0 flex-[1_1_220px] flex-col gap-0.5">
            <span class="font-inter text-xs font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]" data-testid="discovery-autoopen-note">
              {{ searchingNote }}
            </span>
            <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]" data-testid="discovery-autoopen-sub">
              {{ searchingSub }}
            </span>
          </div>

          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              v-if="!reducedMotion"
              type="button"
              :aria-pressed="autoOpenPaused ? 'true' : 'false'"
              :class="EVIDENCE_STRIP_BTN_OUTLINE"
              data-testid="discovery-pause-toggle-btn"
              @click="emit('toggle-pause-auto-open')"
            >
              <Pause class="size-4 shrink-0" aria-hidden="true" />
              <span>{{ autoOpenPaused ? 'Resume auto-open' : 'Pause auto-open · wait for sources' }}</span>
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_GHOST"
              data-testid="discovery-open-overview-now-btn"
              @click="emit('open-overview-now')"
            >
              Open overview now
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_PRIMARY"
              data-testid="discovery-continue-lesson-btn"
              @click="emit('continue-to-lesson')"
            >
              Preview grounded lesson
            </button>
          </div>
        </div>

        <div
          v-else
          ref="footerRef"
          class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2.5 border-t border-border pt-2.5"
          data-testid="discovery-auto-opened-footer"
        >
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
            {{ reducedMotion
              ? 'Discovery stays active above while you read. You can hide this overview anytime to wait for sources only.'
              : 'Discovery stays active above while you read. You can pause auto-open anytime to wait for sources only.' }}
          </span>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_GHOST"
              data-testid="discovery-pause-and-hide-btn"
              @click="emit('pause-and-hide')"
            >
              <Pause class="size-4 shrink-0" aria-hidden="true" />
              <span>{{ reducedMotion ? 'Hide overview · wait for sources' : 'Pause auto-open · wait for sources' }}</span>
            </button>
            <button
              type="button"
              :class="EVIDENCE_STRIP_BTN_PRIMARY"
              data-testid="discovery-continue-lesson-btn"
              @click="emit('continue-to-lesson')"
            >
              Continue into grounded lesson
            </button>
          </div>
        </div>
      </div>
    </div>

    <aside
      v-if="showBridge && exploratoryBridge"
      aria-label="Auto-opened exploratory model bridge"
      class="flex min-w-0 flex-col gap-2.5 rounded-r-[var(--radius-md)] border border-border border-l-2 border-l-input [border-left-style:dashed] bg-secondary p-4"
      data-testid="discovery-t2-overview"
    >
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span class="inline-flex items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
          <Lightbulb class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>{{ exploratoryBridge.label }}</span>
        </span>
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          {{ exploratoryBridge.boundaryNote }}
        </span>
      </div>

      <h2
        v-if="exploratoryBridge.heading"
        class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]"
      >
        {{ exploratoryBridge.heading }}
      </h2>

      <p
        v-for="(paragraph, index) in exploratoryBridge.paragraphs"
        :key="index"
        class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]"
      >
        {{ paragraph }}
      </p>

      <div
        v-if="exploratoryBridge.footerLeft || exploratoryBridge.footerRight"
        class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border pt-1.5"
      >
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          {{ exploratoryBridge.footerLeft }}
        </span>
        <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
          {{ exploratoryBridge.footerRight }}
        </span>
      </div>
    </aside>
  </section>
</template>
