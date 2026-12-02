import { mutation, pilotMutation } from './lib/pilotSpaceFunctions'
import { requireAuth } from './lib/auth'
import {
  authorizeAssistanceArgs, authorizeAssistanceSchema, assistanceAuthorizationValidator, parsePublicLearnRequest,
  type LearnV2AssistanceAuthorization,
  authorizePracticeAssistanceArgs, authorizePracticeAssistanceSchema, practiceAssistanceAuthorizationValidator,
  type LearnV2PracticeAssistanceAuthorization,
} from './lib/learnV2PublicContract'
import { authorizePostSealPracticeForOwner } from './lib/learnV2PostSealTeaching'
import { admitHelpArgs, scopedHelpAdmissionValidator, helpReference } from './lib/learnV2HelpContract'
import { v } from 'convex/values'
import { admitScopedLearnHelp } from './lib/learnV2HelpAdmission'
import { authorizeLearnResponseAssistanceForOwner } from './lib/learnV2Responses'

const boundaryHelpArgs = { ...admitHelpArgs, pilotTarget: v.optional(helpReference), pilotReferences: v.optional(v.array(helpReference)) }

export const admitHelp = pilotMutation({
  args: boundaryHelpArgs, returns: scopedHelpAdmissionValidator,
  handler: async (ctx, args) => await admitScopedLearnHelp(ctx, args),
})

export const deliverHelp = pilotMutation({
  args: boundaryHelpArgs, returns: scopedHelpAdmissionValidator,
  handler: async (ctx, args) => await admitScopedLearnHelp(ctx, args, true),
})

export const authorizeAssistance = mutation({
  args: authorizeAssistanceArgs, returns: assistanceAuthorizationValidator,
  handler: async (ctx, args): Promise<LearnV2AssistanceAuthorization> => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(authorizeAssistanceSchema, args)
    return await authorizeLearnResponseAssistanceForOwner(ctx, userId, request)
  },
})

export const authorizePracticeAssistance = pilotMutation({
  args: authorizePracticeAssistanceArgs, returns: practiceAssistanceAuthorizationValidator,
  handler: async (ctx, args): Promise<LearnV2PracticeAssistanceAuthorization> => {
    const userId = await requireAuth(ctx)
    const request = parsePublicLearnRequest(authorizePracticeAssistanceSchema, args)
    return await authorizePostSealPracticeForOwner(ctx, userId, request)
  },
})
