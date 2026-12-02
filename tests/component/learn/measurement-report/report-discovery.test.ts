import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { FIXTURE_NOW, SCENARIOS, admission, cellPages, discovery, sealedManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'

const auth = vi.hoisted(() => ({ identity: null as unknown as Ref<string | null> }))
const server = vi.hoisted(() => ({
  discover: (async () => null) as (identity: string | null) => Promise<unknown>,
  calls: [] as { name: string, identity: string | null, args: unknown }[],
}))
vi.mock('~~/shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, reports: true } }
})
vi.mock('~/components/learn/measurement-report/useReportViewer', async () => {
  const { computed, ref } = await import('vue')
  auth.identity = ref<string | null>(null)
  return { useReportViewer: () => ({ identity: computed(() => auth.identity.value) }) }
})
const showError = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
mockNuxtImport('useConvex', () => () => ({
  mutation: (reference: never) => {
    server.calls.push({ name: getFunctionName(reference), identity: auth.identity.value, args: null })
    return server.discover(auth.identity.value)
  },
}))
const FULL = admission('published', 'not_admitted', 'not_admitted')
const sealed = sealedManifest('run_sealed', { populationAdmission: FULL })
mockNuxtImport('useConvexMutation', () => (reference: never) => ({
  error: ref(null), isLoading: ref(false),
  mutate: async (args: { reportRunId: string, cursor?: string | null }) => {
    const name = getFunctionName(reference)
    server.calls.push({ name, identity: auth.identity.value, args })
    if (name.endsWith('readReportManifest')) return sealed
    if (name.endsWith('readReportCells')) return cellPages('run_sealed', SCENARIOS.complete())[args.cursor ? Number(args.cursor) / 8 : 0]
    throw new Error(`Unexpected ${name}`)
  },
}))

const DAY = 86_400_000
let users = 0
const nextUser = () => `user-${++users}`
const grantFor = (expiresAt = FIXTURE_NOW + 30 * DAY): LearnV2ReportDiscovery => {
  const found = discovery({ reportRunId: 'run_sealed' })
  return { ...found, grants: found.grants.map(grant => ({ ...grant, expiresAt })) }
}
const empty = (): LearnV2ReportDiscovery => ({ ...discovery(), grants: [] })
const reads = (identity: string) => server.calls.filter(call => call.identity === identity && call.name.endsWith('readReportManifest'))
const discovers = (identity: string) => server.calls.filter(call => call.identity === identity && call.name.endsWith('discoverReports'))

const mounted: { unmount: () => void }[] = []
async function mountPage() {
  const Page = await import('~/pages/app/learn/internal/baseline-report.vue')
  const page = await mountSuspended(Page.default, { attachTo: document.body })
  const sidebar = await mountSuspended(defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) }))
  mounted.push(page, sidebar)
  await flushPromises()
  return { page, sidebar }
}
async function settle() {
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXTURE_NOW)
  server.calls.splice(0)
  showError.mockClear()
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  auth.identity.value = null
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('Baseline report discovery is bound to the signed-in viewer', () => {
  it('waits for an authenticated identity before reading discovery', async () => {
    server.discover = async () => grantFor()
    const { page } = await mountPage()
    expect(server.calls).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(true)
    const user = nextUser()
    auth.identity.value = user
    await settle()
    expect(discovers(user)).not.toHaveLength(0)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('clears the grant and the report on sign-out and reads discovery again on sign-in', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    auth.identity.value = user
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)

    auth.identity.value = null
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).not.toHaveBeenCalled()

    const before = discovers(user).length
    auth.identity.value = user
    await settle()
    expect(discovers(user).length).toBe(before + 1)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('never shows the previous viewer’s grant or report after a switch to another user', async () => {
    const first = nextUser()
    const second = nextUser()
    server.discover = async identity => identity === first ? grantFor() : empty()
    auth.identity.value = first
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)

    auth.identity.value = second
    await settle()
    expect(discovers(second)).toHaveLength(1)
    expect(reads(second)).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('discards a discovery response that arrives after the viewer changed', async () => {
    const first = nextUser()
    const second = nextUser()
    let release: (value: LearnV2ReportDiscovery) => void = () => {}
    server.discover = identity => identity === first ? new Promise(resolve => { release = resolve }) : Promise.resolve(empty())
    auth.identity.value = first
    const { page, sidebar } = await mountPage()
    auth.identity.value = second
    await settle()
    release(grantFor())
    await settle()
    expect(reads(first)).toHaveLength(0)
    expect(reads(second)).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('discards a grant that has already expired when the response arrives', async () => {
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW)
    auth.identity.value = user
    const { page, sidebar } = await mountPage()
    expect(reads(user)).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('drops an expired grant and its report when the page resumes, then reads discovery again', async () => {
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW + 60_000)
    auth.identity.value = user
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const before = discovers(user).length

    server.discover = async () => empty()
    vi.setSystemTime(FIXTURE_NOW + 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(discovers(user).length).toBe(before + 1)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('keeps a current grant on resume without reading discovery again', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    auth.identity.value = user
    const { page } = await mountPage()
    const before = discovers(user).length
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(discovers(user).length).toBe(before)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })
})
