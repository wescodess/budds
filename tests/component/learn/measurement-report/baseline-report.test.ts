import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, ref, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { POPULATIONS, formatDateTime, type ReportTransport } from '~/components/learn/measurement-report/model'
import { useReportSessions, type ReportSessions } from '~/components/learn/measurement-report/useReportSessions'
import { REPORT_PAGE_LIMIT } from '~/components/learn/measurement-report/reportPages'
import { POLL_MS, READ_DEADLINE_MS, STALL_AFTER } from '~/components/learn/measurement-report/reportSession'
import { HANDSHAKE_MS, type ReportAuthority } from '~/components/learn/measurement-report/useReportViewer'
import type { LearnV2Report, LearnV2ReportCells, LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { LEARN_MEASUREMENT_STORAGE_LIMITS } from '~~/shared/learn-v2-measurement-storage-manifest'
import {
  FIXTURE_CUTOFF, FIXTURE_END, FIXTURE_FROZEN_AT, FIXTURE_NOW, FIXTURE_START, SCENARIOS, admission, aggregatePage, cellPages, discovery,
  failedReceipt, publishedCell, sealedManifest, unavailableManifest, type RunRef,
} from '~~/tests/fixtures/learn-v2-baseline-dashboard'

type Run = { manifest: LearnV2Report, exact?: LearnV2Report, cells?: ReturnType<typeof SCENARIOS.complete> }
const refused = (code: string) => Object.assign(new ConvexError({ code, message: 'redacted' }), { message: 'Server Error' })

function transport(runs: Record<string, Run | Error>) {
  const read = (id: string) => {
    const run = runs[id]
    if (!run) throw new Error(`Unknown run ${id}`)
    if (run instanceof Error) throw run
    return run
  }
  const pages = (id: string) => cellPages(id, read(id).cells ?? [])
  const pageAt = (id: string, cursor: string | null) => pages(id)[cursor === null ? 0 : Number(cursor) / 8]!
  const api = {
    readManifest: vi.fn(async (id: string, exactRun?: boolean) => (exactRun && read(id).exact) || read(id).manifest),
    readCells: vi.fn(async (id: string, cursor: string | null) => read(id).manifest.status === 'sealed' ? pageAt(id, cursor) : read(id).manifest),
    request: vi.fn(async () => ({ version: 'learn-v2.measurement-report.v3' as const, status: 'requested' as const, reportRunId: 'run_next' as never })),
    download: vi.fn(async (id: string, cursor: string | null) => aggregatePage(read(id).manifest, pageAt(id, cursor))),
  }
  return api as typeof api & ReportTransport
}

type Api = ReturnType<typeof transport>
const hosts: { unmount: () => void }[] = []
const VIEWER: ReportAuthority = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER }

async function mount(found: LearnV2ReportDiscovery, runs: Record<string, Run | Error> | Api, now: () => number = () => FIXTURE_NOW,
  options: { authority?: ReportAuthority | null, failFirstDiscovery?: boolean, denyDiscovery?: boolean } = {}) {
  const api = typeof (runs as Api).readManifest === 'function' ? runs as Api : transport(runs as Record<string, Run | Error>)
  const fixture = { found }
  const discover = vi.fn(async () => fixture.found)
  if (options.failFirstDiscovery) discover.mockRejectedValueOnce(new Error('network'))
  if (options.denyDiscovery) discover.mockRejectedValue(refused('report_access_denied'))
  const authority = ref<ReportAuthority | null>(options.authority === undefined ? VIEWER : options.authority)
  const mismatch = ref(false)
  const live = ref(true)
  const reload = vi.fn()
  const viewer = {
    authority: computed(() => mismatch.value ? null : authority.value),
    account: computed(() => authority.value?.principal ?? null),
    current: () => live.value && !mismatch.value ? authority.value : null,
    mismatch: computed(() => mismatch.value),
    refresh: vi.fn(),
  }
  useState('learn-report-denied-account').value = null
  useState('learn-report-refused-account').value = null
  let reports: ReportSessions | null = null
  const Host = defineComponent({
    setup() {
      reports = useReportSessions({ full: true, enabled: true, viewer, discover, transport: api, now, reload })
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
  return {
    wrapper, api, discover, authority, mismatch, live, reload, refresh: viewer.refresh,
    setFound: (next: LearnV2ReportDiscovery) => { fixture.found = next },
    reports: () => reports!,
  }
}
const sealedRun = (id = 'run_sealed'): RunRef => ({ reportRunId: id })
const text = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper'], id: string) => wrapper.get(`[data-testid="${id}"]`).text()
const FULL = admission('published', 'not_admitted', 'not_admitted')
const BUILDING = unavailableManifest('building', ['report_building'])
const empty = (): LearnV2ReportDiscovery => ({ ...discovery(), grants: [] })

beforeAll(async () => {
  (await mountSuspended(defineComponent({ render: () => null }))).unmount()
})
afterEach(() => {
  for (const host of hosts.splice(0)) host.unmount()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('Baseline report: sealed results', () => {
  it('renders complete coverage, its denominators, strata and provenance without calling coverage a pass', async () => {
    const { wrapper, api } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    expect(api.readManifest).toHaveBeenCalledWith('run_sealed')
    expect(api.readCells).toHaveBeenCalledTimes(Math.ceil(SCENARIOS.complete().length / 8))
    const tile = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(tile.text()).toContain('Complete coverage')
    expect(tile.text()).toContain('+14.2 pp')
    expect(tile.text()).toContain('36 of 36 episodes paired')
    expect(tile.text()).toMatch(/Keyed\s*\+14\.2 pp\s*· 36\/36/)
    expect(tile.findAll('span.text-muted-foreground').map(span => span.text())).toContain('· 36/36')
    expect(tile.text()).toMatch(/Rubric\s*\+9\.5 pp\s*· 12\/12/)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-30"]').text()).toContain('−4.3 pp')
    expect(wrapper.get('[data-testid="baseline-tile-today-fm-7"]').text()).toContain('22.7%')
    expect(wrapper.text()).not.toMatch(/\bpass(ed)?\b(?! the)/i)
    expect(text(wrapper, 'baseline-meta')).toBe('Enrollment 1 Oct 2026 to 1 Nov 2026 · Cutoff 24 Nov 2026, 06:00 UTC · Extracted 24 Nov 2026, 06:09 UTC')
    expect(text(wrapper, 'baseline-legacy')).toContain('unverifiable provenance: 2')
    expect(text(wrapper, 'baseline-provenance-note')).toBe('Evidence provenance unknown. This report doesn’t record whether its evidence is synthetic or\u00a0live.')
    expect(wrapper.find('[data-testid="baseline-banner-provenance"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-versions')).toContain('learn-v2.report-code.c6.2.v9')
    expect(text(wrapper, 'baseline-versions')).toContain('sha256:7d10…7d10')
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-not_admitted"]').text())
      .toBe('Not admittedAll four measures withheld for this population.0 admitted. Today with Canvas check joins only after owner approval.')
    expect(wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text())
      .toBe('Not admittedAll four measures withheld for this population.0 admitted. Canvas joins only after owner approval.')
    expect(wrapper.find('[data-testid="baseline-population-canvas-not_admitted"]').text()).not.toMatch(/considered/)
    expect(text(wrapper, 'baseline-matrix-intro')).toContain('Open a cell for its denominators.')
    wrapper.unmount()
  })

  it('opens a keyboard-reachable drawer with coverage, outcomes, starting bands, forms and quality', async () => {
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } })
    const trigger = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(trigger.attributes('aria-haspopup')).toBe('dialog')
    await trigger.trigger('click')
    await flushPromises()
    const drawer = document.querySelector('[data-testid="baseline-drawer"]') as HTMLElement
    expect(drawer).not.toBeNull()
    expect(drawer.getAttribute('role')).toBe('dialog')
    expect(document.activeElement?.getAttribute('data-slot')).toBe('sheet-close')
    expect(document.querySelector('[data-slot="sheet-overlay"]')?.className).toContain('bg-background/70')
    expect(drawer.textContent).toContain('Verified learning gain, day 7')
    expect(drawer.textContent).toContain('Comparable pairs12 (40%)')
    expect(drawer.textContent).toContain('Delayed check missing')
    expect(drawer.textContent).toContain('Cold 0–39')
    expect(drawer.textContent).toContain('Form B')
    expect(drawer.textContent).toContain('Missing-outcome bounds0.0 to +70.0 pp')
    expect(drawer.textContent).toContain('Paste or focus flags4 flagged, 0 unknown')
    expect(drawer.textContent).toContain('Fewer than five learners, so the value is withheld')
    expect(drawer.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain('observed +25.0 pp')
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(trigger.element)
    wrapper.unmount()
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
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } })
    const tile = wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]')
    await tile.trigger('click')
    await flushPromises()
    expect(document.activeElement?.getAttribute('data-slot')).toBe('sheet-close')
    close()
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(tile.element)
    wrapper.unmount()
  })

  it('shows partial, suppressed, pending and negative cells as their own states', async () => {
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } })
    const partial = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()
    expect(partial).toContain('Partial')
    expect(partial).toContain('12 of 30 episodes paired, observed only')
    expect(partial).toMatch(/Rubric\s*Withheld/)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-30"]').text()).toContain('−12.5 pp')
    const pending = wrapper.get('[data-testid="baseline-tile-today-fm-30"]').text()
    expect(pending).toContain('Not yet due')
    expect(pending).toContain('12 not yet due')
    expect(pending).not.toContain('0.0%')
    wrapper.unmount()
  })

  it('shows the page-level provenance-unknown line on every sealed report and never a Synthetic chip', async () => {
    const all = admission('published', 'published', 'published')
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: all }), cells: SCENARIOS.threePopulations() } })
    expect(text(wrapper, 'baseline-provenance-note')).toContain('Evidence provenance unknown')
    expect(wrapper.findAll('[data-testid="baseline-provenance-note"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="baseline-matrix"] [data-testid="baseline-provenance-note"]').exists()).toBe(false)
    expect(wrapper.find('[role="status"][data-testid="baseline-provenance-note"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/Synthetic|real evidence|live evidence/)
    expect(wrapper.find('.border-dashed [data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-testid="baseline-matrix"] [data-testid^="baseline-tile-"]')).toHaveLength(12)
    expect(wrapper.get('[data-testid="baseline-tile-canvas-fm-30"]').text()).toContain('No eligible population')
    wrapper.unmount()
  })

  it('renders not-admitted, withheld and unreported populations from what the API returns', async () => {
    const withheld = admission('published', 'withheld', 'not_admitted')
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: withheld }), cells: SCENARIOS.complete() } })
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).toBe('WithheldNot published for this report.')
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).not.toMatch(/fewer than|five|none/i)
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).not.toMatch(/considered|admitted/)
    const canvas = wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text()
    expect(canvas).toBe('Not admittedAll four measures withheld for this population.0 admitted. Canvas joins only after owner approval.')
    wrapper.unmount()

    const legacy = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed'), cells: SCENARIOS.complete() } })
    expect(legacy.wrapper.get('[data-testid="baseline-population-canvas-unreported"]').text()).toContain('Not reported')
    expect(legacy.wrapper.find('[data-testid="baseline-population-canvas-not_admitted"]').exists()).toBe(false)
    legacy.wrapper.unmount()
  })
})

describe('Baseline report: status chips', () => {
  it('uses foreground text for every chip label and keeps muted tones on the icon only', async () => {
    const withheld = admission('published', 'withheld', 'not_admitted')
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: withheld }), cells: SCENARIOS.partial() } })
    const chips = wrapper.findAll('[data-status]')
    expect(chips.map(chip => chip.attributes('data-status'))).toEqual(expect.arrayContaining(['not_yet_due', 'withheld_population', 'not_admitted']))
    for (const chip of chips) {
      expect(chip.classes()).toContain('text-foreground')
      expect(chip.classes()).not.toContain('text-muted-foreground')
    }
    const muted = chips.find(chip => chip.attributes('data-status') === 'not_admitted')!
    expect(muted.get('svg').classes()).toContain('text-muted-foreground')
    wrapper.unmount()
  })
})

describe('Baseline report: unavailable states keep the grid', () => {
  it.each([
    ['protocol', unavailableManifest('unavailable', ['protocol_not_frozen']), 'baseline-banner-protocol', 'Protocol not frozen', 'Nothing to export until the protocol is frozen.'],
    ['failed', failedReceipt(), 'baseline-banner-failed', 'Not available', 'Nothing to export: no sealed report.'],
    ['unaudited', unavailableManifest('unavailable', ['audited_access_required']), 'baseline-banner-failed', 'Not available', 'Nothing to export: no sealed report.'],
  ] as const)('%s', async (_name, manifest, banner, chip, note) => {
    const { wrapper } = await mount(discovery({ reportRunId: 'run_x' }), { run_x: { manifest } })
    expect(wrapper.find(`[data-testid="${banner}"]`).exists()).toBe(true)
    const tiles = wrapper.findAll('[data-testid="baseline-matrix"] [data-testid="baseline-placeholder-tile"]')
    expect(tiles).toHaveLength(12)
    expect(tiles[0]!.text()).toContain(chip)
    expect(text(wrapper, 'baseline-export-note')).toBe(note)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-meta"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-provenance-note"]').exists()).toBe(false)
    if (_name === 'protocol') {
      expect(text(wrapper, 'baseline-versions')).toContain('Protocolnot frozen')
      expect(text(wrapper, 'baseline-versions')).not.toContain('protocol.baseline.v1')
    }
    wrapper.unmount()
  })

  it('shows the uniform failed receipt as one honest unavailable state without inventing a reason', async () => {
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_x' }), { run_x: { manifest: failedReceipt() } })
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(text(wrapper, 'baseline-banner-failed')).toBe('This report isn’t availableNothing from this run can be shown, and the server doesn’t give a reason. Refresh to build a new report.')
    expect(wrapper.findAll('[data-testid^="baseline-banner-"]')).toHaveLength(1)
    expect(wrapper.text()).not.toMatch(/report unavailable|report_unavailable|No eligible population|out of date|Source records|computation changed/i)
    expect(wrapper.find('[data-testid^="baseline-population-"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
    wrapper.unmount()
  })

  it('treats a cell-page receipt as a retryable error while the manifest is still sealed', async () => {
    const runs: Record<string, Run> = sealedRuns()
    const api = transport(runs)
    const pages = api.readCells.getMockImplementation()!
    api.readCells.mockResolvedValueOnce(failedReceipt() as never)
    const { wrapper } = await mount(discovery(sealedRun()), api)
    expect(api.readManifest.mock.calls.filter(([id, exactRun]) => id === 'run_sealed' && !exactRun)).toHaveLength(2)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-banner-failed"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    api.readCells.mockImplementation(pages)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    wrapper.unmount()
  })

  it('shows the honest unavailable state when a cell-page receipt is confirmed by the manifest', async () => {
    const runs: Record<string, Run> = sealedRuns()
    const api = transport(runs)
    api.readCells.mockImplementationOnce(async () => {
      runs.run_sealed = { manifest: failedReceipt() }
      return failedReceipt() as never
    })
    const { wrapper } = await mount(discovery(sealedRun()), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-banner-failed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('opens on a building run with the server’s last sealed report and its own cutoff visible', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }),
      { run_next: { manifest: previous, exact: BUILDING, cells: SCENARIOS.partial() }, run_sealed: { manifest: previous, cells: SCENARIOS.partial() } })
    expect(api.readManifest).toHaveBeenCalledWith('run_next')
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(api.readCells).toHaveBeenCalledWith('run_sealed', null)
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')
    wrapper.unmount()

    const first = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), { run_next: { manifest: BUILDING } })
    expect(first.wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('building')
    expect(text(first.wrapper, 'baseline-banner-building')).toContain('Results appear here when it seals')
    first.wrapper.unmount()
  })

  it('keeps the readable fallback seal when the latest run failed or was invalidated, stops building and enables Refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }),
      { run_next: { manifest: previous, exact: failedReceipt(), cells: SCENARIOS.partial() }, run_sealed: { manifest: previous, cells: SCENARIOS.partial() } })
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(api.readCells).toHaveBeenCalledWith('run_sealed', null)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(text(wrapper, 'baseline-banner-latest-unavailable')).toBe('The latest report run isn’t availableAn earlier sealed report for this range is shown instead. Refresh to build a new one.')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-failed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').text()).toBe('Refresh')
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
    wrapper.unmount()
  })

  it('shows the exact seal when the requested run seals between the fallback and exact reads', async () => {
    const latest = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const { wrapper } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }),
      { run_next: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), exact: latest, cells: SCENARIOS.complete() } })
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('does not claim nothing has sealed when the report list is incomplete, and retries the list', async () => {
    const { wrapper, api, discover, setFound } = await mount({ ...discovery(), isComplete: false },
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    setFound(discovery(sealedRun()))
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('list_incomplete')
    expect(text(wrapper, 'baseline-banner-list-incomplete')).toBe('The report list couldn’t be read completelyA report may exist that isn’t listed here. Try again in a moment.')
    expect(wrapper.find('[data-testid="baseline-banner-no-report"]').exists()).toBe(false)
    expect(wrapper.text()).not.toMatch(/Nothing has sealed|builds the first report|No report yet/)
    const tiles = wrapper.findAll('[data-testid="baseline-matrix"] [data-testid="baseline-placeholder-tile"]')
    expect(tiles).toHaveLength(12)
    expect(tiles[0]!.text()).toBe('UnconfirmedReport list incomplete')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh waits until the report list is read in full.')
    expect(text(wrapper, 'baseline-export-note')).toBe('Nothing to export yet.')
    await wrapper.get('[data-testid="baseline-list-retry"]').trigger('click')
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-list-incomplete"]').exists()).toBe(false)
    expect(api.request).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('shows no report yet when a complete list returns no run, after a retry', async () => {
    const { wrapper, setFound } = await mount({ ...discovery(), isComplete: false }, {})
    setFound(discovery())
    await wrapper.get('[data-testid="baseline-list-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows no report yet and refreshes the first range from enrollableFrom, never earlier', async () => {
    const { wrapper, api } = await mount(discovery(), {})
    expect(text(wrapper, 'baseline-banner-no-report')).toBe('No report yetNothing has sealed for this cohort. Refresh builds the first report for enrollment from 30 Sep 2026, 12:00 UTC to 1 Dec 2026, 09:00 UTC.')
    expect(api.readManifest).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_FROZEN_AT, enrollmentEndAt: FIXTURE_NOW, cutoff: FIXTURE_NOW }))
    wrapper.unmount()
  })

  it('caps the first range at 90 days from enrollableFrom', async () => {
    const from = FIXTURE_NOW - 120 * 86_400_000
    const { wrapper, api } = await mount(discovery(null, 1, from), {})
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: from, enrollmentEndAt: from + 90 * 86_400_000, cutoff: FIXTURE_NOW }))
    wrapper.unmount()
  })

  it('waits to refresh until enrollableFrom has passed', async () => {
    const { wrapper, api } = await mount(discovery(null, 1, FIXTURE_NOW), {})
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh opens after 1 Dec 2026, 09:00 UTC.')
    expect(text(wrapper, 'baseline-banner-no-report')).toBe('No report yetNothing has sealed for this cohort.')
    expect(api.request).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('enables Refresh when enrollableFrom passes without any other change', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const opens = FIXTURE_NOW + 60_000
    const { wrapper, api } = await mount(discovery(null, 1, opens), {}, () => Date.now())
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh opens after 1 Dec 2026, 09:01 UTC.')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="baseline-refresh-note"]').exists()).toBe(false)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: opens, enrollmentEndAt: opens + 1, cutoff: opens + 1 }))
    wrapper.unmount()
  })

  it('enables Refresh when the shown enrollment range ends', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_END - 5_000)
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } }, () => Date.now())
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toContain('after enrollment ends')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: submits the enrollment bounds the banner shows, with the cutoff taken at submit time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, api } = await mount(discovery(), {}, () => Date.now())
    expect(text(wrapper, 'baseline-banner-no-report')).toContain(`to ${formatDateTime(FIXTURE_NOW)}`)
    vi.advanceTimersByTime(1_800_000)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_FROZEN_AT, enrollmentEndAt: FIXTURE_NOW, cutoff: FIXTURE_NOW + 1_800_000 }))
    wrapper.unmount()
  })

  it('does not submit when the range is still closed at submit time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXTURE_END)
    const { wrapper, api } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } }, () => Date.now())
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    vi.setSystemTime(FIXTURE_END - 1)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('starts a refresh of an older run no earlier than enrollableFrom', async () => {
    const from = FIXTURE_START + 86_400_000
    const { wrapper, api } = await mount(discovery(sealedRun(), 1, from),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: from, enrollmentEndAt: FIXTURE_END }))
    wrapper.unmount()
  })

  it('denies when audited discovery rejects the grant and shows no data or actions', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { denyDiscovery: true })
    expect(wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'baseline-banner-denied')).toContain('Ask the project owner')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-versions"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-export-note')).toBe('Export needs a viewer grant.')
    wrapper.unmount()
  })
})

