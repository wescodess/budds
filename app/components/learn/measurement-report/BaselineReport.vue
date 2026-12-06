<script setup lang="ts">
import { ChevronRight, Clock, Download, FlaskConical, Info, Lock, RefreshCw, TriangleAlert } from '@lucide/vue'
import type { Component } from 'vue'
import {
  BANNER_TITLES, formatDate, formatDateTime, groupMeasures, legacyAudit, populationColumns, populationLabel, populationOf, recoveryFor,
  type PopulationKey, type Tone,
} from './model'
import type { ReportSession, ReportView } from './reportSession'

const { session } = defineProps<{ session: ReportSession | null }>()
const DENIED: ReportView = { kind: 'denied' }
const view = computed(() => session?.view.value ?? DENIED)
const notice = computed(() => session?.notice.value ?? null)
const announcement = computed(() => session?.announcement.value ?? '')
const announcing = computed(() => !!session?.visibleEvent.value)
const building = computed(() => session?.building.value ?? null)
const requesting = computed(() => session?.state.requesting ?? false)
const exporting = computed(() => session?.state.exporting ?? false)
const rechecking = computed(() => session?.state.loading ?? false)
const canRefresh = computed(() => session?.canRefresh.value ?? false)
const canExport = computed(() => session?.canExport.value ?? false)
const refreshBlock = computed(() => session ? session.refreshBlock.value : 'Refresh needs a viewer grant.')
const grant = computed(() => session?.grant.value ?? null)

const opener = shallowRef<HTMLElement | null>(null)
const heading = useTemplateRef<HTMLElement>('heading')
const tab = ref<PopulationKey>('today')
const selected = computed(() => session?.state.selected ?? null)
const drawerOpen = computed({ get: () => selected.value !== null, set: (value) => { if (!value) session?.select(null) } })
const sealed = computed(() => view.value.kind === 'sealed' ? view.value : null)
const synthetic = computed(() => sealed.value?.manifest.syntheticEvidence === true)
const provenanceUnknown = computed(() => !!sealed.value && sealed.value.manifest.syntheticEvidence === undefined)
const placeholderView = computed(() => view.value.kind === 'placeholder' ? view.value : null)
const cells = computed(() => sealed.value?.cells ?? [])
const grouped = computed(() => groupMeasures(cells.value))
const admission = computed(() => sealed.value?.manifest.populationAdmission)
const columns = computed(() => populationColumns(cells.value, admission.value))
const audit = computed(() => legacyAudit(cells.value))
const selectedMeasure = computed(() => selected.value ? grouped.value.measures.get(selected.value) ?? null : null)
watch(selectedMeasure, (measure) => { if (selected.value && !measure) session?.select(null) })
const visible = (element: HTMLElement | null | undefined): element is HTMLElement => !!element?.isConnected
  && (element.checkVisibility ? element.checkVisibility() : element.getClientRects().length > 0)
