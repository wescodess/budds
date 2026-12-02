import { computed, effectScope, shallowReactive, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  formatDateTime, placeholderOf, reasonText,
  type DiscoveredGrant, type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportManifest, type ReportTransport, type RunSummary,
  type SealedManifest, type UnavailableManifest,
} from './model'
import { resolveReportView, type Decision, type DecisionDiscovery, type DecisionManifest, type DecisionRequested } from './reportDecision'
import type { ReportAuthority } from './useReportViewer'

export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[], latestUnavailable: boolean }
  | { kind: 'placeholder', placeholder: PlaceholderKind, manifest: UnavailableManifest | null, run: RunSummary | null }

export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string }
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type SessionEnd = 'authority' | 'expired' | 'clock' | 'suspended' | 'grant_changed' | 'denied' | 'invalidated' | 'closed'
type BuildingRun = { reportRunId: string, cutoff: number }
type RunId = RunSummary['reportRunId']
type TargetRead = { state: DecisionManifest, seal: SealedManifest | null, receipt: UnavailableManifest | null }

export type ReportSessionDeps = {
  authority: ReportAuthority
  discover: () => Promise<ReportDiscovery>
  transport: ReportTransport | null
  now?: () => number
  owns: (principal: string) => boolean
  onEnd: (session: ReportSession, reason: SessionEnd) => void
}

export const POLL_MS = 15_000
const MAX_RANGE_MS = 90 * 86_400_000
const MAX_TIMER = 2_147_483_647
const MAX_CLOCK_SKEW_MS = 120_000
const isDenied = (error: unknown) => error instanceof Error && /access denied/i.test(error.message)
const delay = (at: number, now: number) => Math.min(Math.max(at - now, 0), MAX_TIMER)

class Stopped extends Error {}

export function currentDiscovery(value: ReportDiscovery, at: number): ReportDiscovery {
  if (value.status !== 'available') return value
  const grants = value.grants.filter(grant => grant.expiresAt > at)
  return grants.length === value.grants.length ? value : { ...value, grants }
}
const firstGrant = (value: ReportDiscovery | null): DiscoveredGrant | null => value?.status === 'available' ? value.grants[0] ?? null : null

let sequence = 0

