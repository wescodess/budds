import { internalQuery, type MutationCtx, type QueryCtx } from './pilotSpaceFunctions'
import { ConvexError, v } from 'convex/values'
import { hasLearnV2Access, observedLearnOwner, treatmentTeachingExecutionSignal, type LearnV2TeachingExecutionSignal } from './learnV2Access'
import { APPROVED_LEARN_TEACHING_EPOCHS, LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'
import { hasMeasurementReadContext } from './learnV2MeasurementReadContext'
import { privacyRead } from './learnV2PrivacyReadContext'
import type { Doc } from '../_generated/dataModel'

export type AdaptiveLearnFallbackRoute =
  | { name: 'app-learn', href: '/app/learn?legacy=v2', label: 'Open V2 learning plans' }
  | { name: 'index', href: '/', label: 'Open your folders for classic Voids' }

export const CURRENT_V2_FALLBACK_ROUTE = { name: 'app-learn', href: '/app/learn?legacy=v2', label: 'Open V2 learning plans' } as const
export const CLASSIC_LEARN_FALLBACK_ROUTE = { name: 'index', href: '/', label: 'Open your folders for classic Voids' } as const

export type AdaptiveLearnPublicStatus =
  | { kind: 'allowed', capabilities: { entry: true, read: true, write: true, jobAdmission: true }, teachingExecution?: LearnV2TeachingExecutionSignal }
  | { kind: 'denied', capabilities: { entry: false, read: false, write: false, jobAdmission: false }, fallbackRoute: AdaptiveLearnFallbackRoute }

// AD-15 permits only the existing V2 scoring orchestration behind an adaptive
// wrapper. A standalone adaptive provider/job surface remains deferred.
export const ADAPTIVE_PROVIDER_ACTIONS = 'v2_wrapped_only_standalone_deferred' as const
export const ADAPTIVE_EXTERNAL_OBJECT_CLEANUP = 'deferred_no_adaptive_objects' as const

async function fallbackRoute(ctx: QueryCtx | MutationCtx, tokenIdentifier?: string): Promise<AdaptiveLearnFallbackRoute> {
  return tokenIdentifier && await hasLearnV2Access(ctx, tokenIdentifier)
    ? CURRENT_V2_FALLBACK_ROUTE
    : CLASSIC_LEARN_FALLBACK_ROUTE
}

export async function hasAdaptiveExperienceAccess(ctx: QueryCtx | MutationCtx, tokenIdentifier: string, observeOwner?: (owner: Doc<'users'> | null) => void): Promise<boolean> {
  if (!observeOwner && hasMeasurementReadContext(ctx, tokenIdentifier)) return await privacyRead(ctx, tokenIdentifier, ['learn-adaptive-access'], false,
    async scoped => await currentAdaptiveExperienceAccess(scoped, tokenIdentifier))
  return await currentAdaptiveExperienceAccess(ctx, tokenIdentifier, observeOwner)
}

async function currentAdaptiveExperienceAccess(ctx: QueryCtx | MutationCtx, tokenIdentifier: string, observeOwner?: (owner: Doc<'users'> | null) => void) {
  if (!(await hasLearnV2Access(ctx, tokenIdentifier, observeOwner))) return false
  const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique()
  return user?.learnAdaptiveExperienceEntitlement?.enabled === true
}

export async function getAdaptiveLearnPublicStatus(ctx: QueryCtx | MutationCtx): Promise<AdaptiveLearnPublicStatus> {
  const identity = await ctx.auth.getUserIdentity()
  if (identity && await hasAdaptiveExperienceAccess(ctx, identity.tokenIdentifier)) {
    const base = { kind: 'allowed' as const, capabilities: { entry: true as const, read: true as const, write: true as const, jobAdmission: true as const } }
    if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0 || LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission !== true) return base
    const teachingExecution = treatmentTeachingExecutionSignal(observedLearnOwner(ctx, identity.tokenIdentifier))
    return teachingExecution ? { ...base, teachingExecution } : base
  }
  return { kind: 'denied', capabilities: { entry: false, read: false, write: false, jobAdmission: false },
    fallbackRoute: await fallbackRoute(ctx, identity?.tokenIdentifier) }
}

async function requireAdaptiveAccess(ctx: QueryCtx | MutationCtx, observeOwner?: (owner: Doc<'users'> | null) => void): Promise<string> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity || !(observeOwner ? await currentAdaptiveExperienceAccess(ctx, identity.tokenIdentifier, observeOwner)
    : await hasAdaptiveExperienceAccess(ctx, identity.tokenIdentifier))) {
    throw new ConvexError({ code: 'adaptive_access_denied', message: 'Adaptive Learn access denied',
      fallbackRoute: await fallbackRoute(ctx, identity?.tokenIdentifier) })
  }
  return identity.tokenIdentifier
}

export const requireAdaptiveQueryAccess = async (ctx: QueryCtx) => await requireAdaptiveAccess(ctx)
export const requireAdaptiveMutationAccess = async (ctx: MutationCtx, observeOwner?: (owner: Doc<'users'> | null) => void) => await requireAdaptiveAccess(ctx, observeOwner)
export const requireAdaptiveJobAdmission = async (ctx: MutationCtx) => await requireAdaptiveAccess(ctx)

// Actions cannot read Convex state directly. This is the one internal adapter
// used by adaptive orchestration to evaluate the canonical conjunctive gate.
export const checkAdaptiveJobAdmission = internalQuery({
  args: { tokenIdentifier: v.string() },
  handler: async (ctx, args) => ({ allowed: await hasAdaptiveExperienceAccess(ctx, args.tokenIdentifier) }),
})
