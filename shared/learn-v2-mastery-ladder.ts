import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
} from './learn-phase-e-capabilities'
import { evaluateLearnV2AssessmentV2Pass } from './learn-v2-blueprint'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import { learnScoreSchema } from './learn-v2-responses'

export {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export const LEARN_V2_MASTERY_LADDER_LIMITS = Object.freeze({
  cleanupBatchSize: LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  passingScorePercent: 80,
  maxCriteria: 8,
  independentRequiredPasses: 3,
  independentMinDistinctCases: 3,
  retainedRequiredPasses: 3,
  retainedMinDistinctCases: 3,
  teachingGapMs: 24 * HOUR_MS,
  independentDelayMs: 24 * HOUR_MS,
  retainedStepMinGapMs: 7 * DAY_MS,
  retainedTotalSpanMinMs: 30 * DAY_MS,
} as const)

export const LEARN_MASTERY_LADDER_RUNGS = Object.freeze([
  'unseen',
  'practising',
  'independent',
  'retained',
  'needs_review',
] as const)

export const LEARN_MASTERY_LADDER_AVAILABILITIES = Object.freeze([
  'available',
  'stale',
  'evidence_unavailable',
  'inventory_unavailable',
  'reconciliation_pending',
] as const)

export const LEARN_MASTERY_LADDER_DECISION_KINDS = Object.freeze([
  'practising_recorded',
  'independent_pass_recorded',
  'independent_attained',
  'retained_pass_recorded',
  'retained_attained',
  'revoked_needs_review',
  'evidence_recomputed',
  'non_qualifying_preserved',
] as const)

export const LEARN_MASTERY_LADDER_AUDIT_STATUSES = Object.freeze([
  'planned',
  'checked_pass',
  'checked_fail',
  'missing_inventory',
  'expired_unchecked',
  'invalidated',
] as const)

export const LEARN_MASTERY_LADDER_DEPENDENCY_KINDS = Object.freeze([
  'source_snapshot',
  'source_excerpt',
  'case',
  'submission',
  'attempt',
  'assessment_opportunity',
] as const)

export const LEARN_MASTERY_LADDER_UNAVAILABLE_REASONS = Object.freeze([
  'teaching_gap_not_met',
  'independent_delay_not_met',
  'retained_spacing_not_met',
  'retained_promotion_ineligible',
  'novel_item_unavailable',
  'inventory_unavailable',
  'evidence_unavailable',
  'unknown_history',
] as const)

export type LearnMasteryLadderUnavailableReason = typeof LEARN_MASTERY_LADDER_UNAVAILABLE_REASONS[number]

// Convex validators
export const learnMasteryLadderRungValidator = v.union(
  v.literal('unseen'),
  v.literal('practising'),
  v.literal('independent'),
  v.literal('retained'),
  v.literal('needs_review'),
)

export const learnMasteryLadderAvailabilityValidator = v.union(
  v.literal('available'),
  v.literal('stale'),
  v.literal('evidence_unavailable'),
  v.literal('inventory_unavailable'),
  v.literal('reconciliation_pending'),
)

export const learnMasteryLadderDecisionKindValidator = v.union(
  v.literal('practising_recorded'),
  v.literal('independent_pass_recorded'),
  v.literal('independent_attained'),
  v.literal('retained_pass_recorded'),
  v.literal('retained_attained'),
  v.literal('revoked_needs_review'),
  v.literal('evidence_recomputed'),
  v.literal('non_qualifying_preserved'),
)

export const learnMasteryLadderAuditStatusValidator = v.union(
  v.literal('planned'),
  v.literal('checked_pass'),
  v.literal('checked_fail'),
  v.literal('missing_inventory'),
  v.literal('expired_unchecked'),
  v.literal('invalidated'),
)

export const learnMasteryLadderDependencyKindValidator = v.union(
  v.literal('source_snapshot'),
  v.literal('source_excerpt'),
  v.literal('case'),
  v.literal('submission'),
  v.literal('attempt'),
  v.literal('assessment_opportunity'),
)

export const learnMasteryLadderEpochPinValidator = v.object({
  version: v.literal('learn-v2.teaching-execution.v1'),
  kind: v.literal('treatment'),
  epochId: v.string(),
  digest: v.string(),
})

export const learnV2AssessmentContractV2Validator = v.object({
  version: v.literal(LEARN_V2_ASSESSMENT_V2_VERSION),
  kind: v.union(v.literal('machine_checkable'), v.literal('bounded_rubric')),
  responseFormat: v.union(v.literal('short_text'), v.literal('structured')),
  instructions: v.string(),
  passingScorePercent: v.literal(80),
  criteria: v.array(v.object({
    key: v.string(),
    description: v.string(),
    weightPercent: v.number(),
  })),
  essentialCriterionKeys: v.array(v.string()),
})

export type LearnMasteryLadderRung = Infer<typeof learnMasteryLadderRungValidator>
export type LearnMasteryLadderAvailability = Infer<typeof learnMasteryLadderAvailabilityValidator>
export type LearnMasteryLadderDecisionKind = Infer<typeof learnMasteryLadderDecisionKindValidator>
export type LearnMasteryLadderAuditStatus = Infer<typeof learnMasteryLadderAuditStatusValidator>
export type LearnV2AssessmentContractV2 = Infer<typeof learnV2AssessmentContractV2Validator>

// Strict Zod schemas
const noControlChars = (value: string) => !/[\p{Cc}\p{Cf}]/u.test(value)

function boundedTextSchema(max: number) {
  return z.string()
    .min(1)
    .max(max)
    .refine(noControlChars, 'Text contains prohibited control or format characters')
    .refine(value => value.trim().length > 0, 'Text must not be blank')
}

const criterionKeySchema = z.string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u, 'Criterion key must be a stable lowercase key')

export const learnMasteryLadderRungSchema = z.enum(LEARN_MASTERY_LADDER_RUNGS)
export const learnMasteryLadderAvailabilitySchema = z.enum(LEARN_MASTERY_LADDER_AVAILABILITIES)
export const learnMasteryLadderDecisionKindSchema = z.enum(LEARN_MASTERY_LADDER_DECISION_KINDS)
export const learnMasteryLadderAuditStatusSchema = z.enum(LEARN_MASTERY_LADDER_AUDIT_STATUSES)

