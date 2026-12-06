import { computed, effectScope, nextTick, shallowReactive, watch, type ComputedRef } from 'vue'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import {
  ANNOUNCEMENTS, BANNER_TITLES, formatDateTime, reasonText, shortDigest,
  type PlaceholderKind, type ReadyView, type ReportCell, type ReportDiscovery, type ReportTransport, type RunSummary, type SealedManifest,
} from './model'
import { reportPageLimit } from './reportPages'
import type { ReportAuthority } from './useReportViewer'
import type { ReportErrorCode } from '~~/convex/lib/learnV2MeasurementReportAudit'

export type ReportView =
  | { kind: 'loading' }
  | { kind: 'denied' }
  | { kind: 'error' }
  | { kind: 'sealed', manifest: SealedManifest, cells: ReportCell[], fallback: boolean, latestUnavailable: boolean, latestUnconfirmed: boolean }
  | { kind: 'placeholder', placeholder: PlaceholderKind, run: RunSummary | null }

export type SessionPhase = 'discovering' | 'ready' | 'no_grant' | 'failed'
export type SessionEnd = 'authority' | 'unauthorized' | 'suspended' | 'denied' | 'invalidated' | 'closed'
export type RefreshNotice = { tone: 'warning' | 'destructive', title: string, body: string, recovery?: 'refresh' | 'repeat' }
type ReportAction = 'copy' | 'export' | 'refresh' | 'retry'
type Scoped = { view: string | null, action: ReportAction | null }
export type ReportNotice = RefreshNotice & Scoped
export type ReportEvent = { text: string } & Scoped
type RunId = RunSummary['reportRunId']
type Outcome = { text?: string, notice?: RefreshNotice }

export type ReportSessionDeps = {
  authority: ReportAuthority
  discover: () => Promise<ReportDiscovery>
  transport: ReportTransport | null
  owns: (principal: string) => boolean
  current?: () => ReportAuthority | null
  stamp: () => number
  onEnd: (session: ReportSession, reason: SessionEnd) => void
  onNoGrant?: () => void
  onRefused?: (reason: 'denied' | 'unauthorized') => number
  onConfirmed?: (startedAt: number) => void
}

export const POLL_MS = 15_000
export const STALL_AFTER = 5
export const READ_DEADLINE_MS = 20_000
const MAX_TIMER = 2_147_483_647
const REFUSALS: Partial<Record<ReportErrorCode, 'denied' | 'unauthorized'>> = {
  report_access_denied: 'denied', report_unauthenticated: 'unauthorized', report_account_deletion: 'unauthorized',
}
export function refusalOf(error: unknown): 'denied' | 'unauthorized' | null {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code
  return typeof code === 'string' && Object.hasOwn(REFUSALS, code) ? REFUSALS[code as ReportErrorCode]! : null
}
export function isCursorRestart(error: unknown): boolean {
  return (error as { data?: { code?: unknown } } | null)?.data?.code === 'report_cursor_restart'
}
export const credentialOf = (authority: ReportAuthority) => `${authority.principal}|${authority.expiresAt}|${authority.issuedAt ?? ''}`

class Superseded extends Error {}
class TimedOut extends Error {}
let sequence = 0

