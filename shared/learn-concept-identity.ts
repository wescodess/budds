import { v, type Infer } from 'convex/values'
import { z } from 'zod'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
} from './learn-phase-e-capabilities'
import { learnMeasurementIndexName } from './learn-v2-measurement-storage-manifest'
import {
  learnCodeSchema,
  learnDigestSchema,
  learnIdSchema,
  learnRevisionSchema,
  learnTimestampSchema,
  learnVersionSchema,
} from './learn-v2-responses'

export { LEARN_CONCEPT_MAPPING_POLICY_VERSION }

export const LEARN_CONCEPT_IDENTITY_LIMITS = Object.freeze({
  cleanupBatchSize: LEARN_PHASE_E_CLEANUP_BATCH_SIZE,
  maxCapabilityLinksPerSubject: 8,
  maxRubricCriteriaPerComponent: 8,
  maxObjectivesPerBlueprint: 15,
  maxDisambiguators: 8,
  maxInclusions: 8,
  maxExclusions: 8,
  maxAliases: 8,
  maxLabelCodeUnits: 160,
  maxDefinitionCodeUnits: 1_000,
  maxReasonCodeUnits: 500,
  maxKeyCodeUnits: 128,
} as const)

export const LEARN_CONCEPT_DEPTHS = Object.freeze(['foundational', 'working', 'advanced', 'unknown'] as const)
export const LEARN_CONCEPT_TRANSFER_DEMANDS = Object.freeze(['near', 'far', 'mixed', 'unknown'] as const)
export const LEARN_CONCEPT_SUPPORT_MODES = Object.freeze(['unassisted', 'guided', 'open_reference', 'unknown'] as const)
export const LEARN_CONCEPT_MAPPING_RELATIONS = Object.freeze(['exact', 'narrower', 'broader', 'overlaps', 'related'] as const)
export const LEARN_CONCEPT_MAPPING_STATES = Object.freeze(['suggested', 'approved', 'rejected', 'disputed', 'revoked'] as const)
export const LEARN_CONCEPT_MAPPING_AUTHORITIES = Object.freeze([
  'model_suggestion',
  'clone_inheritance',
  'learner_approval',
  'learner_dispute',
  'learner_revocation',
  'learner_rejection',
  'learner_correction',
  'system_invalidation',
] as const)
export const LEARN_CONCEPT_SUBJECT_KINDS = Object.freeze([
  'blueprint_objective',
  'cross_feature_contribution',
  'assessed_response_component',
] as const)
export const LEARN_CONCEPT_STATUSES = Object.freeze(['active', 'superseded', 'archived'] as const)
export const LEARN_CONCEPT_OBSERVATION_USE_KINDS = Object.freeze(['knowledge', 'support_only'] as const)
export const LEARN_CONCEPT_OBSERVATION_STATUSES = Object.freeze(['admitted', 'withdrawn', 'disputed', 'invalidated'] as const)
export const LEARN_CONCEPT_DEPENDENCY_KINDS = Object.freeze([
  'source_snapshot',
  'source_excerpt',
  'blueprint_revision',
  'objective',
  'submission',
  'thread',
  'contribution',
] as const)