export const learnV2AssessmentContractV2Schema = z.strictObject({
  version: z.literal(LEARN_V2_ASSESSMENT_V2_VERSION),
  kind: z.enum(['machine_checkable', 'bounded_rubric']),
  responseFormat: z.enum(['short_text', 'structured']),
  instructions: boundedTextSchema(1_000),
  passingScorePercent: z.literal(80),
  criteria: z.array(z.strictObject({
    key: criterionKeySchema,
    description: boundedTextSchema(300),
    weightPercent: z.number().int().min(1).max(100),
  })).min(1).max(LEARN_V2_MASTERY_LADDER_LIMITS.maxCriteria),
  essentialCriterionKeys: z.array(criterionKeySchema)
    .min(1)
    .max(LEARN_V2_MASTERY_LADDER_LIMITS.maxCriteria),
}).superRefine((value, ctx) => {
  const criterionKeySet = new Set(value.criteria.map(criterion => criterion.key))
  if (criterionKeySet.size !== value.criteria.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['criteria'],
      message: 'Assessment criteria keys must be unique',
    })
  }
  const weightSum = value.criteria.reduce((sum, criterion) => sum + criterion.weightPercent, 0)
  if (weightSum !== 100) {
    ctx.addIssue({
      code: 'custom',
      path: ['criteria'],
      message: 'Assessment criterion weights must total 100',
    })
  }
  const essentialKeySet = new Set(value.essentialCriterionKeys)
  if (essentialKeySet.size !== value.essentialCriterionKeys.length) {
    ctx.addIssue({
      code: 'custom',
      path: ['essentialCriterionKeys'],
      message: 'Essential criterion keys must be unique',
    })
  }
  for (const key of value.essentialCriterionKeys) {
    if (!criterionKeySet.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['essentialCriterionKeys'],
        message: `Essential criterion key "${key}" is not declared in criteria`,
      })
    }
  }
})

export const learnV2AssessmentV2EvaluationInputSchema = z.strictObject({
  contract: learnV2AssessmentContractV2Schema,
  scorePercent: learnScoreSchema,
  awardedCriterionKeys: z.array(criterionKeySchema)
    .max(LEARN_V2_MASTERY_LADDER_LIMITS.maxCriteria)
    .refine(values => new Set(values).size === values.length, 'Duplicate awarded criterion keys'),
})

export type LearnV2AssessmentV2EvaluationResult = Readonly<{
  passed: boolean
  meetsScoreThreshold: boolean
  missingEssentialCriterionKeys: readonly string[]
  thresholdPolicyVersion: typeof LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
}>

/**
 * Evaluates a single `learn-v2.assessment.v2` result under
 * `learn-v2.mastery-ladder-threshold.v1`: requires `scorePercent >= 80` AND
 * award on every pinned essential criterion.
 */
export function evaluateAssessmentV2CriterionPass(
  input: z.input<typeof learnV2AssessmentV2EvaluationInputSchema>,
): LearnV2AssessmentV2EvaluationResult {
  const { contract, scorePercent, awardedCriterionKeys } = learnV2AssessmentV2EvaluationInputSchema.parse(input)
  const declaredKeys = new Set(contract.criteria.map(criterion => criterion.key))
  for (const awardedKey of awardedCriterionKeys) {
    if (!declaredKeys.has(awardedKey)) {
      throw new Error(`Awarded criterion key "${awardedKey}" does not exist in assessment contract`)
    }
  }
  const awardedSet = new Set(awardedCriterionKeys)
  if (!Number.isSafeInteger(scorePercent)) {
    throw new Error('Assessment score percent must be an integer between 0 and 100')
  }
  const computedScore = contract.criteria.reduce(
    (sum, criterion) => sum + (awardedSet.has(criterion.key) ? criterion.weightPercent : 0),
    0,
  )
  if (scorePercent !== computedScore) {
    throw new Error('Score percent does not match awarded assessment.v2 criteria')
  }
  const missingEssentialCriterionKeys = contract.essentialCriterionKeys.filter(key => !awardedSet.has(key))
  const meetsScoreThreshold = scorePercent >= contract.passingScorePercent
  return Object.freeze({
    passed: meetsScoreThreshold && missingEssentialCriterionKeys.length === 0,
    meetsScoreThreshold,
    missingEssentialCriterionKeys: Object.freeze(missingEssentialCriterionKeys),
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  })
}

// Convex table field definitions (strictly zero v.any())
const ladderProofReferenceValidator = v.object({
  submissionId: v.id('learnResponses'),
  attemptId: v.id('masteryAttempts'),
  caseId: v.id('learnAssessmentCases'),
  acceptedAtUtcMs: v.number(),
  scoreCommittedAtUtcMs: v.number(),
  sequence: v.number(),
})

export const learnMasteryLadderRecordFields = {
  userId: v.string(),
  scopeKey: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  assessmentVersion: v.literal(LEARN_V2_ASSESSMENT_V2_VERSION),
  thresholdPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION),
  transitionPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION),
  rung: learnMasteryLadderRungValidator,
  liveReadiness: v.boolean(),
  evidenceAvailability: learnMasteryLadderAvailabilityValidator,
  availabilityReasonCode: v.optional(v.string()),
  proofSequenceEpoch: v.number(),
  recordRevision: v.number(),
  lastDecisionSequence: v.number(),
  practisingEvidenceSubmissionId: v.optional(v.id('learnResponses')),
  practisingAtUtcMs: v.optional(v.number()),
  independentBasis: v.array(ladderProofReferenceValidator),
  independentAttainedAtUtcMs: v.optional(v.number()),
  retainedBasis: v.array(ladderProofReferenceValidator),
  retainedAttainedAtUtcMs: v.optional(v.number()),
  lastVerifiedResultAtUtcMs: v.optional(v.number()),
  lastTeachingOrHelpAtUtcMs: v.optional(v.number()),
  revokedAtUtcMs: v.optional(v.number()),
  teachingEpochPin: v.optional(learnMasteryLadderEpochPinValidator),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnMasteryLadderDecisionFields = {
  userId: v.string(),
  ladderRecordId: v.id('learnMasteryLadderRecords'),
  scopeKey: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  sequence: v.number(),
  proofSequenceEpoch: v.number(),
  decisionKind: learnMasteryLadderDecisionKindValidator,
  thresholdPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION),
  transitionPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION),
  rungBefore: learnMasteryLadderRungValidator,
  rungAfter: learnMasteryLadderRungValidator,
  liveReadinessAfter: v.boolean(),
  reasonCode: v.string(),
  submissionId: v.optional(v.id('learnResponses')),
  attemptId: v.optional(v.id('masteryAttempts')),
  caseId: v.optional(v.id('learnAssessmentCases')),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  acceptedAtUtcMs: v.optional(v.number()),
  scoreCommittedAtUtcMs: v.optional(v.number()),
  teachingEpochPin: v.optional(learnMasteryLadderEpochPinValidator),
  createdAt: v.number(),
}

