import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ConvexError } from 'convex/values'
import { defineComponent, h, isRef, nextTick, ref, type Ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { getFunctionName } from 'convex/server'
import type { LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import { FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, noGrantView, reportView, sealedManifest } from '~~/tests/fixtures/learn-v2-baseline-dashboard'
import { SidebarProvider } from '~/components/ui/sidebar'
import SidebarItem from '~/components/learn/measurement-report/SidebarItem.vue'
import { HANDSHAKE_MS } from '~/components/learn/measurement-report/useReportViewer'
import type { ConvexTokenClaims } from '~/utils/convex-token'

type Session = { user: Ref<{ id: string } | null>, loggedIn: Ref<boolean>, ready: Ref<boolean>, fetchSession: Mock<(options?: { force?: boolean }) => Promise<void>> }
const auth = vi.hoisted(() => ({
  session: null as unknown as Session,
  installed: null as { subject: string, expiresAt: number } | null,
  get subject() { return this.installed?.subject ?? null },
}))
const server = vi.hoisted(() => ({
  discover: (async () => null) as (principal: string | null) => Promise<unknown>,
  download: null as null | ((principal: string | null) => Promise<void>),
  deny: false,
  denyCode: 'report_access_denied',
  denyDiscovery: false,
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
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true), fetchSession: vi.fn(async () => {}) }
  return auth.session
})
const FULL = admission('published', 'not_admitted', 'not_admitted')
const sealed = sealedManifest('run_sealed', { populationAdmission: FULL })
const pages = cellPages('run_sealed', SCENARIOS.complete())
const refusal = (code: string) => Object.assign(new ConvexError({ code, message: 'redacted' }), { message: 'Server Error' })
async function view(principal: string | null, args: { refresh?: string }) {
  if (server.denyDiscovery) throw refusal('report_access_denied')
  const found = await server.discover(principal) as LearnV2ReportDiscovery
  const now = found.serverTime ?? Date.now()
  const grant = found.status === 'available' ? found.grants.find(entry => entry.expiresAt > now) : undefined
  if (!grant) return noGrantView(now)
  return reportView({ now, expiresAt: grant.expiresAt, enrollableFrom: grant.enrollableFrom, request: args.refresh ?? null, inline: 8,
    ...(grant.latestRun ? { target: { id: grant.latestRun.reportRunId, status: 'sealed' as const }, seal: { manifest: sealed, cells: SCENARIOS.complete() } } : {}) })
}
async function report(name: string, principal: string | null, args: { cursor?: string | null }) {
  if (server.deny) throw refusal(server.denyCode)
  const page = pages[args.cursor ? Number(args.cursor) / 8 : 0]!
  if (name.endsWith('readReportCells')) return page
  if (name.endsWith('downloadReportPage')) {
    await server.download?.(principal)
    return aggregatePage(sealed, page)
  }
  throw new Error(`Unexpected ${name}`)
}
mockNuxtImport('useConvex', () => () => ({
  getAuth: () => auth.installed ? { token: jwt(auth.installed), decoded: { sub: auth.installed.subject } } : undefined,
  mutation: async (reference: never, args: { cursor?: string | null, refresh?: string }) => {
    const name = getFunctionName(reference)
    const principal = auth.subject
    server.calls.push({ name, principal })
    if (name.endsWith('readReportView')) return view(principal, args)
    if (name.endsWith('discoverReports') && server.denyDiscovery) throw refusal('report_access_denied')
    return name.endsWith('discoverReports') ? server.discover(principal) : report(name, principal, args)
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
const discoveries = (principal: string) => server.calls.filter(call => call.principal === principal && /(discoverReports|readReportView)$/.test(call.name))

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
  auth.session ??= { user: ref(null), loggedIn: ref(false), ready: ref(true), fetchSession: vi.fn(async () => {}) }
  auth.session.fetchSession.mockClear()
  convex.ready = authRef('convexAuthReady', true)
  convex.authenticated = authRef('convexAuthenticated', true)
  convex.token = authRef<ConvexTokenClaims | null>('convexToken', null)
  useState('learn-report-denied-account').value = null
  server.deny = false
  server.denyCode = 'report_access_denied'
  server.denyDiscovery = false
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
    expect(discoveries(user)).toHaveLength(2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    await settle()
    expect(document.title).toBe('Baseline report')
  })

  it('regression: renders the no-grant 404 exactly like the 404 for an unknown route', async () => {
    server.discover = async () => empty()
    const user = nextUser()
    signIn(user)
    await mountPage()
    const reported = showError.mock.calls.at(-1)![0] as { statusCode: number, data: { path: string } }
    expect(reported.statusCode).toBe(404)
    const router = readFileSync(resolve('node_modules/nuxt/dist/pages/runtime/plugins/router.js'), 'utf8')
    expect(router).toContain('statusText: `Page not found: ${to.fullPath}`')
    expect(router).toContain('data: { path: to.fullPath }')
    const path = '/app/does-not-exist'
    const unknown = createError({ status: 404, fatal: false, statusText: `Page not found: ${path}`, data: { path } }) as unknown as { statusCode: number, data: { path: string } }
    const ErrorPage = (await import('#app/components/nuxt-error-page.vue')).default
    const render = async (error: { data: { path: string } }) => {
      const wrapper = await mountSuspended(ErrorPage, { props: { error } })
      await settle()
      await new Promise(resolve => setTimeout(resolve, 0))
      await settle()
      const named = `Page not found: ${error.data.path}`
      const html = wrapper.html().replaceAll(named, 'Page not found: <path>')
      const title = document.title.replaceAll(named, 'Page not found: <path>')
      wrapper.unmount()
      await settle()
      return { html, title }
    }
    const expected = await render(unknown)
    const actual = await render(reported)
    expect(expected.html).toContain('404')
    expect(expected.title).toBe('404 - Page not found: <path> | Nuxt')
    expect(actual).toEqual(expected)
  })

  it('regression: keeps a learner with no grant on the neutral shell when the first discovery and its retry fail', async () => {
    server.discover = async () => { throw new Error('network') }
    const user = nextUser()
    signIn(user)
    const { page, sidebar } = await mountPage()
    const neutral = () => {
      expect(status(page)).toBe('failed')
      expect(page.text()).not.toMatch(/baseline|report/i)
      expect(document.title).toBe('Budds')
      expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
      expect(page.find('[data-testid="baseline-discovery-retry"]').exists()).toBe(true)
    }
    await settle()
    neutral()
    await page.get('[data-testid="baseline-discovery-retry"]').trigger('click')
    await settle()
    neutral()
    expect(discoveries(user).length).toBeGreaterThanOrEqual(2)
    server.discover = async () => empty()
    await page.get('[data-testid="baseline-discovery-retry"]').trigger('click')
    await settle()
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('regression: offers Reload in the neutral shell when the Convex token fetch failed for a signed-in account, after connectivity returns', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    session(user)
    convex.authenticated.value = false
    convex.token.value = null
    convex.ready.value = true
    const { page } = await mountPage()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    window.dispatchEvent(new Event('online'))
    await settle()
    expect(status(page)).toBe('auth_failed')
    expect(page.find('[aria-busy="true"]').exists()).toBe(false)
    expect(page.text()).not.toMatch(/baseline|report/i)
    await page.get('[data-testid="baseline-auth-reload"]').trigger('click')
    expect(reload).toHaveBeenCalledTimes(1)
    expect(discoveries(user)).toHaveLength(0)
  })

  it('regression: offers Reload when the Convex sign-in handshake never completes for an installed credential', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    convex.authenticated.value = false
    convex.ready.value = false
    const { page } = await mountPage()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    session(user)
    install(user)
    await settle()
    expect(status(page)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS - 1)
    await settle()
    expect(status(page)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(status(page)).toBe('auth_failed')
    expect(page.find('[data-testid="baseline-auth-reload"]').exists()).toBe(true)
    expect(discoveries(user)).toHaveLength(0)
    token(user)
    convex.ready.value = true
    convex.authenticated.value = true
    await settle()
    expect(status(page)).not.toBe('auth_failed')
    vi.useRealTimers()
  })

  it('regression: an account switch during a stalled handshake gives the new account the full wait', async () => {
    server.discover = async () => grantFor()
    const first = nextUser()
    convex.authenticated.value = false
    convex.ready.value = false
    const { page } = await mountPage()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    session(first)
    install(first)
    await settle()
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS - 1_000)
    await settle()
    expect(status(page)).toBe('waiting')
    const second = nextUser()
    session(second)
    install(second)
    await settle()
    await vi.advanceTimersByTimeAsync(2_000)
    await settle()
    expect(status(page)).toBe('waiting')
    await vi.advanceTimersByTimeAsync(HANDSHAKE_MS)
    await settle()
    expect(status(page)).toBe('auth_failed')
    vi.useRealTimers()
  })

  it('regression: a refused Refresh hides the report and its sidebar link until discovery confirms a grant', async () => {
    const user = nextUser()
    session(user)
    token(user)
    server.discover = async () => grantFor()
    const { page, sidebar } = await mountPage()
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    const releases: ((value: unknown) => void)[] = []
    server.discover = () => new Promise((resolve) => { releases.push(resolve) })
    server.deny = true
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    server.deny = false
    const renewed = grantFor()
    server.discover = async () => ({ ...renewed, grants: renewed.grants.map(grant => ({ ...grant, viewerGrantId: 'grant_renewed' as never })) })
    const answer = await server.discover(user)
    for (const release of releases) release(answer)
    await settle()
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
  })

  it.each(['report_access_denied', 'report_account_deletion', 'report_unauthenticated'])('regression: a %s refusal from Download hides the sidebar link through the shared gate', async (code) => {
    const user = nextUser()
    signIn(user)
    server.discover = async () => grantFor()
    const { page, sidebar } = await mountPage()
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    exportSpies()
    server.discover = () => new Promise(() => {})
    server.denyCode = code
    server.deny = true
    await startExport(page)
    await settle()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    if (code === 'report_access_denied') expect(auth.session.fetchSession).not.toHaveBeenCalled()
    else expect(auth.session.fetchSession).toHaveBeenCalledWith({ force: true })
  })

  it('regression: after a refusal, leaving the dashboard and a re-grant, a fresh sidebar discovery reopens the link', async () => {
    const user = nextUser()
    signIn(user)
    server.discover = async () => grantFor()
    const { page, sidebar } = await mountPage()
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    server.discover = async () => empty()
    server.deny = true
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await settle()
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    page.unmount()
    mounted.splice(mounted.indexOf(page), 1)
    server.deny = false
    server.discover = async () => grantFor()
    const before = discoveries(user).length
    const reads = calls(user, 'readReportView').length
    token(user, Date.now() + 2 * TOKEN_LIFETIME)
    await settle()
    await settle()
    expect(discoveries(user).length).toBeGreaterThan(before)
    expect(calls(user, 'readReportView')).toHaveLength(reads)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
  })

  it.each(['report_account_deletion', 'report_unauthenticated'])('regression: a %s refusal from a superseded renewal discovery still hides the report and the sidebar link', async (code) => {
    const user = nextUser()
    signIn(user)
    server.discover = async () => grantFor()
    const { page, sidebar } = await mountPage()
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(true)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    const held: { reject: (error: unknown) => void }[] = []
    server.discover = () => new Promise((_resolve, reject) => { held.push({ reject }) })
    token(user, Date.now() + 2 * TOKEN_LIFETIME)
    await settle()
    token(user, Date.now() + 3 * TOKEN_LIFETIME)
    await settle()
    expect(held.length).toBeGreaterThanOrEqual(2)
    held[0]!.reject(Object.assign(new ConvexError({ code, message: 'redacted' }), { message: 'Server Error' }))
    await settle()
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(auth.session.fetchSession).toHaveBeenCalledWith({ force: true })
  })

  it('regression: a sidebar discovery started before a refusal never clears it, even when its response arrives during recovery', async () => {
    const user = nextUser()
    signIn(user)
    const listed = (): LearnV2ReportDiscovery => ({ ...discovery(), grants: discovery().grants.map(grant => ({ ...grant, expiresAt: FIXTURE_NOW + 30 * DAY })) })
    let stale: ((value: unknown) => void) | null = null
    let started = 0
    server.discover = () => ++started === 2 ? new Promise((resolve) => { stale = resolve }) : Promise.resolve(listed())
    const { page, sidebar } = await mountPage()
    await settle()
    expect(stale).not.toBeNull()
    expect(page.find('[data-testid="baseline-refresh"]').attributes('disabled')).toBeUndefined()
    let recovery: (value: unknown) => void = () => {}
    server.discover = () => new Promise((resolve) => { recovery = resolve })
    server.deny = true
    await page.get('[data-testid="baseline-refresh"]').trigger('click')
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    stale!(listed())
    await settle()
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(false)
    recovery(empty())
    await settle()
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(page.find('[data-testid="baseline-heading"]').exists()).toBe(false)
  })

  it('regression: runs discovery once a rotated token is installed after the profile write left Convex unauthenticated', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    session(user)
    convex.authenticated.value = false
    convex.token.value = null
    convex.ready.value = true
    const { page } = await mountPage()
    expect(status(page)).toBe('auth_failed')
    expect(discoveries(user)).toHaveLength(0)
    install(user)
    window.dispatchEvent(new Event('online'))
    await settle()
    await settle()
    expect(discoveries(user)).toHaveLength(2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('regression: runs discovery with a matching installed credential while the profile write is still pending', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    session(user)
    token(user)
    convex.authenticated.value = true
    convex.ready.value = false
    const { page } = await mountPage()
    await settle()
    expect(discoveries(user).length).toBeGreaterThan(0)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('shows the mismatch state while Convex is authenticated for a different subject than the session user', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    token(nextUser())
    session(user)
    const { page } = await mountPage()
    expect(server.calls).toHaveLength(0)
    expect(status(page)).toBe('mismatch')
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

    const before = discoveries(user).length
    signIn(user)
    await settle()
    expect(discoveries(user).length).toBe(before + 2)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
  })

  it('shows the mismatch state under the new account while the Convex credential still belongs to the old one, then reopens', async () => {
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
    expect(status(page)).toBe('mismatch')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(server.calls.slice(before)).toHaveLength(0)
    expect(showError).not.toHaveBeenCalled()

    token(second)
    await settle()
    expect(discoveries(second)).toHaveLength(2)
    expect(calls(second, 'readReportCells')).toHaveLength(0)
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
    expect(status(page)).toBe('mismatch')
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
    expect(calls(first, 'readReportCells')).toHaveLength(0)
    expect(calls(second, 'readReportCells')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('discards a grant that has already expired when the response arrives', async () => {
    const user = nextUser()
    server.discover = async () => grantFor(FIXTURE_NOW)
    signIn(user)
    const { page, sidebar } = await mountPage()
    expect(calls(user, 'readReportCells')).toHaveLength(0)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('ends the session at grant expiry and raises no 404 until replacement discovery settles', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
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

  it('wipes the report on pagehide and reloads the page on a back/forward cache restore', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const { page } = await mountPage()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    const before = server.calls.length
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(page.find('[data-testid="baseline-report"]').exists()).toBe(false)
    expect(server.calls.slice(before).filter(call => !call.name.endsWith('discoverReports'))).toHaveLength(0)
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
  it('reads the subject, expiry and issue time of a token without trusting anything else', async () => {
    const { convexTokenClaims } = await import('~/utils/convex-token')
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1', exp: 1_800_000_000 })}.s`)).toEqual({ subject: 'user-1', expiresAt: 1_800_000_000_000, issuedAt: null })
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1', exp: 1_800_000_000, iat: 1_799_999_100 })}.s`))
      .toEqual({ subject: 'user-1', expiresAt: 1_800_000_000_000, issuedAt: 1_799_999_100_000 })
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1', exp: 1_800_000_000, iat: 1_800_000_001 })}.s`)?.issuedAt).toBeNull()
    expect(convexTokenClaims(`h.${encode({ sub: 'user-1', exp: 1_800_000_000, iat: '1799999100' })}.s`)?.issuedAt).toBeNull()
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

describe('Baseline report account mismatch', () => {
  it('shows a neutral recovery state on entry when the session user and installed token disagree', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    token(nextUser())
    session(user)
    const { page, sidebar } = await mountPage()
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    expect(status(page)).toBe('mismatch')
    expect(page.get('[data-testid="baseline-banner-mismatch"]').text()).toBe('Your sign-in changedReload the page to continue.')
    expect(page.text()).not.toMatch(/baseline|report/i)
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(server.calls).toHaveLength(0)
    expect(showError).not.toHaveBeenCalled()
    await page.get('[data-testid="baseline-mismatch-reload"]').trigger('click')
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('lets the sidebar alone hide on pagehide and come back through ordinary discovery', async () => {
    const user = nextUser()
    server.discover = async () => grantFor()
    signIn(user)
    const sidebar = await mountSuspended(defineComponent({ setup: () => () => h(SidebarProvider, null, { default: () => h(SidebarItem) }) }))
    mounted.push(sidebar)
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    const before = discoveries(user).length
    window.dispatchEvent(new Event('pagehide'))
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await settle()
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    expect(discoveries(user).length).toBe(before + 1)
    expect(reload).not.toHaveBeenCalled()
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

  it('hides the report when the installed token for the same subject has already expired by the unsampled browser clock', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    const { page } = await mountPage()
    install(user, FIXTURE_NOW - 1_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
  })

  it('hides the report and disables its actions when the installed token has expired by the server-time sample', async () => {
    server.discover = async () => ({ ...grantFor(), serverTime: FIXTURE_NOW })
    const user = nextUser()
    signIn(user)
    const { page } = await mountPage()
    const reads = discoveries(user).length
    install(user, FIXTURE_NOW - 1_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(page.get('[data-testid="baseline-refresh"]').attributes('disabled')).toBeDefined()
    expect(page.get('[data-testid="baseline-export"]').attributes('disabled')).toBeDefined()
    expect(discoveries(user)).toHaveLength(reads)
  })

  it('regression: runs discovery and shows the report with a browser clock 20 minutes ahead and a freshly issued token', async () => {
    vi.setSystemTime(FIXTURE_NOW + 20 * 60_000)
    server.discover = async () => ({ ...grantFor(), serverTime: FIXTURE_NOW })
    const user = nextUser()
    token(user, FIXTURE_NOW + 15 * 60_000)
    session(user)
    const { page } = await mountPage()
    expect(discoveries(user).length).toBeGreaterThan(0)
    expect(page.get('[data-testid="baseline-report"]').attributes('data-view')).toBe('sealed')
    expect(page.find('[data-testid="baseline-report-pending"]').exists()).toBe(false)
  })

  it('regression: runs discovery with a browser clock one minute fast and shows the report until the server-time token deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    vi.setSystemTime(FIXTURE_NOW + 60_000)
    server.discover = async () => ({ ...grantFor(), serverTime: FIXTURE_NOW })
    const user = nextUser()
    token(user, FIXTURE_NOW + 30_000)
    session(user)
    const { page } = await mountPage()
    expect(discoveries(user)).toHaveLength(2)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(1_500)
    await settle()
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
  })

  it.each([
    ['with', { serverTime: FIXTURE_NOW }],
    ['without', {}],
  ] as const)('regression: reaches the no-grant 404 with a browser clock 20 minutes fast while reports are off, %s serverTime', async (_name, sample) => {
    vi.setSystemTime(FIXTURE_NOW + 20 * 60_000)
    server.discover = async () => ({ ...discovery(), status: 'disabled', grants: [], isComplete: true, ...sample })
    const user = nextUser()
    token(user, FIXTURE_NOW + 15 * 60_000)
    session(user)
    await mountPage()
    expect(discoveries(user).length).toBeGreaterThan(0)
    expect(showError).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }))
  })

  it('regression: applies an available discovery without serverTime under a browser clock 20 minutes fast, hiding only the data', async () => {
    vi.setSystemTime(FIXTURE_NOW + 20 * 60_000)
    server.discover = async () => grantFor()
    const user = nextUser()
    token(user, FIXTURE_NOW + 15 * 60_000)
    session(user)
    const { page, sidebar } = await mountPage()
    expect(status(page)).toBe('active')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
    expect(page.find('[data-testid="baseline-tile-today-vlg-7"]').exists()).toBe(false)
    expect(showError).not.toHaveBeenCalled()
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
    server.denyDiscovery = true
    const { page, sidebar } = await mountPage()
    expect(status(page)).toBe('denied')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(false)
  })

  it('keeps the denial through a Convex credential drop for the same account and clears it for another account', async () => {
    server.discover = async () => grantFor()
    const user = nextUser()
    signIn(user)
    server.denyDiscovery = true
    const { page, sidebar } = await mountPage()
    expect(status(page)).toBe('denied')
    const before = server.calls.length

    convex.authenticated.value = false
    await settle()
    convex.authenticated.value = true
    await settle()
    expect(status(page)).toBe('denied')
    expect(server.calls.slice(before)).toHaveLength(0)

    server.denyDiscovery = false
    signIn(nextUser())
    await settle()
    expect(status(page)).toBe('active')
    expect(sidebar.find('[data-testid="sidebar-baseline-report"]').exists()).toBe(true)
  })
})
