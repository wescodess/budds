import {
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
} from './learn-phase-e-capabilities'
import {
  canonicalLearnJson,
  sha256LearnDigest,
  sha256LearnHex,
} from './learn-v2-learner-brief'
import {
  LEARN_KNOWLEDGE_UNCERTAINTY_STATES,
  LEARN_LEARNER_MODEL_LIMITS,
  roundLearnerModelDecimal,
  type LearnKnowledgeUncertainty,
} from './learn-v2-learner-model'
import {
  computeKnowledgeEstimateV1,
  type KnowledgeObservationInput,
} from './learn-v2-learner-model-math'

export const LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION = 'learn-v2.learner-model-offline-eval.v1' as const

export const LEARN_OFFLINE_EVAL_POPULATIONS = Object.freeze(['today', 'canvas'] as const)
export type LearnOfflineEvalPopulation = typeof LEARN_OFFLINE_EVAL_POPULATIONS[number]

export const LEARN_OFFLINE_EVAL_HORIZONS = Object.freeze(['day_7', 'day_30'] as const)
export type LearnOfflineEvalHorizon = typeof LEARN_OFFLINE_EVAL_HORIZONS[number]

export const LEARN_OFFLINE_EVAL_COMPARATOR_IDS = Object.freeze([
  'delayed_pass_rate_baseline',
  'neutral_prior_baseline',
  'cold_only_ablation',
  'delayed_only_ablation',
  'protected_offline_ablation',
] as const)
export type LearnOfflineEvalComparatorId = typeof LEARN_OFFLINE_EVAL_COMPARATOR_IDS[number]

export const LEARN_OFFLINE_EVAL_ESTIMATOR_IDS = Object.freeze([
  'exact_teaching',
  ...LEARN_OFFLINE_EVAL_COMPARATOR_IDS,
] as const)
export type LearnOfflineEvalEstimatorId = typeof LEARN_OFFLINE_EVAL_ESTIMATOR_IDS[number]

export const LEARN_OFFLINE_EVAL_LIMITS = Object.freeze({
  bootstrapReplicates: LEARN_LEARNER_MODEL_LIMITS.offlineBootstrapReplicates,
  minContributingLearners: LEARN_LEARNER_MODEL_LIMITS.offlineMinContributingLearners,
  neutralPriorPrediction: 0.5,
  maxTargetsPerEvaluation: 20_000,
} as const)

export const LEARN_OFFLINE_EVAL_RELIABILITY_BANDS = Object.freeze([
  { bandKey: '0.00_0.20', lowerBound: 0, upperBound: 0.2, upperInclusive: false },
  { bandKey: '0.20_0.40', lowerBound: 0.2, upperBound: 0.4, upperInclusive: false },
  { bandKey: '0.40_0.60', lowerBound: 0.4, upperBound: 0.6, upperInclusive: false },
  { bandKey: '0.60_0.80', lowerBound: 0.6, upperBound: 0.8, upperInclusive: false },
  { bandKey: '0.80_1.00', lowerBound: 0.8, upperBound: 1.0, upperInclusive: true },
] as const)

export type OfflineEvalObservationSourceKind =
  | 'instructional'
  | 'calibration'
  | 'measurement_cold'
  | 'measurement_delayed'

export type OfflineEvalObservationInput = KnowledgeObservationInput & Readonly<{
  sourceKind: OfflineEvalObservationSourceKind
  formId?: string | null
}>

export type OfflineEvalOutcomeStatus = 'observed' | 'missing' | 'unscored' | 'ineligible'

export type OfflineEvalTargetInput = Readonly<{
  targetId: string
  learnerKey: string
  targetKey: string
  population: LearnOfflineEvalPopulation
  horizon: LearnOfflineEvalHorizon
  forecastAtUtcMs: number
  activeKnowledgeResetEpoch: number
  targetSubmissionId?: string | null
  targetCaseId?: string | null
  targetFormId?: string | null
  startingLevel?: string | null
  formId?: string | null
  pasteOrFocusFlagged?: boolean
  outcomeStatus: OfflineEvalOutcomeStatus
  outcomePassed: boolean | null
  outcomeAuthorized?: boolean
  outcomeRetained?: boolean
  outcomeCaseNovel?: boolean
  outcomeUnassisted?: boolean
  outcomeT0Backed?: boolean
  observations: readonly OfflineEvalObservationInput[]
  historicalLatestEligibleAcceptedAtUtcMs?: number | null
  authorityFenceActive?: boolean
  personalizationEnabled?: boolean
  openDisputeCount?: number
}>

export type OfflineEvalEvidenceOrigin = 'synthetic_fixture' | 'real_production_shadow'

export type EvaluateLearnerModelOfflineShadowInput = Readonly<{
  evaluationId: string
  bootstrapSeed: string
  bootstrapReplicates?: number
  evidenceOrigin?: OfflineEvalEvidenceOrigin
  rosterDigest?: string
  cutoffUtcMs?: number
  targets: readonly OfflineEvalTargetInput[]
}>

export type OfflineEvalReliabilityBand = Readonly<{
  bandKey: string
  lowerBound: number
  upperBound: number
  count: number
  meanPredictedProbability: number | null
  observedPassRate: number | null
  calibrationError: number | null
}>

