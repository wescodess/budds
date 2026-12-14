import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import { hasMeasurementReadContext } from './learnV2MeasurementReadContext'
import { privacyRead } from './learnV2PrivacyReadContext'
import { observePilotAuthority } from './learnV2PilotBoundary'
import { LEARN_TEACHING_CONTRACTS, observeLearnTeachingMembership, type LearnTeachingContract } from './learnV2TeachingEpochContract'
import { APPROVED_LEARN_TEACHING_EPOCHS, getFrozenLearnTeachingEpoch, LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'

/**
 * Server-authorized routing hint for enrolled treatment accounts. It only tells
 * the client which registered entrypoints to call; every `learnV2Teaching.*`
 * call re-authorizes the caller, membership, epoch and contract server-side.
 */
export type LearnV2TeachingExecutionSignal = {
  arm: 'treatment'
  contract: LearnTeachingContract
}

export type LearnV2PublicStatus =
  | {
    kind: 'allowed'
    capabilities: {
      entry: true
      read: true
      write: true
      jobAdmission: true
    }
    teachingExecution?: LearnV2TeachingExecutionSignal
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

function allowed(): Extract<LearnV2PublicStatus, { kind: 'allowed' }> {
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
  if (!await hasLearnV2Access(ctx, identity.tokenIdentifier)) return denied()
  // Off-mode and ordinary accounts keep the exact unchanged response: the
  // signal is derived only from the already-observed `users` row (0 extra reads).
  if (APPROVED_LEARN_TEACHING_EPOCHS.length === 0 || LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission !== true) return allowed()
  const teachingExecution = treatmentTeachingExecutionSignal(observedLearnOwner(ctx, identity.tokenIdentifier))
  return teachingExecution ? { ...allowed(), teachingExecution } : allowed()
}

/**
 * Resolves the routing signal from the observed owner row only when the account
 * holds a valid treatment membership whose epoch is in the frozen approved
 * registry and supports a contract this adapter registers.
 */
export function treatmentTeachingExecutionSignal(owner: Doc<'users'> | null | undefined): LearnV2TeachingExecutionSignal | null {
  if (!owner) return null
  const observed = observeLearnTeachingMembership(owner.learnTeachingMembership)
  if (observed.kind !== 'valid' || observed.membership.arm !== 'treatment') return null
  const epoch = getFrozenLearnTeachingEpoch(observed.membership.ref.epochId, observed.membership.ref.digest)
  if (!epoch || epoch.arm !== 'treatment') return null
  const contract = LEARN_TEACHING_CONTRACTS.find(candidate => epoch.supportedContracts.includes(candidate))
  return contract ? { arm: 'treatment', contract } : null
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
