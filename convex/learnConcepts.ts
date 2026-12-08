import { v } from 'convex/values'
import { LEARN_PHASE_E_CAPABILITIES } from '../shared/learn-phase-e-capabilities'
import {
  LEARN_CONCEPT_IDENTITY_LIMITS,
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  type LearnCapabilityContractInput,
} from '../shared/learn-concept-identity'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { requireAuth } from './lib/auth'
import {
  approveConceptMappingInTx,
  capabilityContractInputValidator,
  CONCEPT_IDENTITY_DISABLED_RESPONSE,
  conceptIdentityDisabledResponseValidator,
  conceptMappingReceiptValidator,
  conceptMeaningRelationValidator,
  correctConceptMappingInTx,
  createOrUpdateConceptInTx,
  disputeConceptMappingInTx,
  drainMappingInvalidationBatchInTx,
  ensureCapabilityContractInTx,
  getConceptMappingsForSubjectInTx,
  learnConceptDepthValidator,
  learnConceptMappingAuthorityValidator,
  learnConceptMappingRelationValidator,
  learnConceptMappingStateValidator,
  learnConceptStatusValidator,
  learnConceptSubjectKindValidator,
  learnConceptSupportModeValidator,
  learnConceptTransferDemandValidator,
  listOwnerConceptsInTx,
  mappingInvalidationReasonValidator,
  mappingInvalidationStageValidator,
  modelSuggestionInputValidator,
  proposeConceptMappingInTx,
  rejectConceptMappingInTx,
  revokeConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { internalMutation, mutation, query } from './lib/pilotSpaceFunctions'
import { LearnInputValidationError } from '../shared/learn-v2-errors'

const conceptMutationResultValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    kind: v.union(
      v.literal('created'),
      v.literal('renamed'),
      v.literal('clarified'),
      v.literal('meaning_changed'),
    ),
    conceptId: v.id('learnConcepts'),
    conceptKey: v.string(),
    revision: v.number(),
    definitionDigest: v.string(),
    label: v.string(),
    conceptStatus: learnConceptStatusValidator,
    previousConceptId: v.optional(v.id('learnConcepts')),
    relationToPrior: v.optional(conceptMeaningRelationValidator),
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    capabilityDemandDigest: v.optional(v.string()),
  }),
)

const mappingReceiptResponseValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    receipt: conceptMappingReceiptValidator,
  }),
)

const invalidationSummaryValidator = v.object({
  invalidatedDependencies: v.number(),
  invalidatedObservationLinks: v.number(),
  invalidatedProjections: v.number(),
  invalidatedBriefSnapshots: v.number(),
  learnerModelEpochAdvanced: v.boolean(),
  continuationScheduled: v.boolean(),
})

const mappingInvalidationResponseValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    receipt: conceptMappingReceiptValidator,
    invalidation: v.optional(invalidationSummaryValidator),
  }),
)

const correctMappingResponseValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    receipt: conceptMappingReceiptValidator,
    revokedMappingId: v.id('learnConceptMappings'),
    replacementMappingIds: v.array(v.id('learnConceptMappings')),
    invalidation: v.optional(invalidationSummaryValidator),
  }),
)

const listOwnerConceptsResponseValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    concepts: v.array(v.object({
      conceptId: v.id('learnConcepts'),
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
      capabilities: v.array(v.object({
        capabilityId: v.id('learnConceptCapabilities'),
        capabilityKey: v.string(),
        operation: v.string(),
        depth: learnConceptDepthValidator,
        transferDemand: learnConceptTransferDemandValidator,
        permittedSupport: learnConceptSupportModeValidator,
        criterionKeys: v.array(v.string()),
        demandDigest: v.string(),
      })),
    })),
  }),
)

