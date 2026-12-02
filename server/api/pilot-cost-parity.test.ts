/// <reference types="vite/client" />
import { convexTest, type TestConvex } from 'convex-test'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { afterEach, expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import { authorizeExport } from '../../tests/fixtures/learn-v2-personal-export'
import { prepareMeasurementFamilyFixture } from '../../tests/fixtures/learn-v2-measurement/family'
import { isAllowedModel, SERVER_DEFAULT_MODEL } from '../utils/models'

const policy = vi.hoisted(() => ({ responses: false }))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async original => {
  const actual = await original<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, get responses() { return policy.responses } } }
})
const query = vi.fn()
vi.mock('convex/browser', () => ({ ConvexHttpClient: class { setAuth() {}; query = query } }))

const identity = { subject: 'parity-owner', issuer: 'https://parity.example', tokenIdentifier: 'https://parity.example|parity-owner' }
const userId = identity.tokenIdentifier
const other = 'https://parity.example|parity-other'
const now = 1_800_000_000_001
const modules = import.meta.glob('../../convex/**/*.ts')
type Test = TestConvex<typeof schema>
type Owner = ReturnType<Test['withIdentity']>
type Setup = 'no pilot' | 'another owner' | 'same owner'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

const ordinaryFolder = (ctx: MutationCtx, name: string) => ctx.db.insert('folders', { userId, name, documentCount: 0 })

async function folders(t: Test, count: number) {
  return await t.run(async ctx => {
    const ids: Id<'folders'>[] = []
    for (let i = 0; i < count; i++) ids.push(await ordinaryFolder(ctx, `Ordinary folder ${i}`))
    return ids
  })
}

async function pilotFixture(t: Test, ownerId: string) {
  return await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Equal Groups pilot', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: ownerId, folderId, title: 'Equal Groups pilot',
      status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: ownerId, learningVoidId, blueprintId,
      revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: ownerId, blueprintRevisionId, order: 0, title: 'Equal Groups', depth: 'working' })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ownerId, learningVoidId, studyPlanId, revision: 1,
      status: 'draft', createdAt: now, updatedAt: now })
    await ctx.db.insert('studySessions', { userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId,
      status: 'planned', revision: 1, scheduledStartAt: now })
    return { userId: ownerId, folderId, learningVoidId, objectiveId, creationKey: 'pilot-cost-parity' }
  })
}

async function largeTasks(t: Test, owner: Owner, count: number, kib: number) {
  const [folderId] = await folders(t, 1)
  const taskIds = []
  for (let i = 0; i < count; i++) {
    const { taskId } = await owner.mutation(api.tasks.create, { folderId: folderId!, type: 'quiz-generation',
      title: `Ordinary task ${i}`, metadata: { payload: 'x'.repeat(kib * 1024) } })
    taskIds.push(taskId)
  }
  return taskIds
}

async function journeyFixtures(t: Test, count: number) {
  const folderIds = await folders(t, count)
  return await t.run(async ctx => {
    const ids: Id<'learningVoids'>[] = []
    for (const [i, folderId] of folderIds.entries()) ids.push(await ctx.db.insert('learningVoids', { userId, folderId,
      title: `Ordinary Void ${i}`, status: 'draft', revision: 1, createdAt: now, updatedAt: now }))
    return ids
  })
}

async function loadScopedChat(owner: Owner, folderIds: Id<'folders'>[]) {
  query.mockReset().mockImplementation((reference: FunctionReference<'query'>, args: never) => owner.query(reference, args))
  vi.stubGlobal('defineEventHandler', (handler: unknown) => handler)
  vi.stubGlobal('createError', (error: { message: string }) => Object.assign(new Error(error.message), error))
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { convex: { url: 'https://parity.example' } } }))
  vi.stubGlobal('getConvexTokenIdentifier', () => userId)
  vi.stubGlobal('isAllowedModel', isAllowedModel)
  vi.stubGlobal('SERVER_DEFAULT_MODEL', SERVER_DEFAULT_MODEL)
  vi.stubGlobal('readBody', async () => ({ query: 'Explain the source', model: SERVER_DEFAULT_MODEL, folderId: folderIds[0], scope: { folderIds } }))
  vi.stubGlobal('getRequestHeader', () => 'pilot-cost-parity')
  vi.stubGlobal('searchDocuments', vi.fn(async () => ({ data: [] })))
  vi.stubGlobal('fetchFolderDocs', vi.fn(async () => []))
  vi.stubGlobal('generateCompletion', vi.fn(async () => ({ model: SERVER_DEFAULT_MODEL, choices: [{ message: { content: 'Ordinary answer' } }] })))
  const chat = (await import('./rag/chat.post')).default
  const result = await chat({ context: { convexToken: 'fixture-token' } } as never)
  expect(result).toMatchObject({ answer: 'Ordinary answer', sources: [] })
  expect(query.mock.calls.map(([reference]) => getFunctionName(reference))).toContain('folders:resolveScope')
  return result
}

type Case = {
  endpoint: string
  pilotFirst?: boolean
  responses?: boolean
  setup: (t: Test, owner: Owner) => Promise<() => Promise<unknown>>
}

