import {
  FALSE_MASTERY_NEXT_DELAYED_VERSION, LEARN_REPORT_INSUFFICIENT_LEARNERS, LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION, LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION, LEARN_V2_REPORT_SENSITIVITY_POLICY_VERSION, VERIFIED_LEARNING_GAIN_VERSION,
  learnPublishedMeasurementReportSchema, learnPublishedReportMetricSchema, learnReportEstimateSchema, learnReportMetricSchema,
  validateLearnPublishedMeasurementReportCells, type LearnPublishedReportMetric, type LearnReportPopulationAdmission,
} from '#shared/learn-v2-measurement-report'
import type { LearnV2AggregateExport, LearnV2Report, LearnV2ReportCells, LearnV2ReportDiscovery, LearnV2ReportOperationalReason, LearnV2ReportView } from '../../convex/lib/learnV2PublicContract'
import { decideReportView } from '../../convex/lib/learnV2MeasurementReportView'

export const FIXTURE_START = Date.UTC(2026, 9, 1)
export const FIXTURE_END = Date.UTC(2026, 10, 1)
export const FIXTURE_CUTOFF = Date.UTC(2026, 10, 24, 6)
export const FIXTURE_NOW = Date.UTC(2026, 11, 1, 9)
export const FIXTURE_FROZEN_AT = Date.UTC(2026, 8, 30, 12)
const digest = (seed: string) => `sha256:${seed.repeat(64).slice(0, 64)}`

type Population = 'today' | 'today_canvas' | 'canvas'
const STRATA = {
  today: { flow: 'v2_today', checkSurface: 'today', entryPoint: 'today.v1' },
  today_canvas: { flow: 'v2_today', checkSurface: 'canvas', entryPoint: 'today.v1' },
  canvas: { flow: 'v2_canvas', checkSurface: 'canvas', entryPoint: 'canvas.v1' },
} as const

export type CellSpec = {
  metric: 'vlg' | 'fm'
  horizon: 7 | 30 | null
  population: Population
  eligible: number
  observed: number
  learners?: number
  value?: number | null
  bounds?: [number, number] | null
  ci?: [number, number] | null
  failed?: number
  notYetDue?: number
  flagged?: number
  notAdmitted?: number
  rubric?: boolean
  learnerValue?: number | null
  suppressed?: boolean
  emptyStatus?: 'no_eligible_population' | 'not_yet_due'
}

function estimate(input: { population: number, observed: number, learners: number, value: number | null, bounds: [number, number] | null, ci: [number, number] | null,
  reasons: string[], emptyStatus: 'no_eligible_population' | 'not_yet_due' }) {
  const { population, observed, learners } = input
  const status = !population ? input.emptyStatus : observed === population ? 'observed_complete' : observed ? 'partial_observed' : 'insufficient_data'
  const ci = input.ci && learners >= 20 ? input.ci : null
  const value = observed ? input.value : null
  const allEligible = population && observed === population ? value : null
  const bounds = population ? (input.bounds ?? (value !== null && observed === population ? [value, value] : null)) : null
  const reasons = [...input.reasons]
  if (!population) reasons.push(input.emptyStatus)
  if (!ci) reasons.push('insufficient_clusters')
  if (observed < population) reasons.push('missing_delayed')
  return learnReportEstimateSchema.parse({
    population, observed, contributingLearners: learners, status, populationState: 'known', sourceCoverage: 'complete',
    outcomeCoverage: !population || !observed ? 'none' : observed === population ? 'complete' : 'partial', validity: 'provisional',
    precision: ci ? 'available' : 'insufficient_clusters', observedValue: value, allEligibleValue: allEligible,
    missingOutcomeBounds: bounds ? { lower: bounds[0], upper: bounds[1] } : null,
    confidenceInterval: ci ? { lower: ci[0], upper: ci[1] } : null, reasonCodes: [...new Set(reasons)],
  })
}

function stratum(spec: CellSpec) {
  const base = STRATA[spec.population]
  return {
    ...base, depth: 'working' as const, startingBand: 'all' as const,
    responseKind: spec.horizon === null ? 'unknown' as const : spec.rubric ? 'bounded_rubric' as const : 'keyed' as const,
    scoringKind: spec.horizon === null ? 'unknown' as const : spec.rubric ? 'model' as const : 'deterministic' as const,
    configurationDigest: spec.horizon === null ? null : digest(spec.rubric ? 'b' : 'a'),
    observedModel: spec.rubric && spec.horizon !== null ? 'fixture-scorer-a' : null,
    observedUpstream: spec.rubric && spec.horizon !== null ? 'fixture-upstream' : null,
    familyValidationStatus: spec.horizon === null ? 'unknown' as const : 'provisional_equivalent' as const,
  }
}

