import type { Component } from 'vue'
import { Ban, Check, CircleDashed, Clock, Lock, RefreshCw, TriangleAlert, Info } from '@lucide/vue'
import {
  FALSE_MASTERY_NEXT_DELAYED_VERSION, VERIFIED_LEARNING_GAIN_VERSION,
  type LearnPublishedReportMetric, type LearnReportPopulationAdmission,
} from '#shared/learn-v2-measurement-report'
import type {
  LearnV2AggregateExport, LearnV2Report, LearnV2ReportCells, LearnV2ReportDiscovery, LearnV2ReportRequest, LearnV2ReportView,
} from '~~/convex/lib/learnV2PublicContract'

export type ReportCell = LearnPublishedReportMetric
export type SealedManifest = Extract<LearnV2Report, { status: 'sealed' }>
export type ReportDiscovery = LearnV2ReportDiscovery
export type ReportViewResult = LearnV2ReportView
export type ReadyView = Extract<LearnV2ReportView, { status: 'ready' }>
export type ViewGrant = ReadyView['grant']
export type RunSummary = NonNullable<ReadyView['run']>
export type PopulationAdmission = LearnReportPopulationAdmission[number]
export type RequestArgs = { viewerGrantId: ViewGrant['viewerGrantId'], idempotencyKey: string, enrollmentStartAt: number, enrollmentEndAt: number, cutoff: number }

export interface ReportTransport {
  view: (refresh: RunSummary['reportRunId'] | null) => Promise<LearnV2ReportView>
  readCells: (reportRunId: RunSummary['reportRunId'], cursor: string | null) => Promise<LearnV2ReportCells>
  request: (args: RequestArgs) => Promise<LearnV2ReportRequest>
  download: (reportRunId: RunSummary['reportRunId'], cursor: string | null) => Promise<LearnV2AggregateExport>
}

export const ANNOUNCEMENTS: Record<NonNullable<ReadyView['announcement']>, string> = {
  sealed: 'The new report sealed and is now shown.',
  ended: 'The refresh didn’t finish.',
  displaced: 'A newer report replaced this refresh.',
  building: 'Building a new report. The sealed report stays visible until it finishes.',
  building_first: 'Building a new report. Results appear here when it seals.',
}

export const POPULATIONS = [
  { key: 'today', label: 'Today', sub: 'Today flow, Today check', short: 'Today' },
  { key: 'today_canvas', label: 'Today with Canvas check', sub: 'Today flow, Canvas check', short: 'Today, Canvas' },
  { key: 'canvas', label: 'Canvas', sub: 'Canvas flow, Canvas check', short: 'Canvas' },
] as const
export type PopulationKey = typeof POPULATIONS[number]['key']
export type MetricKey = 'vlg' | 'fm'
export type Horizon = 7 | 30

export const METRICS = {
  vlg: { key: 'vlg', name: 'Verified learning gain', version: VERIFIED_LEARNING_GAIN_VERSION, detail: 'cold to delayed, pp', unit: 'episode' },
  fm: { key: 'fm', name: 'False mastery', version: FALSE_MASTERY_NEXT_DELAYED_VERSION, detail: 'first next check below 80', unit: 'claim' },
} as const
export const ROWS: readonly (readonly [MetricKey, Horizon])[] = [['vlg', 7], ['vlg', 30], ['fm', 7], ['fm', 30]]

