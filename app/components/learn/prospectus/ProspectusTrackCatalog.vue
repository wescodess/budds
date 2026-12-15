<script setup lang="ts">
import { computed } from 'vue'
import { AlertTriangle, ExternalLink } from '@lucide/vue'
import {
  PROSPECTUS_AUTHORITY_PENDING_NOTICE,
  PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
  PROSPECTUS_BTN_OUTLINE,
  PROSPECTUS_CITE_PILL,
  PROSPECTUS_FOCUS_RING,
  PROSPECTUS_TAG_CHIP,
  type ProspectusLearnAccessState,
  type ProspectusTrackCardView,
  type ProspectusWithdrawalAuthorityStatus,
} from '~/utils/learn-m3-prospectus'

const props = withDefaults(defineProps<{
  tracks: readonly ProspectusTrackCardView[]
  selectedSlug: string
  activeTrack: ProspectusTrackCardView
  isSignedIn: boolean
  checkingAccess: boolean
  learnAccessState?: ProspectusLearnAccessState
  withdrawalAuthorityStatus?: ProspectusWithdrawalAuthorityStatus
}>(), {
  learnAccessState: undefined,
  withdrawalAuthorityStatus: 'resolved',
})

const emit = defineEmits<{
  'select-track': [slug: string]
  'start-track': [track: ProspectusTrackCardView]
}>()

const resolvedLearnAccessState = computed<ProspectusLearnAccessState>(() => {
  if (props.learnAccessState) return props.learnAccessState
  if (props.checkingAccess) return 'checking'
  return props.isSignedIn ? 'allowed' : 'guest'
})

const isCheckingAccess = computed(() => resolvedLearnAccessState.value === 'checking')
const isLearnAllowed = computed(() => resolvedLearnAccessState.value === 'allowed')
const isLearnDenied = computed(() => resolvedLearnAccessState.value === 'denied')
const isAuthorityResolved = computed(() => props.withdrawalAuthorityStatus === 'resolved')

const isStartTrackDisabled = computed(
  () => isCheckingAccess.value
    || isLearnDenied.value
    || !isAuthorityResolved.value
    || !props.activeTrack.preview.enrollmentAllowed,
)

function handleStartTrack() {
  if (isStartTrackDisabled.value) return
  emit('start-track', props.activeTrack)
}
</script>

