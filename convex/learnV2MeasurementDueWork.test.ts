import { getLearnSession } from './lib/learnV2SessionStates'
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { anyApi, makeFunctionReference, type ApiFromModules } from 'convex/server'
import { api, internal } from './_generated/api'
import { convexTest } from 'convex-test'
import { internalMutation, type MutationCtx } from './_generated/server'
import { v } from 'convex/values'
import schema from './schema'
import * as workFunctions from './learnV2MeasurementDueWork'
import * as dueWork from './lib/learnV2MeasurementDueWork'
import { deleteMeasurementVoidBatch } from './lib/learnV2MeasurementRetention'
import { enqueueLearnDueWork, hasUnresolvedLearnDueWork, learnDueWorkRecoveryBackoff, LEARN_DUE_WORK_MAX_ATTEMPTS, LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS } from './lib/learnV2DueWorkQueue'
import { assessmentDeliveryFixture, deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../tests/fixtures/learn-v2-assessment-delivery'
import { learnDueCron, runLearnDueCron } from '../tests/fixtures/learn-v2-due-cron'
import { ordinaryDueWorkSweep as devSweep } from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import { ORDINARY_PARITY_TEST } from '../tests/support/ordinary-parity-contract'
import { expectWorkerParity } from '../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects } from '../tests/support/ordinary-parity-effects'
import { readLearnMeasurementWatermarkSnapshot } from './lib/learnV2MeasurementFacts'
import { LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION } from '../shared/learn-v2-measurement-report'

const policy = vi.hoisted(() => ({ protocol: null as unknown, responses: true, delivery: true, reports: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return policy.responses }, get delivery() { return policy.delivery }, get reports() { return policy.reports }, enrollment: true, scoring: false, todayCanvasChecks: false } }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../shared/learn-phase-e-capabilities', async original => {
  try {
    const value = await original<typeof import('../shared/learn-phase-e-capabilities')>()
    return { ...value, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_E_CAPABILITIES).map(key => [key, false])) }
  } catch { return {} }
})
vi.mock('../shared/learn-phase-g-capabilities', async original => {
  try {
    const value = await original<typeof import('../shared/learn-phase-g-capabilities')>()
    return { ...value, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
  } catch { return {} }
})
vi.mock('./lib/learnV2MeasurementAssignment', async original => {
  const value = await original<typeof import('./lib/learnV2MeasurementAssignment')>()
  return { ...value, getFrozenLearnMeasurementProtocol: () => policy.protocol }
})
const START = Date.parse('2027-03-07T15:00:00Z')
const userId = deliveryIdentity.tokenIdentifier
const measurement = (anyApi as unknown as ApiFromModules<{ learnV2Measurement: typeof import('./learnV2Measurement') }>).learnV2Measurement
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(START)
  Object.assign(policy, { protocol: syntheticDeliveryProtocol(START), responses: true, delivery: true, reports: false })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers() })

async function fixture(options: Parameters<typeof assessmentDeliveryFixture>[0] = {}) {
  const f = await assessmentDeliveryFixture(options)
  const ownerId = options.identity?.tokenIdentifier ?? userId
  await publishDeliveryTeaching(f)
  const enroll = () => f.owner.mutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId, familyId: f.begun.familyId, entryPoint: 'today' })
  const opportunities = () => f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', ownerId)).take(8))
  const work = () => f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q => q.eq('userId', ownerId)).take(16))
  return { ...f, enroll, opportunities, work, ownerId }
}
const tick = async (f: Awaited<ReturnType<typeof fixture>>) => {
  const cron = learnDueCron()
  return f.t.mutation(cron.reference, cron.args)
}

test('ordinary scheduling reuses owner work first created by the pilot', async () => {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  const input = { userId, key: 'owner', kind: 'owner' as const, dueAt: START }
  const work = () => t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
    q.eq('userId', userId).eq('key', input.key)).unique())
  await t.run(ctx => enqueueLearnDueWork(ctx, { ...input, pilotScoped: true }))
  const first = await work()
  expect(first).toMatchObject({ pilotScoped: true, dueAt: START })
  await t.run(ctx => enqueueLearnDueWork(ctx, { ...input, dueAt: START + 1 }))
  const reused = await work()
  expect(reused).toMatchObject({ _id: first!._id, dueAt: START })
  expect(reused?.pilotScoped).toBeUndefined()
})

test(`${ORDINARY_PARITY_TEST} due-work dispatch for five ordinary owners matches dev`, async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
    .mockReturnValue('00000000-0000-4000-8000-000000000002')
  const t = convexTest({ schema, modules: import.meta.glob('./**/*.ts'), transactionLimits: true })
  for (let index = 0; index < 5; index++) {
    const subject = `due-parity-${index}`
    const f = await fixture({ test: t, identity: { subject, tokenIdentifier: `https://auth.example|${subject}` } })
    expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  }
  const workIds = await t.run(async ctx => {
    const due = await ctx.db.query('learnMeasurementDueWork').withIndex('by_nextAttemptAt', q => q.lte('nextAttemptAt', START)).take(32)
    for (const row of due) {
      if (row.kind !== 'assignment') await ctx.db.patch(row._id, { nextAttemptAt: START + 1 })
    }
    return due.filter(row => row.kind === 'assignment').map(row => row._id)
  })
  expect(workIds).toHaveLength(5)

  const cron = learnDueCron()
  const before = await captureOrdinaryState(t)
  const measured = await t.mutation(async ctx => {
    const result = await ctx.runMutation(cron.reference, cron.args)
    const metrics = await ctx.meta.getTransactionMetrics()
    return { result, ranges: metrics.databaseQueries.used, rows: metrics.documentsRead.used, writes: metrics.documentsWritten.used }
  })
  expectWorkerParity('ordinaryDueWorkSweep', measured, devSweep)
  expectOrdinaryEffects('worker:ordinaryDueWorkSweep', before, await captureOrdinaryState(t))
  for (const workId of workIds) {
    expect(await t.run(ctx => ctx.db.get(workId))).toMatchObject({ generation: 1, inFlight: true })
  }
})

async function materialized(options: Parameters<typeof fixture>[0] = {}) {
  const f = await fixture(options)
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  await runLearnDueCron(f.t)
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
  vi.setSystemTime((await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')!.closeAt)
  await runLearnDueCron(f.t)
  return f
}

test('#569 finding 1: a cleared access block is retried and opens before closure', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', operationalEligibility: 'blocked', reasonCode: 'not_admitted' })
  const pending = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  expect(pending).toMatchObject({ state: 'pending', attempts: 0, domainChecks: 1 })
  expect(pending.nextAttemptAt).toBe(slot.openAt + 60_000)
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  vi.setSystemTime(pending.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', eligibleAt: Date.now() })
  expect((await f.work()).some(row => row._id === pending._id)).toBe(false)
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_never_presented_v1' })
})

test('#569 finding 2: enrollment in the completed sweep millisecond retains its first work', async () => {
  const f = await fixture()
  expect(await tick(f)).toMatchObject({ status: 'complete' })
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  expect(await f.work()).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'owner', dueAt: START, state: 'pending' }),
    expect.objectContaining({ kind: 'assignment', dueAt: START, state: 'pending' }),
  ]))
  vi.setSystemTime(START + 1)
  await runLearnDueCron(f.t)
  const delayed = (await f.opportunities()).filter(row => row.horizonDays)
  expect(delayed).toHaveLength(2)
  for (const row of delayed) expect(row).toMatchObject({ phase: 'preparing', operationalEligibility: 'pending' })
  expect((await f.work()).filter(row => row.state === 'pending')).toEqual([])
})