export type Tone = 'success' | 'warning' | 'destructive' | 'muted'
export type StatusKey = ReportCell['status'] | 'suppressed' | 'withheld_population' | 'unreported' | 'building' | 'no_report' | 'list_incomplete' | 'report_failed'
export const STATUS: Record<StatusKey, { label: string, tone: Tone, icon: Component, plain: string }> = {
  observed_complete: { label: 'Complete coverage', tone: 'success', icon: Check, plain: 'Every eligible outcome was observed. This describes what happened; it is not a pass.' },
  partial_observed: { label: 'Partial', tone: 'warning', icon: CircleDashed, plain: 'Some eligible outcomes are missing. The observed value covers only the people who were checked.' },
  insufficient_data: { label: 'Insufficient data', tone: 'warning', icon: CircleDashed, plain: 'Too little evidence to state a value.' },
  not_yet_due: { label: 'Not yet due', tone: 'muted', icon: Clock, plain: 'No check window has closed yet.' },
  no_eligible_population: { label: 'No eligible population', tone: 'muted', icon: Ban, plain: 'Nobody is eligible, so there is no denominator. This is not a zero result.' },
  not_admitted: { label: 'Not admitted', tone: 'muted', icon: Lock, plain: 'This population is not admitted to measurement.' },
  protocol_not_frozen: { label: 'Protocol not frozen', tone: 'muted', icon: Lock, plain: 'The baseline protocol has not been frozen.' },
  anchor_not_started: { label: 'Anchor not started', tone: 'muted', icon: Clock, plain: 'The cold check that starts the clock has not happened.' },
  unmeasurable_no_t0: { label: 'Unmeasurable', tone: 'muted', icon: Ban, plain: 'No accepted source material, so nothing can be measured.' },
  unknown_source_coverage: { label: 'Source coverage unknown', tone: 'warning', icon: TriangleAlert, plain: 'Source records may be incomplete, so the population is unknown.' },
  quarantined: { label: 'Quarantined', tone: 'destructive', icon: TriangleAlert, plain: 'The items or scorer were quarantined. Results are withheld.' },
  suppressed: { label: 'Under 5 learners', tone: 'muted', icon: Lock, plain: 'Fewer than five learners, so the value is withheld to protect them.' },
  withheld_population: { label: 'Withheld', tone: 'muted', icon: Lock, plain: 'Not published for this report.' },
  unreported: { label: 'Not reported', tone: 'muted', icon: Info, plain: 'This report was sealed before population status was recorded. Refresh to see whether this population was admitted or withheld.' },
  building: { label: 'Building', tone: 'warning', icon: RefreshCw, plain: 'Waiting for the first report to seal.' },
  no_report: { label: 'No report yet', tone: 'muted', icon: Clock, plain: 'Nothing has sealed for this cohort.' },
  list_incomplete: { label: 'Unconfirmed', tone: 'muted', icon: Info, plain: 'The report list couldn’t be read completely.' },
  report_failed: { label: 'Not available', tone: 'destructive', icon: TriangleAlert, plain: 'No sealed report to show.' },
}

export const TONE: Record<Tone, { icon: string, border: string, text: string }> = {
  success: { icon: 'text-green-700 dark:text-green-400', border: 'border-success/40', text: 'text-foreground' },
  warning: { icon: 'text-warning', border: 'border-warning/50', text: 'text-foreground' },
  destructive: { icon: 'text-destructive', border: 'border-destructive/50', text: 'text-foreground' },
  muted: { icon: 'text-muted-foreground', border: 'border-border', text: 'text-foreground' },
}

export const REASON: Record<string, string> = {
  missing_delayed: 'Delayed check missing', missing_cold: 'Cold check missing', scoring_pending: 'Scoring pending', abandoned: 'Abandoned',
  assisted_contaminated: 'Assisted or contaminated', invalid_item_novelty: 'Item not novel', evidence_unavailable: 'Evidence unavailable',
  pin_flow_treatment_mismatch: 'Flow or treatment changed', access_provider_blocked: 'Access or provider blocked', reconciliation_required: 'Needs reconciliation',
  valid_scored: 'Valid and scored', insufficient_clusters: 'Under 20 learners for an interval', insufficient_variation: 'Too little variation for an interval',
  insufficient_learners: 'Under 5 learners', not_yet_due: 'Windows not closed yet', no_eligible_population: 'No eligible population', not_admitted: 'Not admitted',
  protocol_not_frozen: 'Protocol not frozen', disabled: 'Reports turned off', report_unavailable: 'This report isn’t available',
  idempotency_conflict: 'A matching request is already recorded', refresh_inventory_overflow: 'Too many refreshes for this cutoff',
  roster_capacity_exceeded: 'Roster too large', audited_access_required: 'This read can’t be audited',
}
export const reasonText = (code: string) => REASON[code] ?? code.replaceAll('_', ' ')