<template>
  <section
    id="tracks-section"
    aria-labelledby="tracks-heading"
    data-testid="prospectus-tracks-section"
    class="border-b border-border py-9 sm:py-13"
  >
    <div class="mx-auto w-full max-w-[1120px] px-3.5 sm:px-6">
      <div class="mb-6">
        <p class="font-inter text-xs font-medium text-muted-foreground">
          10 flagship public starter tracks
        </p>
        <h2
          id="tracks-heading"
          class="mt-1 break-words text-2xl font-bold leading-tight tracking-tight text-foreground"
        >
          Curated CC BY 4.0 and Public Domain curricula, ready to inspect.
        </h2>
        <p class="mt-1.5 max-w-[60ch] break-words text-sm text-muted-foreground">
          Every flagship track is commercially cleared under CC BY 4.0 or Public Domain—or import your own course folder. Select a track to inspect its OER attributions, capability milestones, and non-scoring preview.
        </p>
      </div>

      <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.95fr)]">
        <div
          role="group"
          aria-label="10 public starter tracks"
          data-testid="prospectus-track-index"
          class="min-w-0 overflow-hidden rounded-xl border border-border bg-card"
        >
          <button
            v-for="item in tracks"
            :key="item.preview.slug"
            type="button"
            :data-testid="`prospectus-track-row-${item.preview.slug}`"
            aria-controls="track-dossier"
            :aria-pressed="selectedSlug === item.preview.slug"
            class="grid min-h-[56px] w-full grid-cols-[24px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 border-b border-border border-l-2 px-4 py-3 text-left transition-colors last:border-b-0 sm:grid-cols-[28px_minmax(0,1fr)_auto] motion-reduce:transition-none"
            :class="[
              PROSPECTUS_FOCUS_RING,
              selectedSlug === item.preview.slug
                ? 'border-l-primary bg-primary/10'
                : 'border-l-transparent hover:bg-secondary',
            ]"
            @click="emit('select-track', item.preview.slug)"
          >
            <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">
              {{ item.catalogNumber }}
            </span>
            <span class="min-w-0">
              <span class="block break-words text-sm font-semibold text-foreground">
                {{ item.preview.title }}
              </span>
              <span class="line-clamp-2 block break-words font-inter text-xs text-muted-foreground">
                {{ item.licenseSummaryLine }} · {{ item.compactSourceLine }}
              </span>
            </span>
            <span class="col-start-2 font-inter text-xs tabular-nums text-muted-foreground sm:col-start-auto sm:whitespace-nowrap">
              {{ item.cadenceLabel }}
            </span>
          </button>
        </div>

        <article
          id="track-dossier"
          aria-live="polite"
          data-testid="prospectus-track-dossier"
          class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-5"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5">
              <span :class="PROSPECTUS_CITE_PILL" data-testid="dossier-license-pill">
                {{ activeTrack.licenseSummaryLine }}
              </span>
              <span :class="PROSPECTUS_TAG_CHIP" data-testid="dossier-verification-badge">
                {{ activeTrack.verificationBadgeLabel }}
              </span>
            </div>
            <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground" data-testid="dossier-cadence">
              {{ activeTrack.cadenceLabel }}
            </span>
          </div>

          <div class="min-w-0 space-y-1.5">
            <h3 class="break-words text-xl font-bold leading-snug text-foreground" data-testid="dossier-title">
              {{ activeTrack.preview.title }}
            </h3>
            <p class="break-words text-sm text-muted-foreground" data-testid="dossier-summary">
              {{ activeTrack.preview.summary }}
            </p>
          </div>

          <div
            v-if="withdrawalAuthorityStatus === 'pending'"
            role="status"
            data-testid="dossier-authority-notice"
            class="rounded-lg border border-border bg-background p-3.5"
          >
            <p class="break-words text-sm text-muted-foreground">
              {{ PROSPECTUS_AUTHORITY_PENDING_NOTICE }}
            </p>
          </div>

          <div
            v-else-if="withdrawalAuthorityStatus === 'unavailable'"
            role="alert"
            data-testid="dossier-authority-notice"
            class="flex items-start gap-2.5 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-3.5"
          >
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <p class="min-w-0 flex-1 break-words text-sm text-foreground">
              {{ PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE }}
            </p>
          </div>

          <div
            v-else-if="activeTrack.preview.availability === 'source_withdrawn_suppressed'"
            role="alert"
            data-testid="dossier-withdrawal-alert"
            class="flex items-start gap-2.5 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-3.5"
          >
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <p class="min-w-0 flex-1 break-words text-sm text-foreground">
              {{ activeTrack.preview.suppressionNotice }}
            </p>
          </div>

          <div class="space-y-2 border-t border-border pt-3">
            <p class="font-inter text-xs font-medium text-muted-foreground">
              Primary OER sources &amp; commercial license attribution
            </p>
            <ul
              v-if="activeTrack.preview.sourceAttributionBadges.length > 0"
              class="space-y-2.5"
              data-testid="dossier-sources-list"
            >
              <li
                v-for="source in activeTrack.preview.sourceAttributionBadges"
                :key="source.sourceAlias"
                class="min-w-0 space-y-1"
              >
                <div class="flex flex-wrap items-baseline justify-between gap-2">
                  <p class="min-w-0 break-words text-sm font-medium text-foreground">
                    {{ source.title }} — {{ source.publisher }}
                  </p>
                  <a
                    :href="source.licenseUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="inline-flex min-h-11 items-center gap-1 rounded px-1 font-inter text-xs font-semibold text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:opacity-80"
                    :class="PROSPECTUS_FOCUS_RING"
                  >
                    <span>{{ source.licenseId }}</span>
                    <ExternalLink class="size-3 shrink-0" aria-hidden="true" />
                  </a>
                </div>
                <p class="break-words font-inter text-xs text-muted-foreground">
                  {{ source.attribution }}
                </p>
              </li>
            </ul>
            <p v-else class="text-sm text-muted-foreground">
              <template v-if="withdrawalAuthorityStatus === 'pending'">
                {{ PROSPECTUS_AUTHORITY_PENDING_NOTICE }}
              </template>
              <template v-else-if="withdrawalAuthorityStatus === 'unavailable'">
                {{ PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE }}
              </template>
              <template v-else>
                Source metadata is hidden while a rights withdrawal review is active.
              </template>
            </p>
          </div>

          <div class="space-y-2 border-t border-border pt-3">
            <p class="font-inter text-xs font-medium text-muted-foreground">
              <template v-if="activeTrack.preview.syllabusOutline.length > 0">
                Capability map preview ({{ activeTrack.preview.syllabusOutline.length }} milestones · {{ activeTrack.totalObjectives }} objectives · 7d → 14d → 30d gates)
              </template>
              <template v-else>
                Capability map preview (7d → 14d → 30d gates)
              </template>
            </p>
            <ul
              v-if="activeTrack.preview.syllabusOutline.length > 0"
              class="space-y-2"
              data-testid="dossier-milestones-list"
            >
              <li
                v-for="milestone in activeTrack.preview.syllabusOutline"
                :key="milestone.key"
                class="flex items-start gap-2 text-sm text-foreground"
              >
                <span aria-hidden="true" class="mt-0.5 text-primary">•</span>
                <div class="min-w-0 flex-1">
                  <span class="block break-words font-medium text-foreground">{{ milestone.title }}</span>
                  <span class="block break-words font-inter text-xs text-muted-foreground">
                    {{ milestone.objectives.map(obj => obj.title).join(' · ') }}
                  </span>
                </div>
              </li>
            </ul>
            <p v-else class="text-sm text-muted-foreground">
              <template v-if="withdrawalAuthorityStatus === 'pending'">
                {{ PROSPECTUS_AUTHORITY_PENDING_NOTICE }}
              </template>
              <template v-else>
                {{ PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE }}
              </template>
            </p>
          </div>

          <div
            v-if="activeTrack.preview.publicDemonstration"
            data-testid="dossier-public-demo"
            class="flex flex-col gap-1.5 rounded-r-lg border-l-2 border-primary bg-source-highlight px-3.5 py-3"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-inter text-xs font-medium text-foreground">
                Public preview · {{ activeTrack.preview.publicDemonstration.provenanceTier }} ({{ activeTrack.preview.publicDemonstration.provenanceLabel }})
              </span>
              <span class="font-inter text-xs text-muted-foreground">
                Disjoint · Awards no mastery
              </span>
            </div>
            <p class="break-words text-sm font-semibold text-foreground">
              {{ activeTrack.preview.publicDemonstration.title }}
            </p>
            <p class="break-words text-sm text-foreground" data-testid="dossier-demo-prompt">
              {{ activeTrack.preview.publicDemonstration.prompt }}
            </p>
            <p class="break-words font-inter text-xs text-muted-foreground">
              {{ activeTrack.preview.publicDemonstration.guidedPreviewNote }}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              data-testid="dossier-start-track-btn"
              :disabled="isStartTrackDisabled"
              :class="PROSPECTUS_BTN_OUTLINE"
              @click="handleStartTrack"
            >
              <template v-if="isCheckingAccess">
                Checking session…
              </template>
              <template v-else-if="isLearnDenied">
                Enrollment unavailable
              </template>
              <template v-else-if="withdrawalAuthorityStatus === 'pending'">
                Verifying sources…
              </template>
              <template v-else-if="!isAuthorityResolved || !activeTrack.preview.enrollmentAllowed">
                Temporarily paused
              </template>
              <template v-else-if="isLearnAllowed">
                Add track to Today’s Desk
              </template>
              <template v-else>
                Start free track
              </template>
            </button>
            <span class="font-inter text-xs font-medium text-muted-foreground">
              {{ activeTrack.preview.cadence.minimumDayMinutes }}-min Minimum Day ready · Free Explorer eligible
            </span>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>
