import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { observePilotAuthority, ownerPilotMarker, pilotWriteContext } from './learnV2PilotBoundary'

type AccessKind = Doc<'learnPilotAccessLosses'>['entitlement']
type AccessScope = { userId: string, learningVoidId: Id<'learningVoids'> }
type Entitlement = { enabled: boolean, updatedAt: number }

function accessFor(user: Doc<'users'>, kind: AccessKind) {
  return kind === 'learn_v2' ? user.learnV2Entitlement : user.learnAdaptiveExperienceEntitlement
}

function accessLosses(ctx: QueryCtx | MutationCtx, scope: AccessScope, entitlement: AccessKind, through: number) {
  return ctx.db.query('learnPilotAccessLosses').withIndex('by_userId_and_learningVoidId_and_entitlement_and_revokedAt', q =>
    q.eq('userId', scope.userId).eq('learningVoidId', scope.learningVoidId).eq('entitlement', entitlement).lte('revokedAt', through)).order('desc')
}

export async function recordPilotEntitlementChange(ctx: MutationCtx, user: Doc<'users'>, kind: AccessKind, change: Entitlement) {
  const previous = accessFor(user, kind)
  if (!user.hasPilotAuthority || user.hasRetiringPilot || previous?.enabled === change.enabled || change.enabled && !previous) return
  const marker = await ownerPilotMarker(ctx, user.tokenIdentifier)
  if (!marker?.learningVoidId || marker.retirement) return
  const scope = { userId: user.tokenIdentifier, learningVoidId: marker.learningVoidId }
  if (change.enabled) {
    const last = await accessLosses(ctx, scope, kind, change.updatedAt).first()
    if (last && last.restoredAt === undefined) await ctx.db.patch(last._id, { restoredAt: change.updatedAt })
  } else {
    const writer = pilotWriteContext(ctx, { userId: scope.userId, markerId: marker._id })
    await writer.db.insert('learnPilotAccessLosses', { ...scope, entitlement: kind, revokedAt: change.updatedAt })
  }
}

export async function pilotHadDeliveryAccess(ctx: MutationCtx, scope: AccessScope, surface: 'today' | 'canvas', openAt: number, through: number) {
  if (through < openAt || process.env.LEARN_V2_ENABLED !== 'true' || await hasAccountDeletionTombstone(ctx, scope.userId)) return false
  const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', scope.userId)).unique()
  if (!user) return false
  observePilotAuthority(ctx, user)
  const kinds: AccessKind[] = surface === 'canvas' ? ['learn_v2', 'canvas'] : ['learn_v2']
  for (const kind of kinds) {
    const current = accessFor(user, kind)
    if (!current || !current.enabled && current.updatedAt <= through) return false
    const loss = await accessLosses(ctx, scope, kind, through).first()
    if (loss && (loss.revokedAt >= openAt || loss.restoredAt === undefined || loss.restoredAt > openAt)) return false
  }
  return true
}