export const DISPOSITION_ORDER = ['valid_scored', 'missing_delayed', 'missing_cold', 'scoring_pending', 'assisted_contaminated', 'abandoned',
  'invalid_item_novelty', 'evidence_unavailable', 'pin_flow_treatment_mismatch', 'access_provider_blocked', 'reconciliation_required'] as const
export const BAND_LABELS = { below40: 'Cold 0–39', from40To80: 'Cold 40–79', from80To100: 'Cold 80–100', unknown: 'Cold unknown' } as const
const RESPONSE_KIND = { keyed: 'Keyed', numeric: 'Numeric', ordered: 'Ordered', bounded_rubric: 'Rubric', unknown: 'Unknown' } as const

export const metricKey = (cell: Pick<ReportCell, 'metric'>): MetricKey => cell.metric === VERIFIED_LEARNING_GAIN_VERSION ? 'vlg' : 'fm'

export function populationOf(stratum: Pick<ReportCell['stratum'], 'flow' | 'checkSurface'>): PopulationKey | null {
  const surface = stratum.checkSurface ?? (stratum.flow === 'v2_canvas' ? 'canvas' : 'today')
  if (stratum.flow === 'v2_today') return surface === 'today' ? 'today' : 'today_canvas'
  return surface === 'canvas' ? 'canvas' : null
}

export const BANNER_TITLES = {
  building: 'Building a new report',
  latestUnconfirmed: 'The latest report’s status couldn’t be confirmed',
  latestUnavailable: 'The latest report run isn’t available',
  synthetic: 'Synthetic evidence only',
  denied: 'You don’t have access to this report',
  error: 'The report didn’t load',
  protocol: 'Nothing measured yet: the protocol isn’t frozen',
  failed: 'This report isn’t available',
  noReport: 'No report yet',
  listIncomplete: 'The report list couldn’t be read completely',
  checked: 'Checked for the latest report.',
} as const

export const populationLabel = (key: PopulationKey | null) => POPULATIONS.find(item => item.key === key)?.label ?? null

export type StratumView = { key: string, label: string, short: string, cell: ReportCell, learnerCell: ReportCell | null }
export type MeasureView = { population: PopulationKey, metric: MetricKey, horizon: Horizon, strata: StratumView[] }
export type PopulationColumn =
  | { kind: 'published', population: PopulationKey, admission: PopulationAdmission | null }
  | { kind: 'not_admitted' | 'withheld' | 'unreported', population: PopulationKey, admission: PopulationAdmission | null }

function stratumIdentity(cell: ReportCell) {
  const { startingBand: _band, flow: _flow, checkSurface: _surface, ...rest } = cell.stratum
  return JSON.stringify(rest)
}

export function strataLabel(cell: ReportCell) {
  const kind = RESPONSE_KIND[cell.stratum.responseKind]
  const scorer = cell.stratum.scoringKind === 'deterministic' ? 'deterministic scorer' : cell.stratum.scoringKind === 'model' ? 'model scorer' : 'unknown scorer'
  return { label: `${kind}, ${scorer}`, short: kind }
}

