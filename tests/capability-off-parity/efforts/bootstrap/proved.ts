import { v } from 'convex/values'
import { internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'

type Auth = (ctx: QueryCtx | MutationCtx | ActionCtx) => Promise<string | null>
const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|learner' }
const signedIn = async () => ({ identity })

function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

async function tombstoned(t: Backend) {
  await t.run(async (ctx) => {
    await ctx.db.insert('accountDeletionJobs', { userId: identity.tokenIdentifier, status: 'active', phase: 'documents', startedAt: CLOCK, updatedAt: CLOCK })
  })
  return { identity }
}

async function seedFolder(t: Backend) {
  const folderId = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: 'bootstrap-proved@fixture.invalid',
    })
    return await ctx.db.insert('folders', {
      userId: identity.tokenIdentifier,
      name: 'Proved ordinary folder',
      documentCount: 0,
    })
  })
  return { identity, args: { folderId: String(folderId) } }
}

async function seedFolderForUserArg(t: Backend) {
  const { args } = await seedFolder(t)
  return { args: { userId: identity.tokenIdentifier, folderId: args.folderId } }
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
        return { ...(options.public ? { identity } : {}), args: { userId: identity.tokenIdentifier } }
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
      setup: options.public ? signedIn : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity } : {}), args: { count: 'not-a-number' } }),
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
        ...(options.public ? { identity } : {}),
        args: { ...(options.public ? {} : { userId: identity.tokenIdentifier }), folderId: missingId('folders') },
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
        return { ...(options.public ? { identity } : {}), args: { userId: identity.tokenIdentifier, name: 'Added folder' } }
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
      setup: options.public ? signedIn : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity } : {}), args: { count: 'not-a-number' } }),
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
        ...(options.public ? { identity } : {}),
        args: { ...(options.public ? {} : { userId: identity.tokenIdentifier }), messageId: missingId('messages') },
      }),
      handler: async (ctx: MutationCtx, args: { messageId: Id<'messages'> }) => {
        await ctx.db.insert('folders', { userId: identity.tokenIdentifier, name: String(args.messageId), documentCount: 0 })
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
      setup: async () => ({ ...(options.public ? { identity } : {}), args: { label: 'ordinary-action' } }),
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
      setup: options.public ? signedIn : undefined,
      handler: async () => {
        throw new Error(`probe-error:${exportName}`)
      },
    },
    {
      id: `${slug}-arg-rejection`,
      export: exportName,
      args: { count: v.number() },
      setup: async () => ({ ...(options.public ? { identity } : {}), args: { count: 'not-a-number' } }),
      handler: async (_ctx: ActionCtx, args: { count: number }) => args.count,
    },
  ]
}

const call = (ctx: QueryCtx | MutationCtx | ActionCtx, _args: unknown, target: Auth) => target(ctx)

export const provedModules: ProvedModule[] = [
  {
    module: 'convex/lib/auth.ts',
    cases: [
      { id: 'require-signed-in', export: 'requireAuth', kind: 'query', handler: call, setup: signedIn },
      { id: 'require-anonymous', export: 'requireAuth', kind: 'query', handler: call },
      { id: 'require-tombstoned', export: 'requireAuth', kind: 'mutation', handler: call, setup: tombstoned },
      { id: 'optional-anonymous', export: 'getOptionalAuthUserId', kind: 'query', handler: call },
      { id: 'optional-signed-in-action', export: 'getOptionalAuthUserId', kind: 'action', handler: call, setup: signedIn },
      { id: 'optional-tombstoned-action', export: 'getOptionalAuthUserId', kind: 'action', handler: call, setup: tombstoned },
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
    module: 'shared/learn-v2-measurement-storage-manifest.ts',
    cases: [
      { id: 'capabilities-off', export: 'LEARN_MEASUREMENT_CAPABILITIES' },
    ],
  },
]
