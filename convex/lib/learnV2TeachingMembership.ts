import type { MutationCtx } from '../_generated/server'
import { hasAccountDeletionTombstone } from './accountDeletionTombstone'
import {
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  learnTeachingEpochSchema,
  learnTeachingMembershipBindRequestSchema,
  learnTeachingMembershipSchema,
  sameLearnTeachingMembership,
  type LearnTeachingArm,
  type LearnTeachingEpoch,
} from './learnV2TeachingEpochContract'
import { getFrozenLearnTeachingEpoch } from './learnV2TeachingEpochRegistry'
import {
  toStoredLearnTeachingMembership,
  type LearnTeachingMembershipBindResult,
} from './learnV2TeachingMembershipStorage'

function resolveApprovedBindingEpoch(
  arm: LearnTeachingArm,
  epochId: string,
  digest: string,
): LearnTeachingEpoch | null {
  const parsed = learnTeachingEpochSchema.safeParse(getFrozenLearnTeachingEpoch(epochId, digest))
  if (!parsed.success) return null
  const epoch = parsed.data
  if (epoch.arm !== arm || epoch.epochId !== epochId || epoch.digest !== digest) return null
  return epoch
}

/**
 * Write-once internal teaching membership binder for an existing canonical user.
 * Fails closed with zero database reads when the request is invalid, the caller's
 * authenticated principal does not match, or the requested epoch is not in the
 * frozen approved registry.
 */
export async function bindAccountTeachingMembershipInTx(
  ctx: MutationCtx,
  args: {
    tokenIdentifier: string
    arm: LearnTeachingArm
    epochId: string
    digest: string
  },
): Promise<LearnTeachingMembershipBindResult> {
  const request = learnTeachingMembershipBindRequestSchema.safeParse(args)
  if (!request.success) {
    return { kind: 'unavailable', reason: 'invalid_request' }
  }

  const { tokenIdentifier, arm, epochId, digest } = request.data
  const identity = await ctx.auth.getUserIdentity()
  if (identity && identity.tokenIdentifier !== tokenIdentifier) {
    return { kind: 'unavailable', reason: 'principal_mismatch' }
  }

  const epoch = resolveApprovedBindingEpoch(arm, epochId, digest)
  if (!epoch) {
    return { kind: 'unavailable', reason: 'unapproved_epoch' }
  }

  if (await hasAccountDeletionTombstone(ctx, tokenIdentifier)) {
    return { kind: 'unavailable', reason: 'account_deleting' }
  }

  const user = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier))
    .unique()
  if (!user) {
    return { kind: 'unavailable', reason: 'account_not_found' }
  }

  if (user.learnTeachingMembership !== undefined) {
    const existing = learnTeachingMembershipSchema.safeParse(user.learnTeachingMembership)
    if (!existing.success) {
      return { kind: 'conflict', reason: 'corrupted_membership' }
    }
    if (sameLearnTeachingMembership(existing.data, epoch)) {
      return {
        kind: 'already_bound',
        membership: toStoredLearnTeachingMembership(existing.data),
      }
    }
    return { kind: 'conflict', reason: 'membership_conflict' }
  }

  const membership = learnTeachingMembershipSchema.parse({
    version: LEARN_TEACHING_MEMBERSHIP_VERSION,
    arm: epoch.arm,
    epochId: epoch.epochId,
    digest: epoch.digest,
    boundAt: Date.now(),
  })
  const stored = toStoredLearnTeachingMembership(membership)
  await ctx.db.patch(user._id, { learnTeachingMembership: stored })
  return { kind: 'bound', membership: stored }
}
