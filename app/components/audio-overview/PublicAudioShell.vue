<script setup lang="ts">
import { useTeachingQuery } from '~/composables/useTeachingQuery'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'

import { toast } from 'vue-sonner'
import { getErrorMessage } from '~~/shared/errors'
import { ref, computed, watch } from 'vue'
import { Pause, Play, Rewind, FastForward, Download } from '@lucide/vue'
import { api } from '#convex/api'
import { buildContinuousPlaybackTurns, createAudioOverviewPlayback, type AudioOverviewTurn } from '~/composables/useAudioOverviewStore'
import LearnOpenCheckNotice from '~/components/learn/OpenCheckNotice.vue'
import LearnTeachingLoadingState from '~/components/learn/TeachingLoadingState.vue'

const props = defineProps<{
  token: string
}>()

const tokenRef = computed(() => props.token)

const overviewQuery = useTeachingQuery(
  api.audioOverviews.getByShareToken,
  computed(() => ({ token: tokenRef.value })),
)
const turnUrlQuery = useTeachingQuery(
  api.audioOverviews.getTurnUrlsByShareToken,
  computed(() => ({ token: tokenRef.value })),
)
const v2PlaybackQuery = useTeachingQuery(
  api.audioOverviewV2.getPlaybackByShareToken,
  computed(() => ({ token: tokenRef.value })),
)
const { data: overviewData } = overviewQuery
const { data: turnUrlData } = turnUrlQuery
const { data: v2PlaybackData } = v2PlaybackQuery
const readQueries = [overviewQuery, turnUrlQuery, v2PlaybackQuery]
const readFailure = computed(() => readQueries.map(query => query.failure.value).find(Boolean) ?? null)
const readBlocked = computed(() => Boolean(readFailure.value))
const userSession = LEARN_MEASUREMENT_CAPABILITIES.responses && typeof useUserSession === 'function'
  ? useUserSession()
  : null
const isAnonymousVisitor = computed(() => {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !userSession) return false
  return userSession.loggedIn?.value !== true && !userSession.user?.value
})
function retryRead() {
  for (const query of readQueries) if (query.failure.value) void query.refresh?.()
}

type PublicOverview = {
  title: string
  turns: AudioOverviewTurn[]
  voiceProfile: { hostA: string, hostB: string }
  hostNames?: { hostA: string, hostB: string }
  totalDurationMs: number
  sourceDocumentIds: string[]
  sourceFilenames: string[]
  publishedAt: number | null
}

type V2PublicPlayback = {
  schemaVersion: 2
  title: string
  totalDurationMs: number
  voiceProfile: { hostA: string, hostB: string }
  hostNames: { hostA: string, hostB: string }
  publishedAt: number | null
  sourceManifest: { sources: Array<{ sourceId: string, displayReference: string }> }
  scenes: Array<{ sceneId: string, order: number, durationMs: number }>
  utterances: Array<{
    utteranceId: string
    sceneId: string
    order: number
    speaker: 'host_a' | 'host_b'
    text: string
    pauseAfterMs?: number
    alignmentStartMs?: number
    sourceIds?: string[]
    wordTimings?: { word: string, start: number, end: number }[]
  }>
}

const v2Playback = computed<V2PublicPlayback | null>(() => readBlocked.value ? null : (v2PlaybackData.value as V2PublicPlayback | null | undefined) ?? null)
const overview = computed<PublicOverview | null>(() => {
  if (v2Playback.value) {
    return {
      title: v2Playback.value.title,
      turns: buildContinuousPlaybackTurns(
        v2Playback.value.scenes,
        v2Playback.value.utterances,
        v2Playback.value.totalDurationMs,
      ),
      voiceProfile: v2Playback.value.voiceProfile,
      hostNames: v2Playback.value.hostNames,
      totalDurationMs: v2Playback.value.totalDurationMs,
      sourceDocumentIds: [],
      sourceFilenames: v2Playback.value.sourceManifest.sources.map(source => source.displayReference),
      publishedAt: v2Playback.value.publishedAt,
    }
  }
  return readBlocked.value ? null : (overviewData.value as PublicOverview | null | undefined) ?? null
})
const isContinuousPlayback = computed(() => v2Playback.value?.schemaVersion === 2)
const continuousMediaUrl = computed(() => v2Playback.value
  ? `/api/audio-overview/public/${encodeURIComponent(props.token)}/media`
  : null)
