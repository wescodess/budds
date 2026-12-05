import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { ownerPilotMarker, pilotMarkerForOwner, pilotWriteContext } from './learnV2PilotBoundary'

type AccessKind = Doc<'learnPilotAccessLosses'>['entitlement']
type AccessScope = { userId: string, learningVoidId: Id<'learningVoids'> }
type Entitlement = { enabled: boolean, updatedAt: number }

function accessFor(user: Doc<'users'>, kind: AccessKind) {
  return kind === 'learn_v2' ? user.learnV2Entitlement : user.learnAdaptiveExperienceEntitlement
}

function accessLosses(ctx: QueryCtx | MutationCtx, scope: AccessScope, entitlement: AccessKind, before: number) {
  return ctx.db.query('learnPilotAccessLosses').withIndex('by_userId_and_learningVoidId_and_entitlement_and_revokedAt', q =>
    q.eq('userId', scope.userId).eq('learningVoidId', scope.learningVoidId).eq('entitlement', entitlement).lt('revokedAt', before)).order('desc')
}

export async function recordPilotEntitlementChange(ctx: MutationCtx, user: Doc<'users'>, kind: AccessKind, change: Entitlement) {
  const previous = accessFor(user, kind)
  if (!user.hasPilotAuthority || user.hasRetiringPilot || previous?.enabled === change.enabled || change.enabled && !previous) return
  const marker = user.pilotLearningVoidId ? await pilotMarkerForOwner(ctx, user.tokenIdentifier, { learningVoidId: user.pilotLearningVoidId })
    : await ownerPilotMarker(ctx, user.tokenIdentifier)
  if (!marker?.learningVoidId || marker.retirement) return
  const scope = { userId: user.tokenIdentifier, learningVoidId: marker.learningVoidId }
  if (change.enabled) {
    const last = await accessLosses(ctx, scope, kind, change.updatedAt + 1).first()
    if (last && last.restoredAt === undefined) await ctx.db.patch(last._id, { restoredAt: change.updatedAt })
  } else {
    const writer = pilotWriteContext(ctx, { ...scope, markerId: marker._id })
    await writer.db.insert('learnPilotAccessLosses', { ...scope, entitlement: kind, revokedAt: change.updatedAt })
  }
}

export async function pilotHadDeliveryAccess(ctx: MutationCtx, scope: AccessScope, surface: 'today' | 'canvas', openAt: number, closeAt: number) {
  const kinds: AccessKind[] = surface === 'canvas' ? ['learn_v2', 'canvas'] : ['learn_v2']
  for (const kind of kinds) {
    const loss = await accessLosses(ctx, scope, kind, closeAt).first()
    if (loss && (loss.revokedAt >= openAt || loss.restoredAt === undefined || loss.restoredAt > openAt)) return false
  }
  return true
}
