<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
  AlertTriangle,
  ChevronDown,
  LoaderCircle,
  Mic,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  ShieldAlert,
} from '@lucide/vue'
import type {
  PublicMilestoneLecture,
  PublicOralTeachBackFeedback,
  PublicOralTeachBackPrompt,
} from '#shared/learn-m4-multimodal-voids'
import {
  MULTIMODAL_PLAYBACK_RATES,
  MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES,
  MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES,
  formatPlaybackRateLabel,
  formatSpeakerRole,
  formatStudioSeconds,
  resolveCitationNumbers,
  type MultimodalAudioChapter,
  type MultimodalAudioQuotaView,
  type MultimodalPlaybackRate,
  type MultimodalProvenanceBadgeMeta,
} from '~/utils/learn-m4-multimodal-ui'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  lecture: PublicMilestoneLecture
  chapters: readonly MultimodalAudioChapter[]
  activeChapter: MultimodalAudioChapter | null
  activeSegmentIndex: number
  currentSeconds: number
  durationSeconds: number
  playbackRate: MultimodalPlaybackRate
  isPlaying: boolean
  checkingAccess: boolean
  controlsDisabled: boolean
  playbackDisabled: boolean
  authorizedAudioUrl: string | null
  quotaView: MultimodalAudioQuotaView
  provenanceMeta: MultimodalProvenanceBadgeMeta
  highlightedCitation: number | null
  citationsOpen: boolean
  oralPrompt: PublicOralTeachBackPrompt | null
  oralFeedback: PublicOralTeachBackFeedback | null
  oralSuppressed: boolean
}>()

const emit = defineEmits<{
  'bind-audio-element': [element: HTMLAudioElement | null]
  'media-timeupdate': [currentTime: number]
  'media-ended': []
  'media-error': []
  'toggle-playback': []
  'skip-back': []
  'skip-forward': []
  'seek-seconds': [payload: { seconds: number, announceCue: boolean }]
  'set-playback-rate': [rate: MultimodalPlaybackRate]
  'focus-citation': [citationNumber: number]
  'update-citations-open': [open: boolean]
}>()

const paneId = useId()
const scrubberId = `${paneId}-audio-scrubber`
const transcriptViewportRef = ref<HTMLElement | null>(null)
const audioElementRef = ref<HTMLAudioElement | null>(null)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const activeChapterLabel = computed(() => {
  if (!props.activeChapter || props.chapters.length === 0) {
    return 'Two-host concept brief'
  }
  return `Chapter ${props.activeChapter.index + 1} of ${props.chapters.length} · ${props.activeChapter.title}`
})

const playButtonLabel = computed(() => {
  if (props.checkingAccess) return props.quotaView.ctaLabel
  if (!props.quotaView.canPlayAudio) return props.quotaView.ctaLabel
  return props.isPlaying ? 'Pause' : 'Play'
})

const segmentCitationMap = computed(() =>
  props.lecture.transcriptSegments.map(seg =>
    resolveCitationNumbers(seg.citedSourceUrls, props.lecture.sourceDependencies),
  ),
)

// Keep the active transcript cue scrolled cleanly into view inside the bounded viewport.
watch(
  () => props.activeSegmentIndex,
  async (nextIdx) => {
    if (nextIdx < 0) return
    await nextTick()
    const viewport = transcriptViewportRef.value
    if (!viewport) return
    const activeRow = viewport.querySelector<HTMLElement>(`[data-segment-index="${nextIdx}"]`)
    if (!activeRow) return
    const targetTop = Math.max(0, activeRow.offsetTop - viewport.offsetTop)
    viewport.scrollTop = targetTop
  },
)

onMounted(() => {
  emit('bind-audio-element', audioElementRef.value)
})

onBeforeUnmount(() => {
  emit('bind-audio-element', null)
})

function handleAudioTimeUpdate(event: Event): void {
  const target = event.target as HTMLAudioElement | null
  if (!target || !Number.isFinite(target.currentTime)) return
  emit('media-timeupdate', target.currentTime)
}

function handleAudioEnded(): void {
  emit('media-ended')
}

function handleAudioError(): void {
  emit('media-error')
}

