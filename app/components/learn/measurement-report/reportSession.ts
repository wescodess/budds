import { computed, effectScope, shallowReactive, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  formatDateTime, reasonText, shortDigest,
  type DiscoveredGrant, type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportManifest, type ReportTransport, type RunSummary,
  type SealedManifest, type UnavailableManifest,
} from './model'
import { resolveReportView, type Decision, type DecisionDiscovery, type DecisionInput, type DecisionRequested } from './reportDecision'
import {
  EMPTY_FACTS, NO_READ, buildKnown, refusedSinceRead, unconfirmedTarget, deriveRead, exactStatus, hasFreshFacts, inFlight, readFailed, reduce, requestedStatus, sealRefused,
  type BuildingRun, type Carry, type EnrollmentRange, type FactEvent, type ReportFacts, type RequestRecord, type TargetRead,
} from './reportFacts'
import { REPORT_PAGE_LIMIT } from './reportPages'
import type { ReportAuthority } from './useReportViewer'
import type { ReportErrorCode } from '~~/convex/lib/learnV2MeasurementReportAudit'

export type { TargetRead } from './reportFacts'
export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[], latestUnavailable: boolean, latestUnconfirmed: boolean }
  | { kind: 'placeholder', placeholder: PlaceholderKind, manifest: UnavailableManifest | null, run: RunSummary | null }

type Scope = { target: string | null, seal: string | null, building: boolean, view: string | null }
export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string }
type ScopedNotice = RefreshNotice & Scope
type ScopedEvent = { text: string, after: string | null } & Scope
export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type SessionEnd = 'authority' | 'unauthorized' | 'expired' | 'clock' | 'suspended' | 'grant_changed' | 'denied' | 'invalidated' | 'closed'
export type ReportRequest = RequestRecord & { exact: DecisionRequested }
type RunId = RunSummary['reportRunId']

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
const REFUSALS: Partial<Record<ReportErrorCode, 'denied' | 'unauthorized'>> = {
  report_access_denied: 'denied', report_unauthenticated: 'unauthorized', report_account_deletion: 'unauthorized',
}
export function refusalOf(error: unknown): 'denied' | 'unauthorized' | null {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code
  return typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? REFUSALS[code as ReportErrorCode]! : null
}
const delay = (at: number, now: number) => Math.min(Math.max(at - now, 0), MAX_TIMER)

