/// <reference types="vite/client" />
import { getFunctionName } from 'convex/server'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_VERSION } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_V2_RESPONSE_CONTRACT_VERSION, LEARN_V2_RESPONSE_TERMINALIZATION_VERSION } from '../shared/learn-v2-responses'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import crons from './crons'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://owner.example|receipt-owner', subject: 'receipt-owner' }
const FOREIGN = { tokenIdentifier: 'https://foreign.example|receipt-owner', subject: 'receipt-owner' }
const NOW = 1_800_000_000_001
const RETENTION_MS = 90 * 86_400_000
const sweep = internal.learnV2Retention.purgeExpiredResponseRejections

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

async function insertRejection(ctx: Pick<MutationCtx, 'db'>, userId: string, expiresAt: number, key: string) {
  return await ctx.db.insert('learnResponseCommandReceipts', { userId, expiresAt, createdAt: expiresAt - RETENTION_MS,
    storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION, commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION,
    idempotencyKeyHash: key, requestDigest: `request-${key}`, result: { kind: 'rejected', reasonCode: 'stale_revision' } })
}

test('the daily sweep drains due rejections in owner batches at a fixed cutoff while responses are off', async () => {
  expect(LEARN_MEASUREMENT_CAPABILITIES.responses).toBe(false)
  expect(crons.crons['purge expired Learn V2 response rejections']).toEqual({
    name: getFunctionName(sweep), args: [{}], schedule: { type: 'interval', hours: 24 },
  })
  const t = convexTest(schema, modules)
  const { due, foreignDue, nextDue, foreignLive, accepted, terminalized } = await t.run(async (ctx) => {
    const fixture = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
    const accepted = fixture.rows.learnResponseCommandReceipts
    await ctx.db.patch(accepted, { expiresAt: NOW - 100, result: {
      kind: 'accepted', submissionId: fixture.rows.learnResponses, acceptedAt: fixture.base.createdAt,
    } })
    const target = { responseSlotId: fixture.rows.learnResponseSlots }
    const terminalized = await ctx.db.insert('learnResponseCommandReceipts', { ...fixture.base, learningVoidId: fixture.learningVoidId,
      idempotencyKeyHash: 'terminalized-key', requestDigest: 'terminalized-request', commandVersion: LEARN_V2_RESPONSE_TERMINALIZATION_VERSION,
      target, result: { kind: 'terminalized', target, revision: 2, reasonCode: 'cancelled', terminalizedAt: fixture.base.createdAt } })
    const due = []
    for (let index = 0; index <= 128; index++) {
      due.push(await insertRejection(ctx, OWNER.tokenIdentifier, NOW - 128 + index, `owner-due-${index}`))
    }
    const foreignDue = await insertRejection(ctx, FOREIGN.tokenIdentifier, NOW - 1, 'foreign-due')
    const nextDue = await insertRejection(ctx, OWNER.tokenIdentifier, NOW + 1, 'owner-next-due')
    const foreignLive = await insertRejection(ctx, FOREIGN.tokenIdentifier, NOW + 1000, 'foreign-live')
    return { due, foreignDue, nextDue, foreignLive, accepted, terminalized }
  })
  const read = (ids: Id<'learnResponseCommandReceipts'>[]) => t.run(ctx => Promise.all(ids.map(id => ctx.db.get(id))))
  const durableBefore = await read([accepted, terminalized, foreignLive])

  expect(await t.mutation(sweep, {})).toEqual({ deleted: 128 })
  expect(await read(due.slice(0, 128))).toEqual(Array(128).fill(null))
  expect(await read([due[128]!, foreignDue, nextDue])).toMatchObject([
    { expiresAt: NOW }, { userId: FOREIGN.tokenIdentifier }, { expiresAt: NOW + 1 },
  ])

  vi.setSystemTime(NOW + 1)
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await read([due[128]!, foreignDue])).toEqual([null, null])
  expect(await read([nextDue])).toMatchObject([{ expiresAt: NOW + 1 }])
  expect(await t.mutation(sweep, { cutoff: NOW })).toEqual({ deleted: 0 })
  expect(await t.mutation(sweep, {})).toEqual({ deleted: 1 })
  expect(await t.mutation(sweep, {})).toEqual({ deleted: 0 })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await read([accepted, terminalized, foreignLive])).toEqual(durableBefore)
})

