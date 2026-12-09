import { v } from 'convex/values'
import {
  LEARN_V2_LEARNER_MODEL_VERSION,
} from '../shared/learn-phase-e-capabilities'
import {
  learnExplicitPaceValidator,
  learnExplicitPreferenceKeyValidator,
  learnLearnerModelDisputeLayerValidator,
} from '../shared/learn-v2-learner-model'
import {
  requireLearnV2MutationAccess,
  requireLearnV2QueryAccess,
} from './lib/learnV2Access'
import {
  clearKnowledgeEstimatesInTx,
  clearSupportObservationsInTx,
  getLearnerModelProjectionsInTx,
  getLearnerModelStateInTx,
  learnDisputeKindValidator,
  learnerModelProjectionsResponsePayloadValidator,
  learnerModelStateResponsePayloadValidator,
  openEvidenceDisputeInTx,
  openEvidenceDisputeReceiptValidator,
  personalizationCommandReceiptValidator,
  resetCommandReceiptValidator,
  setPersonalizationEnabledInTx,
  withdrawEvidenceDisputeInTx,
  withdrawEvidenceDisputeReceiptValidator,
} from './lib/learnV2LearnerModelControls'
import { isLearnerModelFeatureEnabled } from './lib/learnV2LearnerModelIngestion'
import {
  clearExplicitPreferenceInTx,
  disableExplicitPreferenceInTx,
  drainLearnerModelControlBatchInTx,
  LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE,
  learnerModelBriefInvalidationReasonValidator,
  learnerModelControlDrainStageValidator,
  learnerModelControlsDisabledResponseValidator,
  preferenceCommandReceiptValidator,
  setExplicitPreferenceInTx,
} from './lib/learnV2LearnerModelPreferences'
import { internalMutation, mutation, query } from './lib/pilotSpaceFunctions'

const preferenceResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
    status: v.literal('ok'),
    receipt: preferenceCommandReceiptValidator,
  }),
)

const resetResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
    status: v.literal('ok'),
    receipt: resetCommandReceiptValidator,
  }),
)

const personalizationResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
    status: v.literal('ok'),
    receipt: personalizationCommandReceiptValidator,
  }),
)

const openDisputeResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
    status: v.literal('ok'),
    receipt: openEvidenceDisputeReceiptValidator,
  }),
)

const withdrawDisputeResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    version: v.literal(LEARN_V2_LEARNER_MODEL_VERSION),
    status: v.literal('ok'),
    receipt: withdrawEvidenceDisputeReceiptValidator,
  }),
)

const learnerModelStateResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  learnerModelStateResponsePayloadValidator,
)

const learnerModelProjectionsResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  learnerModelProjectionsResponsePayloadValidator,
)

const drainBatchResponseValidator = v.union(
  learnerModelControlsDisabledResponseValidator,
  v.object({
    done: v.boolean(),
    patched: v.number(),
    scheduledNext: v.boolean(),
  }),
)

export const setPreference = mutation({
  args: {
    key: learnExplicitPreferenceKeyValidator,
    cataloguePreferenceId: v.optional(v.string()),
    paceValue: v.optional(learnExplicitPaceValidator),
    exampleInterests: v.optional(v.array(v.string())),
    expectedRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: preferenceResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await setExplicitPreferenceInTx(ctx, userId, {
      key: args.key,
      cataloguePreferenceId: args.cataloguePreferenceId,
      paceValue: args.paceValue,
      exampleInterests: args.exampleInterests,
      expectedRevision: args.expectedRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const disablePreference = mutation({
  args: {
    key: learnExplicitPreferenceKeyValidator,
    expectedRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: preferenceResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await disableExplicitPreferenceInTx(ctx, userId, {
      key: args.key,
      expectedRevision: args.expectedRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const clearPreference = mutation({
  args: {
    key: learnExplicitPreferenceKeyValidator,
    expectedRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: preferenceResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await clearExplicitPreferenceInTx(ctx, userId, {
      key: args.key,
      expectedRevision: args.expectedRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const clearKnowledgeEstimates = mutation({
  args: {
    expectedStateRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: resetResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await clearKnowledgeEstimatesInTx(ctx, userId, {
      expectedStateRevision: args.expectedStateRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const clearSupportObservations = mutation({
  args: {
    expectedStateRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: resetResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await clearSupportObservationsInTx(ctx, userId, {
      expectedStateRevision: args.expectedStateRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const setPersonalizationEnabled = mutation({
  args: {
    enabled: v.boolean(),
    expectedStateRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: personalizationResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await setPersonalizationEnabledInTx(ctx, userId, {
      enabled: args.enabled,
      expectedStateRevision: args.expectedStateRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const openEvidenceDispute = mutation({
  args: {
    disputeKind: learnDisputeKindValidator,
    disputeLayer: v.optional(learnLearnerModelDisputeLayerValidator),
    disputedSubmissionId: v.optional(v.id('learnResponses')),
    disputedObservationLinkId: v.optional(v.id('learnConceptObservationLinks')),
    conceptId: v.optional(v.id('learnConcepts')),
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    expectedStateRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: openDisputeResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await openEvidenceDisputeInTx(ctx, userId, {
      disputeKind: args.disputeKind,
      disputeLayer: args.disputeLayer,
      disputedSubmissionId: args.disputedSubmissionId,
      disputedObservationLinkId: args.disputedObservationLinkId,
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      expectedStateRevision: args.expectedStateRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const withdrawEvidenceDispute = mutation({
  args: {
    disputeEventId: v.id('learnLearnerModelEvents'),
    expectedStateRevision: v.number(),
    reasonCode: v.optional(v.string()),
    idempotencyKey: v.string(),
  },
  returns: withdrawDisputeResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    const receipt = await withdrawEvidenceDisputeInTx(ctx, userId, {
      disputeEventId: args.disputeEventId,
      expectedStateRevision: args.expectedStateRevision,
      reasonCode: args.reasonCode,
      idempotencyKey: args.idempotencyKey,
    })
    return {
      version: LEARN_V2_LEARNER_MODEL_VERSION,
      status: 'ok' as const,
      receipt,
    }
  },
})

export const getLearnerModelState = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    threadId: v.optional(v.id('learningThreads')),
  },
  returns: learnerModelStateResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getLearnerModelStateInTx(ctx, userId, {
      learningVoidId: args.learningVoidId,
      threadId: args.threadId,
    })
  },
})

export const getLearnerModelProjections = query({
  args: {
    conceptId: v.optional(v.id('learnConcepts')),
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    limit: v.optional(v.number()),
  },
  returns: learnerModelProjectionsResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getLearnerModelProjectionsInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      limit: args.limit,
    })
  },
})

export const drainLearnerModelControlBatch = internalMutation({
  args: {
    userId: v.string(),
    stateId: v.id('learnLearnerModelState'),
    targetInvalidationEpoch: v.number(),
    stage: learnerModelControlDrainStageValidator,
    briefInvalidationReason: learnerModelBriefInvalidationReasonValidator,
    cursor: v.union(v.string(), v.null()),
    pendingBriefDepSnapshotIds: v.array(v.id('learnLearnerBriefSnapshots')),
    resumeBriefSnapshotsCursor: v.optional(v.union(v.string(), v.null())),
    drainProjections: v.boolean(),
    now: v.number(),
  },
  returns: drainBatchResponseValidator,
  handler: async (ctx, args) => {
    if (!isLearnerModelFeatureEnabled()) {
      return LEARNER_MODEL_CONTROLS_DISABLED_RESPONSE
    }
    return await drainLearnerModelControlBatchInTx(ctx, args)
  },
})
