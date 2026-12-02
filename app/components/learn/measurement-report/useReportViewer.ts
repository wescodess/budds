import { computed, ref, type ComputedRef, type Ref } from 'vue'

export function useReportViewer(): { identity: ComputedRef<string | null> } {
  const { user, loggedIn, ready } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const identity = computed(() => ready.value && loggedIn.value && convexReady.value && convexAuthenticated.value ? user.value?.id ?? null : null)
  return { identity }
}