export const learnMasteryLadderAuditSlotFields = {
  userId: v.string(),
  ladderRecordId: v.id('learnMasteryLadderRecords'),
  scopeKey: v.string(),
  learningVoidId: v.id('learningVoids'),
  blueprintRevisionId: v.id('learnBlueprintRevisions'),
  objectiveId: v.id('learnObjectives'),
  epochId: v.string(),
  epochDigest: v.string(),
  reportVersion: v.literal(LEARN_V2_MASTERY_LADDER_REPORT_VERSION),
  metricVersion: v.literal(LEARN_V2_FALSE_READINESS_METRIC_VERSION),
  thresholdPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION),
  transitionPolicyVersion: v.literal(LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION),
  firstIndependentAttainedAtUtcMs: v.number(),
  independentBasisAttemptIds: v.array(v.id('masteryAttempts')),
  firstCheckOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  plannedWindowOpenAtUtcMs: v.number(),
  plannedWindowCloseAtUtcMs: v.number(),
  status: learnMasteryLadderAuditStatusValidator,
  outcomeSubmissionId: v.optional(v.id('learnResponses')),
  outcomeAttemptId: v.optional(v.id('masteryAttempts')),
  outcomeReasonCode: v.optional(v.string()),
  flow: v.union(v.literal('today'), v.literal('canvas')),
  assessmentDemandDigest: v.string(),
  scorerVersion: v.optional(v.string()),
  familyValidityStatus: v.union(v.literal('valid'), v.literal('invalid'), v.literal('missing_inventory')),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnMasteryLadderDependencyFields = {
  userId: v.string(),
  ladderRecordId: v.id('learnMasteryLadderRecords'),
  learningVoidId: v.id('learningVoids'),
  dependencyKind: learnMasteryLadderDependencyKindValidator,
  sourceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
  sourceExcerptId: v.optional(v.id('learnSourceExcerpts')),
  caseId: v.optional(v.id('learnAssessmentCases')),
  submissionId: v.optional(v.id('learnResponses')),
  attemptId: v.optional(v.id('masteryAttempts')),
  assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
  pinnedRevision: v.number(),
  invalidatedAt: v.optional(v.number()),
  invalidationReason: v.optional(v.string()),
  createdAt: v.number(),
}

type MasteryLadderStorageEntry = {
  table: string
  parentField: string
  parentIndex: string
  retention: 'evidence_identity' | 'report_source' | 'attempt_ledger' | 'derived_projection'
  export: 'metadata_only'
  withheldFields: readonly string[]
  voidDeletion: 'delete'
  accountDeletion: 'delete'
  sourcePurge?: 'invalidate_ladder'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded Learning Void and account cleanup order (batches of 8).
export const LEARN_MASTERY_LADDER_STORAGE_MANIFEST = [
  {
    table: 'learnMasteryLadderDependencies',
    parentField: 'ladderRecordId',
    parentIndex: 'by_userId_and_ladderRecordId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['sourceSnapshotId', 'sourceExcerptId'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_ladder',
    indexes: [
      ['userId', 'ladderRecordId'],
      ['userId', 'learningVoidId'],
      ['userId', 'sourceSnapshotId', 'invalidatedAt'],
      ['userId', 'sourceExcerptId', 'invalidatedAt'],
      ['userId', 'caseId', 'invalidatedAt'],
      ['userId', 'submissionId', 'invalidatedAt'],
    ],
  },
  {
    table: 'learnMasteryLadderAuditSlots',
    parentField: 'ladderRecordId',
    parentIndex: 'by_userId_and_ladderRecordId',
    retention: 'report_source',
    export: 'metadata_only',
    withheldFields: ['epochId', 'epochDigest', 'assessmentDemandDigest'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'ladderRecordId'],
      ['userId', 'scopeKey'],
      ['userId', 'learningVoidId'],
      ['userId', 'blueprintRevisionId', 'objectiveId'],
      ['userId', 'epochId', 'status'],
      ['userId', 'firstCheckOpportunityId'],
    ],
  },
  {
    table: 'learnMasteryLadderDecisions',
    parentField: 'ladderRecordId',
    parentIndex: 'by_userId_and_ladderRecordId_and_sequence',
    retention: 'attempt_ledger',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'ladderRecordId', 'sequence'],
      ['userId', 'scopeKey', 'sequence'],
      ['userId', 'learningVoidId'],
      ['userId', 'submissionId'],
      ['userId', 'caseId'],
    ],
  },
  {
    table: 'learnMasteryLadderRecords',
    parentField: 'objectiveId',
    parentIndex: 'by_userId_and_blueprintRevisionId_and_objectiveId',
    retention: 'derived_projection',
    export: 'metadata_only',
    withheldFields: ['teachingEpochPin'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_ladder',
    indexes: [
      ['userId', 'scopeKey'],
      ['userId', 'learningVoidId'],
      ['userId', 'blueprintRevisionId', 'objectiveId'],
      ['userId', 'learningVoidId', 'rung'],
    ],
  },
] as const satisfies readonly MasteryLadderStorageEntry[]

export type LearnMasteryLadderCollection = typeof LEARN_MASTERY_LADDER_STORAGE_MANIFEST[number]['table']
export const LEARN_MASTERY_LADDER_COLLECTIONS: readonly LearnMasteryLadderCollection[] = Object.freeze(
  LEARN_MASTERY_LADDER_STORAGE_MANIFEST.map(entry => entry.table),
)

