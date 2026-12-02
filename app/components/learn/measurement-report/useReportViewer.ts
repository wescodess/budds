import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number }
export type ReportViewer = {
  authority: ComputedRef<ReportAuthority | null>
  account: ComputedRef<string | null>
  current: () => ReportAuthority | null
  revalidate: (signal: AbortSignal) => Promise<boolean>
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
    return { principal: id, expiresAt: token.expiresAt }
  })

  function current() {
    const expected = authority.value
    const live = installedTokenClaims(client)
    if (!expected || !live || live.subject !== expected.principal || live.expiresAt <= Date.now()) return null
    return { principal: expected.principal, expiresAt: live.expiresAt }
  }

  function readiness(signal: AbortSignal) {
    const settled = () => signal.aborted ? false : convexReady.value ? convexAuthenticated.value : null
    const initial = settled()
    if (initial !== null) return Promise.resolve(initial)
    return new Promise<boolean>((resolve) => {
      const stop = watch([convexReady, convexAuthenticated], () => {
        const value = settled()
        if (value !== null) finish(value)
      })
      const abort = () => finish(false)
      signal.addEventListener('abort', abort)
      function finish(value: boolean) {
        stop()
        signal.removeEventListener('abort', abort)
        resolve(value && !signal.aborted)
      }
    })
  }

  async function revalidate(signal: AbortSignal) {
    if (signal.aborted) return false
    try {
      await fetchSession({ force: true })
    } catch {
      return false
    }
    const id = account.value
    if (!id || signal.aborted || !await readiness(signal)) return false
    return account.value === id && current()?.principal === id
  }

  return { authority, account, current, revalidate }
}