// Convex validators
export const learnConceptDepthValidator = v.union(
  v.literal('foundational'),
  v.literal('working'),
  v.literal('advanced'),
  v.literal('unknown'),
)
export const learnConceptTransferDemandValidator = v.union(
  v.literal('near'),
  v.literal('far'),
  v.literal('mixed'),
  v.literal('unknown'),
)
export const learnConceptSupportModeValidator = v.union(
  v.literal('unassisted'),
  v.literal('guided'),
  v.literal('open_reference'),
  v.literal('unknown'),
)
export const learnConceptMappingRelationValidator = v.union(
  v.literal('exact'),
  v.literal('narrower'),
  v.literal('broader'),
  v.literal('overlaps'),
  v.literal('related'),
)
export const learnConceptMappingStateValidator = v.union(
  v.literal('suggested'),
  v.literal('approved'),
  v.literal('rejected'),
  v.literal('disputed'),
  v.literal('revoked'),
)
export const learnConceptMappingAuthorityValidator = v.union(
  v.literal('model_suggestion'),
  v.literal('clone_inheritance'),
  v.literal('learner_approval'),
  v.literal('learner_dispute'),
  v.literal('learner_revocation'),
  v.literal('learner_rejection'),
  v.literal('learner_correction'),
  v.literal('system_invalidation'),
)
export const learnConceptSubjectKindValidator = v.union(
  v.literal('blueprint_objective'),
  v.literal('cross_feature_contribution'),
  v.literal('assessed_response_component'),
)
export const learnConceptStatusValidator = v.union(
  v.literal('active'),
  v.literal('superseded'),
  v.literal('archived'),
)
export const learnConceptObservationUseKindValidator = v.union(
  v.literal('knowledge'),
  v.literal('support_only'),
)
export const learnConceptObservationStatusValidator = v.union(
  v.literal('admitted'),
  v.literal('withdrawn'),
  v.literal('disputed'),
  v.literal('invalidated'),
)
export const learnConceptDependencyKindValidator = v.union(
  v.literal('source_snapshot'),
  v.literal('source_excerpt'),
  v.literal('blueprint_revision'),
  v.literal('objective'),
  v.literal('submission'),
  v.literal('thread'),
  v.literal('contribution'),
)

export type LearnConceptDepth = Infer<typeof learnConceptDepthValidator>
export type LearnConceptTransferDemand = Infer<typeof learnConceptTransferDemandValidator>
export type LearnConceptSupportMode = Infer<typeof learnConceptSupportModeValidator>
export type LearnConceptMappingRelation = Infer<typeof learnConceptMappingRelationValidator>
export type LearnConceptMappingState = Infer<typeof learnConceptMappingStateValidator>
export type LearnConceptMappingAuthority = Infer<typeof learnConceptMappingAuthorityValidator>
export type LearnConceptSubjectKind = Infer<typeof learnConceptSubjectKindValidator>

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

export const learnConceptDepthSchema = z.enum(LEARN_CONCEPT_DEPTHS)
export const learnConceptTransferDemandSchema = z.enum(LEARN_CONCEPT_TRANSFER_DEMANDS)
export const learnConceptSupportModeSchema = z.enum(LEARN_CONCEPT_SUPPORT_MODES)
export const learnConceptMappingRelationSchema = z.enum(LEARN_CONCEPT_MAPPING_RELATIONS)
export const learnConceptMappingStateSchema = z.enum(LEARN_CONCEPT_MAPPING_STATES)
export const learnConceptMappingAuthoritySchema = z.enum(LEARN_CONCEPT_MAPPING_AUTHORITIES)
export const learnConceptSubjectKindSchema = z.enum(LEARN_CONCEPT_SUBJECT_KINDS)

export const learnCapabilityContractInputSchema = z.strictObject({
  policyVersion: z.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION).default(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  operation: boundedTextSchema(200),
  coverageSummary: boundedTextSchema(500).optional(),
  exclusions: z.array(boundedTextSchema(200)).max(LEARN_CONCEPT_IDENTITY_LIMITS.maxExclusions).optional(),
  depth: learnConceptDepthSchema.optional(),
  assumptionsContext: boundedTextSchema(500).optional(),
  transferDemand: learnConceptTransferDemandSchema.optional(),
  permittedSupport: learnConceptSupportModeSchema.optional(),
  responseRequirement: boundedTextSchema(300).optional(),
  scoringDemandDigest: learnDigestSchema.optional(),
  assessmentContractVersion: learnVersionSchema.optional(),
  criterionKeys: z.array(criterionKeySchema)
    .max(LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent)
    .refine(values => new Set(values).size === values.length, 'Duplicate criterion keys')
    .optional(),
})