test('enrollment and its due records roll back together when their mutation fails', async () => {
  const f = await fixture()
  await expect(f.owner.mutation(async ctx => {
    const enrolled = await ctx.runMutation(measurement.enrollProspect, { studySessionId: f.graph.studySessionId,
      familyId: f.begun.familyId, entryPoint: 'today' })
    expect(enrolled).toMatchObject({ status: 'admitted' })
    const work = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q => q.eq('userId', userId)).take(8)
    expect(work.filter(row => row.kind !== 'plan_pin_release')).toHaveLength(4)
    expect(work.filter(row => row.kind === 'plan_pin_release')).toEqual([expect.objectContaining({ state: 'maintenance', duringRollback: true })])
    throw new Error('synthetic_enrollment_failure')
  })).rejects.toThrow('synthetic_enrollment_failure')
  expect(await f.work()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnPlanWorkPins').first())).toBeNull()
  expect(await f.opportunities()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).take(2))).toEqual([])
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  expect((await f.work()).filter(row => row.kind === 'owner' || row.kind === 'assignment')).toHaveLength(2)
})

test.each(['responses', 'delivery', 'catalog'] as const)('legacy enrollment with %s off keeps the result and creates no plan pins', async gate => {
  const f = await fixture({ transactionLimits: true })
  if (gate === 'catalog') await f.t.run(ctx => ctx.db.patch(f.graph.catalogId, { measurementCapability: { enabled: false } }))
  else policy[gate] = false
  const result = await f.enroll()
  expect(result).toMatchObject({ status: 'admitted', reasonCodes: [] })
  expect(await f.enroll()).toEqual(result)
  expect((await f.opportunities()).find(row => row.purpose.kind === 'measurement_cold')).toMatchObject({ phase: 'ready' })
  expect(await f.t.run(ctx => ctx.db.query('learnPlanWorkPins').first())).toBeNull()
  expect((await f.work()).filter(row => row.kind === 'plan_pin_release')).toEqual([])
})

test.each([true, false])('materializing delayed opportunities follows catalog pin authority enabled=%s', async enabled => {
  const f = await fixture({ transactionLimits: true })
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  await f.t.run(ctx => ctx.db.patch(f.graph.catalogId, { measurementCapability: { enabled } }))
  await runLearnDueCron(f.t)
  const delayed = (await f.opportunities()).filter(row => row.purpose.kind === 'measurement_delayed')
  expect(delayed).toHaveLength(2)
  for (const row of delayed) {
    if (enabled) {
      expect(row.workPlanPinId).toBeDefined()
      expect(await f.t.run(ctx => ctx.db.get(row.workPlanPinId!))).toMatchObject({ releasedAt: expect.any(Number) })
    } else expect(row.workPlanPinId).toBeUndefined()
  }
})

test('an opportunity first materialized after openAt is drained in the same recovery chain', async () => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  expect((await f.opportunities()).filter(row => row.horizonDays)).toEqual([])
  vi.setSystemTime(START + 7 * 86_400_000)
  await runLearnDueCron(f.t)
  const delayed = (await f.opportunities()).find(row => row.horizonDays === 7)!
  expect(delayed.createdAt).toBeGreaterThan(delayed.openAt)
  expect(delayed).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', eligibleAt: Date.now() })
  expect((await f.work()).filter(row => row.state === 'pending')).toEqual([])
  expect((await f.work()).find(row => row.key === `${delayed._id}:close`)).toMatchObject({ state: 'scheduled', dueAt: delayed.closeAt })
})

test('#569 finding 3: a fault in the scheduled owner mutation retains work until successful retry', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(slot.openAt)
  const failure = vi.spyOn(dueWork, 'processLearnMeasurementDueOpportunity').mockImplementationOnce(async ctx => {
    await ctx.db.patch(slot._id, { operationalEligibility: 'blocked', reasonCode: 'synthetic_fault' })
    throw new Error('synthetic_owner_mutation_failure')
  })
  await tick(f)
  const dispatched = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(failure).toHaveBeenCalledOnce()
  const pending = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  expect(pending).toMatchObject({ state: 'pending', attempts: 1 })
  expect(pending.lastProcessedGeneration).not.toBe(pending.lastDispatchedGeneration)
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toMatchObject({ state: { kind: 'success' } })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', operationalEligibility: 'pending' })
  const staleArgs = { userId, workId: pending._id, generation: pending.generation }
  vi.setSystemTime(pending.nextAttemptAt - 1)
  expect(await tick(f)).toMatchObject({ scheduledLearners: 0 })
  vi.setSystemTime(pending.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect((await f.work()).find(row => row._id === pending._id)).toBeUndefined()
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible' })
  const before = await f.opportunities()
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), staleArgs)
  expect(await f.opportunities()).toEqual(before)
})

test('a non-returning learner is materialized, opened and closed by the registered cron', async () => {
  const f = await materialized()
  for (const horizonDays of [7, 30]) {
    const slot = (await f.opportunities()).find(row => row.horizonDays === horizonDays)!
    vi.setSystemTime(slot.openAt)
    await runLearnDueCron(f.t)
    const ready = (await f.opportunities()).find(row => row._id === slot._id)!
    expect(ready).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', eligibleAt: slot.openAt })
    expect(ready.deliveryGrantId).toBeUndefined()
    vi.setSystemTime(slot.closeAt)
    await runLearnDueCron(f.t)
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_never_presented_v1' })
  }
  expect(await f.work()).toEqual([])
})

test('the first enabled tick after downtime drains more than one page without a population sweep', async () => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  await f.t.run(async ctx => {
    for (let index = 0; index < 33; index++) {
      const owner = `https://due.example|backlog-${index}`
      await ctx.db.insert('learnAssessmentCatalogs', { userId: owner, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: START,
        catalogRevision: 1, instrumentationEpoch: 'fixture.v1', historyCompleteness: 'prospective_complete', historyBasisVersion: 'fixture.v1',
        historyCoverageWatermark: 'fixture.v1', measurementCapability: { enabled: true } })
      await ctx.db.insert('learnMeasurementSourceWatermarks', { userId: owner, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: START,
        sourceVersion: 'learn-v2.measurement-report-source.v4', sequence: 0, dueWorkThrough: null, historyCoverage: 'complete', updatedAt: START })
      await enqueueLearnDueWork(ctx, { userId: owner, key: 'owner', kind: 'owner', dueAt: START })
    }
  })
  vi.setSystemTime(START + 2 * 86_400_000)
  expect(await tick(f)).toMatchObject({ visited: 16, scheduledLearners: 16, continued: true })
  expect(await tick(f)).toMatchObject({ status: 'busy', scheduledLearners: 0 })
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  const watermarks = await f.t.run(ctx => ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_createdAt', q => q.lte('createdAt', START)).take(35))
  expect(watermarks).toHaveLength(34)
  for (const row of watermarks) expect(row.dueWorkThrough).toBe(Date.now())
  const pending = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_state_and_nextAttemptAt', q => q.eq('state', 'pending')).take(40))
  expect(pending).toEqual([])
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
})

