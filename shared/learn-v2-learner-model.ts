import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
} from './learn-phase-e-capabilities'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import {
  learnCodeSchema,
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnSerializedBytes,
  learnTimestampSchema,
  learnVersionSchema,
} from './learn-v2-responses'

export {
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
}

export const LEARN_LEARNER_MODEL_LIMITS = Object.freeze({
  cleanupBatchSize: LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  maxKnowledgeGroups: 32,
  knowledgeWindowDays: 90,
  knowledgeFreshDays: 30,
  knowledgeMidDays: 60,
  knowledgeWeightDenominator: 3360,
  maxComponentsPerGroup: 8,
  readyMinFreshCases: 2,
  readyMinFreshWeightUnits: 5040, // 1.5 * 3360
  maxSupportObservations: 8,
  supportWindowDays: 30,
  supportActionableMinObservations: 3,
  supportActionableMinRate: 0.6,
  confidenceCalibrationMinPairs: 3,
  maxRecurringMisconceptions: 2,
  minMisconceptionOccurrences: 2,
  maxExampleInterests: 3,
  maxExampleInterestCodeUnits: 120,
  maxBriefModelContextBytes: 2048,
  maxBriefModelTargets: 2,
  offlineBootstrapReplicates: 10_000,
  offlineMinContributingLearners: 20,
} as const)

export const LEARN_KNOWLEDGE_UNCERTAINTY_STATES = Object.freeze([
  'ready',
  'sparse',
  'mixed',
  'stale',
  'unknown',
  'unavailable',
] as const)

export const LEARN_KNOWLEDGE_DIRECTIONS = Object.freeze([
  'more_passes',
  'balanced',
  'more_failures',
  'none',
] as const)

export const LEARN_SUPPORT_AVAILABILITY_STATES = Object.freeze([
  'ready',
  'sparse',
  'unknown',
  'unavailable',
] as const)

export const LEARN_EXPLICIT_PREFERENCE_KEYS = Object.freeze([
  'representation',
  'practice_style',
  'pace',
  'example_interests',
] as const)

export const LEARN_EXPLICIT_PACE_VALUES = Object.freeze([
  'shorter_steps',
  'standard',
  'more_detail',
] as const)

export const LEARN_EXPLICIT_PREFERENCE_STATES = Object.freeze([
  'active',
  'disabled',
] as const)

export const LEARN_LEARNER_MODEL_EVENT_KINDS = Object.freeze([
  'preference_set',
  'preference_disabled',
  'preference_cleared',
  'knowledge_reset',
  'support_reset',
  'model_disabled',
  'model_reenabled',
  'evidence_disputed',
  'dispute_withdrawn',
  'invalidation_epoch_advanced',
] as const)

export const LEARN_LEARNER_MODEL_DISPUTE_LAYERS = Object.freeze([
  'knowledge',
  'support',
  'both',
] as const)

export const LEARN_LEARNER_MODEL_DISPUTE_STATUSES = Object.freeze([
  'open',
  'withdrawn',
] as const)

export const LEARN_BRIEF_MODEL_CONTEXT_REASON_CODES = Object.freeze([
  'included',
  'phase_e_disabled',
  'model_disabled',
  'unmapped_target',
  'ambiguous_mapping',
  'projection_unavailable',
  'projection_stale',
  'dispute_open',
  'byte_budget_overflow',
] as const)

// Convex validators
export const learnKnowledgeUncertaintyValidator = v.union(
  v.literal('ready'),
  v.literal('sparse'),
  v.literal('mixed'),
  v.literal('stale'),
  v.literal('unknown'),
  v.literal('unavailable'),
)

export const learnKnowledgeDirectionValidator = v.union(
  v.literal('more_passes'),
  v.literal('balanced'),
  v.literal('more_failures'),
  v.literal('none'),
)

export const learnSupportAvailabilityValidator = v.union(
  v.literal('ready'),
  v.literal('sparse'),
  v.literal('unknown'),
  v.literal('unavailable'),
)

export const learnExplicitPreferenceKeyValidator = v.union(
  v.literal('representation'),
  v.literal('practice_style'),
  v.literal('pace'),
  v.literal('example_interests'),
)

export const learnExplicitPaceValidator = v.union(
  v.literal('shorter_steps'),
  v.literal('standard'),
  v.literal('more_detail'),
)

export const learnExplicitPreferenceStateValidator = v.union(
  v.literal('active'),
  v.literal('disabled'),
)

