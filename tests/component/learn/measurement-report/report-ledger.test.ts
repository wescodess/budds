// Limits: one account and one grant; no clock, expiry, discovery-level shutdown or authority refusals, which named regressions in baseline-report.test.ts cover.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, shallowRef, watch } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { formatDateTime, type ReportTransport } from '~/components/learn/measurement-report/model'
import { POLL_MS, READ_DEADLINE_MS } from '~/components/learn/measurement-report/reportSession'
import { withdrawalPending } from '~/components/learn/measurement-report/reportFacts'
import type { ReportSession } from '~/components/learn/measurement-report/reportSession'
import { useReportSessions } from '~/components/learn/measurement-report/useReportSessions'
import type { LearnV2Report, LearnV2ReportCells, LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, failedReceipt, sealedManifest, unavailableManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'

const SEEDS = 256
const STEPS = 40
const SEED_TIMEOUT_MS = 90_000
const SAYS = {
  'The report didn’t load': 'baseline-banner-error',
  'The latest report’s status couldn’t be confirmed': 'baseline-banner-latest-unconfirmed',
  'The report list couldn’t be read completely': 'baseline-banner-list-incomplete',
  'This report isn’t available': 'baseline-banner-failed',
  'No report yet': 'baseline-banner-no-report',
  'Building a new report': 'baseline-banner-building',
}
const TERMINAL = ['baseline-banner-failed', 'baseline-banner-latest-unavailable', 'baseline-banner-protocol']
const WARNINGS = ['baseline-banner-error', 'baseline-banner-list-incomplete', 'baseline-banner-latest-unconfirmed', 'baseline-banner-latest-unavailable', 'baseline-banner-failed', 'baseline-banner-protocol', 'baseline-banner-no-report']
const OUTCOMES = ['The new report sealed and is now shown.', 'The refresh didn’t finish.', 'A newer report replaced this refresh.']
const READS_PER_STEP = 10
const ACTIONS = [
  'list_gap', 'seal_run', 'fail_run', 'withdraw_run', 'refuse_pages', 'new_run', 'refresh', 'poll', 'retry', 'export', 'release', 'release_late', 'fail_next', 'hold_next', 'deadline',
  'overlap_listing', 'export_during_read', 'flicker', 'refused_export_fallback', 'retry_suspended', 'list_gap_run', 'refresh_denied', 'renew_fail_read', 'renew_fail_exact', 'deny_in_retry', 'deny_any', 'revoke_run', 'refuse_superseded',
] as const
const ENDING = ['report_access_denied', 'report_account_deletion', 'report_unauthenticated'] as const
const TRANSITIONS = [
  'own_seal_shown', 'fallback_shown', 'refused_seal_hidden', 'terminal_ended_build', 'late_fact_applied', 'export_delivered', 'export_refused', 'retry_offered', 'build_gated_refresh', 'recovery_offered', 'failed_exact_unconfirmed', 'pending_kept_restriction', 'pending_kept_seal', 'failed_read_failed_attempt', 'read_after_pick', 'reads_after_discovery', 'refusal_failed_attempt', 'banner_names_fallback', 'own_pages_after_exact', 'changed_target_held_unconfirmed', 'settled_shows_selected', 'error_announces_itself', 'incomplete_offers_retry', 'withdrawal_gates_actions', 'outcome_closes', 'incomplete_silent', 'open_keeps_polling', 'denial_hides_report', 'own_seal_announces_sealed', 'recheck_in_epoch', 'revoked_run_closed', 'superseded_refusal_hidden',
] as const
type Action = typeof ACTIONS[number]
type Life = 'building' | 'sealed' | 'failed'
type Page = Exclude<LearnV2ReportCells, { status: string }>
type Kind = 'discover' | 'ordinary' | 'exact' | 'cells' | 'request' | 'download'
type Fault = Kind | 'last_page'
const FAULTY: Fault[] = ['discover', 'ordinary', 'exact', 'exact', 'cells', 'last_page', 'last_page', 'request', 'download']
type Entry = {
  tick: number, at: number, kind: Kind, run: string, attempt: number, last: boolean, key: string, value: unknown
  done: boolean, ok: boolean, code?: string, deliveredTick: number, superseded?: boolean, settle: (ok: boolean, code?: string) => void
}

const effective = new Set<Action>()
const SUPERSEDABLE = ['discover', 'ordinary', 'exact', 'cells', 'request', 'download'] as const
const supersededKinds = new Set<typeof SUPERSEDABLE[number]>()
let elapsed = 0
function advance(ms: number) {
  elapsed += ms
  return vi.advanceTimersByTimeAsync(ms)
}
const reached = new Set<typeof TRANSITIONS[number]>()
const FULL = admission('published', 'not_admitted', 'not_admitted')
const BUILDING = unavailableManifest('building', ['report_building'])
const FAILED = failedReceipt()
const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])
const RETRIES = ['baseline-error-retry', 'baseline-list-retry', 'baseline-unconfirmed-retry', 'baseline-recover-retry']
const PAGES = cellPages('run_0', SCENARIOS.partial())
const seals = new Map<string, Extract<LearnV2Report, { status: 'sealed' }>>()
const cutoffOf = (id: string) => FIXTURE_NOW - (100 - Number(id.slice(4))) * 60_000
function sealOf(id: string) {
  const cached = seals.get(id) ?? sealedManifest(id, { populationAdmission: FULL, cutoff: cutoffOf(id) }) as Extract<LearnV2Report, { status: 'sealed' }>
  seals.set(id, cached)
  return cached
}
function mulberry32(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6D2B79F5) >>> 0
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

function createServer() {
  const runs = new Map<string, Life>([['run_0', 'sealed']])
  const refusing = new Set<string>()
  const revoked = new Set<string>()
  const accepted = new Map<string, string>()
  const ids = () => [...runs.keys()]
  let gap = false
  let partial = false
  const create = () => {
    const id = `run_${runs.size}`
    runs.set(id, 'building')
    return id
  }
  const receipt = (id: string): LearnV2Report => runs.get(id) === 'building' ? BUILDING : FAILED
  return {
    runs, refusing, revoked, create, flickering: false,
    toggleGap: () => { gap = !gap },
    togglePartial: () => { partial = !partial },
    exact: (id: string): LearnV2Report => runs.get(id) === 'sealed' ? sealOf(id) : receipt(id),
    ordinary(id: string): LearnV2Report {
      const candidates = ids().slice(0, ids().indexOf(id) + 1).reverse()
      const readable = candidates.find(candidate => runs.get(candidate) === 'sealed' && !refusing.has(candidate))
      return readable ? sealOf(readable) : receipt(id)
    },
    page(id: string, index: number, attempt: number): Page | LearnV2Report {
      if (runs.get(id) !== 'sealed' || refusing.has(id)) return FAILED
      const page = PAGES[index]!
      return { ...page, reportRunId: id as never, cursor: page.isDone ? null : `${index + 1}#${attempt}` }
    },
    discover(): LearnV2ReportDiscovery {
      const latest = ids().at(-1)!
      const listed = gap ? { ...discovery(), isComplete: false } : discovery({ reportRunId: latest, cutoff: cutoffOf(latest) })
      return !gap && partial ? { ...listed, isComplete: false } : listed
    },
    request(key: string) {
      const id = accepted.get(key) ?? create()
      accepted.set(key, id)
      return { version: 'learn-v2.measurement-report.v3' as const, status: 'requested' as const, reportRunId: id }
    },
  }
}

