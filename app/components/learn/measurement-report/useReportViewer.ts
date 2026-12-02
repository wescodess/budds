import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number }
export type ReportViewer = { authority: ComputedRef<ReportAuthority | null>, current: () => ReportAuthority | null }
export type ConvexAuthSource = { getAuth?: () => { decoded?: Record<string, unknown> } | undefined }

export function useReportViewer(client: ConvexAuthSource): ReportViewer {
  const { user, loggedIn, ready } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const convexToken = (nuxtApp.$convexToken as Ref<ConvexTokenClaims | null> | undefined) ?? ref(null)

  const authority = computed<ReportAuthority | null>(() => {
    if (!ready.value || !loggedIn.value || !convexReady.value || !convexAuthenticated.value) return null
    const id = user.value?.id
    const token = convexToken.value
    if (!id || !token || token.subject !== id) return null
    return { principal: id, expiresAt: token.expiresAt }
  })

  function current() {
    const value = authority.value
    if (!value || value.expiresAt <= Date.now()) return null
    if (client.getAuth && client.getAuth()?.decoded?.sub !== value.principal) return null
    return value
  }
  return { authority, current }
}
