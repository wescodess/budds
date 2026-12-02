import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, isRef, nextTick, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, sealedManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'
import type { ConvexTokenClaims } from '~/utils/convex-token'

type Session = { user: Ref<{ id: string } | null>, loggedIn: Ref<boolean>, ready: Ref<boolean>, fetchSession: () => Promise<void> }
const auth = vi.hoisted(() => ({
  session: null as unknown as Session,
  installed: null as { subject: string, expiresAt: number } | null,
  get subject() { return this.installed?.subject ?? null },
}))
const server = vi.hoisted(() => ({
  discover: (async () => null) as (principal: string | null) => Promise<unknown>,
  download: null as null | ((principal: string | null) => Promise<void>),
  fetchSession: null as null | (() => Promise<void>),
  deny: false,
  calls: [] as { name: string, principal: string | null }[],
}))
const jwt = (claims: { subject: string, expiresAt: number }) =>
  ['header', btoa(JSON.stringify({ sub: claims.subject, exp: claims.expiresAt / 1000 })).replace(/=+$/, ''), 'signature'].join('.')
vi.mock('~~/shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, reports: true } }
})
const showError = vi.fn()
mockNuxtImport('showError', () => (...args: unknown[]) => showError(...args))
mockNuxtImport('useUserSession', () => () => {
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true), fetchSession: () => server.fetchSession?.() ?? Promise.resolve() }
  return auth.session
})
mockNuxtImport('useConvex', () => () => ({
  getAuth: () => auth.installed ? { token: jwt(auth.installed), decoded: { sub: auth.installed.subject } } : undefined,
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
    if (server.deny) throw new Error('Learn access denied')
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
const TOKEN_LIFETIME = 3_600_000
let users = 0
const nextUser = () => `user-${++users}`
const grantFor = (expiresAt = FIXTURE_NOW + 30 * DAY): LearnV2ReportDiscovery => {
  const found = discovery({ reportRunId: 'run_sealed' })
  return { ...found, grants: found.grants.map(grant => ({ ...grant, expiresAt })) }
}
const empty = (): LearnV2ReportDiscovery => ({ ...discovery(), grants: [] })
const calls = (principal: string, suffix: string) => server.calls.filter(call => call.principal === principal && call.name.endsWith(suffix))

function authRef<T>(key: string, value: T): Ref<T> {
  const app = useNuxtApp() as unknown as Record<string, unknown>
  const existing = app[`$${key}`]
  if (isRef(existing)) {
    existing.value = value
    return existing as Ref<T>
  }
  const created = ref(value) as Ref<T>
  useNuxtApp().provide(key, created)
  return created
}
const convex = { token: null as unknown as Ref<ConvexTokenClaims | null>, authenticated: null as unknown as Ref<boolean>, ready: null as unknown as Ref<boolean> }
function install(subject: string | null, expiresAt = Date.now() + TOKEN_LIFETIME) {
  auth.installed = subject ? { subject, expiresAt: Math.floor(expiresAt / 1000) * 1000 } : null
  return auth.installed
}
function token(subject: string | null, expiresAt?: number) {
  convex.token.value = install(subject, expiresAt)
}
function session(id: string | null) {
  auth.session.user.value = id ? { id } : null
  auth.session.loggedIn.value = !!id
}
function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
function signIn(id: string) {
  token(id)
  session(id)
}
function signOut() {
  token(null)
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
const status = (page: Awaited<ReturnType<typeof mountPage>>['page']) => page.get('[data-testid="baseline-report-page"]').attributes('data-report-status')

beforeEach(() => {
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true), fetchSession: () => server.fetchSession?.() ?? Promise.resolve() }
  convex.ready = authRef('convexAuthReady', true)
  convex.authenticated = authRef('convexAuthenticated', true)
  convex.token = authRef<ConvexTokenClaims | null>('convexToken', null)
  useState('learn-report-denied-account').value = null
  server.fetchSession = null
  server.deny = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(FIXTURE_NOW)
  server.calls.splice(0)
  server.download = null
  showError.mockClear()
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  signOut()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('Baseline report sessions follow the confirmed Convex principal', () => {
  it('keeps a neutral shell and reads nothing until an authenticated identity is confirmed', async () => {
    server.discover = async () => grantFor()
    const { page, sidebar } = await mountPage()
    expect(server.calls).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(true)
    expect(page.text()).not.toMatch(/baseline|report/i)
    await settle()
    expect(document.title).toBe('Budds')
    const user = nextUser()
    signIn(user)
    await settle()
    expect(calls(user, 'discoverReports')).toHaveLength(2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    await settle()
    expect(document.title).toBe('Baseline report')
  })

  it('waits while Convex is authenticated for a different subject than the session user', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    token(nextUser())
    session(user)
    const { page } = await mountPage()
    expect(server.calls).toHaveLength(0)
    expect(status(page)).toBe('waiting')
  })

  it('ends the session on sign-out and starts a fresh one on sign-in', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)

    signOut()
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).not.toHaveBeenCalled()

    const before = calls(user, 'discoverReports').length
    signIn(user)
    await settle()
    expect(calls(user, 'discoverReports').length).toBe(before + 2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('shows nothing under the new account while the Convex credential still belongs to the old one, then confirms afresh', async () => {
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
    expect(showError).not.toHaveBeenCalled()

    token(second)
    await settle()
    expect(calls(second, 'discoverReports')).toHaveLength(2)
    expect(calls(second, 'readReportManifest')).toHaveLength(0)
    expect(status(page)).toBe('not_found')
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('ends the session when the Convex token subject changes under the signed-in user', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const before = server.calls.length
    token(nextUser())
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(status(page)).toBe('waiting')
    expect(server.calls.slice(before)).toHaveLength(0)
  })

  it('discards a discovery response that arrives after the viewer changed', async () => {
    const first = nextUser()
    const second = nextUser()
    const releases: ((value: LearnV2ReportDiscovery) => void)[] = []
    server.discover = principal => principal === first ? new Promise(resolve => { releases.push(resolve) }) : Promise.resolve(empty())
    signIn(first)
    const { page, sidebar } = await mountPage()
    signIn(second)
    await settle()
    for (const release of releases) release(grantFor())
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

  it('ends the session at grant expiry and raises no 404 until replacement discovery settles', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW + 60_000)
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)

    const releases: ((value: LearnV2ReportDiscovery) => void)[] = []
    server.discover = () => new Promise(resolve => { releases.push(resolve) })
    await vi.advanceTimersByTimeAsync(60_000)
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(releases.length).toBeGreaterThan(0)
    expect(showError).not.toHaveBeenCalled()

    for (const release of releases) release(empty())
    await settle()
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('ends the session on a back/forward cache restore and confirms a new one', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const { page } = await mountPage()
    const before = calls(user, 'discoverReports').length
    const releases: ((value: LearnV2ReportDiscovery) => void)[] = []
    server.discover = () => new Promise(resolve => { releases.push(resolve) })
    window.dispatchEvent(new Event('pagehide'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(calls(user, 'discoverReports').length).toBe(before + 2)
    for (const release of releases) release(grantFor())
    await settle()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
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

describe('Convex token claims', () => {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  it('reads the subject and expiry of a token without trusting anything else', async () => {
    const { convexTokenClaims } = await import('~/utils/convex-token')
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1', exp: 1_800_000_000 })}.s`)).toEqual({ subject: 'user-1', expiresAt: 1_800_000_000_000 })
    expect(convexTokenClaims(`h.${encode({ sub: '', exp: 1 })}.s`)).toBeNull()
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1' })}.s`)).toBeNull()
    expect(convexTokenClaims('not-a-token')).toBeNull()
  })

  it.each([
    ['two segments', `h.${encode({ sub: 'user-1', exp: 1_800_000_000 })}`],
    ['four segments', `h.${encode({ sub: 'user-1', exp: 1_800_000_000 })}.s.x`],
    ['an empty header', `.${encode({ sub: 'user-1', exp: 1_800_000_000 })}.s`],
    ['an empty signature', `h.${encode({ sub: 'user-1', exp: 1_800_000_000 })}.`],
    ['a zero expiry', `h.${encode({ sub: 'user-1', exp: 0 })}.s`],
    ['a negative expiry', `h.${encode({ sub: 'user-1', exp: -5 })}.s`],
    ['a string expiry', `h.${encode({ sub: 'user-1', exp: '1800000000' })}.s`],
    ['an overflowing expiry', `h.${encode({ sub: 'user-1', exp: 1e308 })}.s`],
    ['a non-JSON payload', 'h.bm90LWpzb24.s'],
    ['no token', null],
  ] as const)('fails closed on %s', async (_name, value) => {
    const { convexTokenClaims } = await import('~/utils/convex-token')
    expect(convexTokenClaims(value)).toBeNull()
  })
})

describe('Baseline report restore from the back/forward cache', () => {
  async function cachedThenSwitched() {
    const first = nextUser()
    const second = nextUser()
    server.discover = async principal => principal === first ? grantFor() : empty()
    signIn(first)
    const { page, sidebar } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    const before = server.calls.length
    return { first, second, page, sidebar, before }
  }
  const reads = (from: number) => server.calls.slice(from).filter(call => !call.name.endsWith('discoverReports'))

  it('never reopens the page when the refetched session names another account than the installed token', async () => {
    const { second, page, sidebar, before } = await cachedThenSwitched()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const network = deferred()
    const fetchSession = vi.fn(() => network.promise.then(() => session(second)))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(status(page)).toBe('waiting')
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(reads(before)).toHaveLength(0)

    network.resolve()
    await settle()
    expect(status(page)).toBe('waiting')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    await settle()
    expect(status(page)).toBe('unconfirmed')
    expect(page.get('[data-testid="baseline-banner-unconfirmed"]').text()).toBe('Couldn’t confirm your sign-inCheck your connection, then try again.')
    expect(page.text()).not.toMatch(/baseline|report/i)
    expect(fetchSession).toHaveBeenCalledTimes(5)
    expect(reads(before)).toHaveLength(0)
  })

  it('keeps the neutral shell while offline and reopens once confirmation succeeds online', async () => {
    const { first, page, before } = await cachedThenSwitched()
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const fetchSession = vi.fn(async () => session(first))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(fetchSession).not.toHaveBeenCalled()
    expect(status(page)).toBe('waiting')
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(true)
    expect(reads(before)).toHaveLength(0)

    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await settle()
    online.mockRestore()
    expect(fetchSession).toHaveBeenCalledTimes(1)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })
})

describe('Baseline report authority follows the installed Convex credential', () => {
  it('ends the session when a refresh installs a token for another subject before claims are republished', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    const other = nextUser()
    signIn(user)
    const { page } = await mountPage()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    const before = server.calls.length
    install(other)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(server.calls.slice(before)).toHaveLength(0)
  })

  it('ends the session when the installed token for the same subject has already expired', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page } = await mountPage()
    install(user, FIXTURE_NOW - 1_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
  })

  it('keeps the session when the installed token for the same subject has a later expiry', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page } = await mountPage()
    install(user, FIXTURE_NOW + 2 * TOKEN_LIFETIME)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })
})

describe('Baseline report denial is shared and keyed to the account', () => {
  it('hides the sidebar link as soon as the page receives an audited denial', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    server.deny = true
    const { page, sidebar } = await mountPage()
    expect(status(page)).toBe('denied')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('keeps the denial through a Convex credential drop for the same account and clears it for another account', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    server.deny = true
    const { page, sidebar } = await mountPage()
    expect(status(page)).toBe('denied')
    const before = server.calls.length

    convex.authenticated.value = false
    await settle()
    convex.authenticated.value = true
    await settle()
    expect(status(page)).toBe('denied')
    expect(server.calls.slice(before)).toHaveLength(0)

    server.deny = false
    signIn(nextUser())
    await settle()
    expect(status(page)).toBe('active')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
  })
})

describe('Baseline report restore coordination', () => {
  async function restoredPage() {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const mountedPage = await mountPage()
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    return { user, ...mountedPage }
  }

  it('waits for the account to finish Convex readiness before reopening', async () => {
    const { user, page } = await restoredPage()
    server.fetchSession = async () => {
      convex.ready.value = false
      session(user)
    }
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(status(page)).toBe('waiting')
    convex.ready.value = true
    await settle()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('retries a transient restore failure while online', async () => {
    const { user, page } = await restoredPage()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const fetchSession = vi.fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockImplementation(async () => session(user))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(1)
    expect(status(page)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('bounds a hung confirmation, then offers a retry that reopens the page', async () => {
    const { user, page } = await restoredPage()
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(FIXTURE_NOW)
    const fetchSession = vi.fn(() => new Promise<void>(() => {}))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    for (const wait of [20_000, 1_000, 20_000, 2_000, 20_000, 4_000, 20_000, 8_000]) {
      expect(status(page)).toBe('waiting')
      await vi.advanceTimersByTimeAsync(wait)
    }
    expect(status(page)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(20_000)
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(5)
    expect(status(page)).toBe('unconfirmed')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetchSession).toHaveBeenCalledTimes(5)

    server.fetchSession = async () => session(user)
    await page.get('[data-testid="baseline-unconfirmed-retry"]').trigger('click')
    await settle()
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('runs one confirmation at a time for the page and never runs auth work from the sidebar', async () => {
    const { user, page, sidebar } = await restoredPage()
    const network = deferred()
    const fetchSession = vi.fn(() => network.promise.then(() => session(user)))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pageshow'))
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(1)
    network.resolve()
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(1)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
  })

  it('lets the sidebar alone hide on pagehide and come back through ordinary discovery', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const fetchSession = vi.fn(async () => {})
    server.fetchSession = fetchSession
    const sidebar = await mountSuspended(defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) }))
    mounted.push(sidebar)
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    const before = calls(user, 'discoverReports').length
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    expect(calls(user, 'discoverReports').length).toBe(before + 1)
    expect(fetchSession).not.toHaveBeenCalled()
  })

  it('drops a confirmation superseded by another pagehide', async () => {
    const { user, page } = await restoredPage()
    const network = deferred()
    const fetchSession = vi.fn(() => network.promise.then(() => session(user)))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    window.dispatchEvent(new Event('pagehide'))
    network.resolve()
    await settle()
    expect(status(page)).toBe('waiting')
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
  })

  it('stops confirming once the page unmounts mid-restore', async () => {
    const { user } = await restoredPage()
    const network = deferred()
    const fetchSession = vi.fn(() => network.promise.then(() => session(user)))
    server.fetchSession = fetchSession
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    const before = server.calls.length
    network.resolve()
    await settle()
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(fetchSession).toHaveBeenCalledTimes(1)
    expect(server.calls.slice(before)).toHaveLength(0)
  })
})
