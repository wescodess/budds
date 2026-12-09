/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api } from './_generated/api'
import type { GenericValidator } from 'convex/values'
import { ConvexError } from 'convex/values'
import schema from './schema'
import { PERSONAL_EXPORT_COLLECTIONS, PERSONAL_EXPORT_CONTENT_COLLECTIONS, PERSONAL_EXPORT_CHILD_CONTENT_PARENTS, PERSONAL_EXPORT_COLLECTION_POLICY, PHASE_G_EXPORT_FLAGS } from './lib/learnV2PersonalExportCollections'
import { HAS_PHASE_G_CAPABILITIES } from '../shared/learn-phase-g-capabilities'
import { PERSONAL_EXPORT_CONTENT_CASES, measurementExportFixture, seedExportContent } from '../tests/fixtures/learn-v2-export-content'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { LINEAGE_EXPORT_FIELDS, seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import { LEARN_MEASUREMENT_COLLECTIONS, LEARN_MEASUREMENT_STORAGE_MANIFEST } from '../shared/learn-v2-measurement-storage-manifest'
import { LEARN_TEACHING_FIELD_CLASSIFICATION } from './lib/learnV2TeachingFieldClassification'
import { LEARN_TEACHING_MEMBERSHIP_VERSION } from './lib/learnV2TeachingEpochContract'
import { privacyDigest } from './lib/learnV2ResponsePrivacy'

vi.mock('../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})

const modules = import.meta.glob('./**/*.ts')
const identity = { tokenIdentifier: 'https://owner.example|export-exposure' }
type ExportPage = { page: Array<Record<string, unknown>>, isDone: boolean, continueCursor: string }
beforeEach(() => {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_001)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

test('every audited content projection is in the inventory and every classified collection has a direct page', async () => {
  expect(PERSONAL_EXPORT_COLLECTIONS).toHaveLength(165)
  expect(PERSONAL_EXPORT_CONTENT_COLLECTIONS).toHaveLength(39)
  expect(LEARN_MEASUREMENT_COLLECTIONS).toHaveLength(39)
  expect(LEARN_MEASUREMENT_STORAGE_MANIFEST.find(entry => entry.table === 'learnMeasurementTodayWindowEvents')?.export).toBe('withheld')
  expect(PERSONAL_EXPORT_COLLECTIONS).not.toContain('learnMeasurementTodayAvailability')
  expect(new Set(PERSONAL_EXPORT_CONTENT_CASES.map(([collection]) => collection))).toEqual(new Set(PERSONAL_EXPORT_CONTENT_COLLECTIONS))
  expect(PERSONAL_EXPORT_CHILD_CONTENT_PARENTS).toEqual({ attemptAnswers: 'quizAttempts' })
  expect(PERSONAL_EXPORT_CONTENT_COLLECTIONS).toContain(PERSONAL_EXPORT_CHILD_CONTENT_PARENTS.attemptAnswers)
  const t = convexTest(schema, modules)
  const owner = t.withIdentity(identity)
  vi.stubEnv('LEARN_V2_ENABLED', 'false')
  const authorizationId = await authorizeExport(owner)
  for (const collection of PERSONAL_EXPORT_COLLECTIONS) {
    const args = { authorizationId, paginationOpts: { cursor: null, numItems: 1 } }
    if (!HAS_PHASE_G_CAPABILITIES && Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection)) {
      await expect(owner.query(api.dataExport.getUserDataPage, { ...args, collection })).rejects.toThrow(/Validator error/u)
      continue
    }
    expect(collection === 'learnResponseCommandReceipts'
      ? await owner.mutation(api.dataExport.getResponseReceiptPage, args)
      : await owner.query(api.dataExport.getUserDataPage, { ...args, collection })).toMatchObject({ page: [], isDone: true })
  }
}, 30_000)

test.each(Object.keys(LINEAGE_EXPORT_FIELDS) as Array<keyof typeof LINEAGE_EXPORT_FIELDS>)('%s exports only audited metadata through owned pages with flags off', async collection => {
  vi.stubEnv('LEARN_V2_ENABLED', 'false')
  expect(PERSONAL_EXPORT_COLLECTION_POLICY[collection]).toBe('metadata')
  expect(PERSONAL_EXPORT_CONTENT_COLLECTIONS).not.toContain(collection)
  const fields: Record<string, GenericValidator> = schema.tables[collection].validator.fields
  for (const name of LINEAGE_EXPORT_FIELDS[collection]) {
    const field = fields[name]!
    expect(field.kind === 'float64' || field.kind === 'literal' || field.kind === 'union' && field.members.every(member => member.kind === 'literal')).toBe(true)
  }
  const t = convexTest(schema, modules)
  const f = await t.run(ctx => seedMeasurementStorage(ctx, identity.tokenIdentifier))
  const foreign = await t.run(ctx => seedMeasurementStorage(ctx, 'https://foreign.example|lineage-export'))
  await t.run(async ctx => {
    await ctx.db.patch(f.rows.learnArtifactLineages, { nextId: f.rows.learnArtifactLineages, invalidatedAt: 0 })
    await ctx.db.patch(f.rows.learnArtifactValidations, { invalidatedAt: 0 })
    await ctx.db.patch(f.rows.learnArtifactSourceLinks, { invalidatedAt: 0 })
  })
  const owner = t.withIdentity(identity)
  await expect(owner.query(api.dataExport.getUserDataPage, { collection, paginationOpts: { cursor: null, numItems: 1 } })).rejects.toThrow('Export authorization unavailable')
  const authorizationId = await authorizeExport(owner)
  const rows: Array<Record<string, unknown>> = []
  let cursor: string | null = null
  for (let page = 0; page < 8; page++) {
    const result: ExportPage = await owner.query(api.dataExport.getUserDataPage, { authorizationId, collection, paginationOpts: { cursor, numItems: 1 } })
    expect(result.page.length).toBeLessThanOrEqual(1)
    rows.push(...result.page)
    if (result.isDone) break
    cursor = result.continueCursor
    expect(page).toBeLessThan(7)
  }
  const stored = await t.run(ctx => ctx.db.query(collection).withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).take(8))
  const allowed = ['_id', '_creationTime', 'createdAt', ...LINEAGE_EXPORT_FIELDS[collection]]
  expect(rows).toEqual(stored.map(row => Object.fromEntries(allowed.flatMap(name => {
    const value = (row as unknown as Record<string, unknown>)[name]
    return value === undefined ? [] : [[name, value]]
  }))))
  expect(JSON.stringify(rows)).not.toContain(foreign.rows[collection])
  expect(rows.some(row => row._id === f.rows[collection])).toBe(true)
})

test('lineage metadata changes do not change the reusable content inventory or add assistance exposures', async () => {
  const t = convexTest(schema, modules)
  const f = await t.run(ctx => seedMeasurementStorage(ctx, identity.tokenIdentifier))
  const owner = t.withIdentity(identity)
  const authorizationId = await authorizeExport(owner)
  const before = await t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).take(16))
  await t.run(async ctx => {
    const row = (await ctx.db.get(f.rows.learnArtifactLineages))!
    const { _id: _id, _creationTime: _time, ...fields } = row
    await ctx.db.insert('learnArtifactLineages', fields)
    await ctx.db.patch(f.rows.learnArtifactValidations, { decision: 'reject', invalidatedAt: Date.now() })
  })
  expect(await authorizeExport(owner)).toBe(authorizationId)
  expect(await t.run(ctx => ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).take(16))).toEqual(before)
  for (const collection of Object.keys(LINEAGE_EXPORT_FIELDS) as Array<keyof typeof LINEAGE_EXPORT_FIELDS>) {
    await expect(owner.query(api.dataExport.getUserDataPage, { authorizationId, collection, paginationOpts: { cursor: null, numItems: 8 } })).resolves.toHaveProperty('page')
  }
})

