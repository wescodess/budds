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

const RESTART: readonly SessionEnd[] = ['expired', 'restored', 'grant_changed']

export function useReportSessions(options: ReportSessionOptions): ReportSessions {
  const enabled = options.enabled ?? LEARN_MEASUREMENT_CAPABILITIES.reports
  const session = shallowRef<ReportSession | null>(null)
  const denied = ref(false)
  const active = enabled && import.meta.client
  const client = active && (!options.viewer || !options.discover) ? useConvex() : null
  const viewer = active ? options.viewer ?? useReportViewer(client!) : null
  const discover = options.discover
    ?? (() => client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }))
  const transport = active && options.full ? options.transport ?? useReportTransport() : null
  let closed = false

  function end(target: ReportSession, reason: SessionEnd) {
    if (session.value !== target) return
    session.value = null
    if (reason === 'denied') denied.value = true
    else if (RESTART.includes(reason)) queueMicrotask(open)
  }

  function open() {
    if (!viewer || closed || denied.value) return
    session.value?.destroy('authority')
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
    denied.value = false
    open()
  }

  if (viewer) {
    watch(() => viewer.authority.value?.principal ?? null, () => {
      denied.value = false
      open()
    }, { immediate: true })
    watch(() => viewer.authority.value?.expiresAt, () => {
      const authority = viewer.authority.value
      if (!authority) return
      if (session.value?.principal === authority.principal) session.value.renew(authority)
      else if (!session.value) open()
    })
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) session.value?.destroy('restored')
    }
    window.addEventListener('pageshow', restored)
    onScopeDispose(() => {
      closed = true
      window.removeEventListener('pageshow', restored)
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