test('the due sweep gives each leased Today owner a separate execution transaction', async () => {
  const f = await fixture({ transactionLimits: true })
  const followingOwner = 'https://due.example|following-owner'
  await f.t.run(async ctx => {
    await enqueueLearnDueWork(ctx, { userId, key: 'today-admission-retry', kind: 'today_retry', dueAt: START })
    await ctx.db.insert('users', { tokenIdentifier: followingOwner, name: 'Following owner' })
  })
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: followingOwner, enabled: false })
  expect(await tick(f)).toMatchObject({ scheduledLearners: 2, visited: 2 })
  const leased = await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_inFlight', q => q.eq('inFlight', true)).take(2))
  expect(new Set(leased.map(work => work.scheduledFunctionId)).size).toBe(2)
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  expect(await f.work()).toEqual([])
  expect(await f.t.run(ctx => ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q => q.eq('userId', followingOwner)).first())).toBeNull()
  expect(Date.now() - START).toBeLessThan(60_000)
})

test.each(['marked', 'legacy'] as const)('the rollback dispatcher retires an obsolete %s Today retry from report coverage', async state => {
  const f = await fixture({ transactionLimits: true })
  const runId = await f.t.run(async ctx => {
    await enqueueLearnDueWork(ctx, { userId, key: 'today-admission-retry', kind: 'today_retry', dueAt: START })
    if (state === 'legacy') {
      const retry = (await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId_and_key', q =>
        q.eq('userId', userId).eq('key', 'today-admission-retry')).unique())!
      await ctx.db.patch(retry._id, { duringRollback: undefined })
    }
    await ctx.db.insert('learnMeasurementSourceWatermarks', { userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: START,
      sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, sequence: 0, dueWorkThrough: START, historyCoverage: 'complete', updatedAt: START })
    return await ctx.db.insert('learnMeasurementReportRuns', { userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: START,
      reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION, queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION, cohortVersion: 'fixture.v1',
      epoch: 'fixture.v1', protocolVersion: 'fixture.v1', baselineSha: 'fixture', adapterVersion: 'fixture.v1', codeVersion: 'fixture.v1', rosterDigest: 'fixture',
      cutoff: START, enrollmentStartAt: START - 1, enrollmentEndAt: START, status: 'building', extractionStartedAt: START,
      sourceCoverage: 'complete', rowCount: 0, inputBytes: 0, bootstrapSeed: 'fixture', bootstrapReplicates: 10000 })
  })
  const opportunities = await f.opportunities()
  policy.responses = false
  policy.reports = true
  const watermark = () => f.t.run(ctx => readLearnMeasurementWatermarkSnapshot(ctx, userId, runId))
  expect(await watermark()).toMatchObject({ dueWorkThrough: null })
  expect(await runLearnDueCron(f.t)).toMatchObject({ scheduledLearners: 1 })
  expect(await f.work()).toEqual([])
  expect(await f.opportunities()).toEqual(opportunities)
  expect(await watermark()).toMatchObject({ dueWorkThrough: START })
})

test.each(['archived_void', 'missing_cold_opportunity', 'protocol_pins_mismatch'] as const)(
  'a permanently unavailable %s assignment settles its due work and resolves coverage', async reason => {
    const f = await fixture()
    expect(await f.enroll()).toMatchObject({ status: 'admitted' })
    const assignment = (await f.t.run(ctx => ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId)).first()))!
    await f.t.run(async ctx => {
      if (reason === 'archived_void') await ctx.db.patch(assignment.learningVoidId, { status: 'archived' })
      else if (reason === 'protocol_pins_mismatch') await ctx.db.patch(assignment._id, { protocolVersion: 'superseded.protocol.v0' })
      else {
        const { _id: _id, _creationTime: _time, ...fields } = assignment
        const orphan = await ctx.db.insert('learnMeasurementAssignments', { ...fields, assignmentKey: 'missing_cold_fixture' })
        await enqueueLearnDueWork(ctx, { userId, assignmentId: orphan, learningVoidId: assignment.learningVoidId, key: `assignment:${orphan}`, kind: 'assignment', dueAt: Date.now() })
      }
      await enqueueLearnDueWork(ctx, { userId, key: 'owner', kind: 'owner', dueAt: Date.now() })
    })
    vi.setSystemTime(START + 1)
    await runLearnDueCron(f.t)
    const remaining = await f.work()
    expect(remaining.filter(row => row.kind === 'owner' || row.kind === 'assignment')).toEqual([])
    expect(remaining.filter(row => row.kind !== 'plan_pin_release').every(row => row.state === 'scheduled')).toBe(true)
    const watermark = await f.t.run(ctx => ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).unique())
    expect(watermark?.dueWorkThrough).toBe(START + 1)
    expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(reason === 'missing_cold_opportunity' ? 2 : 0)
    for (const row of remaining) {
      vi.setSystemTime(row.nextAttemptAt)
      await runLearnDueCron(f.t)
    }
    vi.setSystemTime(START + 120 * 86_400_000)
    await runLearnDueCron(f.t)
    expect(await f.work()).toEqual([])
    expect(await tick(f)).toMatchObject({ status: 'complete', scheduledLearners: 0 })
    expect(await f.t.run(ctx => hasUnresolvedLearnDueWork(ctx, userId, Date.now()))).toBe(false)
  },
)

test('an access block cleared after more than two hours still opens its check', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  while (Date.now() < slot.openAt + 3 * 3_600_000) {
    const pending = (await f.work()).find(row => row.key === `${slot._id}:open`)!
    expect(pending).toMatchObject({ state: 'pending', attempts: 0 })
    expect(pending.nextAttemptAt - Date.now()).toBeLessThanOrEqual(3_600_000)
    vi.setSystemTime(pending.nextAttemptAt)
    await runLearnDueCron(f.t)
  }
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: 'not_admitted' })
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  vi.setSystemTime((await f.work()).find(row => row.key === `${slot._id}:open`)!.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', eligibleAt: Date.now() })
})

