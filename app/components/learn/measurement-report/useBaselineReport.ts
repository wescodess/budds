import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  formatDateTime, placeholderOf, reasonText,
  type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportTransport, type RunSummary, type SealedManifest, type UnavailableManifest,
} from './model'

export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[] }
  | { kind: 'placeholder', placeholder: PlaceholderKind, manifest: UnavailableManifest | null, run: RunSummary | null }

export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string }
type BuildingRun = { reportRunId: string, cutoff: number }

const POLL_MS = 15_000
const MAX_RANGE_MS = 90 * 86_400_000
const MAX_TIMER = 2_147_483_647
const isDenied = (error: unknown) => error instanceof Error && /access denied/i.test(error.message)

export function useBaselineReport(discovery: Ref<ReportDiscovery | null | undefined>, transport: ReportTransport,
  options: { now?: () => number, reloadDiscovery?: () => Promise<void> } = {}) {
  const now = options.now ?? (() => Date.now())
  const grant = computed(() => discovery.value?.status === 'available' ? discovery.value.grants[0] ?? null : null)
  const latestRun = computed(() => grant.value?.latestRun ?? null)
  const listComplete = computed(() => discovery.value?.isComplete !== false)
  const clock = ref(now())
  const view = shallowRef<ReportView>({ kind: 'loading' })
  const notice = ref<RefreshNotice | null>(null)
  const announcement = ref('')
  const pending = ref<BuildingRun | null>(null)
  const buildingRun = ref<BuildingRun | null>(null)
  const requesting = ref(false)
  const exporting = ref(false)
  const denied = ref(false)
  let load = 0
  let poll: ReturnType<typeof setTimeout> | undefined
  let boundary: ReturnType<typeof setTimeout> | undefined

  const building = computed(() => pending.value ?? buildingRun.value)

  async function readCells(manifest: SealedManifest) {
    const cells: ReportCell[] = []
    let cursor: string | null = null
    for (let page = 0; page < 200; page++) {
      const result = await transport.readCells(manifest.reportRunId, cursor)
      if ('status' in result) return result
      cells.push(...result.cells)
      if (result.isDone) return cells
      cursor = result.cursor
    }
    throw new Error('Report pages did not finish')
  }

  async function sealedView(manifest: SealedManifest, run: RunSummary): Promise<ReportView> {
    const cells = await readCells(manifest)
    return Array.isArray(cells) ? { kind: 'sealed', manifest, cells } : { kind: 'placeholder', placeholder: placeholderOf(cells), manifest: cells, run }
  }
  async function resolve(): Promise<{ view: ReportView, building: BuildingRun | null }> {
    const latest = latestRun.value
    if (!latest) {
      const placeholder = pending.value ? 'building' : listComplete.value ? 'no_report' : 'list_incomplete'
      return { view: { kind: 'placeholder', placeholder, manifest: null, run: null }, building: null }
    }
    const manifest = await transport.readManifest(latest.reportRunId)
    const current = { reportRunId: latest.reportRunId, cutoff: latest.cutoff }
    if (manifest.status === 'sealed' && manifest.reportRunId !== latest.reportRunId) {
      const exact = await transport.readManifest(latest.reportRunId, true)
      if (exact.status === 'building') return { view: await sealedView(manifest, latest), building: current }
      if (exact.status !== 'sealed') return { view: { kind: 'placeholder', placeholder: placeholderOf(exact), manifest: exact, run: latest }, building: null }
      if (exact.reportRunId === latest.reportRunId) return { view: await sealedView(exact, latest), building: null }
      return { view: { kind: 'placeholder', placeholder: 'failed', manifest: null, run: latest }, building: null }
    }
    if (manifest.status === 'sealed') return { view: await sealedView(manifest, latest), building: null }
    return { view: { kind: 'placeholder', placeholder: placeholderOf(manifest), manifest, run: latest }, building: manifest.status === 'building' ? current : null }
  }

  async function reload() {
    if (!grant.value || denied.value) return
    const token = ++load
    const wasBuilding = building.value !== null
    try {
      const next = await resolve()
      if (token !== load) return
      clock.value = now()
      view.value = next.view
      buildingRun.value = next.building
      if (pending.value && latestRun.value?.reportRunId === pending.value.reportRunId && !next.building) pending.value = null
      if (wasBuilding && !building.value) {
        announcement.value = next.view.kind === 'sealed' && next.view.manifest.reportRunId === latestRun.value?.reportRunId
          ? 'The new report sealed and is now shown.' : 'The refresh didn’t finish.'
      }
    } catch (error) {
      if (token !== load) return
      if (isDenied(error)) { denied.value = true; view.value = { kind: 'denied' } }
      else view.value = { kind: 'error' }
    }
  }

  function clear() {
    load++
    view.value = { kind: 'loading' }
    notice.value = null
    pending.value = null
    buildingRun.value = null
    denied.value = false
  }

  const target = computed(() => grant.value ? JSON.stringify([grant.value.viewerGrantId, latestRun.value?.reportRunId ?? null, listComplete.value]) : null)
  watch(() => grant.value?.viewerGrantId ?? null, clear)
  watch(target, value => { if (value) void reload() }, { immediate: true })

  watch(building, value => {
    clearTimeout(poll)
    if (!value || denied.value) return
    const tick = async () => {
      await options.reloadDiscovery?.()
      await reload()
      if (building.value && !denied.value) poll = setTimeout(tick, POLL_MS)
    }
    poll = setTimeout(tick, POLL_MS)
  })
  onScopeDispose(() => { clearTimeout(poll); clearTimeout(boundary) })

  const displayedRange = computed(() => {
    const current = view.value
    if (current.kind === 'sealed') return { start: current.manifest.query.enrollmentStartAt, end: current.manifest.query.enrollmentEndAt }
    const run = (current.kind === 'placeholder' ? current.run : null) ?? latestRun.value
    return run ? { start: run.enrollmentStartAt, end: run.enrollmentEndAt } : null
  })

  function refreshRange(): { start: number, end: number } | null {
    if (!grant.value) return null
    const from = grant.value.enrollableFrom
    const shown = displayedRange.value
    if (shown) return { start: Math.max(shown.start, from), end: shown.end }
    return { start: from, end: Math.min(from + MAX_RANGE_MS, clock.value) }
  }

  const refreshBlock = computed<string | null>(() => {
    if (denied.value || !grant.value) return 'Refresh needs a viewer grant.'
    if (view.value.kind === 'placeholder' && view.value.placeholder === 'protocol_not_frozen') return 'Nothing to refresh until the protocol is frozen.'
    if (view.value.kind === 'placeholder' && view.value.placeholder === 'list_incomplete') return 'Refresh waits until the report list is read in full.'
    if (building.value || requesting.value) return null
    const range = refreshRange()!
    if (!displayedRange.value && range.end <= range.start) return `Refresh opens after ${formatDateTime(range.start)}.`
    if (range.end > clock.value) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
    if (range.end <= range.start) return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
    return null
  })
  const canRefresh = computed(() => !refreshBlock.value && !building.value && !requesting.value && view.value.kind !== 'loading')
  const canExport = computed(() => view.value.kind === 'sealed' && !exporting.value)

  const opensAt = computed(() => {
    if (!grant.value) return null
    const shown = displayedRange.value
    const next = shown ? shown.end : grant.value.enrollableFrom + 1
    return next > clock.value ? next : null
  })
  function scheduleOpening(value: number | null) {
    clearTimeout(boundary)
    if (value === null) return
    boundary = setTimeout(() => {
      clock.value = now()
      if (opensAt.value === value) scheduleOpening(value)
    }, Math.min(Math.max(value - now(), 0), MAX_TIMER))
  }
  watch(opensAt, scheduleOpening, { immediate: true })

  async function refresh() {
    const cutoff = now()
    clock.value = cutoff
    const range = refreshRange()
    if (!canRefresh.value || !grant.value || !range) return
    requesting.value = true
    notice.value = null
    try {
      const result = await transport.request({ viewerGrantId: grant.value.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff })
      if (result.status === 'requested') {
        pending.value = { reportRunId: result.reportRunId, cutoff }
        announcement.value = 'Building a new report. The sealed report stays visible until it finishes.'
        await options.reloadDiscovery?.()
      } else {
        const reason = result.reasonCodes[0] ?? result.status
        notice.value = reason === 'protocol_not_frozen'
          ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
          : { tone: 'warning', title: 'Refresh didn’t start', body: `${reasonText(reason)}.` }
        announcement.value = notice.value.title
      }
    } catch (error) {
      if (isDenied(error)) { denied.value = true; view.value = { kind: 'denied' }; pending.value = null; announcement.value = 'You don’t have access to this report.' }
      else {
        notice.value = { tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed. Try again in a moment.' }
        announcement.value = notice.value.title
      }
    } finally {
      requesting.value = false
    }
  }

  async function collectExport() {
    const current = view.value
    if (current.kind !== 'sealed' || !canExport.value) return null
    exporting.value = true
    try {
      const pages = []
      let manifest = null
      let cursor: string | null = null
      for (let index = 0; index < 200; index++) {
        const page = await transport.download(current.manifest.reportRunId, cursor)
        if (page.status !== 'aggregate_page') {
          notice.value = { tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}. Refresh this report before exporting.` }
          announcement.value = notice.value.title
          return null
        }
        manifest = page.manifest
        pages.push(page.page)
        if (page.page.isDone) break
        cursor = page.page.cursor
      }
      announcement.value = 'Aggregate report downloaded.'
      return { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages }
    } catch (error) {
      if (isDenied(error)) { denied.value = true; view.value = { kind: 'denied' } }
      notice.value = { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' }
      announcement.value = notice.value.title
      return null
    } finally {
      exporting.value = false
    }
  }

  return { grant, view, notice, announcement, building, requesting, exporting, canRefresh, canExport, refreshBlock, refreshRange, refresh, collectExport, reload }
}
export type BaselineReportState = ReturnType<typeof useBaselineReport>
