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
import { ORDINARY_PARITY_TEST } from '../tests/support/ordinary-parity-contract'
import { expectWorkerParity, recordingOrdinaryParity } from '../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects } from '../tests/support/ordinary-parity-effects'
import { deriveAudioOverviewJobCapability } from '../server/utils/audio-overview-job-auth'
import schema from './schema'

const policy = vi.hoisted(() => ({ protocol: null as unknown, responses: true }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES,
    get responses() { return policy.responses }, enrollment: true, delivery: true, scoring: false, reports: false, todayCanvasChecks: false } }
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
vi.mock('./lib/learnV2MeasurementAssignment', async original => ({
  ...await original<typeof import('./lib/learnV2MeasurementAssignment')>(),
  getFrozenLearnMeasurementProtocol: () => policy.protocol,
}))

const userId = deliveryIdentity.tokenIdentifier
const pilotSetups = recordingOrdinaryParity ? [false] : [false, true]
const audioWorkerModules = import.meta.glob('./**/*.ts')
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

function audioWorkerTest() {
  return convexTest({ schema, modules: audioWorkerModules, transactionLimits: true })
}

async function staleAudioJob(hasPilot: boolean, t = audioWorkerTest(), tokenIdentifier = userId) {
  const owner = t.withIdentity({ ...deliveryIdentity, tokenIdentifier })
  await owner.mutation(api.users.upsertUser, {})
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const fixture = await t.run(async ctx => {
    const f = await seedMeasurementStorage(ctx, tokenIdentifier)
    await ctx.db.patch(f.documentId, { contentHash: 'a'.repeat(64), sourceRevision: `sha256:${'a'.repeat(64)}` })
    return f
  })
  let pilotId: Id<'learningVoids'> | null = null
  if (hasPilot) {
    policy.responses = true
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
    await t.run(ctx => ctx.db.patch(fixture.rows.learnAssessmentCatalogs, { measurementCapability: { enabled: true } }))
    pilotId = await t.mutation(internal.learnV2PilotSpaces.create, { tokenIdentifier, idempotencyKey: 'audio-worker-parity' })
    expect(pilotId).toBeTruthy()
  }
  policy.responses = false
  const { folderId } = fixture
  const { roomId } = await owner.mutation(api.audioOverviewRooms.create, { folderId, title: 'Ordinary audio' })
  const jobSecret = 'stale-audio-job-parity-fixture'
  const idempotencyKey = 'audio_worker_parity_job'
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', jobSecret)
  const capability = await deriveAudioOverviewJobCapability(jobSecret, tokenIdentifier, idempotencyKey)
  const { jobId, taskId } = await owner.mutation(api.audioOverviewJobs.request, { folderId, roomId, idempotencyKey, capability,
    scope: { mode: 'folder' }, preferences: { lengthMinutes: 5, complexity: 'beginner' },
    voiceProfile: { hostA: 'asteria', hostB: 'orion' }, hostNames: { hostA: 'Maya', hostB: 'Leo' } })
  vi.setSystemTime(start + 2 * 60 * 60_000 + 1)
  return { t, owner, pilotId, jobId, taskId }
}

test.each(pilotSetups)(`${ORDINARY_PARITY_TEST} stale audio reconciliation matches pinned dev with responses off and idle pilot=%s`, async hasPilot => {
  const { t, jobId, taskId } = await staleAudioJob(hasPilot)
  const before = hasPilot ? null : await captureOrdinaryState(t)
  const measured = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.audioOverviewJobs.reconcileStale, {})))
  if (before) expectOrdinaryEffects('worker:ordinaryStaleAudioReconciliation', before, await captureOrdinaryState(t))
  expectWorkerParity('ordinaryStaleAudioReconciliation', measured, devGolden.ordinaryStaleAudioReconciliation, hasPilot, 1)
  expect(await t.run(ctx => ctx.db.get(jobId))).toMatchObject({ status: 'failed', stage: 'failed' })
  expect(await t.run(ctx => ctx.db.get(taskId))).toMatchObject({ status: 'failed' })
})

test.each(pilotSetups)(`${ORDINARY_PARITY_TEST} multiple stale audio jobs match pinned dev with responses off and idle pilot=%s`, async hasPilot => {
  const t = audioWorkerTest()
  const first = await staleAudioJob(hasPilot, t)
  vi.setSystemTime(start)
  const second = await staleAudioJob(false, t, `${userId}-second`)
  const before = hasPilot ? null : await captureOrdinaryState(t)
  const measured = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.audioOverviewJobs.reconcileStale, {})))
  if (before) expectOrdinaryEffects('worker:ordinaryStaleAudioBatch', before, await captureOrdinaryState(t))
  expectWorkerParity('ordinaryStaleAudioBatch', measured, devGolden.ordinaryStaleAudioBatch, hasPilot, 1)
  for (const { jobId, taskId } of [first, second]) {
    expect(await t.run(ctx => ctx.db.get(jobId))).toMatchObject({ status: 'failed', stage: 'failed' })
    expect(await t.run(ctx => ctx.db.get(taskId))).toMatchObject({ status: 'failed' })
  }
})

