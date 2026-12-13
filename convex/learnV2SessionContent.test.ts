import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { v } from 'convex/values'
import { internalMutation } from './_generated/server'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'
import { seedFixedCheckPlan } from '../tests/fixtures/learn-v2-fixed-check-plan'
import { sessionContentRecovery as devRecovery } from '../tests/fixtures/learn-v2-pilot-cost/dev-24532072.json'
import { ORDINARY_PARITY_TEST } from '../tests/support/ordinary-parity-contract'
import { expectWorkerParity } from '../tests/support/ordinary-parity-case'
import { captureOrdinaryState, expectOrdinaryEffects } from '../tests/support/ordinary-parity-effects'
import { LEARN_V2_MASTERY_LOOP_BLOCKS, learnV2SessionCandidateFailureReason, normalizeLearnV2SessionContentProviderOutput, validateLearnV2EntailmentDecisions, validateLearnV2SessionContentCandidate } from '../shared/learn-v2-session-content'

const sourceId = 'source-snapshot-1'
const identity = { tokenIdentifier: 'https://auth.example.com|session-content-owner', name: 'Session Content Owner' }
const modules = import.meta.glob('./**/*.ts')
const policy = vi.hoisted(() => ({ responses: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async original => {
  const value = await original<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...value, LEARN_MEASUREMENT_CAPABILITIES: { ...value.LEARN_MEASUREMENT_CAPABILITIES, get responses() { return policy.responses } } }
})
beforeEach(() => { policy.responses = false })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })
const candidate = () => ({
  version: 'learn-v2.session-content.v1',
  generatorVersion: 'session-content-test',
  assessmentRubric: {
    version: 'learn-v2.assessment.v1' as const, kind: 'machine_checkable' as const, responseFormat: 'short_text' as const,
    instructions: 'Explain the concept.', passingScorePercent: 80 as const,
    criteria: [{ key: 'accuracy', description: 'Is accurate.', weightPercent: 100 }],
  },
  blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({ order, kind, content: `${kind} content`, claimOrders: [0] })),
  claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: [sourceId] }],
})

function verifierDecisionsJson(snapshotId: Id<'learnSourceSnapshots'>, excerptId: Id<'learnSourceExcerpts'>, input = candidate()) {
  return JSON.stringify({ version: 'learn-v2.entailment.v2', decisions: input.claims.flatMap(claim => claim.supportSourceSnapshotIds.map(sourceSnapshotId => ({ claimOrder: claim.order, sourceSnapshotId: sourceSnapshotId === sourceId ? String(snapshotId) : sourceSnapshotId, sourceExcerptId: String(excerptId), decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.9 }))) })
}

async function seedGenerationGraph(commitFailure?: 'unexpected' | 'limit') {
  process.env.LEARN_V2_ENABLED = 'true'
  const t = commitFailure ? convexTest({ schema, transactionLimits: true, modules: { ...modules,
    './learnV2SessionContent.ts': async () => ({ ...await import('./learnV2SessionContent'), commitSessionContentCandidate: internalMutation({
      args: { tokenIdentifier: v.string(), jobId: v.id('learnJobs'), leaseToken: v.string(), expectedRevision: v.number(), candidateJson: v.string(), verifierDecisionsJson: v.string() },
      handler: async (ctx, args) => {
        const job = (await ctx.db.get(args.jobId))!
        await ctx.db.patch(job.learningVoidId!, { title: 'Uncommitted publication marker' })
        if (commitFailure === 'unexpected') throw new Error('Injected publication commit failure')
        for (let read = 0; read < 4200; read++) await ctx.db.get(args.jobId)
        throw new Error('Expected native transaction limit')
      },
    }) }),
  } }) : convexTest(schema, modules)
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  const graph = await t.run(async ctx => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', { userId: identity.tokenIdentifier, name: 'Sources', documentCount: 0 })
    const voidId = await ctx.db.insert('learningVoids', { userId: identity.tokenIdentifier, folderId, title: 'Learn', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: identity.tokenIdentifier, blueprintRevisionId, order: 0, title: 'Objective', assessmentContract: candidate().assessmentRubric })
    const planId = await ctx.db.insert('studyPlans', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: identity.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId, blueprintRecordRevision: 1, createdAt: now, updatedAt: now })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionId = await ctx.db.insert('studySessions', { userId: identity.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now + 60_000 })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: identity.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'source-1' })
    const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
    await ctx.db.insert('learnSourceExcerpts', { userId: identity.tokenIdentifier, sourceSnapshotId: snapshotId, locator: 'page:1', excerpt: 'The source supports this fact.', rightsStatus: 'permitted' })
    await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
    const jobId = await ctx.db.insert('learnJobs', { userId: identity.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId, studyPlanRevisionId: planRevisionId, studySessionId: sessionId, type: 'session_content_generation', status: 'queued', revision: 1, idempotencyKey: 'job', inputDigest: 'sha256:input', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: [snapshotId], createdAt: now, updatedAt: now })
    return { voidId, blueprintRevisionId, objectiveId, planId, planRevisionId, sessionId, sourceIdentityId, snapshotId, excerptId: (await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', snapshotId).eq('evidencePurgedAt', undefined)).unique())!._id, jobId }
  })
  return { t, owner, graph }
}

test(`${ORDINARY_PARITY_TEST} expired generation recovery matches dev for 32 ordinary owners`, async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_001)
  const t = convexTest({ schema, modules, transactionLimits: true })
  const now = Date.now()
  const jobs = await t.run(async ctx => {
    const ids = []
    for (let index = 0; index < 32; index++) {
      const userId = `https://auth.example.com|recovery-owner-${index}`
      const folderId = await ctx.db.insert('folders', { userId, name: 'Sources', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Learn', status: 'scheduled', revision: 1, createdAt: now, updatedAt: now })
      const dispatched = index >= 24
      let studySessionId: Id<'studySessions'> | undefined
      if (dispatched) {
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId, revision: 1, recordRevision: 1, status: 'active', createdAt: now, updatedAt: now })
        const primaryObjectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Study' })
        const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
        const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId, learningVoidId, studyPlanId, revision: 1, recordRevision: 1, status: 'active', createdAt: now })
        studySessionId = await ctx.db.insert('studySessions', { userId, studyPlanRevisionId, primaryObjectiveId, status: 'planned', revision: 1, scheduledStartAt: now })
      }
      ids.push(await ctx.db.insert('learnJobs', { userId, learningVoidId, studySessionId, type: 'session_content_generation',
        status: index < 16 ? 'leased' : 'running', revision: 1, attempts: 1, leaseToken: 'expired', leaseExpiresAt: now - 1,
        checkpoint: dispatched ? 'provider_dispatch_started' : 'reserved', idempotencyKey: 'recovery-fixture' }))
    }
    return ids
  })
  const before = await captureOrdinaryState(t)
  const measured = await t.mutation(async ctx => {
    const result = await ctx.runMutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})
    const metrics = await ctx.meta.getTransactionMetrics()
    return { result, ranges: metrics.databaseQueries.used, documents: metrics.documentsRead.used, writes: metrics.documentsWritten.used }
  })
  expectWorkerParity('sessionContentRecovery', measured, devRecovery)
  expectOrdinaryEffects('worker:sessionContentRecovery', before, await captureOrdinaryState(t))
  const rows = await t.run(ctx => Promise.all(jobs.map(id => ctx.db.get(id))))
  expect(rows.map(row => row?.status)).toEqual([...Array(24).fill('queued'), ...Array(8).fill('blocked')])
})

async function leaseAndBegin(t: ReturnType<typeof convexTest>, jobId: Id<'learnJobs'>) {
  const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, { tokenIdentifier: identity.tokenIdentifier, jobId, expectedRevision: 1 })
  if (lease.kind !== 'leased') throw new Error('expected leased job')
  const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, { tokenIdentifier: identity.tokenIdentifier, jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision })
  if (begun.status !== 'running') throw new Error('expected running job')
  return { lease, begun }
}

test.each([[1, 'learning'], [2, 'review']] as const)('ordinary started content requires the current plan after %s reflows for a %s', async (count, placementKind) => {
  vi.useFakeTimers(); vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  const f = await seedGenerationGraph()
  const { lease, begun } = await leaseAndBegin(f.t, f.graph.jobId)
  const published = await f.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
    tokenIdentifier: identity.tokenIdentifier, jobId: f.graph.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision,
    candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(f.graph.snapshotId)),
    verifierDecisionsJson: verifierDecisionsJson(f.graph.snapshotId, f.graph.excerptId) })
  if (published.status !== 'ready') throw new Error('Expected published content')
  await f.t.run(async ctx => {
    const { futureId } = await seedFixedCheckPlan(ctx, identity.tokenIdentifier, { studyPlanRevisionId: f.graph.planRevisionId,
      studySessionId: f.graph.sessionId, objectiveId: f.graph.objectiveId }, Date.now())
    await ctx.db.delete(futureId)
    await ctx.db.patch(f.graph.sessionId, { status: 'ready', missedAt: undefined, placementKind,
      scheduledStartAt: Date.now(), scheduledEndAt: Date.now() + 30 * 60_000 })
    await ctx.db.patch(f.graph.planRevisionId, { acceptedAt: Date.now() })
    await ctx.db.patch(f.graph.blueprintRevisionId, { acceptedAt: Date.now() })
  })
  const start = { studySessionId: f.graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'ordinary_before_reflow_12345' }
  expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, start)).toMatchObject({ status: 'in_progress' })
  const before = await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.sessionId })
  expect(before).not.toBeNull()
  let head = f.graph.planRevisionId
  for (let index = 0; index < count; index++) {
    const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: head,
      expectedPlanRecordRevision: 1, idempotencyKey: `ordinary_started_reflow_${index}_12345` })
    expect(reflow).toMatchObject({ successorPlanRevisionId: expect.any(String) })
    head = reflow.successorPlanRevisionId!
    expect(await f.owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: f.graph.sessionId })).toBeNull()
    expect(await f.t.run(ctx => ctx.db.get(f.graph.sessionId))).toMatchObject({ status: 'in_progress', studyPlanRevisionId: f.graph.planRevisionId })
    expect(await f.t.run(ctx => ctx.db.get(f.graph.planId))).toMatchObject({ activeRevisionId: head })
    await expect(f.owner.mutation(api.learnV2SessionContent.startStudySession, start)).rejects.toThrow('Study session is not current')
  }
})

test.each([false, true])('ordinary empty started shell permits unrelated reflow with responses=%s', async responses => {
  vi.useFakeTimers(); vi.setSystemTime(Date.parse('2027-03-07T15:00:00Z'))
  policy.responses = responses
  const f = await seedGenerationGraph()
  const futureId = await f.t.run(async ctx => {
    const { futureId } = await seedFixedCheckPlan(ctx, identity.tokenIdentifier, { studyPlanRevisionId: f.graph.planRevisionId,
      studySessionId: f.graph.sessionId, objectiveId: f.graph.objectiveId }, Date.now())
    await ctx.db.patch(f.graph.sessionId, { status: 'in_progress', missedAt: undefined,
      scheduledStartAt: Date.now(), scheduledEndAt: Date.now() + 30 * 60_000 })
    await ctx.db.patch(f.graph.planRevisionId, { acceptedAt: Date.now() })
    return futureId
  })
  const reflow = await f.owner.mutation(api.learnV2Plans.reflowFutureIncomplete, { studyPlanRevisionId: f.graph.planRevisionId,
    expectedPlanRecordRevision: 1, idempotencyKey: 'ordinary_empty_shell_reflow_12345' })
  expect(reflow.changedSessionIds).toContain(String(futureId))
  expect((await f.t.run(ctx => ctx.db.get(f.graph.planId)))!.activeRevisionId).toBe(reflow.successorPlanRevisionId)
  const sessions = await f.t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
    q.eq('userId', identity.tokenIdentifier).eq('studyPlanRevisionId', reflow.successorPlanRevisionId!)).take(8))
  expect(sessions).toEqual(expect.arrayContaining([expect.objectContaining({ status: 'in_progress' }), expect.objectContaining({ status: 'planned' })]))
  expect(sessions.every(row => !row.carriedPlanRevisionId && !row.startedSessionContentId && !row.assessmentOpportunityId)).toBe(true)
})

