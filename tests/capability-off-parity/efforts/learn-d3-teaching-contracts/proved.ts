import { v } from 'convex/values'
import { api, internal } from '../../../../convex/_generated/api'
import type * as pilotReferences from '../../../../convex/lib/learnV2PilotReferences'
import type * as pilotRetirementStart from '../../../../convex/lib/learnV2PilotRetirementStart'
import type * as pilotDeliveryWindow from '../../../../convex/lib/learnV2PilotDeliveryWindow'
import type * as measurementChecks from '../../../../convex/lib/learnV2MeasurementChecks'
import type * as todayAdmission from '../../../../convex/lib/learnV2TodayAdmission'
import type * as sessionStates from '../../../../convex/lib/learnV2SessionStates'
import type * as planPins from '../../../../convex/lib/learnV2PlanPins'
import type * as helpAdmission from '../../../../convex/lib/learnV2HelpAdmission'
import type * as measurementDueWork from '../../../../convex/lib/learnV2MeasurementDueWork'
import type * as assessmentDisclosure from '../../../../convex/lib/learnV2AssessmentDisclosure'
import type * as delayedDelivery from '../../../../convex/lib/learnV2DelayedDelivery'
import type * as measurement from '../../../../convex/lib/learnV2Measurement'
import type * as nitroHelpAdmission from '../../../../server/utils/learn-v2-help-admission'
import type * as pilotSpaceRoute from '../../../../server/utils/pilot-space-route'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'

const PROVED_USER_ID = 'https://fixture.invalid|d1-slice-5-proved'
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
      email: 'd1-slice5-proved@fixture.invalid',
    })
    return await ctx.db.insert('folders', {
      userId: PROVED_USER_ID,
      name: 'Proved ordinary folder',
      documentCount: 0,
    })
  })
  return { identity: PROVED_IDENTITY, args: { folderId: String(folderId) } }
}

async function entitledLearnUser(t: Backend) {
  await t.withIdentity(PROVED_IDENTITY).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: PROVED_USER_ID, enabled: true })
  return { identity: PROVED_IDENTITY }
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
      creationKey: 'd1-slice5-marker-01',
    })
    return { markerId }
  })
}