export const learnLearnerModelEventKindValidator = v.union(
  v.literal('preference_set'),
  v.literal('preference_disabled'),
  v.literal('preference_cleared'),
  v.literal('knowledge_reset'),
  v.literal('support_reset'),
  v.literal('model_disabled'),
  v.literal('model_reenabled'),
  v.literal('evidence_disputed'),
  v.literal('dispute_withdrawn'),
  v.literal('invalidation_epoch_advanced'),
)

export const learnLearnerModelDisputeLayerValidator = v.union(
  v.literal('knowledge'),
  v.literal('support'),
  v.literal('both'),
)

export const learnLearnerModelDisputeStatusValidator = v.union(
  v.literal('open'),
  v.literal('withdrawn'),
)

export const learnBriefModelContextReasonCodeValidator = v.union(
  v.literal('included'),
  v.literal('phase_e_disabled'),
  v.literal('model_disabled'),
  v.literal('unmapped_target'),
  v.literal('ambiguous_mapping'),
  v.literal('projection_unavailable'),
  v.literal('projection_stale'),
  v.literal('dispute_open'),
  v.literal('byte_budget_overflow'),
)

export type LearnKnowledgeUncertainty = Infer<typeof learnKnowledgeUncertaintyValidator>
export type LearnKnowledgeDirection = Infer<typeof learnKnowledgeDirectionValidator>
export type LearnSupportAvailability = Infer<typeof learnSupportAvailabilityValidator>
export type LearnExplicitPreferenceKey = Infer<typeof learnExplicitPreferenceKeyValidator>
export type LearnExplicitPace = Infer<typeof learnExplicitPaceValidator>
export type LearnExplicitPreferenceState = Infer<typeof learnExplicitPreferenceStateValidator>
export type LearnBriefModelContextReasonCode = Infer<typeof learnBriefModelContextReasonCodeValidator>

// Strict Zod schemas
const noControlChars = (value: string) => !/[\p{Cc}\p{Cf}]/u.test(value)

export const learnKnowledgeUncertaintySchema = z.enum(LEARN_KNOWLEDGE_UNCERTAINTY_STATES)
export const learnKnowledgeDirectionSchema = z.enum(LEARN_KNOWLEDGE_DIRECTIONS)
export const learnSupportAvailabilitySchema = z.enum(LEARN_SUPPORT_AVAILABILITY_STATES)
export const learnExplicitPreferenceKeySchema = z.enum(LEARN_EXPLICIT_PREFERENCE_KEYS)
export const learnExplicitPaceSchema = z.enum(LEARN_EXPLICIT_PACE_VALUES)
export const learnExplicitPreferenceStateSchema = z.enum(LEARN_EXPLICIT_PREFERENCE_STATES)
export const learnBriefModelContextReasonCodeSchema = z.enum(LEARN_BRIEF_MODEL_CONTEXT_REASON_CODES)

export const learnExampleInterestSchema = z.string()
  .min(1)
  .max(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits)
  .refine(noControlChars, 'Example interest contains prohibited control or format characters')
  .refine(
    value => value.length <= LEARN_LEARNER_MODEL_LIMITS.maxExampleInterestCodeUnits && value.trim().length > 0,
    'Example interest must be non-blank and at most 120 UTF-16 code units',
  )

export const learnExplicitPreferenceSchema = z.discriminatedUnion('key', [
  z.strictObject({
    policyVersion: z.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
    key: z.literal('representation'),
    state: learnExplicitPreferenceStateSchema,
    cataloguePreferenceId: learnVersionSchema,
    revision: learnRevisionSchema,
  }),
  z.strictObject({
    policyVersion: z.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
    key: z.literal('practice_style'),
    state: learnExplicitPreferenceStateSchema,
    cataloguePreferenceId: learnVersionSchema,
    revision: learnRevisionSchema,
  }),
  z.strictObject({
    policyVersion: z.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
    key: z.literal('pace'),
    state: learnExplicitPreferenceStateSchema,
    paceValue: learnExplicitPaceSchema,
    revision: learnRevisionSchema,
  }),
  z.strictObject({
    policyVersion: z.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
    key: z.literal('example_interests'),
    state: learnExplicitPreferenceStateSchema,
    exampleInterests: z.array(learnExampleInterestSchema)
      .min(1)
      .max(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests)
      .refine(
        values => new Set(values.map(item => item.trim().toLowerCase())).size === values.length,
        'Duplicate example interests',
      ),
    revision: learnRevisionSchema,
  }),
])