export type OfflineEvalEstimatorMetrics = Readonly<{
  estimatorId: LearnOfflineEvalEstimatorId
  observedCount: number
  abstentionCount: number
  abstentionRate: number | null
  nonAbstainedCount: number
  coverageRate: number | null
  brierLoss: number | null
  rocAuc: number | null
  uncertaintyCounts: Readonly<Record<LearnKnowledgeUncertainty, number>>
  reliabilityBands: readonly OfflineEvalReliabilityBand[]
}>

export type OfflineEvalBootstrapInterval = Readonly<{
  seed: string
  replicates: number
  learnerClusterCount: number
  pointEstimate: number
  bootstrapMean: number
  lower95: number
  upper95: number
  strictlyAboveZero: boolean
}>

export type OfflineEvalPairedComparison = Readonly<{
  comparatorId: LearnOfflineEvalComparatorId
  observedCount: number
  teachingBrierLoss: number | null
  comparatorBrierLoss: number | null
  /** `mean(brier_teaching - brier_comparator)` — negative values indicate lower loss for exact teaching. */
  meanPairedBrierDifference: number | null
  /** `mean(brier_comparator - brier_teaching)` — positive values indicate improvement by exact teaching. */
  meanBrierImprovement: number | null
  teachingRocAuc: number | null
  comparatorRocAuc: number | null
  aucDelta: number | null
  aucDegraded: boolean | null
  bootstrap: OfflineEvalBootstrapInterval | null
}>

export type OfflineEvalSliceSummary = Readonly<{
  sliceKey: string
  eligibleCount: number
  observedCount: number
  missingCount: number
  unscoredCount: number
  teachingBrierLoss: number | null
  delayedBaselineBrierLoss: number | null
  neutralPriorBrierLoss: number | null
}>

export type OfflineEvalStratumFloorFailureReason =
  | 'below_learner_floor'
  | 'missing_pass_outcomes'
  | 'missing_fail_outcomes'

export type OfflineEvalStratumReport = Readonly<{
  stratumKey: `${LearnOfflineEvalPopulation}:${LearnOfflineEvalHorizon}`
  population: LearnOfflineEvalPopulation
  horizon: LearnOfflineEvalHorizon
  status: 'evaluated' | 'insufficient_data'
  floorPassed: boolean
  floorFailureReasons: readonly OfflineEvalStratumFloorFailureReason[]
  modelAdvicePermitted: boolean
  counts: Readonly<{
    totalInputCount: number
    eligibleCount: number
    observedCount: number
    missingCount: number
    unscoredCount: number
    ineligibleCount: number
    distinctLearnerCount: number
    passCount: number
    failCount: number
    missingOrUnscoredRate: number | null
  }>
  estimators: Readonly<Record<LearnOfflineEvalEstimatorId, OfflineEvalEstimatorMetrics>>
  pairedComparisons: Readonly<Record<LearnOfflineEvalComparatorId, OfflineEvalPairedComparison>>
  pasteOrFocusSensitivity: Readonly<{
    clean: OfflineEvalSliceSummary
    flagged: OfflineEvalSliceSummary
  }>
  startingLevelSplits: readonly OfflineEvalSliceSummary[]
  formSplits: readonly OfflineEvalSliceSummary[]
}>

export type OfflineEvalReadinessStatus = 'ready_to_run' | 'insufficient_data'

export type OfflineEvalLiveValidationStatus =
  | 'not_passed_synthetic_only'
  | 'not_passed_insufficient_data'
  | 'not_passed_criteria_unmet'
  | 'eligible_for_owner_gate_review'

export type LearnerModelOfflineShadowEvaluationReport = Readonly<{
  version: typeof LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION
  modelPolicyVersion: typeof LEARN_V2_LEARNER_MODEL_VERSION
  knowledgePolicyVersion: typeof LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION
  evaluationId: string
  evidenceOrigin: OfflineEvalEvidenceOrigin
  readinessStatus: OfflineEvalReadinessStatus
  livePredictiveValidationStatus: OfflineEvalLiveValidationStatus
  modelAdvicePermitted: boolean
  liveProviderSpendUsd: 0
  bootstrapSeed: string
  bootstrapReplicates: number
  reportingFloorMinLearners: number
  rosterDigest: string
  cutoffUtcMs: number | null
  strata: readonly OfflineEvalStratumReport[]
  reportDigest: string
}>

function binaryCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function createSeededPrng(seedText: string): () => number {
  const hex = sha256LearnHex(seedText)
  let a = Number.parseInt(hex.slice(0, 8), 16) >>> 0
  let b = Number.parseInt(hex.slice(8, 16), 16) >>> 0
  let c = Number.parseInt(hex.slice(16, 24), 16) >>> 0
  let d = Number.parseInt(hex.slice(24, 32), 16) >>> 0
  // sfc32 — fast, deterministic, full-period 128-bit state PRNG.
  const next = () => {
    a >>>= 0
    b >>>= 0
    c >>>= 0
    d >>>= 0
    let t = (a + b) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = (c << 21) | (c >>> 11)
    d = (d + 1) | 0
    t = (t + d) | 0
    c = (c + t) | 0
    return (t >>> 0) / 4294967296
  }
  // Warm up 12 rounds to diffuse initial seed bits thoroughly.
  for (let i = 0; i < 12; i++) next()
  return next
}