const returnFocus = () => visible(opener.value) ? opener.value : heading.value
const exportTrigger = useTemplateRef<{ $el: HTMLButtonElement }>('exportTrigger')
const refreshButton = useTemplateRef<{ $el: HTMLButtonElement }>('refreshButton')
const root = useTemplateRef<HTMLElement>('root')
const RETRY_BUTTONS = ['baseline-error-retry', 'baseline-list-retry', 'baseline-unconfirmed-retry', 'baseline-recover-retry']
const ACTION_BUTTONS = ['baseline-refresh', 'baseline-export', ...RETRY_BUTTONS]
const copying = ref(false)
const refreshOpen = computed(() => !!session?.state.refresh)
const settled = computed(() => !rechecking.value && !requesting.value && !exporting.value && !copying.value)
const usableButton = (id: string) => {
  const button = root.value?.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
  return button && !button.disabled ? button : null
}
let stranded: string | null = null
let lent: string | null = null
function recoverFocus() {
  if (!stranded) return
  const now = document.activeElement as HTMLButtonElement | null
  const onLent = !!lent && now?.dataset.testid === lent
  const lost = !now || now === document.body || ((now.dataset.testid === stranded || onLent) && now.disabled)
  const working = view.value.kind === 'loading' || (stranded === 'baseline-refresh' && (!!building.value || refreshOpen.value || !!session?.outcomeOpen))
  const waiting = !settled.value || (!usableButton(stranded) && working)
  const recovery = RETRY_BUTTONS.map(usableButton).find(Boolean)
  const holdTarget = stranded === 'baseline-refresh' && !!session?.outcomeOpen && view.value.kind !== 'error' && !!session?.polling
  if (settled.value && waiting && recovery && !usableButton(stranded) && !holdTarget) {
    if (lost || now === heading.value) {
      recovery.focus()
      lent = recovery.dataset.testid ?? null
    }
    return
  }
  if (waiting) {
    if (lost && !usableButton(stranded)) heading.value?.focus()
    return
  }
  const id = stranded
  stranded = null
  lent = null
  if (onLent && !lost) return
  if (!lost && now !== heading.value) return
  ;(usableButton(id) ?? usableButton('baseline-refresh') ?? usableButton('baseline-export') ?? RETRY_BUTTONS.map(usableButton).find(Boolean) ?? heading.value)?.focus()
}
watch([canRefresh, canExport, rechecking, requesting, exporting, copying, () => !!building.value, refreshOpen, () => view.value.kind, () => session?.outcomeOpen], async () => {
  const active = document.activeElement as HTMLElement | null
  if (active?.dataset.testid && ACTION_BUTTONS.includes(active.dataset.testid) && root.value?.contains(active) && active.dataset.testid !== lent) {
    stranded = active.dataset.testid
    lent = null
  }
  await nextTick()
  recoverFocus()
}, { flush: 'pre' })
const exportMenuOpen = ref(false)
watch(canExport, (now) => { if (!now) exportMenuOpen.value = false }, { flush: 'pre' })
let menuSelection = false
async function exportMenuClosed(event: Event) {
  if (!menuSelection && !exportTrigger.value?.$el.disabled) return
  menuSelection = false
  event.preventDefault()
  stranded = 'baseline-export'
  heading.value?.focus()
  await nextTick()
  if (settled.value) recoverFocus()
}
const fallbackShown = computed(() => !!sealed.value?.fallback)
const retryHint = computed(() => rechecking.value ? '' : ' Try again in a moment.')
const offersRetry = computed(() => view.value.kind === 'error' || listIncomplete.value || !!sealed.value?.latestUnconfirmed || recovery.value === 'retry')
const noticeBody = computed(() => {
  const current = notice.value
  if (!current?.recovery) return current?.body ?? ''
  if (current.recovery === 'repeat') return canRefresh.value ? `${current.body} Try again in a moment.` : current.body
  if (canRefresh.value) return `${current.body} Refresh this report before exporting.`
  return offersRetry.value && !rechecking.value ? `${current.body} Try again in a moment.` : current.body
})
const openableIn = (population: PopulationKey) => !!sealed.value
  && columns.value.find(column => column.population === population)?.kind === 'published'
  && [...grouped.value.measures.values()].some(measure => measure.population === population)
const openableDesktop = computed(() => columns.value.some(column => openableIn(column.population)))
const openableMobile = computed(() => openableIn(tab.value))
const showsGrid = computed(() => view.value.kind === 'sealed' || view.value.kind === 'placeholder')
const recovery = computed(() => recoveryFor({
  kind: view.value.kind,
  placeholder: placeholderView.value?.placeholder,
  latestUnavailable: sealed.value?.latestUnavailable,
  latestUnconfirmed: sealed.value?.latestUnconfirmed,
  building: !!building.value,
  canRefresh: canRefresh.value,
}))
const showsRefreshNote = computed(() => !!sealed.value || ['failed', 'no_report', 'list_incomplete'].includes(placeholderView.value?.placeholder ?? ''))
const listIncomplete = computed(() => placeholderView.value?.placeholder === 'list_incomplete')