test.each(['job', 'task'] as const)('stale audio reconciliation leaves a retiring pilot %s to retirement', async member => {
  const { registerPilotMember } = await audioWorkerModules['./lib/learnV2PilotBoundary.ts']!() as typeof import('./lib/learnV2PilotBoundary')
  const { t, owner, pilotId, jobId, taskId } = await staleAudioJob(true)
  await t.run(async ctx => {
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', pilotId!)).unique())!
    const scope = { userId, markerId: marker._id }
    if (member === 'job') await registerPilotMember(ctx, scope, 'audioOverviewJobs', jobId)
    else await registerPilotMember(ctx, scope, 'tasks', taskId)
  })
  await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId! })
  expect(await t.mutation(internal.audioOverviewJobs.reconcileStale, {})).toEqual({ failed: member === 'job' ? 0 : 1 })
  expect(await t.run(ctx => ctx.db.get(jobId))).toMatchObject({ status: member === 'job' ? 'accepted' : 'failed' })
  expect(await t.run(ctx => ctx.db.get(taskId))).toMatchObject({ status: 'pending' })
})

test('stale audio reconciliation shares one retirement range across legacy rows', async () => {
  const { registerPilotMember } = await audioWorkerModules['./lib/learnV2PilotBoundary.ts']!() as typeof import('./lib/learnV2PilotBoundary')
  const t = audioWorkerTest()
  const first = await staleAudioJob(true, t)
  vi.setSystemTime(start)
  const second = await staleAudioJob(true, t, `${userId}-second`)
  for (const { owner, pilotId, taskId } of [first, second]) {
    await t.run(async ctx => {
      const marker = await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', pilotId!)).unique()
      if (!marker?.userId) throw new Error('Missing pilot owner for the stale task')
      await registerPilotMember(ctx, { userId: marker.userId, markerId: marker._id }, 'tasks', taskId)
    })
    await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId! })
  }
  const measured = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.audioOverviewJobs.reconcileStale, {})))
  expect(measured).toMatchObject({ ranges: devGolden.ordinaryStaleAudioBatch.ranges + 2, writes: 2, result: { failed: 2 } })
  for (const { taskId } of [first, second]) expect(await t.run(ctx => ctx.db.get(taskId))).toMatchObject({ status: 'pending' })
})

test('stale audio reconciliation leaves a pre-existing untagged retiring membership untouched', async () => {
  const { t, owner, pilotId, jobId, taskId } = await staleAudioJob(true)
  await t.run(async ctx => {
    const marker = (await ctx.db.query('learnPilotFolderTombstones').withIndex('by_learningVoidId', q => q.eq('learningVoidId', pilotId!)).unique())!
    await ctx.db.insert('learnPilotRetirementRows', { markerId: marker._id, table: 'audioOverviewJobs', rowId: jobId, deleted: false })
  })
  await owner.mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId: pilotId! })
  expect(await t.mutation(internal.audioOverviewJobs.reconcileStale, {})).toEqual({ failed: 0 })
  const job = await t.run(ctx => ctx.db.get(jobId))
  expect(job).toMatchObject({ status: 'accepted' })
  expect(job?.pilotScoped).toBeUndefined()
  expect(await t.run(ctx => ctx.db.get(taskId))).toMatchObject({ status: 'pending' })
})

test.each(pilotSetups)(`${ORDINARY_PARITY_TEST} registered ordinary assignment work matches pinned dev cost with pilot=%s`, async hasPilot => {
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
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
  const before = hasPilot ? null : await captureOrdinaryState(f.t)
  const measured = await f.t.mutation(ctx => measure(ctx, () => ctx.runMutation(apply, { userId, workId: work, generation: 1 })))
  if (before) expectOrdinaryEffects('worker:ordinaryAssignmentWork', before, await captureOrdinaryState(f.t))
  const opportunities = await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId)).take(8))
  expect(opportunities.map(row => row.horizonDays)).toEqual([undefined, 7, 30])
  expect(await f.t.run(ctx => ctx.db.get(work))).toBeNull()
  expectWorkerParity('ordinaryAssignmentWork', measured, devGolden.ordinaryAssignmentWork, hasPilot)
})

const purgeSetups = [false, true].flatMap(responses => pilotSetups.map(hasPilot => ({ responses, hasPilot })))
test.each(purgeSetups)(`${ORDINARY_PARITY_TEST} registered ordinary purges match pinned dev cost with responses=$responses and pilot=$hasPilot`, async ({ responses, hasPilot }) => {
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
  const before = hasPilot ? null : await captureOrdinaryState(t)
  const response = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.learnV2Retention.purgeResponseCopies, { userId, submissionId })))
  expect(await t.run(ctx => ctx.db.get(submissionId))).toMatchObject({ bodyAvailability: 'purged' })
  expect(await t.run(ctx => ctx.db.get(fixture.rows.learnResponseBodies))).toBeNull()
  const source = await t.mutation(ctx => measure(ctx, () => ctx.runMutation(internal.learnV2Retention.purgeSourceEvidence, { userId, sourceIdentityId: fixture.sourceIdentityId })))
  expect(await t.run(ctx => ctx.db.get(fixture.sourceIdentityId))).toMatchObject({ tombstonedAt: start })
  const golden = responses ? 'ordinaryPurgesOn' : 'ordinaryPurgesOff'
  if (before) expectOrdinaryEffects(`worker:${golden}`, before, await captureOrdinaryState(t))
  expectWorkerParity(golden, { response, source }, devGolden[golden], hasPilot)
})
