import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { formatDateTime, type ReportTransport, type RequestArgs } from '~/components/learn/measurement-report/model'
import { useReportSessions, type ReportSessions } from '~/components/learn/measurement-report/useReportSessions'
import { POLL_MS, STALL_AFTER } from '~/components/learn/measurement-report/reportSession'
import { reportPageLimit } from '~/components/learn/measurement-report/reportPages'
import { HANDSHAKE_MS, type ReportAuthority } from '~/components/learn/measurement-report/useReportViewer'
import type { LearnV2ReportCells, LearnV2ReportDiscovery, LearnV2ReportRequest, LearnV2ReportView } from '~~/convex/lib/learnV2PublicContract'
import type { LearnPublishedReportMetric } from '~~/shared/learn-v2-measurement-report'
import {
  FIXTURE_CUTOFF, FIXTURE_END, FIXTURE_FROZEN_AT, FIXTURE_NOW, FIXTURE_START, SCENARIOS, admission, aggregatePage, cellPages,
  discovery, failedReceipt, noGrantView, reportView, sealedManifest, type ViewSpec,
} from '~~/tests/fixtures/learn-v2-baseline-dashboard'

type Seal = NonNullable<ViewSpec['seal']>
type Spec = ViewSpec | LearnV2ReportView
type Server = Spec | ((refresh: string | null) => Spec)
const VERSION = 'learn-v2.measurement-report.v3' as const
const FULL = admission('published', 'not_admitted', 'not_admitted')
const refused = (code: string) => Object.assign(new ConvexError({ code, message: 'redacted' }), { message: 'Server Error' })
const seal = (id = 'run_sealed', cells: LearnPublishedReportMetric[] = SCENARIOS.complete(), extra: Parameters<typeof sealedManifest>[1] = {}): Seal =>
  ({ manifest: sealedManifest(id, { populationAdmission: FULL, ...extra }), cells })
const sealedSpec = (shown: Seal = seal(), extra: ViewSpec = {}): ViewSpec => {
  const manifest = shown.manifest.status === 'sealed' ? shown.manifest : null
  return { target: { id: manifest!.reportRunId, status: 'sealed', cutoff: manifest!.query.cutoff }, seal: shown, ...extra }
}
const BUILDING: ViewSpec = { target: { id: 'run_next', status: 'building', cutoff: FIXTURE_NOW }, seal: seal('run_sealed', SCENARIOS.partial()) }
const isView = (spec: Spec): spec is LearnV2ReportView => 'version' in spec

function transport(initial: Server, clock: () => number) {
  let server = initial
  const seals: Record<string, Seal> = {}
  const pageAt = (id: string, cursor: string | null) => cellPages(id, seals[id]?.cells ?? [])[cursor === null ? 0 : Number(cursor) / 8]!
  const api = {
    view: vi.fn(async (refresh: string | null): Promise<LearnV2ReportView> => {
      const spec = typeof server === 'function' ? server(refresh) : server
      if (isView(spec)) return spec
      if (spec.seal?.manifest.status === 'sealed') seals[spec.seal.manifest.reportRunId] = spec.seal
      if (spec.expiresAt !== undefined && spec.expiresAt <= clock()) return noGrantView(clock())
      return reportView({ inline: 8, now: clock(), request: refresh, ...spec })
    }),
    readCells: vi.fn(async (id: string, cursor: string | null): Promise<LearnV2ReportCells> => pageAt(id, cursor)),
    request: vi.fn(async (_args: RequestArgs): Promise<LearnV2ReportRequest> => ({ version: VERSION, status: 'requested', reportRunId: 'run_next' as never })),
    download: vi.fn(async (id: string, cursor: string | null) => aggregatePage(seals[id]!.manifest, pageAt(id, cursor))),
  }
  return { api: api as typeof api & ReportTransport, set: (next: Server) => { server = next } }
}

type Api = ReturnType<typeof transport>['api']
const hosts: { unmount: () => void }[] = []
const VIEWER: ReportAuthority = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER }

async function mount(initial: Server, options: { now?: () => number, authority?: ReportAuthority | null, setup?: (api: Api) => void } = {}) {
  const { api, set } = transport(initial, options.now ?? (() => FIXTURE_NOW))
  options.setup?.(api)
  const authority = ref<ReportAuthority | null>(options.authority === undefined ? VIEWER : options.authority)
  const mismatch = ref(false)
  const reload = vi.fn()
  const viewer = {
    authority: computed(() => mismatch.value ? null : authority.value),
    account: computed(() => authority.value?.principal ?? null),
    current: () => mismatch.value ? null : authority.value,
    mismatch: computed(() => mismatch.value),
    refresh: vi.fn(),
  }
  useState('learn-report-denied-account').value = null
  useState('learn-report-refused-account').value = null
  let reports: ReportSessions | null = null
  const Host = defineComponent({
    setup() {
      reports = useReportSessions({ full: true, enabled: true, viewer, transport: api, reload })
      return () => h(ReportScreen, { reports: reports! })
    },
  })
  const wrapper = await mountSuspended(Host, { attachTo: document.body })
  const unmount = wrapper.unmount.bind(wrapper)
  let unmounted = false
  wrapper.unmount = () => {
    if (unmounted) return
    unmounted = true
    unmount()
  }
  hosts.push(wrapper)
  await flushPromises()
  return { wrapper, api, set, authority, mismatch, reload, reports: () => reports! }
}
type Wrapper = Awaited<ReturnType<typeof mount>>['wrapper']
const text = (wrapper: Wrapper, id: string) => wrapper.get(`[data-testid="${id}"]`).text()
const attr = (wrapper: Wrapper, id: string, name: string) => wrapper.get(`[data-testid="${id}"]`).attributes(name)
const status = (wrapper: Wrapper) => attr(wrapper, 'baseline-report-page', 'data-report-status')
const click = async (wrapper: Wrapper, id: string) => {
  await wrapper.get(`[data-testid="${id}"]`).trigger('click')
  await flushPromises()
}
const clock = (at = FIXTURE_NOW) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
  vi.setSystemTime(at)
  return () => Date.now()
}
function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function clipboard(write: (text: string) => Promise<void> = async () => {}) {
  const writeText = vi.fn(write)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  return writeText
}
async function copy(wrapper: Wrapper) {
  await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  ;(document.querySelector('[data-testid="baseline-export-reference"]') as HTMLElement).click()
  await flushPromises()
}
function exportSpies() {
  const created: Blob[] = []
  const names: string[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  return { created, names, clicks }
}
async function startExport(wrapper: Wrapper) {
  await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
  await flushPromises()
}
function heldDownloads(api: Api) {
  const holds: ReturnType<typeof deferred>[] = []
  const original = api.download.getMockImplementation()!
  api.download.mockImplementation(async (id, cursor) => {
    const hold = deferred()
    holds.push(hold)
    await hold.promise
    return original(id, cursor)
  })
  return { holds, original }
}
const requested = (id: string): LearnV2ReportRequest => ({ version: VERSION, status: 'requested', reportRunId: id as never })
function recover(session: { refusedElsewhere: (at: number, reason: 'denied') => void }) {
  const stamps = useState<number>('learn-report-discovery-clock')
  session.refusedElsewhere(++stamps.value, 'denied')
}

beforeAll(async () => {
  (await mountSuspended(defineComponent({ render: () => null }))).unmount()
})
afterEach(() => {
  for (const host of hosts.splice(0)) host.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('Baseline report: sealed results', () => {
  it('renders complete coverage, its denominators, strata and provenance without calling coverage a pass', async () => {
    const cells = SCENARIOS.complete()
    const { wrapper, api } = await mount(sealedSpec(seal('run_sealed', cells)))
    expect(api.view).toHaveBeenCalledTimes(1)
    expect(api.view).toHaveBeenCalledWith(null)
    expect(api.readCells).toHaveBeenCalledTimes(Math.ceil(cells.length / 8) - 1)
    const tile = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(tile.text()).toContain('Complete coverage')
    expect(tile.text()).toContain('+14.2 pp')
    expect(tile.text()).toContain('36 of 36 episodes paired')
    expect(tile.text()).toMatch(/Keyed\s*\+14\.2 pp\s*· 36\/36/)
    expect(tile.text()).toMatch(/Rubric\s*\+9\.5 pp\s*· 12\/12/)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-30"]').text()).toContain('−4.3 pp')
    expect(wrapper.get('[data-testid="baseline-tile-today-fm-7"]').text()).toContain('22.7%')
    expect(wrapper.text()).not.toMatch(/\bpass(ed)?\b(?! the)/i)
    expect(text(wrapper, 'baseline-meta')).toBe('Enrollment 1 Oct 2026 to 1 Nov 2026 · Cutoff 24 Nov 2026, 06:00 UTC · Extracted 24 Nov 2026, 06:09 UTC')
    expect(text(wrapper, 'baseline-legacy')).toContain('unverifiable provenance: 2')
    expect(text(wrapper, 'baseline-provenance-note')).toBe('Evidence provenance unknown. This report doesn’t record whether its evidence is synthetic or live.')
    expect(wrapper.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-versions')).toContain('learn-v2.report-code.c6.2.v9')
    expect(text(wrapper, 'baseline-versions')).toContain('sha256:7d10…7d10')
    expect(wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text())
      .toBe('Not admittedAll four measures withheld for this population.0 admitted. Canvas joins only after owner approval.')
    expect(text(wrapper, 'baseline-matrix-intro')).toContain('Open a cell for its denominators.')
    expect(text(wrapper, 'baseline-live')).toBe('')
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeUndefined()
  })

  it('opens a keyboard-reachable drawer with coverage, outcomes, starting bands, forms and quality', async () => {
    const { wrapper } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    const trigger = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(trigger.attributes('aria-haspopup')).toBe('dialog')
    await trigger.trigger('click')
    await flushPromises()
    const drawer = document.querySelector('[data-testid="baseline-drawer"]') as HTMLElement
    expect(drawer.getAttribute('role')).toBe('dialog')
    expect(document.activeElement?.getAttribute('data-slot')).toBe('sheet-close')
    expect(drawer.textContent).toContain('Verified learning gain, day 7')
    expect(drawer.textContent).toContain('Comparable pairs12 (40%)')
    expect(drawer.textContent).toContain('Cold 0–39')
    expect(drawer.textContent).toContain('Form B')
    expect(drawer.textContent).toContain('Missing-outcome bounds0.0 to +70.0 pp')
    expect(drawer.textContent).toContain('Paste or focus flags4 flagged, 0 unknown')
    expect(drawer.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('observed +25.0 pp')
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(trigger.element)
  })

  it.each([
    ['the close button', () => (document.querySelector('[data-testid="baseline-drawer"] [data-slot="sheet-close"]') as HTMLElement).click()],
    ['Escape', () => document.querySelector('[data-testid="baseline-drawer"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    ['the scrim', () => {
      const overlay = document.querySelector('[data-slot="sheet-overlay"]') as HTMLElement
      overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      overlay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }))
      overlay.click()
    }],
  ] as const)('returns focus to the tile that opened the drawer when it closes from %s', async (_name, close) => {
    const { wrapper } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    const tile = wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]')
    await tile.trigger('click')
    await flushPromises()
    close()
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(tile.element)
  })

  it('shows partial, suppressed, pending and negative cells as their own states', async () => {
    const { wrapper } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    const partial = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()
    expect(partial).toContain('Partial')
    expect(partial).toContain('12 of 30 episodes paired, observed only')
    expect(partial).toMatch(/Rubric\s*Withheld/)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-30"]').text()).toContain('−12.5 pp')
    const pending = wrapper.get('[data-testid="baseline-tile-today-fm-30"]').text()
    expect(pending).toContain('Not yet due')
    expect(pending).not.toContain('0.0%')
  })

  it('renders not-admitted, withheld and unreported populations from what the API returns', async () => {
    const withheld = await mount(sealedSpec(seal('run_sealed', SCENARIOS.complete(), { populationAdmission: admission('published', 'withheld', 'not_admitted') })))
    expect(withheld.wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).toBe('WithheldNot published for this report.')
    withheld.wrapper.unmount()
    const legacy = await mount(sealedSpec({ manifest: sealedManifest('run_sealed'), cells: SCENARIOS.complete() }))
    expect(legacy.wrapper.get('[data-testid="baseline-population-canvas-unreported"]').text()).toContain('Not reported')
  })

  it('shows twelve tiles for three populations with the provenance line once and no Synthetic chip', async () => {
    const { wrapper } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.threePopulations(), { populationAdmission: admission('published', 'published', 'published') })))
    expect(wrapper.findAll('[data-testid="baseline-provenance-note"]')).toHaveLength(1)
    expect(wrapper.text()).not.toMatch(/Synthetic|real evidence|live evidence/)
    expect(wrapper.findAll('[data-testid="baseline-matrix"] [data-testid^="baseline-tile-"]')).toHaveLength(12)
  })

  it('uses foreground text for every chip label and keeps muted tones on the icon only', async () => {
    const { wrapper } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial(), { populationAdmission: admission('published', 'withheld', 'not_admitted') })))
    const chips = wrapper.findAll('[data-status]')
    expect(chips.map(chip => chip.attributes('data-status'))).toEqual(expect.arrayContaining(['not_yet_due', 'withheld_population', 'not_admitted']))
    for (const chip of chips) expect(chip.classes()).toContain('text-foreground')
    expect(chips.find(chip => chip.attributes('data-status') === 'not_admitted')!.get('svg').classes()).toContain('text-muted-foreground')
  })
})

