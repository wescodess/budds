<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue'
import { useReportDiscovery } from '~/components/learn/measurement-report/useReportDiscovery'
import { useReportTransport } from '~/components/learn/measurement-report/useReportTransport'

definePageMeta({ navActive: 'baseline-report' })
const { discovery, enabled, ready, loading, failed, hasGrant, identity, mismatch, confirmOwner, load } = useReportDiscovery({ reload: true })
const transport = enabled ? useReportTransport(confirmOwner) : null
const visible = computed(() => !!transport && hasGrant.value && ready.value)
const confirmViewer = () => confirmOwner() !== null
useHead({ title: () => visible.value ? 'Baseline report' : 'Budds' })

watchEffect(() => {
  if (!enabled || (ready.value && !loading.value && !failed.value && !hasGrant.value)) showError({ statusCode: 404, statusMessage: 'Page not found' })
})
watch(mismatch, (value) => { if (value) reloadNuxtApp({ persistState: false }) }, { immediate: true })
function restored(event: PageTransitionEvent) {
  if (event.persisted) reloadNuxtApp({ persistState: false })
}
onMounted(() => window.addEventListener('pageshow', restored))
onBeforeUnmount(() => window.removeEventListener('pageshow', restored))
</script>

<template>
  <div class="min-h-full" data-testid="baseline-report-page">
    <LearnMeasurementReportBaselineReport v-if="visible && transport" :key="identity ?? undefined" :discovery="discovery" :transport="transport" :reload-discovery="load" :confirm-viewer="confirmViewer" />
    <div v-else-if="enabled && failed && identity" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-discovery-failed">
      <LearnMeasurementReportBanner tone="destructive" :icon="TriangleAlert" title="The report didn’t load" body="Nothing is shown in its place. Try again in a moment." testid="baseline-banner-error" />
      <UiButton variant="outline" class="h-9 rounded-xl" @click="load()">Try again</UiButton>
    </div>
    <div v-else-if="enabled" class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8" aria-busy="true" data-testid="baseline-report-pending">
      <span class="sr-only">Loading</span>
      <UiSkeleton class="h-24 w-full rounded-2xl" />
    </div>
  </div>
</template>