test('a sparse backlog drains across owners without pulling in live rejections', async () => {
  const t = convexTest(schema, modules)
  const { due, live } = await t.run(async (ctx) => {
    const due = []
    const live = []
    for (let index = 0; index < 12; index++) {
      const owner = `sparse-owner-${index}`
      due.push(await insertRejection(ctx, owner, NOW - 12 + index, 'due'))
      live.push(await insertRejection(ctx, owner, NOW + 1, 'live'))
    }
    return { due, live }
  })
  expect(await t.mutation(sweep, {})).toEqual({ deleted: 1 })
  expect(await t.run(ctx => ctx.db.get(due[1]!))).not.toBeNull()
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await t.run(ctx => Promise.all(due.map(id => ctx.db.get(id))))).toEqual(due.map(() => null))
  const retained = await t.run(ctx => ctx.db.query('learnResponseCommandReceipts').collect())
  expect(retained.map(row => row._id)).toEqual(live)
  expect(await t.mutation(sweep, {})).toEqual({ deleted: 0 })
})

test('large stored rejections drain in smaller batches within transaction limits', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  await t.run(async (ctx) => {
    for (let index = 0; index < 8; index++) {
      const id = await insertRejection(ctx, OWNER.tokenIdentifier, NOW, `large-${index}`)
      await ctx.db.patch(id, { result: { kind: 'rejected', reasonCode: 'x'.repeat(768 * 1024) } })
    }
  })
  const first = await t.mutation(sweep, {})
  expect(first.deleted).toBeGreaterThan(0)
  expect(first.deleted).toBeLessThan(8)
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await t.run(ctx => ctx.db.query('learnResponseCommandReceipts').first())).toBeNull()
})

test('held pilot rejections leave the sweep cursor free to reach later owners and ordinary scopes', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const userId = OWNER.tokenIdentifier
  const { held, ordinary, foreign } = await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Retiring pilot', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Pilot', status: 'archived', revision: 1, createdAt: NOW, updatedAt: NOW })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId, creationKey: 'held-rejection-fixture',
      retirement: { phase: 'discover', table: 0, cursor: null, found: false } })
    const membershipOnly = await insertRejection(ctx, userId, NOW - 3, 'held-by-membership')
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'learnResponseCommandReceipts', rowId: membershipOnly, deleted: false })
    const held = [membershipOnly]
    for (let i = 0; i < 128; i++) {
      const id = await insertRejection(ctx, userId, NOW - 2, `held-by-void-${i}`)
      await ctx.db.patch(id, { learningVoidId })
      held.push(id)
    }
    return { held, ordinary: await insertRejection(ctx, userId, NOW - 1, 'ordinary-expired'),
      foreign: await insertRejection(ctx, FOREIGN.tokenIdentifier, NOW, 'other-expired') }
  })
  expect(await t.mutation(sweep, {})).toEqual({ deleted: 0 })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await t.run(ctx => Promise.all([ordinary, foreign].map(id => ctx.db.get(id))))).toEqual([null, null])
  expect(await t.run(ctx => Promise.all(held.map(id => ctx.db.get(id))))).not.toContain(null)
})

test('re-reading the same authorized receipt page at expiry omits the stored row and preserves the cursor', async () => {
  const t = convexTest(schema, modules)
  const [due, live, foreign] = await t.run(async ctx => [
    await insertRejection(ctx, OWNER.tokenIdentifier, NOW, 'shared-key'),
    await insertRejection(ctx, OWNER.tokenIdentifier, NOW + 1000, 'live-key'),
    await insertRejection(ctx, FOREIGN.tokenIdentifier, NOW + 1000, 'shared-key'),
  ] as const)
  const owner = t.withIdentity(OWNER)
  const other = t.withIdentity(FOREIGN)
  const authorizationId = await authorizeExport(owner)
  const readPage = (cursor: string | null) => owner.mutation(api.dataExport.getResponseReceiptPage, {
    authorizationId, paginationOpts: { cursor, numItems: 1 },
  })

  vi.setSystemTime(NOW - 1)
  expect((await readPage(null)).page).toEqual([{
    _id: due, _creationTime: expect.any(Number), createdAt: NOW - RETENTION_MS,
    commandVersion: LEARN_V2_RESPONSE_CONTRACT_VERSION, expiresAt: NOW,
  }])
  vi.setSystemTime(NOW)
  const skipped = await readPage(null)
  expect(skipped).toMatchObject({ page: [], isDone: false })
  expect((await readPage(skipped.continueCursor)).page).toMatchObject([{ _id: live }])
  expect(await t.run(ctx => ctx.db.get(due))).not.toBeNull()
  const exportArgs = { paginationOpts: { cursor: null, numItems: 8 } }
  await expect(other.mutation(api.dataExport.getResponseReceiptPage, { ...exportArgs, authorizationId })).rejects.toThrow('Export authorization unavailable')
  const foreignExport = await other.mutation(api.dataExport.getResponseReceiptPage, { ...exportArgs, authorizationId: await authorizeExport(other) })
  expect(foreignExport.page).toMatchObject([{ _id: foreign }])

  expect(await t.mutation(sweep, {})).toEqual({ deleted: 1 })
  await t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId: OWNER.tokenIdentifier,
    status: 'active', phase: 'learnV2', startedAt: NOW, updatedAt: NOW }))
  await expect(readPage(null)).rejects.toThrow('Account deletion is in progress')
  await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER.tokenIdentifier })
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await t.query(internal.accountDeletion.getDeletionTombstone, { userId: OWNER.tokenIdentifier })).toMatchObject({ phase: 'complete' })
  expect(await t.run(ctx => ctx.db.get(due))).toBeNull()
  expect(await t.run(ctx => ctx.db.get(live))).toBeNull()
  expect(await t.run(ctx => ctx.db.get(foreign))).not.toBeNull()
})

