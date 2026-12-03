import { computed, effectScope, nextTick, shallowReactive, shallowRef, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  BANNER_TITLES, formatDateTime, reasonText, shortDigest,
  type DiscoveredGrant, type PlaceholderKind, type ReportCell, type ReportDiscovery, type ReportManifest, type ReportTransport, type RunSummary,
  type SealedManifest, type UnavailableManifest,
} from './model'
import { ANNOUNCEMENTS, resolveReportView, type Decision, type DecisionDiscovery, type DecisionInput, type DecisionRequested } from './reportDecision'
import {
  EMPTY_FACTS, NO_READ, attemptFailed, pendingRead, usableSeal, withdrawalPending, confirmedSinceRefusal, buildKnown, buildUnresolved, heldRecheckFailed, heldSuspended, sealResolved, suspended, unconfirmedTarget, deriveRead, exactStatus, inFlight, inRange, nextEffects, readFailed, reduce, requestedStatus, sealRefused,
  type BuildingRun, type Carry, type EnrollmentRange, type FactEvent, type NoticeScope, type ReportAction, type ReportFacts, type RequestRecord, type TargetRead,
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

type Scope = NoticeScope
export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string, recovery?: 'refresh' | 'repeat' }
export type { SessionPhase } from './reportFacts'
export type ServerClock = { at: number, mono: number, received: number } | null
export type SessionEnd = 'authority' | 'unauthorized' | 'expired' | 'token_expired' | 'clock' | 'suspended' | 'grant_changed' | 'denied' | 'invalidated' | 'closed'
export type ReportRequest = RequestRecord & { exact: DecisionRequested }
type RunId = RunSummary['reportRunId']

