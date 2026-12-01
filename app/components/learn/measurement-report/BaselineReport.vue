<script setup lang="ts">
import { Ban, ChevronRight, Clock, Download, FlaskConical, Info, Lock, RefreshCw, TriangleAlert } from '@lucide/vue'
import type { Component } from 'vue'
import {
  formatDate, formatDateTime, groupMeasures, legacyAudit, populationColumns, reasonText, shortDigest,
  type ReportDiscovery, type ReportTransport, type Tone,
} from './model'
import { useBaselineReport } from './useBaselineReport'

const props = defineProps<{ discovery: ReportDiscovery | null | undefined, transport: ReportTransport, now?: () => number, reloadDiscovery?: () => Promise<void> }>()
const report = useBaselineReport(toRef(props, 'discovery'), props.transport, { now: props.now, reloadDiscovery: props.reloadDiscovery })
const { view, notice, announcement, building, requesting, exporting, canRefresh, canExport, refreshBlock, grant } = report

const selected = ref<string | null>(null)
const drawerOpen = computed({ get: () => selected.value !== null, set: (value) => { if (!value) selected.value = null } })
const sealed = computed(() => view.value.kind === 'sealed' ? view.value : null)
const placeholderView = computed(() => view.value.kind === 'placeholder' ? view.value : null)
const cells = computed(() => sealed.value?.cells ?? [])
const grouped = computed(() => groupMeasures(cells.value))
const admission = computed(() => sealed.value?.manifest.populationAdmission ?? placeholderView.value?.manifest?.populationAdmission)
const columns = computed(() => populationColumns(cells.value, admission.value))
const synthetic = computed(() => sealed.value?.manifest.syntheticEvidence ?? null)
const audit = computed(() => legacyAudit(cells.value))
const selectedMeasure = computed(() => selected.value ? grouped.value.measures.get(selected.value) ?? null : null)
const showsGrid = computed(() => view.value.kind === 'sealed' || view.value.kind === 'placeholder')

type Banner = { tone: Tone, icon: Component, title: string, body: string, testid: string }
const banners = computed<Banner[]>(() => {
  const list: Banner[] = []
  const current = view.value
  if (building.value) {
    list.push({ tone: 'warning', icon: RefreshCw, testid: 'baseline-banner-building', title: 'Building a new report',
      body: `Started with cutoff ${formatDateTime(building.value.cutoff)}. ${sealed.value ? 'The sealed report below stays unchanged until the new one seals.' : 'Results appear here when it seals.'}` })
  }
  if (current.kind === 'denied') {
    list.push({ tone: 'destructive', icon: Lock, testid: 'baseline-banner-denied', title: 'You don’t have access to this report',
      body: 'Reading baseline reports needs a viewer grant for this cohort. Ask the project owner to add one for your account; grants are set on the server, not on this page.' })
  }
  if (current.kind === 'error') {
    list.push({ tone: 'destructive', icon: TriangleAlert, testid: 'baseline-banner-error', title: 'The report didn’t load', body: 'Nothing is shown in its place. Try again in a moment.' })
  }
  if (current.kind === 'placeholder') {
    const reasons = current.manifest?.reasonCodes ?? []
    const range = current.run ? `${formatDate(current.run.enrollmentStartAt)} to ${formatDate(current.run.enrollmentEndAt)}` : null
    if (current.placeholder === 'protocol_not_frozen') list.push({ tone: 'muted', icon: Lock, testid: 'baseline-banner-protocol', title: 'Nothing measured yet: the protocol isn’t frozen',
      body: 'Reports stay off until the owner freezes the baseline protocol in #362. No learner has been measured, so there are no results to show.' })
    if (current.placeholder === 'no_eligible_population') list.push({ tone: 'muted', icon: Ban, testid: 'baseline-banner-no-eligible', title: 'No eligible population',
      body: `No admitted episode has a closed check window${range ? ` for enrollment ${range}` : ''}. There is no denominator, so this is not a zero result.` })
    if (current.placeholder === 'stale') {
      const cause = reasons.includes('report_policy_changed') ? 'The computation changed' : reasons.includes('report_access_revoked') ? 'Access changed' : 'Source records changed'
      list.push({ tone: 'warning', icon: TriangleAlert, testid: 'baseline-banner-stale', title: 'This report is out of date',
        body: `${cause} after it sealed${current.run ? ` for cutoff ${formatDateTime(current.run.cutoff)}` : ''}, so its numbers are withheld. Refresh to rebuild it from current records.` })
    }
    if (current.placeholder === 'failed') list.push({ tone: 'destructive', icon: TriangleAlert, testid: 'baseline-banner-failed', title: 'This report couldn’t be built',
      body: `${reasonText(reasons[0] ?? 'source_incomplete')}. Nothing from it is shown. Refresh to try again.` })
    if (current.placeholder === 'no_report' && !building.value) list.push({ tone: 'muted', icon: Clock, testid: 'baseline-banner-no-report', title: 'No report yet',
      body: 'No report has been built for this cohort. The first one is requested on the server; after that, Refresh reuses its enrollment range.' })
  }
  if (sealed.value) {
    if (synthetic.value === 'synthetic_only') list.push({ tone: 'warning', icon: FlaskConical, testid: 'baseline-banner-synthetic', title: 'Synthetic evidence only',
      body: 'Every admitted assignment in this report used fixture-only or offline-contract items. These numbers prove the report works end to end. They are not learning results and cannot pass the Phase C exit.' })
    else if (synthetic.value === 'contains_synthetic') list.push({ tone: 'warning', icon: FlaskConical, testid: 'baseline-banner-synthetic', title: 'Includes synthetic evidence',
      body: 'Some admitted assignments used fixture-only or offline-contract items. Cells can’t be separated by provenance, so none of these numbers is a learning result.' })
    else list.push({ tone: 'muted', icon: Info, testid: 'baseline-banner-provenance', title: 'Evidence provenance not recorded',
      body: 'This report doesn’t say whether its evidence was synthetic or live, so treat its source as unknown.' })
  }
  return list
})

