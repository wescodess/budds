import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useNuxtApp } from '#app'
import LoginPage from '~/pages/login.vue'
import { installSignedOutRedirect } from '~/plugins/auth-redirect.client'
import { resolveVoidSignInDestination } from '~/utils/learn-void-routes'

vi.mock('@convex-vue/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@convex-vue/core')>(),
  createConvexVue: () => ({ install() {} }),
}))
vi.mock('~/pages/app/learn/void/[threadId].vue', () => ({ default: { render: () => null } }))

const { execute, remoteMcpEnabled } = vi.hoisted(() => ({
  execute: vi.fn(),
  remoteMcpEnabled: { value: false },
}))
vi.mock('#shared/learn-m3-capabilities', async (importOriginal) => ({
  ...await importOriginal<typeof import('#shared/learn-m3-capabilities')>(),
  isLearnM3RemoteMcpEnabled: () => remoteMcpEnabled.value,
}))
const loggedIn = ref(false)
const ready = ref(false)
mockNuxtImport('useSignIn', () => () => ({ execute, status: ref('idle'), error: ref(null) }))

const suffix = '?activity=older_activity&repeat=a&repeat=b&q=a%2Fb#learn-thread-history-title'
const destination = `/app/learn/void/thread_1${suffix}`
const v1Link = '/app/folders/folder_1/learn/course_1/section_1?source=mail#lesson'
const destinationRoute = {
  name: 'app-learn-void-threadId',
  params: { threadId: 'thread_1' },
  query: { activity: 'older_activity', repeat: ['a', 'b'], q: 'a/b' },
  hash: '#learn-thread-history-title',
}

