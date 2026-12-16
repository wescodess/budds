<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { Download, Shield, ShieldAlert } from '@lucide/vue'
import type { OrgCohortDashboardOutput, OrgCohortFilterSliceOutput } from '#shared/learn-m5-teams-academies'
import type { TeamsCohortViewState } from '~/composables/useLearnM5TeamsAcademies'

// All boolean props are strictly required (G-08).
const props = defineProps<{
  checkingAccess: boolean; exportDisabled: boolean; capabilityEnabled: boolean
  dashboard: OrgCohortDashboardOutput | null; effectiveStatus: TeamsCohortViewState
  selectedSliceId: string; selectedSlice: OrgCohortFilterSliceOutput | null; minDistinctLearners: number
}>()
const emit = defineEmits<{ 'select-slice': [sliceId: string]; 'reset-filter': []; 'export-summary': [] }>()
const baseId = useId(); const filterSelectRef = ref<HTMLSelectElement | null>(null)
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const activeMetrics = computed(() => (props.dashboard?.status !== 'published' ? null : props.selectedSlice?.status === 'published' ? props.selectedSlice : props.dashboard.publishedPopulation))
const pillLabel = computed(() => (props.effectiveStatus === 'published' ? `#564 verified (k >= ${props.minDistinctLearners})` : props.effectiveStatus === 'insufficient_data_suppressed' ? 'insufficient_data_suppressed' : props.effectiveStatus === 'disclosure_hold' ? '#564 disclosure hold' : props.effectiveStatus === 'capability_off' ? 'Telemetry disabled' : 'Awaiting cohort data'))
const pillDotClass = computed(() => (props.effectiveStatus === 'published' ? 'bg-green-700 dark:bg-green-400' : props.effectiveStatus === 'disclosure_hold' ? 'bg-[var(--learn-focus-ring)] dark:bg-[var(--learn-attention)]' : 'bg-muted-foreground'))
const clampPct = (v: number | null): string => `${v === null ? 0 : Math.min(100, Math.max(0, v))}%`
async function handleClearSuppression(): Promise<void> { emit('reset-filter'); await nextTick(); filterSelectRef.value?.focus() }
</script>

