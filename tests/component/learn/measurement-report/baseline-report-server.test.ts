import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, isRef, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { convexTest } from 'convex-test'
import type { FunctionReference } from 'convex/server'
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
const server: { client: any, t: any } = { client: null, t: null }
const showError = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
const token = { iat: null as number | null }
const viewerToken = () => ['header', btoa(JSON.stringify({ sub: 'project-owner', exp: 4_000_000_000, ...(token.iat ? { iat: token.iat } : {}) })).replace(/=+$/, ''), 'signature'].join('.')
mockNuxtImport('useUserSession', () => () => ({ user: ref({ id: VIEWER.subject }), loggedIn: ref(true), ready: ref(true), fetchSession: async () => {} }))
mockNuxtImport('useConvex', () => () => ({
  getAuth: () => ({ token: viewerToken(), decoded: { sub: VIEWER.subject } }),
  mutation: (reference: FunctionReference<'mutation'>, args: unknown) => server.client.mutation(reference, args),
}))
mockNuxtImport('useConvexMutation', () => (reference: FunctionReference<'mutation'>) => {
  const error = ref<Error | null>(null)
  return {
    error, isLoading: ref(false),
    mutate: async (args: unknown) => {
      try { return await server.client.mutation(reference, args) }
      catch (cause) { error.value = cause as Error; return undefined }
    },
  }
})
const discover = () => server.client.mutation(api.learnV2MeasurementReports.discoverReports, { version })
function authRef(key: string, value: unknown) {
  const existing = (useNuxtApp() as unknown as Record<string, unknown>)[`$${key}`]
  if (isRef(existing)) existing.value = value
  else useNuxtApp().provide(key, ref(value))
}

