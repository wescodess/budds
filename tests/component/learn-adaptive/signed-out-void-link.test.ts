import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useNuxtApp } from '#app'
import LoginPage from '~/pages/login.vue'

vi.mock('~/pages/app/learn/void/[threadId].vue', () => ({ default: { render: () => null } }))

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }))
const loggedIn = ref(false)
const ready = ref(false)
mockNuxtImport('useUserSession', () => () => ({ loggedIn, ready }))
mockNuxtImport('useSignIn', () => () => ({ execute, status: ref('idle'), error: ref(null) }))

const suffix = '?activity=older_activity&repeat=a&repeat=b&q=a%2Fb#learn-thread-history-title'
const destination = `/app/learn/void/thread_1${suffix}`
const destinationRoute = {
  name: 'app-learn-void-threadId',
  params: { threadId: 'thread_1' },
  query: { activity: 'older_activity', repeat: ['a', 'b'], q: 'a/b' },
  hash: '#learn-thread-history-title',
}

describe('signed-out Void links', () => {
  const mounted: Array<{ unmount: () => void }> = []

  beforeEach(async () => {
    ready.value = false
    loggedIn.value = false
    execute.mockReset()
    await useNuxtApp().$router.replace('/login')
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  async function signIn(route: string) {
    const wrapper = await mountSuspended(LoginPage, {
      route,
      global: {
        stubs: { Motion: { props: ['as'], template: '<component :is="as || \'div\'"><slot /></component>' } },
      },
    })
    mounted.push(wrapper)
    await wrapper.get('button').trigger('click')
  }

  it.each([destination, `/app/learn/thread/thread_1${suffix}`])('returns from Google sign-in to the canonical destination from %s', async (entry) => {
    const router = useNuxtApp().$router
    const voidRoute = router.getRoutes().find(record => record.name === 'app-learn-void-threadId')!
    const auth = voidRoute.meta.auth
    voidRoute.meta.auth = false
    try {
      ready.value = true
      await router.push(entry)
      await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/login'))
      const login = router.currentRoute.value
      const callbackURL = login.query.redirect
      if (typeof callbackURL !== 'string') throw new Error('Missing sign-in destination')
      expect(router.resolve(callbackURL)).toMatchObject(destinationRoute)

      // Complete the callback at the provider boundary using an authenticated session.
      execute.mockImplementation(async ({ callbackURL }: { callbackURL: string }) => {
        loggedIn.value = true
        await router.replace(callbackURL)
      })
      await signIn(login.fullPath)
      expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL })
      await vi.waitFor(() => expect(router.currentRoute.value).toMatchObject(destinationRoute))
    } finally {
      voidRoute.meta.auth = auth
    }
  })

  it('uses the original fragment inherited through the HTTP login redirect', async () => {
    const [path, hash] = destination.split('#')
    await signIn(`/login?redirect=${encodeURIComponent(path!)}#${hash}`)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: destination })
  })

  it.each([
    '/login',
    '/login?redirect=%2F%2Fexample.com#history',
    '/login?redirect=/app/learn&redirect=/app/learn/void/thread_1',
  ])('uses app home for %s', async (login) => {
    await signIn(login)
    expect(execute).toHaveBeenCalledWith({ provider: 'google', callbackURL: '/app' })
  })
})