const sealedRuns = () => ({ run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
const buildingRuns = (): Record<string, Run> => {
  const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
  return { run_sealed: { manifest: previous, cells: SCENARIOS.partial() }, run_next: { manifest: previous, exact: BUILDING } }
}
const BUILDING_FOUND = () => discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((done, failed) => {
    resolve = done
    reject = failed
  })
  return { promise, resolve, reject }
}
function exportSpies() {
  const created: Blob[] = []
  const names: string[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  return { created, names, clicks }
}
async function startExport(wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) {
  await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
  await flushPromises()
}

describe('Baseline report: refresh and export', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('requests a refresh with the shown range, keeps the sealed report visible while building and announces the result', async () => {
    const runs = buildingRuns()
    const { wrapper, api, discover, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ viewerGrantId: 'grant_fixture', enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
    expect((api.request.mock.calls[0] as unknown as [{ idempotencyKey: string }])[0].idempotencyKey).toMatch(/^[A-Za-z0-9._~-]{16,128}$/)
    expect(api.readManifest).toHaveBeenCalledWith('run_next')
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(text(wrapper, 'baseline-banner-building')).toContain('stays unchanged until the new one seals')
    expect(text(wrapper, 'baseline-live')).toContain('Building a new report')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-export-note"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')

    runs.run_next = { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover).toHaveBeenCalledTimes(3)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('stops building and re-enables Refresh when the refreshed run fails', async () => {
    const runs = buildingRuns()
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)

    runs.run_next = { ...runs.run_next!, exact: failedReceipt() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    wrapper.unmount()
  })

  it('ends the session and drops the report when rediscovery no longer returns the grant', async () => {
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), sealedRuns())
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: 'run_next' } as never)
    setFound({ ...discovery(sealedRun()), grants: [] })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('not_found')
    expect(api.readManifest).not.toHaveBeenCalledWith('run_next', true)
    wrapper.unmount()
  })

  it('reports a refresh the server declines because the protocol was re-frozen, without dropping the sealed report', async () => {
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), sealedRuns())
    const refrozen = discovery(sealedRun())
    setFound({ ...refrozen, grants: refrozen.grants.map(grant => ({ ...grant, enrollableFrom: FIXTURE_END })) })
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-banner-notice')).toContain('the protocol isn’t frozen')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    wrapper.unmount()
  })

  it('uses neutral copy when a frozen protocol is refused, since only the cutoff can be ahead', async () => {
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-banner-notice')).toBe('Refresh didn’t startThe report couldn’t start. Try again in a moment.')
    expect(text(wrapper, 'baseline-banner-notice')).not.toContain('freeze')
    expect(text(wrapper, 'baseline-live')).toBe('Refresh didn’t start')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    wrapper.unmount()
  })

  it('downloads only the fixed aggregate DTO pages, named after the exported seal', async () => {
    const { created, names } = exportSpies()
    const cells = SCENARIOS.complete()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    await startExport(wrapper)
    expect(api.download).toHaveBeenCalledTimes(Math.ceil(cells.length / 8))
    const exported = JSON.parse(await created[0]!.text())
    expect(names).toEqual(['baseline-report-run_sealed.json'])
    expect(exported.manifest).toMatchObject({ reportRunId: 'run_sealed', provenance: { episodeCount: null, inputBytes: null } })
    expect(exported.pages.flatMap((page: { cells: unknown[] }) => page.cells)).toHaveLength(cells.length)
    expect(JSON.stringify(exported)).not.toMatch(/learnerKey|capabilityKey|submissionId|attemptId|tokenIdentifier|"prompt"|"criteria"|scorePercent/)
    expect(text(wrapper, 'baseline-live')).toBe('Aggregate report downloaded.')
    wrapper.unmount()
  })

  it('disables Export while a Refresh command is pending', async () => {
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    const request = deferred<never>()
    api.request.mockReturnValueOnce(request.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    request.resolve({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('cancels an export when the displayed seal changes', async () => {
    const { created, clicks } = exportSpies()
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() },
    }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    const page = deferred()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    await startExport(wrapper)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    page.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('keeps the cutoff before refresh if enrollment is still open', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns(), () => FIXTURE_END - 1)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toContain('after enrollment ends')
    expect(FIXTURE_CUTOFF).toBeGreaterThan(FIXTURE_END)
    wrapper.unmount()
  })
})

describe('Baseline report: session lifecycle', () => {
  afterEach(() => { vi.restoreAllMocks() })

  async function inFlight(found = discovery(sealedRun()), now?: () => number, authority?: ReportAuthority) {
    if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport(sealedRuns())
    const gate = deferred()
    const original = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      await gate.promise
      return original(id, cursor)
    })
    const mounted = await mount(found, api, now, { authority })
    const session = mounted.reports().session.value!
    expect(session.alive).toBe(true)
    expect(mounted.wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('loading')
    return { ...mounted, session, release: async () => { gate.resolve(); await flushPromises() } }
  }
  function expectNoCommit(session: { state: { read: { state: string, seal: unknown }, request: unknown }, alive: boolean, activeTimers: number }) {
    expect(session.alive).toBe(false)
    expect(session.state.read.state).toBe('none')
    expect(session.state.read.seal).toBeNull()
    expect(session.state.request).toBeNull()
    expect(session.activeTimers).toBe(0)
  }

  it('ends on a change of signed-in principal, commits nothing stale and leaves no timer', async () => {
    const { wrapper, authority, session, release } = await inFlight()
    authority.value = null
    await flushPromises()
    await release()
    expectNoCommit(session)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('waiting')
    expect(wrapper.find('[data-testid^="baseline-tile-"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('ends when the Convex token subject changes to another account', async () => {
    const { wrapper, authority, reports, session, release, discover } = await inFlight()
    authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
    await flushPromises()
    await release()
    expectNoCommit(session)
    const next = reports().session.value
    expect(next).not.toBe(session)
    expect(next?.principal).toBe('viewer-b')
    expect(discover).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('regression: hides data, without ending the session, when a token passes expiry on an unsampled browser clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, session, release, discover } = await inFlight(discovery(sealedRun()), () => Date.now(), { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await release()
    expect(session.alive).toBe(true)
    expect(session.state.read.seal).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(discover).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('ends on pagehide, commits nothing stale and reloads on a back/forward cache restore', async () => {
    const { wrapper, reports, session, release, discover, reload } = await inFlight()
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await flushPromises()
    await release()
    expectNoCommit(session)
    expect(reports().session.value).toBeNull()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(discover).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('ends at grant expiry and shows nothing until replacement discovery settles', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const expiring = { ...discovery(sealedRun()), grants: discovery(sealedRun()).grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, session, release, discover, setFound, reports } = await inFlight(expiring, () => Date.now())
    const replacement = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => replacement.promise)
    setFound(empty())
    await vi.advanceTimersByTimeAsync(60_000)
    await release()
    expectNoCommit(session)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('waiting')
    replacement.resolve(empty())
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('not_found')
    expect(reports().session.value?.activeTimers).toBe(0)
    wrapper.unmount()
  })

  it('keeps expiry tracking when rediscovery fails during a build', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const found = { ...BUILDING_FOUND(), grants: BUILDING_FOUND().grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 20_000 })) }
    const { wrapper, discover, reports } = await mount(found, buildingRuns(), () => Date.now())
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    discover.mockRejectedValue(new Error('network'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(session.alive).toBe(false)
    expect(session.activeTimers).toBe(0)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['the manifest read', (api: Api) => api.readManifest.mockRejectedValue(refused('report_access_denied')), async () => {}],
    ['a cell page read', (api: Api) => api.readCells.mockRejectedValue(refused('report_access_denied')), async () => {}],
    ['a refresh request', (api: Api) => api.request.mockRejectedValue(refused('report_access_denied')),
      async (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => { await wrapper.get('[data-testid="baseline-refresh"]').trigger('click'); await flushPromises() }],
    ['an export page', (api: Api) => api.download.mockRejectedValue(refused('report_access_denied')),
      async (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => { await startExport(wrapper) }],
  ] as const)('never shows the account denial for an audited denial from %s while the grant is still listed', async (_name, deny, act) => {
    const { created } = exportSpies()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport(sealedRuns())
    const lazy = _name === 'a refresh request' || _name === 'an export page'
    if (!lazy) deny(api)
    const { wrapper, reports } = await mount(discovery(sealedRun()), api)
    if (lazy) {
      deny(api)
      await act(wrapper)
    }
    await flushPromises()
    expect(reports().session.value?.alive).toBe(true)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(wrapper.find('[data-testid="baseline-banner-denied"]').exists()).toBe(false)
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(created).toHaveLength(0)
    wrapper.unmount()
  })

  it('ends on an audited denial from discovery and shows the denied state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, reports } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { denyDiscovery: true })
    const session = reports().session.value
    expect(session?.alive ?? false).toBe(false)
    expect(session?.activeTimers ?? 0).toBe(0)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    expect(wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'baseline-banner-denied')).toContain('Ask the project owner')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-export-note')).toBe('Export needs a viewer grant.')
    wrapper.unmount()
  })

  it('commits nothing and leaves no timer after unmount', async () => {
    const { wrapper, session, release } = await inFlight()
    wrapper.unmount()
    await release()
    expectNoCommit(session)
  })
})

describe('Baseline report: exports stop when authority ends', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('stops before the next page and downloads nothing when the grant expires mid-export', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXTURE_NOW)
    const expiring = { ...discovery(sealedRun()), grants: discovery(sealedRun()).grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, api } = await mount(expiring, sealedRuns(), () => Date.now())
    const { created, clicks } = exportSpies()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      vi.setSystemTime(FIXTURE_NOW + 60_000)
      return original(id, cursor)
    })
    await startExport(wrapper)
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('downloads nothing when the viewer changes after the last page arrives', async () => {
    const { wrapper, api, authority } = await mount(discovery(sealedRun()), sealedRuns())
    const { created, clicks } = exportSpies()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      const page = await original(id, cursor)
      if (page.status === 'aggregate_page' && page.page.isDone) authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
      return page
    })
    await startExport(wrapper)
    expect(api.download).toHaveBeenCalledTimes(Math.ceil(SCENARIOS.complete().length / 8))
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('stops the export loop and downloads nothing after unmount', async () => {
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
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

describe('Baseline report: one load and poll driver', () => {
  it('runs one poll per interval while a run builds and coalesces overlapping loads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, discover, reports } = await mount(BUILDING_FOUND(), buildingRuns())
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    for (let tick = 1; tick <= 3; tick++) {
      await vi.advanceTimersByTimeAsync(15_000)
      expect(discover).toHaveBeenCalledTimes(tick + 1)
    }
    expect(api.readManifest.mock.calls.filter(call => call[1] === true)).toHaveLength(4)
    const before = api.readManifest.mock.calls.length
    const session = reports().session.value!
    await Promise.all([session.load(), session.load(), session.load()])
    expect(api.readManifest.mock.calls.length - before).toBe(2)
    wrapper.unmount()
    expect(session.alive).toBe(false)
    expect(session.activeTimers).toBe(0)
  })

  it('stops polling and leaves no timer when unmounted while a poll is in flight', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, discover, reports } = await mount(BUILDING_FOUND(), buildingRuns())
    const gate = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => gate.promise)
    const session = reports().session.value!
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover).toHaveBeenCalledTimes(2)
    const reads = api.readManifest.mock.calls.length
    wrapper.unmount()
    gate.resolve(BUILDING_FOUND())
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(session.activeTimers).toBe(0)
  })

  it('clears the requested build when a newer run from elsewhere displaces it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: failedReceipt(), exact: failedReceipt() },
      run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() },
    }
    const { wrapper, api, discover, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

describe('Baseline report: drawer and hints follow the report', () => {
  it('closes the drawer and focuses the heading when a new run no longer has the open measure', async () => {
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), {
      run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() },
      run_x: { manifest: failedReceipt() },
    })
    await wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).not.toBeNull()
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: 'run_x' } as never)
    setFound(discovery({ reportRunId: 'run_x' }))
    ;(wrapper.get('[data-testid="baseline-refresh"]').element as HTMLButtonElement).click()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })

  it.each([
    ['failed', discovery({ reportRunId: 'run_x' }), { run_x: { manifest: failedReceipt() } }],
    ['protocol', discovery({ reportRunId: 'run_x' }), { run_x: { manifest: unavailableManifest('unavailable', ['protocol_not_frozen']) } }],
    ['no report', discovery(), {}],
    ['building first', BUILDING_FOUND(), { run_next: { manifest: BUILDING } }],
  ] as const)('does not invite opening cells in the %s state', async (_name, found, runs) => {
    const { wrapper } = await mount(found, runs as Record<string, Run>)
    expect(text(wrapper, 'baseline-matrix-intro')).not.toContain('Open a cell')
    expect(wrapper.find('[data-testid^="baseline-tile-"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('derives the mobile hint from the active population tab', async () => {
    const withheld = admission('published', 'withheld', 'not_admitted')
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: withheld }), cells: SCENARIOS.complete() } })
    expect(wrapper.find('[data-testid="baseline-hint-desktop"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-hint-mobile"]').exists()).toBe(true)
    const tabs = wrapper.findAll('[data-testid="baseline-matrix-mobile"] [role="tab"]')
    await tabs[1]!.trigger('mousedown', { button: 0 })
    await flushPromises()
    expect(tabs[1]!.attributes('data-state')).toBe('active')
    expect(wrapper.find('[data-testid="baseline-hint-mobile"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-hint-desktop"]').exists()).toBe(true)
    await tabs[0]!.trigger('mousedown', { button: 0 })
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-hint-mobile"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('uses foreground text for banner bodies and the provenance line', async () => {
    const { wrapper } = await mount({ ...discovery(), isComplete: false }, {})
    const body = wrapper.get('[data-testid="baseline-banner-list-incomplete"] p.text-sm')
    expect(body.classes()).toContain('text-foreground')
    expect(body.classes()).not.toContain('text-muted-foreground')
    wrapper.unmount()
    const sealed = await mount(discovery(sealedRun()), sealedRuns())
    expect(sealed.wrapper.get('[data-testid="baseline-provenance-note"]').classes()).toContain('text-foreground')
    sealed.wrapper.unmount()
  })
})

describe('Baseline report: suspension, restore and resume', () => {
  it('clears report content on pagehide and reloads the page on a back/forward cache restore', async () => {
    const { wrapper, reports, reload, discover } = await mount(discovery(sealedRun()), sealedRuns())
    const first = reports().session.value!
    window.dispatchEvent(new Event('pagehide'))
    await flushPromises()
    expect(first.alive).toBe(false)
    expect(first.activeTimers).toBe(0)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('waiting')
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await flushPromises()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(discover).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows a neutral recovery state and reads nothing while the session and token accounts disagree', async () => {
    const { wrapper, api, discover, mismatch, reload, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const reads = api.readManifest.mock.calls.length
    mismatch.value = true
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('mismatch')
    expect(wrapper.get('[data-testid="baseline-banner-mismatch"]').text()).toBe('Your sign-in changedReload the page to continue.')
    expect(wrapper.text()).not.toMatch(/baseline|report/i)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(1)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    await wrapper.get('[data-testid="baseline-mismatch-reload"]').trigger('click')
    expect(reload).toHaveBeenCalledTimes(1)
    mismatch.value = false
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })

  it('checks grant expiry explicitly when the tab becomes visible again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXTURE_NOW)
    const expiring = { ...discovery(sealedRun()), grants: discovery(sealedRun()).grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports, setFound } = await mount(expiring, sealedRuns(), () => Date.now())
    const session = reports().session.value!
    setFound(empty())
    vi.setSystemTime(FIXTURE_NOW + 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(session.activeTimers).toBe(0)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('Baseline report: Refresh policy covers exports and copy', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('cancels an export in progress when Refresh starts, even if the seal stays the same', async () => {
    const { created, clicks } = exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    const page = deferred()
    const original = api.download.getMockImplementation()!
    api.download.mockImplementation(async (id, cursor) => {
      await page.promise
      return original(id, cursor)
    })
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await startExport(wrapper)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    page.resolve()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not copy the report reference while a Refresh command is pending', async () => {
    const writes: string[] = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { writes.push(value) } } })
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const request = deferred<never>()
    api.request.mockReturnValueOnce(request.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    expect(await session.copyReference(async (value) => { writes.push(value) })).toBe(false)
    expect(writes).toHaveLength(0)
    request.resolve({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await flushPromises()
    expect(await session.copyReference(async (value) => { writes.push(value) })).toBe(true)
    expect(writes).toEqual([expect.stringMatching(/^Report run_sealed · cutoff /)])
    wrapper.unmount()
  })
})

describe('Baseline report: drawer focus and denial scope', () => {
  it('focuses the heading when the opening tile is hidden by the time the drawer closes', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } })
    await wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]').trigger('click')
    await flushPromises()
    ;(wrapper.get('[data-testid="baseline-matrix"]').element as HTMLElement).style.display = 'none'
    document.querySelector('[data-testid="baseline-drawer"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-drawer"]')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })

  it('keeps a denial through a credential drop for the same account and clears it on an account change', async () => {
    const { wrapper, authority, discover } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { denyDiscovery: true })
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    const discoveries = discover.mock.calls.length
    authority.value = null
    await flushPromises()
    authority.value = VIEWER
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    expect(discover).toHaveBeenCalledTimes(discoveries)
    discover.mockResolvedValue(discovery(sealedRun()))
    authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(discoveries + 1)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    wrapper.unmount()
  })
})

