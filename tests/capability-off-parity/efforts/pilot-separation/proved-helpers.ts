import { v } from 'convex/values'
import { api } from '../../../../convex/_generated/api'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import { teachingReadScope } from '../../../../convex/lib/learnV2TeachingReadScope'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedModule } from '../../proved'
import { ordinaryAudioFixture } from './audio'
import { missingId, ordinaryCanvasGraph, ordinaryCourse, ordinarySpace } from './fixtures'

const IDENTITY = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|proved-helper' }
const USER_ID = IDENTITY.tokenIdentifier
const SIGNED_IN = async () => ({ identity: IDENTITY })

async function seedHelperSpace(t: Backend) {
  const space = await ordinarySpace(t, USER_ID, IDENTITY)
  return {
    identity: IDENTITY,
    args: {
      folderId: String(space.folderId),
      learningVoidId: String(space.learningVoidId),
      documentId: String(space.documentId),
    },
  }
}

async function seedCanvas(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: USER_ID,
      name: 'Ordinary learner',
      email: 'proved-helper@fixture.invalid',
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    })
  })
  const graph = await ordinaryCanvasGraph(t, USER_ID)
  return {
    identity: IDENTITY,
    args: {
      folderId: String(graph.folderId),
      learningVoidId: String(graph.learningVoidId),
      blueprintRevisionId: String(graph.blueprintRevisionId),
      objectiveId: String(graph.objectiveId),
      studyPlanRevisionId: String(graph.studyPlanRevisionId),
      studySessionId: String(graph.studySessionId),
      sessionContentId: String(graph.sessionContentId),
      sourceSnapshotId: String(graph.sourceSnapshotId),
    },
  }
}

async function seedOrdinaryThread(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: USER_ID,
      name: 'Ordinary learner',
      email: 'proved-helper@fixture.invalid',
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    })
  })
  const graph = await ordinaryCanvasGraph(t, USER_ID)
  const attached = await t.withIdentity(IDENTITY).mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    idempotencyKey: 'proved_attach_canvas_01',
  })
  if (attached.kind !== 'attached') throw new Error('Expected ordinary Canvas attachment')
  const { documentId, activityDocId } = await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId: USER_ID,
      folderId: graph.folderId,
      filename: 'notes.txt',
      status: 'success',
      fileSize: 12,
    })
    const activity = await ctx.db
      .query('learningThreadActivities')
      .withIndex('by_userId_and_threadId_and_boundaryOrdinal', q => q.eq('userId', USER_ID).eq('threadId', attached.threadId))
      .first()
    if (!activity) throw new Error('Expected ordinary thread activity document')
    return { documentId, activityDocId: activity._id }
  })
  return {
    identity: IDENTITY,
    args: {
      folderId: String(graph.folderId),
      documentId: String(documentId),
      threadId: String(attached.threadId),
      activityId: String(activityDocId),
    },
  }
}

async function seedOrdinaryMessage(t: Backend) {
  const space = await ordinarySpace(t, USER_ID, IDENTITY)
  const messageId = await t.run(async (ctx) => {
    const conversationId = await ctx.db.insert('conversations', {
      userId: USER_ID,
      folderId: space.folderId,
      title: 'Ordinary chat',
    })
    return await ctx.db.insert('messages', {
      conversationId,
      userId: USER_ID,
      role: 'assistant',
      content: 'Gravity pulls masses together.',
    })
  })
  return {
    identity: IDENTITY,
    args: {
      folderId: String(space.folderId),
      documentId: String(space.documentId),
      messageId: String(messageId),
    },
  }
}

