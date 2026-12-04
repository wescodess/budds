import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { hasMeasurementReadContext } from './learnV2MeasurementReadContext'
import { privacyRead } from './learnV2PrivacyReadContext'
import { observePilotAuthority } from './learnV2PilotBoundary'

export type LearnV2PublicStatus =
  | {
    kind: 'allowed'
    capabilities: {
      entry: true
      read: true
      write: true
      jobAdmission: true
    }
  }
  | {
    kind: 'denied'
    capabilities: {
      entry: false
      read: false
      write: false
      jobAdmission: false
    }
  }

type AuthenticatedContext = QueryCtx | MutationCtx
type TodayAdmissionTarget = { studySessionId: Id<'studySessions'> } | { canvasThreadId: Id<'learningThreads'> }
const observedOwners = new WeakMap<AuthenticatedContext['meta'], Map<string, Doc<'users'> | null>>()

export function observedLearnOwner(ctx: AuthenticatedContext, userId: string) {
  return observedOwners.get(ctx.meta)?.get(userId)
}

export function observedTodayAdmission(ctx: AuthenticatedContext, userId: string, target: TodayAdmissionTarget) {
  const owner = observedLearnOwner(ctx, userId)
  if (owner === undefined) return undefined
  const now = Date.now()
  return owner?.activeTodayAdmissions?.find(entry => now >= entry.openAt && now < entry.closeAt
    && ('studySessionId' in target ? entry.studySessionId === target.studySessionId : entry.canvasThreadId === target.canvasThreadId)) ?? null
}

function allowed(): LearnV2PublicStatus {
  return {
    kind: 'allowed',
    capabilities: { entry: true, read: true, write: true, jobAdmission: true },
  }
}

function denied(): LearnV2PublicStatus {
  return {
    kind: 'denied',
    capabilities: { entry: false, read: false, write: false, jobAdmission: false },
  }
}

export async function hasLearnV2Access(
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
  observeOwner?: (owner: Doc<'users'> | null) => void,
): Promise<boolean> {
  if (!observeOwner && hasMeasurementReadContext(ctx, tokenIdentifier)) return await privacyRead(ctx, tokenIdentifier, ['learn-v2-access'], false,
    async scoped => await currentLearnV2Access(scoped, tokenIdentifier))
  return await currentLearnV2Access(ctx, tokenIdentifier, observeOwner)
}

async function currentLearnV2Access(ctx: QueryCtx | MutationCtx, tokenIdentifier: string, observeOwner?: (owner: Doc<'users'> | null) => void) {
  if (process.env.LEARN_V2_ENABLED !== 'true') return false
  if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) return false

  const user = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
  if (user) observePilotAuthority(ctx, user)
  const observations = observedOwners.get(ctx.meta) ?? new Map<string, Doc<'users'> | null>()
  observations.set(tokenIdentifier, user)
  observedOwners.set(ctx.meta, observations)
  observeOwner?.(user)
  return user?.learnV2Entitlement?.enabled === true
}

export async function getLearnV2PublicStatus(
  ctx: AuthenticatedContext,
): Promise<LearnV2PublicStatus> {
  // Authentication is evaluated first so anonymous callers cannot distinguish
  // rollout states.
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) return denied()
  return await hasLearnV2Access(ctx, identity.tokenIdentifier) ? allowed() : denied()
}

async function requireLearnV2AuthenticatedAccess(ctx: AuthenticatedContext, observeOwner?: (owner: Doc<'users'> | null) => void): Promise<string> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity || !(observeOwner ? await currentLearnV2Access(ctx, identity.tokenIdentifier, observeOwner)
    : await hasLearnV2Access(ctx, identity.tokenIdentifier))) {
    throw new Error('Learn V2 access denied')
  }
  return identity.tokenIdentifier
}

export async function requireLearnV2QueryAccess(ctx: QueryCtx): Promise<string> {
  return await requireLearnV2AuthenticatedAccess(ctx)
}

export async function requireLearnV2MutationAccess(ctx: MutationCtx, observeOwner?: (owner: Doc<'users'> | null) => void): Promise<string> {
  return await requireLearnV2AuthenticatedAccess(ctx, observeOwner)
}