/**
 * Exact deterministic ROC AUC via Mann-Whitney U rank-sum with midranks for ties.
 * Equivalent to `(#concordant + 0.5 * #ties) / (|P| * |Q|)` in `O(n log n)`.
 * Returns `null` when either outcome class is absent.
 */
export function computeExactRocAuc(
  predictions: readonly number[],
  outcomes: readonly (0 | 1)[],
): number | null {
  const n = predictions.length
  if (n === 0 || n !== outcomes.length) return null

  let posCount = 0
  let negCount = 0
  for (let i = 0; i < n; i++) {
    if (outcomes[i] === 1) posCount++
    else negCount++
  }
  if (posCount === 0 || negCount === 0) return null

  const order = new Array<number>(n)
  for (let i = 0; i < n; i++) order[i] = i
  order.sort((leftIdx, rightIdx) => {
    const diff = predictions[leftIdx]! - predictions[rightIdx]!
    if (diff !== 0) return diff
    return leftIdx - rightIdx
  })

  let positiveRankSum = 0
  let i = 0
  while (i < n) {
    let j = i + 1
    const val = predictions[order[i]!]!
    while (j < n && predictions[order[j]!]! === val) {
      j++
    }
    // 1-based midrank for [i, j) is ((i + 1) + j) / 2
    const avgRank = (i + 1 + j) / 2
    for (let k = i; k < j; k++) {
      if (outcomes[order[k]!] === 1) {
        positiveRankSum += avgRank
      }
    }
    i = j
  }

  const uStatistic = positiveRankSum - (posCount * (posCount + 1)) / 2
  const auc = uStatistic / (posCount * negCount)
  return roundLearnerModelDecimal(Math.max(0, Math.min(1, auc)))
}

export function computeBrierLoss(
  predictions: readonly number[],
  outcomes: readonly (0 | 1)[],
): number | null {
  const n = predictions.length
  if (n === 0 || n !== outcomes.length) return null
  let sum = 0
  for (let i = 0; i < n; i++) {
    const diff = predictions[i]! - outcomes[i]!
    sum += diff * diff
  }
  return roundLearnerModelDecimal(sum / n)
}

export function computeReliabilityBands(
  predictions: readonly number[],
  outcomes: readonly (0 | 1)[],
): readonly OfflineEvalReliabilityBand[] {
  const counts = new Int32Array(LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.length)
  const predSums = new Float64Array(LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.length)
  const outcomeSums = new Float64Array(LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.length)

  for (let i = 0; i < predictions.length; i++) {
    const p = predictions[i]!
    const y = outcomes[i]!
    let bandIdx = LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.length - 1
    for (let b = 0; b < LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.length; b++) {
      const band = LEARN_OFFLINE_EVAL_RELIABILITY_BANDS[b]!
      if (p >= band.lowerBound && (band.upperInclusive ? p <= band.upperBound : p < band.upperBound)) {
        bandIdx = b
        break
      }
    }
    counts[bandIdx]! += 1
    predSums[bandIdx]! += p
    outcomeSums[bandIdx]! += y
  }

  return Object.freeze(
    LEARN_OFFLINE_EVAL_RELIABILITY_BANDS.map((band, idx) => {
      const count = counts[idx]!
      if (count === 0) {
        return Object.freeze({
          bandKey: band.bandKey,
          lowerBound: band.lowerBound,
          upperBound: band.upperBound,
          count: 0,
          meanPredictedProbability: null,
          observedPassRate: null,
          calibrationError: null,
        })
      }
      const meanPred = predSums[idx]! / count
      const obsRate = outcomeSums[idx]! / count
      return Object.freeze({
        bandKey: band.bandKey,
        lowerBound: band.lowerBound,
        upperBound: band.upperBound,
        count,
        meanPredictedProbability: roundLearnerModelDecimal(meanPred),
        observedPassRate: roundLearnerModelDecimal(obsRate),
        calibrationError: roundLearnerModelDecimal(meanPred - obsRate),
      })
    }),
  )
}

function interpolateQuantile(sorted: Float64Array, quantile: number): number {
  const n = sorted.length
  if (n === 0) return 0
  if (n === 1) return sorted[0]!
  const pos = quantile * (n - 1)
  const lower = Math.floor(pos)
  const upper = Math.ceil(pos)
  if (lower === upper) return sorted[lower]!
  const weight = pos - lower
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight
}

/**
 * Deterministic seeded paired learner-cluster bootstrap over per-target Brier
 * improvements (`brier_comparator - brier_teaching`).
 *
 * Pre-aggregates `(count, improvementSum)` per distinct learner sorted by
 * `learnerKey ASC` so 10,000 replicates execute in `< 50 ms` while respecting
 * within-learner correlation exactly.
 */
