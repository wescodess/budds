import { mutation, pilotMutation } from './lib/pilotSpaceFunctions'
import { requireAuth } from './lib/auth'
import {
  authorizeAssistanceArgs, authorizeAssistanceSchema, assistanceAuthorizationValidator, parsePublicLearnRequest,
  type LearnV2AssistanceAuthorization,
  authorizePracticeAssistanceArgs, authorizePracticeAssistanceSchema, practiceAssistanceAuthorizationValidator,
  type LearnV2PracticeAssistanceAuthorization,
} from './lib/learnV2PublicContract'
import { authorizePostSealPracticeForOwner } from './lib/learnV2PostSealTeaching'
import { admitHelpArgs, scopedHelpAdmissionValidator, helpReference, LEARN_HELP_LIMITS } from './lib/learnV2HelpContract'
import { ConvexError, v } from 'convex/values'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import { admitScopedLearnHelp } from './lib/learnV2HelpAdmission'
import { authorizeLearnResponseAssistanceForOwner } from './lib/learnV2Responses'
import { readTeachingScopeForOwner } from './documents'
import { teachingUnavailable } from './lib/learnV2AssessmentLineage'

const boundaryHelpArgs = { ...admitHelpArgs, pilotTarget: v.optional(helpReference), pilotReferences: v.optional(v.array(helpReference)) }

export const admitHelp = pilotMutation({
  args: { ...boundaryHelpArgs, audioSources: v.optional(v.object({ documentIds: v.optional(v.array(v.id('documents'))) })) },
  returns: scopedHelpAdmissionValidator,
  handler: async (ctx, { audioSources, ...args }) => {
    if (!audioSources) return await admitScopedLearnHelp(ctx, args)
    const references = args.scope?.references
    const folder = references?.[0]
    if (args.kind !== 'audio' || !args.ordinaryOnly || references?.length !== 1 || folder?.kind !== 'folder'
      || (audioSources.documentIds?.length ?? 0) > LEARN_HELP_LIMITS.sources) teachingUnavailable()
    const result = await admitScopedLearnHelp(ctx, { ...args, pilotReferences: [...(args.pilotReferences ?? []),
      ...(audioSources.documentIds ?? []).map(id => ({ kind: 'document' as const, id }))] })
    if (result.status === 'denied' && result.reasonCode === PILOT_GENERATION_OFF) throw new ConvexError({ code: PILOT_GENERATION_OFF })
    if (result.status === 'ordinary') await readTeachingScopeForOwner(ctx, await requireAuth(ctx), { folderId: folder.id, ...audioSources })
    return result
  },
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
