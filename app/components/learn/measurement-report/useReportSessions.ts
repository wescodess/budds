import { computed, onScopeDispose, ref, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery, ReportTransport } from './model'
import { screenFor } from './reportDecision'
import { createReportSession, credentialOf, type ReportSession, type ServerClock, type SessionEnd } from './reportSession'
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
  now?: () => number
  reload?: () => void
}

const RESTART: readonly SessionEnd[] = ['expired', 'token_expired', 'clock', 'grant_changed']
let controllers = 0

export function useReportSessions(options: ReportSessionOptions): ReportSessions {
  const enabled = options.enabled ?? LEARN_MEASUREMENT_CAPABILITIES.reports
  const session = shallowRef<ReportSession | null>(null)
  const deniedAccount = useState<string | null>('learn-report-denied-account', () => null)
  const refused = useState<{ account: string, at: number, reason: 'denied' | 'unauthorized' } | null>('learn-report-refused-account', () => null)
  const discoveries = useState('learn-report-discovery-clock', () => 0)
  const invalidation = useState('learn-report-grant-invalidation', () => ({ epoch: 0, origin: 0 }))
  const active = enabled && import.meta.client
  const client = active && (!options.viewer || !options.discover) ? useConvex() : null
  const viewer = active ? options.viewer ?? useReportViewer(client!) : null
  const discover = options.discover
    ?? (() => client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }))
  const transport = active && options.full ? options.transport ?? useReportTransport() : null
  const id = ++controllers
  const denied = computed(() => !!viewer?.account.value && deniedAccount.value === viewer.account.value)
  const reload = options.reload ?? (() => window.location.reload())
  const hidden = ref(false)
  const clock: { value: ServerClock } = { value: null }
  const mismatch = computed(() => viewer?.mismatch.value ?? false)
  let closed = false
  const signedOut = ref(false)
  let spent: string | null = null
  const runRefusals = new Map<string, Map<string, 'refused' | 'closed'>>()
  const refusalsOf = (account: string) => runRefusals.get(account) ?? runRefusals.set(account, new Map()).get(account)!

  function end(target: ReportSession, reason: SessionEnd) {
    if (session.value !== target) return
    session.value = null
    if (reason === 'denied') deniedAccount.value = viewer?.account.value ?? null
    if (reason === 'unauthorized') {
      signedOut.value = true
      void Promise.resolve(viewer?.refresh?.()).catch(() => {})
    }
    if (reason === 'token_expired') spent = target.credential
    if (reason === 'expired' || reason === 'grant_changed') invalidation.value = { epoch: invalidation.value.epoch + 1, origin: id }
    if (RESTART.includes(reason)) queueMicrotask(open)
  }

  function open() {
    session.value?.destroy('invalidated')
    if (!viewer || closed || hidden.value || mismatch.value || denied.value) return
    const authority = viewer.current()
    if (!authority || credentialOf(authority) === spent) return
    signedOut.value = false
    const next = createReportSession({
      authority, discover, transport, now: options.now, onEnd: end, clock,
      owns: principal => viewer.current()?.principal === principal,
      onNoGrant: () => { invalidation.value = { epoch: invalidation.value.epoch + 1, origin: id } },
      stamp: () => ++discoveries.value,
      onGrantRefused: (reason) => {
        const at = ++discoveries.value
        refused.value = { account: viewer.account.value ?? '', at, reason }
        return at
      },
      onGrantConfirmed: (listedFrom) => {
        if (refused.value && refused.value.account === (viewer.account.value ?? '') && listedFrom > refused.value.at) refused.value = null
      },
      runRefusals: refusalsOf(authority.principal),
      installed: () => viewer.current(),
    })
    session.value = next
    void next.start()
  }

  function retry() {
    open()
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
    watch(refused, (next, previous) => {
      if (next && next.at !== previous?.at && next.account === (viewer.account.value ?? '')) session.value?.refusedElsewhere(next.at, next.reason)
    })
    watch(denied, (value) => {
      if (value) session.value?.destroy('denied')
      else if (!session.value) open()
    })
    watch(() => invalidation.value.epoch, () => {
      if (invalidation.value.origin !== id && session.value) open()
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

  const waitingForCredential = computed(() => !!viewer?.account.value && !session.value && !signedOut.value && !mismatch.value && !denied.value && !hidden.value)
  const credentialLate = ref(false)
  let credentialTimer: ReturnType<typeof setTimeout> | undefined
  if (viewer) {
    watch(() => [waitingForCredential.value, viewer.account.value] as const, ([waiting]) => {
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
    if (!current && (viewer?.stalled?.value || credentialLate.value) && !mismatch.value && !denied.value) return 'auth_failed'
    const phase = !current ? 'waiting'
      : (current.state.grantRefused || (!!viewer?.account.value && refused.value?.account === viewer.account.value)) && current.state.phase === 'ready'
        ? !current.state.rechecking && (current.state.discoveryErrored || current.state.facts.attempt?.ok === false) ? 'failed' : 'waiting'
        : ({ discovering: 'waiting', ready: 'active', no_grant: 'not_found', failed: 'failed' } as const)[current.state.phase]
    return screenFor(mismatch.value ? 'mismatch' : denied.value ? 'denied' : 'live', phase) as ReportStatus
  })
  return { status, session, retry, reload }
}
