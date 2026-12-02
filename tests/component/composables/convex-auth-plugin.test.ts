import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import type { ConvexTokenClaims } from '~/utils/convex-token'

type Session = { user: Ref<{ id: string } | null>, loggedIn: Ref<boolean>, ready: Ref<boolean> }
const state = vi.hoisted(() => ({ session: null as unknown as Session }))
mockNuxtImport('useUserSession', () => () => state.session)

const HOUR = 3_600_000
const jwt = (sub: string, expiresAt: number) => ['header', btoa(JSON.stringify({ sub, exp: Math.floor(expiresAt / 1000) })).replace(/=+$/, ''), 'signature'].join('.')
type FetchToken = (options: { forceRefreshToken: boolean }) => Promise<string | null>
type Provided = { convexToken: Ref<ConvexTokenClaims | null>, convexAuthenticated: Ref<boolean>, convexReauthenticate: () => Promise<ConvexTokenClaims | null> }

async function setup(userId = 'user-a') {
  state.session = { user: ref({ id: userId }), loggedIn: ref(true), ready: ref(true) }
  let installed: string | null = null
  const configs: { fetchToken: FetchToken, onChange: (value: boolean) => void }[] = []
  const convex = {
    client: { setAuth: (fetchToken: FetchToken, onChange: (value: boolean) => void) => { configs.push({ fetchToken, onChange }) }, clearAuth: vi.fn() },
    getAuth: () => installed ? { token: installed, decoded: {} } : undefined,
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

afterEach(() => { vi.unstubAllGlobals() })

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
    expect(provide.convexToken.value).toEqual({ subject: 'user-b', expiresAt: Math.floor((now + 2 * HOUR) / 1000) * 1000 })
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

  it('reconfigures Convex auth when the signed-in user changes while staying logged in', async () => {
    const { provide, configs, install } = await setup()
    install(jwt('user-a', Date.now() + HOUR))
    configs[0]!.onChange(true)
    expect(provide.convexToken.value?.subject).toBe('user-a')
    state.session.user.value = { id: 'user-b' }
    await nextTick()
    expect(configs).toHaveLength(2)
    expect(provide.convexToken.value).toBeNull()
    expect(provide.convexAuthenticated.value).toBe(false)
    configs[0]!.onChange(true)
    expect(provide.convexToken.value).toBeNull()
    install(jwt('user-b', Date.now() + HOUR))
    configs[1]!.onChange(true)
    expect(provide.convexToken.value?.subject).toBe('user-b')
  })

  it('resolves a reauthentication with the newly installed claims', async () => {
    const { provide, configs, install } = await setup()
    install(jwt('user-a', Date.now() + HOUR))
    configs[0]!.onChange(true)
    const pending = provide.convexReauthenticate()
    expect(configs).toHaveLength(2)
    install(jwt('user-a', Date.now() + 2 * HOUR))
    configs[1]!.onChange(true)
    expect((await pending)?.subject).toBe('user-a')

    const failed = provide.convexReauthenticate()
    install(null)
    configs[2]!.onChange(false)
    expect(await failed).toBeNull()
  })
})