async function seedOrdinarySession(t: Backend) {
  return await t.run(async (ctx) => {
    const folderId = await ctx.db.insert('folders', { userId: PROVED_USER_ID, name: 'Sessions', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId: PROVED_USER_ID, folderId, title: 'Session Void', status: 'active', revision: 1, createdAt: CLOCK, updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: PROVED_USER_ID, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId: PROVED_USER_ID, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: CLOCK, updatedAt: CLOCK,
    })
    const objectiveId = await ctx.db.insert('learnObjectives', {
      userId: PROVED_USER_ID, blueprintRevisionId, order: 0, title: 'Objective 1',
    })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: PROVED_USER_ID, learningVoidId, revision: 1, createdAt: CLOCK })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', {
      userId: PROVED_USER_ID, studyPlanId, learningVoidId, blueprintRevisionId, blueprintRecordRevision: 1,
      revision: 1, recordRevision: 1, status: 'accepted', createdAt: CLOCK,
    })
    const sessionId = await ctx.db.insert('studySessions', {
      userId: PROVED_USER_ID, studyPlanRevisionId, primaryObjectiveId: objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: CLOCK + 60_000,
    })
    return { learningVoidId, studyPlanRevisionId, objectiveId, sessionId }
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
      { id: 'contribution-source-tables', export: 'contributionSourceTables' },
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
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotReferences.getPilotScopeFields) => {
          const scope = target()
          const ordinaryTables = ['folders', 'documents', 'users', 'courses', 'quizzes', 'messages', 'learningVoids', 'learnBlueprintRevisions'] as const
          return Object.fromEntries(
            ordinaryTables.map(table => [
              table,
              (scope.get(table) ?? []).map(ref => ({ path: ref.path, tables: [...ref.tables] })),
            ]),
          )
        },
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
              markerId, walkId: 'proved-walk-s5', depth: 0, data: '{}', expiresAt: CLOCK + 60_000,
            })
          })
          return { args: { markerId, walkId: 'proved-walk-s5' } }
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
            await ctx.db.insert('users', { tokenIdentifier: PROVED_USER_ID, name: PROVED_IDENTITY.name })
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
  {
    module: 'convex/lib/learnV2PilotDeliveryWindow.ts',
    cases: [
      {
        id: 'has-pilot-delivery-witness',
        export: 'hasPilotDeliveryWitness',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.hasPilotDeliveryWitness) => {
          const row = {
            openAt: CLOCK - 1_000, closeAt: CLOCK + 60_000,
            pilotDeliveryWitness: { effectiveAt: CLOCK, openAt: CLOCK - 1_000, closeAt: CLOCK + 60_000, surface: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return { today: target(row, 'today'), canvas: target(row, 'canvas') }
        },
      },
      {
        id: 'record-pilot-delivery-witness-ordinary',
        export: 'recordPilotDeliveryWitness',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.recordPilotDeliveryWitness) => {
          const ordinaryRow = {
            userId: PROVED_USER_ID, openAt: CLOCK - 1_000, closeAt: CLOCK + 60_000, contextPins: { kind: 'calibration' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, ordinaryRow)
        },
      },
      {
        id: 'pilot-delivery-window-loss-ordinary',
        export: 'pilotDeliveryWindowLoss',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.pilotDeliveryWindowLoss) => {
          const row = {
            userId: PROVED_USER_ID, openAt: CLOCK - 1_000, closeAt: CLOCK + 60_000, pilotSurfaceLostAt: CLOCK,
            contextPins: { kind: 'calibration' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, row, 'miss')
        },
      },
      {
        id: 'pilot-delivery-window-observe-today-route-loss-off',
        export: 'observePilotTodayRouteLoss',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.observePilotTodayRouteLoss) => {
          await target(ctx, PROVED_USER_ID)
          return null
        },
      },
      {
        id: 'pilot-delivery-window-record-capability-denial-ordinary',
        export: 'recordPilotSessionCapabilityDenial',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.recordPilotSessionCapabilityDenial) =>
          await target(ctx, PROVED_USER_ID, missingId('studySessions') as Id<'studySessions'>),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementChecks.ts',
    cases: [
      {
        id: 'measurement-scope-reason-missing',
        export: 'measurementScopeReason',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof measurementChecks.measurementScopeReason) => {
          const scope = {
            learningVoidId: missingId('learningVoids') as Id<'learningVoids'>,
            blueprintRevisionId: missingId('learnBlueprintRevisions') as Id<'learnBlueprintRevisions'>,
            objectiveId: missingId('learnObjectives') as Id<'learnObjectives'>,
            blueprintRecordRevision: 1,
            depth: 'working' as const,
            assessmentContractVersion: 'learn-v2.assessment.v1' as const,
            assessmentContractDigest: `sha256:${'0'.repeat(64)}`,
            contextPins: { kind: 'calibration' as const },
          } as unknown as Parameters<typeof measurementChecks.measurementScopeReason>[2]
          return await target(ctx, PROVED_USER_ID, scope)
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2TodayAdmission.ts',
    cases: [
      {
        id: 'today-admission-read-ordinary',
        export: 'readTodayAdmission',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayAdmission) => {
          const row = { _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, revision: 1 } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, PROVED_USER_ID, row)
        },
      },
      {
        id: 'today-admission-read-inventory-off',
        export: 'readTodayAdmissionInventory',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayAdmissionInventory) =>
          await target(ctx, PROVED_USER_ID),
      },
      {
        id: 'today-admission-read-gate-interruptions-empty',
        export: 'readTodayGateInterruptions',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayGateInterruptions) =>
          await target(ctx, PROVED_USER_ID),
      },
      {
        id: 'today-admission-read-teaching-scope-ordinary',
        export: 'readTodayTeachingScope',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayTeachingScope) => {
          const row = { _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, revision: 1 } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, PROVED_USER_ID, row)
        },
      },
      {
        id: 'today-admission-record-availability-coverage-off',
        export: 'recordTodayAvailabilityCoverage',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.recordTodayAvailabilityCoverage) => {
          await target(ctx)
          return null
        },
      },
      {
        id: 'today-admission-record-delivery-interruption-ordinary',
        export: 'recordTodayDeliveryInterruption',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.recordTodayDeliveryInterruption) =>
          await target(ctx, {
            surface: 'today', sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1, contentRevision: 1, idempotencyKey: 'd1-slice5-adm-01',
          }),
      },
      {
        id: 'today-admission-queue-delivery-interruption-ordinary',
        export: 'queueTodayDeliveryInterruption',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.queueTodayDeliveryInterruption) =>
          await target(ctx, {
            surface: 'today', sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1, contentRevision: 1, idempotencyKey: 'd1-slice5-adm-02',
          }),
      },
      {
        id: 'today-admission-apply-authority-change-ordinary',
        export: 'applyTodayAuthorityChangeWork',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.applyTodayAuthorityChangeWork) => {
          const work = {
            _id: missingId('learnMeasurementDueWork'), userId: PROVED_USER_ID, kind: 'today_authority',
            dueAt: CLOCK, todayAuthorityChange: { scoped: false, reason: 'ordinary_test' },
          } as unknown as Doc<'learnMeasurementDueWork'>
          await target(ctx, work)
          return null
        },
      },
      {
        id: 'today-admission-transition-ordinary',
        export: 'transitionTodayAdmission',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.transitionTodayAdmission) =>
          await target(ctx, PROVED_USER_ID, { kind: 'release', id: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> }),
      },
      {
        id: 'today-admission-read-interrupted-teaching-scope-ordinary',
        export: 'readInterruptedTodayTeachingScope',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readInterruptedTodayTeachingScope) =>
          await target(ctx, {
            entry: { authorityId: missingId('learnMeasurementTodayAuthorities') as Id<'learnMeasurementTodayAuthorities'> } as never,
            row: { _id: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> } as never,
            userId: PROVED_USER_ID,
          }),
      },
      {
        id: 'today-admission-require-delivery-mutation-ordinary',
        export: 'requireTodayDeliveryMutation',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.requireTodayDeliveryMutation) => {
          await target(ctx, {
            surface: 'today', sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1, contentRevision: 1, idempotencyKey: 'd1-slice5-adm-03',
          })
          return null
        },
      },
      {
        id: 'today-admission-capacity-authority-digest-ordinary',
        export: 'todayCapacityAuthorityDigest',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.todayCapacityAuthorityDigest) => {
          const ledger = {
            _id: missingId('learnMeasurementTodayLedgers'), _creationTime: CLOCK, userId: PROVED_USER_ID,
            storageVersion: 1, createdAt: CLOCK, revision: 0, entries: [],
          } as unknown as Doc<'learnMeasurementTodayLedgers'>
          return await target(ctx, ledger, CLOCK)
        },
      },
      {
        id: 'today-admission-record-response-refusal-ordinary',
        export: 'recordTodayResponseRefusal',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.recordTodayResponseRefusal) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, revision: 1,
            todayAdmission: undefined,
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, PROVED_USER_ID, row, 1, 'unavailable')
        },
      },
      {
        id: 'today-admission-apply-delivery-interruption-ordinary',
        export: 'applyTodayDeliveryInterruption',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.applyTodayDeliveryInterruption) => {
          const work = {
            _id: missingId('learnMeasurementDueWork'), userId: PROVED_USER_ID, kind: 'today_authority',
            dueAt: CLOCK, todayDeliveryInterrupted: undefined,
          } as unknown as Doc<'learnMeasurementDueWork'>
          await target(ctx, work)
          return null
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2SessionStates.ts',
    cases: [
      { id: 'session-states-delayed-version', export: 'LEARN_DELAYED_DELIVERY_VERSION' },
      { id: 'session-states-max-legacy-reads', export: 'MAX_LEGACY_FIXED_SESSION_READS' },
      { id: 'session-states-max-bytes', export: 'MAX_LEARN_SESSION_STATE_BYTES' },
      {
        id: 'session-states-project',
        export: 'projectLearnSessionState',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.projectLearnSessionState) => {
          const row = {
            _id: missingId('learnSessionStates'), _creationTime: CLOCK,
            sessionId: missingId('studySessions'), sessionCreatedAt: CLOCK, fixed: false,
            userId: PROVED_USER_ID, studyPlanRevisionId: missingId('studyPlanRevisions'),
            primaryObjectiveId: missingId('learnObjectives'), status: 'planned' as const,
            revision: 1, scheduledStartAt: CLOCK,
          } as unknown as Doc<'learnSessionStates'>
          return target(row)
        },
      },
      {
        id: 'session-states-legacy-reads',
        export: 'legacyLearnSessionReads',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.legacyLearnSessionReads) => {
          const reads = target(ctx)
          return { remaining: reads.remaining, incomplete: reads.incomplete }
        },
      },
      {
        id: 'session-states-read-from-original',
        export: 'readLearnSessionFromOriginal',
        kind: 'query',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: QueryCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.readLearnSessionFromOriginal) => {
          const row = (await ctx.db.get(args.sessionId))!
          return (await target(ctx, row))?.status ?? null
        },
      },
      {
        id: 'session-states-read-previously-loaded',
        export: 'readPreviouslyLoadedLearnSessionState',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.readPreviouslyLoadedLearnSessionState) =>
          await target(ctx, missingId('studySessions') as Id<'studySessions'>),
      },
      {
        id: 'session-states-get',
        export: 'getLearnSession',
        kind: 'query',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: QueryCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.getLearnSession) =>
          (await target(ctx, args.sessionId))?.status ?? null,
      },
      {
        id: 'session-states-read-legacy-range',
        export: 'readLegacyLearnSessionRange',
        kind: 'query',
        args: {},
        setup: async (t) => {
          await seedOrdinarySession(t)
          return { args: {} }
        },
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.readLegacyLearnSessionRange) => {
          const range = ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', PROVED_USER_ID))
          const legacy = { remaining: 4, incomplete: 0, sessions: new Map<Id<'studySessions'>, Doc<'studySessions'>>() }
          let count = 0
          for await (const _row of target(ctx, range, legacy)) count++
          return count
        },
      },
      {
        id: 'session-states-has-compact-ordinary',
        export: 'hasCompactOrdinarySessions',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.hasCompactOrdinarySessions) =>
          await target(ctx, PROVED_USER_ID),
      },
      {
        id: 'session-states-has-legacy-fixed',
        export: 'hasLegacyFixedSessionInventory',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof sessionStates.hasLegacyFixedSessionInventory) => {
          const legacy = { remaining: 4, incomplete: 0, sessions: new Map<Id<'studySessions'>, Doc<'studySessions'>>() }
          return await target(ctx, PROVED_USER_ID, legacy)
        },
      },
      {
        id: 'session-states-promote-read-legacy',
        export: 'promoteReadLearnLegacySessions',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof sessionStates.promoteReadLearnLegacySessions) => {
          await target(ctx, PROVED_USER_ID, new Map())
          return null
        },
      },
      {
        id: 'session-states-promote',
        export: 'promoteLearnSession',
        kind: 'mutation',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: MutationCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.promoteLearnSession) => {
          const row = (await ctx.db.get(args.sessionId))!
          await target(ctx, row)
          return true
        },
      },
      {
        id: 'session-states-insert',
        export: 'insertLearnSession',
        kind: 'mutation',
        args: { studyPlanRevisionId: v.id('studyPlanRevisions'), objectiveId: v.id('learnObjectives') },
        setup: async (t) => {
          const { studyPlanRevisionId, objectiveId } = await seedOrdinarySession(t)
          return { args: { studyPlanRevisionId, objectiveId } }
        },
        handler: async (
          ctx: MutationCtx,
          args: { studyPlanRevisionId: Id<'studyPlanRevisions'>, objectiveId: Id<'learnObjectives'> },
          target: typeof sessionStates.insertLearnSession,
        ) => {
          const id = await target(ctx, {
            userId: PROVED_USER_ID, studyPlanRevisionId: args.studyPlanRevisionId, primaryObjectiveId: args.objectiveId,
            status: 'planned', revision: 1, scheduledStartAt: CLOCK + 120_000,
          })
          return Boolean(id)
        },
      },
      {
        id: 'session-states-patch',
        export: 'patchLearnSession',
        kind: 'mutation',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: MutationCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.patchLearnSession) => {
          const row = (await ctx.db.get(args.sessionId))!
          await target(ctx, row, { status: 'ready', revision: 2 })
          return true
        },
      },
      {
        id: 'session-states-advance-binding',
        export: 'advanceLearnSessionBinding',
        kind: 'mutation',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: MutationCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.advanceLearnSessionBinding) => {
          const row = (await ctx.db.get(args.sessionId))!
          return await target(ctx, row, { status: 'ready' }, [])
        },
      },
      {
        id: 'session-states-delete',
        export: 'deleteLearnSession',
        kind: 'mutation',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: MutationCtx, args: { sessionId: Id<'studySessions'> }, target: typeof sessionStates.deleteLearnSession) => {
          const row = (await ctx.db.get(args.sessionId))!
          await target(ctx, row, PROVED_USER_ID)
          return true
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2PlanPins.ts',
    cases: [
      {
        id: 'plan-pins-matches-assessment',
        export: 'matchesLearnAssessmentPlanPin',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof planPins.matchesLearnAssessmentPlanPin) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            workPlanPinId: missingId('learnPlanWorkPins'),
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          const pin = { _id: missingId('learnPlanWorkPins') } as unknown as Doc<'learnPlanWorkPins'>
          return target(row, pin)
        },
      },
      {
        id: 'plan-pins-read-assessment',
        export: 'readLearnAssessmentPlanPin',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof planPins.readLearnAssessmentPlanPin) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, row)
        },
      },
      {
        id: 'plan-pins-read-session',
        export: 'readLearnSessionPlanPin',
        kind: 'query',
        args: { sessionId: v.id('studySessions'), studyPlanRevisionId: v.id('studyPlanRevisions') },
        setup: async (t) => {
          const { sessionId, studyPlanRevisionId } = await seedOrdinarySession(t)
          return { args: { sessionId, studyPlanRevisionId } }
        },
        handler: async (
          ctx: QueryCtx,
          args: { sessionId: Id<'studySessions'>, studyPlanRevisionId: Id<'studyPlanRevisions'> },
          target: typeof planPins.readLearnSessionPlanPin,
        ) => {
          const session = (await ctx.db.get(args.sessionId))!
          const plan = (await ctx.db.get(args.studyPlanRevisionId))!
          return await target(ctx, session, plan)
        },
      },
      {
        id: 'plan-pins-retain-assessment',
        export: 'retainLearnAssessmentPlanPin',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof planPins.retainLearnAssessmentPlanPin) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            purpose: { kind: 'calibration' as const },
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
            assessmentPins: { kind: 'calibration' as const },
            phase: 'ready' as const, openAt: CLOCK, closeAt: CLOCK + 60_000,
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return (await target(ctx, row)) ?? null
        },
      },
      {
        id: 'plan-pins-release',
        export: 'releaseLearnPlanPin',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof planPins.releaseLearnPlanPin) => {
          await target(ctx, undefined, PROVED_USER_ID, { studySessionId: missingId('studySessions') as Id<'studySessions'> })
          return null
        },
      },
      {
        id: 'plan-pins-delete',
        export: 'deleteLearnPlanPin',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof planPins.deleteLearnPlanPin) => {
          await target(ctx, undefined, PROVED_USER_ID, { studySessionId: missingId('studySessions') as Id<'studySessions'> })
          return null
        },
      },
      {
        id: 'plan-pins-read-release-target',
        export: 'readLearnPlanPinReleaseTarget',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof planPins.readLearnPlanPinReleaseTarget) => {
          const work = {
            _id: missingId('learnMeasurementDueWork'), userId: PROVED_USER_ID, kind: 'plan_pin_release',
            workPlanPinId: undefined,
          } as unknown as Doc<'learnMeasurementDueWork'>
          return await target(ctx, work)
        },
      },
      {
        id: 'plan-pins-release-record',
        export: 'releaseLearnPlanPinRecord',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof planPins.releaseLearnPlanPinRecord) => {
          const pin = {
            _id: missingId('learnPlanWorkPins'), userId: PROVED_USER_ID, releasedAt: CLOCK,
          } as unknown as Doc<'learnPlanWorkPins'>
          await target(ctx, pin, CLOCK)
          return null
        },
      },
      {
        id: 'plan-pins-retire-work',
        export: 'retireLearnPlanPinWork',
        kind: 'mutation',
        args: { voidId: v.id('learningVoids') },
        setup: async (t) => {
          const { learningVoidId } = await seedOrdinarySession(t)
          return { args: { voidId: learningVoidId } }
        },
        handler: async (ctx: MutationCtx, args: { voidId: Id<'learningVoids'> }, target: typeof planPins.retireLearnPlanPinWork) => {
          const workId = await ctx.db.insert('learnMeasurementDueWork', {
            storageVersion: 'learn-v2.measurement-storage.v1',
            userId: PROVED_USER_ID,
            learningVoidId: args.voidId,
            key: 'proved-retire-pin-work',
            kind: 'plan_pin_release',
            state: 'maintenance',
            duringRollback: true,
            dueAt: CLOCK,
            nextAttemptAt: CLOCK,
            createdAt: CLOCK,
            updatedAt: CLOCK,
            generation: 0,
            attempts: 0,
          })
          const work = (await ctx.db.get(workId))!
          await target(ctx, work)
          return null
        },
      },
      {
        id: 'plan-pins-patch-assessment',
        export: 'patchLearnAssessment',
        kind: 'mutation',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => {
          const { sessionId } = await seedOrdinarySession(t)
          return { args: { sessionId } }
        },
        handler: async (ctx: MutationCtx, args: { sessionId: Id<'studySessions'> }, target: typeof planPins.patchLearnAssessment) => {
          const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
            userId: PROVED_USER_ID,
            storageVersion: 'learn-v2.measurement-storage.v1',
            createdAt: CLOCK,
            scopeKind: 'v2',
            learningVoidId: missingId('learningVoids') as Id<'learningVoids'>,
            blueprintRevisionId: missingId('learnBlueprintRevisions') as Id<'learnBlueprintRevisions'>,
            objectiveId: missingId('learnObjectives') as Id<'learnObjectives'>,
            blueprintRecordRevision: 1,
            assessmentContractVersion: 'learn-v2.assessment.v1',
            assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
            depth: 'working',
            evidenceStatus: 'available',
            contextPins: { kind: 'calibration', origin: 'today' },
            delayedCheckId: `proved-patch:${args.sessionId}`,
            purpose: { kind: 'calibration' },
            assessmentPins: {
              kind: 'calibration',
              caseId: missingId('learnAssessmentCases') as Id<'learnAssessmentCases'>,
              promptDigest: `sha256:${'b'.repeat(64)}`,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
              supportManifestDigest: `sha256:${'d'.repeat(64)}`,
            },
            scoringBinding: {
              kind: 'deterministic',
              engineVersion: 'learn-v2.deterministic-scorer.v1',
              thresholdVersion: 'learn-v2.threshold.v1',
              thresholdPercent: 80,
              transitionVersion: 'learn-v2.mastery-transition.v1',
            },
            phase: 'ready',
            revision: 1,
            eligibilityPolicyVersion: 'learn-v2.session-application.v1',
            operationalEligibility: 'eligible',
            openAt: CLOCK,
            closeAt: CLOCK + 60_000,
            checkSequence: 0,
            originalSlot: true,
          })
          await target(ctx, { _id: oppId, userId: PROVED_USER_ID, workPlanPinId: undefined }, { phase: 'cancelled' })
          return null
        },
      },
      {
        id: 'plan-pins-insert-pinned-assessment',
        export: 'insertLearnPinnedAssessment',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof planPins.insertLearnPinnedAssessment) => {
          const id = await target(ctx, {
            userId: PROVED_USER_ID,
            storageVersion: 'learn-v2.measurement-storage.v1',
            createdAt: CLOCK,
            scopeKind: 'v2',
            learningVoidId: missingId('learningVoids') as Id<'learningVoids'>,
            blueprintRevisionId: missingId('learnBlueprintRevisions') as Id<'learnBlueprintRevisions'>,
            objectiveId: missingId('learnObjectives') as Id<'learnObjectives'>,
            blueprintRecordRevision: 1,
            assessmentContractVersion: 'learn-v2.assessment.v1',
            assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
            depth: 'working',
            evidenceStatus: 'available',
            contextPins: { kind: 'calibration', origin: 'today' },
            delayedCheckId: 'proved-insert-pinned',
            purpose: { kind: 'calibration' },
            assessmentPins: {
              kind: 'calibration',
              caseId: missingId('learnAssessmentCases') as Id<'learnAssessmentCases'>,
              promptDigest: `sha256:${'b'.repeat(64)}`,
              assessmentContractVersion: 'learn-v2.assessment.v1',
              assessmentContractDigest: `sha256:${'a'.repeat(64)}`,
              supportManifestDigest: `sha256:${'d'.repeat(64)}`,
            },
            scoringBinding: {
              kind: 'deterministic',
              engineVersion: 'learn-v2.deterministic-scorer.v1',
              thresholdVersion: 'learn-v2.threshold.v1',
              thresholdPercent: 80,
              transitionVersion: 'learn-v2.mastery-transition.v1',
            },
            phase: 'ready',
            revision: 1,
            eligibilityPolicyVersion: 'learn-v2.session-application.v1',
            operationalEligibility: 'eligible',
            openAt: CLOCK,
            closeAt: CLOCK + 60_000,
            checkSequence: 0,
            originalSlot: true,
          })
          return typeof id === 'string'
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2HelpAdmission.ts',
    cases: [
      {
        id: 'help-admission-admit-for-owner',
        export: 'admitLearnHelpForOwner',
        kind: 'mutation',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.admitLearnHelpForOwner) =>
          await target(ctx, PROVED_USER_ID, {
            version: 'learn-v2.help-admission.v1',
            kind: 'chat',
            idempotencyKey: 's5-proved-help-01',
          }),
      },
      {
        id: 'help-admission-admit-with-denials',
        export: 'admitLearnHelpWithObservedDenialsForOwner',
        kind: 'mutation',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.admitLearnHelpWithObservedDenialsForOwner) =>
          await target(ctx, PROVED_USER_ID, {
            version: 'learn-v2.help-admission.v1',
            kind: 'chat',
            idempotencyKey: 's5-proved-help-02',
          }),
      },
      {
        id: 'help-admission-record-observed-denials-off',
        export: 'recordObservedLearnHelpDenialsForOwner',
        kind: 'mutation',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.recordObservedLearnHelpDenialsForOwner) => {
          await target(ctx, PROVED_USER_ID, {
            idempotencyKey: 's5-proved-help-03',
            kind: 'chat',
            reasonCode: 'test_open',
            denials: [],
          })
          return null
        },
      },
      {
        id: 'help-admission-admit-current-user',
        export: 'admitLearnHelpForCurrentUser',
        kind: 'mutation',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.admitLearnHelpForCurrentUser) =>
          await target(ctx, {
            version: 'learn-v2.help-admission.v1',
            kind: 'chat',
            idempotencyKey: 's5-proved-help-04',
          }),
      },
      {
        id: 'help-admission-admit-scoped',
        export: 'admitScopedLearnHelp',
        kind: 'mutation',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.admitScopedLearnHelp) =>
          await target(ctx, {
            version: 'learn-v2.help-admission.v1',
            kind: 'chat',
            idempotencyKey: 's5-proved-help-05',
          }),
      },
      {
        id: 'help-admission-has-open',
        export: 'hasOpenLearnHelp',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.hasOpenLearnHelp) =>
          await target(ctx, PROVED_USER_ID),
      },
      {
        id: 'help-admission-inspect-for-owner',
        export: 'inspectLearnHelpForOwner',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.inspectLearnHelpForOwner) =>
          await target(ctx, PROVED_USER_ID, {
            version: 'learn-v2.help-admission.v1',
            kind: 'chat',
            idempotencyKey: 's5-proved-help-06',
          }),
      },
      {
        id: 'help-admission-admit-audio-job',
        export: 'admitLearnHelpForAudioJob',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.admitLearnHelpForAudioJob) => {
          const job = { _id: missingId('audioOverviewJobs'), userId: PROVED_USER_ID } as unknown as Doc<'audioOverviewJobs'>
          return await target(ctx, job)
        },
      },
      {
        id: 'help-admission-inspect-audio-job',
        export: 'inspectLearnHelpForAudioJob',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.inspectLearnHelpForAudioJob) => {
          const job = { _id: missingId('audioOverviewJobs'), userId: PROVED_USER_ID } as unknown as Doc<'audioOverviewJobs'>
          return await target(ctx, job)
        },
      },
      {
        id: 'help-admission-collect-non-ledger',
        export: 'collectNonLedgerOpenChecks',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.collectNonLedgerOpenChecks) => {
          const result = await target(ctx, PROVED_USER_ID, CLOCK, null)
          return { kind: result.kind, open: result.open.length, future: result.future.length }
        },
      },
      {
        id: 'help-admission-read-teaching-disclosure',
        export: 'readTeachingDisclosureChecks',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.readTeachingDisclosureChecks) =>
          await target(ctx, PROVED_USER_ID, null, CLOCK),
      },
      {
        id: 'help-admission-capture-today-scope',
        export: 'captureTodayTeachingScope',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof helpAdmission.captureTodayTeachingScope) =>
          await target(ctx, PROVED_USER_ID, missingId('learningVoids') as Id<'learningVoids'>),
      },
      {
        id: 'help-admission-relevant-open',
        export: 'relevantOpenLearnCheck',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.relevantOpenLearnCheck) => {
          const opp = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, PROVED_USER_ID, opp)
        },
      },
      {
        id: 'help-admission-uncancelled-check-phase',
        export: 'uncancelledLearnCheckPhase',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof helpAdmission.uncancelledLearnCheckPhase) => {
          const rows = await target(ctx, PROVED_USER_ID, 'test_open').take(4)
          return rows.length
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2MeasurementDueWork.ts',
    cases: [
      {
        id: 'measurement-due-work-extend-coverage',
        export: 'extendLearnDueWorkCoverage',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.extendLearnDueWorkCoverage) => {
          const watermark = {
            _id: missingId('learnMeasurementSourceWatermarks'), userId: PROVED_USER_ID, dueWorkThrough: null,
          } as unknown as Doc<'learnMeasurementSourceWatermarks'>
          await target(ctx, watermark, CLOCK)
          return null
        },
      },
      {
        id: 'measurement-due-work-finalize-expired-today',
        export: 'finalizeExpiredTodayAdmission',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.finalizeExpiredTodayAdmission) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            phase: 'abandoned' as const, closeAt: CLOCK - 1_000, revision: 1, purpose: { kind: 'measurement_delayed' as const },
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          await target(ctx, PROVED_USER_ID, row)
          return null
        },
      },
      {
        id: 'measurement-due-work-finalize-expired-pinned',
        export: 'finalizeExpiredPinnedCheck',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.finalizeExpiredPinnedCheck) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            phase: 'abandoned' as const, closeAt: CLOCK - 1_000, revision: 1, purpose: { kind: 'measurement_delayed' as const },
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, PROVED_USER_ID, row)
        },
      },
      {
        id: 'measurement-due-work-settle-pilot',
        export: 'settlePilotCheck',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.settlePilotCheck) => {
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            phase: 'abandoned' as const, closeAt: CLOCK - 1_000, revision: 1, purpose: { kind: 'measurement_delayed' as const },
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, null, row, { kind: 'expiry' })
        },
      },
      {
        id: 'measurement-due-work-close-pilot-separation',
        export: 'closePilotCheckForSeparation',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.closePilotCheckForSeparation) => {
          const assignment = { _id: missingId('learnMeasurementAssignments'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'), epoch: 'e1' } as unknown as Parameters<typeof measurementDueWork.closePilotCheckForSeparation>[1]
          const row = {
            _id: missingId('learnAssessmentOpportunities'), userId: PROVED_USER_ID, learningVoidId: missingId('learningVoids'),
            phase: 'abandoned' as const, closeAt: CLOCK - 1_000, revision: 1, purpose: { kind: 'measurement_delayed' as const },
            contextPins: { kind: 'calibration' as const, origin: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return await target(ctx, assignment, row)
        },
      },
      {
        id: 'measurement-due-work-retry-today-off',
        export: 'retryTodayAdmissionForOwner',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.retryTodayAdmissionForOwner) => {
          await target(ctx, PROVED_USER_ID)
          return null
        },
      },
      {
        id: 'measurement-due-work-reconcile-today-off',
        export: 'reconcileTodayAdmissions',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.reconcileTodayAdmissions) =>
          await target(ctx, PROVED_USER_ID),
      },
      {
        id: 'measurement-due-work-materialize-batch-off',
        export: 'materializeLearnMeasurementDueBatch',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurementDueWork.materializeLearnMeasurementDueBatch) =>
          await target(ctx, PROVED_USER_ID, { cursor: null, through: CLOCK }),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2AssessmentDisclosure.ts',
    cases: [
      {
        id: 'assessment-disclosure-can-read-teaching-missing',
        export: 'canReadAssessmentTeaching',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.canReadAssessmentTeaching) =>
          await target(ctx, missingId('learningVoids') as Id<'learningVoids'>),
      },
      {
        id: 'assessment-disclosure-can-read-activity-teaching',
        export: 'canReadActivityTeaching',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.canReadActivityTeaching) => {
          const thread = { _id: missingId('learningThreads'), userId: PROVED_USER_ID } as unknown as Doc<'learningThreads'>
          const activity = { _id: missingId('learningThreadActivities'), userId: PROVED_USER_ID, threadId: thread._id } as unknown as Doc<'learningThreadActivities'>
          return await target(ctx, thread, activity)
        },
      },
      {
        id: 'assessment-disclosure-project-attempt-unavailable',
        export: 'projectAttempt',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.projectAttempt) => {
          const attempt = {
            _id: missingId('masteryAttempts'), _creationTime: CLOCK, userId: PROVED_USER_ID,
            objectiveId: missingId('learnObjectives'), kind: 'independent_application' as const,
            attemptedAt: CLOCK, usedHint: false, usedReveal: false,
          } as unknown as Doc<'masteryAttempts'>
          return await target(ctx, attempt, false)
        },
      },
      {
        id: 'assessment-disclosure-project-calibration-delivery',
        export: 'projectCalibrationDelivery',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.projectCalibrationDelivery) => {
          const objective = { _id: missingId('learnObjectives'), userId: PROVED_USER_ID, blueprintRevisionId: missingId('learnBlueprintRevisions') } as unknown as Doc<'learnObjectives'>
          return await target(ctx, objective, missingId('learningVoids') as Id<'learningVoids'>)
        },
      },
      {
        id: 'assessment-disclosure-resolve-context-missing',
        export: 'resolveAssessmentDisclosureContext',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.resolveAssessmentDisclosureContext) =>
          await target(ctx, missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>),
      },
      {
        id: 'assessment-disclosure-resolve-context-for-owner-missing',
        export: 'resolveAssessmentDisclosureContextForOwner',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.resolveAssessmentDisclosureContextForOwner) =>
          await target(ctx, PROVED_USER_ID, missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>),
      },
      {
        id: 'assessment-disclosure-can-read-source-evidence',
        export: 'canReadSourceEvidence',
        kind: 'query',
        args: {},
        setup: SIGNED_IN,
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof assessmentDisclosure.canReadSourceEvidence) => {
          const source = {
            _id: missingId('learnSourceSnapshots'),
            userId: PROVED_USER_ID,
            learningVoidId: missingId('learningVoids'),
            sourceIdentityId: missingId('learnSourceIdentities'),
            status: 'user_accepted',
          } as unknown as Doc<'learnSourceSnapshots'>
          return await target(ctx, source)
        },
      },
    ],
  },
  {
    module: 'convex/lib/learnV2DelayedDelivery.ts',
    cases: [
      {
        id: 'delayed-delivery-delete-batch-empty',
        export: 'deleteLearnCheckBatch',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof delayedDelivery.deleteLearnCheckBatch) =>
          await target(ctx, PROVED_USER_ID, [], 'void_deleted'),
      },
      {
        id: 'delayed-delivery-resolve-retained-shell-off',
        export: 'resolveLearnRetainedShell',
        kind: 'mutation',
        args: { attemptId: v.id('masteryAttempts') },
        setup: async (t) => {
          const { objectiveId } = await seedOrdinarySession(t)
          const attemptId = await t.run(ctx => ctx.db.insert('masteryAttempts', {
            userId: PROVED_USER_ID, objectiveId, kind: 'independent_application',
            attemptedAt: CLOCK, idempotencyKey: 's5-proved-attempt-01', usedHint: false, usedReveal: false,
          }))
          return { args: { attemptId } }
        },
        handler: async (ctx: MutationCtx, args: { attemptId: Id<'masteryAttempts'> }, target: typeof delayedDelivery.resolveLearnRetainedShell) =>
          await target(ctx, PROVED_USER_ID, null, args.attemptId),
      },
    ],
  },
  {
    module: 'convex/lib/learnV2Measurement.ts',
    cases: [
      {
        id: 'measurement-retire-due-work-off',
        export: 'retireLearnMeasurementDueWork',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurement.retireLearnMeasurementDueWork) => {
          const work = {
            _id: missingId('learnMeasurementDueWork'), userId: PROVED_USER_ID, kind: 'open' as const,
          } as unknown as Doc<'learnMeasurementDueWork'>
          await target(ctx, work)
          return null
        },
      },
      {
        id: 'measurement-enroll-for-owner-missing',
        export: 'enrollLearnMeasurementForOwner',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof measurement.enrollLearnMeasurementForOwner) =>
          await target(ctx, PROVED_USER_ID, {
            studySessionId: missingId('studySessions') as Id<'studySessions'>,
            entryPoint: 'today',
          }),
      },
      {
        id: 'measurement-instruction-block-off',
        export: 'learnMeasurementInstructionBlock',
        kind: 'query',
        args: { sessionId: v.id('studySessions') },
        setup: async (t) => ({ args: { sessionId: (await seedOrdinarySession(t)).sessionId } }),
        handler: async (ctx: QueryCtx, args: { sessionId: Id<'studySessions'> }, target: typeof measurement.learnMeasurementInstructionBlock) => {
          const session = (await ctx.db.get(args.sessionId))!
          const assignment = { _id: missingId('learnMeasurementAssignments'), userId: PROVED_USER_ID, flow: 'v2_today' as const, objectiveId: session.primaryObjectiveId } as unknown as Parameters<typeof measurement.learnMeasurementInstructionBlock>[2]
          return await target(ctx, PROVED_USER_ID, assignment, session)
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
      {
        id: 'create-pilot-input-guard-empty',
        export: 'createPilotInputGuard',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof pilotSpaceRoute.createPilotInputGuard) => {
          const calls: unknown[] = []
          const client = {
            query: async (_ref: unknown, queryArgs: unknown) => {
              calls.push(queryArgs)
              return null
            },
          }
          const guard = target(client as never, {})
          await guard()
          return { calls }
        },
      },
      {
        id: 'create-pilot-input-guard-folder',
        export: 'createPilotInputGuard',
        kind: 'query',
        args: { folderId: v.id('folders') },
        setup: seedFolder,
        handler: async (_ctx: QueryCtx, args: { folderId: Id<'folders'> }, target: typeof pilotSpaceRoute.createPilotInputGuard) => {
          const calls: unknown[] = []
          const client = {
            query: async (_ref: unknown, queryArgs: unknown) => {
              calls.push(queryArgs)
              return null
            },
          }
          const guard = target(client as never, { folders: args.folderId })
          await guard()
          return { calls }
        },
      },
    ],
  },
  {
    module: 'server/utils/learn-v2-help-admission.ts',
    cases: [
      {
        id: 'help-admission-guard-empty-off',
        export: 'createHelpAdmissionGuard',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, target: typeof nitroHelpAdmission.createHelpAdmissionGuard) => {
          const calls: string[] = []
          const client = {
            query: async () => {
              calls.push('query')
              return null
            },
          }
          const guard = target({} as never, { kind: 'chat', scope: null }, client as never)
          await guard()
          return { calls }
        },
      },
      {
        id: 'help-admission-guard-folder-off',
        export: 'createHelpAdmissionGuard',
        kind: 'query',
        args: { folderId: v.id('folders') },
        setup: seedFolder,
        handler: async (_ctx: QueryCtx, args: { folderId: Id<'folders'> }, target: typeof nitroHelpAdmission.createHelpAdmissionGuard) => {
          const calls: unknown[] = []
          const client = {
            query: async (_ref: unknown, queryArgs: unknown) => {
              calls.push(queryArgs)
              return null
            },
          }
          const guard = target({} as never, { kind: 'chat', scope: { references: [{ kind: 'folder', id: args.folderId }] } }, client as never)
          await guard()
          return { calls }
        },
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
              users: (await readCtx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', PROVED_USER_ID)).take(1)).length,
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
              users: (await readCtx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', PROVED_USER_ID)).take(1)).length,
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
          await target(ctx, PROVED_USER_ID, async () => ({ references: [] }))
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
]
