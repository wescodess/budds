import { v } from 'convex/values'
import { internal } from '../../../../convex/_generated/api'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import { createResponsePrivacyReadContext } from '../../../../convex/lib/learnV2PrivacyReadContext'
import { hasLearnV2Access } from '../../../../convex/lib/learnV2Access'
import { measurementReadContext } from '../../../../convex/lib/learnV2MeasurementReadContext'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'
import { missingId, ordinaryCanvasGraph } from './fixtures'
import { helperProvedModules } from './proved-helpers'

const IDENTITY = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|proved-learner' }
const SIGNED_IN = async () => ({ identity: IDENTITY })

async function seedUser(t: Backend, options: { entitled?: boolean, tombstoned?: boolean } = {}) {
  const userId = IDENTITY.tokenIdentifier
  await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: 'Ordinary learner',
      email: 'proved-learner@fixture.invalid',
      ...(options.entitled !== undefined ? { learnV2Entitlement: { enabled: options.entitled, updatedAt: CLOCK } } : {}),
    })
    if (options.tombstoned) {
      await ctx.db.insert('accountDeletionJobs', {
        userId,
        status: 'active',
        phase: 'documents',
        startedAt: CLOCK,
        updatedAt: CLOCK,
      })
    }
  })
  return { identity: IDENTITY }
}

async function seedFolder(t: Backend) {
  const userId = IDENTITY.tokenIdentifier
  const folderId = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: userId,
      name: 'Ordinary learner',
      email: 'proved-learner@fixture.invalid',
    })
    return await ctx.db.insert('folders', {
      userId,
      name: 'Proved ordinary folder',
      documentCount: 0,
    })
  })
  return { identity: IDENTITY, args: { folderId: String(folderId) } }
}

async function seedFolderForUserArg(t: Backend) {
  const { args } = await seedFolder(t)
  return { args: { userId: IDENTITY.tokenIdentifier, folderId: args.folderId } }
}

function queryBuilderCases(exportName: string, options: { public: boolean, scoped?: boolean }): ProvedCase[] {
  const slug = exportName.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)
  const cases: ProvedCase[] = [
    {
      id: `${slug}-indexed-read`,
      export: exportName,
      args: { userId: v.string() },
      returns: v.number(),
      setup: async (t) => {
        await seedFolder(t)
        return { ...(options.public ? { identity: IDENTITY } : {}), args: { userId: IDENTITY.tokenIdentifier } }
      },
      handler: async (ctx: QueryCtx, args: { userId: string }) => {
        const rows = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', args.userId)).collect()
        return rows.length
      },
    },
    {
      id: `${slug}-handler-error`,
      export: exportName,
      args: {},
      setup: options.public ? SIGNED_IN : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity: IDENTITY } : {}), args: { count: 'not-a-number' } }),
      handler: async (_ctx: QueryCtx, args: { count: number }) => args.count,
    },
  ]
  if (options.scoped) {
    cases.push({
      id: `${slug}-scoped-loaded`,
      export: exportName,
      args: options.public ? { folderId: v.id('folders') } : { userId: v.string(), folderId: v.id('folders') },
      setup: options.public ? seedFolder : seedFolderForUserArg,
      handler: async (ctx: QueryCtx, args: { folderId: Id<'folders'> }) => {
        const folder = await ctx.db.get(args.folderId)
        return folder?.name ?? null
      },
    })
    cases.push({
      id: `${slug}-scoped-missing`,
      export: exportName,
      args: options.public ? { folderId: v.id('folders') } : { userId: v.string(), folderId: v.id('folders') },
      setup: async () => ({
        ...(options.public ? { identity: IDENTITY } : {}),
        args: { ...(options.public ? {} : { userId: IDENTITY.tokenIdentifier }), folderId: missingId('folders') },
      }),
      handler: async (ctx: QueryCtx, args: { folderId: Id<'folders'> }) => {
        const folder = await ctx.db.get(args.folderId)
        return folder?.name ?? null
      },
    })
  }
  return cases
}

