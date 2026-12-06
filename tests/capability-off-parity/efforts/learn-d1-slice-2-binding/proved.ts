import { v } from 'convex/values'
import { internal } from '../../../../convex/_generated/api'
import type * as pilotReferences from '../../../../convex/lib/learnV2PilotReferences'
import type * as pilotRetirementStart from '../../../../convex/lib/learnV2PilotRetirementStart'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'

const PROVED_USER_ID = 'https://fixture.invalid|d1-slice-2-proved'
const PROVED_IDENTITY = { name: 'Ordinary learner', tokenIdentifier: PROVED_USER_ID }
const SIGNED_IN = async () => ({ identity: PROVED_IDENTITY })

function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

async function seedFolder(t: Backend) {
  const folderId = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: PROVED_USER_ID,
      name: PROVED_IDENTITY.name,
      email: 'd1-proved@fixture.invalid',
    })
    return await ctx.db.insert('folders', {
      userId: PROVED_USER_ID,
      name: 'Proved ordinary folder',
      documentCount: 0,
    })
  })
  return { identity: PROVED_IDENTITY, args: { folderId: String(folderId) } }
}

async function seedFolderForUserArg(t: Backend) {
  const { args } = await seedFolder(t)
  return { args: { userId: PROVED_USER_ID, folderId: args.folderId } }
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
        return { ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { userId: PROVED_USER_ID } }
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
      setup: async () => ({ ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { count: 'not-a-number' } }),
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
        ...(options.public ? { identity: PROVED_IDENTITY } : {}),
        args: { ...(options.public ? {} : { userId: PROVED_USER_ID }), folderId: missingId('folders') },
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
        return { ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { userId: PROVED_USER_ID, name: 'Added folder' } }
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
      setup: async () => ({ ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { count: 'not-a-number' } }),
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
        ...(options.public ? { identity: PROVED_IDENTITY } : {}),
        args: { ...(options.public ? {} : { userId: PROVED_USER_ID }), messageId: missingId('messages') },
      }),
      handler: async (ctx: MutationCtx, args: { messageId: Id<'messages'> }) => {
        await ctx.db.insert('folders', { userId: PROVED_USER_ID, name: String(args.messageId), documentCount: 0 })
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
      setup: async () => ({ ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { label: 'ordinary-action' } }),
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
      setup: async () => ({ ...(options.public ? { identity: PROVED_IDENTITY } : {}), args: { count: 'not-a-number' } }),
      handler: async (_ctx: ActionCtx, args: { count: number }) => args.count,
    },
  ]
}

async function seedPilotMarker(t: Backend) {
  return await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: PROVED_USER_ID,
      name: PROVED_IDENTITY.name,
      hasPilotAuthority: true,
    })
    const folderId = await ctx.db.insert('folders', {
      userId: PROVED_USER_ID,
      name: 'Pilot folder',
      documentCount: 0,
    })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: PROVED_USER_ID,
      folderId,
      title: 'Pilot Void',
      pilotScoped: true,
      status: 'draft',
      revision: 1,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', {
      userId: PROVED_USER_ID,
      folderId,
      learningVoidId,
      creationKey: 'proved-pilot-marker',
    })
    return { markerId }
  })
}

