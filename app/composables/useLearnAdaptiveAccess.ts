import { api } from '#convex/api'
import type { AdaptiveLearnPublicStatus } from '~~/convex/lib/adaptiveLearnAccess'
import type { LearnTeachingContract } from '~/utils/learn-v2-teaching-router'

type AdaptiveStatus = AdaptiveLearnPublicStatus

export function useLearnAdaptiveAccess() {
  const nuxtApp = import.meta.client ? useNuxtApp() : null
  const authReady = import.meta.client ? ((nuxtApp!.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)) : ref(false)
  const authenticated = import.meta.client ? ((nuxtApp!.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)) : ref(false)
  const authUsable = computed(() => authReady.value && authenticated.value)
  const access = import.meta.client
    ? useConvexQuery(api.learnAdaptiveAccess.adaptiveStatus, {}, { enabled: authUsable, ssr: false })
    : { data: ref<AdaptiveStatus>(), pending: ref(false) }
  const allowed = computed(() => authUsable.value && (access.data.value as AdaptiveStatus | undefined)?.kind === 'allowed')
  return {
    allowed,
    checkingAccess: computed(() => !authReady.value || (authenticated.value && access.pending.value)),
    fallbackRoute: computed(() => {
      const decision = access.data.value as AdaptiveStatus | undefined
      return authUsable.value && decision?.kind === 'denied' ? decision.fallbackRoute : null
    }),
    treatmentContract: computed<LearnTeachingContract | null>(() => {
      const decision = access.data.value as AdaptiveStatus | undefined
      return allowed.value && decision?.kind === 'allowed' && decision.teachingExecution?.arm === 'treatment'
        ? decision.teachingExecution.contract
        : null
    }),
  }
}