async function seed(options: { learners?: number, grant?: boolean, liveValidated?: boolean } = {}) {
  const learners = options.learners ?? 11
  const t = convexTest(schema, import.meta.glob('/convex/**/*.ts'))
  const sources: Awaited<ReturnType<typeof seedReportSource>>[] = []
  for (let index = 0; index < learners; index++) sources.push(await t.run((ctx: any) => seedReportSource(ctx, index === 0 ? OWNER : `https://learner.example|learner-${index + 1}`)))
  await t.run(async (ctx: any) => {
    if (options.liveValidated) {
      for (const source of sources) {
        await ctx.db.patch(source.rows.learnMeasurementValidations, { reasonCode: 'validated_inventory' })
        await ctx.db.patch(source.rows.learnMeasurementFamilies, { reasonCode: 'validated_inventory' })
      }
    }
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
  async function settle(reportRunId: Id<'learnMeasurementReportRuns'>, fake = false) {
    const deadline = performance.now() + SETTLE_MS
    while (performance.now() < deadline) {
      const run = (await t.run((ctx: any) => ctx.db.get(reportRunId)))!
      if (run.status !== 'building') return run
      if (fake) await vi.advanceTimersByTimeAsync(100)
      else await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error('Report build did not settle')
  }
  async function sealed(idempotencyKey = 'baseline-dashboard-seed-0001', cutoff = REPORT_NOW) {
    const result = await viewer.mutation(api.learnV2MeasurementReports.requestReport, { version: 'learn-v2.measurement-report-query.v1', viewerGrantId: grantId!,
      idempotencyKey, enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff })
    if (result.status !== 'requested') throw new Error(JSON.stringify(result))
    expect(await settle(result.reportRunId)).toMatchObject({ status: 'sealed' })
    return result.reportRunId
  }
  return { t, viewer, grantId, sealed, settle }
}

const SETTLE_MS = 60_000
async function until(check: () => boolean, fake = false) {
  const deadline = performance.now() + SETTLE_MS
  for (let attempt = 0; attempt < SETTLE_MS / 10 && (fake || performance.now() < deadline); attempt++) {
    await flushPromises()
    if (check()) return
    if (fake) await vi.advanceTimersByTimeAsync(0)
    else await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Page did not settle')
}
async function mountPage(grant = true, fake = false) {
  const Page = await import('~/pages/app/learn/internal/baseline-report.vue')
  const wrapper = await mountSuspended(Page.default, { attachTo: document.body })
  mounted.push(wrapper)
  if (grant) await until(() => !!wrapper.find('[data-testid="baseline-report"]').exists() && wrapper.get('[data-testid="baseline-report"]').attributes('data-view') !== 'loading', fake)
  else await flushPromises()
  return wrapper
}
const mounted: { unmount: () => void }[] = []
const Sidebar = defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) })

beforeEach(() => {
  authRef('convexAuthReady', true)
  authRef('convexAuthenticated', true)
  token.iat = null
  authRef('convexToken', { subject: VIEWER.subject, expiresAt: 4_000_000_000_000, issuedAt: null })
  useState('learn-report-denied-account').value = null
  useState('learn-report-refused-account').value = null
  LEARN_REPORT_APPROVALS.splice(0)
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', 'synthetic-report-cursor-secret')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(REPORT_NOW)
  showError.mockClear()
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.unstubAllEnvs()
  vi.useRealTimers()
  LEARN_REPORT_APPROVALS.splice(0)
  document.body.innerHTML = ''
})

describe('Baseline report against the registered report endpoints', () => {
  it('hides the sidebar item and the route without a viewer grant', async () => {
    await seed({ learners: 5, grant: false })
    expect(await discover()).toMatchObject({ status: 'available', grants: [] })
    const page = await mountPage(false)
    await until(() => showError.mock.calls.length > 0)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    const sidebar = await mountSuspended(Sidebar)
    mounted.push(sidebar)
    await flushPromises()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  }, 120_000)

  it('renders a sealed real report with its population statuses, the provenance banner and a safe export', async () => {
    const f = await seed()
    const runId = await f.sealed()
    const page = await mountPage()
    expect(showError).not.toHaveBeenCalled()
    const sidebar = await mountSuspended(Sidebar)
    mounted.push(sidebar)
    await until(() => sidebar.find('[data-testid="sidebar-baseline-report"]').exists())
    expect(sidebar.get('[data-testid="sidebar-baseline-report"]').attributes('href')).toBe('/app/learn/internal/baseline-report')
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    const tile = page.get('[data-testid="baseline-tile-today-vlg-7"]').text()
    expect(tile).toContain('Complete coverage')
    expect(tile).toContain('−20.0 pp')
    expect(tile).toContain('5 of 5 episodes paired')
    const manifest = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })
    expect(manifest).toMatchObject({ syntheticEvidence: true })
    for (const entry of manifest.populationAdmission) {
      const column = page.find(`[data-testid="baseline-matrix"] [data-testid="baseline-population-${entry.population}-${entry.status}"]`)
      if (entry.status === 'published') expect(page.find(`[data-testid="baseline-tile-${entry.population}-vlg-7"]`).exists()).toBe(true)
      else expect(column.text()).toBe(entry.status === 'not_admitted' ? `Not admittedAll four measures withheld for this population.0 admitted. ${entry.population === 'canvas' ? 'Canvas' : 'Today with Canvas check'} joins only after owner approval.` : 'WithheldNot published for this report.')
    }
    expect(manifest.populationAdmission.map((entry: { status: string }) => entry.status)).toEqual(['published', 'withheld', expect.stringMatching(/withheld|not_admitted/)])
    expect(page.find('[data-testid="baseline-provenance-note"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"] [data-testid="baseline-synthetic-chip"]').text()).toBe('Synthetic')
    expect(page.get('[data-testid="baseline-banner-synthetic"]').text()).toContain('Synthetic evidence only')

    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await until(() => !!document.querySelector('[data-testid="baseline-export-json"]'))
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await until(() => created.length > 0)
    const exported = await created[0]!.text()
    expect(JSON.parse(exported)).toMatchObject({ status: 'aggregate_export', manifest: { reportRunId: runId, populationAdmission: manifest.populationAdmission, syntheticEvidence: true } })
    for (const secret of [...Object.values(STORAGE_CANARIES), VIEWER.tokenIdentifier, OWNER, 'learnerKey', 'capabilityKey', 'submissionId']) expect(exported).not.toContain(secret)
    const audits = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportAccessAudits').collect())
    expect(audits.map((row: { action: string }) => row.action)).toEqual(expect.arrayContaining(['manifest', 'page', 'download']))
    vi.restoreAllMocks()
  }, 180_000)

  it('omits the Synthetic chip and provenance-unknown line for a live-validated cohort', async () => {
    const f = await seed({ learners: 5, liveValidated: true })
    const runId = await f.sealed()
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    const manifest = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId })
    expect(manifest).toMatchObject({ status: 'sealed', syntheticEvidence: false })
    expect(page.find('[data-testid="baseline-synthetic-chip"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-banner-synthetic"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-provenance-note"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-versions"]').text()).toContain('Evidence provenancelive')
  }, 180_000)

  it('shows the uniform failed receipt for a run invalidated after sealing, with no reason and no export', async () => {
    const f = await seed({ learners: 5 })
    const runId = await f.sealed()
    await f.t.run((ctx: any) => ctx.db.patch(runId, { codeVersion: 'learn-v2.report-code.c6.2.v5' }))
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: runId }))
      .toEqual({ version, status: 'failed', reasonCodes: ['report_unavailable'] })
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('failed')
    expect(page.get('[data-testid="baseline-banner-failed"]').text()).toBe('This report isn’t availableNothing from this run can be shown, and the server doesn’t give a reason. Refresh to build a new report.')
    expect(page.text()).not.toMatch(/report_unavailable|computation changed|out of date|No eligible population/i)
    expect(page.find('[data-testid^="baseline-population-"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
  }, 120_000)

  it('keeps the readable fallback seal, without a build, when the latest run was invalidated', async () => {
    const f = await seed({ learners: 5 })
    const first = await f.sealed()
    vi.setSystemTime(REPORT_NOW + 60_000)
    const latest = await f.sealed('baseline-dashboard-seed-0002', REPORT_NOW + 60_000)
    await f.t.run((ctx: any) => ctx.db.patch(latest, { codeVersion: 'learn-v2.report-code.c6.2.v5' }))
    expect(await discover()).toMatchObject({ grants: [{ latestRun: { reportRunId: latest } }] })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: latest }))
      .toMatchObject({ status: 'sealed', reportRunId: first })
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: latest, exactRun: true }))
      .toEqual({ version, status: 'failed', reasonCodes: ['report_unavailable'] })
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(page.get('[data-testid="baseline-meta"]').text()).toContain('Cutoff 10 Oct 2026, 00:00 UTC')
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('−20.0 pp')
    expect(page.get('[data-testid="baseline-banner-latest-unavailable"]').text()).toContain('An earlier sealed report for this range is shown instead.')
    expect(page.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    expect(page.get('[data-testid="baseline-refresh"]').text()).toBe('Refresh')
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await until(() => !!document.querySelector('[data-testid="baseline-export-json"]'))
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await until(() => created.length > 0)
    expect(JSON.parse(await created[0]!.text())).toMatchObject({ manifest: { reportRunId: first, query: { cutoff: REPORT_NOW } } })
    vi.restoreAllMocks()
  }, 180_000)

  it('discovers a grant with no run, refreshes from enrollableFrom exactly and shows the sealed manifest', async () => {
    const f = await seed({ learners: 5 })
    const found = await discover()
    expect(found).toMatchObject({ status: 'available', grants: [{ viewerGrantId: f.grantId, enrollableFrom: REPORT_START - 1, latestRun: null }] })
    const { enrollableFrom } = found.grants[0]
    expect(await f.viewer.mutation(api.learnV2MeasurementReports.requestReport, { version: 'learn-v2.measurement-report-query.v1', viewerGrantId: f.grantId!,
      idempotencyKey: 'baseline-dashboard-early-0001', enrollmentStartAt: enrollableFrom - 1, enrollmentEndAt: REPORT_NOW, cutoff: REPORT_NOW }))
      .toMatchObject({ status: 'unavailable', reasonCodes: ['protocol_not_frozen'] })
    expect(await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportRuns').collect())).toHaveLength(0)

    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
    vi.setSystemTime(REPORT_NOW)
    const page = await mountPage(true, true)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-placeholder')).toBe('no_report')
    expect(page.get('[data-testid="baseline-banner-no-report"]').text()).toContain('from 29 Sep 2026, 23:59 UTC to 10 Oct 2026, 00:00 UTC')
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.find('[data-testid="baseline-banner-building"]').exists(), true)
    const [run] = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportRuns').collect())
    expect(run).toMatchObject({ enrollmentStartAt: enrollableFrom, enrollmentEndAt: REPORT_NOW, cutoff: REPORT_NOW })
    expect(await discover()).toMatchObject({ grants: [{ latestRun: { reportRunId: run._id, enrollmentStartAt: enrollableFrom } }] })

    expect(await f.settle(run._id, true)).toMatchObject({ status: 'sealed' })
    await vi.advanceTimersByTimeAsync(15_000)
    await until(() => page.get('[data-testid="baseline-report"]').attributes('data-view') === 'sealed', true)
    const manifest = await f.viewer.mutation(api.learnV2MeasurementReports.readReportManifest, { version, reportRunId: run._id })
    expect(manifest).toMatchObject({ status: 'sealed', reportRunId: run._id, query: { enrollmentStartAt: enrollableFrom } })
    expect(page.get('[data-testid="baseline-meta"]').text()).toBe('Enrollment 29 Sep 2026 to 10 Oct 2026 · Cutoff 10 Oct 2026, 00:00 UTC · Extracted 10 Oct 2026, 00:00 UTC')
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('Complete coverage')
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"] [data-testid="baseline-synthetic-chip"]').text()).toBe('Synthetic')
    expect(page.find('[data-testid="baseline-provenance-note"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-live"]').text()).toBe('The new report sealed and is now shown.')
  }, 180_000)

  it('sends an integer cutoff from the server clock when the browser clock runs ahead', async () => {
    const f = await seed({ learners: 5 })
    await f.sealed()
    token.iat = REPORT_NOW / 1000
    authRef('convexToken', { subject: VIEWER.subject, expiresAt: 4_000_000_000_000, issuedAt: REPORT_NOW })
    const page = await mountPage()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(REPORT_NOW + 60_000)
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.find('[data-testid="baseline-banner-building"]').exists(), true)
    expect(page.find('[data-testid="baseline-banner-notice"]').exists()).toBe(false)
    const runs = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportRuns').collect())
    const next = runs.find((run: { status: string }) => run.status === 'building')!
    expect(Number.isInteger(next.cutoff)).toBe(true)
    expect(next.cutoff).toBeGreaterThan(REPORT_NOW)
    expect(next.cutoff).toBeLessThan(REPORT_NOW + 60_000)
  }, 180_000)

  it('refreshes with the sealed range, keeps the sealed report visible while building, then shows the new report', async () => {
    const f = await seed({ learners: 5 })
    const first = await f.sealed()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
    vi.setSystemTime(REPORT_NOW + 60_000)
    const page = await mountPage(true, true)
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('−20.0 pp')
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.find('[data-testid="baseline-banner-building"]').exists(), true)
    const runs = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportRuns').collect())
    const next = runs.find((run: { _id: string }) => run._id !== first)!
    expect(next, JSON.stringify({ status: next.status, reason: next.reasonCode })).toMatchObject({ status: 'building', enrollmentStartAt: REPORT_START, enrollmentEndAt: REPORT_END, cutoff: REPORT_NOW + 60_000 })
    expect(await discover()).toMatchObject({ grants: [{ latestRun: { reportRunId: next._id, cutoff: REPORT_NOW + 60_000 } }] })
    expect(await discover()).not.toHaveProperty('grants.0.latestSealedRun')
    expect(page.get('[data-testid="baseline-banner-building"]').text()).toContain('stays unchanged until the new one seals')
    expect(page.get('[data-testid="baseline-live"]').text()).toContain('Building a new report')
    expect(page.get('[data-testid="baseline-tile-today-vlg-7"]').text()).toContain('−20.0 pp')
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()

    expect(await f.settle(next._id, true)).toMatchObject({ status: 'sealed' })
    await vi.advanceTimersByTimeAsync(15_000)
    await until(() => page.find('[data-testid="baseline-meta"]').exists() && page.get('[data-testid="baseline-meta"]').text().includes('00:01 UTC'), true)
    expect(page.find('[data-testid="baseline-banner-building"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-live"]').text()).toBe('The new report sealed and is now shown.')
    expect(page.get('[data-testid="baseline-meta"]').text()).toBe('Enrollment 30 Sep 2026 to 2 Oct 2026 · Cutoff 10 Oct 2026, 00:01 UTC · Extracted 10 Oct 2026, 00:01 UTC')
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeUndefined()
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await until(() => !!document.querySelector('[data-testid="baseline-export-json"]'), true)
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await until(() => created.length > 0, true)
    expect(JSON.parse(await created[0]!.text())).toMatchObject({ manifest: { reportRunId: next._id, query: { cutoff: REPORT_NOW + 60_000 } } })
    vi.restoreAllMocks()
  }, 180_000)

  it('rediscovers after a grant-scoped Refresh denial, stops showing results and reaches not found when no grant remains', async () => {
    const f = await seed({ learners: 5 })
    const runId = await f.sealed()
    const page = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await f.t.run((ctx: any) => ctx.db.patch(f.grantId!, { status: 'revoked', revokedAt: REPORT_NOW }))
    vi.setSystemTime(REPORT_NOW + 60_000)
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await until(() => page.get('[data-testid="baseline-report-page"]').attributes('data-report-status') === 'not_found')
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    await expect(f.viewer.mutation(api.learnV2MeasurementReports.exportReportPage, { version, reportRunId: runId, cursor: null })).rejects.toThrow('Learn access denied')
    expect(await discover()).toMatchObject({ grants: [] })
  }, 120_000)

  it('ends the report session when an export is refused after the grant was revoked, downloads nothing and reaches not found', async () => {
    const f = await seed({ learners: 5 })
    await f.sealed()
    const page = await mountPage()
    expect(page.get('[data-testid="baseline-report-page"]').attributes('data-report-status')).toBe('active')
    const created: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await f.t.run((ctx: any) => ctx.db.patch(f.grantId!, { status: 'revoked', revokedAt: REPORT_NOW }))
    await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
    await until(() => !!document.querySelector('[data-testid="baseline-export-json"]'))
    ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
    await until(() => page.get('[data-testid="baseline-report-page"]').attributes('data-report-status') === 'not_found')
    expect(page.find('[data-testid="baseline-matrix"]').exists()).toBe(false)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
    const audits = await f.t.run((ctx: any) => ctx.db.query('learnMeasurementReportAccessAudits').collect())
    expect(audits.map((row: { action: string }) => row.action)).toEqual(expect.arrayContaining(['manifest', 'page']))
    vi.restoreAllMocks()
  }, 120_000)
})