test('the measurement control is unassisted and eligible before any personal export', async () => {
  const fixture = await measurementExportFixture(convexTest(schema, modules), identity.tokenIdentifier)
  const accepted = await fixture.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: fixture.submission })
  expect(accepted.kind).toBe('accepted')
  if (accepted.kind !== 'accepted') throw new Error('Expected acceptance')
  expect(await fixture.t.run(ctx => ctx.db.get(accepted.submissionId))).toMatchObject({
    assistanceSnapshot: { state: 'unassisted' }, validitySnapshot: { measurementEligible: true },
  })
})

test.each(['native', 'pilot partition'] as const)('ZIP authorization resumes the issuing %s index after its boundary opportunity is deleted', async (mode) => {
  const f = await measurementExportFixture(convexTest(schema, modules), identity.tokenIdentifier)
  const userId = identity.tokenIdentifier
  const opportunities = await f.t.run(async ctx => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(f.assessmentOpportunityId))!
    const ids = [_id]
    for (let i = 1; i < 17; i++) ids.push(await ctx.db.insert('learnAssessmentOpportunities', fields))
    return ids
  })
  const issuingPage = (cursor: string | null) => f.t.run(ctx => {
    const rows = ctx.db.query('learnAssessmentOpportunities')
    return (mode === 'native' ? rows.withIndex('by_userId', q => q.eq('userId', userId))
      : rows.withIndex('by_userId_and_pilotScoped', q => q.eq('userId', userId).eq('pilotScoped', undefined))).paginate({ cursor, numItems: 8 })
  })
  const encode = (cursor: string) => mode === 'native' ? cursor : `learn-export:v1:${cursor}`
  const page = await issuingPage(null)
  expect(page.page.map(row => row._id)).toEqual(opportunities.slice(0, 8))
  const first = await f.owner.mutation(api.dataExport.authorizePersonalExport, {})
  expect(first.done).toBe(false)
  const authorizationId = first.authorizationId
  const cursor = encode(page.continueCursor)
  const hash = await privacyDigest(cursor)
  await f.t.run(async ctx => {
    await ctx.db.patch(authorizationId, { deliveryReceiptHash: hash })
    await ctx.db.delete(page.page.at(-1)!._id)
  })

  const second = await f.owner.mutation(api.dataExport.authorizePersonalExport, { authorizationId, cursor })
  const nextPage = await issuingPage(page.continueCursor)
  expect(second).toEqual({ authorizationId, cursor: encode(nextPage.continueCursor), done: false })
  expect(await f.owner.mutation(api.dataExport.authorizePersonalExport, { authorizationId, cursor: second.cursor! }))
    .toEqual({ authorizationId, cursor: null, done: true })
  const authorized = await f.t.run(ctx => ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId', q => q.eq('userId', identity.tokenIdentifier)).take(20))
  expect(authorized.filter(row => row.status === 'unknown').map(row => row.assessmentOpportunityId)).toEqual(opportunities)
})

