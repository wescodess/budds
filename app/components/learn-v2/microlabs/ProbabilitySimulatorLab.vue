<script setup lang="ts">
import { computed, useId } from 'vue'
import { Play, RotateCcw, Shuffle, Table2 } from '@lucide/vue'
import {
  PROBABILITY_SIMULATOR_LIMITS,
  type DiscreteBayesEvaluation,
  type MonteCarloEvaluation,
  type ProbabilityBayesSimulatorEvaluation,
  type ProbabilityBayesSimulatorSpec,
} from '#shared/learn-m4-microlabs'
import {
  buildDiscreteBayesBarRows,
  buildMonteCarloChartGeometry,
  computeMonteCarloTheoreticalSummary,
  formatMicroLabNumber,
} from '~/utils/learn-m4-microlab-ui'
import MicroLabAccessibleTable from './MicroLabAccessibleTable.vue'

const props = defineProps<{
  spec: ProbabilityBayesSimulatorSpec
  evaluation: ProbabilityBayesSimulatorEvaluation
  controlsDisabled: boolean
  showAccessibleFallback: boolean
}>()

const emit = defineEmits<{
  'update-mc-probability': [value: number]
  'update-mc-trials': [value: number]
  'update-mc-seed': [value: number]
  'reseed-mc': []
  'rerun-mc': []
  'update-bayes-prior': [payload: { hypothesisId: string, value: number }]
  'update-bayes-likelihood': [payload: { hypothesisId: string, value: number }]
  'reset-probability': []
  'toggle-fallback': []
}>()

const instanceId = useId()
const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const monteCarloEval = computed<MonteCarloEvaluation | null>(() =>
  props.evaluation.mode === 'monte_carlo_distribution' ? props.evaluation : null,
)

const discreteBayesEval = computed<DiscreteBayesEvaluation | null>(() =>
  props.evaluation.mode === 'discrete_bayes' ? props.evaluation : null,
)

const theoreticalSummary = computed(() =>
  monteCarloEval.value ? computeMonteCarloTheoreticalSummary(monteCarloEval.value) : null,
)

const histogramGeometry = computed(() =>
  monteCarloEval.value && theoreticalSummary.value
    ? buildMonteCarloChartGeometry(monteCarloEval.value, theoreticalSummary.value, 680, 274)
    : null,
)

const bayesBarRows = computed(() =>
  discreteBayesEval.value ? buildDiscreteBayesBarRows(discreteBayesEval.value) : [],
)

const hasProbabilitySlider = computed(() => {
  const dist = monteCarloEval.value?.distribution
  return dist?.kind === 'binomial' || dist?.kind === 'bernoulli'
})

const currentDistributionP = computed(() => {
  const dist = monteCarloEval.value?.distribution
  if (!dist) return 0.5
  if (dist.kind === 'binomial' || dist.kind === 'bernoulli') return dist.p
  return 0.5
})

const frameHeaderTitle = computed(() => {
  if (monteCarloEval.value) {
    const ev = monteCarloEval.value
    const dist = ev.distribution
    if (dist.kind === 'binomial') {
      return `Binomial(n = ${dist.n}, p = ${formatMicroLabNumber(dist.p, 2)}) · Seed ${ev.seedUsed}`
    }
    if (dist.kind === 'bernoulli') {
      return `Bernoulli(p = ${formatMicroLabNumber(dist.p, 2)}) · Seed ${ev.seedUsed}`
    }
    if (dist.kind === 'uniform') {
      return `Uniform(${formatMicroLabNumber(dist.min, 2)}, ${formatMicroLabNumber(dist.max, 2)}) · Seed ${ev.seedUsed}`
    }
    return `Normal(${formatMicroLabNumber(dist.mean, 2)}, σ = ${formatMicroLabNumber(dist.stdDev, 2)}) · Seed ${ev.seedUsed}`
  }
  if (discreteBayesEval.value) {
    return `Bayes update · ${discreteBayesEval.value.evidenceLabel}`
  }
  return 'Probability simulator'
})

function handleProbabilitySlider(event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const parsed = Number(target.value)
  if (Number.isFinite(parsed)) {
    emit('update-mc-probability', parsed)
  }
}