<template>
  <div data-testid="teams-pane-mastery" class="flex min-w-0 flex-col gap-5">
    <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-[1_1_260px] flex-col gap-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">Anonymized cohort telemetry · Zero individual learner rows</span>
        <h2 class="font-dm-sans text-[22px] font-bold leading-snug tracking-tight text-foreground break-words [overflow-wrap:anywhere]">Cohort mastery &amp; 30-day retention</h2>
      </div>
      <span data-testid="teams-mastery-pill" class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 font-inter text-xs font-medium text-foreground">
        <span :class="`size-[7px] shrink-0 rounded-full ${pillDotClass}`" aria-hidden="true" /><span class="break-words">{{ pillLabel }}</span>
      </span>
    </header>

    <div v-if="dashboard?.status === 'published'" class="flex flex-wrap items-end justify-between gap-3">
      <div class="flex min-w-0 flex-[1_1_240px] flex-col gap-1.5">
        <label :for="`${baseId}-cohort-filter`" class="font-inter text-xs font-medium text-muted-foreground">Cohort scope (anonymized aggregate only)</label>
        <select :id="`${baseId}-cohort-filter`" ref="filterSelectRef" data-testid="teams-cohort-filter" :value="selectedSliceId" :class="`min-h-11 w-full rounded-xl border border-input bg-card py-2 pl-3 pr-9 text-sm text-foreground ${ring}`" @change="emit('select-slice', ($event.target as HTMLSelectElement).value)">
          <option value="all">All org cohorts (k &gt;= {{ minDistinctLearners }} verified)</option>
          <option v-for="(slice, idx) in dashboard.filterSlices" :key="slice.sliceId" :value="slice.sliceId">{{ slice.status === 'published' ? `${slice.label} (k >= ${minDistinctLearners} verified)` : `Suppressed slice ${idx + 1} (#564 k < ${minDistinctLearners})` }}</option>
        </select>
      </div>
      <div v-if="effectiveStatus === 'published'" class="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="teams-export-cohort-cta" :disabled="exportDisabled" :aria-disabled="exportDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('export-summary')">
          <Download class="size-4 shrink-0" aria-hidden="true" /><span>Export anonymized summary</span>
        </button>
      </div>
    </div>

    <div v-if="effectiveStatus === 'published' && dashboard?.status === 'published' && activeMetrics" data-testid="teams-mastery-active" class="flex flex-col gap-4">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div class="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-4">
          <span class="font-inter text-xs font-medium text-muted-foreground">Independent mastery rate</span><span data-testid="teams-kpi-independent" class="font-dm-sans text-[32px] font-bold leading-tight tracking-tight tabular-nums text-foreground">{{ Math.round(activeMetrics.masteryRatePercent) }}%</span>
          <div class="h-2 w-full overflow-hidden rounded-full bg-foreground/12" aria-hidden="true"><div class="h-full rounded-full bg-[var(--learn-focus-ring)] dark:bg-primary" :style="{ width: clampPct(activeMetrics.masteryRatePercent) }" /></div>
          <span class="font-inter text-xs font-medium text-muted-foreground">Demonstrated without H1–H4 hints · Convex sealed scoring</span>
        </div>
        <div class="flex min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-4">
          <span class="font-inter text-xs font-medium text-muted-foreground">30-day retained rate</span><span data-testid="teams-kpi-retained" class="font-dm-sans text-[32px] font-bold leading-tight tracking-tight tabular-nums text-foreground">{{ activeMetrics.retention30dRatePercent !== null ? `${Math.round(activeMetrics.retention30dRatePercent)}%` : '—' }}</span>
          <div class="h-2 w-full overflow-hidden rounded-full bg-foreground/12" aria-hidden="true"><div class="h-full rounded-full bg-green-700 dark:bg-green-400" :style="{ width: clampPct(activeMetrics.retention30dRatePercent) }" /></div>
          <span class="font-inter text-xs font-medium text-muted-foreground">Confirmed on delayed checks &gt;= 30 days · Cohort aggregate</span>
        </div>
      </div>

      <div class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4">
        <div>
          <h3 class="font-dm-sans text-[15px] font-semibold text-foreground">Assigned org tracks — cohort rates</h3>
          <p class="font-inter text-xs font-medium text-muted-foreground">Only tracks meeting #564 disclosure control (k &gt;= {{ minDistinctLearners }} distinct contributing learners) publish rates. Answer keys, rubrics, and individual records stay sealed (#20).</p>
        </div>
        <div v-if="dashboard.trackCells.length === 0" class="rounded-lg border border-border bg-background p-3.5 font-inter text-xs font-medium text-muted-foreground">No per-track cohort breakdowns published yet.</div>
        <div v-else class="flex flex-col">
          <div v-for="cell in dashboard.trackCells" :key="cell.trackId" :data-testid="`teams-track-cell-${cell.trackId}`" class="flex min-w-0 flex-col gap-2.5 border-t border-border py-3.5 first:border-t-0 first:pt-0 last:pb-0">
            <template v-if="cell.status === 'published'">
              <div class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2">
                <div class="min-w-0 flex-[1_1_220px]">
                  <p class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ cell.trackTitle }}</p>
                  <p class="font-inter text-xs font-medium tabular-nums text-muted-foreground">Completion {{ Math.round(cell.completionRatePercent) }}% · Anonymized aggregate</p>
                </div>
                <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span class="size-[7px] shrink-0 rounded-full bg-green-700 dark:bg-green-400" aria-hidden="true" /><span>#564 verified (k &gt;= {{ minDistinctLearners }})</span></span>
              </div>
              <div class="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div class="flex min-w-0 flex-col gap-1"><div class="flex items-baseline justify-between gap-2"><span class="font-inter text-xs font-medium text-muted-foreground">Independent</span><span class="text-sm font-medium tabular-nums text-foreground">{{ Math.round(cell.masteryRatePercent) }}%</span></div><div class="h-2 w-full overflow-hidden rounded-full bg-foreground/12" aria-hidden="true"><div class="h-full rounded-full bg-[var(--learn-focus-ring)] dark:bg-primary" :style="{ width: clampPct(cell.masteryRatePercent) }" /></div></div>
                <div class="flex min-w-0 flex-col gap-1"><div class="flex items-baseline justify-between gap-2"><span class="font-inter text-xs font-medium text-muted-foreground">30-day retained</span><span class="text-sm font-medium tabular-nums text-foreground">{{ cell.retention30dRatePercent !== null ? `${Math.round(cell.retention30dRatePercent)}%` : '—' }}</span></div><div class="h-2 w-full overflow-hidden rounded-full bg-foreground/12" aria-hidden="true"><div class="h-full rounded-full bg-green-700 dark:bg-green-400" :style="{ width: clampPct(cell.retention30dRatePercent) }" /></div></div>
              </div>
            </template>
            <template v-else>
              <div class="flex flex-wrap items-start justify-between gap-x-3.5 gap-y-2">
                <div class="min-w-0 flex-[1_1_220px]"><p class="text-sm font-medium text-foreground">Withheld track cohort</p><p class="font-mono text-xs text-muted-foreground">{{ cell.trackId }}</p></div>
                <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-mono text-xs text-foreground"><span class="size-[7px] shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" /><span>insufficient_data_suppressed</span></span>
              </div>
              <div class="rounded-lg border border-border bg-background px-3.5 py-2.5"><p class="font-inter text-xs font-medium text-muted-foreground">Withheld under #564 privacy floor (k &lt; {{ minDistinctLearners }} distinct contributing learners). Zero raw counts, titles, or complementary cell counts published.</p></div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div v-else-if="effectiveStatus === 'insufficient_data_suppressed'" role="status" data-tone="neutral" data-testid="teams-cohort-suppressed-shield" class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-5">
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-2.5">
        <div class="flex max-w-full min-w-0 items-center gap-2"><Shield class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span class="min-w-0 font-mono text-xs font-medium text-foreground break-all">insufficient_data_suppressed</span></div>
        <span class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span class="size-[7px] shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" /><span>#564 privacy floor active</span></span>
      </div>
      <div class="flex flex-col gap-1.5">
        <h3 class="font-dm-sans text-lg font-semibold text-foreground">Cohort metrics withheld under #564 disclosure control</h3>
        <p class="text-sm leading-relaxed text-muted-foreground">Fewer than {{ minDistinctLearners }} distinct contributing learners are present in this cohort or one of its complementary breakdowns. Budds fails closed and withholds all Independent rates, 30-day Retained rates, raw headcounts, and complementary cell counts so no individual learner can be inferred.</p>
      </div>
      <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Privacy threshold</span><span class="text-sm font-medium text-foreground">k &gt;= {{ minDistinctLearners }} distinct contributing learners (#564)</span></div>
        <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Independent &amp; 30-day retained</span><span class="text-sm font-medium text-foreground">Withheld (null · coverage unknown)</span></div>
        <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Complementary cell counts</span><span class="text-sm font-medium text-foreground">Withheld to block differencing</span></div>
        <div class="flex flex-col gap-1 rounded-lg border border-border bg-background px-3.5 py-3"><span class="font-inter text-xs font-medium text-muted-foreground">Individual learner rows</span><span class="text-sm font-medium text-foreground">Never exposed in org workspace</span></div>
      </div>
      <div v-if="selectedSliceId !== 'all'" class="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="teams-clear-suppression-cta" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary ${ring}`" @click="handleClearSuppression">View all eligible org cohorts</button>
      </div>
    </div>

    <div v-else-if="effectiveStatus === 'disclosure_hold'" role="status" data-testid="teams-cohort-disclosure-hold" class="flex min-w-0 flex-col gap-3 rounded-xl border border-border border-l-[3px] border-l-[var(--learn-attention)] bg-card p-5">
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div class="flex max-w-full min-w-0 items-center gap-2"><ShieldAlert class="size-4 shrink-0 text-[var(--learn-focus-ring)] dark:text-[var(--learn-attention)]" aria-hidden="true" /><span class="min-w-0 font-mono text-xs font-medium text-foreground break-all">{{ dashboard?.status === 'disclosure_hold' ? dashboard.reasonCode : 'formal_multi_viewer_disclosure_not_approved' }}</span></div>
        <span class="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span class="size-[7px] shrink-0 rounded-full bg-[var(--learn-focus-ring)] dark:bg-[var(--learn-attention)]" aria-hidden="true" /><span>#564 activation hold</span></span>
      </div>
      <h3 class="font-dm-sans text-lg font-semibold text-foreground">Cohort telemetry withheld pending #564 disclosure verification</h3>
      <p class="text-sm leading-relaxed text-muted-foreground">Organization cohort aggregates remain held fail-closed with zero published rates or counts until formal #564 multi-viewer disclosure approval is verified and payload isolation checks pass with zero individual learner fields or Learn Standard #20 keys.</p>
    </div>

    <div v-else class="flex flex-col gap-2 rounded-xl border border-border bg-card p-5">
      <h3 class="font-dm-sans text-base font-semibold text-foreground">{{ !capabilityEnabled ? 'Anonymized cohort dashboards are disabled' : 'No cohort telemetry available yet' }}</h3>
      <p class="text-sm leading-relaxed text-muted-foreground">{{ !capabilityEnabled ? 'This organization capability remains default-off pending M5 exit verification and #564 multi-viewer sign-off.' : `Anonymized mastery and 30-day retention metrics publish automatically once at least ${minDistinctLearners} distinct learners contribute under #564 disclosure control.` }}</p>
    </div>
  </div>
</template>