describe('Baseline report: monotonic expiry and the requested run', () => {
  it('ends the session at grant expiry by elapsed time even when the wall clock does not move', async () => {
    const expiring = { ...discovery(sealedRun()), grants: discovery(sealedRun()).grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const { wrapper, reports, setFound } = await mount(expiring, sealedRuns())
    const session = reports().session.value!
    setFound(empty())
    await vi.advanceTimersByTimeAsync(59_999)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(session.alive).toBe(false)
    expect(session.activeTimers).toBe(0)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('treats a rolled-back wall clock as expired and goes back through ordinary discovery', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports, discover } = await mount(discovery(sealedRun()), sealedRuns(), () => Date.now())
    const session = reports().session.value!
    const replacement = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => replacement.promise)
    vi.setSystemTime(FIXTURE_NOW - 3 * 3_600_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(wrapper.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(discover).toHaveBeenCalledTimes(2)
    replacement.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(reports().session.value).not.toBe(session)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })

  it('keeps the readable seal under a building banner while rediscovery fails, then shows the requested seal', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: BUILDING } }
    const { wrapper, discover } = await mount(discovery(sealedRun()), runs)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    discover.mockRejectedValue(new Error('network'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(text(wrapper, 'baseline-live')).toContain('Building a new report')

    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).not.toContain('sealed and is now shown')

    runs.run_next = { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('shows the requested seal after an accepted first refresh even when rediscovery fails', async () => {
    const runs: Record<string, Run> = {
      run_next: { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() },
    }
    const { wrapper, discover } = await mount(discovery(), runs)
    discover.mockRejectedValueOnce(new Error('network'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    expect(wrapper.find('[data-testid="baseline-banner-no-report"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('Baseline report: refresh settlement and deadlines', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('settles a refresh displaced by a later-created run with an earlier cutoff', async () => {
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: failedReceipt(), exact: failedReceipt() },
      run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL }), cells: SCENARIOS.partial() },
    }
    const { wrapper, api, discover, setFound } = await mount(discovery(sealedRun()), runs)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_CUTOFF }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    const calls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(calls)
    wrapper.unmount()
  })

  it('settles a refresh consistently when a manual retry races the load', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: BUILDING } }
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    discover.mockRejectedValueOnce(new Error('network'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const session = reports().session.value!
    const gate = deferred()
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementationOnce(async (id, exactRun) => {
      const before = await original(id, exactRun)
      await gate.promise
      return before
    })
    const first = session.load()
    await flushPromises()
    runs.run_next = { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() }
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const retry = session.retryList()
    await flushPromises()
    gate.resolve()
    await Promise.all([first, retry])
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not extend the grant deadline when rediscovery returns the same grant', async () => {
    const expiring = { ...BUILDING_FOUND(), grants: BUILDING_FOUND().grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const { wrapper, discover, reports } = await mount(expiring, buildingRuns())
    const session = reports().session.value!
    await vi.advanceTimersByTimeAsync(59_999)
    expect(discover.mock.calls.length).toBeGreaterThanOrEqual(4)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('reopens through ordinary discovery after a sleep pauses the monotonic clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports, discover } = await mount(discovery(sealedRun()), sealedRuns(), () => Date.now())
    const session = reports().session.value!
    vi.setSystemTime(FIXTURE_NOW + 10 * 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(reports().session.value).not.toBe(session)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })
})

describe('Baseline report: matrix semantics', () => {
  it('spans a collapsed population across all measure rows and keeps every cell under its column header', async () => {
    const { wrapper } = await mount(discovery(sealedRun()),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: admission('published', 'withheld', 'not_admitted') }), cells: SCENARIOS.complete() } })
    const table = wrapper.get('[data-testid="baseline-matrix"]')
    expect(table.attributes('aria-colcount')).toBe('4')
    expect(table.attributes('aria-rowcount')).toBe('5')
    const headers = table.findAll('[role="columnheader"]')
    expect(headers.map(header => header.attributes('aria-colindex'))).toEqual(['1', '2', '3', '4'])
    const rows = table.findAll('[role="row"]')
    expect(rows.map(row => row.attributes('aria-rowindex'))).toEqual(['1', '2', '3', '4', '5'])
    const spanning = table.findAll('[role="cell"][aria-rowspan]')
    expect(spanning.map(cell => [cell.attributes('aria-rowspan'), cell.attributes('aria-colindex')])).toEqual([['4', '3'], ['4', '4']])
    expect(spanning[0]!.find('[data-testid="baseline-population-today_canvas-withheld"]').exists()).toBe(true)
    for (const row of rows.slice(1)) {
      expect(row.get('[role="rowheader"]').attributes('aria-colindex')).toBe('1')
      expect(row.find('[role="cell"][aria-colindex="2"] [data-testid^="baseline-tile-today-"]').exists()).toBe(true)
    }
    for (const row of rows.slice(2)) expect(row.findAll('[role="cell"]')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('Baseline report: unlisted refreshes and invalidated exports', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('shows a finished refresh’s own seal as unconfirmed when discovery cannot list it, announces nothing and keeps polling', async () => {
    const runs: Record<string, Run> = {
      run_next: { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() },
    }
    const { wrapper, api, setFound } = await mount(discovery(), runs)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-live')).not.toBe('The refresh didn’t finish.')
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.readManifest.mock.calls.length).toBeGreaterThan(reads)
    expect(text(wrapper, 'baseline-live')).not.toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('shows an unavailable unlisted refresh in the incomplete-list retry state without announcing its outcome', async () => {
    const { wrapper, setFound } = await mount(discovery(), { run_next: { manifest: failedReceipt(), exact: failedReceipt() } })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('list_incomplete')
    expect(wrapper.find('[data-testid="baseline-list-retry"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).not.toBe('The refresh didn’t finish.')
    wrapper.unmount()
  })

  it('keeps the previous seal under a building banner while an unlisted requested run builds', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const { wrapper, setFound } = await mount(discovery(sealedRun()), { ...sealedRuns(), run_next: { manifest: previous, exact: BUILDING } })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps the build banner and offers Try again while an unlisted requested run builds under an incomplete listing', async () => {
    const { wrapper, setFound } = await mount(discovery(), { run_next: { manifest: BUILDING, exact: BUILDING } })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('list_incomplete')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-list-retry"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('clears a seal that an export finds unavailable and reloads it through the manifest path', async () => {
    const { created, clicks } = exportSpies()
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    const reload = deferred<LearnV2Report>()
    api.readManifest.mockImplementationOnce(() => reload.promise)
    const reads = api.readManifest.mock.calls.length
    await startExport(wrapper)
    expect(api.readManifest.mock.calls.length).toBe(reads + 1)
    expect(api.readManifest).toHaveBeenLastCalledWith('run_sealed')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('loading')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(await session.copyReference(async () => {})).toBe(false)
    expect(text(wrapper, 'baseline-banner-notice')).toContain('Export stopped')
    reload.resolve(failedReceipt())
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('Baseline report: live authority gates every read', () => {
  it('runs no discovery from a poll once live authority is gone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, discover, live, reports } = await mount(BUILDING_FOUND(), buildingRuns())
    const session = reports().session.value!
    const reads = api.readManifest.mock.calls.length
    live.value = false
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover).toHaveBeenCalledTimes(1)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('runs no discovery from a list retry once live authority is gone', async () => {
    const { wrapper, discover, live, reports } = await mount({ ...discovery(), isComplete: false }, {})
    const session = reports().session.value!
    live.value = false
    await wrapper.get('[data-testid="baseline-list-retry"]').trigger('click')
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(1)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('shows the mismatch recovery over a stored denial and keeps the denial once the accounts agree again', async () => {
    const { wrapper, mismatch, reload } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { denyDiscovery: true })
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    mismatch.value = true
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('mismatch')
    await wrapper.get('[data-testid="baseline-mismatch-reload"]').trigger('click')
    expect(reload).toHaveBeenCalledTimes(1)
    mismatch.value = false
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    wrapper.unmount()
  })
})

describe('Baseline report: round 9 driver seams', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const nextSeal = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('enables Export and Copy as soon as a Refresh settles to its own seal on the first read', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: nextSeal(), cells: SCENARIOS.partial() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(true)
    wrapper.unmount()
  })

  it('enables Export and Copy as soon as a Refresh settles to a readable fallback on the first read', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(true)
    wrapper.unmount()
  })

  it('keeps the build state and the Refresh gate when a building run replaces the request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: failedReceipt(), exact: failedReceipt() },
      run_other: { manifest: previous(), exact: BUILDING },
    }
    const { wrapper, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-live')).not.toContain('replaced')

    runs.run_other = { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  }, 20_000)

  it('announces an honest failure, not a replacement, when the replacing run is unavailable', async () => {
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: failedReceipt(), exact: failedReceipt() },
      run_other: { manifest: failedReceipt(), exact: failedReceipt() },
    }
    const { wrapper, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    wrapper.unmount()
  })

  it('treats a failed exact read as unknown and keeps the pending refresh going', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun && id === 'run_next' && api.readManifest.mock.calls.filter(call => call[1] === true).length === 1) throw new Error('network')
      return original(id, exactRun)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)

    runs.run_next = { manifest: nextSeal(), cells: SCENARIOS.partial() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('shows the requested run as unavailable, never the account denial, when its exact read is denied again under a listed grant', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw refused('report_access_denied')
      return original(id, exactRun)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(wrapper.find('[data-testid="baseline-banner-denied"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-banner-failed')).toContain('This report isn’t available')
    wrapper.unmount()
  })

  it('re-reads the displayed first report after an export finds it unavailable, without a listing', async () => {
    const { created } = exportSpies()
    const runs: Record<string, Run> = { run_next: { manifest: nextSeal(), cells: SCENARIOS.partial() } }
    const { wrapper, api, setFound } = await mount(discovery(), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    runs.run_next = { manifest: failedReceipt(), exact: failedReceipt() }
    const reads = api.readManifest.mock.calls.length
    await startExport(wrapper)
    await flushPromises()
    expect(api.readManifest.mock.calls.slice(reads).some(([id]) => id === 'run_next')).toBe(true)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(created).toHaveLength(0)
    wrapper.unmount()
  })
})

describe('Baseline report: round 10 generation and error rules', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const nextSeal = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  function holdNextRead(api: Api, matches: (id: string, exactRun?: boolean) => boolean) {
    const gate = deferred()
    const original = api.readManifest.getMockImplementation()!
    let armed = true
    api.readManifest.mockImplementation(async (id, exactRun) => {
      const result = await original(id, exactRun)
      if (armed && matches(id, exactRun)) {
        armed = false
        await gate.promise
      }
      return result
    })
    return gate
  }

  it('holds Export and a second Try again while a Try again is pending, and a late read never restores an invalidated seal', async () => {
    const { created } = exportSpies()
    const runs = sealedRuns()
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), runs)
    const session = reports().session.value!
    const first = holdNextRead(api, (id, exactRun) => id === 'run_sealed' && !exactRun)
    const firstRetry = session.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    const discoveries = discover.mock.calls.length
    await session.retryList()
    expect(discover.mock.calls.length).toBe(discoveries)
    runs.run_sealed = { manifest: failedReceipt() }
    first.resolve()
    await firstRetry
    await flushPromises()
    const second = session.retryList()
    await second
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(created).toHaveLength(0)
    wrapper.unmount()
  })

  it('keeps the build banner and the Refresh gate when an ordinary read fails during a build', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (!exactRun && id === 'run_next') throw new Error('network')
      return original(id, exactRun)
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')

    api.readManifest.mockImplementation(original)
    runs.run_next = { manifest: nextSeal(), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('keeps polling a watched build when its exact read fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun && id === 'run_next') throw new Error('network')
      return original(id, exactRun)
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    const polls = discover.mock.calls.length

    api.readManifest.mockImplementation(original)
    runs.run_next = { manifest: nextSeal(), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })
})

describe('Baseline report: round 12 replacement, target change and exact seal', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const failOrdinary = (api: Api, id: string) => {
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (runId, exactRun) => {
      if (!exactRun && runId === id) throw new Error('network')
      return original(runId, exactRun)
    })
    return original
  }

  it.each([
    ['still reports building', (runs: Record<string, Run | Error>) => { runs.run_next = { manifest: previous(), exact: BUILDING } }],
    ['cannot be read', (runs: Record<string, Run | Error>, api: Api) => {
      runs.run_next = { manifest: previous(), exact: BUILDING }
      const original = api.readManifest.getMockImplementation()!
      api.readManifest.mockImplementation(async (runId, exactRun) => {
        if (exactRun && runId === 'run_next') throw new Error('network')
        return original(runId, exactRun)
      })
    }],
  ] as const)('settles on a sealed replacement while the original request %s', async (_name, original) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run | Error> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, discover, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)

    original(runs, api)
    runs.run_other = { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await vi.advanceTimersByTimeAsync(15_000)
    const session = reports().session.value!
    expect(session.state.request!.exact).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(await session.copyReference(async () => {})).toBe(true)
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  }, 20_000)

  it('keeps a known build polling and gated when a newly listed run’s first read fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api, setFound, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('building')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)

    const original = failOrdinary(api, 'run_other')
    runs.run_other = { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(api.readManifest).toHaveBeenCalledWith('run_other')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('building')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)

    api.readManifest.mockImplementation(original)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps a confirmed seal visible when a newly listed run’s first read fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    const original = failOrdinary(api, 'run_other')
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).toContain('couldn’t be confirmed')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)

    api.readManifest.mockImplementation(original)
    await wrapper.get('[data-testid="baseline-unconfirmed-retry"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('pages the requested run’s seal from the exact read when the ordinary read fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)

    failOrdinary(api, 'run_next')
    runs.run_next = { manifest: previous(), exact: ownSeal('run_next'), cells: SCENARIOS.complete() }
    api.readManifest.mockClear()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(api.readManifest).toHaveBeenCalledWith('run_next', true)
    expect(api.readManifest).not.toHaveBeenCalledWith('run_next')
    expect(api.readCells).toHaveBeenCalledWith('run_next', null)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: shows the retryable error, not Building, when the exact read confirms a seal whose pages fail', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()

    runs.run_next = { manifest: previous(), exact: ownSeal('run_next'), cells: SCENARIOS.complete() }
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_next') throw new Error('network')
      return cells(id, cursor)
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)

    api.readCells.mockImplementation(cells)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('does not promise a visible seal while a first report builds', async () => {
    const runs: Record<string, Run> = { run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper } = await mount(discovery(), runs)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('building')
    expect(text(wrapper, 'baseline-live')).toBe('Building a new report. Results appear here when it seals.')
    expect(text(wrapper, 'baseline-banner-building')).toContain('Results appear here when it seals.')
    wrapper.unmount()
  })
})

describe('Baseline report: round 11 gates, refusals and renewal', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const status = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')

  it('keeps a newer Refresh gated when an earlier Refresh finishes after it', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: 'run_sealed' as never })
    const firstListing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => firstListing.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()

    const second = deferred<Awaited<ReturnType<Api['request']>>>()
    api.request.mockImplementationOnce(() => second.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(reports().session.value!.state.requesting).toBe(true)
    firstListing.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(reports().session.value!.state.requesting).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: does not turn a denial of a superseded run into an account denial', async () => {
    const gate = deferred()
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const api = transport(runs)
    const original = api.readManifest.getMockImplementation()!
    let first = true
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (first && id === 'run_sealed') {
        first = false
        await gate.promise
        throw refused('report_access_denied')
      }
      return original(id, exactRun)
    })
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), api)
    const session = reports().session.value!
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    const retry = session.retryList()
    await flushPromises()
    gate.resolve()
    await retry
    await flushPromises()
    expect(session.alive).toBe(true)
    expect(status(wrapper)).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(session.target.value).toBe('run_other')
    wrapper.unmount()
  })

  it('settles a refresh on a terminal receipt from the ordinary read while the exact read errors', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: failedReceipt() } }
    const { wrapper, api, setFound, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw new Error('network')
      return original(id, exactRun)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('regression: shows the retryable error, not Building, when an own sealed manifest’s pages fail while the exact read errors', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = {
      ...sealedRuns(), run_next: { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() },
    }
    const { wrapper, api, setFound, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw new Error('network')
      return manifest(id, exactRun)
    })
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_next') throw new Error('network')
      return cells(id, cursor)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).not.toContain('Building')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBeGreaterThan(polls)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['an account deletion in progress', 'report_account_deletion', 'signed_out'],
    ['an unauthenticated caller', 'report_unauthenticated', 'signed_out'],
  ] as const)('clears the report session when a read is refused for %s, even with a redacted message', async (_name, code, expected) => {
    const runs: Record<string, Run | Error> = { ...sealedRuns() }
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), runs)
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(true)
    const session = reports().session.value!
    runs.run_sealed = refused(code)
    api.readManifest.mockClear()
    await session.retryList()
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(status(wrapper)).toBe(expected)
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(useState('learn-report-denied-account').value).toBeNull()
    const calls = discover.mock.calls.length
    await flushPromises()
    expect(discover.mock.calls.length).toBe(calls)
    wrapper.unmount()
  })

  it.each([
    ['report_account_deletion'],
    ['report_unauthenticated'],
  ] as const)('clears the report session when discovery is refused with %s', async (code) => {
    const { wrapper, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    discover.mockRejectedValueOnce(refused(code))
    await session.retryList()
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(status(wrapper)).toBe('signed_out')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('regression: hands a Refresh refused for account deletion to the neutral signed-out shell with a way home', async () => {
    const { wrapper, api, reports, refresh } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.request.mockRejectedValueOnce(refused('report_account_deletion'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(status(wrapper)).toBe('signed_out')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-signed-out-home"]').attributes('href')).toBe('/app')
    expect(wrapper.text()).not.toMatch(/baseline|report/i)
    expect(refresh).toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each([
    ['refusal wording without a code', new Error('Learn access denied')],
    ['an operational failure code', refused('report_operational_failure')],
    ['an unknown code', refused('report_something_new')],
    ['a redacted error without data', new Error('Server Error')],
  ] as const)('treats %s as a retryable failure, not a refusal', async (_name, error) => {
    const runs: Record<string, Run | Error> = { run_sealed: error }
    const { wrapper, reports } = await mount(discovery(sealedRun()), runs)
    expect(reports().session.value!.alive).toBe(true)
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(useState('learn-report-denied-account').value).toBeNull()
    wrapper.unmount()
  })

  it('keeps a retryable read error distinct from a refusal', async () => {
    const runs: Record<string, Run | Error> = { run_sealed: new Error('network') }
    const { wrapper, reports } = await mount(discovery(sealedRun()), runs)
    expect(reports().session.value!.alive).toBe(true)
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: shows data again when a renewed token replaces one that passed expiry on an unsampled clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports, discover, authority } = await mount(discovery(sealedRun()), sealedRuns(), () => Date.now(),
      { authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    const session = reports().session.value!
    expect(session.alive).toBe(true)
    vi.advanceTimersByTime(6_000)
    session.verify()
    await flushPromises()
    expect(session.alive).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    expect(reports().session.value).toBe(session)
    expect(session.alive).toBe(true)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: installs a renewed token with exactly one discovery per renewal', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports, discover, authority } = await mount(discovery(sealedRun()), sealedRuns(), () => Date.now(),
      { authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    const session = reports().session.value!
    vi.advanceTimersByTime(4_000)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    vi.advanceTimersByTime(2_000)
    session.verify()
    expect(session.alive).toBe(true)
    expect(discover).toHaveBeenCalledTimes(2)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 7_200_000 }
    await flushPromises()
    authority.value = { ...authority.value }
    await flushPromises()
    expect(session.alive).toBe(true)
    expect(discover).toHaveBeenCalledTimes(3)
    wrapper.unmount()
  })
})

describe('Baseline report: round 14 stalls, pages, cutoffs and focus', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const page = (id: string, index: number, isDone: boolean) => ({
    version: 'learn-v2.measurement-report.v3', reportRunId: id, cells: [], cursor: isDone ? null : String(index + 1), isDone,
  }) as unknown as Exclude<LearnV2ReportCells, { status: string }>

  it('stops polling after repeated failed reads, shows the retry state, and resumes on Try again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async () => { throw new Error('Report audit unavailable') })
    for (let poll = 1; poll < STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(25 * 15_000)
    expect(discover.mock.calls.length).toBe(polls)

    api.readManifest.mockImplementation(original)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 2)
    wrapper.unmount()
  })

  it('reads a listed replacement even while the replaced request’s exact read hangs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation((id, exactRun) => exactRun && id === 'run_next' ? new Promise(() => {}) : original(id, exactRun))
    runs.run_other = { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(api.readManifest).toHaveBeenCalledWith('run_other')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  }, 20_000)

  it('derives the page bound from the report contract', () => {
    const groups = LEARN_MEASUREMENT_STORAGE_LIMITS.maxReportEpisodes * 2 * (2 + 1)
    expect(REPORT_PAGE_LIMIT).toBe(Math.ceil(groups * 5 * 2 / 8))
    expect(REPORT_PAGE_LIMIT).toBeGreaterThanOrEqual(10_000)
  })

  it('displays and exports a seal at the contract’s page maximum', async () => {
    const { created } = exportSpies()
    const api = transport(sealedRuns())
    api.readCells.mockImplementation(async (id, cursor) => {
      const index = cursor === null ? 0 : Number(cursor)
      return page(id, index, index === REPORT_PAGE_LIMIT - 1)
    })
    api.download.mockImplementation(async (id, cursor) => {
      const index = cursor === null ? 0 : Number(cursor)
      return aggregatePage(previous(), page(id, index, index === REPORT_PAGE_LIMIT - 1))
    })
    const { wrapper } = await mount(discovery(sealedRun()), api)
    expect(api.readCells).toHaveBeenCalledTimes(REPORT_PAGE_LIMIT)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    await startExport(wrapper)
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(REPORT_PAGE_LIMIT)
    expect(created).toHaveLength(1)
    wrapper.unmount()
  }, 60_000)

  it('shows a retryable error for a seal that never reaches a terminal page, and delivers no export without one', async () => {
    const { created } = exportSpies()
    const api = transport(sealedRuns())
    const { wrapper, reports } = await mount(discovery(sealedRun()), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    api.download.mockImplementation(async (id, cursor) => aggregatePage(previous(), page(id, cursor === null ? 0 : Number(cursor), false)))
    await startExport(wrapper)
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(REPORT_PAGE_LIMIT)
    expect(created).toHaveLength(0)
    expect(text(wrapper, 'baseline-banner-notice')).toBe('Export failedNothing was downloaded.')

    api.readCells.mockImplementation(async (id, cursor) => page(id, cursor === null ? 0 : Number(cursor), false))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(api.readCells).toHaveBeenCalledTimes(Math.ceil(SCENARIOS.complete().length / 8) + REPORT_PAGE_LIMIT)
    expect(reports().session.value!.state.readFailed).toBe(true)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()

    const fresh = transport(sealedRuns())
    fresh.readCells.mockImplementation(async (id, cursor) => page(id, cursor === null ? 0 : Number(cursor), false))
    const second = await mount(discovery(sealedRun()), fresh)
    expect(fresh.readCells).toHaveBeenCalledTimes(REPORT_PAGE_LIMIT)
    expect(second.wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(second.wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    second.wrapper.unmount()
  }, 60_000)

  it.each([
    ['ahead of', FIXTURE_NOW + 2 * 3_600_000],
    ['behind', FIXTURE_NOW - 3_600_000],
  ] as const)('sends a cutoff no later than the server’s time when the browser clock is %s it', async (_name, browser) => {
    const issuedAt = FIXTURE_NOW - 1_000
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns(), () => browser,
      { authority: { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt } })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { cutoff } = api.request.mock.calls[0]![0] as unknown as { cutoff: number }
    expect(cutoff).toBeLessThanOrEqual(Math.min(browser, issuedAt + 60_000))
    expect(cutoff).toBeGreaterThanOrEqual(Math.min(browser, issuedAt))
    wrapper.unmount()
  })

  it('regression: derives the Refresh cutoff from the discovery sample when the token is ten minutes old', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const { wrapper, api } = await mount({ ...discovery(sealedRun()), serverTime: FIXTURE_NOW }, sealedRuns(), () => FIXTURE_NOW,
      { authority: { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt: FIXTURE_NOW - 600_000 } })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { cutoff } = api.request.mock.calls[0]![0] as unknown as { cutoff: number }
    expect(cutoff).toBe(FIXTURE_NOW)
    wrapper.unmount()
  })

  it('parks focus on the heading while a slow download runs, then returns it to Export', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    const pages = cellPages('run_sealed', SCENARIOS.partial())
    const held = deferred()
    const download = api.download.getMockImplementation()!
    api.download.mockImplementation(async (...args) => {
      await held.promise
      return download(...args)
    })
    await startExport(wrapper)
    await flushPromises()
    expect(pages.length).toBeGreaterThan(0)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    held.resolve()
    await flushPromises()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-export"]').element)
    wrapper.unmount()
  })

  it('moves focus to the heading when Refresh is unavailable too', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun(), 1, FIXTURE_END + 1), sealedRuns())
    api.download.mockImplementation(() => new Promise(() => {}))
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await startExport(wrapper)
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 13 confirmation, receipts and guards', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const failExact = (api: Api) => {
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw refused('report_operational_failure')
      return original(id, exactRun)
    })
  }

  it('shows an unconfirmed run’s readable fallback without a building banner, with Try again and Export and Refresh off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport({ ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } })
    failExact(api)
    const { wrapper, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed'))
      .toBe('The latest report’s status couldn’t be confirmedAn earlier sealed report for this range is shown instead. Try again in a moment.')
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('keeps a confirmed build’s identity and cutoff until a newly listed run has been read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api, setFound, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other') throw refused('report_operational_failure')
      return original(id, exactRun)
    })
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 3 * 3_600_000 }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.target.value).toBe('run_other')
    expect(reports().session.value!.building.value).toEqual({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('settles a refresh on a later terminal manifest even when the exact read just said building', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: failedReceipt(), exact: BUILDING } }
    const { wrapper, setFound, reports, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(reports().session.value!.state.request!.exact).toBe('unavailable')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('regression: an own sealed manifest without an exact sealed read keeps the build, pages nothing and shows no error', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: ownSeal('run_next'), exact: BUILDING, cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_next' ? failedReceipt() as never : cells(id, cursor))
    const pages = api.readCells.mock.calls.length
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(reports().session.value!.state.request!.exact).toBe('building')
    expect(api.readCells.mock.calls.slice(pages).some(([id]) => id === 'run_next')).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('starts no follow-up read from a discovery that a newer one superseded', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { api, discover, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const held = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => held.promise)
    await vi.advanceTimersByTimeAsync(15_000)
    await reports().session.value!.retryList()
    await flushPromises()
    const reads = api.readManifest.mock.calls.length
    held.resolve(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await flushPromises()
    expect(api.readManifest.mock.calls.length).toBe(reads)
    expect(reports().session.value!.alive).toBe(true)
  })

  it.each([
    ['resolves', (gate: ReturnType<typeof deferred>) => gate.resolve()],
    ['rejects', (_gate: ReturnType<typeof deferred>, fail: () => void) => fail()],
  ] as const)('announces nothing when a pending copy %s after Refresh invalidated it', async (_name, settle) => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const gate = deferred()
    let fail: () => void = () => {}
    const copied = reports().session.value!.copyReference(() => new Promise<void>((resolve, reject) => {
      gate.promise.then(resolve)
      fail = () => reject(new Error('denied'))
    }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    settle(gate, fail)
    expect(await copied).toBe(false)
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).not.toMatch(/copy|Copied/i)
    wrapper.unmount()
  })

  it('announces a copy that completes while the same seal is still settled', async () => {
    const { wrapper, reports } = await mount(discovery(sealedRun()), sealedRuns())
    expect(await reports().session.value!.copyReference(async () => {})).toBe(true)
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toMatch(/^Copied report reference /)
    wrapper.unmount()
  })

  it('makes the drawer’s band table scroll region reachable by keyboard and named', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns())
    await wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').trigger('click')
    await flushPromises()
    const region = document.querySelector('[data-testid="baseline-drawer-band-scroll"]') as HTMLElement
    expect(region).not.toBeNull()
    expect(region.getAttribute('tabindex')).toBe('0')
    expect(region.getAttribute('role')).toBe('region')
    expect(region.getAttribute('aria-label')).toBe('Attrition by starting band')
    wrapper.unmount()
  })
})