type Banner = { tone: Tone, icon: Component, title: string, body: string, testid: string }
const banners = computed<Banner[]>(() => {
  const list: Banner[] = []
  const current = view.value
  const build: Banner | null = building.value
    ? { tone: 'warning', icon: RefreshCw, testid: 'baseline-banner-building', title: BANNER_TITLES.building,
        body: `Started with cutoff ${formatDateTime(building.value.cutoff)}. ${sealed.value ? 'The sealed report below stays unchanged until the new one seals.' : 'Results appear here when it seals.'}` }
    : null
  const secondary = current.kind === 'error' || (current.kind === 'sealed' && current.latestUnconfirmed) || (current.kind === 'placeholder' && current.placeholder === 'list_incomplete')
  if (build && !secondary) list.push(build)
  if (current.kind === 'sealed' && current.latestUnconfirmed) {
    list.push({ tone: 'muted', icon: Info, testid: 'baseline-banner-latest-unconfirmed', title: BANNER_TITLES.latestUnconfirmed,
      body: `${fallbackShown.value ? 'An earlier sealed report for this range is shown instead.' : ''}${retryHint.value}`.trim() })
  }
  if (current.kind === 'sealed' && current.latestUnavailable) {
    list.push({ tone: 'muted', icon: Info, testid: 'baseline-banner-latest-unavailable', title: BANNER_TITLES.latestUnavailable,
      body: `${fallbackShown.value ? 'An earlier sealed report for this range is shown instead.' : ''}${canRefresh.value ? ' Refresh to build a new one.' : ''}`.trim() })
  }
  if (current.kind === 'sealed' && current.manifest.syntheticEvidence === true) {
    list.push({ tone: 'warning', icon: FlaskConical, testid: 'baseline-banner-synthetic', title: BANNER_TITLES.synthetic,
      body: 'This cohort includes fixture-only or offline_contract_only evidence. These numbers prove the report works end to end. They are not learning results and cannot pass the Phase C exit.' })
  }
  if (current.kind === 'denied') {
    list.push({ tone: 'destructive', icon: Lock, testid: 'baseline-banner-denied', title: BANNER_TITLES.denied,
      body: 'Reading baseline reports needs a viewer grant for this cohort. Ask the project owner to add one for your account; grants are set on the server, not on this page.' })
  }
  if (current.kind === 'error') {
    list.push({ tone: 'destructive', icon: TriangleAlert, testid: 'baseline-banner-error', title: BANNER_TITLES.error, body: `Nothing is shown in its place.${retryHint.value}` })
  }
  if (current.kind === 'placeholder') {
    if (current.placeholder === 'protocol_not_frozen') list.push({ tone: 'muted', icon: Lock, testid: 'baseline-banner-protocol', title: BANNER_TITLES.protocol,
      body: 'Reports stay off until the owner freezes the baseline protocol in #362. No learner has been measured, so there are no results to show.' })
    if (current.placeholder === 'failed') list.push({ tone: 'destructive', icon: TriangleAlert, testid: 'baseline-banner-failed', title: BANNER_TITLES.failed,
      body: `Nothing from this run can be shown, and the server doesn’t give a reason.${canRefresh.value ? ' Refresh to build a new report.' : ''}` })
    if (current.placeholder === 'no_report' && !building.value) {
      const range = session?.refreshRange.value ?? null
      list.push({ tone: 'muted', icon: Clock, testid: 'baseline-banner-no-report', title: BANNER_TITLES.noReport,
        body: `Nothing has sealed for this cohort.${range && canRefresh.value ? ` Refresh builds the first report for enrollment from ${formatDateTime(range.start)} to ${formatDateTime(range.end)}.` : ''}` })
    }
    if (listIncomplete.value) list.push({ tone: 'muted', icon: Info, testid: 'baseline-banner-list-incomplete', title: BANNER_TITLES.listIncomplete,
      body: `A report may exist that isn’t listed here.${retryHint.value}` })
  }
  if (build && secondary) list.push(build)
  return list
})

const metaLine = computed(() => {
  if (!sealed.value) return null
  const { query, provenance } = sealed.value.manifest
  return `Enrollment ${formatDate(query.enrollmentStartAt)} to ${formatDate(query.enrollmentEndAt)} · Cutoff ${formatDateTime(query.cutoff)} · Extracted ${formatDateTime(provenance.extractionEndedAt)}`
})
const exportNote = computed(() => {
  const current = view.value
  if (current.kind === 'sealed') return null
  if (current.kind === 'denied') return 'Export needs a viewer grant.'
  if (current.kind !== 'placeholder') return null
  return {
    protocol_not_frozen: 'Nothing to export until the protocol is frozen.', failed: 'Nothing to export: no sealed report.',
    building: 'Export opens when the report seals.', no_report: 'Nothing to export yet.', list_incomplete: 'Nothing to export yet.',
  }[current.placeholder]
})