const cases: Case[] = [
  {
    endpoint: 'setReferenceScope with 512 references',
    setup: async (t, owner) => {
      const [folderId, ...folderIds] = await folders(t, 257)
      const fileIds = await t.run(async ctx => {
        const ids: Id<'documents'>[] = []
        for (let i = 0; i < 256; i++) ids.push(await ctx.db.insert('documents', { userId, folderId: folderId!,
          filename: `Source ${i}`, status: 'failed', fileSize: 1 }))
        return ids
      })
      return async () => {
        const result = await owner.mutation(api.folders.setReferenceScope, { folderId: folderId!, scope: { folderIds, fileIds } })
        const stored = (await t.run(ctx => ctx.db.get(folderId!)))?.referenceScope
        expect(stored).toEqual({ folderIds, fileIds })
        expect(result).toEqual({ cleared: false })
        return { result, stored }
      }
    },
  },
  {
    endpoint: 'resolveScope with 1,100 folders',
    setup: async (t, owner) => {
      const folderIds = await folders(t, 1_100)
      return async () => {
        const result = await owner.query(api.folders.resolveScope, { folderIds })
        expect(result.ownedFolderIds).toEqual(folderIds)
        return result
      }
    },
  },
  {
    endpoint: 'scoped chat with 1,100 folders',
    setup: async (t, owner) => {
      const folderIds = await folders(t, 1_100)
      return async () => await loadScopedChat(owner, folderIds)
    },
  },
  {
    endpoint: 'root folders at 50',
    setup: async (t, owner) => {
      const ids = await folders(t, 50)
      return async () => {
        const listed = await owner.query(api.folders.listTopLevelFolders, {})
        expect(listed.map(row => row._id)).toEqual([...ids].reverse())
        return listed
      }
    },
  },
  {
    endpoint: 'all folders at 500',
    pilotFirst: true,
    setup: async (t, owner) => {
      const ids = await folders(t, 500)
      return async () => {
        const listed = await owner.query(api.folders.listAllFolders, {})
        expect(listed.map(row => row._id)).toEqual(ids)
        return listed
      }
    },
  },
  ...[false, true].map((responses): Case => ({
    endpoint: `personal export with 8 × 800 KiB tasks, responses ${responses ? 'on' : 'off'}`,
    responses,
    setup: async (t, owner) => {
      const ids = await largeTasks(t, owner, 8, 800)
      return async () => {
        const result = await owner.query(api.dataExport.getUserDataPage, { collection: 'tasks',
          authorizationId: await authorizeExport(owner), paginationOpts: { cursor: null, numItems: 8 } })
        expect(result.page.map(row => row._id)).toEqual(ids)
        return result
      }
    },
  })),
  {
    endpoint: 'route guard with 18 × 960 KiB tasks',
    setup: async (t, owner) => {
      const targets = (await largeTasks(t, owner, 18, 960)).map(id => ({ table: 'tasks', id }))
      return async () => {
        const result = await owner.query(api.learnV2PilotSpaces.assertRouteTarget, { references: [], targets })
        expect(result).toBeNull()
        return result
      }
    },
  },
  {
    endpoint: 'Hub at 32 Voids',
    setup: async (t, owner) => {
      const ids = await journeyFixtures(t, 32)
      return async () => {
        const result = await owner.query(api.learnV2Journey.listHub, {})
        expect(result.items.map(row => row._id)).toEqual([...ids].reverse())
        return result
      }
    },
  },
  {
    endpoint: 'Current Mission at 32 Voids',
    setup: async (t, owner) => {
      const ids = await journeyFixtures(t, 32)
      return async () => {
        const result = await owner.query(api.learnV2Journey.getCurrentMission, {})
        expect(result?.learningVoid._id).toBe(ids.at(-1))
        return result
      }
    },
  },
  {
    endpoint: 'Today at 128 sessions',
    responses: true,
    setup: async (t, owner) => {
      const binding = { kind: 'deterministic', engineVersion: 'fixture.numeric.v1', thresholdVersion: 'threshold.v1',
        thresholdPercent: 80, transitionVersion: 'learn-v2.mastery-transition.v1' } as const
      const { graph } = await prepareMeasurementFamilyFixture(binding, { identity, test: t, adapters: false })
      await t.run(async ctx => {
        await ctx.db.patch(graph.studySessionId, { scheduledStartAt: now - 1 })
        for (let i = 1; i < 128; i++) await ctx.db.insert('studySessions', { userId, studyPlanRevisionId: graph.studyPlanRevisionId,
          primaryObjectiveId: graph.objectiveId, status: 'planned', revision: 1, scheduledStartAt: now + i })
      })
      return async () => {
        const result = await owner.query(api.learnV2Today.getToday, {})
        expect(result).toMatchObject({ status: 'pending', sessionId: graph.studySessionId })
        return result
      }
    },
  },
]

test.each(cases)('$endpoint has identical ordinary results across pilot setups', async ({ pilotFirst, responses, setup }) => {
  policy.responses = responses ?? false
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const setups: Setup[] = ['no pilot', 'another owner', 'same owner']
  const results = new Map<Setup, unknown>()
  for (const condition of setups) {
    const t = convexTest({ schema, modules, transactionLimits: true })
    const owner = t.withIdentity(identity)
    await owner.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    const pilotOwner = condition === 'same owner' ? userId : other
    const earlyPilot = pilotFirst ? await pilotFixture(t, pilotOwner) : null
    const workload = await setup(t, owner)
    const marker = earlyPilot ?? await pilotFixture(t, pilotOwner)
    if (condition !== 'no pilot') await t.run(ctx => ctx.db.insert('learnPilotFolderTombstones', marker))
    results.set(condition, await workload())
    if (condition !== 'no pilot') expect(results.get(condition), condition).toEqual(results.get('no pilot'))
  }
}, 45_000)