export function groupMeasures(cells: readonly ReportCell[]) {
  const measures = new Map<string, MeasureView>()
  const unlinked: ReportCell[] = []
  const learner = new Map<string, ReportCell>()
  for (const cell of cells) {
    if (cell.stratum.startingBand !== 'all') continue
    const population = populationOf(cell.stratum)
    if (!population) continue
    if (cell.horizonDays === null) {
      if (cell.weighting === 'capability_episode') unlinked.push(cell)
      continue
    }
    const key = `${population}|${metricKey(cell)}|${cell.horizonDays}|${stratumIdentity(cell)}`
    if (cell.weighting === 'learner_sensitivity') learner.set(key, cell)
  }
  for (const cell of cells) {
    if (cell.stratum.startingBand !== 'all' || cell.weighting !== 'capability_episode' || cell.horizonDays === null) continue
    const population = populationOf(cell.stratum)
    if (!population) continue
    const metric = metricKey(cell)
    const horizon = cell.horizonDays
    const id = `${population}|${metric}|${horizon}`
    const measure = measures.get(id) ?? { population, metric, horizon, strata: [] }
    const key = `${id}|${stratumIdentity(cell)}`
    measure.strata.push({ key, ...strataLabel(cell), cell, learnerCell: learner.get(key) ?? null })
    measures.set(id, measure)
  }
  for (const measure of measures.values()) {
    measure.strata.sort((a, b) => rank(a.cell) - rank(b.cell) || a.label.localeCompare(b.label) || a.key.localeCompare(b.key))
    distinguish(measure.strata, 'label')
    distinguish(measure.strata, 'short')
  }
  return { measures, unlinked }
}
const DISTINGUISHING: ((cell: ReportCell) => string | null)[] = [
  cell => cell.stratum.observedModel,
  cell => cell.stratum.observedUpstream,
  cell => cell.stratum.entryPoint,
  cell => cell.stratum.depth,
  cell => cell.stratum.configurationDigest && shortDigest(cell.stratum.configurationDigest),
  cell => cell.stratum.familyValidationStatus.replaceAll('_', ' '),
]
function distinguish(strata: StratumView[], field: 'label' | 'short') {
  const groups = new Map<string, StratumView[]>()
  for (const stratum of strata) groups.set(stratum[field], [...groups.get(stratum[field]) ?? [], stratum])
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const extra = (picks: typeof DISTINGUISHING, stratum: StratumView) => picks.map(pick => pick(stratum.cell) ?? '—').join(' · ')
    const picks: typeof DISTINGUISHING = []
    for (const pick of DISTINGUISHING.filter(pick => new Set(group.map(stratum => pick(stratum.cell))).size > 1)) {
      picks.push(pick)
      if (new Set(group.map(stratum => extra(picks, stratum))).size === group.length) break
    }
    if (!picks.length) continue
    for (const stratum of group) stratum[field] = field === 'label' ? `${stratum.label} (${extra(picks, stratum)})` : `${stratum.short} · ${extra(picks, stratum)}`
  }
}
const rank = (cell: ReportCell) => (cell.stratum.scoringKind === 'deterministic' ? 0 : 1) + (cell.stratum.responseKind === 'keyed' ? 0 : 2)

export function populationColumns(cells: readonly ReportCell[], admission: LearnReportPopulationAdmission | undefined): PopulationColumn[] {
  const withCells = new Set(cells.map(cell => populationOf(cell.stratum)))
  return POPULATIONS.map(({ key }) => {
    const entry = admission?.find(value => value.population === key) ?? null
    if (entry) return { kind: entry.status === 'published' ? 'published' : entry.status === 'withheld' ? 'withheld' : 'not_admitted', population: key, admission: entry }
    return { kind: withCells.has(key) ? 'published' : 'unreported', population: key, admission: null }
  })
}

export const statusKey = (cell: ReportCell): StatusKey => cell.counts === null ? 'suppressed' : cell.status
export const isValued = (cell: ReportCell) => cell.counts !== null && (cell.status === 'observed_complete' || cell.status === 'partial_observed')

export function denominator(cell: ReportCell) {
  if (!cell.counts) return null
  return metricKey(cell) === 'vlg'
    ? { n: cell.counts.comparablePairs, d: cell.counts.maturedEpisodes, learners: cell.counts.distinctLearners.comparablePairs, label: 'episodes paired' }
    : { n: cell.counts.checkedClaims, d: cell.counts.maturedClaims, learners: cell.counts.distinctLearners.checkedClaims, label: 'claims checked' }
}