describe('Baseline report: inputs derived from raw endpoint responses', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const listed = discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
  const base = { authority: 'live', gate: 'none', discovery: 'run', requested: 'none', readFailed: false, watching: false, stalled: false, verification: 'ok' }

  it.each([
    ['its own seal', { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }, null, { manifest: 'seal' }],
    ['a building receipt', { manifest: BUILDING }, null, { manifest: 'building', watching: true }],
    ['a failed receipt', { manifest: failedReceipt() }, null, { manifest: 'unavailable' }],
    ['a protocol receipt', { manifest: unavailableManifest('unavailable', ['protocol_not_frozen']) }, null, { manifest: 'protocol' }],
    ['an earlier seal while the run builds', { manifest: previous(), exact: BUILDING }, null, { manifest: 'fallback_building', watching: true }],
    ['an earlier seal after the run failed', { manifest: previous(), exact: failedReceipt() }, null, { manifest: 'fallback_ended' }],
    ['an earlier seal with an exact read error', { manifest: previous(), exact: BUILDING }, 'exact', { manifest: 'fallback_unknown', verification: 'failed' }],
    ['an operational failure code', { manifest: previous() }, 'ordinary', { manifest: 'reading', readFailed: true, verification: 'failed' }],
  ] as const)('derives the inputs for %s', async (_name, run, failing, expected) => {
    const api = transport({ ...sealedRuns(), run_next: run as Run })
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && failing === (exactRun ? 'exact' : 'ordinary')) throw refused('report_operational_failure')
      return original(id, exactRun)
    })
    const { reports } = await mount(listed, api)
    expect(reports().session.value!.inputs.value).toEqual({ ...base, ...expected })
  })

  it.each([
    ['an incomplete empty list', { ...discovery(), isComplete: false }, { discovery: 'incomplete', manifest: 'none' }],
    ['a complete empty list', discovery(), { discovery: 'empty', manifest: 'none' }],
  ] as const)('derives the inputs for %s', async (_name, found, expected) => {
    const { reports } = await mount(found, sealedRuns())
    expect(reports().session.value!.inputs.value).toEqual({ ...base, ...expected })
  })

  it('derives the inputs for an accepted refresh whose exact read returns its own seal', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(listed)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(reports().session.value!.inputs.value).toEqual({ ...base, requested: 'sealed', manifest: 'seal' })
  })

  it.each([
    ['report_unauthenticated', 'signed_out'],
  ] as const)('ends the session on a %s code from a raw manifest response', async (code, status) => {
    const { wrapper, reports } = await mount(listed, { ...sealedRuns(), run_next: refused(code) })
    expect(reports().session.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe(status)
  })
})

describe('Baseline report: round 16 ranges, deadlines and counters', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const fail = (api: Api, matches: (id: string, exactRun?: boolean) => boolean) => {
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (matches(id, exactRun)) throw refused('report_operational_failure')
      return original(id, exactRun)
    })
    return original
  }

  it('shows the retryable error instead of a seal from another enrollment range, and never exports it', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    fail(api, id => id === 'run_other')
    setFound(shiftedListing('run_other'))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    expect(await reports().session.value!.copyReference(async () => {})).toBe(false)
    wrapper.unmount()
  })

  it('counts a hung read as failed at its deadline and keeps polling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, reports, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation((id, exactRun) => exactRun ? new Promise(() => {}) : original(id, exactRun))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.reading).toBe(true)
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS)
    expect(reports().session.value!.reading).toBe(false)
    expect(reports().session.value!.state.failures).toBe(1)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    wrapper.unmount()
  })

  it('cancels a hung read when a newly listed target supersedes it', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING }, run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation((id, exactRun) => id === 'run_next' ? new Promise(() => {}) : original(id, exactRun))
    const hung = reports().session.value!.load()
    await flushPromises()
    expect(reports().session.value!.reading).toBe(true)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await hung
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(reports().session.value!.reading).toBe(false)
    wrapper.unmount()
  })

  it('loads the new target when a refused Refresh’s rediscovery changes it', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(api.readManifest).toHaveBeenCalledWith('run_other')
    wrapper.unmount()
  })

  it('stalls a watched build whose exact read keeps failing even while its fallback reads succeed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    fail(api, (id, exactRun) => id === 'run_next' && !!exactRun)
    for (let poll = 1; poll < STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('drops a copy announcement once a different seal is shown', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    expect(await reports().session.value!.copyReference(async () => {})).toBe(true)
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toMatch(/^Copied report reference /)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-live')).not.toMatch(/Copied/)
    wrapper.unmount()
  })
})

describe('Baseline report: round 15 confirmation streaks and ended replacements', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })

  it('keeps polling a healthy build when its exact read fails but its manifest still says building', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api, discover, reports, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun && id === 'run_next') throw refused('report_operational_failure')
      return original(id, exactRun)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    for (let poll = 0; poll < 3 * STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.state.failures).toBe(0)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    wrapper.unmount()
  })

  it.each([
    ['a failed receipt', { manifest: failedReceipt() }, 'failed'],
    ['an earlier seal after it failed', { manifest: previous(), exact: failedReceipt() }, 'sealed'],
  ] as const)('settles a pending refresh when its replacing run ends with %s, even while the original still builds', async (_name, replacement, view) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, setFound, discover, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    runs.run_other = replacement as Run
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.state.facts.runs.run_next!.exact!.status).toBe('building')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe(view === 'failed' ? 'placeholder' : 'sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })
})

describe('Baseline report: round 17 page refusals, carried builds, hung commands and exports', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  async function fallbackShowing() {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt(), cells: SCENARIOS.partial() } }
    const mounted = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(mounted.wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(mounted.wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const manifest = mounted.api.readManifest.getMockImplementation()!
    let ordinary = 0
    mounted.api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && !exactRun) return ++ordinary === 1 ? previous() : ownSeal('run_next')
      if (id === 'run_next' && exactRun && ordinary > 1) return ownSeal('run_next')
      return manifest(id, exactRun)
    })
    const cells = mounted.api.readCells.getMockImplementation()!
    mounted.api.readCells.mockImplementation(async (id, cursor) => id === 'run_sealed' ? failedReceipt() as never : cells(id, cursor))
    return mounted
  }

  it('pages the newly resolved seal when the fallback’s page is refused', async () => {
    const { wrapper, reports } = await fallbackShowing()
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('clears the obsolete fallback when the newly resolved seal cannot be paged', async () => {
    const { wrapper, api, reports } = await fallbackShowing()
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_sealed' || id === 'run_next' ? failedReceipt() as never : cells(id, cursor))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(false)
    wrapper.unmount()
  })

  it('keeps a confirmed build and its cutoff while a newly listed run in the same range stays unconfirmed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING }, run_other: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, discover, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun && id === 'run_other') throw refused('report_operational_failure')
      return original(id, exactRun)
    })
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 3 * 3_600_000 }))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.target.value).toBe('run_other')
    expect(text(wrapper, 'baseline-banner-building')).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    for (let poll = 1; poll < STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('reconciles a hung Refresh through discovery and retries it with the same idempotency key', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const accepted = api.request.getMockImplementation()!
    api.request.mockImplementationOnce(() => new Promise(() => {}))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-refresh')).toBe('Building…')
    const discoveries = discover.mock.calls.length
    api.request.mockImplementationOnce(accepted)
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS)
    expect(discover.mock.calls.length).toBeGreaterThan(discoveries)
    const [first, second] = api.request.mock.calls.map(([args]) => args as unknown as { idempotencyKey: string })
    expect(second!.idempotencyKey).toBe(first!.idempotencyKey)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('recovers the page when a Refresh hangs twice', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    api.request.mockImplementation(() => new Promise(() => {}))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(2 * READ_DEADLINE_MS)
    expect(api.request).toHaveBeenCalledTimes(2)
    expect(text(wrapper, 'baseline-banner-notice')).toBe('Refresh didn’t startThe request failed. Try again in a moment.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(true)
    wrapper.unmount()
  })

  it.each([
    ['a pending Refresh', true],
    ['a watched build', false],
  ] as const)('keeps %s confirmed by its exact read while paging the fallback seal keeps failing', async (_name, requested) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, discover, reports } = await mount(requested ? discovery(sealedRun()) : discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    if (requested) {
      setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
      await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
      await flushPromises()
    }
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_sealed') throw refused('report_operational_failure')
      return cells(id, cursor)
    })
    for (let poll = 0; poll < 2 * STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    expect(reports().session.value!.state.failures).toBe(0)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    wrapper.unmount()
  })

  it('cancels a superseded download so Export opens on the new seal at once', async () => {
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    api.download.mockImplementationOnce(() => new Promise(() => {}))
    await startExport(wrapper)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(reports().session.value!.state.exporting).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('Baseline report: strata that differ only by scorer configuration', () => {
  it('tells the strata apart by configuration digest in tiles, drawer headings and scorer details', async () => {
    const cells = SCENARIOS.complete()
    const twins = cells.filter(cell => cell.metric === 'verified_learning_gain.v1' && cell.horizonDays === 7 && cell.stratum.responseKind === 'keyed')
      .map(cell => ({ ...cell, stratum: { ...cell.stratum, configurationDigest: `sha256:${'c'.repeat(60)}d00d` } }))
    const { wrapper } = await mount(discovery(sealedRun()), { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: [...cells, ...twins] } })
    const tile = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(tile.text()).toContain('sha256:aaaa…aaaa')
    expect(tile.text()).toContain('sha256:cccc…d00d')
    await tile.trigger('click')
    await flushPromises()
    const drawer = document.querySelector('[data-testid="baseline-drawer"]') as HTMLElement
    const headings = [...drawer.querySelectorAll('h3')].map(heading => heading.textContent)
    expect(new Set(headings).size).toBe(headings.length)
    expect(drawer.textContent).toContain('configuration sha256:cccc…d00d')
    expect(drawer.textContent).toContain('configuration sha256:aaaa…aaaa')
    wrapper.unmount()
  })
})

describe('Baseline report: round 18 regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('moves focus to the report heading when Try again removes itself during a stalled-build retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async () => { throw refused('report_operational_failure') })
    for (let poll = 0; poll < STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(15_000)
    const retry = wrapper.get('[data-testid="baseline-error-retry"]')
    ;(retry.element as HTMLElement).focus()
    expect(document.activeElement).toBe(retry.element)
    api.readManifest.mockImplementation(original)
    await retry.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(false)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })

  it('presents an earlier seal resolved after a refused page as a fallback, never as the run’s own', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    runs.run_next = { manifest: ownSeal('run_next'), exact: failedReceipt(), cells: SCENARIOS.complete() }
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && !exactRun) return ++ordinary === 1 ? ownSeal('run_next') : previous()
      return manifest(id, exactRun)
    })
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_next' ? failedReceipt() as never : cells(id, cursor))
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    await vi.advanceTimersByTimeAsync(15_000)
    observer.disconnect()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(updates.filter(update => update === 'The refresh didn’t finish.')).toHaveLength(1)
    wrapper.unmount()
  })

  it('announces each transition through exactly one live region', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), exact: BUILDING } }
    const { wrapper, setFound } = await mount(discovery(sealedRun()), runs)
    const live = () => wrapper.findAll('[role="status"], [role="alert"], [aria-live]').filter(node => node.isVisible() || node.attributes('aria-live'))
      .filter(node => node.text().length > 0).map(node => node.attributes('data-testid'))
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toContain('Building a new report')
    expect(wrapper.get('[data-testid="baseline-banner-building"]').attributes('role')).toBeUndefined()
    expect(live()).toEqual(['baseline-live'])
    wrapper.unmount()

    const declined = await mount(discovery(sealedRun()), sealedRuns())
    declined.api.request.mockRejectedValueOnce(new Error('network'))
    await declined.wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(declined.wrapper, 'baseline-live')).toBe('Refresh didn’t start')
    expect(declined.wrapper.get('[data-testid="baseline-banner-notice"]').attributes('role')).toBeUndefined()
    declined.wrapper.unmount()

    const denied = await mount(discovery(sealedRun()), sealedRuns(), undefined, { denyDiscovery: true })
    expect(text(denied.wrapper, 'baseline-live')).toBe('')
    expect(denied.wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    denied.wrapper.unmount()
  })

  it('regression: reads the reconciled target when a twice-hung Refresh moved it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    api.request.mockImplementation(() => new Promise(() => {}))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await vi.advanceTimersByTimeAsync(2 * READ_DEADLINE_MS)
    expect(reports().session.value!.target.value).toBe('run_other')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(wrapper, 'baseline-banner-notice')).toContain('Refresh didn’t start')
    wrapper.unmount()
  })

  it('regression: records a build the exact read confirmed even when the first fallback page throws, and offers Try again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const api = transport(runs)
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementationOnce(async () => { throw refused('report_operational_failure') })
    const { wrapper, reports, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), api)
    api.readCells.mockImplementation(cells)
    const session = reports().session.value!
    expect(session.state.failures).toBe(0)
    expect(session.state.build).toEqual({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(session.polling).toBe(true)
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    wrapper.unmount()
  })

  it('regression: hides a refused seal at once when the follow-up manifest read throws', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt(), cells: SCENARIOS.partial() } }
    const { wrapper, api, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && !exactRun && ++ordinary === 2) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_sealed' ? failedReceipt() as never : cells(id, cursor))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(false)
    wrapper.unmount()
  })
})

function shiftedListing(reportRunId: string): LearnV2ReportDiscovery {
  const found = discovery({ reportRunId, cutoff: FIXTURE_NOW })
  return { ...found, grants: found.grants.map(grant => ({
    ...grant, latestRun: grant.latestRun && { ...grant.latestRun, enrollmentStartAt: FIXTURE_START + 86_400_000 },
  })) }
}

