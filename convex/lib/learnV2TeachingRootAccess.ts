import { ConvexError } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { hasLearnV2Access, observedLearnOwner } from './learnV2Access'
import {
  CLASSIC_LEARN_FALLBACK_ROUTE,
  CURRENT_V2_FALLBACK_ROUTE,
  hasAdaptiveExperienceAccess,
} from './adaptiveLearnAccess'

type AuthenticatedContext = QueryCtx | MutationCtx

export type LearnV2RootAccess = {
  readonly userId: string
  readonly owner?: Doc<'users'> | null
}

export type AdaptiveRootAccess = {
  readonly userId: string
  readonly owner?: Doc<'users'> | null
}

/**
 * Reads Learn V2 access and reuses the canonical `users` row observed by
 * `hasLearnV2Access` (sharing its `privacyRead` memo key under measurement read
 * budgets) without performing any separate membership lookup.
 */
export async function readScopedLearnV2Access(
  ctx: AuthenticatedContext,
  tokenIdentifier: string,
): Promise<{ readonly allowed: boolean, readonly owner?: Doc<'users'> | null }> {
  const allowed = await hasLearnV2Access(ctx, tokenIdentifier)
  const observed = observedLearnOwner(ctx, tokenIdentifier)
  return { allowed, ...(observed !== undefined ? { owner: observed } : {}) }
}

export async function requireLearnV2RootAccess(ctx: AuthenticatedContext): Promise<LearnV2RootAccess> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) throw new Error('Learn V2 access denied')
  const access = await readScopedLearnV2Access(ctx, identity.tokenIdentifier)
  if (!access.allowed) throw new Error('Learn V2 access denied')
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

export async function readScopedAdaptiveExperienceAccess(
  ctx: AuthenticatedContext,
  tokenIdentifier: string,
): Promise<{ readonly allowed: boolean, readonly owner?: Doc<'users'> | null }> {
  const allowed = await hasAdaptiveExperienceAccess(ctx, tokenIdentifier)
  const observed = observedLearnOwner(ctx, tokenIdentifier)
  return { allowed, ...(observed !== undefined ? { owner: observed } : {}) }
}

export async function requireAdaptiveRootAccess(ctx: AuthenticatedContext): Promise<AdaptiveRootAccess> {
  const identity = await ctx.auth.getUserIdentity()
  const access = identity ? await readScopedAdaptiveExperienceAccess(ctx, identity.tokenIdentifier) : { allowed: false as const }
  if (!identity || !access.allowed) {
    const fallbackRoute = identity?.tokenIdentifier && await hasLearnV2Access(ctx, identity.tokenIdentifier)
      ? CURRENT_V2_FALLBACK_ROUTE
      : CLASSIC_LEARN_FALLBACK_ROUTE
    throw new ConvexError({
      code: 'adaptive_access_denied',
      message: 'Adaptive Learn access denied',
      fallbackRoute,
    })
  }
  return { userId: identity.tokenIdentifier, ...('owner' in access ? { owner: access.owner } : {}) }
}

/**
 * Single-read Adaptive root access for versioned D-capable teaching registrations.
 * Reuses the single `users` lookup from `readScopedLearnV2Access` so capability-off
 * calls remain within strict read budgets.
 */
export async function readSingleReadScopedAdaptiveAccess(
  ctx: AuthenticatedContext,
  tokenIdentifier: string,
): Promise<{ readonly allowed: boolean, readonly owner?: Doc<'users'> | null }> {
  const learnAccess = await readScopedLearnV2Access(ctx, tokenIdentifier)
  if (!learnAccess.allowed || !('owner' in learnAccess)) return { allowed: false }
  const owner = learnAccess.owner
  if (!owner || owner.learnAdaptiveExperienceEntitlement?.enabled !== true) return { allowed: false }
  return { allowed: true, owner }
}