export function runPairedLearnerClusterBootstrap(input: {
  learnerKeys: readonly string[]
  improvements: readonly number[]
  seed: string
  replicates?: number
}): OfflineEvalBootstrapInterval | null {
  const n = input.learnerKeys.length
  if (n === 0 || n !== input.improvements.length) return null

  const replicates = input.replicates ?? LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates
  if (!Number.isSafeInteger(replicates) || replicates < 1) {
    throw new RangeError('bootstrap replicates must be a positive integer')
  }

  const byLearner = new Map<string, { count: number, sum: number }>()
  let totalSum = 0
  for (let i = 0; i < n; i++) {
    const key = input.learnerKeys[i]!
    const value = input.improvements[i]!
    totalSum += value
    const existing = byLearner.get(key)
    if (existing) {
      existing.count++
      existing.sum += value
    }
    else {
      byLearner.set(key, { count: 1, sum: value })
    }
  }

  const sortedLearners = [...byLearner.keys()].sort(binaryCompare)
  const learnerCount = sortedLearners.length
  if (learnerCount === 0) return null

  const counts = new Int32Array(learnerCount)
  const sums = new Float64Array(learnerCount)
  for (let i = 0; i < learnerCount; i++) {
    const agg = byLearner.get(sortedLearners[i]!)!
    counts[i] = agg.count
    sums[i] = agg.sum
  }

  const rng = createSeededPrng(input.seed)
  const sampleMeans = new Float64Array(replicates)
  let replicateMeanSum = 0

  for (let r = 0; r < replicates; r++) {
    let drawCount = 0
    let drawDiffSum = 0
    for (let k = 0; k < learnerCount; k++) {
      const idx = Math.floor(rng() * learnerCount)
      drawCount += counts[idx]!
      drawDiffSum += sums[idx]!
    }
    const mean = drawCount > 0 ? drawDiffSum / drawCount : 0
    sampleMeans[r] = mean
    replicateMeanSum += mean
  }

  sampleMeans.sort()

  const pointEstimate = roundLearnerModelDecimal(totalSum / n)
  const bootstrapMean = roundLearnerModelDecimal(replicateMeanSum / replicates)
  const lower95 = roundLearnerModelDecimal(interpolateQuantile(sampleMeans, 0.025))
  const upper95 = roundLearnerModelDecimal(interpolateQuantile(sampleMeans, 0.975))

  return Object.freeze({
    seed: input.seed,
    replicates,
    learnerClusterCount: learnerCount,
    pointEstimate,
    bootstrapMean,
    lower95,
    upper95,
    strictlyAboveZero: lower95 > 0,
  })
}

function emptyUncertaintyCounts(): Record<LearnKnowledgeUncertainty, number> {
  return {
    ready: 0,
    sparse: 0,
    mixed: 0,
    stale: 0,
    unknown: 0,
    unavailable: 0,
  }
}

type TargetForecast = Readonly<{
  prediction: number
  abstained: boolean
  uncertainty: LearnKnowledgeUncertainty
}>

function filterAllowedHistoryObservations(
  target: OfflineEvalTargetInput,
): readonly OfflineEvalObservationInput[] {
  return target.observations.filter((obs) => {
    // Strictly exclude the target's own result/case/form and anything not strictly prior to forecastAtUtcMs.
    if (obs.availableAtUtcMs >= target.forecastAtUtcMs) return false
    if (obs.acceptedAtUtcMs >= target.forecastAtUtcMs) return false
    if (target.targetSubmissionId && obs.submissionId === target.targetSubmissionId) return false
    if (target.targetCaseId && obs.caseId && obs.caseId === target.targetCaseId) return false
    const excludedFormId = target.targetFormId ?? target.formId
    if (excludedFormId && obs.formId && obs.formId === excludedFormId) return false
    return true
  })
}

function forecastFromKnowledgeEstimate(
  target: OfflineEvalTargetInput,
  view: 'live_teaching' | 'offline_eval',
  observations: readonly KnowledgeObservationInput[],
  historicalLatestEligibleAcceptedAtUtcMs: number | null,
): TargetForecast {
  const result = computeKnowledgeEstimateV1({
    asOfUtcMs: target.forecastAtUtcMs,
    view,
    activeKnowledgeResetEpoch: target.activeKnowledgeResetEpoch,
    observations,
    historicalLatestEligibleAcceptedAtUtcMs,
    authorityFenceActive: target.authorityFenceActive,
    personalizationEnabled: target.personalizationEnabled,
    openDisputeCount: target.openDisputeCount,
  })
  const ready = result.estimate.uncertainty === 'ready'
  return {
    // Pinned neutral prediction (0.5) when sparse/mixed/stale/unknown/unavailable (#474 §7).
    prediction: ready ? result.estimate.posteriorMean : LEARN_OFFLINE_EVAL_LIMITS.neutralPriorPrediction,
    abstained: !ready,
    uncertainty: result.estimate.uncertainty,
  }
}

function forecastFromDelayedPassRateBaseline(
  target: OfflineEvalTargetInput,
  allowedHistory: readonly OfflineEvalObservationInput[],
): TargetForecast {
  if (
    target.authorityFenceActive === true
    || target.personalizationEnabled === false
    || (target.openDisputeCount ?? 0) > 0
  ) {
    return {
      prediction: LEARN_OFFLINE_EVAL_LIMITS.neutralPriorPrediction,
      abstained: true,
      uncertainty: 'unavailable',
    }
  }

  // Plain running per-capability delayed pass rate across earlier available delayed outcomes,
  // deduplicated by submissionId so multi-component retries don't double count.
  // Any disputed delayed observation in the active epoch fails closed to unavailable.
  const delayedBySubmission = new Map<string, { passed: boolean, acceptedAtUtcMs: number }>()
  for (const obs of allowedHistory) {
    if (obs.sourceKind !== 'measurement_delayed') continue
    if (obs.knowledgeResetEpoch !== target.activeKnowledgeResetEpoch) continue
    if (obs.status === 'disputed') {
      return {
        prediction: LEARN_OFFLINE_EVAL_LIMITS.neutralPriorPrediction,
        abstained: true,
        uncertainty: 'unavailable',
      }
    }
    if (obs.status !== 'admitted') continue
    const existing = delayedBySubmission.get(obs.submissionId)
    if (!existing) {
      delayedBySubmission.set(obs.submissionId, { passed: obs.passed, acceptedAtUtcMs: obs.acceptedAtUtcMs })
    }
    else if (!obs.passed && existing.passed) {
      existing.passed = false
    }
  }

  const total = delayedBySubmission.size
  if (total === 0) {
    return {
      prediction: LEARN_OFFLINE_EVAL_LIMITS.neutralPriorPrediction,
      abstained: true,
      uncertainty: 'unknown',
    }
  }
  let passes = 0
  for (const entry of delayedBySubmission.values()) {
    if (entry.passed) passes++
  }
  return {
    prediction: roundLearnerModelDecimal(passes / total),
    abstained: false,
    uncertainty: 'ready',
  }
}