test.each(['not_admitted', 'novel_item_unavailable', 'evidence_unavailable', 'catalogue'] as const)(
  'a permanent %s block keeps its retry reason and closes without presentation', async block => {
    const f = await materialized()
    const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
    if (block === 'not_admitted') await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
    else await f.t.run(async ctx => {
      if (block === 'catalogue') await ctx.db.patch(f.graph.catalogId, { measurementCapability: { enabled: false } })
      else if (block === 'evidence_unavailable') await ctx.db.patch(slot.assignmentId!, { evidenceStatus: 'evidence_unavailable' })
      else {
        if (slot.assessmentPins.kind !== 'measurement') throw new Error('Expected Measurement Item')
        await ctx.db.insert('learnAssessmentExposures', { userId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: Date.now(),
          caseId: slot.assessmentPins.itemPins.caseId, serverTime: Date.now(), purpose: 'delayed_measurement', status: 'granted',
          projectionDigest: 'fixture', deliveryReceiptHash: 'permanent_block_fixture', policyVersion: 'fixture.v1', provenanceVersion: 'fixture.v1' })
      }
    })
    vi.setSystemTime(slot.openAt)
    await runLearnDueCron(f.t)
    const blockReason = block === 'catalogue' ? 'not_admitted' : block
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: blockReason })
    const reasonCode = `system_today_${blockReason}_v1`
    while (Date.now() < slot.closeAt) {
      const pending = (await f.work()).find(row => row.key === `${slot._id}:open`)!
      expect(pending).toMatchObject({ state: 'pending', attempts: 0 })
      expect(pending.nextAttemptAt).toBeLessThanOrEqual(slot.closeAt)
      vi.setSystemTime(pending.nextAttemptAt)
      await runLearnDueCron(f.t)
    }
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode })
    expect((await f.work()).filter(row => row.assessmentOpportunityId === slot._id)).toEqual([])
    const facts = await f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts').withIndex('by_userId_and_fact_assessmentOpportunityId', q =>
      q.eq('userId', userId).eq('fact.assessmentOpportunityId', slot._id)).order('desc').take(1))
    expect(facts[0]?.fact).toMatchObject({ kind: 'opportunity', status: 'abandoned', reasonCode })
  },
)

test('a poisoned recovery cannot block a healthy learner and is parked after bounded failures', async () => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  const healthy = await fixture({ test: f.t, identity: { tokenIdentifier: 'https://due.example|healthy', subject: 'healthy' } })
  expect(await healthy.enroll()).toMatchObject({ status: 'admitted' })
  await runLearnDueCron(f.t)
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  const healthySlot = (await healthy.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const before = await f.t.run(ctx => ctx.db.get(slot._id))
  const poisoned = (await f.work()).find(row => row.key === `${slot._id}:close`)!
  await f.t.run(ctx => ctx.db.patch(poisoned._id, { attempts: LEARN_DUE_WORK_MAX_ATTEMPTS }))
  const original = dueWork.processLearnMeasurementDueOpportunity
  const failure = vi.spyOn(dueWork, 'processLearnMeasurementDueOpportunity').mockImplementation(async (ctx, assignment, protocol, row, through) => {
    if (row._id === slot._id) {
      await ctx.db.patch(row._id, { reasonCode: 'synthetic_partial_failure' })
      throw new Error('synthetic_recovery_failure')
    }
    return original(ctx, assignment, protocol, row, through)
  })
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(healthySlot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_never_presented_v1' })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toEqual(before)
  let parked = (await f.work()).find(row => row._id === poisoned._id)!
  expect(parked).toMatchObject({ state: 'parked', recoveryAttempts: 1 })
  for (let attempt = 2; attempt <= LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS; attempt++) {
    vi.setSystemTime(parked.nextAttemptAt)
    await runLearnDueCron(f.t)
    parked = (await f.work()).find(row => row._id === poisoned._id)!
    expect(parked.recoveryAttempts).toBe(attempt)
  }
  expect(parked).toMatchObject({ state: 'terminal', nextAttemptAt: Date.now() + learnDueWorkRecoveryBackoff(LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS + 1) })
  expect(failure.mock.calls.filter(call => call[3]._id === slot._id)).toHaveLength(LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS)
  vi.setSystemTime(Date.now() + 3_600_000)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(poisoned._id))).toEqual(parked)
  failure.mockRestore()
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_never_presented_v1' })
  expect((await f.work()).some(row => row._id === poisoned._id)).toBe(false)
})

test('assignment faults preserve unopened checks and an in-progress check, then allow recovery', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const ready = (await f.opportunities()).find(row => row._id === slot._id)!
  if (ready.contextPins.kind !== 'session') throw new Error('Expected dedicated check')
  const sessionId = ready.contextPins.studySessionId
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: sessionId,
    expectedSessionRevision: ready.contextPins.sessionRevision, expectedContentRevision: ready.contextPins.contentRevision,
    entryPoint: 'today', idempotencyKey: 'assignment_fault_live_check' })).toMatchObject({ status: 'assessment' })
  const before = await f.opportunities()
  expect(before.find(row => row._id === slot._id)).toMatchObject({ phase: 'test_open' })
  const session = await f.t.run(ctx => getLearnSession(ctx, sessionId))
  expect(session).toMatchObject({ status: 'in_progress' })
  await f.t.run(ctx => enqueueLearnDueWork(ctx, { userId, assignmentId: slot.assignmentId, learningVoidId: slot.learningVoidId,
    key: `assignment:${slot.assignmentId}`, kind: 'assignment', dueAt: Date.now() }))
  const failure = vi.spyOn(dueWork, 'materializeLearnMeasurementAssignment').mockRejectedValue(new Error('synthetic_assignment_failure'))
  let work = (await f.work()).find(row => row.kind === 'assignment')!
  for (let attempt = 1; attempt <= LEARN_DUE_WORK_MAX_ATTEMPTS; attempt++) {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.kind === 'assignment')!
    expect(work.attempts).toBe(attempt)
    expect(await f.opportunities()).toEqual(before)
    expect(await f.t.run(ctx => getLearnSession(ctx, sessionId))).toEqual(session)
  }
  expect(work).toMatchObject({ state: 'parked', reasonCode: 'retries_exhausted' })
  expect(before.find(row => row.horizonDays === 30)!.openAt).toBeGreaterThan(Date.now())
  failure.mockRestore()
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect((await f.work()).find(row => row._id === work._id)).toBeUndefined()
  expect(await f.opportunities()).toEqual(before)
})

test('a later successful materialization is not fenced by a parked assignment record', async () => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  const work = (await f.work()).find(row => row.kind === 'assignment')!
  await f.t.run(ctx => ctx.db.patch(work._id, { state: 'terminal', attempts: LEARN_DUE_WORK_MAX_ATTEMPTS, nextAttemptAt: Number.MAX_SAFE_INTEGER }))
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
  expect((await f.work()).find(row => row._id === work._id)).toBeUndefined()
})

test('registered workers never read global queue ranges or the dispatch cursor', async () => {
  const forbidden: string[] = []
  const guard = (ctx: MutationCtx): MutationCtx => ({ ...ctx, db: new Proxy(ctx.db, {
    get(target, property) {
      const method = Reflect.get(target, property)
      if (property !== 'query') return typeof method === 'function' ? (...args: unknown[]) => Reflect.apply(method, target, args) : method
      return (table: string) => {
        if (table === 'learnMeasurementDueWorkCursors') { forbidden.push(table); throw new Error('global_cursor_read') }
        const query = Reflect.apply(method, target, [table])
        if (typeof query !== 'object' || query === null) throw new Error('Query is unavailable')
        return new Proxy(query, { get(queryTarget, queryProperty) {
          const queryMethod = Reflect.get(queryTarget, queryProperty)
          if (queryProperty === 'withIndex') return (index: string, ...args: unknown[]) => {
            if (table === 'learnMeasurementDueWork' && !index.startsWith('by_userId')) { forbidden.push(index); throw new Error('global_due_read') }
            return Reflect.apply(queryMethod, queryTarget, [index, ...args])
          }
          return typeof queryMethod === 'function' ? (...args: unknown[]) => Reflect.apply(queryMethod, queryTarget, args) : queryMethod
        } })
      }
    },
  }) })
  const args = { userId: v.string(), workId: v.id('learnMeasurementDueWork'), generation: v.number(), recovering: v.optional(v.boolean()) }
  const invoke = (registration: object, ctx: MutationCtx, input: unknown) => {
    const handler = Reflect.get(registration, '_handler')
    if (typeof handler !== 'function') throw new Error('Mutation handler is unavailable')
    return Promise.resolve(Reflect.apply(handler, undefined, [guard(ctx), input])).then(() => null)
  }
  const modules = import.meta.glob('./**/*.ts')
  const t = convexTest({ schema, transactionLimits: true, modules: { ...modules, './learnV2MeasurementDueWork.ts': async () => ({ ...workFunctions,
    processDelayedCheckWork: internalMutation({ args, handler: (ctx, input) => invoke(workFunctions.processDelayedCheckWork, ctx, input) }),
    applyDelayedCheckWork: internalMutation({ args, handler: (ctx, input) => invoke(workFunctions.applyDelayedCheckWork, ctx, input) }),
  }) } })
  const f = await fixture({ test: t })
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  await runLearnDueCron(t)
  expect(forbidden).toEqual([])
  expect((await f.work()).filter(row => row.state === 'pending')).toEqual([])
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
})