describe('Baseline report: round 19 fact regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: holds Refresh while a Try-again discovery is in flight, then reads the target it lists', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), runs)
    const held = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => held.promise)
    const retry = reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    held.resolve(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await retry
    await flushPromises()
    expect(api.readManifest).toHaveBeenCalledWith('run_other')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('regression: pages the target’s own seal when an exact read confirms it during page-refusal recovery', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING, cells: SCENARIOS.complete() },
      run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.partial() } }
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    let exact = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun) return ++exact === 1 ? BUILDING : ownSeal('run_next')
      if (id === 'run_next') return ++ordinary === 1 ? previous() : ownSeal('run_other')
      return manifest(id, exactRun)
    })
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_sealed' ? failedReceipt() as never : cells(id, cursor))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('Complete coverage')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('regression: ends Building on a terminal exact status even when paging the fallback throws', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, discover } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    runs.run_next = { manifest: previous(), exact: failedReceipt() }
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_sealed') throw refused('report_operational_failure')
      return cells(id, cursor)
    })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(discover.mock.calls.length).toBe(polls)
    wrapper.unmount()
  })

  it('regression: applies an export receipt to the displayed seal even after the export stopped being deliverable', async () => {
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    const download = deferred<Awaited<ReturnType<Api['download']>>>()
    api.download.mockImplementationOnce(() => download.promise)
    await startExport(wrapper)
    api.request.mockImplementationOnce(() => new Promise(() => {}))
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    api.readCells.mockResolvedValue(failedReceipt() as never)
    download.resolve(failedReceipt() as never)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: never announces a fallback’s late export failure over the target’s own seal', async () => {
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt() } }
    const { wrapper, api, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    let fail: (error: unknown) => void = () => {}
    api.download.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    await startExport(wrapper)
    runs.run_next = { manifest: ownSeal('run_next'), cells: SCENARIOS.complete() }
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    fail(refused('report_operational_failure'))
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).not.toContain('Export failed')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('regression: clears a stale export notice from the live region when a build starts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    api.download.mockRejectedValueOnce(refused('report_operational_failure'))
    await startExport(wrapper)
    expect(text(wrapper, 'baseline-live')).toBe('Export failed')
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('Building a new report')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('Baseline report: round 19a regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: ends the report at grant expiry by server time when the browser clock runs two minutes slow', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const expiring = { ...discovery(sealedRun()), grants: discovery(sealedRun()).grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports, setFound } = await mount(expiring, sealedRuns(), () => FIXTURE_NOW - 120_000,
      { authority: { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt: FIXTURE_NOW - 1_000 } })
    const session = reports().session.value!
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    setFound(empty())
    await vi.advanceTimersByTimeAsync(62_000)
    session.verify()
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(await session.copyReference(async () => {})).toBe(false)
    wrapper.unmount()
  })

  it('regression: keeps Refresh disabled when a confirmed build stalls, with Try again to resume', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, api } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const original = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async () => { throw refused('report_operational_failure') })
    for (let poll = 0; poll < STALL_AFTER; poll++) await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    api.readManifest.mockImplementation(original)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: drops an old Refresh announcement when a later load error changes the view', async () => {
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    api.request.mockRejectedValueOnce(new Error('network'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toBe('Refresh didn’t start')
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_sealed' ? failedReceipt() as never : cells(id, cursor))
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_sealed' && !exactRun && ++ordinary === 2) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    await reports().session.value!.load()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(text(wrapper, 'baseline-live')).toBe('')
    expect(wrapper.get('[data-testid="baseline-banner-error"]').attributes('role')).toBe('alert')
    wrapper.unmount()
  })

  it('regression: moves focus to the report heading after the discovery Try again', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { failFirstDiscovery: true })
    const retry = wrapper.get('[data-testid="baseline-discovery-retry"]')
    ;(retry.element as HTMLElement).focus()
    await retry.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 20 regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const listed = (id: string) => discovery({ reportRunId: id, cutoff: FIXTURE_NOW })

  it('regression: re-reads a seal that an export refused while another read was finishing', async () => {
    exportSpies()
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const cells = api.readCells.getMockImplementation()!
    const gate = deferred()
    let held = false
    api.readCells.mockImplementation(async (id, cursor) => {
      const page = await cells(id, cursor)
      if (!held && !('status' in page) && page.isDone) {
        held = true
        await gate.promise
      }
      return page
    })
    const reading = reports().session.value!.load()
    await flushPromises()
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    await startExport(wrapper)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    gate.resolve()
    await reading
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })

  it('regression: keeps Refresh disabled while a replacing run’s build is unresolved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: failedReceipt(), exact: failedReceipt() }, run_other: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(listed('run_other'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other' && exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  }, 20_000)

  it('regression: applies a late terminal receipt even after a newer exact read failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(listed('run_next'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const late = deferred<LearnV2Report>()
    const manifest = api.readManifest.getMockImplementation()!
    let exact = 0
    api.readManifest.mockImplementation((id, exactRun) => {
      if (id !== 'run_next' || !exactRun) return manifest(id, exactRun)
      return ++exact === 1 ? late.promise : Promise.reject(refused('report_operational_failure'))
    })
    await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(exact).toBeGreaterThan(1)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    late.resolve(failedReceipt())
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
    wrapper.unmount()
  })

  it('regression: never reads a requested run before its first listing, even from a read already in flight', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: ownSeal('run_next'), cells: SCENARIOS.complete() } }
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), runs)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementationOnce(() => new Promise(() => {}))
    const accepted = deferred<Awaited<ReturnType<Api['request']>>>()
    api.request.mockImplementationOnce(() => accepted.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    void reports().session.value!.load()
    await flushPromises()
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    accepted.resolve({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: 'run_next' as never })
    await flushPromises()
    expect(api.readManifest.mock.calls.some(([id]) => id === 'run_next')).toBe(false)
    api.readManifest.mockImplementation(manifest)
    listing.reject(new Error('network'))
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('regression: reads a replacement at once while superseded paging is still pending', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    api.readCells.mockImplementationOnce(() => new Promise(() => {}))
    void reports().session.value!.load()
    await flushPromises()
    setFound(listed('run_other'))
    void reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  }, 20_000)

  it('regression: ends at grant expiry with a slow clock and a token issued 55 seconds before entry, across a restart', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const found = (expiresAt: number, serverTime?: number) => {
      const value = discovery(sealedRun())
      return { ...value, ...(serverTime ? { serverTime } : {}), grants: value.grants.map(grant => ({ ...grant, expiresAt })) }
    }
    const { wrapper, reports, setFound } = await mount(found(FIXTURE_NOW + 60_000, FIXTURE_NOW), sealedRuns(), () => FIXTURE_NOW - 120_000,
      { authority: { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt: FIXTURE_NOW - 55_000 } })
    const first = reports().session.value!
    reports().retry()
    setFound(found(FIXTURE_NOW + 60_000))
    await flushPromises()
    const session = reports().session.value!
    expect(session).not.toBe(first)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: waits for a new credential after token expiry, with one discovery per credential', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW - 120_000)
    const { wrapper, reports, discover, authority } = await mount({ ...discovery(sealedRun()), serverTime: FIXTURE_NOW + 60_000 }, sealedRuns(),
      () => FIXTURE_NOW - 120_000, { authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 30_000 } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(discover).toHaveBeenCalledTimes(1)
    expect(reports().session.value).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    reports().retry()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(discover).toHaveBeenCalledTimes(1)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(reports().session.value!.alive).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: moves the grant deadline when a later discovery first supplies server time', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const value = discovery(sealedRun())
    const expiring = { ...value, grants: value.grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports, setFound } = await mount(expiring, sealedRuns(), () => FIXTURE_NOW - 120_000)
    const session = reports().session.value!
    setFound({ ...expiring, serverTime: FIXTURE_NOW })
    await session.retryList()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: keeps an accepted Refresh retry when the original response arrives later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING }, run_other: { manifest: previous(), exact: BUILDING } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const original = deferred<Awaited<ReturnType<Api['request']>>>()
    api.request.mockImplementationOnce(() => original.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS)
    expect(api.request).toHaveBeenCalledTimes(2)
    expect(reports().session.value!.state.request?.id).toBe('run_next')
    original.resolve({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: 'run_other' as never })
    await flushPromises()
    expect(reports().session.value!.state.request?.id).toBe('run_next')
    expect(reports().session.value!.target.value).toBe('run_next')
    wrapper.unmount()
  })

  it('regression: hides the report and its actions on a disabled Refresh receipt until discovery confirms reports', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    api.request.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) as never)
    const discoveries = discover.mock.calls.length
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(discoveries + 1)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(await reports().session.value!.copyReference(async () => {})).toBe(false)
    await reports().session.value!.refresh()
    expect(api.request).toHaveBeenCalledTimes(1)
    listing.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: moves the grant deadline when a newer server-time sample keeps the same grant expiry', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const value = discovery(sealedRun())
    const expiring = { ...value, serverTime: FIXTURE_NOW, grants: value.grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports, setFound } = await mount(expiring, sealedRuns(), () => FIXTURE_NOW - 120_000)
    const session = reports().session.value!
    await vi.advanceTimersByTimeAsync(10_000)
    setFound({ ...expiring, serverTime: FIXTURE_NOW + 40_000 })
    await session.retryList()
    await vi.advanceTimersByTimeAsync(19_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: does not turn a denial from a superseded download into an account denial', async () => {
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    const page = deferred<Awaited<ReturnType<Api['download']>>>()
    api.download.mockImplementationOnce(() => page.promise)
    await startExport(wrapper)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    page.reject(refused('report_access_denied'))
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(reports().session.value!.target.value).toBe('run_other')
    wrapper.unmount()
  })

  it('regression: a fast browser clock never beats the server sample at grant expiry', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const value = discovery(sealedRun())
    const expiring = { ...value, serverTime: FIXTURE_NOW, grants: value.grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports } = await mount(expiring, sealedRuns(), () => FIXTURE_NOW + 61_000)
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: a fast browser clock never beats the server sample at token expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports } = await mount({ ...discovery(sealedRun()), serverTime: FIXTURE_NOW }, sealedRuns(), () => FIXTURE_NOW + 61_000,
      { authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 120_000 } })
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(119_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: orders server-time samples by discovery issue order', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const value = discovery(sealedRun())
    const expiring = { ...value, serverTime: FIXTURE_NOW, grants: value.grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 60_000 })) }
    const { wrapper, reports, discover, authority } = await mount(expiring, sealedRuns())
    const session = reports().session.value!
    const older = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => older.promise)
    void session.retryList()
    await vi.advanceTimersByTimeAsync(1_000)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await vi.advanceTimersByTimeAsync(0)
    older.resolve({ ...expiring, serverTime: FIXTURE_NOW + 55_000 })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(session.alive).toBe(true)
    wrapper.unmount()
  })

  it('regression: ends the session at the earliest returned grant expiry', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const value = discovery(sealedRun())
    const [grant] = value.grants
    const found = { ...value, grants: [{ ...grant!, expiresAt: FIXTURE_NOW + 120_000 }, { ...grant!, viewerGrantId: 'grant_second' as never, expiresAt: FIXTURE_NOW + 60_000 }] }
    const { wrapper, reports } = await mount(found, sealedRuns())
    const session = reports().session.value!
    await vi.advanceTimersByTimeAsync(59_000)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(session.alive).toBe(false)
    wrapper.unmount()
  })

  it('regression: keeps actions suspended after a disabled receipt when the confirming discovery fails, with Try again only', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    discover.mockRejectedValueOnce(new Error('network'))
    api.request.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) as never)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    await reports().session.value!.refresh()
    expect(api.request).toHaveBeenCalledTimes(1)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: clears a stored disabled manifest receipt and re-reads the target once discovery confirms reports', async () => {
    const api = transport(sealedRuns())
    api.readManifest.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) as never)
    const { wrapper, discover } = await mount(discovery(sealedRun()), api)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="baseline-banner-protocol"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: announces every repeated Copy and Export, clearing the live region first', async () => {
    exportSpies()
    const { wrapper, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const announced: string[] = []
    const observer = new MutationObserver(() => { announced.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    for (let copy = 0; copy < 2; copy++) await reports().session.value!.copyReference(async () => {})
    for (let download = 0; download < 2; download++) {
      await startExport(wrapper)
      await flushPromises()
    }
    await flushPromises()
    observer.disconnect()
    expect(announced.filter(text => text.startsWith('Copied report reference'))).toHaveLength(2)
    expect(announced.filter(text => text === 'Aggregate report downloaded.')).toHaveLength(2)
    wrapper.unmount()
  })

  it('regression: Try again keeps the error on screen while it runs, and a repeated failure is announced again', async () => {
    const api = transport(sealedRuns())
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    const { wrapper } = await mount(discovery(sealedRun()), api)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    const held = deferred<Awaited<ReturnType<Api['readManifest']>>>()
    api.readManifest.mockImplementationOnce(() => held.promise)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-error-retry"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-live')).toBe('')
    held.reject(new Error('network'))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The report didn’t load')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: an access denial that arrives after its read timed out reopens the report once discovery confirms the grant', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const late = deferred<LearnV2Report>()
    api.readManifest.mockImplementationOnce(() => late.promise)
    void reports().session.value!.load()
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    late.reject(refused('report_access_denied'))
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: verifies a seal from a final page that arrives after its deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport(sealedRuns())
    const cells = api.readCells.getMockImplementation()!
    const gate = deferred()
    api.readCells.mockImplementation(async (id, cursor) => {
      const page = await cells(id, cursor)
      if (!('status' in page) && page.isDone) await gate.promise
      return page
    })
    const { wrapper } = await mount(discovery(sealedRun()), api)
    await vi.advanceTimersByTimeAsync(READ_DEADLINE_MS)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    gate.resolve()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })

  it('regression: clears the export-stopped notice once newer pages verify the seal', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    const manifest = api.readManifest.getMockImplementation()!
    const gate = deferred()
    api.readManifest.mockImplementationOnce(async (id, exactRun) => {
      await gate.promise
      return manifest(id, exactRun)
    })
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    await startExport(wrapper)
    expect(text(wrapper, 'baseline-banner-notice')).toContain('Export stopped')
    gate.resolve()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('')
    wrapper.unmount()
  })
})

describe('Baseline report: round 20a regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const listed = (id: string) => discovery({ reportRunId: id, cutoff: FIXTURE_NOW })

  it('regression: offers Try again when the manifest still names an earlier seal whose pages are refused', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt() } }
    const api = transport(runs)
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockResolvedValue(failedReceipt() as never)
    const { wrapper } = await mount(listed('run_next'), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    api.readCells.mockImplementation(cells)
    await wrapper.get('[data-testid="baseline-error-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    wrapper.unmount()
  })

  it('regression: offers Try again after three different seals are refused in a row', async () => {
    const api = transport({ ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt() } })
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => exactRun ? manifest(id, true) : ownSeal(`run_earlier_${++ordinary}`))
    api.readCells.mockResolvedValue(failedReceipt() as never)
    const { wrapper } = await mount(listed('run_next'), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    const reads = ordinary
    await flushPromises()
    expect(ordinary).toBe(reads)
    wrapper.unmount()
  })

  it('regression: issues no further pages for a superseded target', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: ownSeal('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    const cells = api.readCells.getMockImplementation()!
    const first = deferred()
    api.readCells.mockImplementationOnce(async (id, cursor) => {
      await first.promise
      return cells(id, cursor)
    })
    void reports().session.value!.load()
    await flushPromises()
    setFound(listed('run_other'))
    void reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    const pages = api.readCells.mock.calls.length
    first.resolve()
    await flushPromises()
    expect(api.readCells.mock.calls.length).toBe(pages)
    wrapper.unmount()
  })

  it('regression: keeps the last readable report during a Refresh whose exact read fails', async () => {
    const runs: Record<string, Run | Error> = { ...sealedRuns(), run_next: refused('report_operational_failure') }
    const { wrapper, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(listed('run_next'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    expect(text(wrapper, 'baseline-live')).toBe('Building a new report. The sealed report stays visible until it finishes.')
    wrapper.unmount()
  })

  it('regression: never shows a newly returned fallback from another enrollment range', async () => {
    const { wrapper } = await mount(shiftedListing('run_next'), { ...sealedRuns(), run_next: { manifest: previous(), exact: failedReceipt() } })
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('Baseline report: every action announces each completion', () => {
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])
  type Mounted = Awaited<ReturnType<typeof mount>>
  type Row = {
    action: string
    outcome: 'success' | 'failure'
    expected: (text: string) => boolean
    notice?: string
    failing?: boolean
    act: (mounted: Mounted, round: number) => Promise<void>
  }
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
  }
  const copy = (fail: boolean) => async ({ reports }: Mounted) => {
    await reports().session.value!.copyReference(async () => { if (fail) throw new Error('denied') })
  }
  const download = (fail: boolean) => async ({ wrapper, api }: Mounted) => {
    if (fail) api.download.mockRejectedValueOnce(refused('report_operational_failure'))
    await startExport(wrapper)
  }
  const refresh = (fail: boolean) => async ({ wrapper, api, setFound }: Mounted, round: number) => {
    const id = `run_${round}`
    if (fail) api.request.mockRejectedValueOnce(new Error('network'))
    else {
      api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'requested', reportRunId: id as never })
      setFound(discovery({ reportRunId: id, cutoff: FIXTURE_NOW }))
    }
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
  }
  const retry = async ({ reports }: Mounted) => {
    await reports().session.value!.retryList()
  }
  const recheck = (fail: boolean) => async ({ api, discover, reports }: Mounted, round: number) => {
    if (round > 0 && fail) await reports().session.value!.retryList()
    if (fail) discover.mockRejectedValueOnce(new Error('network'))
    api.readManifest.mockResolvedValueOnce(DISABLED as never)
    void reports().session.value!.load()
    await vi.advanceTimersByTimeAsync(round > 0 ? POLL_MS : 0)
  }
  const ROWS: Row[] = [
    { action: 'Copy', outcome: 'success', expected: text => text.startsWith('Copied report reference'), act: copy(false) },
    { action: 'Copy', outcome: 'failure', expected: text => text === 'Couldn’t copy the report reference.', act: copy(true) },
    { action: 'Export', outcome: 'success', expected: text => text === 'Aggregate report downloaded.', act: download(false) },
    { action: 'Export', outcome: 'failure', expected: text => text === 'Export failed', notice: 'Export failed', act: download(true) },
    { action: 'Refresh', outcome: 'success', expected: text => text === 'The new report sealed and is now shown.', act: refresh(false) },
    { action: 'Refresh', outcome: 'failure', expected: text => text === 'Refresh didn’t start', notice: 'Refresh didn’t start', act: refresh(true) },
    { action: 'Try again', outcome: 'success', expected: text => text === 'Checked for the latest report.', act: retry },
    {
      action: 'Try again', outcome: 'failure', expected: text => text === 'The report didn’t load', failing: true, act: retry,
    },
    { action: 'Capability recheck', outcome: 'success', expected: text => text === 'Checked for the latest report.', act: recheck(false) },
    { action: 'Capability recheck', outcome: 'failure', expected: text => text === 'The report didn’t load', act: recheck(true) },
  ]

  it.each(ROWS.map(row => [row.action, row.outcome, row] as const))('%s %s, repeated twice, gives a fresh live-region update for each completion', async (_action, outcome, row) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    exportSpies()
    const runs: Record<string, Run | Error> = {
      ...(row.failing ? { run_sealed: new Error('network') } : sealedRuns()),
      ...Object.fromEntries([0, 1].map(round => [`run_${round}`, { manifest: ownSeal(`run_${round}`), exact: ownSeal(`run_${round}`), cells: SCENARIOS.complete() }])),
    }
    const api = transport(runs)
    const mounted = await mount(discovery(sealedRun()), api)
    if (row.failing) expect(mounted.wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('error')
    const live = mounted.wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    for (let round = 0; round < 2; round++) {
      if (outcome === 'success' && round === 0 && row.notice === undefined) {
        const failing = ROWS.find(other => other.action === row.action && other.outcome === 'failure')!
        if (failing.notice) {
          await failing.act(mounted, 9)
          await settle()
        }
      }
      await row.act(mounted, round)
      await settle()
    }
    observer.disconnect()
    expect(updates.filter(row.expected)).toHaveLength(2)
    const notice = mounted.wrapper.find('[data-testid="baseline-banner-notice"]')
    if (row.notice) expect(notice.text()).toContain(row.notice)
    else expect(notice.exists()).toBe(false)
    mounted.wrapper.unmount()
  })
})

describe('Baseline report: population labels agree everywhere', () => {
  it.each(POPULATIONS.map(population => [population.key, population.label] as const))('names %s as “%s” in the matrix and the unlinked false-mastery footer', async (key, label) => {
    const cells = [...SCENARIOS.complete(), publishedCell({ metric: 'fm', horizon: null, population: key, eligible: 6, observed: 0 })]
    const { wrapper } = await mount(discovery(sealedRun()), { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells } })
    const headers = wrapper.findAll('[data-testid="baseline-matrix"] [role="columnheader"]').map(header => header.text())
    expect(headers.some(header => header.startsWith(label))).toBe(true)
    const footers = wrapper.findAll('[data-testid="baseline-unlinked"]').map(footer => footer.text())
    expect(footers.some(footer => footer.includes(`(${label})`))).toBe(true)
    wrapper.unmount()
  })
})

describe('Baseline report: replaced Refresh builds stay watched', () => {
  it('regression: keeps watching a confirmed replacement build when its next status check fails and the ordinary read returns the earlier seal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = {
      ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() }, run_other: { manifest: previous, exact: BUILDING },
    }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    const session = reports().session.value!
    expect(session.target.value).toBe('run_other')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun && id === 'run_other') throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    const polls = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.readManifest.mock.calls.length).toBeGreaterThan(polls)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(await session.copyReference(async () => {})).toBe(false)
    expect(text(wrapper, 'baseline-live')).not.toBe('The refresh didn’t finish.')
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(api.readManifest.mock.calls.length).toBeGreaterThan(reads)
    wrapper.unmount()
  }, 20_000)
})

