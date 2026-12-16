<script setup lang="ts">
import { BookOpen, Check, GitFork } from '@lucide/vue'
import type { CreatorTrackDiscipline, CreatorTrackEnrollmentResult, PublicCreatorTrackProjection } from '#shared/learn-m5-creator-tracks'
import { CREATOR_TRACK_DISCIPLINE_LABELS } from '~/composables/useLearnM5CreatorTracks'

// All boolean props are strictly required (G-08).
defineProps<{
  checkingAccess: boolean; enrollDisabled: boolean; forkDisabled: boolean; isEnrolled: boolean
  tracks: readonly PublicCreatorTrackProjection[]; activeTrack: PublicCreatorTrackProjection
  enrollment: CreatorTrackEnrollmentResult | null; availableDisciplines: readonly CreatorTrackDiscipline[]
  disciplineFilter: 'all' | CreatorTrackDiscipline
}>()

const emit = defineEmits<{ 'filter-discipline': [filter: 'all' | CreatorTrackDiscipline]; 'select-track': [trackId: string]; 'enroll': []; 'fork': [] }>()
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const plural = (n: number, s: string) => `${n} ${n === 1 ? s : `${s}s`}`
const licenseSummary = (t: PublicCreatorTrackProjection) => [...new Set(t.sources.map(s => s.licenseId))].join(' · ')
const digestShort = (d?: string) => (d ? `sha256:${d.slice(0, 8)}…${d.slice(-4)}` : 'verified')
</script>

