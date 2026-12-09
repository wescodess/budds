import { z } from 'zod'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from './learn-phase-e-capabilities'
import {
  LEARN_V2_MASTERY_LADDER_LIMITS,
  type LearnMasteryLadderAuditStatus,
} from './learn-v2-mastery-ladder'
import {
  LEARN_REPORT_INSUFFICIENT_LEARNERS,
  LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
} from './learn-v2-measurement-report-policy'

export {
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_REPORT_INSUFFICIENT_LEARNERS,
  LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS,
  LEARN_REPORT_PUBLICATION_POLICY_VERSION,
}

export const FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION = LEARN_V2_FALSE_READINESS_METRIC_VERSION
export const LEARN_V2_MASTERY_LADDER_COVERAGE_WARNING_THRESHOLD = 0.8 as const

export const LEARN_MASTERY_LADDER_AUDIT_OUTCOME_STATUSES = Object.freeze([
  'pending',
  'passed',
  'failed',
  'missing_inventory',
  'unchecked_expired',
  'invalidated',
] as const)

export type MasteryLadderAuditOutcomeStatus = typeof LEARN_MASTERY_LADDER_AUDIT_OUTCOME_STATUSES[number]

export const LEARN_MASTERY_LADDER_CLAIM_KINDS = Object.freeze([
  'first_independent',
  'reattainment',
] as const)

export type MasteryLadderAuditClaimKind = typeof LEARN_MASTERY_LADDER_CLAIM_KINDS[number]

export const LEARN_MASTERY_LADDER_REPORT_RESPONSE_KINDS = Object.freeze([
  'keyed',
  'numeric',
  'ordered',
  'bounded_rubric',
  'short_text',
  'structured',
  'unknown',
] as const)

export type MasteryLadderReportResponseKind = typeof LEARN_MASTERY_LADDER_REPORT_RESPONSE_KINDS[number]

export const LEARN_MASTERY_LADDER_REPORT_SCORER_KINDS = Object.freeze([
  'deterministic',
  'model',
  'unknown',
] as const)

export type MasteryLadderReportScorerKind = typeof LEARN_MASTERY_LADDER_REPORT_SCORER_KINDS[number]

export const LEARN_MASTERY_LADDER_REPORT_FAMILY_VALIDITIES = Object.freeze([
  'valid',
  'invalid',
  'missing_inventory',
] as const)

export type MasteryLadderReportFamilyValidity = typeof LEARN_MASTERY_LADDER_REPORT_FAMILY_VALIDITIES[number]

export const LEARN_MASTERY_LADDER_REPORT_CELL_STATUSES = Object.freeze([
  'observed_complete',
  'partial_observed',
  'no_checked_outcomes',
  'no_eligible_population',
  'insufficient_data',
] as const)

export type MasteryLadderReportCellStatus = typeof LEARN_MASTERY_LADDER_REPORT_CELL_STATUSES[number]

export function toMasteryLadderAuditOutcomeStatus(
  status: LearnMasteryLadderAuditStatus,
): MasteryLadderAuditOutcomeStatus {
  switch (status) {
    case 'planned': return 'pending'
    case 'checked_pass': return 'passed'
    case 'checked_fail': return 'failed'
    case 'missing_inventory': return 'missing_inventory'
    case 'expired_unchecked': return 'unchecked_expired'
    case 'invalidated': return 'invalidated'
  }
}

export function toStoredMasteryLadderAuditStatus(
  outcomeStatus: MasteryLadderAuditOutcomeStatus,
): LearnMasteryLadderAuditStatus {
  switch (outcomeStatus) {
    case 'pending': return 'planned'
    case 'passed': return 'checked_pass'
    case 'failed': return 'checked_fail'
    case 'missing_inventory': return 'missing_inventory'
    case 'unchecked_expired': return 'expired_unchecked'
    case 'invalidated': return 'invalidated'
  }
}

export function formatMasteryLadderPolicyVersion(input: {
  assessmentVersion: string
  thresholdPolicyVersion: string
  transitionPolicyVersion: string
}): string {
  return `${input.assessmentVersion}|${input.thresholdPolicyVersion}|${input.transitionPolicyVersion}`
}

const nonEmptyIdSchema = z.string().min(1).max(256)
const timestampSchema = z.number().int().nonnegative()

