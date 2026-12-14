/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { ActionCtx, QueryCtx } from './_generated/server'
import schema from './schema'
import { executeSessionContentGeneration } from './learnV2SessionContent'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import { deliveryRubric } from '../tests/fixtures/learn-v2-assessment-delivery'
import { LEARN_V2_MASTERY_LOOP_BLOCKS } from '../shared/learn-v2-session-content'
import devGolden from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import { ORDINARY_PARITY_TEST } from '../tests/support/ordinary-parity-contract'
import { expectWorkerParity, recordingOrdinaryParity } from '../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects } from '../tests/support/ordinary-parity-effects'
import { getFunctionName, type FunctionArgs, type FunctionReturnType } from 'convex/server'

const modules = import.meta.glob('./**/*.ts')
const identity = { tokenIdentifier: 'https://auth.example.com|plan-owner', name: 'Plan Owner' }
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_MEASUREMENT_CAPABILITIES).map(k => [k, false])) }
})
vi.mock('./lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('../shared/learn-phase-e-capabilities', async original => {
  try {
    const value = await original<typeof import('../shared/learn-phase-e-capabilities')>()
    return { ...value, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_E_CAPABILITIES).map(k => [k, false])) }
  } catch { return {} }
})
vi.mock('../shared/learn-phase-g-capabilities', async original => {
  try {
    const value = await original<typeof import('../shared/learn-phase-g-capabilities')>()
    return { ...value, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(value.LEARN_PHASE_G_CAPABILITIES).map(k => [k, false])) }
  } catch { return {} }
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

async function setupPlan() {
  process.env.LEARN_V2_ENABLED = 'true'
  const t = convexTest({ schema, modules, transactionLimits: true })
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Plan sources' })
  const learningVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, { folderId, title: 'Plan me', idempotencyKey: 'void' })
  const blueprint = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, { learningVoidId: learningVoid!._id, expectedVoidRevision: 1, idempotencyKey: 'blueprint' })
  const objectiveIds = await t.run(async ctx => {
    await ctx.db.patch(learningVoid!._id, { status: 'plan_review', activeBlueprintRevisionId: blueprint!._id, revision: 5 })
    await ctx.db.patch(blueprint!._id, { status: 'accepted', recordRevision: 4 })
    return await Promise.all([0, 1].map(async order => await ctx.db.insert('learnObjectives', {
      userId: identity.tokenIdentifier, blueprintRevisionId: blueprint!._id, order, title: `Objective ${order + 1}`,
      estimatedMinutes: 30,
    })))
  })
  await t.run(ctx => ctx.db.insert('learnObjectivePrerequisites', {
    userId: identity.tokenIdentifier, blueprintRevisionId: blueprint!._id,
    objectiveId: objectiveIds[1]!, prerequisiteObjectiveId: objectiveIds[0]!,
  }))
  return { t, owner, folderId, learningVoid: learningVoid!, blueprint: blueprint!, objectiveIds }
}

function input() {
  return {
    version: 'learn-v2.schedule-input.v1' as const,
    timezone: 'America/Toronto', startLocalDate: '2030-09-16', targetLocalDate: '2030-09-20',
    sessionMinutes: 30, minRestMinutes: 0, availability: [{ weekday: 1, start: '09:00', end: '13:00' }, { weekday: 2, start: '09:00', end: '13:00' }, { weekday: 3, start: '09:00', end: '13:00' }, { weekday: 4, start: '09:00', end: '13:00' }, { weekday: 5, start: '09:00', end: '13:00' }],
    blackoutDates: [], reviewIntervalsDays: [1],
  }
}

async function initialGenerationFixture() {
  const fixture = await setupPlan()
  const { t, owner, learningVoid, blueprint, objectiveIds } = fixture
  const { snapshotId, excerptId } = await t.run(async ctx => {
    const userId = identity.tokenIdentifier
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: learningVoid._id,
      origin: 'user_url', externalKey: 'https://source.example/study-material' })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: learningVoid._id, sourceIdentityId,
      blueprintRevisionId: blueprint._id, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: snapshotId, locator: 'section:1',
      excerpt: 'The sample explains the worked example.', rightsStatus: 'permitted' })
    for (const objectiveId of objectiveIds) {
      await ctx.db.patch(objectiveId, { assessmentContract: deliveryRubric })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    }
    return { snapshotId, excerptId }
  })
  const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, { learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4,
    idempotencyKey: 'ordered-prefetch-preview', schedulingInput: { ...input(), minRestMinutes: 720 } })
  const accept = { studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
    expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'ordered-prefetch-accept' }
  const candidate = { version: 'learn-v2.session-content.v1', generatorVersion: 'ordered-prefetch-test', assessmentRubric: deliveryRubric,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({ kind, order, content: `${kind} example`, claimOrders: [0] })),
    claims: [{ order: 0, claim: 'The sample explains the worked example.', supportSourceSnapshotIds: [snapshotId] }] }
  const verification = { version: 'learn-v2.entailment.v2', decisions: [{ claimOrder: 0, sourceSnapshotId: snapshotId,
    sourceExcerptId: excerptId, decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.99 }] }
  const scheduledWork = async () => await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(8))
    .filter(row => row.name === 'learnV2SessionContent:executeSessionContentGeneration')
    .map(row => ({ args: row.args[0] as FunctionArgs<typeof internal.learnV2SessionContent.executeSessionContentGeneration>, at: row.scheduledTime, state: row.state.kind })))
  const stubProvider = (runs: number) => {
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
    const completion = (value: unknown) => new Response(JSON.stringify({ id: 'synthetic-generation', model: 'synthetic/model',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) } }] }))
    const fetch = vi.fn()
    for (let index = 0; index < runs; index++) fetch.mockResolvedValueOnce(completion(candidate)).mockResolvedValueOnce(completion(verification))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  return { ...fixture, accept, candidate, verification, scheduledWork, stubProvider }
}

