import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import { LEARN_M2_EXPANDING_MAPS_POLICY_VERSION } from './learn-m2-capabilities'
import {
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  M2_MAX_WEEKLY_MINUTES_CAP,
  M2_MIN_BLOCK_MINUTES,
  m2SubjectLifecycleValidator,
  m2SubjectPriorityValidator,
  type M2SubjectLifecycle,
} from './learn-m2-timetable'
import { LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION } from './learn-review-clock'
import { LEARN_CONCEPT_IDENTITY_LIMITS } from './learn-concept-identity'

export const LEARN_M2_EXPANDING_MAPS_VERSION = LEARN_M2_EXPANDING_MAPS_POLICY_VERSION

export const M2_EXPANDING_MAPS_LIMITS = Object.freeze({
  minProgressionLevel: 1,
  maxProgressionLevel: 20,
  minMaintenanceCadenceDays: 3,
  maxMaintenanceCadenceDays: 90,
  defaultIndependentCadenceDays: 10,
  defaultMixedCadenceDays: 14,
  defaultRetainedCadenceDays: 21,
  minMaintenanceWeeklyMinutes: M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES,
  maxMaintenanceWeeklyMinutes: 240,
  maxActiveWeeklyMinutes: M2_MAX_WEEKLY_MINUTES_CAP,
  maxCarriedConcepts: LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint,
  maxTitleCodeUnits: 160,
  maxLabelCodeUnits: 160,
  maxKeyCodeUnits: 128,
  maxIdempotencyKeyCodeUnits: 128,
  completedMissionMinRatioNumerator: 4,
  completedMissionMinRatioDenominator: 5,
} as const)

const DAY_MS = 24 * 60 * 60 * 1000
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/gu
const LEVEL_SUFFIX_RE = /(?:\s*(?:—|--|-|:)\s*Level\s+\d+|\s*\(Level\s+\d+\))\s*$/iu
const SAFE_IDEMPOTENCY_KEY_RE = /^[^\p{Cc}\p{Cf}\s][^\p{Cc}\p{Cf}]{0,127}$/u

export const M2_PROGRESSION_DEPTHS = Object.freeze([
  'foundational',
  'working',
  'advanced',
  'mastery_level_n',
] as const)

export const M2_PROGRESSION_STATUSES = Object.freeze([
  'in_progress',
  'ready_for_progression',
  'maintenance',
  'advanced',
] as const)

export const M2_PROGRESSION_RECOMMENDATIONS = Object.freeze([
  'advance_level_n_plus_1',
  'move_to_maintenance',
  'in_progress',
] as const)

export const M2_PARENT_POST_ADVANCE_LIFECYCLES = Object.freeze([
  'maintenance',
  'archived',
] as const)

export const M2_PROGRESSION_BLOCKING_REASONS = Object.freeze([
  'void_status_ineligible',
  'no_objectives',
  'no_verified_capabilities',
  'incomplete_objectives',
  'max_level_reached',
] as const)

export const M2_EXCLUDED_MAPPING_REASONS = Object.freeze([
  'no_mapping',
  'non_exact_relation',
  'not_approved',
  'ambiguous',
  'definition_or_demand_changed',
  'open_knowledge_dispute',
  'source_lineage_withdrawn',
  'not_verified',
] as const)

export const M2_VERIFICATION_SOURCES = Object.freeze([
  'mastery_ladder_v2',
  'mastery_record_v1',
  'none',
] as const)

export const M2_CAPABILITY_PROOF_TIERS = Object.freeze([
  'independent',
  'retained',
] as const)

export const M2_MAINTENANCE_SCHEDULE_SOURCES = Object.freeze([
  'fsrs7_clocks',
  'mastery_fallback',
] as const)

// Convex validators (strictly additive & allowlisted)
export const m2ProgressionDepthValidator = v.union(
  v.literal('foundational'),
  v.literal('working'),
  v.literal('advanced'),
  v.literal('mastery_level_n'),
)
export type M2ProgressionDepth = Infer<typeof m2ProgressionDepthValidator>

export const m2ProgressionStatusValidator = v.union(
  v.literal('in_progress'),
  v.literal('ready_for_progression'),
  v.literal('maintenance'),
  v.literal('advanced'),
)
export type M2ProgressionStatus = Infer<typeof m2ProgressionStatusValidator>

export const m2ProgressionRecommendationValidator = v.union(
  v.literal('advance_level_n_plus_1'),
  v.literal('move_to_maintenance'),
  v.literal('in_progress'),
)
export type M2ProgressionRecommendation = Infer<typeof m2ProgressionRecommendationValidator>

export const m2ParentPostAdvanceLifecycleValidator = v.union(
  v.literal('maintenance'),
  v.literal('archived'),
)
export type M2ParentPostAdvanceLifecycle = Infer<typeof m2ParentPostAdvanceLifecycleValidator>

export const m2ProgressionBlockingReasonValidator = v.union(
  v.literal('void_status_ineligible'),
  v.literal('no_objectives'),
  v.literal('no_verified_capabilities'),
  v.literal('incomplete_objectives'),
  v.literal('max_level_reached'),
)
export type M2ProgressionBlockingReason = Infer<typeof m2ProgressionBlockingReasonValidator>

export const m2ExcludedMappingReasonValidator = v.union(
  v.literal('no_mapping'),
  v.literal('non_exact_relation'),
  v.literal('not_approved'),
  v.literal('ambiguous'),
  v.literal('definition_or_demand_changed'),
  v.literal('open_knowledge_dispute'),
  v.literal('source_lineage_withdrawn'),
  v.literal('not_verified'),
)
export type M2ExcludedMappingReason = Infer<typeof m2ExcludedMappingReasonValidator>

