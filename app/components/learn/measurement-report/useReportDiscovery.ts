import { computed, ref, type Ref } from 'vue'
import { api } from '#convex/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '#shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '#shared/learn-v2-measurement-report'
import type { ReportDiscovery } from './model'

export function useReportDiscovery(): { discovery: Ref<ReportDiscovery | null | undefined>, enabled: boolean, ready: Ref<boolean>, hasGrant: Ref<boolean> } {
  const enabled = LEARN_MEASUREMENT_CAPABILITIES.reports
  const query = enabled && import.meta.client
    ? useConvexQuery(api.learnV2MeasurementReports.discoverReports, { version: LEARN_V2_MEASUREMENT_REPORT_VERSION }, { ssr: false })
    : null
  const discovery = (query?.data ?? ref(null)) as Ref<ReportDiscovery | null | undefined>
  const ready = computed(() => !enabled || discovery.value !== null && discovery.value !== undefined)
  const hasGrant = computed(() => discovery.value?.status === 'available' && discovery.value.grants.length > 0)
  return { discovery, enabled, ready, hasGrant }
}