const getConceptMappingsResponseValidator = v.union(
  conceptIdentityDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_CONCEPT_MAPPING_POLICY_VERSION),
    status: v.literal('ok'),
    subjectKey: v.string(),
    resolutionStatus: v.union(v.literal('unmapped'), v.literal('resolved'), v.literal('ambiguous')),
    resolvedTargetKeys: v.array(v.string()),
    mappings: v.array(v.object({
      mappingId: v.id('learnConceptMappings'),
      subjectKind: learnConceptSubjectKindValidator,
      subjectKey: v.string(),
      subjectRevision: v.number(),
      conceptId: v.id('learnConcepts'),
      conceptRevision: v.number(),
      capabilityId: v.id('learnConceptCapabilities'),
      relation: learnConceptMappingRelationValidator,
      state: learnConceptMappingStateValidator,
      authority: learnConceptMappingAuthorityValidator,
      mappingRevision: v.number(),
      mappingEpoch: v.number(),
      coveredCriterionKeys: v.array(v.string()),
      equivalenceBasis: v.optional(v.string()),
      lastEventSequence: v.number(),
      createdAt: v.number(),
      updatedAt: v.number(),
    })),
  }),
)

async function resolveExclusiveCapabilityIdInTx(
  ctx: MutationCtx,
  userId: string,
  input: {
    conceptId: Id<'learnConcepts'>
    capabilityId?: Id<'learnConceptCapabilities'>
    capabilityContract?: LearnCapabilityContractInput
    learningVoidId?: Id<'learningVoids'>
  },
): Promise<Id<'learnConceptCapabilities'>> {
  if (input.capabilityId !== undefined && input.capabilityContract !== undefined) {
    throw new LearnInputValidationError('Provide either capabilityId or capabilityContract, not both')
  }
  if (input.capabilityId !== undefined) {
    return input.capabilityId
  }
  if (!input.capabilityContract) {
    throw new LearnInputValidationError('Either capabilityId or capabilityContract is required')
  }
  const ensured = await ensureCapabilityContractInTx(ctx, userId, {
    conceptId: input.conceptId,
    contract: input.capabilityContract,
    learningVoidId: input.learningVoidId,
  })
  return ensured.capabilityId
}

export const createConcept = mutation({
  args: {
    label: v.string(),
    aliases: v.optional(v.array(v.string())),
    canonicalDefinition: v.string(),
    disambiguators: v.optional(v.array(v.string())),
    inclusions: v.optional(v.array(v.string())),
    exclusions: v.optional(v.array(v.string())),
    learningVoidId: v.optional(v.id('learningVoids')),
    supersedesConceptId: v.optional(v.id('learnConcepts')),
    relationToPrior: v.optional(conceptMeaningRelationValidator),
    markPriorSuperseded: v.optional(v.boolean()),
    expectedPriorRevision: v.optional(v.number()),
    initialCapability: v.optional(capabilityContractInputValidator),
  },
  returns: conceptMutationResultValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    if (args.markPriorSuperseded === true) {
      if (!args.supersedesConceptId) {
        throw new LearnInputValidationError('markPriorSuperseded requires supersedesConceptId')
      }
      if (!args.relationToPrior) {
        throw new LearnInputValidationError('Superseding a concept requires an explicit non-exact relationToPrior')
      }
      if (args.expectedPriorRevision === undefined) {
        throw new LearnInputValidationError('expectedPriorRevision is required when markPriorSuperseded is true')
      }
    }
    const useMeaningChangeMode = Boolean(
      args.supersedesConceptId
      && args.relationToPrior
      && (args.markPriorSuperseded === true || args.expectedPriorRevision !== undefined),
    )
    const result = useMeaningChangeMode
      ? await createOrUpdateConceptInTx(ctx, userId, {
          mode: 'meaning_change',
          conceptId: args.supersedesConceptId!,
          expectedRevision: args.expectedPriorRevision!,
          relation: args.relationToPrior!,
          label: args.label,
          aliases: args.aliases,
          canonicalDefinition: args.canonicalDefinition,
          disambiguators: args.disambiguators,
          inclusions: args.inclusions,
          exclusions: args.exclusions,
          markPriorSuperseded: args.markPriorSuperseded,
          learningVoidId: args.learningVoidId,
          initialCapability: args.initialCapability,
        })
      : await createOrUpdateConceptInTx(ctx, userId, {
          mode: 'create',
          label: args.label,
          aliases: args.aliases,
          canonicalDefinition: args.canonicalDefinition,
          disambiguators: args.disambiguators,
          inclusions: args.inclusions,
          exclusions: args.exclusions,
          learningVoidId: args.learningVoidId,
          supersedesConceptId: args.supersedesConceptId,
          relationToPrior: args.relationToPrior,
          markPriorSuperseded: args.markPriorSuperseded,
          expectedPriorRevision: args.expectedPriorRevision,
          initialCapability: args.initialCapability,
        })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      kind: result.kind,
      conceptId: result.conceptId,
      conceptKey: result.conceptKey,
      revision: result.revision,
      definitionDigest: result.definitionDigest,
      label: result.label,
      conceptStatus: result.status,
      ...(result.previousConceptId ? { previousConceptId: result.previousConceptId } : {}),
      ...(result.relationToPrior ? { relationToPrior: result.relationToPrior } : {}),
      ...(result.capabilityId ? { capabilityId: result.capabilityId, capabilityDemandDigest: result.capabilityDemandDigest } : {}),
    }
  },
})