export const masteryLadderAuditSlotInputSchema = z.strictObject({
  slotId: nonEmptyIdSchema,
  learnerKey: nonEmptyIdSchema,
  capabilityKey: nonEmptyIdSchema,
  epochId: nonEmptyIdSchema,
  epochDigest: nonEmptyIdSchema,
  claimKind: z.enum(LEARN_MASTERY_LADDER_CLAIM_KINDS),
  isFirstIndependentClaim: z.boolean(),
  proofSequenceEpoch: z.number().int().min(0),
  policyVersion: nonEmptyIdSchema,
  assessmentVersion: z.literal(LEARN_V2_ASSESSMENT_V2_VERSION),
  thresholdPolicyVersion: z.literal(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION),
  transitionPolicyVersion: z.literal(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION),
  flow: z.enum(['today', 'canvas']),
  assessmentDemand: nonEmptyIdSchema,
  responseKind: z.enum(LEARN_MASTERY_LADDER_REPORT_RESPONSE_KINDS),
  scorerKind: z.enum(LEARN_MASTERY_LADDER_REPORT_SCORER_KINDS),
  scorerVersion: z.string().min(1).max(200).nullable(),
  familyValidity: z.enum(LEARN_MASTERY_LADDER_REPORT_FAMILY_VALIDITIES),
  firstIndependentAttainedAtUtcMs: timestampSchema,
  independentBasisAttemptCount: z.number().int().min(0).max(16),
  plannedWindowOpenAtUtcMs: timestampSchema,
  plannedWindowCloseAtUtcMs: timestampSchema,
  outcomeStatus: z.enum(LEARN_MASTERY_LADDER_AUDIT_OUTCOME_STATUSES),
  outcomeReasonCode: z.string().min(1).max(128).nullable().optional(),
  firstCheckOpportunityId: z.string().min(1).max(256).nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.plannedWindowCloseAtUtcMs <= value.plannedWindowOpenAtUtcMs) {
    ctx.addIssue({
      code: 'custom',
      path: ['plannedWindowCloseAtUtcMs'],
      message: 'Planned audit window close must be strictly after open',
    })
  }
  const expectedFirst = value.claimKind === 'first_independent'
  if (value.isFirstIndependentClaim !== expectedFirst) {
    ctx.addIssue({
      code: 'custom',
      path: ['isFirstIndependentClaim'],
      message: 'isFirstIndependentClaim must match claimKind === first_independent',
    })
  }
  if (value.claimKind === 'reattainment' && value.proofSequenceEpoch < 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['proofSequenceEpoch'],
      message: 'Reattainment audit slots must have proofSequenceEpoch >= 1',
    })
  }
})

export type MasteryLadderAuditSlotInput = z.infer<typeof masteryLadderAuditSlotInputSchema>

export const masteryLadderProgressionInputSchema = z.strictObject({
  learnerKey: nonEmptyIdSchema,
  capabilityKey: nonEmptyIdSchema,
  epochId: nonEmptyIdSchema,
  startedAtUtcMs: timestampSchema,
  firstIndependentAttainedAtUtcMs: timestampSchema.nullable(),
  attemptsToAward: z.number().int().min(0).nullable(),
  attainedIndependent: z.boolean(),
  inventoryExhausted: z.boolean(),
  revocationCount: z.number().int().min(0),
  reattainmentCount: z.number().int().min(0),
}).superRefine((value, ctx) => {
  if (value.attainedIndependent && value.firstIndependentAttainedAtUtcMs === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['firstIndependentAttainedAtUtcMs'],
      message: 'Attained progression record requires firstIndependentAttainedAtUtcMs',
    })
  }
  if (
    value.firstIndependentAttainedAtUtcMs !== null
    && value.firstIndependentAttainedAtUtcMs < value.startedAtUtcMs
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['firstIndependentAttainedAtUtcMs'],
      message: 'firstIndependentAttainedAtUtcMs cannot precede startedAtUtcMs',
    })
  }
})

export type MasteryLadderProgressionInput = z.infer<typeof masteryLadderProgressionInputSchema>

export const buildMasteryLadderReportV1InputSchema = z.strictObject({
  epochId: nonEmptyIdSchema,
  cutoffUtcMs: timestampSchema,
  auditSlots: z.array(masteryLadderAuditSlotInputSchema),
  progressionRecords: z.array(masteryLadderProgressionInputSchema).optional(),
})

export type BuildMasteryLadderReportV1Input = z.input<typeof buildMasteryLadderReportV1InputSchema>

export type ManskiBounds = Readonly<{
  lower: number
  upper: number
}>

export type MasteryLadderFalseReadinessCell = Readonly<{
  metricVersion: typeof FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION
  publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
  claimKind: 'first_independent'
  causalComparisonSupported: false
  observationalOnly: true
  suppressed: boolean
  status: MasteryLadderReportCellStatus
  outcomeCoverage: 'none' | 'partial' | 'complete' | 'unknown'
  insufficientCoverage: boolean
  distinctLearners: number | null
  eligibleCount: number | null
  checkedCount: number | null
  passedCount: number | null
  observedFailures: number | null
  uncheckedCount: number | null
  missingOrInvalidCount: number | null
  missingInventoryCount: number | null
  expiredUncheckedCount: number | null
  invalidatedCount: number | null
  observedRate: number | null
  coverage: number | null
  manskiBounds: ManskiBounds | null
  reasonCodes: readonly string[]
}>

export type MasteryLadderStratifiedEntry = Readonly<{
  dimension: 'policyVersion' | 'flow' | 'assessmentDemand' | 'responseKind' | 'scorerKind' | 'familyValidity'
  key: string
  causalComparisonSupported: false
  observationalOnly: true
  cell: MasteryLadderFalseReadinessCell
}>

export type MasteryLadderNumericSummary = Readonly<{
  count: number
  mean: number
  median: number
  p90: number
}>

