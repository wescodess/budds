<script setup lang="ts">
import { computed, useId } from 'vue'
import { RotateCcw, Table2 } from '@lucide/vue'
import type {
  CurveSliderPlotterEvaluation,
  CurveSliderPlotterSpec,
} from '#shared/learn-m4-microlabs'
import {
  buildCurvePlotGeometry,
  formatMicroLabNumber,
} from '~/utils/learn-m4-microlab-ui'
import MicroLabAccessibleTable from './MicroLabAccessibleTable.vue'

const props = defineProps<{
  spec: CurveSliderPlotterSpec
  evaluation: CurveSliderPlotterEvaluation
  controlsDisabled: boolean
  showAccessibleFallback: boolean
}>()

const emit = defineEmits<{
  'update-parameter': [payload: { paramId: string, value: number }]
  'reset-parameters': []
  'toggle-fallback': []
}>()

const instanceId = useId()
const clipPathId = `${instanceId}-curve-clip`

const geometry = computed(() => buildCurvePlotGeometry(props.spec, props.evaluation, 680, 316))

const primaryCurve = computed(() => props.evaluation.curves[0] ?? null)

const frameHeaderTitle = computed(() => {
  const firstLabel = props.spec.curves[0]?.label ?? 'Coordinate plot'
  if (props.spec.curves.length > 1) {
    return `${firstLabel} (+${props.spec.curves.length - 1} more)`
  }
  return firstLabel
})

const originSampleY = computed<number | null>(() => {
  const curve = primaryCurve.value
  if (!curve) return null
  const exactZero = curve.points.find(point => Math.abs(point.x) < 1e-9)
  return exactZero?.y ?? null
})

const sliderGridClass = computed(() => {
  const count = props.spec.parameters.length
  if (count <= 1) return 'grid grid-cols-1 gap-3'
  if (count === 2) return 'grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2'
  return 'grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2 md:grid-cols-3'
})

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

function handleSliderInput(paramId: string, event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const parsed = Number(target.value)
  if (Number.isFinite(parsed)) {
    emit('update-parameter', { paramId, value: parsed })
  }
}

function formatParamValue(paramId: string, unit: string): string {
  const val = props.evaluation.resolvedParameters[paramId]
  const formatted = val !== undefined ? formatMicroLabNumber(val, 2) : '0'
  return unit ? `${formatted} ${unit}` : formatted
}
</script>

