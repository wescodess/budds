<script setup lang="ts">
import { Info, TriangleAlert } from '@lucide/vue'
import type { ReportSessions } from './useReportSessions'

const { reports } = defineProps<{ reports: ReportSessions }>()
const { status, session, retry } = reports
</script>

<template>
  <div class="min-h-full" data-testid="baseline-report-page" :data-report-status="status">
    <LearnMeasurementReportBaselineReport v-if="status === 'active' && session" :key="session.id" :session="session" />
    <LearnMeasurementReportBaselineReport v-else-if="status === 'denied'" key="denied" :session="null" />
    <div v-else-if="status === 'failed'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-discovery-failed">
      <LearnMeasurementReportBanner tone="destructive" :icon="TriangleAlert" title="The report didn’t load" body="Nothing is shown in its place. Try again in a moment." testid="baseline-banner-error" />
      <UiButton variant="outline" class="h-9 rounded-xl" @click="retry()">Try again</UiButton>
    </div>
    <div v-else-if="status === 'unconfirmed'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-unconfirmed">
      <LearnMeasurementReportBanner tone="muted" :icon="Info" title="Couldn’t confirm your sign-in" body="Check your connection, then try again." testid="baseline-banner-unconfirmed" />
      <UiButton variant="outline" class="h-9 rounded-xl" data-testid="baseline-unconfirmed-retry" @click="retry()">Try again</UiButton>
    </div>
    <div v-else-if="status !== 'off'" class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8" aria-busy="true" data-testid="baseline-report-pending">
      <span class="sr-only">Loading</span>
      <UiSkeleton class="h-24 w-full rounded-2xl" />
    </div>
  </div>
</template>