function forecastTargetAllEstimators(
  target: OfflineEvalTargetInput,
): Readonly<Record<LearnOfflineEvalEstimatorId, TargetForecast>> {
  const allowedHistory = filterAllowedHistoryObservations(target)
  const coldOnly = allowedHistory.filter(obs => obs.sourceKind === 'measurement_cold')
  const delayedOnly = allowedHistory.filter(obs => obs.sourceKind === 'measurement_delayed')
  const clampedHistoricalLatest = target.historicalLatestEligibleAcceptedAtUtcMs !== undefined
    && target.historicalLatestEligibleAcceptedAtUtcMs !== null
    && target.historicalLatestEligibleAcceptedAtUtcMs < target.forecastAtUtcMs
    ? target.historicalLatestEligibleAcceptedAtUtcMs
    : null

  const exactTeaching = forecastFromKnowledgeEstimate(
    target,
    'live_teaching',
    allowedHistory,
    clampedHistoricalLatest,
  )
  const delayedPassRate = forecastFromDelayedPassRateBaseline(target, allowedHistory)
  const neutralPrior: TargetForecast = {
    prediction: LEARN_OFFLINE_EVAL_LIMITS.neutralPriorPrediction,
    abstained: true,
    uncertainty: 'unknown',
  }
  const coldOnlyAblation = forecastFromKnowledgeEstimate(
    target,
    'offline_eval',
    coldOnly,
    null,
  )
  const delayedOnlyAblation = forecastFromKnowledgeEstimate(
    target,
    'offline_eval',
    delayedOnly,
    null,
  )
  const protectedOfflineAblation = forecastFromKnowledgeEstimate(
    target,
    'offline_eval',
    allowedHistory,
    clampedHistoricalLatest,
  )

  return {
    exact_teaching: exactTeaching,
    delayed_pass_rate_baseline: delayedPassRate,
    neutral_prior_baseline: neutralPrior,
    cold_only_ablation: coldOnlyAblation,
    delayed_only_ablation: delayedOnlyAblation,
    protected_offline_ablation: protectedOfflineAblation,
  }
}

type EvaluatedTargetRow = Readonly<{
  target: OfflineEvalTargetInput
  effectiveOutcomeStatus: OfflineEvalOutcomeStatus
  outcomeBit: 0 | 1 | null
  forecasts: Readonly<Record<LearnOfflineEvalEstimatorId, TargetForecast>>
}>

function classifyEffectiveOutcome(target: OfflineEvalTargetInput): {
  status: OfflineEvalOutcomeStatus
  outcomeBit: 0 | 1 | null
} {
  if (target.outcomeStatus === 'ineligible') {
    return { status: 'ineligible', outcomeBit: null }
  }
  if (target.outcomeStatus === 'missing') {
    return { status: 'missing', outcomeBit: null }
  }
  if (target.outcomeStatus === 'unscored') {
    return { status: 'unscored', outcomeBit: null }
  }
  const meetsScoringContract = (target.outcomeAuthorized ?? true)
    && (target.outcomeRetained ?? true)
    && (target.outcomeCaseNovel ?? true)
    && (target.outcomeUnassisted ?? true)
    && (target.outcomeT0Backed ?? true)
    && typeof target.outcomePassed === 'boolean'

  if (!meetsScoringContract) {
    return { status: 'ineligible', outcomeBit: null }
  }
  return {
    status: 'observed',
    outcomeBit: target.outcomePassed ? 1 : 0,
  }
}

function summarizeSlice(
  sliceKey: string,
  rows: readonly EvaluatedTargetRow[],
): OfflineEvalSliceSummary {
  let eligibleCount = 0
  let observedCount = 0
  let missingCount = 0
  let unscoredCount = 0
  const teachingPreds: number[] = []
  const delayedPreds: number[] = []
  const neutralPreds: number[] = []
  const outcomes: (0 | 1)[] = []

  for (const row of rows) {
    if (row.effectiveOutcomeStatus === 'ineligible') continue
    eligibleCount++
    if (row.effectiveOutcomeStatus === 'missing') {
      missingCount++
      continue
    }
    if (row.effectiveOutcomeStatus === 'unscored' || row.outcomeBit === null) {
      unscoredCount++
      continue
    }
    observedCount++
    teachingPreds.push(row.forecasts.exact_teaching.prediction)
    delayedPreds.push(row.forecasts.delayed_pass_rate_baseline.prediction)
    neutralPreds.push(row.forecasts.neutral_prior_baseline.prediction)
    outcomes.push(row.outcomeBit)
  }

  return Object.freeze({
    sliceKey,
    eligibleCount,
    observedCount,
    missingCount,
    unscoredCount,
    teachingBrierLoss: computeBrierLoss(teachingPreds, outcomes),
    delayedBaselineBrierLoss: computeBrierLoss(delayedPreds, outcomes),
    neutralPriorBrierLoss: computeBrierLoss(neutralPreds, outcomes),
  })
}

