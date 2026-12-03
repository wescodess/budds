import type { LocationQueryRaw, RouteLocationNamedRaw, Router } from 'vue-router'
import { validateLearnSignInDestination } from '#shared/learn-sign-in-destination'

export const LEARN_VOID_ROUTE_NAME = 'app-learn-void-threadId'

const VOID_DESTINATION_ROUTE_NAMES = new Set([
  LEARN_VOID_ROUTE_NAME,
  'app-learn-thread-threadId',
  'app-learn-learningVoidId',
  'app-learn-learningVoidId-calibration',
  'app-learn-learningVoidId-sessions-sessionId',
])

export function resolveVoidSignInDestination(router: Router, value: unknown, inheritedHash?: string) {
  const destination = validateLearnSignInDestination(value, inheritedHash)
  if (!destination) return
  const { name } = router.resolve(destination)
  if (typeof name === 'string' && VOID_DESTINATION_ROUTE_NAMES.has(name)) return destination
}

export function learnVoidRoute(threadId: string, query?: LocationQueryRaw, hash?: string): RouteLocationNamedRaw {
  return { name: LEARN_VOID_ROUTE_NAME, params: { threadId }, ...(query ? { query } : {}), ...(hash ? { hash } : {}) }
}
