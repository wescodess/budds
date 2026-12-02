<script setup lang="ts">
import { useReportDiscovery } from '~/components/learn/measurement-report/useReportDiscovery'
import { TriangleAlert } from '@lucide/vue'
import { useReportTransport } from '~/components/learn/measurement-report/useReportTransport'

definePageMeta({ navActive: 'baseline-report' })
useHead({ title: 'Baseline report' })
const { discovery, enabled, ready, failed, hasGrant, identity, load } = useReportDiscovery({ reload: true })
const transport = enabled ? useReportTransport() : null
watchEffect(() => {
  if (!enabled || (ready.value && !failed.value && !hasGrant.value)) showError({ statusCode: 404, statusMessage: 'Page not found' })
})
</script>

<template>
  <div class="min-h-full" data-testid="baseline-report-page">
    <LearnMeasurementReportBaselineReport v-if="transport && hasGrant && ready" :key="identity ?? undefined" :discovery="discovery" :transport="transport" :reload-discovery="load" />
    <div v-else-if="enabled && failed" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-discovery-failed">
      <LearnMeasurementReportBanner tone="destructive" :icon="TriangleAlert" title="The report didn’t load" body="Nothing is shown in its place. Try again in a moment." testid="baseline-banner-error" />
      <UiButton variant="outline" class="h-9 rounded-xl" @click="load()">Try again</UiButton>
    </div>
    <div v-else-if="enabled" class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8" aria-busy="true" data-testid="baseline-report-pending">
      <span class="sr-only">Loading the baseline report</span>
      <UiSkeleton class="h-24 w-full rounded-2xl" />
    </div>
  </div>
</template>
