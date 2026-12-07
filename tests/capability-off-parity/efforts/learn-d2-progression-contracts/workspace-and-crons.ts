import { createHash } from 'node:crypto'
import type { Id } from '../../../../convex/_generated/dataModel'
import { api } from '../../../../convex/_generated/api'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, environment } from '../../environment'
import type { Input } from '../../model'
import { ordinaryAudioFixture } from './audio'
import { learner, ordinaryCanvasGraph, ordinaryCourse, ordinarySpace, ordinaryUser, userId } from './ps-fixtures'

function searchScopeHash(value: string) {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`
}

async function seedPendingTaskInternal(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  return {
    args: {
      userId,
      folderId,
      type: 'course-outline',
      title: 'Generate ordinary course outline',
    },
  } satisfies Input
}

async function seedCalendarEvents(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  const { courseId } = await ordinaryCourse(t, folderId)
  await t.run(async ctx => {
    const calendarConnectionId = await ctx.db.insert('calendarConnections', {
      userId,
      provider: 'google',
      accessToken: 'fixture-access',
      refreshToken: 'fixture-refresh',
      expiresAt: CLOCK + 3_600_000,
      timezone: 'UTC',
      status: 'connected',
      connectedAt: CLOCK - 60_000,
    })
    await ctx.db.insert('calendarEvents', {
      userId,
      calendarConnectionId,
      calendarEventId: 'gcal-ordinary-event-1',
      courseId,
      scheduledAt: CLOCK + 3_600_000,
      sessionType: 'new-content',
      status: 'scheduled',
      description: 'Ordinary study session',
    })
  })
  return { identity: learner, args: {} } satisfies Input
}

async function seedDocumentCleanupAttempt(t: Backend) {
  const { documentId } = await ordinarySpace(t)
  return {
    args: {
      kind: 'r2',
      userId,
      documentId: String(documentId),
    },
  } satisfies Input
}

async function seedCourseScopedFlashcardRoom(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  return {
    args: {
      userId,
      folderId,
      title: 'Section Flashcards',
      cards: [{ term: 'Gravity', definition: 'Force attracting masses together.' }],
    },
  } satisfies Input
}

async function seedSectionForReviewExtraction(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  const { courseId, sectionId } = await ordinaryCourse(t, folderId)
  await t.run(async ctx => {
    const roomId = await ctx.db.insert('flashcardRooms', {
      userId,
      folderId,
      title: 'Section Cards',
      updatedAt: CLOCK,
      cardCount: 1,
      courseScoped: true,
    })
    await ctx.db.insert('flashcardRoomCards', {
      roomId,
      userId,
      displayOrder: 0,
      term: 'Inertia',
      definition: 'Resistance to a change in velocity.',
    })
    await ctx.db.patch(sectionId, {
      contentBlocks: [
        { type: 'text', order: 0, content: 'Ordinary section content.' },
        { type: 'flashcard', order: 1, entityId: String(roomId) },
      ],
    })
  })
  return {
    args: { userId, courseId, sectionId },
  } satisfies Input
}

async function seedPendingQuizAssessment(t: Backend) {
  const { folderId, documentId } = await ordinarySpace(t)
  return await t.run(async ctx => {
    const quizId = await ctx.db.insert('quizzes', {
      userId,
      folderId,
      title: 'Ordinary Quiz',
      status: 'ready',
      questionCount: 1,
      creationMethod: 'manual',
    })
    const questionId = await ctx.db.insert('quizQuestions', {
      quizId,
      userId,
      order: 0,
      question: 'Why does an apple fall?',
      type: 'free-response',
      correctAnswer: 'Earth attracts the apple via gravity.',
      explanation: 'Gravity pulls objects with mass together.',
      sourceDocumentId: documentId,
      sourceChunkContent: 'Gravity attracts masses.',
      sourceFilename: 'notes.txt',
    })
    const attemptId = await ctx.db.insert('quizAttempts', {
      userId,
      quizId,
      score: 0,
      total: 1,
      status: 'completed',
      completedAt: CLOCK - 5_000,
    })
    const attemptAnswerId = await ctx.db.insert('attemptAnswers', {
      attemptId,
      questionId,
      userAnswer: 'Gravity pulls it down.',
      isCorrect: false,
      answeredAt: CLOCK - 5_000,
    })
    const assessmentId = await ctx.db.insert('quizAnswerAssessments', {
      userId,
      attemptId,
      attemptAnswerId,
      questionId,
      kind: 'quiz.free_response_assessment.v1',
      status: 'pending',
      nextAttemptAt: CLOCK - 1_000,
      requestedAt: CLOCK - 5_000,
      questionSnapshot: {
        sourceDocumentId: documentId,
        question: 'Why does an apple fall?',
        questionType: 'free-response',
        expectedAnswer: 'Earth attracts the apple via gravity.',
        evidenceExcerpt: 'Gravity attracts masses.',
        sourceFilename: 'notes.txt',
        explanation: 'Gravity pulls objects with mass together.',
      },
      learnerAnswerSnapshot: 'Gravity pulls it down.',
      deterministicIsCorrect: false,
      rubricVersion: 'quiz.free_response_assessment.v1',
      rubricSnapshot: [
        { label: 'fully_correct', description: 'Matches the expected concept.' },
      ],
    })
    return { attemptId, assessmentId }
  })
}

function quizAssessmentWriteSecret(): string {
  const secret = environment.QUIZ_ASSESSMENT_WRITE_SECRET
  if (!secret) throw new Error('Missing pinned QUIZ_ASSESSMENT_WRITE_SECRET')
  return secret
}

async function seedClaimedQuizAssessment(t: Backend, mode: 'primary' | 'shadow') {
  const { attemptId, assessmentId } = await seedPendingQuizAssessment(t)
  const inputDigest = (mode === 'primary' ? 'b' : 'a').repeat(64)
  const claimId = mode === 'primary' ? 'parity-record-claim-01' : 'parity-record-shadow-claim-01'
  await t.run(async ctx => {
    if (mode === 'primary') {
      await ctx.db.patch(assessmentId, {
        inputDigest,
        claimId,
        claimedAt: CLOCK - 1_000,
        leaseExpiresAt: CLOCK + 60_000,
        attemptCount: 1,
      })
    } else {
      await ctx.db.patch(assessmentId, {
        shadowInputDigest: inputDigest,
        shadowClaimId: claimId,
        shadowClaimedAt: CLOCK - 1_000,
        shadowLeaseExpiresAt: CLOCK + 60_000,
      })
    }
  })
  return { attemptId, assessmentId, inputDigest, claimId }
}

async function seedCourseScopedQuiz(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  const { courseId } = await ordinaryCourse(t, folderId)
  return {
    args: {
      courseId,
      userId,
      folderId,
      title: 'Section Quiz',
      questions: [
        {
          order: 0,
          question: 'What pulls apples toward Earth?',
          type: 'free-response',
          correctAnswer: 'Gravity',
          explanation: 'Gravity attracts masses.',
        },
      ],
    },
  } satisfies Input
}

async function seedDueReviewItem(t: Backend) {
  const { folderId } = await ordinarySpace(t)
  const { courseId, sectionId } = await ordinaryCourse(t, folderId)
  await t.run(async ctx => {
    await ctx.db.insert('reviewItems', {
      userId,
      courseId,
      sectionId,
      prompt: 'What pulls apples toward Earth?',
      answer: 'Gravity',
      easeFactor: 2.5,
      interval: 1,
      repetitions: 1,
      nextReviewDate: '2026-10-01',
      flagged: false,
      createdAt: CLOCK - 86_400_000,
    })
  })
}

async function seedFailedDocumentRemoval(t: Backend): Promise<Input> {
  const { folderId } = await ordinarySpace(t)
  const docId = await t.run(ctx => ctx.db.insert('documents', {
    userId,
    folderId,
    filename: 'failed.txt',
    status: 'failed',
    fileSize: 12,
    failureReason: 'Synthetic ingestion failure',
  }))
  return { args: { id: docId } }
}

async function seedIngestText(t: Backend): Promise<Input> {
  const { folderId } = await ordinarySpace(t)
  const documentId = await t.run(ctx => ctx.db.insert('documents', {
    userId,
    folderId,
    filename: 'notes.md',
    status: 'processing',
    fileSize: 42,
  }))
  return {
    args: {
      documentId,
      userId,
      folderId,
      filename: 'notes.md',
      text: 'Gravity attracts masses toward each other.',
    },
    outbound: [{
      method: 'PUT',
      urlPrefix: 'https://ci-only-r2-bucket.r2.parity.invalid/fixture.invalid_ordinary-learner/',
      bodyIncludes: 'Gravity attracts masses toward each other.',
      once: true,
      status: 200,
      headers: { etag: '"parity-r2-etag"' },
      body: '',
    }],
  }
}

async function seedIngestDocumentNoFile(t: Backend): Promise<Input> {
  const { folderId } = await ordinarySpace(t)
  const { documentId, taskId } = await t.run(async ctx => {
    const taskId = await ctx.db.insert('tasks', {
      userId,
      folderId,
      type: 'document-ingestion',
      status: 'pending',
      title: 'Ingesting missing.txt',
      progress: 'Preparing…',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const documentId = await ctx.db.insert('documents', {
      userId,
      folderId,
      filename: 'missing.txt',
      status: 'processing',
      fileSize: 0,
      sourceType: 'file',
      taskId,
    })
    return { documentId, taskId }
  })
  return {
    args: {
      documentId,
      userId,
      folderId,
      filename: 'missing.txt',
      sourceType: 'file',
      taskId,
    },
  }
}

export const workspaceAndCronsSetup = {
  'document-actions-cleanup-attempt': seedDocumentCleanupAttempt,
  'scheduled-document-actions-cleanup-attempt': seedDocumentCleanupAttempt,
  'tasks-create-internal': seedPendingTaskInternal,
  'scheduled-tasks-create-internal': seedPendingTaskInternal,
  async 'lifecycle-list-learning-voids'(t) {
    await ordinarySpace(t)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    return {
      identity: learner,
      args: { paginationOpts: { numItems: 10, cursor: null } },
    }
  },
  'calendar-events-list-by-user': seedCalendarEvents,
  'calendar-events-list-scheduled': seedCalendarEvents,
  'flashcard-rooms-create-course-scoped': seedCourseScopedFlashcardRoom,
  'scheduled-flashcard-rooms-create-course-scoped': seedCourseScopedFlashcardRoom,
  async 'flashcard-rooms-create-card'(t) {
    const { folderId } = await ordinarySpace(t)
    const roomId = await t.run(async ctx => await ctx.db.insert('flashcardRooms', {
      userId,
      folderId,
      title: 'Physics Cards',
      updatedAt: CLOCK,
      cardCount: 0,
    }))
    return {
      identity: learner,
      args: { roomId, term: 'Force', definition: 'Mass times acceleration.' },
    }
  },
  async 'flashcard-rooms-update-card'(t) {
    const { folderId } = await ordinarySpace(t)
    const cardId = await t.run(async ctx => {
      const roomId = await ctx.db.insert('flashcardRooms', {
        userId,
        folderId,
        title: 'Physics Cards',
        updatedAt: CLOCK,
        cardCount: 1,
      })
      return await ctx.db.insert('flashcardRoomCards', {
        roomId,
        userId,
        displayOrder: 0,
        term: 'Gravity',
        definition: 'Force between masses.',
      })
    })
    return {
      identity: learner,
      args: { cardId, term: 'Gravity', definition: 'Mutual attraction between masses.' },
    }
  },
  async 'flashcard-rooms-generate-cards'(t) {
    const { folderId } = await ordinarySpace(t)
    const roomId = await t.run(async ctx => await ctx.db.insert('flashcardRooms', {
      userId,
      folderId,
      title: 'Physics Cards',
      updatedAt: CLOCK,
      cardCount: 0,
    }))
    return {
      identity: learner,
      args: {
        roomId,
        origin: 'manual',
        title: 'Generated Cards',
        cards: [{ term: 'Momentum', definition: 'Mass times velocity.' }],
      },
    }
  },
  'review-items-extract-from-section': seedSectionForReviewExtraction,
  'scheduled-review-items-extract-from-section': seedSectionForReviewExtraction,
  async 'quiz-assessments-list-pending'(t) {
    const { attemptId } = await seedPendingQuizAssessment(t)
    return { identity: learner, args: { attemptId } }
  },
  async 'quiz-assessments-list-pending-shadow'(t) {
    const { attemptId } = await seedPendingQuizAssessment(t)
    return { identity: learner, args: { attemptId } }
  },
  async 'quiz-assessments-claim-shadow-batch'(t) {
    const { attemptId, assessmentId } = await seedPendingQuizAssessment(t)
    return {
      identity: learner,
      args: {
        attemptId,
        assessmentIds: [assessmentId],
        inputDigest: 'a'.repeat(64),
        claimId: 'parity-shadow-claim-01',
      },
    }
  },
  async 'quiz-assessments-claim-batch'(t) {
    const { attemptId, assessmentId } = await seedPendingQuizAssessment(t)
    return {
      identity: learner,
      args: {
        attemptId,
        assessmentIds: [assessmentId],
        inputDigest: 'b'.repeat(64),
        claimId: 'parity-claim-01',
      },
    }
  },
  async 'quiz-assessments-record-available'(t) {
    const { attemptId, assessmentId, inputDigest, claimId } = await seedClaimedQuizAssessment(t, 'primary')
    return {
      identity: learner,
      args: {
        attemptId,
        evaluatorSecret: quizAssessmentWriteSecret(),
        provider: 'laya',
        modelRevision: 'parity-v1',
        results: [{
          assessmentId,
          inputDigest,
          claimId,
          label: 'fully_correct',
          confidence: 0.95,
          probabilities: { fullyCorrect: 0.95, partiallyCorrect: 0.03, incorrect: 0.01, uncertain: 0.01 },
        }],
      },
    }
  },
  async 'quiz-assessments-record-unavailable'(t) {
    const { attemptId, assessmentId, inputDigest, claimId } = await seedClaimedQuizAssessment(t, 'primary')
    return {
      identity: learner,
      args: {
        attemptId,
        evaluatorSecret: quizAssessmentWriteSecret(),
        assessmentIds: [assessmentId],
        inputDigest,
        claimId,
        reason: 'timeout',
        retryable: false,
      },
    }
  },
  async 'quiz-assessments-record-shadow-available'(t) {
    const { attemptId, assessmentId, inputDigest, claimId } = await seedClaimedQuizAssessment(t, 'shadow')
    return {
      identity: learner,
      args: {
        attemptId,
        evaluatorSecret: quizAssessmentWriteSecret(),
        provider: 'laya',
        modelRevision: 'parity-shadow-v1',
        results: [{
          assessmentId,
          inputDigest,
          claimId,
          label: 'partially_correct',
          confidence: 0.85,
          reviewRequired: false,
          probabilities: { fullyCorrect: 0.1, partiallyCorrect: 0.85, incorrect: 0.03, uncertain: 0.02 },
        }],
      },
    }
  },
  async 'quiz-assessments-record-shadow-unavailable'(t) {
    const { attemptId, assessmentId, inputDigest, claimId } = await seedClaimedQuizAssessment(t, 'shadow')
    return {
      identity: learner,
      args: {
        attemptId,
        evaluatorSecret: quizAssessmentWriteSecret(),
        assessmentIds: [assessmentId],
        inputDigest,
        claimId,
        reason: 'timeout',
      },
    }
  },
  async 'quizzes-create-with-questions'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: {
        folderId,
        title: 'Ordinary Quiz',
        questions: [
          {
            order: 0,
            question: 'What pulls apples toward Earth?',
            type: 'free-response',
            correctAnswer: 'Gravity',
            explanation: 'Gravity attracts masses.',
            sourceDocumentId: documentId,
          },
        ],
      },
    }
  },
  'quizzes-create-course-scoped': seedCourseScopedQuiz,
  'scheduled-quizzes-create-course-scoped': seedCourseScopedQuiz,
  async 'courses-create'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: {
        title: 'Ordinary Physics Course',
        sourceType: 'folder',
        folderId,
        documentIds: [documentId],
      },
    }
  },
  async 'courses-get-calendar-sync-page'(t) {
    const { folderId } = await ordinarySpace(t)
    await ordinaryCourse(t, folderId)
    return { args: { userId, cursor: null } }
  },
  async 'course-sections-get-offline-cache-payload'(t) {
    const { folderId } = await ordinarySpace(t)
    const { sectionId } = await ordinaryCourse(t, folderId)
    return { identity: learner, args: { sectionId: sectionId as Id<'courseSections'> } }
  },
  async 'course-sections-get-offline-cache-payload-delivery'(t) {
    const { folderId } = await ordinarySpace(t)
    const { sectionId } = await ordinaryCourse(t, folderId)
    return {
      identity: learner,
      args: {
        sectionId: sectionId as Id<'courseSections'>,
        idempotencyKey: 'parity_offline_cache_delivery_01',
      },
    }
  },
  async 'documents-counts-by-folder'(t) {
    await ordinarySpace(t)
    return { identity: learner, args: {} }
  },
  async 'documents-delete-document'(t) {
    const { documentId } = await ordinarySpace(t)
    return { identity: learner, args: { id: documentId } }
  },
  async 'documents-get-teaching-scope'(t) {
    const { folderId } = await ordinarySpace(t)
    return { identity: learner, args: { folderId } }
  },
  async 'folders-set-reference-scope'(t) {
    const { folderId, documentId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: { folderId, scope: { fileIds: [documentId] } },
    }
  },
  async 'folders-delete-folder'(t) {
    const { folderId } = await ordinarySpace(t)
    return { identity: learner, args: { id: folderId } }
  },
  async 'folders-resolve-scope'(t) {
    const { folderId } = await ordinarySpace(t)
    return { identity: learner, args: { folderIds: [folderId] } }
  },
  async 'learn-v2-today-get-check-pointers'(t) {
    await ordinaryUser(t, learner)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    return { identity: learner, args: {} }
  },
  async 'cron-cleanup-terminal-tasks'(t) {
    const { folderId } = await ordinarySpace(t)
    await t.run(async ctx => {
      await ctx.db.insert('tasks', {
        userId,
        folderId,
        type: 'course-outline',
        status: 'completed',
        title: 'Old outline task',
        progress: 'Complete',
        createdAt: CLOCK - 48 * 3_600_000,
        updatedAt: CLOCK - 48 * 3_600_000,
        completedAt: CLOCK - 48 * 3_600_000,
      })
    })
    return {}
  },
  async 'cron-check-missed-calendar-sessions'(t) {
    await ordinaryUser(t, learner)
    await t.run(async ctx => {
      await ctx.db.insert('calendarConnections', {
        userId,
        provider: 'google',
        accessToken: 'fixture-access',
        refreshToken: 'fixture-refresh',
        expiresAt: CLOCK + 3_600_000,
        timezone: 'UTC',
        status: 'connected',
        connectedAt: CLOCK - 60_000,
      })
    })
    return {}
  },
  async 'cron-rescue-calendar-event-cleanup'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId } = await ordinaryCourse(t, folderId)
    await t.run(async ctx => {
      const calendarConnectionId = await ctx.db.insert('calendarConnections', {
        userId,
        provider: 'google',
        accessToken: 'fixture-access',
        refreshToken: 'fixture-refresh',
        expiresAt: CLOCK + 3_600_000,
        timezone: 'UTC',
        status: 'connected',
        connectedAt: CLOCK - 60_000,
      })
      await ctx.db.insert('calendarEventCleanupJobs', {
        userId,
        calendarConnectionId,
        calendarEventId: 'gcal-stale-cleanup-1',
        courseId,
        reason: 'sync-create',
        status: 'deleting',
        attempts: 1,
        nextAttemptAt: CLOCK - 60_000,
        leaseExpiresAt: CLOCK - 60_000,
        createdAt: CLOCK - 120_000,
        updatedAt: CLOCK - 120_000,
      })
    })
    return {}
  },
  async 'cron-purge-terminal-calendar-cleanup'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId } = await ordinaryCourse(t, folderId)
    await t.run(async ctx => {
      const calendarConnectionId = await ctx.db.insert('calendarConnections', {
        userId,
        provider: 'google',
        accessToken: 'fixture-access',
        refreshToken: 'fixture-refresh',
        expiresAt: CLOCK + 3_600_000,
        timezone: 'UTC',
        status: 'connected',
        connectedAt: CLOCK - 60_000,
      })
      await ctx.db.insert('calendarEventCleanupJobs', {
        userId,
        calendarConnectionId,
        calendarEventId: 'gcal-old-resolved-1',
        courseId,
        reason: 'sync-create',
        status: 'resolved',
        attempts: 1,
        nextAttemptAt: CLOCK - 40 * 86_400_000,
        createdAt: CLOCK - 40 * 86_400_000,
        updatedAt: CLOCK - 40 * 86_400_000,
        completedAt: CLOCK - 40 * 86_400_000,
      })
    })
    return {}
  },
  async 'cron-resume-stale-course-deletion'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId } = await ordinaryCourse(t, folderId)
    await t.run(async ctx => {
      await ctx.db.insert('courseDeletionJobs', {
        userId,
        courseId,
        status: 'active',
        phase: 'sections',
        attempts: 0,
        nextAttemptAt: CLOCK - 60_000,
        createdAt: CLOCK - 3_600_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return {}
  },
  async 'cron-cleanup-rate-limits'(t) {
    await ordinaryUser(t, learner)
    await t.run(async ctx => {
      await ctx.db.insert('rateLimitBuckets', {
        key: `${userId}:calendar.disconnect`,
        userId,
        route: 'calendar.disconnect',
        count: 1,
        windowStartedAt: CLOCK - 120_000,
        expiresAt: CLOCK - 60_000,
      })
    })
    return {}
  },
  async 'cron-cleanup-undispatched-searches'(t) {
    const graph = await ordinaryCanvasGraph(t, userId)
    await t.run(async ctx => {
      const ownerScope = searchScopeHash(`owner:${userId}`)
      const voidScope = searchScopeHash(`void:${String(graph.learningVoidId)}`)
      const insertBucket = async (
        owner: string,
        scopeKind: 'product_month' | 'product_day' | 'user_day' | 'learning_void_broad',
        scopeKey: string,
        periodKey: string,
        limit: number,
      ) =>
        await ctx.db.insert('searchQuotaBuckets', {
          userId: owner,
          ...(scopeKind === 'learning_void_broad' ? { learningVoidId: graph.learningVoidId } : {}),
          provider: 'tavily_free',
          scopeKind,
          scopeKey,
          periodKey,
          limit,
          reservedCredits: 1,
          consumedCredits: 0,
          revision: 1,
          reconciliationStatus: 'matched',
          createdAt: CLOCK - 120_000,
          updatedAt: CLOCK - 120_000,
        })
      const productMonthBucketId = await insertBucket('__learn_v2_search_product__', 'product_month', 'global', '2026-10', 800)
      const productDayBucketId = await insertBucket('__learn_v2_search_product__', 'product_day', 'global', '2026-10-01', 25)
      const userDayBucketId = await insertBucket(userId, 'user_day', ownerScope, '2026-10-01', 4)
      const learningVoidBucketId = await insertBucket(userId, 'learning_void_broad', voidScope, 'lifetime', 2)
      await ctx.db.insert('searchReservations', {
        userId,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 3,
        voidScopeKey: voidScope,
        provider: 'tavily_free',
        searchClass: 'broad',
        status: 'reserved',
        dispatchState: 'not_started',
        reconciliationRequired: false,
        productMonthBucketId,
        productDayBucketId,
        userDayBucketId,
        learningVoidBucketId,
        productMonthPeriodKey: '2026-10',
        productDayPeriodKey: '2026-10-01',
        userDayPeriodKey: '2026-10-01',
        learningVoidPeriodKey: 'lifetime',
        expectedCredits: 1,
        executionTokenHash: `sha256:${'c'.repeat(64)}`,
        revision: 1,
        createdAt: CLOCK - 120_000,
        updatedAt: CLOCK - 120_000,
        expiresAt: CLOCK - 60_000,
      })
    })
    return {}
  },
  async 'folders-list-all'(t) {
    await ordinarySpace(t)
    return { identity: learner, args: {} }
  },
  async 'folders-list-top-level'(t) {
    await ordinarySpace(t)
    return { identity: learner, args: {} }
  },
  async 'conversations-list-recent'(t) {
    const { folderId } = await ordinarySpace(t)
    await t.withIdentity(learner).mutation(api.conversations.createConversation, {
      folderId,
      title: 'Ordinary conversation',
    })
    return { identity: learner, args: {} }
  },
  async 'learn-v2-journey-list-hub'(t) {
    await ordinaryUser(t, learner)
    await ordinaryCanvasGraph(t, userId)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    return { identity: learner, args: {} }
  },
  async 'review-items-get-backlog-count'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId, sectionId } = await ordinaryCourse(t, folderId)
    await t.run(async ctx => {
      await ctx.db.insert('reviewItems', {
        userId,
        courseId,
        sectionId,
        prompt: 'What pulls apples toward Earth?',
        answer: 'Gravity',
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-10-01',
        flagged: false,
        createdAt: CLOCK - 86_400_000,
      })
    })
    return { identity: learner, args: {} }
  },
  async 'learn-v2-today-get-today'(t) {
    await ordinaryUser(t, learner)
    await ordinaryCanvasGraph(t, userId)
    await t.run(async ctx => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
      if (!user) throw new Error('Ordinary user missing')
      await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
    })
    return { identity: learner, args: {} }
  },
  async 'cron-recover-expired-blueprint-jobs'(t) {
    const graph = await ordinaryCanvasGraph(t, userId)
    await t.run(async ctx => {
      await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        type: 'blueprint_generation',
        status: 'leased',
        revision: 1,
        idempotencyKey: 'parity_expired_blueprint_job_01',
        leaseToken: 'parity-blueprint-lease',
        leaseExpiresAt: CLOCK - 60_000,
        attempts: 1,
        createdAt: CLOCK - 120_000,
        updatedAt: CLOCK - 120_000,
      })
    })
    return {}
  },
  // Remaining tasks
  async 'tasks-list-by-folder'(t) {
    const { folderId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { identity: learner, args: { folderId } }
  },
  async 'tasks-get'(t) {
    const { taskId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { identity: learner, args: { taskId } }
  },
  async 'tasks-cancel'(t) {
    const { taskId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { identity: learner, args: { taskId } }
  },
  async 'tasks-fail-audio-overview-generation'(t) {
    const { taskId } = await ordinaryAudioFixture(t, {
      jobStatus: 'running',
      jobStage: 'preparing',
      taskStatus: 'running',
    })
    return { identity: learner, args: { taskId, error: 'Synthetic audio task failure' } }
  },
  // Remaining messages
  async 'messages-replay-by-conversation'(t) {
    const { folderId } = await ordinarySpace(t)
    const conversationId = await t.run(async ctx => {
      const id = await ctx.db.insert('conversations', {
        userId,
        folderId,
        title: 'Ordinary replay conversation',
      })
      await ctx.db.insert('messages', {
        conversationId: id,
        userId,
        role: 'assistant',
        content: 'Gravity attracts masses together.',
      })
      return id
    })
    return {
      identity: learner,
      args: { conversationId, idempotencyKey: 'parity_replay_convo_01' },
    }
  },
  // Remaining courses & courseSections
  async 'courses-list-by-user'(t) {
    const { folderId } = await ordinarySpace(t)
    await ordinaryCourse(t, folderId)
    return { identity: learner, args: {} }
  },
  async 'courses-list-by-user-delivery'(t) {
    const { folderId } = await ordinarySpace(t)
    await ordinaryCourse(t, folderId)
    return { args: { idempotencyKey: 'parity_courses_list_del_01' } }
  },
  async 'courses-start-course'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId, sectionId } = await ordinaryCourse(t, folderId)
    await t.run(ctx => ctx.db.patch(sectionId, { status: 'locked' }))
    return { identity: learner, args: { courseId } }
  },
  async 'course-sections-complete-section'(t) {
    const { folderId } = await ordinarySpace(t)
    const { sectionId } = await ordinaryCourse(t, folderId)
    await t.run(ctx => ctx.db.patch(sectionId, { status: 'ready' }))
    return {
      identity: learner,
      args: { sectionId, practiceScore: 90, quizCorrect: 4, quizTotal: 5 },
    }
  },
  async 'course-sections-trigger-prefetch'(t) {
    const { folderId } = await ordinarySpace(t)
    const { courseId, sectionIds } = await ordinaryCourse(t, folderId, userId, 2)
    await t.run(ctx => ctx.db.patch(sectionIds[1]!, { status: 'locked', contentBlocks: [] }))
    return { identity: learner, args: { courseId, currentOrder: 0 } }
  },
  // Remaining reviewItems
  async 'review-items-list-due-for-user'(t) {
    await seedDueReviewItem(t)
    return { identity: learner, args: {} }
  },
  async 'review-items-list-due-for-user-delivery'(t) {
    await seedDueReviewItem(t)
    return { args: { idempotencyKey: 'parity_review_due_del_01' } }
  },
  async 'review-items-list-due-with-context'(t) {
    await seedDueReviewItem(t)
    return { identity: learner, args: { mode: 'full' } }
  },
  async 'review-items-list-due-with-context-delivery'(t) {
    await seedDueReviewItem(t)
    return { args: { mode: 'full', idempotencyKey: 'parity_review_ctx_del_01' } }
  },
  // Remaining documents, documentImports, documentActions
  async 'documents-create-document'(t) {
    const { folderId } = await ordinarySpace(t)
    const fileId = await t.run(ctx => ctx.storage.store(new Blob(['Ordinary notes'], { type: 'text/plain' })))
    return {
      identity: learner,
      args: { folderId, filename: 'uploaded.txt', fileId, fileSize: 14 },
    }
  },
  async 'documents-create-document-from-source'(t) {
    const { folderId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: {
        folderId,
        filename: 'YouTube - parityvideo1',
        sourceType: 'youtube',
        sourceUrl: 'https://youtube.com/watch?v=parityvideo1',
      },
    }
  },
  async 'documents-create-document-from-text'(t) {
    const { folderId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: { folderId, filename: 'pasted.md', text: 'Ordinary pasted notes about gravity.' },
    }
  },
  'documents-remove-failed-document': seedFailedDocumentRemoval,
  'scheduled-documents-remove-failed-document': seedFailedDocumentRemoval,
  async 'document-imports-import-from-url'(t) {
    const { folderId } = await ordinarySpace(t)
    return {
      identity: learner,
      args: { folderId, url: 'https://youtube.com/watch?v=parityvideo1' },
    }
  },
  'document-actions-ingest-document': seedIngestDocumentNoFile,
  'scheduled-document-actions-ingest-document': seedIngestDocumentNoFile,
  'document-actions-ingest-text': seedIngestText,
  'scheduled-document-actions-ingest-text': seedIngestText,
  async 'cron-resume-stale-folder-deletion'(t) {
    const { folderId } = await ordinarySpace(t)
    await t.run(async ctx => {
      await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: folderId,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: 1,
        deletedDocuments: 0,
        createdAt: CLOCK - 3_600_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return {}
  },
  async 'folders-resume-stale-folder-deletion-jobs'(t) {
    const { folderId } = await ordinarySpace(t)
    await t.run(async ctx => {
      await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: folderId,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: 1,
        deletedDocuments: 0,
        createdAt: CLOCK - 3_600_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return { args: {} }
  },
  async 'scheduled-folders-resume-stale-folder-deletion-jobs'(t) {
    const { folderId } = await ordinarySpace(t)
    await t.run(async ctx => {
      await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: folderId,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: 1,
        deletedDocuments: 0,
        createdAt: CLOCK - 3_600_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return { args: {} }
  },
  async 'folders-run-folder-deletion-batch'(t) {
    const { folderId } = await ordinarySpace(t)
    const jobId = await t.run(async ctx => {
      await ctx.db.delete(folderId)
      const id = await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: folderId,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: 1,
        deletedDocuments: 0,
        createdAt: CLOCK - 60_000,
        updatedAt: CLOCK - 60_000,
      })
      await ctx.db.insert('folderDeletionQueue', {
        jobId: id,
        userId,
        folderId,
        stage: 'discover',
        updatedAt: CLOCK - 60_000,
      })
      return id
    })
    return { args: { jobId, generation: 1 } }
  },
  async 'scheduled-folders-run-folder-deletion-batch'(t) {
    const { folderId } = await ordinarySpace(t)
    const jobId = await t.run(async ctx => {
      await ctx.db.delete(folderId)
      const id = await ctx.db.insert('folderDeletionJobs', {
        userId,
        rootFolderId: folderId,
        status: 'active',
        generation: 1,
        reportRevokedAt: null,
        anyCleanupEnqueued: false,
        deletedFolders: 1,
        deletedDocuments: 0,
        createdAt: CLOCK - 60_000,
        updatedAt: CLOCK - 60_000,
      })
      await ctx.db.insert('folderDeletionQueue', {
        jobId: id,
        userId,
        folderId,
        stage: 'discover',
        updatedAt: CLOCK - 60_000,
      })
      return id
    })
    return { args: { jobId, generation: 1 } }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