describe('Baseline report: placeholders the server decides', () => {
  const protocol = (): LearnV2ReportView => {
    const base = reportView({ target: { id: 'run_x', status: 'ended' } })
    return base.status === 'ready'
      ? { ...base, view: { kind: 'placeholder', placeholder: 'protocol_not_frozen' }, refresh: { enabled: false, range: null, block: 'protocol', opensAt: null } }
      : base
  }

  it.each([
    ['protocol', protocol(), 'baseline-banner-protocol', 'Protocol not frozen', 'Nothing to export until the protocol is frozen.'],
    ['failed', { target: { id: 'run_x', status: 'ended' } } as ViewSpec, 'baseline-banner-failed', 'Not available', 'Nothing to export: no sealed report.'],
  ] as const)('%s keeps the grid without data', async (name, spec, banner, chip, note) => {
    const { wrapper } = await mount(spec)
    expect(wrapper.find(`[data-testid="${banner}"]`).exists()).toBe(true)
    const tiles = wrapper.findAll('[data-testid="baseline-matrix"] [data-testid="baseline-placeholder-tile"]')
    expect(tiles).toHaveLength(12)
    expect(tiles[0]!.text()).toContain(chip)
    expect(text(wrapper, 'baseline-export-note')).toBe(note)
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-meta"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-matrix-intro')).not.toContain('Open a cell')
    if (name === 'protocol') expect(text(wrapper, 'baseline-versions')).toContain('Protocolnot frozen')
  })

  it('shows a run that ended without sealing as one honest unavailable state and offers Refresh of its range', async () => {
    clock()
    const { wrapper, api } = await mount({ target: { id: 'run_x', status: 'ended' } })
    expect(text(wrapper, 'baseline-banner-failed')).toBe('This report isn’t availableNothing from this run can be shown, and the server doesn’t give a reason. Refresh to build a new report.')
    expect(wrapper.findAll('[data-testid^="baseline-banner-"]')).toHaveLength(1)
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
  })

  it('treats unverifiable cell pages as a retryable error, never a partial report', async () => {
    const { wrapper, set } = await mount({ ...sealedSpec(), pagesFailed: true })
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    set(sealedSpec())
    await click(wrapper, 'baseline-error-retry')
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-live')).toBe('Checked for the latest report.')
  })

  it('opens on a building run with the server’s last sealed report and its own cutoff visible', async () => {
    const { wrapper } = await mount(BUILDING)
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
    wrapper.unmount()

    const first = await mount({ target: { id: 'run_next', status: 'building', cutoff: FIXTURE_NOW } })
    expect(attr(first.wrapper, 'baseline-report', 'data-placeholder')).toBe('building')
    expect(text(first.wrapper, 'baseline-banner-building')).toContain('Results appear here when it seals')
  })

  it('keeps the fallback seal when the latest run ended, stops polling and enables Refresh', async () => {
    clock()
    const { wrapper, api } = await mount({ target: { id: 'run_next', status: 'ended', cutoff: FIXTURE_NOW }, seal: seal('run_sealed', SCENARIOS.partial()) })
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-banner-latest-unavailable')).toBe('The latest report run isn’t availableAn earlier sealed report for this range is shown instead. Refresh to build a new one.')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.view).toHaveBeenCalledTimes(1)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
  })

  it('does not claim nothing has sealed when the report list is incomplete, and retries the list', async () => {
    const { wrapper, api, set } = await mount({ complete: false })
    expect(attr(wrapper, 'baseline-report', 'data-placeholder')).toBe('list_incomplete')
    expect(text(wrapper, 'baseline-banner-list-incomplete')).toBe('The report list couldn’t be read completelyA report may exist that isn’t listed here. Try again in a moment.')
    expect(wrapper.text()).not.toMatch(/Nothing has sealed|builds the first report|No report yet/)
    expect(wrapper.findAll('[data-testid="baseline-placeholder-tile"]')[0]!.text()).toBe('UnconfirmedReport list incomplete')
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh waits until the report list is read in full.')
    set(sealedSpec())
    await click(wrapper, 'baseline-list-retry')
    expect(api.view).toHaveBeenCalledTimes(2)
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(api.request).not.toHaveBeenCalled()
  })

  it('marks the shown seal unconfirmed and blocks Export while the listing is incomplete', async () => {
    const { wrapper } = await mount({ ...sealedSpec(), complete: false })
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
  })

  it('shows no report yet and refreshes the first range from enrollableFrom, never earlier', async () => {
    clock()
    const { wrapper, api } = await mount({})
    expect(text(wrapper, 'baseline-banner-no-report')).toBe('No report yetNothing has sealed for this cohort. Refresh builds the first report for enrollment from 30 Sep 2026, 12:00 UTC to 1 Dec 2026, 09:00 UTC.')
    expect(api.readCells).not.toHaveBeenCalled()
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_FROZEN_AT, enrollmentEndAt: FIXTURE_NOW, cutoff: FIXTURE_NOW }))
  })

  it('caps the first range at 90 days from enrollableFrom', async () => {
    clock()
    const from = FIXTURE_NOW - 120 * 86_400_000
    const { wrapper, api } = await mount({ enrollableFrom: from })
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: from, enrollmentEndAt: from + 90 * 86_400_000, cutoff: FIXTURE_NOW }))
  })

  it('enables Refresh when enrollableFrom passes without any other change', async () => {
    const now = clock()
    const opens = FIXTURE_NOW + 60_000
    const { wrapper, api } = await mount({ enrollableFrom: opens }, { now })
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh opens after 1 Dec 2026, 09:01 UTC.')
    expect(text(wrapper, 'baseline-banner-no-report')).toBe('No report yetNothing has sealed for this cohort.')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="baseline-refresh-note"]').exists()).toBe(false)
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: opens, enrollmentEndAt: opens + 1, cutoff: opens + 1 }))
  })

  it('enables Refresh when the shown enrollment range ends', async () => {
    const now = clock(FIXTURE_END - 5_000)
    const { wrapper } = await mount(sealedSpec(), { now })
    expect(text(wrapper, 'baseline-refresh-note')).toContain('after enrollment ends')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
    expect(FIXTURE_CUTOFF).toBeGreaterThan(FIXTURE_END)
  })

  it('submits the enrollment bounds the banner shows, with the cutoff taken at submit time', async () => {
    const now = clock()
    const { wrapper, api } = await mount({}, { now })
    expect(text(wrapper, 'baseline-banner-no-report')).toContain(`to ${formatDateTime(FIXTURE_NOW)}`)
    vi.advanceTimersByTime(1_800_000)
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_FROZEN_AT, enrollmentEndAt: FIXTURE_NOW, cutoff: FIXTURE_NOW + 1_800_000 }))
  })
})

