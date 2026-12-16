<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import {
  AlertTriangle,
  ArrowLeft,
  Copy,
  Headphones,
  Info,
  Layers,
  LoaderCircle,
  ShieldAlert,
} from '@lucide/vue'
import type { AudioMilestoneQuotaInput } from '#shared/learn-m4-multimodal-voids'
import {
  useLearnM4MultimodalStudio,
  type LearnM4MultimodalStudioController,
  type MultimodalDrillRatingConfirmResult,
} from '~/composables/useLearnM4MultimodalStudio'
import {
  MULTIMODAL_DEFAULT_MILESTONE_TITLE,
  MULTIMODAL_FOOTER_NOTE,
  MULTIMODAL_UNGRADED_LABEL,
  type MultimodalAudioChapterInput,
  type MultimodalAudioMediaAdapter,
  type MultimodalDrillRatedEvent,
  type MultimodalSm2RatingId,
  type MultimodalStudioMode,
} from '~/utils/learn-m4-multimodal-ui'
import MultimodalAudioBriefPane from './MultimodalAudioBriefPane.vue'
import MultimodalMaintenanceDrillPane from './MultimodalMaintenanceDrillPane.vue'
import MultimodalSlideGuidePane from './MultimodalSlideGuidePane.vue'

// All boolean props are strictly required (G-08: zero optional boolean props coercing undefined -> false).
const props = defineProps<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  audioLecture?: unknown
  audioChapters?: readonly MultimodalAudioChapterInput[] | null
  slideGuide?: unknown
  activeViewingLesson?: unknown
  drillItems?: readonly unknown[] | null
  oralTeachBackPrompt?: unknown
  oralTeachBackFeedback?: unknown
  quotaInput?: AudioMilestoneQuotaInput | null
  withdrawnCanonicalUrls?: ReadonlySet<string> | ReadonlyArray<string> | null
  subjectTitle?: string | null
  milestoneTitle?: string | null
  initialMode?: MultimodalStudioMode
  nowMs?: number
  playbackTickMs?: number
  mediaAdapter?: MultimodalAudioMediaAdapter | null
  studioController?: LearnM4MultimodalStudioController | null
  confirmDrillRating?: (event: MultimodalDrillRatedEvent) => Promise<MultimodalDrillRatingConfirmResult>
}>()

const emit = defineEmits<{
  'back-to-session': []
  'mode-change': [mode: MultimodalStudioMode]
  'drill-rated': [payload: MultimodalDrillRatedEvent]
}>()

const folioId = useId()
const suppressedHeadingId = `${folioId}-suppressed-heading`
const unavailableHeadingId = `${folioId}-unavailable-heading`
const emptyHeadingId = `${folioId}-empty-heading`

const folioRootRef = ref<HTMLElement | null>(null)
const mainHeadingRef = ref<HTMLHeadingElement | null>(null)
const suppressedHeadingRef = ref<HTMLHeadingElement | null>(null)

const controller: LearnM4MultimodalStudioController = props.studioController ?? useLearnM4MultimodalStudio({
  enabled: () => props.enabled,
  checkingAccess: () => props.checkingAccess,
  audioLecture: () => props.audioLecture,
  audioChapters: () => props.audioChapters,
  slideGuide: () => props.slideGuide,
  activeViewingLesson: () => props.activeViewingLesson,
  drillItems: () => props.drillItems,
  oralTeachBackPrompt: () => props.oralTeachBackPrompt,
  oralTeachBackFeedback: () => props.oralTeachBackFeedback,
  quotaInput: () => props.quotaInput,
  withdrawnCanonicalUrls: () => props.withdrawnCanonicalUrls,
  subjectTitle: () => props.subjectTitle,
  milestoneTitle: () => props.milestoneTitle,
  initialMode: props.initialMode,
  nowMs: () => props.nowMs,
  playbackTickMs: props.playbackTickMs,
  mediaAdapter: props.mediaAdapter,
  confirmDrillRating: props.confirmDrillRating,
  onModeChange: mode => emit('mode-change', mode),
  onDrillRated: payload => emit('drill-rated', payload),
})

