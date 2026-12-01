import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { convexTest } from 'convex-test'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { api } from '~~/convex/_generated/api'
import schema from '~~/convex/schema'
import type { Id } from '~~/convex/_generated/dataModel'
import { LEARN_REPORT_APPROVALS } from '~~/convex/lib/learnV2MeasurementReportAccess'
import { writeLearnMeasurementEnrollmentFact } from '~~/convex/lib/learnV2MeasurementFacts'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION as version } from '~~/shared/learn-v2-measurement-report'
import { REPORT_END, REPORT_NOW, REPORT_START, seedReportSource } from '~~/tests/fixtures/learn-v2-measurement-report-source'
import { STORAGE_CANARIES } from '~~/tests/fixtures/learn-v2-measurement-storage'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'

vi.mock('~~/shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, reports: true } }
})

const VIEWER = { tokenIdentifier: 'https://report.example|project-owner', subject: 'project-owner' }
const OWNER = 'https://learner.example|learner-1'
const server: { client: any, t: any, requested: unknown } = { client: null, t: null, requested: null }
const discovery = ref<unknown>(null)
const showError = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
mockNuxtImport('useConvexQuery', () => () => ({ data: discovery, pending: ref(false) }))
mockNuxtImport('useConvexMutation', () => (reference: FunctionReference<'mutation'>) => {
  const error = ref<Error | null>(null)
  return {
    error, isLoading: ref(false),
    mutate: async (args: unknown) => {
      try {
        const result = await server.client.mutation(reference, args)
        if (getFunctionName(reference) === 'learnV2MeasurementReports:requestReport') server.requested = await server.client.query(api.learnV2MeasurementReports.discoverReports, { version })
        return result
      } catch (cause) { error.value = cause as Error; return undefined }
    },
  }
})
async function discover() {
  discovery.value = await server.client.query(api.learnV2MeasurementReports.discoverReports, { version })
}

