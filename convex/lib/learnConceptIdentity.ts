import { v } from 'convex/values'
import {
  canonicalizeCapabilityContract,
  LEARN_CONCEPT_IDENTITY_LIMITS,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  learnConceptDepthValidator,
  learnConceptMappingAuthorityValidator,
  learnConceptMappingRelationValidator,
  learnConceptMappingStateValidator,
  learnConceptObservationStatusValidator,
  learnConceptObservationUseKindValidator,
  learnConceptStatusValidator,
  learnConceptSubjectKindValidator,
  learnConceptSupportModeValidator,
  learnConceptTransferDemandValidator,
  learnConceptEventReceiptSchema,
  qualifiesConceptObservation,
  validateConceptMapping,
  type LearnCapabilityContractInput,
  type LearnConceptMappingAuthority,
  type LearnConceptMappingRelation,
  type LearnConceptMappingState,
  type LearnConceptSubjectKind,
} from '../../shared/learn-concept-identity'
import {
  LearnAccessError,
  LearnInputValidationError,
} from '../../shared/learn-v2-errors'
import {
  sha256LearnDigest,
  sha256LearnHex,
} from '../../shared/learn-v2-learner-brief'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

export const CONCEPT_IDENTITY_DISABLED_RESPONSE = Object.freeze({
  version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  status: 'disabled' as const,
  reasonCodes: ['disabled' as const],
})

export const conceptIdentityDisabledResponseValidator = v.object({
  version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
  status: v.literal('disabled'),
  reasonCodes: v.array(v.literal('disabled')),
})

export const capabilityContractInputValidator = v.object({
  operation: v.string(),
  coverageSummary: v.optional(v.string()),
  exclusions: v.optional(v.array(v.string())),
  depth: v.optional(learnConceptDepthValidator),
  assumptionsContext: v.optional(v.string()),
  transferDemand: v.optional(learnConceptTransferDemandValidator),
  permittedSupport: v.optional(learnConceptSupportModeValidator),
  responseRequirement: v.optional(v.string()),
  scoringDemandDigest: v.optional(v.string()),
  assessmentContractVersion: v.optional(v.string()),
  criterionKeys: v.optional(v.array(v.string())),
})

export const modelSuggestionInputValidator = v.object({
  modelVersion: v.string(),
  policyVersion: v.string(),
  inputDigest: v.string(),
  definitionDigest: v.string(),
  demandDigest: v.string(),
  confidence: v.number(),
})

export const conceptMeaningRelationValidator = v.union(
  v.literal('narrower'),
  v.literal('broader'),
  v.literal('overlaps'),
  v.literal('related'),
)

export type ConceptMeaningRelation = 'narrower' | 'broader' | 'overlaps' | 'related'

export const conceptMappingReceiptValidator = v.object({
  mappingId: v.id('learnConceptMappings'),
  sequence: v.number(),
  state: learnConceptMappingStateValidator,
  reasonCode: v.string(),
  createdAt: v.number(),
  mappingRevision: v.number(),
  mappingEpoch: v.number(),
  replayed: v.boolean(),
})

export type ConceptMappingReceipt = {
  readonly mappingId: Id<'learnConceptMappings'>
  readonly sequence: number
  readonly state: LearnConceptMappingState
  readonly reasonCode: string
  readonly createdAt: number
  readonly mappingRevision: number
  readonly mappingEpoch: number
  readonly replayed: boolean
}

const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u
const REASON_CODE_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/u
const LIVE_MAPPING_STATES = new Set<LearnConceptMappingState>(['suggested', 'approved', 'disputed'])
const MAX_DEPENDENCY_INVALIDATION_BATCH = 64
const MAX_OWNER_CONCEPT_LIST_LIMIT = 64
const DEFAULT_OWNER_CONCEPT_LIST_LIMIT = 32

function assertValidOwnerUserId(userId: string): void {
  if (!userId || userId.trim().length === 0) {
    throw new LearnAccessError('Unauthenticated')
  }
}

function normalizeBoundedText(
  value: string,
  field: string,
  maxCodeUnits: number,
): string {
  if (CONTROL_CHARS_RE.test(value)) {
    throw new LearnInputValidationError(`${field} contains prohibited control or format characters`)
  }
  const normalized = value.trim().replace(/\s+/gu, ' ')
  if (normalized.length === 0) {
    throw new LearnInputValidationError(`${field} must not be blank`)
  }
  if (normalized.length > maxCodeUnits) {
    throw new LearnInputValidationError(`${field} exceeds ${maxCodeUnits} code units`)
  }
  return normalized
}

function normalizeBoundedList(
  values: readonly string[] | undefined,
  field: string,
  maxItems: number,
  maxItemCodeUnits: number,
): string[] {
  if (!values || values.length === 0) return []
  if (values.length > maxItems) {
    throw new LearnInputValidationError(`${field} exceeds maximum of ${maxItems} items`)
  }
  const normalized = values.map((item, idx) =>
    normalizeBoundedText(item, `${field}[${idx}]`, maxItemCodeUnits),
  )
  return [...new Set(normalized)].sort()
}

function normalizeReasonCode(value: string | undefined, fallback: string): string {
  const code = (value ?? fallback).trim()
  if (!REASON_CODE_RE.test(code)) {
    throw new LearnInputValidationError('Invalid reasonCode format')
  }
  return code
}

function normalizeIdempotencyKey(value: string): string {
  return normalizeBoundedText(value, 'idempotencyKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
}

function assertPositiveInt(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new LearnInputValidationError(`${field} must be a positive integer`)
  }
}

export function buildConceptTargetKey(
  conceptId: Id<'learnConcepts'>,
  capabilityId: Id<'learnConceptCapabilities'>,
): string {
  return `concept:${conceptId}:capability:${capabilityId}`
}

export function computeConceptDefinitionDigest(input: {
  canonicalDefinition: string
  disambiguators: readonly string[]
  inclusions: readonly string[]
  exclusions: readonly string[]
}): string {
  return sha256LearnDigest({
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    canonicalDefinition: input.canonicalDefinition,
    disambiguators: [...input.disambiguators].sort(),
    inclusions: [...input.inclusions].sort(),
    exclusions: [...input.exclusions].sort(),
  })
}

export function computeCapabilityDemandDigest(input: LearnCapabilityContractInput): {
  readonly normalized: ReturnType<typeof canonicalizeCapabilityContract>['normalized']
  readonly canonicalJson: string
  readonly demandDigest: string
} {
  try {
    const canonical = canonicalizeCapabilityContract(input)
    return {
      normalized: canonical.normalized,
      canonicalJson: canonical.canonicalJson,
      demandDigest: sha256LearnDigest(canonical.canonicalJson),
    }
  } catch (error) {
    throw new LearnInputValidationError(
      error instanceof Error ? error.message : 'Invalid capability contract',
    )
  }
}

