<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  LoaderCircle,
} from '@lucide/vue'
import {
  resolveCitationNumbers,
  type MultimodalProvenanceBadgeMeta,
  type PublicMultimodalSlideGuide,
} from '~/utils/learn-m4-multimodal-ui'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  guide: PublicMultimodalSlideGuide
  slideIndex: number
  textFallbackOnly: boolean
  checkingAccess: boolean
  controlsDisabled: boolean
  provenanceMeta: MultimodalProvenanceBadgeMeta
  highlightedCitation: number | null
  citationsOpen: boolean
}>()

const emit = defineEmits<{
  'prev-slide': []
  'next-slide': []
  'goto-slide': [index: number]
  'toggle-fallback': []
  'focus-citation': [citationNumber: number]
  'update-citations-open': [open: boolean]
}>()

const prevButtonRef = ref<HTMLButtonElement | null>(null)
const nextButtonRef = ref<HTMLButtonElement | null>(null)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const currentSlide = computed(() => {
  const clamped = Math.max(0, Math.min(props.guide.slides.length - 1, props.slideIndex))
  return props.guide.slides[clamped] ?? null
})

const isFirstSlide = computed(() => props.slideIndex <= 0)
const isLastSlide = computed(() => props.slideIndex >= props.guide.slides.length - 1)

const currentSlideCitations = computed(() =>
  resolveCitationNumbers(currentSlide.value?.citedSourceUrls, props.guide.sourceDependencies),
)

const diagramGridClass = computed(() => {
  const count = currentSlide.value?.diagramItems.length ?? 1
  if (count <= 1) return 'grid-cols-1'
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2'
  return 'grid-cols-1 sm:grid-cols-3'
})

function isTypingOrArrowControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') {
    return true
  }
  if (target.isContentEditable) return true
  const role = target.getAttribute('role')
  if (
    role === 'textbox'
    || role === 'slider'
    || role === 'spinbutton'
    || role === 'combobox'
    || role === 'listbox'
    || role === 'menu'
    || role === 'menubar'
    || role === 'radiogroup'
    || role === 'tablist'
  ) {
    return true
  }
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="slider"]'))
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (props.controlsDisabled || event.defaultPrevented) return
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (isTypingOrArrowControlTarget(event.target)) return

  if (event.key === 'ArrowLeft' && !isFirstSlide.value) {
    event.preventDefault()
    emit('prev-slide')
  }
  else if (event.key === 'ArrowRight' && !isLastSlide.value) {
    event.preventDefault()
    emit('next-slide')
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleWindowKeydown)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleWindowKeydown)
  }
})

async function handlePreviousClick(): Promise<void> {
  if (props.controlsDisabled || isFirstSlide.value) return
  const willReachFirst = props.slideIndex - 1 <= 0
  emit('prev-slide')
  if (willReachFirst) {
    await nextTick()
    if (!isLastSlide.value) {
      nextButtonRef.value?.focus()
    }
  }
}

async function handleNextClick(): Promise<void> {
  if (props.controlsDisabled || isLastSlide.value) return
  const willReachLast = props.slideIndex + 1 >= props.guide.slides.length - 1
  emit('next-slide')
  if (willReachLast) {
    await nextTick()
    if (!isFirstSlide.value) {
      prevButtonRef.value?.focus()
    }
  }
}

function handleDetailsToggle(event: Event): void {
  const details = event.target as HTMLDetailsElement | null
  if (!details) return
  emit('update-citations-open', details.open)
}
</script>

