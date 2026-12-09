import { ADAPTIVE_MISCONCEPTION_TAGS } from './adaptive-controlled-feedback'
import {
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from './learn-phase-e-capabilities'
import {
  canonicalLearnJson,
  sha256LearnDigest,
} from './learn-v2-learner-brief'
import {
  LEARN_LEARNER_MODEL_LIMITS,
  learnKnowledgeEstimateSchema,
  learnSupportEstimateSchema,
  roundLearnerModelDecimal,
  type LearnKnowledgeDirection,
  type LearnKnowledgeEstimateContract,
  type LearnKnowledgeUncertainty,
  type LearnSupportAvailability,
  type LearnSupportEstimateContract,
} from './learn-v2-learner-model'

export const LEARNER_MODEL_MS_PER_UTC_DAY = 86_400_000 as const
export const LEARNER_MODEL_KNOWLEDGE_WINDOW_MS = LEARN_LEARNER_MODEL_LIMITS.knowledgeWindowDays * LEARNER_MODEL_MS_PER_UTC_DAY
export const LEARNER_MODEL_KNOWLEDGE_FRESH_MS = LEARN_LEARNER_MODEL_LIMITS.knowledgeFreshDays * LEARNER_MODEL_MS_PER_UTC_DAY
export const LEARNER_MODEL_KNOWLEDGE_MID_MS = LEARN_LEARNER_MODEL_LIMITS.knowledgeMidDays * LEARNER_MODEL_MS_PER_UTC_DAY
export const LEARNER_MODEL_SUPPORT_WINDOW_MS = LEARN_LEARNER_MODEL_LIMITS.supportWindowDays * LEARNER_MODEL_MS_PER_UTC_DAY

/**
 * Exact integer weight scale (`3360 = 4 * lcm(1..8)`):
 * - Age `[0, 30)` UTC days -> `3360` (`1.00`)
 * - Age `[30, 60)` UTC days -> `1680` (`0.50`)
 * - Age `[60, 90)` UTC days -> `840` (`0.25`)
 * Dividing any age weight by `m in 1..8` is always an exact integer.
 */
export const LEARNER_MODEL_WEIGHT_DENOMINATOR = LEARN_LEARNER_MODEL_LIMITS.knowledgeWeightDenominator
export const LEARNER_MODEL_PRIOR_ALPHA_UNITS = LEARNER_MODEL_WEIGHT_DENOMINATOR
export const LEARNER_MODEL_PRIOR_BETA_UNITS = LEARNER_MODEL_WEIGHT_DENOMINATOR
export const LEARNER_MODEL_AGE_WEIGHT_UNITS_FRESH = LEARNER_MODEL_WEIGHT_DENOMINATOR
export const LEARNER_MODEL_AGE_WEIGHT_UNITS_MID = LEARNER_MODEL_WEIGHT_DENOMINATOR / 2
export const LEARNER_MODEL_AGE_WEIGHT_UNITS_OLD = LEARNER_MODEL_WEIGHT_DENOMINATOR / 4

const CODE_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const PRIOR_DISPERSION = roundLearnerModelDecimal(1 / 12)
const CONFIDENCE_CALIBRATION_DIAGNOSTIC_THRESHOLD = 0.25
const DEFAULT_MISCONCEPTION_CATALOGUE_INDEX: ReadonlyMap<string, number> = new Map(
  ADAPTIVE_MISCONCEPTION_TAGS.map((tag, index) => [tag, index]),
)

export type LearnerModelEvaluationView = 'live_teaching' | 'offline_eval'

export type KnowledgeObservationStatus = 'admitted' | 'withdrawn' | 'disputed' | 'invalidated'

export type KnowledgeObservationInput = Readonly<{
  observationId: string
  submissionId: string
  caseId?: string | null
  componentKey: string
  componentRosterSize: number
  passed: boolean
  status: KnowledgeObservationStatus
  heldOutMeasurement: boolean
  acceptedAtUtcMs: number
  availableAtUtcMs: number
  knowledgeResetEpoch: number
}>

export type KnowledgeEstimateInput = Readonly<{
  asOfUtcMs: number
  view: LearnerModelEvaluationView
  activeKnowledgeResetEpoch: number
  observations: readonly KnowledgeObservationInput[]
  /**
   * Optional latest eligible historical acceptance timestamp (including `>= 90` UTC days old)
   * from an indexed lookup outside the active 90-day window so `stale` is never misreported
   * as `unknown`.
   */
  historicalLatestEligibleAcceptedAtUtcMs?: number | null
  authorityFenceActive?: boolean
  personalizationEnabled?: boolean
  sourceUnavailable?: boolean
  openDisputeCount?: number
  openDisputeNextExpiryAtUtcMs?: number | null
  unavailableReasonCode?: string
}>

export type KnowledgeEstimateResult = Readonly<{
  estimate: LearnKnowledgeEstimateContract
  replayDigest: string
  canonicalJson: string
  selectedGroupKeys: readonly string[]
}>

export type SupportObservationInput = Readonly<{
  observationId: string
  submissionId: string
  status: KnowledgeObservationStatus
  heldOutMeasurement: boolean
  acceptedAtUtcMs: number
  availableAtUtcMs: number
  supportResetEpoch: number
  usedSubstantiveHelp?: boolean | 'unknown'
  passed?: boolean
  confidenceRating?: number
  misconceptionTags?: readonly string[]
}>

export type SupportConfidenceCalibrationDiagnostic =
  | 'calibrated'
  | 'overconfident'
  | 'underconfident'
  | 'insufficient_data'
  | 'unavailable'

export type SupportEstimateInput = Readonly<{
  asOfUtcMs: number
  view: LearnerModelEvaluationView
  activeSupportResetEpoch: number
  observations: readonly SupportObservationInput[]
  misconceptionCatalogueOrder?: readonly string[]
  authorityFenceActive?: boolean
  personalizationEnabled?: boolean
  sourceUnavailable?: boolean
  openDisputeCount?: number
  openDisputeNextExpiryAtUtcMs?: number | null
}>

export type SupportEstimateResult = Readonly<{
  estimate: LearnSupportEstimateContract
  confidenceCalibrationDiagnostic: SupportConfidenceCalibrationDiagnostic
  nextAgeTransitionAtUtcMs: number | null
  replayDigest: string
  canonicalJson: string
  selectedSubmissionIds: readonly string[]
}>

function binaryCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function assertTimestamp(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer timestamp`)
  }
}

function assertNonNegativeInt(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer`)
  }
}