class Stopped extends Error {}
class TimedOut extends Error {}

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
  function serverLatest() {
    const wall = now()
    return serverFloor ? Math.max(wall, serverFloor.at + (monotonic() - serverFloor.mono)) : wall
  }
  observeServerTime(deps.authority.issuedAt)
  const view = { read: null as unknown as ComputedRef<TargetRead>, request: null as unknown as ComputedRef<ReportRequest | null>, building: null as unknown as ComputedRef<BuildingRun | null>, watching: null as unknown as ComputedRef<boolean> }
  const state = shallowReactive({
    phase: 'discovering' as SessionPhase,
    discovery: null as ReportDiscovery | null,
    discoveryErrored: false,
    facts: EMPTY_FACTS as ReportFacts,
    requesting: false,
    exporting: false,
    notice: null as ScopedNotice | null,
    event: null as ScopedEvent | null,
    clock: serverNow(),
    selected: null as string | null,
    get request() { return alive ? view.request.value : null },
    get read() { return alive ? view.read.value : NO_READ },
    get readFailed() { return readFailed(this.facts, this.read.target) },
    get failures() { return this.facts.failures },
    get watched() { return alive && view.watching.value ? this.read.target : null },
    get build() { return alive ? view.building.value : null },
  })
  let alive = true
  const anchor = { wall: now(), mono: monotonic() }
  const deadlineAt = (expiresAt: number) => ({ wall: expiresAt, mono: monotonic() + (expiresAt - serverLatest()) })
  let tokenDeadline = deadlineAt(deps.authority.expiresAt)
  let grantDeadline: { wall: number, mono: number } | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let openingTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let issued = 0
  let discoverySequence = 0
  let refreshToken = 0
  let exportToken = 0
  let exactPending = false
  let running: Promise<void> | null = null
  let cycle = -1
  let again = false
  let discovering = 0
  let superseded = cancellation()
  let lastShown: Carry = { read: NO_READ, build: null }

  function dispatch(event: FactEvent) {
    if (alive) state.facts = reduce(state.facts, event)
  }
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
    const request = computed<ReportRequest | null>(() => {
      const record = state.facts.request
      if (!record) return null
      const status = requestedStatus(state.facts)
      return { ...record, exact: status === 'none' ? 'unknown' : status }
    })
    view.request = request
    const pending = computed(() => !!request.value && inFlight(request.value.exact))
    const discoveryState = computed<DecisionDiscovery>(() => {
      const current = request.value
      if (current?.replacedBy) return 'run_other'
      if (state.discoveryErrored || (current && !current.discovered)) return 'errored'
      if (latestRun.value) return 'run'
      return state.discovery?.isComplete === false ? 'incomplete' : 'empty'
    })
    let lastTarget: string | null = null
    const target = computed<string | null>(() => {
      const current = request.value
      if (current) return current.replacedBy ?? current.id
      const latest = latestRun.value?.reportRunId ?? null
      if (discoveryState.value === 'errored' || !latest) return lastTarget ?? latest
      return latest
    })
    const targetRange = computed<EnrollmentRange | null>(() => {
      const current = request.value
      if (current && !current.replacedBy) return current.range
      const latest = latestRun.value
      return latest && latest.reportRunId === target.value ? { start: latest.enrollmentStartAt, end: latest.enrollmentEndAt } : null
    })
    const read = computed(() => deriveRead(state.facts, target.value, { range: targetRange.value, pending: pending.value && !request.value?.replacedBy }))
    view.read = read
    const watching = computed(() => !request.value && buildKnown(state.facts, target.value, read.value))
    view.watching = watching
    const inputs = computed<DecisionInput>(() => ({
      authority: 'live',
      gate: state.requesting ? 'refresh' : 'none',
      discovery: discoveryState.value,
      requested: request.value?.exact ?? 'none',
      manifest: read.value.state,
      readFailed: readFailed(state.facts, target.value),
      watching: watching.value,
      stalled: state.facts.failures >= STALL_AFTER,
    }))
    const decision = computed<Decision>(() => resolveReportView(inputs.value))
    const reportView = computed<ReportView>(() => {
      const current = read.value
      const run = latestRun.value
      switch (decision.value.view) {
        case 'report':
        case 'report_unconfirmed':
        case 'building_over_seal':
          return current.seal && current.cells
            ? {
                kind: 'sealed', manifest: current.seal, cells: current.cells,
                latestUnavailable: decision.value.latestUnavailable, latestUnconfirmed: decision.value.view === 'report_unconfirmed',
              }
            : { kind: 'loading' }
        case 'building_placeholder': return { kind: 'placeholder', placeholder: 'building', manifest: current.receipt, run }
        case 'incomplete_list': return { kind: 'placeholder', placeholder: 'list_incomplete', manifest: null, run: null }
        case 'unavailable': return { kind: 'placeholder', placeholder: 'failed', manifest: current.receipt, run }
        case 'protocol': return { kind: 'placeholder', placeholder: 'protocol_not_frozen', manifest: current.receipt, run }
        case 'no_report': return { kind: 'placeholder', placeholder: 'no_report', manifest: null, run: null }
        case 'error': return { kind: 'error' }
        default: return { kind: 'loading' }
      }
    })
    const shownSeal = computed(() => {
      const value = reportView.value
      return value.kind === 'sealed' ? value.manifest.reportRunId : null
    })
    const building = computed<BuildingRun | null>(() => {
      if (!decision.value.poll || !target.value) return null
      const current = request.value
      if (current && inFlight(current.exact) && !current.replacedBy) return { reportRunId: current.id, cutoff: current.cutoff }
      const carried = state.facts.carry?.build
      if (carried && unconfirmedTarget(state.facts, target.value, read.value)) return carried
      const latest = latestRun.value
      if (latest?.reportRunId === target.value) return { reportRunId: latest.reportRunId, cutoff: latest.cutoff }
      return { reportRunId: target.value, cutoff: read.value.seal?.query.cutoff ?? state.clock }
    })
    view.building = building
    const viewKey = computed(() => {
      const value = reportView.value
      if (value.kind === 'loading') return null
      return `${value.kind}:${value.kind === 'sealed' ? value.manifest.reportRunId : value.kind === 'placeholder' ? value.placeholder : ''}`
    })
    const inScope = (value: Scope) => value.target === target.value && (shownSeal.value === null || value.seal === null || value.seal === shownSeal.value)
      && (value.building || building.value === null) && (value.view === null || viewKey.value === null || value.view === viewKey.value)
    const notice = computed(() => state.notice && inScope(state.notice) ? state.notice : null)
    const visibleEvent = computed(() => {
      const value = state.event
      return value && value.after === decision.value.announcement && inScope(value) ? value : null
    })
    const announcement = computed(() => visibleEvent.value?.text ?? decision.value.announcement ?? '')
    const unresolvedBuild = computed(() => resolveReportView({ ...inputs.value, stalled: false }).poll)
    const gated = computed(() => building.value !== null || state.requesting || unresolvedBuild.value)
    const displayedRange = computed(() => {
      const current = reportView.value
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
      const current = reportView.value
      if (current.kind === 'placeholder' && current.placeholder === 'protocol_not_frozen') return 'Nothing to refresh until the protocol is frozen.'
      if (current.kind === 'placeholder' && current.placeholder === 'list_incomplete') return 'Refresh waits until the report list is read in full.'
      if (gated.value) return null
      const range = refreshRange.value!
      if (!displayedRange.value && range.end <= range.start) return `Refresh opens after ${formatDateTime(range.start)}.`
      if (range.end > state.clock) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
      if (range.end <= range.start) return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
      return null
    })
    const canRefresh = computed(() => !refreshBlock.value && !gated.value && reportView.value.kind !== 'loading')
    const settledSeal = computed(() => decision.value.exportable && reportView.value.kind === 'sealed')
    const canExport = computed(() => settledSeal.value && !state.exporting)
    const opensAt = computed(() => {
      if (!grant.value) return null
      const next = displayedRange.value ? displayedRange.value.end : grant.value.enrollableFrom + 1
      return next > state.clock ? next : null
    })
    const needsLoad = computed(() => {
      const current = target.value
      if (state.phase !== 'ready' || !grant.value || !current) return false
      if (hasFreshFacts(state.facts, current) && !refusedSinceRead(state.facts, current)
        && (read.value.state !== 'reading' || readFailed(state.facts, current))) return false
      const record = request.value
      return !record || record.id !== current || record.discovered
    })
    watch(opensAt, scheduleOpening)
    watch(() => decision.value.poll, (poll) => { if (poll) schedulePoll(); else stopPoll() })
    watch([read, building], ([nextRead, nextBuilding]) => { lastShown = { read: nextRead, build: nextBuilding } })
    watch(target, (next, previous) => {
      if (next === previous) return
      lastTarget = next
      invalidate()
      dispatch({ type: 'target', at: ++issued, carry: previous ? lastShown : null })
    }, { flush: 'sync' })
    watch(() => [needsLoad.value, state.facts] as const, ([value]) => { if (value && !running) queueMicrotask(() => { void load() }) }, { immediate: true })
    return {
      grant, latestRun, target, targetRange, inputs, decision, announcement, notice, visibleEvent, reportView, read, building,
      refreshRange, refreshBlock, canRefresh, settledSeal, canExport, shownSeal, viewKey,
    }
  })!
  const {
    grant, latestRun, target, targetRange, inputs, decision, announcement, notice, visibleEvent, reportView, read, building,
    refreshRange, refreshBlock, canRefresh, settledSeal, canExport, shownSeal, viewKey,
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
    if (remaining() <= 0) { expire(); return false }
    apply()
    return true
  }
  function expire() {
    dispatch({ type: 'expired' })
    destroy('expired')
  }
  function guard(at?: number) {
    if (!owns() || (at !== undefined && at !== generation)) throw new Stopped()
  }
  function refuse(error: unknown) {
    const reason = refusalOf(error)
    if (reason && commit(() => {})) destroy(reason)
    return reason !== null
  }
  function scopeNow(seal: string | null = shownSeal.value): Scope {
    return { target: target.value, seal, building: building.value !== null, view: viewKey.value }
  }
  function event(text: string, seal: string | null = null) {
    state.event = { text, after: decision.value.announcement, ...scopeNow(seal) }
  }
  function noticeFor(value: RefreshNotice, seal: string | null = shownSeal.value) {
    state.notice = { ...value, ...scopeNow(seal) }
    event(value.title, seal)
  }
  function observe<T>(call: Promise<T>, apply: (value: T) => void, failed?: (error: unknown) => void) {
    call.then(value => { if (owns()) apply(value) }, (error) => { if (failed && owns()) failed(error) })
    return call
  }

  function armExpiry() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
    if (!alive || !grant.value) return
    expiryTimer = setTimeout(() => {
      if (skewed()) destroy('clock')
      else if (remaining() <= 0) expire()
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
    Object.assign(state, { discovery: null, facts: EMPTY_FACTS, notice: null, event: null, requesting: false, exporting: false, selected: null })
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
    const next = currentDiscovery(found, serverLatest())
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
    const requestId = state.facts.request?.id ?? null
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
    const next = currentDiscovery(found, serverLatest())
    if (firstGrant(next)?.viewerGrantId !== before) {
      if (commit(() => {})) destroy('grant_changed')
      return 'ended'
    }
    const expiresAt = firstGrant(next)!.expiresAt
    if (!commit(() => {
      if (expiresAt !== grant.value?.expiresAt || !grantDeadline) grantDeadline = deadlineAt(expiresAt)
      state.discovery = next
      state.discoveryErrored = false
      if (requestId) dispatch({ type: 'listed', requestId, latest: firstGrant(next)?.latestRun?.reportRunId ?? null })
    })) return 'ended'
    armExpiry()
    return 'current'
  }

  async function readCells(manifest: SealedManifest, at: number): Promise<ReportCell[] | 'refused'> {
    const cells: ReportCell[] = []
    const order = ++issued
    let cursor: string | null = null
    for (let page = 0; page < REPORT_PAGE_LIMIT; page++) {
      guard()
      const pageOrder = ++issued
      const call: ReturnType<ReportTransport['readCells']> = observe(deps.transport!.readCells(manifest.reportRunId, cursor), (result) => {
        if ('status' in result) dispatch({ type: 'refused', seal: manifest.reportRunId, at: pageOrder })
      })
      const result: Awaited<ReturnType<ReportTransport['readCells']>> = await bounded(call, false)
      guard()
      if ('status' in result) return 'refused'
      cells.push(...result.cells)
      if (result.isDone) {
        dispatch({ type: 'cells', seal: manifest, at: order, cells })
        guard(at)
        return cells
      }
      cursor = result.cursor
    }
    throw new Error('Report pages did not finish')
  }
  async function readManifest(reportRunId: string, at: number): Promise<ReportManifest> {
    guard(at)
    const order = ++issued
    const call = observe(deps.transport!.readManifest(reportRunId as RunId), manifest => dispatch({ type: 'manifest', run: reportRunId, at: order, manifest }))
    const result = await bounded(call)
    guard(at)
    return result
  }
  async function readExact(reportRunId: string, at: number): Promise<DecisionRequested> {
    guard(at)
    const order = ++issued
    const call = observe(deps.transport!.readManifest(reportRunId as RunId, true),
      manifest => dispatch({ type: 'exact', run: reportRunId, at: order, manifest }),
      (error) => { if (!refusalOf(error)) dispatch({ type: 'exact', run: reportRunId, at: order, manifest: null }) })
    try {
      const manifest = await bounded(call)
      guard(at)
      return exactStatus(manifest, reportRunId)
    } catch (error) {
      if (error instanceof Stopped || refusalOf(error)) throw error
      if (error instanceof TimedOut && owns()) dispatch({ type: 'exact', run: reportRunId, at: order, manifest: null })
      return 'unknown'
    }
  }

  async function readReplacedExact(requestId: string, at: number) {
    if (exactPending) return
    exactPending = true
    try {
      await readExact(requestId, at)
    } catch (error) {
      if (!(error instanceof Stopped) && alive && at === generation) refuse(error)
    } finally {
      exactPending = false
    }
  }

  async function loadOnce() {
    const at = generation
    cycle = at
    const reportRunId = target.value
    if (!reportRunId) return
    const order = ++issued
    const current = view.request.value
    const pending = !!current && inFlight(current.exact)
    let confirmed = false
    let ok = true
    const finish = (result: boolean) => {
      commit(() => {
        state.clock = serverNow()
        dispatch({ type: 'cycle', run: reportRunId, at: order, ok: result, confirmed })
      })
    }
    try {
      if (pending && reportRunId !== current.id) void readReplacedExact(current.id, at)
      const ownExact = pending && reportRunId === current.id
      const exact = ownExact ? await readExact(reportRunId, at) : null
      if (exact === 'building') confirmed = true
      const exactSeal = exact === 'sealed' ? state.facts.seals[reportRunId]?.manifest : undefined
      if (exactSeal && await readCells(exactSeal, at) !== 'refused') return finish(true)
      let manifest = await readManifest(reportRunId, at)
      if (manifest.status === 'building') confirmed = true
      for (let attempt = 0; attempt < 3 && manifest.status === 'sealed'; attempt++) {
        let page: SealedManifest = manifest
        if (manifest.reportRunId !== reportRunId) {
          if (!ownExact && await readExact(reportRunId, at) === 'building') confirmed = true
          const own = state.facts.seals[reportRunId]
          if (own && !sealRefused(state.facts, reportRunId)) page = own.manifest
        }
        if (await readCells(page, at) !== 'refused') break
        manifest = await readManifest(reportRunId, at)
        if (manifest.status === 'building') confirmed = true
        if (manifest.status === 'sealed' && manifest.reportRunId === page.reportRunId) throw new Error('Report page unavailable')
      }
    } catch (error) {
      if (!alive || error instanceof Stopped || at !== generation) return
      if (refuse(error)) return
      ok = false
    }
    finish(ok)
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
    if (!commit(() => {
      dispatch({ type: 'retry' })
      state.event = null
      state.notice = null
    })) return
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
          dispatch({ type: 'request', request: { id: result.reportRunId, cutoff, range, discovered: false, replacedBy: null } })
          state.requesting = false
          state.event = null
        })
        if (await rediscover() !== 'ended') await load()
      } else {
        const reason = result.reasonCodes[0] ?? result.status
        const unfrozen = reason === 'protocol_not_frozen' && await protocolUnfrozen(range.start)
        if (!owned()) return
        commit(() => noticeFor(unfrozen
          ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
          : { tone: 'warning', title: 'Refresh didn’t start', body: reason === 'protocol_not_frozen' ? 'The report couldn’t start. Try again in a moment.' : `${reasonText(reason)}.` }))
      }
    } catch (error) {
      if (error instanceof Stopped || !owned()) return
      if (refuse(error)) return
      commit(() => noticeFor({ tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed. Try again in a moment.' }))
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
    const current = reportView.value
    if (current.kind !== 'sealed' || !canExport.value || !deps.transport) return null
    const seal = current.manifest
    const at = generation
    const token = ++exportToken
    state.exporting = true
    const live = () => at === generation && owns() && settledSeal.value && reportView.value.kind === 'sealed' && reportView.value.manifest.reportRunId === seal.reportRunId
    try {
      const pages = []
      let manifest = null
      let cursor: string | null = null
      let complete = false
      for (let index = 0; index < REPORT_PAGE_LIMIT && !complete; index++) {
        if (!live()) return null
        const order = ++issued
        const call: ReturnType<ReportTransport['download']> = observe(deps.transport.download(seal.reportRunId, cursor), (page) => {
          if (page.status !== 'aggregate_page') dispatch({ type: 'refused', seal: seal.reportRunId, at: order })
        })
        const page: Awaited<ReturnType<ReportTransport['download']>> = await bounded(call)
        if (page.status !== 'aggregate_page') {
          if (at === generation && owns()) {
            commit(() => noticeFor({ tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}. Refresh this report before exporting.` }, seal.reportRunId))
          }
          return null
        }
        if (!live()) return null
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
      commit(() => noticeFor({ tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' }, seal.reportRunId))
      return null
    } finally {
      if (alive && token === exportToken) state.exporting = false
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const current = reportView.value
    if (current.kind !== 'sealed' || !settledSeal.value || !owns()) return false
    const { reportRunId, query, provenance } = current.manifest
    const at = generation
    const live = () => at === generation && owns() && settledSeal.value && reportView.value.kind === 'sealed' && reportView.value.manifest.reportRunId === reportRunId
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
    get busy() { return running !== null || discovering > 0 || state.requesting || exactPending },
    get polling() { return pollTimer !== undefined },
    grant: grant as ComputedRef<DiscoveredGrant | null>,
    latestRun,
    target,
    targetRange,
    inputs,
    decision,
    announcement,
    notice,
    visibleEvent,
    view: reportView,
    read,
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