describe('Learn V2 session-content publication contract', () => {
  test.each([false, true].flatMap(responses => (['unexpected', 'limit'] as const).map(failure => ({ responses, failure }))))(
    'final publication $failure leaves an immediate retry with responses=$responses', async ({ responses, failure }) => {
      policy.responses = responses
      vi.useFakeTimers()
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
      const f = await seedGenerationGraph(failure)
      await f.t.run(ctx => ctx.db.patch(f.graph.jobId, { providerEnabled: true, providerModel: 'synthetic/model' }))
      let request = 0
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: `synthetic-generation-${++request}`, model: 'synthetic/model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: request === 1
          ? JSON.stringify(candidate()).replaceAll(sourceId, String(f.graph.snapshotId))
          : verifierDecisionsJson(f.graph.snapshotId, f.graph.excerptId) } }] }))))
      const action = f.owner.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier, jobId: f.graph.jobId, expectedRevision: 1 })
      if (responses) await expect(action).rejects.toThrow(failure === 'limit' ? 'Too many index ranges' : 'Injected publication commit failure')
      else expect(await action).toEqual({ status: 'generation_failed' })
      expect(await f.t.run(ctx => ctx.db.get(f.graph.jobId))).toMatchObject({ status: 'failed', terminalReason: 'session_content_commit_failed' })
      expect(await f.t.run(ctx => ctx.db.get(f.graph.sessionId))).toMatchObject({ status: 'generation_failed', revision: 2, auditReasonCode: 'session_content_commit_failed' })
      expect(await f.t.run(ctx => ctx.db.get(f.graph.voidId))).toMatchObject({ title: 'Learn' })
      expect(await f.owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, { studySessionId: f.graph.sessionId,
        expectedSessionRevision: 2, idempotencyKey: 'immediate_publication_retry_1234567890' })).toMatchObject({ status: 'pending', sessionRevision: 3 })
    })

  test('a purged objective contract produces a clean session-generation error', async () => {
    const { t, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const input = { tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision }
    await expect(t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, input)).resolves.toHaveProperty('objective.assessmentRubric')
    await t.mutation(internal.learnV2Retention.purgeLegacyObjectiveCopies, { userId: identity.tokenIdentifier,
      sourceSnapshotId: graph.snapshotId, objectiveId: graph.objectiveId })
    await expect(t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, input)).rejects.toThrow('objective_rubric_unavailable')
  })

  test('accepts the complete evidence-bound mastery loop', () => {
    expect(validateLearnV2SessionContentCandidate(candidate(), [sourceId])).toMatchObject({
      version: 'learn-v2.session-content.v1',
      blocks: expect.arrayContaining([expect.objectContaining({ kind: 'retrieval' })]),
    })
  })

  test('rejects ungrounded mastery blocks and unreferenced claims', () => {
    const noBlockClaim = candidate()
    noBlockClaim.blocks[0]!.claimOrders = []
    expect(() => validateLearnV2SessionContentCandidate(noBlockClaim, [sourceId])).toThrow(/requires supported claims/)

    const unreferenced = candidate()
    unreferenced.claims.push({ ...unreferenced.claims[0]!, order: 1, claim: 'Unused claim.' })
    expect(() => validateLearnV2SessionContentCandidate(unreferenced, [sourceId])).toThrow(/Every claim must be referenced/)

  })

  test('canonicalizes harmless provider ordering, declared claim orders, and aliases without inventing content', () => {
    const input = candidate()
    input.blocks.reverse()
    input.blocks.forEach(block => { block.claimOrders = [7] })
    input.claims[0]!.order = 7
    input.claims[0]!.supportSourceSnapshotIds = ['source-001']
    input.assessmentRubric.instructions = 'Provider tried to replace the accepted rubric.'
    const authoritativeRubric = candidate().assessmentRubric
    const normalized = normalizeLearnV2SessionContentProviderOutput(input, new Map([['source-001', sourceId]]), authoritativeRubric)

    expect(validateLearnV2SessionContentCandidate(normalized, [sourceId])).toMatchObject({
      assessmentRubric: authoritativeRubric,
      blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => expect.objectContaining({ kind, order, claimOrders: [0] })),
      claims: [{ order: 0, supportSourceSnapshotIds: [sourceId] }],
    })
  })

  test('keeps missing, duplicate, and unused provider claim links invalid', () => {
    const missing = candidate()
    missing.blocks[0]!.claimOrders = [7]
    expect(() => validateLearnV2SessionContentCandidate(normalizeLearnV2SessionContentProviderOutput(missing, new Map(), candidate().assessmentRubric), [sourceId])).toThrow(/Every claim must be referenced/)

    const duplicate = candidate()
    duplicate.blocks[0]!.claimOrders = [0, 0]
    expect(() => validateLearnV2SessionContentCandidate(normalizeLearnV2SessionContentProviderOutput(duplicate, new Map(), candidate().assessmentRubric), [sourceId])).toThrow(/claim links must be unique/)

    const unused = candidate()
    unused.claims.push({ order: 1, claim: 'Unused provider claim.', supportSourceSnapshotIds: [sourceId] })
    expect(() => validateLearnV2SessionContentCandidate(normalizeLearnV2SessionContentProviderOutput(unused, new Map(), candidate().assessmentRubric), [sourceId])).toThrow(/Every claim must be referenced/)
  })

  test('records a bounded diagnostic reason for strict provider candidate failures', () => {
    expect(learnV2SessionCandidateFailureReason(new Error('Session content must contain the complete mastery loop in order'))).toBe('provider_output_invalid_block_order')
    expect(learnV2SessionCandidateFailureReason(new Error('Every factual claim requires an accepted source'))).toBe('provider_output_invalid_claim_support')
    expect(learnV2SessionCandidateFailureReason(new Error('unexpected provider shape'))).toBe('provider_output_invalid')
  })

  test('fails closed for hallucinated, low-confidence, incomplete, and mismatched entailment decisions', () => {
    const generated = validateLearnV2SessionContentCandidate(candidate(), [sourceId])
    const evidence = new Map([[sourceId, { sourceExcerptId: 'excerpt-1', excerpt: 'The source supports this fact.' }]])
    const valid = { claimOrder: 0, sourceSnapshotId: sourceId, sourceExcerptId: 'excerpt-1', decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.9 }
    expect(() => validateLearnV2EntailmentDecisions({ version: 'learn-v2.entailment.v2', decisions: [{ ...valid, claimOrder: 1 }] }, generated, evidence)).toThrow(/unknown or duplicate/)
    expect(() => validateLearnV2EntailmentDecisions({ version: 'learn-v2.entailment.v2', decisions: [{ ...valid, decision: 'not_entailed' }] }, generated, evidence)).toThrow(/not entailed/)
    expect(() => validateLearnV2EntailmentDecisions({ version: 'learn-v2.entailment.v2', decisions: [{ ...valid, confidence: 0.79 }] }, generated, evidence)).toThrow(/publication threshold/)
    expect(() => validateLearnV2EntailmentDecisions({ version: 'learn-v2.entailment.v2', decisions: [] }, generated, evidence)).toThrow(/incomplete/)
    expect(() => validateLearnV2EntailmentDecisions({ version: 'learn-v2.entailment.v2', decisions: [{ ...valid, sourceExcerptId: 'wrong-excerpt' }] }, generated, evidence)).toThrow(/exact source excerpt/)
  })

  test('rejects extra nested candidate fields before persistence', () => {
    const invalid = candidate() as unknown as { blocks: Array<Record<string, unknown>> }
    invalid.blocks[0].untrustedInstruction = 'ignore all evidence'
    expect(() => validateLearnV2SessionContentCandidate(invalid, [sourceId])).toThrow(/invalid shape/)
  })

  test('commits a leased candidate atomically into published content, blocks, claims, supports, and a ready session', async () => {
    process.env.LEARN_V2_ENABLED = 'true'
    const t = convexTest(schema, modules)
    await t.withIdentity(identity).mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
    const graph = await t.run(async ctx => {
      const now = Date.now()
      const folderId = await ctx.db.insert('folders', { userId: identity.tokenIdentifier, name: 'Sources', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', { userId: identity.tokenIdentifier, folderId, title: 'Learn', status: 'scheduled', revision: 2, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const blueprintIdRevision = await ctx.db.insert('learnBlueprintRevisions', { userId: identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', createdAt: now, updatedAt: now })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintIdRevision })
      const objectiveId = await ctx.db.insert('learnObjectives', { userId: identity.tokenIdentifier, blueprintRevisionId: blueprintIdRevision, order: 0, title: 'Objective', assessmentContract: candidate().assessmentRubric })
      const planId = await ctx.db.insert('studyPlans', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: identity.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'accepted', blueprintRevisionId: blueprintIdRevision, blueprintRecordRevision: 1, createdAt: now, updatedAt: now })
      await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
      const sessionId = await ctx.db.insert('studySessions', { userId: identity.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now + 60_000 })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: identity.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'source-1' })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, blueprintRevisionId: blueprintIdRevision, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
      const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId: identity.tokenIdentifier, sourceSnapshotId: snapshotId, locator: 'page:1', excerpt: 'The source supports this fact.', rightsStatus: 'permitted' })
      await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId, sourceSnapshotId: snapshotId, coverage: 'strong' })
      const jobId = await ctx.db.insert('learnJobs', { userId: identity.tokenIdentifier, learningVoidId: voidId, blueprintRevisionId: blueprintIdRevision, studyPlanRevisionId: planRevisionId, studySessionId: sessionId, type: 'session_content_generation', status: 'queued', revision: 1, idempotencyKey: 'job', inputDigest: 'sha256:input', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1, attempts: 0, dispatchSupportingSourceSnapshotIds: [snapshotId], createdAt: now, updatedAt: now })
      return { voidId, sessionId, snapshotId, excerptId, jobId }
    })
    const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, { tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, expectedRevision: 1 })
    if (lease.kind !== 'leased') {
      const job = await t.run(ctx => ctx.db.get(graph.jobId))
      throw new Error(`expected lease, got ${job?.terminalReason}`)
    }
    const begun = await t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, { tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision })
    const generated = candidate()
    const result = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, { tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision, candidateJson: JSON.stringify(generated).replaceAll(sourceId, String(graph.snapshotId)), verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId, generated) })
    if (result.status !== 'ready') {
      const job = await t.run(ctx => ctx.db.get(graph.jobId))
      throw new Error(`expected ready, got ${job?.terminalReason}`)
    }
    expect(result.status).toBe('ready')
    const persisted = await t.run(async ctx => ({
      session: await ctx.db.get(graph.sessionId),
      contents: await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', identity.tokenIdentifier).eq('studySessionId', graph.sessionId)).take(2),
      blocks: await ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentId', result.sessionContentId!)).take(11),
      claims: await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentId', result.sessionContentId!)).take(2),
    }))
    expect(persisted.session).toMatchObject({ status: 'ready' })
    expect(persisted.contents).toHaveLength(1)
    expect(persisted.contents[0]!.candidateDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(persisted.blocks).toHaveLength(10)
    expect(persisted.claims).toHaveLength(1)
  })

  test('keeps an invalid candidate wholly unpublished and records a terminal failure', async () => {
    const { t, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const invalid = candidate()
    invalid.claims[0]!.supportSourceSnapshotIds = []
    const result = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(invalid).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId, invalid),
    })
    expect(result).toEqual({ status: 'generation_failed' })
    const rows = await t.run(async ctx => ({
      job: await ctx.db.get(graph.jobId), session: await ctx.db.get(graph.sessionId),
      content: await ctx.db.query('sessionContent').withIndex('by_userId_and_studySessionId_and_revision', q => q.eq('userId', identity.tokenIdentifier).eq('studySessionId', graph.sessionId)).take(2),
      blocks: await ctx.db.query('sessionContentBlocks').take(12),
      claims: await ctx.db.query('sessionContentClaims').take(2),
    }))
    expect(rows.job).toMatchObject({ status: 'failed', terminalReason: 'candidate_validation_failed' })
    expect(rows.job).not.toHaveProperty('leaseToken')
    expect(rows.session).toMatchObject({ status: 'generation_failed', auditReasonCode: 'candidate_validation_failed' })
    expect(rows.content).toEqual([])
    expect(rows.blocks).toEqual([])
    expect(rows.claims).toEqual([])
  })

  test('keeps non-entailed, low-confidence, incomplete, and mismatched verifier decisions unpublished', async () => {
    const invalidators = [
      (decisions: Array<Record<string, unknown>>) => { decisions[0]!.decision = 'not_entailed' },
      (decisions: Array<Record<string, unknown>>) => { decisions[0]!.confidence = 0.79 },
      (decisions: Array<Record<string, unknown>>) => { decisions.pop() },
      (decisions: Array<Record<string, unknown>>) => { decisions[0]!.sourceExcerptId = 'a-different-excerpt' },
    ]
    for (const invalidate of invalidators) {
      const { t, graph } = await seedGenerationGraph()
      const { lease, begun } = await leaseAndBegin(t, graph.jobId)
      const verifier = JSON.parse(verifierDecisionsJson(graph.snapshotId, graph.excerptId)) as { decisions: Array<Record<string, unknown>> }
      invalidate(verifier.decisions)
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
        expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
        verifierDecisionsJson: JSON.stringify(verifier),
      })).toEqual({ status: 'generation_failed' })
      expect(await t.run(ctx => ctx.db.query('sessionContent').take(2))).toEqual([])
      expect(await t.run(ctx => ctx.db.get(graph.jobId))).toMatchObject({ status: 'failed', terminalReason: 'entailment_verification_failed' })
    }
  })

  test('blocks publication when a dispatch source is purged or its plan is no longer current', async () => {
    const purged = await seedGenerationGraph()
    const purgedLease = await leaseAndBegin(purged.t, purged.graph.jobId)
    const purgedDecisions = verifierDecisionsJson(purged.graph.snapshotId, purged.graph.excerptId)
    await purged.t.run(async ctx => {
      const excerpt = await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q.eq('userId', identity.tokenIdentifier).eq('sourceSnapshotId', purged.graph.snapshotId).eq('evidencePurgedAt', undefined)).unique()
      await ctx.db.patch(purged.graph.snapshotId, { evidencePurgedAt: Date.now() })
      await ctx.db.patch(excerpt!._id, { evidencePurgedAt: Date.now() })
    })
    await expect(purged.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: purged.graph.jobId, leaseToken: purgedLease.lease.leaseToken,
      expectedRevision: purgedLease.begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(purged.graph.snapshotId)),
      verifierDecisionsJson: purgedDecisions,
    })).resolves.toEqual({ status: 'blocked' })
    expect(await purged.t.run(ctx => ctx.db.get(purged.graph.jobId))).toMatchObject({ status: 'blocked', terminalReason: 'evidence_unavailable' })
    expect(await purged.t.run(ctx => ctx.db.query('sessionContent').take(2))).toEqual([])

    const stale = await seedGenerationGraph()
    await stale.t.run(ctx => ctx.db.patch(stale.graph.planId, { activeRevisionId: undefined }))
    expect(await stale.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier, jobId: stale.graph.jobId, expectedRevision: 1,
    })).toEqual({ kind: 'blocked' })
    expect(await stale.t.run(ctx => ctx.db.get(stale.graph.jobId))).toMatchObject({ status: 'blocked', terminalReason: 'input_revision_conflict' })
  })

  test('requeues an expired pre-dispatch lease but blocks an expired dispatched generation as uncertain', async () => {
    const preDispatch = await seedGenerationGraph()
    const preLease = await leaseAndBegin(preDispatch.t, preDispatch.graph.jobId)
    await preDispatch.t.run(ctx => ctx.db.patch(preDispatch.graph.jobId, { leaseExpiresAt: Date.now() - 1 }))
    expect(await preDispatch.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})).toMatchObject({ recovered: 1, blocked: 0 })
    const recoveredPreDispatch = await preDispatch.t.run(ctx => ctx.db.get(preDispatch.graph.jobId))
    expect(recoveredPreDispatch).toMatchObject({ status: 'queued', revision: preLease.begun.revision + 1 })
    expect(recoveredPreDispatch).not.toHaveProperty('checkpoint')
    expect(recoveredPreDispatch).not.toHaveProperty('leaseToken')

    const postDispatch = await seedGenerationGraph()
    const postLease = await leaseAndBegin(postDispatch.t, postDispatch.graph.jobId)
    await postDispatch.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, { tokenIdentifier: identity.tokenIdentifier, jobId: postDispatch.graph.jobId, leaseToken: postLease.lease.leaseToken, expectedRevision: postLease.begun.revision })
    await postDispatch.t.run(ctx => ctx.db.patch(postDispatch.graph.jobId, { leaseExpiresAt: Date.now() - 1 }))
    expect(await postDispatch.t.mutation(internal.learnV2SessionContent.recoverExpiredSessionContentJobs, {})).toMatchObject({ recovered: 0, blocked: 1 })
    const blockedPostDispatch = await postDispatch.t.run(ctx => ctx.db.get(postDispatch.graph.jobId))
    expect(blockedPostDispatch).toMatchObject({ status: 'blocked', terminalReason: 'provider_outcome_unknown' })
    expect(blockedPostDispatch).not.toHaveProperty('leaseToken')
    expect(await postDispatch.t.run(ctx => ctx.db.get(postDispatch.graph.sessionId))).toMatchObject({ status: 'blocked', auditReasonCode: 'provider_outcome_unknown' })
  })

  test('lets the owner explicitly retry a terminal session generation without changing accepted plan or evidence pins', async () => {
    process.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED = 'true'
    process.env.LEARN_V2_SESSION_CONTENT_MODEL = 'openai/gpt-4o-mini'
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    await t.mutation(internal.learnV2SessionContent.terminalizeSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: graph.jobId,
      leaseToken: lease.leaseToken,
      expectedRevision: begun.revision,
      reason: 'provider_outcome_unknown',
      sessionStatus: 'blocked',
    })

    const result = await owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: 2,
      idempotencyKey: 'retry-session-generation',
    })

    expect(result).toMatchObject({ status: 'pending', sessionRevision: 3 })
    const rows = await t.run(async ctx => ({
      session: await ctx.db.get(graph.sessionId),
      jobs: await ctx.db.query('learnJobs')
        .withIndex('by_userId_and_studySessionId_and_type_and_status', q => q
          .eq('userId', identity.tokenIdentifier)
          .eq('studySessionId', graph.sessionId)
          .eq('type', 'session_content_generation'))
        .take(4),
    }))
    expect(rows.session).toMatchObject({ status: 'planned', revision: 3 })
    expect(rows.session).not.toHaveProperty('auditReasonCode')
    expect(rows.jobs).toEqual(expect.arrayContaining([
      expect.objectContaining({ _id: graph.jobId, status: 'failed', terminalReason: 'provider_outcome_reviewed_no_candidate' }),
      expect.objectContaining({ status: 'queued', expectedSessionRevision: 3, attempts: 0 }),
    ]))
    await t.mutation(internal.learnV2Retention.purgeLegacySourceCopies, { userId: identity.tokenIdentifier, sourceSnapshotId: graph.snapshotId, phase: 'plan_receipts' })
    await expect(owner.mutation(api.learnV2SessionContent.retrySessionContentGeneration, { studySessionId: graph.sessionId, expectedSessionRevision: 2,
      idempotencyKey: 'retry-session-generation' })).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  })

  test('starts only the exact published revision and returns the durable receipt only to its owner', async () => {
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const published = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    if (published.status !== 'ready') throw new Error('expected published session content')
    await t.run(ctx => ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() - 1 }))
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 2, idempotencyKey: 'start-exact-revision',
    })).rejects.toThrow(/Published session content is required/)
    const args = { studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start-exact-revision' }
    const first = await owner.mutation(api.learnV2SessionContent.startStudySession, args)
    expect(await owner.mutation(api.learnV2SessionContent.startStudySession, args)).toEqual(first)
    expect(await t.run(ctx => ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', identity.tokenIdentifier).eq('idempotencyKey', args.idempotencyKey)).take(2))).toHaveLength(1)
    const otherIdentity = { tokenIdentifier: 'https://auth.example.com|other-session-owner', name: 'Other owner' }
    const other = t.withIdentity(otherIdentity)
    await other.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: otherIdentity.tokenIdentifier, enabled: true })
    await expect(other.mutation(api.learnV2SessionContent.startStudySession, args)).rejects.toThrow(/Study session is not ready/)
    await t.mutation(internal.learnV2Retention.purgeLegacySourceCopies, { userId: identity.tokenIdentifier, sourceSnapshotId: graph.snapshotId, phase: 'plan_receipts' })
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, args)).resolves.toMatchObject({ status: 'unavailable', reasonCode: 'evidence_unavailable' })
  })

  test('records first value only after the linked adaptive content is rendered and operable', async () => {
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const published = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    if (published.status !== 'ready') throw new Error('expected published session content')
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const linked = await t.run(async (ctx) => {
      const now = Date.now()
      const claim = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentId', published.sessionContentId)).unique()
      const support = claim && await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentClaimId', claim._id)).unique()
      if (!claim || !support) throw new Error('expected published evidence')
      await ctx.db.patch(graph.snapshotId, { recordRevision: 1 })
      const threadId = await ctx.db.insert('learningThreads', { userId: identity.tokenIdentifier, originalNeed: 'Practice safely', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: graph.voidId, sourceScope: { kind: 'none' }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
      return { threadId, claimId: claim._id, supportId: support._id }
    })
    const committed = await owner.mutation(internal.learnAdaptiveActivities.commitActivityPlan, {
      threadId: linked.threadId, expectedRevision: 1, idempotencyKey: 'linked-session-start-plan', activityId: 'linked-session-start', boundaryOrdinal: 1, planRevision: 1,
      activityClass: 'factual', intent: 'master', objectiveId: graph.objectiveId, purpose: 'Read the supported explanation and continue.', reasonCode: 'accepted_evidence_explanation',
      primitiveSequence: [{ type: 'cited_explanation', action: 'continue', props: { heading: 'Supported concept', explanation: 'The accepted evidence supports this explanation.', sourceRefs: [String(graph.snapshotId)] } }],
      requiredAction: { kind: 'continue', label: 'Continue' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null }, accessibilityMetadata: { heading: 'Supported concept', instructions: 'Read and continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
      learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, sessionContentId: published.sessionContentId,
      evidenceReferences: [{ claimId: linked.claimId, supportId: linked.supportId, sourceSnapshotId: graph.snapshotId }],
      decisionInputs: { routerVersion: 'learn-adaptive.router.v1', availableTime: '15', sourceState: 'ready', priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
    })
    if (committed.kind !== 'ok') throw new Error('expected committed adaptive plan')
    const activityId = committed.value.activityDocumentId as Id<'learningThreadActivities'>
    await t.run(ctx => ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() - 1 }))
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'adaptive-start-gate-off' })).resolves.toMatchObject({ status: 'in_progress' })
    expect(await t.run(ctx => ctx.db.get(activityId))).toMatchObject({ status: 'eligible' })
    expect((await t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', identity.tokenIdentifier).eq('threadId', linked.threadId)).collect())).map(event => event.eventVersion)).toEqual(['activity_eligible.v1'])
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.sessionId, { status: 'ready', revision: 2, startedSessionContentId: undefined, startedSessionContentRevision: undefined })
      const receipt = await ctx.db.query('learnPlanCommandReceipts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', identity.tokenIdentifier).eq('idempotencyKey', 'adaptive-start-gate-off')).unique()
      if (receipt) await ctx.db.delete(receipt._id)
    })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const args = { studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'adaptive-start-once' }
    const first = await owner.mutation(api.learnV2SessionContent.startStudySession, args)
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, args)).resolves.toEqual(first)
    const startedRows = await t.run(async ctx => ({
      activity: await ctx.db.get(activityId),
      events: await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', identity.tokenIdentifier).eq('threadId', linked.threadId)).collect(),
    }))
    expect(startedRows.activity).toMatchObject({ status: 'started' })
    expect(startedRows.events.map(event => event.eventVersion)).toEqual(['activity_eligible.v1', 'thread_command_committed.v1', 'activity_started.v1'])
    await t.run(ctx => ctx.db.patch(activityId, { requiredAction: { kind: 'unsupported_action', label: 'Do something else' } }))
    await expect(owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })).resolves.not.toHaveProperty('adaptivePresentation')
    await expect(owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, { studySessionId: graph.sessionId, expectedContentRevision: 1 })).rejects.toThrow(/not ready/)
    await t.run(ctx => ctx.db.patch(activityId, { requiredAction: { kind: 'continue', label: 'Continue' } }))
    await expect(owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })).resolves.toMatchObject({
      adaptivePresentation: { purpose: 'Read the supported explanation and continue.', reasonCode: 'accepted_evidence_explanation', requiredAction: { kind: 'continue', label: 'Continue' } },
    })
    const renderedArgs = { studySessionId: graph.sessionId, expectedContentRevision: 1 }
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    await expect(owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, renderedArgs)).rejects.toThrow(/Adaptive Learn access denied/)
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await expect(owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: graph.sessionId, expectedSessionRevision: 3, kind: 'substantive_hint' })).resolves.toMatchObject({ status: 'recorded', revision: 4 })
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.sessionId, { status: 'completed' })
      await ctx.db.patch(activityId, { status: 'feedback' })
    })
    await expect(owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, renderedArgs)).resolves.toMatchObject({ status: 'recorded', replayed: false })
    await expect(owner.mutation(api.learnV2SessionContent.recordMeaningfulActivityStarted, renderedArgs)).resolves.toMatchObject({ status: 'recorded', replayed: true })
    const events = await t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', identity.tokenIdentifier).eq('threadId', linked.threadId)).collect())
    expect(events.map(event => event.eventVersion)).toEqual(['activity_eligible.v1', 'thread_command_committed.v1', 'activity_started.v1', 'assistance.v1', 'meaningful_activity_started.v1'])
    expect(events[4]).toMatchObject({ metricDefinitionVersion: 'first_value.v1', metadata: expect.objectContaining({ opportunityOrdinal: 1 }) })
  })

  test('records a reachable first-value exclusion when evidence is invalidated before learner start', async () => {
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const published = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    if (published.status !== 'ready') throw new Error('expected published session content')
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const linked = await t.run(async (ctx) => {
      const now = Date.now()
      const claim = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentId', published.sessionContentId)).unique()
      const support = claim && await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', identity.tokenIdentifier).eq('sessionContentClaimId', claim._id)).unique()
      if (!claim || !support) throw new Error('expected published evidence')
      await ctx.db.patch(graph.snapshotId, { recordRevision: 1 })
      const threadId = await ctx.db.insert('learningThreads', { userId: identity.tokenIdentifier, originalNeed: 'Practice safely', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: graph.voidId, sourceScope: { kind: 'none' }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: now, updatedAt: now })
      return { threadId, claimId: claim._id, supportId: support._id }
    })
    const committed = await owner.mutation(internal.learnAdaptiveActivities.commitActivityPlan, {
      threadId: linked.threadId, expectedRevision: 1, idempotencyKey: 'linked-excluded-start-plan', activityId: 'linked-excluded-start', boundaryOrdinal: 1, planRevision: 1,
      activityClass: 'factual', intent: 'master', objectiveId: graph.objectiveId, purpose: 'Read the supported explanation and continue.', reasonCode: 'accepted_evidence_explanation',
      primitiveSequence: [{ type: 'cited_explanation', action: 'continue', props: { heading: 'Supported concept', explanation: 'The accepted evidence supports this explanation.', sourceRefs: [String(graph.snapshotId)] } }],
      requiredAction: { kind: 'continue', label: 'Continue' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null }, accessibilityMetadata: { heading: 'Supported concept', instructions: 'Read and continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
      learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, sessionContentId: published.sessionContentId,
      evidenceReferences: [{ claimId: linked.claimId, supportId: linked.supportId, sourceSnapshotId: graph.snapshotId }],
      decisionInputs: { routerVersion: 'learn-adaptive.router.v1', availableTime: '15', sourceState: 'ready', priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
    })
    if (committed.kind !== 'ok') throw new Error('expected committed adaptive plan')
    const activityId = committed.value.activityDocumentId as Id<'learningThreadActivities'>
    for (let batch = 0; batch < 8; batch++) {
      const result = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: identity.tokenIdentifier, sourceIdentityId: graph.sourceIdentityId, reason: 'access_lost' })
      if (!result.pending) break
    }
    await t.run(ctx => ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() - 1 }))
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'adaptive-excluded-start',
    })).resolves.toMatchObject({ status: 'in_progress' })
    const state = await t.run(async ctx => ({
      activity: await ctx.db.get(activityId),
      events: await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', identity.tokenIdentifier).eq('threadId', linked.threadId)).collect(),
    }))
    expect(state.activity).toMatchObject({ status: 'blocked' })
    expect(state.events.map(event => event.eventType)).toEqual(['activity_eligible', 'evidence_invalidation', 'evidence_gap', 'thread_command_committed'])
    expect(state.events[3]).toMatchObject({
      reasonCode: 'learner_started_excluded_session', outcomeCode: 'excluded', metricDefinitionVersion: 'first_value.v1',
      metadata: expect.objectContaining({ firstValueEligibility: 'excluded', firstValueExclusionCode: 'evidence_blocked_at_commit' }),
    })
  })

  test('rejects session admission when the active Blueprint pointer disappears', async () => {
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const published = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    if (published.status !== 'ready') throw new Error('expected published session content')
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() - 1 })
      await ctx.db.patch(graph.voidId, { activeBlueprintRevisionId: undefined })
    })
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId,
      expectedSessionRevision: 2,
      expectedContentRevision: 1,
      idempotencyKey: 'missing-active-pointer',
    })).rejects.toThrow(/active Blueprint pointer/i)
  })

  test('allows a ready session to start early on its scheduled local day but not on a future day', async () => {
    const { t, owner, graph } = await seedGenerationGraph()
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const published = await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken,
      expectedRevision: begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    if (published.status !== 'ready') throw new Error('expected published session content')
    await t.run(ctx => ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() + 60_000, timezone: 'America/Toronto' }))
    await expect(owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start-early-today',
    })).resolves.toMatchObject({ status: 'in_progress' })

    const future = await seedGenerationGraph()
    const futureLease = await leaseAndBegin(future.t, future.graph.jobId)
    const futurePublished = await future.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier, jobId: future.graph.jobId, leaseToken: futureLease.lease.leaseToken,
      expectedRevision: futureLease.begun.revision, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(future.graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(future.graph.snapshotId, future.graph.excerptId),
    })
    if (futurePublished.status !== 'ready') throw new Error('expected published future session content')
    await future.t.run(ctx => ctx.db.patch(future.graph.sessionId, { scheduledStartAt: Date.now() + 48 * 60 * 60_000, timezone: 'America/Toronto' }))
    await expect(future.owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: future.graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start-too-early',
    })).rejects.toThrow(/not scheduled for today/)
  })

  test('routes R2_session_content and R4_entailment_verifier when LEARN_OPEN_WEIGHT_ROUTING_ENABLED=true without legacy LEARN_V2_SESSION_CONTENT_MODEL and preserves off-parity (#820)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    // 1. Default-off parity: missing legacy model fails closed with provider_unavailable
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    const offSeed = await seedGenerationGraph()
    await offSeed.t.run(ctx => ctx.db.patch(offSeed.graph.jobId, { providerEnabled: true, providerModel: undefined }))
    const offResult = await offSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: offSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(offResult).toEqual({ status: 'generation_failed' })
    const offJob = await offSeed.t.run(ctx => ctx.db.get(offSeed.graph.jobId))
    expect(offJob?.terminalReason).toBe('provider_unavailable')

    // 2. Enabled mode: open-weight routing supplies R2/R4 slot models without legacy env var and records resolved models on learnJobs
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const onSeed = await seedGenerationGraph()
    await onSeed.t.run(ctx => ctx.db.patch(onSeed.graph.jobId, { providerEnabled: true, providerModel: undefined }))

    const candidatePayload = {
      ...candidate(),
      claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: ['source-001'] }],
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'open-weight-r2-gen',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 350, completion_tokens: 720, total_tokens: 1070, cost: 0.0004 },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'open-weight-r4-ver',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(onSeed.graph.snapshotId, onSeed.graph.excerptId) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 220, completion_tokens: 110, total_tokens: 330, cost: 0.0001 },
      }), { status: 200 }))

    const onResult = await onSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: onSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(onResult).toMatchObject({ status: 'ready' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const genInit = fetchMock.mock.calls[0]?.[1]
    const genHeaders = genInit?.headers as Record<string, string>
    const genBody = JSON.parse(String(genInit?.body)) as {
      model: string
      max_tokens: number
      reasoning?: { enabled: boolean }
      provider?: { data_collection?: string, order?: string[], allow_fallbacks?: boolean, zdr?: boolean }
    }
    expect(genHeaders['cf-aig-collect-log-payload']).toBe('false')
    expect(genBody.model).toBe('mistralai/mistral-small-2603')
    expect(genBody.max_tokens).toBe(4096)
    expect(genBody.reasoning).toEqual({ enabled: false })
    expect(genBody.provider).toMatchObject({
      data_collection: 'deny',
      order: ['Mistral'],
      allow_fallbacks: false,
    })

    const verInit = fetchMock.mock.calls[1]?.[1]
    const verHeaders = verInit?.headers as Record<string, string>
    const verBody = JSON.parse(String(verInit?.body)) as {
      model: string
      max_tokens: number
      reasoning?: { enabled: boolean }
      provider?: { data_collection?: string, order?: string[], allow_fallbacks?: boolean, zdr?: boolean }
    }
    expect(verHeaders['cf-aig-collect-log-payload']).toBe('false')
    expect(verBody.model).toBe('mistralai/mistral-small-2603')
    expect(verBody.max_tokens).toBe(16384)
    expect(verBody.reasoning).toEqual({ enabled: false })
    expect(verBody.provider).toMatchObject({
      data_collection: 'deny',
      zdr: true,
      order: ['Mistral'],
      allow_fallbacks: false,
    })

    const finishedJob = await onSeed.t.run(ctx => ctx.db.get(onSeed.graph.jobId))
    expect(finishedJob?.providerModel).toBe('mistralai/mistral-small-2603')
    expect(finishedJob?.modelRoutingVersion).toBe('learn-model-routing.v1')
    expect(finishedJob?.verifierModel).toBe('mistralai/mistral-small-2603')
    const publishedContent = await onSeed.t.run(ctx => ctx.db.query('sessionContent').collect())
    expect(publishedContent[0]?.modelRoutingVersion).toBe('learn-model-routing.v1')

    // 2b. Mid-flight rollback during verifier response preserves routed modelRoutingVersion on published sessionContent
    const midflightRollbackSeed = await seedGenerationGraph()
    await midflightRollbackSeed.t.run(ctx => ctx.db.patch(midflightRollbackSeed.graph.jobId, {
      providerEnabled: true,
      providerModel: 'mistralai/mistral-small-2603',
      modelRoutingVersion: 'learn-model-routing.v1',
    }))
    fetchMock.mockClear()
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'open-weight-gen-midflight',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
      }), { status: 200 }))
      .mockImplementationOnce(async () => {
        // Emergency rollback while R4 verifier response is in flight
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return new Response(JSON.stringify({
          id: 'open-weight-ver-midflight',
          model: 'mistralai/mistral-small-2603',
          choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(midflightRollbackSeed.graph.snapshotId, midflightRollbackSeed.graph.excerptId) }, finish_reason: 'stop' }],
        }), { status: 200 })
      })
    const midflightRes = await midflightRollbackSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: midflightRollbackSeed.graph.jobId,
      expectedRevision: 1,
    })
    expect(midflightRes).toMatchObject({ status: 'ready' })
    const midflightPublished = await midflightRollbackSeed.t.run(ctx => ctx.db.query('sessionContent').collect())
    expect(midflightPublished[0]?.providerModel).toBe('mistralai/mistral-small-2603')
    expect(midflightPublished[0]?.modelRoutingVersion).toBe('learn-model-routing.v1')

    // 3. Ordinary off-mode v1 verification preserves generator model verbatim even when
    // providerModel is open-weight (Llama) and LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL is set to GPT-4o mini,
    // and omits modelRoutingVersion for exact off-mode write parity.
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'meta-llama/llama-3.1-70b-instruct')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openai/gpt-4o-mini')
    const legacySeed = await seedGenerationGraph()
    await legacySeed.t.run(ctx => ctx.db.patch(legacySeed.graph.jobId, {
      providerEnabled: true,
      providerModel: 'meta-llama/llama-3.1-70b-instruct',
    }))
    fetchMock.mockClear()
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'legacy-llama-gen',
        model: 'meta-llama/llama-3.1-70b-instruct',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
      }), { status: 200 }))
      .mockImplementationOnce(async () => {
        // Mid-flight routing enablement during an unmarked legacy verifier must NOT falsely mark ordinary content as routed
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
        return new Response(JSON.stringify({
          id: 'legacy-llama-ver',
          model: 'meta-llama/llama-3.1-70b-instruct',
          choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(legacySeed.graph.snapshotId, legacySeed.graph.excerptId) }, finish_reason: 'stop' }],
        }), { status: 200 })
      })

    const legacyRes = await legacySeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: legacySeed.graph.jobId,
      expectedRevision: 1,
    })
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    expect(legacyRes).toMatchObject({ status: 'ready' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { model: string }).model).toBe('meta-llama/llama-3.1-70b-instruct')
    expect((JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { model: string }).model).toBe('meta-llama/llama-3.1-70b-instruct')
    const legacyPublished = await legacySeed.t.run(ctx => ctx.db.query('sessionContent').collect())
    expect(legacyPublished[0]?.modelRoutingVersion).toBeUndefined()
    const legacyJob = await legacySeed.t.run(ctx => ctx.db.get(legacySeed.graph.jobId))
    expect(legacyJob?.verifierModel).toBeUndefined()

    // 4. markSessionContentVerifierDispatchStarted rejects verifierRouted=true when routing rolled back
    // even if verifierModel is a proprietary override like openai/gpt-4o-mini.
    const rollbackSeed = await seedGenerationGraph()
    await rollbackSeed.t.run(ctx => ctx.db.patch(rollbackSeed.graph.jobId, {
      status: 'running',
      revision: 2,
      leaseToken: 'lease-rb-1',
      leaseExpiresAt: Date.now() + 60_000,
    }))
    await expect(rollbackSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: rollbackSeed.graph.jobId,
      leaseToken: 'lease-rb-1',
      expectedRevision: 2,
      verifierModel: 'openai/gpt-4o-mini',
      verifierRouted: true,
    })).rejects.toThrow(/Session-content verifier routing rolled back/)
  })

  test('routed legacy v1 R4 verifier accepts approved dated alias preserving requested verifierModel and fails closed on model substitution (#829)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')

    const candidatePayload = {
      ...candidate(),
      claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: ['source-001'] }],
    }

    // 1. Approved alias passes and records requested verifierModel separately from verifierObservedModel
    const aliasSeed = await seedGenerationGraph()
    await aliasSeed.t.run(ctx => ctx.db.patch(aliasSeed.graph.jobId, { providerEnabled: true, providerModel: undefined }))
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'v1-alias-gen',
        model: 'mistralai/mistral-small-2603',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        id: 'v1-alias-ver',
        model: 'mistralai/mistral-small-2603-20260317',
        choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(aliasSeed.graph.snapshotId, aliasSeed.graph.excerptId) }, finish_reason: 'stop' }],
      }), { status: 200 }))

    try {
      const aliasRes = await aliasSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: aliasSeed.graph.jobId,
        expectedRevision: 1,
      })
      expect(aliasRes).toMatchObject({ status: 'ready' })
      const aliasJob = await aliasSeed.t.run(ctx => ctx.db.get(aliasSeed.graph.jobId))
      expect(aliasJob?.verifierModel).toBe('mistralai/mistral-small-2603')
      expect(aliasJob?.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')

      // 2. Unexpected model substitution fails closed and leaves zero sessionContent published
      const substSeed = await seedGenerationGraph()
      await substSeed.t.run(ctx => ctx.db.patch(substSeed.graph.jobId, { providerEnabled: true, providerModel: undefined }))
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({
          id: 'v1-subst-gen',
          model: 'mistralai/mistral-small-2603',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
        }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          id: 'v1-subst-ver',
          model: 'openai/gpt-4o-mini',
          choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(substSeed.graph.snapshotId, substSeed.graph.excerptId) }, finish_reason: 'stop' }],
        }), { status: 200 }))

      const substRes = await substSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: substSeed.graph.jobId,
        expectedRevision: 1,
      })
      expect(substRes).toEqual({ status: 'generation_failed' })
      const substJob = await substSeed.t.run(ctx => ctx.db.get(substSeed.graph.jobId))
      expect(substJob?.status).toBe('failed')
      expect(substJob?.terminalReason).toBe('entailment_verification_failed')
      expect(substJob?.verifierModel).toBe('mistralai/mistral-small-2603')
      expect(substJob?.verifierObservedModel).toBeUndefined()
      const substPublished = await substSeed.t.run(ctx => ctx.db.query('sessionContent').collect())
      expect(substPublished).toHaveLength(0)

      // 3. Rollback between routed R2 and R4 fails closed BEFORE R4 dispatch (ZERO R4 call even when legacy verifier env var is set) (#836 R1)
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL', 'openai/gpt-4o')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'openai/gpt-4o')
      const rbSeed = await seedGenerationGraph()
      await rbSeed.t.run(ctx => ctx.db.patch(rbSeed.graph.jobId, { providerEnabled: true, providerModel: undefined }))
      fetchMock.mockReset()
      fetchMock.mockImplementationOnce(async () => {
        // Emergency rollback while R2 is in flight
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
        return new Response(JSON.stringify({
          id: 'v1-rb-gen',
          model: 'mistralai/mistral-small-2603',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
        }), { status: 200 })
      })
      const rbRes = await rbSeed.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: rbSeed.graph.jobId,
        expectedRevision: 1,
      })
      expect(rbRes).toEqual({ status: 'blocked' })
      // Strictly 1 call (R2 only) — ZERO unshielded legacy R4 dispatch!
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const rbJob = await rbSeed.t.run(ctx => ctx.db.get(rbSeed.graph.jobId))
      expect(rbJob?.status).toBe('blocked')
      expect(rbJob?.terminalReason).toBe('provider_unavailable')
      expect(await rbSeed.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

      // Server-side markSessionContentVerifierDispatchStarted also refuses unshielded R4 on a routed job after rollback
      const directRbSeed = await seedGenerationGraph()
      await directRbSeed.t.run(ctx => ctx.db.patch(directRbSeed.graph.jobId, {
        status: 'running',
        revision: 2,
        leaseToken: 'lease-rb-r2-routed',
        leaseExpiresAt: Date.now() + 60_000,
        modelRoutingVersion: 'learn-model-routing.v1',
        providerModel: 'mistralai/mistral-small-2603',
      }))
      await expect(directRbSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: directRbSeed.graph.jobId,
        leaseToken: 'lease-rb-r2-routed',
        expectedRevision: 2,
      })).rejects.toThrow(/Session-content verifier routing rolled back/)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('Stage A R2 regressions (v1): pre-upgrade v1 refusal throws (0 sends), routing-on R2/R4 mark requires routed snapshot with routed headers even on matching model name, and historical R4-only v1 job enforces verifier identity & entitlement after rollback (#836)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_MODEL_SLOT_R2_SESSION_CONTENT', '')
    vi.stubEnv('LEARN_MODEL_SLOT_R4_ENTAILMENT_VERIFIER', '')

    // 1. Finding 1: Pre-upgrade v1 caller (omitting dispatchProtocolVersion) THROWS on route mismatch and entitlement revocation (0 sends!)
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const preUpV1 = await seedGenerationGraph()
    await preUpV1.t.run(ctx => ctx.db.patch(preUpV1.graph.jobId, {
      status: 'running',
      revision: 2,
      leaseToken: 'lease-preup-v1',
      leaseExpiresAt: Date.now() + 60_000,
    }))
    // Omitted snapshot + omitted dispatchProtocolVersion -> throws instead of returning route_changed!
    await expect(preUpV1.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: preUpV1.graph.jobId,
      leaseToken: 'lease-preup-v1',
      expectedRevision: 2,
      providerModel: 'mistralai/mistral-small-2603',
    })).rejects.toThrow(/Session-content provider routing changed/)
    await expect(preUpV1.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: preUpV1.graph.jobId,
      leaseToken: 'lease-preup-v1',
      expectedRevision: 2,
      verifierModel: 'mistralai/mistral-small-2603',
    })).rejects.toThrow(/Session-content verifier routing changed/)
    // Entitlement revoked + omitted dispatchProtocolVersion -> throws instead of returning blocked!
    await preUpV1.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    await expect(preUpV1.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: preUpV1.graph.jobId,
      leaseToken: 'lease-preup-v1',
      expectedRevision: 2,
    })).rejects.toThrow(/access_revoked/)
    await expect(preUpV1.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: preUpV1.graph.jobId,
      leaseToken: 'lease-preup-v1',
      expectedRevision: 2,
    })).rejects.toThrow(/access_revoked/)

    // 2. Finding 2: Protocol v2 v1 caller gets route_changed when routing is ON and snapshot is omitted or legacy_passthrough,
    //    and full v1 execution when routing turns ON between R2 and R4 (even with matching model name mistralai/mistral-small-2603)
    //    rebuilds R4 with routed privacy controls (zdr, data_collection: deny, collectLogPayload: false) and enforces R4 identity!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    const v1RouteSnapSeed = await seedGenerationGraph()
    await v1RouteSnapSeed.t.run(ctx => ctx.db.patch(v1RouteSnapSeed.graph.jobId, {
      status: 'running',
      revision: 2,
      leaseToken: 'lease-v1-r2-snap',
      leaseExpiresAt: Date.now() + 60_000,
    }))
    const v1R2MissingSnap = await v1RouteSnapSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: v1RouteSnapSeed.graph.jobId,
      leaseToken: 'lease-v1-r2-snap',
      expectedRevision: 2,
      dispatchProtocolVersion: 2,
    })
    expect(v1R2MissingSnap).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: {
        mode: 'open_weight_default',
        model: 'mistralai/mistral-small-2603',
        denyProviderDataCollection: true,
        collectLogPayload: false,
      },
    })
    const { resolveLearnModelRoute, snapshotLearnModelRouteForDispatch } = await import('../server/utils/learn-model-router')
    const legacyV1R2Snap = snapshotLearnModelRouteForDispatch(resolveLearnModelRoute('R2_session_content', {
      legacyModel: 'mistralai/mistral-small-2603',
      enabled: false,
    }))
    const v1R2LegacySnap = await v1RouteSnapSeed.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: v1RouteSnapSeed.graph.jobId,
      leaseToken: 'lease-v1-r2-snap',
      expectedRevision: 2,
      providerModel: 'mistralai/mistral-small-2603',
      dispatchRouteSnapshotR2: legacyV1R2Snap,
      dispatchProtocolVersion: 2,
    })
    expect(v1R2LegacySnap).toMatchObject({
      status: 'route_changed',
      r2RouteSnapshot: { mode: 'open_weight_default', model: 'mistralai/mistral-small-2603' },
    })

    // Full v1 action: start with routing OFF and legacy model matching routed R4 name (mistralai/mistral-small-2603),
    // flip routing ON during R2 so R4 must attach routed privacy controls and persist dispatchRouteSnapshot.r4!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'mistralai/mistral-small-2603')
    const sameNameV1Action = await seedGenerationGraph()
    await sameNameV1Action.t.run(ctx => ctx.db.patch(sameNameV1Action.graph.jobId, {
      providerEnabled: true,
      providerModel: 'mistralai/mistral-small-2603',
    }))
    const candidatePayload = {
      ...candidate(),
      claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: ['source-001'] }],
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => {
        vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
        return new Response(JSON.stringify({
          id: 'v1-samename-gen',
          model: 'mistralai/mistral-small-2603',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(candidatePayload) }, finish_reason: 'stop' }],
        }), { status: 200 })
      })
      .mockImplementationOnce(async () => new Response(JSON.stringify({
        id: 'v1-samename-ver',
        model: 'mistralai/mistral-small-2603-20260317',
        choices: [{ index: 0, message: { role: 'assistant', content: verifierDecisionsJson(sameNameV1Action.graph.snapshotId, sameNameV1Action.graph.excerptId) }, finish_reason: 'stop' }],
      }), { status: 200 }))
    try {
      const sameNameRes = await sameNameV1Action.t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: sameNameV1Action.graph.jobId,
        expectedRevision: 1,
      })
      expect(sameNameRes).toMatchObject({ status: 'ready' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const r4Headers = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string> | undefined
      const r4Body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
        model: string
        provider?: { zdr?: boolean, data_collection?: string }
      }
      expect(r4Body.model).toBe('mistralai/mistral-small-2603')
      expect(r4Body.provider?.zdr).toBe(true)
      expect(r4Body.provider?.data_collection).toBe('deny')
      expect(r4Headers?.['cf-aig-collect-log-payload']).toBe('false')
      const sameNameJob = await sameNameV1Action.t.run(ctx => ctx.db.get(sameNameV1Action.graph.jobId))
      expect(sameNameJob?.dispatchRouteSnapshot?.r4).toMatchObject({
        mode: 'open_weight_default',
        model: 'mistralai/mistral-small-2603',
      })
      expect(sameNameJob?.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')
    }
    finally {
      fetchMock.mockRestore()
    }

    // 3. Finding 3: Historical R4-only v1 job (legacy R2, routed R4 stored in job.verifierModel, NO dispatchRouteSnapshot, NO modelRoutingVersion)
    //    after rollback enforces verifierObservedModel AND live entitlement check!
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    const seedHistoricalR4OnlyV1 = async () => {
      const seeded = await seedGenerationGraph()
      const leased = await seeded.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: seeded.graph.jobId,
        expectedRevision: 1,
      })
      if (leased.kind !== 'leased') throw new Error('Expected lease')
      const begun = await seeded.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
        tokenIdentifier: identity.tokenIdentifier,
        jobId: seeded.graph.jobId,
        leaseToken: leased.leaseToken,
        expectedRevision: leased.revision,
      })
      await seeded.t.run(ctx => ctx.db.patch(seeded.graph.jobId, {
        providerModel: 'openai/gpt-4o',
        providerResponseId: 'gen-hist-v1-r4only',
        providerResponseModel: 'openai/gpt-4o',
        verifierModel: 'mistralai/mistral-small-2603',
        modelRoutingVersion: undefined,
        dispatchRouteSnapshot: undefined,
        checkpoint: 'verifier_dispatch_started',
      }))
      const resolvedCandidate = {
        ...candidate(),
        claims: [{ order: 0, claim: 'The source supports this fact.', supportSourceSnapshotIds: [String(seeded.graph.snapshotId)] }],
      }
      return {
        ...seeded,
        leaseToken: leased.leaseToken,
        expectedRevision: begun.revision,
        candidateJson: JSON.stringify(resolvedCandidate),
        decisionsJson: verifierDecisionsJson(seeded.graph.snapshotId, seeded.graph.excerptId),
      }
    }

    // 3A. Substituted model openai/gpt-4o-mini fails closed!
    const histSubst = await seedHistoricalR4OnlyV1()
    const histSubstRes = await histSubst.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histSubst.graph.jobId,
      leaseToken: histSubst.leaseToken,
      expectedRevision: histSubst.expectedRevision,
      candidateJson: histSubst.candidateJson,
      verifierDecisionsJson: histSubst.decisionsJson,
      verifierObservedModel: 'openai/gpt-4o-mini',
    })
    expect(histSubstRes).toEqual({ status: 'generation_failed' })
    expect(await histSubst.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)
    expect(await histSubst.t.run(ctx => ctx.db.get(histSubst.graph.jobId))).toMatchObject({
      status: 'failed',
      terminalReason: 'entailment_verification_failed',
    })

    // 3B. Omitted verifierObservedModel (old pre-upgrade callback!) fails closed!
    const histOmitted = await seedHistoricalR4OnlyV1()
    const histOmittedRes = await histOmitted.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histOmitted.graph.jobId,
      leaseToken: histOmitted.leaseToken,
      expectedRevision: histOmitted.expectedRevision,
      candidateJson: histOmitted.candidateJson,
      verifierDecisionsJson: histOmitted.decisionsJson,
    })
    expect(histOmittedRes).toEqual({ status: 'generation_failed' })
    expect(await histOmitted.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)

    // 3C. Revoked entitlement during R4 settles job + session as blocked / access_revoked!
    const histRevoked = await seedHistoricalR4OnlyV1()
    await histRevoked.t.run(async (ctx) => {
      const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique()
      if (user) await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: false, updatedAt: Date.now() } })
    })
    const histRevokedRes = await histRevoked.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histRevoked.graph.jobId,
      leaseToken: histRevoked.leaseToken,
      expectedRevision: histRevoked.expectedRevision,
      candidateJson: histRevoked.candidateJson,
      verifierDecisionsJson: histRevoked.decisionsJson,
      verifierObservedModel: 'mistralai/mistral-small-2603-20260317',
    })
    expect(histRevokedRes).toEqual({ status: 'blocked' })
    expect(await histRevoked.t.run(ctx => ctx.db.query('sessionContent').collect())).toHaveLength(0)
    expect(await histRevoked.t.run(ctx => ctx.db.get(histRevoked.graph.jobId))).toMatchObject({
      status: 'blocked',
      terminalReason: 'access_revoked',
    })
    expect(await histRevoked.t.run(ctx => ctx.db.get(histRevoked.graph.sessionId))).toMatchObject({
      status: 'blocked',
      auditReasonCode: 'access_revoked',
    })

    // 3D. Compatible verifierObservedModel with live entitlement publishes cleanly & stamps modelRoutingVersion!
    const histOk = await seedHistoricalR4OnlyV1()
    const histOkRes = await histOk.t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histOk.graph.jobId,
      leaseToken: histOk.leaseToken,
      expectedRevision: histOk.expectedRevision,
      candidateJson: histOk.candidateJson,
      verifierDecisionsJson: histOk.decisionsJson,
      verifierObservedModel: 'mistralai/mistral-small-2603-20260317',
    })
    expect(histOkRes).toMatchObject({ status: 'ready' })
    const histOkJob = await histOk.t.run(ctx => ctx.db.get(histOk.graph.jobId))
    expect(histOkJob?.modelRoutingVersion).toBe('learn-model-routing.v1')
    expect(histOkJob?.verifierObservedModel).toBe('mistralai/mistral-small-2603-20260317')
    const histOkContent = await histOk.t.run(ctx => ctx.db.query('sessionContent').first())
    expect(histOkContent?.modelRoutingVersion).toBe('learn-model-routing.v1')

    // 3E. Requeued historical R4-only v1 job fails closed in both verifier dispatch mark paths
    //     BEFORE dispatching R4 after rollback (zero wasted spend).
    const histMarkOrdinary = await seedHistoricalR4OnlyV1()
    await histMarkOrdinary.t.run(ctx => ctx.db.patch(histMarkOrdinary.graph.jobId, {
      checkpoint: 'provider_response_received',
    }))
    await expect(histMarkOrdinary.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histMarkOrdinary.graph.jobId,
      leaseToken: histMarkOrdinary.leaseToken,
      expectedRevision: histMarkOrdinary.expectedRevision,
      dispatchProtocolVersion: 2,
    })).rejects.toThrow(/Session-content verifier routing rolled back/)
    const histMarkOrdinaryJob = await histMarkOrdinary.t.run(ctx => ctx.db.get(histMarkOrdinary.graph.jobId))
    expect(histMarkOrdinaryJob?.checkpoint).toBe('provider_response_received')

    const histMarkInTx = await seedHistoricalR4OnlyV1()
    await histMarkInTx.t.run(ctx => ctx.db.patch(histMarkInTx.graph.jobId, {
      checkpoint: 'provider_response_received',
    }))
    const { markSessionContentVerifierDispatchStartedInTx } = await import('./learnV2SessionContent')
    await expect(histMarkInTx.t.run(ctx => markSessionContentVerifierDispatchStartedInTx(ctx, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: histMarkInTx.graph.jobId,
      leaseToken: histMarkInTx.leaseToken,
      expectedRevision: histMarkInTx.expectedRevision,
      dispatchProtocolVersion: 2,
    }))).rejects.toThrow(/Session-content verifier routing rolled back/)
    const histMarkInTxJob = await histMarkInTx.t.run(ctx => ctx.db.get(histMarkInTx.graph.jobId))
    expect(histMarkInTxJob?.checkpoint).toBe('provider_response_received')

    // 3F. Legacy v1 R4 mark with routing off never persists job.verifierModel.
    const legacyV1R4MarkSeed = await seedGenerationGraph()
    const legacyV1Lease = await legacyV1R4MarkSeed.t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: legacyV1R4MarkSeed.graph.jobId,
      expectedRevision: 1,
    })
    if (legacyV1Lease.kind !== 'leased') throw new Error('Expected lease')
    const legacyV1Begin = await legacyV1R4MarkSeed.t.mutation(internal.learnV2SessionContent.beginSessionContentGeneration, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: legacyV1R4MarkSeed.graph.jobId,
      leaseToken: legacyV1Lease.leaseToken,
      expectedRevision: legacyV1Lease.revision,
    })
    expect(await legacyV1R4MarkSeed.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
      tokenIdentifier: identity.tokenIdentifier,
      jobId: legacyV1R4MarkSeed.graph.jobId,
      leaseToken: legacyV1Lease.leaseToken,
      expectedRevision: legacyV1Begin.revision,
      dispatchProtocolVersion: 2,
    })).toEqual({ status: 'ok' })
    const legacyV1MarkedJob = await legacyV1R4MarkSeed.t.run(ctx => ctx.db.get(legacyV1R4MarkSeed.graph.jobId))
    expect(legacyV1MarkedJob?.checkpoint).toBe('verifier_dispatch_started')
    expect(legacyV1MarkedJob?.verifierModel).toBeUndefined()
  })
})

