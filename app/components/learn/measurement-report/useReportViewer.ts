import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number, issuedAt?: number | null }
export type ReportViewer = {
  authority: ComputedRef<ReportAuthority | null>
  account: ComputedRef<string | null>
  current: () => ReportAuthority | null
  mismatch: ComputedRef<boolean>
  refresh?: () => unknown
}
export type ConvexAuthSource = { getAuth?: () => { token?: string } | undefined }

export function useReportViewer(client: ConvexAuthSource): ReportViewer {
  const { user, loggedIn, ready, fetchSession } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const convexToken = (nuxtApp.$convexToken as Ref<ConvexTokenClaims | null> | undefined) ?? ref(null)

  const account = computed(() => ready.value && loggedIn.value ? user.value?.id ?? null : null)
  const authority = computed<ReportAuthority | null>(() => {
    const id = account.value
    const token = convexToken.value
    if (!id || !convexReady.value || !convexAuthenticated.value || !token || token.subject !== id) return null
    return { principal: id, expiresAt: token.expiresAt, issuedAt: token.issuedAt }
  })

  const mismatch = computed(() => {
    const id = account.value
    const token = convexToken.value
    return !!id && convexReady.value && convexAuthenticated.value && !!token && token.subject !== id
  })

  function current() {
    const expected = authority.value
    const live = installedTokenClaims(client)
    if (!expected || !live || live.subject !== expected.principal) return null
    return { principal: expected.principal, expiresAt: live.expiresAt, issuedAt: live.issuedAt }
  }

  return { authority, account, mismatch, current, refresh: () => fetchSession({ force: true }) }
}
