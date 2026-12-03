<script setup lang="ts">
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { useReportSessions } from '~/components/learn/measurement-report/useReportSessions'

definePageMeta({ navActive: 'baseline-report' })
const reports = useReportSessions({ full: true })
const { status } = reports
useHead({ title: () => status.value === 'active' || status.value === 'denied' ? 'Baseline report' : 'Budds' })
const route = useRoute()
watchEffect(() => {
  if (status.value !== 'off' && status.value !== 'not_found') return
  showError(createError({ status: 404, fatal: false, statusText: `Page not found: ${route.fullPath}`, data: { path: route.fullPath } }))
})
</script>

<template>
  <ReportScreen :reports="reports" />
</template>
