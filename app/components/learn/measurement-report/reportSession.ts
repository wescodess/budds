import { computed, effectScope, shallowReactive, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  formatDateTime, placeholderOf, reasonText, shortDigest,
  type DiscoveredGrant, type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportManifest, type ReportTransport, type RunSummary,
  type SealedManifest, type UnavailableManifest,
} from './model'
import {
  resolveReportView, type Decision, type DecisionDiscovery, type DecisionInput, type DecisionManifest, type DecisionRequested,
} from './reportDecision'
import { REPORT_PAGE_LIMIT } from './reportPages'
import type { ReportAuthority } from './useReportViewer'
import type { ReportErrorCode } from '~~/convex/lib/learnV2MeasurementReportAudit'

export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[], latestUnavailable: boolean, latestUnconfirmed: boolean }
  | { kind: 'placeholder', placeholder: PlaceholderKind, manifest: UnavailableManifest | null, run: RunSummary | null }

export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string }
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type SessionEnd = 'authority' | 'unauthorized' | 'expired' | 'clock' | 'suspended' | 'grant_changed' | 'denied' | 'invalidated' | 'closed'
type EnrollmentRange = { start: number, end: number }
export type ReportRequest = {
  id: string, cutoff: number, range: EnrollmentRange, exact: DecisionRequested, discovered: boolean, replacedBy: string | null
}
type BuildingRun = { reportRunId: string, cutoff: number }
type RunId = RunSummary['reportRunId']
type Exact = { status: DecisionRequested, seal: SealedManifest | null, errored: boolean }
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
export const STALL_AFTER = 5
export const READ_DEADLINE_MS = 20_000
const MAX_RANGE_MS = 90 * 86_400_000
const MAX_TIMER = 2_147_483_647
const MAX_CLOCK_SKEW_MS = 120_000
const NO_READ: TargetRead = { target: null, state: 'none', seal: null, receipt: null, cells: null }
const REFUSALS: Partial<Record<ReportErrorCode, 'denied' | 'unauthorized'>> = {
  report_access_denied: 'denied', report_unauthenticated: 'unauthorized', report_account_deletion: 'unauthorized',
}
export function refusalOf(error: unknown): 'denied' | 'unauthorized' | null {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code
  return typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? REFUSALS[code as ReportErrorCode]! : null
}
const delay = (at: number, now: number) => Math.min(Math.max(at - now, 0), MAX_TIMER)
const inFlight = (status: DecisionRequested) => status === 'building' || status === 'unknown'
const BUILD_STATES: readonly DecisionManifest[] = ['building', 'fallback_building']

class Stopped extends Error {}
class TimedOut extends Error {}
type CycleFacts = { building: boolean, refused: string[] }

