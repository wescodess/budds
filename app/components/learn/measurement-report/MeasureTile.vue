<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { METRICS, POPULATIONS, STATUS, denominator, formatValue, isValued, statusKey, type MeasureView, type StratumView } from './model'

const { measure, selected = false, synthetic = false } = defineProps<{
  measure: MeasureView
  selected?: boolean
  synthetic?: boolean
}>()
defineEmits<{ open: [element: HTMLElement] }>()

const main = computed(() => measure.strata[0]!)
const counts = computed(() => denominator(main.value.cell))
const valued = computed(() => isValued(main.value.cell))
const pendingCount = computed(() => {
  const value = main.value.cell.counts
  return value ? value.notYetDue : 0
})
const population = computed(() => POPULATIONS.find(item => item.key === measure.population)!)
const label = computed(() => `${METRICS[measure.metric].name}, day ${measure.horizon}, ${population.value.label}`)
function line(stratum: StratumView) {
  const value = denominator(stratum.cell)
  if (stratum.cell.counts === null) return null
  return isValued(stratum.cell) && value ? { value: formatValue(measure.metric, stratum.cell.observedValue), count: `· ${value.n}/${value.d}` } : { value: '—', count: '' }
}
</script>

<template>
  <button
    type="button"
    aria-haspopup="dialog"
    :data-testid="`baseline-tile-${measure.population}-${measure.metric}-${measure.horizon}`"
    :class="['flex h-full w-full flex-col gap-3 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
             selected ? 'border-primary ring-[3px] ring-ring/30' : 'border-border']"
    @click="$emit('open', $event.currentTarget as HTMLElement)"
  >
    <span class="sr-only">{{ label }}:</span>
    <span class="flex w-full items-start justify-between gap-2">
      <LearnMeasurementReportStatusChip :status="statusKey(main.cell)" :synthetic="synthetic" />
      <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </span>
    <span v-if="valued && counts" class="block">
      <span class="block text-lg font-semibold tabular-nums">{{ formatValue(measure.metric, main.cell.observedValue) }}</span>
      <span class="block font-inter text-xs font-medium text-muted-foreground">
        {{ counts.n }} of {{ counts.d }} {{ counts.label }}{{ main.cell.status === 'partial_observed' ? ', observed only' : '' }}
      </span>
    </span>
    <span v-else class="block text-sm text-muted-foreground">
      {{ pendingCount ? `${pendingCount} not yet due` : STATUS[statusKey(main.cell)].plain }}
    </span>
    <LearnMeasurementReportIntervalChart v-if="valued" :cell="main.cell" compact />
    <span v-if="measure.strata.length > 1" class="block w-full space-y-1 border-t border-border pt-2">
      <span v-for="stratum in measure.strata" :key="stratum.key" class="flex items-baseline justify-between gap-2">
        <span class="font-inter text-xs font-medium text-muted-foreground">{{ stratum.short }}</span>
        <span class="text-sm tabular-nums">
          <span v-if="line(stratum) === null" class="text-muted-foreground">Withheld</span>
          <template v-else>{{ line(stratum)!.value }} <span class="text-muted-foreground">{{ line(stratum)!.count }}</span></template>
        </span>
      </span>
    </span>
  </button>
</template>
