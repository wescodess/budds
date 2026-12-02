import { computed, effectScope, shallowReactive, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  formatDateTime, placeholderOf, reasonText,
  type DiscoveredGrant, type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportManifest, type ReportTransport, type RunSummary,
  type SealedManifest, type UnavailableManifest,
} from './model'
import {
  resolveReportView, type Decision, type DecisionDiscovery, type DecisionInput, type DecisionManifest, type DecisionRequested,
} from './reportDecision'
import type { ReportAuthority } from './useReportViewer'

export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[], latestUnavailable: boolean }
  | { kind: 'placeholder', placeholder: PlaceholderKind, manifest: UnavailableManifest | null, run: RunSummary | null }

export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string }
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type SessionEnd = 'authority' | 'unauthorized' | 'expired' | 'clock' | 'suspended' | 'grant_changed' | 'denied' | 'invalidated' | 'closed'
export type ReportRequest = { id: string, cutoff: number, exact: DecisionRequested, discovered: boolean, replacedBy: string | null }
type BuildingRun = { reportRunId: string, cutoff: number }
type RunId = RunSummary['reportRunId']
type Exact = { status: DecisionRequested, seal: SealedManifest | null }
export type TargetRead = {
  target: string | null
  state: DecisionManifest
  seal: SealedManifest | null
  receipt: UnavailableManifest | null
  cells: ReportCell[] | null
}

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
const NO_READ: TargetRead = { target: null, state: 'none', seal: null, receipt: null, cells: null }
export function refusalOf(error: unknown): 'denied' | 'unauthorized' | null {
  if (!(error instanceof Error)) return null
  if (/access denied/i.test(error.message)) return 'denied'
  return /unauthenticated|account deletion is in progress/i.test(error.message) ? 'unauthorized' : null
}
const delay = (at: number, now: number) => Math.min(Math.max(at - now, 0), MAX_TIMER)
const inFlight = (status: DecisionRequested) => status === 'building' || status === 'unknown'
const BUILD_STATES: readonly DecisionManifest[] = ['building', 'fallback_building', 'fallback_unknown']

class Stopped extends Error {}

export function currentDiscovery(value: ReportDiscovery, at: number): ReportDiscovery {
  if (value.status !== 'available') return value
  const grants = value.grants.filter(grant => grant.expiresAt > at)
  return grants.length === value.grants.length ? value : { ...value, grants }
}
const firstGrant = (value: ReportDiscovery | null): DiscoveredGrant | null => value?.status === 'available' ? value.grants[0] ?? null : null

function exactStatus(manifest: ReportManifest, reportRunId: string): DecisionRequested {
  if (manifest.status === 'sealed') return manifest.reportRunId === reportRunId ? 'sealed' : 'unknown'
  if (manifest.status === 'building') return 'building'
  return manifest.status === 'disabled' ? 'unknown' : 'unavailable'
}
function fallbackOf(status: DecisionRequested): DecisionManifest {
  if (status === 'building') return 'fallback_building'
  return status === 'unknown' ? 'fallback_unknown' : 'fallback_ended'
}

let sequence = 0

