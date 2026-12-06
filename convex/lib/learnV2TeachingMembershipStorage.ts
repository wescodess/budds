import { v, type Infer } from 'convex/values'
import {
  LEARN_TEACHING_MEMBERSHIP_VERSION,
  type LearnTeachingMembership,
} from './learnV2TeachingEpochContract'

export const learnTeachingArmValidator = v.union(
  v.literal('baseline'),
  v.literal('treatment'),
)

export const learnTeachingMembershipValidator = v.object({
  version: v.literal(LEARN_TEACHING_MEMBERSHIP_VERSION),
  arm: learnTeachingArmValidator,
  epochId: v.string(),
  digest: v.string(),
  boundAt: v.number(),
})

export type StoredLearnTeachingMembership = Infer<typeof learnTeachingMembershipValidator>

export const learnTeachingMembershipBindResultValidator = v.union(
  v.object({
    kind: v.literal('bound'),
    membership: learnTeachingMembershipValidator,
  }),
  v.object({
    kind: v.literal('already_bound'),
    membership: learnTeachingMembershipValidator,
  }),
  v.object({
    kind: v.literal('conflict'),
    reason: v.union(
      v.literal('membership_conflict'),
      v.literal('corrupted_membership'),
    ),
  }),
  v.object({
    kind: v.literal('unavailable'),
    reason: v.union(
      v.literal('invalid_request'),
      v.literal('principal_mismatch'),
      v.literal('unapproved_epoch'),
      v.literal('account_not_found'),
      v.literal('account_deleting'),
    ),
  }),
)

export type LearnTeachingMembershipBindResult = Infer<typeof learnTeachingMembershipBindResultValidator>

export function toStoredLearnTeachingMembership(
  membership: LearnTeachingMembership,
): StoredLearnTeachingMembership {
  return {
    version: membership.version,
    arm: membership.arm,
    epochId: membership.epochId,
    digest: membership.digest,
    boundAt: membership.boundAt,
  }
}
