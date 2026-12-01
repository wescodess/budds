<script setup lang="ts">
import { STATUS, type PopulationColumn } from './model'

const { column } = defineProps<{ column: PopulationColumn }>()
const status = computed(() => column.kind === 'not_admitted' ? 'not_admitted' as const : column.kind === 'withheld' ? 'withheld_population' as const : 'unreported' as const)
const body = computed(() => column.kind === 'not_admitted' ? 'All four measures withheld for this population.' : STATUS[status.value].plain)
const countLine = computed(() => {
  if (column.kind !== 'not_admitted') return column.kind === 'withheld' ? 'Counts withheld.' : null
  const admission = column.admission
  if (!admission || admission.considered === null || admission.admitted === null) return 'Counts withheld to protect small groups. Joins only after owner approval.'
  return `${admission.considered} considered, ${admission.admitted} admitted. Joins only after owner approval.`
})
</script>

<template>
  <div
    :data-testid="`baseline-population-${column.population}-${column.kind}`"
    class="flex h-full flex-col gap-2 rounded-xl border border-dashed border-border bg-muted/30 p-4"
  >
    <LearnMeasurementReportStatusChip :status="status" />
    <p class="text-sm text-muted-foreground">{{ body }}</p>
    <p v-if="countLine" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-population-counts">{{ countLine }}</p>
  </div>
</template>
