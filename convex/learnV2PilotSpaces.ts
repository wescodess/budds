import { v } from 'convex/values'
import { internalMutation, internalQuery, query } from './_generated/server'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { hasLearnV2Access, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { EQUAL_GROUPS_PACK, renderEqualGroupsSession } from './lib/learnV2EqualGroupsPack'
import { assertPilotGenerationAllowed, PILOT_SPACE_TITLE, pilotTargets, readPilotSpace } from './lib/learnV2PilotBoundary'
import { PILOT_GENERATION_OFF } from '../shared/learn-v2-pilot-space'
import { requireMeasurementCapability } from './lib/learnV2MeasurementItems'
import { requireAuth } from './lib/auth'
import { helpReference, LEARN_HELP_LIMITS } from './lib/learnV2HelpContract'

export const assertActionTarget = internalQuery({
  args: { targets: v.array(v.object({ table: v.string(), id: v.string() })) },
  handler: async (ctx, args) => {
    await assertPilotGenerationAllowed(ctx, args.targets)
    return null
  },
})

export const assertRouteTarget = query({
  args: { references: v.array(helpReference) },
  handler: async (ctx, args) => {
    await requireAuth(ctx)
    if (args.references.length > LEARN_HELP_LIMITS.references) throw new Error('Generation scope is unavailable')
    await assertPilotGenerationAllowed(ctx, args.references.flatMap(reference => [...pilotTargets(helpReference, reference)]))
    return null
  },
})

export const get = query({
  args: { learningVoidId: v.id('learningVoids') },
  handler: async (ctx, args) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return null
    const userId = await requireLearnV2QueryAccess(ctx)
    const pilot = await readPilotSpace(ctx, userId, args.learningVoidId)
    if (!pilot) return null
    return { learningVoidId: pilot.space._id, folderId: pilot.folder._id, objectiveId: pilot.objectiveId,
      title: PILOT_SPACE_TITLE, reasonCode: PILOT_GENERATION_OFF, offlineReplay: false as const }
  },
})

export const create = internalMutation({
  args: { tokenIdentifier: v.string(), idempotencyKey: v.string() },
  handler: async (ctx, { tokenIdentifier: userId, idempotencyKey }) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !LEARN_MEASUREMENT_CAPABILITIES.enrollment) return null
    if (!await hasLearnV2Access(ctx, userId)) return null
    await requireMeasurementCapability(ctx, userId)
    if (!/^[a-zA-Z0-9_-]{8,128}$/u.test(idempotencyKey)) throw new Error('Pilot space unavailable')
    const before = await ctx.db.query('learningVoids').withIndex('by_userId_and_pilotCreationKey', q =>
      q.eq('userId', userId).eq('pilotCreationKey', idempotencyKey)).take(2)
    if (before.length > 1) throw new Error('Pilot space unavailable')
    if (before[0]) return (await readPilotSpace(ctx, userId, before[0]._id))?.space._id ?? null
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', { userId, name: PILOT_SPACE_TITLE, documentCount: 0, updatedAt: now })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: PILOT_SPACE_TITLE,
      pilotPack: EQUAL_GROUPS_PACK, pilotCreationKey: idempotencyKey, status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId,
      revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Equal Groups', depth: 'working',
      assessmentContract: renderEqualGroupsSession('unused').assessmentRubric })
    await ctx.db.patch(learningVoidId, { pilotObjectiveId: objectiveId })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    return learningVoidId
  },
})