describe('Baseline report: Try again and recheck announce only the settled outcome', () => {
  const ownSeal = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])
  const UNCONFIRMED = 'The latest report’s status couldn’t be confirmed'
  type Mounted = Awaited<ReturnType<typeof mount>>
  const disable = async ({ api, reports }: Mounted, round: number) => {
    api.readManifest.mockResolvedValueOnce(DISABLED as never)
    void reports().session.value!.load()
    await vi.advanceTimersByTimeAsync(round > 0 ? POLL_MS : 0)
  }
  const CASES: [string, string, (mounted: Mounted, round: number) => Promise<void>][] = [
    ['Try again', 'discovery ok and the read fails', async ({ api, reports }) => {
      const manifest = api.readManifest.getMockImplementation()!
      api.readManifest.mockRejectedValue(new Error('network'))
      await reports().session.value!.retryList()
      await vi.advanceTimersByTimeAsync(0)
      api.readManifest.mockImplementation(manifest)
    }],
    ['Try again', 'discovery fails and the read is ok', async ({ discover, reports }) => {
      discover.mockRejectedValueOnce(new Error('network'))
      await reports().session.value!.retryList()
    }],
    ['Capability recheck', 'discovery ok and the read fails', async (mounted, round) => {
      const manifest = mounted.api.readManifest.getMockImplementation()!
      mounted.api.readManifest.mockRejectedValue(new Error('network')).mockResolvedValueOnce(DISABLED as never)
      void mounted.reports().session.value!.load()
      await vi.advanceTimersByTimeAsync(round > 0 ? POLL_MS : 0)
      await flushPromises()
      mounted.api.readManifest.mockImplementation(manifest)
    }],
  ]

  it.each(CASES)('%s with %s announces that the latest report is unconfirmed, each time', async (_action, _case, act) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const mounted = await mount(discovery(sealedRun()), sealedRuns())
    const live = mounted.wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    for (let round = 0; round < 2; round++) {
      await act(mounted, round)
      await vi.advanceTimersByTimeAsync(0)
      await flushPromises()
    }
    observer.disconnect()
    expect(updates.filter(text => text === UNCONFIRMED)).toHaveLength(2)
    expect(updates).not.toContain('Checked for the latest report.')
    mounted.wrapper.unmount()
  })

  it.each([
    ['Try again', async ({ reports }: Mounted) => { void reports().session.value!.retryList() }],
    ['Capability recheck', disable],
  ] as const)('%s waits for a newly listed report to finish loading before announcing', async (_action, act) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_new: { manifest: ownSeal('run_new'), cells: SCENARIOS.complete() } }
    const api = transport(runs)
    const mounted = await mount(discovery(sealedRun()), api)
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_new') await held.promise
      return manifest(id, exactRun)
    })
    mounted.setFound(discovery({ reportRunId: 'run_new', cutoff: FIXTURE_NOW }))
    await act(mounted, 0)
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(mounted.reports().session.value!.target.value).toBe('run_new')
    expect(text(mounted.wrapper, 'baseline-live')).not.toBe('Checked for the latest report.')
    held.resolve()
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(text(mounted.wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(text(mounted.wrapper, 'baseline-live')).toBe('Checked for the latest report.')
    mounted.wrapper.unmount()
  })
})

describe('Baseline report: round 25a regressions', () => {
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])
  const status = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')

  it('regression: applies a confirmed shutdown from the recheck straight to not found, with no further discovery', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    discover.mockResolvedValueOnce({ ...discovery(), status: 'disabled', grants: [], isComplete: true, serverTime: FIXTURE_NOW }).mockRejectedValue(new Error('network'))
    api.readManifest.mockResolvedValueOnce(DISABLED as never)
    const before = discover.mock.calls.length
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('not_found')
    expect(discover.mock.calls.length).toBe(before + 1)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('regression: uses one announcement source while Try again ends in a full read failure', async () => {
    const { wrapper, reports } = await mount(discovery(sealedRun()), { run_sealed: new Error('network') })
    expect(wrapper.get('[data-testid="baseline-banner-error"]').attributes('role')).toBe('alert')
    const retry = reports().session.value!.retryList()
    await flushPromises()
    await retry
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toBe('The report didn’t load')
    expect(wrapper.get('[data-testid="baseline-banner-error"]').attributes('role')).toBeUndefined()
    expect(wrapper.findAll('[role="alert"]')).toHaveLength(0)
    wrapper.unmount()
  })

  const building = (): Record<string, Run> => ({ ...sealedRuns(), run_next: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), exact: BUILDING } })

  it('regression: never raises the error alert alongside the live region when Try again moves from another view to a read failure', async () => {
    const { wrapper, setFound, reports } = await mount({ ...discovery(), isComplete: false }, { run_sealed: new Error('network') })
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('list_incomplete')
    setFound(discovery(sealedRun()))
    let alerts = 0
    const observer = new MutationObserver(() => { alerts += wrapper.element.querySelectorAll('[role="alert"]').length })
    observer.observe(wrapper.element, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] })
    await reports().session.value!.retryList()
    await flushPromises()
    observer.disconnect()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The report didn’t load')
    expect(alerts).toBe(0)
    wrapper.unmount()
  })

  it('regression: moves focus to the report heading when activating Refresh disables it', async () => {
    const { wrapper, setFound } = await mount(discovery(sealedRun()), building())
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const refresh = wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh.element as HTMLElement).focus()
    await refresh.trigger('click')
    await flushPromises()
    expect(refresh.attributes('disabled')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })

  it('regression: moves focus to the report heading when a focused Export becomes disabled', async () => {
    const { wrapper, reports, setFound } = await mount(discovery(sealedRun()), building())
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const trigger = wrapper.get('[data-testid="baseline-export"]')
    ;(trigger.element as HTMLElement).focus()
    void reports().session.value!.refresh()
    await flushPromises()
    expect(trigger.attributes('disabled')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })

  it('regression: keeps focus on the enabled Export control while Copy runs and completes', async () => {
    const { wrapper, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const trigger = wrapper.get('[data-testid="baseline-export"]')
    ;(trigger.element as HTMLElement).focus()
    const copied = reports().session.value!.copyReference(async () => {})
    await flushPromises()
    expect(document.activeElement).toBe(trigger.element)
    expect(await copied).toBe(true)
    await flushPromises()
    expect(document.activeElement).toBe(trigger.element)
    expect(trigger.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: counts open windows apart from not-yet-due episodes on the tile and in the drawer', async () => {
    const cells = SCENARIOS.partial().map(cell => cell.counts && cell.stratum.flow === 'v2_today' && cell.stratum.checkSurface !== 'canvas' && cell.horizonDays === 7 && cell.metric.includes('false')
      ? { ...cell, status: 'insufficient_data' as const, observedValue: null, counts: { ...cell.counts, notYetDue: 4, windowOpen: 3 } }
      : cell)
    const { wrapper } = await mount(discovery(sealedRun()), { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells } })
    const tile = wrapper.get('[data-testid="baseline-matrix"] [data-testid="baseline-tile-today-fm-7"]')
    expect(tile.text()).toContain('4 not yet due')
    expect(tile.text()).not.toContain('7 not yet due')
    await tile.trigger('click')
    await flushPromises()
    expect(document.querySelector('[data-testid="drawer-not-yet-due"]')?.textContent).toContain('4 ')
    expect(document.querySelector('[data-testid="drawer-window-open"]')?.textContent).toContain('3 ')
    expect(document.querySelector('[data-testid="drawer-window-open"]')?.textContent).toContain('check window still open')
    wrapper.unmount()
  })
})

describe('Baseline report: round 26b regressions', () => {
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])

  it('regression: keeps every action suspended until the recheck read settles, then shows the retained seal as unconfirmed when it fails', async () => {
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const held = deferred<Awaited<ReturnType<Api['readManifest']>>>()
    api.readManifest.mockResolvedValueOnce(DISABLED as never).mockImplementationOnce(() => held.promise)
    void session.load()
    await flushPromises()
    expect(session.state.suspended).toBe(false)
    expect(session.state.rechecking).toBe(true)
    expect(await session.copyReference(async () => {})).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    held.reject(new Error('network'))
    await flushPromises()
    expect(session.state.rechecking).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The latest report’s status couldn’t be confirmed')
    wrapper.unmount()
  })

  it('regression: Try again that settles on a readable fallback announces exactly the rendered state when the latest run ended', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const { wrapper, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The latest report run isn’t available')
    wrapper.unmount()
  })
})

describe('Baseline report: round 26a regressions', () => {
  it('regression: settles an export refusal followed by a readable fallback and a failing exact read without a read loop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_0: { manifest: sealedManifest('run_0', { populationAdmission: FULL }), cells: SCENARIOS.complete() } }
    const api = transport(runs)
    const { wrapper } = await mount(discovery(sealedRun()), api)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_sealed' && exactRun) throw new Error('network')
      if (id === 'run_sealed') return runs.run_0!.manifest as never
      return manifest(id, exactRun)
    })
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    const before = api.readManifest.mock.calls.length
    await startExport(wrapper)
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(api.readManifest.mock.calls.length - before).toBeLessThanOrEqual(4)
    const view = wrapper.get('[data-testid="baseline-report"]').attributes('data-view')
    expect(view).not.toBe('loading')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists() || wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    const settled = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(api.readManifest.mock.calls.length).toBe(settled)
    wrapper.unmount()
  })

  it('regression: shows the first-report state when discovery returns the same grant with a complete, empty run list, and never stores a denial', async () => {
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    api.readManifest.mockRejectedValue(refused('report_access_denied'))
    setFound(discovery())
    await reports().session.value!.retryList()
    await flushPromises()
    expect(reports().session.value!.target.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    wrapper.unmount()
  })

  it('regression: a refusal of a stale run triggers discovery instead of an account denial', async () => {
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    setFound(discovery())
    api.readManifest.mockRejectedValueOnce(refused('report_access_denied'))
    const before = discover.mock.calls.length
    void reports().session.value!.load()
    await flushPromises()
    expect(discover.mock.calls.length).toBe(before + 1)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    wrapper.unmount()
  })
})

describe('Baseline report: round 27a regressions', () => {
  it('regression: a run refusal followed by a failed discovery shows the neutral retry screen and stores no account denial', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_access_denied'))
    discover.mockRejectedValueOnce(new Error('network'))
    void reports().session.value!.load()
    await flushPromises()
    api.readManifest.mockImplementation(manifest)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('failed')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    await wrapper.get('[data-testid="baseline-discovery-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a complete empty listing after a settled Refresh shows the first-report state', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), exact: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    setFound(discovery())
    await reports().session.value!.retryList()
    await flushPromises()
    expect(reports().session.value!.target.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    wrapper.unmount()
  }, 20_000)

  it('regression: a newer report that appears after a Refresh settled is not announced as replacing it', async () => {
    const own = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: own('run_next'), exact: own('run_next'), cells: SCENARIOS.complete() },
      run_later: { manifest: own('run_later'), cells: SCENARIOS.complete() },
    }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    setFound(discovery({ reportRunId: 'run_later', cutoff: FIXTURE_NOW }))
    await reports().session.value!.retryList()
    await flushPromises()
    expect(reports().session.value!.state.facts.request?.replacedBy).toBeNull()
    expect(text(wrapper, 'baseline-live')).not.toBe('A newer report replaced this refresh.')
    expect(reports().session.value!.target.value).toBe('run_later')
    wrapper.unmount()
  })
})

describe('Baseline report: round 27b regressions', () => {
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])

  it('regression: keeps actions locked while Try again after a failed recheck is still reading', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    discover.mockRejectedValueOnce(new Error('network'))
    api.readManifest.mockResolvedValueOnce(DISABLED as never)
    void session.load()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    const held = deferred<Awaited<ReturnType<Api['readManifest']>>>()
    api.readManifest.mockImplementationOnce(() => held.promise)
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.suspended).toBe(false)
    expect(session.state.rechecking).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(await session.copyReference(async () => {})).toBe(false)
    held.resolve(sealedManifest('run_sealed', { populationAdmission: FULL }) as never)
    await retry
    await flushPromises()
    expect(session.state.rechecking).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: moves to the first-report state when a renewed credential lists no run after a sealed Refresh', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const { wrapper, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    setFound(discovery())
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value!.target.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    wrapper.unmount()
  })
})

describe('Baseline report: round 28a regressions', () => {
  const own = (id: string) => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: a Refresh settles with its sealed replacement and never claims or announces a later run', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: previous, exact: BUILDING },
      run_other: { manifest: own('run_other'), exact: own('run_other'), cells: SCENARIOS.complete() },
      run_later: { manifest: own('run_later'), exact: own('run_later'), cells: SCENARIOS.complete() },
    }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    expect(session.state.request?.replacedBy).toBe('run_other')
    expect(session.state.request?.exact).toBe('sealed')
    expect(text(wrapper, 'baseline-live')).toBe('A newer report replaced this refresh.')
    setFound(discovery({ reportRunId: 'run_later', cutoff: FIXTURE_NOW }))
    await session.retryList()
    await flushPromises()
    expect(session.state.request?.replacedBy).toBe('run_other')
    expect(session.target.value).toBe('run_later')
    expect(text(wrapper, 'baseline-live')).not.toBe('A newer report replaced this refresh.')
    setFound(discovery())
    await session.retryList()
    await flushPromises()
    expect(session.target.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: an incomplete listing that cannot confirm the shown seal shows it as unconfirmed and keeps Refresh gated', async () => {
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    setFound({ ...discovery(), isComplete: false })
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    setFound(discovery(sealedRun()))
    await wrapper.get('[data-testid="baseline-unconfirmed-retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('Baseline report: round 28b regressions', () => {
  const DISABLED = unavailableManifest('disabled', ['disabled', 'protocol_not_frozen'])
  const status = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')

  it('regression: a refused Refresh run that discovery no longer lists goes to the first-report state, not a denial', async () => {
    const runs: Record<string, Run | Error> = { ...sealedRuns(), run_next: refused('report_access_denied') }
    const { wrapper, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery())
    discover.mockResolvedValueOnce(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(status(wrapper)).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(reports().session.value!.target.value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    wrapper.unmount()
  })

  it('regression: a refused build whose confirming discovery fails shows the neutral retry screen at once', async () => {
    const runs: Record<string, Run | Error> = buildingRuns()
    const { wrapper, discover, reports } = await mount(BUILDING_FOUND(), runs)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    runs.run_next = refused('report_access_denied')
    discover.mockRejectedValueOnce(new Error('network'))
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: an incomplete listing gates Refresh with its note over the cached seal', async () => {
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    setFound({ ...discovery(), isComplete: false })
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toBe('Refresh waits until the report list is read in full.')
    wrapper.unmount()
  })

  it('regression: a capability recheck keeps Try again gated and holds the live region until it settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    exportSpies()
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const page = deferred<Awaited<ReturnType<Api['download']>>>()
    api.download.mockImplementationOnce(() => page.promise)
    await startExport(wrapper)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    api.readManifest.mockResolvedValueOnce(DISABLED as never)
    void session.load()
    await vi.advanceTimersByTimeAsync(0)
    expect(session.state.rechecking).toBe(true)
    page.resolve(failedReceipt() as never)
    await vi.advanceTimersByTimeAsync(0)
    expect(text(wrapper, 'baseline-live')).toBe('')
    for (const id of ['baseline-error-retry', 'baseline-list-retry', 'baseline-unconfirmed-retry']) {
      const retry = wrapper.find(`[data-testid="${id}"]`)
      if (retry.exists()) expect(retry.attributes('disabled')).toBeDefined()
    }
    await session.retryList()
    expect(session.state.rechecking).toBe(true)
    listing.resolve(discovery(sealedRun()))
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(session.state.rechecking).toBe(false)
    expect(text(wrapper, 'baseline-live')).not.toBe('Export stopped')
    wrapper.unmount()
  })

  it('regression: a renewed credential after a failed first discovery shows the report with no extra discovery', async () => {
    const { wrapper, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { failFirstDiscovery: true })
    expect(status(wrapper)).toBe('failed')
    const session = reports().session.value!
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value).toBe(session)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('Baseline report: round 29b regressions', () => {
  it('regression: holds an incomplete listing with a run as unresolved until a complete discovery, even across failed discoveries', async () => {
    const { wrapper, discover, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    setFound({ ...discovery(sealedRun()), isComplete: false })
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    discover.mockRejectedValueOnce(new Error('network'))
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    setFound(discovery(sealedRun()))
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: a Refresh denied for one revoked grant moves to the remaining grant instead of a lasting denial', async () => {
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const found = discovery(sealedRun())
    setFound({ ...found, grants: found.grants.map(grant => ({ ...grant, viewerGrantId: 'grant_remaining' as never })) })
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(reports().session.value!.grant.value?.viewerGrantId).toBe('grant_remaining')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a settled Refresh outcome is announced once, not again on Try again or a recheck', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    await session.retryList()
    await flushPromises()
    api.readManifest.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) as never)
    void session.load()
    await flushPromises()
    observer.disconnect()
    expect(updates.filter(update => update === 'The new report sealed and is now shown.')).toHaveLength(1)
    expect(updates).toContain('Checked for the latest report.')
    wrapper.unmount()
  })
})

describe('Baseline report: round 30a regressions', () => {
  it.each([
    ['failed', '[data-testid="baseline-discovery-retry"]'],
    ['mismatch', '[data-testid="baseline-mismatch-reload"]'],
    ['auth_failed', '[data-testid="baseline-auth-reload"]'],
    ['signed_out', '[data-testid="baseline-signed-out-home"]'],
  ] as const)('the %s screen offers its recovery action', async (value, action) => {
    const Host = defineComponent({
      setup: () => () => h(ReportScreen, { reports: { status: computed(() => value), session: shallowRef(null), retry: vi.fn(), reload: vi.fn() } as never }),
    })
    const wrapper = await mountSuspended(Host)
    expect(wrapper.find(action).exists()).toBe(true)
    expect(wrapper.text()).not.toMatch(/baseline|report/i)
    wrapper.unmount()
  })

  it('regression: an incomplete listing over a readable fallback shows it as unconfirmed with Try again', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const listed = discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    const { wrapper, setFound, reports } = await mount(listed, runs)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    setFound({ ...listed, isComplete: false })
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-unconfirmed-retry"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: a settled non-success view with Refresh unavailable always offers Try again', async () => {
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), { run_sealed: { manifest: unavailableManifest('unavailable', ['protocol_not_frozen']) } })
    expect(wrapper.find('[data-testid="baseline-banner-protocol"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-recover-retry"]').attributes('disabled')).toBeUndefined()
    setFound(discovery(sealedRun()))
    await reports().session.value!.retryList()
    wrapper.unmount()
  })
})

describe('Baseline report: round 30b regressions', () => {
  it('regression: shows the neutral shell while a grant refusal is rediscovered, then the neutral retry screen when rediscovery fails', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(session.state.rechecking).toBe(true)
    expect(reports().status.value).toBe('waiting')
    expect(wrapper.find('[data-testid="baseline-refresh"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(await session.copyReference(async () => {})).toBe(false)
    listing.reject(new Error('network'))
    await flushPromises()
    expect(session.state.rechecking).toBe(false)
    expect(reports().status.value).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('regression: keeps the unconfirmed view when Try again lists the same run but its manifest read fails', async () => {
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    setFound({ ...discovery(sealedRun()), isComplete: false })
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    setFound(discovery(sealedRun()))
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(new Error('network'))
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The latest report’s status couldn’t be confirmed')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: credential renewal revalidates the retained target’s manifest', async () => {
    const runs: Record<string, Run> = { ...sealedRuns() }
    const { wrapper, api, authority } = await mount(discovery(sealedRun()), runs)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    runs.run_sealed = { manifest: failedReceipt() }
    const reads = api.readManifest.mock.calls.length
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readManifest.mock.calls.slice(reads).some(([id]) => id === 'run_sealed')).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    wrapper.unmount()
  })
})

describe('Baseline report: round 31b verification attempts', { timeout: 20_000 }, () => {
  it('regression: Try again after a grant refusal keeps the latch and the action gate until the attempt settles', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    discover.mockRejectedValueOnce(new Error('network'))
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(session.blocked).toBe(true)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.rechecking).toBe(true)
    expect(session.blocked).toBe(true)
    expect(reports().status.value).toBe('waiting')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    listing.resolve(discovery(sealedRun()))
    await retry
    await flushPromises()
    expect(session.state.rechecking).toBe(false)
    expect(session.blocked).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a failed retry over an incomplete listing with a fallback stays unconfirmed and never announces a terminal outcome', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const listed = discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    const { wrapper, api, setFound, reports } = await mount({ ...listed, isComplete: false }, runs)
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    setFound(listed)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(new Error('network'))
    await session.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The latest report’s status couldn’t be confirmed')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a renewal whose manifest read fails leaves the seal unconfirmed with Try again and Export and Refresh off', async () => {
    const { wrapper, api, authority } = await mount(discovery(sealedRun()), sealedRuns())
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: a successful renewal discovery clears an earlier discovery error', async () => {
    const { discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    discover.mockRejectedValueOnce(new Error('network'))
    await session.retryList()
    await flushPromises()
    expect(session.state.discoveryErrored).toBe(true)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.discoveryErrored).toBe(false)
    expect(session.state.facts.attempt?.ok).toBe(true)
  })

  it('regression: keeps keyboard focus on the replacement report heading when rediscovery switches grants', async () => {
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const first = reports().session.value!
    const found = discovery(sealedRun())
    setFound({ ...found, grants: found.grants.map(grant => ({ ...grant, viewerGrantId: 'grant_remaining' as never })) })
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    const refresh = wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh.element as HTMLElement).focus()
    await refresh.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(reports().session.value).not.toBe(first)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 32a regressions', { timeout: 20_000 }, () => {
  it('regression: a renewal whose exact status read fails keeps the fallback unconfirmed with Try again and every action off', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const { wrapper, api, authority, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readManifest.mock.calls.some(([id, exactRun]) => id === 'run_next' && exactRun)).toBe(true)
    expect(session.state.facts.attempt?.ok).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(await session.copyReference(async () => {})).toBe(false)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: closing the action gate closes an open Export menu and moves focus off it', async () => {
    const { wrapper, discover, authority } = await mount(discovery(sealedRun()), sealedRuns())
    await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-export-json"]')).not.toBeNull()
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await nextTick()
    const items = [...document.querySelectorAll('[data-testid="baseline-export-json"], [data-testid="baseline-export-reference"]')]
    for (const item of items) expect(item.hasAttribute('data-disabled')).toBe(true)
    await flushPromises()
    expect(document.querySelector('[data-testid="baseline-export-json"]')).toBeNull()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    listing.resolve(discovery(sealedRun()))
    await flushPromises()
    wrapper.unmount()
  })
})

describe('Baseline report: round 32a harness findings', { timeout: 20_000 }, () => {
  it('regression: an action announcement that left the live region never returns when the view comes back', async () => {
    const { wrapper, api, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    await session.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-live')).toBe('Checked for the latest report.')
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 2 }
    await flushPromises()
    listing.resolve(discovery(sealedRun()))
    await flushPromises()
    observer.disconnect()
    expect(updates.filter(update => update === 'Checked for the latest report.')).toHaveLength(1)
    wrapper.unmount()
  })

  it('regression: a renewal whose discovery lists a new run reads that run’s manifest once', async () => {
    const next = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: next, exact: next, cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, authority } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const reads = api.readManifest.mock.calls.length
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readManifest.mock.calls.slice(reads).filter(([id, exactRun]) => id === 'run_next' && !exactRun)).toHaveLength(1)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('Baseline report: round 32b regressions', { timeout: 20_000 }, () => {
  it('regression: a pending Try again after a failed attempt keeps the fallback unconfirmed until it succeeds', async () => {
    const { wrapper, api, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-unconfirmed-retry"]').attributes('disabled')).toBeDefined()
    listing.resolve(discovery(sealedRun()))
    await retry
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a pending recheck after a suspension keeps the page suspended until it succeeds', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async () => unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']))
    discover.mockRejectedValueOnce(new Error('network'))
    await session.load()
    await flushPromises()
    expect(session.state.suspended).toBe(true)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    api.readManifest.mockImplementation(manifest)
    const cells = deferred<LearnV2ReportCells>()
    const readCells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementationOnce(() => cells.promise)
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    cells.resolve(await readCells('run_sealed' as never, null))
    await retry
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a failed verification of a known build shows the unconfirmed state with Try again and keeps polling the build', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, authority, setFound } = await mount(discovery(sealedRun()), buildingRuns())
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    const banners = wrapper.findAll('[data-testid^="baseline-banner-"]').map(banner => banner.attributes('data-testid'))
    expect(banners.indexOf('baseline-banner-latest-unconfirmed')).toBeLessThan(banners.indexOf('baseline-banner-building'))
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(api.readManifest.mock.calls.length).toBeGreaterThan(reads)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: keeps keyboard focus in the report when rediscovery switches grants with the measure drawer open', async () => {
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const first = reports().session.value!
    await wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').trigger('click')
    await flushPromises()
    const drawer = document.querySelector('[data-testid="baseline-drawer"]') as HTMLElement
    expect(drawer.contains(document.activeElement)).toBe(true)
    const found = discovery(sealedRun())
    setFound({ ...found, grants: found.grants.map(grant => ({ ...grant, viewerGrantId: 'grant_remaining' as never })) })
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    await first.refresh()
    await flushPromises()
    await flushPromises()
    expect(reports().session.value).not.toBe(first)
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 33b regressions', { timeout: 20_000 }, () => {
  it('regression: a pending Try again over an incomplete listing keeps the fallback unconfirmed and every action off', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const listed = discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    const { wrapper, api, setFound, reports } = await mount({ ...listed, isComplete: false }, runs)
    const session = reports().session.value!
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    setFound(listed)
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      await held.promise
      return manifest(id, exactRun)
    })
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(await session.copyReference(async () => {})).toBe(false)
    held.resolve()
    await retry
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a renewal waits for a slow replaced-run exact read, and its rejection fails the attempt', async () => {
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: BUILDING, exact: BUILDING },
      run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL }), cells: SCENARIOS.partial() },
    }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const session = reports().session.value!
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_CUTOFF }))
    const exact = deferred<never>()
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => id === 'run_next' && exactRun ? exact.promise : manifest(id, exactRun))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readManifest.mock.calls.some(([id, exactRun]) => id === 'run_next' && exactRun)).toBe(true)
    expect(session.state.facts.attempt?.ok).toBeNull()
    const pending = session.view.value
    expect(pending.kind === 'sealed' && pending.manifest.reportRunId === 'run_other' && !pending.latestUnconfirmed).toBe(false)
    expect(text(wrapper, 'baseline-live')).not.toBe('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    exact.reject(refused('report_operational_failure'))
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(false)
    expect(['baseline-unconfirmed-retry', 'baseline-error-retry'].some(id => wrapper.find(`[data-testid="${id}"]`).exists())).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })
})