export const m2CapabilityProofTierValidator = v.union(
  v.literal('independent'),
  v.literal('retained'),
)
export type M2CapabilityProofTier = Infer<typeof m2CapabilityProofTierValidator>

export const m2VerificationSourceValidator = v.union(
  v.literal('mastery_ladder_v2'),
  v.literal('mastery_record_v1'),
  v.literal('none'),
)
export type M2VerificationSource = Infer<typeof m2VerificationSourceValidator>

export const m2BlueprintDesiredDepthValidator = v.union(
  v.literal('overview'),
  v.literal('working'),
  v.literal('deep'),
)
export type M2BlueprintDesiredDepth = Infer<typeof m2BlueprintDesiredDepthValidator>

export const m2MaintenanceScheduleSourceValidator = v.union(
  v.literal('fsrs7_clocks'),
  v.literal('mastery_fallback'),
)
export type M2MaintenanceScheduleSource = Infer<typeof m2MaintenanceScheduleSourceValidator>

export const m2ExpandingMapsDisabledValidator = v.object({
  enabled: v.literal(false),
  policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
  reason: v.literal('m2_expanding_maps_disabled'),
})

export const m2VerifiedCapabilitySummaryValidator = v.object({
  objectiveId: v.string(),
  objectiveTitle: v.string(),
  proofTier: m2CapabilityProofTierValidator,
  verificationSource: v.union(v.literal('mastery_ladder_v2'), v.literal('mastery_record_v1')),
  independentVerifiedAtUtcMs: v.union(v.number(), v.null()),
  retainedVerifiedAtUtcMs: v.union(v.number(), v.null()),
  conceptKey: v.union(v.string(), v.null()),
  conceptLabel: v.union(v.string(), v.null()),
  capabilityKey: v.union(v.string(), v.null()),
  capabilityOperation: v.union(v.string(), v.null()),
  carryForwardEligible: v.boolean(),
})

export const m2CarriedPrerequisiteSummaryValidator = v.object({
  conceptId: v.string(),
  conceptKey: v.string(),
  conceptLabel: v.string(),
  capabilityId: v.string(),
  capabilityKey: v.string(),
  capabilityOperation: v.string(),
  proofTier: m2CapabilityProofTierValidator,
  sourceObjectiveId: v.string(),
  sourceMappingId: v.string(),
})

export const m2DueRecallSummaryValidator = v.object({
  totalTrackedCapabilities: v.number(),
  fsrsClockCount: v.number(),
  dueNowCount: v.number(),
  dueWithin7DaysCount: v.number(),
  dueWithin30DaysCount: v.number(),
  nextRecallDueAtUtcMs: v.union(v.number(), v.null()),
  averageStabilityDays: v.union(v.number(), v.null()),
  lowestRetrievability: v.union(v.number(), v.null()),
})

export const m2MaintenanceCadenceProposalValidator = v.object({
  policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
  fsrsPolicyVersion: v.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  scheduleSource: m2MaintenanceScheduleSourceValidator,
  recommendedCadenceDays: v.number(),
  recommendedWeeklyMaintenanceMinutes: v.number(),
  dueRecallSummary: m2DueRecallSummaryValidator,
})

export const m2NextLevelSeedSpecValidator = v.object({
  policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
  parentLearningVoidId: v.string(),
  nextLevel: v.number(),
  levelTag: v.string(),
  baseSubjectTitle: v.string(),
  proposedTitle: v.string(),
  currentDepth: m2ProgressionDepthValidator,
  targetDepth: m2ProgressionDepthValidator,
  targetDepthTag: v.string(),
  blueprintDesiredDepth: m2BlueprintDesiredDepthValidator,
  recommendedWeeklyMinutes: v.number(),
  carriedConceptIds: v.array(v.string()),
  inheritedPrerequisiteKeys: v.array(v.string()),
  carriedPrerequisites: v.array(m2CarriedPrerequisiteSummaryValidator),
})

export const m2ReadinessSummaryValidator = v.object({
  eligibleForProgression: v.boolean(),
  canAdvanceToNextLevel: v.boolean(),
  canMoveToMaintenance: v.boolean(),
  recommendedAction: m2ProgressionRecommendationValidator,
  blockingReason: v.union(m2ProgressionBlockingReasonValidator, v.null()),
  totalObjectiveCount: v.number(),
  verifiedCapabilityCount: v.number(),
  independentCount: v.number(),
  retainedCount: v.number(),
  carriedConceptCount: v.number(),
  excludedWithdrawnCount: v.number(),
  excludedDisputedCount: v.number(),
  excludedNonExactCount: v.number(),
  completionRatio: v.number(),
})

export const m2ProgressionProfileDtoValidator = v.object({
  learningVoidId: v.string(),
  lifecycle: m2SubjectLifecycleValidator,
  priority: m2SubjectPriorityValidator,
  targetWeeklyMinutes: v.union(v.number(), v.null()),
  progressionLevel: v.number(),
  progressionStatus: m2ProgressionStatusValidator,
  parentLearningVoidId: v.union(v.string(), v.null()),
  advancedToLearningVoidId: v.union(v.string(), v.null()),
  maintenanceCadenceDays: v.union(v.number(), v.null()),
  targetDepth: v.union(m2ProgressionDepthValidator, v.null()),
  carriedConceptKeys: v.array(v.string()),
  revision: v.number(),
  updatedAt: v.number(),
})

