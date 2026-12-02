<script setup lang="ts">
import { POPULATIONS, STATUS, type PopulationColumn } from './model'

const { column } = defineProps<{ column: PopulationColumn }>()
const status = computed(() => column.kind === 'not_admitted' ? 'not_admitted' as const : column.kind === 'withheld' ? 'withheld_population' as const : 'unreported' as const)
const label = computed(() => POPULATIONS.find(item => item.key === column.population)!.label)
const body = computed(() => column.kind === 'not_admitted' ? 'All four measures withheld for this population.' : STATUS[status.value].plain)
const admitted = computed(() => column.kind === 'not_admitted' && column.admission?.admitted === 0 ? '0 admitted. ' : '')
</script>

<template>
  <div
    :data-testid="`baseline-population-${column.population}-${column.kind}`"
    class="flex h-full flex-col gap-2 rounded-xl border border-dashed border-border bg-muted/30 p-4"
  >
    <LearnMeasurementReportStatusChip :status="status" />
    <p class="text-sm text-muted-foreground">{{ body }}</p>
    <p v-if="column.kind === 'not_admitted'" class="font-inter text-xs font-medium text-muted-foreground" data-testid="baseline-population-admission">{{ admitted }}{{ label }} joins only after owner approval.</p>
  </div>
</template>
