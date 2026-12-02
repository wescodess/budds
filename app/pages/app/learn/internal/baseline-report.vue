<script setup lang="ts">
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import { useReportSessions } from '~/components/learn/measurement-report/useReportSessions'

definePageMeta({ navActive: 'baseline-report' })
const reports = useReportSessions({ full: true })
const { status } = reports
useHead({ title: () => status.value === 'active' || status.value === 'denied' ? 'Baseline report' : 'Budds' })
watchEffect(() => {
  if (status.value === 'off' || status.value === 'not_found') showError({ statusCode: 404, statusMessage: 'Page not found' })
})
</script>

<template>
  <ReportScreen :reports="reports" />
</template>