export const m2InheritedMappingSummaryValidator = v.object({
  mappingId: v.string(),
  sourceMappingId: v.string(),
  sourceObjectiveId: v.string(),
  targetObjectiveId: v.string(),
  conceptId: v.string(),
  conceptKey: v.string(),
  conceptLabel: v.string(),
  capabilityId: v.string(),
  capabilityKey: v.string(),
  capabilityOperation: v.string(),
})

export const m2SkippedCapabilitiesCountValidator = v.object({
  withdrawn: v.number(),
  disputed: v.number(),
  nonExactOrUnmapped: v.number(),
})

// Strict Zod schemas for contract & payload validation
export const m2ProgressionDepthSchema = z.enum(M2_PROGRESSION_DEPTHS)
export const m2ProgressionStatusSchema = z.enum(M2_PROGRESSION_STATUSES)
export const m2ProgressionRecommendationSchema = z.enum(M2_PROGRESSION_RECOMMENDATIONS)
export const m2ParentPostAdvanceLifecycleSchema = z.enum(M2_PARENT_POST_ADVANCE_LIFECYCLES)
export const m2ProgressionBlockingReasonSchema = z.enum(M2_PROGRESSION_BLOCKING_REASONS)
export const m2ExcludedMappingReasonSchema = z.enum(M2_EXCLUDED_MAPPING_REASONS)
export const m2CapabilityProofTierSchema = z.enum(M2_CAPABILITY_PROOF_TIERS)
export const m2MaintenanceScheduleSourceSchema = z.enum(M2_MAINTENANCE_SCHEDULE_SOURCES)

export const m2CarriedPrerequisiteSummarySchema = z.strictObject({
  conceptId: z.string().min(1).max(128),
  conceptKey: z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxKeyCodeUnits),
  conceptLabel: z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxLabelCodeUnits),
  capabilityId: z.string().min(1).max(128),
  capabilityKey: z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxKeyCodeUnits),
  capabilityOperation: z.string().min(1).max(200),
  proofTier: m2CapabilityProofTierSchema,
  sourceObjectiveId: z.string().min(1).max(128),
  sourceMappingId: z.string().min(1).max(128),
}).readonly()

export const m2MaintenanceCadenceProposalSchema = z.strictObject({
  policyVersion: z.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
  fsrsPolicyVersion: z.literal(LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION),
  scheduleSource: m2MaintenanceScheduleSourceSchema,
  recommendedCadenceDays: z.number().int()
    .min(M2_EXPANDING_MAPS_LIMITS.minMaintenanceCadenceDays)
    .max(M2_EXPANDING_MAPS_LIMITS.maxMaintenanceCadenceDays),
  recommendedWeeklyMaintenanceMinutes: z.number().int()
    .min(M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes)
    .max(M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes),
  dueRecallSummary: z.strictObject({
    totalTrackedCapabilities: z.number().int().nonnegative(),
    fsrsClockCount: z.number().int().nonnegative(),
    dueNowCount: z.number().int().nonnegative(),
    dueWithin7DaysCount: z.number().int().nonnegative(),
    dueWithin30DaysCount: z.number().int().nonnegative(),
    nextRecallDueAtUtcMs: z.number().int().nonnegative().nullable(),
    averageStabilityDays: z.number().finite().nonnegative().nullable(),
    lowestRetrievability: z.number().finite().min(0).max(1).nullable(),
  }).readonly(),
}).readonly()

export const m2NextLevelSeedSpecSchema = z.strictObject({
  policyVersion: z.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
  parentLearningVoidId: z.string().min(1).max(128),
  nextLevel: z.number().int()
    .min(M2_EXPANDING_MAPS_LIMITS.minProgressionLevel + 1)
    .max(M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel),
  levelTag: z.string().regex(/^Level \d+$/u),
  baseSubjectTitle: z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits),
  proposedTitle: z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits),
  currentDepth: m2ProgressionDepthSchema,
  targetDepth: m2ProgressionDepthSchema,
  targetDepthTag: z.string().min(1).max(32),
  blueprintDesiredDepth: z.enum(['overview', 'working', 'deep']),
  recommendedWeeklyMinutes: z.number().int()
    .min(M2_MIN_BLOCK_MINUTES)
    .max(M2_EXPANDING_MAPS_LIMITS.maxActiveWeeklyMinutes),
  carriedConceptIds: z.array(z.string().min(1).max(128)).max(M2_EXPANDING_MAPS_LIMITS.maxCarriedConcepts),
  inheritedPrerequisiteKeys: z.array(z.string().min(1).max(M2_EXPANDING_MAPS_LIMITS.maxKeyCodeUnits)).max(M2_EXPANDING_MAPS_LIMITS.maxCarriedConcepts),
  carriedPrerequisites: z.array(m2CarriedPrerequisiteSummarySchema).max(M2_EXPANDING_MAPS_LIMITS.maxCarriedConcepts),
}).readonly()

export type M2CarriedPrerequisiteSummary = z.output<typeof m2CarriedPrerequisiteSummarySchema>
export type M2MaintenanceCadenceProposal = z.output<typeof m2MaintenanceCadenceProposalSchema>
export type M2NextLevelSeedSpec = z.output<typeof m2NextLevelSeedSpecSchema>

