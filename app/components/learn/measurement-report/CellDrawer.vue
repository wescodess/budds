<script setup lang="ts">
import {
  BAND_LABELS, DISPOSITION_ORDER, METRICS, POPULATIONS, REASON, STATUS,
  denominator, formatRange, formatValue, isValued, share, shortDigest, statusKey,
  type MeasureView, type ReportCell, type StratumView,
} from './model'

const open = defineModel<boolean>('open', { required: true })
const { measure, returnFocus, synthetic = false } = defineProps<{ measure: MeasureView | null, returnFocus?: () => HTMLElement | null | undefined, synthetic?: boolean }>()

function focusClose(event: Event) {
  const close = document.querySelector<HTMLElement>('[data-testid=baseline-drawer] [data-slot=sheet-close]')
  if (!close) return
  event.preventDefault()
  close.focus()
}
function focusOpener(event: Event) {
  const target = returnFocus?.()
  if (!target?.isConnected || (target.checkVisibility && !target.checkVisibility())) return
  event.preventDefault()
  target.focus()
}
const population = computed(() => POPULATIONS.find(item => item.key === measure?.population) ?? null)
const metric = computed(() => measure?.metric ?? 'vlg')

function summary(stratum: StratumView) {
  const cell = stratum.cell
  const counts = denominator(cell)
  return [
    ['Observed', formatValue(metric.value, cell.observedValue)],
    ['All eligible', cell.allEligibleValue === null ? 'Not stated' : formatValue(metric.value, cell.allEligibleValue)],
    ['Missing-outcome bounds', formatRange(metric.value, cell.missingOutcomeBounds)],
    ['95% interval', cell.confidenceInterval ? formatRange(metric.value, cell.confidenceInterval) : 'None'],
    ['Contributing learners', counts ? String(counts.learners) : '—'],
    ['Learner-weighted', stratum.learnerCell?.counts ? formatValue(metric.value, stratum.learnerCell.observedValue) : 'Withheld'],
  ] as const
}
function funnel(cell: ReportCell) {
  const counts = cell.counts!
  const steps = metric.value === 'vlg'
    ? [['Eligible episodes', counts.maturedEpisodes], ['Delayed check submitted', counts.acceptedSubmissions], ['Valid delayed score', counts.validDelayedScores], ['Valid cold score', counts.validColdScores], ['Comparable pairs', counts.comparablePairs]]
    : [['Matured claims', counts.maturedClaims], ['First check accepted', counts.acceptedClaims], ['Valid first check', counts.checkedClaims], ['Scored below 80', counts.failedClaims]]
  const max = (steps[0]![1] as number) || 1
  return steps.map(([label, value]) => ({ label: label as string, value: value as number, width: `${Math.round((value as number) / max * 100)}%`, share: share(value as number, steps[0]![1] as number) }))
}
function dispositions(cell: ReportCell) {
  const counts = cell.counts!
  const total = metric.value === 'vlg' ? counts.maturedEpisodes : counts.maturedClaims
  return DISPOSITION_ORDER.filter(key => counts.dispositions[key]).map(key => ({ key, label: REASON[key]!, value: counts.dispositions[key], total }))
}
function forms(cell: ReportCell) {
  if (!cell.allocations) return null
  const { assignedDelayedForms: assigned, observedDelayedForms: observed } = cell.allocations
  return (Object.keys(assigned) as (keyof typeof assigned)[]).filter(key => assigned[key] || observed[key])
    .map(key => ({ key, label: key === 'unknown' ? 'Unknown form' : `Form ${key}`, observed: observed[key], assigned: assigned[key] }))
}
function quality(stratum: StratumView) {
  const cell = stratum.cell
  const stratumInfo = cell.stratum
  const scorer = [stratum.label, stratumInfo.observedModel ? `(${stratumInfo.observedModel})` : '', `· family ${stratumInfo.familyValidationStatus.replaceAll('_', ' ')}`,
    stratumInfo.configurationDigest ? `· configuration ${shortDigest(stratumInfo.configurationDigest)}` : ''].filter(Boolean).join(' ')
  const source = cell.sourceAccounting
  const instrumentation = cell.instrumentation
  const sensitivity = cell.sensitivity?.excludingFlagged
  const reason = (value: { affected: number, covered: number, unknown: number } | undefined) => value ? `${value.affected} of ${value.covered}${value.unknown ? `, ${value.unknown} unknown` : ''}` : 'Withheld'
  const rows: [string, string][] = [
    ['Scorer', scorer],
    ['Validity', cell.validity],
    ['Precision', cell.precision === 'available' ? 'interval available' : REASON[cell.precision] ?? cell.precision.replaceAll('_', ' ')],
    ['Source coverage', `${cell.sourceCoverage}; population ${cell.populationState}`],
    ['Unknown exposure', reason(source?.unknownExposure)],
    ['Outside-help uncertainty', reason(source?.outsideHelpUncertainty)],
    ['Paste or focus flags', instrumentation ? `${instrumentation.eitherFlagged} flagged, ${instrumentation.unknownInstrumentation} unknown` : 'Withheld'],
    ['Excluding flagged', !sensitivity ? 'Withheld' : sensitivity.observedValue === null ? `— on ${sensitivity.observed}` : `${formatValue(metric.value, sensitivity.observedValue)} on ${sensitivity.observed}`],
  ]
  if (metric.value === 'vlg') {
    rows.push(['Linked replacements', cell.replacements ? `${cell.replacements.withLinkedReplacement}, ${cell.replacements.policy.kind === 'secondary_only' ? 'secondary only' : 'predeclared'}` : 'Withheld'])
  }
  return rows
}
const bandRows = (cell: ReportCell) => cell.attritionByStartingBand
  ? (Object.keys(BAND_LABELS) as (keyof typeof BAND_LABELS)[]).map(key => ({ key, label: BAND_LABELS[key], ...cell.attritionByStartingBand![key] }))
  : null