export type LearnCapabilityContractInput = z.input<typeof learnCapabilityContractInputSchema>

export type CanonicalCapabilityContract = Readonly<{
  assessmentContractVersion: string
  assumptionsContext: string
  coverageSummary: string
  criterionKeys: readonly string[]
  depth: LearnConceptDepth
  exclusions: readonly string[]
  operation: string
  permittedSupport: LearnConceptSupportMode
  policyVersion: typeof LEARN_CONCEPT_MAPPING_POLICY_VERSION
  responseRequirement: string
  scoringDemandDigest: string
  transferDemand: LearnConceptTransferDemand
}>

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function normalizeToken(value: string | undefined): string {
  if (value === undefined) return 'unknown'
  return value.trim().replace(/\s+/gu, ' ')
}

function normalizeStringList(values: readonly string[] | undefined): readonly string[] {
  if (!values || values.length === 0) return Object.freeze([])
  const normalized = [...new Set(values.map(item => item.trim().replace(/\s+/gu, ' ')))].sort()
  return Object.freeze(normalized)
}

/**
 * Canonicalizes a Capability Contract descriptor per #473.
 * Missing depth or demand fields always resolve to `'unknown'`, never a default.
 * Keys are ordered alphabetically and serialized via key-sorted canonical JSON
 * to align with `canonicalPrivacyJson` / `privacyDigest` / `sha256LearnDigest`.
 */
export function canonicalizeCapabilityContract(input: LearnCapabilityContractInput): {
  readonly normalized: CanonicalCapabilityContract
  readonly canonicalJson: string
} {
  const parsed = learnCapabilityContractInputSchema.parse(input)
  const normalized: CanonicalCapabilityContract = Object.freeze({
    assessmentContractVersion: parsed.assessmentContractVersion ?? 'unknown',
    assumptionsContext: normalizeToken(parsed.assumptionsContext),
    coverageSummary: normalizeToken(parsed.coverageSummary),
    criterionKeys: parsed.criterionKeys ? Object.freeze([...parsed.criterionKeys].sort()) : Object.freeze([]),
    depth: parsed.depth ?? 'unknown',
    exclusions: normalizeStringList(parsed.exclusions),
    operation: normalizeToken(parsed.operation),
    permittedSupport: parsed.permittedSupport ?? 'unknown',
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    responseRequirement: normalizeToken(parsed.responseRequirement),
    scoringDemandDigest: parsed.scoringDemandDigest ?? 'unknown',
    transferDemand: parsed.transferDemand ?? 'unknown',
  })
  return {
    normalized,
    canonicalJson: canonicalJson(normalized),
  }
}

const ALLOWED_AUTHORITIES_BY_MAPPING_STATE: Readonly<
  Record<LearnConceptMappingState, readonly LearnConceptMappingAuthority[]>
> = Object.freeze({
  suggested: Object.freeze(['model_suggestion'] as const),
  approved: Object.freeze(['clone_inheritance', 'learner_approval', 'learner_correction'] as const),
  rejected: Object.freeze(['learner_rejection', 'learner_correction'] as const),
  disputed: Object.freeze(['learner_dispute', 'system_invalidation'] as const),
  revoked: Object.freeze(['learner_revocation', 'system_invalidation', 'learner_correction'] as const),
})