export type MasteryLadderProgressionSummary = Readonly<{
  publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
  causalComparisonSupported: false
  observationalOnly: true
  suppressed: boolean
  distinctLearners: number | null
  trackedCapabilityCount: number | null
  attainedIndependentCount: number | null
  attritionToAwardCount: number | null
  attritionToAwardRate: number | null
  inventoryExhaustionCount: number | null
  notYetMaturedFirstClaimCount: number | null
  timeToAwardMs: MasteryLadderNumericSummary | null
  attemptsToAward: MasteryLadderNumericSummary | null
  reasonCodes: readonly string[]
}>

export type MasteryLadderReattainmentSummary = Readonly<{
  publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
  claimKind: 'reattainment'
  excludedFromPrimaryFalseReadiness: true
  causalComparisonSupported: false
  observationalOnly: true
  suppressed: boolean
  distinctLearners: number | null
  revocationCount: number | null
  reattainmentCount: number | null
  reattainmentSlotsTotal: number | null
  maturedReattainmentSlots: number | null
  checkedCount: number | null
  observedFailures: number | null
  uncheckedCount: number | null
  observedFailureRate: number | null
  reasonCodes: readonly string[]
}>

export type MasteryLadderReportV1 = Readonly<{
  reportVersion: typeof LEARN_V2_MASTERY_LADDER_REPORT_VERSION
  metricVersion: typeof FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION
  publicationPolicyVersion: typeof LEARN_REPORT_PUBLICATION_POLICY_VERSION
  epochId: string
  cutoffUtcMs: number
  causalComparisonSupported: false
  observationalOnly: true
  overall: MasteryLadderFalseReadinessCell
  stratifications: Readonly<{
    causalComparisonSupported: false
    observationalOnly: true
    byPolicyVersion: readonly MasteryLadderStratifiedEntry[]
    byFlow: readonly MasteryLadderStratifiedEntry[]
    byAssessmentDemand: readonly MasteryLadderStratifiedEntry[]
    byResponseKind: readonly MasteryLadderStratifiedEntry[]
    byScorerKind: readonly MasteryLadderStratifiedEntry[]
    byFamilyValidity: readonly MasteryLadderStratifiedEntry[]
  }>
  progression: MasteryLadderProgressionSummary
  reattainments: MasteryLadderReattainmentSummary
  inputDigest: string
  digest: string
}>

type EffectiveOutcome = 'passed' | 'failed' | 'missing_inventory' | 'unchecked_expired' | 'invalidated'

type ResolvedSlot = Readonly<{
  slot: MasteryLadderAuditSlotInput
  effectiveOutcome: EffectiveOutcome
}>

function compareStringsBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(canonicalizeValue)
  const record = value as Record<string, unknown>
  const sortedEntries = Object.keys(record)
    .sort(compareStringsBinary)
    .filter(key => record[key] !== undefined)
    .map(key => [key, canonicalizeValue(record[key])])
  return Object.fromEntries(sortedEntries)
}

export function canonicalizeMasteryLadderReportJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value))
}