const metaLine = computed(() => {
  if (!sealed.value) return null
  const { query, provenance } = sealed.value.manifest
  return `Enrollment ${formatDate(query.enrollmentStartAt)} to ${formatDate(query.enrollmentEndAt)} · Cutoff ${formatDateTime(query.cutoff)} · Extracted ${formatDateTime(provenance.extractionEndedAt)}`
})
const exportNote = computed(() => {
  const current = view.value
  if (current.kind === 'sealed') return building.value ? 'Export opens when the new report seals.' : null
  if (current.kind === 'denied') return 'Export needs a viewer grant.'
  if (current.kind !== 'placeholder') return null
  return {
    stale: 'Refresh this report before exporting.', protocol_not_frozen: 'Nothing to export until the protocol is frozen.',
    no_eligible_population: 'Nothing to export: no eligible population.', failed: 'Nothing to export: no sealed report.',
    building: 'Export opens when the report seals.', no_report: 'Nothing to export yet.',
  }[current.placeholder]
})

async function downloadJson() {
  const result = await report.collectExport()
  if (!result || !sealed.value) return
  const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `baseline-report-${sealed.value.manifest.reportRunId}.json`
  link.click()
  URL.revokeObjectURL(url)
}
async function copyReference() {
  if (!sealed.value) return
  const { reportRunId, query, provenance } = sealed.value.manifest
  try {
    await navigator.clipboard.writeText(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    announcement.value = `Copied report reference ${shortDigest(provenance.inputDigest)}.`
  } catch {
    announcement.value = 'Couldn’t copy the report reference.'
  }
}
</script>

<template>
  <div class="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report" :data-view="view.kind" :data-placeholder="placeholderView?.placeholder">
    <p class="sr-only" role="status" aria-live="polite" data-testid="baseline-live">{{ announcement }}</p>
    <header class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0">
        <nav aria-label="Breadcrumb" class="font-inter text-xs font-medium text-muted-foreground">
          <ol class="flex items-center gap-1">
            <li><NuxtLink to="/app/learn" class="inline-flex min-h-6 items-center hover:text-foreground">Learn</NuxtLink></li>
            <li aria-hidden="true"><ChevronRight class="size-3" /></li>
            <li>Internal</li>
            <li aria-hidden="true"><ChevronRight class="size-3" /></li>
            <li aria-current="page" class="text-foreground">Baseline report</li>
          </ol>
        </nav>
        <h1 class="mt-1 font-dm-sans text-2xl font-bold leading-tight">Baseline report</h1>
        <p class="mt-1 max-w-2xl text-sm text-muted-foreground">Aggregate results for the frozen baseline. Owner-only. No individual learner appears here.</p>
        <p v-if="metaLine" class="mt-2 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-meta">{{ metaLine }}</p>
      </div>
      <div>
        <div class="flex shrink-0 items-center gap-2">
          <UiDropdownMenu>
            <UiDropdownMenuTrigger as-child :disabled="!canExport">
              <UiButton variant="outline" class="h-9 gap-2 rounded-xl" :disabled="!canExport" data-testid="baseline-export">
                <Download class="size-4" aria-hidden="true" />
                {{ exporting ? 'Exporting…' : 'Export' }}
              </UiButton>
            </UiDropdownMenuTrigger>
            <UiDropdownMenuContent align="end" class="w-72 rounded-xl p-1">
              <UiDropdownMenuItem class="flex flex-col items-start rounded-lg px-3 py-2" data-testid="baseline-export-json" @select="downloadJson">
                <span class="text-sm font-medium">Download aggregate JSON</span>
                <span class="font-inter text-xs font-medium text-muted-foreground">Safe manifest and every cell page. No learner rows.</span>
              </UiDropdownMenuItem>
              <UiDropdownMenuItem class="flex flex-col items-start rounded-lg px-3 py-2" data-testid="baseline-export-reference" @select="copyReference">
                <span class="text-sm font-medium">Copy report reference</span>
                <span class="font-inter text-xs font-medium text-muted-foreground">Run ID, cutoff and input digest.</span>
              </UiDropdownMenuItem>
            </UiDropdownMenuContent>
          </UiDropdownMenu>
          <UiButton class="h-9 gap-2 rounded-xl" :disabled="!canRefresh" :aria-describedby="refreshBlock && sealed ? 'baseline-refresh-note' : undefined" data-testid="baseline-refresh" @click="report.refresh()">
            <RefreshCw :class="['size-4', building || requesting ? 'animate-spin motion-reduce:animate-none' : '']" aria-hidden="true" />
            {{ building || requesting ? 'Building…' : 'Refresh' }}
          </UiButton>
        </div>
        <p v-if="exportNote" class="mt-1 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-export-note">{{ exportNote }}</p>
        <p v-if="refreshBlock && sealed" id="baseline-refresh-note" class="mt-1 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-refresh-note">{{ refreshBlock }}</p>
      </div>
    </header>

    <div v-if="view.kind === 'loading'" class="space-y-3" aria-busy="true" data-testid="baseline-loading">
      <span class="sr-only">Loading the baseline report</span>
      <UiSkeleton class="h-20 w-full rounded-2xl" />
      <div class="grid gap-3 md:grid-cols-3"><UiSkeleton v-for="index in 6" :key="index" class="h-32 rounded-xl" /></div>
    </div>

    <LearnMeasurementReportBanner v-for="banner in banners" :key="banner.testid" v-bind="banner" />
    <LearnMeasurementReportBanner v-if="notice" :tone="notice.tone" :icon="TriangleAlert" :title="notice.title" :body="notice.body" testid="baseline-banner-notice" />
    <div v-if="view.kind === 'error'">
      <UiButton variant="outline" class="h-9 rounded-xl" @click="report.reload()">Try again</UiButton>
    </div>

    <section v-if="showsGrid" class="space-y-3" aria-labelledby="baseline-matrix-heading">
      <div class="flex flex-col gap-2 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 id="baseline-matrix-heading" class="font-dm-sans text-lg font-semibold">Populations by horizon</h2>
          <p class="text-sm text-muted-foreground">Each cell stands alone. Day 7 never stands in for day 30, and populations or scorers are never pooled. Open a cell for its denominators.</p>
        </div>
        <LearnMeasurementReportChartLegend v-if="sealed" />
      </div>
      <LearnMeasurementReportPopulationMatrix
        :columns="columns"
        :measures="grouped.measures"
        :placeholder="placeholderView?.placeholder ?? null"
        :synthetic="synthetic"
        :selected="selected"
        @open="selected = $event"
      />
      <p v-if="sealed && audit !== null" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-legacy">
        Legacy Independent history with unverifiable provenance: {{ audit }}. Kept out of every cell.
      </p>
      <p v-for="cell in grouped.unlinked" :key="JSON.stringify(cell.stratum)" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-unlinked">
        False mastery, no linked check slot ({{ cell.stratum.flow === 'v2_canvas' ? 'Canvas' : 'Today' }}): {{ cell.counts ? `${cell.counts.maturedClaims} matured claims, outcome unknown` : 'withheld, under 5 learners' }}.
      </p>
    </section>

    <LearnMeasurementReportVersionsPanel v-if="showsGrid" :manifest="sealed?.manifest ?? null" :grant="grant" :cells="cells" />

    <LearnMeasurementReportCellDrawer v-model:open="drawerOpen" :measure="selectedMeasure" :synthetic="synthetic" />
  </div>
</template>