describe('Baseline report: round 33a regressions', { timeout: 20_000 }, () => {
  const blurDisabled = () => {
    if (!(document.activeElement as HTMLButtonElement | null)?.disabled) return
    const spare = document.createElement('button')
    document.body.append(spare)
    spare.focus()
    spare.remove()
    expect([null, document.body]).toContain(document.activeElement)
  }

  it('regression: Refresh stays off and sends nothing while a Try again’s follow-up manifest read is pending', async () => {
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      await held.promise
      return manifest(id, exactRun)
    })
    const retry = session.retryList()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await session.refresh()
    await flushPromises()
    expect(api.request).not.toHaveBeenCalled()
    held.resolve()
    await retry
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(true)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a renewal whose fallback cell read fails marks the fallback unconfirmed with Try again and never points at a disabled Refresh', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: previous, exact: failedReceipt() } }
    const { wrapper, api, authority, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-banner-latest-unavailable')).toContain('Refresh to build a new one.')
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockRejectedValue(refused('report_operational_failure'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value!.state.facts.attempt?.ok).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-report"]').text()).not.toMatch(/Refresh (to build|builds)/)
    api.readCells.mockImplementation(cells)
    wrapper.unmount()
  })

  it('regression: returns focus to Try again when a retry it started fails', async () => {
    const api = transport(sealedRuns())
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    const { wrapper } = await mount(discovery(sealedRun()), api)
    const retry = wrapper.get('[data-testid="baseline-error-retry"]')
    ;(retry.element as HTMLElement).focus()
    const held = deferred<Awaited<ReturnType<Api['readManifest']>>>()
    api.readManifest.mockImplementationOnce(() => held.promise)
    await retry.trigger('click')
    await flushPromises()
    blurDisabled()
    held.reject(new Error('network'))
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-error-retry"]').element)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: returns focus to Refresh when a Refresh it started doesn’t start', async () => {
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    const refresh = wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh.element as HTMLElement).focus()
    const request = deferred<never>()
    api.request.mockImplementationOnce(() => request.promise)
    await refresh.trigger('click')
    await flushPromises()
    blurDisabled()
    request.reject(new Error('network'))
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-refresh"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 34b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a renewal that lists a new run keeps the shown report on screen while the new run is read', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    const session = reports().session.value!
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other') await held.promise
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(session.target.value).toBe('run_other')
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    held.resolve()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a failed exact read stays a failure of the attempt after a later exact read and fallback succeed', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const alternate = sealedManifest('run_alt', { populationAdmission: FULL })
    const api = transport({ ...sealedRuns(), run_alt: { manifest: alternate, cells: SCENARIOS.partial() }, run_next: { manifest: previous, exact: BUILDING } })
    const manifest = api.readManifest.getMockImplementation()!
    let exact = 0
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun && ++exact === 1) throw refused('report_operational_failure')
      if (id === 'run_next' && !exactRun && ++ordinary > 1) return alternate
      return manifest(id, exactRun)
    })
    api.readCells.mockResolvedValueOnce(failedReceipt() as never)
    const { reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), api)
    expect(exact).toBeGreaterThanOrEqual(2)
    expect(reports().session.value!.state.facts.attempt?.ok).toBe(false)
  })

  it('regression: a failed verification keeps the Refresh outcome open, and a later successful Try again announces the replacement', async () => {
    const runs: Record<string, Run> = {
      ...sealedRuns(),
      run_next: { manifest: BUILDING, exact: BUILDING },
      run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL }), cells: SCENARIOS.partial() },
    }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_CUTOFF }))
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(false)
    expect(updates).not.toContain('The refresh didn’t finish.')
    expect(updates).not.toContain('A newer report replaced this refresh.')
    api.readManifest.mockImplementation(manifest)
    await session.retryList()
    await flushPromises()
    observer.disconnect()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(updates).toContain('A newer report replaced this refresh.')
    expect(updates).not.toContain('The refresh didn’t finish.')
    wrapper.unmount()
  })

  it('regression: Copy parks focus on the heading while the clipboard write runs, then returns it to Export', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns())
    const write = deferred()
    const writeText = vi.fn(() => write.promise)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    ;(document.querySelector('[data-testid="baseline-export-reference"]') as HTMLElement).click()
    await flushPromises()
    expect(writeText).toHaveBeenCalled()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    write.resolve()
    await flushPromises()
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-export"]').element)
    wrapper.unmount()
  })

  it('regression: an Export refusal never tells the viewer to use a disabled Refresh', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun(), 1, FIXTURE_END + 1), sealedRuns())
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    const reload = deferred<LearnV2Report>()
    api.readManifest.mockImplementationOnce(() => reload.promise)
    await startExport(wrapper)
    expect(text(wrapper, 'baseline-banner-notice')).toContain('Export stopped')
    expect(text(wrapper, 'baseline-banner-notice')).not.toContain('Refresh this report')
    reload.resolve(failedReceipt())
    await flushPromises()
    wrapper.unmount()
  })
})

describe('Baseline report: round 34a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a renewal that finds a newer run keeps the open drawer and its focus until the replacement settles', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() } }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    const session = reports().session.value!
    await wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').trigger('click')
    await flushPromises()
    const drawer = () => document.querySelector('[data-testid="baseline-drawer"]')
    expect(drawer()?.contains(document.activeElement)).toBe(true)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other') await held.promise
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(session.state.selected).not.toBeNull()
    expect(drawer()).not.toBeNull()
    expect(drawer()?.contains(document.activeElement)).toBe(true)
    held.resolve()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(drawer()).not.toBeNull()
    expect(drawer()?.contains(document.activeElement)).toBe(true)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: keeps Refresh as the focus target while its build runs, and returns focus there when the build completes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    const refresh = () => wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh().element as HTMLElement).focus()
    await refresh().trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(refresh().attributes('disabled')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    runs.run_next = { manifest: own, exact: own, cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(refresh().attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(refresh().element)
    wrapper.unmount()
  })

  it('regression: returns focus to Export after a successful download', async () => {
    exportSpies()
    const { wrapper } = await mount(discovery(sealedRun()), sealedRuns())
    await startExport(wrapper)
    await flushPromises()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-export"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 35b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a refused cell page fails the attempt even when a readable fallback follows', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const alternate = sealedManifest('run_alt', { populationAdmission: FULL })
    const api = transport({ ...sealedRuns(), run_alt: { manifest: alternate, cells: SCENARIOS.partial() }, run_next: { manifest: previous, exact: failedReceipt() } })
    const manifest = api.readManifest.getMockImplementation()!
    let ordinary = 0
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && !exactRun && ++ordinary > 1) return alternate
      return manifest(id, exactRun)
    })
    api.readCells.mockResolvedValueOnce(failedReceipt() as never)
    const { wrapper, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), api)
    expect(ordinary).toBeGreaterThanOrEqual(2)
    expect(reports().session.value!.state.facts.attempt?.ok).toBe(false)
    expect(['baseline-unconfirmed-retry', 'baseline-recover-retry', 'baseline-error-retry'].some(id => wrapper.find(`[data-testid="${id}"]`).exists())).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: a successful Try again announces the pending Refresh outcome before the rendered state', async () => {
    const runs = buildingRuns()
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    runs.run_next = { manifest: failedReceipt(), exact: failedReceipt() }
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(false)
    expect(updates).not.toContain('The refresh didn’t finish.')
    api.readManifest.mockImplementation(manifest)
    await session.retryList()
    await flushPromises()
    await session.retryList()
    await flushPromises()
    observer.disconnect()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(updates.filter(update => update === 'The refresh didn’t finish.')).toHaveLength(1)
    wrapper.unmount()
  })

  it('regression: a renewal keeps the first-report placeholder on screen while a newly listed run is read', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(null), runs)
    const session = reports().session.value!
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      await held.promise
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    held.resolve()
    await flushPromises()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: moves focus from a stalled Refresh to the recovery control', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), buildingRuns())
    setFound(BUILDING_FOUND())
    const refresh = wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh.element as HTMLElement).focus()
    await refresh.trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-heading"]').element)
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    for (let poll = 0; poll <= STALL_AFTER + 1 && !wrapper.find('[data-testid="baseline-error-retry"]').exists(); poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
      await flushPromises()
    }
    expect(wrapper.get('[data-testid="baseline-error-retry"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-error-retry"]').element)
    wrapper.unmount()
  })

  it('regression: a held unconfirmed banner never says Try again while its Try again is disabled', async () => {
    const { wrapper, api, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).toContain('Try again in a moment.')
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    const retry = session.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-unconfirmed-retry"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).not.toContain('Try again')
    listing.resolve(discovery(sealedRun()))
    await retry
    await flushPromises()
    wrapper.unmount()
  })
})

describe('Baseline report: round 35a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: Try again after a stalled build reads nothing before discovery and settles ok when the new seal verifies', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    const manifest = api.readManifest.getMockImplementation()!
    const cells = api.readCells.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    for (let poll = 0; poll <= STALL_AFTER + 1 && !wrapper.find('[data-testid="baseline-error-retry"]').exists(); poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
      await flushPromises()
    }
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    runs.run_next = { manifest: own, exact: own, cells: SCENARIOS.complete() }
    let discovered = false
    const early: string[] = []
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (!discovered) {
        early.push(id)
        throw refused('report_operational_failure')
      }
      return manifest(id, exactRun)
    })
    api.readCells.mockImplementation(async (id, cursor) => {
      if (!discovered) {
        early.push(id)
        throw refused('report_operational_failure')
      }
      return cells(id, cursor)
    })
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    const retry = session.retryList()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(early).toEqual([])
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    discovered = true
    listing.resolve(BUILDING_FOUND())
    await retry
    await flushPromises()
    observer.disconnect()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(updates).toContain('The new report sealed and is now shown.')
    wrapper.unmount()
  })
})

describe('Baseline report: round 36b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a renewal never pages the requested run’s cached seal after the server withdrew it', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const { wrapper, api, authority } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    runs.run_next = { manifest: previous, exact: failedReceipt() }
    const pages = api.readCells.mock.calls.length
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readCells.mock.calls.slice(pages).some(([id]) => id === 'run_next')).toBe(false)
    expect(text(wrapper, 'baseline-meta')).not.toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('regression: a startup discovery never opens the read gate for a renewal that started after it', async () => {
    const { api, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { authority: null })
    const startup = deferred<LearnV2ReportDiscovery>()
    const renewal = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => startup.promise).mockImplementationOnce(() => renewal.promise)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt: FIXTURE_NOW - 1_000 }
    await flushPromises()
    const session = reports().session.value!
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
    const reads = api.readManifest.mock.calls.length
    startup.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(api.readManifest.mock.calls.length).toBe(reads)
    expect(session.state.facts.attempt?.ok).toBeNull()
    renewal.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(api.readManifest.mock.calls.length).toBeGreaterThan(reads)
    expect(session.state.facts.attempt?.ok).toBe(true)
  })

  it('regression: a run denied again after Try again confirmed the listed grant shows as unavailable, never the account denial', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_access_denied'))
    discover.mockRejectedValueOnce(new Error('network'))
    void session.load()
    await flushPromises()
    expect(session.blocked).toBe(true)
    expect(reports().status.value).toBe('failed')
    await session.retryList()
    await flushPromises()
    expect(session.blocked).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(reports().status.value).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a listing that timed out and arrives after the Refresh resolved never replaces it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...buildingRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL }), cells: SCENARIOS.partial() } }
    const { wrapper, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    expect(session.state.request?.id).toBe('run_next')
    const held = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => held.promise)
    runs.run_next = { manifest: failedReceipt(), exact: failedReceipt() }
    await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
    await flushPromises()
    expect(session.state.request?.exact).toBe('unavailable')
    held.resolve(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_CUTOFF }))
    await flushPromises()
    expect(session.state.request?.replacedBy).toBeNull()
    wrapper.unmount()
  })

  it('regression: a renewal resets a stalled build’s failure count and resumes polling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), buildingRuns())
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    for (let poll = 0; poll <= STALL_AFTER + 1 && !wrapper.find('[data-testid="baseline-error-retry"]').exists(); poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
      await flushPromises()
    }
    expect(session.state.failures).toBeGreaterThanOrEqual(STALL_AFTER)
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(session.state.failures).toBeLessThan(STALL_AFTER)
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })
})

describe('Baseline report: round 36a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a failed check over the run’s own seal never calls it an earlier report', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const { wrapper, api, authority } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).not.toContain('earlier sealed report')
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).toContain('Try again in a moment.')
    wrapper.unmount()
  })

  it('regression: an incomplete poll keeps the confirmed cutoff shown for the same build', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, setFound } = await mount(BUILDING_FOUND(), buildingRuns())
    const shown = text(wrapper, 'baseline-banner-building')
    expect(shown).toContain('Started with cutoff 1 Dec 2026, 09:00 UTC')
    setFound({ ...discovery(null), isComplete: false })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-banner-building')).toBe(shown)
    wrapper.unmount()
  })
})

describe('Baseline report: round 37b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: the first incomplete listing after a successful Refresh gates Refresh and offers Try again', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    setFound({ ...discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), isComplete: false })
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a renewal pages the requested run only after a fresh exact read returns sealed', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, api, authority } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const calls = api.readManifest.mock.calls.length
    const pages = api.readCells.mock.calls.length
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    const exactAt = api.readManifest.mock.invocationCallOrder.slice(calls).find((_, index) => api.readManifest.mock.calls[calls + index]![0] === 'run_next' && api.readManifest.mock.calls[calls + index]![1])
    const pageAt = api.readCells.mock.invocationCallOrder.slice(pages).find((_, index) => api.readCells.mock.calls[pages + index]![0] === 'run_next')
    expect(exactAt).toBeDefined()
    expect(pageAt).toBeDefined()
    expect(exactAt!).toBeLessThan(pageAt!)
    wrapper.unmount()
  })

  it('regression: a renewal never pages the requested run when its exact read says building', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, api, authority } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    runs.run_next = { manifest: own(), exact: BUILDING, cells: SCENARIOS.complete() }
    const pages = api.readCells.mock.calls.length
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(api.readCells.mock.calls.slice(pages).some(([id]) => id === 'run_next')).toBe(false)
    wrapper.unmount()
  })

  it('regression: a failed renewal discovery during a held startup shows the neutral retry screen', async () => {
    const { wrapper, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns(), undefined, { authority: null })
    const startup = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => startup.promise).mockImplementationOnce(async () => { throw new Error('network') })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER, issuedAt: FIXTURE_NOW - 1_000 }
    await flushPromises()
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
    expect(reports().session.value?.busy).toBe(false)
    expect(reports().status.value).toBe('failed')
    expect(wrapper.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    startup.resolve(discovery(sealedRun()))
    await flushPromises()
    wrapper.unmount()
  })
})

