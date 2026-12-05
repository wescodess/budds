import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { hasStoredPilotScope, isRetiringPilot, pilotMarker } from './learnV2PilotBoundary'
import { LearnBlueprintAuthorityError } from '../../shared/learn-v2-errors'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

type DatabaseCtx = MutationCtx | QueryCtx

async function isRetiringBlueprintPilot(ctx: DatabaseCtx, learningVoidId: Id<'learningVoids'>, userId: string) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) {
    const marker = await pilotMarker(ctx, { learningVoidId })
    return Boolean(marker?.userId === userId && marker.retirement)
  }
  return await isRetiringPilot(ctx, { learningVoidId }, userId)
}

export async function requireActiveBlueprint(
  ctx: DatabaseCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  expectedBlueprintRevisionId?: Id<'learnBlueprintRevisions'>,
) {
  if (learningVoid.userId !== userId || !learningVoid.activeBlueprintRevisionId
    || hasStoredPilotScope(learningVoid) && await isRetiringBlueprintPilot(ctx, learningVoid._id, userId)) {
    throw new LearnBlueprintAuthorityError('Active Blueprint pointer is unavailable')
  }
  const blueprint = await ctx.db.get(learningVoid.activeBlueprintRevisionId)
  if (!blueprint || blueprint.userId !== userId || blueprint.learningVoidId !== learningVoid._id || blueprint.status !== 'accepted') {
    throw new LearnBlueprintAuthorityError('Active Blueprint pointer is invalid')
  }
  if (expectedBlueprintRevisionId && blueprint._id !== expectedBlueprintRevisionId) {
    throw new LearnBlueprintAuthorityError('Active Blueprint pointer is stale')
  }
  return blueprint
}
