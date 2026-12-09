import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
} from './learn-phase-e-capabilities'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import {
  learnDigestSchema,
  learnIdSchema,
  learnTimestampSchema,
  learnTimezoneSchema,
  learnVersionSchema,
} from './learn-v2-responses'

export { LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION }

export const LEARN_REVIEW_CLOCK_LIBRARY_PIN = 'ts-fsrs@6.0.0' as const
export const LEARN_REVIEW_CLOCK_ALGORITHM = 'FSRS-7' as const
export const LEARN_REVIEW_CLOCK_FSRS7_WEIGHT_COUNT = 34 as const

export const LEARN_REVIEW_CLOCK_CONFIG = Object.freeze({
  desiredRetention: 0.9,
  maximumInterval: 36500,
  enableFuzz: false,
  fractionalDays: true,
  enableShortTerm: false,
  learningSteps: Object.freeze([] as const),
  relearningSteps: Object.freeze([] as const),
  graduatingInterval: 1,
  allowModelOverride: true,
} as const)

export const LEARN_REVIEW_CLOCK_STORAGE_LIMITS = Object.freeze({
  cleanupBatchSize: LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  maxReplayEventsPerBatch: 128,
  maxDueCandidatesPerLane: 100,
} as const)

export const LEARN_REVIEW_CLOCK_STREAMS = Object.freeze(['self_rated_recall', 'concept_assessment'] as const)
export const LEARN_REVIEW_CLOCK_ENGINES = Object.freeze(['sm2', 'fsrs7'] as const)
export const LEARN_REVIEW_CLOCK_GRADES = Object.freeze([1, 2, 3, 4] as const)
export const LEARN_REVIEW_CLOCK_LEGACY_QUALITIES = Object.freeze([0, 3, 4, 5] as const)
export const LEARN_REVIEW_CLOCK_STATES = Object.freeze(['new', 'learning', 'review', 'relearning'] as const)
export const LEARN_REVIEW_CLOCK_SCHEDULE_STATUSES = Object.freeze(['new', 'scheduled', 'suspended', 'retracted'] as const)
export const LEARN_REVIEW_CLOCK_TIME_BASES = Object.freeze([
  'sealed_server_accepted_at',
  'server_received_self_rating',
] as const)
export const LEARN_REVIEW_CLOCK_TARGET_KINDS = Object.freeze(['review_item', 'concept_capability'] as const)
export const LEARN_REVIEW_CLOCK_EVENT_STATUSES = Object.freeze(['applied', 'retracted', 'superseded'] as const)

// Convex validators
export const learnReviewClockStreamValidator = v.union(
  v.literal('self_rated_recall'),
  v.literal('concept_assessment'),
)
export const learnReviewClockEngineValidator = v.union(
  v.literal('sm2'),
  v.literal('fsrs7'),
)
export const learnReviewClockGradeValidator = v.union(
  v.literal(1),
  v.literal(2),
  v.literal(3),
  v.literal(4),
)
export const learnReviewClockStateValidator = v.union(
  v.literal('new'),
  v.literal('learning'),
  v.literal('review'),
  v.literal('relearning'),
)
export const learnReviewClockScheduleStatusValidator = v.union(
  v.literal('new'),
  v.literal('scheduled'),
  v.literal('suspended'),
  v.literal('retracted'),
)
export const learnReviewClockTimeBasisValidator = v.union(
  v.literal('sealed_server_accepted_at'),
  v.literal('server_received_self_rating'),
)
export const learnReviewClockTargetKindValidator = v.union(
  v.literal('review_item'),
  v.literal('concept_capability'),
)
export const learnReviewClockEventStatusValidator = v.union(
  v.literal('applied'),
  v.literal('retracted'),
  v.literal('superseded'),
)