function evaluateStratum(
  population: LearnOfflineEvalPopulation,
  horizon: LearnOfflineEvalHorizon,
  rows: readonly EvaluatedTargetRow[],
  bootstrapSeed: string,
  bootstrapReplicates: number,
  evidenceOrigin: OfflineEvalEvidenceOrigin,
): OfflineEvalStratumReport {
  const stratumKey = `${population}:${horizon}` as const

  let eligibleCount = 0
  let observedCount = 0
  let missingCount = 0
  let unscoredCount = 0
  let ineligibleCount = 0
  let passCount = 0
  let failCount = 0
  const observedLearners = new Set<string>()
  const observedRows: EvaluatedTargetRow[] = []

  for (const row of rows) {
    if (row.effectiveOutcomeStatus === 'ineligible') {
      ineligibleCount++
      continue
    }
    eligibleCount++
    if (row.effectiveOutcomeStatus === 'missing') {
      missingCount++
      continue
    }
    if (row.effectiveOutcomeStatus === 'unscored' || row.outcomeBit === null) {
      unscoredCount++
      continue
    }
    observedCount++
    observedLearners.add(row.target.learnerKey)
    if (row.outcomeBit === 1) passCount++
    else failCount++
    observedRows.push(row)
  }

  const distinctLearnerCount = observedLearners.size
  const floorFailureReasons: OfflineEvalStratumFloorFailureReason[] = []
  if (distinctLearnerCount < LEARN_OFFLINE_EVAL_LIMITS.minContributingLearners) {
    floorFailureReasons.push('below_learner_floor')
  }
  if (passCount === 0) {
    floorFailureReasons.push('missing_pass_outcomes')
  }
  if (failCount === 0) {
    floorFailureReasons.push('missing_fail_outcomes')
  }
  const floorPassed = floorFailureReasons.length === 0
  const status = floorPassed ? 'evaluated' as const : 'insufficient_data' as const

  const outcomes = observedRows.map(row => row.outcomeBit!)
  const learnerKeys = observedRows.map(row => row.target.learnerKey)

  const estimatorMetrics = {} as Record<LearnOfflineEvalEstimatorId, OfflineEvalEstimatorMetrics>
  const perEstimatorBriers = {} as Record<LearnOfflineEvalEstimatorId, number[]>

  for (const estimatorId of LEARN_OFFLINE_EVAL_ESTIMATOR_IDS) {
    const preds: number[] = []
    const briers: number[] = []
    const uncertaintyCounts = emptyUncertaintyCounts()
    let abstentionCount = 0

    for (let i = 0; i < observedRows.length; i++) {
      const forecast = observedRows[i]!.forecasts[estimatorId]
      const y = outcomes[i]!
      preds.push(forecast.prediction)
      const diff = forecast.prediction - y
      briers.push(diff * diff)
      if (forecast.abstained) abstentionCount++
      uncertaintyCounts[forecast.uncertainty]++
    }

    perEstimatorBriers[estimatorId] = briers
    const nonAbstainedCount = observedCount - abstentionCount
    estimatorMetrics[estimatorId] = Object.freeze({
      estimatorId,
      observedCount,
      abstentionCount,
      abstentionRate: observedCount > 0 ? roundLearnerModelDecimal(abstentionCount / observedCount) : null,
      nonAbstainedCount,
      coverageRate: observedCount > 0 ? roundLearnerModelDecimal(nonAbstainedCount / observedCount) : null,
      brierLoss: computeBrierLoss(preds, outcomes),
      rocAuc: computeExactRocAuc(preds, outcomes),
      uncertaintyCounts: Object.freeze(uncertaintyCounts),
      reliabilityBands: computeReliabilityBands(preds, outcomes),
    })
  }

  const teachingMetrics = estimatorMetrics.exact_teaching
  const teachingBriers = perEstimatorBriers.exact_teaching
  const pairedComparisons = {} as Record<LearnOfflineEvalComparatorId, OfflineEvalPairedComparison>

  for (const comparatorId of LEARN_OFFLINE_EVAL_COMPARATOR_IDS) {
    const compMetrics = estimatorMetrics[comparatorId]
    const compBriers = perEstimatorBriers[comparatorId]
    const improvements: number[] = new Array(observedCount)
    let diffSum = 0
    for (let i = 0; i < observedCount; i++) {
      const improvement = compBriers[i]! - teachingBriers[i]!
      improvements[i] = improvement
      diffSum += teachingBriers[i]! - compBriers[i]!
    }

    const meanPairedBrierDifference = observedCount > 0
      ? roundLearnerModelDecimal(diffSum / observedCount)
      : null
    const meanBrierImprovement = observedCount > 0
      ? roundLearnerModelDecimal(-diffSum / observedCount)
      : null
    const aucDelta = teachingMetrics.rocAuc !== null && compMetrics.rocAuc !== null
      ? roundLearnerModelDecimal(teachingMetrics.rocAuc - compMetrics.rocAuc)
      : null
    const aucDegraded = aucDelta !== null ? aucDelta < 0 : null

    const bootstrap = observedCount > 0 && passCount > 0 && failCount > 0
      ? runPairedLearnerClusterBootstrap({
          learnerKeys,
          improvements,
          seed: `${bootstrapSeed}:${stratumKey}:${comparatorId}`,
          replicates: bootstrapReplicates,
        })
      : null

    pairedComparisons[comparatorId] = Object.freeze({
      comparatorId,
      observedCount,
      teachingBrierLoss: teachingMetrics.brierLoss,
      comparatorBrierLoss: compMetrics.brierLoss,
      meanPairedBrierDifference,
      meanBrierImprovement,
      teachingRocAuc: teachingMetrics.rocAuc,
      comparatorRocAuc: compMetrics.rocAuc,
      aucDelta,
      aucDegraded,
      bootstrap,
    })
  }

  const primaryDelayedComparison = pairedComparisons.delayed_pass_rate_baseline
  const neutralPriorComparison = pairedComparisons.neutral_prior_baseline
  const modelAdvicePermitted = evidenceOrigin === 'real_production_shadow'
    && floorPassed
    && primaryDelayedComparison.bootstrap !== null
    && primaryDelayedComparison.bootstrap.strictlyAboveZero
    && primaryDelayedComparison.aucDegraded === false
    && neutralPriorComparison.bootstrap !== null
    && neutralPriorComparison.bootstrap.strictlyAboveZero
    && neutralPriorComparison.aucDegraded === false

  const cleanRows = rows.filter(row => row.target.pasteOrFocusFlagged !== true)
  const flaggedRows = rows.filter(row => row.target.pasteOrFocusFlagged === true)

  const byStartingLevel = new Map<string, EvaluatedTargetRow[]>()
  const byFormId = new Map<string, EvaluatedTargetRow[]>()
  for (const row of rows) {
    if (row.target.startingLevel && row.target.startingLevel.trim().length > 0) {
      const key = row.target.startingLevel.trim()
      const list = byStartingLevel.get(key) ?? []
      list.push(row)
      byStartingLevel.set(key, list)
    }
    const splitFormId = (row.target.formId ?? row.target.targetFormId)?.trim()
    if (splitFormId && splitFormId.length > 0) {
      const list = byFormId.get(splitFormId) ?? []
      list.push(row)
      byFormId.set(splitFormId, list)
    }
  }

  const startingLevelSplits = [...byStartingLevel.keys()]
    .sort(binaryCompare)
    .map(key => summarizeSlice(key, byStartingLevel.get(key)!))
  const formSplits = [...byFormId.keys()]
    .sort(binaryCompare)
    .map(key => summarizeSlice(key, byFormId.get(key)!))

  return Object.freeze({
    stratumKey,
    population,
    horizon,
    status,
    floorPassed,
    floorFailureReasons: Object.freeze(floorFailureReasons),
    modelAdvicePermitted,
    counts: Object.freeze({
      totalInputCount: rows.length,
      eligibleCount,
      observedCount,
      missingCount,
      unscoredCount,
      ineligibleCount,
      distinctLearnerCount,
      passCount,
      failCount,
      missingOrUnscoredRate: eligibleCount > 0
        ? roundLearnerModelDecimal((missingCount + unscoredCount) / eligibleCount)
        : null,
    }),
    estimators: Object.freeze(estimatorMetrics),
    pairedComparisons: Object.freeze(pairedComparisons),
    pasteOrFocusSensitivity: Object.freeze({
      clean: summarizeSlice('clean', cleanRows),
      flagged: summarizeSlice('flagged', flaggedRows),
    }),
    startingLevelSplits: Object.freeze(startingLevelSplits),
    formSplits: Object.freeze(formSplits),
  })
}

