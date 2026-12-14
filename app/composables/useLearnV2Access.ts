import { api } from '#convex/api'
import type { LearnTeachingContract } from '~/utils/learn-v2-teaching-router'

type LearnV2AccessStatus = {
  kind: 'allowed' | 'denied'
  teachingExecution?: { arm: 'treatment', contract: LearnTeachingContract }
}

export function useLearnV2Access() {
  const nuxtApp = import.meta.client ? useNuxtApp() : null
  const convexAuthReady = import.meta.client
    ? ((nuxtApp!.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false))
    : ref(false)
  const convexAuthenticated = import.meta.client
    ? ((nuxtApp!.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false))
    : ref(false)
  const convexAuthUsable = computed(
    () => convexAuthReady.value && convexAuthenticated.value,
  )

  const access = import.meta.client
    ? useConvexQuery(api.learnV2Access.status, {}, { enabled: convexAuthUsable, ssr: false })
    : { data: ref<LearnV2AccessStatus>(), pending: ref(false) }

  const allowed = computed(
    () => convexAuthUsable.value
      && (access.data.value as LearnV2AccessStatus | undefined)?.kind === 'allowed',
  )
  const checkingAccess = computed(
    () => !convexAuthReady.value
      || (convexAuthenticated.value && access.pending.value),
  )
  // Server-authorized routing hint: present only for enrolled approved treatment
  // accounts while admission is open. Ordinary and off-mode accounts get `null`.
  const treatmentContract = computed<LearnTeachingContract | null>(() => {
    const status = access.data.value as LearnV2AccessStatus | undefined
    return allowed.value && status?.kind === 'allowed' && status.teachingExecution?.arm === 'treatment'
      ? status.teachingExecution.contract
      : null
  })

  return { allowed, checkingAccess, treatmentContract }
}