const turns = computed<AudioOverviewTurn[]>(() => overview.value?.turns ?? [])
const hostNames = computed(() => overview.value?.hostNames ?? { hostA: 'Host A', hostB: 'Host B' })
const turnUrls = computed<(string | null)[]>(() => isContinuousPlayback.value || readBlocked.value
  ? []
  : (turnUrlData.value as (string | null)[] | null | undefined) ?? [])
const sourceFilenames = computed<string[]>(() => overview.value?.sourceFilenames ?? [])

const playback = createAudioOverviewPlayback()
const {
  currentTimeMs, totalDurationMs, activeTurn, isPlaying, playbackRate,
  currentTurnIndex, currentAudioTimeSec,
  magnitude: visualizerMagnitude,
  togglePlay, skip, seek, setSpeed, loadOverview, attachAudio,
} = playback

const audioEl = ref<HTMLAudioElement | null>(null)
const preloadEl = ref<HTMLAudioElement | null>(null)

watch([audioEl, preloadEl], ([el, pre]) => {
  if (el) attachAudio(el, pre)
}, { immediate: true })

watch(readBlocked, (blocked) => {
  if (blocked && import.meta.client) playback.dismiss()
}, { immediate: true, flush: 'sync' })

const loading = computed(() => {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
    return Boolean(overviewQuery.pending?.value || v2PlaybackQuery.pending?.value)
  }
  return overviewData.value === undefined || v2PlaybackData.value === undefined
})
const notFound = computed(() => {
  if (LEARN_MEASUREMENT_CAPABILITIES.responses) {
    return !loading.value && !readFailure.value && overviewData.value === null && v2PlaybackData.value === null
  }
  return overviewData.value === null && v2PlaybackData.value === null
})

const PUBLIC_SENTINEL_ID = 'public-playback' as unknown as import('../../../convex/_generated/dataModel').Id<'audioOverviews'>

watch(
  [() => turns.value, () => turnUrls.value, () => overview.value, () => continuousMediaUrl.value, () => readBlocked.value],
  ([nextTurns, nextUrls, ov, nextContinuousUrl, blocked]) => {
    if (!import.meta.client) return
    if (blocked || !ov) return
    if (nextTurns.length === 0) return
    if (isContinuousPlayback.value && !nextContinuousUrl) return
    if (!isContinuousPlayback.value && nextTurns.length !== nextUrls.length) return
    loadOverview({
      overviewId: PUBLIC_SENTINEL_ID,
      folderId: null,
      title: ov.title,
      hostNames: ov.hostNames,
      turns: nextTurns,
      turnUrls: nextUrls,
      playbackMode: isContinuousPlayback.value ? 'continuous' : 'segmented',
      continuousMediaUrl: nextContinuousUrl,
    })
  },
  { immediate: true, deep: true },
)

const speedOptions = [1, 1.2, 1.5, 2] as const
type SpeedOption = typeof speedOptions[number]
const speedMenuOpen = ref(false)

function formatMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

const totalLabel = computed(() => formatMs(totalDurationMs.value))
const currentLabel = computed(() => formatMs(currentTimeMs.value))

const progressPercent = computed(() => {
  if (totalDurationMs.value <= 0) return 0
  return Math.max(0, Math.min(100, (currentTimeMs.value / totalDurationMs.value) * 100))
})

function handleScrubInput(event: Event) {
  const target = event.target as HTMLInputElement
  const ratio = Number(target.value) / 1000
  const abs = Math.round(ratio * totalDurationMs.value)
  seek(abs)
}

function toggleSpeedMenu() { speedMenuOpen.value = !speedMenuOpen.value }
function pickSpeed(speed: SpeedOption) {
  setSpeed(speed)
  speedMenuOpen.value = false
}

const publishedLabel = computed(() => {
  if (!overview.value?.publishedAt) return ''
  const d = new Date(overview.value.publishedAt)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
})

const hasMissingTurnUrl = computed(() => {
  if (isContinuousPlayback.value) return false
  if (turns.value.length === 0) return false
  return turnUrls.value.some(url => url === null)
})