export function signed(value: number, digits = 1) {
  const text = Math.abs(value).toFixed(digits)
  return value > 0 ? `+${text}` : value < 0 ? `−${text}` : text
}
export function formatValue(metric: MetricKey, value: number | null | undefined) {
  if (value === null || value === undefined) return '—'
  return metric === 'vlg' ? `${signed(value)} pp` : `${(value * 100).toFixed(1)}%`
}
export function formatRange(metric: MetricKey, range: { lower: number, upper: number } | null) {
  if (!range) return '—'
  if (range.lower === range.upper) return formatValue(metric, range.lower)
  return metric === 'vlg' ? `${signed(range.lower)} to ${signed(range.upper)} pp` : `${(range.lower * 100).toFixed(1)}% to ${(range.upper * 100).toFixed(1)}%`
}
export const share = (n: number, d: number) => d ? `${Math.round(n / d * 100)}%` : '—'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (value: number) => String(value).padStart(2, '0')
const clock = (value: number) => { const date = new Date(value); return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}` }
export const formatDate = (value: number) => { const date = new Date(value); return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}` }
export const formatDateTime = (value: number) => `${formatDate(value)}, ${clock(value)} UTC`
export function formatTimeRange(start: number, end: number) {
  return formatDate(start) === formatDate(end) ? `${formatDate(start)}, ${clock(start)}–${clock(end)} UTC` : `${formatDateTime(start)} to ${formatDateTime(end)}`
}
export function shortDigest(value: string) {
  const match = /^(sha256:)([a-f0-9]{4})[a-f0-9]*([a-f0-9]{4})$/.exec(value)
  return match ? `${match[1]}${match[2]}…${match[3]}` : value
}

export type PlaceholderKind = Extract<ReadyView['view'], { kind: 'placeholder' }>['placeholder']
export const PLACEHOLDER_TILE: Record<PlaceholderKind, { status: StatusKey, note: string }> = {
  protocol_not_frozen: { status: 'protocol_not_frozen', note: 'Nothing measured' },
  failed: { status: 'report_failed', note: 'No sealed report' },
  building: { status: 'building', note: 'Waiting to seal' },
  no_report: { status: 'no_report', note: 'Nothing sealed yet' },
  list_incomplete: { status: 'list_incomplete', note: 'Report list incomplete' },
}

export function legacyAudit(cells: readonly ReportCell[]) {
  const audit = cells.find(cell => cell.legacyIndependentAudit)?.legacyIndependentAudit ?? null
  if (!audit) return null
  return audit.unknownCount === null ? 'unknown' : String(audit.unknownCount)
}

export function entryPoints(cells: readonly ReportCell[]) {
  const today = new Set<string>()
  const canvas = new Set<string>()
  for (const cell of cells) (cell.stratum.flow === 'v2_canvas' ? canvas : today).add(cell.stratum.entryPoint)
  return { today: [...today].sort(), canvas: [...canvas].sort() }
}

export type RecoveryView = { kind: 'loading' | 'denied' | 'error' | 'sealed' | 'placeholder', placeholder?: PlaceholderKind, latestUnavailable?: boolean, latestUnconfirmed?: boolean, building: boolean, canRefresh: boolean }
export type Recovery = 'success' | 'in_progress' | 'terminal' | 'retry' | 'refresh'

export function recoveryFor(view: RecoveryView): Recovery {
  if (view.kind === 'loading') return 'in_progress'
  if (view.kind === 'denied') return 'terminal'
  if (view.kind === 'error' || view.latestUnconfirmed || view.placeholder === 'list_incomplete') return 'retry'
  if (view.building || view.placeholder === 'building') return 'in_progress'
  if (view.kind === 'sealed' && !view.latestUnavailable) return 'success'
  return view.canRefresh ? 'refresh' : 'retry'
}