export interface M2ExactApprovedConceptMappingInput {
  readonly mappingId: string
  readonly conceptId: string
  readonly conceptKey: string
  readonly conceptLabel: string
  readonly capabilityId: string
  readonly capabilityKey: string
  readonly capabilityOperation: string
  readonly relation: 'exact' | 'narrower' | 'broader' | 'overlaps' | 'related'
  readonly state: 'suggested' | 'approved' | 'rejected' | 'disputed' | 'revoked'
  readonly conceptActive: boolean
  readonly definitionUnchanged: boolean
  readonly demandUnchanged: boolean
}

export interface M2CapabilityReadinessInput {
  readonly objectiveId: string
  readonly objectiveTitle: string
  readonly objectiveDepth?: 'foundational' | 'working' | 'advanced' | 'unknown'
  readonly proofTier: 'independent' | 'retained' | 'not_verified'
  readonly verificationSource: M2VerificationSource
  readonly independentVerifiedAtUtcMs: number | null
  readonly retainedVerifiedAtUtcMs: number | null
  readonly sourceLineageLive: boolean
  readonly hasOpenKnowledgeDispute: boolean
  readonly exactConceptMapping: M2ExactApprovedConceptMappingInput | null
  readonly excludedMappingReason?: M2ExcludedMappingReason | null
}

export interface M2MissionCompletionReadinessInput {
  readonly voidStatus: string
  readonly currentLifecycle: M2SubjectLifecycle
  readonly currentLevel: number
  readonly alreadyAdvancedToLearningVoidId: string | null
  readonly totalObjectiveCount: number
  readonly capabilities: readonly M2CapabilityReadinessInput[]
  readonly dueRecallCount?: number
}

export interface M2VerifiedCapabilitySummary {
  readonly objectiveId: string
  readonly objectiveTitle: string
  readonly proofTier: M2CapabilityProofTier
  readonly verificationSource: 'mastery_ladder_v2' | 'mastery_record_v1'
  readonly independentVerifiedAtUtcMs: number | null
  readonly retainedVerifiedAtUtcMs: number | null
  readonly conceptKey: string | null
  readonly conceptLabel: string | null
  readonly capabilityKey: string | null
  readonly capabilityOperation: string | null
  readonly carryForwardEligible: boolean
}

export interface M2MissionCompletionReadinessResult {
  readonly readiness: {
    readonly eligibleForProgression: boolean
    readonly canAdvanceToNextLevel: boolean
    readonly canMoveToMaintenance: boolean
    readonly recommendedAction: M2ProgressionRecommendation
    readonly blockingReason: M2ProgressionBlockingReason | null
    readonly totalObjectiveCount: number
    readonly verifiedCapabilityCount: number
    readonly independentCount: number
    readonly retainedCount: number
    readonly carriedConceptCount: number
    readonly excludedWithdrawnCount: number
    readonly excludedDisputedCount: number
    readonly excludedNonExactCount: number
    readonly completionRatio: number
  }
  readonly verifiedCapabilities: readonly M2VerifiedCapabilitySummary[]
  readonly carriedPrerequisites: readonly M2CarriedPrerequisiteSummary[]
}

export interface M2MaintenanceClockInput {
  readonly proofTier: M2CapabilityProofTier
  readonly scheduleStatus: 'new' | 'scheduled' | 'suspended' | 'retracted' | null
  readonly stabilityDays: number | null
  readonly scheduledDays: number | null
  readonly dueAtUtcMs: number | null
  readonly retrievability: number | null
  readonly fallbackNextReviewAtUtcMs: number | null
}

export interface M2MaintenanceCadenceProposalInput {
  readonly nowUtcMs: number
  readonly capabilities: readonly M2MaintenanceClockInput[]
  readonly overrideCadenceDays?: number
}

export interface M2NextLevelSeedSpecInput {
  readonly parentLearningVoidId: string
  readonly parentTitle: string
  readonly currentLevel: number
  readonly currentDepth: M2ProgressionDepth
  readonly carriedPrerequisites: readonly M2CarriedPrerequisiteSummary[]
  readonly parentTargetWeeklyMinutes?: number | null
  readonly titleOverride?: string
}

/**
 * Truncates UTF-16 text cleanly to at most `maxCodeUnits` without splitting a
 * surrogate pair.
 */
function truncateWithoutLoneSurrogate(value: string, maxCodeUnits: number): string {
  if (value.length <= maxCodeUnits) return value
  let end = maxCodeUnits
  const lastCode = value.charCodeAt(end - 1)
  if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
    end -= 1
  }
  return value.slice(0, Math.max(0, end)).trim()
}

export function sanitizeExpandingMapsText(
  raw: string,
  fallback: string,
  maxCodeUnits: number = M2_EXPANDING_MAPS_LIMITS.maxLabelCodeUnits,
): string {
  const cleaned = raw.replace(CONTROL_CHARS_RE, '').replace(/\s+/gu, ' ').trim()
  if (cleaned.length === 0) return fallback
  const bounded = truncateWithoutLoneSurrogate(cleaned, maxCodeUnits)
  return bounded.length > 0 ? bounded : fallback
}

export function normalizeExpandingMapsIdempotencyKey(raw: string): string {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0
    || trimmed.length > M2_EXPANDING_MAPS_LIMITS.maxIdempotencyKeyCodeUnits
    || !SAFE_IDEMPOTENCY_KEY_RE.test(trimmed)
  ) {
    throw new Error(
      `idempotencyKey must be a non-empty printable string up to ${M2_EXPANDING_MAPS_LIMITS.maxIdempotencyKeyCodeUnits} characters`,
    )
  }
  return trimmed
}

