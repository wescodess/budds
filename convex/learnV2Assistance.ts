import { mutation } from './lib/pilotSpaceFunctions'
import { mutation as pilotMutation } from './_generated/server'
import { requireAuth } from './lib/auth'
import {
  authorizeAssistanceArgs, authorizeAssistanceSchema, assistanceAuthorizationValidator, parsePublicLearnRequest,
  type LearnV2AssistanceAuthorization,
  authorizePracticeAssistanceArgs, authorizePracticeAssistanceSchema, practiceAssistanceAuthorizationValidator,
  type LearnV2PracticeAssistanceAuthorization,
} from './lib/learnV2PublicContract'
import { authorizePostSealPracticeForOwner } from './lib/learnV2PostSealTeaching'
import { admitHelpArgs, scopedHelpAdmissionValidator, helpReference, LEARN_HELP_ADMISSION_VERSION, type ScopedHelpAdmission, type LearnHelpRequest, type LearnHelpReference } from './lib/learnV2HelpContract'
import { isPilotTarget, pilotTargets } from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import type { MutationCtx } from './_generated/server'
import { v } from 'convex/values'
import { admitLearnHelpForOwner } from './lib/learnV2HelpAdmission'
import { authorizeLearnResponseAssistanceForOwner } from './lib/learnV2Responses'

const boundaryHelpArgs = { ...admitHelpArgs, pilotTarget: v.optional(helpReference), pilotReferences: v.optional(v.array(helpReference)) }

async function admitScopedHelp(ctx: MutationCtx, args: LearnHelpRequest & { pilotTarget?: LearnHelpReference, pilotReferences?: LearnHelpReference[] }, delivery = false): Promise<ScopedHelpAdmission> {
  const userId = await requireAuth(ctx)
  const { pilotTarget, pilotReferences, ...request } = args
  const references = [...(request.scope?.references ?? []), ...pilotReferences ?? [], ...(pilotTarget ? [pilotTarget] : [])]
  if (await isPilotTarget(ctx, references.flatMap(reference => [...pilotTargets(helpReference, reference)]), userId))
    return { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF }
  return await admitLearnHelpForOwner(ctx, userId, request, delivery)
}

export const admitHelp = pilotMutation({
  args: boundaryHelpArgs, returns: scopedHelpAdmissionValidator,
  handler: async (ctx, args) => await admitScopedHelp(ctx, args),
})

export const deliverHelp = pilotMutation({
  args: boundaryHelpArgs, returns: scopedHelpAdmissionValidator,
  handler: async (ctx, args) => await admitScopedHelp(ctx, args, true),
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