export const learnConceptMappingInputSchema = z.strictObject({
  policyVersion: z.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  subjectKind: learnConceptSubjectKindSchema,
  subjectKey: boundedTextSchema(LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits),
  subjectRevision: learnRevisionSchema,
  subjectDigest: learnDigestSchema,
  conceptId: learnIdSchema<'learnConcepts'>(),
  conceptRevision: learnRevisionSchema,
  capabilityId: learnIdSchema<'learnConceptCapabilities'>(),
  capabilityDemandDigest: learnDigestSchema,
  relation: learnConceptMappingRelationSchema,
  state: learnConceptMappingStateSchema,
  authority: learnConceptMappingAuthoritySchema,
  transitivelyDerived: z.literal(false).default(false),
  coveredCriterionKeys: z.array(criterionKeySchema)
    .max(LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent)
    .refine(values => new Set(values).size === values.length, 'Duplicate covered criterion keys')
    .default([]),
  modelSuggestion: z.strictObject({
    modelVersion: learnVersionSchema,
    policyVersion: learnVersionSchema,
    inputDigest: learnDigestSchema,
    definitionDigest: learnDigestSchema,
    demandDigest: learnDigestSchema,
    confidence: z.number().finite().min(0).max(1),
  }).optional(),
  cloneLineage: z.strictObject({
    sourceObjectiveId: learnIdSchema<'learnObjectives'>(),
    sourceMappingId: learnIdSchema<'learnConceptMappings'>(),
    sourceDefinitionDigest: learnDigestSchema,
    sourceDemandDigest: learnDigestSchema,
    sourceApprovalVerified: z.literal(true),
  }).optional(),
  equivalenceBasis: boundedTextSchema(LEARN_CONCEPT_IDENTITY_LIMITS.maxReasonCodeUnits).optional(),
}).superRefine((value, ctx) => {
  // #473: Enforce valid (state, authority) pairs across every mapping decision state.
  const allowedAuthorities = ALLOWED_AUTHORITIES_BY_MAPPING_STATE[value.state]
  if (!allowedAuthorities.includes(value.authority)) {
    ctx.addIssue({
      code: 'custom',
      path: ['authority'],
      message: value.state === 'approved' && value.authority === 'model_suggestion'
        ? 'Model suggestions cannot auto-approve concept mappings'
        : `Authority "${value.authority}" is not permitted for mapping state "${value.state}"`,
    })
  }
  if (value.authority === 'model_suggestion' && !value.modelSuggestion) {
    ctx.addIssue({
      code: 'custom',
      path: ['modelSuggestion'],
      message: 'Model suggestions must record input, definition, demand digests, model/policy version, and confidence',
    })
  }
  if (value.authority === 'clone_inheritance') {
    if (value.subjectKind !== 'blueprint_objective') {
      ctx.addIssue({
        code: 'custom',
        path: ['subjectKind'],
        message: 'Clone-inherited approval is only permitted for blueprint_objective subjects',
      })
    }
    if (!value.cloneLineage) {
      ctx.addIssue({
        code: 'custom',
        path: ['cloneLineage'],
        message: 'Clone-inherited approval must record source lineage and verified demand equality',
      })
    } else if (value.cloneLineage.sourceDemandDigest !== value.capabilityDemandDigest) {
      ctx.addIssue({
        code: 'custom',
        path: ['cloneLineage', 'sourceDemandDigest'],
        message: 'Clone-inherited approval requires sourceDemandDigest to match capabilityDemandDigest',
      })
    }
  }
  if (
    value.state === 'approved'
    && value.relation === 'exact'
    && (value.authority === 'learner_approval' || value.authority === 'learner_correction')
    && !value.equivalenceBasis
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['equivalenceBasis'],
      message: 'Learner-approved or corrected exact mapping must record an equivalence basis',
    })
  }
  if (value.subjectKind === 'assessed_response_component' && value.coveredCriterionKeys.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['coveredCriterionKeys'],
      message: 'Assessed response component mappings must pin at least one covered criterion key',
    })
  }
})

export type LearnConceptMappingInput = z.input<typeof learnConceptMappingInputSchema>
export type LearnConceptMappingContract = z.output<typeof learnConceptMappingInputSchema>

export function validateConceptMapping(input: unknown): LearnConceptMappingContract {
  return learnConceptMappingInputSchema.parse(input)
}

