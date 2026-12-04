import type { Backend } from '../../convex-test-adapter'
import { CLOCK, SITE } from '../../environment'
import type { Input } from '../../model'
import { missingId, ordinaryCourse, signedBetterAuthSession } from './fixtures'

export const nitroRoutesSetup = {
  async 'nitro-calendar-disconnect'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/calendar/disconnect',
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-learn-v2-calendar-disconnect'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/learn-v2/calendar/disconnect',
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-quiz-assess-attempt'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/quiz/assess-attempt',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId: missingId('quizAttempts') }),
      },
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>

// Staged setups for Nitro routes that perform zero Convex writes while
// capabilities are off (either purely read-only or gated behind
// `needsTeachingDelivery() === false` / `LEARN_MEASUREMENT_CAPABILITIES.responses === false`),
// but that static reachability conservatively classifies as writers requiring
// persisted writes.
export const nitroPendingWriterClassificationSetup = {
  async 'nitro-learn-v2-calendar-connect-refusal'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'GET',
        path: '/api/learn-v2/calendar/connect',
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-learn-section-cache-payload'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const folderId = await t.run(async ctx => await ctx.db.insert('folders', {
      userId,
      name: 'Ordinary course folder',
      documentCount: 0,
    }))
    const { sectionId } = await ordinaryCourse(t, folderId, userId, 1)
    return {
      identity,
      request: {
        method: 'GET',
        path: `/api/learn/section-cache-payload?sectionId=${encodeURIComponent(String(sectionId))}`,
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-audio-media-missing'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'GET',
        path: `/api/audio-overview/media/${encodeURIComponent(missingId('audioOverviewAudioArtifacts'))}`,
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-audio-public-media-missing'() {
    return {
      request: {
        method: 'GET',
        path: '/api/audio-overview/public/missing-share-token/media',
        headers: { origin: SITE },
      },
    }
  },
  async 'nitro-audio-interjection-media-missing'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'GET',
        path: `/api/audio-overview/interjections/${encodeURIComponent(missingId('audioOverviewInterjectionsV2'))}/media`,
        headers: { cookie, origin: SITE },
      },
    }
  },
  async 'nitro-chat-general-refusal'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/chat/general',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ query: '', model: 'google/gemini-2.5-flash' }),
      },
    }
  },
  async 'nitro-rag-search-refusal'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/rag/search',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ query: '' }),
      },
    }
  },
  async 'nitro-quiz-topics-refusal'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/quiz/topics',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ folderId: '' }),
      },
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
