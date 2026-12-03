import { mutation, pilotMutation } from './lib/pilotSpaceFunctions'
import { requireAuth } from './lib/auth'
import {
  authorizeAssistanceArgs, authorizeAssistanceSchema, assistanceAuthorizationValidator, parsePublicLearnRequest,
  type LearnV2AssistanceAuthorization,
  authorizePracticeAssistanceArgs, authorizePracticeAssistanceSchema, practiceAssistanceAuthorizationValidator,
  type LearnV2PracticeAssistanceAuthorization,
} from './lib/learnV2PublicContract'
import { authorizePostSealPracticeForOwner } from './lib/learnV2PostSealTeaching'
import { admitHelpArgs, scopedHelpAdmissionValidator, helpReference, LEARN_HELP_ADMISSION_VERSION, LEARN_HELP_LIMITS, teachingSource } from './lib/learnV2HelpContract'
import type { Doc, Id } from './_generated/dataModel'
import { ConvexError, v } from 'convex/values'
import { isPilotGenerationError, PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import { admitScopedLearnHelp } from './lib/learnV2HelpAdmission'
import { authorizeLearnResponseAssistanceForOwner } from './lib/learnV2Responses'
import { readTeachingScopeForOwner } from './documents'
import { teachingUnavailable } from './lib/learnV2AssessmentLineage'
import { assertUnloadedPilotRoots, hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'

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

export const authorizeFileChat = pilotMutation({
  args: { fileIds: v.array(v.id('documents')), folderId: v.optional(v.id('folders')), idempotencyKey: v.string(),
    unboundHistory: v.boolean(), frozen: v.optional(v.array(teachingSource)), delivery: v.boolean() },
  returns: v.object({ admission: scopedHelpAdmissionValidator, documents: v.array(teachingSource) }),
  handler: async (ctx, { fileIds, folderId, idempotencyKey, unboundHistory, frozen, delivery }) => {
    const userId = await requireAuth(ctx)
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !fileIds.length || fileIds.length > LEARN_HELP_LIMITS.references
      || frozen && frozen.length > LEARN_HELP_LIMITS.sources || delivery && !frozen) teachingUnavailable()
    const documents = new Map<Id<'documents'>, Doc<'documents'>>()
    const denied = () => ({ admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: PILOT_GENERATION_OFF } as const, documents: [] })
    for (const id of new Set(fileIds)) {
      const row = await ctx.db.get(id)
      if (row?.userId !== userId) continue
      if (hasStoredPilotScope(row)) return denied()
      documents.set(id, row)
    }
    try {
      if (folderId && ![...documents.values()].some(row => row.folderId === folderId && row.status === 'success'))
        await assertUnloadedPilotRoots(ctx, userId, [{ table: 'folders', id: folderId }])
      const references = fileIds.map(id => ({ kind: 'document' as const, id }))
      const admit = async () => await admitScopedLearnHelp(ctx, { version: LEARN_HELP_ADMISSION_VERSION, kind: 'chat', idempotencyKey,
        scope: unboundHistory ? null : { references }, pilotReferences: references }, delivery, documents)
      const initial = frozen ? null : await admit()
      if (initial?.status === 'denied') return { admission: initial, documents: [] }
      const documentIds = frozen ? frozen.map(source => source.documentId) : [...documents.values()].filter(row => row.status === 'success').map(row => row._id)
      if (documentIds.some(id => !documents.has(id))) teachingUnavailable()
      const current = await readTeachingScopeForOwner(ctx, userId, { documentIds }, documents)
      if (frozen && current.some((row, index) => {
        const source = frozen[index]
        return !source || source.documentId !== row.documentId || source.folderId !== row.folderId
          || row.sourceRevision && row.sourceRevision !== source.sourceRevision
          || row.contentHash && row.contentHash.toLowerCase() !== source.contentHash?.toLowerCase()
      })) teachingUnavailable()
      const admission = initial ?? await admit()
      return { admission, documents: admission.status === 'denied' ? [] : current }
    } catch (error) {
      if (isPilotGenerationError(error)) return denied()
      throw error
    }
  },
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