function handleScrubInput(event: Event): void {
  if (props.playbackDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const parsed = Number(target.value)
  if (!Number.isFinite(parsed)) return
  emit('seek-seconds', { seconds: parsed, announceCue: false })
}

function handleDetailsToggle(event: Event): void {
  const details = event.target as HTMLDetailsElement | null
  if (!details) return
  emit('update-citations-open', details.open)
}
</script>

<template>
  <div
    data-testid="multimodal-audio-pane"
    class="flex flex-col gap-4"
  >
    <audio
      ref="audioElementRef"
      data-testid="multimodal-audio-element"
      preload="none"
      class="sr-only"
      aria-hidden="true"
      :src="authorizedAudioUrl ?? undefined"
      @timeupdate="handleAudioTimeUpdate"
      @ended="handleAudioEnded"
      @error="handleAudioError"
    />

    <!-- Server-confirmed pending access or quota exceeded banner -->
    <div
      v-if="quotaView.bannerTone"
      role="status"
      aria-live="polite"
      :data-testid="checkingAccess ? 'multimodal-pending-access-banner' : 'multimodal-quota-banner'"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card px-3.5 py-3 text-foreground"
    >
      <LoaderCircle
        v-if="checkingAccess"
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
        aria-hidden="true"
      />
      <AlertTriangle
        v-else
        class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]"
        aria-hidden="true"
      />
      <div class="min-w-0">
        <div class="text-[13.5px] font-semibold leading-snug text-foreground">
          {{ quotaView.bannerTitle }}
        </div>
        <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground break-words">
          {{ quotaView.bannerCopy }}
        </p>
      </div>
    </div>

    <!-- Unified Quiet Void Folio Frame -->
    <section
      aria-label="Audio-synced concept brief"
      data-testid="multimodal-audio-frame"
      class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3.5 py-3 sm:px-[18px]">
        <span
          data-testid="multimodal-audio-chapter-label"
          class="font-inter text-[12.5px] font-medium text-foreground break-words"
        >
          {{ activeChapterLabel }}
        </span>
        <span
          data-testid="multimodal-audio-time-readout"
          data-tone="neutral"
          class="font-inter text-xs font-medium text-muted-foreground tabular-nums"
        >
          Two-host grounded lecture · {{ formatStudioSeconds(currentSeconds) }} / {{ formatStudioSeconds(durationSeconds) }}
        </span>
      </div>

      <div class="flex flex-col gap-4 px-3.5 py-5 sm:px-[18px]">
        <div class="flex flex-col gap-1.5">
          <h2
            data-testid="multimodal-audio-title"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground break-words"
          >
            {{ lecture.title }}
          </h2>
          <p
            v-if="lecture.summary"
            data-testid="multimodal-audio-summary"
            class="text-sm leading-relaxed text-muted-foreground break-words"
          >
            {{ lecture.summary }}
          </p>
        </div>

        <!-- Chapter navigation strip -->
        <div
          v-if="chapters.length > 0"
          role="group"
          aria-label="Lecture chapters"
          class="flex flex-wrap gap-1.5"
        >
          <button
            v-for="chapter in chapters"
            :key="chapter.id"
            type="button"
            :data-testid="`multimodal-audio-chapter-${chapter.id}`"
            :aria-pressed="activeChapter?.id === chapter.id"
            :disabled="checkingAccess"
            :aria-disabled="checkingAccess ? 'true' : undefined"
            :class="`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-inter text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
              activeChapter?.id === chapter.id
                ? 'border-primary bg-source-highlight text-foreground'
                : 'border-border bg-background text-muted-foreground hover:border-input hover:text-foreground'
            } ${focusRingClass}`"
            @click="emit('seek-seconds', { seconds: chapter.startSeconds, announceCue: true })"
          >
            <span class="font-mono tabular-nums">{{ formatStudioSeconds(chapter.startSeconds) }}</span>
            <span class="break-words text-left">{{ chapter.title }}</span>
          </button>
        </div>

        <!-- Bounded synced transcript viewport -->
        <div
          ref="transcriptViewportRef"
          role="region"
          tabindex="0"
          aria-label="Synced audio transcript"
          data-testid="multimodal-audio-transcript"
          :class="`flex max-h-[280px] flex-col gap-2 overflow-y-auto rounded-lg pb-2 pr-1 sm:max-h-[356px] ${focusRingClass}`"
        >
          <div
            v-for="(seg, idx) in lecture.transcriptSegments"
            :key="seg.segmentIndex"
            :data-segment-index="idx"
            :data-active="idx === activeSegmentIndex ? 'true' : 'false'"
            :data-testid="`multimodal-audio-cue-${seg.segmentIndex}`"
            :class="`flex items-start gap-1.5 rounded-lg border px-3 py-2 transition-colors ${
              idx === activeSegmentIndex
                ? 'border-primary bg-source-highlight'
                : 'border-border bg-background hover:border-input'
            }`"
          >
            <button
              type="button"
              :data-testid="`multimodal-audio-cue-btn-${seg.segmentIndex}`"
              :disabled="checkingAccess"
              :aria-disabled="checkingAccess ? 'true' : undefined"
              :aria-current="idx === activeSegmentIndex ? 'true' : undefined"
              :class="`flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-md py-0.5 text-left disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('seek-seconds', { seconds: seg.startSeconds, announceCue: true })"
            >
              <span
                :class="`shrink-0 pt-0.5 font-mono text-xs tabular-nums ${
                  idx === activeSegmentIndex ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'
                }`"
              >
                {{ formatStudioSeconds(seg.startSeconds) }}
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="font-inter text-xs font-medium text-muted-foreground">
                  {{ formatSpeakerRole(seg.speaker) }}
                </span>
                <span class="text-sm leading-relaxed text-foreground break-words">
                  {{ seg.text }}
                </span>
              </span>
            </button>

            <div
              v-if="lecture.sourceDependencies.length > 0 && (segmentCitationMap[idx]?.length ?? 0) > 0"
              class="-my-1 -mr-1.5 flex shrink-0 flex-wrap items-center"
            >
              <button
                v-for="cid in segmentCitationMap[idx]"
                :key="cid"
                type="button"
                :data-testid="`multimodal-audio-cite-${seg.segmentIndex}-${cid}`"
                :disabled="checkingAccess"
                :aria-disabled="checkingAccess ? 'true' : undefined"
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
        </div>
      </div>

      <!-- Docked lower audio transport strip -->
      <div
        aria-label="Audio playback controls"
        data-testid="multimodal-audio-dock"
        class="flex flex-col gap-3 border-t border-border bg-background px-3.5 py-4 sm:px-[18px]"
      >
        <div class="flex flex-col gap-1">
          <label
            :for="scrubberId"
            class="sr-only"
          >
            Seek audio timeline
          </label>
          <input
            :id="scrubberId"
            type="range"
            data-testid="multimodal-audio-scrubber"
            min="0"
            :max="durationSeconds"
            :value="Math.round(currentSeconds)"
            :disabled="playbackDisabled"
            :aria-disabled="playbackDisabled ? 'true' : undefined"
            :aria-valuetext="`${formatStudioSeconds(currentSeconds)} of ${formatStudioSeconds(durationSeconds)}`"
            :class="`h-11 w-full cursor-pointer bg-transparent accent-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-45 ${focusRingClass}`"
            @input="handleScrubInput"
          >
          <div class="flex items-center justify-between gap-2 font-mono text-xs text-muted-foreground tabular-nums">
            <span>{{ formatStudioSeconds(currentSeconds) }}</span>
            <span class="truncate font-inter text-xs font-medium text-muted-foreground">
              {{ activeChapter?.title ?? lecture.title }}
            </span>
            <span>{{ formatStudioSeconds(durationSeconds) }}</span>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-x-3.5 gap-y-2.5">
          <div class="inline-flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="multimodal-audio-skip-back"
              aria-label="Skip back -15s"
              :disabled="playbackDisabled"
              :aria-disabled="playbackDisabled ? 'true' : undefined"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('skip-back')"
            >
              <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
              <span>-15s</span>
            </button>

            <button
              type="button"
              data-testid="multimodal-audio-play"
              :disabled="playbackDisabled"
              :aria-disabled="playbackDisabled ? 'true' : undefined"
              :aria-pressed="isPlaying"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('toggle-playback')"
            >
              <Pause
                v-if="isPlaying && !playbackDisabled"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              <Play
                v-else
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              <span>{{ playButtonLabel }}</span>
            </button>

            <button
              type="button"
              data-testid="multimodal-audio-skip-forward"
              aria-label="Skip forward +15s"
              :disabled="playbackDisabled"
              :aria-disabled="playbackDisabled ? 'true' : undefined"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('skip-forward')"
            >
              <RotateCw class="size-4 shrink-0" aria-hidden="true" />
              <span>+15s</span>
            </button>
          </div>

          <div
            role="group"
            aria-label="Playback speed"
            class="inline-flex flex-wrap items-center gap-1"
          >
            <button
              v-for="rate in MULTIMODAL_PLAYBACK_RATES"
              :key="rate"
              type="button"
              :data-testid="`multimodal-audio-speed-${rate}`"
              :aria-pressed="playbackRate === rate"
              :disabled="playbackDisabled"
              :aria-disabled="playbackDisabled ? 'true' : undefined"
              :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-2 py-1 font-inter text-xs font-medium tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                playbackRate === rate
                  ? 'border-primary bg-source-highlight text-foreground'
                  : 'border-border bg-background text-muted-foreground hover:border-input hover:text-foreground'
              } ${focusRingClass}`"
              @click="emit('set-playback-rate', rate)"
            >
              {{ formatPlaybackRateLabel(rate) }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Optional Oral Teach-Back (SPEAK) Practice Disclosure when provided -->
    <section
      v-if="oralSuppressed"
      role="alert"
      data-testid="multimodal-oral-suppressed"
      class="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-destructive bg-card px-4 py-3.5"
    >
      <ShieldAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      <div class="min-w-0">
        <div class="text-sm font-semibold text-foreground">
          {{ MULTIMODAL_WITHDRAWN_SUPPRESSED_TITLES.oral_teach_back }}
        </div>
        <p class="mt-1 text-[13px] leading-relaxed text-foreground break-words">
          {{ MULTIMODAL_WITHDRAWN_SUPPRESSION_NOTICES.oral_teach_back }}
        </p>
      </div>
    </section>

    <details
      v-else-if="oralPrompt"
      data-testid="multimodal-oral-teach-back"
      class="overflow-hidden rounded-lg border border-border bg-background"
    >
      <summary
        :class="`flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 py-2.5 font-inter text-xs font-medium text-foreground hover:bg-secondary [&::-webkit-details-marker]:hidden ${focusRingClass}`"
      >
        <span class="inline-flex items-center gap-2">
          <Mic class="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span>Oral teach-back practice ({{ oralPrompt.protocolCode }} · ungraded)</span>
        </span>
        <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </summary>
      <div class="flex flex-col gap-3 border-t border-border px-3.5 py-3">
        <div class="text-sm font-semibold text-foreground break-words">
          {{ oralPrompt.title }}
        </div>
        <p
          v-if="oralPrompt.prompt"
          class="text-sm leading-relaxed text-foreground break-words"
        >
          {{ oralPrompt.prompt }}
        </p>
        <p class="font-inter text-xs font-medium text-muted-foreground">
          Target speaking length: {{ oralPrompt.targetDurationSeconds }}s · Transcript fallback supported · Does not award mastery.
        </p>

        <div
          v-if="oralFeedback"
          data-testid="multimodal-oral-feedback"
          class="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
        >
          <div class="flex flex-wrap items-center gap-2 font-inter text-xs font-medium text-muted-foreground">
            <span class="rounded-sm border border-border bg-background px-2 py-0.5 text-foreground">
              Intelligibility: {{ oralFeedback.intelligibilityBand?.replaceAll('_', ' ') }}
            </span>
            <span class="rounded-sm border border-border bg-background px-2 py-0.5 text-foreground">
              Structure: {{ oralFeedback.organizationBand?.replaceAll('_', ' ') }}
            </span>
          </div>
          <ul
            v-if="oralFeedback.conceptCoverageNotes.length > 0"
            class="flex flex-col gap-1.5"
          >
            <li
              v-for="(note, nIdx) in oralFeedback.conceptCoverageNotes"
              :key="nIdx"
              class="flex items-start gap-2 text-[13px] leading-relaxed text-foreground break-words"
            >
              <span class="mt-2 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              <span>{{ note }}</span>
            </li>
          </ul>
          <p
            v-if="oralFeedback.followUpPrompt"
            class="font-inter text-xs font-medium text-muted-foreground break-words"
          >
            Follow-up prompt: {{ oralFeedback.followUpPrompt }}
          </p>
        </div>
      </div>
    </details>

    <!-- Sources & provenance disclosure -->
    <details
      data-testid="multimodal-audio-sources"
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
          v-if="lecture.sourceDependencies.length > 0"
          class="flex flex-col gap-2"
        >
          <div
            v-for="(dep, depIdx) in lecture.sourceDependencies"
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