const orders = () => ({ ABC: 0, ACB: 0, BAC: 0, BCA: 0, CAB: 0, CBA: 0, AB: 0, BA: 0, unknown: 0 })
const forms = () => ({ A: 0, B: 0, C: 0, D: 0, E: 0, F: 0, unknown: 0 })
const half = (value: number) => Math.ceil(value / 2)

function suppressedCell(spec: CellSpec, weighting: 'capability_episode' | 'learner_sensitivity'): LearnPublishedReportMetric {
  return learnPublishedReportMetricSchema.parse({
    metric: spec.metric === 'vlg' ? VERIFIED_LEARNING_GAIN_VERSION : FALSE_MASTERY_NEXT_DELAYED_VERSION, horizonDays: spec.horizon, weighting, stratum: stratum(spec),
    status: 'insufficient_data', populationState: 'unknown', sourceCoverage: 'unknown', outcomeCoverage: 'unknown', validity: 'unknown', precision: 'unknown',
    observedValue: null, allEligibleValue: null, missingOutcomeBounds: null, confidenceInterval: null, reasonCodes: [LEARN_REPORT_INSUFFICIENT_LEARNERS],
    counts: null, legacyIndependentAudit: null, replacements: null, instrumentation: null, sensitivity: null, allocations: null,
    sourceAccounting: null, attritionByStartingBand: null, publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
  })
}

