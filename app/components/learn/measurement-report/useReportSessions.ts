import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery, ReportTransport } from './model'
import { createReportSession, type ReportSession, type SessionEnd } from './reportSession'
import { useReportTransport } from './useReportTransport'
import { HANDSHAKE_MS, useReportViewer, type ReportViewer } from './useReportViewer'

export type ReportStatus = 'off' | 'waiting' | 'mismatch' | 'active' | 'not_found' | 'failed' | 'denied' | 'signed_out' | 'auth_failed'
export type ReportSessions = { status: ComputedRef<ReportStatus>, session: ShallowRef<ReportSession | null>, retry: () => void, reload: () => void }
export type ReportSessionOptions = {
  full: boolean
  enabled?: boolean
  viewer?: ReportViewer
  discover?: () => Promise<ReportDiscovery>
  transport?: ReportTransport
  reload?: () => void
}
type Refusal = { account: string, at: number, reason: 'denied' | 'unauthorized' }

let controllers = 0

export function useReportSessions(options: ReportSessionOptions): ReportSessions {
  const enabled = options.enabled ?? LEARN_MEASUREMENT_CAPABILITIES.reports
  const session = shallowRef<ReportSession | null>(null)
  const deniedAccount = useState<string | null>('learn-report-denied-account', () => null)
  const refused = useState<Refusal | null>('learn-report-refused-account', () => null)
  const clock = useState('learn-report-discovery-clock', () => 0)
  const invalidation = useState('learn-report-grant-invalidation', () => ({ epoch: 0, origin: 0 }))
  const active = enabled && import.meta.client
  const needsClient = !options.viewer || (options.full ? !options.transport : !options.discover)
  const client = active && needsClient ? useConvex() : null
  const viewer = active ? options.viewer ?? useReportViewer(client!) : null
  const discover = options.discover
    ?? (() => client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }))
  const transport = active && options.full ? options.transport ?? useReportTransport() : null
  const id = ++controllers
  const account = () => viewer?.account.value ?? null
  const denied = computed(() => !!account() && deniedAccount.value === account())
  const gated = computed(() => !!account() && refused.value?.account === account())
  const reload = options.reload ?? (() => window.location.reload())
  const hidden = ref(false)
  const mismatch = computed(() => viewer?.mismatch.value ?? false)
  const signedOut = ref(false)
  let closed = false

  function end(target: ReportSession, reason: SessionEnd) {
    if (session.value !== target) return
    session.value = null
    if (reason === 'denied') deniedAccount.value = account()
    if (reason === 'unauthorized') {
      signedOut.value = true
      void Promise.resolve(viewer?.refresh?.()).catch(() => {})
    }
  }

  function open() {
    session.value?.destroy('invalidated')
    if (!viewer || closed || hidden.value || mismatch.value || denied.value) return
    const authority = viewer.current()
    if (!authority) return
    signedOut.value = false
    const next = createReportSession({
      authority, discover, transport, onEnd: end,
      owns: principal => viewer.current()?.principal === principal,
      current: () => viewer.current(),
      stamp: () => ++clock.value,
      onNoGrant: () => { invalidation.value = { epoch: invalidation.value.epoch + 1, origin: id } },
      onRefused: (reason) => {
        refused.value = { account: account() ?? '', at: ++clock.value, reason }
        return clock.value
      },
      onConfirmed: (startedAt) => {
        if (refused.value && refused.value.account === (account() ?? '') && startedAt > refused.value.at) refused.value = null
      },
    })
    session.value = next
    void next.start()
  }

  if (viewer) {
    watch(denied, (value) => {
      if (value) session.value?.destroy('denied')
      else if (!session.value) open()
    })
    watch(refused, (next, previous) => {
      if (denied.value || !next || next.at === previous?.at || next.account !== (account() ?? '')) return
      session.value?.refusedElsewhere(next.at, next.reason)
    })
    watch(() => viewer.authority.value?.principal ?? null, (principal) => {
      if (!principal || session.value?.principal !== principal) open()
    }, { immediate: true })
    watch(() => viewer.authority.value?.expiresAt, () => {
      const authority = viewer.authority.value
      if (!authority) return
      if (session.value?.principal === authority.principal) session.value.renew(authority)
      else if (!session.value) open()
    })
    watch(viewer.account, (next) => {
      if (next && deniedAccount.value && deniedAccount.value !== next) deniedAccount.value = null
    })
    watch(() => invalidation.value.epoch, () => {
      if (invalidation.value.origin !== id && session.value) void session.value.load()
    })
    watch(mismatch, (value) => {
      if (value) session.value?.destroy('authority')
      else if (!session.value) open()
    })
    const resumed = () => {
      if (document.visibilityState === 'hidden' || hidden.value) return
      if (session.value) session.value.verify()
      else open()
    }
    const leave = () => {
      hidden.value = true
      session.value?.destroy('suspended')
    }
    const back = (event: PageTransitionEvent) => {
      if (options.full && event.persisted) return reload()
      if (!hidden.value) return
      hidden.value = false
      open()
    }
    document.addEventListener('visibilitychange', resumed)
    window.addEventListener('pagehide', leave)
    window.addEventListener('pageshow', back)
    onScopeDispose(() => {
      closed = true
      document.removeEventListener('visibilitychange', resumed)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', back)
      session.value?.destroy('closed')
    })
  }

  const waitingForCredential = computed(() => !!account() && (!session.value || session.value.state.expired) && !signedOut.value && !mismatch.value && !denied.value && !hidden.value)
  const credentialLate = ref(false)
  let credentialTimer: ReturnType<typeof setTimeout> | undefined
  if (viewer) {
    watch(() => [waitingForCredential.value, account()] as const, ([waiting]) => {
      clearTimeout(credentialTimer)
      credentialLate.value = false
      if (!waiting) return
      const started = performance.now()
      const check = () => {
        const left = HANDSHAKE_MS - (performance.now() - started)
        if (left <= 0) credentialLate.value = true
        else credentialTimer = setTimeout(check, left)
      }
      credentialTimer = setTimeout(check, HANDSHAKE_MS)
    }, { immediate: true })
    onScopeDispose(() => clearTimeout(credentialTimer))
  }

  const status = computed<ReportStatus>(() => {
    if (!enabled) return 'off'
    const current = session.value
    if (!current && signedOut.value && !mismatch.value) return 'signed_out'
    if ((!current || current.state.expired) && (viewer?.stalled?.value || credentialLate.value) && !mismatch.value && !denied.value) return 'auth_failed'
    if (mismatch.value) return 'mismatch'
    if (denied.value) return 'denied'
    if (!current) return 'waiting'
    const phase = current.state.phase
    if (phase === 'ready') return gated.value ? 'waiting' : 'active'
    return ({ discovering: 'waiting', no_grant: 'not_found', failed: 'failed' } as const)[phase]
  })
  return { status, session, retry: open, reload }
}