export type ReportSessionDeps = {
  authority: ReportAuthority
  discover: () => Promise<ReportDiscovery>
  clock?: { value: ServerClock }
  transport: ReportTransport | null
  now?: () => number
  owns: (principal: string) => boolean
  installed?: () => ReportAuthority | null
  onEnd: (session: ReportSession, reason: SessionEnd) => void
  onNoGrant?: () => void
  onGrantRefused?: (reason: 'denied' | 'unauthorized') => number
  onGrantConfirmed?: (listedFrom: number) => void
  stamp?: () => number
  runRefusals?: Map<string, 'refused' | 'closed'>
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

export const credentialOf = (authority: ReportAuthority) => `${authority.principal}|${authority.expiresAt}|${authority.issuedAt ?? ''}`

export function currentDiscovery(value: ReportDiscovery, at: number): ReportDiscovery {
  if (value.status !== 'available') return value
  const grants = value.grants.filter(grant => grant.expiresAt > at)
  return grants.length === value.grants.length ? value : { ...value, grants }
}
const firstGrant = (value: ReportDiscovery | null): DiscoveredGrant | null => value?.status === 'available' ? value.grants[0] ?? null : null
const earliestExpiry = (value: ReportDiscovery) => value.status === 'available' && value.grants.length ? Math.min(...value.grants.map(grant => grant.expiresAt)) : null

let sequence = 0

export function createReportSession(deps: ReportSessionDeps) {
  const now = deps.now ?? (() => Date.now())
  const principal = deps.authority.principal
  const scope = effectScope(true)
  const monotonic = () => performance.now()
  const shared = deps.clock ?? { value: null }
  const anchor = { wall: now(), mono: monotonic() }
  let serverFloor: { at: number, mono: number } | null = null
  function observeServerTime(at: number | null | undefined) {
    if (typeof at !== 'number' || !Number.isFinite(at)) return
    const mono = monotonic()
    if (!serverFloor || at > serverFloor.at + (mono - serverFloor.mono)) serverFloor = { at, mono }
  }
  function serverNow() {
    const mono = monotonic()
    const floor = serverFloor ? serverFloor.at + (mono - serverFloor.mono) : null
    if (shared.value) return Math.floor(Math.min(now(), Math.max(shared.value.at + (mono - shared.value.received), floor ?? -Infinity)))
    return Math.floor(floor === null ? now() : Math.min(now(), floor))
  }
  function serverLatest() {
    const mono = monotonic()
    const floor = serverFloor ? serverFloor.at + (mono - serverFloor.mono) : -Infinity
    if (shared.value) return Math.max(shared.value.at + (mono - shared.value.mono), floor)
    return Math.max(now(), floor, anchor.wall + (mono - anchor.mono))
  }
  observeServerTime(deps.authority.issuedAt)
  const view = { read: null as unknown as ComputedRef<TargetRead>, request: null as unknown as ComputedRef<ReportRequest | null>, building: null as unknown as ComputedRef<BuildingRun | null>, watching: null as unknown as ComputedRef<boolean> }
  const state = shallowReactive({
    facts: EMPTY_FACTS as ReportFacts,
    clock: serverNow(),
    selected: null as string | null,
    rechecking: false,
    grantRefused: false,
    get phase() { return this.facts.phase },
    get discovery() { return this.facts.discovery },
    get discoveryErrored() { return this.facts.discoveryErrored },
    get requesting() { return this.facts.requesting > 0 },
    get exporting() { return this.facts.exporting > 0 },
    get notice() { return this.facts.notice },
    get event() { return this.facts.event },
    get request() { return alive ? view.request.value : null },
    get read() { return alive ? view.read.value : NO_READ },
    get readFailed() { return readFailed(this.facts, this.read.target) },
    get failures() { return this.facts.failures },
    get suspended() { return suspended(this.facts) },
    get watched() { return alive && view.watching.value ? this.read.target : null },
    get build() { return alive ? view.building.value : null },
  })
  let alive = true
  const blockedRun = shallowRef<string | null>(null)
  const heldView = shallowRef<{ view: ReportView, building: BuildingRun | null, target: string | null } | null>(null)
  let credential = deps.authority
  let grantExpiresAt: number | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let openingTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let issued = 0
  const failedAt = new Map<string | null, number>()
  const markReadFailure = (order: number, tag: string | null) => { failedAt.set(tag, Math.max(failedAt.get(tag) ?? 0, order)) }
  let selectingFor: number | null = null
  const selections = new Map<number, number>()
  let refusedOrder = 0
  let discoverySequence = 0
  let refreshToken = 0
  let exportToken = 0
  let replacedRead: Promise<void> | null = null
  const episodes = new Map<string, number>()
  const runRefusals = deps.runRefusals ?? new Map<string, 'refused' | 'closed'>()
  const refusalKey = (run: string) => `${grant.value?.viewerGrantId ?? ''}:${run}`
  const closed = (run: string | null | undefined) => !!run && !!grant.value && runRefusals.get(refusalKey(run)) === 'closed'
  const awaitingListing = (run: string) => (episodes.get(run) ?? 0) > state.facts.discoveredAt
  const unreadable = (run: string) => closed(run) || awaitingListing(run)
  const close = (run: string) => dispatch({ type: 'closed', run, at: ++issued })
  let rechecks = 0
  let recheckTimer: ReturnType<typeof setTimeout> | undefined
  let recheckEpoch = 0
  let running: Promise<void> | null = null
  let cycle = -1
  let again = false
  let activeDiscovery = 0
  let superseded = cancellation()
  let lastShown: Carry = { read: NO_READ, build: null }

  let driving = false
  function dispatch(event: FactEvent) {
    if (!alive) return
    state.facts = reduce(state.facts, event)
    if (driving) return
    driving = true
    queueMicrotask(() => {
      driving = false
      drive()
    })
  }
  function invalidate() {
    generation++
    superseded.cancel()
    superseded = cancellation()
    if (running) again = true
  }
  async function bounded<T>(call: Promise<T>, cancellable = true, failed?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimedOut('Report read timed out')), READ_DEADLINE_MS) })
    try {
      return await Promise.race(cancellable ? [call, deadline, superseded.promise] : [call, deadline])
    } catch (error) {
      if (failed && !(error instanceof Stopped) && !refusalOf(error)) failed()
      throw error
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
    const deciding = computed(() => {
      const current = request.value
      return current && (inFlight(current.exact) || !current.listed || !current.overtaken) ? current : null
    })
    const unresolvedListing = computed(() => state.discovery?.status === 'available' && state.discovery.isComplete === false)
    const discoveryState = computed<DecisionDiscovery>(() => {
      const current = deciding.value
      const replaced = request.value?.replacedBy
      if (unresolvedListing.value) return 'incomplete'
      if (replaced && (current || latestRun.value?.reportRunId === replaced)) return 'run_other'
      if (state.discoveryErrored || (current && !current.discovered)) return 'errored'
      if (latestRun.value) return unresolvedListing.value ? 'incomplete' : 'run'
      return state.discovery?.isComplete === false ? 'incomplete' : 'empty'
    })
    let lastTarget: string | null = null
    const target = computed<string | null>(() => {
      const current = deciding.value
      if (current) return current.replacedBy ?? current.id
      const latest = latestRun.value?.reportRunId ?? null
      if (discoveryState.value === 'errored' || (discoveryState.value === 'incomplete' && !latest)) return lastTarget ?? latest
      return latest
    })
    const targetRange = computed<EnrollmentRange | null>(() => {
      const current = deciding.value
      if (current && !current.replacedBy) return current.range
      const latest = latestRun.value
      return latest && latest.reportRunId === target.value ? { start: latest.enrollmentStartAt, end: latest.enrollmentEndAt } : null
    })
    const verifiedRead = computed(() => deriveRead(state.facts, target.value, { range: targetRange.value, pending: pending.value && !request.value?.replacedBy }))
    const settledRead = computed(() => pendingRead(state.facts, target.value, verifiedRead.value))
    const unconfirmableRead = (value: TargetRead) => unresolvedListing.value && !!value.seal && ['seal', 'fallback_ended'].includes(value.state)
    const unconfirmable = computed(() => unconfirmableRead(settledRead.value))
    const read = computed(() => unconfirmable.value ? { ...settledRead.value, state: 'fallback_unknown' as const } : settledRead.value)
    const liveRead = computed(() => unconfirmableRead(verifiedRead.value) ? { ...verifiedRead.value, state: 'fallback_unknown' as const } : verifiedRead.value)
    view.read = read
    const relevant = computed(() => {
      const current = request.value
      return deciding.value ?? (current && (target.value === current.id || target.value === current.replacedBy) ? current : null)
    })
    const watching = computed(() => !unconfirmable.value && (!relevant.value || relevant.value.replacedBy !== null) && !(sealResolved(state.facts, target.value) && read.value.state !== 'seal') && buildKnown(state.facts, target.value, read.value))
    view.watching = watching
    const inputs = computed<DecisionInput>(() => {
      const blocked = blockedRun.value !== null && blockedRun.value === target.value
      return {
        authority: 'live',
        gate: state.requesting ? 'refresh' : 'none',
        discovery: discoveryState.value,
        requested: heldSuspended(state.facts) || blocked ? 'none' : relevant.value && sealResolved(state.facts, target.value) ? 'sealed' : relevant.value?.exact ?? 'none',
        manifest: blocked ? 'none' : read.value.state,
        readFailed: blocked || readFailed(state.facts, target.value) || heldRecheckFailed(state.facts) || (attemptFailed(state.facts) && read.value.state === 'reading'),
        verification: attemptFailed(state.facts) ? 'failed' : state.facts.attempt?.ok === null ? 'pending' : 'ok',
        watching: !blocked && watching.value,
        stalled: state.facts.failures >= STALL_AFTER,
      }
    })
    const decision = computed<Decision>(() => resolveReportView(inputs.value))
    const liveView = computed<ReportView>(() => {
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
    const cutoffs = shallowRef(new Map<string, number>())
    const confirm = (id: string, cutoff: number) => {
      if (cutoffs.value.get(id) !== cutoff) cutoffs.value = new Map(cutoffs.value).set(id, cutoff)
    }
    watch(() => [request.value?.id, request.value?.cutoff] as const, ([id, cutoff]) => {
      if (id && cutoff !== undefined && !cutoffs.value.has(id)) confirm(id, cutoff)
    }, { immediate: true })
    watch(latestRun, (latest) => { if (latest) confirm(latest.reportRunId, latest.cutoff) }, { immediate: true })
    const cutoffOf = (id: string, fallback: number) => cutoffs.value.get(id) ?? fallback
    const liveBuilding = computed<BuildingRun | null>(() => {
      if (!decision.value.poll || !target.value) return null
      const current = request.value
      if (current && inFlight(current.exact) && !current.replacedBy) return { reportRunId: current.id, cutoff: cutoffOf(current.id, current.cutoff) }
      const carried = state.facts.carry?.build
      if (carried && unconfirmedTarget(state.facts, target.value, read.value)) return { ...carried, cutoff: cutoffOf(carried.reportRunId, carried.cutoff) }
      return { reportRunId: target.value, cutoff: cutoffOf(target.value, read.value.seal?.query.cutoff ?? state.clock) }
    })
    const holding = computed(() => {
      const held = heldView.value
      const facts = state.facts
      if (!held || state.grantRefused || facts.attempt?.ok !== null || heldSuspended(facts) || facts.expired || facts.tokenUnconfirmed || blockedRun.value !== null) return null
      if (held.view.kind === 'sealed' && !usableSeal(facts, held.view.manifest.reportRunId)) return null
      return held
    })
    const reportView = computed<ReportView>(() => {
      const held = holding.value
      if (!held) return liveView.value
      if (held.view.kind === 'sealed' && held.target !== target.value) return { ...held.view, latestUnconfirmed: true, latestUnavailable: false }
      return held.view
    })
    const building = computed<BuildingRun | null>(() => holding.value ? holding.value.building : liveBuilding.value)
    view.building = building
    const viewKey = computed(() => {
      const value = reportView.value
      if (value.kind === 'loading') return null
      if (value.kind === 'sealed') return `sealed:${value.manifest.reportRunId}:${value.latestUnconfirmed ? 'unconfirmed' : value.latestUnavailable ? 'unavailable' : 'current'}`
      return `${value.kind}:${value.kind === 'placeholder' ? value.placeholder : ''}`
    })
    const inScope = (value: Scope) => {
      if (value.target !== target.value) return false
      if (value.refusal !== null) return !!value.seal && (state.facts.seals[value.seal]?.verified ?? 0) < value.refusal && shownSeal.value === null && reportView.value.kind === 'loading'
      return (shownSeal.value === null || value.seal === null || value.seal === shownSeal.value)
        && (value.building || building.value === null) && value.view === viewKey.value
    }
    const notice = computed(() => state.notice && inScope(state.notice) ? state.notice : null)
    const OUTCOME_TEXTS: string[] = [ANNOUNCEMENTS.sealed, ANNOUNCEMENTS.ended, ANNOUNCEMENTS.displaced]
    const spoken = computed(() => {
      const text = decision.value.announcement
      const current = request.value
      const shown = reportView.value
      const ownShown = !!current && shown.kind === 'sealed' && !shown.latestUnconfirmed && shown.manifest.reportRunId === current.id && confirmedSinceRefusal(state.facts, current.id)
      return text && OUTCOME_TEXTS.includes(text) && ownShown ? ANNOUNCEMENTS.sealed : text
    })
    const visibleEvent = computed(() => {
      const value = state.event
      if (value?.action && !value.text) return value
      return value && value.after === spoken.value && inScope(value) ? value : null
    })
    watch(visibleEvent, (now, before) => {
      if (before?.text && !now && state.facts.event === before) dispatch({ type: 'event', event: null })
    }, { flush: 'sync' })
    const heard = shallowRef(new Set<string>())
    const showing = shallowRef<string | null>(null)
    const decisionKey = computed(() => spoken.value ? `${state.facts.request?.id ?? target.value ?? ''}|${spoken.value}` : null)
    const settledRefreshes = shallowRef(new Set<string>())
    const outcome = (text: string | null) => text === ANNOUNCEMENTS.sealed || text === ANNOUNCEMENTS.ended || text === ANNOUNCEMENTS.displaced
    const decisionText = computed(() => {
      const key = decisionKey.value
      if (!key || (heard.value.has(key) && showing.value !== key)) return null
      const request = state.facts.request?.id
      if (outcome(spoken.value) && request && settledRefreshes.value.has(request) && showing.value !== key) return null
      return spoken.value
    })
    const freshDecision = computed(() => {
      const key = decisionKey.value
      const request = state.facts.request?.id
      if (!key || heard.value.has(key)) return null
      if (outcome(spoken.value) && request && settledRefreshes.value.has(request)) return null
      return spoken.value
    })
    const outcomeShowing = shallowRef<string | null>(null)
    const openOutcome = computed(() => {
      const current = request.value
      if (!current || (settledRefreshes.value.has(current.id) && outcomeShowing.value !== current.id)) return null
      if (building.value || (inFlight(current.exact) && target.value === current.id) || state.rechecking || attemptFailed(state.facts) || unresolvedListing.value) return null
      if (outcome(spoken.value)) return null
      const shown = reportView.value
      if (shown.kind === 'loading' || shown.kind === 'error' || shown.kind === 'denied' || (shown.kind === 'sealed' && shown.latestUnconfirmed)) return null
      if (shown.kind === 'placeholder' && shown.placeholder === 'list_incomplete') return null
      if (shown.kind === 'sealed' && shown.manifest.reportRunId === current.id) return confirmedSinceRefusal(state.facts, current.id) ? ANNOUNCEMENTS.sealed : null
      return current.exact === 'unavailable' ? ANNOUNCEMENTS.ended : ANNOUNCEMENTS.displaced
    })
    const announcement = computed(() => visibleEvent.value?.text ?? decisionText.value ?? openOutcome.value ?? '')
    watch(announcement, (text) => {
      const request = state.facts.request?.id
      outcomeShowing.value = text && request && outcome(text) ? request : null
      if (outcomeShowing.value && !settledRefreshes.value.has(outcomeShowing.value)) settledRefreshes.value = new Set([...settledRefreshes.value, outcomeShowing.value])
    }, { flush: 'post' })
    watch(announcement, (text) => {
      const key = decisionKey.value
      if (!text || !key || text !== spoken.value) {
        showing.value = null
        return
      }
      showing.value = key
      if (!heard.value.has(key)) heard.value = new Set([...heard.value, key])
    }, { flush: 'sync', immediate: true })
    const refreshOutcomeOpen = computed(() => !!request.value && !settledRefreshes.value.has(request.value.id))
    const gated = computed(() => building.value !== null || state.requesting || refreshOutcomeOpen.value || buildUnresolved(state.facts, target.value))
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
      if (unresolvedListing.value) return 'Refresh waits until the report list is read in full.'
      if (gated.value) return null
      const range = refreshRange.value!
      if (!displayedRange.value && range.end <= range.start) return `Refresh opens after ${formatDateTime(range.start)}.`
      if (range.end > state.clock) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
      if (range.end <= range.start) return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
      return null
    })
    const canRefresh = computed(() => !attemptFailed(state.facts) && !withdrawalPending(state.facts, target.value) && !(blockedRun.value !== null && blockedRun.value === target.value) && !refreshBlock.value && !gated.value && reportView.value.kind !== 'loading' && !heldSuspended(state.facts) && !state.rechecking
      && !unresolvedListing.value)
    const settledSeal = computed(() => decision.value.exportable && reportView.value.kind === 'sealed' && !state.rechecking && !attemptFailed(state.facts) && !withdrawalPending(state.facts, target.value))
    const canExport = computed(() => settledSeal.value && !state.exporting)
    const opensAt = computed(() => {
      if (!grant.value) return null
      const next = displayedRange.value ? displayedRange.value.end : grant.value.enrollableFrom + 1
      return next > state.clock ? next : null
    })
    watch(opensAt, scheduleOpening)
    const polling = computed(() => decision.value.poll || refreshOutcomeOpen.value || withdrawalPending(state.facts, target.value))
    watch(polling, (poll) => { if (!poll) stopPoll() })
    watch([read, building], ([nextRead, nextBuilding]) => { lastShown = { read: nextRead, build: nextBuilding } })
    watch(target, (next, previous) => {
      if (next === previous) return
      lastTarget = next
      invalidate()
      dispatch({ type: 'target', at: ++issued, carry: previous ? lastShown : null })
    }, { flush: 'sync' })
    return {
      grant, latestRun, target, targetRange, inputs, decision, announcement, notice, visibleEvent, reportView, read, liveRead, building,
      refreshRange, refreshBlock, canRefresh, settledSeal, canExport, shownSeal, viewKey, freshDecision, openOutcome, refreshOutcomeOpen, polling, spoken,
    }
  })!
  const {
    grant, latestRun, target, targetRange, inputs, decision, announcement, notice, visibleEvent, reportView, read, liveRead, building,
    refreshRange, refreshBlock, canRefresh, settledSeal, canExport, shownSeal, viewKey, freshDecision, openOutcome, refreshOutcomeOpen, polling, spoken,
  } = derived

  const skewed = () => Math.abs((now() - anchor.wall) - (monotonic() - anchor.mono)) > MAX_CLOCK_SKEW_MS
  const tokenDeadline = () => Math.min(credential.expiresAt, deps.installed?.()?.expiresAt ?? Infinity)
  function lapsed(): 'token' | 'grant' | null {
    const at = serverLatest()
    if (shared.value && tokenDeadline() <= at) return 'token'
    return grantExpiresAt !== null && grantExpiresAt <= at ? 'grant' : null
  }
  function remaining() {
    return Math.min(shared.value ? tokenDeadline() : Infinity, grantExpiresAt ?? Infinity) - serverLatest()
  }
  function syncToken() {
    const unconfirmed = !shared.value && tokenDeadline() <= serverLatest()
    if (unconfirmed !== state.facts.tokenUnconfirmed) dispatch({ type: 'unconfirmed', value: unconfirmed })
  }
  const authorized = () => alive && deps.owns(principal)
  function owns() {
    return authorized() && !skewed() && remaining() > 0
  }
  function commit(apply: () => void) {
    if (!alive) return false
    if (!deps.owns(principal)) { destroy('authority'); return false }
    if (skewed()) { destroy('clock'); return false }
    if (remaining() <= 0) { expire(); return false }
    syncToken()
    apply()
    return true
  }
  function expire() {
    const kind = lapsed()
    dispatch({ type: 'expired' })
    destroy(kind === 'token' ? 'token_expired' : 'expired')
  }
  function guard(at?: number) {
    if (!owns() || (at !== undefined && at !== generation)) throw new Stopped()
  }
  function issuing(at: number) {
    guard(at)
    if (selectingFor !== null) throw new Stopped()
  }
  function refuse(error: unknown, run?: { id: string, at: number }, grantScoped = false) {
    const reason = refusalOf(error)
    if (!reason) return false
    if (!deps.owns(principal)) return true
    const refusedAt = deps.onGrantRefused?.(reason) || ++localStamps
    heldView.value = null
    if (!alive) return true
    state.grantRefused = true
    refusedOrder = ++issued
    const grantIn = grant.value?.viewerGrantId
    const episode = run ? episodes.get(run.id) ?? (runRefusals.get(refusalKey(run.id)) ? 1 : 0) : 0
    const unresolved = awaitingListing(run?.id ?? '')
    if (reason === 'denied' && run && (closed(run.id) || run.at < episode || unresolved)) {
      dispatch({ type: 'refused', seal: run.id, at: ++issued })
      if (unresolved && !closed(run.id)) commit(() => dispatch({ type: 'cycle', run: run.id, at: ++issued, ok: false, confirmed: false }))
      if (lastDiscoveryStart <= refusedAt) void verification({}, attempt => rediscover(attempt))
      return true
    }
    if (reason !== 'denied' || (!run && !grantScoped)) {
      destroy(reason)
      return true
    }
    const blocked = run?.id ?? target.value
    if (run) {
      dispatch({ type: 'refused', seal: run.id, at: ++issued })
      runRefusals.set(refusalKey(run.id), episode > 0 ? 'closed' : 'refused')
      if (episode > 0) close(run.id)
      episodes.set(run.id, refusedOrder)
    }
    invalidate()
    void verification({}, async (attempt) => {
      const result = await rediscover(attempt)
      if (result !== 'current' || !authorized()) return
      if (state.discoveryErrored) {
        blockedRun.value = blocked
        if (run) commit(() => dispatch({ type: 'cycle', run: run.id, at: ++issued, ok: false, confirmed: false }))
        return
      }
      if (!run || grant.value?.viewerGrantId !== grantIn) return
      const request = state.facts.request
      if (request && (request.id === run.id || request.replacedBy === run.id)) commit(() => dispatch({ type: 'request', request: null, at: ++issued }))
    })
    return true
  }
  function refusedElsewhere(at: number, reason: 'denied' | 'unauthorized') {
    if (!alive || !deps.owns(principal) || lastDiscoveryStart > at) return
    heldView.value = null
    if (reason === 'unauthorized') {
      destroy('unauthorized')
      return
    }
    state.grantRefused = true
    refusedOrder = ++issued
    invalidate()
    void verification({}, attempt => rediscover(attempt))
  }
  function scopeNow(seal: string | null = shownSeal.value, refusal: number | null = null, action: ReportAction | null = null): Scope {
    return { target: target.value, seal, building: building.value !== null, view: viewKey.value, refusal, action }
  }
  function event(text: string, seal: string | null = null, refusal: number | null = null, action: ReportAction | null = null) {
    dispatch({ type: 'event', event: { text, after: spoken.value, ...scopeNow(seal, refusal, action) } })
  }
  type Outcome = { text?: string, notice?: RefreshNotice, seal?: string | null, refusal?: number | null }
  const yields = (action: ReportAction) => state.rechecking && action !== 'recheck' && action !== 'retry'
  function begin(action: ReportAction, seal: string | null = shownSeal.value) {
    if (state.facts.notice?.action === action) dispatch({ type: 'notice', notice: null })
    if (!yields(action)) event('', seal, null, action)
  }
  async function finish(action: ReportAction, outcome: Outcome, live: () => boolean = () => true) {
    await nextTick()
    const pending = () => state.facts.event?.action === action && !state.facts.event.text
    if (!live() || !commit(() => {})) {
      if (alive && pending()) dispatch({ type: 'event', event: null })
      return
    }
    const seal = outcome.seal === undefined ? shownSeal.value : outcome.seal
    const refusal = outcome.refusal ?? null
    if (outcome.notice) dispatch({ type: 'notice', notice: { ...outcome.notice, ...scopeNow(seal, refusal, action) } })
    if (action === 'recheck' && state.rechecking) return
    const text = yields(action) ? null : outcome.text ?? outcome.notice?.title
    if (text) event(text, seal, refusal, action)
    else if (pending()) dispatch({ type: 'event', event: null })
  }
  async function settle() {
    for (;;) {
      await nextTick()
      const reading = running ?? replacedRead
      if (!alive || !reading) return
      await reading
    }
  }
  function settledOutcome(): Outcome {
    const current = reportView.value
    const pendingOutcome = freshDecision.value ?? openOutcome.value
    if (pendingOutcome === ANNOUNCEMENTS.sealed || pendingOutcome === ANNOUNCEMENTS.ended || pendingOutcome === ANNOUNCEMENTS.displaced) return { text: pendingOutcome }
    if (current.kind === 'error') return { text: BANNER_TITLES.error }
    if (current.kind === 'sealed' && current.latestUnconfirmed) return { text: BANNER_TITLES.latestUnconfirmed }
    if (current.kind === 'placeholder' && current.placeholder === 'list_incomplete') return { text: BANNER_TITLES.listIncomplete }
    if (building.value) return { text: BANNER_TITLES.building }
    if (current.kind === 'sealed') {
      if (current.latestUnavailable) return { text: BANNER_TITLES.latestUnavailable }
      return { text: freshDecision.value ?? BANNER_TITLES.checked }
    }
    if (current.kind === 'placeholder') {
      return { text: {
        building: BANNER_TITLES.building, protocol_not_frozen: BANNER_TITLES.protocol, failed: BANNER_TITLES.failed,
        no_report: BANNER_TITLES.noReport, list_incomplete: BANNER_TITLES.listIncomplete,
      }[current.placeholder] }
    }
    return {}
  }
  function drive() {
    if (recheckTimer !== undefined && (!suspended(state.facts) || state.facts.disabledAt !== recheckEpoch)) {
      clearTimeout(recheckTimer)
      recheckTimer = undefined
    }
    if (!owns()) return
    const effects = nextEffects({
      facts: state.facts, target: target.value, read: liveRead.value, poll: polling.value, running: running !== null,
      discovering: activeDiscovery !== 0 && activeDiscovery === discoverySequence, pollScheduled: pollTimer !== undefined, hasGrant: !!grant.value && !!deps.transport,
    })
    if (effects.rediscover) {
      if (!suspended(state.facts)) void rediscover()
      else if (rechecks++ === 0) void recheck()
      else if (recheckTimer === undefined) {
        const epoch = recheckEpoch = state.facts.disabledAt
        recheckTimer = setTimeout(() => {
          recheckTimer = undefined
          if (!alive || !suspended(state.facts) || state.facts.disabledAt !== epoch) return
          void recheck()
        }, POLL_MS)
      }
    }
    if (effects.read) void load()
    else if (effects.poll) schedulePoll()
  }
  function disabledBy(value: unknown, at: number) {
    if ((value as { status?: unknown } | null)?.status === 'disabled') dispatch({ type: 'disabled', at })
  }
  function boundary<T>(call: Promise<T>, run?: { id: string, at: number }, grantScoped = false) {
    const grantIn = grant.value?.viewerGrantId
    call.catch((error: unknown) => {
      if (!refusalOf(error)) return
      if (run && grant.value?.viewerGrantId !== grantIn) refuse(error, undefined, true)
      else refuse(error, run, grantScoped)
    })
    return call
  }
  function observe<T>(call: Promise<T>, at: number, run: string, apply: (value: T) => void, failed?: (error: unknown) => void) {
    const grantIn = grant.value?.viewerGrantId
    const sameAuthority = () => authorized() && grant.value?.viewerGrantId === grantIn
    boundary(call, { id: run, at }).then((value) => {
      if (sameAuthority()) disabledBy(value, at)
      if (owns()) apply(value)
    }, (error) => {
      if (!refusalOf(error) && owns()) failed?.(error)
    })
    return call
  }

  function armExpiry() {
    clearTimeout(expiryTimer)
    expiryTimer = undefined
    if (!alive || !grant.value) return
    const unconfirmedIn = !shared.value && !state.facts.tokenUnconfirmed ? tokenDeadline() - serverLatest() : Infinity
    expiryTimer = setTimeout(() => {
      if (skewed()) destroy('clock')
      else if (remaining() <= 0) expire()
      else {
        syncToken()
        armExpiry()
      }
    }, delay(Math.min(remaining(), unconfirmedIn), 0))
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
    if (!alive || !polling.value || running || suspended(state.facts) || selectingFor !== null) return
    pollTimer = setTimeout(async () => {
      pollTimer = undefined
      if (selectingFor !== null || !polling.value) return
      if (attemptFailed(state.facts)) {
        await verification({}, async (attempt) => {
          if (await rediscover(attempt) === 'current') await load()
        })
        return
      }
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
    clearTimeout(recheckTimer)
    expiryTimer = pollTimer = openingTimer = recheckTimer = undefined
    scope.stop()
    gates = 0
    Object.assign(state, { facts: EMPTY_FACTS, selected: null, rechecking: false, grantRefused: false })
    deps.onEnd(session, reason)
  }

  async function discoverBounded(order: number, late: (found: ReportDiscovery) => void) {
    const startedAt = monotonic()
    const call = boundary(deps.discover()).then((found) => {
      if (typeof found.serverTime === 'number' && Number.isFinite(found.serverTime) && alive && (!shared.value || startedAt >= shared.value.mono)) {
        shared.value = { at: found.serverTime, mono: startedAt, received: monotonic() }
        armExpiry()
      }
      return found
    })
    try {
      return await bounded(call, false, () => markReadFailure(order, null))
    } catch (error) {
      if (error instanceof TimedOut) call.then((found) => { if (authorized()) late(found) }, (cause) => { if (!refusalOf(cause)) markReadFailure(order, null) })
      throw error
    }
  }

  function enter(found: ReportDiscovery, order: number) {
    const next = currentDiscovery(found, serverLatest())
    const received = firstGrant(next)
    if (!received) {
      if (authorized()) dispatch({ type: 'discovered', phase: 'no_grant', discovery: next, at: order })
      return false
    }
    if (!commit(() => {
      grantExpiresAt = earliestExpiry(next)
      state.clock = serverNow()
      dispatch({ type: 'discovered', phase: 'ready', discovery: next, at: order })
    })) return false
    armExpiry()
    return true
  }
  async function start() {
    if (!commit(() => {})) return
    await verification({}, async (attempt) => {
      const order = ++issued
      const startedAt = lastDiscoveryStart = deps.stamp?.() || ++localStamps
      let found: ReportDiscovery
      try {
        found = await discoverBounded(order, (late) => { if (state.phase === 'failed') enter(late, order) })
      } catch (error) {
        if (!refusalOf(error)) commit(() => dispatch({ type: 'discovered', phase: 'failed', discovery: null, at: order }))
        selected(attempt)
        return
      }
      listedFrom = startedAt
      const entered = enter(found, order)
      selected(attempt)
      if (entered) await load()
    })
  }

  function list(found: ReportDiscovery, requestId: string | null, order: number, late = false): 'current' | 'ended' {
    const next = currentDiscovery(found, serverLatest())
    const received = firstGrant(next)
    if (!received) {
      if (!authorized()) return 'ended'
      dispatch({ type: 'discovered', phase: 'no_grant', discovery: next, at: order })
      stopPoll()
      deps.onNoGrant?.()
      return 'ended'
    }
    if (state.facts.phase !== 'ready') {
      if (!enter(found, order)) return 'ended'
      void load()
      return 'current'
    }
    if (received.viewerGrantId !== grant.value?.viewerGrantId) {
      if (authorized()) destroy('grant_changed')
      return 'ended'
    }
    if (!commit(() => {
      grantExpiresAt = earliestExpiry(next)
      dispatch({ type: 'listed', requestId, latest: received.latestRun?.reportRunId ?? null, discovery: next, at: order, late })
    })) return 'ended'
    armExpiry()
    return 'current'
  }
  async function rediscover(owner?: number): Promise<'current' | 'superseded' | 'ended'> {
    if (!commit(() => {})) return 'ended'
    const ordinal = ++discoverySequence
    const order = ++issued
    const requestId = state.facts.request?.id ?? null
    const startedAt = lastDiscoveryStart = deps.stamp?.() || ++localStamps
    activeDiscovery = ordinal
    let found: ReportDiscovery
    try {
      found = await discoverBounded(order, (late) => { if (ordinal === discoverySequence) list(late, requestId, order, true) })
    } catch (error) {
      if (!alive) return 'ended'
      if (ordinal !== discoverySequence) return 'superseded'
      if (!refusalOf(error)) {
        commit(() => {
          dispatch({ type: 'listed', requestId, latest: null, discovery: null, at: order })
          if (state.facts.phase === 'discovering') dispatch({ type: 'discovered', phase: 'failed', discovery: null, at: order })
        })
      }
      if (owner !== undefined) selected(owner)
      return alive ? 'current' : 'ended'
    } finally {
      if (activeDiscovery === ordinal) activeDiscovery = 0
    }
    if (!alive) return 'ended'
    if (ordinal !== discoverySequence) return 'superseded'
    listedFrom = startedAt
    const result = list(found, requestId, order)
    if (owner !== undefined) selected(owner)
    return result
  }
  function selected(owner: number) {
    if (selectingFor !== owner) return
    selectingFor = null
    selections.set(owner, issued)
    if (running) invalidate()
    void load()
  }

  async function pageChain(manifest: SealedManifest, at: number): Promise<ReportCell[] | 'refused'> {
    const cells: ReportCell[] = []
    const order = ++issued
    let cursor: string | null = null
    const tag = target.value
    for (let page = 0; page < REPORT_PAGE_LIMIT; page++) {
      issuing(at)
      const pageOrder = ++issued
      const collected = [...cells]
      const failed = () => markReadFailure(pageOrder, tag)
      const call: ReturnType<ReportTransport['readCells']> = observe(deps.transport!.readCells(manifest.reportRunId, cursor), pageOrder, manifest.reportRunId, (result) => {
        if (!('status' in result)) return
        failed()
        dispatch({ type: 'refused', seal: manifest.reportRunId, at: pageOrder })
      }, failed)
      let result: Awaited<ReturnType<ReportTransport['readCells']>>
      try {
        result = await bounded(call, false, failed)
      } catch (error) {
        if (error instanceof TimedOut) {
          call.then((late) => {
            if (!('status' in late) && late.isDone && owns()) dispatch({ type: 'cells', seal: manifest, at: order, cells: [...collected, ...late.cells] })
          }, () => {})
        }
        throw error
      }
      guard()
      if ('status' in result) {
        failed()
        return 'refused'
      }
      cells.push(...result.cells)
      if (result.isDone) {
        dispatch({ type: 'cells', seal: manifest, at: order, cells })
        return cells
      }
      cursor = result.cursor
    }
    throw new Error('Report pages did not finish')
  }
  async function readCells(manifest: SealedManifest, at: number): Promise<ReportCell[] | 'refused'> {
    const chain = pageChain(manifest, at)
    chain.catch(() => {})
    const result = await Promise.race([chain, superseded.promise])
    guard(at)
    return result
  }
  async function readManifest(reportRunId: string, at: number): Promise<ReportManifest> {
    issuing(at)
    const order = ++issued
    const failed = ((tag: string | null) => () => markReadFailure(order, tag))(target.value)
    const call = observe(deps.transport!.readManifest(reportRunId as RunId), order, reportRunId, manifest => dispatch({ type: 'manifest', run: reportRunId, at: order, manifest }), failed)
    const result = await bounded(call, true, failed)
    guard(at)
    return result
  }
  type ExactRead = { status: DecisionRequested, seal: SealedManifest | null }
  async function readExact(reportRunId: string, at: number): Promise<ExactRead> {
    issuing(at)
    const order = ++issued
    const failed = ((tag: string | null) => () => markReadFailure(order, tag))(target.value)
    const call = observe(deps.transport!.readManifest(reportRunId as RunId, true), order, reportRunId,
      manifest => dispatch({ type: 'exact', run: reportRunId, at: order, manifest }),
      (error) => {
        if (refusalOf(error)) return
        failed()
        dispatch({ type: 'exact', run: reportRunId, at: order, manifest: null })
      })
    try {
      const manifest = await bounded(call, true, failed)
      guard(at)
      const status = exactStatus(manifest, reportRunId)
      return { status, seal: status === 'sealed' ? manifest as SealedManifest : null }
    } catch (error) {
      if (error instanceof Stopped || refusalOf(error)) throw error
      if (error instanceof TimedOut && owns()) dispatch({ type: 'exact', run: reportRunId, at: order, manifest: null })
      return { status: 'unknown', seal: null }
    }
  }

  function readReplacedExact(requestId: string, at: number) {
    if (replacedRead) return
    replacedRead = (async () => {
      try {
        await readExact(requestId, at)
      } catch {
        return
      } finally {
        replacedRead = null
      }
    })()
  }

  async function loadOnce() {
    const at = generation
    const startedAt = issued
    cycle = at
    const reportRunId = target.value
    const current = view.request.value
    if (!reportRunId || (current?.id === reportRunId && !current.listed)) return
    const pending = !!current && inFlight(current.exact)
    let confirmed = false
    let ok = true
    const finish = (result: boolean) => {
      commit(() => {
        state.clock = serverNow()
        dispatch({ type: 'cycle', run: reportRunId, at: ++issued, ok: result && (liveRead.value.state !== 'reading' || Object.values(state.facts.refusals).some(refusal => refusal > startedAt)), confirmed })
      })
    }
    if (closed(reportRunId)) {
      close(reportRunId)
      return finish(true)
    }
    if (awaitingListing(reportRunId)) return finish(false)
    try {
      if (pending && reportRunId !== current.id && !unreadable(current.id)) readReplacedExact(current.id, at)
      const ownExact = pending && reportRunId === current.id
      let exact = ownExact ? await readExact(reportRunId, at) : null
      if (exact?.status === 'building') confirmed = true
      if (exact?.seal) {
        if (await readCells(exact.seal, at) !== 'refused') return finish(true)
        exact = null
      }
      let manifest = await readManifest(reportRunId, at)
      if (manifest.status === 'building') confirmed = true
      if (manifest.status !== 'sealed' && !exact && withdrawalPending(state.facts, reportRunId)) exact = await readExact(reportRunId, at)
      for (let attempt = 0; manifest.status === 'sealed'; attempt++) {
        if (attempt === 3) throw new Error('Report page unavailable')
        if (!exact || (manifest.reportRunId === reportRunId && !exact.seal)) exact = await readExact(reportRunId, at)
        if (exact.status === 'building') confirmed = true
        let page: SealedManifest = manifest
        if (manifest.reportRunId === reportRunId) {
          if (!exact.seal) {
            if (exact.status === 'building') break
            manifest = await readManifest(reportRunId, at)
            if (manifest.status === 'building') confirmed = true
            if (manifest.status === 'sealed' && manifest.reportRunId === reportRunId) break
            continue
          }
          page = exact.seal
        }
        else if (exact.seal && !sealRefused(state.facts, reportRunId)) page = exact.seal
        else if (targetRange.value && !inRange(page, targetRange.value)) throw new Error('Report outside the enrollment range')
        if (unreadable(page.reportRunId)) {
          if (closed(page.reportRunId)) close(page.reportRunId)
          break
        }
        if (page.reportRunId !== reportRunId && !confirmedSinceRefusal(state.facts, page.reportRunId)) {
          const candidate = await readExact(page.reportRunId, at)
          if (!candidate.seal) {
            manifest = await readManifest(reportRunId, at)
            if (manifest.status === 'building') confirmed = true
            if (manifest.status === 'sealed' && manifest.reportRunId === page.reportRunId) break
            continue
          }
          page = candidate.seal
        }
        if (await readCells(page, at) !== 'refused') break
        exact = null
        manifest = await readManifest(reportRunId, at)
        if (manifest.status === 'building') confirmed = true
        if (manifest.status === 'sealed' && manifest.reportRunId === page.reportRunId) throw new Error('Report page unavailable')
      }
    } catch (error) {
      if (!alive || error instanceof Stopped || at !== generation) return
      if (refusalOf(error)) return
      ok = false
      markReadFailure(startedAt + 1, reportRunId)
    }
    finish(ok)
  }

  function load(): Promise<void> {
    if (!deps.transport || !alive || !grant.value || suspended(state.facts) || selectingFor !== null) return Promise.resolve()
    if (running) {
      if (cycle !== generation) again = true
      return running
    }
    stopPoll()
    const started = state.facts
    running = (async () => {
      try {
        do {
          again = false
          await loadOnce()
        } while (again && alive)
      } finally {
        running = null
        if (state.facts !== started) drive()
        else if (polling.value) schedulePoll()
      }
    })()
    return running
  }

  function attemptSucceeded(at: number) {
    const selection = selections.get(at)
    if (selection === undefined || !alive || state.discoveryErrored || state.facts.discoveryAt < at || state.facts.phase !== 'ready' || !grant.value || suspended(state.facts)) return false
    if (refusedOrder > at || (failedAt.get(null) ?? 0) > at) return false
    const current = target.value
    if (!current || !deps.transport) return true
    return (failedAt.get(current) ?? 0) <= selection && (state.facts.runs[current]?.settled ?? 0) > selection
  }
  let gates = 0
  let listedFrom = 0
  let lastDiscoveryStart = 0
  let localStamps = 0
  let deferredOutcome: 'retry' | 'recheck' | null = null
  async function verification(options: { action?: 'retry' | 'recheck', prepare?: () => void }, body: (attempt: number) => Promise<unknown>) {
    if (!alive) return false
    const at = ++issued
    if (state.facts.phase === 'ready') heldView.value ??= { view: reportView.value, building: building.value, target: target.value }
    dispatch({ type: 'verify', at, seal: shownSeal.value, state: read.value.state })
    selectingFor = at
    stopPoll()
    dispatch({ type: 'unstall' })
    options.prepare?.()
    state.rechecking = ++gates > 0
    if (options.action) begin(options.action, null)
    let ok = false
    try {
      await body(at)
      await settle()
      ok = attemptSucceeded(at)
      selections.delete(at)
    } finally {
      if (alive) {
        dispatch({ type: 'verified', at, ok })
        if (state.facts.attempt?.ok !== null) heldView.value = null
        if (selectingFor === at) selected(at)
        selections.delete(at)
        if (ok) {
          blockedRun.value = null
          state.grantRefused = false
          deps.onGrantConfirmed?.(listedFrom)
          clearTimeout(recheckTimer)
          recheckTimer = undefined
          rechecks = 0
        }
        state.rechecking = --gates > 0
      }
    }
    if (options.action && state.rechecking) deferredOutcome = options.action
    else {
      if (options.action) await finish(options.action, { ...settledOutcome(), seal: null })
      if (!state.rechecking && deferredOutcome) {
        const action = deferredOutcome
        deferredOutcome = null
        await finish(action, { ...settledOutcome(), seal: null })
      }
    }
    return ok
  }
  async function retryList() {
    if (state.rechecking || !commit(() => {})) return
    await verification({ action: 'retry', prepare: () => dispatch({ type: 'retry', at: ++issued }) }, async (attempt) => {
      if (await rediscover(attempt) === 'current') await load()
    })
  }
  async function recheck() {
    await verification({ action: 'recheck' }, attempt => rediscover(attempt))
  }

  async function refresh() {
    const range = refreshRange.value
    const cutoff = serverNow()
    if (!commit(() => {})) return
    const current = grant.value
    if (!canRefresh.value || !current || !range || !deps.transport) return
    if (cutoff < range.end) {
      commit(() => { state.clock = cutoff })
      return
    }
    const token = ++refreshToken
    const owned = () => alive && token === refreshToken
    let outcome: Outcome = {}
    invalidate()
    dispatch({ type: 'requesting', token })
    begin('refresh')
    try {
      guard()
      const transport = deps.transport
      const accept = (reportRunId: string, attempt: number) => attempt > state.facts.requestAt && commit(() => {
        invalidate()
        discoverySequence++
        dispatch({ type: 'request', request: { id: reportRunId, cutoff, range, discovered: false, listed: false, replacedBy: null }, at: attempt })
        dispatch({ type: 'requesting', token: 0 })
        if (!yields('refresh')) dispatch({ type: 'event', event: null })
        dispatch({ type: 'notice', notice: null })
      })
      const send = async () => {
        const attempt = ++issued
        const call = boundary(transport.request(args), undefined, true)
        try {
          return { attempt, result: await bounded(call, false) }
        } catch (error) {
          if (error instanceof TimedOut) call.then((late) => {
            if (owns()) disabledBy(late, attempt)
            if (owned() && owns() && late.status === 'requested') accept(late.reportRunId, attempt)
          }, () => {})
          throw error
        }
      }
      const args = { viewerGrantId: current.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff }
      let sent: { attempt: number, result: Awaited<ReturnType<ReportTransport['request']>> }
      try {
        sent = await send()
      } catch (error) {
        if (!(error instanceof TimedOut)) throw error
        guard()
        if (!owned()) return
        await rediscover()
        guard()
        if (!owned() || state.facts.requesting !== token) return
        sent = await send()
      }
      guard()
      const { attempt, result } = sent
      disabledBy(result, attempt)
      if (!owned() || state.facts.requesting !== token || result.status === 'disabled') return
      if (result.status === 'requested') {
        accept(result.reportRunId, attempt)
      } else if (attempt > state.facts.requestAt) {
        const reason = result.reasonCodes[0] ?? result.status
        const unfrozen = reason === 'protocol_not_frozen' && await protocolUnfrozen(range.start)
        if (!owned()) return
        outcome = { notice: unfrozen
          ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
          : { tone: 'warning', title: 'Refresh didn’t start', body: reason === 'protocol_not_frozen' ? 'The report couldn’t start.' : `${reasonText(reason)}.`, recovery: reason === 'protocol_not_frozen' ? 'repeat' : undefined } }
      }
    } catch (error) {
      if (error instanceof Stopped || !owned() || state.facts.requesting !== token || refusalOf(error)) return
      outcome = { notice: { tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed.', recovery: 'repeat' } }
    } finally {
      if (owned() && state.facts.requesting === token) dispatch({ type: 'requesting', token: 0 })
      if (owned()) void finish('refresh', outcome)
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
    dispatch({ type: 'exporting', token })
    begin('export', seal.reportRunId)
    let pending = true
    const done = (outcome: Outcome, check: () => boolean = () => true) => {
      pending = false
      return finish('export', { seal: seal.reportRunId, ...outcome }, check)
    }
    const live = () => at === generation && owns() && settledSeal.value && reportView.value.kind === 'sealed' && reportView.value.manifest.reportRunId === seal.reportRunId
    try {
      const pages = []
      let manifest = null
      let cursor: string | null = null
      let complete = false
      for (let index = 0; index < REPORT_PAGE_LIMIT && !complete; index++) {
        if (!live()) return null
        const order = ++issued
        const call: ReturnType<ReportTransport['download']> = observe(deps.transport.download(seal.reportRunId, cursor), order, seal.reportRunId, (page) => {
          if (page.status !== 'aggregate_page') dispatch({ type: 'refused', seal: seal.reportRunId, at: order })
        })
        const page: Awaited<ReturnType<ReportTransport['download']>> = await bounded(call)
        if (page.status !== 'aggregate_page') {
          if (at === generation && owns()) {
            await done({ notice: { tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}.`, recovery: 'refresh' }, refusal: order })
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
      pending = false
      return {
        filename: `baseline-report-${seal.reportRunId}.json`,
        payload: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages },
        deliverable: live,
        delivered: () => done({ text: 'Aggregate report downloaded.' }, live),
        abandon: () => done({}),
      }
    } catch (error) {
      if (!alive || at !== generation || refusalOf(error)) return null
      await done({ notice: { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' } })
      return null
    } finally {
      if (alive && state.facts.exporting === token) dispatch({ type: 'exporting', token: 0 })
      if (pending) void done({})
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const current = reportView.value
    if (current.kind !== 'sealed' || !settledSeal.value || !owns()) return false
    const { reportRunId, query, provenance } = current.manifest
    const at = generation
    const live = () => at === generation && owns() && settledSeal.value && reportView.value.kind === 'sealed' && reportView.value.manifest.reportRunId === reportRunId
    begin('copy', reportRunId)
    try {
      await write(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    } catch {
      await finish('copy', { text: 'Couldn’t copy the report reference.', seal: reportRunId }, live)
      return false
    }
    if (!live()) {
      await finish('copy', {})
      return false
    }
    await finish('copy', { text: `Copied report reference ${shortDigest(provenance.inputDigest)}.`, seal: reportRunId }, live)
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
    if (!alive || authority.principal !== principal || credentialOf(authority) === credentialOf(credential) || !commit(() => {})) return
    observeServerTime(authority.issuedAt)
    credential = authority
    syncToken()
    armExpiry()
    void verification({}, async (attempt) => {
      if (await rediscover(attempt) === 'current' && alive) await load()
    })
  }

  const session = {
    id: ++sequence,
    principal,
    state,
    get alive() { return alive },
    get credential() { return credentialOf(credential) },
    get activeTimers() { return [expiryTimer, pollTimer, openingTimer, recheckTimer].filter(timer => timer !== undefined).length },
    get reading() { return running !== null },
    get busy() { return running !== null || activeDiscovery !== 0 || state.requesting || replacedRead !== null },
    get polling() { return pollTimer !== undefined },
    get blocked() { return blockedRun.value !== null && blockedRun.value === target.value },
    get recheckScheduled() { return recheckTimer !== undefined },
    get outcomeOpen() { return refreshOutcomeOpen.value },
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
    refusedElsewhere,
    select,
    announce,
    renew,
    destroy,
  }
  return session
}
export type ReportSession = ReturnType<typeof createReportSession>