export function publishedCell(spec: CellSpec, weighting: 'capability_episode' | 'learner_sensitivity' = 'capability_episode'): LearnPublishedReportMetric {
  if (spec.suppressed) return suppressedCell(spec, weighting)
  const gain = spec.metric === 'vlg'
  const N = spec.eligible
  const n = spec.observed
  const learners = spec.learners ?? n
  const missing = N - n
  const accepted = n + Math.floor(missing / 2)
  const validDelayed = gain ? n + Math.floor(missing / 4) : n
  const validCold = n + Math.floor(missing * 3 / 4)
  const failed = spec.failed ?? 0
  const flagged = Math.min(spec.flagged ?? 0, n)
  const notYetDue = spec.notYetDue ?? 0
  const notAdmitted = gain ? spec.notAdmitted ?? 0 : 0
  const considered = gain ? N + notAdmitted + notYetDue : 0
  const value = weighting === 'learner_sensitivity' ? spec.learnerValue ?? spec.value ?? null : spec.value ?? null
  const reasons = spec.horizon === null ? ['first_slot_claim_missing', 'provisional_form_or_scorer'] : ['provisional_form_or_scorer']
  const emptyStatus = spec.emptyStatus ?? 'no_eligible_population'
  const primary = estimate({ population: N, observed: n, learners, value, bounds: spec.bounds ?? null, ci: spec.ci ?? null, reasons, emptyStatus })
  const empty = estimate({ population: 0, observed: 0, learners: 0, value: null, bounds: null, ci: null, reasons: ['provisional_form_or_scorer'], emptyStatus: 'no_eligible_population' })
  const sensitive = estimate({ population: N - flagged, observed: n - flagged, learners: Math.min(n - flagged, learners), value,
    bounds: spec.bounds ?? null, ci: null, reasons, emptyStatus: 'no_eligible_population' })
  const { population: _p, observed: _o, contributingLearners: _l, ...fields } = primary
  const distinct = (value: number) => Math.min(value, learners + missing)
  const bandValues = (population: number, acc: number, valid: number, paired: number) => ({ population, accepted: acc, validScored: valid, paired })
  const first = bandValues(half(N), Math.min(half(accepted), half(N)), Math.min(half(validDelayed), half(accepted)), Math.min(half(n), half(validDelayed)))
  const second = bandValues(N - first.population, accepted - first.accepted, validDelayed - first.validScored, n - first.paired)
  const sourcePopulation = Math.max(N, considered)
  const reason = (affected = 0) => ({ covered: sourcePopulation, affected, unknown: 0 })
  const cell = learnReportMetricSchema.parse({
    metric: gain ? VERIFIED_LEARNING_GAIN_VERSION : FALSE_MASTERY_NEXT_DELAYED_VERSION, horizonDays: spec.horizon, weighting, stratum: stratum(spec), ...fields,
    counts: {
      considered, notAdmitted, horizonNotAssigned: 0, anchorNotStarted: 0, notYetDue, windowOpen: 0,
      maturedEpisodes: gain ? N : 0, operationallyEligible: gain ? N : 0, acceptedSubmissions: gain ? accepted : 0, validDelayedScores: gain ? validDelayed : 0,
      validColdScores: gain ? validCold : 0, comparablePairs: gain ? n : 0,
      maturedClaims: gain ? 0 : N, checkedClaims: gain ? 0 : n, failedClaims: gain ? 0 : failed,
      acceptedColdSubmissions: gain ? N : 0, acceptedClaims: gain ? 0 : accepted,
      dispositions: { missing_cold: gain ? validDelayed - n : 0, missing_delayed: N - accepted, abandoned: 0, assisted_contaminated: 0, invalid_item_novelty: 0,
        evidence_unavailable: 0, pin_flow_treatment_mismatch: 0, access_provider_blocked: 0, scoring_pending: accepted - validDelayed, reconciliation_required: 0, valid_scored: n },
      distinctLearners: gain
        ? { maturedEpisodes: distinct(N), operationallyEligible: distinct(N), acceptedSubmissions: distinct(accepted), validDelayedScores: distinct(validDelayed),
            validColdScores: distinct(validCold), comparablePairs: learners, maturedClaims: 0, checkedClaims: 0, failedClaims: 0 }
        : { maturedEpisodes: 0, operationallyEligible: 0, acceptedSubmissions: 0, validDelayedScores: 0, validColdScores: 0, comparablePairs: 0,
            maturedClaims: distinct(N), checkedClaims: learners, failedClaims: Math.min(failed, learners) },
    },
    legacyIndependentAudit: { unknownCount: 2, sourceCoverage: 'complete' },
    replacements: { policy: { kind: 'secondary_only' }, originalPopulation: N, withLinkedReplacement: 0, withAcceptedReplacement: 0,
      withValidReplacement: 0, withComparableReplacement: 0, primaryIncludedPairs: 0, secondary: empty },
    instrumentation: { pasteFlagged: flagged, focusFlagged: 0, eitherFlagged: flagged, unknownUnflagged: 0, knownUnflagged: N - flagged,
      pasteUnknown: 0, focusUnknown: 0, unknownInstrumentation: 0, flaggedWithUnknownInstrumentation: 0 },
    sensitivity: { policyVersion: LEARN_V2_REPORT_SENSITIVITY_POLICY_VERSION, excludingFlagged: sensitive },
    allocations: {
      assignedOrders: { ...orders(), ABC: N }, observedOrders: { ...orders(), ABC: accepted },
      assignedColdForms: { ...forms(), A: gain ? N : 0 }, observedColdForms: { ...forms(), A: gain ? N : 0 },
      assignedDelayedForms: { ...forms(), B: half(N), C: N - half(N) }, observedDelayedForms: { ...forms(), B: half(accepted), C: accepted - half(accepted) },
    },
    sourceAccounting: { population: sourcePopulation, missingT0: reason(), unknownExposure: reason(Math.floor(N / 20)), exhaustedInventory: reason(),
      purgedEvidence: reason(), replacement: reason(), treatmentChange: reason(), outsideHelpUncertainty: reason(Math.floor(N / 12)) },
    attritionByStartingBand: { below40: first, from40To80: second, from80To100: bandValues(0, 0, 0, 0), unknown: bandValues(0, 0, 0, 0) },
  })
  return learnPublishedReportMetricSchema.parse({ ...cell, publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION })
}

export function publishedCells(specs: CellSpec[]) {
  return specs.flatMap(spec => [publishedCell(spec), publishedCell(spec, 'learner_sensitivity')])
}

export function cellPages(reportRunId: string, cells: LearnPublishedReportMetric[]): Exclude<LearnV2ReportCells, { status: string }>[] {
  const pages = []
  for (let offset = 0; offset < Math.max(cells.length, 1); offset += 8) {
    const isDone = offset + 8 >= cells.length
    pages.push(validateLearnPublishedMeasurementReportCells({ version: LEARN_V2_MEASUREMENT_REPORT_VERSION, reportRunId,
      cells: cells.slice(offset, offset + 8), cursor: isDone ? null : String(offset + 8), isDone }) as Exclude<LearnV2ReportCells, { status: string }>)
  }
  return pages
}