export const learnConceptObservationQualificationInputSchema = z.strictObject({
  mappingState: learnConceptMappingStateSchema,
  mappingRelation: learnConceptMappingRelationSchema,
  subjectKind: learnConceptSubjectKindSchema,
  assessedCapability: z.boolean(),
  t0Backed: z.boolean(),
  unassisted: z.union([z.boolean(), z.literal('unknown')]),
  serverScoredValid: z.boolean(),
  completePins: z.boolean(),
  caseClean: z.union([z.boolean(), z.literal('unknown')]),
  disputed: z.boolean(),
  revoked: z.boolean(),
  factualContributionOnly: z.boolean().default(false),
  compoundTotalOnly: z.boolean().default(false),
})

export type LearnConceptObservationQualificationInput = z.input<typeof learnConceptObservationQualificationInputSchema>

export type LearnConceptObservationQualificationResult =
  | { readonly eligible: true, readonly reasonCode: 'admitted_exact_assessed_capability' }
  | { readonly eligible: false, readonly reasonCode: string }

/**
 * Pure #473 eligibility gate deciding whether an observation may enter a
 * cross-topic Knowledge estimate. Never grants mastery or prerequisite credit.
 */
export function qualifiesConceptObservation(
  input: LearnConceptObservationQualificationInput,
): LearnConceptObservationQualificationResult {
  const parsed = learnConceptObservationQualificationInputSchema.parse(input)
  if (parsed.revoked || parsed.mappingState === 'revoked') {
    return { eligible: false, reasonCode: 'mapping_revoked' }
  }
  if (parsed.disputed || parsed.mappingState === 'disputed') {
    return { eligible: false, reasonCode: 'mapping_disputed' }
  }
  if (parsed.mappingState !== 'approved') {
    return { eligible: false, reasonCode: 'mapping_not_approved' }
  }
  if (parsed.mappingRelation !== 'exact') {
    return { eligible: false, reasonCode: 'mapping_not_exact' }
  }
  if (parsed.factualContributionOnly || parsed.subjectKind === 'cross_feature_contribution') {
    return { eligible: false, reasonCode: 'contribution_context_only' }
  }
  if (!parsed.assessedCapability) {
    return { eligible: false, reasonCode: 'not_assessed_capability' }
  }
  if (parsed.compoundTotalOnly) {
    return { eligible: false, reasonCode: 'compound_total_excluded' }
  }
  if (!parsed.t0Backed) {
    return { eligible: false, reasonCode: 'missing_t0_support' }
  }
  if (parsed.unassisted !== true) {
    return { eligible: false, reasonCode: parsed.unassisted === 'unknown' ? 'assistance_unknown' : 'assisted_excluded' }
  }
  if (parsed.caseClean !== true) {
    return { eligible: false, reasonCode: parsed.caseClean === 'unknown' ? 'case_novelty_unknown' : 'case_not_clean' }
  }
  if (!parsed.serverScoredValid) {
    return { eligible: false, reasonCode: 'score_not_valid' }
  }
  if (!parsed.completePins) {
    return { eligible: false, reasonCode: 'incomplete_pins' }
  }
  return { eligible: true, reasonCode: 'admitted_exact_assessed_capability' }
}