/**
 * Pure deterministic offline shadow evaluation harness (`#474` §7).
 *
 * Guarantees:
 * - Zero live provider spend (`liveProviderSpendUsd: 0`).
 * - Compares exact teaching estimator (`computeKnowledgeEstimateV1`, `live_teaching`)
 *   against plain per-capability delayed pass rate baseline, neutral `0.5` prior,
 *   cold-only ablation, delayed-only ablation, and protected full offline ablation.
 * - Strictly separates `day_7` vs `day_30` AND `today` vs `canvas`.
 * - Enforces the 20-learner + both-outcome-class reporting floor per stratum.
 * - Seeded deterministic 10,000-replicate paired learner-cluster bootstrap.
 * - Honest status labeling: emits `readinessStatus: 'ready_to_run' | 'insufficient_data'`
 *   and NEVER reports live predictive validation as passed on synthetic/fixture data.
 */
export function evaluateLearnerModelOfflineShadow(
  input: EvaluateLearnerModelOfflineShadowInput,
): LearnerModelOfflineShadowEvaluationReport {
  if (!input.evaluationId.trim()) {
    throw new RangeError('evaluationId must be non-empty')
  }
  if (!input.bootstrapSeed.trim()) {
    throw new RangeError('bootstrapSeed must be non-empty')
  }
  if (input.targets.length > LEARN_OFFLINE_EVAL_LIMITS.maxTargetsPerEvaluation) {
    throw new RangeError(`targets exceed bounded evaluation ceiling (${LEARN_OFFLINE_EVAL_LIMITS.maxTargetsPerEvaluation})`)
  }
  const bootstrapReplicates = input.bootstrapReplicates ?? LEARN_OFFLINE_EVAL_LIMITS.bootstrapReplicates
  if (!Number.isSafeInteger(bootstrapReplicates) || bootstrapReplicates < 1) {
    throw new RangeError('bootstrapReplicates must be a positive integer')
  }

  const evidenceOrigin: OfflineEvalEvidenceOrigin = input.evidenceOrigin ?? 'synthetic_fixture'

  // Deterministically order targets so input shuffling never affects metrics or bootstrap draws.
  const sortedTargets = [...input.targets].sort((left, right) => {
    if (left.population !== right.population) return binaryCompare(left.population, right.population)
    if (left.horizon !== right.horizon) return binaryCompare(left.horizon, right.horizon)
    if (left.forecastAtUtcMs !== right.forecastAtUtcMs) return left.forecastAtUtcMs - right.forecastAtUtcMs
    if (left.learnerKey !== right.learnerKey) return binaryCompare(left.learnerKey, right.learnerKey)
    return binaryCompare(left.targetId, right.targetId)
  })

  const uniqueLearners = [...new Set(sortedTargets.map(target => target.learnerKey))].sort(binaryCompare)
  const rosterDigest = input.rosterDigest ?? sha256LearnDigest({
    version: LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
    learners: uniqueLearners,
  })

  const rowsByStratum = new Map<`${LearnOfflineEvalPopulation}:${LearnOfflineEvalHorizon}`, EvaluatedTargetRow[]>()
  for (const population of LEARN_OFFLINE_EVAL_POPULATIONS) {
    for (const horizon of LEARN_OFFLINE_EVAL_HORIZONS) {
      rowsByStratum.set(`${population}:${horizon}`, [])
    }
  }

  for (const target of sortedTargets) {
    const classified = classifyEffectiveOutcome(target)
    const forecasts = forecastTargetAllEstimators(target)
    const key = `${target.population}:${target.horizon}` as const
    rowsByStratum.get(key)!.push(Object.freeze({
      target,
      effectiveOutcomeStatus: classified.status,
      outcomeBit: classified.outcomeBit,
      forecasts,
    }))
  }

  const strata: OfflineEvalStratumReport[] = []
  for (const population of LEARN_OFFLINE_EVAL_POPULATIONS) {
    for (const horizon of LEARN_OFFLINE_EVAL_HORIZONS) {
      const key = `${population}:${horizon}` as const
      strata.push(
        evaluateStratum(
          population,
          horizon,
          rowsByStratum.get(key)!,
          input.bootstrapSeed,
          bootstrapReplicates,
          evidenceOrigin,
        ),
      )
    }
  }

  const populatedStrata = strata.filter(stratum => stratum.counts.totalInputCount > 0)
  const anyFloorPassed = strata.some(stratum => stratum.floorPassed)
  const allPopulatedFloorPassed = populatedStrata.length > 0 && populatedStrata.every(stratum => stratum.floorPassed)
  const allPopulatedPermitted = populatedStrata.length > 0 && populatedStrata.every(stratum => stratum.modelAdvicePermitted)

  const readinessStatus: OfflineEvalReadinessStatus = anyFloorPassed
    ? 'ready_to_run'
    : 'insufficient_data'

  let livePredictiveValidationStatus: OfflineEvalLiveValidationStatus
  if (evidenceOrigin !== 'real_production_shadow') {
    // NEVER report live predictive validation as passed on synthetic/fixture data (#474 §7).
    livePredictiveValidationStatus = anyFloorPassed
      ? 'not_passed_synthetic_only'
      : 'not_passed_insufficient_data'
  }
  else if (!allPopulatedFloorPassed) {
    livePredictiveValidationStatus = 'not_passed_insufficient_data'
  }
  else if (!allPopulatedPermitted) {
    livePredictiveValidationStatus = 'not_passed_criteria_unmet'
  }
  else {
    livePredictiveValidationStatus = 'eligible_for_owner_gate_review'
  }

  const modelAdvicePermitted = evidenceOrigin === 'real_production_shadow' && allPopulatedPermitted

  const unsignedReport = {
    version: LEARN_V2_LEARNER_MODEL_OFFLINE_EVAL_VERSION,
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    evaluationId: input.evaluationId,
    evidenceOrigin,
    readinessStatus,
    livePredictiveValidationStatus,
    modelAdvicePermitted,
    liveProviderSpendUsd: 0 as const,
    bootstrapSeed: input.bootstrapSeed,
    bootstrapReplicates,
    reportingFloorMinLearners: LEARN_OFFLINE_EVAL_LIMITS.minContributingLearners,
    rosterDigest,
    cutoffUtcMs: input.cutoffUtcMs ?? null,
    strata: Object.freeze(strata),
  }

  const reportDigest = sha256LearnDigest(canonicalLearnJson(unsignedReport))

  return Object.freeze({
    ...unsignedReport,
    reportDigest,
  })
}

export { LEARN_KNOWLEDGE_UNCERTAINTY_STATES }
