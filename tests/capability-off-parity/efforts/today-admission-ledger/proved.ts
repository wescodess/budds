import { v } from 'convex/values'
import { api, internal } from '../../../../convex/_generated/api'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedModule } from '../../proved'

type AnyCtx = QueryCtx | MutationCtx | ActionCtx
type ReadCtx = QueryCtx | MutationCtx

const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|proved-learner' }

const signedIn = async () => ({ identity })

async function tombstoned(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('accountDeletionJobs', {
      userId: identity.tokenIdentifier,
      status: 'active',
      phase: 'documents',
      startedAt: CLOCK,
      updatedAt: CLOCK,
    })
  })
  return { identity }
}

async function entitledLearnUser(t: Backend) {
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  return { identity }
}

async function entitledAdaptiveUser(t: Backend) {
  await entitledLearnUser(t)
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
    if (user) await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK } })
  })
  return { identity }
}

async function ordinaryDocument(t: Backend) {
  await entitledLearnUser(t)
  const owner = t.withIdentity(identity)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Proved sources' })
  const documentId = await t.run(async (ctx) => {
    return await ctx.db.insert('documents', {
      userId: identity.tokenIdentifier,
      folderId,
      filename: 'notes.md',
      status: 'success',
      fileSize: 128,
      contentHash: 'a'.repeat(64),
      sourceRevision: 'rev-1',
    })
  })
  return { identity, args: { documentId, folderId } }
}

async function ordinaryLearningVoid(t: Backend) {
  await entitledLearnUser(t)
  const owner = t.withIdentity(identity)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Proved void folder' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId,
    title: 'Proved learning void',
    idempotencyKey: 'proved-learning-void',
  })
  return { identity, args: { learningVoidId: learningVoid!._id } }
}

async function ordinaryAdaptiveThread(t: Backend) {
  await entitledAdaptiveUser(t)
  const created = await t.withIdentity(identity).mutation(api.learnAdaptiveDrafts.createThreadDraft, {
    need: 'Understand orbital transfers',
    intent: 'understand',
    availableTime: '25',
    sourceScope: { kind: 'none' },
    idempotencyKey: 'proved-adaptive-thread',
  })
  const threadId = (created as { thread: { id: Id<'learningThreads'> } }).thread.id
  return { identity, args: { threadId } }
}

async function ordinaryMessage(t: Backend) {
  await entitledLearnUser(t)
  const folderId = await t.withIdentity(identity).mutation(api.folders.createFolder, { name: 'Proved message folder' })
  const messageId = await t.run(async (ctx) => {
    const conversationId = await ctx.db.insert('conversations', {
      userId: identity.tokenIdentifier,
      folderId,
      title: 'Proved conversation',
    })
    return await ctx.db.insert('messages', {
      conversationId,
      userId: identity.tokenIdentifier,
      role: 'assistant',
      content: 'Ordinary explanation',
    })
  })
  return { identity, args: { messageId } }
}

async function ordinaryQuiz(t: Backend) {
  await entitledLearnUser(t)
  const folderId = await t.withIdentity(identity).mutation(api.folders.createFolder, { name: 'Proved quiz folder' })
  const quizId = await t.run(async (ctx) => {
    return await ctx.db.insert('quizzes', {
      userId: identity.tokenIdentifier,
      folderId,
      title: 'Proved quiz',
      difficulty: 'medium',
      questionCount: 0,
      status: 'ready',
    })
  })
  return { identity, args: { quizId } }
}

