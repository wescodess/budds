import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery, ReportTransport } from './model'
import { createReportSession, type ReportSession, type SessionEnd } from './reportSession'
import { useReportTransport } from './useReportTransport'
import { useReportViewer, type ReportViewer } from './useReportViewer'

export type ReportStatus = 'off' | 'waiting' | 'active' | 'not_found' | 'failed' | 'denied'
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
  const suspended = ref(false)
  const active = enabled && import.meta.client
  const client = active && (!options.viewer || !options.discover) ? useConvex() : null
  const viewer = active ? options.viewer ?? useReportViewer(client!) : null
  const discover = options.discover
    ?? (() => client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }))
  const transport = active && options.full ? options.transport ?? useReportTransport() : null
  const id = ++controllers
  const denied = computed(() => !!viewer?.account.value && deniedAccount.value === viewer.account.value)
  let closed = false
  let restoring = 0

  function end(target: ReportSession, reason: SessionEnd) {
    if (session.value !== target) return
    session.value = null
    if (reason === 'denied') deniedAccount.value = viewer?.account.value ?? null
    if (reason === 'expired' || reason === 'grant_changed') invalidation.value = { epoch: invalidation.value.epoch + 1, origin: id }
    if (RESTART.includes(reason)) queueMicrotask(open)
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

  function suspend() {
    restoring++
    suspended.value = true
    session.value?.destroy('suspended')
  }

  async function restore() {
    if (!viewer) return
    const attempt = ++restoring
    const confirmed = await viewer.revalidate()
    if (attempt !== restoring || closed || !confirmed) return
    suspended.value = false
    open()
  }

  function retry() {
    if (suspended.value) void restore()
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
    const hidden = () => suspend()
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted || suspended.value) {
        suspend()
        void restore()
      }
    }
    const resumed = () => {
      if (document.visibilityState === 'hidden') return
      if (suspended.value) void restore()
      else session.value?.verify()
    }
    const online = () => { if (suspended.value) void restore() }
    window.addEventListener('pagehide', hidden)
    window.addEventListener('pageshow', shown)
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', resumed)
    onScopeDispose(() => {
      closed = true
      window.removeEventListener('pagehide', hidden)
      window.removeEventListener('pageshow', shown)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', resumed)
      session.value?.destroy('closed')
    })
  }

  const status = computed<ReportStatus>(() => {
    if (!enabled) return 'off'
    if (denied.value) return 'denied'
    const current = session.value
    if (!current) return 'waiting'
    return ({ discovering: 'waiting', ready: 'active', no_grant: 'not_found', failed: 'failed' } as const)[current.state.phase]
  })
  return { status, session, retry }
}