describe('Baseline report: Refresh outcomes come from the server', () => {
  it('requests a refresh with the shown range, keeps the sealed report while building and announces the seal', async () => {
    clock()
    const { wrapper, api, set } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    set(BUILDING)
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ viewerGrantId: 'grant_fixture', enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
    expect((api.request.mock.calls[0]![0]).idempotencyKey).toMatch(/^[A-Za-z0-9._~-]{16,128}$/)
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(text(wrapper, 'baseline-banner-building')).toContain('stays unchanged until the new one seals')
    expect(text(wrapper, 'baseline-live')).toBe('Building a new report. The sealed report stays visible until it finishes.')
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')

    set(sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(4 * POLL_MS)
    expect(api.view).toHaveBeenCalledTimes(3)
    await click(wrapper, 'baseline-refresh')
    expect(api.view).toHaveBeenLastCalledWith('run_next')
  })

  it('round 42b: a Refresh whose run closed without sealing settles as ended and re-enables Refresh', async () => {
    clock()
    const { wrapper, api, set } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    set(BUILDING)
    await click(wrapper, 'baseline-refresh')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    set({ ...BUILDING, target: { id: 'run_next', status: 'ended', cutoff: FIXTURE_NOW } })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
    const reads = api.view.mock.calls.length
    await vi.advanceTimersByTimeAsync(4 * POLL_MS)
    expect(api.view.mock.calls.length).toBe(reads)
  })

  it('announces a newer run that seals over an open Refresh as a replacement', async () => {
    const { wrapper, set } = await mount(sealedSpec())
    set(sealedSpec(seal('run_other', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await click(wrapper, 'baseline-refresh')
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
  })

  it('keeps the requested outcome open across a failed read and settles it on the next poll', async () => {
    clock()
    const { wrapper, api, set } = await mount(sealedSpec())
    set(BUILDING)
    await click(wrapper, 'baseline-refresh')
    api.view.mockRejectedValueOnce(new Error('network'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    set(sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
  })

  it(`stops polling after ${STALL_AFTER} failed reads in a row and recovers on Try again`, async () => {
    clock()
    const { wrapper, api, set } = await mount(BUILDING)
    const original = api.view.getMockImplementation()!
    api.view.mockRejectedValue(new Error('network'))
    await vi.advanceTimersByTimeAsync(POLL_MS * (STALL_AFTER + 3))
    expect(api.view).toHaveBeenCalledTimes(1 + STALL_AFTER)
    api.view.mockImplementation(original)
    set(sealedSpec())
    await click(wrapper, 'baseline-unconfirmed-retry')
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
  })

  it('ends the session when the server no longer returns a grant', async () => {
    const { wrapper, set } = await mount(sealedSpec())
    set(noGrantView())
    await click(wrapper, 'baseline-refresh')
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(status(wrapper)).toBe('not_found')
  })

  it('reports a refresh declined because the protocol was re-frozen, without dropping the sealed report', async () => {
    const { wrapper, api, set } = await mount(sealedSpec())
    set(sealedSpec(seal(), { enrollableFrom: FIXTURE_END }))
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await click(wrapper, 'baseline-refresh')
    expect(text(wrapper, 'baseline-banner-notice')).toContain('the protocol isn’t frozen')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
  })

  it('uses neutral copy when a frozen protocol is refused, since only the cutoff can be ahead', async () => {
    const { wrapper, api } = await mount(sealedSpec())
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await click(wrapper, 'baseline-refresh')
    expect(text(wrapper, 'baseline-banner-notice')).toBe('Refresh didn’t startThe report couldn’t start. Try again in a moment.')
    expect(text(wrapper, 'baseline-live')).toBe('Refresh didn’t start')
  })

  it('closes the drawer and focuses the heading when the new view no longer has the open measure', async () => {
    const { wrapper, set } = await mount(sealedSpec(seal('run_sealed', SCENARIOS.partial())))
    await wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).not.toBeNull()
    set({ target: { id: 'run_next', status: 'ended' } })
    ;(wrapper.get('[data-testid="baseline-refresh"]').element as HTMLButtonElement).click()
    await flushPromises()
    expect(attr(wrapper, 'baseline-report', 'data-placeholder')).toBe('failed')
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
  })
})

describe('Baseline report: export', () => {
  it('downloads only the fixed aggregate DTO pages, named after the exported seal', async () => {
    const { created, names } = exportSpies()
    const cells = SCENARIOS.complete()
    const { wrapper, api } = await mount(sealedSpec(seal('run_sealed', cells)))
    await startExport(wrapper)
    expect(api.download).toHaveBeenCalledTimes(Math.ceil(cells.length / 8))
    const exported = JSON.parse(await created[0]!.text())
    expect(names).toEqual(['baseline-report-run_sealed.json'])
    expect(exported.manifest).toMatchObject({ reportRunId: 'run_sealed', provenance: { episodeCount: null, inputBytes: null } })
    expect(exported.pages.flatMap((page: { cells: unknown[] }) => page.cells)).toHaveLength(cells.length)
    expect(JSON.stringify(exported)).not.toMatch(/learnerKey|capabilityKey|submissionId|attemptId|tokenIdentifier|"prompt"|"criteria"|scorePercent/)
    expect(text(wrapper, 'baseline-live')).toBe('Aggregate report downloaded.')
  })

  it('stops an export on a receipt, rereads the view and asks for Refresh', async () => {
    const { created } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec())
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    await startExport(wrapper)
    expect(created).toHaveLength(0)
    expect(text(wrapper, 'baseline-banner-notice')).toContain('Export stopped')
    expect(api.view).toHaveBeenCalledTimes(2)
  })

  it('cancels an export when Refresh changes the shown seal', async () => {
    const { created, clicks } = exportSpies()
    const { wrapper, api, set } = await mount(sealedSpec())
    const page = deferred()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    await startExport(wrapper)
    set(sealedSpec(seal('run_next', SCENARIOS.partial(), { cutoff: FIXTURE_NOW })))
    await click(wrapper, 'baseline-refresh')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    page.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
  })

  it('downloads nothing when the viewer changes after the last page arrives', async () => {
    const { wrapper, api, authority } = await mount(sealedSpec())
    const { created, clicks } = exportSpies()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      const page = await original(id, cursor)
      if (page.status === 'aggregate_page' && page.page.isDone) authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
      return page
    })
    await startExport(wrapper)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
  })

  it('stops the export loop and downloads nothing after unmount', async () => {
    const { wrapper, api } = await mount(sealedSpec())
    const { created } = exportSpies()
    const gate = deferred()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      await gate.promise
      return original(id, cursor)
    })
    await startExport(wrapper)
    wrapper.unmount()
    gate.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
  })
})

describe('Baseline report: session lifecycle', () => {
  async function inFlight(options: Parameters<typeof mount>[1] = {}) {
    const gate = deferred()
    let held = true
    const mounted = await mount(sealedSpec(), options)
    const original = mounted.api.readCells.getMockImplementation()!
    mounted.api.readCells.mockImplementation(async (id, cursor) => {
      if (held) await gate.promise
      return original(id, cursor)
    })
    const session = mounted.reports().session.value!
    void session.load()
    await flushPromises()
    expect(session.reading).toBe(true)
    return { ...mounted, session, release: async () => { held = false; gate.resolve(); await flushPromises() } }
  }
  function expectNoCommit(session: { alive: boolean, activeTimers: number, state: { result: unknown, cells: unknown } }) {
    expect(session.alive).toBe(false)
    expect(session.state.result).toBeNull()
    expect(session.state.cells).toBeNull()
    expect(session.activeTimers).toBe(0)
  }

  it('ends on a change of signed-in principal, commits nothing stale and leaves no timer', async () => {
    const { wrapper, authority, session, release } = await inFlight()
    authority.value = null
    await flushPromises()
    await release()
    expectNoCommit(session)
    expect(status(wrapper)).toBe('waiting')
    expect(wrapper.find('[data-testid^="baseline-tile-"]').exists()).toBe(false)
  })

  it('starts a new session for another account', async () => {
    const { authority, reports, session, release, api } = await inFlight()
    const before = api.view.mock.calls.length
    authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
    await flushPromises()
    await release()
    expectNoCommit(session)
    expect(reports().session.value?.principal).toBe('viewer-b')
    expect(api.view.mock.calls.length).toBe(before + 1)
  })

  it('hides data at token expiry and reads again after renewal', async () => {
    const now = clock()
    const { wrapper, reports, authority, api } = await mount(sealedSpec(), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    const session = reports().session.value!
    await vi.advanceTimersByTimeAsync(4_999)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(session.alive).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeDefined()
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })

  it('rereads at grant expiry and settles on what the server returns', async () => {
    const now = clock()
    const { wrapper, set } = await mount(sealedSpec(seal(), { expiresAt: FIXTURE_NOW + 60_000 }), { now })
    set(noGrantView())
    await vi.advanceTimersByTimeAsync(60_000)
    expect(status(wrapper)).toBe('not_found')
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
  })

  it('ends on pagehide, commits nothing stale and reloads on a back/forward cache restore', async () => {
    const { reports, session, release, reload } = await inFlight()
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await flushPromises()
    await release()
    expectNoCommit(session)
    expect(reports().session.value).toBeNull()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('commits nothing and leaves no timer after unmount', async () => {
    const { wrapper, session, release } = await inFlight()
    wrapper.unmount()
    await release()
    expectNoCommit(session)
  })

  it('shows a neutral recovery state and reads nothing while the session and token accounts disagree', async () => {
    const { wrapper, api, mismatch, reload, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    mismatch.value = true
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(status(wrapper)).toBe('mismatch')
    expect(wrapper.get('[data-testid="baseline-report-mismatch"]').text()).not.toMatch(/baseline|report/i)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(1)
    await click(wrapper, 'baseline-mismatch-reload')
    expect(reload).toHaveBeenCalledTimes(1)
    mismatch.value = false
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(2)
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
  })

  it('runs one poll per interval while a run builds and lets the newest overlapping load win', async () => {
    clock()
    const { wrapper, api, reports } = await mount(BUILDING)
    for (let tick = 1; tick <= 3; tick++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(api.view).toHaveBeenCalledTimes(tick + 1)
    }
    const session = reports().session.value!
    await Promise.all([session.load(), session.load(), session.load()])
    expect(api.view).toHaveBeenCalledTimes(7)
    expect(session.activeTimers).toBeGreaterThan(0)
    wrapper.unmount()
    expect(session.alive).toBe(false)
    expect(session.activeTimers).toBe(0)
  })
})

describe('Baseline report: refusals fail closed', () => {
  it('ends on an audited denial of the view and shows the denied state', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.view.mockRejectedValue(refused('report_access_denied'))
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('denied')
    expect(wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'baseline-banner-denied')).toContain('Ask the project owner')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-export-note')).toBe('Export needs a viewer grant.')
    expect(useState('learn-report-denied-account').value).toBe('viewer-a')
  })

  it.each([
    ['a cell page read', 'readCells'],
    ['a refresh request', 'request'],
    ['an export page', 'download'],
  ] as const)('rereads the view, never the account denial, after an audited denial from %s', async (_name, method) => {
    const { created } = exportSpies()
    const { wrapper, api, reports } = await mount(sealedSpec())
    api[method].mockRejectedValueOnce(refused('report_access_denied'))
    if (method === 'readCells') await reports().session.value!.load()
    if (method === 'request') await click(wrapper, 'baseline-refresh')
    if (method === 'download') await startExport(wrapper)
    await flushPromises()
    expect(reports().session.value?.alive).toBe(true)
    expect(status(wrapper)).toBe('active')
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(useState('learn-report-refused-account').value).toBeNull()
    expect(created).toHaveLength(0)
  })

  it('fails closed when the same seal refuses its pages twice', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.readCells.mockRejectedValue(refused('report_access_denied'))
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('failed')
    expect(wrapper.find('[data-testid^="baseline-tile-"]').exists()).toBe(false)
  })

  it('signs out on an unauthenticated refusal', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.view.mockRejectedValue(refused('report_unauthenticated'))
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('signed_out')
  })

  it('#673.2: a refusal elsewhere during a poll still rereads and clears the gate', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const gate = deferred()
    api.view.mockImplementationOnce(async () => {
      await gate.promise
      throw new Error('network')
    })
    void session.load()
    await flushPromises()
    const refusal = useState<{ account: string, at: number, reason: string } | null>('learn-report-refused-account')
    const stamps = useState<number>('learn-report-discovery-clock')
    refusal.value = { account: 'viewer-a', at: ++stamps.value, reason: 'denied' }
    await flushPromises()
    gate.resolve()
    await flushPromises()
    expect(refusal.value).toBeNull()
    expect(status(wrapper)).toBe('active')
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(false)
  })
})

