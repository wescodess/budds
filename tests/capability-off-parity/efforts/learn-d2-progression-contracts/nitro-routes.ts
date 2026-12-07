import { createHmac } from 'node:crypto'
import { interjectionUtteranceVerificationId } from '../../../../shared/audio-overview-grounding'
import { encryptCalendarToken } from '../../../../shared/calendar-token-encryption'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment, SITE } from '../../environment'
import type { Input } from '../../model'
import { ordinaryAudioFixture } from './audio'
import { missingId, ordinaryCourse, signedBetterAuthSession } from './ps-fixtures'

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_TIMEZONE_URL = 'https://www.googleapis.com/calendar/v3/users/me/settings/timezone'
const AI_GATEWAY_URL = `https://gateway.ai.cloudflare.com/v1/${environment.CF_ACCOUNT_ID}/${environment.CLOUDFLARE_AI_GATEWAY_ID}/openrouter/v1/chat/completions`
const AI_SEARCH_URL = `https://api.cloudflare.com/client/v4/accounts/${environment.CF_ACCOUNT_ID}/autorag/rags/${environment.CLOUDFLARE_AI_SEARCH_INSTANCE}/search`
const AUDIO_WORKER_START_URL = 'https://audio-overview-worker.internal/start'
const AUDIO_WORKER_INTERJECT_URL = 'https://audio-overview-worker.internal/interjections/render'
const SYNTHETIC_HASH = 'a'.repeat(64)

function aiCompletionResponder(
  content: string,
  model = 'google/gemini-2.5-flash',
  options: { once?: boolean, bodyIncludes?: string } = {},
) {
  return {
    method: 'POST',
    url: AI_GATEWAY_URL,
    ...(options.once !== undefined ? { once: options.once } : {}),
    ...(options.bodyIncludes !== undefined ? { bodyIncludes: options.bodyIncludes } : {}),
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: 'parity-completion-01',
      model,
      choices: [{
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }),
  }
}

