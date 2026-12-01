import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BaselineReport from '~/components/learn/measurement-report/BaselineReport.vue'
import type { ReportTransport } from '~/components/learn/measurement-report/model'
import type { LearnV2Report, LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import {
  FIXTURE_CUTOFF, FIXTURE_END, FIXTURE_NOW, FIXTURE_START, SCENARIOS, admission, aggregatePage, cellPages, discovery,
  sealedManifest, unavailableManifest, type RunRef,
} from '~~/tests/fixtures/learn-v2-baseline-dashboard'

type Run = { manifest: LearnV2Report, cells?: ReturnType<typeof SCENARIOS.complete> }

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
    readManifest: vi.fn(async (id: string) => read(id).manifest),
    readCells: vi.fn(async (id: string, cursor: string | null) => read(id).manifest.status === 'sealed' ? pageAt(id, cursor) : read(id).manifest),
    request: vi.fn(async () => ({ version: 'learn-v2.measurement-report.v3' as const, status: 'requested' as const, reportRunId: 'run_next' as never })),
    download: vi.fn(async (id: string, cursor: string | null) => aggregatePage(read(id).manifest, pageAt(id, cursor))),
  }
  return api as typeof api & ReportTransport
}

async function mount(found: LearnV2ReportDiscovery, runs: Record<string, Run | Error>) {
  const api = transport(runs)
  const wrapper = await mountSuspended(BaselineReport, { props: { discovery: found, transport: api, now: () => FIXTURE_NOW }, attachTo: document.body })
  await flushPromises()
  return { wrapper, api }
}
const sealedRun = (id = 'run_sealed'): RunRef => ({ reportRunId: id, status: 'sealed' })
const text = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper'], id: string) => wrapper.get(`[data-testid="${id}"]`).text()
const FULL = admission(['published', null, null], ['not_admitted', null, 0], ['not_admitted', null, 0])

afterEach(() => { document.body.innerHTML = '' })

describe('Baseline report: sealed results', () => {
  it('renders complete coverage, its denominators, strata and provenance without calling coverage a pass', async () => {
    const { wrapper, api } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    expect(api.readManifest).toHaveBeenCalledWith('run_sealed')
    expect(api.readCells).toHaveBeenCalledTimes(Math.ceil(SCENARIOS.complete().length / 8))
    const tile = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(tile.text()).toContain('Complete coverage')
    expect(tile.text()).toContain('+14.2 pp')
    expect(tile.text()).toContain('36 of 36 episodes paired')
    expect(tile.text()).toMatch(/Keyed\s*\+14\.2 pp · 36\/36/)
    expect(tile.text()).toMatch(/Rubric\s*\+9\.5 pp · 12\/12/)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-30"]').text()).toContain('−4.3 pp')
    expect(wrapper.get('[data-testid="baseline-tile-today-fm-7"]').text()).toContain('22.7%')
    expect(wrapper.text()).not.toMatch(/\bpass(ed)?\b(?! the)/i)
    expect(text(wrapper, 'baseline-meta')).toBe('Enrollment 1 Oct 2026 to 1 Nov 2026 · Cutoff 24 Nov 2026, 06:00 UTC · Extracted 24 Nov 2026, 06:09 UTC')
    expect(text(wrapper, 'baseline-legacy')).toContain('unverifiable provenance: 2')
    expect(text(wrapper, 'baseline-banner-provenance')).toContain('Evidence provenance not recorded')
    expect(wrapper.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-versions')).toContain('learn-v2.report-code.c6.2.v9')
    expect(text(wrapper, 'baseline-versions')).toContain('sha256:7d10…7d10')
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-not_admitted"]').text()).toBe('Not admittedToday with Canvas check joins only after owner approval.')
    expect(wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text()).toBe('Not admittedCanvas joins only after owner approval.')
    wrapper.unmount()
  })

  it('opens a keyboard-reachable drawer with coverage, outcomes, starting bands, forms and quality', async () => {
    const { wrapper } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } })
    const trigger = wrapper.get('[data-testid="baseline-tile-today-vlg-7"]')
    expect(trigger.attributes('aria-haspopup')).toBe('dialog')
    await trigger.trigger('click')
    await flushPromises()
    const drawer = document.querySelector('[data-testid="baseline-drawer"]') as HTMLElement
    expect(drawer).not.toBeNull()
    expect(drawer.getAttribute('role')).toBe('dialog')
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
    wrapper.unmount()
  })

  it('shows partial, suppressed, pending and negative cells as their own states', async () => {
    const { wrapper } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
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

  it('marks synthetic-only and mixed evidence on every tile and in a banner', async () => {
    for (const marker of ['synthetic_only', 'contains_synthetic'] as const) {
      const all = admission(['published', null, null], ['published', null, null], ['published', null, null])
      const { wrapper } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
        { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: all, syntheticEvidence: marker }), cells: SCENARIOS.synthetic() } })
      expect(text(wrapper, 'baseline-banner-synthetic')).toContain(marker === 'synthetic_only' ? 'Synthetic evidence only' : 'Includes synthetic evidence')
      expect(wrapper.find('[data-testid="baseline-banner-provenance"]').exists()).toBe(false)
      const tiles = wrapper.findAll('[data-testid="baseline-matrix"] [data-testid^="baseline-tile-"]')
      expect(tiles).toHaveLength(12)
      for (const tile of tiles) expect(tile.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="baseline-tile-canvas-fm-30"]').text()).toContain('No eligible population')
      wrapper.unmount()
    }
  })

  it('renders not-admitted, withheld and unreported populations from what the API returns', async () => {
    const withheld = admission(['published', null, null], ['withheld', null, null], ['not_admitted', null, 0])
    const { wrapper } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: withheld }), cells: SCENARIOS.complete() } })
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).toContain('Under 5 learners')
    expect(wrapper.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).not.toMatch(/considered|admitted/)
    const canvas = wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text()
    expect(canvas).toBe('Not admittedCanvas joins only after owner approval.')
    wrapper.unmount()

    const legacy = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed'), cells: SCENARIOS.complete() } })
    expect(legacy.wrapper.get('[data-testid="baseline-population-canvas-unreported"]').text()).toContain('Not reported')
    expect(legacy.wrapper.find('[data-testid="baseline-population-canvas-not_admitted"]').exists()).toBe(false)
    expect(text(legacy.wrapper, 'baseline-banner-provenance')).toContain('treat its source as unknown')
    legacy.wrapper.unmount()
  })
})