function assertValidComponentRosterSize(value: number): void {
  if (
    !Number.isSafeInteger(value)
    || value < 1
    || value > LEARN_LEARNER_MODEL_LIMITS.maxComponentsPerGroup
  ) {
    throw new RangeError(
      `componentRosterSize must be an integer between 1 and ${LEARN_LEARNER_MODEL_LIMITS.maxComponentsPerGroup}`,
    )
  }
}

function normalizeReasonCode(value: string | undefined, fallback: string): string {
  const candidate = (value ?? fallback).trim()
  return CODE_RE.test(candidate) ? candidate : fallback
}

/**
 * Returns the exact integer age weight in `1/3360` units for an elapsed age in ms,
 * or `0` when outside `[0, 90)` elapsed UTC days.
 */
export function knowledgeAgeWeightUnits(ageMs: number): number {
  if (!Number.isFinite(ageMs) || ageMs < 0) return 0
  if (ageMs < LEARNER_MODEL_KNOWLEDGE_FRESH_MS) return LEARNER_MODEL_AGE_WEIGHT_UNITS_FRESH
  if (ageMs < LEARNER_MODEL_KNOWLEDGE_MID_MS) return LEARNER_MODEL_AGE_WEIGHT_UNITS_MID
  if (ageMs < LEARNER_MODEL_KNOWLEDGE_WINDOW_MS) return LEARNER_MODEL_AGE_WEIGHT_UNITS_OLD
  return 0
}

/**
 * Returns the exact integer component weight in `1/3360` units for `ageWeightUnits`
 * divided across a frozen `componentRosterSize` (`m in 1..8`).
 */
export function knowledgeComponentWeightUnits(ageWeightUnits: number, componentRosterSize: number): number {
  assertNonNegativeInt(ageWeightUnits, 'ageWeightUnits')
  assertValidComponentRosterSize(componentRosterSize)
  if (ageWeightUnits === 0) return 0
  if (ageWeightUnits % componentRosterSize !== 0) {
    throw new RangeError(
      `ageWeightUnits (${ageWeightUnits}) is not exactly divisible by componentRosterSize (${componentRosterSize})`,
    )
  }
  return ageWeightUnits / componentRosterSize
}

export function knowledgeNextAgeTransitionAtUtcMs(acceptedAtUtcMs: number, asOfUtcMs: number): number | null {
  const ageMs = asOfUtcMs - acceptedAtUtcMs
  if (ageMs < 0 || ageMs >= LEARNER_MODEL_KNOWLEDGE_WINDOW_MS) return null
  if (ageMs < LEARNER_MODEL_KNOWLEDGE_FRESH_MS) return acceptedAtUtcMs + LEARNER_MODEL_KNOWLEDGE_FRESH_MS
  if (ageMs < LEARNER_MODEL_KNOWLEDGE_MID_MS) return acceptedAtUtcMs + LEARNER_MODEL_KNOWLEDGE_MID_MS
  return acceptedAtUtcMs + LEARNER_MODEL_KNOWLEDGE_WINDOW_MS
}

function normalizeSixDecimalReplayValue(value: unknown): unknown {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError('Replay payload contains non-finite numeric value')
    }
    if (Number.isInteger(value)) return value
    return roundLearnerModelDecimal(value).toFixed(6)
  }
  if (Array.isArray(value)) {
    return value.map(normalizeSixDecimalReplayValue)
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        normalized[key] = normalizeSixDecimalReplayValue(record[key])
      }
    }
    return normalized
  }
  return value
}

/**
 * Produces deterministic canonical JSON with 6-decimal numeric serialization and
 * its `sha256:` replay digest for Learner Model estimates.
 */
export function canonicalLearnerModelReplayJson(value: unknown): string {
  return canonicalLearnJson(normalizeSixDecimalReplayValue(value))
}

export function computeLearnerModelReplayDigest(value: unknown): {
  readonly canonicalJson: string
  readonly replayDigest: string
} {
  const canonicalJson = canonicalLearnerModelReplayJson(value)
  return {
    canonicalJson,
    replayDigest: sha256LearnDigest(canonicalJson),
  }
}

