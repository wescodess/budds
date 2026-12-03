import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { ConvexTokenClaims } from '~/utils/convex-token'

type Session = { user: Ref<{ id: string } | null>, loggedIn: Ref<boolean>, ready: Ref<boolean> }
const state = vi.hoisted(() => ({ session: null as unknown as Session, reports: true }))
mockNuxtImport('useUserSession', () => () => state.session)
vi.mock('~~/shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, get reports() { return state.reports } } }
})

const HOUR = 3_600_000
const jwt = (sub: string, expiresAt: number) => ['header', btoa(JSON.stringify({ sub, exp: Math.floor(expiresAt / 1000) })).replace(/=+$/, ''), 'signature'].join('.')
type FetchToken = (options: { forceRefreshToken: boolean }) => Promise<string | null>
type Provided = { convexToken: Ref<ConvexTokenClaims | null>, convexAuthenticated: Ref<boolean> }

async function setup(userId = 'user-a') {
  state.session = { user: ref({ id: userId }), loggedIn: ref(true), ready: ref(true) }
  let installed: string | null = null
  const configs: { fetchToken: FetchToken, onChange: (value: boolean) => void }[] = []
  const convex = {
    client: { setAuth: (fetchToken: FetchToken, onChange: (value: boolean) => void) => { configs.push({ fetchToken, onChange }) }, clearAuth: vi.fn() },
    getAuth: vi.fn(() => installed ? { token: installed, decoded: {} } : undefined),
    mutation: vi.fn(async () => null),
  }
  const app = createApp({})
  app.provide(CONVEX_INJECTION_KEY, convex as never)
  const plugin = (await import('~/plugins/convex-auth.client')).default as unknown as (nuxtApp: unknown) => { provide: Provided }
  const { provide } = plugin({ vueApp: app })
  const install = (token: string | null) => { installed = token }
  return { provide, configs, install, convex }
}
const fetched = (token: string) => vi.stubGlobal('$fetch', vi.fn(async () => ({ token })))
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  state.reports = true
})

describe('Convex auth plugin token claims', () => {
  it('publishes the claims of the installed token, not of the fetched one', async () => {
    const { provide, configs, install } = await setup()
    const now = Date.now()
    fetched(jwt('user-b', now + HOUR))
    install(jwt('user-a', now + HOUR))
    await configs[0]!.fetchToken({ forceRefreshToken: false })
    configs[0]!.onChange(true)
    expect(provide.convexToken.value?.subject).toBe('user-a')

    install(jwt('user-b', now + 2 * HOUR))
    await configs[0]!.fetchToken({ forceRefreshToken: true })
    await tick()
    expect(provide.convexToken.value).toEqual({ subject: 'user-b', expiresAt: Math.floor((now + 2 * HOUR) / 1000) * 1000, issuedAt: null })
  })

  it('keeps the installed expiry when a refresh fetches a token the client does not install', async () => {
    const { provide, configs, install } = await setup()
    const now = Date.now()
    const first = Math.floor((now + HOUR) / 1000) * 1000
    install(jwt('user-a', first))
    configs[0]!.onChange(true)
    expect(provide.convexToken.value?.expiresAt).toBe(first)
    fetched(jwt('user-a', now + 2 * HOUR))
    await configs[0]!.fetchToken({ forceRefreshToken: true })
    await tick()
    expect(provide.convexToken.value?.expiresAt).toBe(first)
  })

  it('keeps the existing auth flow when the signed-in user changes while staying logged in', async () => {
    const { provide, configs, install } = await setup()
    install(jwt('user-a', Date.now() + HOUR))
    configs[0]!.onChange(true)
    state.session.user.value = { id: 'user-b' }
    await nextTick()
    expect(configs).toHaveLength(1)
    expect(provide.convexToken.value?.subject).toBe('user-a')
    expect('convexReauthenticate' in provide).toBe(false)
  })

  it('clears the claims on sign-out', async () => {
    const { provide, configs, install, convex } = await setup()
    install(jwt('user-a', Date.now() + HOUR))
    configs[0]!.onChange(true)
    state.session.loggedIn.value = false
    await nextTick()
    expect(provide.convexToken.value).toBeNull()
    expect(provide.convexAuthenticated.value).toBe(false)
    expect(convex.client.clearAuth).toHaveBeenCalledTimes(1)
  })
})

describe('Convex auth plugin while reports are off', () => {
  it('schedules nothing after a token fetch and never reads token claims, like dev', async () => {
    state.reports = false
    const { provide, configs, install, convex } = await setup()
    install(jwt('user-a', Date.now() + HOUR))
    fetched(jwt('user-a', Date.now() + HOUR))
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await configs[0]!.fetchToken({ forceRefreshToken: false })
    await configs[0]!.fetchToken({ forceRefreshToken: true })
    expect(timers).not.toHaveBeenCalled()
    timers.mockRestore()
    configs[0]!.onChange(true)
    await tick()
    expect(convex.getAuth).not.toHaveBeenCalled()
    expect(provide.convexToken.value).toBeNull()
    expect(provide.convexAuthenticated.value).toBe(true)
  })
})