const effectiveCheckingAccess = computed(() =>
  props.checkingAccess || controller.lifecycle.value === 'pending_access',
)

function handleModeSelect(mode: MultimodalStudioMode): void {
  const previousMode = controller.activeMode.value
  controller.setMode(mode)
  if (props.studioController && controller.activeMode.value !== previousMode) {
    emit('mode-change', controller.activeMode.value)
  }
}

async function handleRateDrillCard(rating: MultimodalSm2RatingId): Promise<void> {
  const confirmed = await controller.rateDrillCard(rating)
  if (props.studioController && confirmed) {
    emit('drill-rated', confirmed)
  }
}

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const modeOptions: ReadonlyArray<{
  readonly id: MultimodalStudioMode
  readonly label: string
}> = Object.freeze([
  { id: 'audio', label: 'Audio Brief' },
  { id: 'slides', label: 'Visual Slide Guide' },
  { id: 'drill', label: 'Maintenance Drill' },
])

const displayHeading = computed(() => {
  if (controller.lifecycle.value === 'suppressed') {
    return MULTIMODAL_DEFAULT_MILESTONE_TITLE
  }
  if (controller.lifecycle.value === 'unavailable') {
    return 'Multimodal Studio unavailable'
  }
  return controller.safeMilestoneTitle.value
})

const hasActiveArtifactData = computed(() => {
  if (controller.activeMode.value === 'audio') return controller.projectedLecture.value !== null
  if (controller.activeMode.value === 'slides') return controller.projectedSlideGuide.value !== null
  return controller.projectedDrillDeck.value !== null
})

const headerQuotaPill = computed(() => {
  if (controller.lifecycle.value === 'suppressed') {
    return {
      text: 'Source withdrawn · Suppressed',
      dotClass: 'bg-destructive',
    }
  }
  if (controller.lifecycle.value === 'unavailable') {
    return {
      text: 'Withheld · Verification required',
      dotClass: 'bg-destructive',
    }
  }
  return {
    text: controller.quotaView.value.pillText,
    dotClass: controller.quotaView.value.dotClass,
  }
})

const ratedCardsCount = computed(() => Object.keys(controller.ratedCards.value).length)

// Focus retention across lifecycle transitions (Learn Standard #17 / G-08):
// When transitioning from an interactive state to suppressed/unavailable/empty,
// retain keyboard focus cleanly inside the notice rather than dropping to document.body.
watch(
  () => controller.lifecycle.value,
  async (nextState, prevState) => {
    if (typeof document === 'undefined' || nextState === prevState) return
    const root = folioRootRef.value
    const active = document.activeElement
    const focusWasInside = Boolean(root && active && root.contains(active) && active !== document.body)
    if (!focusWasInside) return

    const capturedEpoch = controller.controllerEpoch.value
    await nextTick()
    if (controller.controllerEpoch.value !== capturedEpoch) return

    if (nextState === 'suppressed') {
      suppressedHeadingRef.value?.focus()
    }
    else if (nextState === 'unavailable' || nextState === 'empty' || nextState === 'pending_access') {
      mainHeadingRef.value?.focus()
    }
  },
)

function handleBackToSession(): void {
  if (effectiveCheckingAccess.value || controller.lifecycle.value === 'suppressed') return
  emit('back-to-session')
}

defineExpose({
  controller,
})
</script>

