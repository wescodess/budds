/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const modules = import.meta.glob('./**/*.ts')
const userId = 'https://owner.example|native-export'
const options = { cursor: null, numItems: 8 }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_001)
})
afterEach(() => { vi.useRealTimers() })

test('the first ordinary folder export page matches the dev owner index exactly', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  await owner.mutation(api.users.upsertUser, {})
  for (let index = 0; index < 9; index++) await owner.mutation(api.folders.createFolder, { name: `Folder ${index}` })
  const { authorizationId, done } = await owner.mutation(api.dataExport.authorizePersonalExport, {})
  expect(done).toBe(true)

  const nativePage = (cursor: string | null) => t.run(ctx => ctx.db.query('folders').withIndex('by_userId', q =>
    q.eq('userId', userId)).paginate({ ...options, cursor }))
  const exportPage = (cursor: string | null) => owner.query(api.dataExport.getUserDataPage, {
    collection: 'folders', authorizationId, paginationOpts: { ...options, cursor },
  })
  const first = await nativePage(null)
  expect(first).toMatchObject({ isDone: false, page: Array(8).fill(expect.any(Object)) })
  expect(await exportPage(null)).toStrictEqual(first)
  expect(await exportPage(first.continueCursor)).toStrictEqual(await nativePage(first.continueCursor))
})

test('the first ordinary authorization page stores the native cursor in its receipt', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity({ tokenIdentifier: userId })
  await owner.mutation(api.users.upsertUser, {})
  await t.run(async ctx => {
    const fixture = await seedMeasurementStorage(ctx, userId)
    const { _id, _creationTime, ...opportunity } = (await ctx.db.get(fixture.rows.learnAssessmentOpportunities))!
    for (let index = 1; index < 9; index++) await ctx.db.insert('learnAssessmentOpportunities', opportunity)
  })

  const native = await t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', userId)).paginate(options))
  expect(native.isDone).toBe(false)
  const result = await owner.mutation(api.dataExport.authorizePersonalExport, {})
  expect(result).toStrictEqual({ authorizationId: result.authorizationId, cursor: native.continueCursor, done: false })
  const receipt = await t.run(ctx => ctx.db.get(result.authorizationId))
  expect(receipt!.deliveryReceiptHash).toBe(await privacyDigest(native.continueCursor))
  expect(receipt).toMatchInlineSnapshot(`
    {
      "_creationTime": 1800000000001.0635,
      "_id": "00010065learnAssessmentExposures",
      "createdAt": 1800000000001,
      "deliveryReceiptHash": "sha256:c41c4fee986b37777276bae93c966df6923860990112cd8c6f550c05d011ba39",
      "policyVersion": "learn-v2.personal-export.v1",
      "projectionDigest": "sha256:5c5371891c06986d117f304d429a824a8e4a62df268ecc7266bf4c37a8922b0f",
      "provenanceVersion": "learn-v2.personal-export-pending.v1",
      "purpose": "imported",
      "serverTime": 1800000000001,
      "status": "possible",
      "storageVersion": "learn-v2.measurement-storage.v1",
      "userId": "https://owner.example|native-export",
    }
  `)
  expect(await owner.mutation(api.dataExport.authorizePersonalExport, {
    authorizationId: result.authorizationId, cursor: native.continueCursor,
  })).toStrictEqual({ authorizationId: result.authorizationId, cursor: null, done: true })
})