describe('Baseline report: copy reference', () => {
  it('copies the shown seal and announces each copy', async () => {
    const writeText = clipboard()
    const { wrapper } = await mount(sealedSpec())
    await copy(wrapper)
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Report run_sealed · cutoff 2026-11-24T06:00:00.000Z'))
    expect(text(wrapper, 'baseline-live')).toMatch(/^Copied report reference /)
    const first = text(wrapper, 'baseline-live')
    await copy(wrapper)
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(text(wrapper, 'baseline-live')).toBe(first)
  })

  it('announces a clipboard failure', async () => {
    clipboard(async () => { throw new Error('denied') })
    const { wrapper } = await mount(sealedSpec())
    await copy(wrapper)
    expect(text(wrapper, 'baseline-live')).toBe('Couldn’t copy the report reference.')
  })

  it('keeps Export and Copy off while a Refresh command is pending', async () => {
    const writeText = clipboard()
    const { wrapper, api, reports } = await mount(sealedSpec())
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await click(wrapper, 'baseline-refresh')
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
    expect(await reports().session.value!.copyReference(text => navigator.clipboard.writeText(text))).toBe(false)
    expect(writeText).not.toHaveBeenCalled()
    request.resolve({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await flushPromises()
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeUndefined()
  })
})

describe('Baseline report: export stops', () => {
  it('reports a failed export page and downloads nothing', async () => {
    const { created } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec())
    api.download.mockRejectedValueOnce(new Error('network'))
    await startExport(wrapper)
    expect(created).toHaveLength(0)
    expect(text(wrapper, 'baseline-banner-notice')).toBe('Export failedNothing was downloaded.')
  })

  it('stops before the next page when the grant expires mid-export', async () => {
    const now = clock()
    const { created, clicks } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec(seal(), { expiresAt: FIXTURE_NOW + 60_000 }), { now })
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      vi.advanceTimersByTime(60_000)
      return original(id, cursor)
    })
    await startExport(wrapper)
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
  })

  it('cancels an export in progress as soon as Refresh starts, even if the seal stays the same', async () => {
    const { created } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec())
    const page = deferred()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await startExport(wrapper)
    await click(wrapper, 'baseline-refresh')
    page.resolve()
    await flushPromises()
    request.resolve({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
  })
})