function createLedger() {
  const entries: Entry[] = []
  const held: Entry[] = []
  const frozen: Entry[] = []
  let tick = 0
  let budget = { reads: 0, label: '' }
  let exceeded: string | null = null
  type Mode = 'hold' | 'fail' | 'deny'
  const plan = new Map<Fault, Mode>()
  const queued = new Map<Fault, (Mode | null)[]>()
  return {
    entries, held,
    get exceeded() { return exceeded },
    step(label: string) { budget = { reads: 0, label } },
    arm: (fault: Fault, mode: 'hold' | 'fail' | 'deny') => { plan.set(fault, mode) },
    queue: (fault: Fault, modes: (Mode | null)[]) => { queued.set(fault, [...modes]) },
    disarm: () => { plan.clear(); queued.clear() },
    quiet: () => entries.every(entry => entry.done),
    call<T>(kind: Kind, value: T, detail: Partial<Pick<Entry, 'run' | 'attempt' | 'last' | 'key'>> = {}, forced?: 'deny') {
      return new Promise<T>((resolve, reject) => {
        const entry: Entry = {
          tick: ++tick, at: elapsed, kind, run: '', attempt: 0, last: false, key: '', ...detail, value, done: false, ok: false, deliveredTick: 0,
          settle(ok, code = 'report_operational_failure') {
            if (entry.done) return
            Object.assign(entry, { done: true, ok, code: ok ? undefined : code, deliveredTick: ++tick })
            if (ok) resolve(value)
            else reject(Object.assign(new ConvexError({ code }), { message: 'Server Error' }))
          },
        }
        entries.push(entry)
        if (kind === 'ordinary' || kind === 'exact') budget.reads++
        if (!exceeded && budget.reads > READS_PER_STEP) exceeded = `${budget.label}: ${budget.reads} manifest reads`
        if (exceeded) {
          frozen.push(entry)
          return
        }
        if (forced) {
          queueMicrotask(() => entry.settle(false, 'report_access_denied'))
          return
        }
        const fault = kind === 'cells' && detail.last ? 'last_page' : kind
        const pending = queued.get(fault)
        const mode = pending?.length ? pending.shift() ?? undefined : plan.get(fault)
        if (!pending?.length) queued.delete(fault)
        plan.delete(fault)
        if (mode === 'hold' || mode === 'fail') effective.add(mode === 'hold' ? 'hold_next' : 'fail_next')
        if (mode === 'hold') held.push(entry)
        else if (mode === 'deny') queueMicrotask(() => entry.settle(false, 'report_access_denied'))
        else queueMicrotask(() => entry.settle(mode !== 'fail'))
      })
    },
  }
}

function createModel(entries: Entry[]) {
  const status = (entry: Entry) => (entry.value as { status?: string }).status
  const refusal = (entry: Entry) => entry.ok && (entry.kind === 'cells' || entry.kind === 'download') && status(entry) === 'failed'
  const refusedAt = (seal: string) => Math.max(0, ...entries.filter(entry => (refusal(entry) || (entry.done && entry.code === 'report_access_denied')) && entry.run === seal)
    .map(entry => entry.code === 'report_access_denied' ? entry.deliveredTick : entry.tick))
  const verifiedAt = (seal: string) => Math.max(0, ...entries.filter(entry => entry.kind === 'cells' && entry.run === seal && entry.last && entry.ok && !refusal(entry))
    .map(entry => entries.find(first => first.kind === 'cells' && first.attempt === entry.attempt)!.tick))
  const usable = (seal: string) => verifiedAt(seal) > refusedAt(seal)
  const known = (entry: Entry) => entry.ok && status(entry) !== 'disabled'
  const newest = (run: string, kind: Kind) => entries.filter(entry => known(entry) && entry.kind === kind && entry.run === run).at(-1)
  const terminal = (entry: Entry | undefined) => !!entry && status(entry) === 'failed'
  const sealedExactAt = (run: string) => Math.max(0, ...entries.filter(entry => known(entry) && entry.kind === 'exact' && entry.run === run && status(entry) === 'sealed').map(entry => entry.tick))
  const selectedElsewhere = (run: string) => {
    const ordinary = newest(run, 'ordinary')
    return !!ordinary && status(ordinary) === 'sealed' && (ordinary.value as { reportRunId?: string }).reportRunId !== run && ordinary.tick > Math.max(verifiedAt(run), sealedExactAt(run))
  }
  const withdrawn = (run: string) => selectedElsewhere(run) || [newest(run, 'ordinary'), newest(run, 'exact')].some(entry => terminal(entry) && entry!.tick > verifiedAt(run))
  function latestStatus(run: string) {
    const ownSeal = (entry: Entry) => status(entry) !== 'sealed' || (entry.value as { reportRunId?: string }).reportRunId === run
    return entries.filter(entry => known(entry) && entry.run === run && (entry.kind === 'exact' || (entry.kind === 'ordinary' && ownSeal(entry)))).at(-1)
  }
  const namesSeal = (run: string) => newest(run, 'ordinary') !== undefined && status(newest(run, 'ordinary')!) === 'sealed'
  function settledBefore(run: string, tick: number) {
    return entries.some(entry => entry.ok && entry.run === run && entry.tick < tick && (entry.kind === 'exact' || entry.kind === 'ordinary')
      && (status(entry) === 'failed' || (status(entry) === 'sealed' && (entry.value as { reportRunId?: string }).reportRunId === run)))
  }
  function target(since = 0) {
    let latest: string | null = null
    let request: string | null = null
    let replacedBy: string | null = null
    let current: string | null = null
    const acceptedKeys = new Map<string, number>()
    for (const entry of [...entries].filter(entry => entry.ok).sort((a, b) => a.deliveredTick - b.deliveredTick)) {
      if (entry.kind === 'request') {
        if (entry.tick < since) continue
        const superseded = entries.some(other => other.kind === 'request' && other.key !== entry.key && other.tick > entry.tick && other.tick < entry.deliveredTick)
        if (superseded || acceptedKeys.has(entry.key)) continue
        acceptedKeys.set(entry.key, entry.deliveredTick)
        request = (entry.value as { reportRunId: string }).reportRunId
        replacedBy = null
      } else if (entry.kind === 'discover') {
        const newer = entries.some(other => other.kind === 'discover' && other.tick > entry.tick && other.tick < entry.deliveredTick)
        const overtaken = [...acceptedKeys.values()].some(accepted => accepted > entry.tick && accepted < entry.deliveredTick)
        if (newer || overtaken) continue
        const listing = entry.value as LearnV2ReportDiscovery
        latest = listing.grants[0]?.latestRun?.reportRunId ?? null
        const resolved = !!request && (settledBefore(request, entry.tick) || (!!replacedBy && settledBefore(replacedBy, entry.tick)))
        if (request && listing.isComplete !== false && resolved) {
          request = null
          replacedBy = null
        }
        if (request && latest && latest !== request && !resolved) replacedBy = latest
        if (!request && listing.isComplete !== false) {
          current = latest
          continue
        }
      } else continue
      current = request ? replacedBy ?? request : latest ?? current
    }
    return current
  }
  const denied = (entry: Entry) => entry.done && entry.code === 'report_access_denied'
  function closedAt(run: string) {
    const first = entries.find(entry => entry.run === run && denied(entry))
    if (!first) return 0
    const again = entries.find(entry => entry.run === run && denied(entry) && entry.tick > first.deliveredTick
      && entries.some(listing => listing.kind === 'discover' && listing.done && listing.ok && listing.tick > first.deliveredTick && listing.deliveredTick < entry.tick))
    return again?.deliveredTick ?? 0
  }
  return { namesSeal, usable, withdrawn, latestStatus, terminal, target, closedAt, isBuilding: (entry: Entry | undefined) => !!entry && status(entry) === 'building' }
}