export type LearnReviewClockStream = Infer<typeof learnReviewClockStreamValidator>
export type LearnReviewClockEngine = Infer<typeof learnReviewClockEngineValidator>
export type LearnReviewClockGrade = Infer<typeof learnReviewClockGradeValidator>
export type LearnReviewClockState = Infer<typeof learnReviewClockStateValidator>
export type LearnReviewClockScheduleStatus = Infer<typeof learnReviewClockScheduleStatusValidator>
export type LearnReviewClockTimeBasis = Infer<typeof learnReviewClockTimeBasisValidator>
export type LearnReviewClockTargetKind = Infer<typeof learnReviewClockTargetKindValidator>

// Strict Zod schemas
export const learnReviewClockStreamSchema = z.enum(LEARN_REVIEW_CLOCK_STREAMS)
export const learnReviewClockEngineSchema = z.enum(LEARN_REVIEW_CLOCK_ENGINES)
export const learnReviewClockGradeSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
export const learnReviewClockLegacyQualitySchema = z.union([z.literal(0), z.literal(3), z.literal(4), z.literal(5)])
export const learnReviewClockStateSchema = z.enum(LEARN_REVIEW_CLOCK_STATES)
export const learnReviewClockScheduleStatusSchema = z.enum(LEARN_REVIEW_CLOCK_SCHEDULE_STATUSES)
export const learnReviewClockTimeBasisSchema = z.enum(LEARN_REVIEW_CLOCK_TIME_BASES)
export const learnReviewClockTargetKindSchema = z.enum(LEARN_REVIEW_CLOCK_TARGET_KINDS)

export const learnReviewClockPolicySchema = z.strictObject({
  policyVersion: z.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  libraryPin: z.literal(LEARN_REVIEW_CLOCK_LIBRARY_PIN),
  algorithm: z.literal(LEARN_REVIEW_CLOCK_ALGORITHM),
  weightsVersion: learnVersionSchema,
  weights: z.array(z.number().finite()).length(LEARN_REVIEW_CLOCK_FSRS7_WEIGHT_COUNT),
  weightsDigest: learnDigestSchema,
  ratingAdapterVersion: learnVersionSchema,
  timePolicyVersion: learnVersionSchema,
  desiredRetention: z.literal(LEARN_REVIEW_CLOCK_CONFIG.desiredRetention),
  maximumInterval: z.literal(LEARN_REVIEW_CLOCK_CONFIG.maximumInterval),
  enableFuzz: z.literal(false),
  fractionalDays: z.literal(true),
  enableShortTerm: z.literal(false),
  learningSteps: z.array(z.never()).length(0),
  relearningSteps: z.array(z.never()).length(0),
  graduatingInterval: z.literal(1),
  allowModelOverride: z.literal(true),
}).readonly()

export type LearnReviewClockPolicyContract = z.output<typeof learnReviewClockPolicySchema>

export const learnReviewClockMemorySnapshotSchema = z.strictObject({
  stability: z.number().finite().nonnegative().nullable(),
  stabilityFast: z.number().finite().nonnegative().nullable(),
  difficulty: z.number().finite().nonnegative().nullable(),
  state: learnReviewClockStateSchema,
  scheduleStatus: learnReviewClockScheduleStatusSchema,
  lastReviewAtUtcMs: learnTimestampSchema.nullable(),
  dueAtUtcMs: learnTimestampSchema.nullable(),
  reps: z.number().int().nonnegative(),
  lapses: z.number().int().nonnegative(),
  scheduledDays: z.number().finite().nonnegative(),
  step: z.number().int().nonnegative().nullable(),
}).readonly()

export type LearnReviewClockMemorySnapshot = z.output<typeof learnReviewClockMemorySnapshotSchema>

export type LegacyReviewQualityMapping = Readonly<{
  originalQuality: 0 | 3 | 4 | 5
  grade: LearnReviewClockGrade
  ratingLabel: 'again' | 'hard' | 'good' | 'easy'
  evidenceKind: 'self_rated_recall'
}>

