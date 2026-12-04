import { createHmac } from 'node:crypto'
import { encryptCalendarToken } from '../../../../shared/calendar-token-encryption'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment, SITE } from '../../environment'
import type { Input } from '../../model'
import { missingId, ordinaryCourse, signedBetterAuthSession } from './fixtures'

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_TIMEZONE_URL = 'https://www.googleapis.com/calendar/v3/users/me/settings/timezone'
const LEARN_V2_CALENDAR_SCOPE = [
  'https://www.googleapis.com/auth/calendar.events.owned',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'openid',
].join(' ')

function deterministicLearnV2CalendarState(signingKey: string) {
  const state = 'a'.repeat(64)
  const payload = `v1.learn-v2-google-calendar.${CLOCK}.${state}`
  const signature = createHmac('sha256', signingKey).update(payload).digest('base64url')
  return { state, cookieValue: `${payload}.${signature}` }
}

export const nitroRoutesSetup = {
  async 'nitro-calendar-callback'(t) {
    const { cookie, identity } = await signedBetterAuthSession(t)
    const state = 'parity-calendar-oauth-state-01'
    return {
      identity,
      request: {
        method: 'GET',
        path: `/api/calendar/callback?code=parity-oauth-code&state=${state}`,
        headers: {
          cookie: `${cookie}; calendar_oauth_state=${state}`,
          origin: SITE,
        },
      },
      outbound: [
        {
          method: 'POST',
          url: GOOGLE_TOKEN_URL,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            access_token: 'parity-google-access-token',
            refresh_token: 'parity-google-refresh-token',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
        },
        {
          method: 'GET',
          url: GOOGLE_TIMEZONE_URL,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ value: 'UTC' }),
        },
      ],
    }
  },
  async 'nitro-learn-v2-calendar-callback'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    const key = environment.CALENDAR_TOKEN_ENCRYPTION_KEY!
    const { state, cookieValue } = deterministicLearnV2CalendarState(key)
    return {
      identity,
      request: {
        method: 'GET',
        path: `/api/learn-v2/calendar/callback?code=parity-oauth-code&state=${state}`,
        headers: {
          cookie: `${cookie}; learn_v2_calendar_oauth_state=${encodeURIComponent(cookieValue)}`,
          origin: SITE,
        },
      },
      outbound: [
        {
          method: 'POST',
          url: GOOGLE_TOKEN_URL,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            access_token: 'parity-google-access-token',
            refresh_token: 'parity-google-refresh-token',
            expires_in: 3600,
            scope: LEARN_V2_CALENDAR_SCOPE,
          }),
        },
        {
          method: 'GET',
          url: GOOGLE_TIMEZONE_URL,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ value: 'UTC' }),
        },
      ],
    }
  },
  async 'nitro-calendar-sync'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const key = environment.CALENDAR_TOKEN_ENCRYPTION_KEY!
    const accessToken = await encryptCalendarToken('fixture-access-token', key)
    const refreshToken = await encryptCalendarToken('fixture-refresh-token', key)
    await t.run(async ctx => {
      await ctx.db.insert('calendarConnections', {
        userId,
        provider: 'google',
        accessToken,
        refreshToken,
        expiresAt: CLOCK + 3_600_000,
        timezone: 'UTC',
        status: 'connected',
        connectedAt: CLOCK - 60_000,
        preferences: {
          morningStart: '09:00',
          eveningEnd: '17:00',
          sessionMinutes: 30,
          preferredDays: ['mon', 'wed', 'fri'],
        },
      })
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/calendar/sync',
        headers: { cookie, origin: SITE },
      },
    }
  },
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