function isObservationVisibleInView(
  view: LearnerModelEvaluationView,
  heldOutMeasurement: boolean,
  availableAtUtcMs: number,
  asOfUtcMs: number,
): boolean {
  if (availableAtUtcMs > asOfUtcMs) return false
  if (view === 'live_teaching') {
    return !heldOutMeasurement
  }
  return true
}

function buildUnavailableKnowledgeEstimate(
  asOfUtcMs: number,
  reasonCode: string,
  nextAgeTransitionAtUtcMs: number | null = null,
): KnowledgeEstimateResult {
  const estimate = learnKnowledgeEstimateSchema.parse({
    policyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    uncertainty: 'unavailable',
    direction: 'none',
    positiveWeightUnits: 0,
    negativeWeightUnits: 0,
    freshWeightUnits: 0,
    weightDenominator: LEARNER_MODEL_WEIGHT_DENOMINATOR,
    posteriorMean: 0.5,
    posteriorDispersion: PRIOR_DISPERSION,
    groupCount: 0,
    distinctCaseCount: 0,
    freshDistinctCaseCount: 0,
    latestAcceptedAtUtcMs: null,
    asOfUtcMs,
    nextAgeTransitionAtUtcMs,
    reasonCode,
  })
  const { canonicalJson, replayDigest } = computeLearnerModelReplayDigest(estimate)
  return Object.freeze({
    estimate,
    replayDigest,
    canonicalJson,
    selectedGroupKeys: Object.freeze([]),
  })
}

type CanonicalKnowledgeGroup = Readonly<{
  groupKey: string
  submissionId: string
  acceptedAtUtcMs: number
  componentRosterSize: number
  ageWeightUnits: number
  isFresh: boolean
  positiveWeightUnits: number
  negativeWeightUnits: number
  totalWeightUnits: number
  nextAgeTransitionAtUtcMs: number | null
}>

function resolveKnowledgeDirection(
  uncertainty: LearnKnowledgeUncertainty,
  alphaUnits: number,
  totalUnits: number,
): LearnKnowledgeDirection {
  if (uncertainty !== 'ready') return 'none'
  // Exact rational comparisons against 0.60 (3/5) and 0.40 (2/5).
  if (5 * alphaUnits >= 3 * totalUnits) return 'more_passes'
  if (5 * alphaUnits <= 2 * totalUnits) return 'more_failures'
  return 'balanced'
}

/**
 * Pure deterministic Knowledge estimator (`learn-v2.knowledge-estimate.v1`, #474, ADR-0012).
 *
 * Guarantees:
 * - Beta(1, 1) prior (`a0 = 1`, `b0 = 1`, scale `3360 = 4 * lcm(1..8)`).
 * - Newest `<= 32` eligible canonical assessment groups within `[0, 90)` elapsed UTC days.
 * - Age weights `1` (`[0, 30)`), `0.5` (`[30, 60)`), `0.25` (`[60, 90)`).
 * - 1 evidence unit per canonical assessment; frozen `1/m` component shares (`m in 1..8`)
 *   with zero reallocation when sibling components are retracted or unmapped.
 * - 1 observation group per `(target, caseId)` to prevent duplicate/grouped case inflation.
 * - Strict live exclusion of `heldOutMeasurement === true`; offline admission only after
 *   `availableAtUtcMs <= asOfUtcMs`.
 * - Explicit uncertainty states (`ready | sparse | mixed | stale | unknown | unavailable`)
 *   with `> 90d` historical evidence reported as `'stale'`, never `'unknown'`.
 * - Directional hint emitted ONLY when `uncertainty === 'ready'`.
 */