const LEGACY_QUALITY_MAP: Record<0 | 3 | 4 | 5, LegacyReviewQualityMapping> = Object.freeze({
  0: Object.freeze({ originalQuality: 0, grade: 1, ratingLabel: 'again', evidenceKind: 'self_rated_recall' }),
  3: Object.freeze({ originalQuality: 3, grade: 2, ratingLabel: 'hard', evidenceKind: 'self_rated_recall' }),
  4: Object.freeze({ originalQuality: 4, grade: 3, ratingLabel: 'good', evidenceKind: 'self_rated_recall' }),
  5: Object.freeze({ originalQuality: 5, grade: 4, ratingLabel: 'easy', evidenceKind: 'self_rated_recall' }),
})

/**
 * Explicit #475 flashcard/course self-rating adapter: `0 -> 1, 3 -> 2, 4 -> 3, 5 -> 4`.
 * Produces a `self_rated_recall` observation only (zero concept Knowledge or mastery credit).
 */
export function mapLegacyReviewQuality(quality: unknown): LegacyReviewQualityMapping {
  const parsed = learnReviewClockLegacyQualitySchema.parse(quality)
  return LEGACY_QUALITY_MAP[parsed]
}

export const learnConceptClockEvidenceInputSchema = z.strictObject({
  prospectivePhaseE: z.boolean(),
  outcome: z.enum(['pass', 'fail', 'pending', 'technical_failure', 'invalid']),
  assessmentKind: z.enum([
    'independent_application',
    'transfer',
    'delayed_transfer',
    'calibration',
    'formative',
    'practice',
    'self_rating',
  ]),
  t0SourceBound: z.boolean(),
  serverScored: z.boolean(),
  unassisted: z.union([z.boolean(), z.literal('unknown')]),
  caseNoveltyKnownClean: z.union([z.boolean(), z.literal('unknown')]),
  repeatedCasePractice: z.boolean().default(false),
  approvedExactMapping: z.boolean(),
  sealedAcceptedAtUtcMs: learnTimestampSchema.nullable(),
  timezone: learnTimezoneSchema.optional(),
})

export type LearnConceptClockEvidenceInput = z.input<typeof learnConceptClockEvidenceInputSchema>

export type LearnConceptClockQualificationResult =
  | {
    readonly eligible: true
    readonly grade: 1 | 3
    readonly evidenceKind: 'concept_assessment'
    readonly timeBasis: 'sealed_server_accepted_at'
    readonly performedAtUtcMs: number
  }
  | {
    readonly eligible: false
    readonly reasonCode: string
  }

/**
 * Explicit #475 prospective concept-assessment adapter: `pass -> Good(3)`, `fail -> Again(1)`.
 * Advisory scheduling signal only; never awards mastery or alters Phase C measurement windows.
 */
export function qualifyConceptClockEvidence(
  input: LearnConceptClockEvidenceInput,
): LearnConceptClockQualificationResult {
  const parsed = learnConceptClockEvidenceInputSchema.parse(input)
  if (!parsed.prospectivePhaseE) return { eligible: false, reasonCode: 'not_prospective_phase_e' }
  if (parsed.assessmentKind === 'calibration'
    || parsed.assessmentKind === 'formative'
    || parsed.assessmentKind === 'practice'
    || parsed.assessmentKind === 'self_rating') {
    return { eligible: false, reasonCode: `excluded_assessment_kind_${parsed.assessmentKind}` }
  }
  if (parsed.repeatedCasePractice) return { eligible: false, reasonCode: 'repeated_case_excluded' }
  if (!parsed.approvedExactMapping) return { eligible: false, reasonCode: 'unapproved_concept_mapping' }
  if (!parsed.t0SourceBound) return { eligible: false, reasonCode: 'missing_t0_support' }
  if (!parsed.serverScored) return { eligible: false, reasonCode: 'not_server_scored' }
  if (parsed.unassisted !== true) {
    return { eligible: false, reasonCode: parsed.unassisted === 'unknown' ? 'assistance_unknown' : 'assisted_excluded' }
  }
  if (parsed.caseNoveltyKnownClean !== true) {
    return { eligible: false, reasonCode: parsed.caseNoveltyKnownClean === 'unknown' ? 'case_novelty_unknown' : 'case_not_clean' }
  }
  if (parsed.sealedAcceptedAtUtcMs === null) {
    return { eligible: false, reasonCode: 'missing_sealed_accepted_at' }
  }
  if (parsed.outcome !== 'pass' && parsed.outcome !== 'fail') {
    return { eligible: false, reasonCode: `non_qualifying_outcome_${parsed.outcome}` }
  }
  return {
    eligible: true,
    grade: parsed.outcome === 'pass' ? 3 : 1,
    evidenceKind: 'concept_assessment',
    timeBasis: 'sealed_server_accepted_at',
    performedAtUtcMs: parsed.sealedAcceptedAtUtcMs,
  }
}