<template>
  <section
    aria-label="Curve and slider plotter"
    data-testid="microlab-curve-frame"
    class="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 sm:px-[18px]">
      <span
        data-testid="microlab-curve-header-title"
        class="font-inter text-xs font-semibold text-foreground break-words"
      >
        {{ frameHeaderTitle }}
      </span>
      <button
        type="button"
        data-testid="microlab-fallback-toggle"
        :aria-pressed="showAccessibleFallback"
        :disabled="controlsDisabled"
        :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
        @click="emit('toggle-fallback')"
      >
        <Table2 class="size-4 shrink-0" aria-hidden="true" />
        <span>{{ showAccessibleFallback ? 'Show coordinate plot' : 'Accessible table' }}</span>
      </button>
    </div>

    <div class="flex flex-col gap-3.5 p-3 sm:p-[18px]">
      <template v-if="showAccessibleFallback">
        <p
          data-testid="microlab-curve-fallback-summary"
          class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words"
        >
          {{ evaluation.accessibleFallback.summary }}
        </p>
        <MicroLabAccessibleTable
          caption="Sampled numeric points"
          :columns="evaluation.accessibleFallback.columns"
          :rows="evaluation.accessibleFallback.rows"
        />
      </template>

      <template v-else>
        <svg
          data-testid="microlab-curve-svg"
          class="block h-auto w-full max-w-full"
          :viewBox="`0 0 ${geometry.width} ${geometry.height}`"
          role="img"
          :aria-label="evaluation.accessibleFallback.summary"
        >
          <defs>
            <clipPath :id="clipPathId">
              <rect
                :x="geometry.padLeft"
                :y="geometry.padTop"
                :width="geometry.plotWidth"
                :height="geometry.plotHeight"
              />
            </clipPath>
          </defs>

          <rect
            :x="geometry.padLeft"
            :y="geometry.padTop"
            :width="geometry.plotWidth"
            :height="geometry.plotHeight"
            rx="6"
            fill="var(--background)"
            stroke="var(--border)"
            stroke-width="1"
          />

          <g aria-hidden="true">
            <template
              v-for="tick in geometry.xTicks"
              :key="`xtick-${tick.value}`"
            >
              <line
                :x1="tick.coord.toFixed(1)"
                :y1="geometry.padTop"
                :x2="tick.coord.toFixed(1)"
                :y2="geometry.height - geometry.padBottom"
                stroke="var(--border)"
                stroke-width="1"
              />
              <text
                :x="tick.coord.toFixed(1)"
                :y="geometry.height - geometry.padBottom + 16"
                text-anchor="middle"
                fill="var(--muted-foreground)"
                class="font-mono text-[10.5px]"
              >
                {{ tick.label }}
              </text>
            </template>

            <template
              v-for="tick in geometry.yTicks"
              :key="`ytick-${tick.value}`"
            >
              <line
                :x1="geometry.padLeft"
                :y1="tick.coord.toFixed(1)"
                :x2="geometry.width - geometry.padRight"
                :y2="tick.coord.toFixed(1)"
                stroke="var(--border)"
                stroke-width="1"
              />
              <text
                :x="geometry.padLeft - 8"
                :y="(tick.coord + 3.5).toFixed(1)"
                text-anchor="end"
                fill="var(--muted-foreground)"
                class="font-mono text-[10.5px]"
              >
                {{ tick.label }}
              </text>
            </template>

            <line
              v-if="geometry.yZeroCoord !== null"
              :x1="geometry.padLeft"
              :y1="geometry.yZeroCoord.toFixed(1)"
              :x2="geometry.width - geometry.padRight"
              :y2="geometry.yZeroCoord.toFixed(1)"
              stroke="var(--input)"
              stroke-width="1.3"
            />
            <line
              v-if="geometry.xZeroCoord !== null"
              :x1="geometry.xZeroCoord.toFixed(1)"
              :y1="geometry.padTop"
              :x2="geometry.xZeroCoord.toFixed(1)"
              :y2="geometry.height - geometry.padBottom"
              stroke="var(--input)"
              stroke-width="1.3"
            />

            <line
              v-for="ann in geometry.annotationLines"
              :key="`ann-${ann.id}`"
              :x1="ann.xCoord.toFixed(1)"
              :y1="geometry.padTop"
              :x2="ann.xCoord.toFixed(1)"
              :y2="geometry.height - geometry.padBottom"
              stroke="var(--input)"
              stroke-width="1.2"
              stroke-dasharray="5 4"
            />
          </g>

          <g :clip-path="`url(#${clipPathId})`">
            <path
              v-for="curve in geometry.series"
              :key="`series-${curve.id}`"
              :d="curve.pathD"
              fill="none"
              :stroke="curve.strokeToken"
              :stroke-dasharray="curve.strokeDasharray"
              stroke-width="2.6"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle
              v-for="marker in geometry.referenceMarkers"
              :key="`ref-${marker.id}`"
              :cx="marker.cx.toFixed(1)"
              :cy="marker.cy.toFixed(1)"
              r="5"
              fill="var(--background)"
              stroke="var(--chart-2)"
              stroke-width="2.2"
            />
          </g>

          <text
            :x="geometry.width - geometry.padRight"
            :y="geometry.height - 6"
            text-anchor="end"
            fill="var(--muted-foreground)"
            class="font-inter text-[11px] font-medium"
          >
            {{ spec.xAxisLabel }}
          </text>
          <text
            :x="geometry.padLeft"
            :y="geometry.padTop - 10"
            text-anchor="start"
            fill="var(--muted-foreground)"
            class="font-inter text-[11px] font-medium"
          >
            {{ spec.yAxisLabel }}
          </text>
        </svg>

        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 font-inter text-xs font-medium text-muted-foreground">
          <span
            v-for="curve in geometry.series"
            :key="`legend-${curve.id}`"
            class="inline-flex items-center gap-1.5"
          >
            <span
              class="h-[3px] w-3.5 shrink-0 rounded-full"
              :style="{ backgroundColor: curve.strokeToken }"
              aria-hidden="true"
            />
            <span>{{ curve.label }}</span>
          </span>
          <span
            v-for="marker in geometry.referenceMarkers"
            :key="`legend-ref-${marker.id}`"
            class="inline-flex items-center gap-1.5"
          >
            <span
              class="size-2.5 shrink-0 rounded-full border-2 border-chart-2 bg-background"
              aria-hidden="true"
            />
            <span>{{ marker.label }} ({{ formatMicroLabNumber(marker.xValue, 2) }}, {{ formatMicroLabNumber(marker.yValue, 2) }})</span>
          </span>
          <span
            v-for="ann in geometry.annotationLines"
            :key="`legend-ann-${ann.id}`"
            class="inline-flex items-center gap-1.5"
          >
            <span
              class="h-0 w-3.5 shrink-0 border-t-2 border-dashed border-input"
              aria-hidden="true"
            />
            <span>{{ ann.text }}</span>
          </span>
        </div>
      </template>
    </div>

    <div class="flex flex-col gap-3.5 border-t border-border bg-background p-3 sm:px-[18px] sm:py-4">
      <div
        v-if="spec.parameters.length > 0"
        :class="sliderGridClass"
      >
        <div
          v-for="param in spec.parameters"
          :key="param.id"
          class="flex min-w-0 flex-col gap-0.5"
        >
          <div class="flex items-baseline justify-between gap-2">
            <label
              :for="`${instanceId}-param-${param.id}`"
              class="text-xs font-medium text-foreground"
            >
              {{ param.label }}
            </label>
            <span
              :data-testid="`microlab-curve-param-value-${param.id}`"
              class="font-mono text-xs font-semibold tabular-nums text-foreground"
            >
              {{ formatParamValue(param.id, param.unit) }}
            </span>
          </div>
          <input
            :id="`${instanceId}-param-${param.id}`"
            :data-testid="`microlab-curve-slider-${param.id}`"
            type="range"
            :min="param.min"
            :max="param.max"
            :step="param.step"
            :value="evaluation.resolvedParameters[param.id] ?? param.defaultValue"
            :disabled="controlsDisabled"
            :aria-valuetext="formatParamValue(param.id, param.unit)"
            :class="`h-11 w-full cursor-pointer accent-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
            @input="handleSliderInput(param.id, $event)"
          >
        </div>
      </div>

      <div
        :class="[
          'flex flex-wrap items-center justify-between gap-x-4 gap-y-3',
          spec.parameters.length > 0 ? 'border-t border-border pt-3' : '',
        ]"
      >
        <div
          v-if="primaryCurve"
          data-testid="microlab-curve-readout"
          class="flex flex-wrap gap-x-5 gap-y-2.5"
        >
          <div
            v-if="originSampleY !== null"
            class="flex flex-col gap-0.5"
          >
            <span class="font-inter text-[11.5px] font-medium text-muted-foreground">
              {{ spec.yAxisLabel }} at {{ spec.xAxisLabel }} = 0
            </span>
            <span
              data-testid="microlab-curve-origin-y"
              class="font-mono text-[13px] font-semibold tabular-nums text-foreground"
            >
              {{ formatMicroLabNumber(originSampleY, 2) }}
            </span>
          </div>
          <div class="flex flex-col gap-0.5">
            <span class="font-inter text-[11.5px] font-medium text-muted-foreground">
              Sampled min / max
            </span>
            <span
              data-testid="microlab-curve-extrema"
              class="font-mono text-[13px] font-semibold tabular-nums text-foreground"
            >
              <template v-if="primaryCurve.minPoint && primaryCurve.maxPoint">
                {{ formatMicroLabNumber(primaryCurve.minPoint.y, 2) }} / {{ formatMicroLabNumber(primaryCurve.maxPoint.y, 2) }}
              </template>
              <template v-else>
                All samples undefined
              </template>
            </span>
          </div>
          <div class="flex flex-col gap-0.5">
            <span class="font-inter text-[11.5px] font-medium text-muted-foreground">
              Domain
            </span>
            <span class="font-mono text-[13px] font-semibold tabular-nums text-foreground">
              [{{ formatMicroLabNumber(spec.domain.xMin, 2) }}, {{ formatMicroLabNumber(spec.domain.xMax, 2) }}]
            </span>
          </div>
        </div>

        <button
          v-if="spec.parameters.length > 0"
          type="button"
          data-testid="microlab-curve-reset"
          :disabled="controlsDisabled"
          :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
          @click="emit('reset-parameters')"
        >
          <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
          <span>Reset parameters</span>
        </button>
      </div>
    </div>
  </section>
</template>
