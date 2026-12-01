<script setup lang="ts">
import { useReportDiscovery } from '~/components/learn/measurement-report/useReportDiscovery'
import { useReportTransport } from '~/components/learn/measurement-report/useReportTransport'

useHead({ title: 'Baseline report' })
const { discovery, enabled, ready, hasGrant } = useReportDiscovery()
const transport = enabled ? useReportTransport() : null
watchEffect(() => {
  if (!enabled || (ready.value && !hasGrant.value)) showError({ statusCode: 404, statusMessage: 'Page not found' })
})
</script>

<template>
  <div class="min-h-full" data-testid="baseline-report-page">
    <LearnMeasurementReportBaselineReport v-if="transport && hasGrant" :discovery="discovery" :transport="transport" />
    <div v-else-if="enabled" class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8" aria-busy="true" data-testid="baseline-report-pending">
      <span class="sr-only">Loading the baseline report</span>
      <UiSkeleton class="h-24 w-full rounded-2xl" />
    </div>
  </div>
</template>
