import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { LEARN_V2_RESPONSE_CONTEXT_VERSION } from '../shared/learn-v2-responses'
import { assessmentDeliveryFixture, deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'
import devGolden from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import schema from './schema'

const policy = vi.hoisted(() => ({ protocol: null as unknown, responses: true }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return policy.responses }, enrollment: true, delivery: true } }
})
vi.mock('./lib/learnV2MeasurementAssignment', async original => ({
  ...await original<typeof import('./lib/learnV2MeasurementAssignment')>(),
  getFrozenLearnMeasurementProtocol: () => policy.protocol,
}))

const userId = deliveryIdentity.tokenIdentifier
const start = Date.parse('2027-03-07T15:00:00Z')
const enroll = makeFunctionReference<'mutation', { studySessionId: Id<'studySessions'>, familyId: Id<'learnMeasurementFamilies'>, entryPoint: 'today' }>('learnV2Measurement:enrollProspect')
const apply = makeFunctionReference<'mutation', { userId: string, workId: Id<'learnMeasurementDueWork'>, generation: number }, null>('learnV2MeasurementDueWork:applyDelayedCheckWork')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  policy.protocol = syntheticDeliveryProtocol(start)
  policy.responses = true
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers() })

async function measure<Result>(ctx: MutationCtx, run: () => Promise<Result>) {
  const result = await run()
  const metrics = await ctx.meta.getTransactionMetrics()
  return { result: result ?? null, ranges: metrics.databaseQueries.used, rows: metrics.documentsRead.used, writes: metrics.documentsWritten.used }
}

test.each([false, true])('registered ordinary assignment work matches pinned dev cost with pilot=%s', async hasPilot => {
  const f = await assessmentDeliveryFixture({ transactionLimits: true })
  await publishDeliveryTeaching(f)
  await expect(f.owner.mutation(enroll, { studySessionId: f.graph.studySessionId, familyId: f.begun.familyId, entryPoint: 'today' }))
    .resolves.toMatchObject({ status: 'admitted' })
  if (hasPilot) await expect(f.t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'worker-parity' })).resolves.toBeTruthy()
  const work = await f.t.run(async ctx => {
    const row = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
      .find(row => row.kind === 'assignment')!
    await ctx.db.patch(row._id, { generation: 1, inFlight: true })
    return row._id
  })
  const measured = await f.t.mutation(ctx => measure(ctx, () => ctx.runMutation(apply, { userId, workId: work, generation: 1 })))
  const opportunities = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
  expect(opportunities.map(row => row.horizonDays)).toEqual([undefined, 7, 30])
  expect(await f.t.run(ctx => ctx.db.get(work))).toBeNull()
  expect(measured).toEqual(devGolden.ordinaryAssignmentWork)
})

const purgeSetups = [false, true].flatMap(responses => [false, true].map(hasPilot => ({ responses, hasPilot })))
test.each(purgeSetups)('registered ordinary purges match pinned dev cost with responses=$responses and pilot=$hasPilot', async ({ responses, hasPilot }) => {
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const fixture = await t.run(async ctx => {
    const f = await seedMeasurementStorage(ctx, userId)
    const row = (await ctx.db.get(f.rows.learnResponses))!
    if (!('baselineEpoch' in row) || row.contextPins.kind !== 'session') throw new Error('Expected a stored measurement response')
    const { _id, _creationTime, baselineEpoch, ...stored } = row
    await ctx.db.replace(_id, { ...stored, contextPins: row.contextPins, flow: 'today', responseContextVersion: LEARN_V2_RESPONSE_CONTEXT_VERSION,
      measurementContext: { status: 'admitted', assignmentId: f.rows.learnMeasurementAssignments, baselineEpoch } })
    return f
  })
  if (hasPilot) {
    vi.stubEnv('LEARN_V2_ENABLED', 'true')
    await t.withIdentity(deliveryIdentity).mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    await t.run(ctx => ctx.db.patch(fixture.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    await expect(t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier: userId, idempotencyKey: 'purge-parity' })).resolves.toBeTruthy()
  }
  policy.responses = responses
  const submissionId = fixture.rows.learnResponses
  const response = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.learnV2Retention.purgeResponseCopies, { userId, submissionId })))
  expect(await t.run(ctx => ctx.db.get(submissionId))).toMatchObject({ bodyAvailability: 'purged' })
  expect(await t.run(ctx => ctx.db.get(fixture.rows.learnResponseBodies))).toBeNull()
  const source = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.learnV2Retention.purgeSourceEvidence, { userId, sourceIdentityId: fixture.sourceIdentityId })))
  expect(await t.run(ctx => ctx.db.get(fixture.sourceIdentityId))).toMatchObject({ tombstonedAt: start })
  expect({ response, source }).toEqual(responses ? devGolden.ordinaryPurgesOn : devGolden.ordinaryPurgesOff)
})