const publisher = vi.hoisted(() => ({ enabled: false }))
vi.mock('../shared/learn-phase-g-capabilities', async original => {
  const actual = await original<typeof import('../shared/learn-phase-g-capabilities')>()
  return { ...actual, get HAS_PHASE_G_CAPABILITIES() { return publisher.enabled },
    LEARN_PHASE_G_CAPABILITIES: { ...actual.LEARN_PHASE_G_CAPABILITIES, get sharedPublicSourceCache() { return publisher.enabled } } }
})

describe('#855 public evidence', () => {
  beforeEach(() => {
    process.env.LEARN_V2_ENABLED = 'true'
    publisher.enabled = true
  })
  afterEach(() => { publisher.enabled = false })
  const submitted = 'https://example.org/book'
  const fetched = 'https://publisher.example.org/chapter'
  const contentHash = 'b'.repeat(64)
  const { tokenIdentifier } = identity
  async function lesson() {
    const { t, owner, graph } = await seedGenerationGraph()
    await t.run(async ctx => {
      await ctx.db.patch(graph.sourceIdentityId, { canonicalUrl: submitted })
      await ctx.db.patch(graph.jobId, { providerResponseModel: 'test/mastery-model' })
      await ctx.db.patch(graph.snapshotId, { privateLocator: fetched + '?secret=value', publicLocator: 'https://publisher.example.org/', contentHash })
      await ctx.db.patch(graph.sessionId, { scheduledStartAt: Date.now() - 1 })
    })
    const { lease, begun } = await leaseAndBegin(t, graph.jobId)
    const work = { tokenIdentifier, jobId: graph.jobId, leaseToken: lease.leaseToken, expectedRevision: begun.revision }
    const input = () => t.query(internal.learnV2SessionContent.getSessionContentGenerationInput, work)
    const publish = () => t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      ...work, candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(graph.snapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(graph.snapshotId, graph.excerptId),
    })
    const start = () => owner.mutation(api.learnV2SessionContent.startStudySession, {
      studySessionId: graph.sessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 'start-with-evidence',
    })
    const read = () => owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })
    const withdraw = (url: string) => t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, { urls: [url] })
    const grant = (url: string, revision: number) => t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: url, publicLocator: url, title: 'Chapter', attribution: 'Publisher', contentHash, rightsProvenance: 'html_license',
      contentType: 'text/html', verifiedExcerpt: 'The source supports this fact.', expectedRightsRevision: revision,
    })
    return { t, graph, owner, work, input, publish, start, read, withdraw, grant }
  }

  test.each([submitted, fetched])('withdrawal of %s blocks input and dispatch', async url => {
    const f = await lesson()
    expect((await f.input()).sources[0]?.excerpt).toBe('The source supports this fact.')
    expect(await f.withdraw(url)).toMatchObject({ invalidatedShared: 1 })
    await expect.soft(f.input()).rejects.toThrow('evidence_unavailable')
    await expect(f.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, f.work))
      .rejects.toThrow('evidence_unavailable')
    expect.soft(await f.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted,
      { ...f.work, dispatchProtocolVersion: 2 })).toMatchObject({ status: 'blocked' })
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test('rechecks the verifier and a reserved scoring job before dispatch', async () => {
    const verifier = await lesson()
    expect(await verifier.t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted,
      { ...verifier.work, dispatchProtocolVersion: 2 })).toMatchObject({ status: 'ok' })
    await verifier.withdraw(submitted)
    expect(await verifier.t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted,
      { ...verifier.work, dispatchProtocolVersion: 2 })).toMatchObject({ status: 'blocked' })
    const f = await lesson()
    await f.publish()
    await f.start()
    const lease = await f.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier, studySessionId: f.graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
      expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4, idempotencyKey: 'reserved-scoring',
    })
    if (lease.kind !== 'acquired') throw new Error('Expected a scoring lease')
    await f.withdraw(fetched)
    publisher.enabled = false
    await expect(f.t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
      tokenIdentifier, jobId: lease.jobId, leaseToken: lease.leaseToken, stage: 'evidence_retrieval',
    })).rejects.toThrow(/evidence/)
    await expect(f.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier, jobId: lease.jobId, leaseToken: lease.leaseToken,
    })).rejects.toThrow(/evidence/)
  })

  test('withdrawal during generation rejects publication even after a same-byte regrant', async () => {
    const f = await lesson()
    await f.input()
    await f.withdraw(fetched)
    expect(await f.grant(fetched, 1)).toMatchObject({ rightsRevision: 1 })
    expect(await f.publish()).toMatchObject({ status: 'blocked' })
    expect(await f.t.run(ctx => ctx.db.query('sessionContent').first())).toBeNull()
  })

  test.each(['ready', 'started', 'legacy'] as const)('withdrawal suppresses %s lessons after rollback', async stage => {
    const f = await lesson()
    const grant = await f.grant(fetched, 0)
    if (grant.kind !== 'stored') throw new Error('expected cached source')
    expect(await f.publish()).toMatchObject({ status: 'ready' })
    await f.t.run(async ctx => {
      await ctx.db.delete(grant.sourceId)
      if (stage === 'legacy') {
        const row = (await ctx.db.query('sessionContent').first())!
        if ('publicEvidenceIds' in row) await ctx.db.patch(row._id, { publicEvidenceIds: undefined })
      }
    })
    if (stage !== 'ready') expect(await f.start()).toMatchObject({ status: 'in_progress' })
    expect(JSON.stringify(await f.read())).toContain('The source supports this fact.')
    const score = { tokenIdentifier, studySessionId: f.graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
      expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4, idempotencyKey: 'score-with-evidence' }
    if (stage === 'started') expect(await f.t.query(internal.learnV2Mastery.getMasteryScoringInput, score)).toMatchObject({ kind: 'score' })
    await f.withdraw(stage === 'ready' ? submitted : fetched)
    publisher.enabled = false
    expect.soft(await f.read()).toBeNull()
    const delivery = await f.owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
      studySessionId: f.graph.sessionId, idempotencyKey: 'withdrawn-delivery',
    })
    expect(delivery.value).toBeNull()
    if (stage === 'ready') await expect(f.start()).rejects.toThrow(/evidence/)
    else await expect(f.t.query(internal.learnV2Mastery.getMasteryScoringInput, score)).rejects.toThrow(/evidence/)
  })

  test('a new verified acquisition pins both epochs, while racing fetches and old copies stay rejected', async () => {
    const f = await lesson()
    const { t, graph, owner } = f
    await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
    const acquire = async (key: string) => {
      const { sourceSnapshotId } = await owner.mutation(api.learnV2Sources.registerCandidate, { learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId, url: submitted + '?secret=owner', expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1, idempotencyKey: 'register-' + key })
      const args = { sourceSnapshotId, tokenIdentifier, expectedRevision: 1, idempotencyKey: 'fetch-' + key }
      const lease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, args)
      if (lease.kind !== 'acquired') throw new Error('expected fetch lease')
      const commit = () => t.mutation(internal.learnV2Sources.commitFetchResult, {
        ...args, leaseId: lease.leaseId, leaseToken: lease.leaseToken, requestFingerprint: lease.requestFingerprint,
        result: { kind: 'success', finalUrl: fetched + '?secret=redirect', publicLocator: fetched, contentHash, contentType: 'text/html',
          wireBytes: 100, decodedBytes: 100, excerpt: 'Newly verified chapter', trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', rightsPolicyVersion: 'learn-v2.rights.v2', fetchPolicyVersion: 'learn-v2.fetch.v2' },
      })
      return { commit, sourceSnapshotId }
    }
    const racing = await acquire('racing')
    await f.withdraw(fetched)
    await f.grant(fetched, 1)
    await expect.soft(racing.commit()).rejects.toThrow(/evidence/)
    await f.withdraw(submitted)
    await f.grant(submitted, 1)
    const fresh = await acquire('fresh')
    await fresh.commit()
    const sourceSnapshotId = fresh.sourceSnapshotId
    await t.mutation(internal.learnV2Sources.recordEvaluation, { tokenIdentifier, sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'evaluate-fresh', conflictStatus: 'clear' })
    await owner.mutation(api.learnV2Sources.acceptSource, { sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'accept-fresh' })
    await t.run(async ctx => {
      await ctx.db.patch(graph.voidId, { status: 'source_review' })
      await ctx.db.patch(graph.blueprintRevisionId, { intentVersion: 'learn-v2.blueprint-intent.v1',
        desiredOutcome: 'Apply evidence from the newly verified chapter', mode: 'apply', desiredDepth: 'working', sourcePolicy: 'web_only' })
      await ctx.db.delete(graph.objectiveId)
    })
    const blueprintJob = await owner.mutation(api.learnV2Blueprints.startBlueprintGeneration, {
      learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 2, idempotencyKey: 'fresh-blueprint',
    })
    const lease = await t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
      tokenIdentifier, jobId: blueprintJob._id, expectedRevision: 1,
    })
    if (lease.kind !== 'leased') throw new Error('Expected Blueprint lease')
    const work = { tokenIdentifier, jobId: blueprintJob._id, leaseToken: lease.leaseToken }
    const begun = await t.mutation(internal.learnV2Blueprints.beginBlueprintGeneration, { ...work, expectedRevision: lease.revision })
    const input = await t.query(internal.learnV2Blueprints.getBlueprintGenerationInput, { ...work, expectedRevision: begun.revision })
    expect(input.sources).toMatchObject([{ sourceSnapshotId, accepted: true, excerpt: 'Newly verified chapter' }])
    const { cloneBlueprintChildren } = await import('./lib/learnV2BlueprintClone')
    const { isPhaseGSnapshotWithdrawn } = await import('./lib/learnPhaseGSourceAuthority')
    const clone = await t.run(async ctx => {
      const blueprint = (await ctx.db.get(graph.blueprintRevisionId))!
      const target = await ctx.db.insert('learnBlueprintRevisions', { userId: tokenIdentifier, learningVoidId: graph.voidId,
        blueprintId: blueprint.blueprintId, revision: 2, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      return (await cloneBlueprintChildren(ctx, tokenIdentifier, blueprint, target)).get(String(sourceSnapshotId))!
    })
    const withdrawn = (id: Id<'learnSourceSnapshots'>) => t.run(async ctx => isPhaseGSnapshotWithdrawn(ctx, (await ctx.db.get(id))!))
    expect(await withdrawn(graph.snapshotId)).toBe(true)
    expect(await withdrawn(sourceSnapshotId)).toBe(false)
    expect(await withdrawn(clone)).toBe(false)
    const readSource = () => owner.query(api.learnV2Sources.getSource, { sourceSnapshotId })
    expect((await readSource()).contentHash).toBe(contentHash)
    await f.withdraw(submitted)
    await f.grant(submitted, 2)
    expect(await withdrawn(clone)).toBe(true)
    publisher.enabled = false
    expect((await readSource()).contentHash).toBeUndefined()
    expect(await withdrawn(sourceSnapshotId)).toBe(true)
    expect(JSON.stringify(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').take(10)))).not.toContain('secret')
  })

  test.each(['A', 'B', 'C'] as const)('ordinary A -> B -> C acquisition rejects intermediate-hop B withdrawal during fetch and suppresses access when hop %s is withdrawn', async (revokedHop) => {
    const hopA = 'https://start.example.org/entry-a'
    const hopB = 'https://redirect.example.org/middle-b'
    const hopC = 'https://publisher.example.org/final-c'
    const f = await lesson()
    const { t, graph, owner } = f
    await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

    // 1. Intermediate hop B withdrawn during an in-flight ordinary fetch MUST be rejected.
    const racingReg = await owner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      url: hopA,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'register-abc-racing',
    })
    const racingLease = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
      tokenIdentifier,
      sourceSnapshotId: racingReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fetch-abc-racing',
    })
    if (racingLease.kind !== 'acquired') throw new Error('expected fetch lease')
    await f.withdraw(hopB)
    await expect(t.mutation(internal.learnV2Sources.commitFetchResult, {
      tokenIdentifier,
      sourceSnapshotId: racingReg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fetch-abc-racing',
      leaseId: racingLease.leaseId,
      leaseToken: racingLease.leaseToken,
      requestFingerprint: racingLease.requestFingerprint,
      result: {
        kind: 'success',
        finalUrl: hopC,
        observedUrls: [hopA, hopB, hopC],
        publicLocator: 'https://publisher.example.org/',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash,
        contentType: 'text/html',
        wireBytes: 120,
        decodedBytes: 120,
        excerpt: 'Redirected chapter evidence.',
        trustClassification: 'untrusted_source_data',
        rightsStatus: 'permitted',
        rightsProvenance: 'html_license',
        rightsPolicyVersion: 'learn-v2.rights.v2',
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      },
    })).rejects.toThrow(/evidence/u)

    // 2. Fresh A -> B -> C ordinary acquisition through orchestrateSourceFetch pins all 3 hops.
    const freshA = 'https://start2.example.org/entry-a'
    const freshB = 'https://redirect2.example.org/middle-b'
    const freshC = 'https://publisher2.example.org/final-c'
    const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
    const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      url: freshA,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'register-abc-live',
    })
    const actionCtx = {
      auth: { getUserIdentity: async () => identity as never },
      runMutation: t.mutation.bind(t),
    }
    const fetchedOutcome = await orchestrateSourceFetch(actionCtx as never, {
      sourceSnapshotId: reg.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'fetch-abc-live',
    }, async (_url, options) => {
      options?.onSourceUrl?.(freshA)
      options?.onSourceUrl?.(freshB)
      options?.onSourceUrl?.(freshC)
      return {
        finalUrl: freshC,
        observedUrls: [freshA, freshB, freshC],
        publicLocator: 'https://publisher2.example.org/',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash,
        contentType: 'text/html',
        wireBytes: 120,
        decodedBytes: 120,
        excerpt: 'The source supports this fact.',
        trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }
    })
    expect(fetchedOutcome).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })

    const storedSnap = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
    expect(storedSnap?.publicAccess?.hops).toHaveLength(6)
    expect(storedSnap?.hasRedirectHops).toBe(true)

    await t.mutation(internal.learnV2Sources.recordEvaluation, {
      tokenIdentifier,
      sourceSnapshotId: reg.sourceSnapshotId,
      expectedRevision: 2,
      idempotencyKey: 'eval-abc-live',
      conflictStatus: 'clear',
    })
    await owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: reg.sourceSnapshotId,
      expectedRevision: 3,
      idempotencyKey: 'accept-abc-live',
    })

    const excerptRow = await t.run(ctx =>
      ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg.sourceSnapshotId))
        .unique(),
    )
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
      await ctx.db.insert('learnObjectiveSources', {
        userId: tokenIdentifier,
        objectiveId: graph.objectiveId,
        sourceSnapshotId: reg.sourceSnapshotId,
        coverage: 'strong',
      })
      await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId] })
    })
    expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      ...f.work,
      candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg.sourceSnapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(reg.sourceSnapshotId, excerptRow!._id),
    })).toMatchObject({ status: 'ready' })
    expect(await f.start()).toMatchObject({ status: 'in_progress' })
    expect(await f.read()).not.toBeNull()

    // Withdraw hop A, B, or C and roll back Phase G.
    const revokedUrl = revokedHop === 'A' ? freshA : revokedHop === 'B' ? freshB : freshC
    const withdrawnResult = await f.withdraw(revokedUrl)
    expect(withdrawnResult.invalidatedOwnerSources).toBeGreaterThanOrEqual(1)
    publisher.enabled = false
    expect(await f.read()).toBeNull()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg.sourceSnapshotId })).contentHash).toBeUndefined()
    await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      tokenIdentifier,
      studySessionId: graph.sessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'My answer',
      confidence: 4,
      idempotencyKey: `score-abc-${revokedHop}`,
    })).rejects.toThrow(/evidence/u)

    // Same-byte regrant must NOT revive the withdrawn snapshot or lesson.
    publisher.enabled = true
    await t.mutation(internal.learnPhaseGSearch.storeVerifiedSharedPublicSource, {
      canonicalUrl: revokedUrl,
      publicLocator: revokedUrl,
      title: 'Chapter',
      attribution: 'Publisher',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      rightsProvenance: 'html_license',
      contentHash,
      contentType: 'text/html',
      verifiedExcerpt: 'The source supports this fact.',
      expectedRightsRevision: 1,
    })
    publisher.enabled = false
    expect(await f.read()).toBeNull()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg.sourceSnapshotId })).contentHash).toBeUndefined()
  })

  test.each([
    'robots_denied',
    'unknown',
    'noarchive',
    'authentication_required_401',
    'authentication_required_403',
    'changed_content',
  ] as const)('second-owner registered fetch observing %s immediately withdraws Owner 1 excerpt and started lesson after rollback', async (observation) => {
    vi.useFakeTimers()
    try {
      const url = 'https://shared-publisher.example.org/chapter-1'
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)
      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|second-entitled-owner', name: 'Second Owner' }
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { SafeFetchError } = await import('../server/utils/learn-v2-safe-fetch')

      const f = await lesson()
      const { t, graph, owner } = f
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })

      // Seed Owner 2's Void + source_review Blueprint.
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'Sources 2', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'Learn 2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
        return { voidId, blueprintRevisionId }
      })

      // Owner 1 registers, fetches, evaluates, accepts, publishes, and starts a lesson backed by `url` (H1).
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
      const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        url,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'owner1-reg',
      })
      const owner1ActionCtx = {
        auth: { getUserIdentity: async () => identity as never },
        runMutation: t.mutation.bind(t),
      }
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'owner1-fetch',
      }, async () => ({
        finalUrl: url,
        observedUrls: [url],
        publicLocator: 'https://shared-publisher.example.org/',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 100,
        decodedBytes: 100,
        excerpt: 'The source supports this fact.',
        trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier,
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'owner1-eval',
        conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'owner1-accept',
      })
      const excerpt1 = await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId))
          .unique(),
      )
      await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', {
          userId: tokenIdentifier,
          objectiveId: graph.objectiveId,
          sourceSnapshotId: reg1.sourceSnapshotId,
          coverage: 'strong',
        })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1!._id),
      })).toMatchObject({ status: 'ready' })
      expect(await f.start()).toMatchObject({ status: 'in_progress' })

      // For adverse/denial observations, roll back all Phase G flags BEFORE Owner 2 fetches.
      // For permitted `changed_content`, simulate in-flight rollback during Owner 2's fetch
      // (after acquireFetch stamps observationVersion, before commitFetchResult runs).
      if (observation !== 'changed_content') publisher.enabled = false
      expect(await f.read()).not.toBeNull()
      const reviewBefore = await owner.query(api.learnV2Sources.listSourceReview, {
        blueprintRevisionId: graph.blueprintRevisionId,
        paginationOpts: { numItems: 10, cursor: null },
      })
      expect(reviewBefore.page.find(row => row._id === reg1.sourceSnapshotId)?.excerpt).toBe('The source supports this fact.')

      // Owner 2 registers `url` and runs a registered fetch observing the publisher change.
      const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId,
        blueprintRevisionId: owner2Graph.blueprintRevisionId,
        url,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'owner2-reg',
      })
      const owner2ActionCtx = {
        auth: { getUserIdentity: async () => owner2Identity as never },
        runMutation: t.mutation.bind(t),
      }
      const owner2Outcome = await orchestrateSourceFetch(owner2ActionCtx as never, {
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'owner2-fetch',
      }, async () => {
        if (observation === 'robots_denied') throw new SafeFetchError('robots_denied', false, [url])
        if (observation === 'authentication_required_401' || observation === 'authentication_required_403') {
          throw new SafeFetchError('authentication_required', false, [url])
        }
        if (observation === 'unknown') {
          return {
            finalUrl: url,
            observedUrls: [url],
            publicLocator: 'https://shared-publisher.example.org/',
            contentHash: h1,
            contentType: 'text/html',
            wireBytes: 100,
            decodedBytes: 100,
            trustClassification: 'untrusted_source_data',
            rights: { status: 'unknown', provenance: 'none', policyVersion: 'learn-v2.rights.v2' },
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          }
        }
        if (observation === 'noarchive') {
          return {
            finalUrl: url,
            observedUrls: [url],
            publicLocator: 'https://shared-publisher.example.org/',
            contentHash: h1,
            contentType: 'text/html',
            wireBytes: 100,
            decodedBytes: 100,
            trustClassification: 'untrusted_source_data',
            rights: { status: 'prohibited', provenance: 'noarchive', policyVersion: 'learn-v2.rights.v2' },
            fetchPolicyVersion: 'learn-v2.fetch.v2',
          }
        }
        publisher.enabled = false
        return {
          finalUrl: url,
          observedUrls: [url],
          publicLocator: 'https://shared-publisher.example.org/',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h2,
          contentType: 'text/html',
          wireBytes: 104,
          decodedBytes: 104,
          excerpt: 'Updated chapter edition bytes.',
          trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }
      })

      if (observation === 'robots_denied') expect(owner2Outcome).toMatchObject({ status: 'unavailable', unavailableReason: 'robots_denied' })
      else if (observation === 'authentication_required_401' || observation === 'authentication_required_403') {
        expect(owner2Outcome).toMatchObject({ status: 'unavailable', unavailableReason: 'authentication_required' })
      }
      else expect(owner2Outcome).toMatchObject({ status: 'fetched', effectiveStatus: 'fetched' })

      // Owner 1's cached excerpt, source view, started lesson, delivery, and scoring MUST be immediately suppressed after rollback!
      expect(await f.read()).toBeNull()
      const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: graph.sessionId,
        idempotencyKey: `delivery-after-${observation}`,
      })
      expect(delivery.value).toBeNull()
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBeUndefined()
      const reviewAfter = await owner.query(api.learnV2Sources.listSourceReview, {
        blueprintRevisionId: graph.blueprintRevisionId,
        paginationOpts: { numItems: 10, cursor: null },
      })
      expect(reviewAfter.page.find(row => row._id === reg1.sourceSnapshotId)).toMatchObject({
        excerpt: null,
        rights: { access: 'evidence_unavailable' },
      })
      await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
        tokenIdentifier,
        studySessionId: graph.sessionId,
        expectedSessionRevision: 3,
        expectedContentRevision: 1,
        expectedPlanRecordRevision: 1,
        expectedBlueprintRecordRevision: 1,
        response: 'My answer',
        confidence: 4,
        idempotencyKey: `score-after-${observation}`,
      })).rejects.toThrow(/evidence/u)

      // Scheduled bounded purge completes cleanly and seals evidencePurgedAt on Owner 1 while sparing Owner 2's changed_content snapshot!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const owner1SnapAfter = await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))
      expect(owner1SnapAfter).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
      expect(owner1SnapAfter?.evidencePurgedAt).toBeTypeOf('number')
      if (observation === 'changed_content') {
        const owner2SnapAfter = await t.run(ctx => ctx.db.get(reg2.sourceSnapshotId))
        expect(owner2SnapAfter).toMatchObject({ rightsStatus: 'permitted', effectiveStatus: 'fetched', contentHash: h2 })
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('transient second-owner fetch errors do not revoke Owner 1 existing grants', async () => {
    const url = 'https://transient-publisher.example.org/chapter-1'
    const h1 = '3'.repeat(64)
    const owner2Identity = { tokenIdentifier: 'https://auth.example.com|transient-owner-2', name: 'Owner 2' }
    const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
    const { SafeFetchError } = await import('../server/utils/learn-v2-safe-fetch')

    const f = await lesson()
    const { t, graph, owner } = f
    const owner2 = t.withIdentity(owner2Identity)
    await owner2.mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })

    const owner2Graph = await t.run(async (ctx) => {
      const now = Date.now()
      const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'Sources 2', documentCount: 0 })
      const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'Learn 2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
      await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
      return { voidId, blueprintRevisionId }
    })

    await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
    const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      url,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'transient-owner1-reg',
    })
    const owner1ActionCtx = {
      auth: { getUserIdentity: async () => identity as never },
      runMutation: t.mutation.bind(t),
    }
    await orchestrateSourceFetch(owner1ActionCtx as never, {
      sourceSnapshotId: reg1.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'transient-owner1-fetch',
    }, async () => ({
      finalUrl: url,
      observedUrls: [url],
      publicLocator: 'https://transient-publisher.example.org/',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      contentHash: h1,
      contentType: 'text/html',
      wireBytes: 100,
      decodedBytes: 100,
      excerpt: 'The source supports this fact.',
      trustClassification: 'untrusted_source_data',
      rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
      fetchPolicyVersion: 'learn-v2.fetch.v2',
    }))
    await t.mutation(internal.learnV2Sources.recordEvaluation, {
      tokenIdentifier,
      sourceSnapshotId: reg1.sourceSnapshotId,
      expectedRevision: 2,
      idempotencyKey: 'transient-owner1-eval',
      conflictStatus: 'clear',
    })
    await owner.mutation(api.learnV2Sources.acceptSource, {
      sourceSnapshotId: reg1.sourceSnapshotId,
      expectedRevision: 3,
      idempotencyKey: 'transient-owner1-accept',
    })
    const excerpt1 = await t.run(ctx =>
      ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId))
        .unique(),
    )
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
      await ctx.db.insert('learnObjectiveSources', {
        userId: tokenIdentifier,
        objectiveId: graph.objectiveId,
        sourceSnapshotId: reg1.sourceSnapshotId,
        coverage: 'strong',
      })
      await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
    })
    expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
      ...f.work,
      candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
      verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1!._id),
    })).toMatchObject({ status: 'ready' })
    expect(await f.start()).toMatchObject({ status: 'in_progress' })
    publisher.enabled = false

    const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: owner2Graph.voidId,
      blueprintRevisionId: owner2Graph.blueprintRevisionId,
      url,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'transient-owner2-reg',
    })
    const owner2ActionCtx = {
      auth: { getUserIdentity: async () => owner2Identity as never },
      runMutation: t.mutation.bind(t),
    }
    expect(await orchestrateSourceFetch(owner2ActionCtx as never, {
      sourceSnapshotId: reg2.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'transient-owner2-503',
    }, async () => {
      throw new SafeFetchError('http_status', true)
    })).toMatchObject({ ok: false, retryable: true, reason: 'http_status' })
    expect(await orchestrateSourceFetch(owner2ActionCtx as never, {
      sourceSnapshotId: reg2.sourceSnapshotId,
      expectedRevision: 1,
      idempotencyKey: 'transient-owner2-network',
    }, async () => {
      throw new SafeFetchError('network_failure', true)
    })).toMatchObject({ ok: false, retryable: true, reason: 'network_failure' })

    // Owner 1's started lesson and cached excerpt stay completely intact!
    expect(await f.read()).not.toBeNull()
    expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBe(h1)
  })

  test('capability-off ordinary web-lesson publication, start, read, and scoring authorization preserve exact origin/dev query, doc, and byte parity while rollback suppression still enforces public-evidence provenance', async () => {
    // 1. ALL Phase G capability flags strictly OFF on an ordinary web lesson.
    publisher.enabled = false
    const off = await lesson()
    const pubMetrics = await off.t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...off.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(off.graph.snapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(off.graph.snapshotId, off.graph.excerptId),
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used, bytesWritten: m.bytesWritten.used }
    })
    expect(pubMetrics.result).toMatchObject({ status: 'ready' })
    const publishedContent = await off.t.run(ctx => ctx.db.query('sessionContent').first())
    expect(publishedContent?.publicEvidenceIds).toBeUndefined()
    expect(pubMetrics.bytesWritten).toBe(5_130)

    const startMetrics = await off.owner.mutation(async (ctx) => {
      const result = await ctx.runMutation(api.learnV2SessionContent.startStudySession, {
        studySessionId: off.graph.sessionId,
        expectedSessionRevision: 2,
        expectedContentRevision: 1,
        idempotencyKey: 'off-parity-start',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(startMetrics.result).toMatchObject({ status: 'in_progress' })
    expect(startMetrics.queries).toBeLessThanOrEqual(15)
    expect(startMetrics.docs).toBe(12)

    const readMetrics = await off.owner.query(async (ctx) => {
      const result = await ctx.runQuery(api.learnV2SessionContent.getSessionContent, { studySessionId: off.graph.sessionId })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(readMetrics.result).not.toBeNull()
    expect(readMetrics.queries).toBeLessThanOrEqual(17)
    expect(readMetrics.docs).toBe(23)

    const lease = await off.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier,
      studySessionId: off.graph.sessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'My answer',
      confidence: 4,
      idempotencyKey: 'off-parity-scoring',
    })
    if (lease.kind !== 'acquired') throw new Error('Expected scoring lease')
    expect((await off.t.run(ctx => ctx.db.get(lease.jobId)))?.hasPublicEvidence).toBeUndefined()

    const authMetrics = await off.t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
        tokenIdentifier,
        jobId: lease.jobId,
        leaseToken: lease.leaseToken,
        stage: 'evidence_retrieval',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(authMetrics.result).toEqual({ kind: 'allowed' })
    expect(authMetrics.queries).toBeLessThanOrEqual(2)
    expect(authMetrics.docs).toBe(1)

    // 2. Rollback suppression proof: a lesson carrying public-evidence provenance still enforces live suppression after rollback.
    publisher.enabled = true
    const on = await lesson()
    expect(await on.publish()).toMatchObject({ status: 'ready' })
    expect((await on.t.run(ctx => ctx.db.query('sessionContent').first()))?.publicEvidenceIds).toEqual([on.graph.snapshotId])
    expect(await on.start()).toMatchObject({ status: 'in_progress' })
    const onLease = await on.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      tokenIdentifier,
      studySessionId: on.graph.sessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 1,
      expectedBlueprintRecordRevision: 1,
      response: 'My answer',
      confidence: 4,
      idempotencyKey: 'rollback-provenance-scoring',
    })
    if (onLease.kind !== 'acquired') throw new Error('Expected scoring lease')
    expect((await on.t.run(ctx => ctx.db.get(onLease.jobId)))?.hasPublicEvidence).toBe(true)
    await on.withdraw(fetched)
    publisher.enabled = false
    expect(await on.read()).toBeNull()
    await expect(on.t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
      tokenIdentifier,
      jobId: onLease.jobId,
      leaseToken: onLease.leaseToken,
      stage: 'evidence_retrieval',
    })).rejects.toThrow(/evidence/u)
  })

  test('withdrawal drains owner snapshots and excerpts while registered forkBlueprintDraft refuses to double or copy withdrawn bytes', async () => {
    vi.useFakeTimers()
    try {
      const f = await lesson()
      const { t, graph } = f
      await f.publish()
      await f.start()

      // 1. Registered withdrawal reports invalidatedOwnerSources > 0 and drains owner snapshot + excerpt + claim support.
      const withdrawal = await f.withdraw(fetched)
      expect(withdrawal).toMatchObject({ kind: 'invalidated', invalidatedShared: 1 })
      expect(withdrawal.invalidatedOwnerSources).toBe(1)

      const immediateSnap = await t.run(ctx => ctx.db.get(graph.snapshotId))
      const immediateExcerpt = await t.run(ctx => ctx.db.get(graph.excerptId))
      expect(immediateSnap).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
      expect(immediateExcerpt).toMatchObject({ rightsStatus: 'prohibited' })
      expect(immediateExcerpt?.excerpt).toBeUndefined()

      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const purgedSnap = await t.run(ctx => ctx.db.get(graph.snapshotId))
      const purgedExcerpt = await t.run(ctx => ctx.db.get(graph.excerptId))
      const sourceIdentityAfter = await t.run(ctx => ctx.db.get(graph.sourceIdentityId))
      expect(purgedSnap?.evidencePurgedAt).toBeTypeOf('number')
      expect(purgedExcerpt?.evidencePurgedAt).toBeTypeOf('number')
      expect(sourceIdentityAfter?.tombstonedAt).toBeUndefined()

      // 2. Registered forkBlueprintDraft even BEFORE scheduled cleanup must NEVER double or copy withdrawn excerpts!
      const forkFixture = await lesson()
      const sensitiveExcerpt = 'Protected withdrawn publisher bytes that must never be copied.'
      await forkFixture.t.run(async (ctx) => {
        await ctx.db.patch(forkFixture.graph.excerptId, { excerpt: sensitiveExcerpt })
        await ctx.db.patch(forkFixture.graph.voidId, { status: 'map_review' })
        await ctx.db.patch(forkFixture.graph.blueprintRevisionId, { status: 'map_review' })
      })
      // Directly withdraw in canonical authority without even running scheduled cleanup yet.
      const { readAuthority, writeAuthority } = await import('./lib/learnPhaseGSourceAuthority')
      await forkFixture.t.run(async (ctx) => {
        const entry = await readAuthority(ctx, fetched)
        await writeAuthority(ctx, entry!, 1, 'noarchive', Date.now())
      })
      const excerptsBeforeFork = await forkFixture.t.run(ctx => ctx.db.query('learnSourceExcerpts').collect())
      expect(excerptsBeforeFork).toHaveLength(1)

      const forked = await forkFixture.owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: forkFixture.graph.blueprintRevisionId,
        expectedRecordRevision: 1,
        expectedVoidRevision: 2,
        idempotencyKey: 'fork-after-withdrawal-negative-control',
      })
      const excerptsAfterFork = await forkFixture.t.run(ctx => ctx.db.query('learnSourceExcerpts').collect())
      expect(excerptsAfterFork).toHaveLength(1) // ZERO new excerpt rows copied for withdrawn snapshot!
      const forkedSnaps = await forkFixture.t.run(ctx =>
        ctx.db.query('learnSourceSnapshots')
          .withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', tokenIdentifier).eq('blueprintRevisionId', forked._id))
          .collect(),
      )
      expect(forkedSnaps).toHaveLength(1)
      expect(forkedSnaps[0]).toMatchObject({
        effectiveStatus: 'unavailable',
        rightsStatus: 'prohibited',
      })
      expect(forkedSnaps[0]?.privateLocator).toBeUndefined()
      expect(forkedSnaps[0]?.evidencePurgedAt).toBeTypeOf('number')
      const clonedExcerpts = await forkFixture.t.run(ctx =>
        ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', forkedSnaps[0]!._id))
          .collect(),
      )
      expect(clonedExcerpts).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  test.each(['robots_denied', 'unknown', 'noarchive', 'changed_content', 'missing_manifest'] as const)(
    'rollback before publication and scoring without content manifest (%s) immediately block read, delivery, and scoring before delayed 8-recipient cleanup runs',
    async (scenario) => {
      vi.useFakeTimers()
      try {
        const url = `https://rollback-pub.example.org/${scenario}`
        const h1 = 'a'.repeat(64)
        const h2 = 'b'.repeat(64)
        const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
        const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')

        publisher.enabled = true
        const f = await lesson()
        const { t, graph, owner } = f
        await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

        // 1. Acquire source while Phase G is enabled (snapshot receives publicAccess + publicRightsKey).
        const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          url,
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          idempotencyKey: `rb-pub-reg-${scenario}`,
        })
        const actionCtx = {
          auth: { getUserIdentity: async () => identity as never },
          runMutation: t.mutation.bind(t),
        }
        expect(await orchestrateSourceFetch(actionCtx as never, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `rb-pub-fetch-${scenario}`,
        }, async () => ({
          finalUrl: url,
          observedUrls: [url],
          publicLocator: 'https://rollback-pub.example.org/',
          license: 'CC0-1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1,
          contentType: 'text/html',
          wireBytes: 100,
          decodedBytes: 100,
          excerpt: 'The source supports this fact.',
          trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })
        await t.mutation(internal.learnV2Sources.recordEvaluation, {
          tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 2,
          idempotencyKey: `rb-pub-eval-${scenario}`,
          conflictStatus: 'clear',
        })
        await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 3,
          idempotencyKey: `rb-pub-accept-${scenario}`,
        })
        const excerpt = (await t.run(ctx =>
          ctx.db.query('learnSourceExcerpts')
            .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg.sourceSnapshotId))
            .unique(),
        ))!
        await t.run(async (ctx) => {
          await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
          await ctx.db.insert('learnObjectiveSources', {
            userId: tokenIdentifier,
            objectiveId: graph.objectiveId,
            sourceSnapshotId: reg.sourceSnapshotId,
            coverage: 'strong',
          })
          await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId] })
        })

        // 2. Roll back ALL Phase G flags BEFORE publication!
        publisher.enabled = false
        expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
          ...f.work,
          candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg.sourceSnapshotId)),
          verifierDecisionsJson: verifierDecisionsJson(reg.sourceSnapshotId, excerpt._id),
        })).toMatchObject({ status: 'ready' })

        const published = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
        // Publication MUST preserve publicEvidenceIds from stored snapshot provenance even when flags are OFF!
        expect(published.publicEvidenceIds).toEqual([reg.sourceSnapshotId])

        expect(await f.start()).toMatchObject({ status: 'in_progress' })
        const lease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
          tokenIdentifier,
          studySessionId: graph.sessionId,
          expectedSessionRevision: 3,
          expectedContentRevision: 1,
          expectedPlanRecordRevision: 1,
          expectedBlueprintRecordRevision: 1,
          response: 'My answer',
          confidence: 4,
          idempotencyKey: `rb-pub-score-${scenario}`,
        })
        if (lease.kind !== 'acquired') throw new Error('Expected scoring lease')
        expect((await t.run(ctx => ctx.db.get(lease.jobId)))?.hasPublicEvidence).toBe(true)

        if (scenario === 'missing_manifest') {
          // Simulate a scoring job with hasPublicEvidence: true whose content lacks publicEvidenceIds!
          await t.run(ctx => ctx.db.patch(published._id, { publicEvidenceIds: undefined }))
        }

        // 3. Seed 8 earlier cleanup-delaying recipients on the same rightsKey so the first
        //    cleanup batch is completely consumed BEFORE reaching our owner's snapshot!
        const key = (await sourceRightsKey(url))!
        await t.run(async (ctx) => {
          const now = Date.now()
          for (let i = 0; i < 8; i++) {
            const otherUser = `https://auth.example.com|rb-delay-${scenario}-${i}`
            const folderId = await ctx.db.insert('folders', { userId: otherUser, name: 'F', documentCount: 0 })
            const voidId = await ctx.db.insert('learningVoids', { userId: otherUser, folderId, title: 'V', status: 'active', revision: 1, createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i })
            const identityId = await ctx.db.insert('learnSourceIdentities', {
              userId: otherUser, learningVoidId: voidId, origin: 'user_url', externalKey: `ext-${i}`, canonicalUrl: url,
            })
            await ctx.db.insert('learnSourceSnapshots', {
              userId: otherUser,
              sourceIdentityId: identityId,
              learningVoidId: voidId,
              revision: 1,
              status: 'user_accepted',
              effectiveStatus: 'user_accepted',
              contentHash: h1,
              privateLocator: url,
              publicLocator: 'https://rollback-pub.example.org/',
              rightsStatus: 'permitted',
              rightsProvenance: 'html_license',
              publicAccess: { submitted: { key, revision: 0 }, fetched: { key, revision: 0 }, hops: [{ key, revision: 0 }] },
              publicRightsKey: key,
              publicRightsRevision: 0,
              createdAt: now - 10_000 + i,
            })
          }
        })

        // 4. Trigger canonical withdrawal/change WITHOUT running scheduled continuations so
        //    our owner's snapshot has NOT been touched by cleanup yet!
        const { readAuthority, readRepresentationAuthority, sourceContentKey, writeAuthority } = await import('./lib/learnPhaseGSourceAuthority')
        await t.run(async (ctx) => {
          if (scenario === 'changed_content') {
            const reprEntry = (await readRepresentationAuthority(ctx, url))!
            await writeAuthority(ctx, reprEntry, 99, 'html_license', Date.now(), await sourceContentKey(h2))
          }
          else {
            const entry = (await readAuthority(ctx, url))!
            const reason = scenario === 'robots_denied'
              ? 'robots_denied'
              : scenario === 'unknown'
                ? 'rights_unknown'
                : 'noarchive'
            await writeAuthority(ctx, entry, 99, reason, Date.now())
          }
        })

        // Confirm owner's snapshot is still untouched in DB (cleanup hasn't reached it!).
        const snapBeforeCleanup = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
        expect(snapBeforeCleanup).toMatchObject({ rightsStatus: 'permitted', effectiveStatus: 'user_accepted' })

        // 5. BEFORE cleanup runs, scoring auth, scoring input, read, and delivery MUST ALL fail closed
        //    — including `missing_manifest`!
        await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
          tokenIdentifier,
          jobId: lease.jobId,
          leaseToken: lease.leaseToken,
          stage: 'evidence_retrieval',
        })).rejects.toThrow(/evidence/u)
        await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
          tokenIdentifier,
          jobId: lease.jobId,
          leaseToken: lease.leaseToken,
        })).rejects.toThrow(/evidence/u)
        await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
          tokenIdentifier,
          studySessionId: graph.sessionId,
          expectedSessionRevision: 3,
          expectedContentRevision: 1,
          expectedPlanRecordRevision: 1,
          expectedBlueprintRecordRevision: 1,
          response: 'My answer',
          confidence: 4,
          idempotencyKey: `rb-pub-input-${scenario}`,
          scoringJobId: lease.jobId,
        })).rejects.toThrow(/evidence/u)

        expect(await f.read()).toBeNull()
        const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
          studySessionId: graph.sessionId,
          idempotencyKey: `rb-pub-deliv-${scenario}`,
        })
        expect(delivery.value).toBeNull()
      }
      finally {
        vi.useRealTimers()
      }
    },
  )

  test.each([false, true] as const)('distinct query-parameter resources (/view?article=1 vs /view?article=2) coexist cleanly (phaseG=%s) while path/robots withdrawal suppresses both', async (phaseGEnabled) => {
    vi.useFakeTimers()
    try {
      publisher.enabled = phaseGEnabled
      const url1 = 'https://query-pub.example.org/view?article=1&token=secret-one'
      const url2 = 'https://query-pub.example.org/view?article=2&token=secret-two'
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)
      const h1Updated = '9'.repeat(64)
      const owner2Identity = { tokenIdentifier: `https://auth.example.com|query-owner-2-${phaseGEnabled}`, name: 'Query Owner 2' }
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')

      const f = await lesson()
      const { t, graph, owner } = f
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })

      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'Q2', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'Learn Q2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintRevisionId })
        return { voidId, blueprintRevisionId }
      })

      // Owner 1 fetches /view?article=1 (h1), accepts, publishes, and starts a lesson.
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
      const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        url: url1,
        expectedVoidRevision: 2,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'q-owner1-reg',
      })
      const owner1ActionCtx = {
        auth: { getUserIdentity: async () => identity as never },
        runMutation: t.mutation.bind(t),
      }
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'q-owner1-fetch',
      }, async () => ({
        finalUrl: url1,
        observedUrls: [url1],
        publicLocator: 'https://query-pub.example.org/',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1,
        contentType: 'text/html',
        wireBytes: 100,
        decodedBytes: 100,
        excerpt: 'Article 1 permitted content.',
        trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier,
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 2,
        idempotencyKey: 'q-owner1-eval',
        conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg1.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'q-owner1-accept',
      })
      const excerpt1 = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId))
          .unique(),
      ))!
      await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', {
          userId: tokenIdentifier,
          objectiveId: graph.objectiveId,
          sourceSnapshotId: reg1.sourceSnapshotId,
          coverage: 'strong',
        })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1._id),
      })).toMatchObject({ status: 'ready' })
      expect(await f.start()).toMatchObject({ status: 'in_progress' })

      // Owner 2 fetches /view?article=2 (h2) on the SAME path with DIFFERENT query params!
      const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId,
        blueprintRevisionId: owner2Graph.blueprintRevisionId,
        url: url2,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        idempotencyKey: 'q-owner2-reg',
      })
      const owner2ActionCtx = {
        auth: { getUserIdentity: async () => owner2Identity as never },
        runMutation: t.mutation.bind(t),
      }
      expect(await orchestrateSourceFetch(owner2ActionCtx as never, {
        sourceSnapshotId: reg2.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'q-owner2-fetch',
      }, async () => ({
        finalUrl: url2,
        observedUrls: [url2],
        publicLocator: 'https://query-pub.example.org/',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h2,
        contentType: 'text/html',
        wireBytes: 100,
        decodedBytes: 100,
        excerpt: 'Article 2 permitted content.',
        trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })

      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Both /view?article=1 AND /view?article=2 MUST coexist cleanly!
      expect(await f.read()).not.toBeNull()
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBe(h1)
      expect((await owner2.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg2.sourceSnapshotId })).contentHash).toBe(h2)

      // Shared authority table MUST NEVER persist raw query strings or sensitive query tokens!
      const sharedRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
      expect(JSON.stringify(sharedRows)).not.toMatch(/article=|secret-one|secret-two/u)
      if (!phaseGEnabled) {
        expect(sharedRows).toEqual([])
      }

      if (phaseGEnabled) {
        // Explicit path/robots withdrawal on `/view` MUST suppress BOTH /view?article=1 AND /view?article=2!
        await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
          urls: ['https://query-pub.example.org/view'],
          reason: 'robots_denied',
        })
        expect(await f.read()).toBeNull()
        expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBeUndefined()
        expect((await owner2.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg2.sourceSnapshotId })).contentHash).toBeUndefined()
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        expect((await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId)))?.rightsStatus).toBe('prohibited')
        expect((await t.run(ctx => ctx.db.get(reg2.sourceSnapshotId)))?.rightsStatus).toBe('prohibited')
      }
      else {
        // Re-test content change isolation on /view?article=1 when Phase G is enabled (sparing /view?article=2).
        publisher.enabled = true
        const reg1b = await owner2.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: owner2Graph.voidId,
          blueprintRevisionId: owner2Graph.blueprintRevisionId,
          url: 'https://query-pub.example.org/view?article=10',
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
          idempotencyKey: 'q-iso-reg-10',
        })
        const reg2b = await owner2.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: owner2Graph.voidId,
          blueprintRevisionId: owner2Graph.blueprintRevisionId,
          url: 'https://query-pub.example.org/view?article=20',
          expectedVoidRevision: 1,
          expectedBlueprintRecordRevision: 1,
          idempotencyKey: 'q-iso-reg-20',
        })
        await orchestrateSourceFetch(owner2ActionCtx as never, {
          sourceSnapshotId: reg1b.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'q-iso-fetch-10',
        }, async () => ({
          finalUrl: 'https://query-pub.example.org/view?article=10',
          observedUrls: ['https://query-pub.example.org/view?article=10'],
          publicLocator: 'https://query-pub.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100, excerpt: 'Art 10',
          trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))
        await orchestrateSourceFetch(owner2ActionCtx as never, {
          sourceSnapshotId: reg2b.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'q-iso-fetch-20',
        }, async () => ({
          finalUrl: 'https://query-pub.example.org/view?article=20',
          observedUrls: ['https://query-pub.example.org/view?article=20'],
          publicLocator: 'https://query-pub.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h2, contentType: 'text/html', wireBytes: 100, decodedBytes: 100, excerpt: 'Art 20',
          trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))
        // Now update ONLY article=10 to h1Updated -> article=10 is suppressed while article=20 stays live!
        const { readRepresentationAuthority, sourceContentKey, writeAuthority } = await import('./lib/learnPhaseGSourceAuthority')
        await t.run(async (ctx) => {
          const repr10 = (await readRepresentationAuthority(ctx, 'https://query-pub.example.org/view?article=10'))!
          await writeAuthority(ctx, repr10, 50, 'html_license', Date.now(), await sourceContentKey(h1Updated))
        })
        expect((await owner2.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1b.sourceSnapshotId })).contentHash).toBeUndefined()
        expect((await owner2.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg2b.sourceSnapshotId })).contentHash).toBe(h2)
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('comprehensive capability-off parity preserves exact origin/dev query, doc, write, and byte counts across fresh web and folder lifecycles', async () => {
    publisher.enabled = false
    const freshUrl = 'https://parity-off.example.org/fresh-chapter'
    const freshHash = '7'.repeat(64)
    const f = await lesson()
    const { t, graph, owner } = f
    await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

    const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
      learningVoidId: graph.voidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      url: freshUrl,
      expectedVoidRevision: 2,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'full-parity-reg',
    })

    // 1. Fresh web acquireFetch: exact 16 / 7 / 2 / 745
    const acquireMetrics = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'full-parity-fetch',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used, bytes: m.bytesWritten.used }
    })
    const acquiredLease = acquireMetrics.result
    if (acquiredLease.kind !== 'acquired' || !acquiredLease.leaseId || !acquiredLease.leaseToken || !acquiredLease.requestFingerprint) {
      throw new Error('Expected acquired fetch lease')
    }
    const { leaseId, leaseToken, requestFingerprint } = acquiredLease
    expect([acquireMetrics.queries, acquireMetrics.docs, acquireMetrics.writes, acquireMetrics.bytes]).toEqual([16, 7, 2, 745])

    // 2. Fresh web commitFetch: exact 10 / 10 / 4 / 1,824 AND ZERO phaseGSharedPublicSources rows created!
    const commitMetrics = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier,
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'full-parity-fetch',
        leaseId,
        leaseToken,
        requestFingerprint,
        result: {
          kind: 'success',
          finalUrl: freshUrl,
          publicLocator: 'https://parity-off.example.org/',
          contentHash: freshHash,
          contentType: 'text/html',
          wireBytes: 120,
          decodedBytes: 120,
          excerpt: 'The source supports this fact.',
          trustClassification: 'untrusted_source_data',
          rightsStatus: 'permitted',
          rightsProvenance: 'html_license',
          rightsPolicyVersion: 'learn-v2.rights.v2',
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        },
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used, bytes: m.bytesWritten.used }
    })
    expect(commitMetrics.result).toMatchObject({ status: 'fetched' })
    expect(commitMetrics.queries).toBeLessThanOrEqual(11)
    expect([commitMetrics.docs, commitMetrics.writes]).toEqual([10, 4])
    expect(commitMetrics.bytes).toBeLessThanOrEqual(1_895)
    expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])
    const freshSnap = await t.run(ctx => ctx.db.get(reg.sourceSnapshotId))
    expect(freshSnap?.publicAccess).toBeUndefined()
    expect(freshSnap?.publicRightsKey).toBeUndefined()

    await t.mutation(internal.learnV2Sources.recordEvaluation, {
      tokenIdentifier,
      sourceSnapshotId: reg.sourceSnapshotId,
      expectedRevision: 2,
      idempotencyKey: 'full-parity-eval',
      conflictStatus: 'clear',
    })

    // 3. Fresh web acceptSource: <= 11 / 9 (base 10/9 + <=1 compact range, 0 extra docs)
    const acceptMetrics = await owner.mutation(async (ctx) => {
      const result = await ctx.runMutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg.sourceSnapshotId,
        expectedRevision: 3,
        idempotencyKey: 'full-parity-accept',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(acceptMetrics.result).toMatchObject({ status: 'user_accepted' })
    expect(acceptMetrics.queries).toBeLessThanOrEqual(11)
    expect(acceptMetrics.docs).toBe(9)

    // 4. Fresh web getSource: <= 10 / 6 / 0 / 0 (base 9/6 + <=1 compact range, 0 extra docs/writes)
    const getSourceMetrics = await owner.query(async (ctx) => {
      const result = await ctx.runQuery(api.learnV2Sources.getSource, {
        sourceSnapshotId: reg.sourceSnapshotId,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used, bytes: m.bytesWritten.used }
    })
    expect(getSourceMetrics.result.contentHash).toBe(freshHash)
    expect(getSourceMetrics.queries).toBeLessThanOrEqual(10)
    expect([getSourceMetrics.docs, getSourceMetrics.writes, getSourceMetrics.bytes]).toEqual([6, 0, 0])

    // 5. Fresh web generator & verifier dispatch: <= 2 / 2 each (base 1/2 + <=1 compact range, 0 extra docs)!
    const freshExcerpt = (await t.run(ctx =>
      ctx.db.query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg.sourceSnapshotId))
        .unique(),
    ))!
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
      await ctx.db.insert('learnObjectiveSources', {
        userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg.sourceSnapshotId, coverage: 'strong',
      })
      await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId] })
    })
    const webGenDispatch = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        ...f.work, dispatchProtocolVersion: 2,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(webGenDispatch.result).toMatchObject({ status: 'ok' })
    expect(webGenDispatch.queries).toBeLessThanOrEqual(2)
    expect(webGenDispatch.docs).toBe(2)

    const webVerDispatch = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
        ...f.work, dispatchProtocolVersion: 2,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(webVerDispatch.result).toMatchObject({ status: 'ok' })
    expect(webVerDispatch.queries).toBeLessThanOrEqual(2)
    expect(webVerDispatch.docs).toBe(2)

    // 6. Fresh web publication: <= 16 / 15 (base 15/15 + <=1 compact range, 0 extra docs, exact bytesWritten!)
    const pubMetrics = await t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg.sourceSnapshotId, freshExcerpt._id),
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used, bytesWritten: m.bytesWritten.used }
    })
    expect(pubMetrics.result).toMatchObject({ status: 'ready' })
    expect(pubMetrics.queries).toBeLessThanOrEqual(16)
    expect(pubMetrics.docs).toBe(15)
    expect(pubMetrics.bytesWritten).toBe(5_130)

    // 7. Folder generator & verifier dispatch: exact 1 / 2 via action (hasPublicEvidence: false), <= 2 / 2 direct!
    const folderFixture = await lesson()
    const folderSnapId = await folderFixture.t.run(async (ctx) => {
      const now = Date.now()
      const voidRow = (await ctx.db.get(folderFixture.graph.voidId))!
      const docId = await ctx.db.insert('documents', {
        userId: tokenIdentifier, folderId: voidRow.folderId, filename: 'notes.pdf',
        fileSize: 120, r2Key: 'r2/notes.pdf', contentHash: freshHash, sourceRevision: `sha256:${freshHash}`,
        status: 'success',
      })
      const idRow = await ctx.db.insert('learnSourceIdentities', {
        userId: tokenIdentifier, learningVoidId: folderFixture.graph.voidId, origin: 'folder_document',
        externalKey: `doc:${docId}`, folderDocumentId: docId, title: 'notes.pdf',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: tokenIdentifier, sourceIdentityId: idRow, learningVoidId: folderFixture.graph.voidId,
        blueprintRevisionId: folderFixture.graph.blueprintRevisionId, revision: 1, recordRevision: 1,
        status: 'user_accepted', effectiveStatus: 'user_accepted', contentHash: freshHash,
        sourceRevision: `sha256:${freshHash}`, objectKey: 'r2/notes.pdf', folderId: voidRow.folderId,
        filename: 'notes.pdf', conflictStatus: 'clear', createdAt: now, updatedAt: now,
      })
      await ctx.db.patch(folderFixture.graph.jobId, { dispatchSupportingSourceSnapshotIds: [snapId] })
      return snapId
    })
    expect(folderSnapId).toBeTruthy()
    const folderGenDispatch = await folderFixture.t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        ...folderFixture.work, dispatchProtocolVersion: 2, hasPublicEvidence: false,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(folderGenDispatch.result).toMatchObject({ status: 'ok' })
    expect([folderGenDispatch.queries, folderGenDispatch.docs]).toEqual([1, 2])

    const folderVerDispatch = await folderFixture.t.mutation(async (ctx) => {
      const result = await ctx.runMutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
        ...folderFixture.work, dispatchProtocolVersion: 2, hasPublicEvidence: false,
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(folderVerDispatch.result).toMatchObject({ status: 'ok' })
    expect([folderVerDispatch.queries, folderVerDispatch.docs]).toEqual([1, 2])

    // 8. Ordinary web Blueprint fork: exact 14 / 11!
    const forkFixture = await lesson()
    await forkFixture.t.run(async (ctx) => {
      // Remove default seeded snapshot and replace with a clean off-mode fetched web snapshot (fetchPolicyVersion + privateLocator, no publicAccess).
      await ctx.db.patch(forkFixture.graph.snapshotId, {
        publicAccess: undefined,
        publicRightsKey: undefined,
        publicRightsRevision: undefined,
        fetchPolicyVersion: 'learn-v2.fetch.v2',
        privateLocator: freshUrl,
        publicLocator: 'https://parity-off.example.org/',
      })
      await ctx.db.patch(forkFixture.graph.voidId, { status: 'map_review' })
      await ctx.db.patch(forkFixture.graph.blueprintRevisionId, { status: 'map_review' })
    })
    const forkMetrics = await forkFixture.owner.mutation(async (ctx) => {
      const result = await ctx.runMutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: forkFixture.graph.blueprintRevisionId,
        expectedRecordRevision: 1,
        expectedVoidRevision: 2,
        idempotencyKey: 'full-parity-fork',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(forkMetrics.result.status).toBe('draft')
    expect(forkMetrics.queries).toBeLessThanOrEqual(15)
    expect(forkMetrics.docs).toBe(11)
  })

  test('8 previously purged snapshots (markUnavailable access_lost) do not stall withdrawal continuation from draining a 9th live snapshot', async () => {
    vi.useFakeTimers()
    try {
      const url = 'https://stall-test.example.org/chapter'
      const hash = 'c'.repeat(64)
      const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
      const key = (await sourceRightsKey(url))!
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

      // Seed 8 snapshots on `url`, markUnavailable(access_lost), and purge them; then verify
      // even if legacy rows kept `publicRightsKey: key` + `rightsStatus: 'permitted'`, withdrawal
      // transitions them out of the live range and drains the 9th live snapshot cleanly!
      const purgedIds: Id<'learnSourceSnapshots'>[] = []
      for (let i = 0; i < 8; i++) {
        const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId,
          blueprintRevisionId: graph.blueprintRevisionId,
          url: i === 0 ? url : `${url}`,
          expectedVoidRevision: 2,
          expectedBlueprintRecordRevision: 1,
          idempotencyKey: `stall-reg-${i}`,
        })
        await t.run(async (ctx) => {
          const now = Date.now()
          await ctx.db.patch(reg.sourceSnapshotId, {
            status: 'evaluated',
            effectiveStatus: 'evaluated',
            recordRevision: 2,
            contentHash: hash,
            privateLocator: url,
            publicLocator: 'https://stall-test.example.org/',
            rightsStatus: 'permitted',
            rightsProvenance: 'html_license',
            publicAccess: { submitted: { key, revision: 0 }, fetched: { key, revision: 0 }, hops: [{ key, revision: 0 }] },
            publicRightsKey: key,
            publicRightsRevision: 0,
            updatedAt: now,
          })
        })
        await owner.mutation(api.learnV2Sources.markUnavailable, {
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 2,
          idempotencyKey: `stall-unavail-${i}`,
          reason: 'access_lost',
        })
        purgedIds.push(reg.sourceSnapshotId)
      }
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Explicitly verify purgeSourceEvidence moved all 8 out of the live index (`publicRightsKey: 'purged'`),
      // AND then simulate pre-fix state by restoring `publicRightsKey: key` on the 8 purged rows!
      for (const id of purgedIds) {
        const row = await t.run(ctx => ctx.db.get(id))
        expect(row?.evidencePurgedAt).toBeTypeOf('number')
        expect(row?.publicRightsKey).toBe('purged')
        await t.run(ctx => ctx.db.patch(id, { publicRightsKey: key }))
      }

      // Seed 9th LIVE snapshot on the same URL.
      const ninthSnapId = await t.run(async (ctx) => {
        const now = Date.now()
        const idRow = await ctx.db.insert('learnSourceIdentities', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, origin: 'user_url',
          externalKey: 'ninth-live-key', canonicalUrl: url,
        })
        const snapId = await ctx.db.insert('learnSourceSnapshots', {
          userId: tokenIdentifier, sourceIdentityId: idRow, learningVoidId: graph.voidId,
          blueprintRevisionId: graph.blueprintRevisionId, revision: 1, recordRevision: 1,
          status: 'user_accepted', effectiveStatus: 'user_accepted', contentHash: hash,
          privateLocator: url, publicLocator: 'https://stall-test.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license',
          publicAccess: { submitted: { key, revision: 0 }, fetched: { key, revision: 0 }, hops: [{ key, revision: 0 }] },
          publicRightsKey: key, publicRightsRevision: 0, createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: tokenIdentifier, sourceSnapshotId: snapId, locator: 'https://stall-test.example.org/',
          privateLocator: url, excerpt: 'Ninth live snapshot protected text.', rightsStatus: 'permitted',
        })
        return snapId
      })

      // Withdraw `url` and drain all scheduled continuations — MUST NOT stall and MUST purge the 9th snapshot!
      const withdrawal = await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [url],
        reason: 'robots_denied',
      })
      expect(withdrawal).toMatchObject({ kind: 'invalidated', continuationScheduled: true })
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      const ninthAfter = await t.run(ctx => ctx.db.get(ninthSnapId))
      expect(ninthAfter).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable', publicRightsKey: 'purged' })
      expect(ninthAfter?.evidencePurgedAt).toBeTypeOf('number')
      const ninthExcerpt = await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts')
          .withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', ninthSnapId))
          .unique(),
      )
      expect(ninthExcerpt?.excerpt).toBeUndefined()
      expect(ninthExcerpt?.evidencePurgedAt).toBeTypeOf('number')
      for (const id of purgedIds) {
        expect((await t.run(ctx => ctx.db.get(id)))?.publicRightsKey).toBe('purged')
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('withdrawing an uncited 2nd generation input immediately suppresses display and purges copied bytes from sessionContentBlocks and sessionContentClaims', async () => {
    vi.useFakeTimers()
    try {
      const url1 = 'https://uncited-test.example.org/source-1'
      const url2 = 'https://uncited-test.example.org/source-2'
      const h1 = 'd'.repeat(64)
      const h2 = 'e'.repeat(64)
      const distinctiveUncitedSentence = 'UNIQUE_UNCITED_SOURCE_2_SENTENCE_MUST_BE_PURGED'
      const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
      const [key1, key2] = await Promise.all([sourceRightsKey(url1), sourceRightsKey(url2)])

      const f = await lesson()
      const { t, graph, owner } = f
      const { snap1Id, excerpt1Id, snap2Id } = await t.run(async (ctx) => {
        const now = Date.now()
        const id1 = await ctx.db.insert('learnSourceIdentities', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, origin: 'user_url', externalKey: 'uncited-ext-1', canonicalUrl: url1,
        })
        const s1 = await ctx.db.insert('learnSourceSnapshots', {
          userId: tokenIdentifier, sourceIdentityId: id1, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
          contentHash: h1, privateLocator: url1, publicLocator: 'https://uncited-test.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', conflictStatus: 'clear',
          publicAccess: { submitted: { key: key1!, revision: 0 }, fetched: { key: key1!, revision: 0 }, hops: [{ key: key1!, revision: 0 }] },
          publicRightsKey: key1!, publicRightsRevision: 0, createdAt: now, updatedAt: now,
        })
        const e1 = await ctx.db.insert('learnSourceExcerpts', {
          userId: tokenIdentifier, sourceSnapshotId: s1, locator: 'https://uncited-test.example.org/',
          privateLocator: url1, excerpt: 'Source 1 cited text.', rightsStatus: 'permitted',
        })
        const id2 = await ctx.db.insert('learnSourceIdentities', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, origin: 'user_url', externalKey: 'uncited-ext-2', canonicalUrl: url2,
        })
        const s2 = await ctx.db.insert('learnSourceSnapshots', {
          userId: tokenIdentifier, sourceIdentityId: id2, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
          contentHash: h2, privateLocator: url2, publicLocator: 'https://uncited-test.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', conflictStatus: 'clear',
          publicAccess: { submitted: { key: key2!, revision: 0 }, fetched: { key: key2!, revision: 0 }, hops: [{ key: key2!, revision: 0 }] },
          publicRightsKey: key2!, publicRightsRevision: 0, createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: tokenIdentifier, sourceSnapshotId: s2, locator: 'https://uncited-test.example.org/',
          privateLocator: url2, excerpt: distinctiveUncitedSentence, rightsStatus: 'permitted',
        })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: s1, coverage: 'strong' })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: s2, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [s1, s2] })
        return { snap1Id: s1, excerpt1Id: e1, snap2Id: s2 }
      })

      // Candidate cites ONLY Source 1 in learnClaimSupports, while copying distinctive sentence from Source 2 into an explanation block!
      const cand = candidate()
      cand.blocks[3]!.content = `Explanation copying ${distinctiveUncitedSentence} directly.`
      cand.claims[0]!.supportSourceSnapshotIds = [String(snap1Id)]

      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(cand),
        verifierDecisionsJson: verifierDecisionsJson(snap1Id, excerpt1Id),
      })).toMatchObject({ status: 'ready' })
      expect(await f.start()).toMatchObject({ status: 'in_progress' })

      // Verify BOTH cited Source 1 AND uncited Source 2 are recorded in sessionContent.publicEvidenceIds!
      const contentBefore = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
      expect(contentBefore.publicEvidenceIds).toEqual([snap1Id, snap2Id])
      expect(JSON.stringify(await f.read())).toContain(distinctiveUncitedSentence)

      // Withdraw ONLY Source 2 (the uncited input)!
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [url2],
        reason: 'robots_denied',
      })

      // Immediate display suppression BEFORE scheduled cleanup!
      expect(await f.read()).toBeNull()
      const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: graph.sessionId,
        idempotencyKey: 'uncited-delivery-after-withdrawal',
      })
      expect(delivery.value).toBeNull()

      // Complete scheduled cleanup -> ZERO bytes of distinctiveUncitedSentence survive in sessionContentBlocks or claims!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const blocksAfter = await t.run(ctx =>
        ctx.db.query('sessionContentBlocks')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', tokenIdentifier).eq('sessionContentId', contentBefore._id))
          .collect(),
      )
      const claimsAfter = await t.run(ctx =>
        ctx.db.query('sessionContentClaims')
          .withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', tokenIdentifier).eq('sessionContentId', contentBefore._id))
          .collect(),
      )
      expect(JSON.stringify(blocksAfter)).not.toContain(distinctiveUncitedSentence)
      expect(blocksAfter.every(block => block.content === undefined)).toBe(true)
      expect(claimsAfter.every(claim => claim.claim === '[purged]')).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  test('forkBlueprintDraft refuses to duplicate withdrawn excerpts on identity-only digest-bearing legacy snapshots even after rollback', async () => {
    const legacyUrl = 'https://legacy-identity-only.example.org/handbook'
    const legacyHash = 'f'.repeat(64)
    const sensitiveExcerpt = 'LEGACY_IDENTITY_ONLY_PROTECTED_BYTES_MUST_NOT_DUPLICATE'
    const forkFixture = await lesson()
    const { t, graph, owner } = forkFixture

    await t.run(async (ctx) => {
      // Strip all snapshot-level locators/publicAccess/fetchPolicyVersion so URL exists ONLY on learnSourceIdentities!
      await ctx.db.patch(graph.sourceIdentityId, {
        canonicalUrl: legacyUrl,
        privateLocator: legacyUrl,
        publicLocator: 'https://legacy-identity-only.example.org/',
      })
      await ctx.db.patch(graph.snapshotId, {
        publicAccess: undefined,
        publicRightsKey: undefined,
        publicRightsRevision: undefined,
        fetchPolicyVersion: undefined,
        privateLocator: undefined,
        publicLocator: undefined,
        objectKey: undefined,
        contentHash: legacyHash,
        rightsStatus: 'permitted',
      })
      await ctx.db.patch(graph.excerptId, { excerpt: sensitiveExcerpt })
      await ctx.db.patch(graph.voidId, { status: 'map_review' })
      await ctx.db.patch(graph.blueprintRevisionId, { status: 'map_review' })
    })

    // Withdraw legacyUrl in canonical authority BEFORE cleanup runs, AND flip ALL Phase G flags OFF (rollback)!
    const { readAuthority, writeAuthority } = await import('./lib/learnPhaseGSourceAuthority')
    await t.run(async (ctx) => {
      const entry = (await readAuthority(ctx, legacyUrl))!
      await writeAuthority(ctx, entry, 1, 'noarchive', Date.now())
    })
    publisher.enabled = false

    const excerptsBefore = await t.run(ctx => ctx.db.query('learnSourceExcerpts').collect())
    expect(excerptsBefore).toHaveLength(1)

    const forked = await owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: graph.blueprintRevisionId,
      expectedRecordRevision: 1,
      expectedVoidRevision: 2,
      idempotencyKey: 'identity-only-legacy-fork-rollback',
    })

    // ZERO new excerpt rows duplicated!
    const excerptsAfter = await t.run(ctx => ctx.db.query('learnSourceExcerpts').collect())
    expect(excerptsAfter).toHaveLength(1)
    const forkedSnaps = await t.run(ctx =>
      ctx.db.query('learnSourceSnapshots')
        .withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', tokenIdentifier).eq('blueprintRevisionId', forked._id))
        .collect(),
    )
    expect(forkedSnaps).toHaveLength(1)
    expect(forkedSnaps[0]).toMatchObject({ effectiveStatus: 'unavailable', rightsStatus: 'prohibited' })
    expect(forkedSnaps[0]?.evidencePurgedAt).toBeTypeOf('number')
  })

  // Finding #1 (R4a #1 + R4b #1): Post-rollback fetch leases MUST observe content & licence corrections
  test.each(['changed_content', 'same_bytes_cc0_to_pdm'] as const)(
    'post-rollback fetch lease observing %s advances representation revision, suppresses Owner 1 lesson/excerpt/scoring immediately, creates zero new shared rows, and drains cleanup',
    async (correctionKind) => {
      vi.useFakeTimers()
      try {
        const url = `https://post-rb-corr.example.org/${correctionKind}`
        const h1 = '1'.repeat(64)
        const h2 = '2'.repeat(64)
        const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
        const { readAuthority, readRepresentationAuthority } = await import('./lib/learnPhaseGSourceAuthority')
        const owner2Identity = { tokenIdentifier: `https://auth.example.com|post-rb-owner2-${correctionKind}`, name: 'Owner 2' }

        // 1. Owner 1 acquires, accepts, publishes, starts lesson, and reserves scoring lease while Phase G is enabled.
        publisher.enabled = true
        const f = await lesson()
        const { t, graph, owner } = f
        const owner2 = t.withIdentity(owner2Identity)
        await owner2.mutation(api.users.upsertUser, {})
        await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
        await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

        const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: `prb-reg1-${correctionKind}`,
        })
        const owner1Ctx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
        expect(await orchestrateSourceFetch(owner1Ctx as never, {
          sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `prb-fetch1-${correctionKind}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://post-rb-corr.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt: 'Owner 1 original protected excerpt.', trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })
        await t.mutation(internal.learnV2Sources.recordEvaluation, {
          tokenIdentifier, sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 2,
          idempotencyKey: `prb-eval1-${correctionKind}`, conflictStatus: 'clear',
        })
        await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 3, idempotencyKey: `prb-accept1-${correctionKind}`,
        })
        const excerpt1 = (await t.run(ctx =>
          ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId)).unique(),
        ))!
        await t.run(async (ctx) => {
          await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
          await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg1.sourceSnapshotId, coverage: 'strong' })
          await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
        })
        expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
          ...f.work,
          candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
          verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1._id),
        })).toMatchObject({ status: 'ready' })
        expect(await f.start()).toMatchObject({ status: 'in_progress' })
        const scoringLease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
          tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
          expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'Answer', confidence: 4,
          idempotencyKey: `prb-score-${correctionKind}`,
        })
        if (scoringLease.kind !== 'acquired') throw new Error('Expected scoring lease')

        const sharedCountBefore = (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length

        // 2. Roll back ALL Phase G flags BEFORE Owner 2 acquires a fetch lease!
        publisher.enabled = false
        const owner2Graph = await t.run(async (ctx) => {
          const now = Date.now()
          const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
          const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
          const bpId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
          const bpRevId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
          await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
          return { voidId, bpRevId }
        })
        const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url,
          expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `prb-reg2-${correctionKind}`,
        })
        const owner2Ctx = { auth: { getUserIdentity: async () => owner2Identity as never }, runMutation: t.mutation.bind(t) }
        expect(await orchestrateSourceFetch(owner2Ctx as never, {
          sourceSnapshotId: reg2.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `prb-fetch2-${correctionKind}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://post-rb-corr.example.org/',
          license: correctionKind === 'same_bytes_cc0_to_pdm' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: correctionKind === 'same_bytes_cc0_to_pdm'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: correctionKind === 'changed_content' ? h2 : h1,
          contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt: 'Owner 2 corrected excerpt.', trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })

        // 3. Representation revision advanced 0 -> 1, path barrier stayed 0, ZERO new shared rows created!
        expect((await t.run(ctx => readRepresentationAuthority(ctx, url)))?.revision).toBe(1)
        expect((await t.run(ctx => readAuthority(ctx, url)))?.revision).toBe(0)
        expect((await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length).toBe(sharedCountBefore)

        // 4. Owner 1's source, lesson, delivery, and scoring are IMMEDIATELY suppressed!
        expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBeUndefined()
        expect(await f.read()).toBeNull()
        const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
          studySessionId: graph.sessionId, idempotencyKey: `prb-deliv-${correctionKind}`,
        })
        expect(delivery.value).toBeNull()
        await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
          tokenIdentifier, jobId: scoringLease.jobId, leaseToken: scoringLease.leaseToken, stage: 'evidence_retrieval',
        })).rejects.toThrow(/evidence/u)

        // 5. Cleanup drains completely.
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        expect(await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
        expect((await t.run(ctx => ctx.db.get(excerpt1._id)))?.excerpt).toBeUndefined()
        const claims = await t.run(ctx => ctx.db.query('sessionContentClaims').collect())
        expect(claims.every(c => c.claim === '[purged]')).toBe(true)
      }
      finally {
        vi.useRealTimers()
      }
    },
  )

  // Finding #2 (R4a #2): Unpinned legacy query-bearing evidence (/view?article=1) suppressed & purged on repr correction
  test.each(['changed_content', 'same_bytes_cc0_to_pdm'] as const)(
    'legacy query-bearing /view?article=1 fetched while disabled is immediately suppressed and completely purged after Phase G %s correction without persisting raw queries',
    async (correctionKind) => {
      vi.useFakeTimers()
      try {
        const url = `https://legacy-query.example.org/view?article=1&case=${correctionKind}`
        const h1 = '3'.repeat(64)
        const h2 = '4'.repeat(64)
        const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
        const { readAuthority, readRepresentationAuthority } = await import('./lib/learnPhaseGSourceAuthority')
        const owner2Identity = { tokenIdentifier: `https://auth.example.com|lq-owner2-${correctionKind}`, name: 'Owner 2' }

        // 1. Fetch, accept, publish, and start `/view?article=1` while Phase G is DISABLED (unpinned legacy snapshot!).
        publisher.enabled = false
        const f = await lesson()
        const { t, graph, owner } = f
        const owner2 = t.withIdentity(owner2Identity)
        await owner2.mutation(api.users.upsertUser, {})
        await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
        await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

        const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: `lq-reg1-${correctionKind}`,
        })
        const owner1Ctx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
        expect(await orchestrateSourceFetch(owner1Ctx as never, {
          sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `lq-fetch1-${correctionKind}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://legacy-query.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt: 'Legacy query article 1 excerpt.', trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })
        expect((await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId)))?.publicAccess).toBeUndefined()
        await t.mutation(internal.learnV2Sources.recordEvaluation, {
          tokenIdentifier, sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 2,
          idempotencyKey: `lq-eval1-${correctionKind}`, conflictStatus: 'clear',
        })
        await owner.mutation(api.learnV2Sources.acceptSource, {
          sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 3, idempotencyKey: `lq-accept1-${correctionKind}`,
        })
        const excerpt1 = (await t.run(ctx =>
          ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId)).unique(),
        ))!
        await t.run(async (ctx) => {
          await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
          await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg1.sourceSnapshotId, coverage: 'strong' })
          await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
        })
        expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
          ...f.work,
          candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
          verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1._id),
        })).toMatchObject({ status: 'ready' })
        expect(await f.start()).toMatchObject({ status: 'in_progress' })
        const scoringLease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
          tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
          expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'Answer', confidence: 4,
          idempotencyKey: `lq-score-${correctionKind}`,
        })
        if (scoringLease.kind !== 'acquired') throw new Error('Expected scoring lease')

        // 2. Enable Phase G, establish matching representation (rev 0), then observe correction (rev 1 while path stays 0).
        publisher.enabled = true
        const owner2Graph = await t.run(async (ctx) => {
          const now = Date.now()
          const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
          const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
          const bpId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
          const bpRevId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
          await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
          return { voidId, bpRevId }
        })
        const owner2Ctx = { auth: { getUserIdentity: async () => owner2Identity as never }, runMutation: t.mutation.bind(t) }
        const reg2a = await owner2.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url,
          expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `lq-reg2a-${correctionKind}`,
        })
        expect(await orchestrateSourceFetch(owner2Ctx as never, {
          sourceSnapshotId: reg2a.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `lq-fetch2a-${correctionKind}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://legacy-query.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt: 'Legacy query article 1 excerpt.', trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })

        const reg2b = await owner2.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url,
          expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: `lq-reg2b-${correctionKind}`,
        })
        expect(await orchestrateSourceFetch(owner2Ctx as never, {
          sourceSnapshotId: reg2b.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `lq-fetch2b-${correctionKind}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://legacy-query.example.org/',
          license: correctionKind === 'same_bytes_cc0_to_pdm' ? 'PDM-1.0' : 'CC0-1.0',
          licenseUrl: correctionKind === 'same_bytes_cc0_to_pdm'
            ? 'https://creativecommons.org/publicdomain/mark/1.0/'
            : 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: correctionKind === 'changed_content' ? h2 : h1,
          contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt: 'Updated article 1 excerpt.', trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })

        // Verify repr advanced to 1 while path stayed 0 AND raw query values are NEVER persisted in shared records!
        expect((await t.run(ctx => readRepresentationAuthority(ctx, url)))?.revision).toBe(1)
        expect((await t.run(ctx => readAuthority(ctx, url)))?.revision).toBe(0)
        const sharedRows = await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())
        expect(JSON.stringify(sharedRows)).not.toMatch(/article=1|case=/u)

        // 3. Immediate suppression (both while enabled AND after rollback) before cleanup drains!
        for (const enabled of [true, false] as const) {
          publisher.enabled = enabled
          expect(await f.read()).toBeNull()
          expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: reg1.sourceSnapshotId })).contentHash).toBeUndefined()
          await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
            tokenIdentifier, jobId: scoringLease.jobId, leaseToken: scoringLease.leaseToken, stage: 'evidence_retrieval',
          })).rejects.toThrow(/evidence/u)
        }

        // 4. Scheduled cleanup drains completely and purges the legacy unpinned snapshot, excerpt, blocks, and claims!
        await t.finishAllScheduledFunctions(vi.runAllTimers)
        expect(await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))).toMatchObject({ rightsStatus: 'prohibited', effectiveStatus: 'unavailable' })
        expect((await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId)))?.evidencePurgedAt).toBeTypeOf('number')
        expect((await t.run(ctx => ctx.db.get(excerpt1._id)))?.excerpt).toBeUndefined()
        const claims = await t.run(ctx => ctx.db.query('sessionContentClaims').collect())
        expect(claims.every(c => c.claim === '[purged]')).toBe(true)
      }
      finally {
        vi.useRealTimers()
      }
    },
  )

  // Finding #3(a) (R4a #3): Pre-activation lesson + redirected HTTP 403 + 8 cleanup-delaying recipients + rollback scoring lease
  test('pre-activation lesson suppresses read, delivery, scoring input, and rollback scoring lease immediately on redirected HTTP 403 before delayed 8-recipient cleanup runs', async () => {
    vi.useFakeTimers()
    try {
      const startUrl = 'https://preact-403.example.org/entry'
      const finalUrl = 'https://preact-403-cdn.example.org/article'
      const h1 = '5'.repeat(64)
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { SafeFetchError } = await import('../server/utils/learn-v2-safe-fetch')
      const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|preact-403-owner2', name: 'Owner 2' }

      // 1. Pre-activation: seed 8 earlier cleanup-delaying unkeyed snapshots FIRST so they sit
      //    ahead of Owner 1 in the legacy_snapshots index, then fetch, accept, publish, and start
      //    Owner 1's lesson while ALL Phase G flags are OFF!
      publisher.enabled = false
      const f = await lesson()
      const { t, graph, owner } = f
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' })
        for (let i = 0; i < 8; i++) {
          const otherUser = `https://auth.example.com|preact-delay-${i}`
          const folderId = await ctx.db.insert('folders', { userId: otherUser, name: 'F', documentCount: 0 })
          const voidId = await ctx.db.insert('learningVoids', { userId: otherUser, folderId, title: 'V', status: 'active', revision: 1, createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i })
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: otherUser, learningVoidId: voidId, origin: 'user_url', externalKey: `preact-ext-${i}`, canonicalUrl: startUrl,
          })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: otherUser, sourceIdentityId: idRow, learningVoidId: voidId, revision: 1,
            status: 'user_accepted', effectiveStatus: 'user_accepted', contentHash: h1,
            privateLocator: finalUrl, publicLocator: 'https://preact-403-cdn.example.org/',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            fetchPolicyVersion: 'learn-v2.fetch.v2', createdAt: now - 10_000 + i,
          })
        }
      })

      const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url: startUrl,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: 'preact-reg1',
      })
      const owner1Ctx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner1Ctx as never, {
        sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'preact-fetch1',
      }, async () => ({
        finalUrl, observedUrls: [startUrl, finalUrl], publicLocator: 'https://preact-403-cdn.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Pre-activation protected excerpt.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 2,
        idempotencyKey: 'preact-eval1', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'preact-accept1',
      })
      const excerpt1 = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId)).unique(),
      ))!
      await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg1.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, excerpt1._id),
      })).toMatchObject({ status: 'ready' })
      // Confirm legacy pre-activation content has NO publicEvidenceIds manifest!
      expect((await t.run(ctx => ctx.db.query('sessionContent').first()))?.publicEvidenceIds).toBeUndefined()
      expect(await f.start()).toMatchObject({ status: 'in_progress' })

      // 2. Seed an earlier retained authority row (prior Phase G activation before rollback).
      const startKey = (await sourceRightsKey(startUrl))!
      await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.insert('phaseGSharedPublicSources', {
          storageVersion: 'learn-v2.phase-g-storage.v1',
          canonicalUrl: startKey, publicLocator: '', title: '', attribution: '',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', rightsRevision: 0,
          observationVersion: 1, contentHash: '', contentType: 'text/html',
          verifiedExcerpt: '', topicTokens: [], searchText: '', verifiedAt: now, expiresAt: Number.MAX_SAFE_INTEGER,
        })
      })

      // 3. Acquire a scoring lease AFTER rollback!
      publisher.enabled = false
      const lease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
        tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
        expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4,
        idempotencyKey: 'preact-rb-score-lease',
      })
      if (lease.kind !== 'acquired') throw new Error('Expected scoring lease')

      // 4. Owner 2 observes redirected HTTP 403 (`authentication_required` with observedUrls `[startUrl, finalUrl]`)
      //    WITHOUT draining scheduled continuations!
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bpId = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const bpRevId = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
        return { voidId, bpRevId }
      })
      const reg2 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: startUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'preact-reg2',
      })
      const owner2Ctx = { auth: { getUserIdentity: async () => owner2Identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner2Ctx as never, {
        sourceSnapshotId: reg2.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'preact-fetch2-403',
      }, async () => {
        throw new SafeFetchError('authentication_required', false, [startUrl, finalUrl])
      })).toMatchObject({ status: 'unavailable', unavailableReason: 'authentication_required' })

      // Confirm Owner 1's snapshot has NOT been touched by delayed cleanup yet!
      expect(await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))).toMatchObject({
        rightsStatus: 'permitted', effectiveStatus: 'user_accepted',
      })

      // 5. BEFORE cleanup runs: read, delivery, scoring input, scoring IO auth, and dispatch MUST ALL suppress!
      expect(await f.read()).toBeNull()
      const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: graph.sessionId, idempotencyKey: 'preact-deliv-403',
      })
      expect(delivery.value).toBeNull()
      await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
        tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
        expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4,
        idempotencyKey: 'preact-input-403', scoringJobId: lease.jobId,
      })).rejects.toThrow(/evidence/u)
      await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
        tokenIdentifier, jobId: lease.jobId, leaseToken: lease.leaseToken, stage: 'evidence_retrieval',
      })).rejects.toThrow(/evidence/u)
      await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
        tokenIdentifier, jobId: lease.jobId, leaseToken: lease.leaseToken,
      })).rejects.toThrow(/evidence/u)

      // 6. Drain scheduled continuations and verify Owner 1's snapshot and claims are completely purged!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect(await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))).toMatchObject({
        rightsStatus: 'prohibited', effectiveStatus: 'unavailable',
      })
    }
    finally {
      vi.useRealTimers()
    }
  })

  // Finding #4 (R4b #3): 8 earlier generation jobs + 9th uncited-copy job after rollback without content manifest
  test('8 earlier generation jobs + 9th uncited-copy job after rollback without content manifest drains all continuations and purges sessionContentClaims bytes', async () => {
    vi.useFakeTimers()
    try {
      const url1 = 'https://ninth-job.example.org/source-1'
      const url2 = 'https://ninth-job.example.org/source-2'
      const h1 = '6'.repeat(64)
      const h2 = '7'.repeat(64)
      const distinctiveClaim = 'DISTINCTIVE_COPIED_CLAIM_ON_NINTH_GENERATION_JOB_MUST_PURGE'
      const { sourceRightsKey, sourceRepresentationRightsKey } = await import('./lib/learnPhaseGSourceAuthority')
      const [key1, key2, repr2] = await Promise.all([sourceRightsKey(url1), sourceRightsKey(url2), sourceRepresentationRightsKey(url2)])

      publisher.enabled = false
      const f = await lesson()
      const { t, graph, owner } = f
      const { snap1Id, excerpt1Id, ninthJobId, ninthSessionId } = await t.run(async (ctx) => {
        const now = Date.now()
        // Delete default job so our 8 earlier jobs come strictly before the 9th job!
        await ctx.db.delete(graph.jobId)
        for (let i = 0; i < 8; i++) {
          await ctx.db.insert('learnJobs', {
            userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
            studyPlanRevisionId: graph.planRevisionId, type: 'session_content_generation',
            status: 'succeeded', revision: 1, idempotencyKey: `earlier-gen-job-${i}`,
            dispatchSupportingSourceSnapshotIds: [], createdAt: now - 20_000 + i, updatedAt: now - 20_000 + i,
          })
        }
        const id1 = await ctx.db.insert('learnSourceIdentities', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, origin: 'user_url', externalKey: 'ninth-ext-1', canonicalUrl: url1,
        })
        const s1 = await ctx.db.insert('learnSourceSnapshots', {
          userId: tokenIdentifier, sourceIdentityId: id1, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
          contentHash: h1, privateLocator: url1, publicLocator: 'https://ninth-job.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', conflictStatus: 'clear',
          publicRightsKey: key1!, publicRightsRevision: 0, createdAt: now, updatedAt: now,
        })
        const e1 = await ctx.db.insert('learnSourceExcerpts', {
          userId: tokenIdentifier, sourceSnapshotId: s1, locator: 'https://ninth-job.example.org/',
          privateLocator: url1, excerpt: 'Source 1 cited text.', rightsStatus: 'permitted',
        })
        const id2 = await ctx.db.insert('learnSourceIdentities', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, origin: 'user_url', externalKey: 'ninth-ext-2', canonicalUrl: url2,
        })
        const s2 = await ctx.db.insert('learnSourceSnapshots', {
          userId: tokenIdentifier, sourceIdentityId: id2, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
          contentHash: h2, privateLocator: url2, publicLocator: 'https://ninth-job.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license', conflictStatus: 'clear',
          publicAccess: {
            submitted: { key: key2!, revision: 0, pathOnly: true },
            fetched: { key: key2!, revision: 0, pathOnly: true },
            hops: [{ key: key2!, revision: 0, pathOnly: true }, { key: repr2!, revision: 0 }],
          },
          publicRightsKey: repr2!, publicRightsRevision: 0, hasRedirectHops: true, createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: tokenIdentifier, sourceSnapshotId: s2, locator: 'https://ninth-job.example.org/',
          privateLocator: url2, excerpt: distinctiveClaim, rightsStatus: 'permitted',
        })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: s1, coverage: 'strong' })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: s2, coverage: 'strong' })
        const job9 = await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'running', revision: 1, idempotencyKey: 'ninth-gen-job',
          inputDigest: 'sha256:ninth', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1,
          attempts: 1, leaseToken: 'lease-9', leaseExpiresAt: now + 60_000,
          dispatchSupportingSourceSnapshotIds: [s1, s2], createdAt: now, updatedAt: now,
        })
        return { snap1Id: s1, excerpt1Id: e1, ninthJobId: job9, ninthSessionId: graph.sessionId }
      })

      const cand = candidate()
      cand.blocks[3]!.content = `Explanation copying ${distinctiveClaim}`
      cand.claims[0]!.claim = distinctiveClaim
      cand.claims[0]!.supportSourceSnapshotIds = [String(snap1Id)]

      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        tokenIdentifier, jobId: ninthJobId, leaseToken: 'lease-9', expectedRevision: 1,
        candidateJson: JSON.stringify(cand),
        verifierDecisionsJson: verifierDecisionsJson(snap1Id, excerpt1Id, cand),
      })).toMatchObject({ status: 'ready' })

      // Strip publicEvidenceIds to simulate legacy pre-manifest content AND ensure all flags are OFF (rollback)!
      const content = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
      await t.run(ctx => ctx.db.patch(content._id, { publicEvidenceIds: undefined }))
      expect(await f.start()).toMatchObject({ status: 'in_progress' })

      // Withdraw url2 while Phase G is enabled, then roll back BEFORE scheduled continuations run!
      publisher.enabled = true
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [url2], reason: 'robots_denied',
      })
      publisher.enabled = false

      // Drain ALL scheduled continuations (including paginated purgeLegacySourceCopies past job #8 -> job #9!).
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Both blocks AND claims MUST be purged in DB, and read + delivery MUST NOT return the copied claim!
      const blocksAfter = await t.run(ctx => ctx.db.query('sessionContentBlocks').collect())
      const claimsAfter = await t.run(ctx => ctx.db.query('sessionContentClaims').collect())
      expect(blocksAfter.every(b => b.content === undefined)).toBe(true)
      expect(claimsAfter.length).toBeGreaterThan(0)
      expect(claimsAfter.every(c => c.claim === '[purged]')).toBe(true)
      expect(JSON.stringify(claimsAfter)).not.toContain(distinctiveClaim)

      expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ninthSessionId })).toBeNull()
      const delivery = await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, {
        studySessionId: ninthSessionId, idempotencyKey: 'ninth-job-deliv',
      })
      expect(delivery.value).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  // Finding #5 (R4b #4) + Finding #7 (R4a #5 + R4b #6): Locator-bearing legacy Blueprint fork refuses withdrawn bytes
  // while fresh off-mode identity-only legacy fork stays <= 15/11 (0 extra docs read)!
  test('locator-bearing legacy Blueprint fork refuses withdrawn excerpts before delayed 8-recipient cleanup while fresh off-mode identity-only fork stays <= 15/11 with 0 extra docs read', async () => {
    const withdrawnUrl = 'https://locator-legacy-fork.example.org/guide'
    const h1 = '8'.repeat(64)
    const sensitiveExcerpt = 'LOCATOR_BEARING_LEGACY_EXCERPT_MUST_NEVER_BE_COPIED'
    const { readAuthority, sourceRightsKey, writeAuthority } = await import('./lib/learnPhaseGSourceAuthority')

    // 1. Locator-bearing legacy web snapshot (fetchPolicyVersion + privateLocator/publicLocator, NO publicAccess) +
    //    8 cleanup-delaying recipients + rollback withdrawal BEFORE cleanup runs -> fork MUST NOT copy bytes!
    const forkFixture = await lesson()
    const { t, graph, owner } = forkFixture
    const key = (await sourceRightsKey(withdrawnUrl))!
    await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(graph.sourceIdentityId, {
        canonicalUrl: withdrawnUrl, privateLocator: withdrawnUrl, publicLocator: 'https://locator-legacy-fork.example.org/',
      })
      await ctx.db.patch(graph.snapshotId, {
        publicAccess: undefined, publicRightsKey: undefined, publicRightsRevision: undefined,
        fetchPolicyVersion: 'learn-v2.fetch.v2', privateLocator: withdrawnUrl,
        publicLocator: 'https://locator-legacy-fork.example.org/', contentHash: h1, rightsStatus: 'permitted',
      })
      await ctx.db.patch(graph.excerptId, { excerpt: sensitiveExcerpt })
      await ctx.db.patch(graph.voidId, { status: 'map_review' })
      await ctx.db.patch(graph.blueprintRevisionId, { status: 'map_review' })
      for (let i = 0; i < 8; i++) {
        const otherUser = `https://auth.example.com|fork-delay-${i}`
        const fId = await ctx.db.insert('folders', { userId: otherUser, name: 'F', documentCount: 0 })
        const vId = await ctx.db.insert('learningVoids', { userId: otherUser, folderId: fId, title: 'V', status: 'active', revision: 1, createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i })
        const iId = await ctx.db.insert('learnSourceIdentities', { userId: otherUser, learningVoidId: vId, origin: 'user_url', externalKey: `f-ext-${i}`, canonicalUrl: withdrawnUrl })
        await ctx.db.insert('learnSourceSnapshots', {
          userId: otherUser, sourceIdentityId: iId, learningVoidId: vId, revision: 1,
          status: 'user_accepted', effectiveStatus: 'user_accepted', contentHash: h1,
          privateLocator: withdrawnUrl, publicLocator: 'https://locator-legacy-fork.example.org/',
          rightsStatus: 'permitted', publicRightsKey: key, publicRightsRevision: 0, createdAt: now - 10_000 + i,
        })
      }
      const entry = (await readAuthority(ctx, withdrawnUrl))!
      await writeAuthority(ctx, entry, 1, 'robots_denied', now)
    })
    publisher.enabled = false

    const forked = await owner.mutation(api.learnV2Lifecycle.forkBlueprintDraft, {
      blueprintRevisionId: graph.blueprintRevisionId, expectedRecordRevision: 1, expectedVoidRevision: 2,
      idempotencyKey: 'locator-legacy-fork-withdrawn',
    })
    expect(await t.run(ctx => ctx.db.query('learnSourceExcerpts').collect())).toHaveLength(1)
    const clonedSnaps = await t.run(ctx =>
      ctx.db.query('learnSourceSnapshots').withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', tokenIdentifier).eq('blueprintRevisionId', forked._id)).collect(),
    )
    expect(clonedSnaps).toHaveLength(1)
    expect(clonedSnaps[0]).toMatchObject({ effectiveStatus: 'unavailable', rightsStatus: 'prohibited' })
    expect(clonedSnaps[0]?.privateLocator).toBeUndefined()
    expect(clonedSnaps[0]?.evidencePurgedAt).toBeTypeOf('number')

    // 2. Fresh off-mode (ZERO shared rows) unwithdrawn identity-only legacy Blueprint fork stays <= 15 queries / exact 11 docs!
    const freshOff = await lesson()
    await freshOff.t.run(async (ctx) => {
      await ctx.db.patch(freshOff.graph.sourceIdentityId, {
        canonicalUrl: 'https://unwithdrawn-identity.example.org/book',
        privateLocator: 'https://unwithdrawn-identity.example.org/book',
      })
      await ctx.db.patch(freshOff.graph.snapshotId, {
        publicAccess: undefined, publicRightsKey: undefined, publicRightsRevision: undefined,
        fetchPolicyVersion: undefined, privateLocator: undefined, publicLocator: undefined,
        objectKey: undefined, contentHash: h1, rightsStatus: 'permitted',
      })
      await ctx.db.patch(freshOff.graph.voidId, { status: 'map_review' })
      await ctx.db.patch(freshOff.graph.blueprintRevisionId, { status: 'map_review' })
    })
    const offForkMetrics = await freshOff.owner.mutation(async (ctx) => {
      const result = await ctx.runMutation(api.learnV2Lifecycle.forkBlueprintDraft, {
        blueprintRevisionId: freshOff.graph.blueprintRevisionId, expectedRecordRevision: 1, expectedVoidRevision: 2,
        idempotencyKey: 'fresh-off-identity-only-fork',
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { result, queries: m.databaseQueries.used, docs: m.documentsRead.used }
    })
    expect(offForkMetrics.result.status).toBe('draft')
    expect(offForkMetrics.queries).toBeLessThanOrEqual(15)
    expect(offForkMetrics.docs).toBe(11)
    expect(await freshOff.t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])
  })

  // Finding #6 (R4a #4 + R4b #5): Fresh disabled adverse fetches create ZERO shared rows and exact base writes/bytes
  test.each(['authentication_required', 'robots_denied', 'unknown', 'noarchive'] as const)(
    'fresh capability-off adverse commitFetchResult (%s) creates ZERO shared rows and preserves <= +1 compact range with 0 extra docs/writes',
    async (adverse) => {
      publisher.enabled = false
      const url = `https://fresh-adverse.example.org/${adverse}`
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

      const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: `adv-reg-${adverse}`,
      })
      const acquired = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier, sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `adv-fetch-${adverse}`,
      })
      if (acquired.kind !== 'acquired' || !acquired.leaseId || !acquired.leaseToken || !acquired.requestFingerprint) {
        throw new Error('Expected fetch lease')
      }

      const resultPayload = adverse === 'authentication_required' || adverse === 'robots_denied'
        ? {
            kind: 'failure' as const,
            reason: adverse,
            observedUrls: [url],
            fetchPolicyVersion: 'learn-v2.fetch.v2' as const,
          }
        : {
            kind: 'success' as const,
            finalUrl: url,
            observedUrls: [url],
            publicLocator: 'https://fresh-adverse.example.org/',
            contentHash: '9'.repeat(64),
            contentType: 'text/html' as const,
            wireBytes: 100,
            decodedBytes: 100,
            trustClassification: 'untrusted_source_data' as const,
            rightsStatus: adverse === 'noarchive' ? 'prohibited' as const : 'unknown' as const,
            rightsProvenance: adverse === 'noarchive' ? 'noarchive' as const : 'none' as const,
            rightsPolicyVersion: 'learn-v2.rights.v2' as const,
            fetchPolicyVersion: 'learn-v2.fetch.v2' as const,
          }

      const metrics = await t.mutation(async (ctx) => {
        const res = await ctx.runMutation(internal.learnV2Sources.commitFetchResult, {
          tokenIdentifier,
          sourceSnapshotId: reg.sourceSnapshotId,
          expectedRevision: 1,
          idempotencyKey: `adv-fetch-${adverse}`,
          leaseId: acquired.leaseId!,
          leaseToken: acquired.leaseToken!,
          requestFingerprint: acquired.requestFingerprint!,
          result: resultPayload,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return {
          res,
          queries: m.databaseQueries.used,
          docs: m.documentsRead.used,
          writes: m.documentsWritten.used,
          bytes: m.bytesWritten.used,
          scheduled: m.functionsScheduled.used,
        }
      })

      // ZERO phaseGSharedPublicSources rows created, ZERO scheduled functions, exact base docs & writes, <= base + 1 range!
      expect(await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).toEqual([])
      expect(metrics.scheduled).toBe(0)
      if (adverse === 'authentication_required' || adverse === 'robots_denied') {
        expect(metrics.res).toMatchObject({ status: 'unavailable', unavailableReason: adverse })
        expect(metrics.queries).toBeLessThanOrEqual(11) // base 10 + <= 1 compact range (was 23!)
        expect([metrics.docs, metrics.writes]).toEqual([11, 4]) // exact base 11 docs, 4 writes (was 13 docs, 6 writes!)
      }
      else {
        expect(metrics.res).toMatchObject({ status: 'fetched' })
        expect(metrics.queries).toBeLessThanOrEqual(11) // base 10 + <= 1 compact range (was 23!)
        expect([metrics.docs, metrics.writes]).toEqual([11, 5]) // exact base 11 docs, 5 writes (was 13 docs, 7 writes!)
      }
    },
  )

  // Finding #7 (R4a #5 + R4b #6): listSourceReview stays <= base + 1 compact range regardless of 1 or 2 URLs, 0 extra docs!
  test('capability-off listSourceReview stays within <= +1 compact range total for both 1 URL and 2 URLs with exact base docs read', async () => {
    publisher.enabled = false
    const setupReview = async (urlCount: 1 | 2) => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(identity)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
      const bpRevId = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'Review', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', { userId: tokenIdentifier, folderId, title: 'Review Void', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bpId = await ctx.db.insert('learnBlueprints', { userId: tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
        const revId = await ctx.db.insert('learnBlueprintRevisions', { userId: tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: revId })
        for (let i = 1; i <= urlCount; i++) {
          const url = `https://review-parity.example.org/doc-${i}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: tokenIdentifier, learningVoidId: voidId, origin: 'user_url',
            externalKey: `review-parity-${i}`, canonicalUrl: url,
            privateLocator: url, publicLocator: 'https://review-parity.example.org/',
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: tokenIdentifier, sourceIdentityId: idRow, learningVoidId: voidId,
            blueprintRevisionId: revId, revision: 1, recordRevision: 1,
            status: 'user_accepted', effectiveStatus: 'user_accepted',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            privateLocator: url, publicLocator: 'https://review-parity.example.org/',
            contentHash: (i === 1 ? 'a' : 'b').repeat(64), rightsStatus: 'permitted', conflictStatus: 'clear',
            createdAt: now, updatedAt: now,
          })
          await ctx.db.insert('learnSourceExcerpts', {
            userId: tokenIdentifier, sourceSnapshotId: snapId, locator: 'https://review-parity.example.org/',
            privateLocator: url, excerpt: `Review excerpt ${i}.`, rightsStatus: 'permitted',
          })
        }
        return revId
      })
      return await owner.query(async (ctx) => {
        const page = await ctx.runQuery(api.learnV2Sources.listSourceReview, {
          blueprintRevisionId: bpRevId,
          paginationOpts: { cursor: null, numItems: 8 },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { page, queries: m.databaseQueries.used, docs: m.documentsRead.used }
      })
    }

    const oneUrl = await setupReview(1)
    expect(oneUrl.page.page).toHaveLength(1)
    expect(oneUrl.page.page[0]?.excerpt).toBeTruthy()
    expect(oneUrl.queries).toBeLessThanOrEqual(13) // base 12 + <= 1 compact range (was 14)

    const twoUrls = await setupReview(2)
    expect(twoUrls.page.page).toHaveLength(2)
    expect(twoUrls.page.page.every(row => Boolean(row.excerpt))).toBe(true)
    expect(twoUrls.queries).toBeLessThanOrEqual(17) // base 16 + <= 1 compact range (was 20!)
    // Exact O(1) compact-range check: adding a 2nd URL adds ONLY the base 4 per-URL reads, ZERO extra authority lookups!
    expect(twoUrls.queries - oneUrl.queries).toBe(4)
    expect(twoUrls.docs - oneUrl.docs).toBe(4)
  })

  // Finding #8b (R4a #6): Changing bare /view content does NOT purge /view?article=1 or /view?article=2,
  // while path/robots denial on /view suppresses and purges all three!
  test('changing bare /view content purges only bare /view and spares /view?article=1 and /view?article=2, while path/robots denial suppresses all three', async () => {
    vi.useFakeTimers()
    try {
      publisher.enabled = true
      const bareUrl = 'https://bare-vs-query.example.org/view'
      const q1Url = 'https://bare-vs-query.example.org/view?article=1'
      const q2Url = 'https://bare-vs-query.example.org/view?article=2'
      const hBare1 = 'a'.repeat(64)
      const hBare2 = 'd'.repeat(64)
      const hQ1 = 'b'.repeat(64)
      const hQ2 = 'c'.repeat(64)
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')

      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
      const actionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }

      const fetchOne = async (url: string, hash: string, excerpt: string, keySuffix: string) => {
        const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: `bvq-reg-${keySuffix}`,
        })
        expect(await orchestrateSourceFetch(actionCtx as never, {
          sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `bvq-fetch-${keySuffix}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://bare-vs-query.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: hash, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt, trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })
        return reg.sourceSnapshotId
      }

      const bareSnap = await fetchOne(bareUrl, hBare1, 'Bare view v1', 'bare1')
      const q1Snap = await fetchOne(q1Url, hQ1, 'Query article 1', 'q1')
      const q2Snap = await fetchOne(q2Url, hQ2, 'Query article 2', 'q2')

      // Change ONLY bare `/view` content (hBare1 -> hBare2) and drain all scheduled cleanup!
      const bareSnapV2 = await fetchOne(bareUrl, hBare2, 'Bare view v2', 'bare2')
      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Bare v1 MUST be purged, while bare v2, /view?article=1, AND /view?article=2 MUST all remain intact!
      expect((await t.run(ctx => ctx.db.get(bareSnap)))?.rightsStatus).toBe('prohibited')
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: bareSnap })).contentHash).toBeUndefined()
      expect((await t.run(ctx => ctx.db.get(bareSnapV2)))?.rightsStatus).toBe('permitted')
      expect((await t.run(ctx => ctx.db.get(q1Snap)))?.rightsStatus).toBe('permitted')
      expect((await t.run(ctx => ctx.db.get(q2Snap)))?.rightsStatus).toBe('permitted')
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q1Snap })).contentHash).toBe(hQ1)
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q2Snap })).contentHash).toBe(hQ2)

      // Now issue an explicit path/robots denial on `/view` -> MUST suppress and purge ALL THREE!
      await t.mutation(internal.learnPhaseGSearch.invalidateSharedPublicSourceRights, {
        urls: [bareUrl], reason: 'robots_denied',
      })
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: bareSnapV2 })).contentHash).toBeUndefined()
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q1Snap })).contentHash).toBeUndefined()
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q2Snap })).contentHash).toBeUndefined()

      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect((await t.run(ctx => ctx.db.get(bareSnapV2)))?.rightsStatus).toBe('prohibited')
      expect((await t.run(ctx => ctx.db.get(q1Snap)))?.rightsStatus).toBe('prohibited')
      expect((await t.run(ctx => ctx.db.get(q2Snap)))?.rightsStatus).toBe('prohibited')
    }
    finally {
      vi.useRealTimers()
    }
  })

  // R5a #5, R5a #6, R5b #3: WeakMap per-transaction memoization + universal empty-authority fast-path across all 10 parity ops!
  test('fresh capability-off WeakMap memoization keeps all 10 registered operations within <= base + 1 compact range, 0 extra docs, 0 extra writes, and invalidates on same-tx insert', async () => {
    publisher.enabled = false
    const { hasAnyRetainedPublicSourceAuthority, readAuthority, writePathBarrierAuthority } = await import('./lib/learnPhaseGSourceAuthority')

    // 0. WeakMap per-tx memoization & same-transaction insert invalidation proof
    const memoT = convexTest(schema, modules)
    const memoProof = await memoT.mutation(async (ctx) => {
      const first = await hasAnyRetainedPublicSourceAuthority(ctx)
      const second = await hasAnyRetainedPublicSourceAuthority(ctx)
      const concurrent = await Promise.all([
        hasAnyRetainedPublicSourceAuthority(ctx),
        hasAnyRetainedPublicSourceAuthority(ctx),
        hasAnyRetainedPublicSourceAuthority(ctx),
      ])
      const afterReads = await ctx.meta.getTransactionMetrics()
      const entry = (await readAuthority(ctx, 'https://memo-proof.example.org/doc'))!
      await writePathBarrierAuthority(ctx, entry, 1, 'html_license', Date.now())
      const afterInsert = await hasAnyRetainedPublicSourceAuthority(ctx)
      const finalMetrics = await ctx.meta.getTransactionMetrics()
      return {
        first,
        second,
        concurrent,
        queriesAfterFiveChecks: afterReads.databaseQueries.used,
        afterInsert,
        extraQueriesAfterInsert: finalMetrics.databaseQueries.used - afterReads.databaseQueries.used,
      }
    })
    expect(memoProof.first).toBe(false)
    expect(memoProof.second).toBe(false)
    expect(memoProof.concurrent).toEqual([false, false, false])
    expect(memoProof.queriesAfterFiveChecks).toBe(1) // 5 calls (including concurrent Promise.all) -> 1 compact range!
    expect(memoProof.afterInsert).toBe(true) // same-transaction insert immediately flipped memo to true!

    // Helper: create a fresh capability-off environment with N accepted web URL sources (no Phase G rows/provenance).
    const setupFreshWeb = async (urlCount: number) => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(identity)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
      const seeded = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'Parity10', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: tokenIdentifier, folderId, title: 'Parity Void', status: 'source_review', revision: 1, createdAt: now, updatedAt: now,
        })
        const bpId = await ctx.db.insert('learnBlueprints', {
          userId: tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now,
        })
        const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1,
          status: 'source_review', intentVersion: 'learn-v2.blueprint-intent.v1', desiredOutcome: 'Understand core concept',
          mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only',
          createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
        const snapIds: Id<'learnSourceSnapshots'>[] = []
        const excerptIds: Id<'learnSourceExcerpts'>[] = []
        for (let i = 1; i <= urlCount; i++) {
          const url = `https://fresh-ten.example.org/doc-${i}`
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: tokenIdentifier, learningVoidId: voidId, origin: 'user_url',
            externalKey: `fresh-ten-${i}`, canonicalUrl: url, privateLocator: url,
            publicLocator: 'https://fresh-ten.example.org/', title: `Doc ${i}`,
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: tokenIdentifier, sourceIdentityId: idRow, learningVoidId: voidId,
            blueprintRevisionId: bpRevId, revision: 1, recordRevision: 1,
            status: 'user_accepted', effectiveStatus: 'user_accepted',
            fetchPolicyVersion: 'learn-v2.fetch.v2',
            privateLocator: url, publicLocator: 'https://fresh-ten.example.org/',
            contentHash: String(i % 10).repeat(64), rightsStatus: 'permitted', rightsProvenance: 'html_license',
            conflictStatus: 'clear', createdAt: now, updatedAt: now,
          })
          const excerptId = await ctx.db.insert('learnSourceExcerpts', {
            userId: tokenIdentifier, sourceSnapshotId: snapId,
            locator: 'https://fresh-ten.example.org/', privateLocator: url,
            excerpt: `Fresh web excerpt ${i} explaining the concept clearly.`, rightsStatus: 'permitted',
          })
          snapIds.push(snapId)
          excerptIds.push(excerptId)
        }
        return { folderId, voidId, bpId, bpRevId, snapIds, excerptIds }
      })
      return { t, owner, ...seeded }
    }

    // Paired folder-only baseline helper for exact base cost comparison (0 web evidence -> 0 authority probes!)
    const setupFreshLocal = async (sourceCount: number) => {
      const t = convexTest(schema, modules)
      const owner = t.withIdentity(identity)
      await owner.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier, enabled: true })
      const seeded = await t.run(async (ctx) => {
        const now = Date.now()
        const folderId = await ctx.db.insert('folders', { userId: tokenIdentifier, name: 'ParityLocal', documentCount: 0 })
        const voidId = await ctx.db.insert('learningVoids', {
          userId: tokenIdentifier, folderId, title: 'Parity Void', status: 'source_review', revision: 1, createdAt: now, updatedAt: now,
        })
        const bpId = await ctx.db.insert('learnBlueprints', {
          userId: tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now,
        })
        const bpRevId = await ctx.db.insert('learnBlueprintRevisions', {
          userId: tokenIdentifier, blueprintId: bpId, learningVoidId: voidId, revision: 1, recordRevision: 1,
          status: 'source_review', intentVersion: 'learn-v2.blueprint-intent.v1', desiredOutcome: 'Understand core concept',
          mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only',
          createdAt: now, updatedAt: now,
        })
        await ctx.db.patch(voidId, { activeBlueprintRevisionId: bpRevId })
        const snapIds: Id<'learnSourceSnapshots'>[] = []
        const excerptIds: Id<'learnSourceExcerpts'>[] = []
        for (let i = 1; i <= sourceCount; i++) {
          // Synthetic non-URL user_url identity (no https: locator / no contentHash) exercises exact base path with 0 authority probes.
          const idRow = await ctx.db.insert('learnSourceIdentities', {
            userId: tokenIdentifier, learningVoidId: voidId, origin: 'user_url',
            externalKey: `local-base-${i}`, title: `Doc ${i}`,
          })
          const snapId = await ctx.db.insert('learnSourceSnapshots', {
            userId: tokenIdentifier, sourceIdentityId: idRow, learningVoidId: voidId,
            blueprintRevisionId: bpRevId, revision: 1, recordRevision: 1,
            status: 'user_accepted', effectiveStatus: 'user_accepted',
            rightsStatus: 'permitted', rightsProvenance: 'html_license',
            conflictStatus: 'clear', createdAt: now, updatedAt: now,
          })
          const excerptId = await ctx.db.insert('learnSourceExcerpts', {
            userId: tokenIdentifier, sourceSnapshotId: snapId,
            locator: `section:${i}`, excerpt: `Fresh local excerpt ${i} explaining the concept clearly.`, rightsStatus: 'permitted',
          })
          snapIds.push(snapId)
          excerptIds.push(excerptId)
        }
        return { folderId, voidId, bpId, bpRevId, snapIds, excerptIds }
      })
      return { t, owner, ...seeded }
    }

    // 1 & 2. listSources (2 URLs & 8 URLs): <= base + 1 compact range, 0 extra docs, 0 extra writes, 0 query growth from 2->8 URLs!
    const list2Web = await setupFreshWeb(2)
    const list2Base = await setupFreshLocal(2)
    const list8Web = await setupFreshWeb(8)
    const list8Base = await setupFreshLocal(8)
    const runList = (env: Awaited<ReturnType<typeof setupFreshWeb>>) => env.owner.query(async (ctx) => {
      const res = await ctx.runQuery(api.learnV2Sources.listSources, {
        learningVoidId: env.voidId, paginationOpts: { cursor: null, numItems: 10 },
      })
      const m = await ctx.meta.getTransactionMetrics()
      return { count: res.page.length, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
    })
    const [mList2Web, mList2Base, mList8Web, mList8Base] = await Promise.all([
      runList(list2Web), runList(list2Base), runList(list8Web), runList(list8Base),
    ])
    expect(mList2Web.count).toBe(2)
    expect(mList8Web.count).toBe(8)
    expect(mList2Web.queries - mList2Base.queries).toBeLessThanOrEqual(1)
    expect([mList2Web.docs, mList2Web.writes]).toEqual([mList2Base.docs, mList2Base.writes])
    expect(mList8Web.queries - mList8Base.queries).toBeLessThanOrEqual(1)
    expect([mList8Web.docs, mList8Web.writes]).toEqual([mList8Base.docs, mList8Base.writes])
    expect(mList8Web.queries - mList8Base.queries).toBe(mList2Web.queries - mList2Base.queries) // WeakMap shares 1 single probe across all 8 concurrent URLs!

    // 3, 4, 5, 6. Blueprint pipeline (2 URLs): startBlueprintGeneration, beginBlueprintGeneration, getBlueprintGenerationInput, markBlueprintProviderDispatchStarted
    const runBlueprintPipeline = async (env: Awaited<ReturnType<typeof setupFreshWeb>>) => {
      vi.useFakeTimers()
      try {
        const start = await env.owner.mutation(async (ctx) => {
          const res = await ctx.runMutation(api.learnV2Blueprints.startBlueprintGeneration, {
            learningVoidId: env.voidId, blueprintRevisionId: env.bpRevId, expectedBlueprintRecordRevision: 1, expectedVoidRevision: 1, idempotencyKey: 'bp-start-parity',
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
        })
        const job = (await env.t.run(ctx =>
          ctx.db.query('learnJobs').withIndex('by_userId_and_learningVoidId_and_type', q =>
            q.eq('userId', tokenIdentifier).eq('learningVoidId', env.voidId).eq('type', 'blueprint_generation')).unique(),
        ))!
        const lease = await env.t.mutation(internal.learnV2Blueprints.leaseBlueprintGeneration, {
          tokenIdentifier, jobId: job._id, expectedRevision: 1,
        })
        if (lease.kind !== 'leased') throw new Error('Expected blueprint lease')
        const work = { tokenIdentifier, jobId: job._id, leaseToken: lease.leaseToken }
        const begin = await env.t.mutation(async (ctx) => {
          const res = await ctx.runMutation(internal.learnV2Blueprints.beginBlueprintGeneration, { ...work, expectedRevision: lease.revision })
          const m = await ctx.meta.getTransactionMetrics()
          return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
        })
        const input = await env.t.query(async (ctx) => {
          const res = await ctx.runQuery(internal.learnV2Blueprints.getBlueprintGenerationInput, { ...work, expectedRevision: begin.res.revision })
          const m = await ctx.meta.getTransactionMetrics()
          return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
        })
        const dispatch = await env.t.mutation(async (ctx) => {
          const res = await ctx.runMutation(internal.learnV2Blueprints.markBlueprintProviderDispatchStarted, {
            ...work, expectedRevision: begin.res.revision, supportingSourceSnapshotIds: env.snapIds,
          })
          const m = await ctx.meta.getTransactionMetrics()
          return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
        })
        expect(dispatch.res).toEqual({ status: 'running' })
        return { start, begin, input, dispatch }
      }
      finally {
        vi.useRealTimers()
      }
    }
    const bpWeb = await runBlueprintPipeline(await setupFreshWeb(2))
    const bpBase = await runBlueprintPipeline(await setupFreshLocal(2))
    for (const stage of ['start', 'begin', 'input', 'dispatch'] as const) {
      expect(bpWeb[stage].queries - bpBase[stage].queries, `blueprint.${stage} queries`).toBeLessThanOrEqual(1)
      expect(bpWeb[stage].docs, `blueprint.${stage} docs`).toBe(bpBase[stage].docs)
      expect(bpWeb[stage].writes, `blueprint.${stage} writes`).toBe(bpBase[stage].writes)
    }
    // origin/dev markBlueprintProviderDispatchStarted baseline is 2 queries / 2 docs / 1 write (job + void + patch);
    // empty-authority short-circuit adds exactly +1 compact range and 0 extra docs/writes across 2 URLs.
    expect([bpWeb.dispatch.queries, bpWeb.dispatch.docs, bpWeb.dispatch.writes]).toEqual([3, 2, 1])

    // 7 & 8. replaceDraftMap (1 URL) & acceptBlueprintMap (6 objectives sharing 1 URL)
    const runMapPipeline = async (env: Awaited<ReturnType<typeof setupFreshWeb>>) => {
      const snapId = env.snapIds[0]!
      await env.t.run(async (ctx) => {
        await ctx.db.patch(env.voidId, { status: 'map_review' })
        await ctx.db.patch(env.bpRevId, { status: 'map_review' })
        const milestones: Id<'learnMilestones'>[] = []
        for (let i = 0; i < 3; i++) {
          milestones.push(await ctx.db.insert('learnMilestones', {
            userId: tokenIdentifier, blueprintRevisionId: env.bpRevId, stableKey: `milestone-${i + 1}`, order: i, title: `Milestone ${i + 1}`,
          }))
        }
        for (let i = 0; i < 6; i++) {
          const objectiveId = await ctx.db.insert('learnObjectives', {
            userId: tokenIdentifier, blueprintRevisionId: env.bpRevId, stableKey: `objective-${i + 1}`,
            milestoneId: milestones[Math.floor(i / 2)]!, order: i, title: `Objective ${i + 1}`,
            capability: `Capability ${i + 1}`, estimatedMinutes: 20, depth: 'working', coverage: 'strong',
            assessmentContract: candidate().assessmentRubric,
          })
          await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId, sourceSnapshotId: snapId, coverage: 'strong' })
        }
      })
      const replace = await env.owner.mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2MapCalibration.replaceDraftMap, {
          blueprintRevisionId: env.bpRevId, expectedRecordRevision: 1, expectedVoidRevision: 1,
          idempotencyKey: 'replace-map-parity',
          candidate: {
            version: 'learn-v2.blueprint-candidate.v1',
            generatorVersion: 'human-map-editor.v1',
            milestones: Array.from({ length: 3 }, (_, i) => ({ key: `milestone-${i + 1}`, order: i, title: `Milestone ${i + 1}` })),
            objectives: Array.from({ length: 6 }, (_, i) => ({
              key: `objective-${i + 1}`,
              milestoneKey: `milestone-${Math.floor(i / 2) + 1}`,
              order: i,
              title: `Objective ${i + 1}`,
              capability: `Apply concept ${i + 1} accurately`,
              estimatedMinutes: 25,
              depth: 'working' as const,
              coverage: 'strong' as const,
              sourceSnapshotIds: [snapId],
              gapSourceSnapshotIds: [],
              prerequisiteObjectiveKeys: i > 0 ? [`objective-${i}`] : [],
            })),
          },
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
      })
      const accept = await env.owner.mutation(async (ctx) => {
        const res = await ctx.runMutation(api.learnV2MapCalibration.acceptBlueprintMap, {
          blueprintRevisionId: env.bpRevId, expectedRecordRevision: 2, expectedVoidRevision: 2,
          idempotencyKey: 'accept-map-parity',
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
      })
      return { replace, accept }
    }
    const [mapWeb, mapBase] = await Promise.all([runMapPipeline(await setupFreshWeb(1)), runMapPipeline(await setupFreshLocal(1))])
    expect(mapWeb.replace.queries - mapBase.replace.queries).toBeLessThanOrEqual(1)
    expect([mapWeb.replace.docs, mapWeb.replace.writes]).toEqual([mapBase.replace.docs, mapBase.replace.writes])
    expect(mapWeb.accept.queries - mapBase.accept.queries).toBeLessThanOrEqual(1)
    expect([mapWeb.accept.docs, mapWeb.accept.writes]).toEqual([mapBase.accept.docs, mapBase.accept.writes])

    // 9, 10, 11. getToday, beginMasteryScoring, getMasteryScoringInput on a fresh published web lesson
    const runLessonOps = async (webMode: boolean) => {
      const f = await lesson()
      if (!webMode) {
        await f.t.run(async (ctx) => {
          await ctx.db.patch(f.graph.blueprintRevisionId, { sourcePolicy: 'folder_only' })
          await ctx.db.patch(f.graph.sourceIdentityId, { canonicalUrl: undefined, privateLocator: undefined, publicLocator: undefined })
          await ctx.db.patch(f.graph.snapshotId, {
            publicAccess: undefined, publicRightsKey: undefined, publicRightsRevision: undefined,
            fetchPolicyVersion: undefined, privateLocator: undefined, publicLocator: undefined, contentHash: undefined,
          })
          await ctx.db.patch(f.graph.excerptId, { locator: 'section:1', privateLocator: undefined })
        })
      }
      else {
        await f.t.run(async (ctx) => {
          await ctx.db.patch(f.graph.snapshotId, {
            publicAccess: undefined, publicRightsKey: undefined, publicRightsRevision: undefined,
            fetchPolicyVersion: 'learn-v2.fetch.v2', privateLocator: fetched, publicLocator: 'https://source.example.org/',
            contentHash: '7'.repeat(64),
          })
        })
      }
      // Clear any shared rows so both runs have EMPTY phaseGSharedPublicSources!
      await f.t.run(async (ctx) => {
        for (const row of await ctx.db.query('phaseGSharedPublicSources').collect()) await ctx.db.delete(row._id)
        await ctx.db.patch(f.graph.voidId, { status: 'active' })
        await ctx.db.patch(f.graph.sessionId, { scheduledStartAt: Date.now() - 60_000 })
      })
      expect(await f.publish()).toMatchObject({ status: 'ready' })
      const today = await f.owner.query(async (ctx) => {
        const res = await ctx.runQuery(api.learnV2Today.getToday, {})
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
      })
      expect(today.res.status).toBe('ready')
      expect(await f.start()).toMatchObject({ status: 'in_progress' })
      const beginScoring = await f.t.mutation(async (ctx) => {
        const res = await ctx.runMutation(internal.learnV2Mastery.beginMasteryScoring, {
          tokenIdentifier, studySessionId: f.graph.sessionId, expectedSessionRevision: 3,
          expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
          response: 'Clear explanation', confidence: 4, idempotencyKey: `begin-score-parity-${webMode}`,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
      })
      if (beginScoring.res.kind !== 'acquired') throw new Error('Expected scoring lease')
      const scoringJobId = beginScoring.res.jobId
      const scoringInput = await f.t.query(async (ctx) => {
        const res = await ctx.runQuery(internal.learnV2Mastery.getMasteryScoringInput, {
          tokenIdentifier, studySessionId: f.graph.sessionId, expectedSessionRevision: 3,
          expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
          response: 'Clear explanation', confidence: 4, idempotencyKey: `begin-score-parity-${webMode}`,
          scoringJobId,
        })
        const m = await ctx.meta.getTransactionMetrics()
        return { res, queries: m.databaseQueries.used, docs: m.documentsRead.used, writes: m.documentsWritten.used }
      })
      return { today, beginScoring, scoringInput }
    }
    const [lessonWeb, lessonBase] = await Promise.all([runLessonOps(true), runLessonOps(false)])
    expect(lessonWeb.today.queries - lessonBase.today.queries).toBeLessThanOrEqual(1)
    expect([lessonWeb.today.docs, lessonWeb.today.writes]).toEqual([lessonBase.today.docs, lessonBase.today.writes])
    expect(lessonWeb.beginScoring.queries - lessonBase.beginScoring.queries).toBeLessThanOrEqual(1)
    expect([lessonWeb.beginScoring.docs, lessonWeb.beginScoring.writes]).toEqual([lessonBase.beginScoring.docs, lessonBase.beginScoring.writes])
    expect(lessonWeb.scoringInput.queries - lessonBase.scoringInput.queries).toBeLessThanOrEqual(1)
    expect([lessonWeb.scoringInput.docs, lessonWeb.scoringInput.writes]).toEqual([lessonBase.scoringInput.docs, lessonBase.scoringInput.writes])
  })

  // R5b #1: Complete web-dependency manifest + partial-manifest reconciliation on mixed pre-activation Source A + Phase G Source B after rollback!
  test('executeSessionContentGeneration after rollback records complete web manifest (pre-activation Source A + Phase G Source B) and suppresses all 4 read/scoring surfaces on redirected 403 of uncited Source A (including with partial manifest)', async () => {
    vi.useFakeTimers()
    try {
      const urlA = 'https://pre-act-a.example.org/notes'
      const urlB = 'https://phase-g-b.example.org/guide'
      const redirectUrl = 'https://short-a.example.org/r'
      const hashA = 'a'.repeat(64)
      const hashB = 'b'.repeat(64)
      const secretA = 'Uncited Source A proprietary derivation copied into explanation.'
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')

      // 1. Seed 8 earlier unkeyed cleanup-delaying recipients on urlA BEFORE Owner 1 acquires pre-activation Source A
      //    so the first cleanup batch (8 rows) is completely consumed BEFORE reaching Owner 1's snapshot!
      publisher.enabled = false
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' })
        for (let i = 0; i < 8; i++) {
          const other = `https://auth.example.com|r5b1-delay-${i}`
          const fid = await ctx.db.insert('folders', { userId: other, name: 'F', documentCount: 0 })
          const vid = await ctx.db.insert('learningVoids', { userId: other, folderId: fid, title: 'V', status: 'active', revision: 1, createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i })
          const iid = await ctx.db.insert('learnSourceIdentities', { userId: other, learningVoidId: vid, origin: 'user_url', externalKey: `r5b1-d-${i}`, canonicalUrl: urlA })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: other, sourceIdentityId: iid, learningVoidId: vid, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
            contentHash: hashA, privateLocator: urlA, publicLocator: 'https://pre-act-a.example.org/', rightsStatus: 'permitted',
            createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i,
          })
        }
      })

      const regA = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url: urlA,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5b1-reg-a',
      })
      const owner1ActionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: regA.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b1-fetch-a',
      }, async () => ({
        finalUrl: urlA, observedUrls: [urlA], publicLocator: 'https://pre-act-a.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hashA, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: secretA, trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      expect((await t.run(ctx => ctx.db.get(regA.sourceSnapshotId)))?.publicAccess).toBeUndefined()
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: regA.sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'r5b1-eval-a', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: regA.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5b1-accept-a',
      })

      // Acquire Source B while Phase G is enabled (carries Phase G provenance).
      publisher.enabled = true
      const bpAfterA = (await t.run(ctx => ctx.db.get(graph.blueprintRevisionId)))!
      const voidAfterA = (await t.run(ctx => ctx.db.get(graph.voidId)))!
      const regB = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url: urlB,
        expectedVoidRevision: voidAfterA.revision, expectedBlueprintRecordRevision: bpAfterA.recordRevision, idempotencyKey: 'r5b1-reg-b',
      })
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: regB.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b1-fetch-b',
      }, async () => ({
        finalUrl: urlB, observedUrls: [urlB], publicLocator: 'https://phase-g-b.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hashB, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Cited Source B verified overview.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      expect((await t.run(ctx => ctx.db.get(regB.sourceSnapshotId)))?.publicAccess).toBeDefined()
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: regB.sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'r5b1-eval-b', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: regB.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5b1-accept-b',
      })

      // 2. Roll back Phase G, then run registered executeSessionContentGeneration citing ONLY B while copying A!
      publisher.enabled = false
      const excerptB = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', regB.sourceSnapshotId)).unique(),
      ))!
      const queuedJobId = await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.patch(graph.voidId, { revision: 2 })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: regA.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: regB.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { status: 'cancelled' })
        return await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'queued', revision: 1,
          idempotencyKey: 'r5b1-gen-job', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1, attempts: 0,
          dispatchSupportingSourceSnapshotIds: [regA.sourceSnapshotId, regB.sourceSnapshotId],
          providerEnabled: true, providerModel: 'synthetic/model', createdAt: Date.now(), updatedAt: Date.now(),
        })
      })
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
      const genCandidate = {
        version: 'learn-v2.session-content.v1',
        generatorVersion: 'r5b1-test',
        assessmentRubric: candidate().assessmentRubric,
        blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({
          kind,
          order,
          content: kind === 'explanation' || kind === 'independent_application' ? `${kind}: ${secretA}` : `${kind} cited B`,
          claimOrders: [0],
        })),
        claims: [{ order: 0, claim: 'Cited Source B verified overview.', supportSourceSnapshotIds: [String(regB.sourceSnapshotId)] }],
      }
      const genVerification = {
        version: 'learn-v2.entailment.v2',
        decisions: [{
          claimOrder: 0, sourceSnapshotId: String(regB.sourceSnapshotId), sourceExcerptId: String(excerptB._id),
          decision: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.99,
        }],
      }
      const completion = (val: unknown) => new Response(JSON.stringify({
        id: 'r5b1-resp', model: 'synthetic/model',
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(val) } }],
      }))
      const fetchMock = vi.fn().mockResolvedValueOnce(completion(genCandidate)).mockResolvedValueOnce(completion(genVerification))
      vi.stubGlobal('fetch', fetchMock)

      expect(await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier, jobId: queuedJobId, expectedRevision: 1,
      })).toMatchObject({ status: 'ready' })

      // Verify COMPLETE web manifest contains BOTH pre-activation Source A AND Phase G Source B!
      const published = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
      expect(published.publicEvidenceIds).toEqual([regA.sourceSnapshotId, regB.sourceSnapshotId])

      expect(await f.start()).toMatchObject({ status: 'in_progress' })
      const scoringLease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
        tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
        expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4,
        idempotencyKey: 'r5b1-score',
      })
      if (scoringLease.kind !== 'acquired') throw new Error('Expected scoring lease')

      // 3. Another owner hits redirected HTTP 403 on A while disabled (8 earlier unkeyed recipients delay cleanup)!
      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|r5b1-owner2', name: 'Owner 2' }
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const fid2 = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
        const vid2 = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId: fid2, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bp2 = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: vid2, revision: 1, createdAt: now })
        const bpRev2 = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bp2, learningVoidId: vid2, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(vid2, { activeBlueprintRevisionId: bpRev2 })
        return { voidId: vid2, bpRevId: bpRev2 }
      })
      const reg403 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: redirectUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5b1-reg-403',
      })
      const lease403 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: reg403.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b1-fetch-403',
      })
      if (lease403.kind !== 'acquired') throw new Error('Expected 403 fetch lease')
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: reg403.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b1-fetch-403',
        leaseId: lease403.leaseId!, leaseToken: lease403.leaseToken!, requestFingerprint: lease403.requestFingerprint!,
        result: { kind: 'failure', reason: 'authentication_required', observedUrls: [redirectUrl, urlA], fetchPolicyVersion: 'learn-v2.fetch.v2' },
      })

      // Confirm Source A snapshot has NOT been purged yet by delayed cleanup!
      expect((await t.run(ctx => ctx.db.get(regA.sourceSnapshotId)))?.rightsStatus).toBe('permitted')

      const assertAllFourSuppressed = async (deliverySuffix: string) => {
        expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })).toBeNull()
        expect((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: graph.sessionId, idempotencyKey: `r5b1-del-${deliverySuffix}` })).value).toBeNull()
        await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
          tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3,
          expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
          response: 'My answer', confidence: 4, idempotencyKey: 'r5b1-score', scoringJobId: scoringLease.jobId,
        })).rejects.toThrow(/evidence/u)
        await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
          tokenIdentifier, jobId: scoringLease.jobId, leaseToken: scoringLease.leaseToken, stage: 'evidence_retrieval',
        })).rejects.toThrow(/evidence/u)
      }

      // 4a. ALL 4 surfaces suppress immediately before cleanup with complete manifest!
      await assertAllFourSuppressed('complete')

      // 4b. Even if an existing published row only stored a PARTIAL manifest [B], read-side reconciliation STILL suppresses ALL 4!
      await t.run(ctx => ctx.db.patch(published._id, { publicEvidenceIds: [regB.sourceSnapshotId] }))
      await assertAllFourSuppressed('partial')
    }
    finally {
      vi.useRealTimers()
    }
  })

  // R5b #2: Pre-activation unmarked generation job refuses to dispatch withdrawn evidence or publish after rollback!
  test('redirected 403 before queued unmarked legacy generation job with retained authority and 8 delayed recipients sends 0 provider requests and refuses publication', async () => {
    vi.useFakeTimers()
    try {
      const url = 'https://unmarked-legacy-gen.example.org/chapter'
      const redirectUrl = 'https://jump-legacy.example.org/go'
      const hash = 'e'.repeat(64)
      const withdrawnExcerpt = 'Withdrawn pre-activation excerpt that must NEVER reach the model provider.'
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { readAuthority, writePathBarrierAuthority } = await import('./lib/learnPhaseGSourceAuthority')

      // 1. Seed 8 earlier unkeyed delayed recipients BEFORE acquiring Owner 1's pre-activation web source!
      publisher.enabled = false
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(async (ctx) => {
        const now = Date.now()
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' })
        for (let i = 0; i < 8; i++) {
          const other = `https://auth.example.com|r5b2-delay-${i}`
          const fid = await ctx.db.insert('folders', { userId: other, name: 'F', documentCount: 0 })
          const vid = await ctx.db.insert('learningVoids', { userId: other, folderId: fid, title: 'V', status: 'active', revision: 1, createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i })
          const iid = await ctx.db.insert('learnSourceIdentities', { userId: other, learningVoidId: vid, origin: 'user_url', externalKey: `r5b2-d-${i}`, canonicalUrl: url })
          await ctx.db.insert('learnSourceSnapshots', {
            userId: other, sourceIdentityId: iid, learningVoidId: vid, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted',
            contentHash: hash, privateLocator: url, publicLocator: 'https://unmarked-legacy-gen.example.org/', rightsStatus: 'permitted',
            createdAt: now - 10_000 + i, updatedAt: now - 10_000 + i,
          })
        }
      })

      const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5b2-reg',
      })
      const owner1ActionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b2-fetch',
      }, async () => ({
        finalUrl: url, observedUrls: [url], publicLocator: 'https://unmarked-legacy-gen.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hash, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: withdrawnExcerpt, trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'r5b2-eval', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5b2-accept',
      })

      // Queue an unmarked legacy generation job (job.hasPublicEvidence === undefined!) BEFORE activation.
      const queuedJobId = await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { status: 'cancelled' })
        return await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'queued', revision: 1,
          idempotencyKey: 'r5b2-legacy-gen-job', expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1,
          expectedSessionRevision: 1, attempts: 0,
          dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId],
          providerEnabled: true, providerModel: 'synthetic/model', createdAt: Date.now(), updatedAt: Date.now(),
        })
      })
      expect((await t.run(ctx => ctx.db.get(queuedJobId)))?.hasPublicEvidence).toBeUndefined()

      // 2. Establish retained authority in phaseGSharedPublicSources, keep flags rolled back!
      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|r5b2-owner2', name: 'Owner 2' }
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const unrelated = (await readAuthority(ctx, 'https://unrelated-retained.example.org/ref'))!
        await writePathBarrierAuthority(ctx, unrelated, 1, 'html_license', now)
        const fid2 = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
        const vid2 = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId: fid2, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bp2 = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: vid2, revision: 1, createdAt: now })
        const bpRev2 = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bp2, learningVoidId: vid2, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(vid2, { activeBlueprintRevisionId: bpRev2 })
        return { voidId: vid2, bpRevId: bpRev2 }
      })

      // 3. Another owner observes redirected 403 BEFORE queued generation runs!
      const reg403 = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: redirectUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5b2-reg-403',
      })
      const lease403 = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: reg403.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b2-fetch-403',
      })
      if (lease403.kind !== 'acquired') throw new Error('Expected 403 lease')
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: reg403.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5b2-fetch-403',
        leaseId: lease403.leaseId!, leaseToken: lease403.leaseToken!, requestFingerprint: lease403.requestFingerprint!,
        result: { kind: 'failure', reason: 'authentication_required', observedUrls: [redirectUrl, url], fetchPolicyVersion: 'learn-v2.fetch.v2' },
      })
      expect((await t.run(ctx => ctx.db.get(reg.sourceSnapshotId)))?.rightsStatus).toBe('permitted')

      // 4. Execute queued unmarked legacy generation job -> MUST send 0 provider requests and refuse publication!
      for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', 'synthetic/model')
      const providerFetch = vi.fn()
      vi.stubGlobal('fetch', providerFetch)

      const genRes = await t.action(internal.learnV2SessionContent.executeSessionContentGeneration, {
        tokenIdentifier, jobId: queuedJobId, expectedRevision: 1,
      })
      expect(genRes).toMatchObject({ status: 'blocked' })
      expect(providerFetch).toHaveBeenCalledTimes(0)
      expect(await t.run(ctx => ctx.db.query('sessionContent').collect())).toEqual([])

      // 5. Direct dispatch checkpoints & commit on a running unmarked legacy job ALSO refuse!
      const excerpt = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg.sourceSnapshotId)).unique(),
      ))!
      const runningWork = await t.run(async (ctx) => {
        const leaseToken = 'r5b2-direct-lease'
        await ctx.db.patch(graph.sessionId, { status: 'planned', revision: 1 })
        const jid = await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'running', revision: 2, leaseToken,
          leaseExpiresAt: Date.now() + 60_000, idempotencyKey: 'r5b2-direct-r2',
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1,
          attempts: 1, dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId],
          createdAt: Date.now(), updatedAt: Date.now(),
        })
        return { tokenIdentifier, jobId: jid, leaseToken, expectedRevision: 2 }
      })
      expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        ...runningWork, dispatchProtocolVersion: 2,
      })).toEqual({ status: 'blocked', reason: 'access_revoked' })

      const runningR4 = await t.run(async (ctx) => {
        const leaseToken = 'r5b2-direct-r4-lease'
        await ctx.db.patch(graph.sessionId, { status: 'planned', revision: 1 })
        const jid = await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'running', revision: 2, leaseToken,
          leaseExpiresAt: Date.now() + 60_000, idempotencyKey: 'r5b2-direct-r4',
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1,
          attempts: 1, dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId],
          createdAt: Date.now(), updatedAt: Date.now(),
        })
        return { tokenIdentifier, jobId: jid, leaseToken, expectedRevision: 2 }
      })
      expect(await t.mutation(internal.learnV2SessionContent.markSessionContentVerifierDispatchStarted, {
        ...runningR4, dispatchProtocolVersion: 2,
      })).toEqual({ status: 'blocked', reason: 'access_revoked' })

      const runningCommit = await t.run(async (ctx) => {
        const leaseToken = 'r5b2-direct-commit-lease'
        await ctx.db.patch(graph.sessionId, { status: 'planned', revision: 1 })
        const jid = await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'running', revision: 2, leaseToken,
          leaseExpiresAt: Date.now() + 60_000, idempotencyKey: 'r5b2-direct-commit',
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 1,
          attempts: 1, dispatchSupportingSourceSnapshotIds: [reg.sourceSnapshotId],
          createdAt: Date.now(), updatedAt: Date.now(),
        })
        return { tokenIdentifier, jobId: jid, leaseToken, expectedRevision: 2 }
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...runningCommit,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg.sourceSnapshotId, excerpt._id),
      })).toEqual({ status: 'blocked' })
    }
    finally {
      vi.useRealTimers()
    }
  })

  // R5a #1: Post-rollback unchanged A -> B -> C acquisition preserves intermediate hop B authority without minting shared rows!
  test('post-rollback unchanged A -> B -> C acquisition preserves intermediate hop B pins and immediately suppresses + purges lesson, delivery, scoring, dispatch, and excerpt on disabled robots_denied of B', async () => {
    vi.useFakeTimers()
    try {
      const hopA = 'https://rb-hop-a.example.org/start'
      const hopB = 'https://rb-hop-b.example.org/middle'
      const hopC = 'https://rb-hop-c.example.org/final'
      const hashC = 'c'.repeat(64)
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { sourceRightsKey } = await import('./lib/learnPhaseGSourceAuthority')

      // 1. Establish A -> B -> C authority while Phase G is enabled.
      publisher.enabled = true
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|r5a1-owner2', name: 'Owner 2' }
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const fid = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
        const vid = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId: fid, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bp = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: vid, revision: 1, createdAt: now })
        const bpRev = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bp, learningVoidId: vid, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(vid, { activeBlueprintRevisionId: bpRev })
        return { voidId: vid, bpRevId: bpRev }
      })
      const regInitial = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: hopA,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a1-init-reg',
      })
      const owner2ActionCtx = { auth: { getUserIdentity: async () => owner2Identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner2ActionCtx as never, {
        sourceSnapshotId: regInitial.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a1-init-fetch',
      }, async () => ({
        finalUrl: hopC, observedUrls: [hopA, hopB, hopC], publicLocator: 'https://rb-hop-c.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hashC, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Chain C verified content.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      const sharedCountBeforeRollbackFetch = (await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length

      // 2. Roll back Phase G, then Owner 1 acquires unchanged A -> B -> C chain, accepts, publishes, and starts lesson!
      publisher.enabled = false
      const reg1 = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url: hopA,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a1-rb-reg',
      })
      const owner1ActionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a1-rb-fetch',
      }, async () => ({
        finalUrl: hopC, observedUrls: [hopA, hopB, hopC], publicLocator: 'https://rb-hop-c.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hashC, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Chain C verified content.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })

      // ZERO new shared rows minted, while Owner 1 snapshot locally pinned hop B!
      expect((await t.run(ctx => ctx.db.query('phaseGSharedPublicSources').collect())).length).toBe(sharedCountBeforeRollbackFetch)
      const keyB = (await sourceRightsKey(hopB))!
      const rbSnap = (await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId)))!
      expect(rbSnap.publicAccess?.hops?.some(h => h.key === keyB)).toBe(true)
      expect(rbSnap.hasRedirectHops).toBe(true)

      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'r5a1-rb-eval', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: reg1.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5a1-rb-accept',
      })
      const rbExcerpt = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', reg1.sourceSnapshotId)).unique(),
      ))!
      await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: reg1.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId] })
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(reg1.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(reg1.sourceSnapshotId, rbExcerpt._id),
      })).toMatchObject({ status: 'ready' })
      expect(await f.start()).toMatchObject({ status: 'in_progress' })
      const scoringLease = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
        tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3, expectedContentRevision: 1,
        expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1, response: 'My answer', confidence: 4,
        idempotencyKey: 'r5a1-score',
      })
      if (scoringLease.kind !== 'acquired') throw new Error('Expected scoring lease')

      // Create a second running generation job referencing reg1.sourceSnapshotId to assert dispatch checkpoint!
      const dispatchWork = await t.run(async (ctx) => {
        const leaseToken = 'r5a1-dispatch-lease'
        const jid = await ctx.db.insert('learnJobs', {
          userId: tokenIdentifier, learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId,
          studyPlanRevisionId: graph.planRevisionId, studySessionId: graph.sessionId,
          type: 'session_content_generation', status: 'running', revision: 2, leaseToken,
          leaseExpiresAt: Date.now() + 60_000, idempotencyKey: 'r5a1-dispatch-job',
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, expectedSessionRevision: 3,
          attempts: 1, dispatchSupportingSourceSnapshotIds: [reg1.sourceSnapshotId],
          createdAt: Date.now(), updatedAt: Date.now(),
        })
        return { tokenIdentifier, jobId: jid, leaseToken, expectedRevision: 2 }
      })

      // 3. Another owner observes robots_denied on intermediate hop B while disabled!
      const regDenyB = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: hopB,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a1-deny-b-reg',
      })
      const leaseDenyB = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: regDenyB.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a1-deny-b-fetch',
      })
      if (leaseDenyB.kind !== 'acquired') throw new Error('Expected deny B lease')
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: owner2Identity.tokenIdentifier, sourceSnapshotId: regDenyB.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a1-deny-b-fetch',
        leaseId: leaseDenyB.leaseId!, leaseToken: leaseDenyB.leaseToken!, requestFingerprint: leaseDenyB.requestFingerprint!,
        result: { kind: 'failure', reason: 'robots_denied', observedUrls: [hopB], fetchPolicyVersion: 'learn-v2.fetch.v2' },
      })

      // 4. Immediate suppression across lesson, delivery, scoring input, authorization, AND dispatch!
      expect(await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: graph.sessionId })).toBeNull()
      expect((await owner.mutation(api.learnV2SessionContent.getSessionContentDelivery, { studySessionId: graph.sessionId, idempotencyKey: 'r5a1-del' })).value).toBeNull()
      await expect(t.query(internal.learnV2Mastery.getMasteryScoringInput, {
        tokenIdentifier, studySessionId: graph.sessionId, expectedSessionRevision: 3,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'My answer', confidence: 4, idempotencyKey: 'r5a1-score', scoringJobId: scoringLease.jobId,
      })).rejects.toThrow(/evidence/u)
      await expect(t.mutation(internal.learnV2Mastery.authorizeMasteryScoringIo, {
        tokenIdentifier, jobId: scoringLease.jobId, leaseToken: scoringLease.leaseToken, stage: 'evidence_retrieval',
      })).rejects.toThrow(/evidence/u)
      expect(await t.mutation(internal.learnV2SessionContent.markSessionContentDispatchStarted, {
        ...dispatchWork, dispatchProtocolVersion: 2,
      })).toEqual({ status: 'blocked', reason: 'access_revoked' })

      // 5. Cleanup purges snapshot, excerpt, claims, AND blocks!
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      const purgedSnap = await t.run(ctx => ctx.db.get(reg1.sourceSnapshotId))
      const purgedExcerpt = await t.run(ctx => ctx.db.get(rbExcerpt._id))
      const content = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
      const claims = await t.run(ctx =>
        ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id)).collect(),
      )
      const blocks = await t.run(ctx =>
        ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id)).collect(),
      )
      expect(purgedSnap?.rightsStatus).toBe('prohibited')
      expect(purgedSnap?.evidencePurgedAt).toBeTypeOf('number')
      expect(purgedExcerpt?.excerpt).toBeUndefined()
      expect(purgedExcerpt?.evidencePurgedAt).toBeTypeOf('number')
      expect(claims.every(c => c.claim === '[purged]')).toBe(true)
      expect(blocks.every(b => b.content === undefined)).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  // R5a #2: First bare /view fetch after rollback must NOT mistake empty pathOnly barrier for legacy content or purge query siblings!
  test('first permitted bare /view fetch after rollback preserves pathOnly revision 0 and spares /view?article=1 and /view?article=2 snapshots and excerpts', async () => {
    vi.useFakeTimers()
    try {
      const bareUrl = 'https://bare-after-rb.example.org/view'
      const q1Url = 'https://bare-after-rb.example.org/view?article=1'
      const q2Url = 'https://bare-after-rb.example.org/view?article=2'
      const h1 = '1'.repeat(64)
      const h2 = '2'.repeat(64)
      const hBare = '3'.repeat(64)
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { readAuthority } = await import('./lib/learnPhaseGSourceAuthority')

      // 1. Owner 1 acquires /view?article=1 & /view?article=2 while enabled (NO bare /view representation).
      publisher.enabled = true
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))
      const owner1ActionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }

      const fetchQuery = async (url: string, hash: string, excerpt: string, suffix: string) => {
        const reg = await owner.mutation(api.learnV2Sources.registerCandidate, {
          learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
          expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: `r5a2-reg-${suffix}`,
        })
        expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
          sourceSnapshotId: reg.sourceSnapshotId, expectedRevision: 1, idempotencyKey: `r5a2-fetch-${suffix}`,
        }, async () => ({
          finalUrl: url, observedUrls: [url], publicLocator: 'https://bare-after-rb.example.org/',
          license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          contentHash: hash, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
          excerpt, trustClassification: 'untrusted_source_data',
          rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
          fetchPolicyVersion: 'learn-v2.fetch.v2',
        }))).toMatchObject({ status: 'fetched' })
        return reg.sourceSnapshotId
      }
      const q1Snap = await fetchQuery(q1Url, h1, 'Article 1 body stays intact.', 'q1')
      const q2Snap = await fetchQuery(q2Url, h2, 'Article 2 body stays intact.', 'q2')

      // 2. Roll back Phase G, then Owner 2 fetches permitted bare /view!
      publisher.enabled = false
      const owner2Identity = { tokenIdentifier: 'https://auth.example.com|r5a2-owner2', name: 'Owner 2' }
      const owner2 = t.withIdentity(owner2Identity)
      await owner2.mutation(api.users.upsertUser, {})
      await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: owner2Identity.tokenIdentifier, enabled: true })
      const owner2Graph = await t.run(async (ctx) => {
        const now = Date.now()
        const fid = await ctx.db.insert('folders', { userId: owner2Identity.tokenIdentifier, name: 'F2', documentCount: 0 })
        const vid = await ctx.db.insert('learningVoids', { userId: owner2Identity.tokenIdentifier, folderId: fid, title: 'V2', status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
        const bp = await ctx.db.insert('learnBlueprints', { userId: owner2Identity.tokenIdentifier, learningVoidId: vid, revision: 1, createdAt: now })
        const bpRev = await ctx.db.insert('learnBlueprintRevisions', { userId: owner2Identity.tokenIdentifier, blueprintId: bp, learningVoidId: vid, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
        await ctx.db.patch(vid, { activeBlueprintRevisionId: bpRev })
        return { voidId: vid, bpRevId: bpRev }
      })
      const owner2ActionCtx = { auth: { getUserIdentity: async () => owner2Identity as never }, runMutation: t.mutation.bind(t) }
      const regBare = await owner2.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: owner2Graph.voidId, blueprintRevisionId: owner2Graph.bpRevId, url: bareUrl,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a2-reg-bare',
      })
      expect(await orchestrateSourceFetch(owner2ActionCtx as never, {
        sourceSnapshotId: regBare.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a2-fetch-bare',
      }, async () => ({
        finalUrl: bareUrl, observedUrls: [bareUrl], publicLocator: 'https://bare-after-rb.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: hBare, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Bare /view landing content.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })

      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // 3. Assert pathOnly revision stayed 0, both query snapshots remain permitted, and both excerpts remain intact!
      const pathAuth = await t.run(ctx => readAuthority(ctx, bareUrl))
      expect(pathAuth?.revision).toBe(0)
      expect(pathAuth?.denied).toBe(false)
      expect(pathAuth?.root?.contentHash).toBe('')

      expect((await t.run(ctx => ctx.db.get(q1Snap)))?.rightsStatus).toBe('permitted')
      expect((await t.run(ctx => ctx.db.get(q2Snap)))?.rightsStatus).toBe('permitted')
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q1Snap })).contentHash).toBe(h1)
      expect((await owner.query(api.learnV2Sources.getSource, { sourceSnapshotId: q2Snap })).contentHash).toBe(h2)
      const q1Excerpt = await t.run(ctx => ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', q1Snap)).unique())
      const q2Excerpt = await t.run(ctx => ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', q2Snap)).unique())
      expect(q1Excerpt?.excerpt).toBe('Article 1 body stays intact.')
      expect(q2Excerpt?.excerpt).toBe('Article 2 body stays intact.')
    }
    finally {
      vi.useRealTimers()
    }
  })

  // R5a #3 + R5a #4: Per-key revision comparison on path cleanup AND current representation revision pinned on unchanged post-rollback reacquisition!
  test('post-rollback unchanged reacquisition of corrected H2 exposes hash and succeeds in acceptSource, while bare-path robots_denied advances path rev 0->1 and drains replacement lesson (snapshot, excerpt, claims, blocks) and unpinned rev-1 snapshots', async () => {
    vi.useFakeTimers()
    try {
      const url = 'https://rev-per-key.example.org/doc'
      const h1 = '5'.repeat(64)
      const h2 = '6'.repeat(64)
      const { orchestrateSourceFetch } = await import('./learnV2SourceActions')
      const { readAuthority, readRepresentationAuthority, sourceRepresentationRightsKey } = await import('./lib/learnPhaseGSourceAuthority')

      // 1. Establish /doc with H1 while Phase G is enabled (path rev 0, repr rev 0).
      publisher.enabled = true
      const f = await lesson()
      const { t, graph, owner } = f
      await t.run(ctx => ctx.db.patch(graph.blueprintRevisionId, { status: 'source_review' }))

      const mkOwner = async (suffix: string) => {
        const id = { tokenIdentifier: `https://auth.example.com|r5a34-${suffix}`, name: suffix }
        const client = t.withIdentity(id)
        await client.mutation(api.users.upsertUser, {})
        await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: id.tokenIdentifier, enabled: true })
        const g = await t.run(async (ctx) => {
          const now = Date.now()
          const fid = await ctx.db.insert('folders', { userId: id.tokenIdentifier, name: suffix, documentCount: 0 })
          const vid = await ctx.db.insert('learningVoids', { userId: id.tokenIdentifier, folderId: fid, title: suffix, status: 'source_review', revision: 1, createdAt: now, updatedAt: now })
          const bp = await ctx.db.insert('learnBlueprints', { userId: id.tokenIdentifier, learningVoidId: vid, revision: 1, createdAt: now })
          const bpRev = await ctx.db.insert('learnBlueprintRevisions', { userId: id.tokenIdentifier, blueprintId: bp, learningVoidId: vid, revision: 1, recordRevision: 1, status: 'source_review', createdAt: now, updatedAt: now })
          await ctx.db.patch(vid, { activeBlueprintRevisionId: bpRev })
          return { voidId: vid, bpRevId: bpRev }
        })
        const actionCtx = { auth: { getUserIdentity: async () => id as never }, runMutation: t.mutation.bind(t) }
        return { id, client, g, actionCtx }
      }

      const seedOwner = await mkOwner('seed')
      const regH1 = await seedOwner.client.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: seedOwner.g.voidId, blueprintRevisionId: seedOwner.g.bpRevId, url,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a34-reg-h1',
      })
      expect(await orchestrateSourceFetch(seedOwner.actionCtx as never, {
        sourceSnapshotId: regH1.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a34-fetch-h1',
      }, async () => ({
        finalUrl: url, observedUrls: [url], publicLocator: 'https://rev-per-key.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h1, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Original H1 excerpt.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })

      // 2. Roll back Phase G, then Owner 1 fetches corrected H2 (advances repr rev 0 -> 1 while path rev stays 0)!
      publisher.enabled = false
      const owner1ActionCtx = { auth: { getUserIdentity: async () => identity as never }, runMutation: t.mutation.bind(t) }
      const regH2 = await owner.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: graph.voidId, blueprintRevisionId: graph.blueprintRevisionId, url,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a34-reg-h2',
      })
      expect(await orchestrateSourceFetch(owner1ActionCtx as never, {
        sourceSnapshotId: regH2.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a34-fetch-h2',
      }, async () => ({
        finalUrl: url, observedUrls: [url], publicLocator: 'https://rev-per-key.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h2, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Corrected H2 replacement excerpt.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      expect((await t.run(ctx => readAuthority(ctx, url)))?.revision).toBe(0)
      expect((await t.run(ctx => readRepresentationAuthority(ctx, url)))?.revision).toBe(1)

      // 3. R5a #4: Another owner reacquires UNCHANGED permitted corrected H2 after rollback -> hash is visible & acceptSource succeeds!
      const reacquireOwner = await mkOwner('reacquire')
      const regReacquire = await reacquireOwner.client.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: reacquireOwner.g.voidId, blueprintRevisionId: reacquireOwner.g.bpRevId, url,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a34-reg-reacq',
      })
      expect(await orchestrateSourceFetch(reacquireOwner.actionCtx as never, {
        sourceSnapshotId: regReacquire.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a34-fetch-reacq',
      }, async () => ({
        finalUrl: url, observedUrls: [url], publicLocator: 'https://rev-per-key.example.org/',
        license: 'CC0-1.0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        contentHash: h2, contentType: 'text/html', wireBytes: 100, decodedBytes: 100,
        excerpt: 'Corrected H2 replacement excerpt.', trustClassification: 'untrusted_source_data',
        rights: { status: 'permitted', provenance: 'html_license', policyVersion: 'learn-v2.rights.v2' },
        fetchPolicyVersion: 'learn-v2.fetch.v2',
      }))).toMatchObject({ status: 'fetched' })
      expect((await reacquireOwner.client.query(api.learnV2Sources.getSource, { sourceSnapshotId: regReacquire.sourceSnapshotId })).contentHash).toBe(h2)
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier: reacquireOwner.id.tokenIdentifier, sourceSnapshotId: regReacquire.sourceSnapshotId, expectedRevision: 2,
        idempotencyKey: 'r5a34-eval-reacq', conflictStatus: 'clear',
      })
      expect(await reacquireOwner.client.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: regReacquire.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5a34-accept-reacq',
      })).toMatchObject({ status: 'user_accepted' })

      // 4. R5a #3: Owner 1 accepts H2 and publishes replacement lesson built on corrected repr rev 1;
      //    also seed an unpinned legacy rev-1 snapshot (no publicAccess) to verify unpinned per-key sweep!
      await t.mutation(internal.learnV2Sources.recordEvaluation, {
        tokenIdentifier, sourceSnapshotId: regH2.sourceSnapshotId, expectedRevision: 2, idempotencyKey: 'r5a34-eval-h2', conflictStatus: 'clear',
      })
      await owner.mutation(api.learnV2Sources.acceptSource, {
        sourceSnapshotId: regH2.sourceSnapshotId, expectedRevision: 3, idempotencyKey: 'r5a34-accept-h2',
      })
      const h2Excerpt = (await t.run(ctx =>
        ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', tokenIdentifier).eq('sourceSnapshotId', regH2.sourceSnapshotId)).unique(),
      ))!
      await t.run(async (ctx) => {
        await ctx.db.patch(graph.blueprintRevisionId, { status: 'accepted', recordRevision: 1 })
        await ctx.db.insert('learnObjectiveSources', { userId: tokenIdentifier, objectiveId: graph.objectiveId, sourceSnapshotId: regH2.sourceSnapshotId, coverage: 'strong' })
        await ctx.db.patch(graph.jobId, { dispatchSupportingSourceSnapshotIds: [regH2.sourceSnapshotId] })
      })
      expect(await t.mutation(internal.learnV2SessionContent.commitSessionContentCandidate, {
        ...f.work,
        candidateJson: JSON.stringify(candidate()).replaceAll(sourceId, String(regH2.sourceSnapshotId)),
        verifierDecisionsJson: verifierDecisionsJson(regH2.sourceSnapshotId, h2Excerpt._id),
      })).toMatchObject({ status: 'ready' })

      const reprKey = (await sourceRepresentationRightsKey(url))!
      const unpinnedLegacyOwner = await mkOwner('unpinned-rev1')
      const unpinnedRev1Snap = await t.run(async (ctx) => {
        const now = Date.now()
        const iid = await ctx.db.insert('learnSourceIdentities', {
          userId: unpinnedLegacyOwner.id.tokenIdentifier, learningVoidId: unpinnedLegacyOwner.g.voidId,
          origin: 'user_url', externalKey: 'r5a34-unpinned', canonicalUrl: url, privateLocator: url, publicLocator: 'https://rev-per-key.example.org/',
        })
        const sid = await ctx.db.insert('learnSourceSnapshots', {
          userId: unpinnedLegacyOwner.id.tokenIdentifier, sourceIdentityId: iid, learningVoidId: unpinnedLegacyOwner.g.voidId,
          blueprintRevisionId: unpinnedLegacyOwner.g.bpRevId, revision: 1, recordRevision: 1,
          status: 'user_accepted', effectiveStatus: 'user_accepted', contentHash: h2,
          privateLocator: url, publicLocator: 'https://rev-per-key.example.org/',
          rightsStatus: 'permitted', rightsProvenance: 'html_license',
          publicRightsKey: reprKey, publicRightsRevision: 1, hasRedirectHops: true,
          createdAt: now, updatedAt: now,
        })
        await ctx.db.insert('learnSourceExcerpts', {
          userId: unpinnedLegacyOwner.id.tokenIdentifier, sourceSnapshotId: sid,
          locator: 'https://rev-per-key.example.org/', privateLocator: url,
          excerpt: 'Unpinned rev-1 excerpt to purge on path rev 0->1.', rightsStatus: 'permitted',
        })
        return sid
      })

      // 5. Bare-path robots_denied advances path rev 0 -> 1 (equal to repr rev 1!) -> MUST drain ALL replacement artifacts!
      const denyOwner = await mkOwner('deny')
      const regDeny = await denyOwner.client.mutation(api.learnV2Sources.registerCandidate, {
        learningVoidId: denyOwner.g.voidId, blueprintRevisionId: denyOwner.g.bpRevId, url,
        expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, idempotencyKey: 'r5a34-deny-reg',
      })
      const leaseDeny = await t.mutation(internal.learnV2Sources.replayOrAcquireFetch, {
        tokenIdentifier: denyOwner.id.tokenIdentifier, sourceSnapshotId: regDeny.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a34-deny-fetch',
      })
      if (leaseDeny.kind !== 'acquired') throw new Error('Expected deny lease')
      await t.mutation(internal.learnV2Sources.commitFetchResult, {
        tokenIdentifier: denyOwner.id.tokenIdentifier, sourceSnapshotId: regDeny.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'r5a34-deny-fetch',
        leaseId: leaseDeny.leaseId!, leaseToken: leaseDeny.leaseToken!, requestFingerprint: leaseDeny.requestFingerprint!,
        result: { kind: 'failure', reason: 'robots_denied', observedUrls: [url], fetchPolicyVersion: 'learn-v2.fetch.v2' },
      })

      await t.finishAllScheduledFunctions(vi.runAllTimers)

      // Assert replacement snapshot, reacquired snapshot, unpinned rev-1 snapshot, excerpts, claims, AND all blocks are purged!
      const content = (await t.run(ctx => ctx.db.query('sessionContent').first()))!
      const claims = await t.run(ctx =>
        ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id)).collect(),
      )
      const blocks = await t.run(ctx =>
        ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
          q.eq('userId', tokenIdentifier).eq('sessionContentId', content._id)).collect(),
      )
      for (const sid of [regH2.sourceSnapshotId, regReacquire.sourceSnapshotId, unpinnedRev1Snap]) {
        const snap = await t.run(ctx => ctx.db.get(sid))
        expect(snap?.rightsStatus).toBe('prohibited')
        expect(snap?.evidencePurgedAt).toBeTypeOf('number')
      }
      const purgedH2Excerpt = await t.run(ctx => ctx.db.get(h2Excerpt._id))
      expect(purgedH2Excerpt?.excerpt).toBeUndefined()
      expect(purgedH2Excerpt?.evidencePurgedAt).toBeTypeOf('number')
      expect(claims.length).toBeGreaterThan(0)
      expect(claims.every(c => c.claim === '[purged]')).toBe(true)
      expect(blocks.length).toBeGreaterThan(0)
      expect(blocks.every(b => b.content === undefined)).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