export function createReportSession(deps: ReportSessionDeps) {
  const now = deps.now ?? (() => Date.now())
  const principal = deps.authority.principal
  const scope = effectScope(true)
  const state = shallowReactive({
    phase: 'discovering' as SessionPhase,
    discovery: null as ReportDiscovery | null,
    view: { kind: 'loading' } as ReportView,
    pending: null as BuildingRun | null,
    buildingRun: null as BuildingRun | null,
    notice: null as RefreshNotice | null,
    announcement: '',
    requesting: false,
    exporting: false,
    exportable: false,
    polling: false,
    clock: now(),
    selected: null as string | null,
  })
  let alive = true
  const monotonic = () => performance.now()
  const anchor = { wall: now(), mono: monotonic() }
  const deadlineAt = (expiresAt: number) => ({ wall: expiresAt, mono: monotonic() + (expiresAt - now()) })
  let tokenDeadline = deadlineAt(deps.authority.expiresAt)
  let grantDeadline: { wall: number, mono: number } | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let openingTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let running: Promise<void> | null = null
  let again = false
  let exportJob: { seal: string, cancelled: boolean } | null = null
  let pendingDiscovered = false
  let discoveryErrored = false

  const computeds = scope.run(() => {
    const grant = computed(() => firstGrant(state.discovery))
    const latestRun = computed(() => grant.value?.latestRun ?? null)
    const listComplete = computed(() => state.discovery?.isComplete !== false)
    const building = computed(() => state.pending ?? state.buildingRun)
    const displayedRange = computed(() => {
      const current = state.view
      if (current.kind === 'sealed') return { start: current.manifest.query.enrollmentStartAt, end: current.manifest.query.enrollmentEndAt }
      const run = (current.kind === 'placeholder' ? current.run : null) ?? latestRun.value
      return run ? { start: run.enrollmentStartAt, end: run.enrollmentEndAt } : null
    })
    const refreshRange = computed(() => {
      if (!grant.value) return null
      const from = grant.value.enrollableFrom
      const shown = displayedRange.value
      if (shown) return { start: Math.max(shown.start, from), end: shown.end }
      return { start: from, end: Math.min(from + MAX_RANGE_MS, state.clock) }
    })
    const refreshBlock = computed<string | null>(() => {
      if (!grant.value) return 'Refresh needs a viewer grant.'
      const view = state.view
      if (view.kind === 'placeholder' && view.placeholder === 'protocol_not_frozen') return 'Nothing to refresh until the protocol is frozen.'
      if (view.kind === 'placeholder' && view.placeholder === 'list_incomplete') return 'Refresh waits until the report list is read in full.'
      if (building.value || state.requesting) return null
      const range = refreshRange.value!
      if (!displayedRange.value && range.end <= range.start) return `Refresh opens after ${formatDateTime(range.start)}.`
      if (range.end > state.clock) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
      if (range.end <= range.start) return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
      return null
    })
    const canRefresh = computed(() => !refreshBlock.value && !building.value && !state.requesting && state.view.kind !== 'loading')
    const settledSeal = computed(() => state.view.kind === 'sealed' && state.exportable && !building.value && !state.requesting)
    const canExport = computed(() => settledSeal.value && !state.exporting)
    const opensAt = computed(() => {
      if (!grant.value) return null
      const next = displayedRange.value ? displayedRange.value.end : grant.value.enrollableFrom + 1
      return next > state.clock ? next : null
    })
    watch(opensAt, scheduleOpening)
    return { grant, latestRun, listComplete, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport }
  })!
  const { grant, latestRun, listComplete, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport } = computeds

  const skewed = () => Math.abs((now() - anchor.wall) - (monotonic() - anchor.mono)) > MAX_CLOCK_SKEW_MS
  function remaining() {
    const wall = now()
    const mono = monotonic()
    return Math.min(...[tokenDeadline, grantDeadline].filter(value => value !== null).map(value => Math.min(value.wall - wall, value.mono - mono)))
  }
  function owns() {
    return alive && deps.owns(principal) && !skewed() && remaining() > 0
  }
  function commit(apply: () => void) {
    if (!alive) return false
    if (!deps.owns(principal)) { destroy('authority'); return false }
    if (skewed()) { destroy('clock'); return false }
    if (remaining() <= 0) { destroy('expired'); return false }
    apply()
    return true
  }
  function guard(at?: number) {
    if (!owns() || (at !== undefined && at !== generation)) throw new Stopped()
  }

  function armExpiry() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
    if (!alive || !grant.value) return
    expiryTimer = setTimeout(() => {
      if (skewed()) destroy('clock')
      else if (remaining() <= 0) destroy('expired')
      else armExpiry()
    }, delay(remaining(), 0))
  }
  function scheduleOpening(at: number | null) {
    clearTimeout(openingTimer)
    openingTimer = undefined
    if (!alive || at === null) return
    openingTimer = setTimeout(() => {
      openingTimer = undefined
      commit(() => { state.clock = now() })
    }, delay(at, now()))
  }
  function schedulePoll() {
    clearTimeout(pollTimer)
    pollTimer = undefined
    if (!alive || !state.polling) return
    pollTimer = setTimeout(async () => {
      pollTimer = undefined
      if (await rediscover()) await load()
    }, POLL_MS)
  }

  function setView(view: ReportView) {
    state.view = view
    const seal = view.kind === 'sealed' ? view.manifest.reportRunId : null
    if (exportJob && exportJob.seal !== seal) exportJob.cancelled = true
  }

  function destroy(reason: SessionEnd) {
    if (!alive) return
    alive = false
    generation++
    clearTimeout(expiryTimer)
    clearTimeout(pollTimer)
    clearTimeout(openingTimer)
    expiryTimer = pollTimer = openingTimer = undefined
    if (exportJob) exportJob.cancelled = true
    scope.stop()
    Object.assign(state, {
      discovery: null, view: { kind: 'loading' }, pending: null, buildingRun: null, notice: null, announcement: '',
      requesting: false, exporting: false, exportable: false, polling: false, selected: null,
    })
    deps.onEnd(session, reason)
  }

  async function start() {
    if (!commit(() => {})) return
    let found: ReportDiscovery
    try {
      found = await deps.discover()
    } catch {
      commit(() => { state.phase = 'failed' })
      return
    }
    const next = currentDiscovery(found, now())
    const received = firstGrant(next)
    const hasGrant = !!received
    if (!commit(() => {
      grantDeadline = received ? deadlineAt(received.expiresAt) : null
      state.discovery = next
      state.clock = now()
      state.phase = hasGrant ? 'ready' : 'no_grant'
    })) return
    if (!hasGrant) return
    armExpiry()
    await load()
  }

  async function rediscover() {
    if (!commit(() => {})) return false
    const before = grant.value?.viewerGrantId
    let found: ReportDiscovery
    try {
      found = await deps.discover()
    } catch {
      if (alive) discoveryErrored = true
      return alive
    }
    if (!alive) return false
    const next = currentDiscovery(found, now())
    if (firstGrant(next)?.viewerGrantId !== before) {
      if (commit(() => {})) destroy('grant_changed')
      return false
    }
    const expiresAt = firstGrant(next)!.expiresAt
    if (!commit(() => {
      if (expiresAt !== grant.value?.expiresAt || !grantDeadline) grantDeadline = deadlineAt(expiresAt)
      state.discovery = next
      discoveryErrored = false
      if (state.pending) pendingDiscovered = true
    })) return false
    armExpiry()
    return true
  }

  async function readCells(manifest: SealedManifest, at: number) {
    const cells: ReportCell[] = []
    let cursor: string | null = null
    for (let page = 0; page < 200; page++) {
      guard(at)
      const result = await deps.transport!.readCells(manifest.reportRunId, cursor)
      if ('status' in result) return result
      cells.push(...result.cells)
      if (result.isDone) return cells
      cursor = result.cursor
    }
    throw new Error('Report pages did not finish')
  }

  async function readManifest(reportRunId: RunId, at: number, exactRun = false) {
    guard(at)
    return exactRun ? deps.transport!.readManifest(reportRunId, true) : deps.transport!.readManifest(reportRunId)
  }

  function discoveryState(requested: BuildingRun | null): DecisionDiscovery {
    if (discoveryErrored || (requested && !pendingDiscovered)) return 'errored'
    const latest = latestRun.value
    if (latest) return requested && latest.reportRunId !== requested.reportRunId ? 'run_other' : 'run'
    return listComplete.value ? 'empty' : 'incomplete'
  }

  function exactStatus(manifest: ReportManifest, reportRunId: string): DecisionRequested {
    if (manifest.status === 'sealed') return manifest.reportRunId === reportRunId ? 'sealed' : 'unknown'
    if (manifest.status === 'building') return 'building'
    return manifest.status === 'disabled' ? 'unknown' : 'unavailable'
  }

  async function readTarget(target: RunId, at: number, exact: { status: DecisionRequested, manifest: ReportManifest } | null): Promise<TargetRead> {
    const manifest = await readManifest(target, at)
    if (manifest.status === 'sealed') {
      if (manifest.reportRunId === target) return { state: 'seal', seal: manifest, receipt: null }
      if (exact) return { state: exact.status === 'building' ? 'fallback_building' : 'fallback_ended', seal: manifest, receipt: null }
      const own = await readManifest(target, at, true)
      if (own.status === 'sealed' && own.reportRunId === target) return { state: 'seal', seal: own, receipt: null }
      return { state: own.status === 'building' ? 'fallback_building' : 'fallback_ended', seal: manifest, receipt: null }
    }
    const placeholder = placeholderOf(manifest)
    const state = placeholder === 'building' ? 'building' : placeholder === 'protocol_not_frozen' ? 'protocol' : 'unavailable'
    return { state, seal: null, receipt: manifest }
  }

  function viewOf(decision: Decision, read: TargetRead, cells: ReportCell[] | null): ReportView {
    const run = latestRun.value
    switch (decision.view) {
      case 'report':
      case 'building_over_seal':
        return { kind: 'sealed', manifest: read.seal!, cells: cells ?? [], latestUnavailable: decision.latestUnavailable }
      case 'building_placeholder': return { kind: 'placeholder', placeholder: 'building', manifest: read.receipt, run }
      case 'incomplete_list': return { kind: 'placeholder', placeholder: 'list_incomplete', manifest: null, run: null }
      case 'unavailable': return { kind: 'placeholder', placeholder: 'failed', manifest: read.receipt, run }
      case 'protocol': return { kind: 'placeholder', placeholder: 'protocol_not_frozen', manifest: read.receipt, run }
      case 'no_report': return { kind: 'placeholder', placeholder: 'no_report', manifest: null, run: null }
      default: return { kind: 'loading' }
    }
  }

  async function loadOnce(at: number) {
    const requested = state.pending
    const watching = !requested && state.buildingRun !== null
    const discovery = discoveryState(requested)
    try {
      const exact = requested
        ? await readManifest(requested.reportRunId as RunId, at, true).then(value => ({ status: exactStatus(value, requested.reportRunId), manifest: value }))
        : null
      const target = requested && discovery !== 'run_other' ? requested.reportRunId as RunId : latestRun.value?.reportRunId ?? null
      let read: TargetRead = target
        ? await readTarget(target, at, requested && target === requested.reportRunId ? exact : null)
        : { state: 'none', seal: null, receipt: null }
      const decide = () => resolveReportView({
        authority: 'live', gate: state.requesting ? 'refresh' : 'none', discovery, requested: exact?.status ?? 'none', manifest: read.state, watching,
      })
      let decision = decide()
      let cells: ReportCell[] | null = null
      if (read.seal && (decision.view === 'report' || decision.view === 'building_over_seal')) {
        const result = await readCells(read.seal, at)
        if (Array.isArray(result)) cells = result
        else {
          read = { state: 'unavailable', seal: null, receipt: result }
          decision = decide()
        }
      }
      guard(at)
      commit(() => {
        state.clock = now()
        setView(viewOf(decision, read, cells))
        state.exportable = decision.exportable
        state.polling = decision.poll
        const latest = latestRun.value
        state.buildingRun = decision.poll && !requested && latest ? { reportRunId: latest.reportRunId, cutoff: latest.cutoff } : null
        if (requested && decision.settle && state.pending === requested) state.pending = null
        if (decision.announcement) state.announcement = decision.announcement
      })
    } catch (error) {
      if (error instanceof Stopped || !alive) return
      if (isDenied(error)) return destroy('denied')
      commit(() => {
        setView({ kind: 'error' })
        state.exportable = false
        state.polling = false
      })
    }
  }

  function load(): Promise<void> {
    if (!deps.transport || !alive || !grant.value) return Promise.resolve()
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      try {
        do {
          again = false
          await loadOnce(++generation)
        } while (again && alive)
      } finally {
        running = null
        schedulePoll()
      }
    })()
    return running
  }

  async function retryList() {
    if (await rediscover()) await load()
  }

  async function refresh() {
    const cutoff = now()
    if (!commit(() => { state.clock = cutoff })) return
    const range = refreshRange.value
    const target = grant.value
    if (!canRefresh.value || !target || !range || !deps.transport) return
    if (exportJob) exportJob.cancelled = true
    state.requesting = true
    state.notice = null
    try {
      guard()
      const result = await deps.transport.request({ viewerGrantId: target.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff })
      guard()
      if (result.status === 'requested') {
        commit(() => {
          state.pending = { reportRunId: result.reportRunId, cutoff }
          pendingDiscovered = false
          state.announcement = 'Building a new report. The sealed report stays visible until it finishes.'
        })
        if (await rediscover()) await load()
      } else {
        const reason = result.reasonCodes[0] ?? result.status
        commit(() => {
          state.notice = reason === 'protocol_not_frozen'
            ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
            : { tone: 'warning', title: 'Refresh didn’t start', body: `${reasonText(reason)}.` }
          state.announcement = state.notice.title
        })
      }
    } catch (error) {
      if (error instanceof Stopped || !alive) return
      if (isDenied(error)) return destroy('denied')
      commit(() => {
        state.notice = { tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed. Try again in a moment.' }
        state.announcement = state.notice.title
      })
    } finally {
      if (alive) state.requesting = false
    }
  }

  async function collectExport() {
    const view = state.view
    if (view.kind !== 'sealed' || !canExport.value || !deps.transport) return null
    const seal = view.manifest
    const job = { seal: seal.reportRunId as string, cancelled: false }
    exportJob = job
    state.exporting = true
    const live = () => !job.cancelled && owns() && settledSeal.value && state.view.kind === 'sealed' && state.view.manifest.reportRunId === job.seal
    try {
      const pages = []
      let manifest = null
      let cursor: string | null = null
      for (let index = 0; index < 200; index++) {
        if (!live()) return null
        const page = await deps.transport.download(seal.reportRunId, cursor)
        if (!live()) return null
        if (page.status !== 'aggregate_page') {
          if (commit(() => {
            setView({ kind: 'loading' })
            state.notice = { tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}. Refresh this report before exporting.` }
            state.announcement = state.notice.title
          })) void load()
          return null
        }
        manifest = page.manifest
        pages.push(page.page)
        if (page.page.isDone) break
        cursor = page.page.cursor
      }
      return {
        filename: `baseline-report-${job.seal}.json`,
        payload: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages },
        deliverable: live,
        delivered: () => commit(() => { state.announcement = 'Aggregate report downloaded.' }),
      }
    } catch (error) {
      if (!alive || job.cancelled) return null
      if (isDenied(error)) {
        destroy('denied')
        return null
      }
      commit(() => {
        state.notice = { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' }
        state.announcement = state.notice.title
      })
      return null
    } finally {
      if (exportJob === job) exportJob = null
      if (alive) state.exporting = false
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const view = state.view
    if (view.kind !== 'sealed' || !settledSeal.value || !owns()) return false
    const { reportRunId, query, provenance } = view.manifest
    await write(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    return alive && state.view.kind === 'sealed' && state.view.manifest.reportRunId === reportRunId
  }

  function verify() {
    if (commit(() => { state.clock = now() })) armExpiry()
  }

  function select(id: string | null) {
    if (alive) state.selected = id
  }
  function announce(message: string) {
    commit(() => { state.announcement = message })
  }
  function renew(authority: ReportAuthority) {
    if (!alive || authority.principal !== principal) return
    tokenDeadline = deadlineAt(authority.expiresAt)
    armExpiry()
  }

  const session = {
    id: ++sequence,
    principal,
    state,
    get alive() { return alive },
    get activeTimers() { return [expiryTimer, pollTimer, openingTimer].filter(timer => timer !== undefined).length },
    grant: grant as ComputedRef<DiscoveredGrant | null>,
    building,
    canRefresh,
    canExport,
    settledSeal,
    refreshBlock,
    refreshRange,
    start,
    load,
    refresh,
    retryList,
    collectExport,
    copyReference,
    verify,
    select,
    announce,
    renew,
    destroy,
  }
  return session
}
export type ReportSession = ReturnType<typeof createReportSession>