export function computeKnowledgeEstimateV1(input: KnowledgeEstimateInput): KnowledgeEstimateResult {
  assertTimestamp(input.asOfUtcMs, 'asOfUtcMs')
  assertNonNegativeInt(input.activeKnowledgeResetEpoch, 'activeKnowledgeResetEpoch')

  const { asOfUtcMs, view, activeKnowledgeResetEpoch } = input

  if (input.authorityFenceActive === true) {
    return buildUnavailableKnowledgeEstimate(
      asOfUtcMs,
      normalizeReasonCode(input.unavailableReasonCode, 'authority_fence_active'),
    )
  }
  if (input.personalizationEnabled === false) {
    return buildUnavailableKnowledgeEstimate(
      asOfUtcMs,
      normalizeReasonCode(input.unavailableReasonCode, 'personalization_paused'),
    )
  }
  if (input.sourceUnavailable === true) {
    return buildUnavailableKnowledgeEstimate(
      asOfUtcMs,
      normalizeReasonCode(input.unavailableReasonCode, 'source_unavailable'),
    )
  }
  if ((input.openDisputeCount ?? 0) > 0) {
    let disputeExpiryAtUtcMs: number | null = (
      input.openDisputeNextExpiryAtUtcMs !== undefined
      && input.openDisputeNextExpiryAtUtcMs !== null
      && Number.isSafeInteger(input.openDisputeNextExpiryAtUtcMs)
      && input.openDisputeNextExpiryAtUtcMs > asOfUtcMs
    )
      ? input.openDisputeNextExpiryAtUtcMs
      : null
    for (const obs of input.observations) {
      assertTimestamp(obs.acceptedAtUtcMs, 'acceptedAtUtcMs')
      assertTimestamp(obs.availableAtUtcMs, 'availableAtUtcMs')
      assertNonNegativeInt(obs.knowledgeResetEpoch, 'knowledgeResetEpoch')
      assertValidComponentRosterSize(obs.componentRosterSize)
      if (obs.knowledgeResetEpoch !== activeKnowledgeResetEpoch) continue
      if (!isObservationVisibleInView(view, obs.heldOutMeasurement, obs.availableAtUtcMs, asOfUtcMs)) continue
      const ageMs = asOfUtcMs - obs.acceptedAtUtcMs
      if (ageMs < 0 || ageMs >= LEARNER_MODEL_KNOWLEDGE_WINDOW_MS) continue
      if (input.openDisputeNextExpiryAtUtcMs !== null && obs.status === 'disputed') {
        const expiry = obs.acceptedAtUtcMs + LEARNER_MODEL_KNOWLEDGE_WINDOW_MS
        if (expiry > asOfUtcMs && (disputeExpiryAtUtcMs === null || expiry < disputeExpiryAtUtcMs)) {
          disputeExpiryAtUtcMs = expiry
        }
      }
    }
    return buildUnavailableKnowledgeEstimate(
      asOfUtcMs,
      normalizeReasonCode(input.unavailableReasonCode, 'open_dispute'),
      disputeExpiryAtUtcMs,
    )
  }

  // Validate observations and scan for any in-window open dispute touching this target.
  const admittedByGroup = new Map<string, Map<string, KnowledgeObservationInput[]>>()
  let hasInWindowDispute = false
  let earliestDisputeExpiryAtUtcMs: number | null = null
  for (const obs of input.observations) {
    assertTimestamp(obs.acceptedAtUtcMs, 'acceptedAtUtcMs')
    assertTimestamp(obs.availableAtUtcMs, 'availableAtUtcMs')
    assertNonNegativeInt(obs.knowledgeResetEpoch, 'knowledgeResetEpoch')
    assertValidComponentRosterSize(obs.componentRosterSize)

    if (obs.knowledgeResetEpoch !== activeKnowledgeResetEpoch) continue
    if (!isObservationVisibleInView(view, obs.heldOutMeasurement, obs.availableAtUtcMs, asOfUtcMs)) continue

    const ageMs = asOfUtcMs - obs.acceptedAtUtcMs
    if (ageMs < 0) continue

    if (obs.status === 'disputed' && ageMs < LEARNER_MODEL_KNOWLEDGE_WINDOW_MS) {
      hasInWindowDispute = true
      const expiry = obs.acceptedAtUtcMs + LEARNER_MODEL_KNOWLEDGE_WINDOW_MS
      if (expiry > asOfUtcMs && (earliestDisputeExpiryAtUtcMs === null || expiry < earliestDisputeExpiryAtUtcMs)) {
        earliestDisputeExpiryAtUtcMs = expiry
      }
      continue
    }

    if (obs.status !== 'admitted') continue

    const groupKey = obs.caseId ? `case:${obs.caseId}` : `submission:${obs.submissionId}`
    let bySubmission = admittedByGroup.get(groupKey)
    if (!bySubmission) {
      bySubmission = new Map<string, KnowledgeObservationInput[]>()
      admittedByGroup.set(groupKey, bySubmission)
    }
    let list = bySubmission.get(obs.submissionId)
    if (!list) {
      list = []
      bySubmission.set(obs.submissionId, list)
    }
    list.push(obs)
  }

  if (hasInWindowDispute) {
    return buildUnavailableKnowledgeEstimate(
      asOfUtcMs,
      normalizeReasonCode(input.unavailableReasonCode, 'open_dispute'),
      earliestDisputeExpiryAtUtcMs,
    )
  }

  // Collapse each `(target, caseId)` to at most one canonical assessment group (`<= 1` evidence unit).
  const inWindowGroups: CanonicalKnowledgeGroup[] = []
  let latestAcceptedAtUtcMs: number | null = null

  if (
    input.historicalLatestEligibleAcceptedAtUtcMs !== undefined
    && input.historicalLatestEligibleAcceptedAtUtcMs !== null
  ) {
    assertTimestamp(input.historicalLatestEligibleAcceptedAtUtcMs, 'historicalLatestEligibleAcceptedAtUtcMs')
    if (input.historicalLatestEligibleAcceptedAtUtcMs <= asOfUtcMs) {
      latestAcceptedAtUtcMs = input.historicalLatestEligibleAcceptedAtUtcMs
    }
  }

  for (const [groupKey, bySubmission] of admittedByGroup.entries()) {
    // Pick one canonical submission for this case group: earliest acceptedAtUtcMs (original novel attempt per #474 §1),
    // tie-breaking deterministically by submissionId ASC.
    const submissionEntries = [...bySubmission.entries()].map(([submissionId, rows]) => {
      let acceptedAtUtcMs = rows[0]!.acceptedAtUtcMs
      for (const row of rows) {
        if (row.acceptedAtUtcMs < acceptedAtUtcMs) acceptedAtUtcMs = row.acceptedAtUtcMs
      }
      return { submissionId, rows, acceptedAtUtcMs }
    })
    submissionEntries.sort((left, right) => {
      if (left.acceptedAtUtcMs !== right.acceptedAtUtcMs) {
        return left.acceptedAtUtcMs - right.acceptedAtUtcMs
      }
      return binaryCompare(left.submissionId, right.submissionId)
    })

    const chosen = submissionEntries[0]!
    if (latestAcceptedAtUtcMs === null || chosen.acceptedAtUtcMs > latestAcceptedAtUtcMs) {
      latestAcceptedAtUtcMs = chosen.acceptedAtUtcMs
    }

    const ageMs = asOfUtcMs - chosen.acceptedAtUtcMs
    const ageWeightUnits = knowledgeAgeWeightUnits(ageMs)
    if (ageWeightUnits === 0) continue

    // Deduplicate by componentKey within the canonical submission; freeze roster size without reallocation.
    const componentsByKey = new Map<string, KnowledgeObservationInput>()
    let frozenRosterSize = chosen.rows[0]!.componentRosterSize
    for (const row of chosen.rows) {
      if (row.componentRosterSize > frozenRosterSize) {
        frozenRosterSize = row.componentRosterSize
      }
      const existing = componentsByKey.get(row.componentKey)
      if (
        !existing
        || row.availableAtUtcMs > existing.availableAtUtcMs
        || (row.availableAtUtcMs === existing.availableAtUtcMs && binaryCompare(row.observationId, existing.observationId) > 0)
      ) {
        componentsByKey.set(row.componentKey, row)
      }
    }

    // Never exceed `componentRosterSize` distinct components for a single canonical assessment (`<= 1` unit).
    const dedupedComponents = [...componentsByKey.values()]
      .sort((left, right) => binaryCompare(left.componentKey, right.componentKey))
      .slice(0, frozenRosterSize)

    const perComponentUnits = knowledgeComponentWeightUnits(ageWeightUnits, frozenRosterSize)
    let groupPositiveUnits = 0
    let groupNegativeUnits = 0
    for (const component of dedupedComponents) {
      if (component.passed) {
        groupPositiveUnits += perComponentUnits
      } else {
        groupNegativeUnits += perComponentUnits
      }
    }

    const groupTotalUnits = groupPositiveUnits + groupNegativeUnits
    if (groupTotalUnits === 0) continue

    inWindowGroups.push({
      groupKey,
      submissionId: chosen.submissionId,
      acceptedAtUtcMs: chosen.acceptedAtUtcMs,
      componentRosterSize: frozenRosterSize,
      ageWeightUnits,
      isFresh: ageMs < LEARNER_MODEL_KNOWLEDGE_FRESH_MS,
      positiveWeightUnits: groupPositiveUnits,
      negativeWeightUnits: groupNegativeUnits,
      totalWeightUnits: groupTotalUnits,
      nextAgeTransitionAtUtcMs: knowledgeNextAgeTransitionAtUtcMs(chosen.acceptedAtUtcMs, asOfUtcMs),
    })
  }

  // Deterministic ordering: newest first, tie-break by groupKey ASC; cap at 32 groups.
  inWindowGroups.sort((left, right) => {
    if (right.acceptedAtUtcMs !== left.acceptedAtUtcMs) {
      return right.acceptedAtUtcMs - left.acceptedAtUtcMs
    }
    return binaryCompare(left.groupKey, right.groupKey)
  })
  const selectedGroups = inWindowGroups.slice(0, LEARN_LEARNER_MODEL_LIMITS.maxKnowledgeGroups)

  let positiveWeightUnits = 0
  let negativeWeightUnits = 0
  let freshWeightUnits = 0
  let freshDistinctCaseCount = 0
  let nextAgeTransitionAtUtcMs: number | null = null
  const freshGroups: CanonicalKnowledgeGroup[] = []

  for (const group of selectedGroups) {
    positiveWeightUnits += group.positiveWeightUnits
    negativeWeightUnits += group.negativeWeightUnits
    if (group.isFresh) {
      freshWeightUnits += group.totalWeightUnits
      freshDistinctCaseCount++
      freshGroups.push(group)
    }
    if (
      group.nextAgeTransitionAtUtcMs !== null
      && (nextAgeTransitionAtUtcMs === null || group.nextAgeTransitionAtUtcMs < nextAgeTransitionAtUtcMs)
    ) {
      nextAgeTransitionAtUtcMs = group.nextAgeTransitionAtUtcMs
    }
  }

  const alphaUnits = LEARNER_MODEL_PRIOR_ALPHA_UNITS + positiveWeightUnits
  const betaUnits = LEARNER_MODEL_PRIOR_BETA_UNITS + negativeWeightUnits
  const totalUnits = alphaUnits + betaUnits
  const alpha = alphaUnits / LEARNER_MODEL_WEIGHT_DENOMINATOR
  const beta = betaUnits / LEARNER_MODEL_WEIGHT_DENOMINATOR
  const total = alpha + beta

  const posteriorMean = roundLearnerModelDecimal(alphaUnits / totalUnits)
  const posteriorDispersion = roundLearnerModelDecimal((alpha * beta) / (total * total * (total + 1)))

  let uncertainty: LearnKnowledgeUncertainty
  let reasonCode: string

  if (selectedGroups.length === 0 && latestAcceptedAtUtcMs === null) {
    uncertainty = 'unknown'
    reasonCode = 'no_eligible_evidence'
  } else if (
    latestAcceptedAtUtcMs !== null
    && (asOfUtcMs - latestAcceptedAtUtcMs) >= LEARNER_MODEL_KNOWLEDGE_FRESH_MS
  ) {
    uncertainty = 'stale'
    reasonCode = 'latest_evidence_stale'
  } else {
    // Check disagreement across the newest `<= 3` fresh (`[0, 30)` day) groups.
    const newestFresh = freshGroups.slice(0, 3)
    const hasFreshPass = newestFresh.some(group => group.positiveWeightUnits > 0)
    const hasFreshFail = newestFresh.some(group => group.negativeWeightUnits > 0)
    const hasFreshDisagreement = hasFreshPass && hasFreshFail

    if (hasFreshDisagreement) {
      uncertainty = 'mixed'
      reasonCode = 'fresh_evidence_mixed'
    } else if (
      freshDistinctCaseCount >= LEARN_LEARNER_MODEL_LIMITS.readyMinFreshCases
      && freshWeightUnits >= LEARN_LEARNER_MODEL_LIMITS.readyMinFreshWeightUnits
    ) {
      uncertainty = 'ready'
      reasonCode = 'ready'
    } else {
      uncertainty = 'sparse'
      reasonCode = 'insufficient_fresh_evidence'
    }
  }

  const direction = resolveKnowledgeDirection(uncertainty, alphaUnits, totalUnits)

  const estimate = learnKnowledgeEstimateSchema.parse({
    policyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    uncertainty,
    direction,
    positiveWeightUnits,
    negativeWeightUnits,
    freshWeightUnits,
    weightDenominator: LEARNER_MODEL_WEIGHT_DENOMINATOR,
    posteriorMean,
    posteriorDispersion,
    groupCount: selectedGroups.length,
    distinctCaseCount: selectedGroups.length,
    freshDistinctCaseCount,
    latestAcceptedAtUtcMs,
    asOfUtcMs,
    nextAgeTransitionAtUtcMs,
    reasonCode,
  })

  const { canonicalJson, replayDigest } = computeLearnerModelReplayDigest(estimate)

  return Object.freeze({
    estimate,
    replayDigest,
    canonicalJson,
    selectedGroupKeys: Object.freeze(selectedGroups.map(group => group.groupKey)),
  })
}