async function seedAssessmentLineageFixtures(t: Backend) {
  const space = await ordinarySpace(t, USER_ID, IDENTITY)
  const { courseId, sectionId } = await ordinaryCourse(t, space.folderId, USER_ID, 1)
  const ids = await t.run(async (ctx) => {
    const quizId = await ctx.db.insert('quizzes', {
      userId: USER_ID,
      folderId: space.folderId,
      title: 'Ordinary Quiz',
      status: 'ready',
      questionCount: 0,
    })
    const roomId = await ctx.db.insert('flashcardRooms', {
      userId: USER_ID,
      folderId: space.folderId,
      title: 'Ordinary Room',
      updatedAt: CLOCK,
    })
    const audioRoomId = await ctx.db.insert('audioOverviewRooms', {
      userId: USER_ID,
      folderId: space.folderId,
      title: 'Ordinary Audio Room',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const taskId = await ctx.db.insert('tasks', {
      userId: USER_ID,
      folderId: space.folderId,
      type: 'audio-overview-generation',
      title: 'Ordinary Audio Task',
      status: 'pending',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const jobId = await ctx.db.insert('audioOverviewJobs', {
      userId: USER_ID,
      folderId: space.folderId,
      taskId,
      idempotencyKey: 'proved_audio_job_01',
      capabilityHash: 'a'.repeat(64),
      status: 'accepted',
      stage: 'accepted',
      completedTurns: 0,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const audioFileId = await ctx.storage.store(new Blob([new Uint8Array([82, 73, 70, 70])], { type: 'audio/wav' }))
    const overviewId = await ctx.db.insert('audioOverviews', {
      userId: USER_ID,
      folderId: space.folderId,
      roomId: audioRoomId,
      title: 'Ordinary Overview',
      taskId,
      status: 'ready',
      sourceDocumentIds: [space.documentId],
      turns: [{ speaker: 'host_a', text: 'Mass attracts mass.', audioFileId, durationMs: 1_000 }],
      voiceProfile: { hostA: 'asteria', hostB: 'orion' },
      totalDurationMs: 1_000,
    })
    const interjectionId = await ctx.db.insert('audioOverviewInterjections', {
      userId: USER_ID,
      audioOverviewId: overviewId,
      insertedAfterTurnIndex: 0,
      question: 'Why does gravity pull masses?',
      answerTurns: [{ speaker: 'host_a', text: 'Mass attracts mass.', audioFileId, durationMs: 500 }],
    })
    return { quizId, roomId, jobId, overviewId, interjectionId }
  })
  return {
    identity: IDENTITY,
    args: {
      folderId: String(space.folderId),
      documentId: String(space.documentId),
      courseId: String(courseId),
      sectionId: String(sectionId),
      quizId: String(ids.quizId),
      roomId: String(ids.roomId),
      jobId: String(ids.jobId),
      overviewId: String(ids.overviewId),
      interjectionId: String(ids.interjectionId),
    },
  }
}

export const helperProvedModules: ProvedModule[] = [
  {
    module: 'convex/lib/learnV2TeachingReadScope.ts',
    cases: [
      {
        id: 'teaching-read-scope-folder',
        export: 'teachingReadScope',
        kind: 'query',
        setup: seedHelperSpace,
        args: { folderId: v.id('folders'), learningVoidId: v.id('learningVoids'), documentId: v.id('documents') },
        handler: async (
          ctx: QueryCtx,
          args: { folderId: Id<'folders'> },
          target: typeof teachingReadScope,
        ) => await target(ctx, USER_ID, [{ kind: 'folder', id: args.folderId }]),
      },
      {
        id: 'teaching-read-scope-session-content',
        export: 'teachingReadScope',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sessionContentId: Id<'sessionContent'> },
          target: typeof teachingReadScope,
        ) => await target(ctx, USER_ID, [{ kind: 'session_content', id: args.sessionContentId }]),
      },
      {
        id: 'teaching-read-scope-missing-share',
        export: 'teachingReadScope',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: typeof teachingReadScope) =>
          await target(ctx, USER_ID, [{ kind: 'share', token: 'missing-share-token' }]),
      },
      {
        id: 'is-current-teaching-read-scope',
        export: 'isCurrentTeachingReadScope',
        kind: 'query',
        setup: seedHelperSpace,
        args: { folderId: v.id('folders'), learningVoidId: v.id('learningVoids'), documentId: v.id('documents') },
        handler: async (
          ctx: QueryCtx,
          args: { folderId: Id<'folders'> },
          target: (scope: Awaited<ReturnType<typeof teachingReadScope>>) => boolean,
        ) => {
          const scope = await teachingReadScope(ctx, USER_ID, [{ kind: 'folder', id: args.folderId }])
          return { nullScope: target(null), freshScope: target(scope) }
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2BlueprintAuthority.ts',
    cases: [
      {
        id: 'require-active-blueprint-valid',
        export: 'requireActiveBlueprint',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'>, blueprintRevisionId: Id<'learnBlueprintRevisions'> },
          target: (ctx: QueryCtx, userId: string, lv: Doc<'learningVoids'>, expected?: Id<'learnBlueprintRevisions'>) => Promise<Doc<'learnBlueprintRevisions'>>,
        ) => {
          const lv = await ctx.db.get(args.learningVoidId)
          if (!lv) throw new Error('Missing learning void')
          const bp = await target(ctx, USER_ID, lv, args.blueprintRevisionId)
          return { _id: bp._id, status: bp.status }
        },
      },
      {
        id: 'require-active-blueprint-stale',
        export: 'requireActiveBlueprint',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, userId: string, lv: Doc<'learningVoids'>, expected?: Id<'learnBlueprintRevisions'>) => Promise<Doc<'learnBlueprintRevisions'>>,
        ) => {
          const lv = await ctx.db.get(args.learningVoidId)
          if (!lv) throw new Error('Missing learning void')
          return await target(ctx, USER_ID, lv, missingId('learnBlueprintRevisions') as Id<'learnBlueprintRevisions'>)
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ReplayAccess.ts',
    cases: [
      {
        id: 'message-replay-access-ordinary',
        export: 'messageReplayAccess',
        kind: 'query',
        setup: seedOrdinaryMessage,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), messageId: v.id('messages') },
        handler: async (
          ctx: QueryCtx,
          args: { messageId: Id<'messages'> },
          target: (ctx: QueryCtx, userId: string, row: Doc<'messages'>) => Promise<unknown>,
        ) => {
          const row = await ctx.db.get(args.messageId)
          if (!row) throw new Error('Missing message')
          return await target(ctx, USER_ID, row)
        },
      },
      {
        id: 'export-retained-message-ordinary',
        export: 'exportRetainedMessage',
        kind: 'query',
        setup: seedOrdinaryMessage,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), messageId: v.id('messages') },
        handler: async (
          ctx: QueryCtx,
          args: { messageId: Id<'messages'> },
          target: (ctx: QueryCtx, userId: string, row: Doc<'messages'>) => Promise<unknown>,
        ) => {
          const row = await ctx.db.get(args.messageId)
          if (!row) throw new Error('Missing message')
          return await target(ctx, USER_ID, row)
        },
      },
      {
        id: 'current-message-source-access-ordinary',
        export: 'currentMessageSourceAccess',
        kind: 'query',
        setup: seedOrdinaryMessage,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), messageId: v.id('messages') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, userId: string, refs: Array<{ kind: 'document', id: Id<'documents'> } | { kind: 'folder', id: Id<'folders'> }> | null) => Promise<boolean>,
        ) => ({
          empty: await target(ctx, USER_ID, []),
          ordinary: await target(ctx, USER_ID, [{ kind: 'folder', id: args.folderId }, { kind: 'document', id: args.documentId }]),
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ResponsePrivacy.ts',
    cases: [
      {
        id: 'canonical-privacy-json',
        export: 'canonicalPrivacyJson',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (value: unknown) => string) => target({ b: 2, a: 1 }),
      },
      {
        id: 'privacy-digest',
        export: 'privacyDigest',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (value: unknown) => Promise<string>) => await target(['ordinary', 1]),
      },
      {
        id: 'digest-legacy-fingerprint',
        export: 'digestLegacyFingerprint',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (value: string) => Promise<string>) => await target('ordinary-key'),
      },
      {
        id: 'matches-legacy-fingerprint',
        export: 'matchesLegacyFingerprint',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (stored: string | undefined, request: string) => Promise<boolean>) => ({
          empty: await target(undefined, 'ordinary-key'),
          same: await target('ordinary-key', 'ordinary-key'),
        }),
      },
      {
        id: 'live-response-aggregate-ordinary',
        export: 'liveResponseAggregate',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, userId: string, row: { scopeKind: 'v2', learningVoidId: Id<'learningVoids'> }) => Promise<boolean>,
        ) => await target(ctx, USER_ID, { scopeKind: 'v2', learningVoidId: args.learningVoidId }),
      },
      {
        id: 'thread-source-available-ordinary',
        export: 'threadSourceAvailable',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: QueryCtx, userId: string, thread: Doc<'learningThreads'>) => Promise<boolean>,
        ) => {
          const thread = await ctx.db.get(args.threadId)
          if (!thread) throw new Error('Missing thread')
          return await target(ctx, USER_ID, thread)
        },
      },
      {
        id: 'source-body-available-ordinary',
        export: 'sourceBodyAvailable',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sourceSnapshotId: Id<'learnSourceSnapshots'> },
          target: (ctx: QueryCtx, userId: string, id: Id<'learnSourceSnapshots'>) => Promise<boolean>,
        ) => await target(ctx, USER_ID, args.sourceSnapshotId),
      },
      {
        id: 'retained-source-excerpt-ordinary',
        export: 'retainedSourceExcerpt',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sourceSnapshotId: Id<'learnSourceSnapshots'> },
          target: (ctx: QueryCtx, userId: string, id: Id<'learnSourceSnapshots'>) => Promise<unknown>,
        ) => await target(ctx, USER_ID, args.sourceSnapshotId),
      },
      {
        id: 'retained-plan-cache',
        export: 'retainedPlanCache',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (value: string | undefined, kind: 'input' | 'result') => unknown) =>
          target(undefined, 'input'),
      },
      {
        id: 'private-fields',
        export: 'privateFields',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (row: Record<string, unknown>, names: readonly string[]) => unknown) =>
          target({ _id: '1', _creationTime: CLOCK, keep: true, secret: 'x' }, ['secret']),
      },
      {
        id: 'legacy-source-ids',
        export: 'legacySourceIds',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, json: string | undefined) => unknown) =>
          target(ctx, undefined),
      },
      {
        id: 'activity-response-available-ordinary',
        export: 'activityResponseAvailable',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { activityId: Id<'learningThreadActivities'> },
          target: (ctx: QueryCtx, userId: string, activity: Doc<'learningThreadActivities'>) => Promise<boolean>,
        ) => {
          const activity = await ctx.db.get(args.activityId)
          if (!activity) throw new Error('Missing activity')
          return await target(ctx, USER_ID, activity)
        },
      },
      {
        id: 'activity-response-targets-ordinary',
        export: 'activityResponseTargets',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { activityId: Id<'learningThreadActivities'> },
          target: (ctx: QueryCtx, userId: string, activity: Doc<'learningThreadActivities'>) => Promise<unknown>,
        ) => {
          const activity = await ctx.db.get(args.activityId)
          if (!activity) throw new Error('Missing activity')
          return await target(ctx, USER_ID, activity)
        },
      },
      {
        id: 'legacy-response-available-ordinary',
        export: 'legacyResponseAvailable',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { objectiveId: Id<'learnObjectives'> },
          target: (ctx: QueryCtx, userId: string, attempt: Doc<'masteryAttempts'>) => Promise<boolean>,
        ) => await target(ctx, USER_ID, {
          _id: missingId('masteryAttempts') as Id<'masteryAttempts'>,
          _creationTime: CLOCK,
          userId: USER_ID,
          objectiveId: args.objectiveId,
          attemptedAt: CLOCK,
        }),
      },
      {
        id: 'retained-response-payload-ordinary',
        export: 'retainedResponsePayload',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'>, blueprintRevisionId: Id<'learnBlueprintRevisions'>, objectiveId: Id<'learnObjectives'> },
          target: (ctx: QueryCtx, userId: string, response: unknown) => Promise<unknown>,
        ) => await target(ctx, USER_ID, {
          _id: missingId('learnResponses') as Id<'learnResponses'>,
          _creationTime: CLOCK,
          userId: USER_ID,
          scopeKind: 'v2',
          learningVoidId: args.learningVoidId,
          blueprintRevisionId: args.blueprintRevisionId,
          objectiveId: args.objectiveId,
          acceptedAt: CLOCK,
          flow: 'session_application',
        }),
      },
      {
        id: 'response-activity-within-bound',
        export: 'responseActivityWithinBound',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'>, blueprintRevisionId: Id<'learnBlueprintRevisions'>, objectiveId: Id<'learnObjectives'> },
          target: (ctx: QueryCtx, userId: string, response: unknown) => Promise<boolean>,
        ) => await target(ctx, USER_ID, {
          _id: missingId('learnResponses') as Id<'learnResponses'>,
          _creationTime: CLOCK,
          userId: USER_ID,
          scopeKind: 'v2',
          learningVoidId: args.learningVoidId,
          blueprintRevisionId: args.blueprintRevisionId,
          objectiveId: args.objectiveId,
          acceptedAt: CLOCK,
          flow: 'session_application',
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnAdaptiveEvents.ts',
    cases: [
      {
        id: 'dedupe-hash',
        export: 'learnActivityEventDedupeHash',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (input: { userId: string, threadId: Id<'learningThreads'>, eventVersion: string, semanticKey: string }) => Promise<string>) =>
          await target({
            userId: USER_ID,
            threadId: missingId('learningThreads') as Id<'learningThreads'>,
            eventVersion: 'thread_drafted.v1',
            semanticKey: 'draft:1',
          }),
      },
      {
        id: 'write-activity-event-ordinary',
        export: 'writeLearnActivityEvent',
        kind: 'mutation',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: MutationCtx,
          args: { threadId: Id<'learningThreads'>, activityId: Id<'learningThreadActivities'> },
          target: (ctx: MutationCtx, input: unknown) => Promise<unknown>,
        ) => await target(ctx, {
          userId: USER_ID,
          threadId: args.threadId,
          activityId: args.activityId,
          eventType: 'thread_drafted',
          eventVersion: 'thread_drafted.v1',
          occurredAt: CLOCK,
          sourceVersion: 'learn-adaptive.v1',
          contractVersion: 'learn-adaptive.v1',
          semanticKey: 'proved-draft:1',
          metadata: { planRevision: 1 },
        }),
      },
      {
        id: 'write-measurement-event-missing-authority',
        export: 'writeLearnMeasurementEvent',
        kind: 'mutation',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: MutationCtx,
          args: { learningVoidId: Id<'learningVoids'>, blueprintRevisionId: Id<'learnBlueprintRevisions'>, objectiveId: Id<'learnObjectives'> },
          target: (ctx: MutationCtx, userId: string, input: unknown) => Promise<unknown>,
        ) => await target(ctx, USER_ID, {
          taxonomyVersion: 'learn-v2.measurement-events.v1',
          eventType: 'delayed_check_eligible',
          eventVersion: 'delayed_check_eligible.v1',
          occurredAt: CLOCK,
          learningVoidId: args.learningVoidId,
          blueprintRevisionId: args.blueprintRevisionId,
          objectiveId: args.objectiveId,
          assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
          sourceVersion: 'learn-v2.v1',
          contractVersion: 'learn-v2.v1',
          metadata: {},
        }),
      },
      {
        id: 'find-current-adaptive-activity-for-session',
        export: 'findCurrentAdaptiveActivityForSessionContent',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { studySessionId: Id<'studySessions'>, sessionContentId: Id<'sessionContent'> },
          target: (ctx: QueryCtx, userId: string, studySessionId: Id<'studySessions'>, sessionContentId: Id<'sessionContent'>) => Promise<unknown>,
        ) => await target(ctx, USER_ID, args.studySessionId, args.sessionContentId),
      },
      {
        id: 'has-learn-activity-event',
        export: 'hasLearnActivityEvent',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: QueryCtx, input: { userId: string, threadId: Id<'learningThreads'>, eventVersion: string, semanticKey: string }) => Promise<boolean>,
        ) => await target(ctx, { userId: USER_ID, threadId: args.threadId, eventVersion: 'thread_drafted.v1', semanticKey: 'absent' }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PublicAccess.ts',
    cases: [
      {
        id: 'require-owned-response-target-missing',
        export: 'requireOwnedResponseTarget',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, req: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }) => Promise<unknown>,
        ) => await target(ctx, USER_ID, { assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> }),
      },
      {
        id: 'require-owned-submission-missing',
        export: 'requireOwnedSubmission',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, submissionId: Id<'learnResponses'>) => Promise<unknown>,
        ) => await target(ctx, missingId('learnResponses') as Id<'learnResponses'>),
      },
      {
        id: 'require-owned-report-grant-missing',
        export: 'requireOwnedReportGrant',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, grantId: Id<'learnMeasurementReportViewerGrants'>) => Promise<unknown>,
        ) => await target(ctx, missingId('learnMeasurementReportViewerGrants') as Id<'learnMeasurementReportViewerGrants'>),
      },
      {
        id: 'require-owned-report-missing',
        export: 'requireOwnedReport',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, reportRunId: Id<'learnMeasurementReportRuns'>) => Promise<unknown>,
        ) => await target(ctx, missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2AssessmentLineage.ts',
    extraRead: { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' },
    cases: [
      { id: 'teaching-source-pins-validator', export: 'teachingSourcePinsValidator' },
      {
        id: 'teaching-publication',
        export: 'teachingPublication',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => unknown) => Boolean(target(ctx)),
      },
      {
        id: 'teaching-unavailable',
        export: 'teachingUnavailable',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: () => never) => target(),
      },
      {
        id: 'assert-teaching-inputs',
        export: 'assertTeachingInputs',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'> },
          target: (ctx: QueryCtx, userId: string, artifacts: Array<{ kind: 'document', id: Id<'documents'> }>) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, [{ kind: 'document', id: args.documentId }])
          return true
        },
      },
      {
        id: 'teaching-documents',
        export: 'teachingDocuments',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'> },
          target: (ctx: QueryCtx, userId: string, ids: readonly string[]) => Promise<Doc<'documents'>[]>,
        ) => await target(ctx, USER_ID, [String(args.documentId)]),
      },
      {
        id: 'publish-teaching',
        export: 'publishTeaching',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, artifacts: unknown[]) => Promise<void>) => {
          await target(ctx, USER_ID, [])
          return true
        },
      },
      {
        id: 'assert-quiz-teaching',
        export: 'assertQuizTeaching',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { quizId: Id<'quizzes'> },
          target: (ctx: QueryCtx, userId: string, quizId: Id<'quizzes'>) => Promise<unknown[]>,
        ) => (await target(ctx, USER_ID, args.quizId)).length,
      },
      {
        id: 'assert-section-teaching',
        export: 'assertSectionTeaching',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sectionId: Id<'courseSections'> },
          target: (ctx: QueryCtx, section: Doc<'courseSections'>) => Promise<void>,
        ) => {
          const section = await ctx.db.get(args.sectionId)
          if (!section) throw new Error('Missing section')
          await target(ctx, section)
          return true
        },
      },
      {
        id: 'assert-room-teaching',
        export: 'assertRoomTeaching',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { roomId: Id<'flashcardRooms'> },
          target: (ctx: QueryCtx, userId: string, roomId: Id<'flashcardRooms'>) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, args.roomId)
          return true
        },
      },
      {
        id: 'publish-sections',
        export: 'publishSections',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, sections: Doc<'courseSections'>[]) => Promise<void>) => {
          await target(ctx, USER_ID, [])
          return true
        },
      },
      {
        id: 'publish-course-sections',
        export: 'publishCourseSections',
        kind: 'mutation',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: MutationCtx,
          args: { courseId: Id<'courses'> },
          target: (ctx: MutationCtx, userId: string, courseId: Id<'courses'>) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, args.courseId)
          return true
        },
      },
      {
        id: 'publish-containing-sections',
        export: 'publishContainingSections',
        kind: 'mutation',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: MutationCtx,
          args: { quizId: Id<'quizzes'> },
          target: (ctx: MutationCtx, userId: string, entityId: string) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, String(args.quizId))
          return true
        },
      },
      {
        id: 'assert-audio-teaching',
        export: 'assertAudioTeaching',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { overviewId: Id<'audioOverviews'> },
          target: (ctx: QueryCtx, overview: Doc<'audioOverviews'>) => Promise<void>,
        ) => {
          const overview = await ctx.db.get(args.overviewId)
          if (!overview) throw new Error('Missing overview')
          await target(ctx, overview)
          return true
        },
      },
      {
        id: 'assert-audio-job-sources',
        export: 'assertAudioJobSources',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { jobId: Id<'audioOverviewJobs'> },
          target: (ctx: QueryCtx, job: Doc<'audioOverviewJobs'>) => Promise<void>,
        ) => {
          const job = await ctx.db.get(args.jobId)
          if (!job) throw new Error('Missing job')
          await target(ctx, job)
          return true
        },
      },
      {
        id: 'assert-block-inputs',
        export: 'assertBlockInputs',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { quizId: Id<'quizzes'> },
          target: (ctx: QueryCtx, userId: string, blocks: Doc<'courseSections'>['contentBlocks']) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, [{ type: 'quiz', order: 0, entityId: String(args.quizId), entityType: 'quiz' }])
          return true
        },
      },
      {
        id: 'card-copy-origins',
        export: 'cardCopyOrigins',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string) => Promise<unknown[]>) =>
          await target(ctx, USER_ID),
      },
      {
        id: 'publish-card-room',
        export: 'publishCardRoom',
        kind: 'mutation',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: MutationCtx,
          args: { roomId: Id<'flashcardRooms'> },
          target: (ctx: MutationCtx, userId: string, roomId: Id<'flashcardRooms'>) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, args.roomId)
          return true
        },
      },
      {
        id: 'admit-teaching-source-pins',
        export: 'admitTeachingSourcePins',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'> },
          target: (ctx: QueryCtx, userId: string, pins: Array<{ documentId: Id<'documents'> }>) => Promise<unknown[]>,
        ) => await target(ctx, USER_ID, [{ documentId: args.documentId }]),
      },
      {
        id: 'assert-interjection-teaching',
        export: 'assertInterjectionTeaching',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { interjectionId: Id<'audioOverviewInterjections'> },
          target: (ctx: QueryCtx, userId: string, interjection: Doc<'audioOverviewInterjections'>) => Promise<void>,
        ) => {
          const interjection = await ctx.db.get(args.interjectionId)
          if (!interjection) throw new Error('Missing interjection')
          await target(ctx, USER_ID, interjection)
          return true
        },
      },
      {
        id: 'interjection-answer-available',
        export: 'interjectionAnswerAvailable',
        kind: 'query',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { interjectionId: Id<'audioOverviewInterjections'> },
          target: (ctx: QueryCtx, userId: string, interjection: Doc<'audioOverviewInterjections'>) => Promise<string>,
        ) => {
          const interjection = await ctx.db.get(args.interjectionId)
          if (!interjection) throw new Error('Missing interjection')
          return await target(ctx, USER_ID, interjection)
        },
      },
      {
        id: 'publish-corrected-card-room',
        export: 'publishCorrectedCardRoom',
        kind: 'mutation',
        setup: seedAssessmentLineageFixtures,
        args: {
          folderId: v.id('folders'),
          documentId: v.id('documents'),
          courseId: v.id('courses'),
          sectionId: v.id('courseSections'),
          quizId: v.id('quizzes'),
          roomId: v.id('flashcardRooms'),
          jobId: v.id('audioOverviewJobs'),
          overviewId: v.id('audioOverviews'),
          interjectionId: v.id('audioOverviewInterjections'),
        },
        handler: async (
          ctx: MutationCtx,
          args: { roomId: Id<'flashcardRooms'> },
          target: (ctx: MutationCtx, userId: string, roomId: Id<'flashcardRooms'>) => Promise<void>,
        ) => {
          await target(ctx, USER_ID, args.roomId)
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2AssessmentDisclosure.ts',
    cases: [
      { id: 'page-fields', export: 'pageFields' },
      { id: 'void-summary', export: 'voidSummary' },
      { id: 'blueprint-summary', export: 'blueprintSummary' },
      { id: 'milestone-summary', export: 'milestoneSummary' },
      { id: 'source-link-summary', export: 'sourceLinkSummary' },
      { id: 'objective-summary', export: 'objectiveSummary' },
      { id: 'map-summary', export: 'mapSummary' },
      { id: 'plan-root-summary', export: 'planRootSummary' },
      { id: 'plan-summary', export: 'planSummary' },
      { id: 'session-summary', export: 'sessionSummary' },
      { id: 'mastery-summary', export: 'masterySummary' },
      { id: 'attempt-summary', export: 'attemptSummary' },
      { id: 'adaptive-source-scope', export: 'adaptiveSourceScope' },
      { id: 'adaptive-lifecycle', export: 'adaptiveLifecycle' },
      { id: 'adaptive-activity-status', export: 'adaptiveActivityStatus' },
      { id: 'adaptive-intent', export: 'adaptiveIntent' },
      { id: 'adaptive-draft-summary', export: 'adaptiveDraftSummary' },
      { id: 'adaptive-fallback', export: 'adaptiveFallback' },
      { id: 'non-factual-primitive', export: 'nonFactualPrimitive' },
      { id: 'adaptive-attribution', export: 'adaptiveAttribution' },
      { id: 'adaptive-activity-summary', export: 'adaptiveActivitySummary' },
      { id: 'adaptive-completion', export: 'adaptiveCompletion' },
      { id: 'adaptive-next-action', export: 'adaptiveNextAction' },
      { id: 'adaptive-override-options', export: 'adaptiveOverrideOptions' },
      { id: 'adaptive-controls', export: 'adaptiveControls' },
      { id: 'adaptive-thread-summary', export: 'adaptiveThreadSummary' },
      {
        id: 'disclosure-literals',
        export: 'disclosureLiterals',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (vals: readonly string[]) => { json: unknown }) =>
          Boolean(target(['a', 'b'])),
      },
      {
        id: 'project-fields',
        export: 'projectFields',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (fields: Record<string, unknown>, row: Record<string, unknown>) => unknown) =>
          target({ a: v.string() }, { a: 'ok', extra: 'drop' }),
      },
      {
        id: 'project-objective',
        export: 'projectObjective',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { objectiveId: Id<'learnObjectives'> },
          target: (row: Doc<'learnObjectives'>, revision: number) => unknown,
        ) => {
          const obj = await ctx.db.get(args.objectiveId)
          if (!obj) throw new Error('Missing objective')
          return target(obj, 1)
        },
      },
      {
        id: 'project-plan',
        export: 'projectPlan',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { studyPlanRevisionId: Id<'studyPlanRevisions'> },
          target: (row: Doc<'studyPlanRevisions'>) => unknown,
        ) => {
          const plan = await ctx.db.get(args.studyPlanRevisionId)
          if (!plan) throw new Error('Missing plan')
          return target(plan)
        },
      },
      {
        id: 'can-read-source-evidence',
        export: 'canReadSourceEvidence',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sourceSnapshotId: Id<'learnSourceSnapshots'> },
          target: (ctx: QueryCtx, source: Doc<'learnSourceSnapshots'>) => Promise<boolean>,
        ) => {
          const source = await ctx.db.get(args.sourceSnapshotId)
          if (!source) throw new Error('Missing source')
          return await target(ctx, source)
        },
      },
      {
        id: 'read-source-review-title',
        export: 'readSourceReviewTitle',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { sourceSnapshotId: Id<'learnSourceSnapshots'> },
          target: (ctx: QueryCtx, userId: string, source: Doc<'learnSourceSnapshots'>, identity: null, allowed: boolean) => Promise<string | null>,
        ) => {
          const source = await ctx.db.get(args.sourceSnapshotId)
          if (!source) throw new Error('Missing source')
          return await target(ctx, USER_ID, source, null, true)
        },
      },
      {
        id: 'resolve-assessment-disclosure-missing',
        export: 'resolveAssessmentDisclosureContext',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, id: Id<'learnAssessmentOpportunities'>) => Promise<unknown>,
        ) => await target(ctx, missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>),
      },
      {
        id: 'can-read-assessment-teaching',
        export: 'canReadAssessmentTeaching',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, id: Id<'learningVoids'>) => Promise<boolean>,
        ) => await target(ctx, args.learningVoidId),
      },
      {
        id: 'project-unavailable-attempt',
        export: 'projectUnavailableAttempt',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          _ctx: QueryCtx,
          args: { objectiveId: Id<'learnObjectives'> },
          target: (row: Doc<'masteryAttempts'>) => unknown,
        ) => target({
          _id: missingId('masteryAttempts') as Id<'masteryAttempts'>,
          _creationTime: CLOCK,
          userId: USER_ID,
          objectiveId: args.objectiveId,
          attemptedAt: CLOCK,
        }),
      },
      {
        id: 'project-attempt',
        export: 'projectAttempt',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { objectiveId: Id<'learnObjectives'> },
          target: (ctx: QueryCtx, row: Doc<'masteryAttempts'>) => Promise<unknown>,
        ) => await target(ctx, {
          _id: missingId('masteryAttempts') as Id<'masteryAttempts'>,
          _creationTime: CLOCK,
          userId: USER_ID,
          objectiveId: args.objectiveId,
          attemptedAt: CLOCK,
        }),
      },
      {
        id: 'project-calibration-delivery',
        export: 'projectCalibrationDelivery',
        kind: 'query',
        setup: seedCanvas,
        args: {
          folderId: v.id('folders'),
          learningVoidId: v.id('learningVoids'),
          blueprintRevisionId: v.id('learnBlueprintRevisions'),
          objectiveId: v.id('learnObjectives'),
          studyPlanRevisionId: v.id('studyPlanRevisions'),
          studySessionId: v.id('studySessions'),
          sessionContentId: v.id('sessionContent'),
          sourceSnapshotId: v.id('learnSourceSnapshots'),
        },
        handler: async (
          ctx: QueryCtx,
          args: { objectiveId: Id<'learnObjectives'>, learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, objective: Doc<'learnObjectives'>, lvId: Id<'learningVoids'>) => Promise<unknown>,
        ) => {
          const obj = await ctx.db.get(args.objectiveId)
          if (!obj) throw new Error('Missing objective')
          return await target(ctx, obj, args.learningVoidId)
        },
      },
      {
        id: 'disclosure-digest',
        export: 'disclosureDigest',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (value: unknown) => Promise<string>) => await target({ ok: true }),
      },
      {
        id: 'project-source-scope',
        export: 'projectSourceScope',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (scope: Doc<'learningThreads'>['sourceScope']) => unknown) =>
          target({ kind: 'none' }),
      },
      {
        id: 'project-non-factual-payload',
        export: 'projectNonFactualPayload',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { activityId: Id<'learningThreadActivities'> },
          target: (activity: Doc<'learningThreadActivities'>, allowed: boolean) => unknown,
        ) => {
          const activity = await ctx.db.get(args.activityId)
          if (!activity) throw new Error('Missing activity')
          return target(activity, true)
        },
      },
      {
        id: 'can-read-activity-teaching',
        export: 'canReadActivityTeaching',
        kind: 'query',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: QueryCtx,
          args: { threadId: Id<'learningThreads'>, activityId: Id<'learningThreadActivities'> },
          target: (ctx: QueryCtx, thread: Doc<'learningThreads'>, activity: Doc<'learningThreadActivities'>) => Promise<boolean>,
        ) => {
          const thread = await ctx.db.get(args.threadId)
          const activity = await ctx.db.get(args.activityId)
          if (!thread || !activity) throw new Error('Missing thread or activity')
          return await target(ctx, thread, activity)
        },
      },
    ],
  },
  {
    module: 'shared/learn-v2-contract.ts',
    cases: [
      {
        id: 'transition-allowed-void',
        export: 'isLearnV2TransitionAllowed',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (machine: string, from: string, to: string) => boolean) => ({
          allowed: target('learningVoid', 'draft', 'sourcing'),
          denied: target('learningVoid', 'draft', 'completed'),
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ArtifactLineage.ts',
    cases: [
      {
        id: 'classify-personal-work-document',
        export: 'classifyPersonalWorkDocumentForRecord',
        kind: 'query',
        setup: seedHelperSpace,
        args: { folderId: v.id('folders'), learningVoidId: v.id('learningVoids'), documentId: v.id('documents') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'> },
          target: (ctx: QueryCtx, record: { kind: 'document', id: Id<'documents'> }) => Promise<unknown>,
        ) => await target(ctx, { kind: 'document', id: args.documentId }),
      },
    ],
  },
  {
    module: 'convex/learnAdaptiveCommands.ts',
    cases: [
      {
        id: 'execute-adaptive-thread-command',
        export: 'executeAdaptiveThreadCommand',
        kind: 'mutation',
        setup: seedOrdinaryThread,
        args: { folderId: v.id('folders'), documentId: v.id('documents'), threadId: v.id('learningThreads'), activityId: v.id('learningThreadActivities') },
        handler: async (
          ctx: MutationCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: MutationCtx, input: {
            threadId: Id<'learningThreads'>
            expectedRevision: number
            idempotencyKey: string
            commandName: string
            payload: Record<string, unknown>
            apply: (ctx: MutationCtx, thread: Doc<'learningThreads'>) => Promise<{ value: { ok: true }, revision: number }>
          }) => Promise<unknown>,
        ) => {
          const thread = await ctx.db.get(args.threadId)
          if (!thread) throw new Error('Missing thread')
          return await target(ctx, {
            threadId: args.threadId,
            expectedRevision: thread.revision,
            idempotencyKey: 'proved-cmd-01',
            commandName: 'proved.noop',
            payload: { ok: true },
            apply: async (mutationCtx, current) => {
              const nextRevision = current.revision + 1
              await mutationCtx.db.patch(current._id, { revision: nextRevision, updatedAt: CLOCK })
              return { value: { ok: true }, revision: nextRevision }
            },
          })
        },
      },
    ],
  },
  {
    module: 'convex/audioOverviews.ts',
    extraRead: { component: '', source: 'learnPilotFolderTombstones.by_folderId' },
    cases: [
      {
        id: 'schedule-audio-overview-deletion',
        export: 'scheduleAudioOverviewDeletion',
        kind: 'mutation',
        setup: async (t) => {
          const { overviewId } = await ordinaryAudioFixture(t, { ownerId: USER_ID, identity: IDENTITY })
          return { identity: IDENTITY, args: { overviewId: String(overviewId) } }
        },
        args: { overviewId: v.id('audioOverviews') },
        handler: async (
          ctx: MutationCtx,
          args: { overviewId: Id<'audioOverviews'> },
          target: (ctx: MutationCtx, id: Id<'audioOverviews'>, userId: string) => Promise<void>,
        ) => {
          await target(ctx, args.overviewId, USER_ID)
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementRetention.ts',
    cases: [
      {
        id: 'read-measurement-void-descendants',
        export: 'readMeasurementVoidDescendants',
        kind: 'query',
        setup: seedHelperSpace,
        args: { folderId: v.id('folders'), learningVoidId: v.id('learningVoids'), documentId: v.id('documents') },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, userId: string, learningVoidId: Id<'learningVoids'>, table: 'learnMeasurementReportRows') => Promise<unknown>,
        ) => await target(ctx, USER_ID, args.learningVoidId, 'learnMeasurementReportRows'),
      },
      {
        id: 'invalidate-measurement-report-rows-batch',
        export: 'invalidateMeasurementReportRowsBatch',
        kind: 'mutation',
        setup: seedHelperSpace,
        args: { folderId: v.id('folders'), learningVoidId: v.id('learningVoids'), documentId: v.id('documents') },
        handler: async (
          ctx: MutationCtx,
          _args: Record<string, never>,
          target: (ctx: MutationCtx, userId: string, revokedAt?: number) => Promise<unknown>,
        ) => await target(ctx, USER_ID, CLOCK),
      },
    ],
  },
  {
    module: 'convex/learnV2Responses.ts',
    cases: [
      {
        id: 'accept-response-for-owner-missing',
        export: 'acceptResponseForOwner',
        kind: 'mutation',
        setup: SIGNED_IN,
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, tokenIdentifier: string, input: {
            version: 'learn-v2.responses.v1'
            idempotencyKey: string
            response: {
              target: { responseSlotId: Id<'learnResponseSlots'> }
              expectedRevision: number
              payload: { kind: 'text', text: string }
            }
          }) => Promise<unknown>,
        ) => await target(ctx, USER_ID, {
          version: 'learn-v2.responses.v1',
          idempotencyKey: 'proved-accept-response-01',
          response: {
            target: { responseSlotId: missingId('learnResponseSlots') as Id<'learnResponseSlots'> },
            expectedRevision: 1,
            payload: { kind: 'text', text: 'Ordinary response' },
          },
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementFacts.ts',
    cases: [
      {
        id: 'append-learn-measurement-fact-missing',
        export: 'appendLearnMeasurementFact',
        kind: 'mutation',
        setup: SIGNED_IN,
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: unknown) => Promise<unknown>,
        ) => await target(ctx, USER_ID, {
          epoch: 'learn-v2.epoch.v1',
          occurredAt: CLOCK,
          fact: {
            kind: 'opportunity',
            assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
            recordRevision: 1,
            status: 'preparing',
            dueAt: null,
            closeAt: CLOCK + 60_000,
            clock: null,
            originalSlot: false,
          },
        }),
      },
      {
        id: 'write-response-acceptance-fact-missing',
        export: 'writeLearnResponseAcceptanceFact',
        kind: 'mutation',
        setup: SIGNED_IN,
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, response: unknown, epoch: string) => Promise<unknown>,
        ) => await target(ctx, USER_ID, {
          _id: missingId('learnResponses') as Id<'learnResponses'>,
          scopeKind: 'standalone',
          acceptedAt: CLOCK,
          assistanceSnapshot: {
            policyVersion: 'learn-v2.assistance.v1',
            state: 'unassisted',
            assistanceRevision: 0,
            substantiveHintUsedAt: null,
            answerRevealedAt: null,
            priorExposure: 'unknown',
            outsideHelp: 'unknown',
            pasteObserved: false,
            focusLossObserved: false,
            instrumentationVersion: 'learn-v2.instrumentation.v1',
            instrumentationProvenance: 'client_event',
          },
          validitySnapshot: {
            policyVersion: 'learn-v2.validity.v1',
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
        }, 'learn-v2.epoch.v1'),
      },
    ],
  },
]