async function ensureOwnerConceptPresenceInTx(
  ctx: MutationCtx,
  userId: string,
  learningVoidId?: Id<'learningVoids'>,
): Promise<void> {
  const user = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (user && user.hasConceptRecords !== true) {
    await ctx.db.patch(user._id, { hasConceptRecords: true })
  }
  if (learningVoidId) {
    const learningVoid = await ctx.db.get(learningVoidId)
    if (!learningVoid || learningVoid.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
    if (learningVoid.hasConceptRecords !== true) {
      await ctx.db.patch(learningVoid._id, { hasConceptRecords: true })
    }
  }
}

export type CreateConceptInput = {
  mode: 'create'
  label: string
  aliases?: readonly string[]
  canonicalDefinition: string
  disambiguators?: readonly string[]
  inclusions?: readonly string[]
  exclusions?: readonly string[]
  learningVoidId?: Id<'learningVoids'>
  supersedesConceptId?: Id<'learnConcepts'>
  relationToPrior?: ConceptMeaningRelation
  markPriorSuperseded?: boolean
  expectedPriorRevision?: number
  initialCapability?: LearnCapabilityContractInput
  now?: number
}

export type RenameConceptInput = {
  mode: 'rename' | 'clarify'
  conceptId: Id<'learnConcepts'>
  expectedRevision: number
  label: string
  aliases?: readonly string[]
  canonicalDefinition?: string
  disambiguators?: readonly string[]
  inclusions?: readonly string[]
  exclusions?: readonly string[]
  now?: number
}

export type MeaningChangeConceptInput = {
  mode: 'meaning_change'
  conceptId: Id<'learnConcepts'>
  expectedRevision: number
  relation: ConceptMeaningRelation
  label: string
  aliases?: readonly string[]
  canonicalDefinition: string
  disambiguators?: readonly string[]
  inclusions?: readonly string[]
  exclusions?: readonly string[]
  markPriorSuperseded?: boolean
  learningVoidId?: Id<'learningVoids'>
  initialCapability?: LearnCapabilityContractInput
  now?: number
}

export type CreateOrUpdateConceptInput =
  | CreateConceptInput
  | RenameConceptInput
  | MeaningChangeConceptInput

export type CreateOrUpdateConceptResult = {
  readonly kind: 'created' | 'renamed' | 'clarified' | 'meaning_changed'
  readonly conceptId: Id<'learnConcepts'>
  readonly conceptKey: string
  readonly revision: number
  readonly definitionDigest: string
  readonly label: string
  readonly status: 'active' | 'superseded' | 'archived'
  readonly previousConceptId?: Id<'learnConcepts'>
  readonly relationToPrior?: ConceptMeaningRelation
  readonly capabilityId?: Id<'learnConceptCapabilities'>
  readonly capabilityDemandDigest?: string
}

async function generateUniqueConceptKeyInTx(
  ctx: MutationCtx,
  userId: string,
  now: number,
): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const entropy = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${now}-${attempt}-${Math.random()}`
    const conceptKey = `concept:${sha256LearnHex(`${userId}:${now}:${attempt}:${entropy}`).slice(0, 32)}`
    const existing = await ctx.db
      .query('learnConcepts')
      .withIndex('by_userId_and_conceptKey', q => q.eq('userId', userId).eq('conceptKey', conceptKey))
      .first()
    if (!existing) return conceptKey
  }
  throw new Error('Unable to allocate unique owner-scoped conceptKey')
}

/**
 * Owner-scoped Concept creation, metadata rename/clarification, and explicit
 * meaning-change supersession per #473 (`learn.concept-mapping.v1`).
 * - Rename preserves `conceptId` via immutable `learnConceptRevisions`.
 * - Meaning change always creates a NEW `conceptId` with an explicit non-exact relation.
 * - Zero global taxonomy or cross-owner deduplication.
 */
export async function createOrUpdateConceptInTx(
  ctx: MutationCtx,
  userId: string,
  input: CreateOrUpdateConceptInput,
): Promise<CreateOrUpdateConceptResult> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()

  if (input.mode !== 'create' && input.mode !== 'meaning_change') {
    assertPositiveInt(input.expectedRevision, 'expectedRevision')
    const existing = await ctx.db.get(input.conceptId)
    if (!existing || existing.userId !== userId) {
      throw new LearnAccessError('Concept not found for authenticated owner')
    }
    if (existing.status !== 'active') {
      throw new LearnInputValidationError(`Cannot ${input.mode} a concept with status "${existing.status}"`)
    }
    if (existing.currentRevision !== input.expectedRevision) {
      throw new LearnInputValidationError(
        `Optimistic concept revision conflict: expected ${input.expectedRevision}, found ${existing.currentRevision}`,
      )
    }

    if (
      input.mode === 'rename'
      && (
        input.canonicalDefinition !== undefined
        || input.disambiguators !== undefined
        || input.inclusions !== undefined
        || input.exclusions !== undefined
      )
    ) {
      throw new LearnInputValidationError(
        'Rename mode cannot modify definition fields; use clarify for non-substantive clarifications or meaning_change for semantic changes',
      )
    }

    const label = normalizeBoundedText(input.label, 'label', LEARN_CONCEPT_IDENTITY_LIMITS.maxLabelCodeUnits)
    const aliases = input.aliases !== undefined
      ? normalizeBoundedList(input.aliases, 'aliases', LEARN_CONCEPT_IDENTITY_LIMITS.maxAliases, LEARN_CONCEPT_IDENTITY_LIMITS.maxLabelCodeUnits)
      : existing.aliases

    const canonicalDefinition = input.mode === 'clarify' && input.canonicalDefinition !== undefined
      ? normalizeBoundedText(input.canonicalDefinition, 'canonicalDefinition', LEARN_CONCEPT_IDENTITY_LIMITS.maxDefinitionCodeUnits)
      : existing.canonicalDefinition
    const disambiguators = input.mode === 'clarify' && input.disambiguators !== undefined
      ? normalizeBoundedList(input.disambiguators, 'disambiguators', LEARN_CONCEPT_IDENTITY_LIMITS.maxDisambiguators, 200)
      : existing.disambiguators
    const inclusions = input.mode === 'clarify' && input.inclusions !== undefined
      ? normalizeBoundedList(input.inclusions, 'inclusions', LEARN_CONCEPT_IDENTITY_LIMITS.maxInclusions, 200)
      : existing.inclusions
    const exclusions = input.mode === 'clarify' && input.exclusions !== undefined
      ? normalizeBoundedList(input.exclusions, 'exclusions', LEARN_CONCEPT_IDENTITY_LIMITS.maxExclusions, 200)
      : existing.exclusions

    const definitionDigest = input.mode === 'rename'
      ? existing.definitionDigest
      : computeConceptDefinitionDigest({ canonicalDefinition, disambiguators, inclusions, exclusions })

    const nextRevision = existing.currentRevision + 1
    await ctx.db.patch(existing._id, {
      currentRevision: nextRevision,
      label,
      aliases,
      canonicalDefinition,
      disambiguators,
      inclusions,
      exclusions,
      definitionDigest,
      updatedAt: now,
    })

    const changeKind = input.mode === 'rename' ? 'renamed' : 'clarified'
    await ctx.db.insert('learnConceptRevisions', {
      userId,
      conceptId: existing._id,
      revision: nextRevision,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      changeKind,
      label,
      aliases,
      canonicalDefinition,
      disambiguators,
      inclusions,
      exclusions,
      definitionDigest,
      createdAt: now,
    })

    return {
      kind: changeKind,
      conceptId: existing._id,
      conceptKey: existing.conceptKey,
      revision: nextRevision,
      definitionDigest,
      label,
      status: existing.status,
    }
  }

  const isMeaningChange = input.mode === 'meaning_change'
  const priorConceptId = isMeaningChange ? input.conceptId : input.supersedesConceptId
  const relationToPrior = isMeaningChange ? input.relation : input.relationToPrior
  const markPriorSuperseded = isMeaningChange
    ? input.markPriorSuperseded !== false
    : input.markPriorSuperseded === true

  if (markPriorSuperseded && !priorConceptId) {
    throw new LearnInputValidationError('markPriorSuperseded requires supersedesConceptId')
  }

  let priorConcept: Doc<'learnConcepts'> | null = null
  if (priorConceptId) {
    if (!relationToPrior) {
      throw new LearnInputValidationError('Meaning change or supersession requires an explicit non-exact relation')
    }
    priorConcept = await ctx.db.get(priorConceptId)
    if (!priorConcept || priorConcept.userId !== userId) {
      throw new LearnAccessError('Prior concept not found for authenticated owner')
    }
    if (markPriorSuperseded && priorConcept.status !== 'active') {
      throw new LearnInputValidationError(
        `Cannot supersede a prior concept with status "${priorConcept.status}"`,
      )
    }
    const expectedPriorRev = isMeaningChange ? input.expectedRevision : input.expectedPriorRevision
    if (markPriorSuperseded && expectedPriorRev === undefined) {
      throw new LearnInputValidationError('expectedPriorRevision is required when marking prior concept superseded')
    }
    if (expectedPriorRev !== undefined) {
      assertPositiveInt(expectedPriorRev, 'expectedPriorRevision')
      if (priorConcept.currentRevision !== expectedPriorRev) {
        throw new LearnInputValidationError(
          `Optimistic prior concept revision conflict: expected ${expectedPriorRev}, found ${priorConcept.currentRevision}`,
        )
      }
    }
  } else if (relationToPrior !== undefined) {
    throw new LearnInputValidationError('relationToPrior requires supersedesConceptId')
  }

  const label = normalizeBoundedText(input.label, 'label', LEARN_CONCEPT_IDENTITY_LIMITS.maxLabelCodeUnits)
  const aliases = normalizeBoundedList(input.aliases, 'aliases', LEARN_CONCEPT_IDENTITY_LIMITS.maxAliases, LEARN_CONCEPT_IDENTITY_LIMITS.maxLabelCodeUnits)
  const canonicalDefinition = normalizeBoundedText(input.canonicalDefinition, 'canonicalDefinition', LEARN_CONCEPT_IDENTITY_LIMITS.maxDefinitionCodeUnits)
  const disambiguators = normalizeBoundedList(input.disambiguators, 'disambiguators', LEARN_CONCEPT_IDENTITY_LIMITS.maxDisambiguators, 200)
  const inclusions = normalizeBoundedList(input.inclusions, 'inclusions', LEARN_CONCEPT_IDENTITY_LIMITS.maxInclusions, 200)
  const exclusions = normalizeBoundedList(input.exclusions, 'exclusions', LEARN_CONCEPT_IDENTITY_LIMITS.maxExclusions, 200)
  const definitionDigest = computeConceptDefinitionDigest({
    canonicalDefinition,
    disambiguators,
    inclusions,
    exclusions,
  })

  if (priorConcept && definitionDigest === priorConcept.definitionDigest) {
    throw new LearnInputValidationError('Meaning change requires an updated semantic definition; use rename for label-only changes')
  }

  await ensureOwnerConceptPresenceInTx(ctx, userId, input.learningVoidId)

  const conceptKey = await generateUniqueConceptKeyInTx(ctx, userId, now)
  const conceptId = await ctx.db.insert('learnConcepts', {
    userId,
    conceptKey,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    status: 'active',
    currentRevision: 1,
    label,
    aliases,
    canonicalDefinition,
    disambiguators,
    inclusions,
    exclusions,
    definitionDigest,
    ...(priorConcept ? { supersedesConceptId: priorConcept._id } : {}),
    createdAt: now,
    updatedAt: now,
  })

  await ctx.db.insert('learnConceptRevisions', {
    userId,
    conceptId,
    revision: 1,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    changeKind: 'created',
    label,
    aliases,
    canonicalDefinition,
    disambiguators,
    inclusions,
    exclusions,
    definitionDigest,
    createdAt: now,
  })

  if (priorConcept && markPriorSuperseded && priorConcept.status === 'active') {
    const priorNextRevision = priorConcept.currentRevision + 1
    await ctx.db.patch(priorConcept._id, {
      status: 'superseded',
      supersededByConceptId: conceptId,
      currentRevision: priorNextRevision,
      updatedAt: now,
    })
    await ctx.db.insert('learnConceptRevisions', {
      userId,
      conceptId: priorConcept._id,
      revision: priorNextRevision,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      changeKind: 'superseded',
      label: priorConcept.label,
      aliases: priorConcept.aliases,
      canonicalDefinition: priorConcept.canonicalDefinition,
      disambiguators: priorConcept.disambiguators,
      inclusions: priorConcept.inclusions,
      exclusions: priorConcept.exclusions,
      definitionDigest: priorConcept.definitionDigest,
      createdAt: now,
    })
  }

  let capabilityId: Id<'learnConceptCapabilities'> | undefined
  let capabilityDemandDigest: string | undefined
  if (input.initialCapability) {
    const ensured = await ensureCapabilityContractInTx(ctx, userId, {
      conceptId,
      contract: input.initialCapability,
      learningVoidId: input.learningVoidId,
      now,
    })
    capabilityId = ensured.capabilityId
    capabilityDemandDigest = ensured.demandDigest
  }

  return {
    kind: isMeaningChange ? 'meaning_changed' : 'created',
    conceptId,
    conceptKey,
    revision: 1,
    definitionDigest,
    label,
    status: 'active',
    ...(priorConcept ? { previousConceptId: priorConcept._id } : {}),
    ...(relationToPrior ? { relationToPrior } : {}),
    ...(capabilityId ? { capabilityId, capabilityDemandDigest } : {}),
  }
}

export type EnsureCapabilityContractInput = {
  conceptId: Id<'learnConcepts'>
  contract: LearnCapabilityContractInput
  learningVoidId?: Id<'learningVoids'>
  now?: number
}

export type EnsureCapabilityContractResult = {
  readonly capabilityId: Id<'learnConceptCapabilities'>
  readonly capabilityKey: string
  readonly demandDigest: string
  readonly created: boolean
  readonly capability: Doc<'learnConceptCapabilities'>
}

/**
 * Canonicalizes and transactionally deduplicates an immutable Capability Contract
 * within the owner's namespace by `(userId, conceptId, demandDigest)`.
 * Missing depth or assessment demand fields always store `'unknown'`.
 */
export async function ensureCapabilityContractInTx(
  ctx: MutationCtx,
  userId: string,
  input: EnsureCapabilityContractInput,
): Promise<EnsureCapabilityContractResult> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()
  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }

  const { normalized, demandDigest } = computeCapabilityDemandDigest(input.contract)

  const existingRows = await ctx.db
    .query('learnConceptCapabilities')
    .withIndex('by_userId_and_conceptId_and_demandDigest', q =>
      q.eq('userId', userId).eq('conceptId', concept._id).eq('demandDigest', demandDigest),
    )
    .take(2)

  if (existingRows.length > 0) {
    const existing = existingRows[0]!
    return {
      capabilityId: existing._id,
      capabilityKey: existing.capabilityKey,
      demandDigest: existing.demandDigest,
      created: false,
      capability: existing,
    }
  }

  await ensureOwnerConceptPresenceInTx(ctx, userId, input.learningVoidId)

  const capabilityKey = `cap:${sha256LearnHex(`${userId}:${concept._id}:${demandDigest}`).slice(0, 32)}`
  const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
    userId,
    conceptId: concept._id,
    capabilityKey,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    operation: normalized.operation,
    coverageSummary: normalized.coverageSummary,
    exclusions: [...normalized.exclusions],
    depth: normalized.depth,
    assumptionsContext: normalized.assumptionsContext,
    transferDemand: normalized.transferDemand,
    permittedSupport: normalized.permittedSupport,
    responseRequirement: normalized.responseRequirement,
    scoringDemandDigest: normalized.scoringDemandDigest,
    assessmentContractVersion: normalized.assessmentContractVersion,
    criterionKeys: [...normalized.criterionKeys],
    demandDigest,
    createdAt: now,
  })

  const capability = (await ctx.db.get(capabilityId))!
  return {
    capabilityId,
    capabilityKey,
    demandDigest,
    created: true,
    capability,
  }
}

export type MappingSubjectPins = {
  subjectKind: LearnConceptSubjectKind
  subjectKey: string
  subjectRevision: number
  subjectDigest: string
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  threadId?: Id<'learningThreads'>
  contributionId?: Id<'learningThreadContributions'>
  submissionId?: Id<'learnResponses'>
}

type VerifiedSubjectContext = {
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  threadId?: Id<'learningThreads'>
  contributionId?: Id<'learningThreadContributions'>
  submissionId?: Id<'learnResponses'>
  rubricCriterionKeys?: readonly string[]
}

async function verifyOwnedSubjectPinsInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  pins: MappingSubjectPins,
): Promise<VerifiedSubjectContext> {
  normalizeBoundedText(pins.subjectKey, 'subjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
  assertPositiveInt(pins.subjectRevision, 'subjectRevision')

  let learningVoidId = pins.learningVoidId
  let blueprintRevisionId = pins.blueprintRevisionId
  const objectiveId = pins.objectiveId
  let threadId = pins.threadId
  const contributionId = pins.contributionId
  const submissionId = pins.submissionId
  let rubricCriterionKeys: readonly string[] | undefined

  if (learningVoidId) {
    const voidRow = await ctx.db.get(learningVoidId)
    if (!voidRow || voidRow.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
  }

  if (blueprintRevisionId) {
    const bp = await ctx.db.get(blueprintRevisionId)
    if (!bp || bp.userId !== userId) {
      throw new LearnAccessError('Blueprint revision not found for authenticated owner')
    }
    if (learningVoidId && bp.learningVoidId !== learningVoidId) {
      throw new LearnInputValidationError('Blueprint revision does not belong to the specified Learning Void')
    }
    learningVoidId = bp.learningVoidId
    const objectives = await ctx.db
      .query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', bp._id),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint + 1)
    if (objectives.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint) {
      throw new LearnInputValidationError(
        `Blueprint revision exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint} objectives`,
      )
    }
  }

  if (objectiveId) {
    const objective = await ctx.db.get(objectiveId)
    if (!objective || objective.userId !== userId) {
      throw new LearnAccessError('Objective not found for authenticated owner')
    }
    if (blueprintRevisionId && objective.blueprintRevisionId !== blueprintRevisionId) {
      throw new LearnInputValidationError('Objective does not belong to the specified Blueprint revision')
    }
    if (!blueprintRevisionId) {
      const bp = await ctx.db.get(objective.blueprintRevisionId)
      if (!bp || bp.userId !== userId) {
        throw new LearnAccessError('Blueprint revision not found for authenticated owner')
      }
      if (learningVoidId && bp.learningVoidId !== learningVoidId) {
        throw new LearnInputValidationError('Objective Blueprint revision does not belong to the specified Learning Void')
      }
      blueprintRevisionId = bp._id
      learningVoidId = bp.learningVoidId
      const objectives = await ctx.db
        .query('learnObjectives')
        .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
          q.eq('userId', userId).eq('blueprintRevisionId', bp._id),
        )
        .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint + 1)
      if (objectives.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint) {
        throw new LearnInputValidationError(
          `Blueprint revision exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint} objectives`,
        )
      }
    }
    if (objective.assessmentContract && typeof objective.assessmentContract === 'object') {
      const criteria = objective.assessmentContract.criteria
      if (criteria.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent) {
        throw new LearnInputValidationError(
          `Objective assessment contract exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent} rubric criteria`,
        )
      }
      rubricCriterionKeys = criteria.map(criterion => criterion.key)
    }
  }

  const reconcileThreadVoid = async (thread: Doc<'learningThreads'>) => {
    if (!thread.learningVoidId) return
    if (learningVoidId && thread.learningVoidId !== learningVoidId) {
      throw new LearnInputValidationError('Learning thread does not belong to the specified Learning Void')
    }
    if (!learningVoidId) {
      const threadVoid = await ctx.db.get(thread.learningVoidId)
      if (!threadVoid || threadVoid.userId !== userId) {
        throw new LearnAccessError('Learning Void not found for authenticated owner')
      }
      learningVoidId = thread.learningVoidId
    }
  }

  if (threadId) {
    const thread = await ctx.db.get(threadId)
    if (!thread || thread.userId !== userId) {
      throw new LearnAccessError('Learning thread not found for authenticated owner')
    }
    await reconcileThreadVoid(thread)
  }

  if (contributionId) {
    const contribution = await ctx.db.get(contributionId)
    if (!contribution || contribution.userId !== userId) {
      throw new LearnAccessError('Thread contribution not found for authenticated owner')
    }
    if (threadId && contribution.threadId !== threadId) {
      throw new LearnInputValidationError('Contribution does not belong to the specified thread')
    }
    if (!threadId) {
      const thread = await ctx.db.get(contribution.threadId)
      if (!thread || thread.userId !== userId) {
        throw new LearnAccessError('Learning thread not found for authenticated owner')
      }
      threadId = thread._id
      await reconcileThreadVoid(thread)
    }
  }

  if (submissionId) {
    const submission = await ctx.db.get(submissionId)
    if (!submission || submission.userId !== userId) {
      throw new LearnAccessError('Response submission not found for authenticated owner')
    }
    if (submission.scopeKind === 'v2') {
      if (learningVoidId && submission.learningVoidId !== learningVoidId) {
        throw new LearnInputValidationError('Submission does not belong to the specified Learning Void')
      }
      learningVoidId = submission.learningVoidId
    } else {
      if (threadId && submission.threadId !== threadId) {
        throw new LearnInputValidationError('Submission does not belong to the specified thread')
      }
      const thread = await ctx.db.get(submission.threadId)
      if (!thread || thread.userId !== userId) {
        throw new LearnAccessError('Learning thread not found for authenticated owner')
      }
      threadId = submission.threadId
      await reconcileThreadVoid(thread)
    }
  }

  if (pins.subjectKind === 'blueprint_objective' && !objectiveId) {
    throw new LearnInputValidationError('blueprint_objective mappings must pin an owned objectiveId')
  }
  if (pins.subjectKind === 'cross_feature_contribution' && !contributionId) {
    throw new LearnInputValidationError('cross_feature_contribution mappings must pin an owned contributionId')
  }
  if (pins.subjectKind === 'assessed_response_component' && !submissionId) {
    throw new LearnInputValidationError('assessed_response_component mappings must pin an owned submissionId')
  }

  return {
    learningVoidId,
    blueprintRevisionId,
    objectiveId,
    threadId,
    contributionId,
    submissionId,
    rubricCriterionKeys,
  }
}

function assertCriterionCoverage(input: {
  subjectKind: LearnConceptSubjectKind
  relation: LearnConceptMappingRelation
  capabilityCriterionKeys: readonly string[]
  coveredCriterionKeys: readonly string[]
  rubricCriterionKeys?: readonly string[]
}): void {
  if (input.coveredCriterionKeys.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent) {
    throw new LearnInputValidationError(
      `coveredCriterionKeys exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent} criteria`,
    )
  }
  if (new Set(input.coveredCriterionKeys).size !== input.coveredCriterionKeys.length) {
    throw new LearnInputValidationError('Duplicate coveredCriterionKeys are not allowed')
  }
  if (input.rubricCriterionKeys && input.coveredCriterionKeys.length > 0) {
    const rubricSet = new Set(input.rubricCriterionKeys)
    const unknownKey = input.coveredCriterionKeys.find(key => !rubricSet.has(key))
    if (unknownKey !== undefined) {
      throw new LearnInputValidationError(`Covered criterion key "${unknownKey}" is not present on the pinned objective rubric`)
    }
  }
  if (input.relation === 'exact' && input.capabilityCriterionKeys.length > 0) {
    const coveredSet = new Set(input.coveredCriterionKeys)
    const missingKeys = input.capabilityCriterionKeys.filter(key => !coveredSet.has(key))
    if (missingKeys.length > 0) {
      throw new LearnInputValidationError(
        `Partial criterion coverage cannot establish exact capability equivalence; missing required criteria: ${missingKeys.join(', ')}`,
      )
    }
  }
}

async function checkIdempotencyReplayInTx(
  ctx: MutationCtx,
  userId: string,
  idempotencyKey: string,
  requestDigest: string,
): Promise<{
  readonly idempotencyKeyHash: string
  readonly replay?: {
    readonly event: Doc<'learnConceptMappingEvents'>
    readonly events: readonly Doc<'learnConceptMappingEvents'>[]
    readonly mapping: Doc<'learnConceptMappings'> | null
  }
}> {
  const normalizedKey = normalizeIdempotencyKey(idempotencyKey)
  const idempotencyKeyHash = sha256LearnDigest(normalizedKey)
  const existingEvents = await ctx.db
    .query('learnConceptMappingEvents')
    .withIndex('by_userId_and_idempotencyKeyHash', q =>
      q.eq('userId', userId).eq('idempotencyKeyHash', idempotencyKeyHash),
    )
    .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1)

  if (existingEvents.length === 0) {
    return { idempotencyKeyHash }
  }

  for (const event of existingEvents) {
    if (event.requestDigest !== requestDigest) {
      throw new LearnInputValidationError('Idempotency key conflict: request payload does not match original command')
    }
  }

  const existing = existingEvents[0]!
  const mapping = await ctx.db.get(existing.mappingId)
  return {
    idempotencyKeyHash,
    replay: { event: existing, events: existingEvents, mapping },
  }
}

function formatSafeEventReceipt(
  event: Doc<'learnConceptMappingEvents'>,
  mappingRevision: number,
  mappingEpoch: number,
  replayed: boolean,
): ConceptMappingReceipt {
  const parsed = learnConceptEventReceiptSchema.parse({
    mappingId: event.mappingId,
    sequence: event.sequence,
    state: event.nextState,
    reasonCode: event.reasonCode,
    createdAt: event.createdAt,
  })
  return {
    mappingId: parsed.mappingId as Id<'learnConceptMappings'>,
    sequence: parsed.sequence,
    state: parsed.state,
    reasonCode: parsed.reasonCode,
    createdAt: parsed.createdAt,
    mappingRevision,
    mappingEpoch,
    replayed,
  }
}

async function latestMappingEventInTx(
  ctx: MutationCtx,
  userId: string,
  mapping: Doc<'learnConceptMappings'>,
): Promise<Doc<'learnConceptMappingEvents'> | null> {
  return await ctx.db
    .query('learnConceptMappingEvents')
    .withIndex('by_userId_and_mappingId_and_sequence', q =>
      q.eq('userId', userId).eq('mappingId', mapping._id).eq('sequence', mapping.lastEventSequence),
    )
    .unique()
}

async function insertMappingDependenciesInTx(
  ctx: MutationCtx,
  userId: string,
  mapping: {
    mappingId: Id<'learnConceptMappings'>
    conceptId: Id<'learnConcepts'>
    learningVoidId?: Id<'learningVoids'>
    blueprintRevisionId?: Id<'learnBlueprintRevisions'>
    objectiveId?: Id<'learnObjectives'>
    threadId?: Id<'learningThreads'>
    contributionId?: Id<'learningThreadContributions'>
    submissionId?: Id<'learnResponses'>
    pinnedRevision: number
  },
  now: number,
): Promise<void> {
  const base = {
    userId,
    conceptId: mapping.conceptId,
    mappingId: mapping.mappingId,
    ...(mapping.learningVoidId ? { learningVoidId: mapping.learningVoidId } : {}),
    pinnedRevision: mapping.pinnedRevision,
    createdAt: now,
  }
  if (mapping.blueprintRevisionId) {
    await ctx.db.insert('learnConceptDependencies', {
      ...base,
      dependencyKind: 'blueprint_revision',
      blueprintRevisionId: mapping.blueprintRevisionId,
    })
  }
  if (mapping.objectiveId) {
    await ctx.db.insert('learnConceptDependencies', {
      ...base,
      dependencyKind: 'objective',
      objectiveId: mapping.objectiveId,
    })
  }
  if (mapping.submissionId) {
    await ctx.db.insert('learnConceptDependencies', {
      ...base,
      dependencyKind: 'submission',
      submissionId: mapping.submissionId,
    })
  }
  if (mapping.threadId) {
    await ctx.db.insert('learnConceptDependencies', {
      ...base,
      dependencyKind: 'thread',
      threadId: mapping.threadId,
    })
  }
  if (mapping.contributionId) {
    await ctx.db.insert('learnConceptDependencies', {
      ...base,
      dependencyKind: 'contribution',
      contributionId: mapping.contributionId,
    })
  }
}

const LIVE_MAPPING_STATE_LIST = ['suggested', 'approved', 'disputed'] as const

async function loadLiveMappingsForSubjectInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  subjectKey: string,
): Promise<Doc<'learnConceptMappings'>[]> {
  const liveRows: Doc<'learnConceptMappings'>[] = []
  const perStateLimit = LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1
  for (const state of LIVE_MAPPING_STATE_LIST) {
    const rows = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_subjectKey_and_state', q =>
        q.eq('userId', userId).eq('subjectKey', subjectKey).eq('state', state),
      )
      .take(perStateLimit)
    liveRows.push(...rows)
  }
  return liveRows
}

async function assertSubjectLinkBoundsAndUniquenessInTx(
  ctx: MutationCtx,
  userId: string,
  subjectKey: string,
  conceptId: Id<'learnConcepts'>,
  capabilityId: Id<'learnConceptCapabilities'>,
  options: {
    excludeMappingId?: Id<'learnConceptMappings'>
    additionalNewLinks?: number
  } = {},
): Promise<void> {
  const liveRows = await loadLiveMappingsForSubjectInTx(ctx, userId, subjectKey)

  let liveCount = 0
  for (const row of liveRows) {
    if (options.excludeMappingId && row._id === options.excludeMappingId) continue
    liveCount++
    if (row.conceptId === conceptId && row.capabilityId === capabilityId) {
      throw new LearnInputValidationError(
        'A live mapping already exists for this subject, concept, and capability contract',
      )
    }
  }

  const nextTotal = liveCount + (options.additionalNewLinks ?? 1)
  if (nextTotal > LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject) {
    throw new LearnInputValidationError(
      `Subject exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject} capability links`,
    )
  }
}

export const INVALIDATION_BATCH_SIZE = 8

export const mappingInvalidationReasonValidator = v.union(
  v.literal('mapping_disputed'),
  v.literal('mapping_revoked'),
  v.literal('mapping_corrected'),
  v.literal('source_invalidated'),
)

export type MappingInvalidationReason =
  | 'mapping_disputed'
  | 'mapping_revoked'
  | 'mapping_corrected'
  | 'source_invalidated'

export const mappingInvalidationStageValidator = v.union(
  v.literal('dependencies'),
  v.literal('observations'),
  v.literal('brief_snapshots'),
  v.literal('brief_dependencies'),
)

export type MappingInvalidationStage =
  | 'dependencies'
  | 'observations'
  | 'brief_snapshots'
  | 'brief_dependencies'

export type InvalidateMappingDependentsSummary = {
  readonly invalidatedDependencies: number
  readonly invalidatedObservationLinks: number
  readonly invalidatedProjections: number
  readonly invalidatedBriefSnapshots: number
  readonly learnerModelEpochAdvanced: boolean
  readonly continuationScheduled: boolean
}

function doesBriefSnapshotMatchMapping(
  snapshot: Doc<'learnLearnerBriefSnapshots'>,
  mapping: Pick<Doc<'learnConceptMappings'>, 'objectiveId' | 'learningVoidId' | 'threadId' | 'submissionId'>,
): boolean {
  const matchesObjective = mapping.objectiveId !== undefined && (
    snapshot.primaryObjectiveId === mapping.objectiveId
    || snapshot.retrievalObjectiveId === mapping.objectiveId
  )
  const matchesVoid = mapping.learningVoidId !== undefined && snapshot.learningVoidId === mapping.learningVoidId
  const matchesThread = mapping.threadId !== undefined && snapshot.originatingThreadId === mapping.threadId
  const matchesSubmission = mapping.submissionId !== undefined && (
    snapshot.basisSubmissionId === mapping.submissionId
    || snapshot.selectedPins.observationSubmissionIds.includes(mapping.submissionId)
  )
  const usesPhaseEModelContext = (
    snapshot.modelContextVersion !== undefined
    || snapshot.modelContextDigest !== undefined
  )
  return matchesObjective || matchesVoid || matchesThread || matchesSubmission || usesPhaseEModelContext
}

async function invalidateFrozenBriefSnapshotBoundedInTx(
  ctx: MutationCtx,
  userId: string,
  snapshot: Doc<'learnLearnerBriefSnapshots'>,
  now: number,
): Promise<{ readonly invalidated: boolean, readonly hasMoreBriefDeps: boolean }> {
  if (snapshot.userId !== userId || snapshot.status !== 'frozen') {
    return { invalidated: false, hasMoreBriefDeps: false }
  }
  await ctx.db.patch(snapshot._id, {
    status: 'invalidated',
    invalidationReason: 'authority_changed',
    invalidatedAt: snapshot.invalidatedAt ?? now,
    updatedAt: now,
  })
  const briefDeps = await ctx.db
    .query('learnLearnerBriefDependencies')
    .withIndex('by_userId_and_briefSnapshotId', q =>
      q.eq('userId', userId).eq('briefSnapshotId', snapshot._id),
    )
    .take(INVALIDATION_BATCH_SIZE + 1)
  const hasMoreBriefDeps = briefDeps.length > INVALIDATION_BATCH_SIZE
  for (const briefDep of briefDeps.slice(0, INVALIDATION_BATCH_SIZE)) {
    if (briefDep.invalidatedAt === undefined) {
      await ctx.db.patch(briefDep._id, {
        invalidatedAt: now,
        invalidationReason: 'authority_changed',
      })
    }
  }
  if (snapshot.generationJobId) {
    const job = await ctx.db.get(snapshot.generationJobId)
    if (job && job.userId === userId && (job.status === 'queued' || job.status === 'leased')) {
      await ctx.db.patch(job._id, {
        status: 'blocked',
        leaseToken: undefined,
        leaseExpiresAt: undefined,
        terminalReason: 'stale_brief_input',
        revision: job.revision + 1,
        updatedAt: now,
      })
    }
  }
  return { invalidated: true, hasMoreBriefDeps }
}

/**
 * Immediately marks `learnLearnerModelProjections` unavailable/stale, updates
 * `openDisputeCount`, advances `learnLearnerModelState.invalidationEpoch`, and
 * drains a strictly bounded first batch of `learnConceptDependencies`,
 * `learnConceptObservationLinks`, and future (`frozen`) Learner Brief snapshots.
 *
 * When any dependent table has additional rows beyond the synchronous batch
 * cap, schedules `internal.learnConcepts.drainMappingInvalidationBatch` to
 * finish draining in bounded paginated batches.
 *
 * Strictly preserves already-started (`consumed`) Briefs, `masteryAttempts`,
 * `masteryRecords`, `learnResponses`, `learnAssessmentCases`, and
 * `learnAssessmentExposures` tombstones.
 */
export async function invalidateMappingDependentsInTx(
  ctx: MutationCtx,
  userId: string,
  mapping: Doc<'learnConceptMappings'>,
  reason: MappingInvalidationReason,
  now = Date.now(),
): Promise<InvalidateMappingDependentsSummary> {
  assertValidOwnerUserId(userId)
  const cutoffMappingRevision = mapping.mappingRevision

  let invalidatedDependencies = 0
  const depRows = await ctx.db
    .query('learnConceptDependencies')
    .withIndex('by_userId_and_mappingId', q => q.eq('userId', userId).eq('mappingId', mapping._id))
    .take(INVALIDATION_BATCH_SIZE + 1)
  const hasMoreDependencies = depRows.length > INVALIDATION_BATCH_SIZE
  for (const dep of depRows.slice(0, INVALIDATION_BATCH_SIZE)) {
    if (dep.invalidatedAt !== undefined || dep.pinnedRevision > cutoffMappingRevision) continue
    await ctx.db.patch(dep._id, {
      invalidatedAt: now,
      invalidationReason: reason,
    })
    invalidatedDependencies++
  }

  let invalidatedObservationLinks = 0
  const nextObsStatus = reason === 'mapping_disputed' ? 'disputed' : 'invalidated'
  const obsRows = await ctx.db
    .query('learnConceptObservationLinks')
    .withIndex('by_userId_and_mappingId', q => q.eq('userId', userId).eq('mappingId', mapping._id))
    .take(INVALIDATION_BATCH_SIZE + 1)
  const hasMoreObservations = obsRows.length > INVALIDATION_BATCH_SIZE
  for (const link of obsRows.slice(0, INVALIDATION_BATCH_SIZE)) {
    if (link.mappingRevision > cutoffMappingRevision) continue
    if (link.status !== 'admitted' && !(nextObsStatus === 'invalidated' && link.status === 'disputed')) {
      continue
    }
    await ctx.db.patch(link._id, {
      status: nextObsStatus,
      invalidatedAt: link.invalidatedAt ?? now,
      invalidationReason: reason,
    })
    invalidatedObservationLinks++
  }

  let invalidatedProjections = 0
  const targetKey = buildConceptTargetKey(mapping.conceptId, mapping.capabilityId)
  const projections = await ctx.db
    .query('learnLearnerModelProjections')
    .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
    .take(8)

  const disputeDelta = reason === 'mapping_disputed' && mapping.state !== 'disputed'
    ? 1
    : mapping.state === 'disputed' && (reason === 'mapping_revoked' || reason === 'mapping_corrected')
      ? -1
      : 0

  for (const projection of projections) {
    await ctx.db.patch(projection._id, {
      stale: true,
      knowledgeUncertainty: 'unavailable',
      knowledgeDirection: 'none',
      knowledgeReasonCode: reason,
      supportAvailability: 'unavailable',
      supportHelpActionable: false,
      supportErrorActionable: false,
      supportActionableReasonCodes: [],
      supportRecurringMisconceptionTags: [],
      ...(disputeDelta !== 0
        ? { openDisputeCount: Math.max(0, projection.openDisputeCount + disputeDelta) }
        : {}),
      updatedAt: now,
    })
    invalidatedProjections++
  }

  let learnerModelEpochAdvanced = false
  const modelState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()
  if (modelState) {
    await ctx.db.patch(modelState._id, {
      invalidationEpoch: modelState.invalidationEpoch + 1,
      stateRevision: modelState.stateRevision + 1,
      updatedAt: now,
    })
    learnerModelEpochAdvanced = true
  }

  // Read a bounded page of frozen Brief snapshots into memory BEFORE patching
  // any snapshot.status so no cursor is mutated mid-iteration.
  const frozenSnapshots = await ctx.db
    .query('learnLearnerBriefSnapshots')
    .withIndex('by_userId_and_status', q => q.eq('userId', userId).eq('status', 'frozen'))
    .take(INVALIDATION_BATCH_SIZE + 1)
  const hasMoreBriefSnapshots = frozenSnapshots.length > INVALIDATION_BATCH_SIZE
  let invalidatedBriefSnapshots = 0
  const pendingBriefDepSnapshotIds: Id<'learnLearnerBriefSnapshots'>[] = []

  for (const snapshot of frozenSnapshots.slice(0, INVALIDATION_BATCH_SIZE)) {
    if (snapshot.createdAt > now || !doesBriefSnapshotMatchMapping(snapshot, mapping)) continue
    const result = await invalidateFrozenBriefSnapshotBoundedInTx(ctx, userId, snapshot, now)
    if (result.invalidated) invalidatedBriefSnapshots++
    if (result.hasMoreBriefDeps) pendingBriefDepSnapshotIds.push(snapshot._id)
  }

  const firstContinuationStage: MappingInvalidationStage | null = hasMoreDependencies
    ? 'dependencies'
    : hasMoreObservations
      ? 'observations'
      : hasMoreBriefSnapshots
        ? 'brief_snapshots'
        : pendingBriefDepSnapshotIds.length > 0
          ? 'brief_dependencies'
          : null

  let continuationScheduled = false
  if (firstContinuationStage !== null) {
    await ctx.scheduler.runAfter(0, internal.learnConcepts.drainMappingInvalidationBatch, {
      userId,
      mappingId: mapping._id,
      reason,
      cutoffMappingRevision,
      stage: firstContinuationStage,
      cursor: null,
      drainObservations: hasMoreObservations,
      drainBriefSnapshots: hasMoreBriefSnapshots,
      pendingBriefDepSnapshotIds,
      now,
    })
    continuationScheduled = true
  }

  return {
    invalidatedDependencies,
    invalidatedObservationLinks,
    invalidatedProjections,
    invalidatedBriefSnapshots,
    learnerModelEpochAdvanced,
    continuationScheduled,
  }
}

export type DrainMappingInvalidationBatchInput = {
  userId: string
  mappingId: Id<'learnConceptMappings'>
  reason: MappingInvalidationReason
  cutoffMappingRevision: number
  stage: MappingInvalidationStage
  cursor: string | null
  drainObservations: boolean
  drainBriefSnapshots: boolean
  pendingBriefDepSnapshotIds: readonly Id<'learnLearnerBriefSnapshots'>[]
  resumeBriefSnapshotsCursor?: string | null
  now: number
}

export type DrainMappingInvalidationBatchResult = {
  readonly done: boolean
  readonly patched: number
  readonly scheduledNext: boolean
}

/**
 * Resumable bounded continuation for `invalidateMappingDependentsInTx`.
 * Performs at most one `.paginate()` call per invocation over an immutable
 * index key (`by_userId_and_mappingId`, `by_userId`, or
 * `by_userId_and_briefSnapshotId`) so indexed fields are never mutated while
 * paginating. Fenced to `cutoffMappingRevision` and `snapshot.createdAt <= now`
 * so re-approved mappings and post-invalidation Briefs are never clobbered.
 */
export async function drainMappingInvalidationBatchInTx(
  ctx: MutationCtx,
  input: DrainMappingInvalidationBatchInput,
): Promise<DrainMappingInvalidationBatchResult> {
  assertValidOwnerUserId(input.userId)
  assertPositiveInt(input.cutoffMappingRevision, 'cutoffMappingRevision')
  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== input.userId) {
    return { done: true, patched: 0, scheduledNext: false }
  }

  const scheduleNext = async (next: {
    stage: MappingInvalidationStage
    cursor: string | null
    pendingBriefDepSnapshotIds?: readonly Id<'learnLearnerBriefSnapshots'>[]
    resumeBriefSnapshotsCursor?: string | null
  }) => {
    await ctx.scheduler.runAfter(0, internal.learnConcepts.drainMappingInvalidationBatch, {
      userId: input.userId,
      mappingId: input.mappingId,
      reason: input.reason,
      cutoffMappingRevision: input.cutoffMappingRevision,
      stage: next.stage,
      cursor: next.cursor,
      drainObservations: input.drainObservations,
      drainBriefSnapshots: input.drainBriefSnapshots,
      pendingBriefDepSnapshotIds: [...(next.pendingBriefDepSnapshotIds ?? input.pendingBriefDepSnapshotIds)],
      ...(next.resumeBriefSnapshotsCursor !== undefined
        ? { resumeBriefSnapshotsCursor: next.resumeBriefSnapshotsCursor }
        : {}),
      now: input.now,
    })
  }

  let patched = 0

  if (input.stage === 'dependencies') {
    const page = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_mappingId', q => q.eq('userId', input.userId).eq('mappingId', mapping._id))
      .paginate({ numItems: INVALIDATION_BATCH_SIZE, cursor: input.cursor })
    for (const dep of page.page) {
      if (dep.invalidatedAt !== undefined || dep.pinnedRevision > input.cutoffMappingRevision) continue
      await ctx.db.patch(dep._id, {
        invalidatedAt: input.now,
        invalidationReason: input.reason,
      })
      patched++
    }
    if (!page.isDone) {
      await scheduleNext({ stage: 'dependencies', cursor: page.continueCursor })
      return { done: false, patched, scheduledNext: true }
    }
    if (input.drainObservations) {
      await scheduleNext({ stage: 'observations', cursor: null })
      return { done: false, patched, scheduledNext: true }
    }
    if (input.drainBriefSnapshots) {
      await scheduleNext({ stage: 'brief_snapshots', cursor: null })
      return { done: false, patched, scheduledNext: true }
    }
    if (input.pendingBriefDepSnapshotIds.length > 0) {
      await scheduleNext({ stage: 'brief_dependencies', cursor: null })
      return { done: false, patched, scheduledNext: true }
    }
    return { done: true, patched, scheduledNext: false }
  }

  if (input.stage === 'observations') {
    const nextObsStatus = input.reason === 'mapping_disputed' ? 'disputed' : 'invalidated'
    const page = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_mappingId', q => q.eq('userId', input.userId).eq('mappingId', mapping._id))
      .paginate({ numItems: INVALIDATION_BATCH_SIZE, cursor: input.cursor })
    for (const link of page.page) {
      if (link.mappingRevision > input.cutoffMappingRevision) continue
      if (link.status !== 'admitted' && !(nextObsStatus === 'invalidated' && link.status === 'disputed')) {
        continue
      }
      await ctx.db.patch(link._id, {
        status: nextObsStatus,
        invalidatedAt: link.invalidatedAt ?? input.now,
        invalidationReason: input.reason,
      })
      patched++
    }
    if (!page.isDone) {
      await scheduleNext({ stage: 'observations', cursor: page.continueCursor })
      return { done: false, patched, scheduledNext: true }
    }
    if (input.drainBriefSnapshots) {
      await scheduleNext({ stage: 'brief_snapshots', cursor: null })
      return { done: false, patched, scheduledNext: true }
    }
    if (input.pendingBriefDepSnapshotIds.length > 0) {
      await scheduleNext({ stage: 'brief_dependencies', cursor: null })
      return { done: false, patched, scheduledNext: true }
    }
    return { done: true, patched, scheduledNext: false }
  }

  if (input.stage === 'brief_snapshots') {
    // Paginate over immutable `by_userId` index so patching `snapshot.status`
    // never mutates the iterated index key.
    const page = await ctx.db
      .query('learnLearnerBriefSnapshots')
      .withIndex('by_userId', q => q.eq('userId', input.userId))
      .paginate({ numItems: INVALIDATION_BATCH_SIZE, cursor: input.cursor })
    const nextPendingBriefDeps = new Set<Id<'learnLearnerBriefSnapshots'>>(input.pendingBriefDepSnapshotIds)
    for (const snapshot of page.page) {
      if (
        snapshot.status !== 'frozen'
        || snapshot.createdAt > input.now
        || !doesBriefSnapshotMatchMapping(snapshot, mapping)
      ) {
        continue
      }
      const result = await invalidateFrozenBriefSnapshotBoundedInTx(ctx, input.userId, snapshot, input.now)
      if (result.invalidated) patched++
      if (result.hasMoreBriefDeps) nextPendingBriefDeps.add(snapshot._id)
    }
    const pendingList = [...nextPendingBriefDeps]
    if (pendingList.length > 0) {
      await scheduleNext({
        stage: 'brief_dependencies',
        cursor: null,
        pendingBriefDepSnapshotIds: pendingList,
        resumeBriefSnapshotsCursor: page.isDone ? undefined : page.continueCursor,
      })
      return { done: false, patched, scheduledNext: true }
    }
    if (!page.isDone) {
      await scheduleNext({
        stage: 'brief_snapshots',
        cursor: page.continueCursor,
        pendingBriefDepSnapshotIds: [],
      })
      return { done: false, patched, scheduledNext: true }
    }
    return { done: true, patched, scheduledNext: false }
  }

  // stage === 'brief_dependencies'
  const [currentSnapshotId, ...restSnapshotIds] = input.pendingBriefDepSnapshotIds
  if (!currentSnapshotId) {
    if (input.resumeBriefSnapshotsCursor !== undefined) {
      await scheduleNext({
        stage: 'brief_snapshots',
        cursor: input.resumeBriefSnapshotsCursor,
        pendingBriefDepSnapshotIds: [],
      })
      return { done: false, patched, scheduledNext: true }
    }
    return { done: true, patched, scheduledNext: false }
  }

  const page = await ctx.db
    .query('learnLearnerBriefDependencies')
    .withIndex('by_userId_and_briefSnapshotId', q =>
      q.eq('userId', input.userId).eq('briefSnapshotId', currentSnapshotId),
    )
    .paginate({ numItems: INVALIDATION_BATCH_SIZE, cursor: input.cursor })
  for (const briefDep of page.page) {
    if (briefDep.invalidatedAt !== undefined) continue
    await ctx.db.patch(briefDep._id, {
      invalidatedAt: input.now,
      invalidationReason: 'authority_changed',
    })
    patched++
  }

  if (!page.isDone) {
    await scheduleNext({
      stage: 'brief_dependencies',
      cursor: page.continueCursor,
      pendingBriefDepSnapshotIds: input.pendingBriefDepSnapshotIds,
      resumeBriefSnapshotsCursor: input.resumeBriefSnapshotsCursor,
    })
    return { done: false, patched, scheduledNext: true }
  }
  if (restSnapshotIds.length > 0) {
    await scheduleNext({
      stage: 'brief_dependencies',
      cursor: null,
      pendingBriefDepSnapshotIds: restSnapshotIds,
      resumeBriefSnapshotsCursor: input.resumeBriefSnapshotsCursor,
    })
    return { done: false, patched, scheduledNext: true }
  }
  if (input.resumeBriefSnapshotsCursor !== undefined) {
    await scheduleNext({
      stage: 'brief_snapshots',
      cursor: input.resumeBriefSnapshotsCursor,
      pendingBriefDepSnapshotIds: [],
    })
    return { done: false, patched, scheduledNext: true }
  }
  return { done: true, patched, scheduledNext: false }
}

export type ProposeConceptMappingInput = MappingSubjectPins & {
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  relation: LearnConceptMappingRelation
  coveredCriterionKeys?: readonly string[]
  modelSuggestion: {
    modelVersion: string
    policyVersion: string
    inputDigest: string
    definitionDigest: string
    demandDigest: string
    confidence: number
  }
  reasonCode?: string
  idempotencyKey: string
  now?: number
}

/**
 * Records a model-proposed semantic candidate (`state: 'suggested'`,
 * `authority: 'model_suggestion'`). Never auto-approves.
 */
export async function proposeConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: ProposeConceptMappingInput,
): Promise<ConceptMappingReceipt> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()
  const subjectKey = normalizeBoundedText(input.subjectKey, 'subjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
  const reasonCode = normalizeReasonCode(input.reasonCode, 'model_suggestion')
  const coveredCriterionKeys = [...(input.coveredCriterionKeys ?? [])].sort()

  const requestDigest = sha256LearnDigest({
    command: 'proposeConceptMapping',
    subjectKind: input.subjectKind,
    subjectKey,
    subjectRevision: input.subjectRevision,
    subjectDigest: input.subjectDigest,
    learningVoidId: input.learningVoidId ?? null,
    blueprintRevisionId: input.blueprintRevisionId ?? null,
    objectiveId: input.objectiveId ?? null,
    threadId: input.threadId ?? null,
    contributionId: input.contributionId ?? null,
    submissionId: input.submissionId ?? null,
    conceptId: input.conceptId,
    capabilityId: input.capabilityId,
    relation: input.relation,
    coveredCriterionKeys,
    modelSuggestion: input.modelSuggestion,
    reasonCode,
  })

  const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
  if (idempotency.replay) {
    return formatSafeEventReceipt(
      idempotency.replay.event,
      idempotency.replay.mapping?.mappingRevision ?? 1,
      idempotency.replay.mapping?.mappingEpoch ?? 1,
      true,
    )
  }

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  if (concept.status !== 'active') {
    throw new LearnInputValidationError(`Cannot propose mapping to concept with status "${concept.status}"`)
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner and concept')
  }

  if (input.modelSuggestion.definitionDigest !== concept.definitionDigest) {
    throw new LearnInputValidationError('Model suggestion definitionDigest does not match current concept definitionDigest')
  }
  if (input.modelSuggestion.demandDigest !== capability.demandDigest) {
    throw new LearnInputValidationError('Model suggestion demandDigest does not match capability demandDigest')
  }

  const verifiedSubject = await verifyOwnedSubjectPinsInTx(ctx, userId, {
    ...input,
    subjectKey,
  })
  assertCriterionCoverage({
    subjectKind: input.subjectKind,
    relation: input.relation,
    capabilityCriterionKeys: capability.criterionKeys,
    coveredCriterionKeys,
    rubricCriterionKeys: verifiedSubject.rubricCriterionKeys,
  })

  let validated: ReturnType<typeof validateConceptMapping>
  try {
    validated = validateConceptMapping({
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: input.subjectKind,
      subjectKey,
      subjectRevision: input.subjectRevision,
      subjectDigest: input.subjectDigest,
      conceptId: concept._id,
      conceptRevision: concept.currentRevision,
      capabilityId: capability._id,
      capabilityDemandDigest: capability.demandDigest,
      relation: input.relation,
      state: 'suggested',
      authority: 'model_suggestion',
      transitivelyDerived: false,
      coveredCriterionKeys,
      modelSuggestion: input.modelSuggestion,
    })
  } catch (error) {
    throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid concept mapping proposal')
  }

  await assertSubjectLinkBoundsAndUniquenessInTx(ctx, userId, validated.subjectKey, concept._id, capability._id)
  await ensureOwnerConceptPresenceInTx(ctx, userId, verifiedSubject.learningVoidId)

  const mappingId = await ctx.db.insert('learnConceptMappings', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    subjectKind: validated.subjectKind,
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
    ...(verifiedSubject.blueprintRevisionId ? { blueprintRevisionId: verifiedSubject.blueprintRevisionId } : {}),
    ...(verifiedSubject.objectiveId ? { objectiveId: verifiedSubject.objectiveId } : {}),
    ...(verifiedSubject.threadId ? { threadId: verifiedSubject.threadId } : {}),
    ...(verifiedSubject.contributionId ? { contributionId: verifiedSubject.contributionId } : {}),
    ...(verifiedSubject.submissionId ? { submissionId: verifiedSubject.submissionId } : {}),
    conceptId: concept._id,
    conceptRevision: concept.currentRevision,
    capabilityId: capability._id,
    capabilityDemandDigest: capability.demandDigest,
    relation: validated.relation,
    state: 'suggested',
    authority: 'model_suggestion',
    mappingRevision: 1,
    mappingEpoch: 1,
    coveredCriterionKeys: [...validated.coveredCriterionKeys],
    modelSuggestion: validated.modelSuggestion,
    lastEventSequence: 1,
    createdAt: now,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId,
    conceptId: concept._id,
    capabilityId: capability._id,
    ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
    sequence: 1,
    eventKind: 'proposed',
    actor: 'model',
    authority: 'model_suggestion',
    nextState: 'suggested',
    relation: validated.relation,
    reasonCode,
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    conceptRevision: concept.currentRevision,
    capabilityDemandDigest: capability.demandDigest,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  await insertMappingDependenciesInTx(ctx, userId, {
    mappingId,
    conceptId: concept._id,
    learningVoidId: verifiedSubject.learningVoidId,
    blueprintRevisionId: verifiedSubject.blueprintRevisionId,
    objectiveId: verifiedSubject.objectiveId,
    threadId: verifiedSubject.threadId,
    contributionId: verifiedSubject.contributionId,
    submissionId: verifiedSubject.submissionId,
    pinnedRevision: 1,
  }, now)

  const event = (await ctx.db.get(eventId))!
  return formatSafeEventReceipt(event, 1, 1, false)
}

export type ApproveExistingConceptMappingInput = {
  mode: 'existing'
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision: number
  equivalenceBasis?: string
  coveredCriterionKeys?: readonly string[]
  reasonCode?: string
  idempotencyKey: string
  now?: number
}

export type ApproveDirectConceptMappingInput = MappingSubjectPins & {
  mode: 'direct'
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  relation: LearnConceptMappingRelation
  coveredCriterionKeys?: readonly string[]
  equivalenceBasis?: string
  reasonCode?: string
  idempotencyKey: string
  now?: number
}

export type ApproveConceptMappingInput =
  | ApproveExistingConceptMappingInput
  | ApproveDirectConceptMappingInput

/**
 * Explicit authenticated owner approval (`authority: 'learner_approval'`).
 * - Approves a suggested mapping or reverses a prior revocation/dispute/rejection
 *   as a new approval referencing the prior event (`supersededEventId`).
 * - Or directly creates and approves a new owner-confirmed mapping.
 */
export async function approveConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: ApproveConceptMappingInput,
): Promise<ConceptMappingReceipt> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()
  const reasonCode = normalizeReasonCode(input.reasonCode, 'learner_approved')
  const equivalenceBasis = input.equivalenceBasis !== undefined
    ? normalizeBoundedText(input.equivalenceBasis, 'equivalenceBasis', LEARN_CONCEPT_IDENTITY_LIMITS.maxReasonCodeUnits)
    : undefined

  if (input.mode === 'existing') {
    assertPositiveInt(input.expectedMappingRevision, 'expectedMappingRevision')
    const sortedCovered = input.coveredCriterionKeys ? [...input.coveredCriterionKeys].sort() : undefined
    const requestDigest = sha256LearnDigest({
      command: 'approveConceptMapping:existing',
      mappingId: input.mappingId,
      expectedMappingRevision: input.expectedMappingRevision,
      equivalenceBasis: equivalenceBasis ?? null,
      coveredCriterionKeys: sortedCovered ?? null,
      reasonCode,
    })

    const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
    if (idempotency.replay) {
      return formatSafeEventReceipt(
        idempotency.replay.event,
        idempotency.replay.mapping?.mappingRevision ?? input.expectedMappingRevision + 1,
        idempotency.replay.mapping?.mappingEpoch ?? 1,
        true,
      )
    }

    const mapping = await ctx.db.get(input.mappingId)
    if (!mapping || mapping.userId !== userId) {
      throw new LearnAccessError('Concept mapping not found for authenticated owner')
    }
    if (mapping.mappingRevision !== input.expectedMappingRevision) {
      throw new LearnInputValidationError(
        `Optimistic mapping revision conflict: expected ${input.expectedMappingRevision}, found ${mapping.mappingRevision}`,
      )
    }
    if (mapping.state === 'approved') {
      throw new LearnInputValidationError('Concept mapping is already approved')
    }

    const concept = await ctx.db.get(mapping.conceptId)
    if (!concept || concept.userId !== userId) {
      throw new LearnAccessError('Concept not found for authenticated owner')
    }
    if (concept.status !== 'active') {
      throw new LearnInputValidationError(`Cannot approve mapping to concept with status "${concept.status}"`)
    }
    const capability = await ctx.db.get(mapping.capabilityId)
    if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
      throw new LearnAccessError('Capability contract not found for authenticated owner')
    }
    if (capability.demandDigest !== mapping.capabilityDemandDigest) {
      throw new LearnInputValidationError('Capability demandDigest no longer matches pinned mapping demandDigest')
    }

    const verifiedSubject = await verifyOwnedSubjectPinsInTx(ctx, userId, {
      subjectKind: mapping.subjectKind,
      subjectKey: mapping.subjectKey,
      subjectRevision: mapping.subjectRevision,
      subjectDigest: mapping.subjectDigest,
      learningVoidId: mapping.learningVoidId,
      blueprintRevisionId: mapping.blueprintRevisionId,
      objectiveId: mapping.objectiveId,
      threadId: mapping.threadId,
      contributionId: mapping.contributionId,
      submissionId: mapping.submissionId,
    })

    const coveredCriterionKeys = sortedCovered ?? mapping.coveredCriterionKeys
    assertCriterionCoverage({
      subjectKind: mapping.subjectKind,
      relation: mapping.relation,
      capabilityCriterionKeys: capability.criterionKeys,
      coveredCriterionKeys,
      rubricCriterionKeys: verifiedSubject.rubricCriterionKeys,
    })

    const effectiveBasis = equivalenceBasis ?? mapping.equivalenceBasis
    try {
      validateConceptMapping({
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: mapping.subjectKind,
        subjectKey: mapping.subjectKey,
        subjectRevision: mapping.subjectRevision,
        subjectDigest: mapping.subjectDigest,
        conceptId: concept._id,
        conceptRevision: concept.currentRevision,
        capabilityId: capability._id,
        capabilityDemandDigest: capability.demandDigest,
        relation: mapping.relation,
        state: 'approved',
        authority: 'learner_approval',
        transitivelyDerived: false,
        coveredCriterionKeys,
        ...(effectiveBasis ? { equivalenceBasis: effectiveBasis } : {}),
      })
    } catch (error) {
      throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid concept mapping approval')
    }

    // Re-check subject bounds if reactivating from rejected/revoked.
    if (!LIVE_MAPPING_STATES.has(mapping.state)) {
      await assertSubjectLinkBoundsAndUniquenessInTx(
        ctx,
        userId,
        mapping.subjectKey,
        concept._id,
        capability._id,
        { excludeMappingId: mapping._id },
      )
    }

    const priorEvent = await latestMappingEventInTx(ctx, userId, mapping)
    const nextRevision = mapping.mappingRevision + 1
    const nextEpoch = mapping.mappingEpoch + 1
    const nextSequence = mapping.lastEventSequence + 1
    const effectiveLearningVoidId = verifiedSubject.learningVoidId ?? mapping.learningVoidId

    await ensureOwnerConceptPresenceInTx(ctx, userId, effectiveLearningVoidId)

    await ctx.db.patch(mapping._id, {
      state: 'approved',
      authority: 'learner_approval',
      conceptRevision: concept.currentRevision,
      coveredCriterionKeys: [...coveredCriterionKeys],
      ...(effectiveBasis ? { equivalenceBasis: effectiveBasis } : {}),
      ...(verifiedSubject.learningVoidId && !mapping.learningVoidId
        ? { learningVoidId: verifiedSubject.learningVoidId }
        : {}),
      mappingRevision: nextRevision,
      mappingEpoch: nextEpoch,
      lastEventSequence: nextSequence,
      updatedAt: now,
    })

    const eventId = await ctx.db.insert('learnConceptMappingEvents', {
      userId,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      mappingId: mapping._id,
      conceptId: concept._id,
      capabilityId: capability._id,
      ...(effectiveLearningVoidId ? { learningVoidId: effectiveLearningVoidId } : {}),
      sequence: nextSequence,
      eventKind: 'approved',
      actor: 'owner',
      authority: 'learner_approval',
      previousState: mapping.state,
      nextState: 'approved',
      relation: mapping.relation,
      reasonCode,
      subjectKey: mapping.subjectKey,
      subjectRevision: mapping.subjectRevision,
      subjectDigest: mapping.subjectDigest,
      conceptRevision: concept.currentRevision,
      capabilityDemandDigest: capability.demandDigest,
      ...(priorEvent ? { supersededEventId: priorEvent._id } : {}),
      idempotencyKeyHash: idempotency.idempotencyKeyHash,
      requestDigest,
      createdAt: now,
    })

    // Re-attach fresh dependencies if reversing a prior revocation/dispute.
    if (mapping.state === 'revoked' || mapping.state === 'disputed') {
      await insertMappingDependenciesInTx(ctx, userId, {
        mappingId: mapping._id,
        conceptId: concept._id,
        learningVoidId: effectiveLearningVoidId,
        blueprintRevisionId: verifiedSubject.blueprintRevisionId,
        objectiveId: verifiedSubject.objectiveId,
        threadId: verifiedSubject.threadId,
        contributionId: verifiedSubject.contributionId,
        submissionId: verifiedSubject.submissionId,
        pinnedRevision: nextRevision,
      }, now)
    }

    // Resolving a disputed mapping back to approved clears its open dispute
    // count on target projections and advances the owner invalidation epoch so
    // downstream projections rebuild cleanly.
    if (mapping.state === 'disputed') {
      const targetKey = buildConceptTargetKey(concept._id, capability._id)
      const projections = await ctx.db
        .query('learnLearnerModelProjections')
        .withIndex('by_userId_and_targetKey', q => q.eq('userId', userId).eq('targetKey', targetKey))
        .take(8)
      for (const projection of projections) {
        await ctx.db.patch(projection._id, {
          openDisputeCount: Math.max(0, projection.openDisputeCount - 1),
          stale: true,
          updatedAt: now,
        })
      }
      const modelState = await ctx.db
        .query('learnLearnerModelState')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .first()
      if (modelState) {
        await ctx.db.patch(modelState._id, {
          invalidationEpoch: modelState.invalidationEpoch + 1,
          stateRevision: modelState.stateRevision + 1,
          updatedAt: now,
        })
      }
    }

    const event = (await ctx.db.get(eventId))!
    return formatSafeEventReceipt(event, nextRevision, nextEpoch, false)
  }

  // Direct owner approval without prior suggestion
  const subjectKey = normalizeBoundedText(input.subjectKey, 'subjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
  const coveredCriterionKeys = [...(input.coveredCriterionKeys ?? [])].sort()
  const requestDigest = sha256LearnDigest({
    command: 'approveConceptMapping:direct',
    subjectKind: input.subjectKind,
    subjectKey,
    subjectRevision: input.subjectRevision,
    subjectDigest: input.subjectDigest,
    learningVoidId: input.learningVoidId ?? null,
    blueprintRevisionId: input.blueprintRevisionId ?? null,
    objectiveId: input.objectiveId ?? null,
    threadId: input.threadId ?? null,
    contributionId: input.contributionId ?? null,
    submissionId: input.submissionId ?? null,
    conceptId: input.conceptId,
    capabilityId: input.capabilityId,
    relation: input.relation,
    coveredCriterionKeys,
    equivalenceBasis: equivalenceBasis ?? null,
    reasonCode,
  })

  const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
  if (idempotency.replay) {
    return formatSafeEventReceipt(
      idempotency.replay.event,
      idempotency.replay.mapping?.mappingRevision ?? 1,
      idempotency.replay.mapping?.mappingEpoch ?? 1,
      true,
    )
  }

  const concept = await ctx.db.get(input.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  if (concept.status !== 'active') {
    throw new LearnInputValidationError(`Cannot approve mapping to concept with status "${concept.status}"`)
  }
  const capability = await ctx.db.get(input.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner and concept')
  }

  const verifiedSubject = await verifyOwnedSubjectPinsInTx(ctx, userId, {
    ...input,
    subjectKey,
  })
  assertCriterionCoverage({
    subjectKind: input.subjectKind,
    relation: input.relation,
    capabilityCriterionKeys: capability.criterionKeys,
    coveredCriterionKeys,
    rubricCriterionKeys: verifiedSubject.rubricCriterionKeys,
  })

  let validated: ReturnType<typeof validateConceptMapping>
  try {
    validated = validateConceptMapping({
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: input.subjectKind,
      subjectKey,
      subjectRevision: input.subjectRevision,
      subjectDigest: input.subjectDigest,
      conceptId: concept._id,
      conceptRevision: concept.currentRevision,
      capabilityId: capability._id,
      capabilityDemandDigest: capability.demandDigest,
      relation: input.relation,
      state: 'approved',
      authority: 'learner_approval',
      transitivelyDerived: false,
      coveredCriterionKeys,
      ...(equivalenceBasis ? { equivalenceBasis } : {}),
    })
  } catch (error) {
    throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid concept mapping approval')
  }

  await assertSubjectLinkBoundsAndUniquenessInTx(ctx, userId, validated.subjectKey, concept._id, capability._id)
  await ensureOwnerConceptPresenceInTx(ctx, userId, verifiedSubject.learningVoidId)

  const mappingId = await ctx.db.insert('learnConceptMappings', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    subjectKind: validated.subjectKind,
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
    ...(verifiedSubject.blueprintRevisionId ? { blueprintRevisionId: verifiedSubject.blueprintRevisionId } : {}),
    ...(verifiedSubject.objectiveId ? { objectiveId: verifiedSubject.objectiveId } : {}),
    ...(verifiedSubject.threadId ? { threadId: verifiedSubject.threadId } : {}),
    ...(verifiedSubject.contributionId ? { contributionId: verifiedSubject.contributionId } : {}),
    ...(verifiedSubject.submissionId ? { submissionId: verifiedSubject.submissionId } : {}),
    conceptId: concept._id,
    conceptRevision: concept.currentRevision,
    capabilityId: capability._id,
    capabilityDemandDigest: capability.demandDigest,
    relation: validated.relation,
    state: 'approved',
    authority: 'learner_approval',
    mappingRevision: 1,
    mappingEpoch: 1,
    coveredCriterionKeys: [...validated.coveredCriterionKeys],
    ...(equivalenceBasis ? { equivalenceBasis } : {}),
    lastEventSequence: 1,
    createdAt: now,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId,
    conceptId: concept._id,
    capabilityId: capability._id,
    ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
    sequence: 1,
    eventKind: 'approved',
    actor: 'owner',
    authority: 'learner_approval',
    nextState: 'approved',
    relation: validated.relation,
    reasonCode,
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    conceptRevision: concept.currentRevision,
    capabilityDemandDigest: capability.demandDigest,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  await insertMappingDependenciesInTx(ctx, userId, {
    mappingId,
    conceptId: concept._id,
    learningVoidId: verifiedSubject.learningVoidId,
    blueprintRevisionId: verifiedSubject.blueprintRevisionId,
    objectiveId: verifiedSubject.objectiveId,
    threadId: verifiedSubject.threadId,
    contributionId: verifiedSubject.contributionId,
    submissionId: verifiedSubject.submissionId,
    pinnedRevision: 1,
  }, now)

  const event = (await ctx.db.get(eventId))!
  return formatSafeEventReceipt(event, 1, 1, false)
}

export type InheritApprovedConceptMappingInput = {
  sourceMappingId: Id<'learnConceptMappings'>
  sourceObjectiveId: Id<'learnObjectives'>
  targetObjectiveId: Id<'learnObjectives'>
  targetSubjectKey: string
  targetSubjectRevision: number
  targetSubjectDigest: string
  targetDemandDigest: string
  coveredCriterionKeys?: readonly string[]
  idempotencyKey: string
  now?: number
}

/**
 * Server-only deterministic clone inheritance (`authority: 'clone_inheritance'`).
 * Inherits an existing active approved mapping ONLY when semantic definition,
 * capability demand, and current approval are unchanged. Copies zero attempts,
 * source acceptance, or mastery.
 */
export async function inheritApprovedConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: InheritApprovedConceptMappingInput,
): Promise<ConceptMappingReceipt> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()
  const targetSubjectKey = normalizeBoundedText(input.targetSubjectKey, 'targetSubjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
  const coveredCriterionKeys = [...(input.coveredCriterionKeys ?? [])].sort()

  const requestDigest = sha256LearnDigest({
    command: 'inheritApprovedConceptMapping',
    sourceMappingId: input.sourceMappingId,
    sourceObjectiveId: input.sourceObjectiveId,
    targetObjectiveId: input.targetObjectiveId,
    targetSubjectKey,
    targetSubjectRevision: input.targetSubjectRevision,
    targetSubjectDigest: input.targetSubjectDigest,
    targetDemandDigest: input.targetDemandDigest,
    coveredCriterionKeys,
  })

  const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
  if (idempotency.replay) {
    return formatSafeEventReceipt(
      idempotency.replay.event,
      idempotency.replay.mapping?.mappingRevision ?? 1,
      idempotency.replay.mapping?.mappingEpoch ?? 1,
      true,
    )
  }

  const sourceMapping = await ctx.db.get(input.sourceMappingId)
  if (!sourceMapping || sourceMapping.userId !== userId) {
    throw new LearnAccessError('Source mapping not found for authenticated owner')
  }
  if (sourceMapping.state !== 'approved' || sourceMapping.subjectKind !== 'blueprint_objective') {
    throw new LearnInputValidationError('Clone inheritance requires an active approved blueprint_objective source mapping')
  }
  if (sourceMapping.objectiveId !== input.sourceObjectiveId) {
    throw new LearnInputValidationError('sourceObjectiveId does not match source mapping objectiveId')
  }

  const sourceObjective = await ctx.db.get(input.sourceObjectiveId)
  if (!sourceObjective || sourceObjective.userId !== userId) {
    throw new LearnAccessError('Source objective not found for authenticated owner')
  }
  const targetObjective = await ctx.db.get(input.targetObjectiveId)
  if (!targetObjective || targetObjective.userId !== userId) {
    throw new LearnAccessError('Target objective not found for authenticated owner')
  }
  if (sourceObjective._id === targetObjective._id) {
    throw new LearnInputValidationError('Clone inheritance requires a distinct target objective')
  }
  if (targetObjective.sourceClonedFromObjectiveId !== sourceObjective._id) {
    throw new LearnInputValidationError('Clone inheritance requires recorded sourceClonedFromObjectiveId lineage matching sourceObjectiveId')
  }
  if ((targetObjective.depth ?? 'unknown') !== (sourceObjective.depth ?? 'unknown')) {
    throw new LearnInputValidationError('Clone inheritance denied: objective depth changed')
  }

  const concept = await ctx.db.get(sourceMapping.conceptId)
  if (!concept || concept.userId !== userId || concept.status !== 'active') {
    throw new LearnAccessError('Source concept is unavailable for clone inheritance')
  }
  const pinnedConceptRevision = await ctx.db
    .query('learnConceptRevisions')
    .withIndex('by_userId_and_conceptId_and_revision', q =>
      q.eq('userId', userId).eq('conceptId', concept._id).eq('revision', sourceMapping.conceptRevision),
    )
    .unique()
  if (!pinnedConceptRevision || pinnedConceptRevision.definitionDigest !== concept.definitionDigest) {
    throw new LearnInputValidationError('Clone inheritance denied: concept definition changed since source mapping revision')
  }
  const capability = await ctx.db.get(sourceMapping.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Source capability contract is unavailable for clone inheritance')
  }
  if (
    capability.demandDigest !== sourceMapping.capabilityDemandDigest
    || input.targetDemandDigest !== capability.demandDigest
  ) {
    throw new LearnInputValidationError('Clone inheritance denied: assessment or capability demand changed')
  }

  const verifiedTarget = await verifyOwnedSubjectPinsInTx(ctx, userId, {
    subjectKind: 'blueprint_objective',
    subjectKey: targetSubjectKey,
    subjectRevision: input.targetSubjectRevision,
    subjectDigest: input.targetSubjectDigest,
    objectiveId: input.targetObjectiveId,
  })

  const effectiveCovered = coveredCriterionKeys.length > 0 ? coveredCriterionKeys : sourceMapping.coveredCriterionKeys
  assertCriterionCoverage({
    subjectKind: 'blueprint_objective',
    relation: sourceMapping.relation,
    capabilityCriterionKeys: capability.criterionKeys,
    coveredCriterionKeys: effectiveCovered,
    rubricCriterionKeys: verifiedTarget.rubricCriterionKeys,
  })

  let validated: ReturnType<typeof validateConceptMapping>
  try {
    validated = validateConceptMapping({
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: 'blueprint_objective',
      subjectKey: targetSubjectKey,
      subjectRevision: input.targetSubjectRevision,
      subjectDigest: input.targetSubjectDigest,
      conceptId: concept._id,
      conceptRevision: concept.currentRevision,
      capabilityId: capability._id,
      capabilityDemandDigest: capability.demandDigest,
      relation: sourceMapping.relation,
      state: 'approved',
      authority: 'clone_inheritance',
      transitivelyDerived: false,
      coveredCriterionKeys: effectiveCovered,
      cloneLineage: {
        sourceObjectiveId: input.sourceObjectiveId,
        sourceMappingId: sourceMapping._id,
        sourceDefinitionDigest: concept.definitionDigest,
        sourceDemandDigest: sourceMapping.capabilityDemandDigest,
        sourceApprovalVerified: true,
      },
    })
  } catch (error) {
    throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid clone inheritance mapping')
  }

  await assertSubjectLinkBoundsAndUniquenessInTx(ctx, userId, validated.subjectKey, concept._id, capability._id)
  await ensureOwnerConceptPresenceInTx(ctx, userId, verifiedTarget.learningVoidId)

  const mappingId = await ctx.db.insert('learnConceptMappings', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    subjectKind: 'blueprint_objective',
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    ...(verifiedTarget.learningVoidId ? { learningVoidId: verifiedTarget.learningVoidId } : {}),
    ...(verifiedTarget.blueprintRevisionId ? { blueprintRevisionId: verifiedTarget.blueprintRevisionId } : {}),
    ...(verifiedTarget.objectiveId ? { objectiveId: verifiedTarget.objectiveId } : {}),
    conceptId: concept._id,
    conceptRevision: concept.currentRevision,
    capabilityId: capability._id,
    capabilityDemandDigest: capability.demandDigest,
    relation: validated.relation,
    state: 'approved',
    authority: 'clone_inheritance',
    mappingRevision: 1,
    mappingEpoch: 1,
    coveredCriterionKeys: [...validated.coveredCriterionKeys],
    cloneSourceObjectiveId: input.sourceObjectiveId,
    cloneSourceMappingId: sourceMapping._id,
    lastEventSequence: 1,
    createdAt: now,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId,
    conceptId: concept._id,
    capabilityId: capability._id,
    ...(verifiedTarget.learningVoidId ? { learningVoidId: verifiedTarget.learningVoidId } : {}),
    sequence: 1,
    eventKind: 'approved',
    actor: 'server',
    authority: 'clone_inheritance',
    nextState: 'approved',
    relation: validated.relation,
    reasonCode: 'clone_inherited_unchanged_demand',
    subjectKey: validated.subjectKey,
    subjectRevision: validated.subjectRevision,
    subjectDigest: validated.subjectDigest,
    conceptRevision: concept.currentRevision,
    capabilityDemandDigest: capability.demandDigest,
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  await insertMappingDependenciesInTx(ctx, userId, {
    mappingId,
    conceptId: concept._id,
    learningVoidId: verifiedTarget.learningVoidId,
    blueprintRevisionId: verifiedTarget.blueprintRevisionId,
    objectiveId: verifiedTarget.objectiveId,
    pinnedRevision: 1,
  }, now)

  const event = (await ctx.db.get(eventId))!
  return formatSafeEventReceipt(event, 1, 1, false)
}

export type TransitionConceptMappingInput = {
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision: number
  reasonCode?: string
  idempotencyKey: string
  authority?: LearnConceptMappingAuthority
  now?: number
}

async function transitionMappingStateInTx(
  ctx: MutationCtx,
  userId: string,
  input: TransitionConceptMappingInput,
  config: {
    command: string
    targetState: 'rejected' | 'disputed' | 'revoked'
    eventKind: 'rejected' | 'disputed' | 'revoked'
    allowedPreviousStates: readonly LearnConceptMappingState[]
    defaultAuthority: LearnConceptMappingAuthority
    allowedAuthorities: readonly LearnConceptMappingAuthority[]
    defaultReasonCode: string
    invalidationReason?: 'mapping_disputed' | 'mapping_revoked'
  },
): Promise<{
  readonly receipt: ConceptMappingReceipt
  readonly invalidation?: InvalidateMappingDependentsSummary
}> {
  assertValidOwnerUserId(userId)
  assertPositiveInt(input.expectedMappingRevision, 'expectedMappingRevision')
  const now = input.now ?? Date.now()
  const reasonCode = normalizeReasonCode(input.reasonCode, config.defaultReasonCode)
  const authority = input.authority ?? config.defaultAuthority

  if (!config.allowedAuthorities.includes(authority)) {
    throw new LearnInputValidationError(
      `Authority "${authority}" is not permitted for ${config.command}`,
    )
  }

  const requestDigest = sha256LearnDigest({
    command: config.command,
    mappingId: input.mappingId,
    expectedMappingRevision: input.expectedMappingRevision,
    authority,
    reasonCode,
  })

  const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
  if (idempotency.replay) {
    return {
      receipt: formatSafeEventReceipt(
        idempotency.replay.event,
        idempotency.replay.mapping?.mappingRevision ?? input.expectedMappingRevision + 1,
        idempotency.replay.mapping?.mappingEpoch ?? 1,
        true,
      ),
    }
  }

  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }
  if (mapping.mappingRevision !== input.expectedMappingRevision) {
    throw new LearnInputValidationError(
      `Optimistic mapping revision conflict: expected ${input.expectedMappingRevision}, found ${mapping.mappingRevision}`,
    )
  }
  if (!config.allowedPreviousStates.includes(mapping.state)) {
    throw new LearnInputValidationError(
      `Cannot transition concept mapping from "${mapping.state}" to "${config.targetState}"`,
    )
  }

  try {
    validateConceptMapping({
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: mapping.subjectKind,
      subjectKey: mapping.subjectKey,
      subjectRevision: mapping.subjectRevision,
      subjectDigest: mapping.subjectDigest,
      conceptId: mapping.conceptId,
      conceptRevision: mapping.conceptRevision,
      capabilityId: mapping.capabilityId,
      capabilityDemandDigest: mapping.capabilityDemandDigest,
      relation: mapping.relation,
      state: config.targetState,
      authority,
      transitivelyDerived: false,
      coveredCriterionKeys: mapping.coveredCriterionKeys,
    })
  } catch (error) {
    throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid concept mapping transition')
  }

  const priorEvent = await latestMappingEventInTx(ctx, userId, mapping)
  const nextRevision = mapping.mappingRevision + 1
  const nextEpoch = mapping.mappingEpoch + 1
  const nextSequence = mapping.lastEventSequence + 1
  const actor = authority === 'system_invalidation' ? 'server' : 'owner'

  await ctx.db.patch(mapping._id, {
    state: config.targetState,
    authority,
    mappingRevision: nextRevision,
    mappingEpoch: nextEpoch,
    lastEventSequence: nextSequence,
    updatedAt: now,
  })

  const eventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId: mapping._id,
    conceptId: mapping.conceptId,
    capabilityId: mapping.capabilityId,
    ...(mapping.learningVoidId ? { learningVoidId: mapping.learningVoidId } : {}),
    sequence: nextSequence,
    eventKind: config.eventKind,
    actor,
    authority,
    previousState: mapping.state,
    nextState: config.targetState,
    relation: mapping.relation,
    reasonCode,
    subjectKey: mapping.subjectKey,
    subjectRevision: mapping.subjectRevision,
    subjectDigest: mapping.subjectDigest,
    conceptRevision: mapping.conceptRevision,
    capabilityDemandDigest: mapping.capabilityDemandDigest,
    ...(priorEvent ? { supersededEventId: priorEvent._id } : {}),
    idempotencyKeyHash: idempotency.idempotencyKeyHash,
    requestDigest,
    createdAt: now,
  })

  const invalidation = config.invalidationReason
    ? await invalidateMappingDependentsInTx(ctx, userId, mapping, config.invalidationReason, now)
    : undefined

  const event = (await ctx.db.get(eventId))!
  return {
    receipt: formatSafeEventReceipt(event, nextRevision, nextEpoch, false),
    ...(invalidation ? { invalidation } : {}),
  }
}

export async function rejectConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: TransitionConceptMappingInput,
): Promise<ConceptMappingReceipt> {
  const { receipt } = await transitionMappingStateInTx(ctx, userId, input, {
    command: 'rejectConceptMapping',
    targetState: 'rejected',
    eventKind: 'rejected',
    allowedPreviousStates: ['suggested'],
    defaultAuthority: 'learner_rejection',
    allowedAuthorities: ['learner_rejection', 'learner_correction'],
    defaultReasonCode: 'learner_rejected',
  })
  return receipt
}

export async function disputeConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: TransitionConceptMappingInput,
): Promise<{
  readonly receipt: ConceptMappingReceipt
  readonly invalidation?: InvalidateMappingDependentsSummary
}> {
  return await transitionMappingStateInTx(ctx, userId, input, {
    command: 'disputeConceptMapping',
    targetState: 'disputed',
    eventKind: 'disputed',
    allowedPreviousStates: ['approved', 'suggested'],
    defaultAuthority: 'learner_dispute',
    allowedAuthorities: ['learner_dispute', 'system_invalidation'],
    defaultReasonCode: 'learner_disputed',
    invalidationReason: 'mapping_disputed',
  })
}

export async function revokeConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: TransitionConceptMappingInput,
): Promise<{
  readonly receipt: ConceptMappingReceipt
  readonly invalidation?: InvalidateMappingDependentsSummary
}> {
  return await transitionMappingStateInTx(ctx, userId, input, {
    command: 'revokeConceptMapping',
    targetState: 'revoked',
    eventKind: 'revoked',
    allowedPreviousStates: ['approved', 'disputed'],
    defaultAuthority: 'learner_revocation',
    allowedAuthorities: ['learner_revocation', 'system_invalidation'],
    defaultReasonCode: 'learner_revoked',
    invalidationReason: 'mapping_revoked',
  })
}

export type CorrectionReplacementInput = {
  conceptId: Id<'learnConcepts'>
  capabilityId: Id<'learnConceptCapabilities'>
  relation: LearnConceptMappingRelation
  coveredCriterionKeys?: readonly string[]
  equivalenceBasis?: string
}

export type CorrectConceptMappingInput = {
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision: number
  replacements: readonly CorrectionReplacementInput[]
  reasonCode?: string
  idempotencyKey: string
  now?: number
}

export type CorrectConceptMappingResult = {
  readonly receipt: ConceptMappingReceipt
  readonly revokedMappingId: Id<'learnConceptMappings'>
  readonly replacementMappingIds: readonly Id<'learnConceptMappings'>[]
  readonly invalidation?: InvalidateMappingDependentsSummary
}

/**
 * Corrects a mapping without mutating the old decision's semantic assertion:
 * revokes the old mapping, immediately invalidates its dependents, and appends
 * 1..8 replacement approved mappings under an incremented `mappingEpoch`.
 */
export async function correctConceptMappingInTx(
  ctx: MutationCtx,
  userId: string,
  input: CorrectConceptMappingInput,
): Promise<CorrectConceptMappingResult> {
  assertValidOwnerUserId(userId)
  assertPositiveInt(input.expectedMappingRevision, 'expectedMappingRevision')
  const now = input.now ?? Date.now()
  const reasonCode = normalizeReasonCode(input.reasonCode, 'learner_corrected')

  if (
    input.replacements.length === 0
    || input.replacements.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject
  ) {
    throw new LearnInputValidationError(
      `Correction requires between 1 and ${LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject} replacement mappings`,
    )
  }

  const normalizedReplacements = input.replacements.map((replacement, idx) => ({
    conceptId: replacement.conceptId,
    capabilityId: replacement.capabilityId,
    relation: replacement.relation,
    coveredCriterionKeys: [...(replacement.coveredCriterionKeys ?? [])].sort(),
    equivalenceBasis: replacement.equivalenceBasis !== undefined
      ? normalizeBoundedText(
          replacement.equivalenceBasis,
          `replacements[${idx}].equivalenceBasis`,
          LEARN_CONCEPT_IDENTITY_LIMITS.maxReasonCodeUnits,
        )
      : undefined,
  }))

  const pairKeys = new Set<string>()
  for (const replacement of normalizedReplacements) {
    const pairKey = `${replacement.conceptId}:${replacement.capabilityId}`
    if (pairKeys.has(pairKey)) {
      throw new LearnInputValidationError('Duplicate replacement (conceptId, capabilityId) target')
    }
    pairKeys.add(pairKey)
  }

  const requestDigest = sha256LearnDigest({
    command: 'correctConceptMapping',
    mappingId: input.mappingId,
    expectedMappingRevision: input.expectedMappingRevision,
    replacements: normalizedReplacements,
    reasonCode,
  })

  const idempotency = await checkIdempotencyReplayInTx(ctx, userId, input.idempotencyKey, requestDigest)
  if (idempotency.replay) {
    const replacementIds = idempotency.replay.events.map(event => event.mappingId)
    return {
      receipt: formatSafeEventReceipt(
        idempotency.replay.event,
        idempotency.replay.mapping?.mappingRevision ?? 1,
        idempotency.replay.mapping?.mappingEpoch ?? 1,
        true,
      ),
      revokedMappingId: input.mappingId,
      replacementMappingIds: replacementIds,
    }
  }

  const priorMapping = await ctx.db.get(input.mappingId)
  if (!priorMapping || priorMapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }
  if (priorMapping.mappingRevision !== input.expectedMappingRevision) {
    throw new LearnInputValidationError(
      `Optimistic mapping revision conflict: expected ${input.expectedMappingRevision}, found ${priorMapping.mappingRevision}`,
    )
  }
  if (priorMapping.state === 'rejected' || priorMapping.state === 'revoked') {
    throw new LearnInputValidationError(
      `Cannot correct a mapping with status "${priorMapping.state}"; approve a new mapping instead`,
    )
  }

  const verifiedSubject = await verifyOwnedSubjectPinsInTx(ctx, userId, {
    subjectKind: priorMapping.subjectKind,
    subjectKey: priorMapping.subjectKey,
    subjectRevision: priorMapping.subjectRevision,
    subjectDigest: priorMapping.subjectDigest,
    learningVoidId: priorMapping.learningVoidId,
    blueprintRevisionId: priorMapping.blueprintRevisionId,
    objectiveId: priorMapping.objectiveId,
    threadId: priorMapping.threadId,
    contributionId: priorMapping.contributionId,
    submissionId: priorMapping.submissionId,
  })

  // Validate all replacements BEFORE mutating priorMapping so any validation error fails atomically.
  const preparedReplacements: Array<{
    concept: Doc<'learnConcepts'>
    capability: Doc<'learnConceptCapabilities'>
    validated: ReturnType<typeof validateConceptMapping>
    equivalenceBasis?: string
  }> = []

  const liveSubjectMappings = await loadLiveMappingsForSubjectInTx(ctx, userId, priorMapping.subjectKey)
  const otherLiveMappings = liveSubjectMappings.filter(row => row._id !== priorMapping._id)
  if (
    otherLiveMappings.length + normalizedReplacements.length
    > LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject
  ) {
    throw new LearnInputValidationError(
      `Correction exceeds hard bound of ${LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject} capability links per subject`,
    )
  }

  for (const replacement of normalizedReplacements) {
    const concept = await ctx.db.get(replacement.conceptId)
    if (!concept || concept.userId !== userId) {
      throw new LearnAccessError('Replacement concept not found for authenticated owner')
    }
    if (concept.status !== 'active') {
      throw new LearnInputValidationError(`Cannot map to concept with status "${concept.status}"`)
    }
    const capability = await ctx.db.get(replacement.capabilityId)
    if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
      throw new LearnAccessError('Replacement capability contract not found for authenticated owner and concept')
    }
    if (otherLiveMappings.some(row => row.conceptId === concept._id && row.capabilityId === capability._id)) {
      throw new LearnInputValidationError(
        'Another live mapping already exists for this subject, replacement concept, and capability contract',
      )
    }
    assertCriterionCoverage({
      subjectKind: priorMapping.subjectKind,
      relation: replacement.relation,
      capabilityCriterionKeys: capability.criterionKeys,
      coveredCriterionKeys: replacement.coveredCriterionKeys,
      rubricCriterionKeys: verifiedSubject.rubricCriterionKeys,
    })

    let validated: ReturnType<typeof validateConceptMapping>
    try {
      validated = validateConceptMapping({
        policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        subjectKind: priorMapping.subjectKind,
        subjectKey: priorMapping.subjectKey,
        subjectRevision: priorMapping.subjectRevision,
        subjectDigest: priorMapping.subjectDigest,
        conceptId: concept._id,
        conceptRevision: concept.currentRevision,
        capabilityId: capability._id,
        capabilityDemandDigest: capability.demandDigest,
        relation: replacement.relation,
        state: 'approved',
        authority: 'learner_correction',
        transitivelyDerived: false,
        coveredCriterionKeys: replacement.coveredCriterionKeys,
        ...(replacement.equivalenceBasis ? { equivalenceBasis: replacement.equivalenceBasis } : {}),
      })
    } catch (error) {
      throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid replacement concept mapping')
    }
    preparedReplacements.push({
      concept,
      capability,
      validated,
      equivalenceBasis: replacement.equivalenceBasis,
    })
  }

  const effectiveLearningVoidId = verifiedSubject.learningVoidId ?? priorMapping.learningVoidId
  await ensureOwnerConceptPresenceInTx(ctx, userId, effectiveLearningVoidId)

  const priorLastEvent = await latestMappingEventInTx(ctx, userId, priorMapping)
  const nextEpoch = priorMapping.mappingEpoch + 1
  const revokedRevision = priorMapping.mappingRevision + 1
  const revokedSequence = priorMapping.lastEventSequence + 1
  await ctx.db.patch(priorMapping._id, {
    state: 'revoked',
    authority: 'learner_correction',
    ...(effectiveLearningVoidId && !priorMapping.learningVoidId
      ? { learningVoidId: effectiveLearningVoidId }
      : {}),
    mappingRevision: revokedRevision,
    mappingEpoch: nextEpoch,
    lastEventSequence: revokedSequence,
    updatedAt: now,
  })
  const supersededEventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId: priorMapping._id,
    conceptId: priorMapping.conceptId,
    capabilityId: priorMapping.capabilityId,
    ...(effectiveLearningVoidId ? { learningVoidId: effectiveLearningVoidId } : {}),
    sequence: revokedSequence,
    eventKind: 'revoked',
    actor: 'owner',
    authority: 'learner_correction',
    previousState: priorMapping.state,
    nextState: 'revoked',
    relation: priorMapping.relation,
    reasonCode,
    subjectKey: priorMapping.subjectKey,
    subjectRevision: priorMapping.subjectRevision,
    subjectDigest: priorMapping.subjectDigest,
    conceptRevision: priorMapping.conceptRevision,
    capabilityDemandDigest: priorMapping.capabilityDemandDigest,
    ...(priorLastEvent ? { supersededEventId: priorLastEvent._id } : {}),
    createdAt: now,
  })

  const invalidation = await invalidateMappingDependentsInTx(
    ctx,
    userId,
    priorMapping,
    'mapping_corrected',
    now,
  )

  const replacementMappingIds: Id<'learnConceptMappings'>[] = []
  let primaryEventId: Id<'learnConceptMappingEvents'> | undefined

  for (let idx = 0; idx < preparedReplacements.length; idx++) {
    const item = preparedReplacements[idx]!
    const newMappingId = await ctx.db.insert('learnConceptMappings', {
      userId,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: priorMapping.subjectKind,
      subjectKey: priorMapping.subjectKey,
      subjectRevision: priorMapping.subjectRevision,
      subjectDigest: priorMapping.subjectDigest,
      ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
      ...(verifiedSubject.blueprintRevisionId ? { blueprintRevisionId: verifiedSubject.blueprintRevisionId } : {}),
      ...(verifiedSubject.objectiveId ? { objectiveId: verifiedSubject.objectiveId } : {}),
      ...(verifiedSubject.threadId ? { threadId: verifiedSubject.threadId } : {}),
      ...(verifiedSubject.contributionId ? { contributionId: verifiedSubject.contributionId } : {}),
      ...(verifiedSubject.submissionId ? { submissionId: verifiedSubject.submissionId } : {}),
      conceptId: item.concept._id,
      conceptRevision: item.concept.currentRevision,
      capabilityId: item.capability._id,
      capabilityDemandDigest: item.capability.demandDigest,
      relation: item.validated.relation,
      state: 'approved',
      authority: 'learner_correction',
      mappingRevision: 1,
      mappingEpoch: nextEpoch,
      coveredCriterionKeys: [...item.validated.coveredCriterionKeys],
      ...(item.equivalenceBasis ? { equivalenceBasis: item.equivalenceBasis } : {}),
      lastEventSequence: 1,
      createdAt: now,
      updatedAt: now,
    })
    replacementMappingIds.push(newMappingId)

    const eventId = await ctx.db.insert('learnConceptMappingEvents', {
      userId,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      mappingId: newMappingId,
      conceptId: item.concept._id,
      capabilityId: item.capability._id,
      ...(verifiedSubject.learningVoidId ? { learningVoidId: verifiedSubject.learningVoidId } : {}),
      sequence: 1,
      eventKind: 'corrected',
      actor: 'owner',
      authority: 'learner_correction',
      previousState: priorMapping.state,
      nextState: 'approved',
      relation: item.validated.relation,
      reasonCode,
      subjectKey: priorMapping.subjectKey,
      subjectRevision: priorMapping.subjectRevision,
      subjectDigest: priorMapping.subjectDigest,
      conceptRevision: item.concept.currentRevision,
      capabilityDemandDigest: item.capability.demandDigest,
      ...(supersededEventId ? { supersededEventId } : {}),
      idempotencyKeyHash: idempotency.idempotencyKeyHash,
      requestDigest,
      createdAt: now,
    })
    if (idx === 0) primaryEventId = eventId

    await insertMappingDependenciesInTx(ctx, userId, {
      mappingId: newMappingId,
      conceptId: item.concept._id,
      learningVoidId: verifiedSubject.learningVoidId,
      blueprintRevisionId: verifiedSubject.blueprintRevisionId,
      objectiveId: verifiedSubject.objectiveId,
      threadId: verifiedSubject.threadId,
      contributionId: verifiedSubject.contributionId,
      submissionId: verifiedSubject.submissionId,
      pinnedRevision: 1,
    }, now)
  }

  const primaryEvent = (await ctx.db.get(primaryEventId!))!
  return {
    receipt: formatSafeEventReceipt(primaryEvent, 1, nextEpoch, false),
    revokedMappingId: priorMapping._id,
    replacementMappingIds,
    invalidation,
  }
}

export type ResolvedConceptMappingEntry = {
  readonly mapping: Doc<'learnConceptMappings'>
  readonly concept: Doc<'learnConcepts'>
  readonly capability: Doc<'learnConceptCapabilities'>
  readonly targetKey: string
}

export type ResolveApprovedConceptMappingResult =
  | { readonly status: 'unmapped', readonly mappings: readonly [] }
  | {
    readonly status: 'resolved'
    readonly mapping: Doc<'learnConceptMappings'>
    readonly concept: Doc<'learnConcepts'>
    readonly capability: Doc<'learnConceptCapabilities'>
    readonly targetKey: string
    readonly mappings: readonly [ResolvedConceptMappingEntry]
  }
  | {
    readonly status: 'ambiguous'
    readonly mappings: readonly ResolvedConceptMappingEntry[]
  }

/**
 * Resolves the active, owner-scoped, directly approved `exact` capability
 * mapping for a subject. Strictly non-transitive: never follows chains of
 * related or approved mappings.
 */
export async function resolveApprovedConceptMappingInTx(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  input: {
    subjectKey: string
    conceptId?: Id<'learnConcepts'>
    capabilityId?: Id<'learnConceptCapabilities'>
  },
): Promise<ResolveApprovedConceptMappingResult> {
  assertValidOwnerUserId(userId)
  const subjectKey = normalizeBoundedText(input.subjectKey, 'subjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)

  const candidates = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_subjectKey_and_state', q =>
      q.eq('userId', userId).eq('subjectKey', subjectKey).eq('state', 'approved'),
    )
    .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1)

  const resolved: ResolvedConceptMappingEntry[] = []
  for (const mapping of candidates) {
    if (
      mapping.userId !== userId
      || mapping.state !== 'approved'
      || mapping.relation !== 'exact'
      || mapping.subjectKind === 'cross_feature_contribution'
    ) {
      continue
    }
    if (input.conceptId && mapping.conceptId !== input.conceptId) continue
    if (input.capabilityId && mapping.capabilityId !== input.capabilityId) continue

    const concept = await ctx.db.get(mapping.conceptId)
    if (!concept || concept.userId !== userId || concept.status !== 'active') continue
    const capability = await ctx.db.get(mapping.capabilityId)
    if (
      !capability
      || capability.userId !== userId
      || capability.conceptId !== concept._id
      || capability.demandDigest !== mapping.capabilityDemandDigest
    ) {
      continue
    }

    resolved.push({
      mapping,
      concept,
      capability,
      targetKey: buildConceptTargetKey(concept._id, capability._id),
    })
  }

  if (resolved.length === 0) {
    return { status: 'unmapped', mappings: [] }
  }
  if (resolved.length === 1) {
    const only = resolved[0]!
    return {
      status: 'resolved',
      mapping: only.mapping,
      concept: only.concept,
      capability: only.capability,
      targetKey: only.targetKey,
      mappings: [only],
    }
  }
  return {
    status: 'ambiguous',
    mappings: resolved,
  }
}

export type LinkConceptObservationInput = {
  mappingId: Id<'learnConceptMappings'>
  expectedMappingRevision?: number
  useKind: 'knowledge' | 'support_only'
  submissionId: Id<'learnResponses'>
  scoringExecutionId?: Id<'learnScoringExecutions'>
  attemptId?: Id<'masteryAttempts'>
  caseId?: Id<'learnAssessmentCases'>
  learningVoidId?: Id<'learningVoids'>
  blueprintRevisionId?: Id<'learnBlueprintRevisions'>
  objectiveId?: Id<'learnObjectives'>
  threadId?: Id<'learningThreads'>
  componentKey: string
  componentRosterSize: number
  passed?: boolean
  usedSubstantiveHelp?: boolean | 'unknown'
  confidenceRating?: number
  misconceptionTags?: readonly string[]
  heldOutMeasurement: boolean
  acceptedAt: number
  availableAt: number
  // Qualification pins evaluated via frozen `qualifiesConceptObservation`
  assessedCapability: boolean
  t0Backed: boolean
  unassisted: boolean | 'unknown'
  serverScoredValid: boolean
  completePins: boolean
  caseClean: boolean | 'unknown'
  factualContributionOnly?: boolean
  compoundTotalOnly?: boolean
  now?: number
}

export type LinkConceptObservationResult =
  | {
    readonly status: 'admitted'
    readonly reasonCode: string
    readonly observationLinkId: Id<'learnConceptObservationLinks'>
    readonly targetKey: string
    readonly created: true
  }
  | {
    readonly status: 'deduplicated'
    readonly reasonCode: 'canonical_observation_exists'
    readonly observationLinkId: Id<'learnConceptObservationLinks'>
    readonly targetKey: string
    readonly created: false
  }
  | {
    readonly status: 'excluded'
    readonly reasonCode: string
    readonly observationLinkId: null
    readonly created: false
  }

/**
 * Links a canonical observation to a Concept + Capability Contract for the
 * authenticated owner.
 * - Enforces `qualifiesConceptObservation` for `'knowledge'` links (only active
 *   approved exact assessed-capability mappings admit Knowledge observations).
 * - Checks live mapping state/revision to prevent approval/revocation races.
 * - Deduplicates by canonical `(submissionId, resultId, componentKey)` within owner.
 * - Never mutates original attempts, scope mastery, or case exposure tombstones.
 */
export async function linkConceptObservationForOwnerInTx(
  ctx: MutationCtx,
  userId: string,
  input: LinkConceptObservationInput,
): Promise<LinkConceptObservationResult> {
  assertValidOwnerUserId(userId)
  const now = input.now ?? Date.now()

  const componentKey = normalizeBoundedText(input.componentKey, 'componentKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)
  if (
    !Number.isSafeInteger(input.componentRosterSize)
    || input.componentRosterSize < 1
    || input.componentRosterSize > LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent
  ) {
    throw new LearnInputValidationError(
      `componentRosterSize must be an integer between 1 and ${LEARN_CONCEPT_IDENTITY_LIMITS.maxRubricCriteriaPerComponent}`,
    )
  }
  if (!Number.isSafeInteger(input.acceptedAt) || input.acceptedAt < 0) {
    throw new LearnInputValidationError('acceptedAt must be a non-negative integer timestamp')
  }
  if (!Number.isSafeInteger(input.availableAt) || input.availableAt < 0) {
    throw new LearnInputValidationError('availableAt must be a non-negative integer timestamp')
  }
  if (
    input.confidenceRating !== undefined
    && (!Number.isFinite(input.confidenceRating) || input.confidenceRating < 1 || input.confidenceRating > 5)
  ) {
    throw new LearnInputValidationError('confidenceRating must be a finite number between 1 and 5')
  }
  const sanitizedMisconceptionTags = input.misconceptionTags !== undefined
    ? normalizeBoundedList(input.misconceptionTags, 'misconceptionTags', 8, 64)
    : undefined

  const submission = await ctx.db.get(input.submissionId)
  if (!submission || submission.userId !== userId) {
    throw new LearnAccessError('Response submission not found for authenticated owner')
  }
  const mapping = await ctx.db.get(input.mappingId)
  if (!mapping || mapping.userId !== userId) {
    throw new LearnAccessError('Concept mapping not found for authenticated owner')
  }
  if (mapping.subjectKind === 'assessed_response_component' && mapping.submissionId !== submission._id) {
    throw new LearnInputValidationError('Submission does not match assessed_response_component mapping submissionId')
  }
  let standaloneThreadVoidId: Id<'learningVoids'> | undefined
  if (submission.scopeKind === 'v2') {
    if (input.learningVoidId && input.learningVoidId !== submission.learningVoidId) {
      throw new LearnInputValidationError('learningVoidId does not match submission learningVoidId')
    }
    if (mapping.learningVoidId && mapping.learningVoidId !== submission.learningVoidId) {
      throw new LearnInputValidationError('Mapping learningVoidId does not match submission learningVoidId')
    }
  } else {
    if (input.threadId && input.threadId !== submission.threadId) {
      throw new LearnInputValidationError('threadId does not match submission threadId')
    }
    if (mapping.threadId && mapping.threadId !== submission.threadId) {
      throw new LearnInputValidationError('Mapping threadId does not match submission threadId')
    }
    const submissionThread = await ctx.db.get(submission.threadId)
    if (!submissionThread || submissionThread.userId !== userId) {
      throw new LearnAccessError('Submission learning thread not found for authenticated owner')
    }
    if (submissionThread.learningVoidId) {
      if (input.learningVoidId && input.learningVoidId !== submissionThread.learningVoidId) {
        throw new LearnInputValidationError('learningVoidId does not match submission thread learningVoidId')
      }
      if (mapping.learningVoidId && mapping.learningVoidId !== submissionThread.learningVoidId) {
        throw new LearnInputValidationError('Mapping learningVoidId does not match submission thread learningVoidId')
      }
      standaloneThreadVoidId = submissionThread.learningVoidId
    }
  }
  const concept = await ctx.db.get(mapping.conceptId)
  if (!concept || concept.userId !== userId) {
    throw new LearnAccessError('Concept not found for authenticated owner')
  }
  const capability = await ctx.db.get(mapping.capabilityId)
  if (!capability || capability.userId !== userId || capability.conceptId !== concept._id) {
    throw new LearnAccessError('Capability contract not found for authenticated owner')
  }

  if (input.scoringExecutionId) {
    const execution = await ctx.db.get(input.scoringExecutionId)
    if (!execution || execution.userId !== userId || execution.submissionId !== submission._id) {
      throw new LearnAccessError('Scoring execution not found for authenticated owner and submission')
    }
  }
  if (input.attemptId) {
    const attempt = await ctx.db.get(input.attemptId)
    if (!attempt || attempt.userId !== userId) {
      throw new LearnAccessError('Mastery attempt not found for authenticated owner')
    }
  }
  if (input.caseId) {
    const assessmentCase = await ctx.db.get(input.caseId)
    if (!assessmentCase || assessmentCase.userId !== userId) {
      throw new LearnAccessError('Assessment case not found for authenticated owner')
    }
  }
  if (input.learningVoidId) {
    const voidRow = await ctx.db.get(input.learningVoidId)
    if (!voidRow || voidRow.userId !== userId) {
      throw new LearnAccessError('Learning Void not found for authenticated owner')
    }
  }
  if (input.blueprintRevisionId) {
    const bp = await ctx.db.get(input.blueprintRevisionId)
    if (!bp || bp.userId !== userId) {
      throw new LearnAccessError('Blueprint revision not found for authenticated owner')
    }
  }
  if (input.objectiveId) {
    const objective = await ctx.db.get(input.objectiveId)
    if (!objective || objective.userId !== userId) {
      throw new LearnAccessError('Objective not found for authenticated owner')
    }
  }
  if (input.threadId) {
    const thread = await ctx.db.get(input.threadId)
    if (!thread || thread.userId !== userId) {
      throw new LearnAccessError('Learning thread not found for authenticated owner')
    }
  }

  if (input.expectedMappingRevision !== undefined && mapping.mappingRevision !== input.expectedMappingRevision) {
    return {
      status: 'excluded',
      reasonCode: 'mapping_revision_changed',
      observationLinkId: null,
      created: false,
    }
  }

  if (concept.status !== 'active') {
    return {
      status: 'excluded',
      reasonCode: 'concept_not_active',
      observationLinkId: null,
      created: false,
    }
  }

  if (capability.demandDigest !== mapping.capabilityDemandDigest) {
    return {
      status: 'excluded',
      reasonCode: 'capability_demand_mismatch',
      observationLinkId: null,
      created: false,
    }
  }

  if (input.useKind === 'knowledge') {
    const qualification = qualifiesConceptObservation({
      mappingState: mapping.state,
      mappingRelation: mapping.relation,
      subjectKind: mapping.subjectKind,
      assessedCapability: input.assessedCapability,
      t0Backed: input.t0Backed,
      unassisted: input.unassisted,
      serverScoredValid: input.serverScoredValid,
      completePins: input.completePins,
      caseClean: input.caseClean,
      disputed: mapping.state === 'disputed',
      revoked: mapping.state === 'revoked',
      factualContributionOnly: input.factualContributionOnly ?? false,
      compoundTotalOnly: input.compoundTotalOnly ?? false,
    })
    if (!qualification.eligible) {
      return {
        status: 'excluded',
        reasonCode: qualification.reasonCode,
        observationLinkId: null,
        created: false,
      }
    }
    if (typeof input.passed !== 'boolean') {
      return {
        status: 'excluded',
        reasonCode: 'missing_pass_fail_outcome',
        observationLinkId: null,
        created: false,
      }
    }
  } else {
    if (mapping.state !== 'approved') {
      return {
        status: 'excluded',
        reasonCode: mapping.state === 'revoked'
          ? 'mapping_revoked'
          : mapping.state === 'disputed'
            ? 'mapping_disputed'
            : 'mapping_not_approved',
        observationLinkId: null,
        created: false,
      }
    }
  }

  const targetKey = buildConceptTargetKey(concept._id, capability._id)

  // Canonical deduplication by (submissionId, resultId, componentKey, targetKey) within owner
  const existingLinks = await ctx.db
    .query('learnConceptObservationLinks')
    .withIndex('by_userId_and_submissionId_and_componentKey', q =>
      q.eq('userId', userId).eq('submissionId', submission._id).eq('componentKey', componentKey),
    )
    .order('desc')
    .take(16)

  const duplicate = existingLinks.find(link =>
    link.status === 'admitted'
    && link.targetKey === targetKey
    && link.useKind === input.useKind
    && (link.scoringExecutionId ?? null) === (input.scoringExecutionId ?? null)
    && (link.attemptId ?? null) === (input.attemptId ?? null),
  )
  if (duplicate) {
    return {
      status: 'deduplicated',
      reasonCode: 'canonical_observation_exists',
      observationLinkId: duplicate._id,
      targetKey: duplicate.targetKey,
      created: false,
    }
  }

  const modelState = await ctx.db
    .query('learnLearnerModelState')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .first()

  const effectiveVoidId = input.learningVoidId
    ?? mapping.learningVoidId
    ?? (submission.scopeKind === 'v2' ? submission.learningVoidId : standaloneThreadVoidId)
  const effectiveThreadId = input.threadId
    ?? mapping.threadId
    ?? (submission.scopeKind !== 'v2' ? submission.threadId : undefined)
  await ensureOwnerConceptPresenceInTx(ctx, userId, effectiveVoidId)

  const observationLinkId = await ctx.db.insert('learnConceptObservationLinks', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    targetKey,
    conceptId: concept._id,
    conceptRevision: concept.currentRevision,
    capabilityId: capability._id,
    capabilityDemandDigest: capability.demandDigest,
    mappingId: mapping._id,
    mappingRevision: mapping.mappingRevision,
    mappingEpoch: mapping.mappingEpoch,
    useKind: input.useKind,
    status: 'admitted',
    ...(effectiveVoidId ? { learningVoidId: effectiveVoidId } : {}),
    ...(input.blueprintRevisionId ?? mapping.blueprintRevisionId
      ? { blueprintRevisionId: input.blueprintRevisionId ?? mapping.blueprintRevisionId }
      : {}),
    ...(input.objectiveId ?? mapping.objectiveId
      ? { objectiveId: input.objectiveId ?? mapping.objectiveId }
      : {}),
    ...(effectiveThreadId ? { threadId: effectiveThreadId } : {}),
    submissionId: submission._id,
    ...(input.scoringExecutionId ? { scoringExecutionId: input.scoringExecutionId } : {}),
    ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    ...(input.caseId ? { caseId: input.caseId } : {}),
    componentKey,
    componentRosterSize: input.componentRosterSize,
    ...(input.passed !== undefined ? { passed: input.passed } : {}),
    ...(input.usedSubstantiveHelp !== undefined ? { usedSubstantiveHelp: input.usedSubstantiveHelp } : {}),
    ...(input.confidenceRating !== undefined ? { confidenceRating: input.confidenceRating } : {}),
    ...(sanitizedMisconceptionTags !== undefined ? { misconceptionTags: sanitizedMisconceptionTags } : {}),
    heldOutMeasurement: input.heldOutMeasurement,
    knowledgeResetEpoch: modelState?.knowledgeResetEpoch ?? 0,
    supportResetEpoch: modelState?.supportResetEpoch ?? 0,
    acceptedAt: input.acceptedAt,
    availableAt: input.availableAt,
    createdAt: now,
  })

  await ctx.db.insert('learnConceptDependencies', {
    userId,
    conceptId: concept._id,
    mappingId: mapping._id,
    observationLinkId,
    ...(effectiveVoidId ? { learningVoidId: effectiveVoidId } : {}),
    dependencyKind: 'submission',
    submissionId: submission._id,
    pinnedRevision: mapping.mappingRevision,
    createdAt: now,
  })

  return {
    status: 'admitted',
    reasonCode: input.useKind === 'knowledge' ? 'admitted_exact_assessed_capability' : 'admitted_support_only',
    observationLinkId,
    targetKey,
    created: true,
  }
}

export async function listOwnerConceptsInTx(
  ctx: QueryCtx,
  userId: string,
  input: {
    status?: 'active' | 'superseded' | 'archived'
    limit?: number
  } = {},
) {
  assertValidOwnerUserId(userId)
  const requestedLimit = input.limit ?? DEFAULT_OWNER_CONCEPT_LIST_LIMIT
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > MAX_OWNER_CONCEPT_LIST_LIMIT) {
    throw new LearnInputValidationError(`limit must be an integer between 1 and ${MAX_OWNER_CONCEPT_LIST_LIMIT}`)
  }

  const rows = input.status
    ? await ctx.db
        .query('learnConcepts')
        .withIndex('by_userId_and_status_and_updatedAt', q =>
          q.eq('userId', userId).eq('status', input.status!),
        )
        .order('desc')
        .take(requestedLimit)
    : await ctx.db
        .query('learnConcepts')
        .withIndex('by_userId', q => q.eq('userId', userId))
        .order('desc')
        .take(requestedLimit)

  const concepts = []
  for (const row of rows) {
    const capabilities = await ctx.db
      .query('learnConceptCapabilities')
      .withIndex('by_userId_and_conceptId_and_depth', q =>
        q.eq('userId', userId).eq('conceptId', row._id),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject)

    concepts.push({
      conceptId: row._id,
      conceptKey: row.conceptKey,
      policyVersion: row.policyVersion,
      status: row.status,
      currentRevision: row.currentRevision,
      label: row.label,
      aliases: row.aliases,
      canonicalDefinition: row.canonicalDefinition,
      disambiguators: row.disambiguators,
      inclusions: row.inclusions,
      exclusions: row.exclusions,
      definitionDigest: row.definitionDigest,
      ...(row.supersededByConceptId ? { supersededByConceptId: row.supersededByConceptId } : {}),
      ...(row.supersedesConceptId ? { supersedesConceptId: row.supersedesConceptId } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      capabilities: capabilities.map(cap => ({
        capabilityId: cap._id,
        capabilityKey: cap.capabilityKey,
        operation: cap.operation,
        depth: cap.depth,
        transferDemand: cap.transferDemand,
        permittedSupport: cap.permittedSupport,
        criterionKeys: cap.criterionKeys,
        demandDigest: cap.demandDigest,
      })),
    })
  }

  return {
    version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    status: 'ok' as const,
    concepts,
  }
}

export async function getConceptMappingsForSubjectInTx(
  ctx: QueryCtx,
  userId: string,
  input: {
    subjectKey: string
    state?: LearnConceptMappingState
  },
) {
  assertValidOwnerUserId(userId)
  const subjectKey = normalizeBoundedText(input.subjectKey, 'subjectKey', LEARN_CONCEPT_IDENTITY_LIMITS.maxKeyCodeUnits)

  const rows = input.state
    ? await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_subjectKey_and_state', q =>
          q.eq('userId', userId).eq('subjectKey', subjectKey).eq('state', input.state!),
        )
        .order('desc')
        .take(MAX_DEPENDENCY_INVALIDATION_BATCH)
    : await ctx.db
        .query('learnConceptMappings')
        .withIndex('by_userId_and_subjectKey', q =>
          q.eq('userId', userId).eq('subjectKey', subjectKey),
        )
        .order('desc')
        .take(MAX_DEPENDENCY_INVALIDATION_BATCH)

  const resolution = await resolveApprovedConceptMappingInTx(ctx, userId, { subjectKey })

  return {
    version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    status: 'ok' as const,
    subjectKey,
    resolutionStatus: resolution.status,
    resolvedTargetKeys: resolution.mappings.map(entry => entry.targetKey),
    mappings: rows.map(row => ({
      mappingId: row._id,
      subjectKind: row.subjectKind,
      subjectKey: row.subjectKey,
      subjectRevision: row.subjectRevision,
      conceptId: row.conceptId,
      conceptRevision: row.conceptRevision,
      capabilityId: row.capabilityId,
      relation: row.relation,
      state: row.state,
      authority: row.authority,
      mappingRevision: row.mappingRevision,
      mappingEpoch: row.mappingEpoch,
      coveredCriterionKeys: row.coveredCriterionKeys,
      ...(row.equivalenceBasis ? { equivalenceBasis: row.equivalenceBasis } : {}),
      lastEventSequence: row.lastEventSequence,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  }
}

export {
  learnConceptDepthValidator,
  learnConceptMappingAuthorityValidator,
  learnConceptMappingRelationValidator,
  learnConceptMappingStateValidator,
  learnConceptObservationStatusValidator,
  learnConceptObservationUseKindValidator,
  learnConceptStatusValidator,
  learnConceptSubjectKindValidator,
  learnConceptSupportModeValidator,
  learnConceptTransferDemandValidator,
}