function aiSearchResponder(userId: string, folderId: string, documentId: string) {
  return {
    method: 'POST',
    url: AI_SEARCH_URL,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      success: true,
      result: {
        search_query: 'ordinary study topic',
        data: [
          {
            file_id: `${documentId}-1`,
            filename: 'notes.txt',
            score: 0.92,
            content: [
              { id: 'chunk-0', type: 'text', text: 'Gravity pulls masses toward each other proportional to their mass.', score: 0.92 },
              { id: 'chunk-1', type: 'text', text: 'Orbital velocity balances gravitational attraction and inertia.', score: 0.88 },
            ],
            attributes: {
              filename: 'notes.txt',
              file: {
                userid: userId,
                folderid: folderId,
                documentid: documentId,
                filename: 'notes.txt',
                contenthash: SYNTHETIC_HASH,
                sourcerevision: `sha256:${SYNTHETIC_HASH}`,
              },
            },
          },
        ],
      },
    }),
  }
}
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
  async 'nitro-course-generate-outline'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { courseId, taskId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Outline folder', documentCount: 0 })
      const courseId = await ctx.db.insert('courses', {
        userId,
        folderId,
        title: 'Ordinary Web Course',
        status: 'generating',
        sourceType: 'web-only',
        sourceConfidence: { docCount: 0, webPercent: 100 },
        pace: 'steady',
        outlineSections: [],
        completedSectionCount: 0,
        totalSectionCount: 0,
        webSearchEnabled: true,
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      const taskId = await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'course-outline-generation',
        title: 'Generate outline',
        status: 'pending',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return { courseId, taskId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/course/generate-outline',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ courseId, taskId }),
      },
      outbound: [
        aiCompletionResponder(JSON.stringify({
          sections: [
            { title: 'Foundations', description: 'Core concepts.', knowledgeType: 'conceptual', order: 0 },
          ],
        }), 'openai/gpt-4o'),
      ],
    }
  },
  async 'nitro-course-generate-section'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { courseId, sectionId, taskId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Section folder', documentCount: 0 })
      const courseId = await ctx.db.insert('courses', {
        userId,
        folderId,
        title: 'Ordinary Section Course',
        status: 'ready',
        sourceType: 'web-only',
        sourceConfidence: { docCount: 0, webPercent: 100 },
        pace: 'steady',
        outlineSections: [{ title: 'Foundations', description: 'Core concepts.', knowledgeType: 'factual', order: 0 }],
        completedSectionCount: 0,
        totalSectionCount: 1,
        webSearchEnabled: true,
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      const taskId = await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'course-section-generation',
        title: 'Generate section',
        status: 'pending',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      const sectionId = await ctx.db.insert('courseSections', {
        courseId,
        userId,
        order: 0,
        title: 'Foundations',
        knowledgeType: 'factual',
        status: 'generating',
        masteryLevel: 'new',
        contentBlocks: [],
        taskId,
      })
      return { courseId, sectionId, taskId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/course/generate-section',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ courseId, sectionId, taskId }),
      },
      outbound: [
        aiCompletionResponder(JSON.stringify({
          title: 'Foundations',
          questions: [{
            order: 0,
            question: 'Gravity attracts mass.',
            type: 'true_false',
            options: ['True', 'False'],
            correctAnswer: 'True',
            explanation: 'Gravity attracts mass.',
            sourceIndex: 0,
          }],
          cards: [{
            order: 0,
            front: 'What attracts mass?',
            back: 'Gravity.',
            sourceIndex: 0,
          }],
        })),
      ],
    }
  },
  async 'nitro-flashcards-generate'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { folderId, documentId, roomId, taskId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Flashcards folder', documentCount: 1 })
      const documentId = await ctx.db.insert('documents', {
        userId,
        folderId,
        filename: 'notes.txt',
        status: 'success',
        fileSize: 120,
        contentHash: SYNTHETIC_HASH,
        sourceRevision: `sha256:${SYNTHETIC_HASH}`,
      })
      const roomId = await ctx.db.insert('flashcardRooms', {
        userId,
        folderId,
        title: 'Ordinary Deck Room',
        updatedAt: CLOCK,
      })
      const taskId = await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'flashcards-generation',
        title: 'Generate flashcards',
        status: 'pending',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return { folderId, documentId, roomId, taskId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/flashcards/generate',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ folderId, roomId, taskId, cardCount: 6 }),
      },
      outbound: [
        aiSearchResponder(userId, String(folderId), String(documentId)),
        aiCompletionResponder(JSON.stringify({
          title: 'Ordinary Deck',
          cards: [{ order: 0, front: 'What does gravity pull?', back: 'Masses toward each other.', sourceIndex: 0 }],
        })),
      ],
    }
  },
  async 'nitro-quiz-generate'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { folderId, documentId, taskId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Quiz folder', documentCount: 1 })
      const documentId = await ctx.db.insert('documents', {
        userId,
        folderId,
        filename: 'notes.txt',
        status: 'success',
        fileSize: 120,
        contentHash: SYNTHETIC_HASH,
        sourceRevision: `sha256:${SYNTHETIC_HASH}`,
      })
      const taskId = await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'quiz-generation',
        title: 'Generate quiz',
        status: 'pending',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return { folderId, documentId, taskId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/quiz/generate',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({ folderId, taskId, questionCount: 3 }),
      },
      outbound: [
        aiSearchResponder(userId, String(folderId), String(documentId)),
        aiCompletionResponder(JSON.stringify({
          title: 'Ordinary Quiz',
          questions: [{
            order: 0,
            question: 'Gravity pulls masses together.',
            type: 'true_false',
            options: ['True', 'False'],
            correctAnswer: 'True',
            explanation: 'Confirmed by notes.',
            sourceIndex: 0,
          }],
        })),
      ],
    }
  },
  async 'nitro-rag-chat'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { folderId, documentId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Chat folder', documentCount: 1 })
      const documentId = await ctx.db.insert('documents', {
        userId,
        folderId,
        filename: 'notes.txt',
        status: 'success',
        fileSize: 120,
        r2Key: 'ordinary/notes.txt',
        contentHash: SYNTHETIC_HASH,
        sourceRevision: `sha256:${SYNTHETIC_HASH}`,
      })
      return { folderId, documentId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/rag/chat',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({
          folderId,
          query: 'Explain gravity',
          model: 'google/gemini-2.5-flash',
          stream: false,
          scope: { folderIds: [folderId] },
        }),
      },
      outbound: [
        aiSearchResponder(userId, String(folderId), String(documentId)),
        {
          method: 'GET',
          urlPrefix: 'https://r2.parity.invalid/',
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          body: 'Gravity pulls masses toward each other proportional to their mass.',
        },
        aiCompletionResponder('Gravity pulls masses together.'),
      ],
    }
  },
  async 'nitro-audio-overview-generate'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { folderId, documentId, roomId } = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Audio folder', documentCount: 1 })
      const documentId = await ctx.db.insert('documents', {
        userId,
        folderId,
        filename: 'notes.txt',
        status: 'success',
        fileSize: 120,
        contentHash: SYNTHETIC_HASH,
        sourceRevision: `sha256:${SYNTHETIC_HASH}`,
      })
      const roomId = await ctx.db.insert('audioOverviewRooms', {
        userId,
        folderId,
        title: 'Ordinary Audio Room',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return { folderId, documentId, roomId }
    })
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/audio-overview/generate',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({
          folderId,
          roomId,
          scope: { mode: 'explicit', documentIds: [documentId] },
          preferences: { lengthMinutes: 5, complexity: 'beginner' },
          hostNames: { hostA: 'Alex', hostB: 'Sam' },
          idempotencyKey: 'parity_nitro_audio_generate_01',
        }),
      },
      outbound: [
        {
          method: 'POST',
          url: AUDIO_WORKER_START_URL,
          status: 202,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ started: true }),
        },
      ],
    }
  },
  async 'nitro-audio-overview-interject'(t) {
    const { cookie, identity, userId } = await signedBetterAuthSession(t)
    const { folderId, documentId, jobId, overviewId, interjectionV2Id } = await ordinaryAudioFixture(t, {
      ownerId: userId,
      identity,
      interjectionStatus: 'reserved',
    })
    const idempotencyKey = 'interject-000001'
    const quoteText = 'Orbital velocity balances gravitational attraction and inertia.'
    const objectKey = `audio-overviews/jobs/${jobId}/interjections/${interjectionV2Id}.wav`
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/audio-overview/interject',
        headers: {
          cookie,
          origin: SITE,
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
        },
        body: JSON.stringify({
          overviewId,
          insertedAfterTurnIndex: 0,
          question: 'My ordinary question',
        }),
      },
      outbound: [
        aiSearchResponder(userId, String(folderId), String(documentId)),
        aiCompletionResponder(JSON.stringify({
          utterances: [
            {
              speaker: 'host_a',
              text: 'Orbital velocity balances gravitational attraction and inertia.',
              claimId: 'claim_1',
              claimText: 'Orbital velocity balances gravitational attraction and inertia.',
              sourceIds: ['source'],
              evidenceQuotes: [{ sourceId: 'source', quote: quoteText }],
              emotionalIntent: 'calm',
              deliveryIntent: 'clear',
            },
            {
              speaker: 'host_b',
              text: 'That balance between attraction and inertia keeps an orbit steady.',
              claimId: 'claim_2',
              claimText: 'Gravitational attraction balances inertia in orbital velocity.',
              sourceIds: ['source'],
              evidenceQuotes: [{ sourceId: 'source', quote: quoteText }],
              emotionalIntent: 'curious',
              deliveryIntent: 'steady',
            },
          ],
        }), 'google/gemini-2.5-flash', { once: true, bodyIncludes: 'Write a brief listener Interjection' }),
        aiCompletionResponder(JSON.stringify({
          version: 'claim-entailment.v1',
          decisions: [
            {
              utteranceId: interjectionUtteranceVerificationId(String(interjectionV2Id), 0),
              claimIds: ['claim_1'],
              decision: 'entailed',
              reason: 'Directly supported by the frozen quote.',
            },
            {
              utteranceId: interjectionUtteranceVerificationId(String(interjectionV2Id), 1),
              claimIds: ['claim_2'],
              decision: 'entailed',
              reason: 'Directly supported by the frozen quote.',
            },
          ],
        }), 'google/gemini-2.5-flash', { once: true, bodyIncludes: 'claim-entailment.v1' }),
        {
          method: 'POST',
          url: AUDIO_WORKER_INTERJECT_URL,
          once: true,
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            artifact: {
              objectKey,
              etag: '"parity-interject-etag"',
              checksumSha256: SYNTHETIC_HASH,
              byteLength: 48_044,
              contentType: 'audio/wav',
              durationMs: 1_000,
            },
          }),
        },
        {
          method: 'HEAD',
          urlPrefix: 'https://r2.parity.invalid/',
          status: 200,
          headers: {
            'content-length': '48044',
            'content-type': 'audio/wav',
            etag: '"parity-interject-etag"',
            'x-amz-meta-durationms': '1000',
            'x-amz-meta-checksumsha256': SYNTHETIC_HASH,
            'x-amz-meta-interjectionid': String(interjectionV2Id),
            'x-amz-meta-idempotencykey': idempotencyKey,
          },
        },
      ],
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
