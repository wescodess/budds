<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  ExternalLink,
  Globe,
  Lightbulb,
  Plus,
  ShieldCheck,
  Upload,
  X,
} from '@lucide/vue'
import {
  EVIDENCE_STRIP_BTN_GHOST,
  EVIDENCE_STRIP_BTN_ICON,
  EVIDENCE_STRIP_BTN_OUTLINE,
  EVIDENCE_STRIP_BTN_PRIMARY,
  EVIDENCE_STRIP_CITE_PILL_T0,
  EVIDENCE_STRIP_CITE_PILL_T1,
  EVIDENCE_STRIP_FOCUS_RING,
  EVIDENCE_STRIP_SOURCE_LINK,
  canPromoteSourceToT0,
  formatCountLabel,
  formatVoidTitle,
  sanitizeExternalSourceUrl,
  validateRenderableT2Block,
  type LessonSourceItem,
  type LessonTeachingBlock,
  type T2TeachingBlock,
  type VoidIntentState,
} from '~/utils/learn-empty-kb-provenance'
import VoidIntentRow from './VoidIntentRow.vue'

const props = withDefaults(defineProps<{
  intent: VoidIntentState
  intentEditorOpen?: boolean
  intentSavedNotice?: boolean
  sources: readonly LessonSourceItem[]
  authoritativeT0SourceIds?: ReadonlySet<string>
  blocks: readonly LessonTeachingBlock[]
  promotedSourceIds: ReadonlySet<string>
  sourceTrayOpen?: boolean
  masteryMeasurementAllowed?: boolean
  excerptsRedacted?: boolean
  allowUndoPreview?: boolean
  busy?: boolean
  resetEpoch?: number
}>(), {
  intentEditorOpen: false,
  intentSavedNotice: false,
  sourceTrayOpen: false,
  masteryMeasurementAllowed: true,
  excerptsRedacted: false,
  allowUndoPreview: true,
  busy: false,
  resetEpoch: 0,
})

const emit = defineEmits<{
  'update:intentEditorOpen': [open: boolean]
  'update:sourceTrayOpen': [open: boolean]
  'save-intent': [intent: VoidIntentState]
  'promote-source': [sourceId: string]
  'undo-promote-source': [sourceId: string]
  'upload-file': []
}>()

const collapsedQuoteIds = ref<Set<string>>(new Set())
const rootSectionRef = ref<HTMLElement | null>(null)
const inspectSourcesBtnRef = ref<HTMLButtonElement | null>(null)
const sourceTrayRef = ref<HTMLElement | null>(null)
const pendingFocusRestore = ref<{ sourceId: string, origin: 'inline' | 'tray', action: 'promote' | 'undo', blockId?: string } | null>(null)

const voidTitle = computed(() => formatVoidTitle(props.intent.title))

const sourcesById = computed(() => {
  const map = new Map<string, LessonSourceItem>()
  for (const source of props.sources) {
    map.set(source.id, source)
  }
  return map
})

const acceptedCount = computed(() =>
  props.sources.filter(source => source.tier === 'T0').length,
)

const candidateCount = computed(() =>
  props.sources.filter(source => source.tier === 'T1').length,
)

const validT2Count = computed(() =>
  props.blocks.filter(
    (block): block is T2TeachingBlock => block.tier === 'T2' && validateRenderableT2Block(block).ok,
  ).length,
)

const firstUnacceptedT1BlockId = computed(() => {
  const first = props.blocks.find(
    block => block.tier === 'T1' && canPromoteInlineSource(block.sourceId),
  )
  return first?.id ?? null
})

function isQuoteExpanded(blockId: string): boolean {
  return !collapsedQuoteIds.value.has(blockId)
}

function toggleQuote(blockId: string) {
  const next = new Set(collapsedQuoteIds.value)
  if (next.has(blockId)) {
    next.delete(blockId)
  } else {
    next.add(blockId)
  }
  collapsedQuoteIds.value = next
}

function isBlockPromoted(sourceId: string): boolean {
  return props.promotedSourceIds.has(sourceId) || sourcesById.value.get(sourceId)?.tier === 'T0'
}