async function mountReport(server: ReturnType<typeof createServer>, ledger: ReturnType<typeof createLedger>) {
  let attempts = 0
  const cursorOf = (cursor: string | null) => {
    if (cursor === null) return { index: 0, attempt: ++attempts }
    const [index, attempt] = cursor.split('#').map(Number)
    return { index: index!, attempt: attempt! }
  }
  const transport = {
    readManifest(run: string, exactRun?: boolean) {
      const value = server.flickering ? DISABLED : exactRun ? server.exact(run) : server.ordinary(run)
      server.flickering = false
      return ledger.call(exactRun ? 'exact' : 'ordinary', value, { run }, server.revoked.has(run) ? 'deny' : undefined)
    },
    readCells(run: string, cursor: string | null) {
      const { index, attempt } = cursorOf(cursor)
      return ledger.call('cells', server.page(run, index, attempt), { run, attempt, last: PAGES[index]!.isDone }, server.revoked.has(run) ? 'deny' : undefined)
    },
    request: ({ idempotencyKey }: { idempotencyKey: string }) => ledger.call('request', server.request(idempotencyKey), { key: idempotencyKey }),
    download(run: string, cursor: string | null) {
      const { index, attempt } = cursorOf(cursor)
      const page = server.page(run, index, attempt)
      return ledger.call('download', 'status' in page ? page : aggregatePage(sealOf(run), page), { run, attempt }, server.revoked.has(run) ? 'deny' : undefined)
    },
  } as unknown as ReportTransport
  const authority = shallowRef({ principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER })
  const viewer = { authority: computed(() => authority.value), account: computed(() => authority.value.principal), current: () => authority.value, mismatch: computed(() => false) }
  useState('learn-report-denied-account').value = null
  useState('learn-report-refused-account').value = null
  const Host = defineComponent({
    setup() {
      const reports = useReportSessions({ full: true, enabled: true, viewer, discover: () => ledger.call('discover', server.discover()), transport, now: () => FIXTURE_NOW, reload: () => {} })
      session = () => reports.session.value
      return () => h(ReportScreen, { reports })
    },
  })
  let session: () => ReportSession | null = () => null
  const wrapper = await mountSuspended(Host, { attachTo: document.body })
  await flushPromises()
  const renew = () => { authority.value = { ...authority.value, expiresAt: authority.value.expiresAt - 1 } }
  return Object.assign(wrapper, { session: () => session(), renew })
}