function buildUnavailableSupportEstimate(
  asOfUtcMs: number,
  nextAgeTransitionAtUtcMs: number | null = null,
): SupportEstimateResult {
  const estimate = learnSupportEstimateSchema.parse({
    policyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    availability: 'unavailable',
    observationCount: 0,
    helpObservationCount: 0,
    helpUsedCount: 0,
    helpRate: null,
    helpSignalActionable: false,
    errorObservationCount: 0,
    errorCount: 0,
    errorRate: null,
    errorSignalActionable: false,
    confidencePairCount: 0,
    confidenceMeanError: null,
    confidenceMeanSquaredError: null,
    recurringMisconceptionTags: [],
    actionableReasonCodes: [],
    asOfUtcMs,
  })
  const { canonicalJson, replayDigest } = computeLearnerModelReplayDigest(estimate)
  return Object.freeze({
    estimate,
    confidenceCalibrationDiagnostic: 'unavailable',
    nextAgeTransitionAtUtcMs,
    replayDigest,
    canonicalJson,
    selectedSubmissionIds: Object.freeze([]),
  })
}

type AggregatedSupportSubmission = {
  submissionId: string
  acceptedAtUtcMs: number
  usedSubstantiveHelp?: boolean
  passed?: boolean
  confidenceRating?: number
  confidenceRatingConflict: boolean
  misconceptionTags: Set<string>
}

