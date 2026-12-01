<script setup lang="ts">
import { POPULATIONS, STATUS, type PopulationColumn } from './model'

const { column } = defineProps<{ column: PopulationColumn }>()
const status = computed(() => column.kind === 'not_admitted' ? 'not_admitted' as const : column.kind === 'withheld' ? 'withheld_population' as const : 'unreported' as const)
const label = computed(() => POPULATIONS.find(item => item.key === column.population)!.label)
const body = computed(() => column.kind === 'not_admitted' ? `${label.value} joins only after owner approval.` : STATUS[status.value].plain)
</script>

<template>
  <div
    :data-testid="`baseline-population-${column.population}-${column.kind}`"
    class="flex h-full flex-col gap-2 rounded-xl border border-dashed border-border bg-muted/30 p-4"
  >
    <LearnMeasurementReportStatusChip :status="status" />
    <p class="text-sm text-muted-foreground">{{ body }}</p>
  </div>
</template>