describe('Baseline report: unavailable states keep the grid', () => {
  it.each([
    ['protocol', unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']), 'baseline-banner-protocol', 'Protocol not frozen', 'Nothing to export until the protocol is frozen.'],
    ['stale', unavailableManifest('stale', ['source_invalidated']), 'baseline-banner-stale', 'Source coverage unknown', 'Refresh this report before exporting.'],
    ['policy', unavailableManifest('stale', ['report_policy_changed']), 'baseline-banner-stale', 'Source coverage unknown', 'Refresh this report before exporting.'],
    ['failed', unavailableManifest('failed', ['source_incomplete']), 'baseline-banner-failed', 'Not available', 'Nothing to export: no sealed report.'],
  ] as const)('%s', async (_name, manifest, banner, chip, note) => {
    const { wrapper } = await mount(discovery({ latestRun: { reportRunId: 'run_x', status: manifest.status === 'stale' ? 'sealed' : 'failed' } }), { run_x: { manifest } })
    expect(wrapper.find(`[data-testid="${banner}"]`).exists()).toBe(true)
    const tiles = wrapper.findAll('[data-testid="baseline-matrix"] [data-testid="baseline-placeholder-tile"]')
    expect(tiles).toHaveLength(12)
    expect(tiles[0]!.text()).toContain(chip)
    expect(text(wrapper, 'baseline-export-note')).toBe(note)
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="baseline-meta"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows no eligible population with its range and the server’s population statuses, never zeros', async () => {
    const manifest = unavailableManifest('failed', ['no_eligible_population'], admission(['withheld', null, null], ['not_admitted', null, 0], ['not_admitted', null, 0]))
    const { wrapper } = await mount(discovery({ latestRun: { reportRunId: 'run_x', status: 'failed' } }), { run_x: { manifest } })
    expect(text(wrapper, 'baseline-banner-no-eligible')).toContain('for enrollment 1 Oct 2026 to 1 Nov 2026')
    expect(text(wrapper, 'baseline-banner-no-eligible')).toContain('not a zero result')
    expect(wrapper.find('[data-testid="baseline-population-today-withheld"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="baseline-population-canvas-not_admitted"]').text()).not.toMatch(/considered|\d/)
    expect(wrapper.text()).not.toContain('0.0%')
    wrapper.unmount()
  })

  it('treats any completed run without releasable groups like no eligible population', async () => {
    const manifest = unavailableManifest('failed', ['no_released_group'], admission(['withheld', null, null], ['withheld', null, null], ['withheld', null, null]))
    const { wrapper } = await mount(discovery({ latestRun: { reportRunId: 'run_x', status: 'failed' } }), { run_x: { manifest } })
    expect(wrapper.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_eligible_population')
    expect(wrapper.findAll('[data-testid="baseline-matrix"] [data-testid$="-withheld"]')).toHaveLength(3)
    wrapper.unmount()
  })

  it('shows no report yet when a grant has no run, without a refresh range', async () => {
    const { wrapper, api } = await mount(discovery(), {})
    expect(text(wrapper, 'baseline-banner-no-report')).toContain('No report yet')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(api.readManifest).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('denies when the audited read rejects the grant and shows no data or actions', async () => {
    const { wrapper } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }), { run_sealed: new Error('Learn access denied') })
    expect(wrapper.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'baseline-banner-denied')).toContain('Ask the project owner')
    expect(wrapper.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="baseline-versions"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-export-note')).toBe('Export needs a viewer grant.')
    wrapper.unmount()
  })
})

describe('Baseline report: refresh and export', () => {
  it('requests a refresh with the shown range, keeps the sealed report visible while building and announces the result', async () => {
    const previous = sealedManifest('run_sealed', { populationAdmission: FULL })
    const runs: Record<string, Run> = {
      run_sealed: { manifest: previous, cells: SCENARIOS.partial() },
      run_next: { manifest: previous, cells: SCENARIOS.partial() },
    }
    let found = discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() })
    const reloadDiscovery = vi.fn(async () => { await wrapper.setProps({ discovery: found }) })
    const api = transport(runs)
    const wrapper = await mountSuspended(BaselineReport, { props: { discovery: found, transport: api, now: () => FIXTURE_NOW, reloadDiscovery }, attachTo: document.body })
    await flushPromises()
    found = discovery({ latestRun: { reportRunId: 'run_next', status: 'building', cutoff: FIXTURE_NOW }, latestSealedRun: sealedRun() })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ viewerGrantId: 'grant_fixture', enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: FIXTURE_NOW }))
    expect((api.request.mock.calls[0] as unknown as [{ idempotencyKey: string }])[0].idempotencyKey).toMatch(/^[A-Za-z0-9._~-]{16,128}$/)
    expect(api.readManifest).toHaveBeenLastCalledWith('run_next')
    expect(text(wrapper, 'baseline-banner-building')).toContain('stays unchanged until the new one seals')
    expect(text(wrapper, 'baseline-live')).toContain('Building a new report')
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+25.0 pp')

    runs.run_next = { manifest: sealedManifest('run_next', { populationAdmission: FULL, cutoff: FIXTURE_NOW }), cells: SCENARIOS.complete() }
    await vi.advanceTimersByTimeAsync(15_000)
    await flushPromises()
    vi.useRealTimers()
    expect(reloadDiscovery).toHaveBeenCalledTimes(2)
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    expect(wrapper.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(text(wrapper, 'baseline-live')).toBe('The new report sealed and is now shown.')
    wrapper.unmount()
  })

  it('reports a refresh the server declines without dropping the sealed report', async () => {
    const { wrapper, api } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    api.request.mockResolvedValueOnce({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] } as never)
    await wrapper.get('[data-testid="baseline-refresh"]').trigger('click')
    await flushPromises()
    expect(text(wrapper, 'baseline-banner-notice')).toContain('the protocol isn’t frozen')
    expect(wrapper.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('+14.2 pp')
    wrapper.unmount()
  })

  it('downloads only the fixed aggregate DTO pages', async () => {
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const cells = SCENARIOS.complete()
    const { wrapper, api } = await mount(discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }),
      { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells } })
    await wrapper.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await flushPromises()
    expect(api.download).toHaveBeenCalledTimes(Math.ceil(cells.length / 8))
    const exported = JSON.parse(await created[0]!.text())
    expect(exported.manifest).toMatchObject({ reportRunId: 'run_sealed', provenance: { episodeCount: null, inputBytes: null } })
    expect(exported.pages.flatMap((page: { cells: unknown[] }) => page.cells)).toHaveLength(cells.length)
    expect(JSON.stringify(exported)).not.toMatch(/learnerKey|capabilityKey|submissionId|attemptId|tokenIdentifier|"prompt"|"criteria"|scorePercent/)
    expect(text(wrapper, 'baseline-live')).toBe('Aggregate report downloaded.')
    vi.restoreAllMocks()
    wrapper.unmount()
  })

  it('keeps the cutoff before refresh if enrollment is still open', async () => {
    const api = transport({ run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } })
    const wrapper = await mountSuspended(BaselineReport, { props: { discovery: discovery({ latestRun: sealedRun(), latestSealedRun: sealedRun() }), transport: api, now: () => FIXTURE_END - 1 } })
    await flushPromises()
    expect(wrapper.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(text(wrapper, 'baseline-refresh-note')).toContain('after enrollment ends')
    expect(FIXTURE_CUTOFF).toBeGreaterThan(FIXTURE_END)
    wrapper.unmount()
  })
})