describe('Baseline report: continuation pages', () => {
  it('rereads the view once when a continuation page returns a receipt', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.readCells.mockResolvedValueOnce(failedReceipt() as never)
    await reports().session.value!.load()
    expect(api.view).toHaveBeenCalledTimes(3)
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    api.readCells.mockResolvedValueOnce(failedReceipt() as never)
    await reports().session.value!.load()
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    expect(status(wrapper)).toBe('active')
  })

  it('keeps the shown seal unconfirmed when a continuation page fails', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.readCells.mockRejectedValueOnce(new Error('network'))
    await reports().session.value!.load()
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(attr(wrapper, 'baseline-export', 'disabled')).toBeDefined()
  })

  it('fails the read instead of paging forever', async () => {
    const page = cellPages('run_sealed', SCENARIOS.complete())[1]!
    const { wrapper, api } = await mount(sealedSpec(), { setup: api => api.readCells.mockImplementation(async () => ({ ...page, isDone: false, cursor: '8' })) })
    expect(api.readCells).toHaveBeenCalledTimes(reportPageLimit())
    expect(status(wrapper)).toBe('failed')
  })
})

describe('Baseline report: reads settle in order', () => {
  it('drops an older view that arrives after a newer one', async () => {
    const { wrapper, api, set, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const older = deferred<LearnV2ReportView>()
    api.view.mockImplementationOnce(() => older.promise)
    void session.load()
    set(sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await session.load()
    older.resolve(reportView({ inline: 8, ...sealedSpec(seal('run_old', SCENARIOS.partial())) }))
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(api.readCells.mock.calls.every(([id]) => id === 'run_sealed' || id === 'run_next')).toBe(true)
  })

  it('keeps one polite live region while notices and banners show', async () => {
    const { wrapper, api } = await mount(sealedSpec())
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await click(wrapper, 'baseline-refresh')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(true)
    expect(wrapper.findAll('[aria-live]')).toHaveLength(1)
    expect(wrapper.findAll('[role="status"]')).toHaveLength(1)
  })

  it('clears a notice when another viewer’s build starts over the same seal', async () => {
    const { wrapper, api, set, reports } = await mount(sealedSpec())
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await click(wrapper, 'baseline-refresh')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(true)
    set({ ...BUILDING, seal: seal() })
    await reports().session.value!.load()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
  })
})

describe('Baseline report: Refresh recovery', () => {
  it('keeps polling after a failed read right after Refresh is accepted, then lends focus to Try again when reads stall', async () => {
    clock()
    const { wrapper, api, set } = await mount(sealedSpec())
    const original = api.view.getMockImplementation()!
    api.view.mockRejectedValue(new Error('network'))
    const refresh = wrapper.get('[data-testid="baseline-refresh"]').element as HTMLButtonElement
    refresh.focus()
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.view).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(POLL_MS * STALL_AFTER)
    expect(api.view).toHaveBeenCalledTimes(1 + STALL_AFTER)
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-unconfirmed-retry"]').element)
    api.view.mockImplementation(original)
    set(sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await click(wrapper, 'baseline-unconfirmed-retry')
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
  })

  it('moves focus from Try again to Refresh once the error clears', async () => {
    const { wrapper, set } = await mount({ ...sealedSpec(), pagesFailed: true })
    const retry = wrapper.get('[data-testid="baseline-error-retry"]').element as HTMLButtonElement
    retry.focus()
    set(sealedSpec())
    await click(wrapper, 'baseline-error-retry')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-refresh"]').element)
  })

  it('keeps focus on Refresh when the server declines it', async () => {
    const { wrapper, api } = await mount(sealedSpec())
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    const refresh = wrapper.get('[data-testid="baseline-refresh"]').element as HTMLButtonElement
    refresh.focus()
    await click(wrapper, 'baseline-refresh')
    await flushPromises()
    expect(document.activeElement).toBe(refresh)
  })

  it('rereads the view on a disabled Refresh receipt instead of showing a notice', async () => {
    const { wrapper, api, set } = await mount(sealedSpec())
    api.request.mockResolvedValueOnce({ version: VERSION, status: 'disabled', reasonCodes: ['disabled', 'protocol_not_frozen'] })
    set({ version: VERSION, status: 'disabled' })
    await click(wrapper, 'baseline-refresh')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    expect(status(wrapper)).toBe('not_found')
  })
})

describe('Baseline report: credentials', () => {
  it('offers Reload when an expired token is not renewed', async () => {
    const now = clock()
    const { wrapper } = await mount(sealedSpec(), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('loading')
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS)
    expect(status(wrapper)).toBe('auth_failed')
    expect(wrapper.find('[data-testid="baseline-auth-reload"]').exists()).toBe(true)
  })

  it('keeps the report hidden after renewal until the new read commits', async () => {
    const now = clock()
    const { wrapper, api, authority } = await mount(sealedSpec(), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    await vi.advanceTimersByTimeAsync(5_000)
    const read = deferred<LearnV2ReportView>()
    api.view.mockImplementationOnce(() => read.promise)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    read.resolve(reportView({ inline: 8, now: Date.now(), ...sealedSpec() }))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })

  it('records a refusal that arrives after its session ended', async () => {
    const { api, reports } = await mount(sealedSpec())
    const page = deferred<LearnV2ReportCells>()
    api.readCells.mockImplementationOnce(() => page.promise)
    void reports().session.value!.load()
    await flushPromises()
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    page.reject(refused('report_access_denied'))
    await flushPromises()
    expect(useState<{ account: string } | null>('learn-report-refused-account').value?.account).toBe('viewer-a')
  })
})

describe('Baseline report: two controllers', () => {
  async function mountPair(found: () => LearnV2ReportDiscovery, initial: Server) {
    const { api, set } = transport(initial, () => FIXTURE_NOW)
    const discover = vi.fn(async () => found())
    const authority = computed<ReportAuthority>(() => VIEWER)
    const viewer = { authority, account: computed(() => VIEWER.principal), current: () => VIEWER, mismatch: computed(() => false), refresh: vi.fn() }
    useState('learn-report-denied-account').value = null
    useState('learn-report-refused-account').value = null
    let page: ReportSessions | null = null
    let sidebar: ReportSessions | null = null
    const Host = defineComponent({
      setup() {
        page = useReportSessions({ full: true, enabled: true, viewer, transport: api, reload: vi.fn() })
        sidebar = useReportSessions({ full: false, enabled: true, viewer, discover, reload: vi.fn() })
        return () => h(ReportScreen, { reports: page! })
      },
    })
    const wrapper = await mountSuspended(Host, { attachTo: document.body })
    hosts.push(wrapper)
    await flushPromises()
    return { wrapper, api, set, discover, page: () => page!, sidebar: () => sidebar! }
  }

  it('settles when neither controller has a grant', async () => {
    const { api, discover, page, sidebar } = await mountPair(() => ({ ...discovery(), grants: [] }), noGrantView())
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(1)
    expect(discover).toHaveBeenCalledTimes(1)
    expect(page().status.value).toBe('not_found')
    expect(sidebar().status.value).toBe('not_found')
  })

  it('stops rereading once both controllers have lost a shown grant', async () => {
    const { api, set, discover, page, sidebar } = await mountPair(() => discovery({ reportRunId: 'run_sealed' }), sealedSpec())
    expect(sidebar().status.value).toBe('active')
    set(noGrantView())
    discover.mockResolvedValue({ ...discovery(), grants: [] })
    await page().session.value!.load()
    await flushPromises()
    expect(page().status.value).toBe('not_found')
    expect(sidebar().status.value).toBe('not_found')
    expect(discover).toHaveBeenCalledTimes(2)
    expect(api.view).toHaveBeenCalledTimes(3)
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
    expect(api.view).toHaveBeenCalledTimes(3)
  })
})

describe('Baseline report: renewal after expiry', () => {
  async function expired() {
    const now = clock()
    const mounted = await mount(sealedSpec(), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(attr(mounted.wrapper, 'baseline-report', 'data-view')).toBe('loading')
    const renew = async () => {
      mounted.authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
      await flushPromises()
    }
    return { ...mounted, renew }
  }

  it('shows the retryable failure, not Reload, when the renewed read fails', async () => {
    const { wrapper, api, renew } = await expired()
    api.view.mockRejectedValueOnce(new Error('network'))
    await renew()
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS)
    expect(status(wrapper)).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    await click(wrapper, 'baseline-discovery-retry')
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })

  it('reaches not found, not Reload, when the renewed read finds no grant', async () => {
    const { wrapper, set, renew } = await expired()
    set(noGrantView())
    await renew()
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS)
    expect(status(wrapper)).toBe('not_found')
  })

  it('waits for a slow renewed read past the handshake deadline without offering Reload', async () => {
    const { wrapper, api, renew } = await expired()
    const read = deferred<LearnV2ReportView>()
    api.view.mockImplementationOnce(() => read.promise)
    await renew()
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS + 1_000)
    expect(status(wrapper)).toBe('waiting')
    read.resolve(reportView({ inline: 8, now: Date.now(), ...sealedSpec() }))
    await flushPromises()
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })
})

describe('Baseline report: a grant that expired before the response arrived', () => {
  const stale = () => reportView({ inline: 8, ...sealedSpec(), expiresAt: FIXTURE_NOW - 1 })

  it('hides the report, rereads once and recovers', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.view.mockResolvedValueOnce(stale())
    await reports().session.value!.load()
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(3)
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })

  it('fails closed after a second stale grant instead of looping', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    api.view.mockResolvedValue(stale())
    await reports().session.value!.load()
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(3)
    expect(status(wrapper)).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    await flushPromises()
    expect(api.view).toHaveBeenCalledTimes(3)
  })
})