function mutationBuilderCases(exportName: string, options: { public: boolean, scoped?: boolean }): ProvedCase[] {
  const slug = exportName.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)
  const cases: ProvedCase[] = [
    {
      id: `${slug}-read-write-schedule`,
      export: exportName,
      args: { userId: v.string(), name: v.string() },
      returns: v.number(),
      setup: async (t) => {
        await seedFolder(t)
        return { ...(options.public ? { identity: IDENTITY } : {}), args: { userId: IDENTITY.tokenIdentifier, name: 'Added folder' } }
      },
      handler: async (ctx: MutationCtx, args: { userId: string, name: string }) => {
        const existing = await ctx.db.query('folders').withIndex('by_userId', q => q.eq('userId', args.userId)).collect()
        await ctx.db.insert('folders', { userId: args.userId, name: args.name, documentCount: 0 })
        await ctx.scheduler.runAfter(0, internal.rateLimits.cleanupExpired, {})
        return existing.length + 1
      },
    },
    {
      id: `${slug}-handler-error`,
      export: exportName,
      args: {},
      setup: options.public ? SIGNED_IN : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity: IDENTITY } : {}), args: { count: 'not-a-number' } }),
      handler: async (_ctx: MutationCtx, args: { count: number }) => args.count,
    },
  ]
  if (options.scoped) {
    cases.push({
      id: `${slug}-scoped-load-before-write`,
      export: exportName,
      args: options.public ? { folderId: v.id('folders') } : { userId: v.string(), folderId: v.id('folders') },
      setup: options.public ? seedFolder : seedFolderForUserArg,
      handler: async (ctx: MutationCtx, args: { folderId: Id<'folders'> }) => {
        const folder = await ctx.db.get(args.folderId)
        if (!folder) return false
        await ctx.db.patch(args.folderId, { name: 'Renamed ordinary folder' })
        return true
      },
    })
    cases.push({
      id: `${slug}-scoped-unloaded-child`,
      export: exportName,
      args: options.public ? { messageId: v.id('messages') } : { userId: v.string(), messageId: v.id('messages') },
      setup: async () => ({
        ...(options.public ? { identity: IDENTITY } : {}),
        args: { ...(options.public ? {} : { userId: IDENTITY.tokenIdentifier }), messageId: missingId('messages') },
      }),
      handler: async (ctx: MutationCtx, args: { messageId: Id<'messages'> }) => {
        await ctx.db.insert('folders', { userId: IDENTITY.tokenIdentifier, name: String(args.messageId), documentCount: 0 })
        return true
      },
    })
  }
  return cases
}

function actionBuilderCases(exportName: string, options: { public: boolean }): ProvedCase[] {
  const slug = exportName.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)
  return [
    {
      id: `${slug}-return-and-schedule`,
      export: exportName,
      args: { label: v.string() },
      returns: v.string(),
      setup: async () => ({ ...(options.public ? { identity: IDENTITY } : {}), args: { label: 'ordinary-action' } }),
      handler: async (ctx: ActionCtx, args: { label: string }) => {
        await ctx.scheduler.runAfter(0, internal.rateLimits.cleanupExpired, {})
        return `ok:${args.label}`
      },
    },
    {
      id: `${slug}-scoped-folder`,
      export: exportName,
      args: options.public ? { folderId: v.id('folders') } : { userId: v.string(), folderId: v.id('folders') },
      setup: options.public ? seedFolder : seedFolderForUserArg,
      handler: async (_ctx: ActionCtx, args: { folderId: Id<'folders'> }) => String(args.folderId),
    },
    {
      id: `${slug}-handler-error`,
      export: exportName,
      args: {},
      setup: options.public ? SIGNED_IN : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity: IDENTITY } : {}), args: { count: 'not-a-number' } }),
      handler: async (_ctx: ActionCtx, args: { count: number }) => args.count,
    },
  ]
}

