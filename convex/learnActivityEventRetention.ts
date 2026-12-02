import { v } from 'convex/values'
import { internalMutation } from './lib/pilotSpaceFunctions'
import { internal } from './_generated/api'
import { outsidePilotSpace } from './lib/learnV2PilotBoundary'

const RETENTION_MS = 90 * 24 * 60 * 60 * 1000
const BATCH_SIZE = 128

export const purgeExpiredLearnActivityEvents = internalMutation({
  args: {
    cutoff: v.optional(v.number()),
    userId: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args) => {
    const cutoff = args.cutoff ?? Date.now() - RETENTION_MS
    const userId = args.userId
    const events = ctx.db.query('learnActivityEvents')
    const due = () => events.withIndex('by_occurredAt', q => q.lte('occurredAt', cutoff))
    if (!userId && args.cursor === undefined) {
      const oldest = await due().first()
      if (!oldest) return { deleted: 0, scheduled: false }
      await ctx.scheduler.runAfter(0, internal.learnActivityEventRetention.purgeExpiredLearnActivityEvents, { cutoff, userId: oldest.userId })
      return { deleted: 0, scheduled: true }
    }
    const page = await (userId
      ? events.withIndex('by_userId_and_occurredAt', q => q.eq('userId', userId).lte('occurredAt', cutoff))
      : due())
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH_SIZE, maximumBytesRead: 4 * 1024 * 1024 })
    const expired = await outsidePilotSpace(ctx, 'learnActivityEvents', page.page, true)
    for (const event of expired) await ctx.db.delete(event._id)

    const scheduled = !page.isDone || !!userId
    if (scheduled) await ctx.scheduler.runAfter(0, internal.learnActivityEventRetention.purgeExpiredLearnActivityEvents,
      userId ? expired.length === page.page.length ? { cutoff } : { cutoff, cursor: null } : { cutoff, cursor: page.continueCursor })
    return { deleted: expired.length, scheduled }
  },
})