export type LearnExplicitPreferenceContract = z.output<typeof learnExplicitPreferenceSchema>

export const learnKnowledgeEstimateSchema = z.strictObject({
  policyVersion: z.literal(LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION),
  uncertainty: learnKnowledgeUncertaintySchema,
  direction: learnKnowledgeDirectionSchema,
  positiveWeightUnits: z.number().int().nonnegative(),
  negativeWeightUnits: z.number().int().nonnegative(),
  freshWeightUnits: z.number().int().nonnegative(),
  weightDenominator: z.literal(LEARN_LEARNER_MODEL_LIMITS.knowledgeWeightDenominator),
  posteriorMean: z.number().finite().min(0).max(1),
  posteriorDispersion: z.number().finite().nonnegative(),
  groupCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxKnowledgeGroups),
  distinctCaseCount: z.number().int().nonnegative(),
  freshDistinctCaseCount: z.number().int().nonnegative(),
  latestAcceptedAtUtcMs: learnTimestampSchema.nullable(),
  asOfUtcMs: learnTimestampSchema,
  nextAgeTransitionAtUtcMs: learnTimestampSchema.nullable(),
  reasonCode: learnCodeSchema,
}).superRefine((value, ctx) => {
  // Only `ready` may supply a directional teaching hint (#474).
  if (value.uncertainty !== 'ready' && value.direction !== 'none') {
    ctx.addIssue({
      code: 'custom',
      path: ['direction'],
      message: 'Only ready Knowledge estimates may supply a directional hint',
    })
  }
}).readonly()

export type LearnKnowledgeEstimateContract = z.output<typeof learnKnowledgeEstimateSchema>

export const learnSupportEstimateSchema = z.strictObject({
  policyVersion: z.literal(LEARN_V2_SUPPORT_ESTIMATE_VERSION),
  availability: learnSupportAvailabilitySchema,
  observationCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  helpObservationCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  helpUsedCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  helpRate: z.number().finite().min(0).max(1).nullable(),
  helpSignalActionable: z.boolean(),
  errorObservationCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  errorCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  errorRate: z.number().finite().min(0).max(1).nullable(),
  errorSignalActionable: z.boolean(),
  confidencePairCount: z.number().int().min(0).max(LEARN_LEARNER_MODEL_LIMITS.maxSupportObservations),
  confidenceMeanError: z.number().finite().min(-1).max(1).nullable(),
  confidenceMeanSquaredError: z.number().finite().min(0).max(1).nullable(),
  recurringMisconceptionTags: z.array(learnCodeSchema)
    .max(LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)
    .refine(values => new Set(values).size === values.length, 'Duplicate recurring misconception tags'),
  actionableReasonCodes: z.array(learnCodeSchema)
    .max(8)
    .refine(values => new Set(values).size === values.length, 'Duplicate support reason codes'),
  asOfUtcMs: learnTimestampSchema,
}).readonly()

export type LearnSupportEstimateContract = z.output<typeof learnSupportEstimateSchema>

export const learnBriefModelTargetContextSchema = z.strictObject({
  role: z.enum(['primary', 'retrieval']),
  conceptId: learnIdSchema<'learnConcepts'>(),
  capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  mappingRevision: learnRevisionSchema,
  inputRevision: learnRevisionSchema,
  knowledgeUncertainty: learnKnowledgeUncertaintySchema,
  knowledgeDirection: learnKnowledgeDirectionSchema,
  supportReasonCodes: z.array(learnCodeSchema)
    .max(4)
    .refine(values => new Set(values).size === values.length, 'Duplicate support reason codes'),
  recurringMisconceptionTags: z.array(learnCodeSchema)
    .max(LEARN_LEARNER_MODEL_LIMITS.maxRecurringMisconceptions)
    .refine(values => new Set(values).size === values.length, 'Duplicate recurring misconception tags'),
}).superRefine((value, ctx) => {
  if (value.knowledgeUncertainty !== 'ready' && value.knowledgeDirection !== 'none') {
    ctx.addIssue({
      code: 'custom',
      path: ['knowledgeDirection'],
      message: 'Brief model context may supply a directional hint only for ready estimates',
    })
  }
}).readonly()