test.each(['unknown version', 'incompatible native index'] as const)('ZIP authorization asks to restart an incompatible issued cursor (%s)', async (mode) => {
  const f = await measurementExportFixture(convexTest(schema, modules), identity.tokenIdentifier)
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(f.assessmentOpportunityId))!
    for (let i = 1; i < 9; i++) await ctx.db.insert('learnAssessmentOpportunities', fields)
  })
  const first = await f.owner.mutation(api.dataExport.authorizePersonalExport, {})
  expect(first).toMatchObject({ cursor: expect.any(String), done: false })
  const cursor = mode === 'unknown version' ? `learn-export:v0:${first.cursor}` : first.cursor!
  const hash = await privacyDigest(cursor)
  await f.t.run(ctx => ctx.db.patch(first.authorizationId, { deliveryReceiptHash: hash }))

  const resume = () => f.owner.mutation(api.dataExport.authorizePersonalExport, { authorizationId: first.authorizationId, cursor })
  if (mode === 'incompatible native index') {
    const runtime = Reflect.get(globalThis, 'Convex') as { asyncSyscall: unknown }
    type AsyncSyscall = (operation: string, args: string) => Promise<string>
    const original = Object.getOwnPropertyDescriptor(runtime, 'asyncSyscall')!.get as () => AsyncSyscall
    const rejectInvalidCursor: AsyncSyscall = async (operation, args) => {
      if (operation === '1.0/queryPage') throw new ConvexError({ isConvexSystemError: true, paginationError: 'InvalidCursor' })
      return original.call(runtime)(operation, args)
    }
    const syscall = vi.spyOn(runtime, 'asyncSyscall', 'get').mockImplementation(() => rejectInvalidCursor)
    try { await expect(resume()).rejects.toThrow('personal_export_cursor_restart') }
    finally { syscall.mockRestore() }
  } else await expect(resume()).rejects.toThrow('personal_export_cursor_restart')
  const restarted = await f.owner.mutation(api.dataExport.authorizePersonalExport, {})
  expect(restarted).toMatchObject({ cursor: first.cursor, done: false })
  expect(await f.owner.mutation(api.dataExport.authorizePersonalExport, { authorizationId: restarted.authorizationId, cursor: restarted.cursor! }))
    .toMatchObject({ cursor: null, done: true })
})

test.each(PERSONAL_EXPORT_CONTENT_CASES)('exported %s.%s records unresolved assistance before measurement sealing', async (collection, field) => {
  const fixture = await measurementExportFixture(convexTest(schema, modules), identity.tokenIdentifier)
  const content = await seedExportContent(fixture, [collection, field])
  const authorizationId = await authorizeExport(fixture.owner)
  const page = await fixture.owner.query(api.dataExport.getUserDataPage, { authorizationId, collection,
    paginationOpts: { cursor: null, numItems: 8 } })
  const exported = page.page.find(row => row._id === content.id) as Record<string, unknown> | undefined
  if (exported?.evidenceStatus === 'evidence_unavailable' && !['answers', 'learnerAnswerSnapshot'].includes(field)) expect(JSON.stringify(exported)).not.toContain(content.canary)
  else expect(JSON.stringify(exported?.[field])).toContain(content.canary)
  const exposures = await fixture.t.run(ctx => ctx.db.query('learnAssessmentExposures')
    .withIndex('by_userId_and_assessmentOpportunityId', q => q.eq('userId', identity.tokenIdentifier).eq('assessmentOpportunityId', fixture.assessmentOpportunityId)).take(8))
  expect(exposures).toEqual(expect.arrayContaining([expect.objectContaining({ purpose: 'imported', status: 'unknown' })]))
  const accepted = await fixture.owner.mutation(api.learnV2Mastery.acceptMasterySubmission, { submission: fixture.submission })
  expect(accepted.kind).toBe('accepted')
  if (accepted.kind !== 'accepted') throw new Error('Expected acceptance')
  const snapshot = await fixture.t.run(ctx => ctx.db.get(accepted.submissionId))
  expect(snapshot).toMatchObject({ assistanceSnapshot: { state: 'unknown' }, validitySnapshot: { measurementEligible: false } })
  await authorizeExport(fixture.owner)
  expect(await fixture.t.run(ctx => ctx.db.get(accepted.submissionId))).toEqual(snapshot)
})