<template>
  <div
    v-if="controller.isEnabled.value"
    ref="folioRootRef"
    data-testid="multimodal-quiet-void-folio"
    :data-lifecycle="controller.lifecycle.value"
    :data-mode="controller.activeMode.value"
    :data-epoch="controller.controllerEpoch.value"
    class="w-full"
  >
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-tone="neutral"
      data-testid="multimodal-live-region"
      class="sr-only"
    >
      {{ controller.liveAnnouncement.value }}
    </div>

    <!-- Top editorial breadcrumb & Studio monthly audio quota pill -->
    <header class="mx-auto flex w-full max-w-[780px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3.5 pb-2 pt-5 sm:px-6">
      <div class="inline-flex min-w-0 items-center gap-2 font-inter text-[12.5px] font-medium text-muted-foreground">
        <span
          class="size-[7px] shrink-0 rounded-full bg-primary"
          aria-hidden="true"
        />
        <span
          data-testid="multimodal-subject-crumb"
          class="truncate"
        >
          {{ controller.safeSubjectTitle.value }}
        </span>
        <span aria-hidden="true">/</span>
        <span class="shrink-0 text-foreground">Multimodal Studio</span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <span
          data-testid="multimodal-quota-pill"
          class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-muted-foreground"
        >
          <span
            :class="`size-[7px] shrink-0 rounded-full ${headerQuotaPill.dotClass}`"
            aria-hidden="true"
          />
          <span class="break-words">{{ headerQuotaPill.text }}</span>
        </span>

        <button
          v-if="showBackAction && controller.lifecycle.value !== 'suppressed'"
          type="button"
          data-testid="multimodal-back-button"
          :disabled="effectiveCheckingAccess"
          :aria-disabled="effectiveCheckingAccess ? 'true' : undefined"
          :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="handleBackToSession"
        >
          <ArrowLeft class="size-4 shrink-0" aria-hidden="true" />
          <span>Back to session</span>
        </button>
      </div>
    </header>

    <!-- Centered 780px Single-Column Quiet Void Folio -->
    <div class="mx-auto flex min-h-[760px] w-full max-w-[780px] flex-col gap-[18px] px-3.5 pb-16 pt-2.5 sm:px-6">
      <!-- Intro heading + Provenance & Ungraded boundary pills -->
      <div class="flex flex-col gap-2.5">
        <h1
          ref="mainHeadingRef"
          tabindex="-1"
          data-testid="multimodal-heading"
          :class="`font-dm-sans text-2xl font-bold leading-[1.28] tracking-tight text-foreground break-words ${focusRingClass}`"
        >
          {{ displayHeading }}
        </h1>

        <div class="flex flex-wrap items-center gap-2">
          <span
            v-if="controller.lifecycle.value === 'suppressed'"
            data-testid="multimodal-provenance-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            <span
              class="size-[7px] shrink-0 rounded-full bg-[var(--learn-attention)]"
              aria-hidden="true"
            />
            <span>Rights-dependent source · Under review</span>
          </span>

          <span
            v-else-if="controller.lifecycle.value !== 'unavailable'"
            data-testid="multimodal-provenance-pill"
            class="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            <span
              :class="`size-[7px] shrink-0 rounded-full ${controller.activeProvenanceMeta.value.dotClass}`"
              aria-hidden="true"
            />
            <span>{{ controller.activeProvenanceMeta.value.shortLabel }}</span>
          </span>

          <span
            data-testid="multimodal-ungraded-pill"
            class="inline-flex max-w-full items-center rounded-sm border border-input bg-source-highlight px-2.5 py-1 font-inter text-xs font-medium text-foreground"
          >
            {{ MULTIMODAL_UNGRADED_LABEL }}
          </span>
        </div>
      </div>

      <!-- Inline 3-artifact mode switch using accessible button/aria-pressed controls -->
      <nav
        v-if="controller.lifecycle.value !== 'unavailable'"
        aria-label="Study artifacts"
        data-testid="multimodal-mode-switcher"
        class="grid grid-cols-1 gap-2 rounded-2xl border border-border bg-card p-1 sm:grid-cols-3"
      >
        <button
          v-for="mode in modeOptions"
          :key="mode.id"
          type="button"
          :data-testid="`multimodal-mode-${mode.id}`"
          :aria-pressed="controller.activeMode.value === mode.id"
          :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 py-2 font-dm-sans text-[13.5px] transition-colors ${
            controller.activeMode.value === mode.id
              ? 'border-primary bg-background font-semibold text-foreground'
              : 'border-transparent font-medium text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
          } ${focusRingClass}`"
          @click="handleModeSelect(mode.id)"
        >
          <Headphones
            v-if="mode.id === 'audio'"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <Layers
            v-else-if="mode.id === 'slides'"
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <Copy
            v-else
            class="size-4 shrink-0"
            aria-hidden="true"
          />
          <span>{{ mode.label }}</span>
        </button>
      </nav>

      <!-- Fail-closed Unavailable (#20 Disclosure Rejected or Invalid Envelope) -->
      <section
        v-if="controller.lifecycle.value === 'unavailable'"
        role="alert"
        :aria-labelledby="unavailableHeadingId"
        data-testid="multimodal-unavailable-panel"
        :data-reason="controller.unavailableReason.value ?? 'invalid_envelope'"
        class="flex flex-col gap-3.5 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <AlertTriangle
            class="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <h2
            :id="unavailableHeadingId"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground"
          >
            Study artifact withheld
          </h2>
        </div>

        <p class="text-sm leading-relaxed text-foreground break-words">
          {{ controller.unavailableMessage.value ?? 'This Multimodal Studio surface could not be verified for safe display and has been withheld.' }}
        </p>
      </section>

      <!-- Fail-closed Canonical Rights-Withdrawal Suppression (ZERO source strings/controls/citations) -->
      <section
        v-else-if="controller.lifecycle.value === 'suppressed'"
        role="alert"
        :aria-labelledby="suppressedHeadingId"
        data-testid="multimodal-suppressed-panel"
        class="flex flex-col gap-3.5 rounded-xl border border-border border-l-[3px] border-l-destructive bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <ShieldAlert
            class="mt-0.5 size-5 shrink-0 text-destructive"
            aria-hidden="true"
          />
          <div class="min-w-0">
            <h2
              :id="suppressedHeadingId"
              ref="suppressedHeadingRef"
              tabindex="-1"
              data-testid="multimodal-suppression-title"
              :class="`font-dm-sans text-lg font-semibold leading-snug text-foreground ${focusRingClass}`"
            >
              {{ controller.suppressionTitle.value }}
            </h2>
            <p
              data-testid="multimodal-suppression-notice"
              class="mt-2 text-sm leading-relaxed text-foreground break-words"
            >
              {{ controller.suppressionNotice.value }}
            </p>
          </div>
        </div>

        <p class="border-t border-border pt-3 font-inter text-xs font-medium text-muted-foreground">
          {{ controller.suppressionMeta.value }} · {{ controller.withdrawnSourceCount.value }} backing {{ controller.withdrawnSourceCount.value === 1 ? 'source' : 'sources' }} under review
        </p>
      </section>

      <!-- Empty artifact state -->
      <section
        v-else-if="controller.lifecycle.value === 'empty'"
        role="status"
        :aria-labelledby="emptyHeadingId"
        data-testid="multimodal-empty-panel"
        class="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div class="flex items-start gap-3">
          <Info
            class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
            aria-hidden="true"
          />
          <h2
            :id="emptyHeadingId"
            class="font-dm-sans text-lg font-semibold leading-snug text-foreground"
          >
            No artifact ready in this view yet
          </h2>
        </div>
        <p class="text-sm leading-relaxed text-muted-foreground">
          <template v-if="controller.activeMode.value === 'drill'">
            Maintenance drills include only concepts you have reached on Phase E independent or retained rungs. Switch to Audio Brief or Visual Slide Guide to review this milestone.
          </template>
          <template v-else>
            Switch to another study artifact above or return to your active session once this milestone resource is prepared.
          </template>
        </p>
      </section>

      <!-- Active Artifact Views (Ready or Pending Access) -->
      <template v-else>
        <section
          v-if="controller.lifecycle.value === 'pending_access' && !hasActiveArtifactData"
          role="status"
          aria-live="polite"
          data-testid="multimodal-pending-access-banner"
          class="flex items-start gap-2.5 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card p-5"
        >
          <LoaderCircle
            class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)] motion-safe:animate-spin"
            aria-hidden="true"
          />
          <div class="min-w-0">
            <h2 class="font-dm-sans text-base font-semibold leading-snug text-foreground">
              Checking Studio access
            </h2>
            <p class="mt-1 text-sm leading-relaxed text-muted-foreground">
              Confirming your server-verified Studio entitlement and monthly audio allowance before enabling interactive controls.
            </p>
          </div>
        </section>

        <MultimodalAudioBriefPane
          v-if="controller.activeMode.value === 'audio' && controller.projectedLecture.value"
          :lecture="controller.projectedLecture.value"
          :chapters="controller.resolvedAudioChapters.value"
          :active-chapter="controller.activeAudioChapter.value"
          :active-segment-index="controller.activeTranscriptSegmentIndex.value"
          :current-seconds="controller.currentSeconds.value"
          :duration-seconds="controller.lectureDurationSeconds.value"
          :playback-rate="controller.playbackRate.value"
          :is-playing="controller.isPlaying.value"
          :checking-access="effectiveCheckingAccess"
          :controls-disabled="controller.controlsDisabled.value"
          :playback-disabled="controller.audioPlaybackDisabled.value"
          :authorized-audio-url="controller.authorizedAudioUrl.value"
          :quota-view="controller.quotaView.value"
          :provenance-meta="controller.activeProvenanceMeta.value"
          :highlighted-citation="controller.highlightedCitation.value"
          :citations-open="controller.citationsOpen.value"
          :oral-prompt="controller.projectedOralPrompt.value"
          :oral-feedback="controller.projectedOralFeedback.value"
          :oral-suppressed="controller.oralTeachBackSuppressed.value"
          @bind-audio-element="controller.bindAudioElement($event)"
          @media-timeupdate="controller.handleMediaTimeUpdate($event)"
          @media-ended="controller.handleMediaEnded()"
          @media-error="controller.handleMediaError()"
          @toggle-playback="controller.togglePlayback()"
          @skip-back="controller.skipBackward()"
          @skip-forward="controller.skipForward()"
          @seek-seconds="controller.seekToSeconds($event.seconds, $event.announceCue)"
          @set-playback-rate="controller.setPlaybackRate($event)"
          @focus-citation="controller.focusCitation($event)"
          @update-citations-open="controller.setCitationsOpen($event)"
        />

        <MultimodalSlideGuidePane
          v-else-if="controller.activeMode.value === 'slides' && controller.projectedSlideGuide.value"
          :guide="controller.projectedSlideGuide.value"
          :slide-index="controller.slideIndex.value"
          :text-fallback-only="controller.textFallbackOnly.value"
          :checking-access="effectiveCheckingAccess"
          :controls-disabled="controller.controlsDisabled.value"
          :provenance-meta="controller.activeProvenanceMeta.value"
          :highlighted-citation="controller.highlightedCitation.value"
          :citations-open="controller.citationsOpen.value"
          @prev-slide="controller.previousSlide()"
          @next-slide="controller.nextSlide()"
          @goto-slide="controller.goToSlide($event)"
          @toggle-fallback="controller.toggleTextFallback()"
          @focus-citation="controller.focusCitation($event)"
          @update-citations-open="controller.setCitationsOpen($event)"
        />

        <MultimodalMaintenanceDrillPane
          v-else-if="controller.activeMode.value === 'drill' && controller.projectedDrillDeck.value"
          :deck="controller.projectedDrillDeck.value"
          :card-index="controller.cardIndex.value"
          :active-item="controller.activeDrillItem.value"
          :card-revealed="controller.cardRevealed.value"
          :drill-complete="controller.drillComplete.value"
          :remaining-seconds="controller.remainingDrillSeconds.value"
          :sm2-options="controller.activeDrillSm2Options.value"
          :rated-count="ratedCardsCount"
          :last-rating-note="controller.lastRatingNote.value"
          :checking-access="effectiveCheckingAccess"
          :controls-disabled="controller.controlsDisabled.value"
          :submitting-rating="controller.drillSubmitting.value"
          :rating-error="controller.drillRatingError.value"
          :rating-retryable="controller.drillRatingRetryable.value"
          :provenance-meta="controller.activeProvenanceMeta.value"
          @reveal-card="controller.revealDrillCard()"
          @rate-card="handleRateDrillCard($event)"
          @restart-drill="controller.restartDrill()"
        />

        <p
          v-if="controller.lifecycle.value === 'ready' || controller.lifecycle.value === 'pending_access'"
          class="border-t border-border pt-3 font-inter text-xs font-medium text-muted-foreground"
        >
          {{ MULTIMODAL_FOOTER_NOTE }}
        </p>
      </template>
    </div>
  </div>
</template>
