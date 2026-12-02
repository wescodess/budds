import { CONVEX_INJECTION_KEY } from '@convex-vue/core'
import { makeFunctionReference } from 'convex/server'
import { inject, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

const upsertUserRef = makeFunctionReference<'mutation'>('users:upsertUser')
type ConvexAuthProvide = {
  convexAuthReady: Ref<boolean>
  convexAuthenticated: Ref<boolean>
  convexToken: Ref<ConvexTokenClaims | null>
  convexReauthenticate?: () => Promise<ConvexTokenClaims | null>
}

export default defineNuxtPlugin({
  name: 'convex-auth',
  enforce: 'post',
  setup(nuxtApp): { provide: ConvexAuthProvide } {
    const convexClient = nuxtApp.vueApp.runWithContext(
      () => inject(CONVEX_INJECTION_KEY, null),
    )
    const session = useUserSession()
    const { loggedIn, ready } = session
    const userId = computed(() => session.user?.value?.id ?? null)
    const convexAuthReady = ref(false)
    const convexAuthenticated = ref(false)
    const convexToken = ref<ConvexTokenClaims | null>(null)

    if (!convexClient) {
      console.warn('[convex-auth] Convex client injection is unavailable')
      convexAuthReady.value = true
      return { provide: { convexAuthReady, convexAuthenticated, convexToken } }
    }

    let upsertDone = false
    let upsertPending = false
    let queuedBootstrapEpoch: number | null = null
    let authEpoch = 0
    let authUser: string | null = null
    const waiters = new Set<(claims: ConvexTokenClaims | null) => void>()

    const readInstalled = () => {
      convexToken.value = convexAuthenticated.value ? installedTokenClaims(convexClient) : null
    }
    const settleWaiters = () => {
      for (const resolve of waiters) resolve(convexToken.value)
      waiters.clear()
    }

    const fetchToken = async (_opts: { forceRefreshToken: boolean }) => {
      try {
        const response = await $fetch<{ token: string }>('/api/auth/convex/token')
        return response.token
      } catch {
        return null
      } finally {
        setTimeout(readInstalled, 0)
      }
    }

    const bootstrapProfile = (epoch: number) => {
      if (upsertDone) return
      if (upsertPending) {
        queuedBootstrapEpoch = epoch
        return
      }
      upsertPending = true
      void (async () => {
        try {
          for (let attempt = 0; attempt < 5; attempt++) {
            try {
              await convexClient.mutation(upsertUserRef, {})
              if (epoch !== authEpoch) return
              upsertDone = true
              convexAuthReady.value = true
              return
            }
            catch {
              if (attempt < 4) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)))
            }
          }
          if (epoch === authEpoch) {
            convexAuthenticated.value = false
            convexAuthReady.value = true
          }
        }
        finally {
          upsertPending = false
          const queuedEpoch = queuedBootstrapEpoch
          queuedBootstrapEpoch = null
          if (queuedEpoch === authEpoch && loggedIn.value && ready.value && !upsertDone) bootstrapProfile(queuedEpoch)
        }
      })()
    }

    const authenticate = () => {
      const epoch = ++authEpoch
      if (userId.value !== authUser) upsertDone = false
      authUser = userId.value
      convexAuthReady.value = false
      convexAuthenticated.value = false
      convexToken.value = null
      convexClient.client.setAuth(fetchToken, (isAuthenticated: boolean) => {
        if (epoch !== authEpoch) return
        convexAuthenticated.value = isAuthenticated
        readInstalled()
        settleWaiters()
        if (isAuthenticated && !upsertDone) bootstrapProfile(epoch)
        else if (!upsertPending) convexAuthReady.value = true
      })
    }

    watch([loggedIn, ready, userId], ([isLoggedIn, isReady]) => {
      if (!isReady) return
      if (isLoggedIn) return authenticate()
      ++authEpoch
      authUser = null
      upsertDone = false
      queuedBootstrapEpoch = null
      convexAuthenticated.value = false
      convexToken.value = null
      convexAuthReady.value = true
      convexClient.client.clearAuth()
      settleWaiters()
    }, { immediate: true })

    const convexReauthenticate = () => new Promise<ConvexTokenClaims | null>((resolve) => {
      if (!loggedIn.value || !ready.value) return resolve(null)
      waiters.add(resolve)
      authenticate()
    })

    return { provide: { convexAuthReady, convexAuthenticated, convexToken, convexReauthenticate } }
  },
})