function handleTrialsInput(event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target || target.value.trim() === '') return
  const parsed = Number(target.value)
  if (Number.isFinite(parsed) && parsed >= PROBABILITY_SIMULATOR_LIMITS.minTrials) {
    emit('update-mc-trials', parsed)
  }
}

function handleSeedInput(event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target || target.value.trim() === '') return
  const parsed = Number.parseInt(target.value, 10)
  if (Number.isFinite(parsed) && parsed >= 0) {
    emit('update-mc-seed', parsed)
  }
}

function handleBayesPrior(hypothesisId: string, event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const parsed = Number(target.value)
  if (Number.isFinite(parsed)) {
    emit('update-bayes-prior', { hypothesisId, value: parsed })
  }
}

function handleBayesLikelihood(hypothesisId: string, event: Event): void {
  if (props.controlsDisabled) return
  const target = event.target as HTMLInputElement | null
  if (!target) return
  const parsed = Number(target.value)
  if (Number.isFinite(parsed)) {
    emit('update-bayes-likelihood', { hypothesisId, value: parsed })
  }
}
</script>

<template>
  <section
    aria-label="Probability and Bayes simulator"
    data-testid="microlab-probability-frame"
    class="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 sm:px-[18px]">
      <span
        data-testid="microlab-probability-header-title"
        class="font-inter text-xs font-semibold tabular-nums text-foreground break-words"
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
        <span>{{ showAccessibleFallback ? 'Show chart' : 'Summary table' }}</span>
      </button>
    </div>

    <div class="flex flex-col gap-3.5 p-3 sm:p-[18px]">
      <template v-if="showAccessibleFallback">
        <p
          data-testid="microlab-probability-fallback-summary"
          class="font-inter text-xs font-medium leading-relaxed text-muted-foreground break-words"
        >
          {{ evaluation.accessibleFallback.summary }}
        </p>
        <MicroLabAccessibleTable
          :caption="monteCarloEval ? 'Empirical distribution bins' : 'Discrete Bayes posterior summary'"
          :columns="evaluation.accessibleFallback.columns"
          :rows="evaluation.accessibleFallback.rows"
        />
      </template>

      <template v-else-if="monteCarloEval && histogramGeometry && theoreticalSummary">
        <svg
          data-testid="microlab-probability-svg"
          class="block h-auto w-full max-w-full"
          :viewBox="`0 0 ${histogramGeometry.width} ${histogramGeometry.height}`"
          role="img"
          :aria-label="monteCarloEval.accessibleFallback.summary"
        >
          <rect
            :x="histogramGeometry.padLeft"
            :y="histogramGeometry.padTop"
            :width="histogramGeometry.plotWidth"
            :height="histogramGeometry.plotHeight"
            rx="6"
            fill="var(--background)"
            stroke="var(--border)"
            stroke-width="1"
          />

          <g aria-hidden="true">
            <template
              v-for="tick in histogramGeometry.yTicks"
              :key="`prob-ytick-${tick.value}`"
            >
              <line
                :x1="histogramGeometry.padLeft"
                :y1="tick.coord.toFixed(1)"
                :x2="histogramGeometry.width - histogramGeometry.padRight"
                :y2="tick.coord.toFixed(1)"
                stroke="var(--border)"
                stroke-width="1"
              />
              <text
                :x="histogramGeometry.padLeft - 8"
                :y="(tick.coord + 3.5).toFixed(1)"
                text-anchor="end"
                fill="var(--muted-foreground)"
                class="font-mono text-[10.5px]"
              >
                {{ tick.label }}
              </text>
            </template>

            <g
              v-for="bar in histogramGeometry.bars"
              :key="`bar-${bar.binIndex}`"
            >
              <rect
                :x="bar.barX.toFixed(1)"
                :y="bar.barY.toFixed(1)"
                :width="bar.barWidth.toFixed(1)"
                :height="bar.barHeight.toFixed(1)"
                rx="4"
                fill="var(--learn-focus-ring)"
                fill-opacity="0.86"
              />
              <template v-if="bar.theoreticalY !== null">
                <line
                  :x1="(bar.barX - 2).toFixed(1)"
                  :y1="bar.theoreticalY.toFixed(1)"
                  :x2="(bar.barX + bar.barWidth + 2).toFixed(1)"
                  :y2="bar.theoreticalY.toFixed(1)"
                  stroke="var(--foreground)"
                  stroke-width="2"
                />
                <circle
                  :cx="bar.centerX.toFixed(1)"
                  :cy="bar.theoreticalY.toFixed(1)"
                  r="3.5"
                  fill="var(--background)"
                  stroke="var(--foreground)"
                  stroke-width="1.8"
                />
              </template>
              <text
                v-if="histogramGeometry.bars.length <= 12 || bar.binIndex % 2 === 0"
                :x="bar.centerX.toFixed(1)"
                :y="histogramGeometry.height - histogramGeometry.padBottom + 18"
                text-anchor="middle"
                fill="var(--muted-foreground)"
                class="font-mono text-[10px]"
              >
                {{ bar.label }}
              </text>
            </g>

            <text
              :x="(histogramGeometry.width / 2).toFixed(1)"
              :y="histogramGeometry.height - 6"
              text-anchor="middle"
              fill="var(--muted-foreground)"
              class="font-inter text-[11px] font-medium"
            >
              {{ monteCarloEval.variableLabel }}
            </text>
          </g>
        </svg>

        <div class="flex flex-wrap items-center gap-x-4 gap-y-2 font-inter text-xs font-medium text-muted-foreground">
          <span class="inline-flex items-center gap-1.5">
            <span
              class="size-2.5 shrink-0 rounded-[2px] bg-[var(--learn-focus-ring)]"
              aria-hidden="true"
            />
            <span>Empirical ({{ monteCarloEval.trials.toLocaleString() }} draws)</span>
          </span>
          <span
            v-if="histogramGeometry.hasTheoreticalOverlay"
            class="inline-flex items-center gap-1.5"
          >
            <span
              class="size-2.5 shrink-0 rounded-full border-2 border-foreground bg-background"
              aria-hidden="true"
            />
            <span>Theoretical expectation</span>
          </span>
        </div>
      </template>

      <template v-else-if="discreteBayesEval">
        <div
          data-testid="microlab-bayes-chart"
          class="flex flex-col gap-3 rounded-xl border border-border bg-background p-4"
        >
          <p
            v-if="discreteBayesEval.evidenceImpossible"
            role="status"
            data-testid="microlab-bayes-impossible"
            class="text-xs font-medium text-foreground"
          >
            Total evidence probability P(E) = 0, so posterior probabilities are undefined under these likelihoods.
          </p>
          <div
            v-for="row in bayesBarRows"
            :key="row.id"
            class="flex flex-col gap-1.5 border-b border-border pb-3 last:border-b-0 last:pb-0"
          >
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="text-sm font-medium text-foreground">{{ row.label }}</span>
              <span class="font-mono text-xs tabular-nums text-muted-foreground">
                Prior {{ formatMicroLabNumber(row.prior * 100, 1) }}% -> Posterior {{ row.posterior === null ? 'undefined' : `${formatMicroLabNumber(row.posterior * 100, 1)}%` }}
              </span>
            </div>
            <div class="flex flex-col gap-1.5">
              <div class="flex items-center gap-2">
                <span class="w-16 shrink-0 font-inter text-[11px] font-medium text-muted-foreground">Prior</span>
                <div class="h-2.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    class="h-full rounded-full bg-muted-foreground"
                    :style="{ width: `${row.priorWidthPct.toFixed(1)}%` }"
                  />
                </div>
              </div>
              <div class="flex items-center gap-2">
                <span class="w-16 shrink-0 font-inter text-[11px] font-medium text-muted-foreground">Posterior</span>
                <div class="h-2.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    class="h-full rounded-full bg-[var(--learn-focus-ring)]"
                    :style="{ width: `${row.posteriorWidthPct.toFixed(1)}%` }"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="flex flex-col gap-3.5 border-t border-border bg-background p-3 sm:px-[18px] sm:py-4">
      <template v-if="monteCarloEval && theoreticalSummary">
        <div class="grid grid-cols-1 items-end gap-x-3.5 gap-y-3 sm:grid-cols-2 md:grid-cols-3">
          <div
            v-if="hasProbabilitySlider"
            class="flex min-w-0 flex-col gap-0.5"
          >
            <div class="flex items-baseline justify-between gap-2">
              <label
                :for="`${instanceId}-mc-p`"
                class="text-xs font-medium text-foreground"
              >
                Probability (p)
              </label>
              <span
                data-testid="microlab-prob-p-value"
                class="font-mono text-xs font-semibold tabular-nums text-foreground"
              >
                {{ formatMicroLabNumber(currentDistributionP, 2) }}
              </span>
            </div>
            <input
              :id="`${instanceId}-mc-p`"
              data-testid="microlab-prob-p"
              type="range"
              min="0.05"
              max="0.95"
              step="0.05"
              :value="currentDistributionP"
              :disabled="controlsDisabled"
              :class="`h-11 w-full cursor-pointer accent-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
              @input="handleProbabilitySlider"
            >
          </div>

          <div class="flex min-w-0 flex-col gap-1">
            <label
              :for="`${instanceId}-mc-trials`"
              class="text-xs font-medium text-foreground"
            >
              Trials ({{ PROBABILITY_SIMULATOR_LIMITS.minTrials }}–{{ PROBABILITY_SIMULATOR_LIMITS.maxTrials.toLocaleString() }})
            </label>
            <input
              :id="`${instanceId}-mc-trials`"
              data-testid="microlab-prob-trials"
              type="number"
              :min="PROBABILITY_SIMULATOR_LIMITS.minTrials"
              :max="PROBABILITY_SIMULATOR_LIMITS.maxTrials"
              step="100"
              :value="monteCarloEval.trials"
              :disabled="controlsDisabled"
              :class="`min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] tabular-nums text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
              @input="handleTrialsInput"
              @change="handleTrialsInput"
            >
          </div>

          <div class="flex min-w-0 flex-col gap-1">
            <label
              :for="`${instanceId}-mc-seed`"
              class="text-xs font-medium text-foreground"
            >
              Deterministic seed
            </label>
            <input
              :id="`${instanceId}-mc-seed`"
              data-testid="microlab-prob-seed"
              type="number"
              :min="PROBABILITY_SIMULATOR_LIMITS.minSeed"
              :max="PROBABILITY_SIMULATOR_LIMITS.maxSeed"
              step="1"
              :value="monteCarloEval.seedUsed"
              :disabled="controlsDisabled"
              :class="`min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] tabular-nums text-foreground disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
              @input="handleSeedInput"
              @change="handleSeedInput"
            >
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div
            data-testid="microlab-prob-metrics"
            class="flex flex-wrap gap-x-5 gap-y-2.5"
          >
            <div class="flex flex-col gap-0.5">
              <span class="font-inter text-[11.5px] font-medium text-muted-foreground">Empirical mean</span>
              <span
                data-testid="microlab-prob-empirical-mean"
                class="font-mono text-[13px] font-semibold tabular-nums text-foreground"
              >
                {{ formatMicroLabNumber(monteCarloEval.empirical.mean, 2) }}
              </span>
            </div>
            <div class="flex flex-col gap-0.5">
              <span class="font-inter text-[11.5px] font-medium text-muted-foreground">Theoretical mean</span>
              <span
                data-testid="microlab-prob-theoretical-mean"
                class="font-mono text-[13px] font-semibold tabular-nums text-foreground"
              >
                {{ formatMicroLabNumber(theoreticalSummary.mean, 2) }}
              </span>
            </div>
            <div class="flex flex-col gap-0.5">
              <span class="font-inter text-[11.5px] font-medium text-muted-foreground">Empirical std dev</span>
              <span class="font-mono text-[13px] font-semibold tabular-nums text-foreground">
                {{ formatMicroLabNumber(monteCarloEval.empirical.stdDev, 2) }}
              </span>
            </div>
            <div class="flex flex-col gap-0.5">
              <span class="font-inter text-[11.5px] font-medium text-muted-foreground">Median (p50)</span>
              <span class="font-mono text-[13px] font-semibold tabular-nums text-foreground">
                {{ formatMicroLabNumber(monteCarloEval.empirical.quantiles.p50, 2) }}
              </span>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="microlab-prob-reseed"
              :disabled="controlsDisabled"
              :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('reseed-mc')"
            >
              <Shuffle class="size-4 shrink-0" aria-hidden="true" />
              <span>Reseed</span>
            </button>
            <button
              type="button"
              data-testid="microlab-prob-rerun"
              :disabled="controlsDisabled"
              :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('rerun-mc')"
            >
              <Play class="size-4 shrink-0" aria-hidden="true" />
              <span>Re-run</span>
            </button>
            <button
              type="button"
              data-testid="microlab-prob-reset"
              :disabled="controlsDisabled"
              :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
              @click="emit('reset-probability')"
            >
              <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </template>

      <template v-else-if="discreteBayesEval">
        <div class="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
          <div
            v-for="(hyp, hypIdx) in discreteBayesEval.hypotheses"
            :key="hyp.id"
            class="flex min-w-0 flex-col gap-2"
          >
            <div
              v-if="hypIdx === 0"
              class="flex flex-col gap-0.5"
            >
              <div class="flex items-baseline justify-between gap-2">
                <label
                  :for="`${instanceId}-bayes-prior-${hyp.id}`"
                  class="text-xs font-medium text-foreground"
                >
                  Prior P({{ hyp.label }})
                </label>
                <span class="font-mono text-xs font-semibold tabular-nums text-foreground">
                  {{ formatMicroLabNumber(hyp.prior, 2) }}
                </span>
              </div>
              <input
                :id="`${instanceId}-bayes-prior-${hyp.id}`"
                :data-testid="`microlab-bayes-prior-${hyp.id}`"
                type="range"
                min="0.01"
                max="0.99"
                step="0.01"
                :value="hyp.prior"
                :disabled="controlsDisabled"
                :class="`h-11 w-full cursor-pointer accent-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
                @input="handleBayesPrior(hyp.id, $event)"
              >
            </div>
            <div class="flex flex-col gap-0.5">
              <div class="flex items-baseline justify-between gap-2">
                <label
                  :for="`${instanceId}-bayes-like-${hyp.id}`"
                  class="text-xs font-medium text-foreground"
                >
                  Likelihood P(E | {{ hyp.label }})
                </label>
                <span class="font-mono text-xs font-semibold tabular-nums text-foreground">
                  {{ formatMicroLabNumber(hyp.likelihood, 2) }}
                </span>
              </div>
              <input
                :id="`${instanceId}-bayes-like-${hyp.id}`"
                :data-testid="`microlab-bayes-likelihood-${hyp.id}`"
                type="range"
                min="0"
                max="1"
                step="0.01"
                :value="hyp.likelihood"
                :disabled="controlsDisabled"
                :class="`h-11 w-full cursor-pointer accent-[var(--learn-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50 ${focusRingClass}`"
                @input="handleBayesLikelihood(hyp.id, $event)"
              >
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <div class="flex flex-wrap gap-x-5 gap-y-2">
            <div class="flex flex-col gap-0.5">
              <span class="font-inter text-[11.5px] font-medium text-muted-foreground">Evidence P(E)</span>
              <span
                data-testid="microlab-bayes-evidence-prob"
                class="font-mono text-[13px] font-semibold tabular-nums text-foreground"
              >
                {{ formatMicroLabNumber(discreteBayesEval.evidenceProbability, 4) }}
              </span>
            </div>
          </div>
          <button
            type="button"
            data-testid="microlab-prob-reset"
            :disabled="controlsDisabled"
            :class="`inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-input bg-background px-3.5 py-2 text-[13px] font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`"
            @click="emit('reset-probability')"
          >
            <RotateCcw class="size-4 shrink-0" aria-hidden="true" />
            <span>Reset defaults</span>
          </button>
        </div>
      </template>
    </div>
  </section>
</template>