export const provedModules: readonly ProvedModule[] = [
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
    module: 'convex/lib/learnV2PilotReferences.ts',
    cases: [
      {
        id: 'contribution-source-tables',
        export: 'contributionSourceTables',
      },
      {
        id: 'supports-pilot-tag',
        export: 'supportsPilotTag',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.supportsPilotTag) => ({
          users: target('users'),
          folders: target('folders'),
          learningVoids: target('learningVoids'),
          studySessions: target('studySessions'),
        }),
      },
      {
        id: 'pilot-string-targets',
        export: 'pilotStringTargets',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.pilotStringTargets) => ({
          epochId: [...target('epochId')],
          folderId: [...target('folderId')],
          learningVoidId: [...target('learningVoidId')],
        }),
      },
      {
        id: 'scope-fields',
        export: 'scopeFields',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.scopeFields) =>
          [...target(v.object({
            tokenIdentifier: v.string(),
            epochId: v.string(),
            folderId: v.id('folders'),
          }))],
      },
      {
        id: 'reference-targets',
        export: 'referenceTargets',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.referenceTargets) =>
          [...target(
            [{ path: 'folderId', tables: ['folders'] }],
            { folderId: '1folders' },
          )],
      },
      {
        id: 'get-pilot-scope-fields',
        export: 'getPilotScopeFields',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.getPilotScopeFields) =>
          Object.fromEntries(
            [...target().entries()]
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([table, refs]) => [table, refs.map(ref => ({ path: ref.path, tables: [...ref.tables] }))]),
          ),
      },
      {
        id: 'is-pilot-scoped-table',
        export: 'isPilotScopedTable',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.isPilotScopedTable) => ({
          users: target('users'),
          folders: target('folders'),
          learningVoids: target('learningVoids'),
          studySessions: target('studySessions'),
          accountDeletionJobs: target('accountDeletionJobs'),
        }),
      },
      {
        id: 'pilot-targets',
        export: 'pilotTargets',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.pilotTargets) =>
          [...target(
            v.object({ folderId: v.id('folders'), epochId: v.string() }),
            { folderId: '1folders', epochId: 'd1.epoch.v1' },
          )],
      },
      {
        id: 'contribution-source-reference',
        export: 'contributionSourceReference',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.contributionSourceReference) =>
          target({ sourceFeature: 'documents', sourceIdentity: '1documents' }),
      },
      {
        id: 'pending-cleanup-reference',
        export: 'pendingCleanupReference',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.pendingCleanupReference) =>
          target({ documentId: 'audio-upload:1audioOverviewUploadClaims' }),
      },
      {
        id: 'retirement-references',
        export: 'retirementReferences',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.retirementReferences) => ({
          users: [...target('users', { tokenIdentifier: PROVED_USER_ID })],
          learningVoids: [...target('learningVoids', { folderId: '1folders' })],
        }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PilotRetirementStart.ts',
    cases: [
      {
        id: 'drain-pilot-inventory-walk',
        export: 'drainPilotInventoryWalk',
        kind: 'mutation',
        args: { markerId: v.id('learnPilotFolderTombstones'), walkId: v.string() },
        setup: async (t) => {
          const { markerId } = await seedPilotMarker(t)
          await t.run(async (ctx) => {
            await ctx.db.insert('learnPilotInventoryFrontiers', {
              markerId,
              walkId: 'proved-walk',
              depth: 0,
              data: '{}',
              expiresAt: CLOCK + 60_000,
            })
          })
          return { args: { markerId, walkId: 'proved-walk' } }
        },
        handler: async (
          ctx: MutationCtx,
          args: { markerId: Id<'learnPilotFolderTombstones'>, walkId: string },
          target: typeof pilotRetirementStart.drainPilotInventoryWalk,
        ) => await target(ctx, args.markerId, args.walkId),
      },
      {
        id: 'start-pilot-retirement',
        export: 'startPilotRetirement',
        kind: 'mutation',
        args: { markerId: v.id('learnPilotFolderTombstones'), userId: v.string() },
        setup: async (t) => {
          const { markerId } = await seedPilotMarker(t)
          return { args: { markerId, userId: PROVED_USER_ID } }
        },
        handler: async (
          ctx: MutationCtx,
          args: { markerId: Id<'learnPilotFolderTombstones'>, userId: string },
          target: typeof pilotRetirementStart.startPilotRetirement,
        ) => {
          const marker = (await ctx.db.get(args.markerId))!
          await target(ctx, marker, args.userId)
          return null
        },
      },
      {
        id: 'start-next-account-pilot-retirement',
        export: 'startNextAccountPilotRetirement',
        kind: 'mutation',
        args: { userId: v.string() },
        setup: async (t) => {
          await t.run(async (ctx) => {
            await ctx.db.insert('users', {
              tokenIdentifier: PROVED_USER_ID,
              name: PROVED_IDENTITY.name,
            })
          })
          return { args: { userId: PROVED_USER_ID } }
        },
        handler: async (
          ctx: MutationCtx,
          args: { userId: string },
          target: typeof pilotRetirementStart.startNextAccountPilotRetirement,
        ) => await target(ctx, args.userId),
      },
    ],
  },
]
