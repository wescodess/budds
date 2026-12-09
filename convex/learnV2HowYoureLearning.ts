import { v } from 'convex/values'
import {
  conceptProofDetailResponseValidator,
  freshConceptCheckResponseValidator,
  howYoureLearningIndexResponseValidator,
  preferencesAndControlsViewResponseValidator,
  PROOF_OF_LEARNING_DISABLED_RESPONSE,
  supportObservationsViewResponseValidator,
} from '../shared/learn-v2-proof-of-learning'
import {
  requireLearnV2MutationAccess,
  requireLearnV2QueryAccess,
} from './lib/learnV2Access'
import {
  getConceptProofDetailInTx,
  getHowYoureLearningIndexInTx,
  getPreferencesAndControlsViewInTx,
  getSupportObservationsViewInTx,
  isProofOfLearningFeatureEnabled,
  requestFreshConceptCheckInTx,
} from './lib/learnV2ProofOfLearning'
import { mutation, query } from './lib/pilotSpaceFunctions'

/**
 * Payload-safe index projection for the "How you're learning" Split Notebook
 * (Phase E12 / Issue #788).
 */
export const getHowYoureLearningIndex = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    limit: v.optional(v.number()),
  },
  returns: howYoureLearningIndexResponseValidator,
  handler: async (ctx, args) => {
    if (!isProofOfLearningFeatureEnabled()) {
      return PROOF_OF_LEARNING_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getHowYoureLearningIndexInTx(ctx, userId, {
      learningVoidId: args.learningVoidId,
      limit: args.limit,
    })
  },
})

/**
 * Payload-safe concept detail & post-seal own cold vs. later Proof of Learning
 * projection with Open-Check Shield and honest unavailable states.
 */
export const getConceptProofDetail = query({
  args: {
    conceptId: v.id('learnConcepts'),
    capabilityId: v.id('learnConceptCapabilities'),
    learningVoidId: v.optional(v.id('learningVoids')),
  },
  returns: conceptProofDetailResponseValidator,
  handler: async (ctx, args) => {
    if (!isProofOfLearningFeatureEnabled()) {
      return PROOF_OF_LEARNING_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getConceptProofDetailInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      learningVoidId: args.learningVoidId,
    })
  },
})

/**
 * Payload-safe qualitative Support observations projection (zero numeric
 * percentages, error/help rates, or calibration errors).
 */
export const getSupportObservationsView = query({
  args: {
    conceptId: v.optional(v.id('learnConcepts')),
    capabilityId: v.optional(v.id('learnConceptCapabilities')),
    limit: v.optional(v.number()),
  },
  returns: supportObservationsViewResponseValidator,
  handler: async (ctx, args) => {
    if (!isProofOfLearningFeatureEnabled()) {
      return PROOF_OF_LEARNING_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getSupportObservationsViewInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      limit: args.limit,
    })
  },
})

/**
 * Payload-safe Preferences & Controls projection combining explicit preferences,
 * Void/thread overrides, personalization state, reset epochs, open disputes,
 * and concept mapping control summaries.
 */
export const getPreferencesAndControlsView = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    threadId: v.optional(v.id('learningThreads')),
  },
  returns: preferencesAndControlsViewResponseValidator,
  handler: async (ctx, args) => {
    if (!isProofOfLearningFeatureEnabled()) {
      return PROOF_OF_LEARNING_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    return await getPreferencesAndControlsViewInTx(ctx, userId, {
      learningVoidId: args.learningVoidId,
      threadId: args.threadId,
    })
  },
})

/**
 * Evaluates eligibility for a fresh optional unassisted check on a concept-capability
 * without mutating mastery ladder state or bypassing Phase C measurement reserves.
 */
export const requestFreshConceptCheck = mutation({
  args: {
    conceptId: v.id('learnConcepts'),
    capabilityId: v.id('learnConceptCapabilities'),
    learningVoidId: v.optional(v.id('learningVoids')),
  },
  returns: freshConceptCheckResponseValidator,
  handler: async (ctx, args) => {
    if (!isProofOfLearningFeatureEnabled()) {
      return PROOF_OF_LEARNING_DISABLED_RESPONSE
    }
    const userId = await requireLearnV2MutationAccess(ctx)
    return await requestFreshConceptCheckInTx(ctx, userId, {
      conceptId: args.conceptId,
      capabilityId: args.capabilityId,
      learningVoidId: args.learningVoidId,
    })
  },
})