const operator = {
  list: makeFunctionReference<'query', { state: 'parked' | 'terminal', limit?: number }, Array<{ workId: string, kind: string, state: string, attempts: number }>>('learnV2MeasurementDueWork:listDelayedCheckFaults'),
  requeue: makeFunctionReference<'mutation', { workIds: string[] }, { requeued: number }>('learnV2MeasurementDueWork:requeueDelayedCheckWork'),
}
const slotFacts = (f: Awaited<ReturnType<typeof fixture>>, id: string) => f.t.run(ctx => ctx.db.query('learnMeasurementReportFacts')
  .withIndex('by_userId_and_fact_assessmentOpportunityId', q => q.eq('userId', userId).eq('fact.assessmentOpportunityId', id as never)).take(16))

test.each([false, true])('faults after a cleared block retry hourly in the window and never close as the old block: recovered=%s', async recovered => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ operationalEligibility: 'blocked', reasonCode: 'not_admitted' })
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
  const failure = vi.spyOn(dueWork, 'processLearnMeasurementDueOpportunity').mockRejectedValue(new Error('synthetic_cleared_block_fault'))
  const key = `${slot._id}:open`
  let work = (await f.work()).find(row => row.key === key)!
  for (let attempt = 1; attempt <= LEARN_DUE_WORK_MAX_ATTEMPTS; attempt++) {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.key === key)!
  }
  expect(work).toMatchObject({ state: 'parked', attempts: LEARN_DUE_WORK_MAX_ATTEMPTS, recoveryAttempts: 0 })
  expect(work.windowFaultAt).toBeLessThan(slot.closeAt)
  const retryAt = Date.now() + 3_600_000
  expect(work.nextAttemptAt).toBe(retryAt)
  expect(retryAt).toBeLessThan(slot.closeAt - 12 * 3_600_000)
  if (recovered) {
    failure.mockRestore()
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'ready', operationalEligibility: 'eligible', eligibleAt: retryAt })
    expect((await f.work()).some(row => row.key === key)).toBe(false)
    return
  }
  let retries = 0
  while (work.nextAttemptAt < slot.closeAt) {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.key === key)!
    expect(work).toMatchObject({ state: 'parked', recoveryAttempts: 0 })
    expect(work.nextAttemptAt - Date.now()).toBeLessThanOrEqual(3_600_000)
    retries++
  }
  expect(retries).toBeLessThanOrEqual(24)
  failure.mockRestore()
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await f.work()).filter(row => row.assessmentOpportunityId === slot._id)).toEqual([])
})

test.each(['cleared', 'changed', 'held'] as const)(
  'a block %s just before close retains the recorded opening decision', async change => {
    const reasonCode = 'system_today_not_admitted_v1'
    const f = await materialized()
    const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
    await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
    vi.setSystemTime(slot.openAt)
    await runLearnDueCron(f.t)
    let work = (await f.work()).find(row => row.key === `${slot._id}:open`)!
    while (work.nextAttemptAt < slot.closeAt) {
      vi.setSystemTime(work.nextAttemptAt)
      await runLearnDueCron(f.t)
      work = (await f.work()).find(row => row.key === `${slot._id}:open`)!
    }
    expect(slot.closeAt - Date.now()).toBeLessThanOrEqual(3_600_000)
    vi.setSystemTime(slot.closeAt - 30 * 60_000)
    if (change !== 'held') await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: true })
    if (change === 'changed') await f.t.run(ctx => ctx.db.patch(slot.assignmentId!, { evidenceStatus: 'evidence_unavailable' }))
    expect(await tick(f)).toMatchObject({ scheduledLearners: 0 })
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: 'not_admitted' })
    vi.setSystemTime(slot.closeAt)
    await runLearnDueCron(f.t)
    expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode })
    expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode })
  },
)

test('swallowed faults are logged without payloads and operators can list and requeue parked work', async () => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const failure = vi.spyOn(dueWork, 'materializeLearnMeasurementAssignment').mockRejectedValue(new Error('PRIVATE-LEARNER-CANARY'))
  let work = (await f.work()).find(row => row.kind === 'assignment')!
  for (let attempt = 1; attempt <= LEARN_DUE_WORK_MAX_ATTEMPTS; attempt++) {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.kind === 'assignment')!
  }
  expect(work).toMatchObject({ state: 'parked', reasonCode: 'retries_exhausted' })
  const lines = log.mock.calls.map(call => String(call[0])).filter(line => line.startsWith('learn_due_work_fault '))
  const entries = lines.filter(line => line.includes(`"workId":"${work._id}"`))
  expect(entries).toHaveLength(LEARN_DUE_WORK_MAX_ATTEMPTS)
  for (const line of lines) {
    expect(line).not.toContain('PRIVATE-LEARNER-CANARY')
    expect(line).not.toContain(userId)
  }
  expect(JSON.parse(entries.at(-1)!.slice('learn_due_work_fault '.length))).toEqual({ workId: work._id, kind: 'assignment', assignmentId: work.assignmentId,
    assessmentOpportunityId: null, errorClass: 'Error', state: 'parked', attempts: LEARN_DUE_WORK_MAX_ATTEMPTS, recoveryAttempts: 0, nextAttemptAt: work.nextAttemptAt })
  const listed = await f.t.query(operator.list, { state: 'parked' })
  expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ workId: work._id, kind: 'assignment', state: 'parked', attempts: LEARN_DUE_WORK_MAX_ATTEMPTS })]))
  expect(listed.every(row => row.state === 'parked')).toBe(true)
  expect(JSON.stringify(listed)).not.toContain(userId)
  expect(await f.t.query(operator.list, { state: 'terminal' })).toEqual([])
  failure.mockRestore()
  const workIds = listed.map(row => row.workId)
  expect(await f.t.mutation(operator.requeue, { workIds })).toEqual({ requeued: workIds.length })
  expect((await f.work()).find(row => row._id === work._id)).toMatchObject({ state: 'pending', attempts: 0, recoveryAttempts: 0, nextAttemptAt: Date.now() })
  expect(await f.t.mutation(operator.requeue, { workIds })).toEqual({ requeued: 0 })
  await runLearnDueCron(f.t)
  expect((await f.work()).filter(row => workIds.includes(row._id) && row.state !== 'scheduled')).toEqual([])
  expect(await f.t.query(operator.list, { state: 'parked' })).toEqual([])
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
})