describe('Baseline report: superseded and cancelled work stays quiet', () => {
  it('stops paging a superseded read before its next continuation page', async () => {
    const cells = SCENARIOS.threePopulations()
    expect(cells.length).toBeGreaterThan(16)
    const { api, reports } = await mount(sealedSpec(seal('run_sealed', cells)))
    const session = reports().session.value!
    const page = deferred()
    const original = api.readCells.getMockImplementation()!
    api.readCells.mockImplementationOnce(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    void session.load()
    await flushPromises()
    await session.load()
    const after = api.readCells.mock.calls.length
    page.resolve()
    await flushPromises()
    expect(api.readCells.mock.calls.length).toBe(after)
    expect(api.readCells.mock.calls.slice(-3).map(([, cursor]) => cursor)).toEqual(['8', '8', '16'])
  })

  it('a cancelled export neither raises a notice nor rereads when its page fails', async () => {
    const { created } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec())
    const page = deferred<never>()
    api.download.mockImplementationOnce(() => page.promise)
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await startExport(wrapper)
    await click(wrapper, 'baseline-refresh')
    const reads = api.view.mock.calls.length
    page.reject(new Error('network'))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    expect(api.view).toHaveBeenCalledTimes(reads)
    expect(created).toHaveLength(0)
    request.resolve({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await flushPromises()
  })
})

describe('Baseline report: cancelled exports stay cancelled', () => {
  it('ignores a receipt for an export that Refresh cancelled', async () => {
    const { created } = exportSpies()
    const { wrapper, api } = await mount(sealedSpec())
    const page = deferred<never>()
    api.download.mockImplementationOnce(async () => {
      await page.promise.catch(() => {})
      return failedReceipt() as never
    })
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await startExport(wrapper)
    await click(wrapper, 'baseline-refresh')
    const reads = api.view.mock.calls.length
    page.reject(new Error('settled'))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    expect(api.view).toHaveBeenCalledTimes(reads)
    expect(created).toHaveLength(0)
    request.resolve({ version: VERSION, status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    await flushPromises()
  })

  it('keeps an export cancelled by recovery from clobbering the next export', async () => {
    const { created, names } = exportSpies()
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const { holds } = heldDownloads(api)
    await startExport(wrapper)
    expect(holds).toHaveLength(1)
    const refusal = useState<{ account: string, at: number, reason: string } | null>('learn-report-refused-account')
    const stamps = useState<number>('learn-report-discovery-clock')
    refusal.value = { account: 'viewer-a', at: ++stamps.value, reason: 'denied' }
    await flushPromises()
    expect(session.state.exporting).toBe(false)
    expect(attr(wrapper, 'baseline-report', 'data-view')).toBe('sealed')
    await startExport(wrapper)
    expect(holds).toHaveLength(2)
    expect(session.state.exporting).toBe(true)
    holds[0]!.resolve()
    await flushPromises()
    expect(session.state.exporting).toBe(true)
    expect(api.download).toHaveBeenCalledTimes(2)
    for (let index = 1; index < 10 && !created.length; index++) {
      holds[index]!.resolve()
      await flushPromises()
    }
    expect(created).toHaveLength(1)
    expect(names).toEqual(['baseline-report-run_sealed.json'])
  })

  it('stops an export when a read replaces the shown seal', async () => {
    const { created } = exportSpies()
    const { wrapper, api, set, reports } = await mount(sealedSpec())
    const { holds } = heldDownloads(api)
    await startExport(wrapper)
    set(sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW })))
    await reports().session.value!.load()
    expect(reports().session.value!.state.exporting).toBe(false)
    holds[0]!.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
  })

  it('stops an export when the token expires', async () => {
    const now = clock()
    const { created } = exportSpies()
    const { wrapper, api, reports } = await mount(sealedSpec(), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    const { holds } = heldDownloads(api)
    await startExport(wrapper)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(reports().session.value!.state.exporting).toBe(false)
    holds[0]!.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
  })
})

describe('Baseline report: token expiry supersedes reads', () => {
  it('aborts an in-flight read without paging further or settling the open Refresh', async () => {
    const now = clock()
    const cells = SCENARIOS.threePopulations()
    const { wrapper, api, set, reports } = await mount(sealedSpec(seal('run_sealed', cells)), { now, authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + POLL_MS + 1_000 } })
    const session = reports().session.value!
    set({ target: { id: 'run_next', status: 'building', cutoff: FIXTURE_NOW }, seal: seal('run_sealed', cells) })
    await click(wrapper, 'baseline-refresh')
    expect(session.state.refresh).toBe('run_next')
    set(sealedSpec(seal('run_next', cells, { cutoff: FIXTURE_NOW })))
    const page = deferred()
    const original = api.readCells.getMockImplementation()!
    api.readCells.mockImplementationOnce(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(session.state.loading).toBe(true)
    const pages = api.readCells.mock.calls.length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(session.state.expired).toBe(true)
    expect(session.state.loading).toBe(false)
    page.resolve()
    await flushPromises()
    expect(api.readCells).toHaveBeenCalledTimes(pages)
    expect(session.state.refresh).toBe('run_next')
    expect(text(wrapper, 'baseline-live')).not.toBe('The new report sealed and is now shown.')
  })
})

describe('Baseline report: cancelled Refreshes stay cancelled', () => {
  it('ignores a requested receipt for a Refresh that recovery cancelled', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await click(wrapper, 'baseline-refresh')
    expect(session.state.requesting).toBe(true)
    recover(session)
    await flushPromises()
    expect(session.state.requesting).toBe(false)
    request.resolve(requested('run_stale'))
    await flushPromises()
    expect(session.state.refresh).toBeNull()
    expect(attr(wrapper, 'baseline-refresh', 'disabled')).toBeUndefined()
    expect(api.view).not.toHaveBeenCalledWith('run_stale')
  })

  it('keeps a cancelled Refresh from overwriting the Refresh that replaced it', async () => {
    const { wrapper, api, set, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const first = deferred<LearnV2ReportRequest>()
    const second = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await click(wrapper, 'baseline-refresh')
    recover(session)
    await flushPromises()
    await click(wrapper, 'baseline-refresh')
    expect(api.request).toHaveBeenCalledTimes(2)
    first.resolve(requested('run_stale'))
    await flushPromises()
    expect(session.state.refresh).toBeNull()
    expect(session.state.requesting).toBe(true)
    set(BUILDING)
    second.resolve(requested('run_next'))
    await flushPromises()
    expect(session.state.refresh).toBe('run_next')
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(api.view).not.toHaveBeenCalledWith('run_stale')
  })

  it('drops a Refresh notice that recovery cancels while it is being posted', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await click(wrapper, 'baseline-refresh')
    api.view.mockImplementation(() => deferred<LearnV2ReportView>().promise)
    request.reject(new Error('network'))
    for (let tick = 0; tick < 50 && session.state.requesting; tick++) await Promise.resolve()
    expect(session.state.requesting).toBe(false)
    recover(session)
    await flushPromises()
    expect(session.state.notice).toBeNull()
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
  })

  it('does not announce a download that recovery cancelled during delivery', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:baseline')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      api.view.mockImplementation(() => deferred<LearnV2ReportView>().promise)
      queueMicrotask(() => recover(session))
    })
    await startExport(wrapper)
    expect(clicks).toHaveBeenCalledTimes(1)
    expect(session.state.event?.text ?? '').not.toBe('Aggregate report downloaded.')
  })

  it('cancels an in-flight Refresh when its seal refuses twice and the session fails closed', async () => {
    const { wrapper, api, reports } = await mount(sealedSpec())
    const session = reports().session.value!
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await click(wrapper, 'baseline-refresh')
    api.readCells.mockResolvedValueOnce(failedReceipt() as never).mockRejectedValue(refused('report_access_denied'))
    await session.load()
    await flushPromises()
    expect(status(wrapper)).toBe('failed')
    expect(session.state.requesting).toBe(false)
    const reads = api.view.mock.calls.length
    request.resolve(requested('run_next'))
    await flushPromises()
    expect(status(wrapper)).toBe('failed')
    expect(session.state.refresh).toBeNull()
    expect(api.view).toHaveBeenCalledTimes(reads)
  })
})