// Convex table field definitions (strictly zero v.any())
export const learnConceptFields = {
  userId: v.string(),
  conceptKey: v.string(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  status: learnConceptStatusValidator,
  currentRevision: v.number(),
  label: v.string(),
  aliases: v.array(v.string()),
  canonicalDefinition: v.string(),
  disambiguators: v.array(v.string()),
  inclusions: v.array(v.string()),
  exclusions: v.array(v.string()),
  definitionDigest: v.string(),
  supersededByConceptId: v.optional(v.id('learnConcepts')),
  supersedesConceptId: v.optional(v.id('learnConcepts')),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnConceptRevisionFields = {
  userId: v.string(),
  conceptId: v.id('learnConcepts'),
  revision: v.number(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  changeKind: v.union(v.literal('created'), v.literal('renamed'), v.literal('clarified'), v.literal('superseded'), v.literal('archived')),
  label: v.string(),
  aliases: v.array(v.string()),
  canonicalDefinition: v.string(),
  disambiguators: v.array(v.string()),
  inclusions: v.array(v.string()),
  exclusions: v.array(v.string()),
  definitionDigest: v.string(),
  createdAt: v.number(),
}

export const learnConceptCapabilityFields = {
  userId: v.string(),
  conceptId: v.id('learnConcepts'),
  capabilityKey: v.string(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  operation: v.string(),
  coverageSummary: v.string(),
  exclusions: v.array(v.string()),
  depth: learnConceptDepthValidator,
  assumptionsContext: v.string(),
  transferDemand: learnConceptTransferDemandValidator,
  permittedSupport: learnConceptSupportModeValidator,
  responseRequirement: v.string(),
  scoringDemandDigest: v.string(),
  assessmentContractVersion: v.string(),
  criterionKeys: v.array(v.string()),
  demandDigest: v.string(),
  createdAt: v.number(),
}

export const learnConceptMappingFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  subjectKind: learnConceptSubjectKindValidator,
  subjectKey: v.string(),
  subjectRevision: v.number(),
  subjectDigest: v.string(),
  learningVoidId: v.optional(v.id('learningVoids')),
  blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  objectiveId: v.optional(v.id('learnObjectives')),
  threadId: v.optional(v.id('learningThreads')),
  contributionId: v.optional(v.id('learningThreadContributions')),
  submissionId: v.optional(v.id('learnResponses')),
  conceptId: v.id('learnConcepts'),
  conceptRevision: v.number(),
  capabilityId: v.id('learnConceptCapabilities'),
  capabilityDemandDigest: v.string(),
  relation: learnConceptMappingRelationValidator,
  state: learnConceptMappingStateValidator,
  authority: learnConceptMappingAuthorityValidator,
  mappingRevision: v.number(),
  mappingEpoch: v.number(),
  coveredCriterionKeys: v.array(v.string()),
  equivalenceBasis: v.optional(v.string()),
  cloneSourceObjectiveId: v.optional(v.id('learnObjectives')),
  cloneSourceMappingId: v.optional(v.id('learnConceptMappings')),
  modelSuggestion: v.optional(v.object({
    modelVersion: v.string(),
    policyVersion: v.string(),
    inputDigest: v.string(),
    definitionDigest: v.string(),
    demandDigest: v.string(),
    confidence: v.number(),
  })),
  lastEventSequence: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnConceptMappingEventFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  mappingId: v.id('learnConceptMappings'),
  conceptId: v.id('learnConcepts'),
  capabilityId: v.id('learnConceptCapabilities'),
  learningVoidId: v.optional(v.id('learningVoids')),
  sequence: v.number(),
  eventKind: v.union(
    v.literal('proposed'),
    v.literal('approved'),
    v.literal('rejected'),
    v.literal('disputed'),
    v.literal('revoked'),
    v.literal('corrected'),
    v.literal('invalidated'),
  ),
  actor: v.union(v.literal('owner'), v.literal('server'), v.literal('model')),
  authority: learnConceptMappingAuthorityValidator,
  previousState: v.optional(learnConceptMappingStateValidator),
  nextState: learnConceptMappingStateValidator,
  relation: learnConceptMappingRelationValidator,
  reasonCode: v.string(),
  subjectKey: v.string(),
  subjectRevision: v.number(),
  subjectDigest: v.string(),
  conceptRevision: v.number(),
  capabilityDemandDigest: v.string(),
  supersededEventId: v.optional(v.id('learnConceptMappingEvents')),
  idempotencyKeyHash: v.optional(v.string()),
  requestDigest: v.optional(v.string()),
  createdAt: v.number(),
}

export const learnConceptObservationLinkFields = {
  userId: v.string(),
  policyVersion: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  targetKey: v.string(),
  conceptId: v.id('learnConcepts'),
  conceptRevision: v.number(),
  capabilityId: v.id('learnConceptCapabilities'),
  capabilityDemandDigest: v.string(),
  mappingId: v.id('learnConceptMappings'),
  mappingRevision: v.number(),
  mappingEpoch: v.number(),
  useKind: learnConceptObservationUseKindValidator,
  status: learnConceptObservationStatusValidator,
  learningVoidId: v.optional(v.id('learningVoids')),
  blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  objectiveId: v.optional(v.id('learnObjectives')),
  threadId: v.optional(v.id('learningThreads')),
  submissionId: v.id('learnResponses'),
  scoringExecutionId: v.optional(v.id('learnScoringExecutions')),
  attemptId: v.optional(v.id('masteryAttempts')),
  caseId: v.optional(v.id('learnAssessmentCases')),
  componentKey: v.string(),
  componentRosterSize: v.number(),
  passed: v.optional(v.boolean()),
  usedSubstantiveHelp: v.optional(v.union(v.boolean(), v.literal('unknown'))),
  confidenceRating: v.optional(v.number()),
  misconceptionTags: v.optional(v.array(v.string())),
  heldOutMeasurement: v.boolean(),
  knowledgeResetEpoch: v.number(),
  supportResetEpoch: v.number(),
  acceptedAt: v.number(),
  availableAt: v.number(),
  invalidatedAt: v.optional(v.number()),
  invalidationReason: v.optional(v.string()),
  createdAt: v.number(),
}

export const learnConceptDependencyFields = {
  userId: v.string(),
  conceptId: v.id('learnConcepts'),
  mappingId: v.optional(v.id('learnConceptMappings')),
  observationLinkId: v.optional(v.id('learnConceptObservationLinks')),
  learningVoidId: v.optional(v.id('learningVoids')),
  dependencyKind: learnConceptDependencyKindValidator,
  sourceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
  sourceExcerptId: v.optional(v.id('learnSourceExcerpts')),
  blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
  objectiveId: v.optional(v.id('learnObjectives')),
  submissionId: v.optional(v.id('learnResponses')),
  threadId: v.optional(v.id('learningThreads')),
  contributionId: v.optional(v.id('learningThreadContributions')),
  pinnedRevision: v.number(),
  invalidatedAt: v.optional(v.number()),
  invalidationReason: v.optional(v.string()),
  createdAt: v.number(),
}

type ConceptStorageEntry = {
  table: string
  parentField?: string
  parentIndex?: string
  retention: 'evidence_identity' | 'owner_inventory' | 'immutable_revision' | 'attempt_ledger' | 'response_history'
  export: 'metadata_only'
  withheldFields: readonly string[]
  voidDeletion: 'delete' | 'detach' | 'preserve'
  accountDeletion: 'delete'
  sourcePurge?: 'invalidate_dependency'
  indexes: readonly (readonly string[])[]
}

// Child-first order defines bounded account deletion and Void cleanup order (batches of 8).
export const LEARN_CONCEPT_STORAGE_MANIFEST = [
  {
    table: 'learnConceptDependencies',
    parentField: 'conceptId',
    parentIndex: 'by_userId_and_conceptId',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['sourceSnapshotId', 'sourceExcerptId'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_dependency',
    indexes: [
      ['userId', 'conceptId'],
      ['userId', 'mappingId'],
      ['userId', 'learningVoidId'],
      ['userId', 'sourceSnapshotId', 'invalidatedAt'],
      ['userId', 'sourceExcerptId', 'invalidatedAt'],
      ['userId', 'submissionId', 'invalidatedAt'],
      ['userId', 'threadId', 'invalidatedAt'],
    ],
  },
  {
    table: 'learnConceptObservationLinks',
    parentField: 'mappingId',
    parentIndex: 'by_userId_and_mappingId',
    retention: 'response_history',
    export: 'metadata_only',
    withheldFields: ['heldOutMeasurement', 'scoringExecutionId'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    sourcePurge: 'invalidate_dependency',
    indexes: [
      ['userId', 'targetKey', 'useKind', 'status', 'acceptedAt'],
      ['userId', 'targetKey', 'acceptedAt'],
      ['userId', 'targetKey', 'caseId'],
      ['userId', 'mappingId'],
      ['userId', 'submissionId', 'componentKey'],
      ['userId', 'learningVoidId'],
      ['userId', 'threadId'],
      ['userId', 'caseId'],
    ],
  },
  {
    table: 'learnConceptMappingEvents',
    parentField: 'mappingId',
    parentIndex: 'by_userId_and_mappingId_and_sequence',
    retention: 'attempt_ledger',
    export: 'metadata_only',
    withheldFields: ['idempotencyKeyHash', 'requestDigest', 'subjectDigest', 'capabilityDemandDigest'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'mappingId', 'sequence'],
      ['userId', 'conceptId', 'createdAt'],
      ['userId', 'idempotencyKeyHash'],
      ['userId', 'learningVoidId'],
    ],
  },
  {
    table: 'learnConceptMappings',
    parentField: 'conceptId',
    parentIndex: 'by_userId_and_conceptId_and_capabilityId_and_state',
    retention: 'evidence_identity',
    export: 'metadata_only',
    withheldFields: ['subjectDigest', 'capabilityDemandDigest', 'modelSuggestion'],
    voidDeletion: 'delete',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'subjectKey'],
      ['userId', 'subjectKey', 'state'],
      ['userId', 'conceptId', 'capabilityId', 'state'],
      ['userId', 'objectiveId'],
      ['userId', 'learningVoidId'],
      ['userId', 'blueprintRevisionId'],
      ['userId', 'threadId'],
    ],
  },
  {
    table: 'learnConceptCapabilities',
    parentField: 'conceptId',
    parentIndex: 'by_userId_and_conceptId_and_demandDigest',
    retention: 'immutable_revision',
    export: 'metadata_only',
    withheldFields: ['scoringDemandDigest', 'demandDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'conceptId', 'demandDigest'],
      ['userId', 'conceptId', 'depth'],
      ['userId', 'capabilityKey'],
    ],
  },
  {
    table: 'learnConceptRevisions',
    parentField: 'conceptId',
    parentIndex: 'by_userId_and_conceptId_and_revision',
    retention: 'immutable_revision',
    export: 'metadata_only',
    withheldFields: ['definitionDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'conceptId', 'revision'],
    ],
  },
  {
    table: 'learnConcepts',
    retention: 'owner_inventory',
    export: 'metadata_only',
    withheldFields: ['definitionDigest'],
    voidDeletion: 'preserve',
    accountDeletion: 'delete',
    indexes: [
      ['userId', 'conceptKey'],
      ['userId', 'status', 'updatedAt'],
    ],
  },
] as const satisfies readonly ConceptStorageEntry[]

export type LearnConceptCollection = typeof LEARN_CONCEPT_STORAGE_MANIFEST[number]['table']
export const LEARN_CONCEPT_COLLECTIONS: readonly LearnConceptCollection[] = Object.freeze(
  LEARN_CONCEPT_STORAGE_MANIFEST.map(entry => entry.table),
)

const conceptCollectionSet = new Set<string>(LEARN_CONCEPT_COLLECTIONS)
export function isLearnConceptCollection(value: string): value is LearnConceptCollection {
  return conceptCollectionSet.has(value)
}

export function learnConceptIndexName(table: LearnConceptCollection, fields: readonly string[]) {
  return learnMeasurementIndexName(table, fields)
}

export const learnConceptEventReceiptSchema = z.strictObject({
  mappingId: learnIdSchema<'learnConceptMappings'>(),
  sequence: z.number().int().min(1),
  state: learnConceptMappingStateSchema,
  reasonCode: learnCodeSchema,
  createdAt: learnTimestampSchema,
}).readonly()