const masteryLadderCollectionSet = new Set<string>(LEARN_MASTERY_LADDER_COLLECTIONS)
export function isLearnMasteryLadderCollection(value: string): value is LearnMasteryLadderCollection {
  return masteryLadderCollectionSet.has(value)
}

export function learnMasteryLadderIndexName(table: LearnMasteryLadderCollection, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}

export type MasteryLadderEventOrigin = 'phase_e' | 'phase_c' | 'legacy'

export type MasteryLadderPracticeActivityKind =
  | 'practice'
  | 'application'
  | 'formative'
  | 'lesson_open'
  | 'step_completion'
  | 'calibration'
  | 'measurement_cold'

export type MasteryLadderAssessmentKind =
  | 'independent_application'
  | 'independent_delayed_check'
  | 'retained_check'
  | 'retained_transfer'
  | 'calibration'
  | 'measurement_cold'
  | 'measurement_delayed'
  | 'formative'
  | 'practice'
  | 'guided_application'

export type MasteryLadderNonQualifyingSignalKind =
  | 'lesson_open'
  | 'step_completion'
  | 'calibration'
  | 'measurement_cold'
  | 'missed_check'
  | 'fsrs_due'
  | 'paste_signal'
  | 'focus_loss_signal'

export type MasteryLadderTeachingOrHelpEvent = Readonly<{
  kind: 'teaching_or_help'
  eventId: string
  sequence: number
  occurredAtUtcMs: number
  origin?: MasteryLadderEventOrigin
  inScope?: boolean
  substantive?: boolean
  evidenceInvalidated?: boolean
}>

export type MasteryLadderPracticeResponseEvent = Readonly<{
  kind: 'practice_response'
  eventId: string
  sequence: number
  occurredAtUtcMs: number
  origin?: MasteryLadderEventOrigin
  inScope?: boolean
  submissionId: string
  activityKind: MasteryLadderPracticeActivityKind
  accepted: boolean
  substantive: boolean
  rawBodyPurged?: boolean
  evidenceInvalidated?: boolean
  sourceSnapshotIds?: readonly string[]
  sourceExcerptIds?: readonly string[]
}>

export type MasteryLadderNonQualifyingSignalEvent = Readonly<{
  kind: 'non_qualifying_signal'
  eventId: string
  sequence: number
  occurredAtUtcMs: number
  origin?: MasteryLadderEventOrigin
  inScope?: boolean
  signalKind: MasteryLadderNonQualifyingSignalKind
}>

export type MasteryLadderAssessmentResultEvent = Readonly<{
  kind: 'assessment_result'
  eventId: string
  sequence: number
  occurredAtUtcMs: number
  origin?: MasteryLadderEventOrigin
  inScope?: boolean
  submissionId: string
  attemptId?: string
  assessmentOpportunityId?: string
  caseId: string
  route?: 'today' | 'canvas'
  assessmentKind: MasteryLadderAssessmentKind
  separatelyDeliveredTestOnly: boolean
  scoringStatus: 'scored' | 'pending' | 'failed'
  assistance: 'unassisted' | 'assisted' | 'unknown'
  caseNovelty: 'unseen' | 'seen' | 'unknown'
  t0Backed: boolean
  verdictValid: boolean
  rawBodyPurged?: boolean
  evidenceInvalidated?: boolean
  sourceSnapshotIds?: readonly string[]
  sourceExcerptIds?: readonly string[]
  grantedAtUtcMs?: number
  acceptedAtUtcMs: number
  scoreCommittedAtUtcMs?: number
  scorePercent?: number
  awardedCriterionKeys?: readonly string[]
  criterionResults?: ReadonlyArray<{ key: string, awarded: boolean }>
  contract?: LearnV2AssessmentContractV2
  scoringMode?: 'rubric_v2' | 'deterministic'
  passed?: boolean
  pasteObserved?: boolean
  focusLossObserved?: boolean
}>

export type MasteryLadderEventInput =
  | MasteryLadderTeachingOrHelpEvent
  | MasteryLadderPracticeResponseEvent
  | MasteryLadderNonQualifyingSignalEvent
  | MasteryLadderAssessmentResultEvent

export type MasteryLadderProofRef = Readonly<{
  submissionId: string
  attemptId: string
  caseId: string
  acceptedAtUtcMs: number
  scoreCommittedAtUtcMs: number
  sequence: number
}>

export type MasteryLadderDecisionTrace = Readonly<{
  eventId: string
  sequence: number
  proofSequenceEpoch: number
  decisionKind: LearnMasteryLadderDecisionKind
  rungBefore: LearnMasteryLadderRung
  rungAfter: LearnMasteryLadderRung
  liveReadinessAfter: boolean
  reasonCode: string
  submissionId?: string
  attemptId?: string
  caseId?: string
  assessmentOpportunityId?: string
  acceptedAtUtcMs?: number
  scoreCommittedAtUtcMs?: number
}>

export type EvaluateMasteryLadderInput = Readonly<{
  assessmentContract?: LearnV2AssessmentContractV2
  events: readonly MasteryLadderEventInput[]
  invalidatedSourceSnapshotIds?: readonly string[]
  invalidatedSourceExcerptIds?: readonly string[]
  invalidatedCaseIds?: readonly string[]
  invalidatedSubmissionIds?: readonly string[]
  invalidatedAttemptIds?: readonly string[]
  invalidatedOpportunityIds?: readonly string[]
}>

export type EvaluateMasteryLadderResult = Readonly<{
  assessmentVersion: typeof LEARN_V2_ASSESSMENT_V2_VERSION
  thresholdPolicyVersion: typeof LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
  transitionPolicyVersion: typeof LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION
  rung: LearnMasteryLadderRung
  liveReadiness: boolean
  evidenceAvailability: LearnMasteryLadderAvailability
  availabilityReasonCode?: string
  proofSequenceEpoch: number
  practisingEvidenceSubmissionId?: string
  practisingAtUtcMs?: number
  independentBasis: readonly MasteryLadderProofRef[]
  independentAttainedAtUtcMs?: number
  retainedBasis: readonly MasteryLadderProofRef[]
  retainedAttainedAtUtcMs?: number
  lastVerifiedResultAtUtcMs?: number
  lastTeachingOrHelpAtUtcMs?: number
  revokedAtUtcMs?: number
  excludedEventIds: readonly string[]
  decisions: readonly MasteryLadderDecisionTrace[]
}>

