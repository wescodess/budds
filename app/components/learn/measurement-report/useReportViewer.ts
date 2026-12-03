import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { installedTokenClaims, type ConvexTokenClaims } from '~/utils/convex-token'

export type ReportAuthority = { principal: string, expiresAt: number, issuedAt?: number | null }
export type ReportViewer = {
  authority: ComputedRef<ReportAuthority | null>
  account: ComputedRef<string | null>
  current: () => ReportAuthority | null
  mismatch: ComputedRef<boolean>
  stalled?: ComputedRef<boolean>
  refresh?: () => unknown
}
export type ConvexAuthSource = { getAuth?: () => { token?: string } | undefined }

export const INSTALLED_PROBE_MS = 5_000
export const HANDSHAKE_MS = 15_000

export function useReportViewer(client: ConvexAuthSource): ReportViewer {
  const { user, loggedIn, ready, fetchSession } = useUserSession()
  const nuxtApp = useNuxtApp()
  const convexReady = (nuxtApp.$convexAuthReady as Ref<boolean> | undefined) ?? ref(false)
  const convexAuthenticated = (nuxtApp.$convexAuthenticated as Ref<boolean> | undefined) ?? ref(false)
  const convexToken = (nuxtApp.$convexToken as Ref<ConvexTokenClaims | null> | undefined) ?? ref(null)

  const account = computed(() => ready.value && loggedIn.value ? user.value?.id ?? null : null)
  const unauthenticated = computed(() => !!account.value && convexReady.value && !convexAuthenticated.value)
  const installed = shallowRef<ConvexTokenClaims | null>(null)
  const probe = () => {
    const live = unauthenticated.value ? installedTokenClaims(client) : null
    installed.value = live && live.subject === account.value ? live : null
  }
  let timer: ReturnType<typeof setInterval> | undefined
  watch(unauthenticated, (value) => {
    clearInterval(timer)
    timer = value ? setInterval(probe, INSTALLED_PROBE_MS) : undefined
    probe()
  }, { immediate: true })
  if (typeof window !== 'undefined') {
    window.addEventListener('online', probe)
    document.addEventListener('visibilitychange', probe)
  }
  const handshakeLate = ref(false)
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined
  watch(() => !!account.value && !convexReady.value, (waiting) => {
    clearTimeout(handshakeTimer)
    handshakeLate.value = false
    if (!waiting) return
    const started = performance.now()
    const check = () => {
      const left = HANDSHAKE_MS - (performance.now() - started)
      if (left <= 0) handshakeLate.value = true
      else handshakeTimer = setTimeout(check, left)
    }
    handshakeTimer = setTimeout(check, HANDSHAKE_MS)
  }, { immediate: true })
  if (getCurrentScope()) {
    onScopeDispose(() => {
      clearTimeout(handshakeTimer)
      clearInterval(timer)
      if (typeof window === 'undefined') return
      window.removeEventListener('online', probe)
      document.removeEventListener('visibilitychange', probe)
    })
  }

  const credential = computed(() => convexAuthenticated.value ? convexToken.value : installed.value)
  const authority = computed<ReportAuthority | null>(() => {
    const id = account.value
    const token = credential.value
    if (!id || !token || token.subject !== id) return null
    return { principal: id, expiresAt: token.expiresAt, issuedAt: token.issuedAt }
  })

  const mismatch = computed(() => {
    const id = account.value
    const token = convexToken.value
    return !!id && convexReady.value && convexAuthenticated.value && !!token && token.subject !== id
  })

  const stalled = computed(() => (unauthenticated.value && !installed.value) || handshakeLate.value)

  function current() {
    const expected = authority.value
    const live = installedTokenClaims(client)
    if (!expected || !live || live.subject !== expected.principal) return null
    return { principal: expected.principal, expiresAt: live.expiresAt, issuedAt: live.issuedAt }
  }

  return { authority, account, mismatch, stalled, current, refresh: () => fetchSession({ force: true }) }
}
