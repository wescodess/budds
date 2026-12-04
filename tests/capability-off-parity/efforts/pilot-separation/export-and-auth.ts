import { createHash } from 'node:crypto'
import { api, internal } from '../../../../convex/_generated/api'
import { signMessageProvenance } from '../../../../shared/learn-v2-message-provenance'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment, SITE } from '../../environment'
import type { Input } from '../../model'
import { learner, ordinaryCourse, ordinarySpace, ordinaryUser, signedBetterAuthSession, userId } from './fixtures'

// Ready for #683 additive index-equivalence support: these 4 cases capture and
// replay identical HTTP 200 / ZIP bytes / writes / fields / queue, differing
// only because inventoryDigest switches by_userId -> by_owner_pilot /
// by_userId_and_pilotSpaceId / by_userId_and_pilotScoped (+ 1 empty
// learnPilotFolderTombstones.by_userId_and_provisionedOnly range).
export const exportPendingIndexEquivalenceSetup = {
  async 'export-personal-zip-ordinary'(t: Backend): Promise<Input> {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    const { folderId, documentId } = await ordinarySpace(t, ownerId, identity)
    const { courseId } = await ordinaryCourse(t, folderId, ownerId, 1)
    await t.withIdentity(identity).mutation(api.tasks.create, {
      folderId,
      type: 'quiz-generation',
      title: 'Ordinary export task',
      metadata: { payload: 'ordinary-export' },
    })
    const conversationId = await t.withIdentity(identity).mutation(api.conversations.createConversation, {
      folderId,
      title: 'Ordinary chat',
    })
    const content = 'The ordinary source supports this answer.'
    const sources = [{ content: 'Ordinary evidence', score: 0.9, filename: 'notes.txt' }]
    const provenance = await signMessageProvenance(
      environment.BETTER_AUTH_SECRET!,
      ownerId,
      content,
      sources,
      [{ kind: 'document', id: documentId }, { kind: 'folder', id: folderId }],
    )
    if (!provenance) throw new Error('Expected signed message provenance')
    await t.withIdentity(identity).mutation(api.messages.appendMessage, {
      conversationId,
      role: 'assistant',
      content,
      sources,
      provenance,
    })
    await t.run(async ctx => {
      await ctx.db.insert('courseSourceDocs', { courseId, documentId, folderId, userId: ownerId })
      const quizId = await ctx.db.insert('quizzes', { userId: ownerId, folderId, title: 'Ordinary quiz', status: 'ready' })
      const questionId = await ctx.db.insert('quizQuestions', {
        quizId, userId: ownerId, order: 0, question: 'What is 2 + 2?', type: 'multiple-choice',
        options: ['3', '4'], correctAnswer: '4',
      })
      const attemptId = await ctx.db.insert('quizAttempts', { userId: ownerId, quizId, score: 1, total: 1, status: 'completed', completedAt: CLOCK })
      await ctx.db.insert('attemptAnswers', { attemptId, questionId, userAnswer: '4', isCorrect: true, answeredAt: CLOCK })
    })
    return {
      identity,
      request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } },
    }
  },
  async 'export-personal-zip-25-folders'(t: Backend): Promise<Input> {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    await t.run(async ctx => {
      for (let index = 0; index < 25; index++) {
        const folderId = await ctx.db.insert('folders', {
          userId: ownerId,
          name: `Archive folder ${index}`,
          documentCount: 1,
        })
        await ctx.db.insert('documents', {
          userId: ownerId,
          folderId,
          filename: `Archive file ${index}.txt`,
          status: 'success',
          fileSize: 8,
        })
      }
    })
    return {
      identity,
      request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } },
    }
  },
  async 'export-personal-zip-9-section-course'(t: Backend): Promise<Input> {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    const { folderId } = await ordinarySpace(t, ownerId, identity)
    await ordinaryCourse(t, folderId, ownerId, 9)
    await t.run(async ctx => {
      await ctx.db.insert('folders', { userId: ownerId, name: 'Newer empty folder', documentCount: 0 })
    })
    return {
      identity,
      request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } },
    }
  },
  async 'export-authorize'(t: Backend): Promise<Input> {
    await ordinarySpace(t)
    return { identity: learner, args: {} }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>

export const exportAndAuthSetup = {
  async 'export-metadata'(t) {
    await ordinaryUser(t)
    return { identity: learner, args: {} }
  },
  async 'export-user-data-refuses-unauthorized'(t) {
    await ordinarySpace(t)
    return {
      identity: learner,
      args: { collection: 'documents', paginationOpts: { numItems: 8, cursor: null } },
    }
  },
  async 'export-attempt-answers-refuses-unauthorized'(t) {
    const { folderId } = await ordinarySpace(t)
    const attemptId = await t.run(async ctx => {
      const quizId = await ctx.db.insert('quizzes', { userId, folderId, title: 'Ordinary quiz', status: 'ready' })
      const questionId = await ctx.db.insert('quizQuestions', {
        quizId, userId, order: 0, question: 'What is 2 + 2?', type: 'multiple-choice',
        options: ['3', '4'], correctAnswer: '4',
      })
      const attemptId = await ctx.db.insert('quizAttempts', { userId, quizId, score: 1, total: 1, status: 'completed', completedAt: CLOCK })
      await ctx.db.insert('attemptAnswers', { attemptId, questionId, userAnswer: '4', isCorrect: true, answeredAt: CLOCK })
      return attemptId
    })
    return {
      identity: learner,
      args: { attemptId, paginationOpts: { numItems: 8, cursor: null } },
    }
  },
  async 'export-course-source-docs-refuses-unauthorized'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    const { courseId } = await ordinaryCourse(t, folderId)
    await t.run(async ctx => {
      await ctx.db.insert('courseSourceDocs', { courseId, documentId, folderId, userId })
    })
    return {
      identity: learner,
      args: { courseId, paginationOpts: { numItems: 8, cursor: null } },
    }
  },
  async 'export-document-download-url-refuses-unauthorized'(t) {
    const { documentId } = await ordinarySpace(t)
    return { identity: learner, args: { documentId } }
  },
  async 'http-openid-configuration'() {
    return { request: { method: 'GET', path: '/.well-known/openid-configuration' } }
  },
  async 'http-auth-get-session'(t) {
    // Seed an older session updatedAt (> 24h updateAge) and skip /convex/token
    // during setup so GET /api/auth/get-session performs a real session-refresh write.
    const { cookie } = await signedBetterAuthSession(t, 'ordinary@parity.invalid', {
      sessionUpdatedAt: CLOCK - 2 * 86_400_000,
      verifyToken: false,
    })
    return { request: { method: 'GET', path: '/api/auth/get-session', headers: { cookie, origin: SITE } } }
  },
  async 'http-auth-delete-user'(t) {
    const { cookie } = await signedBetterAuthSession(t)
    return {
      request: {
        method: 'POST',
        path: '/api/auth/delete-user',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    }
  },
  async 'http-calendar-webhook-accepted'(t) {
    const owner = t.withIdentity(learner)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const calendarConnectionId = await owner.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google', timezone: 'UTC', accessToken: 'fixture-token', refreshToken: 'fixture-refresh',
      expiresAt: CLOCK + 3_600_000, learnV2ConsentVersion: 1,
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.events.owned',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
    })
    const channelId = 'fixture-channel', resourceId = 'fixture-resource', token = 'fixture-notification'
    const leaseToken = 'fixture-lease'
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, { calendarConnectionId, leaseToken })
    const committed = await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, {
      calendarConnectionId, leaseToken, channelId, resourceId,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: CLOCK + 60_000,
    })
    if (!committed) throw new Error('The base did not establish a live calendar watch')
    return {
      request: {
        method: 'POST',
        path: '/learn-v2/calendar/webhook',
        headers: {
          'x-goog-channel-id': channelId,
          'x-goog-resource-id': resourceId,
          'x-goog-channel-token': token,
          'x-goog-message-number': '1',
          'x-goog-resource-state': 'exists',
        },
      },
    }
  },
  async 'http-calendar-webhook-refused'() {
    return { request: { method: 'POST', path: '/learn-v2/calendar/webhook' } }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