export const learnBriefModelContextSchema = z.strictObject({
  version: z.literal(LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION),
  modelPolicyVersion: z.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  useEpoch: z.number().int().nonnegative(),
  invalidationEpoch: z.number().int().nonnegative(),
  asOfUtcMs: learnTimestampSchema,
  expiresAtUtcMs: learnTimestampSchema,
  reasonCode: learnBriefModelContextReasonCodeSchema,
  targets: z.array(learnBriefModelTargetContextSchema)
    .max(LEARN_LEARNER_MODEL_LIMITS.maxBriefModelTargets)
    .refine(
      entries => new Set(entries.map(entry => entry.role)).size === entries.length,
      'Duplicate brief model context target roles',
    ),
  activePreferences: z.strictObject({
    representation: learnVersionSchema.optional(),
    practiceStyle: learnVersionSchema.optional(),
    pace: learnExplicitPaceSchema.optional(),
    exampleInterests: z.array(learnExampleInterestSchema)
      .min(1)
      .max(LEARN_LEARNER_MODEL_LIMITS.maxExampleInterests)
      .refine(
        values => new Set(values.map(item => item.trim().toLowerCase())).size === values.length,
        'Duplicate example interests',
      )
      .optional(),
  }).readonly(),
  preferenceRevisionsDigest: learnDigestSchema,
}).refine(
  value => value.expiresAtUtcMs >= value.asOfUtcMs,
  { path: ['expiresAtUtcMs'], message: 'Brief model context expiry must be at or after asOfUtcMs' },
).readonly()

export type LearnBriefModelContextContract = z.output<typeof learnBriefModelContextSchema>

export function roundLearnerModelDecimal(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Learner model scalar must be finite')
  return Math.round(value * 1_000_000) / 1_000_000
}

/**
 * Validates `learn-v2.learner-brief-model-context.v1` and enforces the #474
 * `<= 2048`-byte ceiling inside Phase D's 16 KiB Learner Brief.
 */
export function parseLearnBriefModelContext(input: unknown): LearnBriefModelContextContract {
  learnSerializedBytes(input, LEARN_LEARNER_MODEL_LIMITS.maxBriefModelContextBytes)
  const parsed = learnBriefModelContextSchema.parse(input)
  learnSerializedBytes(parsed, LEARN_LEARNER_MODEL_LIMITS.maxBriefModelContextBytes)
  return parsed
}

// Convex table field definitions (strictly zero v.any())
export const learnLearnerModelStateFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  enabled: v.boolean(),
  useEpoch: v.number(),
  knowledgeResetEpoch: v.number(),
  supportResetEpoch: v.number(),
  invalidationEpoch: v.number(),
  appliedInvalidationEpoch: v.number(),
  stateRevision: v.number(),
  lastEventSequence: v.number(),
  disabledAtUtcMs: v.optional(v.number()),
  reenabledAtUtcMs: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnLearnerModelProjectionFields = {
  userId: v.string(),
  targetKey: v.string(),
  conceptId: v.id('learnConcepts'),
  capabilityId: v.id('learnConceptCapabilities'),
  modelPolicyVersion: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  knowledgePolicyVersion: v.literal(LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION),
  supportPolicyVersion: v.literal(LEARN_V2_SUPPORT_ESTIMATE_VERSION),
  appliedUseEpoch: v.number(),
  appliedKnowledgeResetEpoch: v.number(),
  appliedSupportResetEpoch: v.number(),
  appliedInvalidationEpoch: v.number(),
  inputRevision: v.number(),
  inputDigest: v.string(),
  asOfUtcMs: v.number(),
  nextAgeTransitionAtUtcMs: v.optional(v.number()),
  knowledgeUncertainty: learnKnowledgeUncertaintyValidator,
  knowledgeDirection: learnKnowledgeDirectionValidator,
  knowledgePositiveWeightUnits: v.number(),
  knowledgeNegativeWeightUnits: v.number(),
  knowledgeFreshWeightUnits: v.number(),
  knowledgePosteriorMean: v.number(),
  knowledgePosteriorDispersion: v.number(),
  knowledgeGroupCount: v.number(),
  knowledgeDistinctCaseCount: v.number(),
  knowledgeFreshDistinctCaseCount: v.number(),
  knowledgeLatestAcceptedAtUtcMs: v.optional(v.number()),
  knowledgeReasonCode: v.string(),
  supportAvailability: learnSupportAvailabilityValidator,
  supportObservationCount: v.number(),
  supportHelpObservationCount: v.number(),
  supportHelpUsedCount: v.number(),
  supportHelpRate: v.optional(v.number()),
  supportHelpActionable: v.boolean(),
  supportErrorObservationCount: v.number(),
  supportErrorCount: v.number(),
  supportErrorRate: v.optional(v.number()),
  supportErrorActionable: v.boolean(),
  supportConfidencePairCount: v.number(),
  supportConfidenceMeanError: v.optional(v.number()),
  supportConfidenceMeanSquaredError: v.optional(v.number()),
  supportRecurringMisconceptionTags: v.array(v.string()),
  supportActionableReasonCodes: v.array(v.string()),
  openDisputeCount: v.number(),
  stale: v.boolean(),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnLearnerModelPreferenceFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_V2_EXPLICIT_PREFERENCES_VERSION),
  key: learnExplicitPreferenceKeyValidator,
  state: learnExplicitPreferenceStateValidator,
  revision: v.number(),
  cataloguePreferenceId: v.optional(v.string()),
  paceValue: v.optional(learnExplicitPaceValidator),
  exampleInterests: v.optional(v.array(v.string())),
  valueDigest: v.string(),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnLearnerModelEventFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
  sequence: v.number(),
  eventKind: learnLearnerModelEventKindValidator,
  actor: v.union(v.literal('owner'), v.literal('server')),
  reasonCode: v.string(),
  targetKey: v.optional(v.string()),
  targetRevision: v.optional(v.number()),
  preferenceKey: v.optional(learnExplicitPreferenceKeyValidator),
  disputeLayer: v.optional(learnLearnerModelDisputeLayerValidator),
  disputeStatus: v.optional(learnLearnerModelDisputeStatusValidator),
  disputedSubmissionId: v.optional(v.id('learnResponses')),
  disputedObservationLinkId: v.optional(v.id('learnConceptObservationLinks')),
  withdrawnDisputeEventId: v.optional(v.id('learnLearnerModelEvents')),
  idempotencyKeyHash: v.optional(v.string()),
  requestDigest: v.optional(v.string()),
  createdAt: v.number(),
}