<template>
  <div data-testid="creator-track-directory-frame" class="flex flex-col overflow-hidden rounded-2xl border border-border bg-card">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
      <span class="font-inter text-xs font-medium text-foreground">Open Track Directory · budds.track.v1</span>
      <span class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground">
        <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" />
        <span class="break-words">Free public tracks · Independent of paid plans</span>
      </span>
    </div>

    <div class="flex flex-col gap-4 p-4 sm:p-5">
      <div v-if="availableDisciplines.length > 1" role="group" aria-label="Filter tracks by discipline" class="flex flex-wrap gap-1.5">
        <button type="button" data-testid="creator-track-filter-all" :aria-pressed="disciplineFilter === 'all'" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border px-3.5 py-1.5 font-inter text-xs font-medium transition-colors ${disciplineFilter === 'all' ? 'border-primary bg-source-highlight text-foreground' : 'border-border bg-background text-muted-foreground hover:border-input hover:text-foreground'} ${ring}`" @click="emit('filter-discipline', 'all')">All</button>
        <button v-for="disc in availableDisciplines" :key="disc" type="button" :data-testid="`creator-track-filter-${disc}`" :aria-pressed="disciplineFilter === disc" :class="`inline-flex min-h-11 items-center rounded-lg border px-3 py-1.5 font-inter text-xs font-medium transition-colors ${disciplineFilter === disc ? 'border-primary bg-source-highlight text-foreground' : 'border-border bg-background text-muted-foreground hover:border-input hover:text-foreground'} ${ring}`" @click="emit('filter-discipline', disc)">
          {{ CREATOR_TRACK_DISCIPLINE_LABELS[disc] }}
        </button>
      </div>

      <div role="region" aria-label="Published verified tracks" class="overflow-hidden rounded-xl border border-border bg-background">
        <button v-for="item in tracks" :key="item.trackId" type="button" :data-testid="`creator-track-row-${item.trackId}`" :aria-pressed="item.trackId === activeTrack.trackId" :class="`flex min-h-14 w-full flex-col gap-1 border-b border-border border-l-[3px] px-3.5 py-3 text-left transition-colors last:border-b-0 ${item.trackId === activeTrack.trackId ? 'border-l-primary bg-source-highlight' : 'border-l-transparent hover:bg-secondary/50'} ${ring}`" @click="emit('select-track', item.trackId)">
          <span class="flex w-full flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span class="min-w-0 font-dm-sans text-sm font-semibold leading-snug text-foreground break-words [overflow-wrap:anywhere]">{{ item.title }}</span>
            <span class="shrink-0 font-inter text-xs font-medium tabular-nums text-muted-foreground">v{{ item.revisionNumber }} · {{ plural(item.cadence.estimatedWeeks, 'week') }}</span>
          </span>
          <span class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">
            {{ item.creatorDisplayName }} · {{ item.forkSummary?.isFork ? `Forked from ${item.forkSummary.parentTrackId} · v${item.forkSummary.parentRevisionNumber}` : 'Original OER track' }}
          </span>
          <span class="flex flex-wrap items-center gap-2 pt-0.5">
            <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-0.5 font-inter text-xs font-medium text-foreground">
              <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>{{ licenseSummary(item) }}</span>
            </span>
            <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ plural(item.milestones.length, 'milestone') }} · {{ plural(item.objectives.length, 'objective') }} · {{ plural(item.sources.length, 'verified T0 source') }}</span>
          </span>
        </button>
      </div>

      <article aria-labelledby="creator-track-dossier-title" class="flex flex-col gap-4 border-t border-border pt-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground">
            <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>T0 · Verified OER ({{ activeTrack.sources.length }}/{{ activeTrack.sources.length }})</span>
          </span>
          <span class="inline-flex items-center rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground">{{ licenseSummary(activeTrack) }}</span>
          <span class="inline-flex items-center rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium tabular-nums text-muted-foreground">v{{ activeTrack.revisionNumber }} · {{ activeTrack.cadence.estimatedWeeks }} wks · {{ activeTrack.cadence.weeklyMinutes }}m/wk · ≥{{ activeTrack.cadence.minimumDayMinutes }}m/day</span>
        </div>

        <div>
          <h2 id="creator-track-dossier-title" data-testid="creator-track-dossier-title" class="font-dm-sans text-lg font-semibold leading-snug text-foreground break-words [overflow-wrap:anywhere]">{{ activeTrack.title }}</h2>
          <p class="mt-1.5 text-sm leading-relaxed text-muted-foreground break-words [overflow-wrap:anywhere]">{{ activeTrack.summary }}</p>
        </div>

        <div v-if="activeTrack.forkSummary?.isFork" data-testid="creator-track-lineage-box" class="flex items-start gap-2.5 rounded-lg border border-border bg-background p-3">
          <GitFork class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="font-inter text-xs font-medium text-foreground">Fork lineage &amp; inherited upstream attribution</p>
            <p class="mt-0.5 font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">Parent: {{ activeTrack.forkSummary.parentTrackId }} · v{{ activeTrack.forkSummary.parentRevisionNumber }} · Root: {{ activeTrack.forkSummary.rootTrackId }} · Depth {{ activeTrack.forkSummary.depth }} ({{ activeTrack.forkSummary.licenseId }})</p>
          </div>
        </div>

        <div class="flex flex-col gap-2.5">
          <h3 class="font-dm-sans text-sm font-semibold text-foreground">Syllabus &amp; capability outline ({{ plural(activeTrack.milestones.length, 'milestone') }} · {{ plural(activeTrack.objectives.length, 'objective') }})</h3>
          <div v-for="(ms, idx) in activeTrack.milestones" :key="ms.key" class="flex flex-col gap-2 rounded-lg border border-border bg-background p-3.5">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="font-dm-sans text-sm font-semibold text-foreground break-words [overflow-wrap:anywhere]">{{ idx + 1 }}. {{ ms.title }}</span>
              <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ plural(activeTrack.objectives.filter(o => o.milestoneKey === ms.key).length, 'objective') }}</span>
            </div>
            <div class="flex flex-col gap-2 border-t border-border pt-2">
              <div v-for="obj in activeTrack.objectives.filter(o => o.milestoneKey === ms.key)" :key="obj.key" class="flex flex-col gap-0.5 text-[13.5px] text-foreground sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                <span class="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{{ obj.title }}</span>
                <span class="shrink-0 font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ obj.estimatedMinutes }} min · {{ obj.depth }}</span>
              </div>
            </div>
          </div>
        </div>

        <div class="flex flex-col gap-2.5">
          <h3 class="font-dm-sans text-sm font-semibold text-foreground">Verified T0 OER sources &amp; attribution</h3>
          <div v-for="(src, idx) in activeTrack.sources" :key="src.sourceAlias" class="flex flex-col gap-1.5 rounded-lg border border-border bg-background p-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="inline-flex min-w-0 items-center gap-2 font-dm-sans text-sm font-semibold text-foreground break-words [overflow-wrap:anywhere]">
                <span class="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-primary font-inter text-xs font-semibold text-primary-foreground" aria-hidden="true">{{ idx + 1 }}</span>
                <span class="min-w-0 break-words [overflow-wrap:anywhere]">{{ src.title }}</span>
              </span>
              <span class="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-0.5 font-inter text-xs font-medium text-foreground">
                <span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>T0 verified · {{ src.licenseId }}</span>
              </span>
            </div>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]">{{ src.attribution }}</p>
            <div v-if="src.canonicalUrl" class="flex flex-col gap-0.5 rounded-lg border border-border border-l-[3px] border-l-primary bg-source-highlight px-3 py-2 font-mono text-xs leading-relaxed text-foreground break-words [overflow-wrap:anywhere]">
              <span>{{ src.canonicalUrl }}</span>
              <span class="text-muted-foreground">{{ src.origin === 'oer_t0' ? digestShort(src.snapshotContentDigest) : 'Expressly authorized creator original' }}</span>
            </div>
          </div>
        </div>
      </article>
    </div>

    <div data-testid="creator-track-directory-dock" class="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-background px-4 py-4 sm:px-5">
      <div class="min-w-0 flex-1">
        <p class="font-inter text-xs font-medium text-foreground">{{ isEnrolled ? 'Enrolled in your Today desk' : activeTrack.pricing.model === 'paid' ? (enrollment?.reason === 'eligible_paid_entitlement_confirmed' ? 'Paid track · Server-confirmed entitlement' : 'Paid creator track · Separate from free public tracks') : enrollment?.reason === 'eligible_free_public_track' ? 'Free public track · Zero paywall lock-in' : 'Public track enrollment' }}</p>
        <p class="font-inter text-xs font-medium text-muted-foreground break-words">Enrolling attaches verified T0 syllabus objectives without altering your private folders.</p>
      </div>
      <div class="flex flex-wrap items-center gap-2.5">
        <button type="button" data-testid="creator-track-fork-cta" :disabled="forkDisabled" :aria-disabled="forkDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-input bg-background px-4 py-2 text-[13.5px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('fork')">
          <GitFork class="size-4 shrink-0" aria-hidden="true" /><span>Fork to Draft</span>
        </button>
        <button type="button" data-testid="creator-track-enroll-cta" :disabled="enrollDisabled" :aria-disabled="enrollDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('enroll')">
          <Check v-if="isEnrolled" class="size-4 shrink-0" aria-hidden="true" /><BookOpen v-else class="size-4 shrink-0" aria-hidden="true" />
          <span>{{ activeTrack.pricing.model === 'paid' ? (isEnrolled ? 'Enrolled (Paid)' : 'Enroll (Paid)') : (isEnrolled ? 'Enrolled (Free)' : 'Enroll (Free)') }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