function canPromoteInlineSource(sourceId: string): boolean {
  const source = sourcesById.value.get(sourceId)
  return Boolean(source && !isBlockPromoted(sourceId) && canPromoteSourceToT0(source.tier))
}

watch(
  () => props.sourceTrayOpen,
  (open, prevOpen) => {
    if (prevOpen === true && !open) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      if (active && sourceTrayRef.value?.contains(active)) {
        void nextTick(() => {
          inspectSourcesBtnRef.value?.focus()
        })
      }
    }
  },
)

function findElementByTestId(root: HTMLElement | null, testId: string): HTMLElement | null {
  if (!root) return null
  for (const el of root.querySelectorAll<HTMLElement>('[data-testid]')) {
    if (el.dataset.testid === testId) return el
  }
  return null
}

function hasAuthoritativeT0Source(sourceId: string): boolean {
  const source = sourcesById.value.get(sourceId)
  if (source?.hasEntailmentVerifiedT0Block === false) {
    return false
  }
  if (props.authoritativeT0SourceIds) {
    return props.authoritativeT0SourceIds.has(sourceId)
  }
  return source?.tier === 'T0' && !props.promotedSourceIds.has(sourceId)
}

function hasVerifiedT0BlockForSource(sourceId: string): boolean {
  if (!hasAuthoritativeT0Source(sourceId)) return false
  return sourcesById.value.get(sourceId)?.hasEntailmentVerifiedT0Block === true
}

function isExcerptRedacted(sourceId: string): boolean {
  return Boolean(props.excerptsRedacted || sourcesById.value.get(sourceId)?.excerptRedacted)
}

function isFocusInsideIntentEditor(): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement as HTMLElement | null
  if (!active || active === document.body) return false
  return Boolean(active.closest('[data-testid="void-intent-editor"], [data-testid^="void-intent-editor-"]'))
}