async function seed(options: { learners?: number, grant?: boolean, live?: boolean } = {}) {
  const learners = options.learners ?? 11
  const t = convexTest(schema, import.meta.glob('/convex/**/*.ts'))
  const sources: Awaited<ReturnType<typeof seedReportSource>>[] = []
  for (let index = 0; index < learners; index++) sources.push(await t.run((ctx: any) => seedReportSource(ctx, index === 0 ? OWNER : `https://learner.example|learner-${index + 1}`)))
  await t.run(async (ctx: any) => {
    if (learners > 5) {
      const id = sources[5]!.rows.learnMeasurementAssignments
      await ctx.db.patch(id, { checkSurface: { version: 'learn-v2.check-surface.v1', surface: 'canvas', measurementFlow: 'v2_today' } })
      await writeLearnMeasurementEnrollmentFact(ctx, sources[5]!.base.userId, (await ctx.db.get(id))!)
    }
    for (const source of sources.slice(6)) {
      const row = (await ctx.db.get(source.rows.learnMeasurementAssignments))!
      const { _id, _creationTime, responseKind, allocation, randomizationSeed, allocationVersion, sequenceIndex, protocolVersion,
        schedulingPolicyVersion, enrollmentAt, enrollmentTimezone, anchorKind, anchorEventId, anchorAt, windowPolicyDigest, scoringBinding, ...base } = row
      await ctx.db.replace(_id, { ...base, createdAt: enrollmentAt, flow: 'v2_canvas', status: 'not_admitted', protocolStatus: 'blocked', reasonCode: 'not_admitted' })
      await writeLearnMeasurementEnrollmentFact(ctx, row.userId, (await ctx.db.get(_id))!)
    }
    if (options.live) for (const source of sources) await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
  })
  LEARN_REPORT_APPROVALS.push({ tokenIdentifier: VIEWER.tokenIdentifier, principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1',
    cohortVersion: 'cohort.v1', epoch: 'fixture-epoch', protocolVersion: 'protocol.fixture', baselineSha: 'a'.repeat(40),
    frozenAt: REPORT_START - 1, owners: sources.map(value => value.base.userId), replacementPolicy: { kind: 'secondary_only' } })
  const grantId: Id<'learnMeasurementReportViewerGrants'> | null = options.grant === false ? null : await t.run((ctx: any) => ctx.db.insert('learnMeasurementReportViewerGrants', {
    userId: VIEWER.tokenIdentifier, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: REPORT_NOW, cohortVersion: 'cohort.v1', epoch: 'fixture-epoch',
    principalBindingVersion: 'binding.fixture', grantVersion: 'grant.v1', status: 'active', grantedAt: REPORT_NOW - 1000, expiresAt: REPORT_NOW + 10 * 86_400_000 }))
  const viewer = t.withIdentity(VIEWER)
  server.client = viewer
  server.t = t
  async function settle(reportRunId: Id<'learnMeasurementReportRuns'>) {
    for (let attempt = 0; attempt < 600; attempt++) {
      const run = (await t.run((ctx: any) => ctx.db.get(reportRunId)))!
      if (run.status !== 'building') return run
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('Report build did not settle')
  }
  async function sealed(idempotencyKey = 'baseline-dashboard-seed-0001') {
    const result = await viewer.mutation(api.learnV2MeasurementReports.requestReport, { version: 'learn-v2.measurement-report-query.v1', viewerGrantId: grantId!,
      idempotencyKey, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW })
    if (result.status !== 'requested') throw new Error(JSON.stringify(result))
    expect(await settle(result.reportRunId)).toMatchObject({ status: 'sealed' })
    return result.reportRunId
  }
  return { t, viewer, grantId, sealed, settle }
}

async function until(check: () => boolean) {
  for (let attempt = 0; attempt < 300; attempt++) {
    await flushPromises()
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Page did not settle')
}
async function mountPage(grant = true) {
  const Page = await import('~/pages/app/learn/internal/baseline-report.vue')
  const wrapper = await mountSuspended(Page.default, { attachTo: document.body })
  mounted.push(wrapper)
  if (grant) await until(() => !!wrapper.find('[data-testid="baseline-report"]').exists() && wrapper.get('[data-testid="baseline-report"]').attributes('data-view') !== 'loading')
  else await flushPromises()
  return wrapper
}
const mounted: { unmount: () => void }[] = []
const Sidebar = defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) })

beforeEach(() => {
  LEARN_REPORT_APPROVALS.splice(0)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(REPORT_NOW)
  showError.mockClear()
  server.requested = null
  discovery.value = null
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  LEARN_REPORT_APPROVALS.splice(0)
  document.body.innerHTML = ''
})