</script>

<template>
  <UiSheet v-model:open="open">
    <UiSheetContent side="right" overlay-class="bg-background/70" class="w-full max-w-full gap-0 border-border bg-card p-0 sm:w-[520px] sm:max-w-[520px] [&_[data-slot=sheet-close]]:top-3 [&_[data-slot=sheet-close]]:right-3 [&_[data-slot=sheet-close]]:rounded-xl [&_[data-slot=sheet-close]]:p-2.5" data-report-portal data-testid="baseline-drawer" @open-auto-focus="focusClose" @close-auto-focus="focusOpener">
      <div v-if="measure && population" class="flex items-start justify-between gap-3 border-b border-border px-5 py-4 pr-12">
        <div class="min-w-0">
          <p class="font-inter text-xs font-medium text-muted-foreground">{{ population.label }} · {{ population.sub }}</p>
          <UiSheetTitle class="font-dm-sans text-lg font-semibold">{{ METRICS[measure.metric].name }}, day {{ measure.horizon }}</UiSheetTitle>
          <UiSheetDescription class="sr-only">Aggregate denominators, coverage and quality for this measure.</UiSheetDescription>
        </div>
      </div>
      <div v-if="measure" class="flex-1 space-y-4 overflow-y-auto px-5 pb-8 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" tabindex="0" role="region" aria-label="Measure details">
        <section v-for="stratum in measure.strata" :key="stratum.key" class="space-y-4 border-t border-border pt-4 first:border-t-0" :data-testid="`baseline-drawer-stratum`">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-medium">{{ stratum.label }}</h3>
            <LearnMeasurementReportStatusChip :status="statusKey(stratum.cell)" :synthetic="synthetic" />
          </div>
          <p class="text-sm text-muted-foreground">{{ STATUS[statusKey(stratum.cell)].plain }}</p>
          <template v-if="stratum.cell.counts">
            <template v-if="isValued(stratum.cell) || stratum.cell.missingOutcomeBounds">
              <LearnMeasurementReportIntervalChart :cell="stratum.cell" />
              <LearnMeasurementReportChartLegend />
            </template>
            <dl class="grid grid-cols-2 gap-x-4 gap-y-2">
              <div v-for="[label, value] in summary(stratum)" :key="label">
                <dt class="font-inter text-xs font-medium text-muted-foreground">{{ label }}</dt>
                <dd class="text-sm tabular-nums">{{ value }}</dd>
              </div>
            </dl>
            <p v-if="stratum.cell.counts.notYetDue" class="text-sm" data-testid="drawer-not-yet-due">
              {{ stratum.cell.counts.notYetDue }} {{ METRICS[measure.metric].unit }}s not yet due.
            </p>
            <p v-if="stratum.cell.counts.windowOpen" class="text-sm" data-testid="drawer-window-open">
              {{ stratum.cell.counts.windowOpen }} {{ METRICS[measure.metric].unit }}s with the check window still open.
            </p>
            <section class="space-y-2 border-t border-border pt-4">
              <h4 class="text-sm font-medium">Coverage</h4>
              <ol class="space-y-2">
                <li v-for="step in funnel(stratum.cell)" :key="step.label">
                  <div class="flex justify-between text-sm"><span>{{ step.label }}</span><span class="tabular-nums">{{ step.value }} <span class="text-muted-foreground">({{ step.share }})</span></span></div>
                  <div class="mt-1 h-1.5 rounded-full bg-muted" aria-hidden="true"><div class="h-full rounded-full bg-foreground/60" :style="{ width: step.width }" /></div>
                </li>
              </ol>
            </section>
            <section v-if="dispositions(stratum.cell).length" class="space-y-2 border-t border-border pt-4">
              <h4 class="text-sm font-medium">What happened to each {{ METRICS[measure.metric].unit }}</h4>
              <ul class="space-y-1.5">
                <li v-for="row in dispositions(stratum.cell)" :key="row.key" class="flex items-center justify-between gap-3 text-sm">
                  <span :class="row.key === 'valid_scored' ? '' : 'text-muted-foreground'">{{ row.label }}</span>
                  <span class="tabular-nums">{{ row.value }} <span class="text-muted-foreground">of {{ row.total }}</span></span>
                </li>
              </ul>
            </section>
            <template v-if="measure.metric === 'vlg'">
              <section class="space-y-2 border-t border-border pt-4">
                <h4 class="text-sm font-medium">Attrition by starting band</h4>
                <div
                  v-if="bandRows(stratum.cell)" class="overflow-x-auto rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  tabindex="0" role="region" aria-label="Attrition by starting band" data-testid="baseline-drawer-band-scroll"
                >
                  <table class="w-full min-w-[320px] text-sm">
                    <thead>
                      <tr class="border-b border-border text-left font-inter text-xs font-medium text-muted-foreground">
                        <th scope="col" class="py-1.5 pr-3 font-medium">Starting band</th>
                        <th scope="col" class="py-1.5 pl-3 text-right font-medium">Eligible</th>
                        <th scope="col" class="py-1.5 pl-3 text-right font-medium">Submitted</th>
                        <th scope="col" class="py-1.5 pl-3 text-right font-medium">Valid</th>
                        <th scope="col" class="py-1.5 pl-3 text-right font-medium">Paired</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in bandRows(stratum.cell)!" :key="row.key" class="border-b border-border last:border-0">
                        <th scope="row" class="py-1.5 pr-3 text-left font-normal">{{ row.label }}</th>
                        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.population }}</td>
                        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.accepted }}</td>
                        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.validScored }}</td>
                        <td class="py-1.5 pl-3 text-right tabular-nums">{{ row.paired }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-else class="font-inter text-xs font-medium text-muted-foreground">Withheld: under 5 learners.</p>
              </section>
              <section class="space-y-2 border-t border-border pt-4">
                <h4 class="text-sm font-medium">Delayed forms, observed of assigned</h4>
                <dl v-if="forms(stratum.cell)" class="grid grid-cols-3 gap-x-4 gap-y-2">
                  <div v-for="form in forms(stratum.cell)!" :key="form.key">
                    <dt class="font-inter text-xs font-medium text-muted-foreground">{{ form.label }}</dt>
                    <dd class="text-sm tabular-nums">{{ form.observed }} <span class="text-muted-foreground">of {{ form.assigned }}</span></dd>
                  </div>
                </dl>
                <p v-else class="font-inter text-xs font-medium text-muted-foreground">Withheld: under 5 learners.</p>
              </section>
            </template>
            <section class="space-y-2 border-t border-border pt-4">
              <h4 class="text-sm font-medium">Scorer and evidence quality</h4>
              <dl class="grid grid-cols-2 gap-x-4 gap-y-2">
                <div v-for="([label, value], index) in quality(stratum)" :key="label" :class="['min-w-0', index === 0 ? 'col-span-2' : '']">
                  <dt class="font-inter text-xs font-medium text-muted-foreground">{{ label }}</dt>
                  <dd class="break-words text-sm">{{ value }}</dd>
                </div>
              </dl>
            </section>
          </template>
        </section>
      </div>
    </UiSheetContent>
  </UiSheet>
</template>
