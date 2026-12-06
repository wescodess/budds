import { v } from 'convex/values'
import { internalMutation } from './lib/pilotSpaceFunctions'
import { bindAccountTeachingMembershipInTx } from './lib/learnV2TeachingMembership'
import {
  learnTeachingArmValidator,
  learnTeachingMembershipBindResultValidator,
} from './lib/learnV2TeachingMembershipStorage'

// Server-only write-once account membership binder. Public arguments, entitlements,
// pilot status, provider keys, and idempotency keys confer zero binding authority.
export const bindAccountTeachingMembership = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    arm: learnTeachingArmValidator,
    epochId: v.string(),
    digest: v.string(),
  },
  returns: learnTeachingMembershipBindResultValidator,
  handler: async (ctx, args) => await bindAccountTeachingMembershipInTx(ctx, args),
})