beforeAll(async () => {
  (await mountSuspended(defineComponent({ render: () => null }))).unmount()
})
const mounted: { unmount: () => void }[] = []
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('Baseline report: model-based ledger', () => {
  it.each(Array.from({ length: SEEDS }, (_, seed) => [seed + 1]))('justifies everything the operator receives for seed %i', async (seed) => {
    const random = mulberry32(seed * 2_654_435_761)
    const pick = (count: number) => Math.floor(random() * count)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const downloads: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { downloads.push(blob as Blob); return 'blob:ledger' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const server = createServer()
    const ledger = createLedger()
    const model = createModel(ledger.entries)
    const wrapper = await mountReport(server, ledger)
    mounted.push(wrapper)

    const find = (id: string) => wrapper.find(`[data-testid="${id}"]`)
    const enabled = (id: string) => find(id).exists() && find(id).attributes('disabled') === undefined
    const retryButton = () => RETRIES.map(find).find(button => button.exists())
    const onScreen = () => {
      const meta = find('baseline-meta')
      return meta.exists() ? [...server.runs.keys()].find(id => meta.text().includes(`Cutoff ${formatDateTime(cutoffOf(id))} `)) ?? 'unknown' : null
    }
    const picture = () => !find('baseline-report').exists() ? `shell|${wrapper.html().length}`
      : [find('baseline-report').attributes('data-view'), onScreen(), find('baseline-live').text(), RETRIES.filter(id => find(id).exists()), find('baseline-banner-building').exists()].join('|')
    let exported: string | null = null
    let retryMark: number | null = null
    let renewal: { at: number, mark: number } | null = null
    type Shown = { shown: string | null, current: boolean, target: string | null }
    let lastView: Shown | null = null
    let pendingFrom: { at: number, view: Shown | null } | null = null
    const VERIFYING: Kind[] = ['discover', 'ordinary', 'exact', 'cells']
    const failedRead = (entry: Entry) => VERIFYING.includes(entry.kind) && entry.done
      && (!entry.ok || (entry.kind === 'cells' && (entry.value as { status?: string }).status === 'failed'))
    const windows = new Map<string, { start: number, failed?: boolean, ok?: boolean | null, early?: number }>()
    const ends = new Map<string, number>()
    const staleTimers: number[] = []
    const attemptKey = (at: number) => `${wrapper.session()?.id ?? 0}:${at}`
    let readsChecked = 0
    const cutoffShown = new Map<string, number>()
    const picked = (entry: Entry) => entry.done && entry.ok && (entry.kind === 'discover'
      ? (entry.value as LearnV2ReportDiscovery).grants?.[0]?.latestRun?.reportRunId
      : entry.kind === 'request' ? (entry.value as { reportRunId?: string }).reportRunId : undefined)
    watch(() => {
      const attempt = wrapper.session()?.state.facts.attempt
      return attempt ? `${attempt.at}:${attempt.ok}` : ''
    }, () => {
      const attempt = wrapper.session()?.state.facts.attempt
      if (!attempt) return
      const window = windows.get(attemptKey(attempt.at))
      if (attempt.ok === null && !window) {
        const prefix = attemptKey(0).replace(/0$/, '')
        for (const [key, open] of windows) {
          if (!key.startsWith(prefix) || open.ok !== undefined) continue
          open.ok = null
          if (ledger.entries.slice(open.start).some(entry => entry.done && entry.code === 'report_access_denied')) reached.add('refusal_failed_attempt')
        }
        windows.set(attemptKey(attempt.at), { start: ledger.entries.length })
        const session = wrapper.session()
        const inEpoch = !!session?.state.suspended
        const prior = session?.state.event
        void Promise.resolve().then(() => {
          if (session?.state.event === prior || session?.state.event?.action !== 'recheck') return
          if (!inEpoch) staleTimers.push(attempt.at)
          reached.add('recheck_in_epoch')
        })
      }
      else if (attempt.ok !== null && window && window.ok === undefined) {
        const entries = ledger.entries.slice(window.start)
        const discovery = entries.find(entry => entry.kind === 'discover' && entry.done)
        const session = wrapper.session()
        const related = new Set([session?.target.value, session?.state.request?.id].filter(Boolean))
        const selected = discovery ? entries.filter(entry => entry.tick > discovery.deliveredTick && (entry.kind === 'cells' || related.has(entry.run))) : []
        const refused = entries.some(entry => entry.done && entry.code === 'report_access_denied')
        const failed = refused || entries.some(entry => entry.kind === 'discover' && failedRead(entry)) || selected.some(failedRead)
        if (refused) reached.add('refusal_failed_attempt')
        const first = entries.find(entry => entry.kind === 'discover')
        const early = first?.done ? entries.filter(entry => ['ordinary', 'exact', 'cells'].includes(entry.kind) && entry.tick < first.deliveredTick
          && entry.at - first.at < READ_DEADLINE_MS).length : 0
        Object.assign(window, { ok: attempt.ok, failed, early })
        ends.set(attemptKey(attempt.at), ledger.entries.length)
      }
    }, { flush: 'sync' })
    const refreshes = new Map<string, { settledReplacement?: string | null, displaced: number }>()
    let previousLive = ''
    const outcomes = new Map<string, number>()
    const exportedAll = new Set<string>()
    let before: { shown: string | null, building: boolean } = { shown: null, building: false }

    let refusalPending = false
    let sessionSince = 0
    async function check() {
      const session = wrapper.session()
      expect(staleTimers).toEqual([])
      if (find('baseline-report-page').attributes('data-report-status') === 'denied') {
        expect(ledger.entries.some(entry => entry.kind === 'discover' && entry.done && entry.code === 'report_access_denied')).toBe(true)
      }
      for (const run of server.runs.keys()) {
        const closedAt = model.closedAt(run)
        if (!closedAt) continue
        expect(ledger.entries.filter(entry => entry.run === run && entry.kind !== 'request' && entry.tick > closedAt)).toEqual([])
        if (ledger.quiet() && session && !session.busy && !session.state.rechecking && find('baseline-report-page').attributes('data-report-status') === 'active') reached.add('revoked_run_closed')
      }
      if (session?.recheckScheduled) expect(session.state.suspended).toBe(true)
      const denial = ledger.entries.filter(entry => entry.done && ENDING.includes(entry.code as typeof ENDING[number])).at(-1)
      refusalPending = !!denial && !ledger.entries.some(entry => entry.kind === 'discover' && entry.done && entry.ok && entry.tick > denial.deliveredTick)
      if (denial && !ledger.entries.some(entry => entry.kind === 'discover' && entry.done && entry.ok && entry.tick > denial.deliveredTick
        && ((entry.value as LearnV2ReportDiscovery).grants?.length ?? 0) > 0)) {
        expect(wrapper.findAll('[data-testid^="baseline-tile-"]')).toHaveLength(0)
        if (find('baseline-report-page').attributes('data-report-status') !== 'denied') expect(find('baseline-heading').exists()).toBe(false)
        const gated = (useState<{ account: string } | null>('learn-report-refused-account').value?.account ?? useState<string | null>('learn-report-denied-account').value) === 'viewer-a'
        expect(gated).toBe(true)
        reached.add('denial_hides_report')
        if (denial.superseded) reached.add('superseded_refusal_hidden')
      }
      if (!find('baseline-report').exists() || find('baseline-report').attributes('data-view') === 'denied') {
        expect(wrapper.findAll('[data-testid^="baseline-tile-"]')).toHaveLength(0)
        lastView = null
        return
      }
      const viewNow: Shown = { shown: onScreen(), current: !!onScreen() && !find('baseline-banner-latest-unconfirmed').exists(), target: session?.target.value ?? null }
      const pendingAttempt = session?.state.facts.attempt
      if (pendingAttempt?.ok === null) {
        if (pendingFrom?.at !== pendingAttempt.at) pendingFrom = { at: pendingAttempt.at, view: lastView }
        const base = pendingFrom.view
        if (viewNow.current) expect(!!base?.current && base.shown === viewNow.shown).toBe(true)
        if (!base?.shown && !session?.state.facts.held?.seal) expect(viewNow.shown).toBeNull()
        if (base && viewNow.shown && base.target !== viewNow.target) {
          expect(find('baseline-banner-latest-unconfirmed').exists()).toBe(true)
          reached.add('changed_target_held_unconfirmed')
        }
        else if (base && session!.state.facts.held?.seal === base.shown && !session!.state.suspended && !session!.blocked && !session!.state.grantRefused && model.usable(base.shown)
          && !ledger.entries.some(entry => entry.run === base.shown && entry.code === 'report_access_denied')) {
          expect(viewNow.shown).toBe(base.shown)
          reached.add('pending_kept_seal')
        }
        expect(enabled('baseline-export')).toBe(false)
        expect(enabled('baseline-refresh')).toBe(false)
        expect(await session!.copyReference(async () => {})).toBe(false)
        reached.add('pending_kept_restriction')
      }
      else {
        pendingFrom = null
        const current = session?.target.value
        if (current && ledger.quiet()) {
          const ordinary = ledger.entries.filter(entry => entry.kind === 'ordinary' && entry.run === current && entry.done && entry.ok).at(-1)
          const exact = ledger.entries.filter(entry => entry.kind === 'exact' && entry.run === current && entry.done && entry.ok
            && (entry.value as { status?: string }).status === 'sealed').at(-1)
          const elsewhere = ordinary && (ordinary.value as { status?: string, reportRunId?: string }).status === 'sealed'
            && (ordinary.value as { reportRunId?: string }).reportRunId !== current
          if (elsewhere && (!exact || exact.tick < ordinary.tick)) {
            expect(viewNow.shown).not.toBe(current)
            reached.add('settled_shows_selected')
          }
        }
      }
      for (const entry of ledger.entries.slice(readsChecked)) {
        if (entry.kind === 'cells' && !ledger.entries.some(other => other.kind === 'cells' && other.attempt === entry.attempt && other.tick < entry.tick)) {
          const refusedPage = ledger.entries.filter(other => other.kind === 'cells' && other.run === entry.run && other.done && other.ok
            && (other.value as { status?: string }).status === 'failed' && other.deliveredTick < entry.tick).at(-1)
          if (refusedPage) {
            expect(ledger.entries.some(other => other.kind === 'exact' && other.run === entry.run && other.done && other.ok && other.tick > refusedPage.deliveredTick
              && other.deliveredTick < entry.tick && (other.value as { status?: string }).status === 'sealed')).toBe(true)
          }
          const cycle = ledger.entries.filter(other => (other.kind === 'ordinary' || other.kind === 'exact') && other.tick < entry.tick).at(-1)
          if (cycle?.run === entry.run) {
            const exact = ledger.entries.filter(other => other.kind === 'exact' && other.run === entry.run && other.tick < entry.tick).at(-1)
            const refusal = ledger.entries.filter(other => other.kind === 'cells' && other.run === entry.run && other.done && other.ok
              && (other.value as { status?: string }).status === 'failed' && other.deliveredTick < entry.tick).at(-1)
            expect(!!exact && exact.done && exact.ok && exact.deliveredTick < entry.tick && (exact.value as { status?: string }).status === 'sealed').toBe(true)
            if (refusal) expect(exact!.tick).toBeGreaterThan(refusal.deliveredTick)
            reached.add('own_pages_after_exact')
          }
        }
        if (entry.kind !== 'ordinary' && entry.kind !== 'exact') continue
        const named = (earlier: Entry) => entry.kind === 'exact' && earlier.kind === 'ordinary' && earlier.done && earlier.ok
          && (earlier.value as { status?: string, reportRunId?: string }).status === 'sealed' && (earlier.value as { reportRunId?: string }).reportRunId === entry.run
        expect(ledger.entries.some(earlier => earlier.deliveredTick < entry.tick && (picked(earlier) === entry.run || named(earlier)))).toBe(true)
        reached.add('read_after_pick')
      }
      readsChecked = ledger.entries.length
      for (const [at, window] of windows) {
        if (window.ok === undefined || window.ok === null) continue
        expect(window.early).toBe(0)
        reached.add('reads_after_discovery')
        if (window.failed) {
          expect(window.ok).toBe(false)
          reached.add('failed_read_failed_attempt')
        }
        windows.delete(at)
      }
      if (session && ledger.quiet() && !session.busy && !session.state.rechecking) expect(session.state.phase).not.toBe('discovering')
      const banners = wrapper.findAll('[data-testid^="baseline-banner-"]')
      if (find('baseline-banner-error').exists() && !session?.state.rechecking && !find('baseline-live').text().startsWith('Building')) {
        const spoken = find('baseline-live').text()
        expect(['', 'The report didn’t load', 'Checked for the latest report.']).toContain(spoken)
        if (!spoken) expect(find('baseline-banner-error').attributes('role')).toBe('alert')
        reached.add('error_announces_itself')
      }
      const ownShown = session?.view.value
      const openRequest = session?.state.request
      if (openRequest && ownShown?.kind === 'sealed' && !ownShown.latestUnconfirmed && ownShown.manifest.reportRunId === openRequest.id && OUTCOMES.includes(find('baseline-live').text())) {
        expect(find('baseline-live').text()).toBe('The new report sealed and is now shown.')
        reached.add('own_seal_announces_sealed')
      }
      const shownView = session?.view.value
      const shownRun = shownView?.kind === 'sealed' ? shownView.manifest.reportRunId : null
      for (const id of ['baseline-banner-latest-unconfirmed', 'baseline-banner-latest-unavailable']) {
        if (!find(id).exists()) continue
        const range = session?.targetRange.value
        const query = shownView?.kind === 'sealed' ? shownView.manifest.query : null
        const sameRange = !!range && !!query && query.enrollmentStartAt === range.start && query.enrollmentEndAt === range.end
        expect(find(id).text().includes('earlier sealed report')).toBe(shownRun !== session?.target.value && sameRange)
        reached.add('banner_names_fallback')
      }
      const build = session?.building.value
      if (build) {
        const previous = cutoffShown.get(build.reportRunId)
        if (previous !== undefined && previous !== build.cutoff) {
          expect(ledger.entries.some(entry => entry.kind === 'discover' && entry.done && entry.ok
            && (entry.value as LearnV2ReportDiscovery).grants?.[0]?.latestRun?.reportRunId === build.reportRunId
            && (entry.value as LearnV2ReportDiscovery).grants?.[0]?.latestRun?.cutoff === build.cutoff)).toBe(true)
        }
        cutoffShown.set(build.reportRunId, build.cutoff)
      }
      if (banners.some(banner => /Refresh (to build|builds|this report)/.test(banner.text()))) expect(enabled('baseline-refresh')).toBe(true)
      for (const banner of banners.filter(banner => banner.text().includes('Try again'))) {
        const retry = RETRIES.some(id => enabled(id))
        expect(banner.attributes('data-testid') === 'baseline-banner-notice' ? retry || enabled('baseline-refresh') : retry).toBe(true)
      }
      lastView = viewNow
      const request = session?.state.request
      const live = find('baseline-live').text()
      if (request) {
        const record = refreshes.get(request.id) ?? { displaced: 0 }
        if (request.exact !== 'building' && request.exact !== 'unknown') {
          if (record.settledReplacement === undefined) record.settledReplacement = request.replacedBy
          else expect(request.replacedBy).toBe(record.settledReplacement)
        }
        if (live === 'A newer report replaced this refresh.' && previousLive !== live) record.displaced++
        expect(record.displaced).toBeLessThanOrEqual(1)
        refreshes.set(request.id, record)
      }
      if (OUTCOMES.includes(live) && previousLive !== live) {
        const key = `${request?.id ?? session?.target.value ?? ''}|${live}`
        outcomes.set(key, (outcomes.get(key) ?? 0) + 1)
        expect(outcomes.get(key)).toBeLessThanOrEqual(1)
      }
      const listings = ledger.entries.filter(entry => entry.kind === 'discover' && entry.ok)
      const newest = listings.sort((a, b) => a.tick - b.tick).at(-1)
      if (newest && (newest.value as LearnV2ReportDiscovery).isComplete === false && session?.state.discovery?.isComplete === false) {
        expect(enabled('baseline-refresh')).toBe(false)
        if (ledger.quiet() && !session.state.rechecking && find('baseline-report').attributes('data-view') !== 'loading') {
          expect(RETRIES.some(id => find(id).exists())).toBe(true)
          reached.add('incomplete_offers_retry')
        }
      }
      if (session && withdrawalPending?.(session.state.facts, session.target.value)) {
        expect(enabled('baseline-export')).toBe(false)
        expect(enabled('baseline-refresh')).toBe(false)
        reached.add('withdrawal_gates_actions')
      }
      if (session?.outcomeOpen) expect(enabled('baseline-refresh')).toBe(false)
      const lastAttempt = session?.state.facts.attempt
      const failedEnd = lastAttempt?.ok === false ? ends.get(attemptKey(lastAttempt.at)) : undefined
      if (session && failedEnd !== undefined && ledger.quiet() && !session.state.rechecking) {
        const after = ledger.entries.slice(failedEnd)
        const current = session.target.value
        const clean = !after.some(failedRead)
        const listed = after.some(entry => entry.kind === 'discover' && entry.ok && (entry.value as LearnV2ReportDiscovery).isComplete !== false)
        const sealed = after.some(entry => entry.kind === 'exact' && entry.ok && entry.run === current && (entry.value as { status?: string }).status === 'sealed')
        const paged = after.some(entry => entry.kind === 'cells' && entry.ok && entry.last && entry.run === current)
        if (clean && listed && sealed && paged) {
          expect(lastAttempt!.ok).not.toBe(false)
          reached.add('recovery_poll_verifies')
        }
      }
      const viewKind = find('baseline-report').attributes('data-view')
      if (session?.state.discovery?.isComplete === false) {
        expect(OUTCOMES).not.toContain(find('baseline-live').text())
        reached.add('incomplete_silent')
      }
      if (session && ledger.quiet() && !session.busy && !session.state.rechecking && session.state.phase === 'ready'
        && (session.outcomeOpen || withdrawalPending?.(session.state.facts, session.target.value))) {
        expect(session.polling || (session.state.suspended && (session.recheckScheduled || session.state.facts.discoveredAt >= session.state.facts.disabledAt))).toBe(true)
        reached.add('open_keeps_polling')
      }
      const liveBanners = wrapper.findAll('[data-testid^="baseline-banner-"]').filter(banner => banner.attributes('role')).length
      expect(liveBanners + (find('baseline-live').text() ? 1 : 0)).toBeLessThanOrEqual(1)
      if (session && request && ledger.quiet() && !session.busy && !session.state.rechecking && session.state.facts.attempt?.ok === true
        && session.state.discovery?.isComplete !== false && request.exact !== 'building' && request.exact !== 'unknown'
        && !find('baseline-banner-building').exists() && viewKind !== 'loading' && viewKind !== 'error') {
        expect(session.outcomeOpen).toBe(false)
        reached.add('outcome_closes')
      }
      previousLive = live
      const attempt = session?.state.facts.attempt
      if (renewal && attempt?.at === renewal.at && attempt.ok !== null && ledger.quiet()) {
        const related = new Set([session?.target.value, session?.state.request?.id].filter(run => !!run && !model.closedAt(run)))
        const exacts = ledger.entries.slice(renewal.mark, ends.get(attemptKey(renewal.at))).filter(entry => entry.kind === 'exact' && related.has(entry.run))
        if ([...new Set(exacts.map(entry => entry.run))].some(run => !exacts.filter(entry => entry.run === run).at(-1)!.ok)) {
          expect(attempt.ok).toBe(false)
          expect(enabled('baseline-export')).toBe(false)
          expect(enabled('baseline-refresh')).toBe(false)
          expect(RETRIES.some(id => enabled(id))).toBe(true)
          reached.add('failed_exact_unconfirmed')
        }
        renewal = null
      }
      const retryPending = retryMark !== null && ledger.entries.slice(retryMark).some(entry => !entry.done && entry.kind === 'ordinary')
      if (session?.blocked) {
        expect(enabled('baseline-export')).toBe(false)
        expect(enabled('baseline-refresh')).toBe(false)
        expect(retryButton()).toBeDefined()
        before = { shown: onScreen(), building: find('baseline-banner-building').exists() }
        return
      }
      if (session?.state.suspended || session?.state.rechecking || retryPending) {
        expect(enabled('baseline-export')).toBe(false)
        expect(enabled('baseline-refresh')).toBe(false)
        if (session?.state.rechecking) {
          const owner = session.state.event?.action
          if ((owner === 'recheck' || owner === 'retry') && !session.state.event?.text) expect(live).toBe('')
          for (const id of RETRIES) if (find(id).exists()) expect(enabled(id)).toBe(false)
        }
        expect(await session.copyReference(async () => {})).toBe(false)
        before = { shown: onScreen(), building: find('baseline-banner-building').exists() }
        return
      }
      const shown = onScreen()
      const target = model.target(sessionSince)
      const closedTarget = !!target && model.closedAt(target) > 0
      const status = target && !closedTarget ? model.latestStatus(target) : undefined
      const building = find('baseline-banner-building').exists()
      const qualified = building || find('baseline-banner-latest-unavailable').exists() || find('baseline-banner-latest-unconfirmed').exists()
      if (shown) {
        expect(model.usable(shown)).toBe(true)
        if (!qualified) expect(shown).toBe(target)
        reached.add(shown === target ? 'own_seal_shown' : 'fallback_shown')
      }
      if (target && model.usable(target) && session?.target.value && !refusalPending) {
        if (model.withdrawn(target)) expect(shown).not.toBe(target)
        else expect(shown).toBe(target)
      }
      const targetRun = session?.target.value ? session.state.facts.runs[session.target.value] : undefined
      if (attempt?.ok === false && !closedTarget && TERMINAL.some(id => find(id).exists())) {
        expect(Math.max(targetRun?.endedAt ?? 0, targetRun?.ordinary && targetRun.ordinary.kind !== 'seal' && targetRun.ordinary.kind !== 'building' ? targetRun.ordinary.at : 0)).toBeGreaterThan(attempt.at)
      }
      const says = SAYS[live as keyof typeof SAYS]
      if (ledger.quiet() && says) expect(find(says).exists()).toBe(true)
      if (ledger.quiet() && live === 'Checked for the latest report.') expect(WARNINGS.some(id => find(id).exists())).toBe(false)
      if (ledger.quiet() && !building && WARNINGS.some(id => find(id).exists())) {
        expect(RETRIES.some(id => enabled(id)) || enabled('baseline-refresh')).toBe(true)
        reached.add('recovery_offered')
      }
      if (ledger.quiet()) {
        expect(find('baseline-report').attributes('data-view')).not.toBe('loading')
        const ended = !target || closedTarget || (model.terminal(status) && !model.namesSeal(target))
        if (!shown && !building && !ended) expect(!!retryButton() || enabled('baseline-refresh')).toBe(true)
      }
      if (before.shown && !shown && !model.usable(before.shown)) reached.add('refused_seal_hidden')
      if (model.terminal(status)) {
        expect(building).toBe(false)
        if (before.building) reached.add('terminal_ended_build')
      }
      if (status && (status.value as { status?: string }).status === 'sealed') expect(building).toBe(false)
      if (model.isBuilding(status) && !model.usable(target!)) {
        if (ledger.quiet()) expect(building || !!retryButton()).toBe(true)
        expect(enabled('baseline-export')).toBe(false)
        expect(enabled('baseline-refresh')).toBe(false)
        reached.add('build_gated_refresh')
      }
      if (enabled('baseline-export')) expect(shown).not.toBeNull()
      if (retryButton()) reached.add('retry_offered')
      const notice = find('baseline-banner-notice')
      if (notice.exists() && notice.text().includes('Export failed')) expect([null, exported]).toContain(shown)
      if (notice.exists() && notice.text().includes('Export stopped')) expect(shown).toBeNull()
      if (find('baseline-live').text()) expect(wrapper.findAll('[data-testid^="baseline-banner-"][role]')).toHaveLength(0)
      for (const blob of downloads.splice(0)) {
        const payload = JSON.parse(await blob.text()) as { manifest: { reportRunId: string }, pages: { isDone: boolean }[] }
        expect([...exportedAll]).toContain(payload.manifest.reportRunId)
        expect(model.usable(exported!)).toBe(true)
        expect(payload.pages.at(-1)!.isDone).toBe(true)
        reached.add('export_delivered')
      }
      if (ledger.entries.some(entry => entry.kind === 'download' && entry.ok && (entry.value as { status: string }).status === 'failed')) reached.add('export_refused')
      before = { shown, building }
    }
    const unfinished = () => [...server.runs].filter(([, life]) => life === 'building').map(([id]) => id)

    await check()
    const withinBudget = () => {
      if (ledger.exceeded) throw new Error(`Read budget exceeded at ${ledger.exceeded}`)
    }
    for (let step = 0; step < STEPS; step++) {
      const action = ACTIONS[pick(ACTIONS.length)]!
      ledger.step(`seed ${seed}, step ${step} (${action})`)
      retryMark = null
      const picturedBefore = picture()
      const issuedBefore = ledger.entries.length
      switch (action) {
        case 'list_gap': server.toggleGap(); effective.add(action); break
        case 'list_gap_run': server.togglePartial(); effective.add(action); break
        case 'renew_fail_read':
        case 'renew_fail_exact': {
          const session = wrapper.session()
          if (!session?.state.facts.discovery) break
          ledger.arm(action === 'renew_fail_read' ? 'ordinary' : 'exact', 'fail')
          const mark = ledger.entries.length
          const before = session.state.facts.attempt?.at
          wrapper.renew()
          await nextTick()
          const attempt = session.state.facts.attempt
          if (attempt && attempt.at !== before) renewal = { at: attempt.at, mark }
          break
        }
        case 'refresh_denied': {
          if (!enabled('baseline-refresh')) break
          ledger.arm('request', 'deny')
          ledger.arm('discover', 'hold')
          await find('baseline-refresh').trigger('click')
          await flushPromises()
          await check()
          ledger.held.filter(entry => entry.kind === 'discover' && !entry.done).at(-1)?.settle(false)
          break
        }
        case 'retry_suspended': {
          const session = wrapper.session()
          if (!session || session.reading) break
          if (!session.state.suspended) {
            server.flickering = true
            ledger.arm('discover', 'fail')
            void session.load()
            await flushPromises()
          }
          const retry = retryButton()
          if (!session.alive || !session.state.suspended || !retry) break
          ledger.arm('ordinary', 'hold')
          retryMark = ledger.entries.length
          await retry.trigger('click')
          break
        }
        case 'flicker': {
          const session = wrapper.session()
          if (!session || session.state.suspended || session.reading) break
          server.flickering = true
          void session.load()
          break
        }
        case 'seal_run': case 'fail_run': {
          const id = unfinished()[pick(Math.max(unfinished().length, 1))]
          if (!id) break
          server.runs.set(id, action === 'seal_run' ? 'sealed' : 'failed')
          effective.add(action)
          break
        }
        case 'withdraw_run': {
          const sealed = [...server.runs].filter(([id, life]) => life === 'sealed' && id !== 'run_0').map(([id]) => id)
          if (!sealed.length) break
          server.runs.set(sealed[pick(sealed.length)]!, 'failed')
          effective.add(action)
          break
        }
        case 'refuse_pages': {
          const id = [...server.runs.keys()][pick(server.runs.size)]!
          if (!server.refusing.delete(id)) server.refusing.add(id)
          effective.add(action)
          break
        }
        case 'new_run': server.create(); effective.add(action); break
        case 'revoke_run': {
          const ids = [...server.runs.keys()].filter(id => !server.revoked.has(id))
          const id = ids[pick(Math.max(ids.length, 1))]
          if (!id) break
          server.revoked.add(id)
          effective.add(action)
          break
        }
        case 'refresh': if (enabled('baseline-refresh')) await find('baseline-refresh').trigger('click'); break
        case 'poll': await advance(POLL_MS); break
        case 'retry': await retryButton()?.trigger('click'); break
        case 'deny_in_retry': {
          const retry = RETRIES.map(find).find(button => button.exists() && button.attributes('disabled') === undefined)
          if (!retry) break
          ledger.arm('ordinary', 'deny')
          ledger.queue('discover', [null, 'fail'])
          await retry.trigger('click')
          break
        }
        case 'refused_export_fallback': {
          if (!onScreen() || !enabled('baseline-export')) break
          await find('baseline-export').trigger('keydown', { key: 'Enter' })
          await flushPromises()
          const shown = onScreen()
          if (!shown || !enabled('baseline-export')) break
          exported = shown
          if (exported) exportedAll.add(exported)
          server.refusing.add(shown)
          ledger.arm('exact', 'fail')
          ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
          break
        }
        case 'refuse_superseded': {
          const session = wrapper.session()
          if (!session?.state.facts.discovery) break
          const drawn = SUPERSEDABLE[pick(4)]!
          let kind = step % 5 === 4 ? SUPERSEDABLE[4 + (seed % 2)]! : step % 5 === 2 ? SUPERSEDABLE[5 - (seed % 2)]! : drawn
          if (kind === 'request' && !enabled('baseline-refresh') && enabled('baseline-export')) kind = 'download'
          else if (kind === 'download' && !enabled('baseline-export') && enabled('baseline-refresh')) kind = 'request'
          if ((kind === 'request' && !enabled('baseline-refresh')) || (kind === 'download' && !enabled('baseline-export'))) break
          ledger.arm(kind, 'hold')
          if (kind === 'request') await find('baseline-refresh').trigger('click')
          if (kind === 'download') {
            await find('baseline-export').trigger('keydown', { key: 'Enter' })
            await flushPromises()
            ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
          }
          await flushPromises()
          wrapper.renew()
          await flushPromises()
          wrapper.renew()
          await flushPromises()
          const older = ledger.held.find(entry => !entry.done && entry.kind === kind)
          if (!older) {
            ledger.disarm()
            break
          }
          supersededKinds.add(kind)
          const code = ENDING[pick(ENDING.length)]!
          ledger.step(`seed ${seed}, step ${step} (refuse_superseded: refusal)`)
          older.superseded = true
          older.settle(false, code)
          effective.add(action)
          await flushPromises()
          await check()
          if (code === 'report_unauthenticated') {
            sessionSince = (ledger.entries.at(-1)?.tick ?? 0) + 1
            wrapper.renew()
          }
          break
        }
        case 'deny_any': {
          const session = wrapper.session()
          if (!session || !find('baseline-report').exists()) break
          const kind = (['ordinary', 'exact', 'cells', 'download', 'request'] as const)[pick(5)]!
          ledger.arm(kind, 'deny')
          ledger.queue('discover', [null, 'fail'])
          if (kind === 'request' && enabled('baseline-refresh')) await find('baseline-refresh').trigger('click')
          else if (kind === 'download' && enabled('baseline-export')) {
            await find('baseline-export').trigger('keydown', { key: 'Enter' })
            await flushPromises()
            ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
          }
          else if (!session.state.rechecking) void session.retryList()
          break
        }
        case 'export': {
          if (!enabled('baseline-export')) break
          exported = onScreen()
          if (exported) exportedAll.add(exported)
          await find('baseline-export').trigger('keydown', { key: 'Enter' })
          await flushPromises()
          ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
          break
        }
        case 'release': ledger.held.splice(pick(Math.max(ledger.held.length, 1)), 1)[0]?.settle(pick(4) > 0); break
        case 'release_late': {
          if (!ledger.held.length) break
          await advance(READ_DEADLINE_MS)
          const late = picture()
          ledger.held.splice(pick(ledger.held.length), 1)[0]!.settle(true)
          await flushPromises()
          if (picture() !== late) reached.add('late_fact_applied')
          break
        }
        case 'fail_next': ledger.arm(FAULTY[pick(FAULTY.length)]!, 'fail'); break
        case 'hold_next': ledger.arm(FAULTY[pick(FAULTY.length)]!, 'hold'); break
        case 'deadline': await advance(READ_DEADLINE_MS); break
        case 'overlap_listing': {
          const listings = () => ledger.entries.filter(entry => entry.kind === 'discover').length
          const issued = listings()
          ledger.arm('discover', 'hold')
          await advance(POLL_MS)
          await flushPromises()
          const older = ledger.entries.filter(entry => entry.kind === 'discover' && !entry.done).at(-1)
          if (!older || listings() === issued) break
          server.runs.set(server.create(), 'sealed')
          await advance(POLL_MS)
          await flushPromises()
          if (listings() < issued + 2) break
          ledger.held.splice(ledger.held.indexOf(older), 1)
          older.settle(true)
          break
        }
        case 'export_during_read': {
          const retry = retryButton()
          const shown = onScreen()
          if (!shown || !enabled('baseline-export')) break
          ledger.arm('last_page', 'hold')
          if (retry) await retry.trigger('click')
          else void wrapper.session()?.load()
          await flushPromises()
          const current = onScreen()
          if (ledger.quiet() || !current || !enabled('baseline-export')) break
          exported = current
          exportedAll.add(current)
          server.refusing.add(current)
          await find('baseline-export').trigger('keydown', { key: 'Enter' })
          await flushPromises()
          ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
          await flushPromises()
          server.refusing.delete(current)
          for (const entry of ledger.held.splice(0)) entry.settle(true)
          break
        }
      }
      await flushPromises()
      await check()
      withinBudget()
      if (picture() !== picturedBefore || ledger.entries.length > issuedBefore) effective.add(action)
    }

    ledger.disarm()
    ledger.step(`seed ${seed}, final release`)
    for (const entry of ledger.held.splice(0)) entry.settle(true)
    await flushPromises()
    if (find('baseline-banner-building').exists()) {
      const issued = ledger.entries.length
      await advance(POLL_MS)
      expect(ledger.entries.length).toBeGreaterThan(issued)
      await flushPromises()
    }
    server.refusing.clear()
    for (const id of unfinished()) server.runs.set(id, 'sealed')
    const settled = () => onScreen() !== null && !find('baseline-banner-building').exists()
    for (let round = 0; round < 8 && !(settled() && !ledger.held.length); round++) {
      ledger.step(`seed ${seed}, settle round ${round}`)
      for (const entry of ledger.held.splice(0)) entry.settle(true)
      await flushPromises()
      await advance(POLL_MS)
      await flushPromises()
      if (!settled()) await (retryButton() ?? (find('baseline-discovery-retry').exists() ? find('baseline-discovery-retry') : undefined))?.trigger('click')
      await flushPromises()
      await check()
      withinBudget()
    }
    const screen = find('baseline-report-page').attributes('data-report-status')
    expect(settled() || !!retryButton() || enabled('baseline-refresh') || find('baseline-discovery-retry').exists() || screen === 'denied' || screen === 'not_found' || screen === 'signed_out').toBe(true)
  }, SEED_TIMEOUT_MS)

  it('takes effect with every action and reaches every transition across the seeds', () => {
    expect([...effective].sort()).toEqual([...ACTIONS].sort())
    expect(SUPERSEDABLE.filter(kind => !supersededKinds.has(kind))).toEqual([])
    expect(TRANSITIONS.filter(name => !reached.has(name))).toEqual([])
  })
})