export function sealedManifest(reportRunId: string, extra: { populationAdmission?: LearnReportPopulationAdmission, syntheticEvidence?: boolean, cutoff?: number } = {}): LearnV2Report {
  const cutoff = extra.cutoff ?? FIXTURE_CUTOFF
  return learnPublishedMeasurementReportSchema.parse({
    version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'sealed', reportRunId,
    query: { version: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, cohortVersion: 'cohort.baseline-today.v1', epoch: 'epoch.2026-10', protocolVersion: 'protocol.baseline.v1',
      enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff },
    provenance: { kind: 'aggregate_snapshot', sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
      adapterVersion: 'learn-v2.report-adapter.v1', codeVersion: LEARN_V2_MEASUREMENT_REPORT_CODE_VERSION, rosterDigest: digest('e2c4'), inputDigest: digest('7d10'),
      cutoff, extractionStartedAt: cutoff, extractionEndedAt: cutoff + 9 * 60_000, sourceCoverage: 'complete', episodeCount: null, inputBytes: null,
      bootstrapSeed: digest('aa31'), bootstrapReplicates: 10_000, publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION },
    ...(extra.populationAdmission ? { populationAdmission: extra.populationAdmission } : {}),
    ...(extra.syntheticEvidence !== undefined ? { syntheticEvidence: extra.syntheticEvidence } : {}),
  }) as LearnV2Report
}

export const failedReceipt = (): LearnV2Report => ({ version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'failed', reasonCodes: ['report_unavailable'] })
export function unavailableManifest(status: 'disabled' | 'unavailable' | 'building', reasonCodes: LearnV2ReportOperationalReason[]): LearnV2Report {
  return learnPublishedMeasurementReportSchema.parse({ version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status, reasonCodes }) as LearnV2Report
}

export function aggregatePage(manifest: LearnV2Report, page: Exclude<LearnV2ReportCells, { status: string }>): LearnV2AggregateExport {
  if (manifest.status !== 'sealed') return manifest
  const { reportRunId, query, provenance, populationAdmission, syntheticEvidence } = manifest
  return { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'aggregate_page', page,
    manifest: { reportRunId, query, provenance,
      ...(populationAdmission ? { populationAdmission } : {}),
      ...(syntheticEvidence !== undefined ? { syntheticEvidence } : {}) } }
}

export type RunRef = { reportRunId: string, cutoff?: number }
export function discovery(latestRun: RunRef | null = null, grants = 1, enrollableFrom = FIXTURE_FROZEN_AT): LearnV2ReportDiscovery {
  const summary = latestRun ? { reportRunId: latestRun.reportRunId as never, enrollmentStartAt: FIXTURE_START, enrollmentEndAt: FIXTURE_END, cutoff: latestRun.cutoff ?? FIXTURE_CUTOFF } : null
  return { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'available', isComplete: true,
    grants: Array.from({ length: grants }, () => ({ viewerGrantId: 'grant_fixture' as never, cohortVersion: 'cohort.baseline-today.v1', epoch: 'epoch.2026-10',
      protocolVersion: 'protocol.baseline.v1', enrollableFrom, expiresAt: FIXTURE_NOW + 30 * 86_400_000, latestRun: summary })) }
}

export type ViewSpec = {
  target?: { id: string, status: 'sealed' | 'building' | 'ended', cutoff?: number, start?: number, end?: number, createdAt?: number } | null
  seal?: { manifest: LearnV2Report, cells: LearnPublishedReportMetric[] } | null
  complete?: boolean
  pagesFailed?: boolean
  request?: string | null
  requestCreatedAt?: number
  now?: number
  enrollableFrom?: number
  expiresAt?: number
  inline?: number
}
export function reportView(spec: ViewSpec = {}): LearnV2ReportView {
  const now = spec.now ?? FIXTURE_NOW
  const enrollableFrom = spec.enrollableFrom ?? FIXTURE_FROZEN_AT
  const target = spec.target ? { id: spec.target.id as never, status: spec.target.status, cutoff: spec.target.cutoff ?? FIXTURE_CUTOFF,
    start: spec.target.start ?? FIXTURE_START, end: spec.target.end ?? FIXTURE_END, createdAt: spec.target.createdAt ?? 1 } : null
  const manifest = spec.seal?.manifest.status === 'sealed' ? spec.seal.manifest : null
  const shown = manifest ? { id: manifest.reportRunId, start: manifest.query.enrollmentStartAt, end: manifest.query.enrollmentEndAt } : null
  const decision = decideReportView({ now, enrollableFrom, complete: spec.complete ?? true, pagesFailed: spec.pagesFailed ?? false,
    request: spec.request ? { id: spec.request as never, createdAt: spec.request === target?.id ? target.createdAt : spec.requestCreatedAt ?? 0 } : null, target, shown })
  const cells = spec.seal?.cells ?? []
  const inline = Math.min(spec.inline ?? cells.length, cells.length)
  return {
    version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'ready', serverTime: now, ...decision,
    grant: { viewerGrantId: 'grant_fixture' as never, cohortVersion: 'cohort.baseline-today.v1', epoch: 'epoch.2026-10', protocolVersion: 'protocol.baseline.v1',
      enrollableFrom, expiresAt: spec.expiresAt ?? FIXTURE_NOW + 30 * 86_400_000 },
    report: manifest && !spec.pagesFailed ? { manifest, cells: cells.slice(0, inline), cursor: inline < cells.length ? String(inline) : null } : null,
    run: target && { reportRunId: target.id, enrollmentStartAt: target.start, enrollmentEndAt: target.end, cutoff: target.cutoff },
  }
}
export const noGrantView = (now = FIXTURE_NOW): LearnV2ReportView => ({ version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'no_grant', serverTime: now })

