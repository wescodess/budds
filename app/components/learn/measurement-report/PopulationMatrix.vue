<script setup lang="ts">
import { METRICS, PLACEHOLDER_TILE, POPULATIONS, ROWS, type MeasureView, type MetricKey, type PlaceholderKind, type PopulationColumn, type PopulationKey } from './model'

const { columns, measures, placeholder = null, selected = null, synthetic = false } = defineProps<{
  columns: PopulationColumn[]
  measures: Map<string, MeasureView>
  placeholder?: PlaceholderKind | null
  selected?: string | null
  synthetic?: boolean
}>()
const emit = defineEmits<{ open: [id: string, element: HTMLElement] }>()
const tab = defineModel<PopulationKey>('tab', { default: 'today' })

const tileId = (population: PopulationKey, metric: MetricKey, horizon: number) => `${population}|${metric}|${horizon}`
const column = (population: PopulationKey) => columns.find(item => item.population === population)!
const collapsed = (population: PopulationKey) => {
  const kind = column(population).kind
  return kind === 'not_admitted' || (!placeholder && (kind === 'withheld' || kind === 'unreported'))
}
const rowLabel = (metric: MetricKey, horizon: number) => ({ name: METRICS[metric].name, detail: `Day ${horizon} · ${METRICS[metric].detail}` })
</script>

<template>
  <div>
    <div role="table" aria-label="Measures by population and horizon" :aria-colcount="POPULATIONS.length + 1" :aria-rowcount="ROWS.length + 1" class="hidden gap-3 md:grid md:grid-cols-[minmax(150px,180px)_repeat(3,minmax(0,1fr))]" data-testid="baseline-matrix">
      <div role="row" aria-rowindex="1" class="contents">
        <span role="columnheader" aria-colindex="1" class="sr-only" style="grid-row: 1; grid-column: 1">Measure</span>
        <div v-for="(population, index) in POPULATIONS" :key="population.key" role="columnheader" :aria-colindex="index + 2" class="px-1 pb-1" :style="{ gridRow: 1, gridColumn: index + 2 }">
          <p class="font-medium">{{ population.label }}</p>
          <p class="font-inter text-xs font-medium text-muted-foreground">{{ population.sub }}</p>
        </div>
      </div>
      <div v-for="([metric, horizon], rowIndex) in ROWS" :key="`${metric}-${horizon}`" role="row" :aria-rowindex="rowIndex + 2" class="contents">
        <div role="rowheader" aria-colindex="1" class="flex items-center pr-2" :style="{ gridRow: rowIndex + 2, gridColumn: 1 }">
          <div>
            <p class="font-medium">{{ rowLabel(metric, horizon).name }}</p>
            <p class="font-inter text-xs font-medium text-muted-foreground">{{ rowLabel(metric, horizon).detail }}</p>
          </div>
        </div>
        <template v-for="(population, index) in POPULATIONS" :key="population.key">
          <div v-if="collapsed(population.key) && rowIndex === 0" role="cell" :aria-rowspan="ROWS.length" :aria-colindex="index + 2" :style="{ gridRow: `2 / span ${ROWS.length}`, gridColumn: index + 2 }">
            <LearnMeasurementReportPopulationNotice :column="column(population.key)" />
          </div>
          <template v-else-if="collapsed(population.key)" />
          <div v-else-if="placeholder" role="cell" :aria-colindex="index + 2" :style="{ gridRow: rowIndex + 2, gridColumn: index + 2 }">
            <LearnMeasurementReportPlaceholderTile :status="PLACEHOLDER_TILE[placeholder].status" :note="PLACEHOLDER_TILE[placeholder].note" />
          </div>
          <div v-else role="cell" :aria-colindex="index + 2" :style="{ gridRow: rowIndex + 2, gridColumn: index + 2 }">
            <LearnMeasurementReportMeasureTile
              v-if="measures.get(tileId(population.key, metric, horizon))"
              :measure="measures.get(tileId(population.key, metric, horizon))!"
              :selected="selected === tileId(population.key, metric, horizon)"
              :synthetic="synthetic"
              @open="emit('open', tileId(population.key, metric, horizon), $event)"
            />
            <div v-else class="flex h-full min-h-28 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">No cell published for this measure.</div>
          </div>
        </template>
      </div>
    </div>

    <UiTabs v-model="tab" class="space-y-4 md:hidden" data-testid="baseline-matrix-mobile">
      <UiTabsList class="w-full" aria-label="Population">
        <UiTabsTrigger v-for="population in POPULATIONS" :key="population.key" :value="population.key">{{ population.short }}</UiTabsTrigger>
      </UiTabsList>
      <UiTabsContent v-for="population in POPULATIONS" :key="population.key" :value="population.key" class="space-y-4">
        <p class="font-inter text-xs font-medium text-muted-foreground">{{ population.sub }}</p>
        <LearnMeasurementReportPopulationNotice v-if="collapsed(population.key)" :column="column(population.key)" />
        <template v-else>
          <div v-for="[metric, horizon] in ROWS" :key="`${metric}-${horizon}`" class="space-y-2">
            <div>
              <p class="font-medium">{{ rowLabel(metric, horizon).name }}</p>
              <p class="font-inter text-xs font-medium text-muted-foreground">{{ rowLabel(metric, horizon).detail }}</p>
            </div>
            <LearnMeasurementReportPlaceholderTile v-if="placeholder" :status="PLACEHOLDER_TILE[placeholder].status" :note="PLACEHOLDER_TILE[placeholder].note" />
            <LearnMeasurementReportMeasureTile
              v-else-if="measures.get(tileId(population.key, metric, horizon))"
              :measure="measures.get(tileId(population.key, metric, horizon))!"
              :selected="selected === tileId(population.key, metric, horizon)"
              :synthetic="synthetic"
              @open="emit('open', tileId(population.key, metric, horizon), $event)"
            />
            <div v-else class="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">No cell published for this measure.</div>
          </div>
        </template>
      </UiTabsContent>
    </UiTabs>
  </div>
</template>
