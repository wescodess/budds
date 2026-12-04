import { v } from 'convex/values'
import { internalMutation, query } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { hasAccountDeletionTombstone } from './lib/accountDeletionTombstone'
import { getLearnV2PublicStatus } from './lib/learnV2Access'
import { recordPilotEntitlementChange } from './lib/learnV2PilotAccess'
import { invalidateTodayAuthority, recordTodayAvailabilityCoverage, setTodayAvailability, todayAdmissionEnabled } from './lib/learnV2TodayAdmission'

export const status = query({
  args: {},
  handler: async (ctx) => await getLearnV2PublicStatus(ctx),
})

export const setTodayDeliveryAvailability = internalMutation({
  args: { enabled: v.boolean() }, returns: v.object({ enabled: v.boolean() }),
  handler: async (ctx, { enabled }) => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { enabled: false }
    return { enabled: !!await setTodayAvailability(ctx, enabled, true) }
  },
})

export const recordTodayDeliveryCoverage = internalMutation({
  args: {}, returns: v.null(),
  handler: async ctx => {
    await recordTodayAvailabilityCoverage(ctx)
    return null
  },
})

export const setCohortEntitlement = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    if (await hasAccountDeletionTombstone(ctx, args.tokenIdentifier)) {
      throw new Error('Learn V2 entitlement change denied')
    }
    const user = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', args.tokenIdentifier))
      .unique()
    if (!user) throw new Error('Learn V2 entitlement user not found')

    const learnV2Entitlement = {
      enabled: args.enabled,
      updatedAt: Date.now(),
    }
    await ctx.db.patch(user._id, { learnV2Entitlement })
    await recordPilotEntitlementChange(ctx, user, 'learn_v2', learnV2Entitlement)
    if (!args.enabled) {
      const queued = (user.hasTodayAdmissions || todayAdmissionEnabled())
        && await invalidateTodayAuthority(ctx, args.tokenIdentifier, ['learn-entitlement'], learnV2Entitlement.updatedAt)
      if (!queued
        && (await ctx.db.query('learnPostSealTeachingSources').withIndex('by_userId', q => q.eq('userId', args.tokenIdentifier)).first()
          || await ctx.db.query('learnPostSealPracticeBindings').withIndex('by_userId', q => q.eq('userId', args.tokenIdentifier)).first()))
        await ctx.scheduler.runAfter(0, internal.learnV2PostSealTeaching.purgeAccess, { userId: args.tokenIdentifier, table: 0, cursor: null })
    }
    return learnV2Entitlement
  },
})