describe('Baseline report: round 37a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: after a failed renewal the page shows the fallback the server selected, not the cached seal', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const { wrapper, api, authority, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun) throw refused('report_operational_failure')
      if (id === 'run_next') return previous
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value!.state.facts.attempt?.ok).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: a held seal for a target that changed during the attempt is shown as unconfirmed', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(false)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }))
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other') await held.promise
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value!.target.value).toBe('run_other')
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    held.resolve()
    await flushPromises()
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })

  it('regression: shows Reload when no replacement credential arrives after the token expired', async () => {
    const { wrapper, reports } = await mount(discovery(sealedRun()), sealedRuns())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    reports().session.value!.destroy('token_expired')
    await flushPromises()
    expect(reports().session.value).toBeNull()
    expect(reports().status.value).toBe('waiting')
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS - 1)
    expect(reports().status.value).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()
    expect(reports().status.value).toBe('auth_failed')
    expect(wrapper.find('[data-testid="baseline-auth-reload"]').exists()).toBe(true)
    vi.useRealTimers()
    wrapper.unmount()
  })
})

describe('Baseline report: round 38a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const alternate = () => sealedManifest('run_alt', { populationAdmission: FULL })

  it('regression: returns focus to Export when a refused download’s recovery read restores an earlier seal', async () => {
    exportSpies()
    const runs: Record<string, Run> = { ...sealedRuns(), run_alt: { manifest: alternate(), cells: SCENARIOS.partial() } }
    const { wrapper, api } = await mount(discovery(sealedRun()), runs)
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    runs.run_sealed = { manifest: alternate(), exact: alternate() }
    await startExport(wrapper)
    await flushPromises()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-export"]').element)
    wrapper.unmount()
  })

  it('regression: moves focus to the first enabled action when a refused download’s recovery read fails', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    await startExport(wrapper)
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
    const refresh = wrapper.get('[data-testid="baseline-refresh"]')
    expect(document.activeElement).toBe(refresh.attributes('disabled') === undefined ? refresh.element : wrapper.get('[data-testid="baseline-error-retry"]').element)
    wrapper.unmount()
  })

  it('regression: an error view that follows "Export stopped" announces itself', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    const reload = deferred<LearnV2Report>()
    api.readManifest.mockImplementationOnce(() => reload.promise)
    await startExport(wrapper)
    expect(text(wrapper, 'baseline-live')).toContain('Export stopped')
    reload.reject(refused('report_operational_failure'))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).not.toContain('Export stopped')
    const error = wrapper.get('[data-testid="baseline-banner-error"]')
    expect(text(wrapper, 'baseline-live') === 'The report didn’t load' || error.attributes('role') === 'alert').toBe(true)
    wrapper.unmount()
  })

  it('regression: a Refresh that finishes while another check holds the gate leaves no silent pending announcement', async () => {
    const { wrapper, api, discover, authority, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const request = deferred<never>()
    api.request.mockImplementationOnce(() => request.promise)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(reports().session.value!.state.rechecking).toBe(true)
    request.reject(new Error('network'))
    await flushPromises()
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    listing.resolve(discovery(sealedRun()))
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists() || wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(reports().session.value!.state.event === null || !!reports().session.value!.state.event?.text).toBe(true)
    wrapper.unmount()
  })

  it('regression: a held seal for a run with a different enrollment range never claims to cover that range', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_other: { manifest: sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, authority } = await mount(discovery(sealedRun()), runs)
    const found = discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW })
    setFound({ ...found, grants: found.grants.map(grant => ({ ...grant, latestRun: { ...grant.latestRun!, enrollmentEndAt: FIXTURE_END + 86_400_000 } })) })
    const manifest = api.readManifest.getMockImplementation()!
    const held = deferred()
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_other') await held.promise
      return manifest(id, exactRun)
    })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed')).not.toContain('for this range')
    held.resolve()
    await flushPromises()
    api.readManifest.mockImplementation(manifest)
    wrapper.unmount()
  })
})

describe('Baseline report: round 38b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const previous = () => sealedManifest('run_sealed', { populationAdmission: FULL })
  const listen = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => {
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    return { updates, stop: () => observer.disconnect() }
  }

  it('regression: a run that seals between reads is read again exactly and never shows an error during a healthy Refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    const manifest = api.readManifest.getMockImplementation()!
    let stale = true
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && exactRun && stale) {
        stale = false
        return BUILDING
      }
      return manifest(id, exactRun)
    })
    const enabledDuring: boolean[] = []
    for (let poll = 0; poll < 3; poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
      expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
      if (!updates.includes('The new report sealed and is now shown.')) enabledDuring.push(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled') === undefined)
    }
    stop()
    expect(updates).toContain('The new report sealed and is now shown.')
    expect(enabledDuring.some(Boolean)).toBe(false)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    wrapper.unmount()
  })

  it('regression: a refused page of the run’s own seal needs a fresh exact sealed read before paging it again', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const cells = api.readCells.getMockImplementation()!
    let refusedOnce = false
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_next' && !refusedOnce) {
        refusedOnce = true
        return failedReceipt() as never
      }
      return cells(id, cursor)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const pageOrders = api.readCells.mock.calls.map((call, index) => [call[0], api.readCells.mock.invocationCallOrder[index]] as const).filter(([id]) => id === 'run_next').map(([, order]) => order)
    const exactOrders = api.readManifest.mock.calls.map((call, index) => [call, api.readManifest.mock.invocationCallOrder[index]!] as const)
      .filter(([[id, exactRun]]) => id === 'run_next' && exactRun).map(([, order]) => order)
    expect(pageOrders.length).toBeGreaterThanOrEqual(2)
    expect(exactOrders.some(order => order > pageOrders[0]! && order < pageOrders[1]!)).toBe(true)
    wrapper.unmount()
  })

  it('regression: a newer run that replaces an unannounced Refresh outcome announces the replacement once', async () => {
    const other = sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW + 60_000 })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound({ ...discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    runs.run_other = { manifest: other, exact: other, cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    await reports().session.value!.retryList()
    await flushPromises()
    stop()
    expect(updates.filter(update => update === 'A newer report replaced this refresh.')).toHaveLength(1)
    expect(updates).not.toContain('Checked for the latest report.')
    wrapper.unmount()
  })

  it('regression: an incomplete listing shows the unconfirmed state and Try again while a Refresh builds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, setFound } = await mount(discovery(sealedRun()), buildingRuns())
    setFound({ ...BUILDING_FOUND(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('regression: a withdrawn own seal leaves its fallback unconfirmed with actions gated until a later exact read confirms it', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    runs.run_next = { manifest: previous(), exact: failedReceipt() }
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    await reports().session.value!.retryList()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: an account switch restarts the credential wait', async () => {
    const { authority, live, reports } = await mount(discovery(sealedRun()), sealedRuns())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    live.value = false
    reports().session.value!.destroy('token_expired')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS - 1)
    expect(reports().status.value).toBe('waiting')
    authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
    await flushPromises()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(reports().status.value).toBe('waiting')
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS)
    expect(reports().status.value).toBe('auth_failed')
    vi.useRealTimers()
  })
})

describe('Baseline report: round 39a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const listen = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => {
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    return { updates, stop: () => observer.disconnect() }
  }

  it('regression: a renewal renders the replacement announcement before marking the Refresh outcome used', async () => {
    const other = sealedManifest('run_other', { populationAdmission: FULL, cutoff: FIXTURE_NOW + 60_000 })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, authority } = await mount(discovery(sealedRun()), runs)
    setFound({ ...discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    runs.run_other = { manifest: other, exact: other, cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    await flushPromises()
    stop()
    expect(updates).toContain('A newer report replaced this refresh.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: a newer failed run whose fallback is the Refresh’s own seal settles the outcome and re-enables Refresh', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound({ ...discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    runs.run_other = { manifest: own(), exact: failedReceipt() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    await reports().session.value!.retryList()
    await flushPromises()
    await flushPromises()
    stop()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(updates.filter(update => ['The new report sealed and is now shown.', 'The refresh didn’t finish.', 'A newer report replaced this refresh.'].includes(update))).toHaveLength(1)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: an earlier sealed exact read never counts as confirming a withdrawal', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, api, authority, reports } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementationOnce(async () => { throw refused('report_operational_failure') })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    api.readCells.mockImplementation(cells)
    runs.run_next = { manifest: previous, exact: failedReceipt() }
    await reports().session.value!.retryList()
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('Baseline report: round 39b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = (id = 'run_next') => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })
  const listen = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper']) => {
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    return { updates, stop: () => observer.disconnect() }
  }
  const OUTCOME_TEXT = ['The new report sealed and is now shown.', 'The refresh didn’t finish.', 'A newer report replaced this refresh.']

  it('regression: a withdrawal with no fallback keeps reading exactly and clears once two exact reads agree', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, authority } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs)
    runs.run_next = { manifest: failedReceipt(), exact: failedReceipt() }
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    for (let poll = 0; poll < 3 && wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled') !== undefined; poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
    }
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: a newer unavailable run settles an open Refresh outcome once', async () => {
    const runs: Record<string, Run> = { ...buildingRuns(), run_other: { manifest: failedReceipt(), exact: failedReceipt() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    await reports().session.value!.retryList()
    await flushPromises()
    await flushPromises()
    stop()
    expect(updates.filter(update => OUTCOME_TEXT.includes(update))).toHaveLength(1)
    expect(reports().session.value!.outcomeOpen).toBe(false)
    wrapper.unmount()
  })

  it('regression: an incomplete listing naming an unavailable run neither settles nor announces the Refresh outcome', async () => {
    const runs: Record<string, Run> = { ...buildingRuns(), run_other: { manifest: failedReceipt(), exact: failedReceipt() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const { updates, stop } = listen(wrapper)
    setFound({ ...discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }), isComplete: false })
    await reports().session.value!.retryList()
    await flushPromises()
    stop()
    expect(updates.filter(update => OUTCOME_TEXT.includes(update))).toEqual([])
    expect(reports().session.value!.outcomeOpen).toBe(true)
    wrapper.unmount()
  })

  it('regression: polling continues while an incomplete listing leaves a Refresh unresolved', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { ...buildingRuns(), run_other: { manifest: own('run_other'), exact: own('run_other'), cells: SCENARIOS.complete() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    setFound({ ...discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }), isComplete: false })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    const session = reports().session.value!
    expect(session.outcomeOpen).toBe(true)
    expect(session.polling || session.busy).toBe(true)
    wrapper.unmount()
  })

  it('regression: keeps Refresh as the focus target through an incomplete listing and returns focus there when the outcome settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run> = { run_next: { manifest: BUILDING, exact: BUILDING } }
    const { wrapper, setFound } = await mount(discovery(), runs)
    setFound({ ...BUILDING_FOUND(), isComplete: false })
    const refresh = () => wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh().element as HTMLElement).focus()
    await refresh().trigger('click')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    setFound(BUILDING_FOUND())
    for (let poll = 0; poll < 3 && refresh().attributes('disabled') !== undefined; poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
    }
    expect(refresh().attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(refresh().element)
    wrapper.unmount()
  })

  it('regression: the incomplete-list state with a build has exactly one live banner', async () => {
    const { wrapper, setFound } = await mount(discovery(sealedRun()), buildingRuns())
    setFound({ ...BUILDING_FOUND(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    const live = wrapper.findAll('[data-testid^="baseline-banner-"]').filter(banner => banner.attributes('role'))
    const spoken = text(wrapper, 'baseline-live') ? 1 : 0
    expect(live.length + spoken).toBeLessThanOrEqual(1)
    wrapper.unmount()
  })

  it('regression: an own seal named by the ordinary read while a fresh exact read still says building keeps polling without an error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    runs.run_next = { manifest: own(), exact: BUILDING, cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(reports().session.value!.polling || reports().session.value!.busy).toBe(true)
    wrapper.unmount()
  })
})

describe('Baseline report: round 40a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = (id = 'run_next') => sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: a grant refusal from Refresh hides the cached report until discovery confirms a grant', async () => {
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(() => listing.promise)
    api.request.mockRejectedValueOnce(refused('report_access_denied'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-meta"]').exists()).toBe(false)
    expect(reports().status.value).toBe('waiting')
    listing.resolve({ ...discovery(sealedRun()), grants: [] })
    await flushPromises()
    expect(reports().status.value).toBe('not_found')
    wrapper.unmount()
  })

  it('regression: a Refresh whose own seal is shown as a newer failed run’s fallback announces that it sealed', async () => {
    const runs: Record<string, Run> = { ...buildingRuns(), run_other: { manifest: own(), exact: failedReceipt() } }
    const { wrapper, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    await reports().session.value!.retryList()
    await flushPromises()
    await flushPromises()
    observer.disconnect()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    expect(updates).not.toContain('The refresh didn’t finish.')
    expect(updates).toContain('The new report sealed and is now shown.')
    wrapper.unmount()
  })
})

describe('Baseline report: round 40b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: a successful poll after a failed renewal verifies the report, settles the outcome and restores the controls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, api, setFound, authority, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    const session = reports().session.value!
    expect(session.state.facts.attempt?.ok).toBe(false)
    api.readManifest.mockImplementation(manifest)
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    for (let poll = 0; poll < 3; poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
    }
    observer.disconnect()
    expect(session.state.facts.attempt?.ok).toBe(true)
    expect(updates).toContain('The new report sealed and is now shown.')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: a failed suspension recheck keeps rechecking while a Refresh outcome is open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    const session = reports().session.value!
    api.readManifest.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']))
    discover.mockImplementationOnce(async () => BUILDING_FOUND()).mockRejectedValueOnce(new Error('network'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(session.state.suspended).toBe(true)
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    const before = discover.mock.calls.length
    for (let interval = 0; interval < 3; interval++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
    }
    expect(discover.mock.calls.length).toBeGreaterThan(before)
    expect(session.outcomeOpen).toBe(false)
    wrapper.unmount()
  })

  it('regression: returns focus to Refresh when a stalled Refresh recovers by itself after focus was lent to Try again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs = buildingRuns()
    const { wrapper, api, setFound } = await mount(discovery(sealedRun()), runs)
    setFound(BUILDING_FOUND())
    const refresh = () => wrapper.get('[data-testid="baseline-refresh"]')
    ;(refresh().element as HTMLElement).focus()
    await refresh().trigger('click')
    await flushPromises()
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockRejectedValue(refused('report_operational_failure'))
    for (let poll = 0; poll <= STALL_AFTER + 1 && !wrapper.find('[data-testid="baseline-error-retry"]').exists(); poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS + READ_DEADLINE_MS)
      await flushPromises()
    }
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-error-retry"]').element)
    api.readManifest.mockImplementation(manifest)
    runs.run_next = { manifest: own(), exact: own(), cells: SCENARIOS.complete() }
    for (let poll = 0; poll < 3 && wrapper.find('[data-testid="baseline-error-retry"]').exists(); poll++) {
      await vi.advanceTimersByTimeAsync(POLL_MS)
      await flushPromises()
    }
    expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(false)
    expect(refresh().attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(refresh().element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 41a regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })
  const own = () => sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })

  it('regression: a poll read refused during a build hides the earlier seal at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), buildingRuns())
    setFound(BUILDING_FOUND())
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const listing = deferred<LearnV2ReportDiscovery>()
    discover.mockImplementationOnce(async () => BUILDING_FOUND()).mockImplementationOnce(() => listing.promise)
    api.readManifest.mockRejectedValue(refused('report_access_denied'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-heading"]').exists()).toBe(false)
    expect(reports().status.value).toBe('waiting')
    listing.resolve({ ...discovery(sealedRun()), grants: [] })
    await flushPromises()
    expect(reports().status.value).toBe('not_found')
    wrapper.unmount()
  })

  it('regression: pages a fallback that is the Refresh’s own seal only after a fresh exact read following its refused page', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own(), exact: own(), cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const cells = api.readCells.getMockImplementation()!
    let refusedOnce = false
    api.readCells.mockImplementation(async (id, cursor) => {
      if (id === 'run_next' && !refusedOnce) {
        refusedOnce = true
        return failedReceipt() as never
      }
      return cells(id, cursor)
    })
    const manifest = api.readManifest.getMockImplementation()!
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (id === 'run_next' && !exactRun && refusedOnce) throw refused('report_operational_failure')
      return manifest(id, exactRun)
    })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    api.readManifest.mockImplementation(manifest)
    runs.run_other = { manifest: own(), exact: failedReceipt() }
    setFound(discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW + 60_000 }))
    const marker = api.readManifest.mock.calls.length
    const pageMarker = api.readCells.mock.calls.length
    await reports().session.value!.retryList()
    await flushPromises()
    const orderOf = (mock: typeof api.readManifest | typeof api.readCells, from: number, match: (args: unknown[]) => boolean) =>
      mock.mock.calls.map((args, index) => [args, mock.mock.invocationCallOrder[index]!] as const).slice(from).filter(([args]) => match(args as unknown[])).map(([, order]) => order)
    const exactA = orderOf(api.readManifest, marker, args => args[0] === 'run_next' && !!args[1])
    const pagesA = orderOf(api.readCells, pageMarker, args => args[0] === 'run_next')
    if (pagesA.length) expect(exactA.some(order => order < pagesA[0]!)).toBe(true)
    wrapper.unmount()
  })
})

describe('Baseline report: round 41c regressions', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const status = (wrapper: { get: (selector: string) => { attributes: (name: string) => string | undefined } }) => wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')

  it('regression: a single read refusal under a still-listed grant reopens the dashboard, never the account denial', async () => {
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    api.readManifest.mockRejectedValueOnce(refused('report_access_denied'))
    await reports().session.value!.load()
    await flushPromises()
    expect(status(wrapper)).toBe('active')
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.find('[data-testid="baseline-banner-denied"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('regression: a run refused again under the same listed grant shows as unavailable and the refusal never loops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const runs: Record<string, Run | Error> = { ...sealedRuns() }
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), runs)
    const session = reports().session.value!
    runs.run_sealed = refused('report_access_denied')
    await session.retryList()
    await flushPromises()
    expect(session.alive).toBe(true)
    expect(status(wrapper)).toBe('active')
    expect(wrapper.find('[data-testid="baseline-banner-denied"]').exists()).toBe(false)
    expect(useState('learn-report-denied-account').value).toBeNull()
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    const reads = api.readManifest.mock.calls.length + api.readCells.mock.calls.length
    const listings = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    await flushPromises()
    expect(api.readManifest.mock.calls.length + api.readCells.mock.calls.length).toBe(reads)
    expect(discover.mock.calls.length).toBe(listings)
    wrapper.unmount()
  })
})

describe('Baseline report: round 41b regressions', { timeout: 20_000 }, () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('regression: a queued suspension recheck never runs after Try again ended the suspension', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    exportSpies()
    const { wrapper, api, discover, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.download.mockResolvedValueOnce(unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) as never)
    discover.mockRejectedValueOnce(new Error('network'))
    await startExport(wrapper)
    await flushPromises()
    expect(session.state.suspended).toBe(true)
    await session.retryList()
    await flushPromises()
    expect(session.state.suspended).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const calls = discover.mock.calls.length
    discover.mockRejectedValueOnce(new Error('network'))
    await vi.advanceTimersByTimeAsync(POLL_MS + 1_000)
    await flushPromises()
    expect(discover.mock.calls.length).toBe(calls)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('regression: a successful keyboard Try again moves focus to Refresh when its button goes away', async () => {
    const { wrapper, api, authority } = await mount(discovery(sealedRun()), sealedRuns())
    api.readManifest.mockRejectedValueOnce(new Error('network'))
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    const retry = wrapper.get('[data-testid="baseline-unconfirmed-retry"]')
    ;(retry.element as HTMLElement).focus()
    await retry.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-unconfirmed-retry"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-refresh"]').element)
    wrapper.unmount()
  })
})

describe('Baseline report: round 31a regressions', { timeout: 20_000 }, () => {
  it('regression: a later incomplete listing never announces that a settled, successful Refresh failed', async () => {
    const own = sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW })
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: own, exact: own, cells: SCENARIOS.complete() } }
    const listed = discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW })
    const { wrapper, setFound, authority } = await mount(discovery(sealedRun()), runs)
    setFound(listed)
    const live = wrapper.get('[data-testid="baseline-live"]').element
    const updates: string[] = []
    const observer = new MutationObserver(() => { updates.push(live.textContent ?? '') })
    observer.observe(live, { childList: true, characterData: true, subtree: true })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(updates).toContain('The new report sealed and is now shown.')
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 1 }
    await flushPromises()
    setFound({ ...listed, isComplete: false })
    authority.value = { principal: 'viewer-a', expiresAt: Number.MAX_SAFE_INTEGER - 2 }
    await flushPromises()
    expect(wrapper.find('[data-testid="baseline-banner-latest-unconfirmed"]').exists()).toBe(true)
    observer.disconnect()
    expect(updates).not.toContain('The refresh didn’t finish.')
    wrapper.unmount()
  })
})
