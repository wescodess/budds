import { v } from 'convex/values'
import { internal } from '../../../../convex/_generated/api'
import type * as pilotReferences from '../../../../convex/lib/learnV2PilotReferences'
import type * as pilotRetirementStart from '../../../../convex/lib/learnV2PilotRetirementStart'
import type * as pilotDeliveryWindow from '../../../../convex/lib/learnV2PilotDeliveryWindow'
import type * as measurementChecks from '../../../../convex/lib/learnV2MeasurementChecks'
import type * as todayAdmission from '../../../../convex/lib/learnV2TodayAdmission'
import type * as adaptiveCommands from '../../../../convex/learnAdaptiveCommands'
import type { Doc, Id } from '../../../../convex/_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../../convex/_generated/server'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { ProvedCase, ProvedModule } from '../../proved'

const PROVED_USER_ID = 'https://fixture.invalid|d1-slice-3-proved'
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
      email: 'd1-slice3-proved@fixture.invalid',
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
      creationKey: 'd1-slice3-marker-01',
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
              walkId: 'proved-walk-s3',
              depth: 0,
              data: '{}',
              expiresAt: CLOCK + 60_000,
            })
          })
          return { args: { markerId, walkId: 'proved-walk-s3' } }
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
            openAt: CLOCK - 1_000,
            closeAt: CLOCK + 60_000,
            pilotDeliveryWitness: { effectiveAt: CLOCK, openAt: CLOCK - 1_000, closeAt: CLOCK + 60_000, surface: 'today' as const },
          } as unknown as Doc<'learnAssessmentOpportunities'>
          return {
            today: target(row, 'today'),
            canvas: target(row, 'canvas'),
          }
        },
      },
      {
        id: 'record-pilot-delivery-witness-ordinary',
        export: 'recordPilotDeliveryWitness',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.recordPilotDeliveryWitness) => {
          const ordinaryRow = {
            userId: PROVED_USER_ID,
            openAt: CLOCK - 1_000,
            closeAt: CLOCK + 60_000,
            contextPins: { kind: 'calibration' as const },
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
            userId: PROVED_USER_ID,
            openAt: CLOCK - 1_000,
            closeAt: CLOCK + 60_000,
            pilotSurfaceLostAt: CLOCK,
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
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof pilotDeliveryWindow.recordPilotSessionCapabilityDenial) => {
          return await target(ctx, PROVED_USER_ID, missingId('studySessions') as Id<'studySessions'>)
        },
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
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayAdmissionInventory) => {
          return await target(ctx, PROVED_USER_ID)
        },
      },
      {
        id: 'today-admission-read-gate-interruptions-empty',
        export: 'readTodayGateInterruptions',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readTodayGateInterruptions) => {
          return await target(ctx, PROVED_USER_ID)
        },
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
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.recordTodayDeliveryInterruption) => {
          return await target(ctx, {
            surface: 'today',
            sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1,
            contentRevision: 1,
            idempotencyKey: 'd1-slice3-adm-01',
          })
        },
      },
      {
        id: 'today-admission-queue-delivery-interruption-ordinary',
        export: 'queueTodayDeliveryInterruption',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.queueTodayDeliveryInterruption) => {
          return await target(ctx, {
            surface: 'today',
            sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1,
            contentRevision: 1,
            idempotencyKey: 'd1-slice3-adm-02',
          })
        },
      },
      {
        id: 'today-admission-apply-authority-change-ordinary',
        export: 'applyTodayAuthorityChangeWork',
        kind: 'mutation',
        args: {},
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.applyTodayAuthorityChangeWork) => {
          const work = {
            _id: missingId('learnMeasurementDueWork'),
            userId: PROVED_USER_ID,
            kind: 'today_authority',
            dueAt: CLOCK,
            todayAuthorityChange: { scoped: false, reason: 'ordinary_test' },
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
        handler: async (ctx: MutationCtx, _args: Record<string, never>, target: typeof todayAdmission.transitionTodayAdmission) => {
          return await target(ctx, PROVED_USER_ID, {
            kind: 'release',
            id: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
          })
        },
      },
      {
        id: 'today-admission-read-interrupted-teaching-scope-ordinary',
        export: 'readInterruptedTodayTeachingScope',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.readInterruptedTodayTeachingScope) => {
          return await target(ctx, {
            entry: {
              authorityId: missingId('learnMeasurementTodayAuthorities') as Id<'learnMeasurementTodayAuthorities'>,
            } as never,
            row: {
              _id: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
            } as never,
            userId: PROVED_USER_ID,
          })
        },
      },
      {
        id: 'today-admission-require-delivery-mutation-ordinary',
        export: 'requireTodayDeliveryMutation',
        kind: 'query',
        args: {},
        handler: async (ctx: QueryCtx, _args: Record<string, never>, target: typeof todayAdmission.requireTodayDeliveryMutation) => {
          await target(ctx, {
            surface: 'today',
            sessionId: missingId('studySessions') as Id<'studySessions'>,
            sessionRevision: 1,
            contentRevision: 1,
            idempotencyKey: 'd1-slice3-adm-03',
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
            _id: missingId('learnMeasurementTodayLedgers'),
            _creationTime: CLOCK,
            userId: PROVED_USER_ID,
            storageVersion: 1,
            createdAt: CLOCK,
            revision: 0,
            entries: [],
          } as unknown as Doc<'learnMeasurementTodayLedgers'>
          return await target(ctx, ledger, CLOCK)
        },
      },
    ],
  },
  {
    module: 'convex/learnAdaptiveCommands.ts',
    cases: [
      {
        id: 'adaptive-command-conflict',
        export: 'AdaptiveCommandConflict',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, Target: typeof adaptiveCommands.AdaptiveCommandConflict) => {
          const error = new Target('stale_revision', 2)
          return { code: error.code, actualRevision: error.actualRevision }
        },
      },
      {
        id: 'adaptive-command-rejection',
        export: 'AdaptiveCommandRejection',
        kind: 'query',
        args: {},
        handler: async (_ctx: QueryCtx, _args: Record<string, never>, Target: typeof adaptiveCommands.AdaptiveCommandRejection) => {
          const error = new Target('blocked', 'thread_not_active', 'Thread is unavailable')
          return { kind: error.kind, code: error.code, message: error.message }
        },
      },
      {
        id: 'execute-adaptive-thread-command',
        export: 'executeAdaptiveThreadCommand',
        kind: 'mutation',
        args: { threadId: v.id('learningThreads') },
        setup: async (t) => {
          const threadId = await t.run(async (ctx) => {
            await ctx.db.insert('users', {
              tokenIdentifier: PROVED_USER_ID,
              name: PROVED_IDENTITY.name,
              learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
              learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
            })
            return await ctx.db.insert('learningThreads', {
              userId: PROVED_USER_ID,
              authorityKind: 'standalone',
              originalNeed: 'Proved command thread',
              outcome: 'Proved command thread',
              outcomeProvenance: 'need_fallback',
              intent: 'understand',
              availableTime: '15',
              sourceScope: { kind: 'none' },
              evidenceState: 'none',
              lifecycle: 'draft',
              revision: 1,
              createdAt: CLOCK,
              updatedAt: CLOCK,
            })
          })
          return { identity: PROVED_IDENTITY, args: { threadId: String(threadId) } }
        },
        handler: async (
          ctx: MutationCtx,
          args: { threadId: Id<'learningThreads'> },
          target: typeof adaptiveCommands.executeAdaptiveThreadCommand,
        ) => await target(ctx, {
          threadId: args.threadId,
          expectedRevision: 1,
          idempotencyKey: 'd1-slice3-cmd-0001',
          commandName: 'setIntent',
          payload: { intent: 'master' },
          apply: async (commandCtx, thread) => {
            const revision = thread.revision + 1
            await commandCtx.db.patch(thread._id, { intent: 'master', revision, updatedAt: CLOCK })
            return { value: { intent: 'master' }, revision }
          },
        }),
      },
    ],
  },
]