export function createReportSession(deps: ReportSessionDeps) {
  const now = deps.now ?? (() => Date.now())
  const principal = deps.authority.principal
  const scope = effectScope(true)
  const state = shallowReactive({
    phase: 'discovering' as SessionPhase,
    discovery: null as ReportDiscovery | null,
    discoveryErrored: false,
    request: null as ReportRequest | null,
    read: NO_READ,
    readFailed: false,
    watched: null as string | null,
    requesting: false,
    exporting: false,
    notice: null as RefreshNotice | null,
    event: null as { text: string, after: string | null } | null,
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
  let discoverySequence = 0
  let refreshToken = 0
  let running: Promise<void> | null = null
  let again = false

  function invalidate() {
    generation++
    if (running) again = true
  }

  const derived = scope.run(() => {
    const grant = computed(() => firstGrant(state.discovery))
    const latestRun = computed(() => grant.value?.latestRun ?? null)
    const discoveryState = computed<DecisionDiscovery>(() => {
      const request = state.request
      if (request?.replacedBy) return 'run_other'
      if (state.discoveryErrored || (request && !request.discovered)) return 'errored'
      if (latestRun.value) return 'run'
      return state.discovery?.isComplete === false ? 'incomplete' : 'empty'
    })
    const target = computed<string | null>(() => {
      const request = state.request
      if (request) return request.replacedBy ?? request.id
      const latest = latestRun.value?.reportRunId ?? null
      if (discoveryState.value === 'errored' || !latest) return state.read.target ?? latest
      return latest
    })
    const manifestInput = computed<DecisionManifest>(() => {
      const read = state.read
      if (read.target === target.value) return read.state
      if (!target.value) return 'none'
      if (BUILD_STATES.includes(read.state)) return read.state
      const request = state.request
      if (request && inFlight(request.exact) && !request.replacedBy && read.seal) return 'fallback_building'
      return state.readFailed && read.seal ? 'fallback_unknown' : 'reading'
    })
    const inputs = computed<DecisionInput>(() => ({
      authority: 'live',
      gate: state.requesting ? 'refresh' : 'none',
      discovery: discoveryState.value,
      requested: state.request?.exact ?? 'none',
      manifest: manifestInput.value,
      readFailed: state.readFailed,
      watching: !state.request && state.watched !== null && state.watched === target.value,
    }))
    const decision = computed<Decision>(() => resolveReportView(inputs.value))
    const announcement = computed(() => {
      const derived = decision.value.announcement
      const event = state.event
      return event && event.after === derived ? event.text : derived ?? ''
    })
    const view = computed<ReportView>(() => {
      const read = state.read
      const receipt = read.target === target.value ? read.receipt : null
      const run = latestRun.value
      switch (decision.value.view) {
        case 'report':
        case 'building_over_seal':
          return read.seal && read.cells
            ? { kind: 'sealed', manifest: read.seal, cells: read.cells, latestUnavailable: decision.value.latestUnavailable }
            : { kind: 'loading' }
        case 'building_placeholder': return { kind: 'placeholder', placeholder: 'building', manifest: receipt, run }
        case 'incomplete_list': return { kind: 'placeholder', placeholder: 'list_incomplete', manifest: null, run: null }
        case 'unavailable': return { kind: 'placeholder', placeholder: 'failed', manifest: receipt, run }
        case 'protocol': return { kind: 'placeholder', placeholder: 'protocol_not_frozen', manifest: receipt, run }
        case 'no_report': return { kind: 'placeholder', placeholder: 'no_report', manifest: null, run: null }
        case 'error': return { kind: 'error' }
        default: return { kind: 'loading' }
      }
    })
    const building = computed<BuildingRun | null>(() => {
      if (!decision.value.poll || !target.value) return null
      const request = state.request
      if (request && inFlight(request.exact) && !request.replacedBy) return { reportRunId: request.id, cutoff: request.cutoff }
      const latest = latestRun.value
      if (latest?.reportRunId === target.value) return { reportRunId: latest.reportRunId, cutoff: latest.cutoff }
      return { reportRunId: target.value, cutoff: state.read.seal?.query.cutoff ?? state.clock }
    })
    const gated = computed(() => building.value !== null || state.requesting)
    const displayedRange = computed(() => {
      const current = view.value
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
      const current = view.value
      if (current.kind === 'placeholder' && current.placeholder === 'protocol_not_frozen') return 'Nothing to refresh until the protocol is frozen.'
      if (current.kind === 'placeholder' && current.placeholder === 'list_incomplete') return 'Refresh waits until the report list is read in full.'
      if (gated.value) return null
      const range = refreshRange.value!
      if (!displayedRange.value && range.end <= range.start) return `Refresh opens after ${formatDateTime(range.start)}.`
      if (range.end > state.clock) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
      if (range.end <= range.start) return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
      return null
    })
    const canRefresh = computed(() => !refreshBlock.value && !gated.value && view.value.kind !== 'loading')
    const settledSeal = computed(() => decision.value.exportable && view.value.kind === 'sealed')
    const canExport = computed(() => settledSeal.value && !state.exporting)
    const opensAt = computed(() => {
      if (!grant.value) return null
      const next = displayedRange.value ? displayedRange.value.end : grant.value.enrollableFrom + 1
      return next > state.clock ? next : null
    })
    watch(opensAt, scheduleOpening)
    watch(() => decision.value.poll, (poll) => { if (poll) schedulePoll(); else stopPoll() })
    watch(target, (next, previous) => {
      if (next === previous) return
      invalidate()
      state.readFailed = false
    }, { flush: 'sync' })
    return {
      grant, latestRun, target, inputs, decision, announcement, view, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport,
    }
  })!
  const {
    grant, latestRun, target, inputs, decision, announcement, view, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport,
  } = derived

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
  function refuse(error: unknown) {
    const reason = refusalOf(error)
    if (reason && commit(() => {})) destroy(reason)
    return reason !== null
  }
  function event(text: string) {
    state.event = { text, after: decision.value.announcement }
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
  function stopPoll() {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
  function schedulePoll() {
    stopPoll()
    if (!alive || !decision.value.poll || running) return
    pollTimer = setTimeout(async () => {
      pollTimer = undefined
      if (await rediscover()) await load()
    }, POLL_MS)
  }

  function destroy(reason: SessionEnd) {
    if (!alive) return
    alive = false
    generation++
    discoverySequence++
    clearTimeout(expiryTimer)
    clearTimeout(pollTimer)
    clearTimeout(openingTimer)
    expiryTimer = pollTimer = openingTimer = undefined
    scope.stop()
    Object.assign(state, {
      discovery: null, request: null, read: NO_READ, readFailed: false, watched: null, notice: null, event: null,
      requesting: false, exporting: false, selected: null,
    })
    deps.onEnd(session, reason)
  }

  async function start() {
    if (!commit(() => {})) return
    let found: ReportDiscovery
    try {
      found = await deps.discover()
    } catch (error) {
      if (!refuse(error)) commit(() => { state.phase = 'failed' })
      return
    }
    const next = currentDiscovery(found, now())
    const received = firstGrant(next)
    if (!commit(() => {
      grantDeadline = received ? deadlineAt(received.expiresAt) : null
      state.discovery = next
      state.clock = now()
      state.phase = received ? 'ready' : 'no_grant'
    })) return
    if (!received) return
    armExpiry()
    await load()
  }

  async function rediscover() {
    if (!commit(() => {})) return false
    const ordinal = ++discoverySequence
    const requestId = state.request?.id ?? null
    const before = grant.value?.viewerGrantId
    let found: ReportDiscovery
    try {
      found = await deps.discover()
    } catch (error) {
      if (!alive || ordinal !== discoverySequence) return alive
      if (!refuse(error)) commit(() => { state.discoveryErrored = true })
      return alive
    }
    if (!alive) return false
    if (ordinal !== discoverySequence) return true
    const next = currentDiscovery(found, now())
    if (firstGrant(next)?.viewerGrantId !== before) {
      if (commit(() => {})) destroy('grant_changed')
      return false
    }
    const expiresAt = firstGrant(next)!.expiresAt
    if (!commit(() => {
      if (expiresAt !== grant.value?.expiresAt || !grantDeadline) grantDeadline = deadlineAt(expiresAt)
      state.discovery = next
      state.discoveryErrored = false
      const request = state.request
      if (request && request.id === requestId) {
        const latest = firstGrant(next)?.latestRun?.reportRunId ?? null
        const replacedBy = latest && latest !== request.id ? latest : request.replacedBy
        state.request = { ...request, discovered: true, replacedBy }
      }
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
      guard(at)
      if ('status' in result) return result
      cells.push(...result.cells)
      if (result.isDone) return cells
      cursor = result.cursor
    }
    throw new Error('Report pages did not finish')
  }
  async function readManifest(reportRunId: RunId, at: number, exactRun = false) {
    guard(at)
    const result = await (exactRun ? deps.transport!.readManifest(reportRunId, true) : deps.transport!.readManifest(reportRunId))
    guard(at)
    return result
  }
  async function readExact(reportRunId: string, at: number): Promise<Exact> {
    try {
      const manifest = await readManifest(reportRunId as RunId, at, true)
      const status = exactStatus(manifest, reportRunId)
      return { status, seal: status === 'sealed' && manifest.status === 'sealed' ? manifest : null }
    } catch (error) {
      if (error instanceof Stopped || refusalOf(error)) throw error
      return { status: 'unknown', seal: null }
    }
  }
  async function readTarget(reportRunId: string, at: number, exact: Exact | null): Promise<{ read: TargetRead, terminal: boolean }> {
    const manifest = exact?.seal ?? await readManifest(reportRunId as RunId, at)
    if (manifest.status !== 'sealed') {
      const placeholder = placeholderOf(manifest)
      const kind = placeholder === 'building' ? 'building' : placeholder === 'protocol_not_frozen' ? 'protocol' : 'unavailable'
      return { read: { target: reportRunId, state: kind, seal: null, receipt: manifest, cells: null }, terminal: kind === 'unavailable' }
    }
    let kind: DecisionManifest = 'seal'
    let seal: SealedManifest = manifest
    if (manifest.reportRunId !== reportRunId) {
      const own = exact ?? await readExact(reportRunId, at)
      if (!exact && own.seal) seal = own.seal
      else kind = fallbackOf(own.status)
    }
    const cells = await readCells(seal, at)
    if (!Array.isArray(cells)) return { read: { target: reportRunId, state: 'unavailable', seal: null, receipt: cells, cells: null }, terminal: false }
    return { read: { target: reportRunId, state: kind, seal, receipt: null, cells }, terminal: false }
  }

  async function loadOnce() {
    const at = generation
    const request = state.request
    const reportRunId = target.value
    try {
      const exact = request && inFlight(request.exact) ? await readExact(request.id, at) : null
      let read = NO_READ
      let terminal = false
      let failed = false
      if (reportRunId) {
        const known = request && reportRunId === request.id ? exact ?? { status: request.exact, seal: null } : null
        try {
          ({ read, terminal } = await readTarget(reportRunId, at, known))
        } catch (error) {
          if (error instanceof Stopped || refusalOf(error)) throw error
          failed = true
        }
      }
      guard(at)
      commit(() => {
        state.clock = now()
        const current = state.request
        const settledByReceipt = exact?.status === 'unknown' && terminal && reportRunId === request?.id
        const status = settledByReceipt ? 'unavailable' : exact?.status
        if (status && current && current.id === request!.id && (!failed || inFlight(status))) state.request = { ...current, exact: status }
        state.readFailed = failed
        if (failed) return
        state.read = read
        const buildingTarget = read.state === 'building' || read.state === 'fallback_building' || read.state === 'fallback_unknown'
        if (reportRunId && reportRunId !== request?.id && buildingTarget) state.watched = reportRunId
        else if (state.watched !== reportRunId) state.watched = null
      })
    } catch (error) {
      if (error instanceof Stopped || !alive || at !== generation) return
      if (!refuse(error)) commit(() => { state.readFailed = true })
    }
  }

  function load(): Promise<void> {
    if (!deps.transport || !alive || !grant.value) return Promise.resolve()
    if (running) {
      again = true
      return running
    }
    stopPoll()
    running = (async () => {
      try {
        do {
          again = false
          await loadOnce()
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
    const current = grant.value
    if (!canRefresh.value || !current || !range || !deps.transport) return
    const token = ++refreshToken
    const owned = () => alive && token === refreshToken
    invalidate()
    state.requesting = true
    state.notice = null
    try {
      guard()
      const result = await deps.transport.request({ viewerGrantId: current.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff })
      guard()
      if (!owned()) return
      if (result.status === 'requested') {
        commit(() => {
          invalidate()
          discoverySequence++
          state.request = { id: result.reportRunId, cutoff, exact: 'unknown', discovered: false, replacedBy: null }
          state.requesting = false
          state.event = null
        })
        await rediscover()
        await load()
      } else {
        const reason = result.reasonCodes[0] ?? result.status
        commit(() => {
          state.notice = reason === 'protocol_not_frozen'
            ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
            : { tone: 'warning', title: 'Refresh didn’t start', body: `${reasonText(reason)}.` }
          event(state.notice.title)
        })
      }
    } catch (error) {
      if (error instanceof Stopped || !owned()) return
      if (refuse(error)) return
      commit(() => {
        state.notice = { tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed. Try again in a moment.' }
        event(state.notice.title)
      })
    } finally {
      if (owned()) state.requesting = false
    }
  }

  async function collectExport() {
    const current = view.value
    if (current.kind !== 'sealed' || !canExport.value || !deps.transport) return null
    const seal = current.manifest
    const at = generation
    state.exporting = true
    const live = () => at === generation && owns() && settledSeal.value && view.value.kind === 'sealed' && view.value.manifest.reportRunId === seal.reportRunId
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
            invalidate()
            state.read = { ...state.read, state: 'reading', seal: null, receipt: null, cells: null }
            state.readFailed = false
            state.notice = { tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}. Refresh this report before exporting.` }
            event(state.notice.title)
          })) void load()
          return null
        }
        manifest = page.manifest
        pages.push(page.page)
        if (page.page.isDone) break
        cursor = page.page.cursor
      }
      return {
        filename: `baseline-report-${seal.reportRunId}.json`,
        payload: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages },
        deliverable: live,
        delivered: () => commit(() => event('Aggregate report downloaded.')),
      }
    } catch (error) {
      if (!alive || at !== generation || refuse(error)) return null
      commit(() => {
        state.notice = { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' }
        event(state.notice.title)
      })
      return null
    } finally {
      if (alive) state.exporting = false
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const current = view.value
    if (current.kind !== 'sealed' || !settledSeal.value || !owns()) return false
    const { reportRunId, query, provenance } = current.manifest
    await write(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    return alive && view.value.kind === 'sealed' && view.value.manifest.reportRunId === reportRunId
  }

  function verify() {
    if (commit(() => { state.clock = now() })) armExpiry()
  }
  function select(id: string | null) {
    if (alive) state.selected = id
  }
  function announce(message: string) {
    commit(() => event(message))
  }
  function renew(authority: ReportAuthority) {
    if (!alive || authority.principal !== principal || !commit(() => {})) return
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
    latestRun,
    target,
    inputs,
    decision,
    announcement,
    view,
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