export const provedModules: ProvedModule[] = [
  {
    module: 'convex/lib/auth.ts',
    cases: [
      {
        id: 'require-signed-in',
        export: 'requireAuth',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'require-anonymous',
        export: 'requireAuth',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'require-tombstoned',
        export: 'requireAuth',
        kind: 'mutation',
        setup: async t => await seedUser(t, { tombstoned: true }),
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'optional-anonymous',
        export: 'getOptionalAuthUserId',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<string | null>) => await target(ctx),
      },
      {
        id: 'optional-signed-in-action',
        export: 'getOptionalAuthUserId',
        kind: 'action',
        setup: SIGNED_IN,
        handler: async (ctx: ActionCtx, _args: unknown, target: (ctx: ActionCtx) => Promise<string | null>) => await target(ctx),
      },
      {
        id: 'optional-tombstoned-action',
        export: 'getOptionalAuthUserId',
        kind: 'action',
        setup: async t => await seedUser(t, { tombstoned: true }),
        handler: async (ctx: ActionCtx, _args: unknown, target: (ctx: ActionCtx) => Promise<string | null>) => await target(ctx),
      },
    ],
  },
  {
    module: 'convex/lib/pilotSpaceFunctions.ts',
    builders: {
      query: 'query',
      mutation: 'mutation',
      action: 'action',
      internalQuery: 'internalQuery',
      internalMutation: 'internalMutation',
      internalAction: 'internalAction',
      pilotQuery: 'query',
      pilotMutation: 'mutation',
      pilotInternalQuery: 'internalQuery',
      pilotInternalMutation: 'internalMutation',
    },
    extraRead: { component: '', source: 'learnPilotFolderTombstones.by_userId_and_provisionedOnly' },
    cases: [
      ...queryBuilderCases('query', { public: true, scoped: true }),
      ...mutationBuilderCases('mutation', { public: true, scoped: true }),
      ...actionBuilderCases('action', { public: true }),
      ...queryBuilderCases('internalQuery', { public: false, scoped: true }),
      ...mutationBuilderCases('internalMutation', { public: false, scoped: true }),
      ...actionBuilderCases('internalAction', { public: false }),
      ...queryBuilderCases('pilotQuery', { public: true }),
      ...mutationBuilderCases('pilotMutation', { public: true }),
      ...queryBuilderCases('pilotInternalQuery', { public: false }),
      ...mutationBuilderCases('pilotInternalMutation', { public: false }),
    ],
  },
  {
    module: 'convex/lib/learnV2Access.ts',
    cases: [
      {
        id: 'has-access-missing-user',
        export: 'hasLearnV2Access',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, token: string) => Promise<boolean>) =>
          await target(ctx, IDENTITY.tokenIdentifier),
      },
      {
        id: 'has-access-unentitled',
        export: 'hasLearnV2Access',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: false }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, token: string) => Promise<boolean>) =>
          await target(ctx, IDENTITY.tokenIdentifier),
      },
      {
        id: 'has-access-entitled',
        export: 'hasLearnV2Access',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, token: string) => Promise<boolean>) =>
          await target(ctx, IDENTITY.tokenIdentifier),
      },
      {
        id: 'has-access-tombstoned',
        export: 'hasLearnV2Access',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true, tombstoned: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, token: string) => Promise<boolean>) =>
          await target(ctx, IDENTITY.tokenIdentifier),
      },
      {
        id: 'has-access-measurement-read-context',
        export: 'hasLearnV2Access',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, token: string) => Promise<boolean>) => {
          const scoped = measurementReadContext(ctx, IDENTITY.tokenIdentifier)
          const first = await target(scoped, IDENTITY.tokenIdentifier)
          const second = await target(scoped, IDENTITY.tokenIdentifier)
          return { first, second }
        },
      },
      {
        id: 'public-status-anonymous',
        export: 'getLearnV2PublicStatus',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<unknown>) => await target(ctx),
      },
      {
        id: 'public-status-entitled',
        export: 'getLearnV2PublicStatus',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<unknown>) => await target(ctx),
      },
      {
        id: 'public-status-tombstoned',
        export: 'getLearnV2PublicStatus',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true, tombstoned: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<unknown>) => await target(ctx),
      },
      {
        id: 'require-query-anonymous',
        export: 'requireLearnV2QueryAccess',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'require-query-entitled',
        export: 'requireLearnV2QueryAccess',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'require-mutation-anonymous',
        export: 'requireLearnV2MutationAccess',
        kind: 'mutation',
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'require-mutation-entitled',
        export: 'requireLearnV2MutationAccess',
        kind: 'mutation',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: MutationCtx, _args: unknown, target: (ctx: MutationCtx) => Promise<string>) => await target(ctx),
      },
      {
        id: 'observed-learn-owner',
        export: 'observedLearnOwner',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string) => Doc<'users'> | null | undefined) => {
          const before = target(ctx, IDENTITY.tokenIdentifier)
          await hasLearnV2Access(ctx, IDENTITY.tokenIdentifier)
          const after = target(ctx, IDENTITY.tokenIdentifier)
          return { before: before ?? null, afterFound: after !== null && after !== undefined }
        },
      },
      {
        id: 'observed-today-admission',
        export: 'observedTodayAdmission',
        kind: 'query',
        setup: async t => await seedUser(t, { entitled: true }),
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, ref: { studySessionId: Id<'studySessions'> } | { canvasThreadId: Id<'learningThreads'> }) => unknown,
        ) => {
          const before = target(ctx, IDENTITY.tokenIdentifier, { studySessionId: missingId('studySessions') as Id<'studySessions'> })
          await hasLearnV2Access(ctx, IDENTITY.tokenIdentifier)
          const bySession = target(ctx, IDENTITY.tokenIdentifier, { studySessionId: missingId('studySessions') as Id<'studySessions'> })
          const byThread = target(ctx, IDENTITY.tokenIdentifier, { canvasThreadId: missingId('learningThreads') as Id<'learningThreads'> })
          return { before: before ?? null, bySession, byThread }
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PrivacyReadContext.ts',
    cases: [
      { id: 'budget-constant', export: 'RESPONSE_PRIVACY_READ_BUDGET' },
      {
        id: 'create-context-reads-and-after-write',
        export: 'createResponsePrivacyReadContext',
        kind: 'mutation',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: MutationCtx,
          args: { folderId: Id<'folders'> },
          target: typeof createResponsePrivacyReadContext,
        ) => {
          const scope = target(ctx, IDENTITY.tokenIdentifier, 8)
          const first = await scope.ctx.db.get(args.folderId)
          const cached = await scope.ctx.db.get(args.folderId)
          const readsBefore = scope.reads
          scope.afterWrite(String(args.folderId))
          const after = await scope.ctx.db.get(args.folderId)
          return { firstName: first?.name ?? null, cachedName: cached?.name ?? null, readsBefore, readsAfter: scope.reads, afterName: after?.name ?? null }
        },
      },
      {
        id: 'create-context-exhausted-strict',
        export: 'createResponsePrivacyReadContext',
        kind: 'query',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { folderId: Id<'folders'> },
          target: typeof createResponsePrivacyReadContext,
        ) => {
          const scope = target(ctx, IDENTITY.tokenIdentifier, 0, { throwOnBudgetExhaustion: true })
          return await scope.ctx.db.get(args.folderId)
        },
      },
      {
        id: 'response-context-fresh-and-nested',
        export: 'responsePrivacyReadContext',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx, userId: string) => QueryCtx) => {
          const first = target(ctx, IDENTITY.tokenIdentifier)
          const nested = target(first, IDENTITY.tokenIdentifier)
          return first === nested
        },
      },
      {
        id: 'invalidate-context',
        export: 'invalidateResponsePrivacyReadContext',
        kind: 'query',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (ctx: QueryCtx, args: { folderId: Id<'folders'> }, target: (ctx: QueryCtx) => void) => {
          const scope = createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 4)
          await scope.ctx.db.get(args.folderId)
          target(scope.ctx)
          await scope.ctx.db.get(args.folderId)
          return scope.reads
        },
      },
      {
        id: 'budget-exhausted-check',
        export: 'privacyReadBudgetExhausted',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => {
          const plain = target(ctx)
          const zero = target(createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 0).ctx)
          const open = target(createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 2).ctx)
          return { plain, zero, open }
        },
      },
      {
        id: 'remaining-budget-check',
        export: 'remainingPrivacyReadBudget',
        kind: 'query',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (ctx: QueryCtx, args: { folderId: Id<'folders'> }, target: (ctx: QueryCtx) => number) => {
          const plain = target(ctx)
          const scope = createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 5)
          const before = target(scope.ctx)
          await scope.ctx.db.get(args.folderId)
          const after = target(scope.ctx)
          return { plain, before, after }
        },
      },
      {
        id: 'propagates-budget-check',
        export: 'propagatesResponseReadBudget',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => boolean) => ({
          plain: target(ctx),
          nonStrict: target(createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 4).ctx),
          strict: target(createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 4, { throwOnBudgetExhaustion: true }).ctx),
        }),
      },
      {
        id: 'privacy-read-memo-and-exhausted',
        export: 'privacyRead',
        kind: 'query',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { folderId: Id<'folders'> },
          target: <T>(ctx: QueryCtx, userId: string, key: readonly unknown[], unavailable: T, read: (ctx: QueryCtx) => Promise<T>) => Promise<T>,
        ) => {
          let calls = 0
          const scope = createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 4)
          const first = await target(scope.ctx, IDENTITY.tokenIdentifier, ['folder', args.folderId], null, async (scoped) => {
            calls++
            return (await scoped.db.get(args.folderId))?.name ?? null
          })
          const second = await target(scope.ctx, IDENTITY.tokenIdentifier, ['folder', args.folderId], null, async () => {
            calls++
            return 'unexpected'
          })
          const zero = createResponsePrivacyReadContext(ctx, IDENTITY.tokenIdentifier, 0)
          const fallback = await target(zero.ctx, IDENTITY.tokenIdentifier, ['exhausted'], 'unavailable', async () => 'unexpected')
          return { first, second, calls, fallback }
        },
      },
    ],
  },
  {
    module: 'shared/learn-v2-measurement-storage-manifest.ts',
    cases: [
      { id: 'capabilities-off', export: 'LEARN_MEASUREMENT_CAPABILITIES' },
      { id: 'storage-version', export: 'LEARN_MEASUREMENT_STORAGE_VERSION' },
      { id: 'post-seal-storage-version', export: 'LEARN_V2_POST_SEAL_STORAGE_VERSION' },
      { id: 'storage-limits', export: 'LEARN_MEASUREMENT_STORAGE_LIMITS' },
      { id: 'source-registrations', export: 'LEARN_MEASUREMENT_SOURCE_REGISTRATIONS' },
      { id: 'interjection-registrations', export: 'LEARN_ARTIFACT_INTERJECTION_REGISTRATIONS' },
    ],
  },
  {
    module: 'convex/lib/learnV2TeachingReads.ts',
    cases: [
      {
        id: 'define-teaching-read-query',
        export: 'defineTeachingRead',
        kind: 'query',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: QueryCtx,
          args: { folderId: Id<'folders'> },
          target: (def: {
            name: string
            args: { folderId: ReturnType<typeof v.id<'folders'>> }
            scope: () => Promise<null>
            handler: (c: QueryCtx, a: { folderId: Id<'folders'> }) => Promise<string | null>
          }) => { query: { handler: (c: QueryCtx, a: { folderId: Id<'folders'> }) => Promise<string | null> } },
        ) => {
          const read = target({
            name: 'proved.teachingRead',
            args: { folderId: v.id('folders') },
            scope: async () => null,
            handler: async (innerCtx, innerArgs) => (await innerCtx.db.get(innerArgs.folderId))?.name ?? null,
          })
          return await read.query.handler(ctx, args)
        },
      },
      {
        id: 'define-teaching-read-delivery',
        export: 'defineTeachingRead',
        kind: 'mutation',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: MutationCtx,
          args: { folderId: Id<'folders'> },
          target: (def: {
            name: string
            args: { folderId: ReturnType<typeof v.id<'folders'>> }
            metadataPreparation?: boolean
            scope: () => Promise<null>
            handler: (c: QueryCtx, a: { folderId: Id<'folders'> }) => Promise<string | null>
          }) => {
            delivery: { handler: (c: MutationCtx, a: { folderId: Id<'folders'>, idempotencyKey: string }) => Promise<unknown> }
            preparation: { handler: (c: MutationCtx, a: { folderId: Id<'folders'>, idempotencyKey: string }) => Promise<unknown> }
          },
        ) => {
          const read = target({
            name: 'proved.teachingDelivery',
            args: { folderId: v.id('folders') },
            metadataPreparation: true,
            scope: async () => null,
            handler: async (innerCtx, innerArgs) => (await innerCtx.db.get(innerArgs.folderId))?.name ?? null,
          })
          const delivered = await read.delivery.handler(ctx, { ...args, idempotencyKey: 'proved_delivery_01' })
          const prepared = await read.preparation.handler(ctx, { ...args, idempotencyKey: 'proved_prep_01' })
          return { delivered, prepared }
        },
      },
      {
        id: 'define-teaching-mutation',
        export: 'defineTeachingMutation',
        kind: 'mutation',
        setup: seedFolder,
        args: { folderId: v.id('folders') },
        handler: async (
          ctx: MutationCtx,
          args: { folderId: Id<'folders'> },
          target: (def: {
            name: string
            args: { folderId: ReturnType<typeof v.id<'folders'>> }
            scope: () => Promise<null>
            handler: (c: MutationCtx, a: { folderId: Id<'folders'> }) => Promise<string | null>
          }) => { handler: (c: MutationCtx, a: { folderId: Id<'folders'> }) => Promise<string | null> },
        ) => {
          const wrapped = target({
            name: 'proved.teachingMutation',
            args: { folderId: v.id('folders') },
            scope: async () => null,
            handler: async (innerCtx, innerArgs) => (await innerCtx.db.get(innerArgs.folderId))?.name ?? null,
          })
          return await wrapped.handler(ctx, args)
        },
      },
      {
        id: 'assert-ordinary-teaching-read',
        export: 'assertOrdinaryTeachingRead',
        kind: 'query',
        setup: SIGNED_IN,
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (c: QueryCtx, uid: string, scope: () => Promise<null>) => Promise<void>,
        ) => {
          await target(ctx, IDENTITY.tokenIdentifier, async () => null)
          return true
        },
      },
    ],
  },
  {
    module: 'server/utils/pilot-space-route.ts',
    routeWrappers: ['definePilotRoute'],
    cases: [
      {
        id: 'define-pilot-route-return',
        export: 'definePilotRoute',
        handler: async () => ({ ok: true, status: 'ordinary' }),
      },
      {
        id: 'define-pilot-route-error',
        export: 'definePilotRoute',
        handler: async () => {
          throw new Error('probe-route-error')
        },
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
        ) => await target(ctx, IDENTITY.tokenIdentifier, {
          version: 'learn-v2.public-api.v1',
          kind: 'hint',
          idempotencyKey: 'proved-authorize-assistance',
        }),
        setup: t => seedUser(t, { entitled: true }),
      },
      {
        id: 'terminalize-response-owner-off',
        export: 'terminalizeLearnResponseForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: {
            version: string
            target: { assessmentOpportunityId: Id<'learnAssessmentOpportunities'> }
            expectedRevision: number
            reason: 'abandoned'
            idempotencyKey: string
          }) => Promise<unknown>,
        ) => await target(ctx, IDENTITY.tokenIdentifier, {
          version: 'learn-v2.public-api.v1',
          target: { assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> },
          expectedRevision: 1,
          reason: 'abandoned',
          idempotencyKey: 'proved-terminalize-response',
        }),
        setup: t => seedUser(t, { entitled: true }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2DueWorkQueue.ts',
    cases: [
      { id: 'due-work-max-attempts', export: 'LEARN_DUE_WORK_MAX_ATTEMPTS' },
      { id: 'due-work-max-recovery-attempts', export: 'LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS' },
      { id: 'due-work-lease-ms', export: 'LEARN_DUE_WORK_LEASE_MS' },
      { id: 'due-work-hour-ms', export: 'LEARN_DUE_WORK_HOUR_MS' },
      {
        id: 'due-work-backoff',
        export: 'learnDueWorkBackoff',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (attempts: number) => number) => [target(0), target(1), target(5)],
      },
      {
        id: 'due-work-recovery-backoff',
        export: 'learnDueWorkRecoveryBackoff',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: (attempts: number) => number) => [target(0), target(1), target(5)],
      },
      {
        id: 'due-work-enabled-off',
        export: 'learnDueWorkEnabled',
        kind: 'query',
        handler: async (_ctx: QueryCtx, _args: unknown, target: () => boolean) => target(),
      },
      {
        id: 'enqueue-due-work-off',
        export: 'enqueueLearnDueWork',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, input: { userId: string, key: string, kind: 'assignment', dueAt: number }) => Promise<void>,
        ) => {
          await target(ctx, { userId: IDENTITY.tokenIdentifier, key: 'proved-due-work', kind: 'assignment', dueAt: CLOCK })
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2SessionStates.ts',
    cases: [
      {
        id: 'get-learn-session-ordinary',
        export: 'getLearnSession',
        kind: 'query',
        args: { studySessionId: v.id('studySessions') },
        handler: async (
          ctx: QueryCtx,
          args: { studySessionId: Id<'studySessions'> },
          target: (ctx: QueryCtx, id: Id<'studySessions'>) => Promise<Doc<'studySessions'> | null>,
        ) => await target(ctx, args.studySessionId),
        setup: async (t) => {
          await seedUser(t, { entitled: true })
          const { studySessionId } = await ordinaryCanvasGraph(t, IDENTITY.tokenIdentifier)
          return { args: { studySessionId } }
        },
      },
      {
        id: 'read-learn-session-from-original',
        export: 'readLearnSessionFromOriginal',
        kind: 'query',
        args: { studySessionId: v.id('studySessions') },
        handler: async (
          ctx: QueryCtx,
          args: { studySessionId: Id<'studySessions'> },
          target: (ctx: QueryCtx, row: Doc<'studySessions'>) => Promise<Doc<'studySessions'> | null>,
        ) => {
          const row = (await ctx.db.get(args.studySessionId))!
          return await target(ctx, row)
        },
        setup: async (t) => {
          await seedUser(t, { entitled: true })
          const { studySessionId } = await ordinaryCanvasGraph(t, IDENTITY.tokenIdentifier)
          return { args: { studySessionId } }
        },
      },
      {
        id: 'patch-learn-session-ordinary',
        export: 'patchLearnSession',
        kind: 'mutation',
        args: { studySessionId: v.id('studySessions') },
        handler: async (
          ctx: MutationCtx,
          args: { studySessionId: Id<'studySessions'> },
          target: (ctx: MutationCtx, id: Id<'studySessions'>, patch: { status: 'in_progress' }) => Promise<void>,
        ) => {
          const row = (await ctx.db.get(args.studySessionId))!
          await target(ctx, row._id, { status: 'in_progress' })
          return true
        },
        setup: async (t) => {
          await seedUser(t, { entitled: true })
          const { studySessionId } = await ordinaryCanvasGraph(t, IDENTITY.tokenIdentifier)
          return { args: { studySessionId } }
        },
      },
      {
        id: 'insert-learn-session-ordinary',
        export: 'insertLearnSession',
        kind: 'mutation',
        args: { studyPlanRevisionId: v.id('studyPlanRevisions'), primaryObjectiveId: v.id('learnObjectives') },
        handler: async (
          ctx: MutationCtx,
          args: { studyPlanRevisionId: Id<'studyPlanRevisions'>, primaryObjectiveId: Id<'learnObjectives'> },
          target: (ctx: MutationCtx, fields: Omit<Doc<'studySessions'>, '_id' | '_creationTime' | 'hasCompactState'>) => Promise<Id<'studySessions'>>,
        ) => await target(ctx, {
          userId: IDENTITY.tokenIdentifier,
          studyPlanRevisionId: args.studyPlanRevisionId,
          primaryObjectiveId: args.primaryObjectiveId,
          status: 'planned',
          revision: 1,
          scheduledStartAt: CLOCK,
          scheduledEndAt: CLOCK + 900_000,
          timezone: 'UTC',
          placementKind: 'learning',
        }),
        setup: async (t) => {
          await seedUser(t, { entitled: true })
          const { studyPlanRevisionId, objectiveId } = await ordinaryCanvasGraph(t, IDENTITY.tokenIdentifier)
          return { args: { studyPlanRevisionId, primaryObjectiveId: objectiveId } }
        },
      },
      {
        id: 'delete-learn-session-ordinary',
        export: 'deleteLearnSession',
        kind: 'mutation',
        args: { studySessionId: v.id('studySessions') },
        handler: async (
          ctx: MutationCtx,
          args: { studySessionId: Id<'studySessions'> },
          target: (ctx: MutationCtx, id: Id<'studySessions'>) => Promise<void>,
        ) => {
          await target(ctx, args.studySessionId)
          return true
        },
        setup: async (t) => {
          await seedUser(t, { entitled: true })
          const { studySessionId } = await ordinaryCanvasGraph(t, IDENTITY.tokenIdentifier)
          return { args: { studySessionId } }
        },
      },
      {
        id: 'legacy-learn-session-reads',
        export: 'legacyLearnSessionReads',
        kind: 'query',
        handler: async (ctx: QueryCtx, _args: unknown, target: (ctx: QueryCtx) => { remaining: number, incomplete: number }) => {
          const state = target(ctx)
          return { remaining: state.remaining, incomplete: state.incomplete }
        },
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
        ) => await target(ctx, IDENTITY.tokenIdentifier, {
          submission: {
            version: 'learn-v2.responses.v1',
            idempotencyKey: 'proved-mastery-accept-off',
            response: {
              target: { assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> },
              expectedRevision: 1,
              payload: { kind: 'text', text: 'Gravity attracts mass.' },
            },
          },
        }),
        setup: t => seedUser(t, { entitled: true }),
      },
    ],
  },
  ...helperProvedModules,
]