test('a newly saved diagnostic invalidates the reusable inventory authorization before its page returns', async () => {
  const fixture = await measurementExportFixture(convexTest(schema, modules), identity.tokenIdentifier)
  const authorizationId = await authorizeExport(fixture.owner)
  await fixture.t.run(ctx => ctx.db.insert('messages', { userId: 'https://foreign.example|export-exposure',
    conversationId: '0conversations' as never, role: 'user', content: 'foreign saved answer' }))
  expect(await authorizeExport(fixture.owner)).toBe(authorizationId)
  const content = await seedExportContent(fixture, ['learningThreadActivities', 'submittedResponse'])
  const page = { collection: 'learningThreadActivities' as const, paginationOpts: { cursor: null, numItems: 8 } }
  await expect(fixture.owner.query(api.dataExport.getUserDataPage, { ...page, authorizationId })).rejects.toThrow('Export authorization unavailable')
  const refreshed = await authorizeExport(fixture.owner)
  expect(refreshed).not.toBe(authorizationId)
  expect(JSON.stringify(await fixture.owner.query(api.dataExport.getUserDataPage, { ...page, authorizationId: refreshed }))).toContain(content.canary)
})

test.each(['baseline', 'treatment'] as const)(
  'personal export withholds %s learnTeachingMembership, arm, epochId, and digest on metadata and collection pages',
  async (arm) => {
    expect(Object.keys(LEARN_TEACHING_FIELD_CLASSIFICATION)).toHaveLength(26)
    for (const entry of Object.values(LEARN_TEACHING_FIELD_CLASSIFICATION)) {
      expect(entry.export).toBe('withheld')
    }
    expect(PERSONAL_EXPORT_COLLECTIONS).not.toContain('users')

    const t = convexTest(schema, modules)
    const userIdentity = { ...identity, name: 'Export Learner', email: 'learner@example.com' }
    const owner = t.withIdentity(userIdentity)
    await owner.mutation(api.users.upsertUser, {})
    const epochId = `withheld.${arm}.epoch.v1`
    const digest = `sha256:${(arm === 'baseline' ? '1' : '2').repeat(64)}`
    await t.run(async (ctx) => {
      const user = (await ctx.db
        .query('users')
        .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userIdentity.tokenIdentifier))
        .unique())!
      await ctx.db.patch(user._id, {
        learnTeachingMembership: {
          version: LEARN_TEACHING_MEMBERSHIP_VERSION,
          arm,
          epochId,
          digest,
          boundAt: Date.now(),
        },
      })
    })

    const metadata = await owner.query(api.dataExport.getExportMetadata, {})
    expect(metadata).toEqual({
      userId: userIdentity.tokenIdentifier,
      user: {
        name: userIdentity.name,
        email: userIdentity.email,
      },
    })
    expect(Object.keys(metadata.user ?? {}).sort()).toEqual(['email', 'name'])

    const authorizationId = await authorizeExport(owner)
    const serializedPages: string[] = [JSON.stringify(metadata)]
    for (const collection of PERSONAL_EXPORT_COLLECTIONS) {
      if (!HAS_PHASE_G_CAPABILITIES && Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection)) continue
      const args = { authorizationId, paginationOpts: { cursor: null, numItems: 1 } }
      const result = collection === 'learnResponseCommandReceipts'
        ? await owner.mutation(api.dataExport.getResponseReceiptPage, args)
        : await owner.query(api.dataExport.getUserDataPage, { ...args, collection })
      serializedPages.push(JSON.stringify(result))
    }

    const joined = serializedPages.join('\n')
    for (const withheld of ['learnTeachingMembership', LEARN_TEACHING_MEMBERSHIP_VERSION, epochId, digest]) {
      expect(joined).not.toContain(withheld)
    }
  },
  30_000,
)