<template>
  <div
    v-if="currentSlide"
    data-testid="multimodal-slides-pane"
    class="flex flex-col gap-4"
  >
    <div
      v-if="checkingAccess"
      role="status"
      aria-live="polite"
      data-testid="multimodal-pending-access-banner"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <LoaderCircle
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          Checking Studio access
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
          Slide navigation stays disabled until access is confirmed.
        </p>
      </div>
    </div>

    <section
      aria-label="Visual study guide slides"
      data-testid="multimodal-slides-frame"
      class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3.5 py-3 sm:px-[18px]">
        <span
          data-testid="multimodal-slide-counter"
          class="font-inter text-[12.5px] font-medium text-foreground tabular-nums break-words"
        >
          Slide {{ slideIndex + 1 }} of {{ guide.slides.length }} · {{ currentSlide.shortTitle }}
        </span>

        <button
          type="button"
          data-testid="multimodal-slide-fallback-toggle"
          :aria-pressed="textFallbackOnly"
          :disabled="controlsDisabled"
          :aria-disabled="controlsDisabled ? 'true' : undefined"
          :class="`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-input hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="emit('toggle-fallback')"
        >
          <FileText class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ textFallbackOnly ? 'Show visual guide' : 'Text-only fallback' }}</span>
        </button>
      </div>

      <div class="flex flex-col gap-4 px-3.5 py-5 sm:px-[18px]">
        <div class="flex flex-wrap items-start justify-between gap-2.5">
          <h2
            data-testid="multimodal-slide-title"
            class="min-w-0 flex-1 font-dm-sans text-[19px] font-semibold leading-snug text-foreground break-words"
          >
            {{ currentSlide.title }}
          </h2>

          <div
            v-if="guide.sourceDependencies.length > 0 && currentSlideCitations.length > 0"
            class="flex shrink-0 items-center gap-0.5"
          >
            <button
              v-for="cid in currentSlideCitations"
              :key="cid"
              type="button"
              :data-testid="`multimodal-slide-cite-${cid}`"
              :disabled="controlsDisabled"
              :aria-disabled="controlsDisabled ? 'true' : undefined"
              :aria-label="`View source citation ${cid}`"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1 transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('focus-citation', cid)"
            >
              <span class="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1.5 font-inter text-[11.5px] font-semibold leading-none text-primary-foreground">
                [{{ cid }}]
              </span>
            </button>
          </div>
        </div>

        <!-- Text-only accessible fallback view -->
        <div
          v-if="textFallbackOnly"
          role="region"
          aria-label="Accessible slide description"
          data-testid="multimodal-slide-text-fallback"
          class="rounded-lg border border-border border-l-[3px] border-l-primary bg-source-highlight px-3.5 py-3 font-mono text-[13px] leading-relaxed text-foreground break-words"
        >
          {{ currentSlide.fallbackText }}
        </div>

        <!-- Structured diagram / concept focal frame -->
        <div
          v-else
          role="region"
          :aria-label="currentSlide.focalHeading"
          data-testid="multimodal-slide-visual"
          class="flex flex-col gap-3 rounded-xl border border-border bg-background p-4"
        >
          <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2.5">
            <span class="font-inter text-xs font-medium text-muted-foreground">
              {{ currentSlide.focalHeading }}
            </span>
            <span
              v-if="currentSlide.focalExpression"
              class="rounded-sm border border-border bg-card px-2 py-0.5 font-mono text-xs font-medium text-foreground break-words"
            >
              {{ currentSlide.focalExpression }}
            </span>
          </div>

          <div :class="`grid gap-2.5 ${diagramGridClass}`">
            <div
              v-for="item in currentSlide.diagramItems"
              :key="item.id"
              :class="`flex flex-col gap-1 rounded-lg border p-3 ${
                item.emphasis === 'primary'
                  ? 'border-primary bg-source-highlight'
                  : item.emphasis === 'secondary'
                    ? 'border-input bg-card'
                    : 'border-border bg-card'
              }`"
            >
              <span class="font-inter text-xs font-medium text-muted-foreground break-words">
                {{ item.label }}
              </span>
              <span class="font-mono text-sm font-semibold text-foreground break-words">
                {{ item.value }}
              </span>
              <span
                v-if="item.detail"
                class="font-inter text-xs leading-relaxed text-muted-foreground break-words"
              >
                {{ item.detail }}
              </span>
            </div>
          </div>
        </div>

        <!-- Key takeaways -->
        <ul
          data-testid="multimodal-slide-takeaways"
          class="flex flex-col gap-2"
        >
          <li
            v-for="(takeaway, tIdx) in currentSlide.takeaways"
            :key="tIdx"
            class="flex items-start gap-2.5 text-sm leading-relaxed text-foreground break-words"
          >
            <span
              class="mt-2 size-1.5 shrink-0 rounded-full bg-primary"
              aria-hidden="true"
            />
            <span>{{ takeaway }}</span>
          </li>
        </ul>

        <!-- Speaker notes & accessible fallback disclosure -->
        <details
          open
          data-testid="multimodal-slide-notes"
          class="overflow-hidden rounded-lg border border-border bg-background"
        >
          <summary
            :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
          >
            <span>Speaker notes &amp; accessible text fallback</span>
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </summary>
          <div class="flex flex-col gap-2.5 border-t border-border px-3.5 py-3">
            <p class="text-sm leading-relaxed text-foreground break-words">
              {{ currentSlide.speakerNotes }}
            </p>
            <p class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words">
              Accessible diagram summary: {{ currentSlide.fallbackText }}
            </p>
          </div>
        </details>
      </div>

      <!-- Docked lower slide navigation strip -->
      <div
        aria-label="Slide navigation"
        data-testid="multimodal-slides-dock"
        class="flex flex-col gap-3 border-t border-border bg-background px-3.5 py-4 sm:px-[18px]"
      >
        <div class="flex flex-wrap items-center justify-between gap-2.5 sm:flex-nowrap">
          <button
            ref="prevButtonRef"
            type="button"
            data-testid="multimodal-slide-prev"
            :disabled="controlsDisabled || isFirstSlide"
            :aria-disabled="controlsDisabled || isFirstSlide ? 'true' : undefined"
            :class="`order-1 inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="handlePreviousClick"
          >
            <ChevronLeft class="size-4 shrink-0" aria-hidden="true" />
            <span>Previous</span>
          </button>

          <div
            role="group"
            aria-label="Jump to slide"
            class="order-3 flex w-full flex-wrap items-center justify-center gap-1.5 sm:order-2 sm:w-auto"
          >
            <button
              v-for="(slide, idx) in guide.slides"
              :key="slide.slideId"
              type="button"
              :data-testid="`multimodal-slide-dot-${idx}`"
              :aria-label="`Slide ${idx + 1}`"
              :aria-current="idx === slideIndex ? 'step' : undefined"
              :disabled="controlsDisabled"
              :aria-disabled="controlsDisabled ? 'true' : undefined"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-2 font-mono text-xs tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                idx === slideIndex
                  ? 'border-primary bg-source-highlight font-semibold text-foreground'
                  : 'border-border bg-card font-medium text-muted-foreground hover:border-input hover:text-foreground'
              } ${focusRingClass}`"
              @click="emit('goto-slide', idx)"
            >
              {{ idx + 1 }}
            </button>
          </div>

          <button
            ref="nextButtonRef"
            type="button"
            data-testid="multimodal-slide-next"
            :disabled="controlsDisabled || isLastSlide"
            :aria-disabled="controlsDisabled || isLastSlide ? 'true' : undefined"
            :class="`order-2 inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 sm:order-3 ${focusRingClass}`"
            @click="handleNextClick"
          >
            <span>Next slide</span>
            <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <p
          data-tone="neutral"
          class="font-inter text-xs font-medium text-muted-foreground"
        >
          Tip: Press Left or Right arrow keys to step through slides.
        </p>
      </div>
    </section>

    <!-- Sources & provenance disclosure -->
    <details
      data-testid="multimodal-slides-sources"
      :open="citationsOpen"
      class="overflow-hidden rounded-lg border border-border bg-background"
      @toggle="handleDetailsToggle"
    >
      <summary
        :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
      >
        <span>Sources &amp; provenance ({{ provenanceMeta.shortLabel }})</span>
        <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </summary>
      <div class="flex flex-col gap-2.5 border-t border-border px-3.5 py-3">
        <p class="font-inter text-xs font-medium leading-relaxed text-muted-foreground">
          {{ provenanceMeta.note }}
        </p>
        <div
          v-if="guide.sourceDependencies.length > 0"
          class="flex flex-col gap-2"
        >
          <div
            v-for="(dep, depIdx) in guide.sourceDependencies"
            :key="dep.canonicalUrl"
            :data-citation-id="depIdx + 1"
            :data-highlighted="highlightedCitation === depIdx + 1 ? 'true' : 'false'"
            :class="`flex flex-col gap-1 rounded-lg border px-3 py-2.5 ${
              highlightedCitation === depIdx + 1
                ? 'border-primary bg-source-highlight'
                : 'border-border bg-card'
            }`"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-[13px] font-semibold text-foreground break-words">
                [{{ depIdx + 1 }}] {{ dep.attribution }}
              </span>
              <span class="rounded-sm border border-border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground">
                {{ dep.license }}
              </span>
            </div>
            <span class="font-mono text-xs text-muted-foreground break-all">
              {{ dep.canonicalUrl }}
            </span>
          </div>
        </div>
      </div>
    </details>
  </div>
</template>