export function createReportSession(deps: ReportSessionDeps) {
  const principal = deps.authority.principal
  const scope = effectScope(true)
  const state = shallowReactive({
    phase: 'discovering' as SessionPhase,
    result: null as ReadyView | null,
    cells: null as ReportCell[] | null,
    unconfirmed: false,
    loading: false,
    expired: false,
    requesting: false,
    exporting: false,
    refresh: null as RunId | null,
    selected: null as string | null,
    notice: null as ReportNotice | null,
    event: null as ReportEvent | null,
    grantExpiresAt: null as number | null,
  })
  let alive = true
  let credential = deps.authority
  let anchor: { at: number, mono: number } | null = null
  let issued = 0
  let startedAt = 0
  let failures = 0
  let refusedSeal: string | null = null
  let refreshes = 0
  let exports = 0
  let staleGrant = false
  let ownRefusal: number | null = null
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  let openingTimer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | null = null

  const serverNow = () => anchor ? Math.floor(anchor.at + (performance.now() - anchor.mono)) : null
  const owns = () => alive && deps.owns(principal)

  async function bounded<T>(call: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimedOut()), READ_DEADLINE_MS) })
    try { return await Promise.race([call, deadline]) }
    finally { clearTimeout(timer) }
  }
  function guarded<T>(call: Promise<T>, source: { seal?: string, discovery?: boolean } = {}): Promise<T> {
    call.catch((error: unknown) => {
      const reason = refusalOf(error)
      if (reason && deps.owns(principal)) refuse(reason, source)
    })
    return call
  }

  const derived = scope.run(() => {
    const result = computed(() => state.phase === 'ready' && !state.expired ? state.result : null)
    const view = computed<ReportView>(() => {
      const current = result.value
      if (!current) return { kind: 'loading' }
      const { view: decided } = current
      if (current.report && decided.kind === 'sealed') {
        if (!state.cells) return state.unconfirmed ? { kind: 'error' } : { kind: 'loading' }
        return {
          kind: 'sealed', manifest: current.report.manifest, cells: state.cells, fallback: decided.fallback,
          latestUnavailable: decided.latestUnavailable && !state.unconfirmed, latestUnconfirmed: decided.latestUnconfirmed || state.unconfirmed,
        }
      }
      if (state.unconfirmed || decided.kind !== 'placeholder') return { kind: 'error' }
      return { kind: 'placeholder', placeholder: decided.placeholder, run: current.run }
    })
    const building = computed(() => result.value?.building ?? null)
    const viewKey = computed(() => {
      const value = view.value
      const build = building.value?.reportRunId ?? ''
      if (value.kind === 'sealed') return `sealed:${value.manifest.reportRunId}:${value.latestUnconfirmed ? 'unconfirmed' : value.latestUnavailable ? 'unavailable' : 'current'}:${build}`
      return value.kind === 'placeholder' ? `placeholder:${value.placeholder}:${build}` : value.kind
    })
    const settled = computed(() => !!result.value && !state.unconfirmed && !state.loading)
    const canRefresh = computed(() => settled.value && !state.requesting && !state.refresh && result.value!.refresh.enabled && view.value.kind !== 'loading')
    const canExport = computed(() => settled.value && !state.requesting && !state.exporting && result.value!.exportable && view.value.kind === 'sealed')
    const refreshBlock = computed<string | null>(() => {
      const current = result.value
      if (!current) return 'Refresh needs a viewer grant.'
      const { block, range } = current.refresh
      if (block === 'protocol') return 'Nothing to refresh until the protocol is frozen.'
      if (block === 'list_incomplete') return 'Refresh waits until the report list is read in full.'
      if (block === 'opens_after' && range) return `Refresh opens after ${formatDateTime(range.start)}.`
      if (block === 'enrollment_open' && range) return `Refresh opens after enrollment ends on ${new Date(range.end).toISOString().slice(0, 10)}.`
      if (block === 'before_frozen') return 'Nothing to refresh: this enrollment range ends before the protocol was frozen.'
      return null
    })
    watch(viewKey, (key) => {
      if (state.notice && state.notice.view !== key) state.notice = null
      if (state.event?.text && state.event.view !== key) state.event = null
    })
    const notice = computed(() => state.notice && state.notice.view === viewKey.value ? state.notice : null)
    const visibleEvent = computed(() => {
      const value = state.event
      return value && (!value.text || value.view === viewKey.value) ? value : null
    })
    const announcement = computed(() => {
      if (visibleEvent.value) return visibleEvent.value.text
      const key = !state.unconfirmed && !state.loading ? result.value?.announcement : null
      return key ? ANNOUNCEMENTS[key] : ''
    })
    return { result, view, viewKey, building, canRefresh, canExport, refreshBlock, notice, visibleEvent, announcement }
  })!
  const { result, view, viewKey, building, canRefresh, canExport, refreshBlock, notice, visibleEvent, announcement } = derived

  function stopTimers() {
    clearTimeout(pollTimer)
    clearTimeout(deadlineTimer)
    clearTimeout(openingTimer)
    pollTimer = deadlineTimer = openingTimer = undefined
  }
  function at(serverTime: number | null, run: () => void) {
    const now = serverNow()
    if (serverTime === null || now === null) return undefined
    return setTimeout(run, Math.min(Math.max(serverTime - now, 0), MAX_TIMER))
  }
  function schedule() {
    stopTimers()
    if (!alive || state.phase !== 'ready' || state.expired) return
    const current = state.result
    const deadline = Math.min(state.grantExpiresAt ?? Infinity, credential.expiresAt)
    if (Number.isFinite(deadline)) deadlineTimer = at(deadline, () => { void verify() })
    if (!current) return
    const stranded = state.unconfirmed && state.refresh !== null && current.view.kind !== 'error'
    if ((current.poll || stranded) && failures < STALL_AFTER) pollTimer = setTimeout(() => { void load() }, POLL_MS)
    openingTimer = at(current.refresh.opensAt, () => { void load() })
  }

  async function readRest(report: NonNullable<ReadyView['report']>, order: number): Promise<ReportCell[] | 'refused' | 'restart'> {
    const cells = [...report.cells]
    let cursor = report.cursor
    for (let page = 0; cursor !== null; page++) {
      if (order !== issued) throw new Superseded()
      if (page >= reportPageLimit()) throw new Error('Report pages did not finish')
      let next: Awaited<ReturnType<ReportTransport['readCells']>>
      try {
        next = await bounded(guarded(deps.transport!.readCells(report.manifest.reportRunId, cursor), { seal: report.manifest.reportRunId }))
      } catch (error) {
        if (isCursorRestart(error)) return 'restart'
        throw error
      }
      if ('status' in next) return 'refused'
      cells.push(...next.cells)
      cursor = next.isDone ? null : next.cursor
    }
    return cells
  }

  type Fetched = { value: ReadyView | null, cells: ReportCell[] | null, grantExpiresAt: number | null, received: number, queried: RunId | null }
  async function fetchView(order: number, cursorRestarted = false): Promise<Fetched | 'no_grant'> {
    if (!deps.transport) {
      const found = await bounded(guarded(deps.discover(), { discovery: true }))
      const received = performance.now()
      if (order !== issued) throw new Superseded()
      const listedAt = found.serverTime ?? Date.now()
      const grant = found.status === 'available' ? found.grants.find(entry => entry.expiresAt > listedAt) : undefined
      if (!grant) return 'no_grant'
      anchor = { at: listedAt, mono: received }
      return { value: null, cells: null, grantExpiresAt: grant.expiresAt, received, queried: null }
    }
    const queried = state.refresh
    const value = await bounded(guarded(deps.transport.view(queried), { discovery: true }))
    const received = performance.now()
    if (order !== issued) throw new Superseded()
    if (value.status !== 'ready') return 'no_grant'
    let cells = value.report?.cells ?? null
    if (value.report?.cursor) {
      const rest = await readRest(value.report, order)
      if (order !== issued) throw new Superseded()
      if (rest === 'refused') {
        if (!firstRefusal(value.report.manifest.reportRunId)) throw new Error('Report page refused again')
        return fetchView(order, cursorRestarted)
      }
      if (rest === 'restart') {
        if (cursorRestarted) throw new Error('Report continuation rejected again')
        return fetchView(order, true)
      }
      cells = rest
    }
    return { value, cells, grantExpiresAt: value.grant.expiresAt, received, queried }
  }

  function load(action: ReportAction | null = null): Promise<void> {
    if (!alive) return Promise.resolve()
    if (!deps.owns(principal)) {
      destroy('authority')
      return Promise.resolve()
    }
    const order = ++issued
    startedAt = deps.stamp()
    const stamp = startedAt
    state.loading = true
    clearTimeout(pollTimer)
    pollTimer = undefined
    const attempt = (async () => {
      try {
        const fetched = await fetchView(order)
        if (order !== issued) return
        if (!owns()) { if (alive && !deps.owns(principal)) destroy('authority'); return }
        if (fetched === 'no_grant') {
          const lost = state.phase === 'ready'
          cancelExport()
          if (action) clearPending(action)
          state.phase = 'no_grant'
          state.result = null
          state.cells = null
          stopTimers()
          if (lost) deps.onNoGrant?.()
          return
        }
        anchor = fetched.value ? { at: fetched.value.serverTime, mono: fetched.received } : anchor
        const now = serverNow()
        if (now !== null && fetched.grantExpiresAt !== null && fetched.grantExpiresAt <= now) {
          if (!staleGrant) {
            staleGrant = true
            return resetForRecovery()
          }
          stopTimers()
          cancelExport()
          if (action) clearPending(action)
          Object.assign(state, { phase: 'failed', result: null, cells: null })
          return
        }
        staleGrant = false
        const previous = viewKey.value
        if (state.result?.report?.manifest.reportRunId !== fetched.value?.report?.manifest.reportRunId) cancelExport()
        state.result = fetched.value
        state.cells = fetched.cells
        state.grantExpiresAt = fetched.grantExpiresAt
        state.unconfirmed = false
        state.phase = 'ready'
        failures = 0
        refusedSeal = null
        deps.onConfirmed?.(stamp)
        if (expire()) return
        state.expired = false
        if (fetched.value?.outcome !== 'open' && state.refresh === fetched.queried) state.refresh = null
        if (previous !== viewKey.value && state.notice) state.notice = null
      } catch (error) {
        if (error instanceof Superseded || order !== issued || !owns() || refusalOf(error)) return
        failures++
        if (state.phase === 'ready') state.unconfirmed = true
        else state.phase = 'failed'
      } finally {
        if (order === issued && alive) {
          state.loading = false
          schedule()
        }
      }
      if (action) await finish(action, () => order === issued ? settledOutcome() : {})
    })()
    running = attempt
    return attempt.finally(() => { if (running === attempt) running = null })
  }

  function firstRefusal(seal: string) {
    if (refusedSeal === seal) return false
    refusedSeal = seal
    return true
  }
  function refuse(reason: 'denied' | 'unauthorized', { seal, discovery }: { seal?: string, discovery?: boolean }) {
    ownRefusal = deps.onRefused?.(reason) ?? null
    if (!alive) return
    if (reason === 'unauthorized') return destroy('unauthorized')
    if (discovery) return destroy('denied')
    if (seal && !firstRefusal(seal)) {
      issued++
      stopTimers()
      cancelExport()
      cancelRefresh()
      Object.assign(state, { phase: 'failed', result: null, cells: null, loading: false, notice: null, event: null, selected: null })
      return
    }
    resetForRecovery()
  }
  function clearPending(action: ReportAction) {
    if (state.event?.action === action && !state.event.text) state.event = null
  }
  function cancelExport() {
    exports++
    state.exporting = false
    clearPending('export')
  }
  function cancelRefresh() {
    refreshes++
    state.requesting = false
    clearPending('refresh')
  }
  function resetForRecovery() {
    stopTimers()
    cancelExport()
    cancelRefresh()
    Object.assign(state, { phase: 'discovering', result: null, cells: null, unconfirmed: false, notice: null, event: null, selected: null })
    void load()
  }
  function refusedElsewhere(at: number, reason: 'denied' | 'unauthorized') {
    if (!owns()) return
    if (reason === 'unauthorized') return destroy('unauthorized')
    if (at === ownRefusal || state.phase === 'failed') return
    if (state.phase === 'discovering' && state.loading && startedAt > at) return
    resetForRecovery()
  }

  function scoped(action: ReportAction | null): Scoped {
    return { view: viewKey.value, action }
  }
  function begin(action: ReportAction) {
    if (state.notice?.action === action) state.notice = null
    state.event = { text: '', ...scoped(action) }
  }
  async function finish(action: ReportAction, settle: Outcome | (() => Outcome), guard: () => boolean = () => true) {
    await nextTick()
    if (!owns() || !guard()) return
    const outcome = typeof settle === 'function' ? settle() : settle
    if (outcome.notice) state.notice = { ...outcome.notice, ...scoped(action) }
    const text = outcome.text ?? outcome.notice?.title
    if (text) state.event = { text, ...scoped(action) }
    else clearPending(action)
  }
  function settledOutcome(): Outcome {
    const current = view.value
    const key = !state.unconfirmed && !state.loading ? result.value?.announcement : null
    const spoken = key ? ANNOUNCEMENTS[key] : null
    if (current.kind === 'error') return { text: BANNER_TITLES.error }
    if (current.kind === 'sealed' && current.latestUnconfirmed) return { text: BANNER_TITLES.latestUnconfirmed }
    if (current.kind === 'placeholder' && current.placeholder === 'list_incomplete') return { text: BANNER_TITLES.listIncomplete }
    if (spoken) return { text: spoken }
    if (building.value) return { text: BANNER_TITLES.building }
    if (current.kind === 'sealed') return { text: current.latestUnavailable ? BANNER_TITLES.latestUnavailable : BANNER_TITLES.checked }
    if (current.kind === 'placeholder') {
      return { text: { building: BANNER_TITLES.building, protocol_not_frozen: BANNER_TITLES.protocol, failed: BANNER_TITLES.failed,
        no_report: BANNER_TITLES.noReport, list_incomplete: BANNER_TITLES.listIncomplete }[current.placeholder] }
    }
    return {}
  }

  async function start() {
    await load()
  }
  async function retryList() {
    if (state.loading || !owns()) return
    failures = 0
    state.notice = null
    begin('retry')
    await load('retry')
  }

  async function refresh() {
    const current = result.value
    const range = current?.refresh.range
    const cutoff = serverNow()
    if (!current || !range || cutoff === null || !canRefresh.value || !deps.transport) return
    if (cutoff < range.end) return void load()
    cancelExport()
    const requestId = ++refreshes
    state.requesting = true
    begin('refresh')
    let outcome: { notice?: RefreshNotice } = {}
    try {
      const response = await bounded(guarded(deps.transport.request({
        viewerGrantId: current.grant.viewerGrantId, idempotencyKey: `baseline-refresh-${crypto.randomUUID()}`,
        enrollmentStartAt: range.start, enrollmentEndAt: range.end, cutoff,
      })))
      if (!owns() || requestId !== refreshes) return
      if (response.status === 'disabled') return resetForRecovery()
      if (response.status === 'requested') {
        state.refresh = response.reportRunId
        state.requesting = false
        await load()
        return
      }
      const reason = response.reasonCodes[0] ?? response.status
      if (reason === 'protocol_not_frozen') await load()
      if (!owns() || requestId !== refreshes) return
      const unfrozen = reason === 'protocol_not_frozen' && (state.result?.grant.enrollableFrom ?? Infinity) > range.start
      outcome = { notice: unfrozen
        ? { tone: 'warning', title: 'Refresh didn’t start: the protocol isn’t frozen', body: 'The owner has to freeze the baseline protocol in #362 before a new report can be built.' }
        : { tone: 'warning', title: 'Refresh didn’t start', body: reason === 'protocol_not_frozen' ? 'The report couldn’t start.' : `${reasonText(reason)}.`, recovery: reason === 'protocol_not_frozen' ? 'repeat' : undefined } }
    } catch (error) {
      if (refusalOf(error) || !owns() || requestId !== refreshes) return
      outcome = { notice: { tone: 'destructive', title: 'Refresh didn’t start', body: 'The request failed.', recovery: 'repeat' } }
      void load()
    } finally {
      if (alive && requestId === refreshes) {
        state.requesting = false
        if (owns()) await finish('refresh', outcome, () => requestId === refreshes && !state.expired)
      }
    }
  }

  async function collectExport() {
    const current = view.value
    if (current.kind !== 'sealed' || !canExport.value || !deps.transport) return null
    const seal = current.manifest
    const exportId = ++exports
    state.exporting = true
    begin('export')
    let pending = true
    const unexpired = () => {
      const now = serverNow()
      return now !== null && !state.expired && now < credential.expiresAt && (state.grantExpiresAt === null || now < state.grantExpiresAt)
    }
    const active = () => owns() && exportId === exports && !state.expired && state.result?.report?.manifest.reportRunId === seal.reportRunId
    const live = () => active() && view.value.kind === 'sealed' && view.value.manifest.reportRunId === seal.reportRunId && !!result.value?.exportable
      && !state.loading && !state.requesting && unexpired()
    const done = (outcome: Outcome | (() => Outcome)) => {
      pending = false
      return finish('export', outcome, active)
    }
    try {
      const readExportPages = async () => {
        const pages = []
        let manifest = null
        let cursor: string | null = null
        let complete = false
        for (let index = 0; index < reportPageLimit() && !complete; index++) {
          if (!live()) return { kind: 'cancelled' as const }
          let page: Awaited<ReturnType<ReportTransport['download']>>
          try {
            page = await bounded(guarded(deps.transport!.download(seal.reportRunId, cursor)))
          } catch (error) {
            if (cursor !== null && isCursorRestart(error)) return { kind: 'restart' as const, error }
            throw error
          }
          if (page.status !== 'aggregate_page') {
            if (!active()) return { kind: 'cancelled' as const }
            await done({ notice: { tone: 'warning', title: 'Export stopped', body: `${reasonText(page.reasonCodes[0] ?? page.status)}.`, recovery: 'refresh' } })
            if (active()) void load()
            return { kind: 'cancelled' as const }
          }
          if (!live()) return { kind: 'cancelled' as const }
          manifest = page.manifest
          pages.push(page.page)
          complete = page.page.isDone
          cursor = page.page.cursor
        }
        if (!complete) throw new Error('Export pages did not finish')
        return { kind: 'complete' as const, manifest, pages }
      }
      let collected = await readExportPages()
      if (collected.kind === 'restart') collected = await readExportPages()
      if (collected.kind === 'restart') throw collected.error
      if (collected.kind === 'cancelled') return null
      const { manifest, pages } = collected
      pending = false
      return {
        filename: `baseline-report-${seal.reportRunId}.json`,
        payload: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_export' as const, manifest, pages },
        deliverable: live,
        delivered: () => done(() => live() ? { text: 'Aggregate report downloaded.' } : {}),
        abandon: () => done({}),
      }
    } catch (error) {
      if (!active() || refusalOf(error)) return null
      await done({ notice: { tone: 'destructive', title: 'Export failed', body: 'Nothing was downloaded.' } })
      return null
    } finally {
      if (alive && exportId === exports) {
        state.exporting = false
        if (pending) void done({})
      }
    }
  }

  async function copyReference(write: (text: string) => Promise<void>) {
    const current = view.value
    if (current.kind !== 'sealed' || !canExport.value || !owns()) return false
    const { reportRunId, query, provenance } = current.manifest
    const live = () => owns() && view.value.kind === 'sealed' && view.value.manifest.reportRunId === reportRunId
    begin('copy')
    try {
      await write(`Report ${reportRunId} · cutoff ${new Date(query.cutoff).toISOString()} · input ${provenance.inputDigest}`)
    } catch {
      await finish('copy', live() ? { text: 'Couldn’t copy the report reference.' } : {})
      return false
    }
    if (!live()) {
      await finish('copy', {})
      return false
    }
    await finish('copy', { text: `Copied report reference ${shortDigest(provenance.inputDigest)}.` })
    return true
  }

  function expire() {
    const now = serverNow()
    if (now === null || credential.expiresAt > now) return false
    issued++
    state.expired = true
    state.loading = false
    cancelExport()
    cancelRefresh()
    stopTimers()
    return true
  }
  function verify() {
    if (!alive) return
    if (!deps.owns(principal)) return destroy('authority')
    const live = deps.current?.()
    if (live && live.principal === principal && credentialOf(live) !== credentialOf(credential)) return renew(live)
    if (state.phase !== 'ready' || expire()) return
    const now = serverNow()
    if (now !== null && state.grantExpiresAt !== null && state.grantExpiresAt <= now) resetForRecovery()
    else schedule()
  }
  function renew(authority: ReportAuthority) {
    if (!owns() || authority.principal !== principal || credentialOf(authority) === credentialOf(credential)) return
    credential = authority
    if (expire()) return
    if (!state.expired) return void load()
    state.expired = false
    resetForRecovery()
  }
  function select(id: string | null) {
    if (alive) state.selected = id
  }
  function announce(message: string) {
    if (owns()) state.event = { text: message, ...scoped(null) }
  }

  function destroy(reason: SessionEnd) {
    if (!alive) return
    alive = false
    issued++
    stopTimers()
    scope.stop()
    Object.assign(state, { phase: 'discovering', result: null, cells: null, selected: null, notice: null, event: null, loading: false, requesting: false, exporting: false })
    deps.onEnd(session, reason)
  }

  const session = {
    id: ++sequence,
    principal,
    state,
    get alive() { return alive },
    get credential() { return credentialOf(credential) },
    get startedAt() { return startedAt },
    get reading() { return running !== null },
    get polling() { return pollTimer !== undefined },
    get activeTimers() { return [pollTimer, deadlineTimer, openingTimer].filter(timer => timer !== undefined).length },
    get outcomeOpen() { return state.refresh !== null },
    view: view as ComputedRef<ReportView>,
    building,
    announcement,
    notice,
    visibleEvent,
    canRefresh,
    canExport,
    refreshBlock,
    refreshRange: computed(() => result.value?.refresh.range ?? null),
    grant: computed(() => result.value?.grant ?? null),
    start,
    load,
    refresh,
    retryList,
    collectExport,
    copyReference,
    verify,
    renew,
    refusedElsewhere,
    select,
    announce,
    destroy,
  }
  return session
}
export type ReportSession = ReturnType<typeof createReportSession>
