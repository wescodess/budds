import { SIGN_IN_REDIRECT_QUERY, validateLearnSignInDestination } from '#shared/learn-sign-in-destination'

function isProtectedPath(path: string) {
  return path === '/'
    || path === '/chat'
    || path === '/app'
    || path.startsWith('/app/')
}

export default defineNuxtPlugin(() => {
  const route = useRoute()
  const { loggedIn, ready } = useUserSession()

  watch(
    [loggedIn, ready, () => route.fullPath],
    async ([isLoggedIn, isReady, fullPath]) => {
      if (!isReady || isLoggedIn || !isProtectedPath(route.path)) return
      const destination = validateLearnSignInDestination(fullPath)
      const login = destination ? { path: '/login', query: { [SIGN_IN_REDIRECT_QUERY]: destination } } : '/login'
      await navigateTo(login, { replace: true })
    },
    { immediate: true },
  )
})