/**
 * Pure deterministic Support estimator (`learn-v2.support-estimate.v1`, #474, ADR-0012).
 *
 * Guarantees:
 * - Up to `8` recent distinct authorized instructional responses within `[0, 30)` elapsed UTC days.
 * - Laplace-smoothed help rate `(1 + helpCount) / (2 + n)` and error rate `(1 + errorCount) / (2 + n)`.
 * - Actionable iff `n >= 3` AND `rate >= 0.60` (exact integer check `5 * (1 + k) >= 3 * (2 + n)`).
 * - Diagnostic confidence calibration `c = (rating - 1) / 4` for ratings `1..5` at `n >= 3`.
 * - Up to `2` recurring verified scorer misconception tags appearing in `>= 2` distinct results.
 * - Strictly NEVER infers or emits any learning style.
 * - Marks `'unavailable'` when paused, fenced, source unavailable, or open dispute touches in-window evidence.
 */
export function computeSupportEstimateV1(input: SupportEstimateInput): SupportEstimateResult {
  assertTimestamp(input.asOfUtcMs, 'asOfUtcMs')
  assertNonNegativeInt(input.activeSupportResetEpoch, 'activeSupportResetEpoch')

  const { asOfUtcMs, view, activeSupportResetEpoch } = input

  if (
    input.authorityFenceActive === true
    || input.personalizationEnabled === false
    || input.sourceUnavailable === true
  ) {
    return buildUnavailableSupportEstimate(asOfUtcMs)
  }

  if ((input.openDisputeCount ?? 0) > 0) {
    let disputeExpiryAtUtcMs: number | null = (
      input.openDisputeNextExpiryAtUtcMs !== undefined
      && input.openDisputeNextExpiryAtUtcMs !== null
      && Number.isSafeInteger(input.openDisputeNextExpiryAtUtcMs)
      && input.openDisputeNextExpiryAtUtcMs > asOfUtcMs
    )
      ? input.openDisputeNextExpiryAtUtcMs
      : null
    for (const obs of input.observations) {
      assertTimestamp(obs.acceptedAtUtcMs, 'acceptedAtUtcMs')
      assertTimestamp(obs.availableAtUtcMs, 'availableAtUtcMs')
      assertNonNegativeInt(obs.supportResetEpoch, 'supportResetEpoch')
      if (obs.supportResetEpoch !== activeSupportResetEpoch) continue
      if (!isObservationVisibleInView(view, obs.heldOutMeasurement, obs.availableAtUtcMs, asOfUtcMs)) continue
      const ageMs = asOfUtcMs - obs.acceptedAtUtcMs
      if (ageMs < 0 || ageMs >= LEARNER_MODEL_SUPPORT_WINDOW_MS) continue
      if (input.openDisputeNextExpiryAtUtcMs !== null && obs.status === 'disputed') {
        const expiry = obs.acceptedAtUtcMs + LEARNER_MODEL_SUPPORT_WINDOW_MS
        if (expiry > asOfUtcMs && (disputeExpiryAtUtcMs === null || expiry < disputeExpiryAtUtcMs)) {
          disputeExpiryAtUtcMs = expiry
        }
      }
    }
    return buildUnavailableSupportEstimate(asOfUtcMs, disputeExpiryAtUtcMs)
  }

  const bySubmission = new Map<string, AggregatedSupportSubmission>()
  let hasInWindowDispute = false
  let earliestDisputeExpiryAtUtcMs: number | null = null

  for (const obs of input.observations) {
    assertTimestamp(obs.acceptedAtUtcMs, 'acceptedAtUtcMs')
    assertTimestamp(obs.availableAtUtcMs, 'availableAtUtcMs')
    assertNonNegativeInt(obs.supportResetEpoch, 'supportResetEpoch')

    if (obs.supportResetEpoch !== activeSupportResetEpoch) continue
    if (!isObservationVisibleInView(view, obs.heldOutMeasurement, obs.availableAtUtcMs, asOfUtcMs)) continue

    const ageMs = asOfUtcMs - obs.acceptedAtUtcMs
    if (ageMs < 0 || ageMs >= LEARNER_MODEL_SUPPORT_WINDOW_MS) continue

    if (obs.status === 'disputed') {
      hasInWindowDispute = true
      const expiry = obs.acceptedAtUtcMs + LEARNER_MODEL_SUPPORT_WINDOW_MS
      if (expiry > asOfUtcMs && (earliestDisputeExpiryAtUtcMs === null || expiry < earliestDisputeExpiryAtUtcMs)) {
        earliestDisputeExpiryAtUtcMs = expiry
      }
      continue
    }
    if (obs.status !== 'admitted') continue

    let entry = bySubmission.get(obs.submissionId)
    if (!entry) {
      entry = {
        submissionId: obs.submissionId,
        acceptedAtUtcMs: obs.acceptedAtUtcMs,
        confidenceRatingConflict: false,
        misconceptionTags: new Set<string>(),
      }
      bySubmission.set(obs.submissionId, entry)
    } else if (obs.acceptedAtUtcMs > entry.acceptedAtUtcMs) {
      entry.acceptedAtUtcMs = obs.acceptedAtUtcMs
    }

    if (obs.usedSubstantiveHelp === true) {
      entry.usedSubstantiveHelp = true
    } else if (obs.usedSubstantiveHelp === false && entry.usedSubstantiveHelp === undefined) {
      entry.usedSubstantiveHelp = false
    }

    if (obs.passed === false) {
      entry.passed = false
    } else if (obs.passed === true && entry.passed === undefined) {
      entry.passed = true
    }

    if (
      obs.confidenceRating !== undefined
      && Number.isFinite(obs.confidenceRating)
      && obs.confidenceRating >= 1
      && obs.confidenceRating <= 5
    ) {
      if (entry.confidenceRating === undefined && !entry.confidenceRatingConflict) {
        entry.confidenceRating = obs.confidenceRating
      } else if (entry.confidenceRating !== obs.confidenceRating) {
        entry.confidenceRating = undefined
        entry.confidenceRatingConflict = true
      }
    }

    if (obs.misconceptionTags) {
      for (const rawTag of obs.misconceptionTags) {
        const tag = rawTag.trim().toLowerCase()
        if (CODE_RE.test(tag)) {
          entry.misconceptionTags.add(tag)
        }
      }
    }
  }

  if (hasInWindowDispute) {
    return buildUnavailableSupportEstimate(asOfUtcMs, earliestDisputeExpiryAtUtcMs)
  }

  // Sort newest first, tie-break by submissionId ASC; cap at 8 distinct responses.
  const distinctResponses = [...bySubmission.values()]
    .sort((left, right) => {
      if (right.acceptedAtUtcMs !== left.acceptedAtUtcMs) {
        return right.acceptedAtUtcMs - left.acceptedAtUtcMs
      }
      return binaryCompare(left.submissionId, right.submissionId)
    })
    .slice(0, LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations)

  let helpObservationCount = 0
  let helpUsedCount = 0
  let errorObservationCount = 0
  let errorCount = 0
  let confidencePairCount = 0
  let confidenceErrorSum = 0
  let confidenceSquaredErrorSum = 0

  const tagCounts = new Map<string, number>()
  let nextAgeTransitionAtUtcMs: number | null = null

  for (const response of distinctResponses) {
    const responseExpiryAt = response.acceptedAtUtcMs + LEARNER_MODEL_SUPPORT_WINDOW_MS
    if (nextAgeTransitionAtUtcMs === null || responseExpiryAt < nextAgeTransitionAtUtcMs) {
      nextAgeTransitionAtUtcMs = responseExpiryAt
    }

    if (typeof response.usedSubstantiveHelp === 'boolean') {
      helpObservationCount++
      if (response.usedSubstantiveHelp) helpUsedCount++
    }

    if (typeof response.passed === 'boolean') {
      errorObservationCount++
      if (!response.passed) errorCount++
    }

    if (
      response.usedSubstantiveHelp === false
      && !response.confidenceRatingConflict
      && typeof response.confidenceRating === 'number'
      && typeof response.passed === 'boolean'
    ) {
      const normalizedConfidence = (response.confidenceRating - 1) / 4
      const outcome = response.passed ? 1 : 0
      const signedError = normalizedConfidence - outcome
      confidencePairCount++
      confidenceErrorSum += signedError
      confidenceSquaredErrorSum += signedError * signedError
    }

    for (const tag of response.misconceptionTags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    }
  }

  const helpRate = helpObservationCount > 0
    ? roundLearnerModelDecimal((1 + helpUsedCount) / (2 + helpObservationCount))
    : null
  const helpSignalActionable = helpObservationCount >= LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
    && 5 * (1 + helpUsedCount) >= 3 * (2 + helpObservationCount)

  const errorRate = errorObservationCount > 0
    ? roundLearnerModelDecimal((1 + errorCount) / (2 + errorObservationCount))
    : null
  const errorSignalActionable = errorObservationCount >= LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
    && 5 * (1 + errorCount) >= 3 * (2 + errorObservationCount)

  const hasConfidenceCalibration = confidencePairCount >= LEARN_LEARNER_MODEL_LIMITS.confidenceCalibrationMinPairs
  const confidenceMeanError = hasConfidenceCalibration
    ? roundLearnerModelDecimal(confidenceErrorSum / confidencePairCount)
    : null
  const confidenceMeanSquaredError = hasConfidenceCalibration
    ? roundLearnerModelDecimal(confidenceSquaredErrorSum / confidencePairCount)
    : null

  const confidenceCalibrationDiagnostic: SupportConfidenceCalibrationDiagnostic = !hasConfidenceCalibration
    ? 'insufficient_data'
    : confidenceMeanError! >= CONFIDENCE_CALIBRATION_DIAGNOSTIC_THRESHOLD
      ? 'overconfident'
      : confidenceMeanError! <= -CONFIDENCE_CALIBRATION_DIAGNOSTIC_THRESHOLD
        ? 'underconfident'
        : 'calibrated'

  const catalogueIndex = input.misconceptionCatalogueOrder
    ? new Map(input.misconceptionCatalogueOrder.map((tag, index) => [tag.trim().toLowerCase(), index]))
    : DEFAULT_MISCONCEPTION_CATALOGUE_INDEX

  const recurringMisconceptionTags = [...tagCounts.entries()]
    .filter(([, count]) => count >= LEARN_LEARNER_MODEL_LIMITS.minMisconceptionOccurrences)
    .sort(([leftTag, leftCount], [rightTag, rightCount]) => {
      if (rightCount !== leftCount) return rightCount - leftCount
      const leftRank = catalogueIndex.get(leftTag) ?? Number.MAX_SAFE_INTEGER
      const rightRank = catalogueIndex.get(rightTag) ?? Number.MAX_SAFE_INTEGER
      if (leftRank !== rightRank) return leftRank - rightRank
      return binaryCompare(leftTag, rightTag)
    })
    .slice(0, LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)
    .map(([tag]) => tag)

  const actionableReasonCodes: string[] = []
  if (helpSignalActionable) actionableReasonCodes.push('high_help_rate')
  if (errorSignalActionable) actionableReasonCodes.push('high_error_rate')
  if (recurringMisconceptionTags.length > 0) actionableReasonCodes.push('recurring_misconception')

  let availability: LearnSupportAvailability
  if (distinctResponses.length === 0) {
    availability = 'unknown'
  } else if (
    helpObservationCount >= LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
    || errorObservationCount >= LEARN_LEARNER_MODEL_LIMITS.supportActionableMinObservations
    || hasConfidenceCalibration
    || recurringMisconceptionTags.length > 0
  ) {
    availability = 'ready'
  } else {
    availability = 'sparse'
  }

  const estimate = learnSupportEstimateSchema.parse({
    policyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    availability,
    observationCount: distinctResponses.length,
    helpObservationCount,
    helpUsedCount,
    helpRate,
    helpSignalActionable,
    errorObservationCount,
    errorCount,
    errorRate,
    errorSignalActionable,
    confidencePairCount,
    confidenceMeanError,
    confidenceMeanSquaredError,
    recurringMisconceptionTags,
    actionableReasonCodes,
    asOfUtcMs,
  })

  const { canonicalJson, replayDigest } = computeLearnerModelReplayDigest(estimate)

  return Object.freeze({
    estimate,
    confidenceCalibrationDiagnostic,
    nextAgeTransitionAtUtcMs,
    replayDigest,
    canonicalJson,
    selectedSubmissionIds: Object.freeze(distinctResponses.map(response => response.submissionId)),
  })
}