async function readTransactionCost(ctx: QueryCtx) {
  const metrics = await ctx.meta.getTransactionMetrics()
  return { documents: metrics.documentsRead.used, ranges: metrics.databaseQueries.used, writes: metrics.documentsWritten.used }
}

describe('Learn V2 study-plan preview and acceptance', () => {
  test('chains the second initial lesson behind the earliest scheduled lesson with one bounded 5-minute fallback', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    const { t, owner, learningVoid, accept, scheduledWork } = await initialGenerationFixture()
    const accepted = await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)
    // Idempotent replay must not duplicate jobs or scheduled fallbacks.
    expect(await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)).toEqual(accepted)
    const sessions = (await owner.query(api.learnV2Journey.getMission, { learningVoidId: learningVoid._id }))!.plan.sessions
    const work = await scheduledWork()
    expect(work).toHaveLength(2)
    expect(work.map(row => row.at)).toEqual([Date.now(), Date.now() + 5 * 60_000])
    const jobs = await t.run(ctx => Promise.all(work.map(row => ctx.db.get(row.args.jobId))))
    expect(jobs.map(job => job?.studySessionId)).toEqual(sessions.slice(0, 2).map(session => session._id))
    expect(work[0]!.args).toEqual({ jobId: jobs[0]!._id, tokenIdentifier: identity.tokenIdentifier, expectedRevision: 1 })
    expect(work[1]!.args).toEqual({ jobId: jobs[1]!._id, tokenIdentifier: identity.tokenIdentifier, expectedRevision: 1, fallback: true })
    expect(jobs[0]?.followUpJobId).toBe(jobs[1]!._id)
    expect(jobs[1]?.fallbackScheduledId).toBeDefined()
  })

  test('chains lesson 2 immediately and cancels the 5-minute fallback when lesson 1 fails or blocks', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'false')
    const { t, owner, accept, scheduledWork } = await initialGenerationFixture()
    await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)
    const [first, fallback] = await scheduledWork()
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, first!.args))
      .resolves.toMatchObject({ status: 'generation_failed' })
    const afterFailure = await scheduledWork()
    expect(afterFailure).toHaveLength(3)
    expect(afterFailure[1]!.state).toBe('canceled')
    expect(afterFailure[2]!).toMatchObject({
      at: Date.now(),
      state: 'pending',
      args: { jobId: fallback!.args.jobId, tokenIdentifier: identity.tokenIdentifier, expectedRevision: 1 },
    })
    // Running lesson 2 settles it too; a racing fallback invocation is an idempotent no-op.
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, afterFailure[2]!.args))
      .resolves.toMatchObject({ status: 'generation_failed' })
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, fallback!.args))
      .resolves.toEqual({ status: 'skipped' })
  })

  test('runs lesson 2 via the 5-minute fallback when lesson 1 stalls and avoids duplicate dispatch when lesson 1 later settles', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
    const { t, owner, accept, scheduledWork, stubProvider } = await initialGenerationFixture()
    const fetch = stubProvider(1)
    await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)
    const [first, fallback] = await scheduledWork()
    // Simulate lesson 1 stalling mid-dispatch until the 5-minute fallback fires.
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, first!.args)
    if (lease.kind !== 'leased') throw new Error('Expected lesson 1 to lease')
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      ...first!.args,
      leaseToken: lease.leaseToken,
      expectedRevision: lease.revision,
    })
    await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      ...first!.args,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
    })
    vi.setSystemTime(fallback!.at)
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, fallback!.args))
      .resolves.toMatchObject({ status: 'ready' })
    expect(fetch).toHaveBeenCalledTimes(2)
    // When expired-job recovery later blocks stalled lesson 1, it must not re-schedule lesson 2.
    expect(await t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {}))
      .toMatchObject({ recovered: 0, blocked: 1 })
    expect(await scheduledWork()).toHaveLength(2)
    // Re-invoking the fallback is also a clean no-op.
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, fallback!.args))
      .resolves.toEqual({ status: 'skipped' })
  })

  test('skips follow-up dispatch when the 5-minute fallback is already inProgress before leasing lesson 2', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
    const { t, owner, accept, scheduledWork, stubProvider } = await initialGenerationFixture()
    const fetch = stubProvider(2)
    await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)
    const [first, fallback] = await scheduledWork()

    // Pause the fallback action inside convex-test once its _scheduled_functions state is `inProgress`,
    // before leaseSessionContentGeneration commits on job 2 (so job 2 is still queued at revision 1).
    let markFallbackEntered!: () => void
    const fallbackEntered = new Promise<void>(resolve => { markFallbackEntered = resolve })
    let releaseFallback!: () => void
    const fallbackReleased = new Promise<void>(resolve => { releaseFallback = resolve })
    type Generation = typeof internal.learnV2SessionContent.executeSessionContentGeneration
    const action = executeSessionContentGeneration as typeof executeSessionContentGeneration & {
      _handler: (ctx: ActionCtx, args: FunctionArgs<Generation>) => Promise<FunctionReturnType<Generation>>
    }
    const originalHandler = action._handler
    vi.spyOn(action, '_handler').mockImplementation(async (ctx, args) => {
      if (args.fallback === true) {
        markFallbackEntered()
        await fallbackReleased
      }
      return await originalHandler(ctx, args)
    })

    // Cancel the initial timer for lesson 1 so advancing to +5m only starts the fallback timer.
    await t.run(async ctx => {
      const scheduled = await ctx.db.system.query('_scheduled_functions').take(8)
      const firstTimer = scheduled.find(row => (row.args[0] as { jobId?: string })?.jobId === first!.args.jobId)
      if (firstTimer) await ctx.scheduler.cancel(firstTimer._id)
    })
    vi.advanceTimersByTime(5 * 60_000)
    await fallbackEntered

    const duringRace = await scheduledWork()
    expect(duringRace[1]!.state).toBe('inProgress')
    expect(await t.run(ctx => ctx.db.get(fallback!.args.jobId))).toMatchObject({ status: 'queued', revision: 1 })

    // Lesson 1 finishes while lesson 2's fallback is already inProgress; it must NOT schedule a duplicate non-fallback job.
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, first!.args))
      .resolves.toMatchObject({ status: 'ready' })
    const afterFirst = await scheduledWork()
    expect(afterFirst).toHaveLength(2)
    expect(afterFirst[1]!.state).toBe('inProgress')
    expect((await t.run(ctx => ctx.db.get(fallback!.args.jobId)))?.fallbackScheduledId).toBeDefined()

    // Releasing the inProgress fallback lets lesson 2 lease and publish cleanly with zero duplicate dispatch.
    releaseFallback()
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(await scheduledWork()).toHaveLength(2)
    expect(await t.run(ctx => ctx.db.get(fallback!.args.jobId))).toMatchObject({ status: 'succeeded' })
  })

  test('chains independent lesson 2 immediately and cancels its 5-minute fallback when lesson 1 source is purged', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
    const { t, owner, learningVoid, blueprint, objectiveIds } = await setupPlan()
    const userId = identity.tokenIdentifier
    const { snapshotA, snapshotB, excerptB } = await t.run(async ctx => {
      const idA = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: learningVoid._id,
        origin: 'user_url', externalKey: 'https://source.example/source-a' })
      const snapshotA = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: learningVoid._id, sourceIdentityId: idA,
        blueprintRevisionId: blueprint._id, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
      await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: snapshotA, locator: 'section:a',
        excerpt: 'Source A backs lesson 1.', rightsStatus: 'permitted' })

      const idB = await ctx.db.insert('learnSourceIdentities', { userId, learningVoidId: learningVoid._id,
        origin: 'user_url', externalKey: 'https://source.example/source-b' })
      const snapshotB = await ctx.db.insert('learnSourceSnapshots', { userId, learningVoidId: learningVoid._id, sourceIdentityId: idB,
        blueprintRevisionId: blueprint._id, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
        rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: Date.now() })
      const excerptB = await ctx.db.insert('learnSourceExcerpts', { userId, sourceSnapshotId: snapshotB, locator: 'section:b',
        excerpt: 'Source B independently backs lesson 2.', rightsStatus: 'permitted' })

      await ctx.db.patch(objectiveIds[0]!, { assessmentContract: deliveryRubric })
      await ctx.db.patch(objectiveIds[1]!, { assessmentContract: deliveryRubric })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId: objectiveIds[0]!, sourceSnapshotId: snapshotA, coverage: 'strong' })
      await ctx.db.insert('learnObjectiveSources', { userId, objectiveId: objectiveIds[1]!, sourceSnapshotId: snapshotB, coverage: 'strong' })
      return { snapshotA, snapshotB, excerptB }
    })

    const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      expectedVoidRevision: 5,
      expectedBlueprintRecordRevision: 4,
      idempotencyKey: 'source-purge-chain-preview',
      schedulingInput: { ...input(), minRestMinutes: 720, reviewIntervalsDays: [] },
    })
    await owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: 5,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'source-purge-chain-accept',
    })
    const scheduledBefore = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(8))
      .filter(row => row.name === 'learnV2SessionContent:executeSessionContentGeneration')
      .map(row => ({ args: row.args[0] as FunctionArgs<typeof internal.learnV2SessionContent.executeSessionContentGeneration>, at: row.scheduledTime, state: row.state.kind })))
    expect(scheduledBefore).toHaveLength(2)
    const [job1Work, job2Fallback] = scheduledBefore

    // Purge source A (lesson 1 only); lesson 2 uses independent source B.
    await t.mutation(internal.learnV2Retention.purgeLegacySourceCopies, {
      userId,
      sourceSnapshotId: snapshotA,
      phase: 'jobs',
    })

    const job1 = await t.run(ctx => ctx.db.get(job1Work!.args.jobId))
    const job2 = await t.run(ctx => ctx.db.get(job2Fallback!.args.jobId))
    expect(job1).toMatchObject({ status: 'blocked', terminalReason: 'evidence_unavailable' })
    expect(job1?.followUpJobId).toBeUndefined()
    expect(await t.run(ctx => ctx.db.get(job1!.studySessionId!))).toMatchObject({ status: 'blocked', auditReasonCode: 'evidence_unavailable' })
    expect(job2).toMatchObject({ status: 'queued', revision: 1 })
    expect(job2?.fallbackScheduledId).toBeUndefined()

    const scheduledAfter = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(8))
      .filter(row => row.name === 'learnV2SessionContent:executeSessionContentGeneration')
      .map(row => ({ args: row.args[0] as FunctionArgs<typeof internal.learnV2SessionContent.executeSessionContentGeneration>, at: row.scheduledTime, state: row.state.kind })))
    expect(scheduledAfter).toHaveLength(3)
    expect(scheduledAfter[1]!.state).toBe('canceled')
    expect(scheduledAfter[2]!).toMatchObject({
      at: Date.now(),
      state: 'pending',
      args: { jobId: job2!._id, tokenIdentifier: userId, expectedRevision: 1 },
    })

    // The immediately chained job 2 publishes lesson 2 using source B without waiting 5 minutes.
    for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
    const candidateB = {
      version: 'learn-v2.session-content.v1',
      generatorVersion: 'source-purge-chain-test',
      assessmentRubric: deliveryRubric,
      blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({ kind, order, content: `${kind} source B`, claimOrders: [0] })),
      claims: [{ order: 0, claim: 'Source B independently backs lesson 2.', supportSourceSnapshotIds: [snapshotB] }],
    }
    const verificationB = {
      version: 'learn-v2.entailment.v2',
      decisions: [{ claimOrder: 0, sourceSnapshotId: snapshotB, sourceExcerptId: excerptB, decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.99 }],
    }
    const completion = (value: unknown) => new Response(JSON.stringify({
      id: 'synthetic-generation',
      model: 'synthetic/model',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(value) } }],
    }))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(completion(candidateB)).mockResolvedValueOnce(completion(verificationB)))
    await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, scheduledAfter[2]!.args))
      .resolves.toMatchObject({ status: 'ready' })
    expect(await t.run(ctx => ctx.db.get(job2!.studySessionId!))).toMatchObject({ status: 'ready' })
  })

  test('schedules only one immediate job with no fallback for a single-session plan', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    const setup = await setupPlan()
    const { t, owner, learningVoid, blueprint, objectiveIds } = setup
    await t.run(async ctx => {
      await ctx.db.delete(objectiveIds[1]!)
      const prereqs = await ctx.db.query('learnObjectivePrerequisites')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', identity.tokenIdentifier).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objectiveIds[1]!))
        .take(4)
      for (const row of prereqs) await ctx.db.delete(row._id)
    })
    const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: learningVoid._id,
      blueprintRevisionId: blueprint._id,
      expectedVoidRevision: 5,
      expectedBlueprintRecordRevision: 4,
      idempotencyKey: 'single-session-preview',
      schedulingInput: { ...input(), reviewIntervalsDays: [] },
    })
    await owner.mutation(api.learnV2Plans.acceptPlanPreview, {
      studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>,
      expectedVoidRevision: 5,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'single-session-accept',
    })
    const scheduled = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(8))
      .filter(row => row.name === 'learnV2SessionContent:executeSessionContentGeneration'))
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0]!.scheduledTime).toBe(Date.now())
    const job = await t.run(ctx => ctx.db.get((scheduled[0]!.args[0] as { jobId: Id<'learnJobs'> }).jobId))
    expect(job?.followUpJobId).toBeUndefined()
    expect(job?.fallbackScheduledId).toBeUndefined()
  })

  test(`${ORDINARY_PARITY_TEST} measures accepted-plan generation through both lessons`, async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-16T12:58:30Z'))
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
    const { t, owner, accept, scheduledWork, stubProvider } = await initialGenerationFixture()
    const fetch = stubProvider(2)
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001')
    const costs: Array<Awaited<ReturnType<typeof readTransactionCost>>> = []
    const leases: typeof costs = []
    const leaseFunction = getFunctionName(internal.learnV2SessionContent.leaseSessionContentGeneration)
    const record = async <T>(ctx: QueryCtx, pending: Promise<T>, functionName?: string) => {
      const result = await pending
      const cost = await readTransactionCost(ctx)
      costs.push(cost)
      if (functionName === leaseFunction) leases.push(cost)
      return result
    }
    type Generation = typeof internal.learnV2SessionContent.executeSessionContentGeneration
    const action = executeSessionContentGeneration as typeof executeSessionContentGeneration & {
      _handler: (ctx: ActionCtx, args: FunctionArgs<Generation>) => Promise<FunctionReturnType<Generation>>
    }
    const handler = action._handler
    vi.spyOn(action, '_handler').mockImplementation((ctx, args) => handler({ ...ctx,
      runQuery: (ref, ...params) => t.query(tx => record(tx, tx.runQuery(ref, ...params))),
      runMutation: (ref, ...params) => t.mutation(tx => record(tx, tx.runMutation(ref, ...params), getFunctionName(ref))),
    }, args))
    const before = await captureOrdinaryState(t)
    const acceptance = await owner.mutation(async ctx => {
      expect(await ctx.runMutation(api.learnV2Plans.acceptPlanPreview, accept)).toMatchObject({ status: 'accepted' })
      return await readTransactionCost(ctx)
    })
    expectOrdinaryEffects('acceptPlanPreview', before, await captureOrdinaryState(t))
    const [first, initialSecond] = await scheduledWork()
    const measure = async (work: NonNullable<typeof first>, status: string) => {
      vi.setSystemTime(work.at)
      await expect(t.action(internal.learnV2SessionContent.executeSessionContentGeneration, work.args)).resolves.toMatchObject({ status })
      const transactions = costs.splice(0)
      const cost = transactions.reduce((total, cost) => ({ documents: total.documents + cost.documents,
        ranges: total.ranges + cost.ranges, writes: total.writes + cost.writes }), { documents: 0, ranges: 0, writes: 0 })
      return { ...cost, transactions: transactions.length }
    }
    const firstLesson = await measure(first!, 'ready')
    const afterFirst = await scheduledWork()
    const second = recordingOrdinaryParity
      ? initialSecond
      : afterFirst.find(row => row.args.jobId === initialSecond!.args.jobId && row.state === 'pending')
    if (!recordingOrdinaryParity) {
      expect(afterFirst[1]!.state).toBe('canceled')
      expect(second?.at).toBe(first!.at)
    }
    const secondLesson = await measure(second!, 'ready')
    expect(fetch).toHaveBeenCalledTimes(4)
    expectWorkerParity('initialSessionSecondLease', leases[1], devGolden.initialSessionSecondLease)
    expectOrdinaryEffects('initialSessionGenerationWorkflow', before, await captureOrdinaryState(t))
    const measured = { acceptance, firstLesson, secondLesson, deadline: null, scheduled: (await scheduledWork()).length }
    expectWorkerParity('initialSessionGenerationWorkflow', measured, devGolden.initialSessionGenerationWorkflow)
  })

  test.each(['draft', 'accepted'] as const)('source purge preserves %s scheduling snapshots, projection, acceptance and reflow', async state => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2030-09-01T12:00:00Z'))
    const { t, owner, folderId, learningVoid, blueprint, objectiveIds } = await setupPlan()
    const request = { learningVoidId: learningVoid._id, blueprintRevisionId: blueprint._id, expectedVoidRevision: 5,
      expectedBlueprintRecordRevision: 4, idempotencyKey: 'preserved-preview', schedulingInput: input() }
    const preview = await owner.mutation(api.learnV2Plans.createPlanPreview, request)
    const accept = { studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5,
      expectedPlanRecordRevision: 1, idempotencyKey: 'preserved-accept' }
    if (state === 'accepted') {
      await owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)
      await t.run(async ctx => {
        const jobs = await ctx.db.query('learnJobs').withIndex('by_userId_and_learningVoidId_and_type', q => q.eq('userId', identity.tokenIdentifier).eq('learningVoidId', learningVoid._id)).take(8)
        for (const job of jobs) await ctx.db.patch(job._id, { status: 'cancelled' })
      })
    }
    const before = (await t.run(ctx => ctx.db.get(accept.studyPlanRevisionId)))!
    const documentId = await t.run(async ctx => {
      const documentId = await ctx.db.insert('documents', { userId: identity.tokenIdentifier, folderId,
        filename: 'backing.txt', fileSize: 1, status: 'success', contentHash: 'a'.repeat(64), sourceRevision: `sha256:${'a'.repeat(64)}` })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: identity.tokenIdentifier, learningVoidId: learningVoid._id,
        origin: 'folder_document', externalKey: String(documentId), folderDocumentId: documentId })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, sourceIdentityId,
        learningVoidId: learningVoid._id, blueprintRevisionId: blueprint._id, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'unknown', contentHash: 'a'.repeat(64), sourceRevision: `sha256:${'a'.repeat(64)}`, createdAt: Date.now() })
      await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId: objectiveIds[0]!, sourceSnapshotId, coverage: 'strong' })
      return documentId
    })
    await owner.mutation(api.documents.deleteDocument, { id: documentId })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const after = (await t.run(ctx => ctx.db.get(accept.studyPlanRevisionId)))!
    expect(after.inputSnapshot).toBe(before.inputSnapshot)
    expect(after.resultSnapshot).toBe(before.resultSnapshot)
    await expect(owner.mutation(api.learnV2Plans.createPlanPreview, request)).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
    await expect(owner.mutation(api.learnV2Plans.createPlanPreview, { ...request, schedulingInput: { ...input(), sessionMinutes: 45 } })).rejects.toThrow('Idempotency key was already used for a different request')
    await expect(owner.mutation(api.learnV2Lifecycle.createLearningVoid, { folderId, title: 'Plan me', idempotencyKey: 'void' })).resolves.toMatchObject({ _id: learningVoid._id })
    const mission = await owner.query(api.learnV2Journey.getMission, { learningVoidId: learningVoid._id })
    expect(JSON.parse((state === 'draft' ? mission?.plan.preview : mission?.plan.accepted)!.inputSnapshot!)).toMatchObject({ startLocalDate: input().startLocalDate })
    if (state === 'draft') await expect(owner.mutation(api.learnV2Plans.acceptPlanPreview, accept)).resolves.toMatchObject({ status: 'accepted' })
    const active = (await t.run(ctx => ctx.db.get(accept.studyPlanRevisionId)))!
    await expect(owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: active._id,
      expectedPlanRecordRevision: active.recordRevision!, idempotencyKey: 'preserved-reflow' })).resolves.toHaveProperty('successorPlanRevisionId')
    const reflowed = await owner.query(api.learnV2Journey.getMission, { learningVoidId: learningVoid._id })
    expect(reflowed?.plan.accepted?._id).not.toBe(active._id)
    expect(JSON.parse(reflowed!.plan.accepted!.inputSnapshot!)).toMatchObject({ startLocalDate: input().startLocalDate })
  })

  test('uses the active Blueprint pointer instead of a newer draft revision', async () => {
    const setup = await setupPlan()
    await setup.t.run(async (ctx) => {
      const activeBlueprint = await ctx.db.get(setup.blueprint._id)
      await ctx.db.insert('learnBlueprintRevisions', {
        userId: identity.tokenIdentifier,
        blueprintId: activeBlueprint!.blueprintId,
        learningVoidId: setup.learningVoid._id,
        revision: setup.blueprint.revision + 1,
        recordRevision: 1,
        status: 'draft',
        createdAt: 2,
        updatedAt: 2,
      })
    })
    await expect(setup.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: setup.learningVoid._id,
      blueprintRevisionId: setup.blueprint._id,
      expectedVoidRevision: 5,
      expectedBlueprintRecordRevision: 4,
      idempotencyKey: 'active-not-latest',
      schedulingInput: input(),
    })).resolves.toMatchObject({ status: 'draft' })
  })

  test('pins a feasible latest preview, accepts it exactly once, and creates immutable session shells', async () => {
    const setup = await setupPlan()
    const args = { learningVoidId: setup.learningVoid._id, blueprintRevisionId: setup.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'preview-1', schedulingInput: input() }
    const preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, args)
    expect(preview).toMatchObject({ status: 'draft', feasibility: 'feasible', schedulerVersion: 'learn-v2.scheduler.v1' })
    expect(await setup.owner.mutation(api.learnV2Plans.createPlanPreview, args)).toEqual(preview)
    const newer = await setup.owner.mutation(api.learnV2Plans.editPlanPreview, { studyPlanRevisionId: preview!._id as Id<'studyPlanRevisions'>, expectedPlanRecordRevision: 1, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, changeReason: 'availability_changed', idempotencyKey: 'preview-2', schedulingInput: input() })
    await expect(setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: preview!._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'accept-stale' })).rejects.toThrow(/not ready|latest plan revision/)
    const accepted = await setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: newer!._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'accept' })
    expect(accepted).toMatchObject({ status: 'accepted', voidStatus: 'scheduled', sessionCount: 4 })
    expect(await setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: newer!._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'accept' })).toEqual(accepted)
    const sessions = await setup.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', identity.tokenIdentifier).eq('studyPlanRevisionId', newer!._id as Id<'studyPlanRevisions'>)).take(10))
    expect(sessions).toHaveLength(4)
    expect(sessions.every(row => row.status === 'planned' && row.schedulerVersion === 'learn-v2.scheduler.v1')).toBe(true)
  })

  test('normalizes legacy objective estimates below the scheduler minimum', async () => {
    const setup = await setupPlan()
    await setup.t.run(ctx => ctx.db.patch(setup.objectiveIds[0]!, { estimatedMinutes: 5 }))
    const preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: setup.learningVoid._id,
      blueprintRevisionId: setup.blueprint._id,
      expectedVoidRevision: 5,
      expectedBlueprintRecordRevision: 4,
      idempotencyKey: 'legacy-short-objective',
      schedulingInput: input(),
    })
    const row = await setup.t.run(ctx => ctx.db.get(preview._id as Id<'studyPlanRevisions'>))
    const storedInput = JSON.parse(row!.inputSnapshot!)
    expect(storedInput.objectives[0].estimatedMinutes).toBe(15)
  })

  test('anchors retained reviews to the immutable first independent pass', async () => {
    const setup = await setupPlan()
    const firstIndependentPassAt = Date.parse('2030-09-10T02:00:00Z')
    await setup.t.run(async ctx => ctx.db.insert('masteryRecords', {
      userId: identity.tokenIdentifier, blueprintRevisionId: setup.blueprint._id, objectiveId: setup.objectiveIds[0]!, state: 'independent',
      scopeKey: await masteryScopeKey(identity.tokenIdentifier, setup.blueprint._id, setup.objectiveIds[0]!),
      firstIndependentPassAt, updatedAt: Date.parse('2030-09-12T02:00:00Z'),
    }))
    const preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, { learningVoidId: setup.learningVoid._id, blueprintRevisionId: setup.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'retained', schedulingInput: input() })
    const row = await setup.t.run(ctx => ctx.db.get(preview._id as Id<'studyPlanRevisions'>))
    const storedInput = JSON.parse(row!.inputSnapshot!)
    expect(storedInput.retainedReviews).toEqual([{ objectiveId: String(setup.objectiveIds[0]), independentLocalDate: '2030-09-09' }])
  })

  test('only marks eligible expired sessions missed and reflows future incomplete sessions without changing mastery', async () => {
    const setup = await setupPlan()
    const preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, { learningVoidId: setup.learningVoid._id, blueprintRevisionId: setup.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'preview', schedulingInput: input() })
    await setup.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: preview!._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'accept' })
    const rows = await setup.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', identity.tokenIdentifier).eq('studyPlanRevisionId', preview!._id as Id<'studyPlanRevisions'>)).take(10))
    await setup.t.run(async ctx => {
      await ctx.db.patch(rows[0]!._id, { status: 'ready', scheduledStartAt: 1, scheduledEndAt: 1 + 30 * 60_000 })
      await ctx.db.patch(rows[1]!._id, { status: 'in_progress', scheduledStartAt: 1, scheduledEndAt: 1 + 30 * 60_000 })
      await ctx.db.patch(rows[2]!._id, { status: 'planned', scheduledStartAt: Date.UTC(2030, 8, 17, 13), scheduledEndAt: Date.UTC(2030, 8, 17, 13, 30) })
    })
    await setup.t.run(ctx => ctx.db.patch(rows[3]!._id, { status: 'ready', scheduledStartAt: 1, scheduledEndAt: 1 + 30 * 60_000 }))
    const replayedExpiry = { studySessionId: rows[3]!._id, expectedSessionRevision: rows[3]!.revision,
      idempotencyKey: 'expire-before-reflow' }
    const expiry = await setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, replayedExpiry)
    expect(expiry).toMatchObject({ status: 'missed' })
    expect(await setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, replayedExpiry)).toEqual(expiry)
    const expired = await setup.owner.mutation(api.learnV2Plans.markExpiredSessionsMissed, { learningVoidId: setup.learningVoid._id, idempotencyKey: 'expire' })
    expect(expired.missedSessionIds).toContain(rows[0]!._id)
    expect(expired.missedSessionIds).not.toContain(rows[1]!._id)
    const reflow = await setup.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: preview!._id as Id<'studyPlanRevisions'>, expectedPlanRecordRevision: 2, idempotencyKey: 'reflow' })
    await expect(setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, replayedExpiry)).rejects.toThrow(/not current/)
    expect(reflow.preservedSessionIds).toContain(rows[1]!._id)
    expect(reflow.changedSessionIds).toEqual(expect.arrayContaining([rows[0]!._id, rows[2]!._id]))
    expect(await setup.t.run(ctx => ctx.db.get(rows[2]!._id))).toMatchObject({ status: 'needs_reschedule', auditReasonCode: 'future_incomplete_reflow' })
    const successor = await setup.t.run(ctx => ctx.db.get(reflow.successorPlanRevisionId as Id<'studyPlanRevisions'>))
    expect(successor).toMatchObject({ status: 'accepted', parentRevisionId: preview!._id })
    const successorSessions = await setup.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', identity.tokenIdentifier).eq('studyPlanRevisionId', reflow.successorPlanRevisionId as Id<'studyPlanRevisions'>)).take(10))
    expect(successorSessions).toHaveLength((reflow.changedSessionIds as string[]).length)
    const successorJobs = await setup.t.run(async (ctx) => {
      const jobs = await ctx.db.query('learnJobs').withIndex('by_userId_and_learningVoidId_and_type', q => q.eq('userId', identity.tokenIdentifier).eq('learningVoidId', setup.learningVoid._id).eq('type', 'session_content_generation')).take(10)
      return jobs.filter(job => job.studyPlanRevisionId === reflow.successorPlanRevisionId)
    })
    expect(successorJobs).toHaveLength(2)
    const expectedPrefetchIds = successorSessions.filter(session => session.status === 'planned').slice(0, 2).map(session => session._id)
    expect(successorJobs.map(job => job.studySessionId).sort()).toEqual([...expectedPrefetchIds].sort())
    const firstSuccessorJob = successorJobs.find(job => job.studySessionId === expectedPrefetchIds[0])
    const secondSuccessorJob = successorJobs.find(job => job.studySessionId === expectedPrefetchIds[1])
    expect(firstSuccessorJob?.followUpJobId).toBe(secondSuccessorJob?._id)
    expect(secondSuccessorJob?.fallbackScheduledId).toBeDefined()
    expect(await setup.t.run(ctx => ctx.db.query('masteryRecords').withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', identity.tokenIdentifier).eq('blueprintRevisionId', setup.blueprint._id)).take(10))).toEqual([])
    await setup.t.run(ctx => ctx.db.patch(rows[3]!._id, { status: 'planned', scheduledStartAt: 1, scheduledEndAt: 1 + 30 * 60_000 }))
    await expect(setup.owner.mutation(api.learnV2Plans.markStudySessionMissed, { studySessionId: rows[3]!._id, expectedSessionRevision: rows[3]!.revision, idempotencyKey: 'stale-history' })).rejects.toThrow(/not current/)
  })

  test('rejects changed idempotent payloads, oversized preferences, and cross-owner access', async () => {
    const setup = await setupPlan()
    const args = { learningVoidId: setup.learningVoid._id, blueprintRevisionId: setup.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'guarded-preview', schedulingInput: input() }
    const preview = await setup.owner.mutation(api.learnV2Plans.createPlanPreview, args)
    await expect(setup.owner.mutation(api.learnV2Plans.createPlanPreview, { ...args, schedulingInput: { ...input(), sessionMinutes: 25 } })).rejects.toThrow(/different request/)
    const otherIdentity = { tokenIdentifier: 'https://auth.example.com|other-plan-owner', name: 'Other' }
    const other = setup.t.withIdentity(otherIdentity)
    await other.mutation(api.users.upsertUser, {})
    await setup.t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherIdentity.tokenIdentifier, enabled: true })
    expect(await other.query(api.learnV2Plans.getPlanPreview, { studyPlanRevisionId: preview!._id as Id<'studyPlanRevisions'> })).toBeNull()

    const bounded = await setupPlan()
    await expect(bounded.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: bounded.learningVoid._id, blueprintRevisionId: bounded.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'too-many-windows',
      schedulingInput: { ...input(), availability: Array.from({ length: 29 }, (_, index) => ({ weekday: index % 7 + 1, start: '09:00', end: '10:00' })) },
    })).rejects.toThrow(/bounded plan contract/)
  })

  test('rejects infeasible and stale previews instead of creating past session shells', async () => {
    const infeasible = await setupPlan()
    const preview = await infeasible.owner.mutation(api.learnV2Plans.createPlanPreview, {
      learningVoidId: infeasible.learningVoid._id, blueprintRevisionId: infeasible.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'infeasible',
      schedulingInput: { ...input(), availability: [{ weekday: 1, start: '09:00', end: '09:30' }], targetLocalDate: '2030-09-16' },
    })
    expect(preview.feasibility).toBe('infeasible')
    await expect(infeasible.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: preview._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'reject-infeasible' })).rejects.toThrow(/not ready for acceptance/)

    const stale = await setupPlan()
    const stalePreview = await stale.owner.mutation(api.learnV2Plans.createPlanPreview, { learningVoidId: stale.learningVoid._id, blueprintRevisionId: stale.blueprint._id, expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 'stale', schedulingInput: input() })
    await stale.t.run(async ctx => {
      const row = await ctx.db.get(stalePreview._id as Id<'studyPlanRevisions'>)
      const result = JSON.parse(row!.resultSnapshot!)
      result.placements[0].startUtcMs = 1
      result.placements[0].endUtcMs = 1 + 30 * 60_000
      await ctx.db.patch(row!._id, { resultSnapshot: JSON.stringify(result) })
    })
    await expect(stale.owner.mutation(api.learnV2Plans.acceptPlanPreview, { studyPlanRevisionId: stalePreview._id as Id<'studyPlanRevisions'>, expectedVoidRevision: 5, expectedPlanRecordRevision: 1, idempotencyKey: 'reject-stale' })).rejects.toThrow(/past placement/)
  })
})