const downloading = ref(false)
async function handleDownload() {
  if (downloading.value || readBlocked.value) return
  downloading.value = true
  try {
    const { downloadOverview } = useAudioOverviewDownload()
    const result = await downloadOverview({
      title: overview.value?.title ?? 'audio-overview',
      turnUrls: turnUrls.value,
      mediaUrl: continuousMediaUrl.value,
    })
    const issues = result.failed.length + result.skipped
    if (issues > 0) {
      const failedLabel = result.failed.length > 0
        ? ` (failed: ${result.failed.map(f => `#${f.index + 1}`).join(', ')})`
        : ''
      toast.warning(`Downloaded ${result.fetched} of ${result.total} segments — ${result.filename}${failedLabel}`)
    }
    else {
      toast.success(`Downloaded ${result.filename}`)
    }
  }
  catch (err) {
    toast.error(getErrorMessage(err, 'Download failed'))
  }
  finally {
    downloading.value = false
  }
}

const activeHostGlowStyle = computed(() => ({
  transform: `scale(${1 + visualizerMagnitude.value * 0.08})`,
}))

const ringOuterStyle = computed(() => ({
  transform: `scale(${1.3 + visualizerMagnitude.value * 0.15})`,
  opacity: `${0.15 + visualizerMagnitude.value * 0.2}`,
}))

const ringMiddleStyle = computed(() => ({
  transform: `scale(${1.15 + visualizerMagnitude.value * 0.12})`,
  opacity: `${0.35 + visualizerMagnitude.value * 0.3}`,
}))
</script>