// Convex validators for memory snapshot & table fields (strictly zero v.any())
export const learnReviewClockSnapshotValidator = v.object({
  stability: v.union(v.number(), v.null()),
  stabilityFast: v.union(v.number(), v.null()),
  difficulty: v.union(v.number(), v.null()),
  state: learnReviewClockStateValidator,
  scheduleStatus: learnReviewClockScheduleStatusValidator,
  lastReviewAtUtcMs: v.union(v.number(), v.null()),
  dueAtUtcMs: v.union(v.number(), v.null()),
  reps: v.number(),
  lapses: v.number(),
  scheduledDays: v.number(),
  step: v.union(v.number(), v.null()),
})

export const learnReviewClockPolicyFields = {
  userId: v.string(),
  policyKey: v.string(),
  policyVersion: v.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  libraryPin: v.literal(LEARN_REVIEW_CLOCK_LIBRARY_PIN),
  algorithm: v.literal(LEARN_REVIEW_CLOCK_ALGORITHM),
  weightsVersion: v.string(),
  weights: v.array(v.number()),
  weightsDigest: v.string(),
  ratingAdapterVersion: v.string(),
  timePolicyVersion: v.string(),
  desiredRetention: v.number(),
  maximumInterval: v.number(),
  enableFuzz: v.boolean(),
  fractionalDays: v.boolean(),
  enableShortTerm: v.boolean(),
  learningSteps: v.array(v.string()),
  relearningSteps: v.array(v.string()),
  graduatingInterval: v.number(),
  allowModelOverride: v.boolean(),
  createdAt: v.number(),
}