function cancellation() {
  let cancel: () => void = () => {}
  const promise = new Promise<never>((_, reject) => { cancel = () => reject(new Stopped()) })
  promise.catch(() => {})
  return { promise, cancel }
}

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
function placeholderRead(reportRunId: string, manifest: UnavailableManifest): { read: TargetRead, terminal: boolean } {
  const placeholder = placeholderOf(manifest)
  const kind = placeholder === 'building' ? 'building' : placeholder === 'protocol_not_frozen' ? 'protocol' : 'unavailable'
  return { read: { target: reportRunId, state: kind, seal: null, receipt: manifest, cells: null }, terminal: kind === 'unavailable' }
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
  const monotonic = () => performance.now()
  let serverFloor: { at: number, mono: number } | null = null
  function observeServerTime(at: number | null | undefined) {
    if (typeof at !== 'number' || !Number.isFinite(at)) return
    const mono = monotonic()
    if (!serverFloor || at > serverFloor.at + (mono - serverFloor.mono)) serverFloor = { at, mono }
  }
  function serverNow() {
    const wall = now()
    return Math.floor(serverFloor ? Math.min(wall, serverFloor.at + (monotonic() - serverFloor.mono)) : wall)
  }
  observeServerTime(deps.authority.issuedAt)
  const state = shallowReactive({
    phase: 'discovering' as SessionPhase,
    discovery: null as ReportDiscovery | null,
    discoveryErrored: false,
    request: null as ReportRequest | null,
    read: NO_READ,
    readFailed: false,
    failures: 0,
    watched: null as string | null,
    build: null as BuildingRun | null,
    requesting: false,
    exporting: false,
    notice: null as RefreshNotice | null,
    event: null as { text: string, after: string | null, seal: string | null } | null,
    clock: serverNow(),
    selected: null as string | null,
  })
  let alive = true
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
  let exportToken = 0
  let exactPending = false
  let running: Promise<void> | null = null
  let cycle = -1
  let again = false
  let discovering = 0
  let superseded = cancellation()

  function invalidate() {
    generation++
    superseded.cancel()
    superseded = cancellation()
    if (running) again = true
  }
  async function bounded<T>(call: Promise<T>, cancellable = true): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimedOut('Report read timed out')), READ_DEADLINE_MS) })
    try {
      return await Promise.race(cancellable ? [call, deadline, superseded.promise] : [call, deadline])
    } finally {
      clearTimeout(timer)
    }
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
    const targetRange = computed<EnrollmentRange | null>(() => {
      const request = state.request
      if (request && !request.replacedBy) return request.range
      const latest = latestRun.value
      return latest && latest.reportRunId === target.value ? { start: latest.enrollmentStartAt, end: latest.enrollmentEndAt } : null
    })
    const manifestInput = computed<DecisionManifest>(() => {
      const read = state.read
      if (read.target === target.value) return read.state
      if (!target.value) return 'none'
      const range = targetRange.value
      const reusable = !!read.seal && !!range && read.seal.query.enrollmentStartAt === range.start && read.seal.query.enrollmentEndAt === range.end
      if (read.state === 'building') return 'building'
      if (read.state === 'fallback_building') return reusable ? 'fallback_building' : 'building'
      const request = state.request
      if (request && inFlight(request.exact) && !request.replacedBy && reusable) return 'fallback_building'
      return state.readFailed && reusable ? 'fallback_unknown' : 'reading'
    })
    const inputs = computed<DecisionInput>(() => ({
      authority: 'live',
      gate: state.requesting ? 'refresh' : 'none',
      discovery: discoveryState.value,
      requested: state.request?.exact ?? 'none',
      manifest: manifestInput.value,
      readFailed: state.readFailed,
      watching: !state.request && state.watched !== null && state.watched === target.value,
      stalled: state.failures >= STALL_AFTER,
    }))
    const decision = computed<Decision>(() => resolveReportView(inputs.value))
    const shownSeal = computed(() => {
      const value = view.value
      return value.kind === 'sealed' ? value.manifest.reportRunId : null
    })
    const announcement = computed(() => {
      const derived = decision.value.announcement
      const event = state.event
      return event && event.after === derived && (event.seal === null || event.seal === shownSeal.value) ? event.text : derived ?? ''
    })
    const view = computed<ReportView>(() => {
      const read = state.read
      const receipt = read.target === target.value ? read.receipt : null
      const run = latestRun.value
      switch (decision.value.view) {
        case 'report':
        case 'report_unconfirmed':
        case 'building_over_seal':
          return read.seal && read.cells
            ? {
                kind: 'sealed', manifest: read.seal, cells: read.cells,
                latestUnavailable: decision.value.latestUnavailable, latestUnconfirmed: decision.value.view === 'report_unconfirmed',
              }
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
      if (state.build && (state.read.target !== target.value || state.read.state === 'fallback_unknown')) return state.build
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
      queueMicrotask(() => { if (!discovering) void load() })
    }, { flush: 'sync' })
    return {
      grant, latestRun, target, targetRange, inputs, decision, announcement, view, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport,
    }
  })!
  const {
    grant, latestRun, target, targetRange, inputs, decision, announcement, view, building, refreshRange, refreshBlock, canRefresh, settledSeal, canExport,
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
  function event(text: string, seal: string | null = null) {
    state.event = { text, after: decision.value.announcement, seal }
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
      commit(() => { state.clock = serverNow() })
    }, delay(at, serverNow()))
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
      if (await rediscover() === 'current') await load()
    }, POLL_MS)
  }

  function destroy(reason: SessionEnd) {
    if (!alive) return
    alive = false
    generation++
    superseded.cancel()
    discoverySequence++
    clearTimeout(expiryTimer)
    clearTimeout(pollTimer)
    clearTimeout(openingTimer)
    expiryTimer = pollTimer = openingTimer = undefined
    scope.stop()
    Object.assign(state, {
      discovery: null, request: null, read: NO_READ, readFailed: false, failures: 0, watched: null, build: null, notice: null, event: null,
      requesting: false, exporting: false, selected: null,
    })
    deps.onEnd(session, reason)
  }

  async function start() {
    if (!commit(() => {})) return
    let found: ReportDiscovery
    try {
      found = await bounded(deps.discover(), false)
    } catch (error) {
      if (!refuse(error)) commit(() => { state.phase = 'failed' })
      return
    }
    const next = currentDiscovery(found, now())
    const received = firstGrant(next)
    if (!commit(() => {
      grantDeadline = received ? deadlineAt(received.expiresAt) : null
      state.discovery = next
      state.clock = serverNow()
      state.phase = received ? 'ready' : 'no_grant'
    })) return
    if (!received) return
    armExpiry()
    await load()
  }

  async function rediscover(): Promise<'current' | 'superseded' | 'ended'> {
    if (!commit(() => {})) return 'ended'
    const ordinal = ++discoverySequence
    const requestId = state.request?.id ?? null
    const before = grant.value?.viewerGrantId
    let found: ReportDiscovery
    discovering++
    try {
      found = await bounded(deps.discover(), false)
    } catch (error) {
      if (!alive) return 'ended'
      if (ordinal !== discoverySequence) return 'superseded'
      if (!refuse(error)) commit(() => { state.discoveryErrored = true })
      return alive ? 'current' : 'ended'
    } finally {
      discovering--
    }
    if (!alive) return 'ended'
    if (ordinal !== discoverySequence) return 'superseded'
    const next = currentDiscovery(found, now())
    if (firstGrant(next)?.viewerGrantId !== before) {
      if (commit(() => {})) destroy('grant_changed')
      return 'ended'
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
    })) return 'ended'
    armExpiry()
    return 'current'
  }

  async function readCells(manifest: SealedManifest, at: number) {
    const cells: ReportCell[] = []
    let cursor: string | null = null
    for (let page = 0; page < REPORT_PAGE_LIMIT; page++) {
      guard(at)
      const result: Awaited<ReturnType<ReportTransport['readCells']>> = await bounded(deps.transport!.readCells(manifest.reportRunId, cursor))
      if ('status' in result) refuseSeal(manifest.reportRunId)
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
    const result = await bounded(exactRun ? deps.transport!.readManifest(reportRunId, true) : deps.transport!.readManifest(reportRunId))
    if (result.status === 'building') confirmBuild(reportRunId)
    guard(at)
    return result
  }
  async function readExact(reportRunId: string, at: number): Promise<Exact> {
    try {
      const manifest = await readManifest(reportRunId as RunId, at, true)
      const status = exactStatus(manifest, reportRunId)
      return { status, seal: status === 'sealed' && manifest.status === 'sealed' ? manifest : null, errored: false }
    } catch (error) {
      if (error instanceof Stopped || refusalOf(error)) throw error
      return { status: 'unknown', seal: null, errored: true }
    }
  }
  async function readTarget(reportRunId: string, at: number, exact: Exact | null, facts: CycleFacts): Promise<{ read: TargetRead, terminal: boolean }> {
    const manifest = exact?.seal ?? await readManifest(reportRunId as RunId, at)
    if (manifest.status === 'building') confirmBuild(reportRunId, facts)
    if (manifest.status !== 'sealed') return placeholderRead(reportRunId, manifest)
    let kind: DecisionManifest = 'seal'
    let seal: SealedManifest = manifest
    if (manifest.reportRunId !== reportRunId) {
      const own = exact ?? await readExact(reportRunId, at)
      if (own.status === 'building') confirmBuild(reportRunId, facts)
      if (!exact && own.seal) seal = own.seal
      else kind = fallbackOf(own.status)
    }
    const cells = await readCells(seal, at)
    if (Array.isArray(cells)) return { read: { target: reportRunId, state: kind, seal, receipt: null, cells }, terminal: false }
    facts.refused.push(seal.reportRunId)
    const fresh = await readManifest(reportRunId as RunId, at)
    if (fresh.status === 'building') confirmBuild(reportRunId, facts)
    if (fresh.status !== 'sealed') return placeholderRead(reportRunId, fresh)
    if (fresh.reportRunId === seal.reportRunId) throw new Error('Report page unavailable')
    let freshKind: DecisionManifest = 'seal'
    if (fresh.reportRunId !== reportRunId) {
      const own = exact ?? await readExact(reportRunId, at)
      if (own.status === 'building') confirmBuild(reportRunId, facts)
      freshKind = fallbackOf(own.status)
    }
    const resolved = await readCells(fresh, at)
    if (!Array.isArray(resolved)) {
      facts.refused.push(fresh.reportRunId)
      throw new Error('Report page unavailable')
    }
    return { read: { target: reportRunId, state: freshKind, seal: fresh, receipt: null, cells: resolved }, terminal: false }
  }

  async function readReplacedExact(request: ReportRequest, at: number) {
    if (exactPending) return
    exactPending = true
    try {
      const exact = await readExact(request.id, at)
      if (at !== generation || exact.errored) return
      commit(() => {
        const current = state.request
        if (current?.id === request.id && inFlight(current.exact)) state.request = { ...current, exact: exact.status }
      })
    } catch (error) {
      if (!(error instanceof Stopped) && alive && at === generation) refuse(error)
    } finally {
      exactPending = false
    }
  }

  function buildFor(reportRunId: string, seal: SealedManifest | null): BuildingRun {
    const latest = latestRun.value
    return { reportRunId, cutoff: latest?.reportRunId === reportRunId ? latest.cutoff : seal?.query.cutoff ?? state.clock }
  }
  function recordFacts(reportRunId: string | null, facts: CycleFacts) {
    if (state.read.seal && facts.refused.includes(state.read.seal.reportRunId)) {
      const building = BUILD_STATES.includes(state.read.state)
      state.read = { target: state.read.target, state: building ? 'building' : 'reading', seal: null, receipt: null, cells: null }
    }
    if (!facts.building || !reportRunId || reportRunId !== target.value) return
    const read = state.read
    if (read.target !== reportRunId || !BUILD_STATES.includes(read.state)) {
      const range = targetRange.value
      const reusable = !!read.seal && !!read.cells && (read.target === reportRunId
        || (!!range && read.seal.query.enrollmentStartAt === range.start && read.seal.query.enrollmentEndAt === range.end))
      state.read = reusable
        ? { ...read, target: reportRunId, state: 'fallback_building', receipt: null }
        : { target: reportRunId, state: 'building', seal: null, receipt: null, cells: null }
    }
    if (reportRunId !== state.request?.id) state.watched = reportRunId
    state.build = buildFor(reportRunId, state.read.seal)
  }
  function confirmBuild(reportRunId: string, facts?: CycleFacts) {
    if (facts) facts.building = true
    if (owns() && reportRunId === target.value) commit(() => recordFacts(reportRunId, { building: true, refused: [] }))
  }
  function refuseSeal(reportRunId: string) {
    if (owns() && state.read.seal?.reportRunId === reportRunId) commit(() => recordFacts(null, { building: false, refused: [reportRunId] }))
  }

  async function loadOnce() {
    const at = generation
    cycle = at
    const request = state.request
    const reportRunId = target.value
    const facts: CycleFacts = { building: false, refused: [] }
    try {
      const pending = request && inFlight(request.exact)
      if (pending && reportRunId !== request.id) void readReplacedExact(request, at)
      const exact = pending && reportRunId === request.id ? await readExact(request.id, at) : null
      if (request && exact?.status === 'building') confirmBuild(request.id, facts)
      let read = NO_READ
      let terminal = false
      let failed = false
      if (reportRunId) {
        const known = request && reportRunId === request.id ? exact ?? { status: request.exact, seal: null, errored: false } : null
        try {
          ({ read, terminal } = await readTarget(reportRunId, at, known, facts))
        } catch (error) {
          if (error instanceof Stopped || refusalOf(error)) throw error
          failed = true
        }
      }
      guard(at)
      commit(() => {
        state.clock = serverNow()
        state.failures = !facts.building && (failed || read.state === 'fallback_unknown') ? state.failures + 1 : 0
        const current = state.request
        const settledByReceipt = terminal && !!request && reportRunId === request.id && inFlight(exact?.status ?? request.exact)
        const status = settledByReceipt ? 'unavailable' : exact?.status
        if (status && current && current.id === request!.id && (!failed || inFlight(status))) state.request = { ...current, exact: status }
        state.readFailed = failed
        if (failed) return recordFacts(reportRunId, facts)
        const carried = state.build !== null || state.watched !== null
        state.read = read
        const buildingTarget = BUILD_STATES.includes(read.state)
        if (reportRunId && reportRunId !== request?.id && (buildingTarget || (read.state === 'fallback_unknown' && carried))) state.watched = reportRunId
        else if (state.watched !== reportRunId) state.watched = null
        if (buildingTarget) state.build = buildFor(reportRunId!, read.seal)
        else if (read.state !== 'fallback_unknown') state.build = null
      })
    } catch (error) {
      if (!alive) return
      if (error instanceof Stopped || at !== generation) return
      if (!refuse(error)) commit(() => {
        state.readFailed = true
        if (!facts.building) state.failures++
        recordFacts(reportRunId, facts)
      })
    }
  }

  function load(): Promise<void> {
    if (!deps.transport || !alive || !grant.value) return Promise.resolve()
    if (running) {
      if (cycle !== generation) again = true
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
    if (!commit(() => { state.failures = 0 })) return
    if (await rediscover() === 'current') await load()
  }

  async function refresh() {
    const cutoff = serverNow()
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
      const transport = deps.transport
      const args = { viewerGrantId: current.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff }
      let result: Awaited<ReturnType<ReportTransport['request']>>
      try {
        result = await bounded(transport.request(args), false)
      } catch (error) {
        if (!(error instanceof TimedOut)) throw error
        guard()
        if (!owned()) return
        await rediscover()
        guard()
        if (!owned()) return
        result = await bounded(transport.request(args), false)
      }
      guard()
      if (!owned()) return
      if (result.status === 'requested') {
        commit(() => {
          invalidate()
          discoverySequence++
          state.request = { id: result.reportRunId, cutoff, range, exact: 'unknown', discovered: false, replacedBy: null }
          state.requesting = false
          state.event = null
        })
        if (await rediscover() === 'current') await load()
      } else {
        const reason = result.reasonCodes[0] ?? result.status
        const unfrozen = reason === 'protocol_not_frozen' && await protocolUnfrozen(range.start)
        if (!owned()) return
        commit(() => {
          state.notice = unfrozen
            ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
            : { tone: 'warning', title: 'Refresh didn’t start', body: reason === 'protocol_not_frozen' ? 'The report couldn’t start. Try again in a moment.' : `${reasonText(reason)}.` }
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

  async function protocolUnfrozen(enrollmentStartAt: number) {
    await rediscover()
    const current = grant.value
    return !current || current.enrollableFrom > enrollmentStartAt
  }

  async function collectExport() {
    const current = view.value
    if (current.kind !== 'sealed' || !canExport.value || !deps.transport) return null
    const seal = current.manifest
    const at = generation
    const token = ++exportToken
    state.exporting = true
    const live = () => at === generation && owns() && settledSeal.value && view.value.kind === 'sealed' && view.value.manifest.reportRunId === seal.reportRunId
    try {
      const pages = []
      let manifest = null
      let cursor: string | null = null
      let complete = false
      for (let index = 0; index < REPORT_PAGE_LIMIT && !complete; index++) {
        if (!live()) return null
        const page: Awaited<ReturnType<ReportTransport['download']>> = await bounded(deps.transport.download(seal.reportRunId, cursor))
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
        complete = page.page.isDone
        cursor = page.page.cursor
      }
      if (!complete) throw new Error('Export pages did not finish')
      return {
        filename: `baseline-report-${seal.reportRunId}.json`,
        payload: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages },
        deliverable: live,
        delivered: () => commit(() => event('Aggregate report downloaded.', seal.reportRunId)),
      }
    } catch (error) {
      if (!alive || at !== generation || refuse(error)) return null
      commit(() => {
        state.notice = { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' }
        event(state.notice.title)
      })
      return null
    } finally {
      if (alive && token === exportToken) state.exporting = false
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const current = view.value
    if (current.kind !== 'sealed' || !settledSeal.value || !owns()) return false
    const { reportRunId, query, provenance } = current.manifest
    const at = generation
    const live = () => at === generation && owns() && settledSeal.value && view.value.kind === 'sealed' && view.value.manifest.reportRunId === reportRunId
    try {
      await write(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    } catch {
      if (live()) commit(() => event('Couldn’t copy the report reference.', reportRunId))
      return false
    }
    if (!live()) return false
    commit(() => event(`Copied report reference ${shortDigest(provenance.inputDigest)}.`, reportRunId))
    return true
  }

  function verify() {
    if (commit(() => { state.clock = serverNow() })) armExpiry()
  }
  function select(id: string | null) {
    if (alive) state.selected = id
  }
  function announce(message: string) {
    commit(() => event(message))
  }
  function renew(authority: ReportAuthority) {
    if (!alive || authority.principal !== principal || !commit(() => {})) return
    observeServerTime(authority.issuedAt)
    tokenDeadline = deadlineAt(authority.expiresAt)
    armExpiry()
  }

  const session = {
    id: ++sequence,
    principal,
    state,
    get alive() { return alive },
    get activeTimers() { return [expiryTimer, pollTimer, openingTimer].filter(timer => timer !== undefined).length },
    get reading() { return running !== null },
    get generation() { return generation },
    get busy() { return running !== null || discovering > 0 || state.requesting || exactPending },
    get polling() { return pollTimer !== undefined },
    grant: grant as ComputedRef<DiscoveredGrant | null>,
    latestRun,
    target,
    targetRange,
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