type LearnerModelStorageEntry = {
  table: string
  parentField?: string
  parentIndex?: string
  retention: 'attempt_ledger' | 'owner_inventory' | 'derived_projection' | 'stable_aggregate'
  export: 'metadata_only' | 'owner_preference'
  withheldFields: readonly string[]
  voidDeletion: 'preserve'
  accountDeletion: 'delete'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded account deletion order (batches of 8).
export const LEARN_LEARNER_MODEL_STORAGE_MANIFEST = [
  {
    table: 'learnLearnerModelEvents',
    retention: 'attempt_ledger',
    export: 'metadata_only',
    withheldFields: ['idempotencyKeyHash', 'requestDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'sequence'],
      ['userId', 'idempotencyKeyHash'],
      ['userId', 'eventKind', 'createdAt'],
      ['userId', 'disputeStatus', 'targetKey'],
      ['userId', 'disputedSubmissionId'],
    ],
  },
  {
    table: 'learnLearnerModelPreferences',
    retention: 'owner_inventory',
    export: 'owner_preference',
    withheldFields: ['valueDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'key'],
      ['userId', 'state'],
    ],
  },
  {
    table: 'learnLearnerModelProjections',
    parentField: 'conceptId',
    parentIndex: 'by_userId_and_conceptId_and_capabilityId',
    retention: 'derived_projection',
    export: 'metadata_only',
    withheldFields: ['inputDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'targetKey'],
      ['userId', 'conceptId', 'capabilityId'],
      ['userId', 'knowledgeUncertainty'],
      ['userId', 'appliedInvalidationEpoch'],
    ],
  },
  {
    table: 'learnLearnerModelState',
    retention: 'stable_aggregate',
    export: 'metadata_only',
    withheldFields: [],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'enabled'],
    ],
  },
] as const satisfies readonly LearnerModelStorageEntry[]

export type LearnLearnerModelCollection = typeof LEARN_LEARNER_MODEL_STORAGE_MANIFEST[number]['table']
export const LEARN_LEARNER_MODEL_COLLECTIONS: readonly LearnLearnerModelCollection[] = Object.freeze(
  LEARN_LEARNER_MODEL_STORAGE_MANIFEST.map(entry => entry.table),
)

const learnerModelCollectionSet = new Set<string>(LEARN_LEARNER_MODEL_COLLECTIONS)
export function isLearnLearnerModelCollection(value: string): value is LearnLearnerModelCollection {
  return learnerModelCollectionSet.has(value)
}

export function learnLearnerModelIndexName(table: LearnLearnerModelCollection, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}
