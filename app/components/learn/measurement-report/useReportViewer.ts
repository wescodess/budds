import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number }
export type ReportViewer = {
  authority: ComputedRef<ReportAuthority | null>
  account: ComputedRef<string | null>
  current: () => ReportAuthority | null
  revalidate: (isCurrent?: () => boolean) => Promise<boolean>
}
const READY_TIMEOUT_MS = 15_000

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

  function readiness(isCurrent: () => boolean) {
    const settled = () => !isCurrent() ? false : convexReady.value ? convexAuthenticated.value : null
    const initial = settled()
    if (initial !== null) return Promise.resolve(initial)
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(false), READY_TIMEOUT_MS)
      const stop = watch([convexReady, convexAuthenticated], () => {
        const value = settled()
        if (value !== null) finish(value)
      })
      function finish(value: boolean) {
        clearTimeout(timer)
        stop()
        resolve(value && isCurrent())
      }
    })
  }

  async function revalidate(isCurrent: () => boolean = () => true) {
    if (!isCurrent()) return false
    try {
      await fetchSession({ force: true })
    } catch {
      return false
    }
    const id = account.value
    if (!id || !reauthenticate || !isCurrent()) return false
    const fresh = await reauthenticate()
    if (!fresh || fresh.subject !== id || !isCurrent()) return false
    if (!await readiness(isCurrent)) return false
    return account.value === id && current()?.principal === id
  }

  return { authority, account, current, revalidate }
}