describe('signed-out Void links', () => {
  const cleanups: Array<() => void> = []

  beforeEach(async () => {
    ready.value = false
    loggedIn.value = false
    remoteMcpEnabled.value = false
    execute.mockReset()
    const router = useNuxtApp().$router
    await router.replace('/login')
    cleanups.push(installSignedOutRedirect(router, loggedIn, ready))
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  })

  function useClientGuardFor(path: string) {
    const router = useNuxtApp().$router
    const record = router.resolve(path).matched.at(-1)!
    const auth = record.meta.auth
    record.meta.auth = false
    cleanups.push(() => { record.meta.auth = auth })
  }

  async function openSignedOut(entry: string, canonical = entry) {
    const router = useNuxtApp().$router
    useClientGuardFor(canonical)
    ready.value = true
    await router.push(entry)
    const login = router.currentRoute.value
    expect(login.path).toBe('/login')
    return login
  }

  async function signIn(route: string) {
    const wrapper = await mountSuspended(LoginPage, {
      route,
      global: {
        stubs: { Motion: { props: ['as'], template: '<component :is="as || \'div\'"><slot /></component>' } },
      },
    })
    cleanups.push(() => wrapper.unmount())
    const callIndex = execute.mock.calls.length
    await wrapper.get('button').trigger('click')
    expect(execute).toHaveBeenCalledTimes(callIndex + 1)
    await execute.mock.results[callIndex]!.value
  }

  it.each([destination, `/app/learn/thread/thread_1${suffix}`])('returns from Google sign-in to the canonical destination from %s', async (entry) => {
    const router = useNuxtApp().$router
    const login = await openSignedOut(entry, destination)
    const callbackURL = login.query.redirect
    if (typeof callbackURL !== 'string') throw new Error('Missing sign-in destination')
    expect(router.resolve(callbackURL)).toMatchObject(destinationRoute)

    execute.mockImplementation(async ({ callbackURL }: { callbackURL: string }) => {
      loggedIn.value = true
      await router.replace(callbackURL)
    })
    await signIn(login.fullPath)
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', callbackURL }))
    expect(router.currentRoute.value).toMatchObject(destinationRoute)
  })

  it('retains the Void destination when Google sign-in is cancelled and retried', async () => {
    const router = useNuxtApp().$router
    const login = await openSignedOut(destination)
    const callbackURL = login.query.redirect

    execute
      .mockImplementationOnce(async ({ errorCallbackURL }: { errorCallbackURL: string }) => {
        const response = router.resolve(errorCallbackURL)
        expect(response.path).toBe('/login')
        expect(response.query.redirect).toBe(callbackURL)
        await router.replace({ path: response.path, query: { ...response.query, error: 'access_denied' } })
      })
      .mockImplementationOnce(async ({ callbackURL }: { callbackURL: string }) => {
        loggedIn.value = true
        await router.replace(callbackURL)
      })

    await signIn(login.fullPath)
    expect(router.currentRoute.value.query).toEqual({ error: 'access_denied', redirect: callbackURL })
    await signIn(router.currentRoute.value.fullPath)
    expect(execute).toHaveBeenNthCalledWith(2, expect.objectContaining({ provider: 'google', callbackURL }))
    expect(router.currentRoute.value).toMatchObject(destinationRoute)
  })

  it('signs in to app home from a V1 Learn link', async () => {
    const login = await openSignedOut(v1Link)
    expect(login.query.redirect).toBeUndefined()
    await signIn(login.fullPath)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })
  })

  it('uses plain login when the session ends on an already-open Void', async () => {
    const router = useNuxtApp().$router
    useClientGuardFor(destination)
    loggedIn.value = true
    ready.value = true
    await router.push(destination)
    expect(router.currentRoute.value).toMatchObject(destinationRoute)

    const login = new Promise<string>((resolve) => {
      cleanups.push(router.afterEach((to, _from, failure) => {
        if (!failure && to.path === '/login') resolve(to.fullPath)
      }))
    })
    loggedIn.value = false
    expect(await login).toBe('/login')
  })

  it('waits until auth is ready before redirecting a Void route to login', async () => {
    const router = useNuxtApp().$router
    useClientGuardFor(destination)
    expect(ready.value).toBe(false)
    expect(loggedIn.value).toBe(false)

    await router.push(destination)
    await nextTick()
    expect(router.currentRoute.value).toMatchObject(destinationRoute)

    const login = new Promise<typeof router.currentRoute.value>((resolve) => {
      cleanups.push(router.afterEach((to, _from, failure) => {
        if (!failure && to.path === '/login') resolve(to)
      }))
    })
    ready.value = true
    const redirected = await login
    expect(redirected.path).toBe('/login')
    expect(router.currentRoute.value.path).toBe('/login')
    const callbackURL = redirected.query.redirect
    if (typeof callbackURL !== 'string') throw new Error('Missing sign-in destination')
    expect(router.resolve(callbackURL)).toMatchObject(destinationRoute)
  })

  it('uses the original fragment inherited through the HTTP login redirect', async () => {
    const [path, hash] = destination.split('#')
    await signIn(`/login?redirect=${encodeURIComponent(path!)}#${hash}`)
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', callbackURL: destination }))
  })

  it.each([
    '/app/learn/void/%74hread_1?q=%2520#history',
    '/app/learn/thread/%74hread_1?q=%2520#history',
    '/app/learn/void/thread_1?label=discount%25AB#history',
    '/app/learn/void_1?q=%2520#history',
    '/app/learn/void_1/calibration',
    '/app/learn/void_1/sessions/session_1',
  ])('preserves the callback for a registered Void route %s', async (callbackURL) => {
    await signIn(`/login?redirect=${encodeURIComponent(callbackURL)}`)
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ provider: 'google', callbackURL }))
  })

  it('rejects a Void-shaped destination when only a catch-all route matches', () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:pathMatch(.*)*', name: 'not-found', component: { render: () => null } }],
    })
    expect(resolveVoidSignInDestination(router, destination)).toBeUndefined()
  })

  it.each([
    '/login',
    '/login?redirect=%2F%2Fexample.com#history',
    '/login?redirect=/app/learn&redirect=/app/learn/void/thread_1',
    '/login?redirect=/app/learn/void/thread_1/extra',
    `/login?redirect=${encodeURIComponent('/app/learn/void/thread%5C1')}`,
    `/login?redirect=${encodeURIComponent(v1Link)}`,
  ])('uses app home for %s', async (login) => {
    await signIn(login)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })
  })

  it('preserves /api/mcp/oauth/authorize redirect on /login when remote MCP is enabled and fails closed when disabled or non-authorize', async () => {
    const validAuthorize = '/api/mcp/oauth/authorize?client_id=m3cl_client_1234567890abcdef&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&response_type=code&scope=learn%3Aread&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=state_12345678&resource=https%3A%2F%2Fmcp.budds.app%2Fv1'
    const encodedLogin = `/login?redirect=${encodeURIComponent(validAuthorize)}`

    // Default off-mode: exact +0 parity (falls back to /app)
    await signIn(encodedLogin)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })

    // Remote MCP enabled: preserves callbackURL and errorCallbackURL cleanly
    execute.mockReset()
    remoteMcpEnabled.value = true
    await signIn(encodedLogin)
    expect(execute).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: validAuthorize,
      errorCallbackURL: `/login?${new URLSearchParams({ redirect: validAuthorize })}`,
    })

    // Non-authorize /api/... paths still fail closed to /app even when remote MCP is enabled
    execute.mockReset()
    await signIn(`/login?redirect=${encodeURIComponent('/api/mcp/oauth/token?client_id=m3cl_1')}`)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })
  })

  it('preserves validated /app/learn/create?track=<slug> starter track redirects through /login and rejects malformed/extra-param redirects', async () => {
    const validTrackRedirect = '/app/learn/create?track=linear-algebra'
    const encodedLogin = `/login?redirect=${encodeURIComponent(validTrackRedirect)}`

    await signIn(encodedLogin)
    expect(execute).toHaveBeenCalledWith({
      provider: 'google',
      callbackURL: validTrackRedirect,
      errorCallbackURL: `/login?${new URLSearchParams({ redirect: validTrackRedirect })}`,
    })

    // Rejects extra query params, malformed uppercase slugs, or bare /app/learn/create back to /app
    for (const invalidTarget of [
      '/app/learn/create',
      '/app/learn/create?track=Linear_Algebra',
      '/app/learn/create?track=linear-algebra&extra=1',
      '/app/learn/create?track=linear-algebra#frag',
      'https://evil.example/app/learn/create?track=linear-algebra',
    ]) {
      execute.mockReset()
      await signIn(`/login?redirect=${encodeURIComponent(invalidTarget)}`)
      expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })
    }
  })
})
