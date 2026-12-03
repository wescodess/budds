import type { Ref } from 'vue'
import type { RouteLocationNormalized, Router } from 'vue-router'
import { SIGN_IN_REDIRECT_QUERY } from '#shared/learn-sign-in-destination'
import { resolveVoidSignInDestination } from '~/utils/learn-void-routes'

function isProtectedPath(path: string) {
  return path === '/'
    || path === '/chat'
    || path === '/app'
    || path.startsWith('/app/')
}

export function installSignedOutRedirect(router: Router, loggedIn: Ref<boolean>, ready: Ref<boolean>) {
  function redirectSignedOut(route: RouteLocationNormalized) {
    if (!ready.value || loggedIn.value || !isProtectedPath(route.path)) return
    const destination = resolveVoidSignInDestination(router, route.fullPath)
    return { path: '/login', replace: true, query: destination ? { [SIGN_IN_REDIRECT_QUERY]: destination } : {} }
  }

  const removeGuard = router.beforeEach(redirectSignedOut)
  const stopWatch = watch([loggedIn, ready, router.currentRoute], async ([, , route], [wasLoggedIn]) => {
    const login = redirectSignedOut(route)
    if (login) await router.replace(wasLoggedIn ? '/login' : login)
  }, { immediate: true })
  return () => {
    stopWatch()
    removeGuard()
  }
}

export default defineNuxtPlugin(() => {
  const router = useRouter()
  const { loggedIn, ready } = useUserSession()
  installSignedOutRedirect(router, loggedIn, ready)
})