describe('Baseline report: a read that finds the token expired by server time', () => {
  const SHORT: ReportAuthority = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 60_000 }

  it('keeps the open Refresh for the renewed read', async () => {
    const now = clock()
    const { wrapper, api, set, authority, reports } = await mount(sealedSpec(), { now, authority: SHORT })
    const session = reports().session.value!
    set(BUILDING)
    await click(wrapper, 'baseline-refresh')
    expect(session.state.refresh).toBe('run_next')
    const sealedNext = sealedSpec(seal('run_next', SCENARIOS.complete(), { cutoff: FIXTURE_NOW }))
    set({ ...sealedNext, now: SHORT.expiresAt })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(session.state.expired).toBe(true)
    expect(session.state.loading).toBe(false)
    expect(session.state.refresh).toBe('run_next')
    expect(session.activeTimers).toBe(0)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    set(sealedNext)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    expect(api.view).toHaveBeenLastCalledWith('run_next')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
  })

  it('cancels an in-flight export', async () => {
    const now = clock()
    const { created } = exportSpies()
    const { wrapper, api, set, reports } = await mount(sealedSpec(), { now, authority: SHORT })
    const session = reports().session.value!
    const { holds } = heldDownloads(api)
    await startExport(wrapper)
    expect(session.state.exporting).toBe(true)
    set({ ...sealedSpec(), now: SHORT.expiresAt })
    await session.load()
    expect(session.state.expired).toBe(true)
    expect(session.state.exporting).toBe(false)
    holds[0]!.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
  })

  it('cancels an in-flight Refresh', async () => {
    const now = clock()
    const { wrapper, api, set, reports } = await mount(sealedSpec(), { now, authority: SHORT })
    const session = reports().session.value!
    const request = deferred<LearnV2ReportRequest>()
    api.request.mockReturnValueOnce(request.promise)
    await click(wrapper, 'baseline-refresh')
    set({ ...sealedSpec(), now: SHORT.expiresAt })
    await session.load()
    expect(session.state.expired).toBe(true)
    expect(session.state.requesting).toBe(false)
    request.resolve(requested('run_next'))
    await flushPromises()
    expect(session.state.refresh).toBeNull()
    expect(api.view).not.toHaveBeenCalledWith('run_next')
  })
})