type Admission = 'published' | 'withheld' | 'not_admitted'
export const admission = (today: Admission, todayCanvas: Admission, canvas: Admission) =>
  ([['today', today], ['today_canvas', todayCanvas], ['canvas', canvas]] as const).map(([population, status]) =>
    ({ population, status, considered: null, admitted: status === 'not_admitted' ? 0 : null })) as LearnReportPopulationAdmission

export const SCENARIOS = {
  complete: () => publishedCells([
    { metric: 'vlg', horizon: 7, population: 'today', eligible: 36, observed: 36, learners: 29, value: 14.2, ci: [6.8, 21.5], learnerValue: 12.9, notAdmitted: 5, flagged: 3 },
    { metric: 'vlg', horizon: 7, population: 'today', eligible: 12, observed: 12, learners: 11, value: 9.5, rubric: true, learnerValue: 8.8 },
    { metric: 'vlg', horizon: 30, population: 'today', eligible: 34, observed: 34, learners: 28, value: 8.6, ci: [1.2, 15.9], learnerValue: 7.9, notAdmitted: 5 },
    { metric: 'vlg', horizon: 30, population: 'today', eligible: 11, observed: 11, learners: 10, value: -4.3, rubric: true, learnerValue: -3.6 },
    { metric: 'fm', horizon: 7, population: 'today', eligible: 22, observed: 22, learners: 21, failed: 5, value: 0.227, ci: [0.09, 0.41] },
    { metric: 'fm', horizon: 30, population: 'today', eligible: 7, observed: 7, failed: 2, value: 0.286 },
  ]),
  partial: () => publishedCells([
    { metric: 'vlg', horizon: 7, population: 'today', eligible: 30, observed: 12, learners: 11, value: 25, bounds: [0, 70], learnerValue: 22.4, notAdmitted: 4, flagged: 4 },
    { metric: 'vlg', horizon: 7, population: 'today', eligible: 4, observed: 2, rubric: true, suppressed: true },
    { metric: 'vlg', horizon: 30, population: 'today', eligible: 11, observed: 7, value: -12.5, bounds: [-40.5, 22.7], notYetDue: 10, notAdmitted: 4 },
    { metric: 'fm', horizon: 7, population: 'today', eligible: 30, observed: 15, failed: 6, value: 0.4, bounds: [0.2, 0.7] },
    { metric: 'fm', horizon: 30, population: 'today', eligible: 0, observed: 0, notYetDue: 12, emptyStatus: 'not_yet_due' },
  ]),
  threePopulations: () => publishedCells((['today', 'today_canvas', 'canvas'] as const).flatMap(population => [
    { metric: 'vlg', horizon: 7, population, eligible: 30, observed: 12, value: 25, bounds: [0, 70] },
    { metric: 'vlg', horizon: 30, population, eligible: 30, observed: 21, learners: 21, value: 57.1, bounds: [30, 70], ci: [33.3, 81] },
    { metric: 'fm', horizon: 7, population, eligible: 30, observed: 15, failed: 6, value: 0.4, bounds: [0.2, 0.7] },
    { metric: 'fm', horizon: 30, population, eligible: 0, observed: 0 },
  ] satisfies CellSpec[])),
} as const