test.each(['owner', 'assignment'] as const)('a terminal %s record recovers automatically after the incident ends', async kind => {
  const f = await fixture()
  expect(await f.enroll()).toMatchObject({ status: 'admitted' })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const failure = kind === 'owner'
    ? vi.spyOn(dueWork, 'materializeLearnMeasurementDueBatch').mockRejectedValue(new Error('synthetic_incident'))
    : vi.spyOn(dueWork, 'materializeLearnMeasurementAssignment').mockRejectedValue(new Error('synthetic_incident'))
  if (kind === 'owner') await f.t.run(async ctx => {
    const records = await ctx.db.query('learnMeasurementDueWork').withIndex('by_userId', q => q.eq('userId', userId)).take(8)
    for (const row of records.filter(row => row.kind !== 'owner')) await ctx.db.delete(row._id)
  })
  let work = (await f.work()).find(row => row.kind === kind)!
  const started = Date.now()
  while (work.state !== 'terminal') {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.kind === kind)!
  }
  expect(work.recoveryAttempts).toBe(LEARN_DUE_WORK_MAX_RECOVERY_ATTEMPTS)
  expect(Date.now() - started).toBeGreaterThan(9 * 3_600_000)
  const backoffs = []
  for (let index = 0; index < 3; index++) {
    backoffs.push(work.nextAttemptAt - Date.now())
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.kind === kind)!
    expect(work).toMatchObject({ state: 'terminal' })
  }
  expect(backoffs).toEqual([8, 16, 24].map(hours => hours * 3_600_000))
  expect(work.nextAttemptAt - Date.now()).toBe(24 * 3_600_000)
  expect(await f.t.run(ctx => hasUnresolvedLearnDueWork(ctx, userId, Date.now()))).toBe(true)
  failure.mockRestore()
  vi.setSystemTime(work.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect((await f.work()).some(row => row.kind === kind)).toBe(false)
  expect((await f.opportunities()).filter(row => row.horizonDays)).toHaveLength(2)
  const pending = (await f.work()).filter(row => row.state !== 'scheduled')
  expect(pending).toEqual([])
  expect(await f.t.run(ctx => hasUnresolvedLearnDueWork(ctx, userId, Date.now()))).toBe(false)
})

test('faults on closing work after close keep their exponential backoff', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(dueWork, 'processLearnMeasurementDueOpportunity').mockRejectedValue(new Error('synthetic_close_fault'))
  vi.setSystemTime(slot.closeAt)
  for (const attempts of [1, 2, 3]) {
    await runLearnDueCron(f.t)
    const work = (await f.work()).find(row => row.key === `${slot._id}:close`)!
    expect(work).toMatchObject({ state: 'pending', attempts })
    expect(work.windowFaultAt).toBeUndefined()
    expect(work.nextAttemptAt - Date.now()).toBe(60_000 * 2 ** (attempts - 1))
    vi.setSystemTime(work.nextAttemptAt)
  }
})

test('an in-window fault is attributed to the scheduler even when a block is also recorded at close', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const failure = vi.spyOn(dueWork, 'processLearnMeasurementDueOpportunity').mockRejectedValueOnce(new Error('synthetic_blocked_fault'))
  let work = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  vi.setSystemTime(work.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect(failure).toHaveBeenCalledOnce()
  work = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  expect(work).toMatchObject({ state: 'pending', attempts: 1, windowFaultAt: Date.now() })
  while (work.nextAttemptAt < slot.closeAt) {
    vi.setSystemTime(work.nextAttemptAt)
    await runLearnDueCron(f.t)
    work = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  }
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: 'not_admitted' })
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
})

test.each(['cron', 'owner', 'fact', 'takeover'] as const)('a wrapper failure before its handler survives %s retirement at close', async path => {
  let failedWorkId = ''
  const handler = Reflect.get(workFunctions.processDelayedCheckWork, '_handler')
  if (typeof handler !== 'function') throw new Error('Mutation handler is unavailable')
  const entered = vi.fn()
  const modules = import.meta.glob('./**/*.ts')
  const t = convexTest({ schema, transactionLimits: true, modules: { ...modules, './learnV2MeasurementDueWork.ts': async () => ({ ...workFunctions,
    processDelayedCheckWork: internalMutation({
      args: { userId: v.string(), workId: v.id('learnMeasurementDueWork'), generation: v.number(), recovering: v.optional(v.boolean()) },
      handler: async (ctx, input) => {
        if (input.workId === failedWorkId) throw new Error('synthetic_wrapper_failure_before_handler')
        entered(input.workId)
        return Reflect.apply(handler, undefined, [ctx, input])
      },
    }),
  }) } })
  const f = await materialized({ test: t })
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const opening = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  failedWorkId = opening._id
  entered.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.setSystemTime(slot.closeAt - 60_000)
  await f.t.run(ctx => ctx.db.patch(opening._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const dispatched = (await f.work()).find(row => row._id === opening._id)!
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(entered).not.toHaveBeenCalled()
  expect(dispatched.nextAttemptAt).toBeGreaterThan(slot.closeAt)
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toMatchObject({
    state: { kind: 'failed' }, completedTime: slot.closeAt - 60_000,
  })
  expect((await f.work()).find(row => row._id === opening._id)?.windowFaultAt).toBeUndefined()
  vi.setSystemTime(path === 'takeover' ? dispatched.nextAttemptAt : slot.closeAt)
  if (path === 'takeover') {
    failedWorkId = ''
    await tick(f)
    const retry = (await f.work()).find(row => row._id === opening._id)!
    await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), {
      userId, workId: retry._id, generation: retry.generation,
    })
    expect((await f.work()).find(row => row._id === opening._id)?.windowFaultAt).toBeLessThanOrEqual(slot.closeAt)
    await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  }
  else if (path === 'cron') await runLearnDueCron(f.t)
  else if (path === 'owner') await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  else await f.t.mutation(async ctx => {
    await ctx.db.patch(slot._id, { phase: 'abandoned', operationalEligibility: 'blocked', reasonCode: 'not_admitted', revision: slot.revision + 2 })
    const assignment = await ctx.db.get(slot.assignmentId!)
    if (assignment?.status !== 'admitted') throw new Error('Expected admitted assignment')
    const { writeMeasurementOpportunityFact } = await import('./lib/learnV2Measurement')
    await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(slot._id))!)
  })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await f.work()).filter(row => row.assessmentOpportunityId === slot._id)).toEqual([])
})