watch(
  () => [props.sources, props.promotedSourceIds, props.busy] as const,
  ([, , busy]) => {
    const pending = pendingFocusRestore.value
    if (!pending || busy) return
    const sourceStillPresent = sourcesById.value.has(pending.sourceId)
    const promotedNow = isBlockPromoted(pending.sourceId)
    if (sourceStillPresent) {
      if (pending.action === 'promote' && !promotedNow) return
      if (pending.action === 'undo' && promotedNow) return
    }

    pendingFocusRestore.value = null
    if (isFocusInsideIntentEditor()) return
    const capturedResetEpoch = props.resetEpoch
    void nextTick(() => {
      if (props.resetEpoch !== capturedResetEpoch) return
      if (isFocusInsideIntentEditor()) return
      const root = rootSectionRef.value
      const testIds = !sourceStillPresent
        ? ['provenance-inspect-sources-btn']
        : pending.origin === 'inline'
          ? (pending.action === 'promote'
              ? [
                  `inline-undo-source-${pending.sourceId}`,
                  ...(pending.blockId ? [`cite-pill-promoted-${pending.blockId}`] : []),
                ]
              : [`inline-accept-source-${pending.sourceId}`])
          : (pending.action === 'promote'
              ? [`tray-undo-source-${pending.sourceId}`, `tray-source-link-${pending.sourceId}`]
              : [`tray-accept-source-${pending.sourceId}`])

      for (const testId of testIds) {
        const el = findElementByTestId(root, testId)
        if (el) {
          el.focus()
          return
        }
      }
      inspectSourcesBtnRef.value?.focus()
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

function requestPromoteSource(sourceId: string, origin: 'inline' | 'tray', blockId?: string) {
  pendingFocusRestore.value = { sourceId, origin, action: 'promote', blockId }
  emit('promote-source', sourceId)
}

function requestUndoPromoteSource(sourceId: string, origin: 'inline' | 'tray') {
  pendingFocusRestore.value = { sourceId, origin, action: 'undo' }
  emit('undo-promote-source', sourceId)
}

function safeHref(source: LessonSourceItem | undefined): string | null {
  if (!source) return null
  return sanitizeExternalSourceUrl(source.url)
}

function isValidT2(block: T2TeachingBlock): boolean {
  return validateRenderableT2Block(block).ok
}
</script>

<template>
  <section
    ref="rootSectionRef"
    class="flex min-w-0 flex-col gap-6"
    aria-label="Tiered provenance lesson"
    data-testid="empty-kb-stage-lesson"
  >
    <div class="flex min-w-0 flex-col gap-3">
      <div class="flex min-w-0 flex-col gap-2">
        <h1
          class="font-dm-sans text-2xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground [overflow-wrap:anywhere]"
          data-testid="empty-kb-void-title"
        >
          {{ voidTitle }}
        </h1>
        <VoidIntentRow
          state-id="lesson"
          :intent="intent"
          :editor-open="intentEditorOpen"
          :saved-notice="intentSavedNotice"
          :busy="busy"
          @update:editor-open="emit('update:intentEditorOpen', $event)"
          @save="emit('save-intent', $event)"
        />
      </div>

      <!-- Top Provenance Strip -->
      <div
        id="c3-lesson-strip"
        role="region"
        aria-label="Lesson provenance summary"
        class="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5"
        data-testid="provenance-primary-surface"
      >
        <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-testid="provenance-strip-counts">
          <span
            v-if="!masteryMeasurementAllowed"
            class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground"
            data-testid="provenance-strip-not-measurable"
          >
            <CircleAlert class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span>Not yet measurable</span>
          </span>

          <span
            class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground"
            data-testid="provenance-strip-accepted-count"
          >
            <ShieldCheck class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <span>{{ formatCountLabel(acceptedCount, 'accepted source') }}</span>
          </span>

          <span
            v-if="candidateCount > 0"
            class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground"
            data-testid="provenance-strip-candidate-count"
          >
            <Globe class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span>{{ formatCountLabel(candidateCount, 'web candidate') }}</span>
          </span>

          <span
            v-if="validT2Count > 0"
            class="inline-flex min-w-0 items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground"
            data-testid="provenance-strip-bridge-count"
          >
            <Lightbulb class="size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span>{{ formatCountLabel(validT2Count, 'model bridge') }} (not source-checked)</span>
          </span>
        </div>

        <button
          ref="inspectSourcesBtnRef"
          type="button"
          :class="EVIDENCE_STRIP_BTN_OUTLINE"
          :aria-expanded="sourceTrayOpen ? 'true' : 'false'"
          aria-controls="c3-source-panel"
          data-testid="provenance-inspect-sources-btn"
          @click="emit('update:sourceTrayOpen', !sourceTrayOpen)"
        >
          <span>Inspect sources</span>
          <ChevronUp v-if="sourceTrayOpen" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <!-- Expandable Inspect Sources Tray (Location 2 of "Both": live-synced outline promotion button) -->
      <div
        v-if="sourceTrayOpen"
        id="c3-source-panel"
        ref="sourceTrayRef"
        class="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-4"
        data-testid="provenance-source-tray"
      >
        <div class="flex min-w-0 flex-nowrap items-center justify-between gap-2">
          <span class="min-w-0 flex-1 text-sm font-medium leading-[1.6] text-foreground [overflow-wrap:anywhere]">Sources attached to this lesson</span>
          <button
            type="button"
            :class="['shrink-0', EVIDENCE_STRIP_BTN_ICON]"
            aria-label="Close source tray"
            data-testid="provenance-source-tray-close"
            @click="emit('update:sourceTrayOpen', false)"
          >
            <X class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <div class="flex min-w-0 flex-col gap-2">
          <div
            v-for="source in sources"
            :key="source.id"
            class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border py-2 first:border-t-0 first:pt-0"
            :data-testid="`tray-source-row-${source.id}`"
          >
            <div class="flex min-w-0 flex-[1_1_200px] flex-col gap-0.5">
              <div class="flex min-w-0 items-start gap-1.5 text-sm font-medium leading-[1.6] text-foreground">
                <span
                  :class="source.tier === 'T0'
                    ? 'inline-flex min-h-[26px] min-w-[28px] shrink-0 items-center justify-center rounded-lg bg-primary px-[7px] font-inter text-xs font-semibold leading-none text-primary-foreground'
                    : 'inline-flex min-h-[26px] min-w-[28px] shrink-0 items-center justify-center rounded-lg border border-input bg-background px-2 font-inter text-xs font-medium leading-none text-foreground'"
                  aria-hidden="true"
                >
                  {{ source.citationLabel }}
                </span>
                <a
                  v-if="safeHref(source)"
                  :href="safeHref(source)!"
                  target="_blank"
                  rel="noopener noreferrer"
                  :class="['inline-flex min-h-[26px] min-w-0 flex-1 items-center gap-1 rounded-sm text-foreground underline decoration-input underline-offset-[3px] hover:decoration-primary', EVIDENCE_STRIP_FOCUS_RING]"
                  :data-testid="`tray-source-link-${source.id}`"
                >
                  <span class="min-w-0 [overflow-wrap:anywhere]">{{ source.title || source.displayHost || 'Source link' }}</span>
                  <ExternalLink class="size-[13px] shrink-0" aria-hidden="true" />
                </a>
                <span v-else class="min-w-0 flex-1 [overflow-wrap:anywhere]">{{ source.title }}</span>
              </div>
              <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
                {{ source.statusNote }}
              </span>
            </div>

            <div v-if="source.tier === 'T0'" class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="inline-flex items-center gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
                <CheckCircle2 class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
                <span>Accepted</span>
              </span>
              <button
                v-if="allowUndoPreview && source.canUndo"
                type="button"
                :disabled="busy"
                :class="EVIDENCE_STRIP_BTN_GHOST"
                :data-testid="`tray-undo-source-${source.id}`"
                @click="requestUndoPromoteSource(source.id, 'tray')"
              >
                Undo
              </button>
            </div>

            <button
              v-else-if="canPromoteSourceToT0(source.tier)"
              type="button"
              :disabled="busy"
              :class="EVIDENCE_STRIP_BTN_OUTLINE"
              :data-testid="`tray-accept-source-${source.id}`"
              @click="requestPromoteSource(source.id, 'tray')"
            >
              <Plus class="size-4 shrink-0" aria-hidden="true" />
              <span>Accept into study sources</span>
            </button>
          </div>
        </div>

        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border pt-2">
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            Attach your own PDF or notes anytime without creating a folder.
          </span>
          <button
            type="button"
            :class="EVIDENCE_STRIP_BTN_GHOST"
            data-testid="tray-add-file-btn"
            @click="emit('upload-file')"
          >
            <Upload class="size-4 shrink-0" aria-hidden="true" />
            <span>Add file</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Open-assessment excerpt redaction notice -->
    <div
      v-if="excerptsRedacted"
      role="status"
      data-testid="provenance-assessment-redacted-notice"
      class="flex min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
    >
      <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
      <span class="min-w-0 [overflow-wrap:anywhere]">Study excerpts are hidden while an assessment is open. Finish your check to view source passages again.</span>
    </div>

    <!-- Editorial Teaching Blocks with Strict Visual & Epistemic Separation -->
    <template v-for="block in blocks" :key="block.id">
      <!-- T0 Accepted Study Source Block (suppressed per ADR-0007/ADR-0009 if source withdrawn or downgraded) -->
      <article
        v-if="block.tier === 'T0' && hasAuthoritativeT0Source(block.sourceId)"
        class="flex min-w-0 flex-col gap-2.5 border-l-[3px] border-l-[var(--learn-success)] py-1 pl-[18px]"
        :data-testid="`lesson-block-t0-${block.id}`"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span class="inline-flex min-w-0 items-start gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
            <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <span class="min-w-0 [overflow-wrap:anywhere]">Accepted study source · {{ sourcesById.get(block.sourceId)?.shortTitle ?? 'Study source' }}</span>
          </span>
        </div>

        <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
          {{ block.heading }}
        </h2>

        <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
          {{ block.bodyBeforeCitation }}
          <span class="whitespace-nowrap">
            {{ block.citedAnchorWord }}<button
              type="button"
              :class="EVIDENCE_STRIP_CITE_PILL_T0"
              :aria-expanded="isQuoteExpanded(block.id) ? 'true' : 'false'"
              :aria-controls="`quote-${block.id}`"
              :aria-label="`${sourcesById.get(block.sourceId)?.citationLabel ?? '[1]'} toggle verified passage`"
              :data-testid="`cite-pill-${block.id}`"
              @click="toggleQuote(block.id)"
            >{{ sourcesById.get(block.sourceId)?.citationLabel ?? '[1]' }}</button>
          </span>
        </p>

        <div
          v-if="isQuoteExpanded(block.id)"
          :id="`quote-${block.id}`"
          class="flex min-w-0 flex-col gap-1.5 rounded-r-lg border-l-2 border-l-primary bg-[var(--source-highlight)] px-3.5 py-3"
          :data-testid="`source-quote-${block.id}`"
        >
          <p
            v-if="isExcerptRedacted(block.sourceId)"
            class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
            :data-testid="`redacted-quote-${block.id}`"
          >
            Excerpt hidden while an assessment is open.
          </p>
          <p v-else class="font-mono text-[13px] font-normal leading-[1.54] text-foreground [overflow-wrap:anywhere]">
            "{{ block.passage }}"
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <a
              v-if="safeHref(sourcesById.get(block.sourceId))"
              :href="safeHref(sourcesById.get(block.sourceId))!"
              target="_blank"
              rel="noopener noreferrer"
              :class="EVIDENCE_STRIP_SOURCE_LINK"
              :data-testid="`source-link-${block.id}`"
            >
              <span class="min-w-0 [overflow-wrap:anywhere]">{{ [sourcesById.get(block.sourceId)?.citationLabel?.trim(), sourcesById.get(block.sourceId)?.title?.trim() || sourcesById.get(block.sourceId)?.displayHost?.trim() || 'Study source'].filter(Boolean).join(' ') }}</span>
              <ExternalLink class="size-[13px] shrink-0" aria-hidden="true" />
            </a>
            <span
              v-else
              class="min-w-0 font-inter text-xs font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]"
              :data-testid="`source-attribution-${block.id}`"
            >
              {{ sourcesById.get(block.sourceId)?.citationLabel ?? '[1]' }} {{ sourcesById.get(block.sourceId)?.title ?? 'Study source' }}
            </span>
            <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
              · {{ block.verifiedLabel }}
            </span>
          </div>
        </div>
      </article>

      <!-- T1 Web Candidate Block (Promotes Live to T0 in place, synced with tray & top strip) -->
      <article
        v-else-if="block.tier === 'T1' && sourcesById.has(block.sourceId) && !isBlockPromoted(block.sourceId)"
        class="flex min-w-0 flex-col gap-2.5 border-l-[3px] border-l-input py-1 pl-[18px]"
        :data-testid="`lesson-block-t1-${block.id}`"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span class="inline-flex min-w-0 items-start gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
            <Globe class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span class="min-w-0 [overflow-wrap:anywhere]">{{ sourcesById.get(block.sourceId)?.title ? `From the web · ${sourcesById.get(block.sourceId)?.title} · not yet accepted` : 'From the web · not yet accepted' }}</span>
          </span>
        </div>

        <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
          {{ block.heading }}
        </h2>

        <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
          {{ block.bodyBeforeCitation }}
          <span class="whitespace-nowrap">
            {{ block.citedAnchorWord }}<button
              type="button"
              :class="EVIDENCE_STRIP_CITE_PILL_T1"
              :aria-expanded="isQuoteExpanded(block.id) ? 'true' : 'false'"
              :aria-controls="`web-quote-${block.id}`"
              :aria-label="`${sourcesById.get(block.sourceId)?.citationLabel ?? '[Web 1]'} toggle fetched web excerpt`"
              :data-testid="`cite-pill-${block.id}`"
              @click="toggleQuote(block.id)"
            >{{ sourcesById.get(block.sourceId)?.citationLabel ?? '[Web 1]' }}</button>
          </span>
        </p>

        <div
          v-if="isQuoteExpanded(block.id)"
          :id="`web-quote-${block.id}`"
          class="flex min-w-0 flex-col gap-1.5 rounded-r-lg border border-border border-l-2 border-l-input bg-card px-3.5 py-3"
          :data-testid="`web-quote-${block.id}`"
        >
          <p
            v-if="isExcerptRedacted(block.sourceId)"
            class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
            :data-testid="`redacted-quote-${block.id}`"
          >
            Excerpt hidden while an assessment is open.
          </p>
          <p v-else class="font-mono text-[13px] font-normal leading-[1.54] text-foreground [overflow-wrap:anywhere]">
            "{{ block.passage }}"
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <a
              v-if="safeHref(sourcesById.get(block.sourceId))"
              :href="safeHref(sourcesById.get(block.sourceId))!"
              target="_blank"
              rel="noopener noreferrer"
              :class="EVIDENCE_STRIP_SOURCE_LINK"
              :data-testid="`source-link-${block.id}`"
            >
              <span class="min-w-0 [overflow-wrap:anywhere]">{{ sourcesById.get(block.sourceId)?.displayHost || sourcesById.get(block.sourceId)?.title || 'Web source' }}</span>
              <ExternalLink class="size-[13px] shrink-0" aria-hidden="true" />
            </a>
            <span
              v-else
              class="min-w-0 font-inter text-xs font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]"
              :data-testid="`source-attribution-${block.id}`"
            >
              {{ sourcesById.get(block.sourceId)?.displayHost || sourcesById.get(block.sourceId)?.title || 'Web source' }}
            </span>
            <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
              · {{ block.fetchedLabel }}
            </span>
          </div>
        </div>

        <!-- Inline T1 Promotion Footer (Location 1 of "Both": sole filled amber primary CTA on view) -->
        <div
          v-if="canPromoteInlineSource(block.sourceId)"
          class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-[var(--radius-md)] border border-border bg-card px-3.5 py-2.5"
          :data-testid="`inline-accept-footer-${block.sourceId}`"
        >
          <span class="min-w-0 flex-[1_1_240px] font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]">
            {{ block.inlineAcceptCopy }}
          </span>
          <button
            type="button"
            :disabled="busy"
            :class="block.id === firstUnacceptedT1BlockId ? EVIDENCE_STRIP_BTN_PRIMARY : EVIDENCE_STRIP_BTN_OUTLINE"
            :data-testid="`inline-accept-source-${block.sourceId}`"
            @click="requestPromoteSource(block.sourceId, 'inline', block.id)"
          >
            <Plus class="size-4 shrink-0" aria-hidden="true" />
            <span>Accept into study sources</span>
          </button>
        </div>
      </article>

      <!-- Promoted T1 -> T0 Block (live-synced after acceptance) -->
      <article
        v-else-if="block.tier === 'T1' && sourcesById.has(block.sourceId) && isBlockPromoted(block.sourceId)"
        class="flex min-w-0 flex-col gap-2.5 border-l-[3px] border-l-[var(--learn-success)] py-1 pl-[18px]"
        :data-testid="`lesson-block-promoted-${block.id}`"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2" role="status">
          <span class="inline-flex min-w-0 items-start gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
            <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" />
            <span class="min-w-0 [overflow-wrap:anywhere]">Accepted study source · {{ sourcesById.get(block.sourceId)?.title }}</span>
          </span>
          <button
            v-if="allowUndoPreview && sourcesById.get(block.sourceId)?.canUndo"
            type="button"
            :disabled="busy"
            :class="EVIDENCE_STRIP_BTN_GHOST"
            :data-testid="`inline-undo-source-${block.sourceId}`"
            @click="requestUndoPromoteSource(block.sourceId, 'inline')"
          >
            Undo preview
          </button>
        </div>

        <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground [overflow-wrap:anywhere]">
          {{ block.heading }}
        </h2>

        <p class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]">
          {{ block.bodyBeforeCitation }}
          <span class="whitespace-nowrap">
            {{ block.citedAnchorWord }}<button
              type="button"
              :class="EVIDENCE_STRIP_CITE_PILL_T0"
              :aria-expanded="isQuoteExpanded(block.id) ? 'true' : 'false'"
              :aria-controls="`promoted-quote-${block.id}`"
              :aria-label="`${sourcesById.get(block.sourceId)?.citationLabel ?? '[2]'} ${hasVerifiedT0BlockForSource(block.sourceId) ? 'toggle verified passage' : 'toggle fetched excerpt'}`"
              :data-testid="`cite-pill-promoted-${block.id}`"
              @click="toggleQuote(block.id)"
            >{{ sourcesById.get(block.sourceId)?.citationLabel ?? '[2]' }}</button>
          </span>
        </p>

        <div
          v-if="isQuoteExpanded(block.id)"
          :id="`promoted-quote-${block.id}`"
          class="flex min-w-0 flex-col gap-1.5 rounded-r-lg border-l-2 border-l-primary bg-[var(--source-highlight)] px-3.5 py-3"
          :data-testid="`promoted-quote-${block.id}`"
        >
          <p
            v-if="isExcerptRedacted(block.sourceId)"
            class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
            :data-testid="`redacted-quote-${block.id}`"
          >
            Excerpt hidden while an assessment is open.
          </p>
          <p v-else class="font-mono text-[13px] font-normal leading-[1.54] text-foreground [overflow-wrap:anywhere]">
            "{{ block.passage }}"
          </p>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <a
              v-if="safeHref(sourcesById.get(block.sourceId))"
              :href="safeHref(sourcesById.get(block.sourceId))!"
              target="_blank"
              rel="noopener noreferrer"
              :class="EVIDENCE_STRIP_SOURCE_LINK"
              :data-testid="`source-link-promoted-${block.id}`"
            >
              <span class="min-w-0 [overflow-wrap:anywhere]">{{ sourcesById.get(block.sourceId)?.citationLabel ?? '[2]' }} {{ sourcesById.get(block.sourceId)?.title || sourcesById.get(block.sourceId)?.displayHost || 'Study source' }}</span>
              <ExternalLink class="size-[13px] shrink-0" aria-hidden="true" />
            </a>
            <span
              v-else
              class="min-w-0 font-inter text-xs font-medium leading-[1.5] text-foreground [overflow-wrap:anywhere]"
              :data-testid="`source-attribution-promoted-${block.id}`"
            >
              {{ sourcesById.get(block.sourceId)?.citationLabel ?? '[2]' }} {{ sourcesById.get(block.sourceId)?.title ?? 'Study source' }}
            </span>
            <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
              · {{ block.acceptedLabel }}
            </span>
          </div>
        </div>
      </article>

      <!-- Withdrawn / unavailable source tombstone (ADR-0007 preserved by ADR-0009) -->
      <aside
        v-else-if="block.tier === 'T0' || block.tier === 'T1'"
        role="status"
        class="flex min-w-0 items-start gap-2 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-2.5 text-sm font-medium text-foreground"
        :data-testid="`lesson-block-unavailable-${block.id}`"
      >
        <CircleAlert class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <span class="min-w-0 [overflow-wrap:anywhere]">Evidence unavailable · this source was removed or its study access changed.</span>
      </aside>

      <!-- T2 Model Bridge Block (dashed neutral left-bar, never amber, zero mastery) -->
      <aside
        v-else-if="block.tier === 'T2' && isValidT2(block)"
        :id="`c3-lesson-t2-${block.id}`"
        aria-label="Not source-checked model bridge"
        class="flex min-w-0 flex-col gap-2.5 rounded-r-[var(--radius-md)] border border-border border-l-2 border-l-input [border-left-style:dashed] bg-secondary p-4"
        :data-testid="`lesson-block-t2-${block.id}`"
      >
        <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <span class="inline-flex min-w-0 items-start gap-1.5 font-inter text-xs font-medium leading-[1.5] text-foreground">
            <Lightbulb class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span class="min-w-0 [overflow-wrap:anywhere]">{{ block.label }}</span>
          </span>
          <span class="font-inter text-xs font-medium leading-[1.5] text-muted-foreground">
            {{ block.boundaryNote }}
          </span>
        </div>

        <p
          v-for="(paragraph, index) in block.paragraphs"
          :key="index"
          class="text-sm font-normal leading-[1.6] text-foreground [overflow-wrap:anywhere]"
        >
          {{ paragraph }}
        </p>
      </aside>
    </template>
  </section>
</template>
