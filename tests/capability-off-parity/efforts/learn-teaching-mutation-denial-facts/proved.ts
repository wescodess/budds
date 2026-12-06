import { v } from 'convex/values'
import { api, internal } from '../../../../convex/_generated/api'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'

const identity = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|teaching-mutation-proved' }

const signedIn = async () => ({ identity })

function missingId(table: string, counter = 19_999) {
  return `${counter}${table}`
}

async function seedFolder(t: Backend) {
  const folderId = await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      tokenIdentifier: identity.tokenIdentifier,
      name: identity.name,
      email: 'teaching-mutation-proved@fixture.invalid',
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

async function entitledLearnUser(t: Backend) {
  await t.withIdentity(identity).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  return { identity }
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

export const provedModules: ProvedModule[] = [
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
    module: 'convex/lib/learnV2HelpAdmission.ts',
    cases: [
      {
        id: 'admit-help-owner',
        export: 'admitLearnHelpForOwner',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-admit-owner',
          scope: null,
        }),
        setup: signedIn,
      },
      {
        id: 'admit-help-current-user',
        export: 'admitLearnHelpForCurrentUser',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-admit-current-user',
          scope: null,
        }),
        setup: signedIn,
      },
      {
        id: 'admit-scoped-help',
        export: 'admitScopedLearnHelp',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-admit-scoped',
          scope: null,
        }),
        setup: signedIn,
      },
      {
        id: 'inspect-help-owner',
        export: 'inspectLearnHelpForOwner',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, input: { version: string, kind: 'replay', idempotencyKey: string, scope: null }) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          version: 'learn-v2.help-admission.v1',
          kind: 'replay',
          idempotencyKey: 'proved-inspect-owner',
          scope: null,
        }),
        setup: signedIn,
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
        id: 'has-open-learn-help',
        export: 'hasOpenLearnHelp',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string) => Promise<boolean>,
        ) => await target(ctx, identity.tokenIdentifier),
        setup: signedIn,
      },
      {
        id: 'uncancelled-learn-check-phase',
        export: 'uncancelledLearnCheckPhase',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, phase: 'test_open', scope: undefined) => { take: (n: number) => Promise<unknown[]> },
        ) => await target(ctx, identity.tokenIdentifier, 'test_open', undefined).take(1),
        setup: signedIn,
      },
      {
        id: 'collect-non-ledger-open-checks',
        export: 'collectNonLedgerOpenChecks',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, now: number, baselineSessionContent: null) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, CLOCK, null),
        setup: signedIn,
      },
      {
        id: 'capture-today-teaching-scope',
        export: 'captureTodayTeachingScope',
        kind: 'mutation',
        handler: async (
          ctx: MutationCtx,
          _args: unknown,
          target: (ctx: MutationCtx, userId: string, id: Id<'learningVoids'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, missingId('learningVoids') as Id<'learningVoids'>),
        setup: signedIn,
      },
      {
        id: 'relevant-open-learn-check',
        export: 'relevantOpenLearnCheck',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, opportunity: Pick<Doc<'learnAssessmentOpportunities'>, '_id' | 'learningVoidId' | 'contextPins'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, {
          _id: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
          learningVoidId: missingId('learningVoids') as Id<'learningVoids'>,
          contextPins: { kind: 'planned_measurement', studyPlanId: missingId('studyPlans') as Id<'studyPlans'>, studyPlanRevisionId: missingId('studyPlanRevisions') as Id<'studyPlanRevisions'>, planRevision: 1, planRecordRevision: 1 },
        }),
        setup: signedIn,
      },
      {
        id: 'read-teaching-disclosure-checks',
        export: 'readTeachingDisclosureChecks',
        kind: 'query',
        handler: async (
          ctx: QueryCtx,
          _args: unknown,
          target: (ctx: QueryCtx, userId: string, baselineSessionContent: null, readScope: () => Promise<null>, session: Pick<Doc<'studySessions'>, '_id'>) => Promise<unknown>,
        ) => await target(ctx, identity.tokenIdentifier, null, async () => null, {
          _id: missingId('studySessions') as Id<'studySessions'>,
        }),
        setup: signedIn,
      },
    ],
  },
]
