import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { ConvexError } from 'convex/values'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { ANNOUNCEMENTS, resolveReportView } from '~/components/learn/measurement-report/reportDecision'
import type { ReportTransport } from '~/components/learn/measurement-report/model'
import { useReportSessions, type ReportSessions } from '~/components/learn/measurement-report/useReportSessions'
import { REPORT_PAGE_LIMIT } from '~/components/learn/measurement-report/reportPages'
import { READ_DEADLINE_MS, STALL_AFTER } from '~/components/learn/measurement-report/reportSession'
import type { ReportAuthority } from '~/components/learn/measurement-report/useReportViewer'
import type { LearnV2Report, LearnV2ReportCells, LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { LEARN_MEASUREMENT_STORAGE_LIMITS } from '~~/shared/learn-v2-measurement-storage-manifest'
import {
  FIXTURE_CUTOFF, FIXTURE_END, FIXTURE_FROZEN_AT, FIXTURE_NOW, FIXTURE_START, SCENARIOS, admission, aggregatePage, cellPages, discovery,
  failedReceipt, sealedManifest, unavailableManifest, type RunRef,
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
  options: { authority?: ReportAuthority | null } = {}) {
  const api = typeof (runs as Api).readManifest === 'function' ? runs as Api : transport(runs as Record<string, Run | Error>)
  const fixture = { found }
  const discover = vi.fn(async () => fixture.found)
  const authority = ref<ReportAuthority | null>(options.authority === undefined ? VIEWER : options.authority)
  const mismatch = ref(false)
  const live = ref(true)
  const reload = vi.fn()
  const viewer = {
    authority: computed(() => mismatch.value ? null : authority.value),
    account: computed(() => authority.value?.principal ?? null),
    current: () => live.value && !mismatch.value && authority.value && authority.value.expiresAt > Date.now() ? authority.value : null,
    mismatch: computed(() => mismatch.value),
  }
  useState('learn-report-denied-account').value = null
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
    wrapper, api, discover, authority, mismatch, live, reload,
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
    ['protocol', unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']), 'baseline-banner-protocol', 'Protocol not frozen', 'Nothing to export until the protocol is frozen.'],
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

  it('recomputes the range and cutoff from the clock at submit time', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, api } = await mount(discovery(), {}, () => Date.now())
    vi.advanceTimersByTime(3_600_000)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ enrollmentStartAt: FIXTURE_FROZEN_AT, enrollmentEndAt: FIXTURE_NOW + 3_600_000, cutoff: FIXTURE_NOW + 3_600_000 }))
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

  it('denies when the audited read rejects the grant and shows no data or actions', async () => {
    const { wrapper } = await mount(discovery(sealedRun()), { run_sealed: refused('report_access_denied') })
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
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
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

  it('ends when the token expires and waits for a fresh token', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, session, release, discover } = await inFlight(discovery(sealedRun()), () => Date.now(), { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(session.alive).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await release()
    expectNoCommit(session)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('waiting')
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
  ] as const)('ends on an audited denial from %s and shows the denied state', async (_name, deny, act) => {
    const { created } = exportSpies()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport(sealedRuns())
    const lazy = _name === 'a refresh request' || _name === 'an export page'
    if (!lazy) deny(api)
    const { wrapper, reports } = await mount(discovery(sealedRun()), api)
    const session = reports().session.value
    if (lazy) {
      deny(api)
      await act(wrapper)
    }
    expect(session?.alive ?? false).toBe(false)
    expect(session?.activeTimers ?? 0).toBe(0)
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    expect(wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'baseline-banner-denied')).toContain('Ask the project owner')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-export-note')).toBe('Export needs a viewer grant.')
    expect(created).toHaveLength(0)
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
    ['protocol', discovery({ reportRunId: 'run_x' }), { run_x: { manifest: unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) } }],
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
    const { wrapper, api, authority, discover } = await mount(discovery(sealedRun()), { run_sealed: refused('report_access_denied') })
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    authority.value = null
    await flushPromises()
    authority.value = VIEWER
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    expect(discover).toHaveBeenCalledTimes(1)
    api.readManifest.mockResolvedValue(sealedManifest('run_sealed', { populationAdmission: FULL }) as never)
    api.readCells.mockImplementation(async (_id, cursor) => cellPages('run_sealed', SCENARIOS.complete())[cursor ? Number(cursor) / 8 : 0]! as never)
    authority.value = { principal: 'viewer-b', expiresAt: Number.MAX_SAFE_INTEGER }
    await flushPromises()
    expect(discover).toHaveBeenCalledTimes(2)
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

  it('shows a finished refresh’s own seal when discovery cannot list it', async () => {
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
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    const reads = api.readManifest.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(api.readManifest.mock.calls.length).toBe(reads)
    wrapper.unmount()
  })

  it('settles an unavailable unlisted refresh to the incomplete-list retry state', async () => {
    const { wrapper, setFound } = await mount(discovery(), { run_next: { manifest: failedReceipt(), exact: failedReceipt() } })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('list_incomplete')
    expect(wrapper.find('[data-testid="baseline-list-retry"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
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

  it('keeps building while an unlisted requested run is still building', async () => {
    const { wrapper, setFound } = await mount(discovery(), { run_next: { manifest: BUILDING, exact: BUILDING } })
    setFound({ ...discovery(), isComplete: false })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('building')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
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
    const { wrapper, mismatch, reload } = await mount(discovery(sealedRun()), { run_sealed: refused('report_access_denied') })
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
  })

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

  it('still ends the session when an exact read is denied', async () => {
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
    expect(wrapper.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('denied')
    wrapper.unmount()
  })

  it('re-reads the displayed first report after an export finds it unavailable, without a listing', async () => {
    const { created } = exportSpies()
    const runs: Record<string, Run> = { run_next: { manifest: nextSeal(), cells: SCENARIOS.partial() } }
    const { wrapper, api } = await mount(discovery(), runs)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    runs.run_next = { manifest: failedReceipt(), exact: failedReceipt() }
    await startExport(wrapper)
    expect(api.readManifest).toHaveBeenLastCalledWith('run_next')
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

  it('never restores a seal that an export invalidated when older reads land late across two list retries', async () => {
    const { created } = exportSpies()
    const runs = sealedRuns()
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), runs)
    const session = reports().session.value!
    const first = holdNextRead(api, (id, exactRun) => id === 'run_sealed' && !exactRun)
    const firstRetry = session.retryList()
    await flushPromises()
    api.download.mockResolvedValueOnce(failedReceipt() as never)
    runs.run_sealed = { manifest: failedReceipt() }
    await startExport(wrapper)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).not.toBe('sealed')
    const second = holdNextRead(api, (id, exactRun) => id === 'run_sealed' && !exactRun)
    const secondRetry = session.retryList()
    await flushPromises()
    first.resolve()
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).not.toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    second.resolve()
    await Promise.all([firstRetry, secondRetry])
    await flushPromises()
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
    expect(['building', 'unknown']).toContain(session.state.request!.exact)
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
  })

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
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()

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

  it('keeps polling when the exact read confirms a seal whose pages fail, then shows it', async () => {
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
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()

    api.readCells.mockImplementation(cells)
    await vi.advanceTimersByTimeAsync(15_000)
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

  it('drops a refusal from a superseded read instead of ending the current session', async () => {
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
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 1 Dec 2026, 09:00 UTC')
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

  it('keeps a refresh building when its seal’s pages fail while the exact read errors', async () => {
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
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    const polls = discover.mock.calls.length
    await vi.advanceTimersByTimeAsync(15_000)
    expect(discover.mock.calls.length).toBe(polls + 1)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it.each([
    ['access denied', 'report_access_denied', 'denied'],
    ['an account deletion in progress', 'report_account_deletion', 'waiting'],
    ['an unauthenticated caller', 'report_unauthenticated', 'waiting'],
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
    expect(useState('learn-report-denied-account').value).toBe(expected === 'denied' ? 'viewer-a' : null)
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
    expect(status(wrapper)).toBe('waiting')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('clears the report session when a Refresh request is refused for account deletion', async () => {
    const { wrapper, api, reports } = await mount(discovery(sealedRun()), sealedRuns())
    const session = reports().session.value!
    api.request.mockRejectedValueOnce(refused('report_account_deletion'))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(status(wrapper)).toBe('waiting')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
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

  it('ends a session whose token deadline already elapsed before installing a renewed token', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    vi.setSystemTime(FIXTURE_NOW)
    const { wrapper, reports, discover, authority } = await mount(discovery(sealedRun()), sealedRuns(), () => Date.now(),
      { authority: { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 5_000 } })
    const session = reports().session.value!
    expect(session.alive).toBe(true)
    vi.advanceTimersByTime(6_000)
    expect(session.alive).toBe(true)
    authority.value = { principal: 'viewer-a', expiresAt: FIXTURE_NOW + 3_600_000 }
    await flushPromises()
    expect(session.alive).toBe(false)
    expect(discover).toHaveBeenCalledTimes(2)
    expect(reports().session.value).not.toBe(session)
    expect(reports().session.value!.alive).toBe(true)
    wrapper.unmount()
  })

  it('installs a renewed token when the old deadline has not elapsed', async () => {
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
    expect(discover).toHaveBeenCalledTimes(1)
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
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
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
  })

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

  it('moves focus to Refresh when a slow download disables the export trigger', async () => {
    exportSpies()
    const { wrapper, api } = await mount(discovery(sealedRun()), sealedRuns())
    api.download.mockImplementation(() => new Promise(() => {}))
    await startExport(wrapper)
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(document.activeElement).toBe(wrapper.get('[data-testid="baseline-refresh"]').element)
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

  it('shows an unconfirmed run’s readable fallback without a building banner, and keeps Export and Refresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = transport({ ...sealedRuns(), run_next: { manifest: previous(), exact: BUILDING } })
    failExact(api)
    const { wrapper, discover } = await mount(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), api)
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-banner-latest-unconfirmed'))
      .toBe('The latest report’s status couldn’t be confirmedAn earlier sealed report for this range is shown instead. Try again in a moment.')
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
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

  it('keeps a refresh building when only a cell page returns a receipt and the manifest is still sealed', async () => {
    const runs: Record<string, Run> = { ...sealedRuns(), run_next: { manifest: ownSeal('run_next'), exact: BUILDING, cells: SCENARIOS.complete() } }
    const { wrapper, api, setFound, reports } = await mount(discovery(sealedRun()), runs)
    setFound(discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }))
    const cells = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => id === 'run_next' ? failedReceipt() as never : cells(id, cursor))
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(reports().session.value!.state.request!.exact).toBe('building')
    expect(reports().session.value!.state.readFailed).toBe(true)
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(true)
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
  const base = { authority: 'live', gate: 'none', discovery: 'run', requested: 'none', readFailed: false, watching: false, stalled: false }

  it.each([
    ['its own seal', { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }, null, { manifest: 'seal' }],
    ['a building receipt', { manifest: BUILDING }, null, { manifest: 'building', watching: true }],
    ['a failed receipt', { manifest: failedReceipt() }, null, { manifest: 'unavailable' }],
    ['a protocol receipt', { manifest: unavailableManifest('unavailable', ['protocol_not_frozen']) }, null, { manifest: 'protocol' }],
    ['an earlier seal while the run builds', { manifest: previous(), exact: BUILDING }, null, { manifest: 'fallback_building', watching: true }],
    ['an earlier seal after the run failed', { manifest: previous(), exact: failedReceipt() }, null, { manifest: 'fallback_ended' }],
    ['an earlier seal with an exact read error', { manifest: previous(), exact: BUILDING }, 'exact', { manifest: 'fallback_unknown' }],
    ['an operational failure code', { manifest: previous() }, 'ordinary', { manifest: 'reading', readFailed: true }],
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
    ['report_access_denied', 'denied'],
    ['report_unauthenticated', 'waiting'],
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
    expect(reports().session.value!.state.request!.exact).toBe('building')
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
    await vi.advanceTimersByTimeAsync(15_000)
    expect(text(wrapper, 'baseline-meta')).toContain('Cutoff 24 Nov 2026, 06:00 UTC')
    expect(wrapper.find('[data-testid="baseline-banner-latest-unavailable"]').exists()).toBe(true)
    expect(text(wrapper, 'baseline-live')).toBe('The refresh didn’t finish.')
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

    const denied = await mount(discovery(sealedRun()), { run_sealed: refused('report_access_denied') })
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

  it('regression: records a build the exact read confirmed even when the first fallback page throws', async () => {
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
    expect(wrapper.find('[data-testid="baseline-banner-error"]').exists()).toBe(false)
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

function mulberry32(seed: number) {
  let value = seed >>> 0
  return () => {
    value = (value + 0x6D2B79F5) >>> 0
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const SEEDS = 64
const STEPS = 28
const MUTATIONS = [
  'listing', 'discovery_error', 'run_state', 'refresh', 'poll', 'list_retry', 'export',
  'hold_discover', 'hold_exact', 'hold_manifest', 'hold_cells', 'hold_download', 'release',
  'fail_exact', 'fail_manifest', 'fail_cells', 'relist_failing', 'outage',
  'hang_discover', 'hang_exact', 'hang_manifest', 'hang_cells', 'hang_download', 'hang_request', 'fail_request',
  'refuse_page', 'refresh_storm', 'deadline',
] as const
type Mutation = typeof MUTATIONS[number]
const effective = new Set<Mutation>()
const TRANSITIONS = [
  'target_change_during_build', 'target_change_with_read_error', 'read_error_during_build', 'exact_seal_with_failing_ordinary',
  'sealed_replacement_while_building', 'stalled_build', 'range_mismatch', 'refused_seal_cleared', 'reconciled_target_read',
  'confirmed_build_kept_through_failure',
] as const
const observed = new Set<typeof TRANSITIONS[number]>()

function expectedAnnouncement(session: NonNullable<ReturnType<ReportSessions['session']['value'] extends infer T ? () => T : never>>): string | null {
  const s = session()!
  const view = s.view.value
  const request = s.state.request
  const shows = (id: string | null) => view.kind === 'sealed' && view.manifest.reportRunId === id && s.state.read.target === id && !view.latestUnavailable
  const manifest = s.inputs.value.manifest
  const buildConfirmed = (!!request && (request.exact === 'building' || request.exact === 'unknown')) || s.inputs.value.watching
  const unresolved = view.kind === 'loading' || view.kind === 'error'
    || manifest === 'building' || manifest === 'fallback_building' || (manifest === 'fallback_unknown' && buildConfirmed)
  const outcome = (id: string | null) => shows(id) ? 'The new report sealed and is now shown.' : 'The refresh didn’t finish.'
  if (s.inputs.value.stalled && view.kind === 'error') return null
  if (request?.replacedBy && shows(request.replacedBy)) return 'A newer report replaced this refresh.'
  const replacementEnded = !!request?.replacedBy && s.state.read.target === request.replacedBy
    && ((view.kind === 'placeholder' && view.placeholder === 'failed') || (view.kind === 'sealed' && view.latestUnavailable))
  if (replacementEnded) return 'The refresh didn’t finish.'
  if (request && (request.exact === 'building' || request.exact === 'unknown')) {
    if (view.kind === 'placeholder' && view.placeholder === 'protocol_not_frozen') return 'The refresh didn’t finish.'
    if (!request.replacedBy && shows(request.id)) return 'The new report sealed and is now shown.'
    return view.kind === 'sealed'
      ? 'Building a new report. The sealed report stays visible until it finishes.'
      : 'Building a new report. Results appear here when it seals.'
  }
  if (unresolved) return null
  if (request) return request.replacedBy ? 'The refresh didn’t finish.' : outcome(request.id)
  const target = s.target.value
  return s.state.watched && s.state.watched === target ? outcome(target) : null
}

describe('Baseline report: outputs are a pure function of stored inputs', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it.each(Array.from({ length: SEEDS }, (_, seed) => [seed + 1]))('keeps every rendered output equal to the table for seed %i', async (seed) => {
    const random = mulberry32(seed * 2_654_435_761)
    const pick = (count: number) => Math.floor(random() * count)
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    type Fuzzed = Run & { ordinaryFails?: boolean }
    const states = (id: string): Fuzzed[] => [
      { manifest: sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial() },
      { manifest: previous, exact: BUILDING },
      { manifest: previous, exact: failedReceipt() },
      { manifest: failedReceipt(), exact: failedReceipt() },
      { manifest: BUILDING, exact: BUILDING },
      { manifest: previous, exact: sealedManifest(id, { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.partial(), ordinaryFails: true },
    ]
    const runs: Record<string, Fuzzed> = { ...sealedRuns(), run_next: states('run_next')[1]!, run_other: states('run_other')[1]! }
    const listings = () => [
      discovery(sealedRun()), discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), discovery({ reportRunId: 'run_other', cutoff: FIXTURE_NOW }),
      discovery(), { ...discovery(), isComplete: false }, shiftedListing('run_other'),
    ]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    exportSpies()
    const held: (() => void)[] = []
    const holding = new Set<string>()
    const failing = new Set<string>()
    const hanging = new Set<string>()
    const refusedSeals = new Set<string>()
    const confirmedBuilds = new Set<string>()
    let refusePage = false
    let followup: 'throw' | 'hang' | 'ok' | 'earlier' | null = null
    const latestManifest = new Map<string, string>()
    const pendingRuns = new Set<string>()
    let pendingListing = false
    const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const later = async <T>(kind: string, result: Promise<T>) => {
      if (hanging.delete(kind)) {
        effective.add(`hang_${kind}` as Mutation)
        return new Promise<T>(() => {})
      }
      if (failing.delete(kind)) {
        effective.add(kind === 'discover' ? 'discovery_error' : `fail_${kind}` as Mutation)
        if (kind === 'request') throw refused('report_operational_failure')
        throw new Error('network')
      }
      if (!holding.delete(kind)) return result
      effective.add(`hold_${kind}` as Mutation)
      const gate = deferred()
      held.push(gate.resolve)
      const value = await result.catch(error => Promise.reject(error))
      await gate.promise
      return value
    }
    const { wrapper, api, discover, setFound, reports } = await mount(discovery(sealedRun()), runs)
    const discoverOriginal = discover.getMockImplementation()!
    discover.mockImplementation(() => {
      if (pendingListing) {
        pendingListing = false
        effective.add('listing')
      }
      return later('discover', discoverOriginal())
    })
    const manifestOriginal = api.readManifest.getMockImplementation()!
    let down = false
    api.readManifest.mockImplementation(async (id, exactRun) => {
      if (down) {
        effective.add('outage')
        throw new Error('Report audit unavailable')
      }
      if (pendingRuns.delete(id)) effective.add('run_state')
      if (!exactRun && followup) {
        const mode = followup
        followup = null
        effective.add('refuse_page')
        if (mode === 'throw') throw new Error('network')
        if (mode === 'hang') return new Promise(() => {})
        if (mode === 'earlier') {
          latestManifest.set(id, 'run_sealed')
          return previous
        }
      }
      if (!exactRun && runs[id]?.ordinaryFails) throw new Error('network')
      const startedAt = Date.now()
      const startedIn = reports().session.value?.generation
      const result = await later(exactRun ? 'exact' : 'manifest', manifestOriginal(id, exactRun))
      if (reports().session.value?.generation !== startedIn || Date.now() - startedAt >= READ_DEADLINE_MS) return result
      latestManifest.set(id, result.status === 'sealed' ? result.reportRunId : result.status)
      if (result.status === 'building' && reports().session.value?.target.value === id) confirmedBuilds.add(id)
      else if (result.status !== 'sealed' || result.reportRunId === id) {
        confirmedBuilds.delete(id)
        if (!exactRun && result.status !== 'sealed') refusedSeals.add(id)
      }
      const requested = reports().session.value?.state.request?.id === id
      if (exactRun && requested && result.status === 'sealed' && result.reportRunId === id && (failing.has('manifest') || runs[id]?.ordinaryFails)) {
        observed.add('exact_seal_with_failing_ordinary')
      }
      return result
    })
    const cellsOriginal = api.readCells.getMockImplementation()!
    api.readCells.mockImplementation(async (id, cursor) => {
      if (refusePage) {
        refusePage = false
        refusedSeals.add(id)
        followup = (['throw', 'hang', 'ok', 'earlier'] as const)[pick(4)]!
        return failedReceipt() as never
      }
      const page = await later('cells', cellsOriginal(id, cursor))
      if ('status' in page) refusedSeals.add(id)
      else if (page.isDone) refusedSeals.delete(id)
      return page
    })
    const requestOriginal = api.request.getMockImplementation()!
    api.request.mockImplementation(args => later('request', requestOriginal(args)))
    const downloadOriginal = api.download.getMockImplementation()!
    api.download.mockImplementation((id, cursor) => later('download', downloadOriginal(id, cursor)))

    let trace: { session: unknown, poll: boolean, target: string | null, confirmed: string | null, notice: unknown, sealed: string | null } | null = null
    const check = () => {
      const session = reports().session.value
      if (!session) {
        trace = null
        return
      }
      expect(session.decision.value).toEqual(resolveReportView(session.inputs.value))
      const current = session.view.value
      const same = trace?.session === session
      const wasPolling = same && trace!.poll
      if (wasPolling && session.target.value !== trace!.target) observed.add('target_change_during_build')
      if (wasPolling && session.state.readFailed) observed.add('read_error_during_build')
      if (same && session.target.value !== trace!.target && session.state.readFailed) observed.add('target_change_with_read_error')
      const request = session.state.request
      if (request && (request.exact === 'building' || request.exact === 'unknown') && session.decision.value.announcement === ANNOUNCEMENTS.displaced) {
        observed.add('sealed_replacement_while_building')
      }
      const stalled = session.inputs.value.stalled
      expect(stalled).toBe(session.state.failures >= STALL_AFTER)
      if (stalled) expect(session.decision.value.poll).toBe(false)
      if (wasPolling && stalled) {
        observed.add('stalled_build')
        expect(current.kind).toBe('error')
        expect(wrapper.find('[data-testid="baseline-error-retry"]').exists()).toBe(true)
      }
      if (wasPolling && !session.decision.value.poll && !stalled && !(current.kind === 'loading' && session.reading)) {
        expect(['loading', 'error']).not.toContain(current.kind)
        expect(session.state.read.target).toBe(session.target.value)
      }
      let confirmed = same ? trace!.confirmed : null
      if (same && session.state.notice !== trace!.notice && session.state.notice?.title === 'Export stopped') confirmed = null
      if (same && trace!.sealed && refusedSeals.has(trace!.sealed)) confirmed = null
      if (current.kind === 'sealed') confirmed = `${current.manifest.query.enrollmentStartAt}:${current.manifest.query.enrollmentEndAt}`
      if (current.kind === 'placeholder') confirmed = null
      const range = session.targetRange.value
      if (current.kind === 'error' && !stalled && range) expect(confirmed).not.toBe(`${range.start}:${range.end}`)
      const carried = session.state.read
      if (carried.target !== session.target.value && carried.seal && range && carried.seal.query.enrollmentStartAt !== range.start) {
        observed.add('range_mismatch')
        expect(current.kind).not.toBe('sealed')
        expect(session.canExport.value).toBe(false)
      }
      if (current.kind === 'sealed' && range && carried.target !== session.target.value) {
        expect([current.manifest.query.enrollmentStartAt, current.manifest.query.enrollmentEndAt]).toEqual([range.start, range.end])
      }
      const recovery = ['baseline-error-retry', 'baseline-list-retry', 'baseline-unconfirmed-retry'].some(id => wrapper.find(`[data-testid="${id}"]`).exists())
        || wrapper.find('[data-testid="baseline-refresh"]').attributes('disabled') === undefined
      if (current.kind === 'loading' || session.building.value) expect(session.busy || session.polling || recovery).toBe(true)
      if (current.kind === 'sealed') expect(refusedSeals.has(current.manifest.reportRunId)).toBe(false)
      const ownTarget = session.target.value
      if (!session.busy && current.kind === 'sealed' && session.state.read.target === ownTarget && session.state.read.state === 'seal' && ownTarget) {
        const latest = latestManifest.get(ownTarget)
        if (latest) {
          expect(latest).toBe(ownTarget)
        }
      }
      if (current.kind !== 'sealed') {
        expect(session.settledSeal.value).toBe(false)
        expect(session.canExport.value).toBe(false)
      }
      if (same && trace!.sealed && refusedSeals.has(trace!.sealed) && current.kind !== 'sealed') observed.add('refused_seal_cleared')
      const watchedTarget = session.target.value
      if (!same || trace!.target !== watchedTarget) for (const id of [...confirmedBuilds]) if (id !== watchedTarget) confirmedBuilds.delete(id)
      if (watchedTarget && confirmedBuilds.has(watchedTarget) && !stalled) {
        expect(session.building.value).not.toBeNull()
        if (session.state.readFailed) observed.add('confirmed_build_kept_through_failure')
      }
      if (current.kind === 'placeholder') {
        expect(session.decision.value.announcement).not.toBe(ANNOUNCEMENTS.building)
        expect(text(wrapper, 'baseline-live')).not.toContain('stays visible')
      }
      trace = { session, poll: session.decision.value.poll, target: session.target.value, confirmed, notice: session.state.notice,
        sealed: current.kind === 'sealed' ? current.manifest.reportRunId : null }
      const decision = session.decision.value
      const root = wrapper.find('[data-testid="baseline-report"]')
      if (!root.exists()) return
      expect(root.attributes('data-view')).toBe(session.view.value.kind)
      expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled') === undefined).toBe(session.canExport.value)
      if (session.canExport.value) expect(decision.exportable).toBe(true)
      expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(session.building.value !== null)
      expect(session.building.value !== null).toBe(decision.poll)
      if (decision.poll) expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
      if (session.view.value.kind === 'sealed') expect(session.state.read.state).not.toBe('reading')
      const derived = expectedAnnouncement(() => reports().session.value)
      expect(decision.announcement).toBe(derived)
      const event = session.state.event
      expect(text(wrapper, 'baseline-live')).toBe(event && event.after === derived ? event.text : derived ?? '')
    }
    check()
    const snapshot = () => {
      const session = reports().session.value
      return session ? JSON.stringify([session.id, session.inputs.value, session.target.value]) : null
    }
    for (let step = 0; step < STEPS; step++) {
      const mutation = MUTATIONS[pick(MUTATIONS.length)]!
      const before = snapshot()
      switch (mutation) {
        case 'listing': {
          const next = listings()[pick(6)]!
          const current = reports().session.value?.grant.value?.latestRun?.reportRunId ?? null
          if (JSON.stringify(next.grants[0]?.latestRun?.reportRunId ?? null) !== JSON.stringify(current)) pendingListing = true
          setFound(next)
          break
        }
        case 'discovery_error': failing.add('discover'); break
        case 'run_state': {
          const id = pick(2) ? 'run_next' : 'run_other'
          const next = states(id)[pick(6)]!
          if (JSON.stringify(next) !== JSON.stringify(runs[id])) pendingRuns.add(id)
          runs[id] = next
          break
        }
        case 'refresh': {
          const refresh = wrapper.find('[data-testid="baseline-refresh"]')
          if (refresh.exists() && refresh.attributes('disabled') === undefined) await refresh.trigger('click')
          break
        }
        case 'poll': await advance(15_000); break
        case 'list_retry': void reports().session.value?.retryList(); break
        case 'export': {
          const exportButton = wrapper.find('[data-testid="baseline-export"]')
          if (!exportButton.exists() || exportButton.attributes('disabled') !== undefined) break
          const shown = reports().session.value?.view.value
          if (shown?.kind === 'sealed' && pick(2)) runs[shown.manifest.reportRunId] = { manifest: failedReceipt(), exact: failedReceipt() }
          await startExport(wrapper)
          break
        }
        case 'release': if (held.length) held.splice(pick(held.length), 1)[0]!(); break
        case 'fail_exact': case 'fail_manifest': case 'fail_cells': case 'fail_request': failing.add(mutation.slice('fail_'.length)); break
        case 'hang_discover': case 'hang_exact': case 'hang_manifest': case 'hang_cells': case 'hang_download': case 'hang_request':
          hanging.add(mutation.slice('hang_'.length))
          break
        case 'refuse_page': {
          refusePage = true
          void reports().session.value?.retryList()
          break
        }
        case 'deadline': await advance(READ_DEADLINE_MS); break
        case 'refresh_storm': {
          const refresh = wrapper.find('[data-testid="baseline-refresh"]')
          if (!refresh.exists() || refresh.attributes('disabled') !== undefined) break
          hanging.add('request')
          const before = reports().session.value?.target.value
          await refresh.trigger('click')
          await flushPromises()
          hanging.add('request')
          const id = before === 'run_next' ? 'run_other' : 'run_next'
          runs[id] = states(id)[pick(6)]!
          setFound(discovery({ reportRunId: id, cutoff: FIXTURE_NOW }))
          await advance(2 * READ_DEADLINE_MS)
          effective.add('refresh_storm')
          const after = reports().session.value
          if (after && after.target.value !== before && after.view.value.kind !== 'loading') observed.add('reconciled_target_read')
          break
        }
        case 'outage': {
          down = true
          for (let poll = 0; poll < STALL_AFTER; poll++) await advance(15_000)
          down = false
          break
        }
        case 'relist_failing': {
          const id = reports().session.value?.target.value === 'run_next' ? 'run_other' : 'run_next'
          failing.add('manifest')
          setFound(discovery({ reportRunId: id, cutoff: FIXTURE_NOW }))
          if (reports().session.value?.decision.value.poll) await advance(15_000)
          else void reports().session.value?.retryList()
          break
        }
        default: holding.add(mutation.slice('hold_'.length))
      }
      await flushPromises()
      check()
      if (['refresh', 'poll', 'list_retry', 'export', 'release', 'relist_failing', 'deadline'].includes(mutation) && snapshot() !== before) effective.add(mutation)
    }
    holding.clear()
    failing.clear()
    hanging.clear()
    refusePage = false
    followup = null
    while (held.length) {
      held.splice(pick(held.length), 1)[0]!()
      await flushPromises()
      check()
    }
    await advance(15_000)
    await flushPromises()
    check()
    const session = reports().session.value
    const request = session?.state.request
    const confirmed = request && runs[request.id]?.exact
    if (session && request && !request.replacedBy && confirmed?.status === 'sealed' && confirmed.reportRunId === request.id) {
      const view = session.view.value
      expect(view.kind === 'sealed' && view.manifest.reportRunId).toBe(request.id)
    }
    wrapper.unmount()
  })

  it('takes effect with every mutation kind and reaches every round 12 transition across the seeds', () => {
    expect([...effective].sort()).toEqual([...MUTATIONS].sort())
    expect([...observed].sort()).toEqual([...TRANSITIONS].sort())
  })
})
