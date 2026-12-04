<script setup lang="ts">
import { Info } from '@lucide/vue'
import type { ReportSessions } from './useReportSessions'

const { reports } = defineProps<{ reports: ReportSessions }>()
const { status, session, retry, reload } = reports
const root = useTemplateRef<HTMLElement>('root')
let handoff = false
function retryFrom() {
  handoff = true
  retry()
}
let carried = false
watch(() => session.value, (next, previous) => {
  const active = document.activeElement
  if (previous && next !== previous) carried = !!active && active !== document.body && (!!root.value?.contains(active) || !!active.closest('[data-report-portal]'))
  if (next && carried) {
    handoff = true
    carried = false
  }
}, { flush: 'pre' })
watch(status, (next, previous) => {
  const active = document.activeElement
  if (previous === 'active' && next !== 'active' && !!active && active !== document.body && (!!root.value?.contains(active) || !!active.closest('[data-report-portal]'))) handoff = true
}, { flush: 'pre' })
watch([status, () => session.value?.id], async ([next]) => {
  if (!handoff || next === 'waiting') return
  handoff = false
  await nextTick()
  if (document.activeElement && document.activeElement !== document.body) return
  root.value?.querySelector<HTMLElement>('[data-testid="baseline-heading"], [data-testid="baseline-discovery-retry"]')?.focus()
})
</script>

<template>
  <div ref="root" class="min-h-full" data-testid="baseline-report-page" :data-report-status="status">
    <LearnMeasurementReportBaselineReport v-if="status === 'active' && session" :key="session.id" :session="session" />
    <LearnMeasurementReportBaselineReport v-else-if="status === 'denied'" key="denied" :session="null" />
    <div v-else-if="status === 'failed'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-discovery-failed">
      <UiSkeleton class="h-24 w-full rounded-2xl" />
      <p role="alert" class="font-inter text-sm font-medium text-muted-foreground" data-testid="baseline-discovery-error">Couldn’t connect. Try again in a moment.</p>
      <UiButton variant="outline" class="h-9 rounded-xl" data-testid="baseline-discovery-retry" @click="retryFrom">Try again</UiButton>
    </div>
    <div v-else-if="status === 'mismatch'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-mismatch">
      <LearnMeasurementReportBanner tone="muted" :icon="Info" title="Your sign-in changed" body="Reload the page to continue." testid="baseline-banner-mismatch" />
      <UiButton variant="outline" class="h-9 rounded-xl" data-testid="baseline-mismatch-reload" @click="reload()">Reload</UiButton>
    </div>
    <div v-else-if="status === 'auth_failed'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-auth-failed">
      <UiSkeleton class="h-24 w-full rounded-2xl" />
      <p class="font-inter text-sm font-medium text-muted-foreground">Reload the page to continue.</p>
      <UiButton variant="outline" class="h-9 rounded-xl" data-testid="baseline-auth-reload" @click="reload()">Reload</UiButton>
    </div>
    <div v-else-if="status === 'signed_out'" class="mx-auto w-full max-w-7xl space-y-3 px-4 py-6 sm:px-6 lg:py-8" data-testid="baseline-report-signed-out">
      <UiSkeleton class="h-24 w-full rounded-2xl" />
      <UiButton as-child variant="outline" class="h-9 rounded-xl">
        <NuxtLink to="/app" data-testid="baseline-signed-out-home">Go back home</NuxtLink>
      </UiButton>
    </div>
    <div v-else-if="status !== 'off'" class="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:py-8" aria-busy="true" data-testid="baseline-report-pending">
      <span class="sr-only">Loading</span>
      <UiSkeleton class="h-24 w-full rounded-2xl" />
    </div>
  </div>
</template>
