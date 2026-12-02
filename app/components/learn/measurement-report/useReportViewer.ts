import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number }
export type ReportViewer = {
  authority: ComputedRef<ReportAuthority | null>
  account: ComputedRef<string | null>
  current: () => ReportAuthority | null
  revalidate: () => Promise<boolean>
}
export type ConvexAuthSource = { getAuth?: () => { token?: string } | undefined }

export function useReportViewer(client: ConvexAuthSource): ReportViewer {
  const { user, loggedIn, ready, fetchSession } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const convexToken = (nuxtApp.$convexToken as Ref<ConvexTokenClaims | null> | undefined) ?? ref(null)
  const reauthenticate = nuxtApp.$convexReauthenticate as (() => Promise<ConvexTokenClaims | null>) | undefined

  const account = computed(() => ready.value && loggedIn.value ? user.value?.id ?? null : null)
  const authority = computed<ReportAuthority | null>(() => {
    const id = account.value
    const token = convexToken.value
    if (!id || !convexReady.value || !convexAuthenticated.value || !token || token.subject !== id) return null
    return { principal: id, expiresAt: token.expiresAt }
  })

  function current() {
    const expected = authority.value
    const live = installedTokenClaims(client)
    if (!expected || !live || live.subject !== expected.principal || live.expiresAt <= Date.now()) return null
    return { principal: expected.principal, expiresAt: live.expiresAt }
  }

  async function revalidate() {
    try {
      await fetchSession({ force: true })
    } catch {
      return false
    }
    const id = account.value
    if (!id || !reauthenticate) return false
    const fresh = await reauthenticate()
    if (!fresh || fresh.subject !== id || fresh.expiresAt <= Date.now() || account.value !== id) return false
    return current()?.principal === id
  }

  return { authority, account, current, revalidate }
}
