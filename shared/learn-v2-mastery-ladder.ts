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