test('a successful wrapper job with a continuing block closes with the opening reason', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const opening = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  vi.setSystemTime(slot.closeAt - 60_000)
  await f.t.run(ctx => ctx.db.patch(opening._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const dispatched = (await f.work()).find(row => row._id === opening._id)!
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toMatchObject({ state: { kind: 'success' } })
  expect((await f.work()).find(row => row._id === opening._id)).toMatchObject({ attempts: 0, nextAttemptAt: slot.closeAt })
  await f.t.run(ctx => ctx.db.patch(opening._id, { scheduledFunctionId: dispatched.scheduledFunctionId, nextAttemptAt: dispatched.nextAttemptAt }))
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_not_admitted_v1' })
  expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_today_not_admitted_v1' })
})

test.each([60_000, 0])('retirement checks the exclusive deadline for an opening receipt scheduled %s ms before close', async beforeClose => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const opening = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  vi.setSystemTime(slot.closeAt - beforeClose)
  await f.t.run(ctx => ctx.db.patch(opening._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const dispatched = (await f.work()).find(row => row._id === opening._id)!
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toMatchObject({
    state: { kind: 'pending' }, scheduledTime: slot.closeAt - beforeClose,
  })
  vi.setSystemTime(slot.closeAt)
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({
    phase: 'abandoned', reasonCode: beforeClose > 0 ? 'system_due_work_late' : 'system_today_not_admitted_v1',
  })
  expect((await f.work()).filter(row => row.assessmentOpportunityId === slot._id)).toEqual([])
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
})

test.each(['opening', 'close'] as const)('opening dispatched inside the window is late when %s runs first at the deadline', async first => {
  const f = await materialized({ transactionLimits: true })
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const opening = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  vi.setSystemTime(slot.closeAt - 60_000)
  await f.t.run(ctx => ctx.db.patch(opening._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const dispatched = (await f.work()).find(row => row._id === opening._id)!
  expect(dispatched.lastDispatchedAt).toBe(slot.closeAt - 60_000)
  vi.setSystemTime(slot.closeAt)
  const finishOpening = () => f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), {
    userId, workId: dispatched._id, generation: dispatched.generation, recovering: false,
  })
  const close = () => f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  if (first === 'opening') {
    await finishOpening()
    await close()
  } else {
    await close()
    await finishOpening()
  }
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({
    todayWindowOutcome: { closedAt: slot.closeAt, reasonCode: 'system_due_work_late' },
  })
  expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_due_work_late' })
})

type InterruptedOpening = 'gc' | 'cancelled' | 'dropped' | 'unrecorded_success' | 'unknown'
async function interruptedOpening(mode: InterruptedOpening, beforeClose = 60_000) {
  let interruptedId = ''
  const handler = Reflect.get(workFunctions.processDelayedCheckWork, '_handler')
  if (typeof handler !== 'function') throw new Error('Mutation handler is unavailable')
  const modules = import.meta.glob('./**/*.ts')
  const t = convexTest({ schema, transactionLimits: true, modules: { ...modules, './learnV2MeasurementDueWork.ts': async () => ({ ...workFunctions,
    processDelayedCheckWork: internalMutation({
      args: { userId: v.string(), workId: v.id('learnMeasurementDueWork'), generation: v.number(), recovering: v.optional(v.boolean()) },
      handler: async (ctx, input) => {
        if (input.workId === interruptedId) {
          if (mode === 'gc') throw new Error('synthetic_unrecorded_opening_failure')
          return null
        }
        return Reflect.apply(handler, undefined, [ctx, input])
      },
    }),
  }) } })
  const f = await materialized({ test: t })
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const opening = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  interruptedId = opening._id
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.setSystemTime(slot.closeAt - beforeClose)
  await f.t.run(ctx => ctx.db.patch(opening._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const dispatched = (await f.work()).find(row => row._id === opening._id)!
  const jobId = dispatched.scheduledFunctionId!
  if (mode === 'cancelled') await f.t.run(ctx => ctx.scheduler.cancel(jobId))
  if (mode === 'dropped') await f.t.run(ctx => Reflect.apply(ctx.db.delete, ctx.db, [jobId]))
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  if (mode === 'gc') {
    expect(await f.t.run(ctx => ctx.db.system.get(jobId))).toMatchObject({ state: { kind: 'failed' } })
    vi.setSystemTime(slot.closeAt + 8 * 86_400_000)
    await f.t.run(ctx => Reflect.apply(ctx.db.delete, ctx.db, [jobId]))
  }
  if (mode === 'unknown') await f.t.run(ctx => Reflect.apply(ctx.db.patch, ctx.db, [jobId, { state: { kind: 'unknown' } }]))
  const receipt = await f.t.run(ctx => ctx.db.system.get(jobId))
  if (mode === 'gc' || mode === 'dropped') expect(receipt).toBeNull()
  else expect(receipt?.state.kind).toBe(mode === 'cancelled' ? 'canceled' : mode === 'unknown' ? 'unknown' : 'success')
  if (mode === 'dropped') await f.t.run(ctx => ctx.db.patch(opening._id, { scheduledFunctionId: undefined, previousScheduledFunctionId: undefined, inFlight: false }))
  return { f, slot, dispatched, allowWorker: () => { interruptedId = '' } }
}

const durableRetirementCases = (['gc', 'cancelled', 'dropped', 'unrecorded_success', 'unknown'] as const)
  .flatMap(mode => (['cron', 'owner', 'fact', 'fact_cancelled', 'fact_invalid', 'takeover', 'requeue', 'deletion'] as const).map(path => ({ mode, path })))
test.each(durableRetirementCases)('unprocessed $mode opening work survives $path retirement without receipt authority', async ({ mode, path }) => {
  const { f, slot, dispatched, allowWorker } = await interruptedOpening(mode)
  if (mode !== 'gc') vi.setSystemTime(path === 'takeover' ? dispatched.nextAttemptAt : slot.closeAt)
  if (path === 'takeover' || path === 'requeue') {
    allowWorker()
    if (path === 'requeue') {
      await f.t.run(ctx => ctx.db.patch(dispatched._id, { state: 'parked', attempts: LEARN_DUE_WORK_MAX_ATTEMPTS }))
      expect(await f.t.mutation(operator.requeue, { workIds: [dispatched._id] })).toMatchObject({ requeued: 1 })
    }
    await tick(f)
    const retry = (await f.work()).find(row => row._id === dispatched._id)!
    await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), {
      userId, workId: retry._id, generation: retry.generation,
    })
    await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  } else if (path === 'cron') await runLearnDueCron(f.t)
  else if (path === 'owner') await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  else if (path === 'deletion') {
    for (let page = 0; page < 10 && (await f.work()).some(row => row._id === dispatched._id); page++)
      await f.t.mutation(ctx => deleteMeasurementVoidBatch(ctx, userId, slot.learningVoidId!))
  } else await f.t.mutation(async ctx => {
    const current = (await ctx.db.get(slot._id))!
    await ctx.db.patch(slot._id, { phase: path === 'fact_cancelled' ? 'cancelled' : path === 'fact_invalid' ? 'invalid' : 'abandoned',
      operationalEligibility: 'blocked', reasonCode: 'not_admitted', revision: current.revision + 1 })
    const assignment = await ctx.db.get(slot.assignmentId!)
    if (assignment?.status !== 'admitted') throw new Error('Expected admitted assignment')
    const { writeMeasurementOpportunityFact } = await import('./lib/learnV2Measurement')
    await writeMeasurementOpportunityFact(ctx, assignment, (await ctx.db.get(slot._id))!)
  })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await slotFacts(f, slot._id)).at(-1)?.fact).toMatchObject({ status: 'abandoned', reasonCode: 'system_due_work_late' })
  expect((await f.work()).filter(row => row.assessmentOpportunityId === slot._id)).toEqual([])
})

