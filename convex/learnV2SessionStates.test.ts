/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { expect, test, vi } from 'vitest'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import { getLearnSession, patchLearnSession } from './lib/learnV2SessionStates'

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: Object.freeze({
      enrollment: false,
      delivery: false,
      responses: false,
      scoring: false,
      reports: false,
      todayCanvasChecks: false,
    }),
  }
})

vi.mock('./lib/learnV2TeachingEpochFlag', () => ({
  HAS_APPROVED_LEARN_TEACHING_EPOCHS: false,
}))

const userId = 'https://auth.example.com|session-states-owner'

async function ordinarySession() {
  const t = convexTest(schema, import.meta.glob('./**/*.ts'))
  const studySessionId = await t.run(async (ctx) => {
    const now = 1_800_000_000_000
    const folderId = await ctx.db.insert('folders', { userId, name: 'Sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Photosynthesis', status: 'active', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Explain photosynthesis' })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, studyPlanId, learningVoidId, revision: 1, status: 'active', blueprintRevisionId, blueprintRecordRevision: 1, createdAt: now })
    return await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now })
  })
  return { t, studySessionId }
}

function tracedTables(ctx: MutationCtx) {
  const tables: string[] = []
  const db = new Proxy(ctx.db, {
    get(target, property) {
      if (property === 'query') return (table: Parameters<typeof target.query>[0]) => {
        tables.push(table)
        return target.query(table)
      }
      const value: unknown = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { ctx: new Proxy(ctx, { get: (target, property) => property === 'db' ? db : Reflect.get(target, property) }), tables }
}

test('a session read ordinary while capabilities are off is patched without a compact-state probe', async () => {
  const { t, studySessionId } = await ordinarySession()
  const tables = await t.run(async (ctx) => {
    const traced = tracedTables(ctx)
    const session = await getLearnSession(traced.ctx, studySessionId)
    await patchLearnSession(traced.ctx, session!._id, { status: 'ready', revision: session!.revision + 1 })
    return traced.tables
  })
  expect(tables).toEqual([])
  expect(await t.run(async ctx => await ctx.db.get(studySessionId))).toMatchObject({ status: 'ready', revision: 2 })
})

test('an unread session id still checks for compact state before patching', async () => {
  const { t, studySessionId } = await ordinarySession()
  const tables = await t.run(async (ctx) => {
    const traced = tracedTables(ctx)
    await patchLearnSession(traced.ctx, studySessionId, { status: 'ready', revision: 2 })
    return traced.tables
  })
  expect(tables).toEqual(['learnSessionStates'])
})