export const learnReviewClockFields = {
  userId: v.string(),
  policyId: v.id('learnReviewClockPolicies'),
  policyVersion: v.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  targetKind: learnReviewClockTargetKindValidator,
  targetKey: v.string(),
  targetRevision: v.number(),
  evidenceKind: learnReviewClockStreamValidator,
  reviewItemId: v.optional(v.id('reviewItems')),
  conceptId: v.optional(v.id('learnConcepts')),
  capabilityId: v.optional(v.id('learnConceptCapabilities')),
  clockRevision: v.number(),
  resetEpoch: v.number(),
  initializationProvenance: v.union(
    v.literal('prospective_new'),
    v.literal('reset_boundary'),
    v.literal('replayed_complete_history'),
  ),
  pinnedTimezone: v.string(),
  stability: v.union(v.number(), v.null()),
  stabilityFast: v.union(v.number(), v.null()),
  difficulty: v.union(v.number(), v.null()),
  state: learnReviewClockStateValidator,
  scheduleStatus: learnReviewClockScheduleStatusValidator,
  lastReviewAtUtcMs: v.union(v.number(), v.null()),
  dueAtUtcMs: v.union(v.number(), v.null()),
  projectedDueLocalDate: v.optional(v.string()),
  reps: v.number(),
  lapses: v.number(),
  scheduledDays: v.number(),
  step: v.union(v.number(), v.null()),
  lastEventSequence: v.number(),
  lastCanonicalEvidenceKey: v.optional(v.string()),
  lastReplayedAtUtcMs: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnReviewClockEventFields = {
  userId: v.string(),
  clockId: v.id('learnReviewClocks'),
  policyId: v.id('learnReviewClockPolicies'),
  policyVersion: v.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  evidenceKind: learnReviewClockStreamValidator,
  sequence: v.number(),
  status: learnReviewClockEventStatusValidator,
  canonicalEvidenceKey: v.string(),
  reviewItemId: v.optional(v.id('reviewItems')),
  submissionId: v.optional(v.id('learnResponses')),
  attemptId: v.optional(v.id('masteryAttempts')),
  originalQuality: v.optional(v.number()),
  mappedGrade: learnReviewClockGradeValidator,
  timeBasis: learnReviewClockTimeBasisValidator,
  performedAtUtcMs: v.number(),
  committedAtUtcMs: v.number(),
  elapsedDays: v.number(),
  scheduledDays: v.number(),
  preSnapshot: learnReviewClockSnapshotValidator,
  postSnapshot: learnReviewClockSnapshotValidator,
  validityDigest: v.optional(v.string()),
  retractedAtUtcMs: v.optional(v.number()),
  retractionReason: v.optional(v.string()),
  createdAt: v.number(),
}

type ReviewClockStorageEntry = {
  table: string
  parentField?: string
  parentIndex?: string
  retention: 'attempt_ledger' | 'derived_projection' | 'immutable_revision'
  export: 'metadata_only'
  withheldFields: readonly string[]
  voidDeletion: 'preserve'
  accountDeletion: 'delete'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded account deletion order (batches of 8).
export const LEARN_REVIEW_CLOCK_STORAGE_MANIFEST = [
  {
    table: 'learnReviewClockEvents',
    parentField: 'clockId',
    parentIndex: 'by_userId_and_clockId_and_sequence',
    retention: 'attempt_ledger',
    export: 'metadata_only',
    withheldFields: ['validityDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'clockId', 'sequence'],
      ['userId', 'clockId', 'canonicalEvidenceKey'],
      ['userId', 'clockId', 'status', 'retractedAtUtcMs'],
      ['userId', 'evidenceKind', 'performedAtUtcMs'],
      ['userId', 'submissionId'],
      ['userId', 'reviewItemId'],
    ],
  },
  {
    table: 'learnReviewClocks',
    parentField: 'policyId',
    parentIndex: 'by_userId_and_policyId',
    retention: 'derived_projection',
    export: 'metadata_only',
    withheldFields: ['lastCanonicalEvidenceKey'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'targetKey', 'evidenceKind'],
      ['userId', 'evidenceKind', 'scheduleStatus', 'dueAtUtcMs'],
      ['userId', 'reviewItemId'],
      ['userId', 'conceptId', 'capabilityId'],
      ['userId', 'policyId'],
    ],
  },
  {
    table: 'learnReviewClockPolicies',
    retention: 'immutable_revision',
    export: 'metadata_only',
    withheldFields: ['weightsDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'policyKey'],
      ['userId', 'policyVersion', 'weightsDigest'],
    ],
  },
] as const satisfies readonly ReviewClockStorageEntry[]

export type LearnReviewClockCollection = typeof LEARN_REVIEW_CLOCK_STORAGE_MANIFEST[number]['table']
export const LEARN_REVIEW_CLOCK_COLLECTIONS: readonly LearnReviewClockCollection[] = Object.freeze(
  LEARN_REVIEW_CLOCK_STORAGE_MANIFEST.map(entry => entry.table),
)

const reviewClockCollectionSet = new Set<string>(LEARN_REVIEW_CLOCK_COLLECTIONS)
export function isLearnReviewClockCollection(value: string): value is LearnReviewClockCollection {
  return reviewClockCollectionSet.has(value)
}

export function learnReviewClockIndexName(table: LearnReviewClockCollection, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}

export const learnReviewClockTargetRefSchema = z.discriminatedUnion('targetKind', [
  z.strictObject({
    targetKind: z.literal('review_item'),
    reviewItemId: learnIdSchema<'reviewItems'>(),
  }),
  z.strictObject({
    targetKind: z.literal('concept_capability'),
    conceptId: learnIdSchema<'learnConcepts'>(),
    capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  }),
])