function openMeasure(id: string, element: HTMLElement) {
  opener.value = element
  session?.select(id)
}
async function downloadJson() {
  menuSelection = true
  const result = await session?.collectExport()
  if (!result) return
  if (!result.deliverable()) {
    await result.abandon()
    return
  }
  const blob = new Blob([JSON.stringify(result.payload, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = result.filename
  link.click()
  URL.revokeObjectURL(url)
  await result.delivered()
}
function retryFrom() {
  void session?.retryList()
}
async function copyReference() {
  menuSelection = true
  copying.value = true
  try {
    await session?.copyReference(text => navigator.clipboard.writeText(text))
  }
  finally {
    copying.value = false
  }
}
</script>

<template>
  <div ref="root" class="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report" :data-view="view.kind" :data-placeholder="placeholderView?.placeholder">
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
        <h1 ref="heading" tabindex="-1" class="mt-1 font-dm-sans text-2xl font-bold leading-tight focus-visible:outline-none" data-testid="baseline-heading">Baseline report</h1>
        <p class="mt-1 max-w-2xl text-sm text-muted-foreground">Aggregate results for the frozen baseline. Owner-only. No individual learner appears here.</p>
        <p v-if="metaLine" class="mt-2 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-meta">{{ metaLine }}</p>
        <p v-if="metaLine && provenanceUnknown" class="mt-1 flex items-start gap-1.5 font-inter text-xs font-medium text-foreground" data-testid="baseline-provenance-note">
          <Info class="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span class="max-w-2xl text-balance">Evidence provenance unknown. This report doesn’t record whether its evidence is synthetic or&nbsp;live.</span>
        </p>
      </div>
      <div>
        <div class="flex shrink-0 items-center gap-2">
          <UiDropdownMenu v-model:open="exportMenuOpen">
            <UiDropdownMenuTrigger as-child :disabled="!canExport">
              <UiButton ref="exportTrigger" variant="outline" class="h-9 gap-2 rounded-xl" :disabled="!canExport" data-testid="baseline-export">
                <Download class="size-4" aria-hidden="true" />
                {{ exporting ? 'Exporting…' : 'Export' }}
              </UiButton>
            </UiDropdownMenuTrigger>
            <UiDropdownMenuContent align="end" class="w-72 rounded-xl p-1" data-report-portal @close-auto-focus="exportMenuClosed">
              <UiDropdownMenuItem class="flex flex-col items-start rounded-lg px-3 py-2" :disabled="!canExport" data-testid="baseline-export-json" @select="downloadJson">
                <span class="text-sm font-medium">Download aggregate JSON</span>
                <span class="font-inter text-xs font-medium text-muted-foreground">Safe manifest and every cell page. No learner rows.</span>
              </UiDropdownMenuItem>
              <UiDropdownMenuItem class="flex flex-col items-start rounded-lg px-3 py-2" :disabled="!canExport" data-testid="baseline-export-reference" @select="copyReference">
                <span class="text-sm font-medium">Copy report reference</span>
                <span class="font-inter text-xs font-medium text-muted-foreground">Run ID, cutoff and input digest.</span>
              </UiDropdownMenuItem>
            </UiDropdownMenuContent>
          </UiDropdownMenu>
          <UiButton ref="refreshButton" class="h-9 gap-2 rounded-xl" :disabled="!canRefresh" :aria-describedby="refreshBlock && showsRefreshNote ? 'baseline-refresh-note' : undefined" data-testid="baseline-refresh" @click="session?.refresh()">
            <RefreshCw :class="['size-4', building || requesting ? 'animate-spin motion-reduce:animate-none' : '']" aria-hidden="true" />
            {{ building || requesting ? 'Building…' : 'Refresh' }}
          </UiButton>
        </div>
        <p v-if="exportNote" class="mt-1 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-export-note">{{ exportNote }}</p>
        <p v-if="refreshBlock && showsRefreshNote" id="baseline-refresh-note" class="mt-1 font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-refresh-note">{{ refreshBlock }}</p>
      </div>
    </header>

    <div v-if="view.kind === 'loading'" class="space-y-3" aria-busy="true" data-testid="baseline-loading">
      <span class="sr-only">Loading the baseline report</span>
      <UiSkeleton class="h-20 w-full rounded-2xl" />
      <div class="grid gap-3 md:grid-cols-3"><UiSkeleton v-for="index in 6" :key="index" class="h-32 rounded-xl" /></div>
    </div>

    <LearnMeasurementReportBanner v-for="(banner, index) in banners" :key="banner.testid" v-bind="banner" :live="index === 0 && !announcement && !announcing" />
    <LearnMeasurementReportBanner v-if="notice" :tone="notice.tone" :icon="TriangleAlert" :title="notice.title" :body="noticeBody" :live="!banners.length && !announcement && !announcing" testid="baseline-banner-notice" />
    <div v-if="view.kind === 'error'">
      <UiButton variant="outline" class="h-9 rounded-xl" :disabled="rechecking" data-testid="baseline-error-retry" @click="retryFrom">Try again</UiButton>
    </div>
    <div v-if="listIncomplete">
      <UiButton variant="outline" class="h-9 rounded-xl" :disabled="rechecking" data-testid="baseline-list-retry" @click="retryFrom">Try again</UiButton>
    </div>
    <div v-if="sealed?.latestUnconfirmed">
      <UiButton variant="outline" class="h-9 rounded-xl" :disabled="rechecking" data-testid="baseline-unconfirmed-retry" @click="retryFrom">Try again</UiButton>
    </div>
    <div v-if="recovery === 'retry' && view.kind !== 'error' && !listIncomplete && !sealed?.latestUnconfirmed">
      <UiButton variant="outline" class="h-9 rounded-xl" :disabled="rechecking" data-testid="baseline-recover-retry" @click="retryFrom">Try again</UiButton>
    </div>

    <section v-if="showsGrid" class="space-y-3" aria-labelledby="baseline-matrix-heading">
      <div class="flex flex-col gap-2 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 id="baseline-matrix-heading" class="font-dm-sans text-lg font-semibold">Populations by horizon</h2>
          <p class="text-sm text-muted-foreground" data-testid="baseline-matrix-intro">Each cell stands alone. Day 7 never stands in for day 30, and populations or scorers are never pooled.<span v-if="openableDesktop" class="hidden md:inline" data-testid="baseline-hint-desktop"> Open a cell for its denominators.</span><span v-if="openableMobile" class="md:hidden" data-testid="baseline-hint-mobile"> Open a cell for its denominators.</span></p>
        </div>
        <LearnMeasurementReportChartLegend v-if="sealed" />
      </div>
      <LearnMeasurementReportPopulationMatrix
        v-model:tab="tab"
        :columns="columns"
        :measures="grouped.measures"
        :placeholder="placeholderView?.placeholder ?? null"
        :selected="selected"
        :synthetic="synthetic"
        @open="openMeasure"
      />
      <p v-if="sealed && audit !== null" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-legacy">
        Legacy Independent history with unverifiable provenance: {{ audit }}. Kept out of every cell.
      </p>
      <p v-for="cell in grouped.unlinked" :key="JSON.stringify(cell.stratum)" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-unlinked">
        False mastery, no linked check slot ({{ populationLabel(populationOf(cell.stratum)) }}): {{ cell.counts ? `${cell.counts.maturedClaims} matured claims, outcome unknown` : 'withheld, under 5 learners' }}.
      </p>
    </section>

    <LearnMeasurementReportVersionsPanel v-if="showsGrid" :manifest="sealed?.manifest ?? null" :grant="placeholderView?.placeholder === 'protocol_not_frozen' ? null : grant" :cells="cells" />

    <LearnMeasurementReportCellDrawer v-model:open="drawerOpen" :measure="selectedMeasure" :return-focus="returnFocus" :synthetic="synthetic" />
  </div>
</template>