export function validateMaintenanceCadenceDays(value: number): number {
  if (
    !Number.isSafeInteger(value)
    || value < M2_EXPANDING_MAPS_LIMITS.minMaintenanceCadenceDays
    || value > M2_EXPANDING_MAPS_LIMITS.maxMaintenanceCadenceDays
  ) {
    throw new Error(
      `maintenanceCadenceDays must be an integer between ${M2_EXPANDING_MAPS_LIMITS.minMaintenanceCadenceDays} and ${M2_EXPANDING_MAPS_LIMITS.maxMaintenanceCadenceDays}`,
    )
  }
  return value
}

export function normalizeProgressionLevel(value: number | undefined): number {
  if (value === undefined) return M2_EXPANDING_MAPS_LIMITS.minProgressionLevel
  if (
    !Number.isSafeInteger(value)
    || value < M2_EXPANDING_MAPS_LIMITS.minProgressionLevel
    || value > M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel
  ) {
    throw new Error(
      `progressionLevel must be an integer between ${M2_EXPANDING_MAPS_LIMITS.minProgressionLevel} and ${M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel}`,
    )
  }
  return value
}

export function stripLevelSuffix(title: string): string {
  let current = sanitizeExpandingMapsText(title, 'Untitled Subject', M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits)
  for (let i = 0; i < 4; i++) {
    const stripped = current.replace(LEVEL_SUFFIX_RE, '').trim()
    if (!stripped || stripped === current) break
    current = stripped
  }
  return current
}

export function resolveCurrentProgressionDepth(input: {
  storedTargetDepth?: M2ProgressionDepth | null
  blueprintDesiredDepth?: 'overview' | 'working' | 'deep' | null
  objectiveDepths?: readonly ('foundational' | 'working' | 'advanced' | 'unknown' | undefined)[]
  currentLevel?: number
}): M2ProgressionDepth {
  if (input.storedTargetDepth) return input.storedTargetDepth
  if ((input.currentLevel ?? 1) >= 4) return 'mastery_level_n'

  const depths = input.objectiveDepths ?? []
  if (depths.some(d => d === 'advanced')) return 'advanced'
  if (depths.some(d => d === 'working')) return 'working'
  if (depths.some(d => d === 'foundational')) return 'foundational'

  if (input.blueprintDesiredDepth === 'deep') return 'advanced'
  if (input.blueprintDesiredDepth === 'working') return 'working'
  return 'foundational'
}

export function computeNextProgressionDepth(
  currentDepth: M2ProgressionDepth,
  nextLevel: number,
): {
  readonly targetDepth: M2ProgressionDepth
  readonly targetDepthTag: string
  readonly blueprintDesiredDepth: M2BlueprintDesiredDepth
} {
  let targetDepth: M2ProgressionDepth
  switch (currentDepth) {
    case 'foundational':
      targetDepth = 'working'
      break
    case 'working':
      targetDepth = 'advanced'
      break
    case 'advanced':
    case 'mastery_level_n':
      targetDepth = 'mastery_level_n'
      break
  }

  const targetDepthTag = targetDepth === 'mastery_level_n'
    ? `mastery_level_${nextLevel}`
    : targetDepth
  const blueprintDesiredDepth: M2BlueprintDesiredDepth = targetDepth === 'working'
    ? 'working'
    : 'deep'

  return { targetDepth, targetDepthTag, blueprintDesiredDepth }
}

const INELIGIBLE_VOID_STATUSES = new Set([
  'draft',
  'sourcing',
  'source_review',
  'map_review',
  'calibration',
  'plan_review',
  'failed',
  'archived',
])

function isExactApprovedCarryableMapping(
  mapping: M2ExactApprovedConceptMappingInput | null,
): mapping is M2ExactApprovedConceptMappingInput & { readonly relation: 'exact', readonly state: 'approved' } {
  return mapping !== null
    && mapping.relation === 'exact'
    && mapping.state === 'approved'
    && mapping.conceptActive === true
    && mapping.definitionUnchanged === true
    && mapping.demandUnchanged === true
}

/**
 * Pure deterministic completion readiness evaluator for M2 Expanding Maps.
 * Enforces strict fail-closed filtering:
 * - Only `independent` or `retained` capabilities with live, non-withdrawn
 *   source lineage and zero open knowledge disputes count as verified.
 * - Only exact, approved, active, unchanged Concept Identity mappings carry
 *   forward (`related`, `narrower`, `broader`, `overlaps`, `suggested`,
 *   `disputed`, `revoked`, `rejected` are NEVER carried).
 */