const QUALIFYING_PRACTICE_ACTIVITY_KINDS = new Set<MasteryLadderPracticeActivityKind>([
  'practice',
  'application',
  'formative',
])

const MASTERY_GRADE_ASSESSMENT_KINDS = new Set<MasteryLadderAssessmentKind>([
  'independent_application',
  'independent_delayed_check',
  'retained_check',
  'retained_transfer',
])

const FORMATIVE_ASSESSMENT_KINDS = new Set<MasteryLadderAssessmentKind>([
  'formative',
  'practice',
  'guided_application',
])

function compareStringsBinary(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function canonicalEventTimeMs(event: MasteryLadderEventInput): number {
  return event.kind === 'assessment_result' ? event.acceptedAtUtcMs : event.occurredAtUtcMs
}

function compareMasteryLadderEvents(left: MasteryLadderEventInput, right: MasteryLadderEventInput): number {
  const timeDelta = canonicalEventTimeMs(left) - canonicalEventTimeMs(right)
  if (timeDelta !== 0) return timeDelta
  const sequenceDelta = left.sequence - right.sequence
  if (sequenceDelta !== 0) return sequenceDelta
  return compareStringsBinary(left.eventId, right.eventId)
}

const SCORING_STATUS_RANK: Readonly<Record<MasteryLadderAssessmentResultEvent['scoringStatus'], number>> = Object.freeze({
  pending: 0,
  failed: 1,
  scored: 2,
})

function deduplicateMasteryLadderEvents(
  events: readonly MasteryLadderEventInput[],
): MasteryLadderEventInput[] {
  const sorted = [...events].sort(compareMasteryLadderEvents)
  const submissionWinner = new Map<string, MasteryLadderEventInput>()
  const otherEvents: MasteryLadderEventInput[] = []

  for (const event of sorted) {
    if (event.kind === 'practice_response' || event.kind === 'assessment_result') {
      const existing = submissionWinner.get(event.submissionId)
      if (!existing) {
        submissionWinner.set(event.submissionId, event)
        continue
      }
      if (existing.kind === 'assessment_result' && event.kind === 'assessment_result') {
        // Rank scored > failed > pending so a stale pending event never overrides a terminal result.
        if (SCORING_STATUS_RANK[event.scoringStatus] > SCORING_STATUS_RANK[existing.scoringStatus]) {
          submissionWinner.set(event.submissionId, event)
        }
      }
      continue
    }
    otherEvents.push(event)
  }

  const seenAttemptIds = new Set<string>()
  const combined: MasteryLadderEventInput[] = [...otherEvents]
  for (const event of submissionWinner.values()) {
    if (event.kind === 'assessment_result' && event.attemptId !== undefined) {
      if (seenAttemptIds.has(event.attemptId)) continue
      seenAttemptIds.add(event.attemptId)
    }
    combined.push(event)
  }

  return combined.sort(compareMasteryLadderEvents)
}

function hasInvalidatedEvidenceRef(
  refs: readonly string[] | undefined,
  invalidatedSet: ReadonlySet<string>,
): boolean {
  if (!refs || invalidatedSet.size === 0) return false
  return refs.some(ref => invalidatedSet.has(ref))
}

function hasElapsedTeachingGap(
  lastTeachingOrHelpAtUtcMs: number | undefined,
  grantedAtUtcMs: number,
  acceptedAtUtcMs: number,
): boolean {
  if (lastTeachingOrHelpAtUtcMs === undefined) return true
  return grantedAtUtcMs - lastTeachingOrHelpAtUtcMs >= LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
    && acceptedAtUtcMs - lastTeachingOrHelpAtUtcMs >= LEARN_V2_MASTERY_LADDER_LIMITS.teachingGapMs
}

function evaluateAssessmentResultOutcome(
  event: MasteryLadderAssessmentResultEvent,
  fallbackContract: LearnV2AssessmentContractV2 | undefined,
): { ok: true, passed: boolean, missingEssentialCount: number } | { ok: false, reasonCode: string } {
  const contract = event.scoringMode === 'deterministic'
    ? undefined
    : (event.contract ?? fallbackContract)
  if (contract !== undefined) {
    if (event.criterionResults !== undefined) {
      try {
        const result = evaluateLearnV2AssessmentV2Pass({
          contract,
          criterionResults: event.criterionResults,
          ...(event.scorePercent !== undefined ? { scorePercent: event.scorePercent } : {}),
        })
        return {
          ok: true,
          passed: result.passed,
          missingEssentialCount: result.missingEssentialCriterionKeys.length,
        }
      }
      catch {
        return { ok: false, reasonCode: 'criterion_results_invalid' }
      }
    }
    if (event.awardedCriterionKeys !== undefined && event.scorePercent !== undefined) {
      try {
        const result = evaluateLearnV2AssessmentV2Pass({
          contract,
          scorePercent: event.scorePercent,
          awardedCriterionKeys: event.awardedCriterionKeys,
        })
        return {
          ok: true,
          passed: result.passed,
          missingEssentialCount: result.missingEssentialCriterionKeys.length,
        }
      }
      catch {
        return { ok: false, reasonCode: 'criterion_results_invalid' }
      }
    }
    return { ok: false, reasonCode: 'criterion_results_missing' }
  }

  if (typeof event.scorePercent !== 'number' || !Number.isFinite(event.scorePercent)) {
    return { ok: false, reasonCode: 'score_missing' }
  }
  if (event.scorePercent < 0 || event.scorePercent > 100) {
    return { ok: false, reasonCode: 'score_invalid' }
  }
  const meetsScore = event.scorePercent >= LEARN_V2_MASTERY_LADDER_LIMITS.passingScorePercent
  const passed = event.passed === undefined ? meetsScore : (event.passed && meetsScore)
  return { ok: true, passed, missingEssentialCount: 0 }
}

/**
 * Pure deterministic Mastery Ladder transition & replay engine for
 * `learn-v2.mastery-ladder-transition.v1` and `learn-v2.mastery-ladder-threshold.v1` (#476).
 *
 * Replays canonical accepted events in server acceptance order with deterministic
 * sequence tie-break so out-of-order score commits and evidence-loss recomputations
 * converge to identical state.
 */
export function evaluateMasteryLadderV1(
  input: EvaluateMasteryLadderInput,
): EvaluateMasteryLadderResult {
  const invalidatedSources = new Set(input.invalidatedSourceSnapshotIds ?? [])
  const invalidatedExcerpts = new Set(input.invalidatedSourceExcerptIds ?? [])
  const invalidatedCases = new Set(input.invalidatedCaseIds ?? [])
  const invalidatedSubmissions = new Set(input.invalidatedSubmissionIds ?? [])
  const invalidatedAttempts = new Set(input.invalidatedAttemptIds ?? [])
  const invalidatedOpportunities = new Set(input.invalidatedOpportunityIds ?? [])

  const orderedEvents = deduplicateMasteryLadderEvents(input.events)

  let rung: LearnMasteryLadderRung = 'unseen'
  let proofSequenceEpoch = 0
  let practisingEvidenceSubmissionId: string | undefined
  let practisingAtUtcMs: number | undefined
  let independentBasis: MasteryLadderProofRef[] = []
  let independentAttainedAtUtcMs: number | undefined
  let retainedBasis: MasteryLadderProofRef[] = []
  let retainedAttainedAtUtcMs: number | undefined
  let lastVerifiedResultAtUtcMs: number | undefined
  let lastTeachingOrHelpAtUtcMs: number | undefined
  let revokedAtUtcMs: number | undefined

  const seenCaseIds = new Set<string>()
  const excludedEventIds: string[] = []
  const decisions: MasteryLadderDecisionTrace[] = []
  let hasPendingScoring = false
  let hadEvidenceInvalidation = false

  const isLive = (current: LearnMasteryLadderRung) => current === 'independent' || current === 'retained'

  const pushDecision = (
    event: MasteryLadderEventInput,
    rungBefore: LearnMasteryLadderRung,
    decisionKind: LearnMasteryLadderDecisionKind,
    reasonCode: string,
    extra?: Partial<Pick<MasteryLadderDecisionTrace, 'submissionId' | 'attemptId' | 'caseId' | 'assessmentOpportunityId' | 'acceptedAtUtcMs' | 'scoreCommittedAtUtcMs'>>,
  ) => {
    decisions.push(Object.freeze({
      eventId: event.eventId,
      sequence: event.sequence,
      proofSequenceEpoch,
      decisionKind,
      rungBefore,
      rungAfter: rung,
      liveReadinessAfter: isLive(rung),
      reasonCode,
      ...extra,
    }))
  }

  for (const event of orderedEvents) {
    const rungBefore = rung
    const origin = event.origin ?? 'phase_e'
    if (origin !== 'phase_e') {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'non_phase_e_origin')
      continue
    }
    if (event.inScope === false) {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'out_of_scope')
      continue
    }

    if (event.kind === 'non_qualifying_signal') {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', `non_qualifying_${event.signalKind}`)
      continue
    }

    if (event.kind === 'teaching_or_help') {
      if (event.evidenceInvalidated) {
        hadEvidenceInvalidation = true
        excludedEventIds.push(event.eventId)
        pushDecision(event, rungBefore, 'evidence_recomputed', 'evidence_invalidated')
        continue
      }
      if (event.substantive !== false) {
        lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
          ? event.occurredAtUtcMs
          : Math.max(lastTeachingOrHelpAtUtcMs, event.occurredAtUtcMs)
      }
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'teaching_or_help_recorded', {
        acceptedAtUtcMs: event.occurredAtUtcMs,
      })
      continue
    }

    if (event.kind === 'practice_response') {
      const invalidated = event.evidenceInvalidated === true
        || invalidatedSubmissions.has(event.submissionId)
        || hasInvalidatedEvidenceRef(event.sourceSnapshotIds, invalidatedSources)
        || hasInvalidatedEvidenceRef(event.sourceExcerptIds, invalidatedExcerpts)
      if (invalidated) {
        hadEvidenceInvalidation = true
        excludedEventIds.push(event.eventId)
        pushDecision(event, rungBefore, 'evidence_recomputed', 'evidence_invalidated', {
          submissionId: event.submissionId,
          acceptedAtUtcMs: event.occurredAtUtcMs,
        })
        continue
      }
      if (!event.accepted || !event.substantive || !QUALIFYING_PRACTICE_ACTIVITY_KINDS.has(event.activityKind)) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'non_qualifying_practice_signal', {
          submissionId: event.submissionId,
          acceptedAtUtcMs: event.occurredAtUtcMs,
        })
        continue
      }
      lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
        ? event.occurredAtUtcMs
        : Math.max(lastTeachingOrHelpAtUtcMs, event.occurredAtUtcMs)
      if (practisingEvidenceSubmissionId === undefined) {
        practisingEvidenceSubmissionId = event.submissionId
        practisingAtUtcMs = event.occurredAtUtcMs
      }
      if (rung === 'unseen') {
        rung = 'practising'
        pushDecision(event, rungBefore, 'practising_recorded', 'substantive_practice_accepted', {
          submissionId: event.submissionId,
          acceptedAtUtcMs: event.occurredAtUtcMs,
        })
      }
      else {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'practice_recorded_rung_preserved', {
          submissionId: event.submissionId,
          acceptedAtUtcMs: event.occurredAtUtcMs,
        })
      }
      continue
    }

    // event.kind === 'assessment_result'
    const commonMeta = {
      submissionId: event.submissionId,
      ...(event.attemptId !== undefined ? { attemptId: event.attemptId } : {}),
      caseId: event.caseId,
      ...(event.assessmentOpportunityId !== undefined ? { assessmentOpportunityId: event.assessmentOpportunityId } : {}),
      acceptedAtUtcMs: event.acceptedAtUtcMs,
      ...(event.scoreCommittedAtUtcMs !== undefined ? { scoreCommittedAtUtcMs: event.scoreCommittedAtUtcMs } : {}),
    }

    // Raw body purge alone leaves verifiable proof intact when permitted verdict and pins suffice.
    const invalidated = event.evidenceInvalidated === true
      || !event.verdictValid
      || invalidatedSubmissions.has(event.submissionId)
      || (event.attemptId !== undefined && invalidatedAttempts.has(event.attemptId))
      || invalidatedCases.has(event.caseId)
      || (event.assessmentOpportunityId !== undefined && invalidatedOpportunities.has(event.assessmentOpportunityId))
      || hasInvalidatedEvidenceRef(event.sourceSnapshotIds, invalidatedSources)
      || hasInvalidatedEvidenceRef(event.sourceExcerptIds, invalidatedExcerpts)
    if (invalidated) {
      hadEvidenceInvalidation = true
      excludedEventIds.push(event.eventId)
      pushDecision(event, rungBefore, 'evidence_recomputed', 'evidence_invalidated', commonMeta)
      continue
    }

    if (event.scoringStatus === 'pending') {
      seenCaseIds.add(event.caseId)
      if (FORMATIVE_ASSESSMENT_KINDS.has(event.assessmentKind) || event.assistance === 'assisted') {
        lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
          ? event.acceptedAtUtcMs
          : Math.max(lastTeachingOrHelpAtUtcMs, event.acceptedAtUtcMs)
      }
      else if (MASTERY_GRADE_ASSESSMENT_KINDS.has(event.assessmentKind) && event.assistance === 'unassisted') {
        hasPendingScoring = true
      }
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'scoring_pending', commonMeta)
      continue
    }
    if (event.scoringStatus === 'failed') {
      seenCaseIds.add(event.caseId)
      if (FORMATIVE_ASSESSMENT_KINDS.has(event.assessmentKind) || event.assistance === 'assisted') {
        lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
          ? event.acceptedAtUtcMs
          : Math.max(lastTeachingOrHelpAtUtcMs, event.acceptedAtUtcMs)
      }
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'scoring_failed', commonMeta)
      continue
    }

    if (FORMATIVE_ASSESSMENT_KINDS.has(event.assessmentKind)) {
      seenCaseIds.add(event.caseId)
      lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
        ? event.acceptedAtUtcMs
        : Math.max(lastTeachingOrHelpAtUtcMs, event.acceptedAtUtcMs)
      if (practisingEvidenceSubmissionId === undefined) {
        practisingEvidenceSubmissionId = event.submissionId
        practisingAtUtcMs = event.acceptedAtUtcMs
      }
      if (rung === 'unseen') {
        rung = 'practising'
        pushDecision(event, rungBefore, 'practising_recorded', 'formative_response_practising', commonMeta)
      }
      else {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'formative_or_guided_non_qualifying', commonMeta)
      }
      continue
    }

    if (!MASTERY_GRADE_ASSESSMENT_KINDS.has(event.assessmentKind)) {
      seenCaseIds.add(event.caseId)
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'non_qualifying_assessment_kind', commonMeta)
      continue
    }

    if (event.assistance === 'unknown') {
      seenCaseIds.add(event.caseId)
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'unknown_assistance', commonMeta)
      continue
    }
    if (event.assistance === 'assisted') {
      seenCaseIds.add(event.caseId)
      lastTeachingOrHelpAtUtcMs = lastTeachingOrHelpAtUtcMs === undefined
        ? event.acceptedAtUtcMs
        : Math.max(lastTeachingOrHelpAtUtcMs, event.acceptedAtUtcMs)
      if (practisingEvidenceSubmissionId === undefined) {
        practisingEvidenceSubmissionId = event.submissionId
        practisingAtUtcMs = event.acceptedAtUtcMs
      }
      if (rung === 'unseen') {
        rung = 'practising'
        pushDecision(event, rungBefore, 'practising_recorded', 'assisted_application_practising', commonMeta)
      }
      else {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'assisted_non_qualifying', commonMeta)
      }
      continue
    }

    if (!event.t0Backed) {
      seenCaseIds.add(event.caseId)
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'missing_t0_evidence', commonMeta)
      continue
    }

    if (event.caseNovelty === 'unknown') {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'unknown_novelty', commonMeta)
      continue
    }
    if (event.caseNovelty === 'seen' || seenCaseIds.has(event.caseId)) {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'case_not_distinct_or_unseen', commonMeta)
      continue
    }

    if (event.attemptId === undefined) {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', 'attempt_id_missing', commonMeta)
      continue
    }

    const evaluation = evaluateAssessmentResultOutcome(event, input.assessmentContract)
    if (!evaluation.ok) {
      pushDecision(event, rungBefore, 'non_qualifying_preserved', evaluation.reasonCode, commonMeta)
      continue
    }

    seenCaseIds.add(event.caseId)
    lastVerifiedResultAtUtcMs = event.acceptedAtUtcMs

    if (!evaluation.passed) {
      // Atomic revocation: any valid unassisted mastery-grade failure in scope clears live readiness,
      // projects needs_review, and requires 3 fresh Independent + 3 fresh Retained passes.
      proofSequenceEpoch += 1
      rung = 'needs_review'
      independentBasis = []
      independentAttainedAtUtcMs = undefined
      retainedBasis = []
      retainedAttainedAtUtcMs = undefined
      revokedAtUtcMs = event.acceptedAtUtcMs
      pushDecision(
        event,
        rungBefore,
        'revoked_needs_review',
        evaluation.missingEssentialCount > 0 ? 'essential_criterion_missed_revocation' : 'mastery_failure_revocation',
        commonMeta,
      )
      continue
    }

    const proofRef: MasteryLadderProofRef = Object.freeze({
      submissionId: event.submissionId,
      attemptId: event.attemptId,
      caseId: event.caseId,
      acceptedAtUtcMs: event.acceptedAtUtcMs,
      scoreCommittedAtUtcMs: event.scoreCommittedAtUtcMs ?? event.acceptedAtUtcMs,
      sequence: event.sequence,
    })

    if (practisingEvidenceSubmissionId === undefined) {
      practisingEvidenceSubmissionId = event.submissionId
      practisingAtUtcMs = event.acceptedAtUtcMs
    }

    if (rung === 'unseen' || rung === 'practising' || rung === 'needs_review') {
      if (independentBasis.length < 2) {
        independentBasis.push(proofRef)
        if (rung === 'unseen') {
          rung = 'practising'
        }
        pushDecision(
          event,
          rungBefore,
          'independent_pass_recorded',
          independentBasis.length === 1 ? 'independent_pass_1' : 'independent_pass_2',
          commonMeta,
        )
        continue
      }

      // 3rd Independent pass requires a separately delivered test-only check granted & accepted
      // >= 24 elapsed UTC hours after the 2nd pass AND >= 24 elapsed UTC hours after the latest
      // substantive teaching, practice, or solution-bearing help/feedback.
      if (!event.separatelyDeliveredTestOnly) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'independent_third_pass_requires_test_only', commonMeta)
        continue
      }
      if (
        event.grantedAtUtcMs === undefined
        || !Number.isFinite(event.grantedAtUtcMs)
        || event.grantedAtUtcMs > event.acceptedAtUtcMs
      ) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'grant_timestamp_missing', commonMeta)
        continue
      }
      const secondPassAt = independentBasis[1]!.acceptedAtUtcMs
      if (
        event.grantedAtUtcMs - secondPassAt < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs
        || event.acceptedAtUtcMs - secondPassAt < LEARN_V2_MASTERY_LADDER_LIMITS.independentDelayMs
      ) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'independent_delay_not_met', commonMeta)
        continue
      }
      if (!hasElapsedTeachingGap(lastTeachingOrHelpAtUtcMs, event.grantedAtUtcMs, event.acceptedAtUtcMs)) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'teaching_gap_not_met', commonMeta)
        continue
      }

      independentBasis.push(proofRef)
      rung = 'independent'
      independentAttainedAtUtcMs = event.acceptedAtUtcMs
      pushDecision(event, rungBefore, 'independent_attained', 'independent_attained', commonMeta)
      continue
    }

    if (rung === 'independent') {
      if (!event.separatelyDeliveredTestOnly) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_requires_test_only', commonMeta)
        continue
      }
      if (
        event.grantedAtUtcMs === undefined
        || !Number.isFinite(event.grantedAtUtcMs)
        || event.grantedAtUtcMs > event.acceptedAtUtcMs
      ) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'grant_timestamp_missing', commonMeta)
        continue
      }
      if (!hasElapsedTeachingGap(lastTeachingOrHelpAtUtcMs, event.grantedAtUtcMs, event.acceptedAtUtcMs)) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'teaching_gap_not_met', commonMeta)
        continue
      }

      if (retainedBasis.length === 0) {
        const anchorAt = independentAttainedAtUtcMs!
        if (
          event.grantedAtUtcMs - anchorAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
          || event.acceptedAtUtcMs - anchorAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        ) {
          pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_first_pass_delay_not_met', commonMeta)
          continue
        }
        retainedBasis.push(proofRef)
        pushDecision(event, rungBefore, 'retained_pass_recorded', 'retained_pass_1', commonMeta)
        continue
      }

      if (retainedBasis.length === 1) {
        const priorRetainedAt = retainedBasis[0]!.acceptedAtUtcMs
        if (
          event.grantedAtUtcMs - priorRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
          || event.acceptedAtUtcMs - priorRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        ) {
          pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_step_gap_not_met', commonMeta)
          continue
        }
        retainedBasis.push(proofRef)
        pushDecision(event, rungBefore, 'retained_pass_recorded', 'retained_pass_2', commonMeta)
        continue
      }

      const firstRetainedAt = retainedBasis[0]!.acceptedAtUtcMs
      const secondRetainedAt = retainedBasis[1]!.acceptedAtUtcMs
      if (
        event.grantedAtUtcMs - secondRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
        || event.acceptedAtUtcMs - secondRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedStepMinGapMs
      ) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_step_gap_not_met', commonMeta)
        continue
      }
      if (
        event.grantedAtUtcMs - firstRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs
        || event.acceptedAtUtcMs - firstRetainedAt < LEARN_V2_MASTERY_LADDER_LIMITS.retainedTotalSpanMinMs
      ) {
        pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_total_span_not_met', commonMeta)
        continue
      }

      retainedBasis.push(proofRef)
      rung = 'retained'
      retainedAttainedAtUtcMs = event.acceptedAtUtcMs
      pushDecision(event, rungBefore, 'retained_attained', 'retained_attained', commonMeta)
      continue
    }

    // Already retained: preserve retained rung on additional valid passes.
    pushDecision(event, rungBefore, 'non_qualifying_preserved', 'retained_already_attained', commonMeta)
  }

  const liveReadiness = isLive(rung)
  let evidenceAvailability: LearnMasteryLadderAvailability = 'available'
  let availabilityReasonCode: string | undefined
  if (hasPendingScoring) {
    evidenceAvailability = 'reconciliation_pending'
    availabilityReasonCode = 'scoring_pending'
  }
  else if (hadEvidenceInvalidation && !liveReadiness) {
    evidenceAvailability = 'evidence_unavailable'
    availabilityReasonCode = 'evidence_invalidated'
  }
  else if (hadEvidenceInvalidation) {
    availabilityReasonCode = 'evidence_recomputed'
  }

  return Object.freeze({
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rung,
    liveReadiness,
    evidenceAvailability,
    ...(availabilityReasonCode !== undefined ? { availabilityReasonCode } : {}),
    proofSequenceEpoch,
    ...(practisingEvidenceSubmissionId !== undefined ? { practisingEvidenceSubmissionId } : {}),
    ...(practisingAtUtcMs !== undefined ? { practisingAtUtcMs } : {}),
    independentBasis: Object.freeze(independentBasis),
    ...(independentAttainedAtUtcMs !== undefined ? { independentAttainedAtUtcMs } : {}),
    retainedBasis: Object.freeze(retainedBasis),
    ...(retainedAttainedAtUtcMs !== undefined ? { retainedAttainedAtUtcMs } : {}),
    ...(lastVerifiedResultAtUtcMs !== undefined ? { lastVerifiedResultAtUtcMs } : {}),
    ...(lastTeachingOrHelpAtUtcMs !== undefined ? { lastTeachingOrHelpAtUtcMs } : {}),
    ...(revokedAtUtcMs !== undefined ? { revokedAtUtcMs } : {}),
    excludedEventIds: Object.freeze(excludedEventIds),
    decisions: Object.freeze(decisions),
  })
}