<template>
  <div
    v-if="readFailure"
    class="flex min-h-[60vh] flex-1 items-center justify-center p-6"
  >
    <LearnOpenCheckNotice
      v-if="!readFailure.retryable"
      :failure="readFailure"
      density="page"
      :anonymous-share="isAnonymousVisitor"
      class="w-full max-w-2xl"
      data-testid="audio-read-paused"
    />
    <div v-else role="alert" data-testid="audio-read-error" class="max-w-md rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm leading-6 text-destructive forced-colors:border-current"><p>Could not load this audio overview.</p><button type="button" data-testid="audio-read-retry" class="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" @click="retryRead">Try again</button></div>
  </div>

  <div
    v-else-if="loading"
    data-testid="public-audio-loading"
    class="flex min-h-[60vh] flex-1 items-center justify-center text-muted-foreground"
    :class="LEARN_MEASUREMENT_CAPABILITIES.responses ? 'p-6' : undefined"
  >
    <LearnTeachingLoadingState
      v-if="LEARN_MEASUREMENT_CAPABILITIES.responses"
      label="Loading audio overview…"
      class="max-w-md"
    />
    <p v-else class="font-inter text-sm">Loading audio overview…</p>
  </div>

  <div
    v-else-if="notFound"
    data-testid="public-audio-not-found"
    class="mx-auto flex min-h-[60vh] w-full max-w-md flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
  >
    <div class="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
      <svg class="h-5 w-5 text-muted-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM12 8v4M12 16h.01" />
      </svg>
    </div>
    <h2 class="font-dm-sans text-xl font-semibold text-foreground">This link is no longer active</h2>
    <p class="font-inter text-sm text-muted-foreground">
      The audio overview may have been unshared or never existed.
    </p>
    <NuxtLink to="/" class="font-inter text-sm font-medium text-primary hover:underline">
      Create your own audio overview in Budds →
    </NuxtLink>
  </div>

  <div
    v-else-if="overview"
    data-testid="public-audio-shell"
    class="flex min-h-[var(--mobile-vh,100dvh)] flex-col gap-6 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:p-6"
  >
    <header class="mx-auto flex w-full max-w-4xl items-center justify-between">
      <NuxtLink
        to="/"
        class="flex items-center gap-2 font-dm-sans text-sm font-bold tracking-tight"
      >
        <span class="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
          </svg>
        </span>
        <span class="hidden sm:inline">Budds · Learning Compiler</span>
        <span class="sm:hidden">Budds</span>
      </NuxtLink>
      <NuxtLink
        to="/"
        data-testid="public-audio-open-in-budds"
        class="inline-flex items-center gap-1.5 rounded-md border border-primary/40 px-3 py-1.5 font-inter text-xs font-medium text-primary transition-colors hover:bg-primary/10"
      >
        Open in Budds
      </NuxtLink>
    </header>

    <div class="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <div>
        <p class="font-inter text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Shared audio overview
        </p>
        <h1 data-testid="public-audio-title" class="mt-1 font-dm-sans text-2xl font-bold text-foreground sm:text-3xl">
          {{ overview.title }}
        </h1>
        <p class="mt-1 font-inter text-xs text-muted-foreground">
          {{ totalLabel }} total · {{ turns.length }} turns<template v-if="publishedLabel"> · shared {{ publishedLabel }}</template>
        </p>
      </div>

      <section class="grid grid-cols-2 gap-3 sm:gap-4">
        <div
          class="relative flex flex-col items-center gap-2 rounded-xl border p-4 transition-colors sm:gap-3 sm:p-6"
          :class="activeTurn?.speaker === 'host_a' ? 'border-primary/70 bg-card' : 'border-border/60 bg-card/60 opacity-80'"
        >
          <div class="relative flex h-16 w-16 items-center justify-center sm:h-24 sm:w-24">
            <span
              v-if="activeTurn?.speaker === 'host_a'"
              class="pointer-events-none absolute h-16 w-16 rounded-full border border-primary/60 transition-[transform,opacity] sm:h-24 sm:w-24"
              :style="ringOuterStyle"
              aria-hidden="true"
            />
            <span
              v-if="activeTurn?.speaker === 'host_a'"
              class="pointer-events-none absolute h-16 w-16 rounded-full border border-primary/80 transition-[transform,opacity] sm:h-24 sm:w-24"
              :style="ringMiddleStyle"
              aria-hidden="true"
            />
            <span
              class="h-16 w-16 rounded-full bg-primary transition-[transform,box-shadow] sm:h-24 sm:w-24"
              :class="activeTurn?.speaker === 'host_a' ? 'shadow-[0_0_40px_rgba(245,158,11,0.55)]' : ''"
              :style="activeTurn?.speaker === 'host_a' ? activeHostGlowStyle : undefined"
              aria-hidden="true"
            />
          </div>
          <div class="text-center">
            <p class="font-dm-sans text-sm font-medium text-foreground">{{ hostNames.hostA }} · Expert</p>
            <p
              class="mt-0.5 font-inter text-xs"
              :class="activeTurn?.speaker === 'host_a' ? 'text-primary' : 'text-muted-foreground'"
            >
              {{ activeTurn?.speaker === 'host_a' ? 'Speaking' : '—' }}
            </p>
          </div>
        </div>
        <div
          class="relative flex flex-col items-center gap-2 rounded-xl border p-4 transition-colors sm:gap-3 sm:p-6"
          :class="activeTurn?.speaker === 'host_b' ? 'border-primary/70 bg-card' : 'border-border/60 bg-card/60 opacity-80'"
        >
          <div class="relative flex h-16 w-16 items-center justify-center sm:h-24 sm:w-24">
            <span
              v-if="activeTurn?.speaker === 'host_b'"
              class="pointer-events-none absolute h-16 w-16 rounded-full border border-accent/60 transition-[transform,opacity] sm:h-24 sm:w-24"
              :style="ringOuterStyle"
              aria-hidden="true"
            />
            <span
              v-if="activeTurn?.speaker === 'host_b'"
              class="pointer-events-none absolute h-16 w-16 rounded-full border border-accent/80 transition-[transform,opacity] sm:h-24 sm:w-24"
              :style="ringMiddleStyle"
              aria-hidden="true"
            />
            <span
              class="h-16 w-16 rounded-full bg-accent transition-[transform,box-shadow] sm:h-24 sm:w-24"
              :class="activeTurn?.speaker === 'host_b' ? 'shadow-[0_0_40px_rgba(252,211,77,0.55)]' : ''"
              :style="activeTurn?.speaker === 'host_b' ? activeHostGlowStyle : undefined"
              aria-hidden="true"
            />
          </div>
          <div class="text-center">
            <p class="font-dm-sans text-sm font-medium text-foreground">{{ hostNames.hostB }} · Learner</p>
            <p
              class="mt-0.5 font-inter text-xs"
              :class="activeTurn?.speaker === 'host_b' ? 'text-primary' : 'text-muted-foreground'"
            >
              {{ activeTurn?.speaker === 'host_b' ? 'Speaking' : '—' }}
            </p>
          </div>
        </div>
      </section>

      <AudioOverviewSyncedTranscript
        data-testid="public-audio-active-quote"
        class="max-w-2xl self-center px-4 font-dm-sans"
        :turns="turns"
        :current-turn-index="currentTurnIndex"
        :current-time-sec="currentAudioTimeSec"
        :is-playing="isPlaying"
        max-height="280px"
        :on-seek="seek"
        :host-names="hostNames"
      />

      <div
        v-if="hasMissingTurnUrl"
        class="rounded-lg border border-rose-400/50 bg-rose-950/40 p-3 text-center font-inter text-xs text-rose-200"
      >
        An audio segment couldn't be loaded. Try reloading the page.
      </div>

      <section class="rounded-xl border border-border/60 bg-card p-4 sm:p-5">
        <div class="flex items-center gap-3">
          <span class="w-12 font-inter text-xs tabular-nums text-muted-foreground">{{ currentLabel }}</span>
          <input
            type="range"
            min="0"
            max="1000"
            :value="Math.round(progressPercent * 10)"
            data-testid="public-audio-scrubber"
            class="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-border/40 accent-primary"
            @input="handleScrubInput"
          >
          <span class="w-12 text-right font-inter text-xs tabular-nums text-muted-foreground">{{ totalLabel }}</span>
        </div>

        <div class="mt-4 grid grid-cols-3 items-center gap-2">
          <div />
          <div class="flex items-center justify-center gap-3">
            <button
              type="button"
              data-testid="public-audio-skip-back"
              aria-label="Skip back 10 seconds"
              class="inline-flex h-10 w-10 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent/20"
              @click="skip(-10000)"
            >
              <Rewind class="h-4 w-4" />
            </button>
            <button
              type="button"
              data-testid="public-audio-play-btn"
              :aria-label="isPlaying ? 'Pause' : 'Play'"
              class="inline-flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-[1.03]"
              @click="togglePlay"
            >
              <Pause v-if="isPlaying" class="h-5 w-5" />
              <Play v-else class="h-5 w-5" />
            </button>
            <button
              type="button"
              data-testid="public-audio-skip-forward"
              aria-label="Skip forward 10 seconds"
              class="inline-flex h-10 w-10 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent/20"
              @click="skip(10000)"
            >
              <FastForward class="h-4 w-4" />
            </button>
          </div>
          <div />
        </div>

        <div class="mt-2 flex items-center justify-center gap-2">
          <div class="relative">
            <button
              type="button"
              data-testid="public-audio-speed-btn"
              class="inline-flex h-8 items-center gap-1 rounded-full border border-border/60 bg-background px-3 font-inter text-xs font-medium text-foreground transition-colors hover:bg-accent/20"
              @click="toggleSpeedMenu"
            >
              {{ playbackRate }}x
              <span aria-hidden="true" class="text-muted-foreground">▾</span>
            </button>
            <div
              v-if="speedMenuOpen"
              class="absolute bottom-full left-0 z-10 mb-2 min-w-24 rounded-lg border border-border/60 bg-card p-1 shadow-md"
            >
              <button
                v-for="opt in speedOptions"
                :key="opt"
                type="button"
                class="block w-full rounded-md px-3 py-1.5 text-left font-inter text-xs hover:bg-accent/20"
                :class="opt === playbackRate ? 'text-primary' : 'text-foreground'"
                @click="pickSpeed(opt)"
              >
                {{ opt }}x
              </button>
            </div>
          </div>
          <button
            type="button"
            data-testid="public-audio-download-btn"
            aria-label="Download audio overview"
            :disabled="downloading || (!continuousMediaUrl && turnUrls.length === 0)"
            class="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border/60 bg-background text-foreground transition-colors hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-50"
            @click="handleDownload"
          >
            <Download class="h-3.5 w-3.5" :class="downloading ? 'animate-pulse' : ''" />
          </button>
        </div>
      </section>

      <section v-if="sourceFilenames.length > 0">
        <p class="font-inter text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Sources grounding this overview
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <span
            v-for="(label, i) in sourceFilenames"
            :key="i"
            class="rounded-md border border-border/60 bg-card/70 px-2 py-1 font-inter text-xs text-muted-foreground"
          >
            {{ label }}
          </span>
        </div>
      </section>
    </div>

    <footer class="mx-auto mt-auto w-full max-w-4xl border-t border-border/60 pt-6 text-center">
      <NuxtLink to="/" class="font-inter text-sm font-medium text-primary hover:underline">
        Create your own audio overview in Budds →
      </NuxtLink>
    </footer>

    <audio ref="audioEl" preload="metadata" class="hidden" />
    <audio ref="preloadEl" preload="auto" class="hidden" />
  </div>
</template>