export async function computeMasteryLadderReportDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalizeMasteryLadderReportJson(value))
  const digestBuffer = await crypto.subtle.digest('SHA-256', bytes)
  return `sha256:${Array.from(new Uint8Array(digestBuffer), byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function distinctLearnerCount(rows: ReadonlyArray<{ learnerKey: string }>): number {
  return new Set(rows.map(row => row.learnerKey)).size
}

function isLearnerSetPublishable(learnerCount: number): boolean {
  return learnerCount === 0 || learnerCount >= LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS
}

function resolveEffectiveOutcome(slot: MasteryLadderAuditSlotInput): EffectiveOutcome {
  if (slot.independentBasisAttemptCount !== LEARN_V2_MASTERY_LADDER_LIMITS.independentRequiredPasses) {
    return 'invalidated'
  }
  if (slot.outcomeStatus === 'pending') {
    return 'unchecked_expired'
  }
  return slot.outcomeStatus
}

function buildSuppressedCell(): MasteryLadderFalseReadinessCell {
  return Object.freeze({
    metricVersion: FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION,
    publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    claimKind: 'first_independent',
    causalComparisonSupported: false,
    observationalOnly: true,
    suppressed: true,
    status: 'insufficient_data',
    outcomeCoverage: 'unknown',
    insufficientCoverage: true,
    distinctLearners: null,
    eligibleCount: null,
    checkedCount: null,
    passedCount: null,
    observedFailures: null,
    uncheckedCount: null,
    missingOrInvalidCount: null,
    missingInventoryCount: null,
    expiredUncheckedCount: null,
    invalidatedCount: null,
    observedRate: null,
    coverage: null,
    manskiBounds: null,
    reasonCodes: Object.freeze([LEARN_REPORT_INSUFFICIENT_LEARNERS]),
  })
}

function computeFalseReadinessCell(
  resolvedSlots: readonly ResolvedSlot[],
  options?: { forceSuppressSubBuckets?: boolean },
): MasteryLadderFalseReadinessCell {
  if (resolvedSlots.length === 0) {
    return Object.freeze({
      metricVersion: FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION,
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      claimKind: 'first_independent',
      causalComparisonSupported: false,
      observationalOnly: true,
      suppressed: false,
      status: 'no_eligible_population',
      outcomeCoverage: 'none',
      insufficientCoverage: true,
      distinctLearners: 0,
      eligibleCount: 0,
      checkedCount: 0,
      passedCount: 0,
      observedFailures: 0,
      uncheckedCount: 0,
      missingOrInvalidCount: 0,
      missingInventoryCount: 0,
      expiredUncheckedCount: 0,
      invalidatedCount: 0,
      observedRate: null,
      coverage: null,
      manskiBounds: null,
      reasonCodes: Object.freeze(['no_eligible_population']),
    })
  }

  const checkedRows = resolvedSlots.filter(
    row => row.effectiveOutcome === 'passed' || row.effectiveOutcome === 'failed',
  )
  const uncheckedRows = resolvedSlots.filter(
    row => row.effectiveOutcome !== 'passed' && row.effectiveOutcome !== 'failed',
  )
  const missingInventoryRows = resolvedSlots.filter(row => row.effectiveOutcome === 'missing_inventory')
  const expiredUncheckedRows = resolvedSlots.filter(row => row.effectiveOutcome === 'unchecked_expired')
  const invalidatedRows = resolvedSlots.filter(row => row.effectiveOutcome === 'invalidated')

  const eligibleLearners = distinctLearnerCount(resolvedSlots.map(row => row.slot))
  const checkedLearners = distinctLearnerCount(checkedRows.map(row => row.slot))
  const uncheckedLearners = distinctLearnerCount(uncheckedRows.map(row => row.slot))

  if (
    eligibleLearners < LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS
    || !isLearnerSetPublishable(checkedLearners)
    || !isLearnerSetPublishable(uncheckedLearners)
  ) {
    return buildSuppressedCell()
  }

  const subBucketsSafe = !options?.forceSuppressSubBuckets
    && isLearnerSetPublishable(distinctLearnerCount(missingInventoryRows.map(row => row.slot)))
    && isLearnerSetPublishable(distinctLearnerCount(expiredUncheckedRows.map(row => row.slot)))
    && isLearnerSetPublishable(distinctLearnerCount(invalidatedRows.map(row => row.slot)))

  const eligibleCount = resolvedSlots.length
  const passedCount = checkedRows.filter(row => row.effectiveOutcome === 'passed').length
  const observedFailures = checkedRows.filter(row => row.effectiveOutcome === 'failed').length
  const missingInventoryCount = missingInventoryRows.length
  const expiredUncheckedCount = expiredUncheckedRows.length
  const invalidatedCount = invalidatedRows.length

  const checkedCount = passedCount + observedFailures
  const uncheckedCount = eligibleCount - checkedCount
  const missingOrInvalidCount = missingInventoryCount + expiredUncheckedCount + invalidatedCount
  const observedRate = checkedCount > 0 ? observedFailures / checkedCount : null
  const coverage = checkedCount / eligibleCount
  const manskiBounds: ManskiBounds = Object.freeze({
    lower: observedFailures / eligibleCount,
    upper: (observedFailures + uncheckedCount) / eligibleCount,
  })
  const insufficientCoverage = coverage < LEARN_V2_MASTERY_LADDER_COVERAGE_WARNING_THRESHOLD
  const outcomeCoverage = checkedCount === 0
    ? 'none' as const
    : checkedCount === eligibleCount
      ? 'complete' as const
      : 'partial' as const

  const reasonCodes: string[] = []
  if (checkedCount === 0) reasonCodes.push('no_checked_outcomes')
  if (insufficientCoverage) reasonCodes.push('insufficient_coverage')
  if (subBucketsSafe) {
    if (missingInventoryCount > 0) reasonCodes.push('missing_inventory_present')
    if (expiredUncheckedCount > 0) reasonCodes.push('expired_unchecked_present')
    if (invalidatedCount > 0) reasonCodes.push('invalidated_outcomes_present')
  }
  else {
    if (missingOrInvalidCount > 0) reasonCodes.push('missing_or_invalid_outcomes_present')
    reasonCodes.push(LEARN_REPORT_INSUFFICIENT_LEARNERS)
  }
  reasonCodes.sort(compareStringsBinary)

  const status: MasteryLadderReportCellStatus = checkedCount === 0
    ? 'no_checked_outcomes'
    : checkedCount === eligibleCount
      ? 'observed_complete'
      : 'partial_observed'

  return Object.freeze({
    metricVersion: FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION,
    publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    claimKind: 'first_independent',
    causalComparisonSupported: false,
    observationalOnly: true,
    suppressed: false,
    status,
    outcomeCoverage,
    insufficientCoverage,
    distinctLearners: eligibleLearners,
    eligibleCount,
    checkedCount,
    passedCount,
    observedFailures,
    uncheckedCount,
    missingOrInvalidCount,
    missingInventoryCount: subBucketsSafe ? missingInventoryCount : null,
    expiredUncheckedCount: subBucketsSafe ? expiredUncheckedCount : null,
    invalidatedCount: subBucketsSafe ? invalidatedCount : null,
    observedRate,
    coverage,
    manskiBounds,
    reasonCodes: Object.freeze(reasonCodes),
  })
}

function buildStratificationPartition(
  dimension: MasteryLadderStratifiedEntry['dimension'],
  resolvedSlots: readonly ResolvedSlot[],
  extractKey: (slot: MasteryLadderAuditSlotInput) => string,
  overallSuppressed: boolean,
): readonly MasteryLadderStratifiedEntry[] {
  // Never emit stratum keys when overall is suppressed so small cohorts (1-4 learners)
  // cannot leak their flow, scorer, policy, or demand via key presence.
  if (overallSuppressed) {
    return Object.freeze([])
  }

  const grouped = new Map<string, ResolvedSlot[]>()
  for (const row of resolvedSlots) {
    const key = extractKey(row.slot)
    const bucket = grouped.get(key)
    if (bucket) bucket.push(row)
    else grouped.set(key, [row])
  }

  const keys = [...grouped.keys()].sort(compareStringsBinary)
  const rawEntries = keys.map(key => ({
    key,
    cell: computeFalseReadinessCell(grouped.get(key)!),
  }))

  // Complementary small-cell disclosure protection:
  // 1) If any non-empty stratum in this partition is suppressed, omit the entire partition
  //    so neither counts nor small-cell key presence can be recovered or differenced from overall.
  if (rawEntries.some(entry => entry.cell.suppressed)) {
    return Object.freeze([])
  }

  // 2) If any stratum has suppressed sub-buckets (missingInventoryCount === null), suppress
  //    sub-buckets across ALL strata in this partition so a suppressed 1-4 learner sub-bucket
  //    cannot be reconstructed by subtracting sibling strata from overall.
  const anySubBucketsSuppressed = rawEntries.some(entry => entry.cell.missingInventoryCount === null)
  const finalEntries = anySubBucketsSuppressed
    ? rawEntries.map(entry => ({
        key: entry.key,
        cell: entry.cell.missingInventoryCount === null
          ? entry.cell
          : computeFalseReadinessCell(grouped.get(entry.key)!, { forceSuppressSubBuckets: true }),
      }))
    : rawEntries

  return Object.freeze(finalEntries.map(entry => Object.freeze({
    dimension,
    key: entry.key,
    causalComparisonSupported: false as const,
    observationalOnly: true as const,
    cell: entry.cell,
  })))
}

function summarizeNumericSeries(values: readonly number[]): MasteryLadderNumericSummary | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const sum = sorted.reduce((acc, value) => acc + value, 0)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2
  const p90Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)
  return Object.freeze({
    count: sorted.length,
    mean: sum / sorted.length,
    median,
    p90: sorted[p90Index]!,
  })
}

function computeProgressionSummary(
  progressionRecords: readonly MasteryLadderProgressionInput[],
  maturedFirstClaims: readonly MasteryLadderAuditSlotInput[],
  notYetMaturedSlots: readonly MasteryLadderAuditSlotInput[],
  overallSuppressed: boolean,
): MasteryLadderProgressionSummary {
  const notYetMaturedLearners = distinctLearnerCount(notYetMaturedSlots)
  const notYetMaturedSafe = isLearnerSetPublishable(notYetMaturedLearners)
  const maturedFirstClaimSafe = isLearnerSetPublishable(distinctLearnerCount(maturedFirstClaims))
    && !(overallSuppressed && maturedFirstClaims.length > 0)

  if (progressionRecords.length === 0) {
    const emptySafe = notYetMaturedSafe && maturedFirstClaimSafe
    return Object.freeze({
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      causalComparisonSupported: false,
      observationalOnly: true,
      suppressed: !emptySafe,
      distinctLearners: emptySafe ? 0 : null,
      trackedCapabilityCount: emptySafe ? 0 : null,
      attainedIndependentCount: emptySafe ? 0 : null,
      attritionToAwardCount: emptySafe ? 0 : null,
      attritionToAwardRate: null,
      inventoryExhaustionCount: emptySafe ? 0 : null,
      notYetMaturedFirstClaimCount: emptySafe ? notYetMaturedSlots.length : null,
      timeToAwardMs: null,
      attemptsToAward: null,
      reasonCodes: Object.freeze(emptySafe ? ['no_progression_records'] : [LEARN_REPORT_INSUFFICIENT_LEARNERS]),
    })
  }

  const totalLearners = distinctLearnerCount(progressionRecords)
  const attainedRows = progressionRecords.filter(row => row.attainedIndependent)
  const unattainedRows = progressionRecords.filter(row => !row.attainedIndependent)
  const exhaustedRows = progressionRecords.filter(row => row.inventoryExhausted)
  const nonExhaustedRows = progressionRecords.filter(row => !row.inventoryExhausted)

  const publishable = totalLearners >= LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS
    && isLearnerSetPublishable(distinctLearnerCount(attainedRows))
    && isLearnerSetPublishable(distinctLearnerCount(unattainedRows))
    && isLearnerSetPublishable(distinctLearnerCount(exhaustedRows))
    && isLearnerSetPublishable(distinctLearnerCount(nonExhaustedRows))
    && notYetMaturedSafe
    && maturedFirstClaimSafe

  if (!publishable) {
    return Object.freeze({
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      causalComparisonSupported: false,
      observationalOnly: true,
      suppressed: true,
      distinctLearners: null,
      trackedCapabilityCount: null,
      attainedIndependentCount: null,
      attritionToAwardCount: null,
      attritionToAwardRate: null,
      inventoryExhaustionCount: null,
      notYetMaturedFirstClaimCount: null,
      timeToAwardMs: null,
      attemptsToAward: null,
      reasonCodes: Object.freeze([LEARN_REPORT_INSUFFICIENT_LEARNERS]),
    })
  }

  const trackedCapabilityCount = progressionRecords.length
  const attainedIndependentCount = attainedRows.length
  const attritionToAwardCount = trackedCapabilityCount - attainedIndependentCount
  const attritionToAwardRate = attritionToAwardCount / trackedCapabilityCount
  const inventoryExhaustionCount = exhaustedRows.length

  const timeToAwardValues = attainedRows
    .filter(row => row.firstIndependentAttainedAtUtcMs !== null)
    .map(row => row.firstIndependentAttainedAtUtcMs! - row.startedAtUtcMs)
  const attemptsToAwardValues = attainedRows
    .filter(row => row.attemptsToAward !== null)
    .map(row => row.attemptsToAward!)

  const timeToAwardSafe = isLearnerSetPublishable(
    distinctLearnerCount(attainedRows.filter(row => row.firstIndependentAttainedAtUtcMs !== null)),
  ) && isLearnerSetPublishable(
    distinctLearnerCount(attainedRows.filter(row => row.firstIndependentAttainedAtUtcMs === null)),
  )
  const attemptsToAwardSafe = isLearnerSetPublishable(
    distinctLearnerCount(attainedRows.filter(row => row.attemptsToAward !== null)),
  ) && isLearnerSetPublishable(
    distinctLearnerCount(attainedRows.filter(row => row.attemptsToAward === null)),
  )

  const reasonCodes: string[] = []
  if (inventoryExhaustionCount > 0) reasonCodes.push('inventory_exhaustion_observed')
  if (!timeToAwardSafe || !attemptsToAwardSafe) reasonCodes.push(LEARN_REPORT_INSUFFICIENT_LEARNERS)
  reasonCodes.sort(compareStringsBinary)

  return Object.freeze({
    publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    causalComparisonSupported: false,
    observationalOnly: true,
    suppressed: false,
    distinctLearners: totalLearners,
    trackedCapabilityCount,
    attainedIndependentCount,
    attritionToAwardCount,
    attritionToAwardRate,
    inventoryExhaustionCount,
    notYetMaturedFirstClaimCount: notYetMaturedSlots.length,
    timeToAwardMs: timeToAwardSafe ? summarizeNumericSeries(timeToAwardValues) : null,
    attemptsToAward: attemptsToAwardSafe ? summarizeNumericSeries(attemptsToAwardValues) : null,
    reasonCodes: Object.freeze(reasonCodes),
  })
}

function computeReattainmentSummary(
  reattainmentSlots: readonly MasteryLadderAuditSlotInput[],
  progressionRecords: readonly MasteryLadderProgressionInput[],
  cutoffUtcMs: number,
): MasteryLadderReattainmentSummary {
  const revokedOrReattainedProgression = progressionRecords.filter(
    row => row.revocationCount > 0 || row.reattainmentCount > 0,
  )
  const combinedLearnerKeys = new Set<string>([
    ...reattainmentSlots.map(slot => slot.learnerKey),
    ...revokedOrReattainedProgression.map(row => row.learnerKey),
  ])

  if (combinedLearnerKeys.size === 0) {
    return Object.freeze({
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      claimKind: 'reattainment',
      excludedFromPrimaryFalseReadiness: true,
      causalComparisonSupported: false,
      observationalOnly: true,
      suppressed: false,
      distinctLearners: 0,
      revocationCount: 0,
      reattainmentCount: 0,
      reattainmentSlotsTotal: 0,
      maturedReattainmentSlots: 0,
      checkedCount: 0,
      observedFailures: 0,
      uncheckedCount: 0,
      observedFailureRate: null,
      reasonCodes: Object.freeze([]),
    })
  }

  const maturedSlots = reattainmentSlots.filter(slot => slot.plannedWindowCloseAtUtcMs <= cutoffUtcMs)
  const notYetMaturedReattainmentSlots = reattainmentSlots.filter(slot => slot.plannedWindowCloseAtUtcMs > cutoffUtcMs)
  const resolvedMatured: ResolvedSlot[] = maturedSlots.map(slot => ({
    slot,
    effectiveOutcome: resolveEffectiveOutcome(slot),
  }))
  const checkedRows = resolvedMatured.filter(
    row => row.effectiveOutcome === 'passed' || row.effectiveOutcome === 'failed',
  )
  const uncheckedRows = resolvedMatured.filter(
    row => row.effectiveOutcome !== 'passed' && row.effectiveOutcome !== 'failed',
  )
  const revokedRows = progressionRecords.filter(row => row.revocationCount > 0)
  const nonRevokedRows = progressionRecords.filter(row => row.revocationCount === 0)
  const reattainedRows = progressionRecords.filter(row => row.reattainmentCount > 0)
  const nonReattainedRows = progressionRecords.filter(row => row.reattainmentCount === 0)
  const revokedNotReattainedRows = progressionRecords.filter(
    row => row.revocationCount > 0 && row.reattainmentCount === 0,
  )
  const reattainedWithoutRevocationRows = progressionRecords.filter(
    row => row.reattainmentCount > 0 && row.revocationCount === 0,
  )
  const unaffectedRows = progressionRecords.filter(
    row => row.revocationCount === 0 && row.reattainmentCount === 0,
  )

  const publishable = combinedLearnerKeys.size >= LEARN_REPORT_MINIMUM_CONTRIBUTING_LEARNERS
    && isLearnerSetPublishable(distinctLearnerCount(reattainmentSlots))
    && isLearnerSetPublishable(distinctLearnerCount(maturedSlots))
    && isLearnerSetPublishable(distinctLearnerCount(notYetMaturedReattainmentSlots))
    && isLearnerSetPublishable(distinctLearnerCount(checkedRows.map(row => row.slot)))
    && isLearnerSetPublishable(distinctLearnerCount(uncheckedRows.map(row => row.slot)))
    && isLearnerSetPublishable(distinctLearnerCount(revokedRows))
    && isLearnerSetPublishable(distinctLearnerCount(nonRevokedRows))
    && isLearnerSetPublishable(distinctLearnerCount(reattainedRows))
    && isLearnerSetPublishable(distinctLearnerCount(nonReattainedRows))
    && isLearnerSetPublishable(distinctLearnerCount(revokedNotReattainedRows))
    && isLearnerSetPublishable(distinctLearnerCount(reattainedWithoutRevocationRows))
    && isLearnerSetPublishable(distinctLearnerCount(unaffectedRows))

  if (!publishable) {
    return Object.freeze({
      publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
      claimKind: 'reattainment',
      excludedFromPrimaryFalseReadiness: true,
      causalComparisonSupported: false,
      observationalOnly: true,
      suppressed: true,
      distinctLearners: null,
      revocationCount: null,
      reattainmentCount: null,
      reattainmentSlotsTotal: null,
      maturedReattainmentSlots: null,
      checkedCount: null,
      observedFailures: null,
      uncheckedCount: null,
      observedFailureRate: null,
      reasonCodes: Object.freeze([LEARN_REPORT_INSUFFICIENT_LEARNERS]),
    })
  }

  const revocationCount = progressionRecords.reduce((sum, row) => sum + row.revocationCount, 0)
  const reattainmentCount = progressionRecords.reduce((sum, row) => sum + row.reattainmentCount, 0)
  const checkedCount = checkedRows.length
  const observedFailures = checkedRows.filter(row => row.effectiveOutcome === 'failed').length
  const uncheckedCount = uncheckedRows.length
  const observedFailureRate = checkedCount > 0 ? observedFailures / checkedCount : null

  return Object.freeze({
    publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    claimKind: 'reattainment',
    excludedFromPrimaryFalseReadiness: true,
    causalComparisonSupported: false,
    observationalOnly: true,
    suppressed: false,
    distinctLearners: combinedLearnerKeys.size,
    revocationCount,
    reattainmentCount,
    reattainmentSlotsTotal: reattainmentSlots.length,
    maturedReattainmentSlots: maturedSlots.length,
    checkedCount,
    observedFailures,
    uncheckedCount,
    observedFailureRate,
    reasonCodes: Object.freeze([]),
  })
}

/**
 * Pure, deterministic aggregate report builder for `learn-v2.mastery-ladder-report.v1`
 * and `false_readiness_next_delayed.v1` (#476).
 *
 * Strictly separates matured original first-Independent claims (`isFirstIndependentClaim === true`)
 * from reattainments, computes explicit Manski worst-case bounds alongside observed rates and
 * coverage, applies small-cell disclosure suppression (`>= 5` distinct learners per published set
 * plus complementary partition suppression), and produces deterministic canonical JSON digests.
 */
export async function buildMasteryLadderReportV1(
  rawInput: BuildMasteryLadderReportV1Input,
): Promise<MasteryLadderReportV1> {
  const input = buildMasteryLadderReportV1InputSchema.parse(rawInput)

  const sortedSlots = [...input.auditSlots].sort((left, right) =>
    compareStringsBinary(left.slotId, right.slotId)
    || compareStringsBinary(left.learnerKey, right.learnerKey)
    || compareStringsBinary(left.capabilityKey, right.capabilityKey),
  )

  const seenSlotIds = new Set<string>()
  const seenFirstClaimScopes = new Set<string>()
  for (const slot of sortedSlots) {
    if (seenSlotIds.has(slot.slotId)) {
      throw new Error(`Duplicate mastery ladder audit slotId "${slot.slotId}"`)
    }
    seenSlotIds.add(slot.slotId)
    if (slot.epochId !== input.epochId) {
      throw new Error(`Audit slot "${slot.slotId}" epochId "${slot.epochId}" does not match report epoch "${input.epochId}"`)
    }
    if (slot.isFirstIndependentClaim) {
      const scopeIdentity = JSON.stringify([slot.learnerKey, slot.capabilityKey, slot.epochId])
      if (seenFirstClaimScopes.has(scopeIdentity)) {
        throw new Error(`Duplicate first-Independent audit slot for scope in epoch "${slot.epochId}"`)
      }
      seenFirstClaimScopes.add(scopeIdentity)
    }
  }

  const sortedProgression = [...(input.progressionRecords ?? [])].sort((left, right) =>
    compareStringsBinary(left.learnerKey, right.learnerKey)
    || compareStringsBinary(left.capabilityKey, right.capabilityKey)
    || compareStringsBinary(left.epochId, right.epochId),
  )
  const seenProgressionScopes = new Set<string>()
  for (const row of sortedProgression) {
    if (row.epochId !== input.epochId) {
      throw new Error(`Progression record epochId "${row.epochId}" does not match report epoch "${input.epochId}"`)
    }
    const scopeIdentity = JSON.stringify([row.learnerKey, row.capabilityKey, row.epochId])
    if (seenProgressionScopes.has(scopeIdentity)) {
      throw new Error(`Duplicate progression record for scope in epoch "${input.epochId}"`)
    }
    seenProgressionScopes.add(scopeIdentity)
  }

  // Strictly separate original first-Independent claims from reattainments.
  const firstClaimSlots = sortedSlots.filter(
    slot => slot.isFirstIndependentClaim && slot.claimKind === 'first_independent',
  )
  const reattainmentSlots = sortedSlots.filter(
    slot => !slot.isFirstIndependentClaim || slot.claimKind === 'reattainment',
  )

  const maturedFirstClaims = firstClaimSlots.filter(
    slot => slot.plannedWindowCloseAtUtcMs <= input.cutoffUtcMs,
  )
  const notYetMaturedFirstClaims = firstClaimSlots.filter(
    slot => slot.plannedWindowCloseAtUtcMs > input.cutoffUtcMs,
  )

  const resolvedMaturedFirstClaims: ResolvedSlot[] = maturedFirstClaims.map(slot => ({
    slot,
    effectiveOutcome: resolveEffectiveOutcome(slot),
  }))

  const overall = computeFalseReadinessCell(resolvedMaturedFirstClaims)

  const stratifications = Object.freeze({
    causalComparisonSupported: false as const,
    observationalOnly: true as const,
    byPolicyVersion: buildStratificationPartition(
      'policyVersion',
      resolvedMaturedFirstClaims,
      slot => slot.policyVersion,
      overall.suppressed,
    ),
    byFlow: buildStratificationPartition(
      'flow',
      resolvedMaturedFirstClaims,
      slot => slot.flow,
      overall.suppressed,
    ),
    byAssessmentDemand: buildStratificationPartition(
      'assessmentDemand',
      resolvedMaturedFirstClaims,
      slot => slot.assessmentDemand,
      overall.suppressed,
    ),
    byResponseKind: buildStratificationPartition(
      'responseKind',
      resolvedMaturedFirstClaims,
      slot => slot.responseKind,
      overall.suppressed,
    ),
    byScorerKind: buildStratificationPartition(
      'scorerKind',
      resolvedMaturedFirstClaims,
      slot => slot.scorerKind,
      overall.suppressed,
    ),
    byFamilyValidity: buildStratificationPartition(
      'familyValidity',
      resolvedMaturedFirstClaims,
      slot => slot.familyValidity,
      overall.suppressed,
    ),
  })

  const progression = computeProgressionSummary(
    sortedProgression,
    maturedFirstClaims,
    notYetMaturedFirstClaims,
    overall.suppressed,
  )
  const reattainments = computeReattainmentSummary(reattainmentSlots, sortedProgression, input.cutoffUtcMs)

  const inputDigest = await computeMasteryLadderReportDigest({
    reportVersion: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
    epochId: input.epochId,
    cutoffUtcMs: input.cutoffUtcMs,
    auditSlots: sortedSlots,
    progressionRecords: sortedProgression,
  })

  const reportBody = {
    reportVersion: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
    metricVersion: FALSE_READINESS_NEXT_DELAYED_METRIC_VERSION,
    publicationPolicyVersion: LEARN_REPORT_PUBLICATION_POLICY_VERSION,
    epochId: input.epochId,
    cutoffUtcMs: input.cutoffUtcMs,
    causalComparisonSupported: false as const,
    observationalOnly: true as const,
    overall,
    stratifications,
    progression,
    reattainments,
    inputDigest,
  }

  const digest = await computeMasteryLadderReportDigest(reportBody)

  return Object.freeze({
    ...reportBody,
    digest,
  })
}
