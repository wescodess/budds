import { makeFunctionReference } from 'convex/server'
import { pilotInternalMutation as internalMutation, pilotMutation as mutation, pilotQuery as query, type MutationCtx } from './lib/pilotSpaceFunctions'
import { requireAuth } from './lib/auth'
import {
  acceptResponseArgs, LEARN_V2_PUBLIC_API_VERSION, parsePublicLearnRequest,
  responseReceiptValidator, retryableResponseReceipt, responseStateArgs, responseStateSchema, responseStateValidator,
  terminalizeResponseArgs, terminalizeResponseSchema, terminalizeResponseValidator,
  type LearnV2AcceptResponseCommand, type LearnV2ResponseState, type LearnV2Terminalization,
} from './lib/learnV2PublicContract'
import type { LearnResponseReceipt } from '../shared/learn-v2-responses'
import { LEARN_V2_FORMATIVE_FEEDBACK_VERSION, LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '../shared/learn-v2-formative'
import { acceptLearnResponseForOwner, getLearnResponseStateForOwner, terminalizeLearnResponseForOwner } from './lib/learnV2Responses'
import { budgetLearnMutation } from './lib/learnV2AuthorityReads'
import { isPhaseDProgressionEnabled } from './lib/learnV2RevisionReplacement'
import {
  acceptPhaseDFormativeResponseForOwner,
  deliverFormativeFeedbackArgs,
  deliverFormativeFeedbackResultValidator,
  evaluatePreApplicationFormativeReadiness,
  getFormativeFeedbackArgs,
  getFormativeFeedbackResultValidator,
  getFormativeStageStateArgs,
  getFormativeStageStateResultValidator,
  grantFormativeFeedbackForOwner,
  readFormativeFeedbackForOwner,
  readFormativeStageStateForOwner,
} from './lib/learnV2FormativeFeedback'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import type { AnyTeachingTxGuard } from './lib/learnV2TeachingSlice5Guards'

export async function acceptResponseForOwner(
  ctx: MutationCtx, tokenIdentifier: string, input: LearnV2AcceptResponseCommand, teachingGuard?: AnyTeachingTxGuard,
): Promise<LearnResponseReceipt> {
  return await acceptPhaseDFormativeResponseForOwner(ctx, tokenIdentifier, input, acceptLearnResponseForOwner, teachingGuard)
}

export {
  evaluatePreApplicationFormativeReadiness,
  grantFormativeFeedbackForOwner,
  readFormativeFeedbackForOwner,
  readFormativeStageStateForOwner,
}

const slotResponse = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Responses:acceptResponseWithinBudget'), args), {
  args: acceptResponseArgs.fields,
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    if (!('responseSlotId' in args.response.target)) throw new Error('Invalid Learn request')
    return await acceptResponseForOwner(ctx, userId, args)
  },
}, retryableResponseReceipt)
export const acceptResponseWithinBudget = internalMutation({ ...slotResponse.internal, returns: responseReceiptValidator })
export const acceptResponse = mutation({ ...slotResponse.public, returns: responseReceiptValidator })

export const getResponseState = query({
  args: responseStateArgs, returns: responseStateValidator,
  handler: async (ctx, args): Promise<LearnV2ResponseState> => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(responseStateSchema, args)
    return await getLearnResponseStateForOwner(ctx, userId, request.target)
  },
})

const terminalization = budgetLearnMutation((ctx, args) => ctx.runMutation(makeFunctionReference<'mutation'>('learnV2Responses:terminalizeResponseWithinBudget'), args), {
  args: terminalizeResponseArgs,
  handler: async (ctx, args): Promise<LearnV2Terminalization> => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(terminalizeResponseSchema, args)
    return await terminalizeLearnResponseForOwner(ctx, userId, request)
  },
}, { version: LEARN_V2_PUBLIC_API_VERSION, status: 'unavailable', reasonCodes: ['unavailable'] } satisfies LearnV2Terminalization)

export const terminalizeResponseWithinBudget = internalMutation({ ...terminalization.internal, returns: terminalizeResponseValidator })
export const terminalizeResponse = mutation({ ...terminalization.public, returns: terminalizeResponseValidator })

export const deliverFormativeFeedback = mutation({
  args: deliverFormativeFeedbackArgs,
  returns: deliverFormativeFeedbackResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        responseSlotId: args.responseSlotId,
        reasonCode: 'phase_d_teaching_disabled' as const,
      }
    }
    const { contract, ...rest } = args
    if (contract !== undefined) {
      if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
        return {
          status: 'denied' as const,
          version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
          responseSlotId: args.responseSlotId,
          reasonCode: 'unauthorized' as const,
        }
      }
      const { createVersionedTeachingTxGuard } = await import('./lib/learnV2TeachingSlice5Guards')
      return await grantFormativeFeedbackForOwner(ctx, await requireAuth(ctx), rest, createVersionedTeachingTxGuard(contract))
    }
    return await grantFormativeFeedbackForOwner(ctx, await requireAuth(ctx), rest)
  },
})

export const getFormativeFeedback = query({
  args: getFormativeFeedbackArgs,
  returns: getFormativeFeedbackResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
        responseSlotId: args.responseSlotId,
        reasonCode: 'phase_d_teaching_disabled' as const,
        retainedWork: null,
      }
    }
    const { contract, ...rest } = args
    if (contract !== undefined) {
      if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
        return {
          status: 'withheld' as const,
          version: LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
          responseSlotId: args.responseSlotId,
          reasonCode: 'unauthorized' as const,
          retainedWork: null,
        }
      }
      const { createVersionedTeachingTxGuard } = await import('./lib/learnV2TeachingSlice5Guards')
      return await readFormativeFeedbackForOwner(ctx, await requireAuth(ctx), rest, createVersionedTeachingTxGuard(contract))
    }
    return await readFormativeFeedbackForOwner(ctx, await requireAuth(ctx), rest)
  },
})

export const getFormativeStageState = query({
  args: getFormativeStageStateArgs,
  returns: getFormativeStageStateResultValidator,
  handler: async (ctx, args) => {
    if (!isPhaseDProgressionEnabled(args.flow)) {
      return {
        status: 'unavailable' as const,
        version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
        studySessionId: args.studySessionId,
        reasonCode: 'phase_d_teaching_disabled' as const,
      }
    }
    const { contract, ...rest } = args
    if (contract !== undefined) {
      if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) {
        return {
          status: 'unavailable' as const,
          version: LEARN_V2_FORMATIVE_PRACTICE_VERSION,
          studySessionId: args.studySessionId,
          reasonCode: 'session_unavailable' as const,
        }
      }
      const { createVersionedTeachingTxGuard } = await import('./lib/learnV2TeachingSlice5Guards')
      return await readFormativeStageStateForOwner(ctx, await requireAuth(ctx), rest, createVersionedTeachingTxGuard(contract))
    }
    return await readFormativeStageStateForOwner(ctx, await requireAuth(ctx), rest)
  },
})
