import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery, ReportTransport } from './model'
import { useReportRestore } from './reportRestore'
import { createReportSession, type ReportSession, type SessionEnd } from './reportSession'
import { useReportTransport } from './useReportTransport'
import { useReportViewer, type ReportViewer } from './useReportViewer'

export type ReportStatus = 'off' | 'waiting' | 'unconfirmed' | 'active' | 'not_found' | 'failed' | 'denied'
export type ReportSessions = { status: ComputedRef<ReportStatus>, session: ShallowRef<ReportSession | null>, retry: () => void }
export type ReportSessionOptions = {
  full: boolean
  enabled?: boolean
  viewer?: ReportViewer
  discover?: () => Promise<ReportDiscovery>
  transport?: ReportTransport
  now?: () => number
}

const RESTART: readonly SessionEnd[] = ['expired', 'grant_changed']
let controllers = 0

export function useReportSessions(options: ReportSessionOptions): ReportSessions {
  const enabled = options.enabled ?? LEARN_MEASUREMENT_CAPABILITIES.reports
  const session = shallowRef<ReportSession | null>(null)
  const deniedAccount = useState<string | null>('learn-report-denied-account', () => null)
  const invalidation = useState('learn-report-grant-invalidation', () => ({ epoch: 0, origin: 0 }))
  const active = enabled && import.meta.client
  const client = active && (!options.viewer || !options.discover) ? useConvex() : null
  const viewer = active ? options.viewer ?? useReportViewer(client!) : null
  const discover = options.discover
    ?? (() => client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }))
  const transport = active && options.full ? options.transport ?? useReportTransport() : null
  const id = ++controllers
  const denied = computed(() => !!viewer?.account.value && deniedAccount.value === viewer.account.value)
  const restoring = viewer && options.full ? useReportRestore(viewer.revalidate, () => session.value?.destroy('suspended')) : null
  const hidden = ref(false)
  const suspended = computed(() => restoring ? restoring.suspended.value : hidden.value)
  let closed = false

  function end(target: ReportSession, reason: SessionEnd) {
    if (session.value !== target) return
    session.value = null
    if (reason === 'denied') deniedAccount.value = viewer?.account.value ?? null
    if (reason === 'expired' || reason === 'grant_changed') invalidation.value = { epoch: invalidation.value.epoch + 1, origin: id }
    if (reason === 'clock' && restoring) queueMicrotask(restoring.reconfirm)
    else if (reason === 'clock' || RESTART.includes(reason)) queueMicrotask(open)
  }

  function open() {
    session.value?.destroy('invalidated')
    if (!viewer || closed || suspended.value || denied.value) return
    const authority = viewer.current()
    if (!authority) return
    const next = createReportSession({
      authority, discover, transport, now: options.now, onEnd: end,
      owns: principal => viewer.current()?.principal === principal,
    })
    session.value = next
    void next.start()
  }

  function retry() {
    if (suspended.value) void restoring?.restore()
    else open()
  }

  if (viewer) {
    watch(() => viewer.authority.value?.principal ?? null, () => open(), { immediate: true })
    watch(() => viewer.authority.value?.expiresAt, () => {
      const authority = viewer.authority.value
      if (!authority) return
      if (session.value?.principal === authority.principal) session.value.renew(authority)
      else if (!session.value) open()
    })
    watch(viewer.account, (account) => {
      if (account && deniedAccount.value && deniedAccount.value !== account) deniedAccount.value = null
    })
    watch(denied, (value) => {
      if (value) session.value?.destroy('denied')
      else if (!session.value) open()
    })
    watch(() => invalidation.value.epoch, () => {
      if (invalidation.value.origin !== id && session.value) open()
    })
    if (restoring) watch(restoring.confirmed, () => open())
    const resumed = () => {
      if (document.visibilityState !== 'hidden' && !suspended.value) session.value?.verify()
    }
    const leave = () => {
      if (restoring) return
      hidden.value = true
      session.value?.destroy('suspended')
    }
    const back = () => {
      if (restoring || !hidden.value) return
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

  const status = computed<ReportStatus>(() => {
    if (!enabled) return 'off'
    if (denied.value) return 'denied'
    const current = session.value
    if (!current) return restoring?.exhausted.value ? 'unconfirmed' : 'waiting'
    return ({ discovering: 'waiting', ready: 'active', no_grant: 'not_found', failed: 'failed' } as const)[current.state.phase]
  })
  return { status, session, retry }
}