export function evaluateMissionCompletionReadiness(
  input: M2MissionCompletionReadinessInput,
): M2MissionCompletionReadinessResult {
  const currentLevel = normalizeProgressionLevel(input.currentLevel)
  const totalObjectiveCount = Math.max(0, Math.trunc(input.totalObjectiveCount))
  const dueRecallCount = Math.max(0, Math.trunc(input.dueRecallCount ?? 0))

  const verifiedCapabilities: M2VerifiedCapabilitySummary[] = []
  const carriedPrerequisites: M2CarriedPrerequisiteSummary[] = []
  const seenCarriedKeys = new Set<string>()

  let independentCount = 0
  let retainedCount = 0
  let excludedWithdrawnCount = 0
  let excludedDisputedCount = 0
  let excludedNonExactCount = 0

  for (const item of input.capabilities) {
    const isVerifiedTier = item.proofTier === 'independent' || item.proofTier === 'retained'
    if (!isVerifiedTier || item.verificationSource === 'none') {
      continue
    }
    if (!item.sourceLineageLive) {
      excludedWithdrawnCount += 1
      continue
    }
    if (item.hasOpenKnowledgeDispute) {
      excludedDisputedCount += 1
      continue
    }

    if (item.proofTier === 'retained') {
      retainedCount += 1
    } else {
      independentCount += 1
    }

    const carryable = isExactApprovedCarryableMapping(item.exactConceptMapping)
    if (!carryable) {
      if (
        item.excludedMappingReason === 'non_exact_relation'
        || item.excludedMappingReason === 'not_approved'
        || item.excludedMappingReason === 'ambiguous'
        || item.excludedMappingReason === 'definition_or_demand_changed'
        || (item.exactConceptMapping !== null && item.exactConceptMapping.relation !== 'exact')
      ) {
        excludedNonExactCount += 1
      }
    }

    const sanitizedObjectiveTitle = sanitizeExpandingMapsText(item.objectiveTitle, 'Verified capability')
    const sanitizedConceptLabel = carryable
      ? sanitizeExpandingMapsText(item.exactConceptMapping.conceptLabel, sanitizedObjectiveTitle)
      : null
    const sanitizedOperation = carryable
      ? sanitizeExpandingMapsText(item.exactConceptMapping.capabilityOperation, sanitizedObjectiveTitle, 200)
      : null

    let addedToCarried = false
    if (carryable && carriedPrerequisites.length < M2_EXPANDING_MAPS_LIMITS.maxCarriedConcepts) {
      const dedupeKey = `${item.exactConceptMapping.conceptId}:${item.exactConceptMapping.capabilityId}`
      if (!seenCarriedKeys.has(dedupeKey)) {
        seenCarriedKeys.add(dedupeKey)
        carriedPrerequisites.push({
          conceptId: item.exactConceptMapping.conceptId,
          conceptKey: item.exactConceptMapping.conceptKey,
          conceptLabel: sanitizedConceptLabel!,
          capabilityId: item.exactConceptMapping.capabilityId,
          capabilityKey: item.exactConceptMapping.capabilityKey,
          capabilityOperation: sanitizedOperation!,
          proofTier: item.proofTier,
          sourceObjectiveId: item.objectiveId,
          sourceMappingId: item.exactConceptMapping.mappingId,
        })
        addedToCarried = true
      }
    }

    verifiedCapabilities.push({
      objectiveId: item.objectiveId,
      objectiveTitle: sanitizedObjectiveTitle,
      proofTier: item.proofTier,
      verificationSource: item.verificationSource,
      independentVerifiedAtUtcMs: item.independentVerifiedAtUtcMs,
      retainedVerifiedAtUtcMs: item.proofTier === 'retained' ? item.retainedVerifiedAtUtcMs : null,
      conceptKey: carryable ? item.exactConceptMapping.conceptKey : null,
      conceptLabel: sanitizedConceptLabel,
      capabilityKey: carryable ? item.exactConceptMapping.capabilityKey : null,
      capabilityOperation: sanitizedOperation,
      carryForwardEligible: addedToCarried,
    })
  }

  // Deterministic ordering by objectiveId so proposals are stable across queries.
  verifiedCapabilities.sort((a, b) => a.objectiveId.localeCompare(b.objectiveId))
  carriedPrerequisites.sort((a, b) =>
    a.conceptKey.localeCompare(b.conceptKey)
    || a.capabilityKey.localeCompare(b.capabilityKey)
    || a.sourceObjectiveId.localeCompare(b.sourceObjectiveId),
  )

  const verifiedCapabilityCount = verifiedCapabilities.length
  const completionRatio = totalObjectiveCount > 0
    ? Math.round((Math.min(verifiedCapabilityCount, totalObjectiveCount) / totalObjectiveCount) * 1000) / 1000
    : 0

  let eligibleForProgression = false
  let blockingReason: M2ProgressionBlockingReason | null = null

  if (INELIGIBLE_VOID_STATUSES.has(input.voidStatus)) {
    blockingReason = 'void_status_ineligible'
  } else if (totalObjectiveCount === 0) {
    blockingReason = 'no_objectives'
  } else if (verifiedCapabilityCount === 0) {
    blockingReason = 'no_verified_capabilities'
  } else if (input.voidStatus === 'completed') {
    const meetsCompletedThreshold = verifiedCapabilityCount * M2_EXPANDING_MAPS_LIMITS.completedMissionMinRatioDenominator
      >= totalObjectiveCount * M2_EXPANDING_MAPS_LIMITS.completedMissionMinRatioNumerator
    if (meetsCompletedThreshold) {
      eligibleForProgression = true
    } else {
      blockingReason = 'incomplete_objectives'
    }
  } else if (verifiedCapabilityCount >= totalObjectiveCount) {
    eligibleForProgression = true
  } else {
    blockingReason = 'incomplete_objectives'
  }

  const atMaxLevel = currentLevel >= M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel
  const alreadyAdvanced = input.alreadyAdvancedToLearningVoidId !== null
  const canMoveToMaintenance = eligibleForProgression
  const canAdvanceToNextLevel = eligibleForProgression && !atMaxLevel && !alreadyAdvanced

  if (eligibleForProgression && atMaxLevel) {
    blockingReason = 'max_level_reached'
  }

  let recommendedAction: M2ProgressionRecommendation = 'in_progress'
  if (eligibleForProgression) {
    if (alreadyAdvanced || atMaxLevel || input.currentLifecycle === 'maintenance') {
      recommendedAction = 'move_to_maintenance'
    } else if (dueRecallCount > 0 && retainedCount < verifiedCapabilityCount) {
      recommendedAction = 'move_to_maintenance'
    } else {
      recommendedAction = 'advance_level_n_plus_1'
    }
  }

  return {
    readiness: {
      eligibleForProgression,
      canAdvanceToNextLevel,
      canMoveToMaintenance,
      recommendedAction,
      blockingReason,
      totalObjectiveCount,
      verifiedCapabilityCount,
      independentCount,
      retainedCount,
      carriedConceptCount: carriedPrerequisites.length,
      excludedWithdrawnCount,
      excludedDisputedCount,
      excludedNonExactCount,
      completionRatio,
    },
    verifiedCapabilities,
    carriedPrerequisites,
  }
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

/**
 * Pure deterministic FSRS-7 maintenance recall cadence proposal.
 * Uses live FSRS-7 scheduled intervals / stability when present, falling back
 * deterministically to proof-tier intervals (`10d` independent / `14d` mixed / `21d` retained).
 */
export function buildMaintenanceCadenceProposal(
  input: M2MaintenanceCadenceProposalInput,
): M2MaintenanceCadenceProposal {
  const nowUtcMs = Math.trunc(input.nowUtcMs)
  if (!Number.isFinite(nowUtcMs) || nowUtcMs < 0) {
    throw new Error('nowUtcMs must be a non-negative finite timestamp')
  }
  const overrideCadenceDays = input.overrideCadenceDays !== undefined
    ? validateMaintenanceCadenceDays(input.overrideCadenceDays)
    : undefined

  const totalTrackedCapabilities = input.capabilities.length
  const fsrsIntervals: number[] = []
  const stabilities: number[] = []
  const retrievabilities: number[] = []

  let fsrsClockCount = 0
  let dueNowCount = 0
  let dueWithin7DaysCount = 0
  let dueWithin30DaysCount = 0
  let earliestDueAtUtcMs: number | null = null
  let retainedCount = 0

  const horizon7Ms = nowUtcMs + 7 * DAY_MS
  const horizon30Ms = nowUtcMs + 30 * DAY_MS

  for (const cap of input.capabilities) {
    if (cap.proofTier === 'retained') retainedCount += 1

    const hasLiveFsrsClock = cap.scheduleStatus === 'scheduled'
    if (hasLiveFsrsClock) {
      fsrsClockCount += 1
      const intervalDays = cap.scheduledDays !== null && Number.isFinite(cap.scheduledDays) && cap.scheduledDays > 0
        ? cap.scheduledDays
        : (cap.stabilityDays !== null && Number.isFinite(cap.stabilityDays) && cap.stabilityDays > 0
            ? cap.stabilityDays
            : null)
      if (intervalDays !== null) {
        fsrsIntervals.push(intervalDays)
      }
      if (cap.stabilityDays !== null && Number.isFinite(cap.stabilityDays) && cap.stabilityDays >= 0) {
        stabilities.push(cap.stabilityDays)
      }
      if (cap.retrievability !== null && Number.isFinite(cap.retrievability)) {
        retrievabilities.push(Math.max(0, Math.min(1, cap.retrievability)))
      }
    }

    const effectiveDueAt = hasLiveFsrsClock && cap.dueAtUtcMs !== null && Number.isFinite(cap.dueAtUtcMs)
      ? Math.trunc(cap.dueAtUtcMs)
      : (cap.fallbackNextReviewAtUtcMs !== null && Number.isFinite(cap.fallbackNextReviewAtUtcMs)
          ? Math.trunc(cap.fallbackNextReviewAtUtcMs)
          : null)

    if (effectiveDueAt !== null) {
      if (earliestDueAtUtcMs === null || effectiveDueAt < earliestDueAtUtcMs) {
        earliestDueAtUtcMs = effectiveDueAt
      }
      if (effectiveDueAt <= nowUtcMs) {
        dueNowCount += 1
      }
      if (effectiveDueAt <= horizon7Ms) {
        dueWithin7DaysCount += 1
      }
      if (effectiveDueAt <= horizon30Ms) {
        dueWithin30DaysCount += 1
      }
    }
  }

  let computedCadenceDays: number
  if (fsrsIntervals.length > 0) {
    fsrsIntervals.sort((a, b) => a - b)
    // Conservative 25th-percentile interval keeps the weakest capability near >=90% retrievability.
    const idx = Math.floor((fsrsIntervals.length - 1) * 0.25)
    computedCadenceDays = clampInteger(
      fsrsIntervals[idx]!,
      M2_EXPANDING_MAPS_LIMITS.minMaintenanceCadenceDays,
      M2_EXPANDING_MAPS_LIMITS.maxMaintenanceCadenceDays,
    )
  } else if (totalTrackedCapabilities > 0 && retainedCount === totalTrackedCapabilities) {
    computedCadenceDays = M2_EXPANDING_MAPS_LIMITS.defaultRetainedCadenceDays
  } else if (retainedCount > 0) {
    computedCadenceDays = M2_EXPANDING_MAPS_LIMITS.defaultMixedCadenceDays
  } else {
    computedCadenceDays = M2_EXPANDING_MAPS_LIMITS.defaultIndependentCadenceDays
  }

  const recommendedCadenceDays = overrideCadenceDays ?? computedCadenceDays
  const effectiveNextRecallDueAtUtcMs = earliestDueAtUtcMs
    ?? (totalTrackedCapabilities > 0 ? nowUtcMs + recommendedCadenceDays * DAY_MS : null)

  // Estimate weekly recall minutes: ~5 min per recall item scaled by cadence + overdue pressure,
  // rounded up to 5-minute steps, floor at 15 min/week (M2_DEFAULT_MAINTENANCE_WEEKLY_MINUTES).
  const expectedWeeklyItems = totalTrackedCapabilities > 0
    ? Math.ceil((totalTrackedCapabilities * 7) / recommendedCadenceDays) + Math.ceil(dueNowCount * 0.5)
    : 0
  const rawMinutes = Math.ceil((expectedWeeklyItems * 5) / 5) * 5
  const recommendedWeeklyMaintenanceMinutes = clampInteger(
    Math.max(M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes, rawMinutes),
    M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes,
    M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes,
  )

  const averageStabilityDays = stabilities.length > 0
    ? Math.round((stabilities.reduce((sum, v) => sum + v, 0) / stabilities.length) * 10) / 10
    : null
  const lowestRetrievability = retrievabilities.length > 0
    ? Math.round(Math.min(...retrievabilities) * 1000) / 1000
    : null

  return m2MaintenanceCadenceProposalSchema.parse({
    policyVersion: LEARN_M2_EXPANDING_MAPS_VERSION,
    fsrsPolicyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    scheduleSource: fsrsClockCount > 0 ? 'fsrs7_clocks' : 'mastery_fallback',
    recommendedCadenceDays,
    recommendedWeeklyMaintenanceMinutes,
    dueRecallSummary: {
      totalTrackedCapabilities,
      fsrsClockCount,
      dueNowCount,
      dueWithin7DaysCount,
      dueWithin30DaysCount,
      nextRecallDueAtUtcMs: effectiveNextRecallDueAtUtcMs,
      averageStabilityDays,
      lowestRetrievability,
    },
  })
}

/**
 * Pure deterministic builder for the Level N+1 mission seed specification.
 * Strictly allowlisted learner-visible metadata: zero rubrics, zero grading
 * criteria, zero private source text.
 */
export function buildNextLevelSeedSpec(
  input: M2NextLevelSeedSpecInput,
): M2NextLevelSeedSpec {
  const currentLevel = normalizeProgressionLevel(input.currentLevel)
  const nextLevel = Math.min(M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel, currentLevel + 1)
  const levelTag = `Level ${nextLevel}`
  const baseSubjectTitle = stripLevelSuffix(input.parentTitle)

  const suffix = ` — ${levelTag}`
  const maxBaseLength = Math.max(1, M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits - suffix.length)
  const defaultTitle = `${truncateWithoutLoneSurrogate(baseSubjectTitle, maxBaseLength)}${suffix}`
  const proposedTitle = input.titleOverride !== undefined
    ? sanitizeExpandingMapsText(input.titleOverride, defaultTitle, M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits)
    : defaultTitle

  const { targetDepth, targetDepthTag, blueprintDesiredDepth } = computeNextProgressionDepth(
    input.currentDepth,
    nextLevel,
  )

  const boundedCarried = input.carriedPrerequisites
    .slice(0, M2_EXPANDING_MAPS_LIMITS.maxCarriedConcepts)
    .map(item => ({
      conceptId: item.conceptId,
      conceptKey: item.conceptKey,
      conceptLabel: sanitizeExpandingMapsText(item.conceptLabel, 'Verified Concept'),
      capabilityId: item.capabilityId,
      capabilityKey: item.capabilityKey,
      capabilityOperation: sanitizeExpandingMapsText(item.capabilityOperation, 'Apply concept', 200),
      proofTier: item.proofTier,
      sourceObjectiveId: item.sourceObjectiveId,
      sourceMappingId: item.sourceMappingId,
    }))

  const carriedConceptIds = [...new Set(boundedCarried.map(item => item.conceptId))]
  const inheritedPrerequisiteKeys = [...new Set(boundedCarried.map(item => item.conceptKey))]

  const defaultDepthMinutes = targetDepth === 'advanced' || targetDepth === 'mastery_level_n'
    ? 75
    : M2_DEFAULT_ACTIVE_WEEKLY_MINUTES
  const parentMinutes = input.parentTargetWeeklyMinutes !== undefined && input.parentTargetWeeklyMinutes !== null
    && Number.isSafeInteger(input.parentTargetWeeklyMinutes)
    && input.parentTargetWeeklyMinutes >= M2_MIN_BLOCK_MINUTES
    && input.parentTargetWeeklyMinutes <= M2_EXPANDING_MAPS_LIMITS.maxActiveWeeklyMinutes
    ? input.parentTargetWeeklyMinutes
    : null
  const recommendedWeeklyMinutes = parentMinutes ?? defaultDepthMinutes

  return m2NextLevelSeedSpecSchema.parse({
    policyVersion: LEARN_M2_EXPANDING_MAPS_VERSION,
    parentLearningVoidId: input.parentLearningVoidId,
    nextLevel,
    levelTag,
    baseSubjectTitle,
    proposedTitle,
    currentDepth: input.currentDepth,
    targetDepth,
    targetDepthTag,
    blueprintDesiredDepth,
    recommendedWeeklyMinutes,
    carriedConceptIds,
    inheritedPrerequisiteKeys,
    carriedPrerequisites: boundedCarried,
  })
}