async function ordinaryAudioJob(t: Backend) {
  await entitledLearnUser(t)
  const folderId = await t.withIdentity(identity).mutation(api.folders.createFolder, { name: 'Proved audio folder' })
  const jobId = await t.run(async (ctx) => {
    const taskId = await ctx.db.insert('tasks', {
      userId: identity.tokenIdentifier,
      folderId,
      type: 'audio_overview',
      title: 'Proved audio task',
      status: 'running',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    return await ctx.db.insert('audioOverviewJobs', {
      userId: identity.tokenIdentifier,
      taskId,
      folderId,
      idempotencyKey: 'proved-audio-job',
      capabilityHash: 'proved-cap-hash',
      status: 'running',
      stage: 'preparing',
      completedTurns: 0,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
  })
  return { identity, args: { jobId } }
}

const callCtx = (ctx: AnyCtx, _args: unknown, target: (ctx: AnyCtx) => unknown) => target(ctx)
const callWithUser = (ctx: ReadCtx, _args: unknown, target: (ctx: ReadCtx, userId: string) => unknown) => target(ctx, identity.tokenIdentifier)

export const provedModules: ProvedModule[] = [
  {
    module: 'convex/lib/auth.ts',
    cases: [
      { id: 'require-signed-in', export: 'requireAuth', kind: 'query', handler: callCtx, setup: signedIn },
      { id: 'require-anonymous', export: 'requireAuth', kind: 'query', handler: callCtx },
      { id: 'require-tombstoned', export: 'requireAuth', kind: 'mutation', handler: callCtx, setup: tombstoned },
      { id: 'optional-anonymous', export: 'getOptionalAuthUserId', kind: 'query', handler: callCtx },
      { id: 'optional-signed-in-action', export: 'getOptionalAuthUserId', kind: 'action', handler: callCtx, setup: signedIn },
      { id: 'optional-tombstoned-action', export: 'getOptionalAuthUserId', kind: 'action', handler: callCtx, setup: tombstoned },
    ],
  },
  {
    module: 'convex/lib/accountDeletionTombstone.ts',
    cases: [
      { id: 'active-absent', export: 'isAccountDeletionActive', kind: 'query', handler: callWithUser },
      { id: 'active-present', export: 'isAccountDeletionActive', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'tombstone-absent', export: 'hasAccountDeletionTombstone', kind: 'query', handler: callWithUser },
      { id: 'tombstone-present', export: 'hasAccountDeletionTombstone', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'reject-absent', export: 'rejectAccountDeletion', kind: 'mutation', handler: callWithUser },
      { id: 'reject-present', export: 'rejectAccountDeletion', kind: 'mutation', handler: callWithUser, setup: tombstoned },
    ],
  },
  {
    module: 'convex/lib/learnV2Access.ts',
    cases: [
      { id: 'has-access-denied', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser },
      { id: 'has-access-allowed', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser, setup: entitledLearnUser },
      { id: 'has-access-tombstoned', export: 'hasLearnV2Access', kind: 'query', handler: callWithUser, setup: tombstoned },
      { id: 'public-status-anonymous', export: 'getLearnV2PublicStatus', kind: 'query', handler: callCtx },
      { id: 'public-status-allowed', export: 'getLearnV2PublicStatus', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'require-query-denied', export: 'requireLearnV2QueryAccess', kind: 'query', handler: callCtx },
      { id: 'require-query-allowed', export: 'requireLearnV2QueryAccess', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'require-mutation-denied', export: 'requireLearnV2MutationAccess', kind: 'mutation', handler: callCtx },
      { id: 'require-mutation-allowed', export: 'requireLearnV2MutationAccess', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
    ],
  },
  {
    module: 'convex/lib/adaptiveLearnAccess.ts',
    cases: [
      { id: 'fallback-v2', export: 'CURRENT_V2_FALLBACK_ROUTE' },
      { id: 'fallback-classic', export: 'CLASSIC_LEARN_FALLBACK_ROUTE' },
      { id: 'provider-actions', export: 'ADAPTIVE_PROVIDER_ACTIONS' },
      { id: 'external-cleanup', export: 'ADAPTIVE_EXTERNAL_OBJECT_CLEANUP' },
      { id: 'has-adaptive-denied', export: 'hasAdaptiveExperienceAccess', kind: 'query', handler: callWithUser, setup: entitledLearnUser },
      { id: 'has-adaptive-allowed', export: 'hasAdaptiveExperienceAccess', kind: 'query', handler: callWithUser, setup: entitledAdaptiveUser },
      { id: 'adaptive-status-denied', export: 'getAdaptiveLearnPublicStatus', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-status-allowed', export: 'getAdaptiveLearnPublicStatus', kind: 'query', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-query-denied', export: 'requireAdaptiveQueryAccess', kind: 'query', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-query-allowed', export: 'requireAdaptiveQueryAccess', kind: 'query', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-mutation-denied', export: 'requireAdaptiveMutationAccess', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-mutation-allowed', export: 'requireAdaptiveMutationAccess', kind: 'mutation', handler: callCtx, setup: entitledAdaptiveUser },
      { id: 'adaptive-job-denied', export: 'requireAdaptiveJobAdmission', kind: 'mutation', handler: callCtx, setup: entitledLearnUser },
      { id: 'adaptive-job-allowed', export: 'requireAdaptiveJobAdmission', kind: 'mutation', handler: callCtx, setup: entitledAdaptiveUser },
    ],
  },
  {
    module: 'convex/lib/learnV2PrivacyReadContext.ts',
    cases: [
      { id: 'budget-constant', export: 'RESPONSE_PRIVACY_READ_BUDGET' },
      {
        id: 'privacy-read-basic',
        export: 'privacyRead',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: <T>(ctx: QueryCtx, userId: string, key: readonly unknown[], unavailable: T, read: (ctx: QueryCtx) => Promise<T>) => Promise<T>,
        ) => await target(ctx, identity.tokenIdentifier, ['probe'], false, async scoped =>
          (await scoped.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()) !== null),
        setup: entitledLearnUser,
      },
      {
        id: 'remaining-budget',
        export: 'remainingPrivacyReadBudget',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => number) => target(ctx),
      },
      {
        id: 'exhausted-flag',
        export: 'privacyReadBudgetExhausted',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => target(ctx),
      },
      {
        id: 'invalidate-context',
        export: 'invalidateResponsePrivacyReadContext',
        kind: 'mutation',
        handler: (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx) => void) => {
          target(ctx)
          return null
        },
      },
      {
        id: 'propagates-budget',
        export: 'propagatesResponseReadBudget',
        kind: 'query',
        handler: (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => target(ctx),
      },
      {
        id: 'create-context',
        export: 'createResponsePrivacyReadContext',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => { ctx: QueryCtx, reads: number },
        ) => {
          const scoped = target(ctx, identity.tokenIdentifier)
          const user = await scoped.ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
          return { exists: user !== null, reads: scoped.reads }
        },
        setup: entitledLearnUser,
      },
      {
        id: 'reuse-context',
        export: 'responsePrivacyReadContext',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => QueryCtx,
        ) => {
          const scoped = target(ctx, identity.tokenIdentifier)
          const user = await scoped.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
          return user !== null
        },
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'shared/learn-v2-measurement-storage-manifest.ts',
    cases: [
      { id: 'capabilities-off', export: 'LEARN_MEASUREMENT_CAPABILITIES' },
      { id: 'storage-version', export: 'LEARN_MEASUREMENT_STORAGE_VERSION' },
      { id: 'post-seal-version', export: 'LEARN_V2_POST_SEAL_STORAGE_VERSION' },
      { id: 'storage-limits', export: 'LEARN_MEASUREMENT_STORAGE_LIMITS' },
      { id: 'source-registrations', export: 'LEARN_MEASUREMENT_SOURCE_REGISTRATIONS' },
      { id: 'interjection-registrations', export: 'LEARN_ARTIFACT_INTERJECTION_REGISTRATIONS' },
    ],
  },
  {
    module: 'shared/learn-v2-contract.ts',
    cases: [
      {
        id: 'transition-allowed',
        export: 'isLearnV2TransitionAllowed',
        kind: 'query',
        handler: (_ctx: QueryCtx, _args: unknown, target: (kind: string, from: string, to: string) => boolean) => ({
          valid: target('source', 'discovered', 'fetched'),
          invalid: target('source', 'rejected', 'user_accepted'),
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2TeachingReads.ts',
    cases: [
      {
        id: 'teaching-read-query',
        export: 'defineTeachingRead',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (def: {
            name: string
            args: Record<string, never>
            scope: () => Promise<{ references: never[] }>
            handler: (ctx: QueryCtx, args: Record<string, never>) => Promise<{ users: number }>
          }) => { query: { handler: (ctx: QueryCtx, args: Record<string, never>) => Promise<{ users: number }> } },
        ) => {
          const built = target({
            name: 'parity.probeRead',
            args: {},
            scope: async () => ({ references: [] }),
            handler: async readCtx => ({
              users: (await readCtx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).take(1)).length,
            }),
          })
          return await built.query.handler(ctx, {})
        },
        setup: entitledLearnUser,
      },
      {
        id: 'teaching-read-delivery',
        export: 'defineTeachingRead',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (def: {
            name: string
            args: Record<string, never>
            scope: () => Promise<{ references: never[] }>
            handler: (ctx: QueryCtx, args: Record<string, never>) => Promise<{ users: number }>
          }) => { delivery: { handler: (ctx: MutationCtx, args: { idempotencyKey: string }) => Promise<unknown> } },
        ) => {
          const built = target({
            name: 'parity.probeDelivery',
            args: {},
            scope: async () => ({ references: [] }),
            handler: async readCtx => ({
              users: (await readCtx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).take(1)).length,
            }),
          })
          return await built.delivery.handler(ctx, { idempotencyKey: 'proved-delivery-1' })
        },
        setup: entitledLearnUser,
      },
      {
        id: 'teaching-mutation',
        export: 'defineTeachingMutation',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (def: {
            name: string
            args: Record<string, never>
            scope: () => Promise<{ references: never[] }>
            handler: (ctx: MutationCtx, args: Record<string, never>) => Promise<{ ok: boolean }>
          }) => { handler: (ctx: MutationCtx, args: Record<string, never>) => Promise<{ ok: boolean }> },
        ) => {
          const built = target({
            name: 'parity.probeMutation',
            args: {},
            scope: async () => ({ references: [] }),
            handler: async () => ({ ok: true }),
          })
          return await built.handler(ctx, {})
        },
        setup: entitledLearnUser,
      },
      {
        id: 'ordinary-teaching-read',
        export: 'assertOrdinaryTeachingRead',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, scope: () => Promise<{ references: never[] }>) => Promise<void>,
        ) => {
          await target(ctx, identity.tokenIdentifier, async () => ({ references: [] }))
          return true
        },
        setup: entitledLearnUser,
      },
      {
        id: 'unavailable-scope',
        export: 'unavailableScope',
        kind: 'query',
        handler: (_ctx: QueryCtx, _args: unknown, target: (error: unknown) => null) => target(new Error('probe')),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2AssessmentLineage.ts',
    cases: [
      { id: 'source-pins-validator', export: 'teachingSourcePinsValidator' },
      {
        id: 'teaching-unavailable',
        export: 'teachingUnavailable',
        kind: 'query',
        handler: (_ctx: QueryCtx, _args: unknown, target: () => never) => target(),
      },
      {
        id: 'assert-teaching-inputs',
        export: 'assertTeachingInputs',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, artifacts: never[]) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, [])
          return null
        },
      },
      {
        id: 'teaching-documents',
        export: 'teachingDocuments',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, ids: readonly string[]) => Promise<unknown[]>) =>
          await target(ctx, identity.tokenIdentifier, []),
      },
      {
        id: 'publish-teaching',
        export: 'publishTeaching',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, artifacts: never[]) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, [])
          return null
        },
      },
      {
        id: 'assert-quiz-teaching',
        export: 'assertQuizTeaching',
        kind: 'query',
        args: { quizId: v.id('quizzes') },
        handler: async (
          ctx: QueryCtx,
          args: { quizId: Id<'quizzes'> },
          target: (ctx: QueryCtx, userId: string, quizId: Id<'quizzes'>) => Promise<unknown[]>,
        ) => (await target(ctx, identity.tokenIdentifier, args.quizId)).length,
        setup: ordinaryQuiz,
      },
      {
        id: 'assert-section-teaching',
        export: 'assertSectionTeaching',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, section: { userId: string, _id: string, contentBlocks: never[] }) => Promise<void>,
        ) => {
          await target(ctx, { userId: identity.tokenIdentifier, _id: '99999courseSections', contentBlocks: [] })
          return null
        },
      },
      {
        id: 'assert-room-teaching',
        export: 'assertRoomTeaching',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, roomId: string) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, '99999flashcardRooms')
          return null
        },
      },
      {
        id: 'publish-sections',
        export: 'publishSections',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, sections: never[]) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, [])
          return null
        },
      },
      {
        id: 'publish-course-sections',
        export: 'publishCourseSections',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, courseId: string) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, '99999courses')
          return null
        },
      },
      {
        id: 'publish-containing-sections',
        export: 'publishContainingSections',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, entityId: string) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, 'entity-1')
          return null
        },
      },
      {
        id: 'assert-audio-teaching',
        export: 'assertAudioTeaching',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, overview: { userId: string, _id: string }) => Promise<void>) => {
          await target(ctx, { userId: identity.tokenIdentifier, _id: '99999audioOverviews' })
          return null
        },
      },
      {
        id: 'assert-audio-job-sources',
        export: 'assertAudioJobSources',
        kind: 'query',
        args: { jobId: v.id('audioOverviewJobs') },
        handler: async (
          ctx: QueryCtx,
          args: { jobId: Id<'audioOverviewJobs'> },
          target: (ctx: QueryCtx, job: Doc<'audioOverviewJobs'>) => Promise<void>,
        ) => {
          const job = (await ctx.db.get(args.jobId))!
          await target(ctx, job)
          return null
        },
        setup: ordinaryAudioJob,
      },
      {
        id: 'assert-block-inputs',
        export: 'assertBlockInputs',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, blocks: never[]) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, [])
          return null
        },
      },
      {
        id: 'card-copy-origins',
        export: 'cardCopyOrigins',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string) => Promise<unknown[]>) =>
          await target(ctx, identity.tokenIdentifier),
      },
      {
        id: 'publish-card-room',
        export: 'publishCardRoom',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, roomId: string) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, '99999flashcardRooms')
          return null
        },
      },
      {
        id: 'admit-teaching-source-pins',
        export: 'admitTeachingSourcePins',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, pins: never[]) => Promise<unknown[]>) =>
          await target(ctx, identity.tokenIdentifier, []),
      },
      {
        id: 'assert-interjection-teaching',
        export: 'assertInterjectionTeaching',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, row: { _id: string, audioOverviewId: string }) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, { _id: '99999audioOverviewInterjections', audioOverviewId: '99999audioOverviews' })
          return null
        },
      },
      {
        id: 'interjection-answer-available',
        export: 'interjectionAnswerAvailable',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string, row: { _id: string, audioOverviewId: string }) => Promise<boolean>) =>
          await target(ctx, identity.tokenIdentifier, { _id: '99999audioOverviewInterjections', audioOverviewId: '99999audioOverviews' }),
      },
      {
        id: 'publish-corrected-card-room',
        export: 'publishCorrectedCardRoom',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx, userId: string, roomId: string) => Promise<void>) => {
          await target(ctx, identity.tokenIdentifier, '99999flashcardRooms')
          return null
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2HelpAdmission.ts',
    cases: [
      {
        id: 'has-open-help',
        export: 'hasOpenLearnHelp',
        kind: 'query',
        handler: callWithUser,
      },
      {
        id: 'inspect-help-for-owner',
        export: 'inspectLearnHelpForOwner',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-inspect-help',
          scope: null,
        }),
        setup: signedIn,
      },
      {
        id: 'inspect-help-audio-job',
        export: 'inspectLearnHelpForAudioJob',
        kind: 'query',
        args: { jobId: v.id('audioOverviewJobs') },
        handler: async (
          ctx: QueryCtx,
          args: { jobId: Id<'audioOverviewJobs'> },
          target: (ctx: QueryCtx, job: Doc<'audioOverviewJobs'>) => Promise<unknown>,
        ) => await target(ctx, (await ctx.db.get(args.jobId))!),
        setup: ordinaryAudioJob,
      },
      {
        id: 'admit-help-audio-job',
        export: 'admitLearnHelpForAudioJob',
        kind: 'mutation',
        args: { jobId: v.id('audioOverviewJobs') },
        handler: async (
          ctx: MutationCtx,
          args: { jobId: Id<'audioOverviewJobs'> },
          target: (ctx: MutationCtx, job: Doc<'audioOverviewJobs'>) => Promise<unknown>,
        ) => await target(ctx, (await ctx.db.get(args.jobId))!),
        setup: ordinaryAudioJob,
      },
      {
        id: 'admit-help-owner-unscoped',
        export: 'admitLearnHelpForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-admit-owner-unscoped',
          scope: null,
        }),
        setup: signedIn,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ReplayAccess.ts',
    cases: [
      {
        id: 'message-replay-access',
        export: 'messageReplayAccess',
        kind: 'query',
        args: { messageId: v.id('messages') },
        handler: async (
          ctx: QueryCtx,
          args: { messageId: Id<'messages'> },
          target: (ctx: QueryCtx, userId: string, row: Doc<'messages'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, (await ctx.db.get(args.messageId))!),
        setup: ordinaryMessage,
      },
      {
        id: 'export-retained-message',
        export: 'exportRetainedMessage',
        kind: 'query',
        args: { messageId: v.id('messages') },
        handler: async (
          ctx: QueryCtx,
          args: { messageId: Id<'messages'> },
          target: (ctx: QueryCtx, userId: string, row: Doc<'messages'>) => Promise<Doc<'messages'>>,
        ) => {
          const row = await target(ctx, identity.tokenIdentifier, (await ctx.db.get(args.messageId))!)
          return { id: row._id, role: row.role, content: row.content }
        },
        setup: ordinaryMessage,
      },
      {
        id: 'current-message-source-access',
        export: 'currentMessageSourceAccess',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, userId: string, references: Array<{ kind: 'document', id: Id<'documents'> }>) => Promise<boolean>,
        ) => await target(ctx, identity.tokenIdentifier, [{ kind: 'document', id: args.documentId }]),
        setup: ordinaryDocument,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ArtifactLineageInvocation.ts',
    cases: [
      {
        id: 'invocation-basic',
        export: 'withArtifactLineageInvocation',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, op: (scope: { get: (id: Id<'documents'>) => Promise<Doc<'documents'> | null> }) => Promise<unknown>) => Promise<unknown>,
        ) => await target(ctx, async (scope) => {
          const doc = await scope.get(args.documentId)
          return doc ? { id: doc._id, status: doc.status } : null
        }),
        setup: ordinaryDocument,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2ArtifactLineage.ts',
    cases: [
      {
        id: 'classify-personal-doc',
        export: 'classifyPersonalWorkDocumentForRecord',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, record: { kind: 'document', id: Id<'documents'> }) => Promise<unknown>,
        ) => await target(ctx, { kind: 'document', id: args.documentId }),
        setup: ordinaryDocument,
      },
      {
        id: 'admit-inputs-for-owner-ref',
        export: 'admitArtifactInputsForOwner',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, userId: string, input: unknown) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          references: [{
            artifact: { kind: 'document', id: args.documentId },
            key: 'whole',
            revision: 'rev-1',
            payloadDigest: `sha256:${'a'.repeat(64)}`,
          }],
        }),
        setup: ordinaryDocument,
      },
      {
        id: 'admit-inputs-for-record-ref',
        export: 'admitArtifactInputsForRecord',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, record: { kind: 'document', id: Id<'documents'> }, input: unknown) => Promise<unknown>,
        ) => await target(ctx, { kind: 'document', id: args.documentId }, {
          references: [{
            artifact: { kind: 'document', id: args.documentId },
            key: 'whole',
            revision: 'rev-1',
            payloadDigest: `sha256:${'a'.repeat(64)}`,
          }],
        }),
        setup: ordinaryDocument,
      },
      {
        id: 'admit-inputs-for-owner',
        export: 'admitArtifactInputsByIdentityForOwner',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, userId: string, input: { artifacts: Array<{ kind: 'document', id: Id<'documents'> }> }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, { artifacts: [{ kind: 'document', id: args.documentId }] }),
        setup: ordinaryDocument,
      },
      {
        id: 'admit-inputs-for-record',
        export: 'admitArtifactInputsByIdentityForRecord',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, record: { kind: 'document', id: Id<'documents'> }, input: { artifacts: Array<{ kind: 'document', id: Id<'documents'> }> }) => Promise<unknown>,
        ) => await target(ctx, { kind: 'document', id: args.documentId }, { artifacts: [{ kind: 'document', id: args.documentId }] }),
        setup: ordinaryDocument,
      },
      {
        id: 'resolve-lineage-owner',
        export: 'resolveArtifactLineageForOwner',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, userId: string, input: unknown) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          reference: {
            artifact: { kind: 'document', id: args.documentId },
            key: 'whole',
            revision: 'rev-1',
            payloadDigest: `sha256:${'a'.repeat(64)}`,
          },
        }),
        setup: ordinaryDocument,
      },
      {
        id: 'resolve-lineage-record',
        export: 'resolveArtifactLineageForRecord',
        kind: 'query',
        args: { documentId: v.id('documents'), folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { documentId: Id<'documents'>, folderId: Id<'folders'> },
          target: (ctx: QueryCtx, record: { kind: 'document', id: Id<'documents'> }, input: unknown) => Promise<unknown>,
        ) => await target(ctx, { kind: 'document', id: args.documentId }, {
          reference: {
            artifact: { kind: 'document', id: args.documentId },
            key: 'whole',
            revision: 'rev-1',
            payloadDigest: `sha256:${'a'.repeat(64)}`,
          },
        }),
        setup: ordinaryDocument,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2AssessmentDisclosure.ts',
    cases: [
      {
        id: 'can-read-assessment-teaching',
        export: 'canReadAssessmentTeaching',
        kind: 'query',
        args: { learningVoidId: v.id('learningVoids') },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, learningVoidId: Id<'learningVoids'>) => Promise<boolean>,
        ) => await target(ctx, args.learningVoidId),
        setup: ordinaryLearningVoid,
      },
      {
        id: 'resolve-assessment-disclosure-absent',
        export: 'resolveAssessmentDisclosureContext',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, id: Id<'learnAssessmentOpportunities'>) => Promise<unknown>,
        ) => await target(ctx, '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>),
        setup: signedIn,
      },
      {
        id: 'can-read-activity-teaching',
        export: 'canReadActivityTeaching',
        kind: 'query',
        args: { threadId: v.id('learningThreads') },
        handler: async (
          ctx: QueryCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: QueryCtx, thread: Doc<'learningThreads'>, activity: { userId: string, threadId: Id<'learningThreads'>, sessionContentId: null }) => Promise<boolean>,
        ) => {
          const thread = (await ctx.db.get(args.threadId))!
          return await target(ctx, thread, { userId: identity.tokenIdentifier, threadId: args.threadId, sessionContentId: null })
        },
        setup: ordinaryAdaptiveThread,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2HelpActions.ts',
    cases: [
      {
        id: 'admit-action-help',
        export: 'admitActionHelp',
        kind: 'action',
        handler: async (
          ctx: ActionCtx,
          _args: unknown,
          target: (ctx: ActionCtx, request: { kind: 'replay', scope: null }, key: string) => Promise<unknown>,
        ) => await target(ctx, { kind: 'replay', scope: null }, 'proved-action-help'),
      },
    ],
  },
  {
    module: 'convex/lib/publicTask.ts',
    cases: [
      {
        id: 'public-task',
        export: 'publicTask',
        kind: 'query',
        args: { jobId: v.id('audioOverviewJobs') },
        handler: async (
          ctx: QueryCtx,
          args: { jobId: Id<'audioOverviewJobs'> },
          target: (ctx: QueryCtx, row: Doc<'tasks'>) => unknown,
        ) => {
          const job = (await ctx.db.get(args.jobId))!
          const task = (await ctx.db.get(job.taskId))!
          return target(ctx, task)
        },
        setup: ordinaryAudioJob,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PersonalExport.ts',
    cases: [
      {
        id: 'authorize-personal-export-page',
        export: 'authorizePersonalExportPage',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, args: Record<string, never>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {}),
        setup: entitledLearnUser,
      },
      {
        id: 'require-personal-export-authorization',
        export: 'requirePersonalExportAuthorization',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => Promise<unknown>,
        ) => {
          await target(ctx, identity.tokenIdentifier)
          return true
        },
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'server/utils/learn-v2-help-admission.ts',
    cases: [
      {
        id: 'help-admission-guard-off',
        export: 'createHelpAdmissionGuard',
        kind: 'query',
        handler: async (
          _ctx: QueryCtx,
          _args: unknown,
          target: (event: unknown, input: { kind: 'chat', scope: null }) => (delivery?: boolean) => Promise<void>,
        ) => {
          const guard = target({}, { kind: 'chat', scope: null })
          await guard(false)
          await guard(true)
          return true
        },
      },
      {
        id: 'assert-help-admission-ordinary',
        export: 'assertHelpAdmission',
        kind: 'query',
        handler: (
          _ctx: QueryCtx,
          _args: unknown,
          target: (result: { version: string, status: 'ordinary' }, ordinaryOnly?: boolean) => void,
        ) => {
          target({ version: 'learn-v2.help-admission.v1', status: 'ordinary' }, true)
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementItems.ts',
    cases: [
      {
        id: 'require-family-job-absent',
        export: 'requireFamilyJob',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, jobId: Id<'learnJobs'>, leaseToken: string, revision: number) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnJobs' as Id<'learnJobs'>, 'lease-1', 1),
      },
      {
        id: 'begin-measurement-family-off',
        export: 'beginMeasurementFamily',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, args: {
            studySessionId: Id<'studySessions'>
            expectedSessionRevision: number
            familyKey: string
            revision: number
            coreFormCount: 2
            equivalenceVersion: string
            equivalenceDescriptorJson: string
            idempotencyKey: string
          }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          studySessionId: '99999studySessions' as Id<'studySessions'>,
          expectedSessionRevision: 1,
          familyKey: 'proved-family',
          revision: 1,
          coreFormCount: 2,
          equivalenceVersion: 'learn-v2.eq.v1',
          equivalenceDescriptorJson: '{}',
          idempotencyKey: 'proved-begin-family',
        }),
      },
      {
        id: 'get-validated-family-off',
        export: 'getValidatedMeasurementFamily',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, familyId: Id<'learnMeasurementFamilies'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnMeasurementFamilies' as Id<'learnMeasurementFamilies'>),
      },
      {
        id: 'select-unused-reserve-off',
        export: 'selectUnusedMeasurementReserve',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, familyId: Id<'learnMeasurementFamilies'>, excludedCaseIds: Id<'learnAssessmentCases'>[]) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnMeasurementFamilies' as Id<'learnMeasurementFamilies'>, []),
      },
      {
        id: 'stage-measurement-family-guard',
        export: 'stageMeasurementFamily',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, job: { checkpoint: string }, family: { totalFormCount: number, status: string, reasonCode: string }) => Promise<unknown>,
        ) => await target(ctx, { checkpoint: 'complete' }, { totalFormCount: 1, status: 'retired', reasonCode: 'retired' }),
      },
      {
        id: 'validate-measurement-family-guard',
        export: 'validateMeasurementFamily',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, job: { checkpoint: string }, family: { status: string, reasonCode: string }) => Promise<unknown>,
        ) => await target(ctx, { checkpoint: 'complete' }, { status: 'retired', reasonCode: 'retired' }),
      },
      {
        id: 'publish-measurement-family-guard',
        export: 'publishMeasurementFamily',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, job: { checkpoint: string }, family: { status: string, reasonCode: string }) => Promise<unknown>,
        ) => await target(ctx, { checkpoint: 'complete' }, { status: 'retired', reasonCode: 'retired' }),
      },
      {
        id: 'measurement-validation-error-class',
        export: 'MeasurementValidationError',
        kind: 'query',
        handler: (
          _ctx: QueryCtx,
          _args: unknown,
          target: () => unknown,
        ) => {
          try {
            target()
            return 'invoked'
          } catch (error) {
            return error instanceof Error ? `${error.name}:${error.message}` : String(error)
          }
        },
      },
      {
        id: 'quarantine-measurement-family-absent',
        export: 'quarantineMeasurementFamily',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, family: { _id: Id<'learnMeasurementFamilies'>, userId: string, learningVoidId: Id<'learningVoids'>, revision: number, recordRevision: number }, reason: string) => Promise<void>,
        ) => {
          await target(ctx, {
            _id: '99999learnMeasurementFamilies' as Id<'learnMeasurementFamilies'>,
            userId: identity.tokenIdentifier,
            learningVoidId: '99999learningVoids' as Id<'learningVoids'>,
            revision: 1,
            recordRevision: 1,
          }, 'retired')
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementScoring.ts',
    cases: [
      {
        id: 'reserve-saved-scoring-off',
        export: 'reserveSavedLearnScoring',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, submissionId: Id<'learnResponses'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnResponses' as Id<'learnResponses'>),
      },
      {
        id: 'require-saved-scoring-input-absent',
        export: 'requireSavedLearnScoringInput',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, submissionId: Id<'learnResponses'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnResponses' as Id<'learnResponses'>),
        setup: entitledLearnUser,
      },
      {
        id: 'save-model-scoring-result-absent',
        export: 'saveLearnModelScoringResult',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, executionId: Id<'learnScoringExecutions'>, result: unknown) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnScoringExecutions' as Id<'learnScoringExecutions'>, {}),
        setup: entitledLearnUser,
      },
      {
        id: 'prepare-model-scoring-non-model',
        export: 'prepareSavedLearnModelScoring',
        kind: 'query',
        handler: async (
          _ctx: QueryCtx,
          _args: unknown,
          target: (input: { response: { scoringBinding: { kind: string } } }, receipt: { dispatchedAt: number, dispatchOrdinal: number, leaseIdentityHash: string }) => Promise<unknown>,
        ) => await target(
          { response: { scoringBinding: { kind: 'keyed' } } },
          { dispatchedAt: CLOCK, dispatchOrdinal: 1, leaseIdentityHash: `sha256:${'b'.repeat(64)}` },
        ),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PublicAccess.ts',
    cases: [
      {
        id: 'require-owned-target-absent',
        export: 'requireOwnedResponseTarget',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, ref: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, { assessmentOpportunityId: '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'> }),
        setup: signedIn,
      },
      {
        id: 'require-owned-submission-absent',
        export: 'requireOwnedSubmission',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, submissionId: Id<'learnResponses'>) => Promise<unknown>,
        ) => await target(ctx, '99999learnResponses' as Id<'learnResponses'>),
        setup: signedIn,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PostSealTeaching.ts',
    cases: [
      {
        id: 'read-post-seal-citation-absent',
        export: 'readPostSealCitationForOwner',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, id: Id<'learnAssessmentOpportunities'>, sourceRef: string) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>, 'ref-1'),
        setup: signedIn,
      },
      {
        id: 'authorize-post-seal-practice-absent',
        export: 'authorizePostSealPracticeForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, req: {
            version: string
            assessmentOpportunityId: Id<'learnAssessmentOpportunities'>
            target: { responseSlotId: Id<'learnResponseSlots'> }
            expectedRevision: number
            kind: 'hint'
            idempotencyKey: string
          }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.post-seal-teaching.v1',
          assessmentOpportunityId: '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>,
          target: { responseSlotId: '99999learnResponseSlots' as Id<'learnResponseSlots'> },
          expectedRevision: 1,
          kind: 'hint',
          idempotencyKey: 'proved-post-seal-practice',
        }),
        setup: signedIn,
      },
      {
        id: 'publish-post-seal-teaching-off',
        export: 'publishPostSealTeachingForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, id: Id<'learnAssessmentOpportunities'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>),
        setup: signedIn,
      },
      {
        id: 'prepare-post-seal-practice-off',
        export: 'preparePostSealPracticeForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, id: Id<'learnAssessmentOpportunities'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>),
        setup: signedIn,
      },
      {
        id: 'read-post-seal-teaching-off',
        export: 'readPostSealTeachingForOwner',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, id: Id<'learnAssessmentOpportunities'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'>),
        setup: signedIn,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2Measurement.ts',
    cases: [
      {
        id: 'enroll-measurement-owner-absent',
        export: 'enrollLearnMeasurementForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, request: { studySessionId: Id<'studySessions'>, entryPoint: 'today' }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          studySessionId: '99999studySessions' as Id<'studySessions'>,
          entryPoint: 'today',
        }),
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2Responses.ts',
    cases: [
      {
        id: 'authorize-assistance-owner-off',
        export: 'authorizeLearnResponseAssistanceForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: { version: string, kind: 'hint', idempotencyKey: string }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.public-api.v1',
          kind: 'hint',
          idempotencyKey: 'proved-authorize-assistance',
        }),
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementRetention.ts',
    cases: [
      {
        id: 'invalidate-report-rows-empty',
        export: 'invalidateMeasurementReportRowsBatch',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, revokedAt?: number) => Promise<boolean>,
        ) => await target(ctx, identity.tokenIdentifier, CLOCK),
      },
      {
        id: 'read-void-descendants-report-rows',
        export: 'readMeasurementVoidDescendants',
        kind: 'query',
        args: { learningVoidId: v.id('learningVoids') },
        handler: async (
          ctx: QueryCtx,
          args: { learningVoidId: Id<'learningVoids'> },
          target: (ctx: QueryCtx, userId: string, learningVoidId: Id<'learningVoids'>, table: 'learnMeasurementReportRows') => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, args.learningVoidId, 'learnMeasurementReportRows'),
        setup: ordinaryLearningVoid,
      },
    ],
  },
  {
    module: 'convex/learnV2Mastery.ts',
    cases: [
      {
        id: 'accept-mastery-owner-off',
        export: 'acceptMasterySubmissionForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: unknown) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          submission: {
            version: 'learn-v2.responses.v1',
            idempotencyKey: 'proved-mastery-accept-off',
            response: {
              target: { assessmentOpportunityId: '99999learnAssessmentOpportunities' as Id<'learnAssessmentOpportunities'> },
              expectedRevision: 1,
              payload: { kind: 'text', text: 'Gravity attracts mass.' },
            },
          },
        }),
        setup: entitledLearnUser,
      },
    ],
  },
  {
    module: 'convex/learnAdaptiveCanvas.ts',
    cases: [
      {
        id: 'load-ready-canvas-standalone',
        export: 'loadReadyCanvas',
        kind: 'query',
        args: { threadId: v.id('learningThreads') },
        handler: async (
          ctx: QueryCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: QueryCtx, userId: string, threadId: Id<'learningThreads'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, args.threadId),
        setup: ordinaryAdaptiveThread,
      },
    ],
  },
  {
    module: 'convex/learnAdaptiveCommands.ts',
    cases: [
      {
        id: 'execute-thread-command',
        export: 'executeAdaptiveThreadCommand',
        kind: 'mutation',
        args: { threadId: v.id('learningThreads') },
        handler: async (
          ctx: MutationCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: MutationCtx, input: {
            threadId: Id<'learningThreads'>
            expectedRevision: number
            idempotencyKey: string
            commandName: string
            payload: Record<string, unknown>
            apply: (ctx: MutationCtx, thread: Doc<'learningThreads'>) => Promise<{ value: { ok: boolean }, revision: number }>
          }) => Promise<unknown>,
        ) => await target(ctx, {
          threadId: args.threadId,
          expectedRevision: 1,
          idempotencyKey: 'proved-thread-command-0001',
          commandName: 'pauseThread',
          payload: {},
          apply: async (mutCtx, thread) => {
            const revision = thread.revision + 1
            await mutCtx.db.patch(thread._id, { lifecycle: 'paused', revision, updatedAt: CLOCK })
            return { value: { ok: true }, revision }
          },
        }),
        setup: ordinaryAdaptiveThread,
      },
      {
        id: 'initiate-thread-deletion',
        export: 'initiateAdaptiveThreadDeletion',
        kind: 'mutation',
        args: { threadId: v.id('learningThreads') },
        handler: async (
          ctx: MutationCtx,
          args: { threadId: Id<'learningThreads'> },
          target: (ctx: MutationCtx, userId: string, threadId: Id<'learningThreads'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, args.threadId),
        setup: ordinaryAdaptiveThread,
      },
    ],
  },
]