test.each(['owner', 'cron'] as const)('successful blocked processing survives receipt GC through %s closure', async path => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.closeAt - 60_000)
  await tick(f)
  const dispatched = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toMatchObject({ state: { kind: 'success' } })
  expect((await f.work()).find(row => row._id === dispatched._id)).toMatchObject({ lastDispatchedAt: slot.closeAt - 60_000,
    lastDispatchedGeneration: dispatched.generation, lastDispatchedFunctionId: dispatched.scheduledFunctionId,
    lastProcessedGeneration: dispatched.generation, lastProcessedAt: slot.closeAt - 60_000 })
  vi.setSystemTime(slot.closeAt + 8 * 86_400_000)
  await f.t.run(ctx => Reflect.apply(ctx.db.delete, ctx.db, [dispatched.scheduledFunctionId!]))
  expect(await f.t.run(ctx => ctx.db.system.get(dispatched.scheduledFunctionId!))).toBeNull()
  if (path === 'cron') await runLearnDueCron(f.t)
  else await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_today_not_admitted_v1' })
})

test('a later successful blocked dispatch cannot erase an earlier cancelled dispatch', async () => {
  const { f, slot, dispatched, allowWorker } = await interruptedOpening('cancelled', 3 * 3_600_000)
  allowWorker()
  vi.setSystemTime(dispatched.nextAttemptAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: 'not_admitted' })
  const processed = (await f.work()).find(row => row._id === dispatched._id)!
  expect(processed.lastProcessedGeneration).toBe(processed.lastDispatchedGeneration)
  expect(processed.undeliveredDispatchAt).toBe(slot.closeAt - 3 * 3_600_000)
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
})

test('rollback close preserves the recorded fault from an interrupted Today opening', async () => {
  const { f, slot, allowWorker } = await interruptedOpening('cancelled')
  expect((await f.t.run(ctx => ctx.db.get(slot._id)))?.todayAdmission).toBeDefined()
  allowWorker()
  policy.responses = false
  vi.setSystemTime(slot.closeAt)
  await runLearnDueCron(f.t)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ todayAdmission: 'closed',
    todayWindowOutcome: { closedAt: slot.closeAt, reasonCode: 'system_due_work_late' } })
}, 30_000)

test('a dispatch and its durable evidence roll back together', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  vi.setSystemTime(slot.openAt)
  const before = await f.work()
  const jobs = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').take(128))
  const cron = learnDueCron()
  await expect(f.t.mutation(async ctx => {
    await ctx.runMutation(cron.reference, cron.args)
    throw new Error('synthetic_dispatch_transaction_failure')
  })).rejects.toThrow('synthetic_dispatch_transaction_failure')
  expect(await f.work()).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').take(128))).toEqual(jobs)
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
})

test('processing in the same millisecond cannot acknowledge a different dispatch generation', async () => {
  const f = await materialized()
  const slot = (await f.opportunities()).find(row => row.horizonDays === 7)!
  await f.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: userId, enabled: false })
  vi.setSystemTime(slot.openAt)
  await runLearnDueCron(f.t)
  const first = (await f.work()).find(row => row.key === `${slot._id}:open`)!
  await f.t.run(ctx => ctx.db.patch(first._id, { nextAttemptAt: Date.now() }))
  await tick(f)
  const second = (await f.work()).find(row => row._id === first._id)!
  expect(second.lastProcessedAt).toBe(second.lastDispatchedAt)
  expect(second.lastProcessedGeneration).not.toBe(second.lastDispatchedGeneration)
  await f.t.run(ctx => ctx.scheduler.cancel(second.scheduledFunctionId!))
  await f.t.finishAllScheduledFunctions(() => vi.runAllTimers())
  vi.setSystemTime(slot.closeAt)
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
})

test.each([false, true])('late processing of the same dispatch cannot acknowledge delivery inside the closed window: legacy=%s', async legacy => {
  const { f, slot, dispatched, allowWorker } = await interruptedOpening('unrecorded_success')
  if (legacy) await f.t.run(ctx => ctx.db.patch(dispatched._id, { lastDispatchedAt: undefined, lastDispatchedGeneration: undefined,
    lastDispatchedFunctionId: undefined, lastProcessedAt: undefined, lastProcessedGeneration: undefined, undeliveredDispatchAt: undefined }))
  allowWorker()
  vi.setSystemTime(slot.closeAt + 60_000)
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), {
    userId, workId: dispatched._id, generation: dispatched.generation,
  })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
})

test.each(['worker', 'void'] as const)('account erasure via %s removes work without recreating outcome facts', async path => {
  const { f, slot, dispatched, allowWorker } = await interruptedOpening('cancelled')
  allowWorker()
  vi.setSystemTime(slot.closeAt)
  await f.t.run(ctx => ctx.db.insert('accountDeletionJobs', { userId, status: 'active', phase: 'documents', startedAt: Date.now(), updatedAt: Date.now() }))
  const before = await slotFacts(f, slot._id)
  if (path === 'worker') await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:processDelayedCheckWork'), {
    userId, workId: dispatched._id, generation: dispatched.generation,
  })
  else for (let page = 0; page < 10 && (await f.work()).some(row => row._id === dispatched._id); page++)
    await f.t.mutation(ctx => deleteMeasurementVoidBatch(ctx, userId, slot.learningVoidId!))
  expect((await f.work()).some(row => row._id === dispatched._id)).toBe(false)
  expect(await slotFacts(f, slot._id)).toEqual(before)
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'preparing', reasonCode: 'not_admitted' })
})

test('a legacy dispatch without optional outcome fields cannot claim successful processing', async () => {
  const { f, slot, dispatched } = await interruptedOpening('gc')
  await f.t.run(ctx => ctx.db.patch(dispatched._id, { lastDispatchedAt: undefined, lastDispatchedGeneration: undefined,
    lastDispatchedFunctionId: undefined, lastProcessedAt: undefined, lastProcessedGeneration: undefined, undeliveredDispatchAt: undefined,
    scheduledFunctionId: undefined, previousScheduledFunctionId: undefined, inFlight: false }))
  await f.t.mutation(makeFunctionReference<'mutation'>('learnV2MeasurementDueWork:materializeDelayedCheckEligibility'), { userId })
  expect(await f.t.run(ctx => ctx.db.get(slot._id))).toMatchObject({ phase: 'abandoned', reasonCode: 'system_due_work_late' })
})

test('direct retirement is inert before the scheduler gate', async () => {
  const f = await materialized()
  const work = (await f.work()).find(row => row.kind === 'open')!
  const { retireLearnMeasurementDueWork } = await import('./lib/learnV2Measurement')
  vi.stubEnv('LEARN_V2_ENABLED', 'false')
  const metrics = await f.t.mutation(async ctx => {
    await retireLearnMeasurementDueWork(ctx, work)
    return ctx.meta.getTransactionMetrics()
  })
  expect(metrics.databaseQueries.used).toBe(0)
  expect(metrics.documentsWritten.used).toBe(0)
  expect(metrics.functionsScheduled.used).toBe(0)
  expect(await f.t.run(ctx => ctx.db.get(work._id))).toEqual(work)
})
