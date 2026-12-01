import { insertBoundedLearn, patchBoundedLearn } from './lib/learnV2StorageBounds'
import { mutation, query } from './_generated/server'
import { AUDIO_OVERVIEW_DAILY_CAP, todayUtcYmd } from './lib/audioOverviewPolicy'
import { getOptionalAuthUserId, requireAuth } from './lib/auth'
import { canBootstrapLearnV2E2e, type LearnV2E2eEnvironment } from './lib/learnV2E2e'
import { requireAdaptiveActivationApproval } from './lib/adaptiveActivationApproval'

export { AUDIO_OVERVIEW_DAILY_CAP }

export const upsertUser = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error('Unauthenticated')
    const userId = await requireAuth(ctx)
    const localEnvironment: LearnV2E2eEnvironment = {
      BUDDS_E2E_MODE: process.env.BUDDS_E2E_MODE,
      BUDDS_E2E_AUTH_TOKEN: process.env.BUDDS_E2E_AUTH_TOKEN,
      CONVEX_CLOUD_URL: process.env.CONVEX_CLOUD_URL,
    }
    const bootstrapLearnV2 = canBootstrapLearnV2E2e(localEnvironment)

    const existing = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', (q) =>
        q.eq('tokenIdentifier', userId),
      )
      .unique()

    if (existing) {
      if (bootstrapLearnV2 && existing.learnAdaptiveExperienceEntitlement === undefined) requireAdaptiveActivationApproval(localEnvironment)
      await patchBoundedLearn(ctx.db, 'users', existing._id, {
        name: identity.name ?? existing.name,
        email: identity.email ?? existing.email,
        avatarUrl: identity.pictureUrl ?? existing.avatarUrl,
        ...(bootstrapLearnV2 && existing.learnV2Entitlement === undefined
          ? { learnV2Entitlement: { enabled: true, updatedAt: Date.now() } }
          : {}),
        ...(bootstrapLearnV2 && existing.learnAdaptiveExperienceEntitlement === undefined
          ? { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } }
          : {}),
      })
      return existing._id
    }

    if (bootstrapLearnV2) requireAdaptiveActivationApproval(localEnvironment)
    return await insertBoundedLearn(ctx.db, 'users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name ?? 'Unknown',
      email: identity.email ?? undefined,
      avatarUrl: identity.pictureUrl ?? undefined,
      ...(bootstrapLearnV2
        ? { learnV2Entitlement: { enabled: true, updatedAt: Date.now() }, learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } }
        : {}),
    })
  },
})

export const getUser = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null

    const user = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', (q) =>
        q.eq('tokenIdentifier', userId),
      )
      .unique()
    if (!user) return null

    return {
      _id: user._id,
      _creationTime: user._creationTime,
      tokenIdentifier: user.tokenIdentifier,
      name: user.name,
      ...(user.email === undefined ? {} : { email: user.email }),
      ...(user.avatarUrl === undefined ? {} : { avatarUrl: user.avatarUrl }),
      ...(user.audioOverviewQuota === undefined
        ? {}
        : { audioOverviewQuota: user.audioOverviewQuota }),
      ...(user.audioOverviewInterjectionQuota === undefined
        ? {}
        : { audioOverviewInterjectionQuota: user.audioOverviewInterjectionQuota }),
    }
  },
})

export const getDailyQuota = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) return null

    const user = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', (q) =>
        q.eq('tokenIdentifier', userId),
      )
      .unique()

    const today = todayUtcYmd()
    const quota = user?.audioOverviewQuota
    const used = quota && quota.date === today ? quota.count : 0
    return { used, cap: AUDIO_OVERVIEW_DAILY_CAP, date: today }
  },
})

export const incrementDailyQuota = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)

    const user = await ctx.db
      .query('users')
      .withIndex('by_tokenIdentifier', (q) =>
        q.eq('tokenIdentifier', userId),
      )
      .unique()
    if (!user) throw new Error('User not found')

    const today = todayUtcYmd()
    const current = user.audioOverviewQuota
    const used = current && current.date === today ? current.count : 0
    if (used >= AUDIO_OVERVIEW_DAILY_CAP) {
      throw new Error('Daily audio overview quota reached')
    }
    const nextCount = used + 1
    await patchBoundedLearn(ctx.db, 'users', user._id, {
      audioOverviewQuota: { date: today, count: nextCount },
    })
    return { used: nextCount, cap: AUDIO_OVERVIEW_DAILY_CAP, date: today }
  },
})
