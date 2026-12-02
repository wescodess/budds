import { computed, onMounted, onScopeDispose, ref, watch, type ComputedRef, type Ref } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery } from './model'
import { useReportViewer } from './useReportViewer'

const MAX_TIMER = 2_147_483_647
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let generation = 0
let inflight: { owner: string, promise: Promise<void> } | null = null
const loaders = new Set<() => Promise<void>>()

export function currentDiscovery(value: ReportDiscovery | null, at: number): ReportDiscovery | null {
  if (value?.status !== 'available') return value
  const grants = value.grants.filter(grant => grant.expiresAt > at)
  return grants.length === value.grants.length ? value : { ...value, grants }
}

export function useReportDiscovery(options: { reload?: boolean } = {}): {
  discovery: ComputedRef<ReportDiscovery | null>, enabled: boolean, ready: Ref<boolean>, loading: Ref<boolean>, failed: Ref<boolean>, hasGrant: Ref<boolean>,
  identity: ComputedRef<string | null>, mismatch: ComputedRef<boolean>, confirmOwner: () => string | null, load: () => Promise<void>
} {
  const enabled = LEARN_MEASUREMENT_CAPABILITIES.reports
  const stored = useState<ReportDiscovery | null>('learn-report-discovery', () => null)
  const owner = useState<string | null>('learn-report-discovery-owner', () => null)
  const failed = useState('learn-report-discovery-failed', () => false)
  const loading = useState('learn-report-discovery-loading', () => false)
  const clock = useState('learn-report-discovery-clock', () => Date.now())
  const client = enabled && import.meta.client ? useConvex() : null
  const viewer = client ? useReportViewer(client) : null
  const identity = computed(() => viewer?.identity.value ?? null)
  const mismatch = computed(() => viewer?.mismatch.value ?? false)
  const settled = ref(!options.reload)

  function confirmOwner() {
    const confirmed = viewer?.confirm() ?? null
    return confirmed && confirmed === owner.value ? confirmed : null
  }

  function reset(next: string | null) {
    generation++
    inflight = null
    clearTimeout(expiryTimer)
    stored.value = null
    failed.value = false
    loading.value = false
    owner.value = next
  }

  function prune() {
    clock.value = Date.now()
    const next = currentDiscovery(stored.value, clock.value)
    if (next === stored.value) return false
    stored.value = next
    return true
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer)
    const grants = stored.value?.status === 'available' ? stored.value.grants : []
    if (!grants.length || !loaders.size) return
    const next = Math.min(...grants.map(grant => grant.expiresAt))
    expiryTimer = setTimeout(() => {
      const reload = loaders.values().next().value
      if (prune()) void reload?.()
      else scheduleExpiry()
    }, Math.min(Math.max(next - Date.now(), 0), MAX_TIMER))
  }

  function fetchDiscovery(target: string) {
    if (inflight?.owner === target) return inflight.promise
    const token = ++generation
    const entry = { owner: target, promise: Promise.resolve() }
    inflight = entry
    loading.value = true
    entry.promise = (async () => {
      try {
        if (viewer!.confirm() !== target) return
        const response = await client!.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION })
        if (token !== generation || viewer!.confirm() !== target) return
        clock.value = Date.now()
        stored.value = currentDiscovery(response, clock.value)
        failed.value = false
        scheduleExpiry()
      } catch {
        if (token === generation && identity.value === target) failed.value = true
      } finally {
        if (inflight === entry) {
          inflight = null
          loading.value = false
        }
      }
    })()
    return entry.promise
  }

  async function load() {
    const target = identity.value
    if (!client || !target) return
    if (owner.value !== target) reset(target)
    try {
      await fetchDiscovery(target)
    } finally {
      settled.value = true
    }
  }

  if (viewer) {
    loaders.add(load)
    watch(identity, (next) => {
      if (owner.value === next) return
      reset(next)
      if (next) void load()
    })
    const resume = (event: Event) => {
      if (document.visibilityState === 'hidden') return
      viewer.confirm()
      if ((event as PageTransitionEvent).persisted) {
        if (stored.value !== null || failed.value) reset(identity.value)
        void load()
      } else if (prune()) void load()
      else scheduleExpiry()
    }
    onMounted(() => {
      if (owner.value !== identity.value) reset(identity.value)
      prune()
      if (identity.value && (options.reload || (!stored.value && !failed.value))) void load()
      document.addEventListener('visibilitychange', resume)
      window.addEventListener('focus', resume)
      window.addEventListener('pageshow', resume)
    })
    onScopeDispose(() => {
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      loaders.delete(load)
      if (!loaders.size) clearTimeout(expiryTimer)
    })
  }

  const discovery = computed(() => {
    if (viewer && (!identity.value || owner.value !== identity.value)) return null
    return currentDiscovery(stored.value, clock.value)
  })
  const ready = computed(() => !enabled || (!!identity.value && settled.value && (discovery.value !== null || failed.value)))
  const hasGrant = computed(() => discovery.value?.status === 'available' && discovery.value.grants.length > 0)
  return { discovery, enabled, ready, loading, failed, hasGrant, identity, mismatch, confirmOwner, load }
}
