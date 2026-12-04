<script setup lang="ts">
import { METRICS, formatRange, formatValue, metricKey, type ReportCell } from './model'

const { cell, compact = false } = defineProps<{ cell: ReportCell, compact?: boolean }>()
const metric = computed(() => metricKey(cell))
const span = computed(() => metric.value === 'vlg' ? { min: -100, max: 100 } : { min: 0, max: 1 })
const x = (value: number) => `${((value - span.value.min) / (span.value.max - span.value.min) * 100).toFixed(2)}%`
const bounds = computed(() => cell.missingOutcomeBounds && cell.missingOutcomeBounds.lower !== cell.missingOutcomeBounds.upper ? cell.missingOutcomeBounds : null)
const interval = computed(() => cell.confidenceInterval)
const ticks = computed(() => metric.value === 'vlg' ? ['−100', '0', '+100'] : ['0%', '50%', '100%'])
const label = computed(() => `${METRICS[metric.value].name}: observed ${formatValue(metric.value, cell.observedValue)}, missing-outcome bounds ${formatRange(metric.value, cell.missingOutcomeBounds)}, 95% interval ${interval.value ? formatRange(metric.value, interval.value) : 'none'}`)
</script>

<template>
  <div class="w-full" role="img" :aria-label="label" data-testid="baseline-interval-chart">
    <div :class="['relative rounded-md bg-muted/60', compact ? 'h-6' : 'h-8']">
      <div v-if="metric === 'vlg'" class="absolute inset-y-0 w-px bg-border" :style="{ left: x(0) }" />
      <div
        v-if="bounds"
        class="absolute top-1/2 h-2.5 -translate-y-1/2 rounded-full bg-muted-foreground/25 ring-1 ring-muted-foreground/30"
        :style="{ left: x(bounds.lower), width: `calc(${x(bounds.upper)} - ${x(bounds.lower)})` }"
      />
      <template v-if="interval">
        <div class="absolute top-1/2 h-px -translate-y-1/2 bg-foreground/70" :style="{ left: x(interval.lower), width: `calc(${x(interval.upper)} - ${x(interval.lower)})` }" />
        <div class="absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-foreground/70" :style="{ left: x(interval.lower) }" />
        <div class="absolute top-1/2 h-2.5 w-px -translate-y-1/2 bg-foreground/70" :style="{ left: x(interval.upper) }" />
      </template>
      <div
        v-if="cell.observedValue !== null"
        class="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-foreground"
        :style="{ left: x(cell.observedValue) }"
      />
    </div>
    <div v-if="!compact" class="mt-1 flex justify-between font-inter text-[11px] font-medium tabular-nums text-muted-foreground" aria-hidden="true">
      <span v-for="tick in ticks" :key="tick">{{ tick }}</span>
    </div>
  </div>
</template>