describe('Baseline report against the registered report endpoints', () => {
  it('hides the sidebar item and the route without a viewer grant', async () => {
    await seed({ learners: 5, grant: false })
    await discover()
    expect(discovery.value).toMatchObject({ status: 'available', grants: [] })
    const sidebar = await mountSuspended(Sidebar)
    mounted.push(sidebar)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    const page = await mountPage(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
  }, 120_000)

  it('renders a sealed real report with not-admitted and withheld populations, synthetic evidence and a safe export', async () => {
    const f = await seed()
    const runId = await f.sealed()
    await discover()
    const sidebar = await mountSuspended(Sidebar)
    mounted.push(sidebar)
    expect(sidebar.get('[data-testid="sidebar-baseline-report"]').attributes('href')).toBe('/app/learn/internal/baseline-report')
    const page = await mountPage()
    expect(showError).not.toHaveBeenCalled()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    const tile = page.get('[data-testid="baseline-tile-today-vlg-7"]').text()
    expect(tile).toContain('Complete coverage')
    expect(tile).toContain('−20.0 pp')
    expect(tile).toContain('5 of 5 episodes paired')
    expect(page.get('[data-testid="baseline-population-today_canvas-withheld"]').text()).toContain('Under 5 learners')
    expect(page.get('[data-testid="baseline-population-canvas-not_admitted"]').text()).toContain('5 considered, 0 admitted')
    expect(page.get('[data-testid="baseline-banner-synthetic"]').text()).toContain('Synthetic evidence only')
    expect(page.findAll('[data-testid="baseline-matrix"] [data-testid="baseline-synthetic-chip"]').length).toBeGreaterThan(0)

    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await until(() => created.length > 0)
    const exported = await created[0]!.text()
    expect(JSON.parse(exported)).toMatchObject({ status: 'aggregate_export', manifest: { reportRunId: runId, syntheticEvidence: 'synthetic_only' } })
    for (const secret of [...Object.values(STORAGE_CANARIES), VIEWER.tokenIdentifier, OWNER, 'learnerKey', 'capabilityKey', 'submissionId']) expect(exported).not.toContain(secret)
    const audits = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportAccessAudits').collect())
    expect(audits.map((row: { action: string }) => row.action)).toEqual(expect.arrayContaining(['manifest', 'page', 'download']))
    vi.restoreAllMocks()
  }, 180_000)

  it('shows that provenance is not recorded when the server omits the synthetic marker', async () => {
    const f = await seed({ learners: 5, live: true })
    await f.sealed()
    await discover()
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-banner-provenance"]').text()).toContain('Evidence provenance not recorded')
    expect(page.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
  }, 120_000)

  it('withholds a stale report and its export', async () => {
    const f = await seed({ learners: 5 })
    const runId = await f.sealed()
    await f.t.run((ctx: any) => ctx.db.patch(runId, { codeVersion: 'learn-v2.report-code.c6.2.v5' }))
    await discover()
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('stale')
    expect(page.get('[data-testid="baseline-banner-stale"]').text()).toContain('The computation changed')
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
  }, 120_000)

  it('refreshes with the sealed range, keeps the sealed report visible while building, then shows the new report', async () => {
    const f = await seed({ learners: 5 })
    const first = await f.sealed()
    await discover()
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('−20.0 pp')
    vi.setSystemTime(REPORT_NOW + 60_000)
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.find('[data-testid="baseline-banner-building"]').exists())
    const runs = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportRuns').collect())
    const next = runs.find((run: { _id: string }) => run._id !== first)!
    expect(next).toMatchObject({ enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW + 60_000 })
    expect(page.get('[data-testid="baseline-banner-building"]').text()).toContain('stays unchanged until the new one seals')
    expect(page.get('[data-testid="baseline-live"]').text()).toContain('Building a new report')
    expect(server.requested).toMatchObject({ grants: [{ latestRun: { reportRunId: next._id, status: 'building' }, latestSealedRun: { reportRunId: first } }] })
    discovery.value = server.requested
    await until(() => page.find('[data-testid="baseline-tile-today-vlg-7"]').exists())
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('−20.0 pp')
    expect(page.get('[data-testid="baseline-banner-building"]').exists()).toBe(true)
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()

    expect(await f.settle(next._id)).toMatchObject({ status: 'sealed' })
    await discover()
    await until(() => page.find('[data-testid="baseline-meta"]').exists() && page.get('[data-testid="baseline-meta"]').text().includes('00:01 UTC'))
    expect(page.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-live"]').text()).toBe('The new report sealed and is now shown.')
    expect(page.get('[data-testid="baseline-meta"]').text()).toBe('Enrollment 30 Sep 2026 to 2 Oct 2026 · Cutoff 10 Oct 2026, 00:01 UTC · Extracted 10 Oct 2026, 00:01 UTC')
  }, 180_000)

  it('shows a direct grant denial from the server and stops showing results', async () => {
    const f = await seed({ learners: 5 })
    await f.sealed()
    await discover()
    const page = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await f.t.run((ctx: any) => ctx.db.patch(f.grantId!, { status: 'revoked', revokedAt: REPORT_NOW }))
    vi.setSystemTime(REPORT_NOW + 60_000)
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.find('[data-testid="baseline-banner-denied"]').exists())
    expect(page.get('[data-testid="baseline-banner-denied"]').attributes('role')).toBe('alert')
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: (discovery.value as any).grants[0].latestSealedRun.reportRunId, cursor: null }))
      .rejects.toThrow('Learn access denied')
    await discover()
    expect(discovery.value).toMatchObject({ grants: [] })
  }, 120_000)
})

