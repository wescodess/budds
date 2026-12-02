import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, sealedManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'

type Session = { user: Ref<{ id: string } | null>, loggedIn: Ref<boolean>, ready: Ref<boolean> }
const auth = vi.hoisted(() => ({ session: null as unknown as Session, subject: null as string | null }))
const server = vi.hoisted(() => ({
  discover: (async () => null) as (principal: string | null) => Promise<unknown>,
  download: null as null | ((principal: string | null) => Promise<void>),
  calls: [] as { name: string, principal: string | null }[],
}))
vi.mock('~~/shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, reports: true } }
})
const showError = vi.fn()
const reloadApp = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
mockNuxtImport('reloadNuxtApp', () => (...args: unknown[]) => reloadApp(...args))
mockNuxtImport('useUserSession', () => () => {
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true) }
  return auth.session
})
mockNuxtImport('useConvex', () => () => ({
  getAuth: () => auth.subject ? { token: 'token', decoded: { sub: auth.subject } } : undefined,
  mutation: (reference: never) => {
    server.calls.push({ name: getFunctionName(reference), principal: auth.subject })
    return server.discover(auth.subject)
  },
}))
const FULL = admission('published', 'not_admitted', 'not_admitted')
const sealed = sealedManifest('run_sealed', { populationAdmission: FULL })
const pages = cellPages('run_sealed', SCENARIOS.complete())
mockNuxtImport('useConvexMutation', () => (reference: never) => ({
  error: ref(null), isLoading: ref(false),
  mutate: async (args: { cursor?: string | null }) => {
    const name = getFunctionName(reference)
    const principal = auth.subject
    server.calls.push({ name, principal })
    if (name.endsWith('readReportManifest')) return sealed
    const page = pages[args.cursor ? Number(args.cursor) / 8 : 0]!
    if (name.endsWith('readReportCells')) return page
    if (name.endsWith('downloadReportPage')) {
      await server.download?.(principal)
      return aggregatePage(sealed, page)
    }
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
const calls = (principal: string, suffix: string) => server.calls.filter(call => call.principal === principal && call.name.endsWith(suffix))

function session(id: string | null) {
  auth.session.user.value = id ? { id } : null
  auth.session.loggedIn.value = !!id
}
function signIn(id: string) {
  auth.subject = id
  session(id)
}
function signOut() {
  auth.subject = null
  session(null)
}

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
function exportSpies() {
  const created: Blob[] = []
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { created.push(blob as Blob); return 'blob:baseline' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  return { created, clicks }
}
async function startExport(page: Awaited<ReturnType<typeof mountPage>>['page']) {
  await page.get('[data-testid="baseline-export"]').trigger('keydown', { key: 'Enter' })
  await flushPromises()
  ;(document.querySelector('[data-testid="baseline-export-json"]') as HTMLElement).click()
  await flushPromises()
}

beforeEach(() => {
  if (!(useNuxtApp() as unknown as Record<string, unknown>).$convexAuthReady) {
    useNuxtApp().provide('convexAuthReady', ref(true))
    useNuxtApp().provide('convexAuthenticated', ref(true))
  }
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true) }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXTURE_NOW)
  server.calls.splice(0)
  server.download = null
  showError.mockClear()
  reloadApp.mockClear()
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  signOut()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('Baseline report discovery is bound to the confirmed Convex principal', () => {
  it('keeps a neutral shell and reads nothing until an authenticated identity is confirmed', async () => {
    server.discover = async () => grantFor()
    const { page } = await mountPage()
    expect(server.calls).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(true)
    expect(page.text()).not.toMatch(/baseline|report/i)
    await settle()
    expect(document.title).not.toMatch(/baseline/i)
    const user = nextUser()
    signIn(user)
    await settle()
    expect(calls(user, 'discoverReports')).not.toHaveLength(0)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    await settle()
    expect(document.title).toBe('Baseline report')
  })

  it('clears the grant and the report on sign-out and reads discovery again on sign-in', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)

    signOut()
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).not.toHaveBeenCalled()

    const before = calls(user, 'discoverReports').length
    signIn(user)
    await settle()
    expect(calls(user, 'discoverReports').length).toBe(before + 1)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('shows nothing under the new account while the Convex credential still belongs to the old one, then revalidates', async () => {
    const first = nextUser()
    const second = nextUser()
    server.discover = async principal => principal === first ? grantFor() : empty()
    signIn(first)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const before = server.calls.length

    session(second)
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(server.calls.slice(before)).toHaveLength(0)
    expect(reloadApp).toHaveBeenCalledWith({ persistState: false })
    expect(showError).not.toHaveBeenCalled()

    auth.subject = second
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(calls(second, 'discoverReports')).toHaveLength(1)
    expect(calls(second, 'readReportManifest')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('discards report reads when the Convex credential changes under the signed-in session', async () => {
    const first = nextUser()
    const other = nextUser()
    server.discover = async () => grantFor()
    signIn(first)
    const { page } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    auth.subject = other
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await settle()
    expect(calls(other, 'requestReport')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(reloadApp).toHaveBeenCalled()
  })

  it('discards a discovery response that arrives after the viewer changed', async () => {
    const first = nextUser()
    const second = nextUser()
    let release: (value: LearnV2ReportDiscovery) => void = () => {}
    server.discover = principal => principal === first ? new Promise(resolve => { release = resolve }) : Promise.resolve(empty())
    signIn(first)
    const { page, sidebar } = await mountPage()
    signIn(second)
    await settle()
    release(grantFor())
    await settle()
    expect(calls(first, 'readReportManifest')).toHaveLength(0)
    expect(calls(second, 'readReportManifest')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('discards a grant that has already expired when the response arrives', async () => {
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW)
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(calls(user, 'readReportManifest')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('drops an expired grant on resume and waits for replacement discovery before any 404', async () => {
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW + 60_000)
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const before = calls(user, 'discoverReports').length

    let release: (value: LearnV2ReportDiscovery) => void = () => {}
    server.discover = () => new Promise(resolve => { release = resolve })
    vi.setSystemTime(FIXTURE_NOW + 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(calls(user, 'discoverReports').length).toBe(before + 1)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).not.toHaveBeenCalled()

    release(empty())
    await settle()
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('keeps a current grant on resume without reading discovery again', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const { page } = await mountPage()
    const before = calls(user, 'discoverReports').length
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(calls(user, 'discoverReports').length).toBe(before)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
  })

  it('hides the report and reloads when the page is restored from the back/forward cache', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const { page } = await mountPage()
    const before = calls(user, 'discoverReports').length
    let release: (value: LearnV2ReportDiscovery) => void = () => {}
    server.discover = () => new Promise(resolve => { release = resolve })
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(reloadApp).toHaveBeenCalledWith({ persistState: false })
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(calls(user, 'discoverReports').length).toBe(before + 1)
    release(grantFor())
    await settle()
  })
})

describe('Baseline report exports stop when the viewer changes', () => {
  async function exportUntil(change: () => void) {
    const user = nextUser()
    server.discover = async principal => principal === user ? grantFor() : empty()
    signIn(user)
    const { page } = await mountPage()
    const { created, clicks } = exportSpies()
    let release: () => void = () => {}
    server.download = () => new Promise(resolve => { release = resolve })
    await startExport(page)
    expect(calls(user, 'downloadReportPage')).toHaveLength(1)
    change()
    await settle()
    release()
    await settle()
    expect(calls(user, 'downloadReportPage')).toHaveLength(1)
    expect(created).toHaveLength(0)
    expect(clicks).not.toHaveBeenCalled()
  }

  it('downloads nothing when the viewer signs out mid-export', async () => {
    await exportUntil(signOut)
  })

  it('downloads nothing when the session switches to another account mid-export', async () => {
    await exportUntil(() => session(nextUser()))
  })
})