test('base ZIP receipt queries paginate only authorized durable metadata during a Convex-first rollout', async () => {
  const t = convexTest(schema, modules)
  const { due, live, accepted, terminalized, terminalResult, createdAt } = await t.run(async (ctx) => {
    const due = await insertRejection(ctx, OWNER.tokenIdentifier, NOW, 'due')
    const live = await insertRejection(ctx, OWNER.tokenIdentifier, NOW + 1, 'live')
    const fixture = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
    const createdAt = fixture.base.createdAt
    const accepted = fixture.rows.learnResponseCommandReceipts
    await ctx.db.patch(accepted, { expiresAt: NOW - 1, result: {
      kind: 'accepted', submissionId: fixture.rows.learnResponses, acceptedAt: createdAt,
    } })
    const target = { responseSlotId: fixture.rows.learnResponseSlots }
    const terminalResult = { kind: 'terminalized', target, revision: 2, reasonCode: 'cancelled', terminalizedAt: createdAt } as const
    const terminalized = await ctx.db.insert('learnResponseCommandReceipts', { ...fixture.base, learningVoidId: fixture.learningVoidId,
      idempotencyKeyHash: 'terminalized-key', requestDigest: 'terminalized-request', commandVersion: LEARN_V2_RESPONSE_TERMINALIZATION_VERSION,
      target, result: terminalResult })
    return { due, live, accepted, terminalized, terminalResult, createdAt }
  })
  const owner = t.withIdentity(OWNER)
  const other = t.withIdentity(FOREIGN)
  const authorizationId = await authorizeExport(owner)
  const args = { collection: 'learnResponseCommandReceipts', authorizationId, paginationOpts: { cursor: null, numItems: 2 } } as const

  const first = await owner.query(api.dataExport.getUserDataPage, args)
  expect(first).toMatchObject({ page: [], isDone: false })
  const last = await owner.query(api.dataExport.getUserDataPage, { ...args, paginationOpts: { ...args.paginationOpts, cursor: first.continueCursor } })
  expect(last.page).toEqual([
    { _id: accepted, _creationTime: expect.any(Number), createdAt, commandVersion: 'accept.v1', expiresAt: NOW - 1 },
    { _id: terminalized, _creationTime: expect.any(Number), createdAt, commandVersion: LEARN_V2_RESPONSE_TERMINALIZATION_VERSION, result: terminalResult },
  ])
  expect((await owner.query(api.dataExport.getUserDataPage, { ...args, paginationOpts: { cursor: null, numItems: 8 } })).page).toEqual(last.page)
  expect(await t.run(ctx => Promise.all([ctx.db.get(due), ctx.db.get(live)]))).toMatchObject([{ expiresAt: NOW }, { expiresAt: NOW + 1 }])
  await expect(other.query(api.dataExport.getUserDataPage, args)).rejects.toThrow('Export authorization unavailable')
  const empty = await other.query(api.dataExport.getUserDataPage, { ...args, authorizationId: await authorizeExport(other) })
  expect(empty).toMatchObject({ page: [], isDone: true })
})