export const renameConcept = mutation({
  args: {
    conceptId: v.id('learnConcepts'),
    expectedRevision: v.number(),
    label: v.string(),
    aliases: v.optional(v.array(v.string())),
    changeKind: v.optional(v.union(v.literal('renamed'), v.literal('clarified'))),
    canonicalDefinition: v.optional(v.string()),
    disambiguators: v.optional(v.array(v.string())),
    inclusions: v.optional(v.array(v.string())),
    exclusions: v.optional(v.array(v.string())),
  },
  returns: conceptMutationResultValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    const result = await createOrUpdateConceptInTx(ctx, userId, {
      mode: args.changeKind === 'clarified' ? 'clarify' : 'rename',
      conceptId: args.conceptId,
      expectedRevision: args.expectedRevision,
      label: args.label,
      aliases: args.aliases,
      canonicalDefinition: args.canonicalDefinition,
      disambiguators: args.disambiguators,
      inclusions: args.inclusions,
      exclusions: args.exclusions,
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      kind: result.kind,
      conceptId: result.conceptId,
      conceptKey: result.conceptKey,
      revision: result.revision,
      definitionDigest: result.definitionDigest,
      label: result.label,
      conceptStatus: result.status,
    }
  },
})

export const proposeConceptMapping = mutation({
  args: {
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
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    capabilityContract: v.optional(capabilityContractInputValidator),
    relation: learnConceptMappingRelationValidator,
    coveredCriterionKeys: v.optional(v.array(v.string())),
    modelSuggestion: modelSuggestionInputValidator,
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: mappingReceiptResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    const capabilityId = await resolveExclusiveCapabilityIdInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      capabilityContract: args.capabilityContract,
      learningVoidId: args.learningVoidId,
    })
    const receipt = await proposeConceptMappingInTx(ctx, userId, {
      subjectKind: args.subjectKind,
      subjectKey: args.subjectKey,
      subjectRevision: args.subjectRevision,
      subjectDigest: args.subjectDigest,
      learningVoidId: args.learningVoidId,
      blueprintRevisionId: args.blueprintRevisionId,
      objectiveId: args.objectiveId,
      threadId: args.threadId,
      contributionId: args.contributionId,
      submissionId: args.submissionId,
      conceptId: args.conceptId,
      capabilityId,
      relation: args.relation,
      coveredCriterionKeys: args.coveredCriterionKeys,
      modelSuggestion: args.modelSuggestion,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const approveConceptMapping = mutation({
  args: {
    mappingId: v.optional(v.id('learnConceptMappings')),
    expectedMappingRevision: v.optional(v.number()),
    subjectKind: v.optional(learnConceptSubjectKindValidator),
    subjectKey: v.optional(v.string()),
    subjectRevision: v.optional(v.number()),
    subjectDigest: v.optional(v.string()),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    objectiveId: v.optional(v.id('learnObjectives')),
    threadId: v.optional(v.id('learningThreads')),
    contributionId: v.optional(v.id('learningThreadContributions')),
    submissionId: v.optional(v.id('learnResponses')),
    conceptId: v.optional(v.id('learnConcepts')),
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    capabilityContract: v.optional(capabilityContractInputValidator),
    relation: v.optional(learnConceptMappingRelationValidator),
    coveredCriterionKeys: v.optional(v.array(v.string())),
    equivalenceBasis: v.optional(v.string()),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: mappingReceiptResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    if (args.mappingId) {
      if (args.expectedMappingRevision === undefined) {
        throw new LearnInputValidationError('expectedMappingRevision is required when approving an existing mapping')
      }
      if (
        args.subjectKind !== undefined
        || args.subjectKey !== undefined
        || args.subjectRevision !== undefined
        || args.subjectDigest !== undefined
        || args.learningVoidId !== undefined
        || args.blueprintRevisionId !== undefined
        || args.objectiveId !== undefined
        || args.threadId !== undefined
        || args.contributionId !== undefined
        || args.submissionId !== undefined
        || args.conceptId !== undefined
        || args.capabilityId !== undefined
        || args.capabilityContract !== undefined
        || args.relation !== undefined
      ) {
        throw new LearnInputValidationError('Cannot mix mappingId with direct-approval subject or concept fields')
      }
      const receipt = await approveConceptMappingInTx(ctx, userId, {
        mode: 'existing',
        mappingId: args.mappingId,
        expectedMappingRevision: args.expectedMappingRevision,
        equivalenceBasis: args.equivalenceBasis,
        coveredCriterionKeys: args.coveredCriterionKeys,
        reasonCode: args.reasonCode,
        idempotencyKey: args.idempotencyKey,
      })
      return {
        version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
        status: 'ok' as const,
        receipt,
      }
    }

    if (args.expectedMappingRevision !== undefined) {
      throw new LearnInputValidationError('expectedMappingRevision is only valid when approving an existing mappingId')
    }

    if (
      !args.subjectKind
      || !args.subjectKey
      || args.subjectRevision === undefined
      || !args.subjectDigest
      || !args.conceptId
      || !args.relation
    ) {
      throw new LearnInputValidationError(
        'Direct approval requires subjectKind, subjectKey, subjectRevision, subjectDigest, conceptId, capabilityId/capabilityContract, and relation',
      )
    }

    const capabilityId = await resolveExclusiveCapabilityIdInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      capabilityContract: args.capabilityContract,
      learningVoidId: args.learningVoidId,
    })

    const receipt = await approveConceptMappingInTx(ctx, userId, {
      mode: 'direct',
      subjectKind: args.subjectKind,
      subjectKey: args.subjectKey,
      subjectRevision: args.subjectRevision,
      subjectDigest: args.subjectDigest,
      learningVoidId: args.learningVoidId,
      blueprintRevisionId: args.blueprintRevisionId,
      objectiveId: args.objectiveId,
      threadId: args.threadId,
      contributionId: args.contributionId,
      submissionId: args.submissionId,
      conceptId: args.conceptId,
      capabilityId,
      relation: args.relation,
      coveredCriterionKeys: args.coveredCriterionKeys,
      equivalenceBasis: args.equivalenceBasis,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const rejectConceptMapping = mutation({
  args: {
    mappingId: v.id('learnConceptMappings'),
    expectedMappingRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: mappingReceiptResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    const receipt = await rejectConceptMappingInTx(ctx, userId, {
      mappingId: args.mappingId,
      expectedMappingRevision: args.expectedMappingRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
      authority: 'learner_rejection',
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const disputeConceptMapping = mutation({
  args: {
    mappingId: v.id('learnConceptMappings'),
    expectedMappingRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: mappingInvalidationResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    const result = await disputeConceptMappingInTx(ctx, userId, {
      mappingId: args.mappingId,
      expectedMappingRevision: args.expectedMappingRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
      authority: 'learner_dispute',
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt: result.receipt,
      ...(result.invalidation ? { invalidation: result.invalidation } : {}),
    }
  },
})

export const revokeConceptMapping = mutation({
  args: {
    mappingId: v.id('learnConceptMappings'),
    expectedMappingRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: mappingInvalidationResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    const result = await revokeConceptMappingInTx(ctx, userId, {
      mappingId: args.mappingId,
      expectedMappingRevision: args.expectedMappingRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
      authority: 'learner_revocation',
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt: result.receipt,
      ...(result.invalidation ? { invalidation: result.invalidation } : {}),
    }
  },
})

export const correctConceptMapping = mutation({
  args: {
    mappingId: v.id('learnConceptMappings'),
    expectedMappingRevision: v.number(),
    replacements: v.array(v.object({
      conceptId: v.id('learnConcepts'),
      capabilityId: v.optional(v.id('learnConceptCapabilities')),
      capabilityContract: v.optional(capabilityContractInputValidator),
      relation: learnConceptMappingRelationValidator,
      coveredCriterionKeys: v.optional(v.array(v.string())),
      equivalenceBasis: v.optional(v.string()),
    })),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: correctMappingResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    if (
      args.replacements.length === 0
      || args.replacements.length > LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject
    ) {
      throw new LearnInputValidationError(
        `Correction requires between 1 and ${LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject} replacement mappings`,
      )
    }
    for (const replacement of args.replacements) {
      if (replacement.capabilityId !== undefined && replacement.capabilityContract !== undefined) {
        throw new LearnInputValidationError('Provide either capabilityId or capabilityContract, not both')
      }
      if (replacement.capabilityId === undefined && !replacement.capabilityContract) {
        throw new LearnInputValidationError('Each replacement requires capabilityId or capabilityContract')
      }
    }
    const resolvedReplacements = []
    for (const replacement of args.replacements) {
      const capabilityId = await resolveExclusiveCapabilityIdInTx(ctx, userId, {
        conceptId: replacement.conceptId,
        capabilityId: replacement.capabilityId,
        capabilityContract: replacement.capabilityContract,
      })
      resolvedReplacements.push({
        conceptId: replacement.conceptId,
        capabilityId,
        relation: replacement.relation,
        coveredCriterionKeys: replacement.coveredCriterionKeys,
        equivalenceBasis: replacement.equivalenceBasis,
      })
    }

    const result = await correctConceptMappingInTx(ctx, userId, {
      mappingId: args.mappingId,
      expectedMappingRevision: args.expectedMappingRevision,
      replacements: resolvedReplacements,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      status: 'ok' as const,
      receipt: result.receipt,
      revokedMappingId: result.revokedMappingId,
      replacementMappingIds: [...result.replacementMappingIds],
      ...(result.invalidation ? { invalidation: result.invalidation } : {}),
    }
  },
})

export const listOwnerConcepts = query({
  args: {
    status: v.optional(learnConceptStatusValidator),
    limit: v.optional(v.number()),
  },
  returns: listOwnerConceptsResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    return await listOwnerConceptsInTx(ctx, userId, args)
  },
})

export const getConceptMappingsForSubject = query({
  args: {
    subjectKey: v.string(),
    state: v.optional(learnConceptMappingStateValidator),
  },
  returns: getConceptMappingsResponseValidator,
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return CONCEPT_IDENTITY_DISABLED_RESPONSE
    }
    const userId = await requireAuth(ctx)
    return await getConceptMappingsForSubjectInTx(ctx, userId, args)
  },
})

export const drainMappingInvalidationBatch = internalMutation({
  args: {
    userId: v.string(),
    mappingId: v.id('learnConceptMappings'),
    reason: mappingInvalidationReasonValidator,
    cutoffMappingRevision: v.number(),
    stage: mappingInvalidationStageValidator,
    cursor: v.union(v.string(), v.null()),
    drainObservations: v.boolean(),
    drainBriefSnapshots: v.boolean(),
    pendingBriefDepSnapshotIds: v.array(v.id('learnLearnerBriefSnapshots')),
    resumeBriefSnapshotsCursor: v.optional(v.union(v.string(), v.null())),
    now: v.number(),
  },
  returns: v.object({
    done: v.boolean(),
    patched: v.number(),
    scheduledNext: v.boolean(),
  }),
  handler: async (ctx, args) => {
    if (!LEARN_PHASE_E_CAPABILITIES.conceptIdentity) {
      return { done: true, patched: 0, scheduledNext: false }
    }
    return await drainMappingInvalidationBatchInTx(ctx, args)
  },
})
