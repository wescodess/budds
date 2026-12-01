import { computed, onMounted, onScopeDispose, ref, type Ref } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery } from './model'

const MAX_TIMER = 2_147_483_647
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let consumers = 0

export function useReportDiscovery(options: { reload?: boolean } = {}): {
  discovery: Ref<ReportDiscovery | null>, enabled: boolean, ready: Ref<boolean>, failed: Ref<boolean>, hasGrant: Ref<boolean>, load: () => Promise<void>
} {
  const enabled = LEARN_MEASUREMENT_CAPABILITIES.reports
  const discovery = useState<ReportDiscovery | null>('learn-report-discovery', () => null)
  const failed = useState('learn-report-discovery-failed', () => false)
  const client = enabled && import.meta.client ? useConvex() : null
  const settled = ref(!options.reload)

  function scheduleExpiry() {
    clearTimeout(expiryTimer)
    const grants = discovery.value?.status === 'available' ? discovery.value.grants : []
    if (!grants.length) return
    const next = Math.min(...grants.map(grant => grant.expiresAt))
    expiryTimer = setTimeout(() => {
      const current = discovery.value
      if (current?.status === 'available') discovery.value = { ...current, grants: current.grants.filter(grant => grant.expiresAt > Date.now()) }
      void load()
    }, Math.min(Math.max(next - Date.now(), 0), MAX_TIMER))
  }

  async function load() {
    if (!client) return
    try {
      discovery.value = await client.mutation(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION })
      failed.value = false
      scheduleExpiry()
    } catch {
      failed.value = true
    } finally {
      settled.value = true
    }
  }

  if (client) {
    consumers++
    onMounted(() => { if (options.reload || (!discovery.value && !failed.value)) void load() })
    onScopeDispose(() => { if (--consumers === 0) clearTimeout(expiryTimer) })
  }
  const ready = computed(() => !enabled || (settled.value && (discovery.value !== null || failed.value)))
  const hasGrant = computed(() => discovery.value?.status === 'available' && discovery.value.grants.length > 0)
  return { discovery, enabled, ready, failed, hasGrant, load }
}
