import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'

export type ConvexAuthSource = { getAuth?: () => { decoded?: Record<string, unknown> } | undefined }

export function useReportViewer(client: ConvexAuthSource): {
  identity: ComputedRef<string | null>, mismatch: ComputedRef<boolean>, confirm: () => string | null
} {
  const { user, loggedIn, ready } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const session = computed(() => ready.value && loggedIn.value ? user.value?.id ?? null : null)
  const principal = ref<string | null>(null)

  function readPrincipal() {
    const subject = convexReady.value && convexAuthenticated.value ? client.getAuth?.()?.decoded?.sub : undefined
    principal.value = typeof subject === 'string' && subject ? subject : null
    return principal.value
  }
  watch([session, convexReady, convexAuthenticated], readPrincipal, { immediate: true })

  const identity = computed(() => session.value && principal.value === session.value ? session.value : null)
  const mismatch = computed(() => !!session.value && !!principal.value && principal.value !== session.value)
  function confirm() {
    readPrincipal()
    return identity.value
  }
  return { identity, mismatch, confirm }
}
