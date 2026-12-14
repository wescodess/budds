/// <reference types="vite/client" />
import { legacyScoringModules, legacyMasteryAttempt } from '../tests/fixtures/learn-v2-legacy-scoring'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { convexTest, type TestConvex } from 'convex-test'
import { getFunctionName, type FunctionArgs, type FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import { toAdaptiveSubmissionAdmission } from './learnAdaptive'
import { LEARN_V2_MASTERY_SCORING_ADMISSION, recordTreatmentMasteryAttemptInTx, submitMasteryAttemptForOwner } from './learnV2Mastery'
import { LEARN_TEACHING_EXECUTION_REF_VERSION } from './lib/learnV2TeachingEpochContract'
import type { InternalTeachingContinuationGuard } from './lib/learnV2TeachingSlice5Guards'
import { projectControlledFeedback } from '../shared/adaptive-controlled-feedback'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../shared/adaptive-v2-pilot-policy'
import { masteryScopeKey } from './lib/learnV2MasteryScope'
import schema from './schema'
import { legacyBaselineRequest } from '../tests/fixtures/learn-v2-mastery-baseline'
import { serializeCompletionRequest } from '../server/utils/ai-gateway'

const capabilities = vi.hoisted(() => ({ responses: false, scoring: false }))
vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...original,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...original.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() { return capabilities.responses },
      get scoring() { return capabilities.scoring },
    },
  }
})

let masteryTestSignal: AbortSignal
beforeEach(({ signal }) => { masteryTestSignal = signal })

async function waitForMastery<T>(signal: AbortSignal, query: T): Promise<Awaited<T>> {
  const result = await query
  signal.throwIfAborted()
  return result
}

const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
afterEach(() => {
  capabilities.responses = false
  capabilities.scoring = false
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, structuredClone(originalManifest))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const modules = { ...import.meta.glob('./**/*.ts'), ...legacyScoringModules }
const OWNER = { tokenIdentifier: 'https://auth.example.com|mastery-owner', name: 'Mastery Owner' }
const OTHER = { tokenIdentifier: 'https://auth.example.com|mastery-other', name: 'Mastery Other' }
const assessment = { version: 'learn-v2.assessment.v1' as const, kind: 'machine_checkable' as const, responseFormat: 'short_text' as const, instructions: 'Answer from the evidence.', passingScorePercent: 80 as const, criteria: [{ key: 'core', description: 'Core correctness.', weightPercent: 79 }, { key: 'boundary', description: 'Boundary correctness.', weightPercent: 1 }, { key: 'edge', description: 'Complete correctness.', weightPercent: 20 }] }
const rubric = JSON.stringify(assessment)
const verdict = (score = 100) => ({ scorerVersion: 'learn-v2.mastery-scorer.v1', criterionResults: [{ key: 'core', awarded: score >= 79 }, { key: 'boundary', awarded: score >= 80 }, { key: 'edge', awarded: score === 100 }], misconceptionTags: [], verifierVersions: ['test.verifier.v1'] })
const legacyFingerprint = (args: { studySessionId: string, expectedSessionRevision: number, expectedContentRevision: number, expectedPlanRecordRevision: number, expectedBlueprintRecordRevision: number, response: string, confidence: number }) => JSON.stringify({
  command: 'submitMasteryAttempt', studySessionId: String(args.studySessionId), expectedSessionRevision: args.expectedSessionRevision,
  expectedContentRevision: args.expectedContentRevision, expectedPlanRecordRevision: args.expectedPlanRecordRevision,
  expectedBlueprintRecordRevision: args.expectedBlueprintRecordRevision, response: args.response, confidence: args.confidence,
})

async function fixture(options: { placementKind?: 'learning' | 'retained_review', state?: 'guided' | 'independent', firstDate?: string, sessionTimezone?: string, runtime?: TestConvex<typeof schema>, identity?: typeof OWNER } = {}) {
  vi.stubEnv('LEARN_V2_ENABLED', 'true')
  const t = options.runtime ?? convexTest(schema, modules)
  const identity = options.identity ?? OWNER
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  const ids = await t.run(async ctx => {
    const now = Date.now()
    const folderId = await ctx.db.insert('folders', { userId: identity.tokenIdentifier, name: 'Mastery', documentCount: 0 })
    const voidId = await ctx.db.insert('learningVoids', { userId: identity.tokenIdentifier, folderId, title: 'Mastery', status: 'active', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const blueprintIdRevision = await ctx.db.insert('learnBlueprintRevisions', { userId: identity.tokenIdentifier, blueprintId, learningVoidId: voidId, revision: 1, recordRevision: 3, status: 'accepted', createdAt: now, updatedAt: now })
    await ctx.db.patch(voidId, { activeBlueprintRevisionId: blueprintIdRevision })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: identity.tokenIdentifier, blueprintRevisionId: blueprintIdRevision, order: 1, title: 'Objective', assessmentContract: assessment })
    const planId = await ctx.db.insert('studyPlans', { userId: identity.tokenIdentifier, learningVoidId: voidId, revision: 1, createdAt: now })
    const planRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: identity.tokenIdentifier, studyPlanId: planId, learningVoidId: voidId, revision: 1, recordRevision: 5, status: 'accepted', blueprintRevisionId: blueprintIdRevision, blueprintRecordRevision: 3, timezone: options.sessionTimezone ?? 'America/Toronto', createdAt: now })
    await ctx.db.patch(planId, { activeRevisionId: planRevisionId })
    const sessionId = await ctx.db.insert('studySessions', { userId: identity.tokenIdentifier, studyPlanRevisionId: planRevisionId, primaryObjectiveId: objectiveId, status: 'in_progress', revision: 7, scheduledStartAt: now, timezone: options.sessionTimezone ?? 'America/Toronto', placementKind: options.placementKind ?? 'learning' })
    const contentId = await ctx.db.insert('sessionContent', { userId: identity.tokenIdentifier, studySessionId: sessionId, studyPlanRevisionId: planRevisionId, blueprintRevisionId: blueprintIdRevision, objectiveId, revision: 11, status: 'published', assessmentRubricSnapshot: rubric, providerModel: 'test/mastery-model', createdAt: now, publishedAt: now })
    await ctx.db.patch(sessionId, { startedSessionContentId: contentId, startedSessionContentRevision: 11 })
    await ctx.db.insert('sessionContentBlocks', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 1, kind: 'worked_example', content: 'Revealed worked answer.' })
    await ctx.db.insert('sessionContentBlocks', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 2, kind: 'faded_example', content: 'Substantive hint.' })
    await ctx.db.insert('sessionContentBlocks', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 3, kind: 'independent_application', content: 'Apply the evidence to a novel case.' })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: identity.tokenIdentifier, learningVoidId: voidId, origin: 'user_url', externalKey: 'mastery-source', canonicalUrl: 'https://mastery.example.invalid/source' })
    const sourceId = await ctx.db.insert('learnSourceSnapshots', { userId: identity.tokenIdentifier, sourceIdentityId, learningVoidId: voidId, revision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://mastery.example.invalid/source', contentHash: 'a'.repeat(64), createdAt: now })
    await ctx.db.patch(contentId, { publicSourceAuditStatus: 'web_tracked', publicSourceSnapshotIds: [sourceId] })
    await ctx.db.insert('learnObjectiveSources', { userId: identity.tokenIdentifier, objectiveId, sourceSnapshotId: sourceId, coverage: 'strong' })
    const excerptId = await ctx.db.insert('learnSourceExcerpts', { userId: identity.tokenIdentifier, sourceSnapshotId: sourceId, locator: 'paragraph:1', excerpt: 'Supported evidence.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: identity.tokenIdentifier, sessionContentId: contentId, order: 1, claim: 'The evidence supports the answer.', verifierVersion: 'test.verifier.v1', confidence: 0.9 })
    await ctx.db.insert('learnClaimSupports', { userId: identity.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId: excerptId, sourceSnapshotId: sourceId, entailment: 'entailed', verifierVersion: 'test.verifier.v1', confidence: 0.9, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    if (options.state) await ctx.db.insert('masteryRecords', { userId: identity.tokenIdentifier, blueprintRevisionId: blueprintIdRevision, objectiveId, scopeKey: await masteryScopeKey(identity.tokenIdentifier, blueprintIdRevision, objectiveId), state: options.state, recordRevision: 4, firstIndependentLocalDate: options.firstDate, firstIndependentPassAt: options.firstDate ? now : undefined, firstIndependentTimezone: options.firstDate ? 'America/Toronto' : undefined, updatedAt: now })
    return { folderId, voidId, blueprintIdRevision, objectiveId, planId, planRevisionId, sessionId, contentId, sourceId }
  })
  const args = (key: string, score = 100) => ({ tokenIdentifier: identity.tokenIdentifier, studySessionId: ids.sessionId, expectedSessionRevision: 7, expectedContentRevision: 11, expectedPlanRecordRevision: 5, expectedBlueprintRecordRevision: 3, response: 'A server-scored response.', confidence: 4, idempotencyKey: key, scorerVerdict: verdict(score) })
  return { t, owner, ids, args }
}

async function addAdaptiveActivity(setup: Awaited<ReturnType<typeof fixture>>, activityId: string) {
  const userId = setup.args('fixture').tokenIdentifier
  return await setup.t.run(async (ctx) => {
    const support = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId', q => q.eq('userId', userId)).take(1)
    const claim = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', userId).eq('sessionContentId', setup.ids.contentId)).unique()
    if (!support[0] || !claim) throw new Error('Expected evidence fixture')
    const threadId = await ctx.db.insert('learningThreads', { userId: userId, originalNeed: 'Practice safely', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: setup.ids.voidId, sourceScope: { kind: 'folder', sourceId: String(setup.ids.folderId) }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: 1, updatedAt: 1 })
    const activityDocumentId = await ctx.db.insert('learningThreadActivities', {
      userId: userId, threadId, activityId, boundaryOrdinal: 1, planRevision: 1, activityClass: 'factual', status: 'submitted',
      planVersion: 'learn-adaptive.activity-plan.v1', replayVersion: 'learn-adaptive.activity-replay.v1', contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', validationVersion: 'learn-adaptive.primitive-validation.v1', sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1', fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
      intent: 'master', objectiveId: setup.ids.objectiveId, purpose: 'Demonstrate mastery.', reasonCode: 'pilot_scoring', primitivePlan: [], requiredAction: { kind: 'submit_response', label: 'Submit' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 }, fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Try later.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' }, accessibilityMetadata: { heading: 'Practice', instructions: 'Answer.', focusTargetTestId: 'adaptive-scored', liveRegionMode: 'polite' }, learningVoidId: setup.ids.voidId, blueprintRevisionId: setup.ids.blueprintIdRevision, sessionContentId: setup.ids.contentId,
      evidenceReferences: [{ claimId: claim._id, supportId: support[0]._id, sourceSnapshotId: setup.ids.sourceId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: 'test.verifier.v1', integrityState: 'accepted' }], generationInputs: { sessionContentRevision: 11, sessionContentInputDigest: null, generatorVersion: null }, decisionInputs: { intentRevision: 1, routerVersion: 'v1', availableTime: '15', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(setup.ids.sourceId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: 4 }, replacesActivityId: null, canonicalInputSnapshot: '{}', inputDigest: `sha256:${'a'.repeat(64)}`, createdAt: 1, updatedAt: 1,
    })
    await ctx.db.patch(threadId, { currentActivityId: activityDocumentId })
    return { threadId, activityDocumentId }
  })
}

async function configureSyntheticPilot(identities: Array<typeof OWNER>, signal: AbortSignal) {
  const hash = async (value: unknown) => {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))
    return `sha256:${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
  }
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
    pilotApproved: true,
    cohort: { ...ADAPTIVE_V2_PILOT_MANIFEST.cohort, subjectHashes: await waitForMastery(signal, Promise.all(identities.map(identity => hash(['adaptive-v2-pilot-cohort.v1', identity.tokenIdentifier])))) },
    modelPolicies: [{ model: 'test/mastery-model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...ADAPTIVE_V2_PILOT_MANIFEST.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...ADAPTIVE_V2_PILOT_MANIFEST.rollback, ownerSubjectHash: await waitForMastery(signal, hash(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', OWNER.tokenIdentifier])) },
  })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'adaptive-v2-pilot.v1')
  vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
  vi.stubEnv('CF_ACCOUNT_ID', 'test-account')
  vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
}

function successfulProviderResponse() {
  return new Response(JSON.stringify({ id: 'synthetic-scoring', model: 'test/mastery-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: verdict(80).criterionResults, misconceptionTags: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200 })
}

describe('LA2-12 server-scored mastery attempts', () => {
  test.each(['today', 'canvas'])('preserves %s compatibility request bytes and idempotent replay', async flow => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    vi.useFakeTimers()
    const provider = vi.fn<typeof fetch>(async () => successfulProviderResponse())
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original)
      vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers()
    })
    const setup = await waitForMastery(signal, fixture())
    vi.stubEnv('OPENROUTER_API_KEY', 'synthetic-never-sent')
    vi.stubEnv('CF_ACCOUNT_ID', 'synthetic-account')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'synthetic-gateway')
    const { tokenIdentifier, scorerVerdict: _verdict, ...request } = setup.args(flow === 'today' ? 'legacy:today:key' : 'canvas_request_1234567890', 80)
    const input = await waitForMastery(signal, setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, { tokenIdentifier, ...request }))
    if (input.kind !== 'score') throw new Error('Expected unscored compatibility input')
    const payload = JSON.stringify({ rubric: input.rubric, challenge: input.challenge,
      evidence: input.evidence.map(({ alias, claim, excerpt }) => ({ alias, claim, excerpt })), learnerResponse: request.response })
    const expectedBytes = serializeCompletionRequest(legacyBaselineRequest(input.model, payload, new AbortController().signal))
    let submit: () => Promise<unknown>
    if (flow === 'canvas') {
      await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
      await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
      const activityId = 'compatibility-canvas'
      const activity = await waitForMastery(signal, addAdaptiveActivity(setup, activityId))
      await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: request.response, submittedConfidence: request.confidence })))
      submit = () => setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId, ...request })
    }
    else submit = () => setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, request)
    const completed = await waitForMastery(signal, submit())
    if (!completed || typeof completed !== 'object') throw new Error('Expected a compatibility result')
    expect(completed).toMatchObject({ status: 'completed', replayed: false })
    expect(provider).toHaveBeenCalledTimes(1)
    expect(new TextEncoder().encode(String(provider.mock.calls[0]![1]?.body))).toEqual(new TextEncoder().encode(expectedBytes))
    expect(await waitForMastery(signal, submit())).toEqual({ ...completed, replayed: true })
    expect(provider).toHaveBeenCalledTimes(1)
    const attempts = await waitForMastery(signal, setup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', tokenIdentifier).eq('idempotencyKey', request.idempotencyKey)).take(8)))
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({ serverScorePercent: 80, scorerVersion: 'learn-v2.mastery-scorer.v1', idempotencyKey: request.idempotencyKey })
    await waitForMastery(signal, setup.t.finishInProgressScheduledFunctions())
  })

  test('keeps a queued retry within the learner concurrency cap while another session is running', async () => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    vi.useFakeTimers()
    const replies: Array<(response: Response) => void> = []
    const pending: Array<Promise<unknown>> = []
    let observed!: () => void
    const provider = vi.fn(() => new Promise<Response>((resolve) => { replies.push(resolve); observed() }))
      .mockResolvedValueOnce(new Response('Definitive synthetic provider failure', { status: 400 }))
    vi.stubGlobal('fetch', provider)
    onTestFinished(async () => {
      for (const reply of replies) reply(successfulProviderResponse())
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original)
      vi.useRealTimers()
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
      await Promise.allSettled(pending)
    })
    const first = await waitForMastery(signal, fixture())
    const second = await waitForMastery(signal, fixture({ runtime: first.t }))
    const third = await waitForMastery(signal, fixture({ runtime: first.t }))
    await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
    const requests: Array<FunctionArgs<typeof api.learnAdaptive.submitResponse>> = []
    for (const [index, setup] of [first, second, third].entries()) {
      await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
      const activityId = `learner-concurrency-${index}`
      const activity = await waitForMastery(signal, addAdaptiveActivity(setup, activityId))
      const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args(`learner-concurrency-key-${index}`, 80)
      await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
      requests.push({ threadId: activity.threadId, activityId, ...attempt })
    }
    const snapshot = () => first.t.run(async ctx => ({
      jobs: (await Promise.all(requests.map(request => ctx.db.query('learnJobs')
        .withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', request.idempotencyKey))
        .unique()))).filter(job => job !== null),
      budgets: await ctx.db.query('learnAdaptiveProviderBudgets').take(3),
      rateEvents: await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId_and_createdAt', q => q.eq('userId', OWNER.tokenIdentifier)).take(8),
    }))
    await waitForMastery(signal, expect(first.owner.action(api.learnAdaptive.submitResponse, requests[0]!)).rejects.toThrow(/AI Gateway error/))
    const failed = (await waitForMastery(signal, snapshot())).jobs[0]!
    expect(failed).toMatchObject({ status: 'queued', attempts: 1, providerReservedMicroUsd: 4920, providerReservationStatus: 'settled', terminalReason: 'provider_definitive_failure' })

    const dispatched = new Promise<void>((resolve) => { observed = resolve })
    const running = second.owner.action(api.learnAdaptive.submitResponse, requests[1]!)
    pending.push(running)
    await waitForMastery(signal, Promise.race([dispatched, running.then(() => { throw new Error('Expected a pending provider reply') })]))
    await waitForMastery(signal, expect(second.owner.action(api.learnAdaptive.submitResponse, requests[1]!)).resolves.toMatchObject({ kind: 'accepted', status: 'in_progress' }))
    const denial = await waitForMastery(signal, third.owner.action(api.learnAdaptive.submitResponse, requests[2]!))
    expect(denial).toMatchObject({ kind: 'blocked', code: 'adaptive_concurrency_cap', retryable: true })
    const beforeRetry = await waitForMastery(signal, snapshot())
    expect(beforeRetry.budgets.find(row => row.scope === 'guardrail')).toMatchObject({ dispatches: 2, outstanding: 1, eligibleStarts: 2, reservedMicroUsd: 9840 })

    const retryDispatched = new Promise<void>((resolve) => { observed = resolve })
    const retry = first.owner.action(api.learnAdaptive.submitResponse, requests[0]!)
    pending.push(retry)
    await waitForMastery(signal, Promise.race([retryDispatched, retry]))
    const afterRetry = await waitForMastery(signal, snapshot())
    expect(afterRetry.jobs.filter(job => job.status === 'running')).toHaveLength(1)
    await waitForMastery(signal, expect(retry).resolves.toEqual(denial))
    expect(afterRetry).toEqual(beforeRetry)
    expect(provider).toHaveBeenCalledTimes(2)

    replies.shift()!(successfulProviderResponse())
    await waitForMastery(signal, expect(running).resolves.toMatchObject({ kind: 'accepted', status: 'completed', replayed: false }))
    provider.mockImplementation(async () => successfulProviderResponse())
    const completed = await waitForMastery(signal, first.owner.action(api.learnAdaptive.submitResponse, requests[0]!))
    expect(completed).toMatchObject({ kind: 'accepted', status: 'completed', replayed: false })
    const settled = await waitForMastery(signal, snapshot())
    expect(settled.jobs.find(job => job._id === failed._id)).toMatchObject({ status: 'succeeded', attempts: 2, providerReservedMicroUsd: 9840, providerReservationStatus: 'settled' })
    expect(settled.budgets.find(row => row.scope === 'guardrail')).toMatchObject({ dispatches: 3, outstanding: 0, eligibleStarts: 3, reservedMicroUsd: 14760 })
    expect(settled.rateEvents).toHaveLength(3)
    await waitForMastery(signal, expect(first.owner.action(api.learnAdaptive.submitResponse, requests[0]!)).resolves.toEqual({ ...completed, replayed: true }))
    expect(await waitForMastery(signal, snapshot())).toEqual(settled)
    expect(provider).toHaveBeenCalledTimes(3)
  })

  test('blocks recovery behind another learner lease and recovers its own expired lease once capacity clears', async () => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    onTestFinished(() => { Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); vi.unstubAllEnvs() })
    const first = await waitForMastery(signal, fixture())
    const second = await waitForMastery(signal, fixture({ runtime: first.t }))
    await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
    await waitForMastery(signal, first.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    const requests = []
    for (const [index, setup] of [first, second].entries()) {
      const activityId = `learner-lease-${index}`
      const activity = await waitForMastery(signal, addAdaptiveActivity(setup, activityId))
      const { scorerVerdict: _verdict, ...request } = setup.args(`learner-lease-key-${index}`, 80)
      await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: request.response, submittedConfidence: request.confidence })))
      requests.push({ ...request, adaptiveAdmission: { threadId: activity.threadId, activityId, manifestVersion: ADAPTIVE_V2_PILOT_MANIFEST.version } })
    }
    const firstLease = await waitForMastery(signal, first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[0]!))
    if (firstLease.kind !== 'acquired') throw new Error('Expected first scoring lease')
    await waitForMastery(signal, expect(first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[0]!)).resolves.toEqual({ kind: 'pending', status: 'in_progress' }))
    await waitForMastery(signal, first.t.run(ctx => ctx.db.patch(firstLease.jobId, { leaseExpiresAt: Date.now() - 1 })))
    const secondLease = await waitForMastery(signal, first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[1]!))
    if (secondLease.kind !== 'acquired') throw new Error('Expected second scoring lease')
    const expired = await waitForMastery(signal, first.t.run(ctx => ctx.db.get(firstLease.jobId)))
    await waitForMastery(signal, expect(first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[0]!)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_concurrency_cap', retryable: true }))
    expect(await waitForMastery(signal, first.t.run(ctx => ctx.db.get(firstLease.jobId)))).toEqual(expired)
    await waitForMastery(signal, first.t.mutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier: OWNER.tokenIdentifier, jobId: secondLease.jobId, leaseToken: secondLease.leaseToken, outcome: 'not_dispatched' }))
    const recovered = await waitForMastery(signal, first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[0]!))
    expect(recovered).toMatchObject({ kind: 'acquired', jobId: firstLease.jobId })
    if (recovered.kind !== 'acquired') throw new Error('Expected recovered scoring lease')
    expect(recovered.leaseToken).not.toBe(firstLease.leaseToken)
    expect(await waitForMastery(signal, first.t.run(ctx => ctx.db.get(firstLease.jobId)))).toMatchObject({ status: 'leased', attempts: 0 })
    await waitForMastery(signal, expect(first.t.mutation(internal.learnV2Mastery.beginMasteryScoring, requests[0]!)).resolves.toEqual({ kind: 'pending', status: 'in_progress' }))
  })

  test('denies V2 wrapper reuse of a product-denied adaptive job without dispatch or accounting reset', async () => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const provider = vi.fn(async () => successfulProviderResponse())
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => { Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
    const setup = await waitForMastery(signal, fixture())
    await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, { maxReservedMicroUsdPerDay: 1 })
    await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    const activity = await waitForMastery(signal, addAdaptiveActivity(setup, 'cross-wrapper-denial'))
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args('cross-wrapper-denial-key', 80)
    await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
    const adaptiveRequest = { threadId: activity.threadId, activityId: 'cross-wrapper-denial', ...attempt }
    await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, adaptiveRequest)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_cost_budget', retryable: false }))
    const exported = await waitForMastery(signal, setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.rollback, { enabled: true })
    const retried = await waitForMastery(signal, setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, attempt).catch(error => ({ error })))
    expect(provider).not.toHaveBeenCalled()
    expect(retried).toMatchObject({ status: 'denied', code: 'adaptive_activity_authority_unavailable', retryable: false })
    await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).resolves.toEqual(exported))
    for (const collection of ['masteryAttempts', 'masteryRecords'] as const) {
      await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection, paginationOpts: { cursor: null, numItems: 8 } })).resolves.toMatchObject({ page: [] }))
    }
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.rollback, { enabled: false })
    await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, adaptiveRequest)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_guardrail_review', retryable: false }))
    expect(provider).not.toHaveBeenCalled()
  })

  test.each(['rollback', 'thread deletion', 'lease expiry'])('keeps accepted mastery unchanged after %s while a provider reply is pending', async (interruption) => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00.000Z'))
    let reply!: (response: Response) => void
    let observed!: () => void
    const dispatched = new Promise<void>((resolve) => { observed = resolve })
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { reply = resolve; observed() })))
    onTestFinished(() => { reply?.(successfulProviderResponse()); Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); clock.mockRestore(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
    const setup = await waitForMastery(signal, fixture())
    await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
    await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    const activity = await waitForMastery(signal, addAdaptiveActivity(setup, 'rollback-pending'))
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args('rollback-pending-key', 80)
    await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
    const pending = setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'rollback-pending', ...attempt })
    await waitForMastery(signal, Promise.race([dispatched, pending.then(result => { throw new Error(`Expected dispatch, received ${result.kind}`) })]))
    if (interruption === 'rollback') Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.rollback, { enabled: true })
    else if (interruption === 'lease expiry') clock.mockReturnValue(Date.parse('2026-09-30T12:05:01.000Z'))
    else {
      const deletion = await waitForMastery(signal, setup.owner.mutation(api.learnAdaptive.requestThreadDeletion, { threadId: activity.threadId }))
      for (let batch = 0; batch < 12; batch++) await waitForMastery(signal, setup.t.mutation(internal.learnAdaptiveCommands.runThreadDeletionJob, { jobId: deletion.jobId }))
    }
    reply(successfulProviderResponse())
    await waitForMastery(signal, expect(pending).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false }))
    for (const collection of ['masteryAttempts', 'masteryRecords'] as const) {
      await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection, paginationOpts: { cursor: null, numItems: 8 } })).resolves.toMatchObject({ page: [] }))
    }
    const jobs = await waitForMastery(signal, setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
    expect(jobs.page).toEqual([expect.objectContaining({ providerReservedMicroUsd: 4920, providerReservationStatus: 'ambiguous' })])
  })

  test('preserves unresolved product concurrency after owner deletion, UTC rollover, cleanup and a late reply', async () => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T23:59:00.000Z'))
    let reply!: (response: Response) => void
    let observed!: () => void
    const dispatched = new Promise<void>((resolve) => { observed = resolve })
    const provider = vi.fn(() => new Promise<Response>((resolve) => { reply = resolve; observed() }))
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => { reply?.(successfulProviderResponse()); Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); clock.mockRestore(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
    const first = await waitForMastery(signal, fixture())
    const second = await waitForMastery(signal, fixture({ runtime: first.t, identity: OTHER }))
    await waitForMastery(signal, configureSyntheticPilot([OWNER, OTHER], signal))
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, { maxConcurrent: 1 })
    const requests = []
    for (const [index, setup] of [first, second].entries()) {
      await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
      const activityId = `product-concurrency-${index}`
      const activity = await waitForMastery(signal, addAdaptiveActivity(setup, activityId))
      const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args(`product-concurrency-key-${index}`, 80)
      await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
      requests.push({ threadId: activity.threadId, activityId, ...attempt })
    }
    const pending = first.owner.action(api.learnAdaptive.submitResponse, requests[0]!)
    await waitForMastery(signal, Promise.race([dispatched, pending.then(result => { throw new Error(`Expected dispatch, received ${result.kind}`) })]))
    await waitForMastery(signal, expect(second.owner.action(api.learnAdaptive.submitResponse, requests[1]!)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_concurrency_cap', retryable: true }))
    const ownerBodies = () => first.t.run(async ctx => ({
      jobs: await ctx.db.query('learnJobs').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2),
      activities: await ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2),
    }))
    const beforeDeletion = await waitForMastery(signal, ownerBodies())
    expect(beforeDeletion.jobs).toEqual([expect.objectContaining({ status: 'running', providerReservationStatus: 'outstanding', providerReservedMicroUsd: 4920 })])
    expect(beforeDeletion.activities).toEqual([expect.objectContaining({ submittedResponse: requests[0]!.response })])
    const guardrail = () => first.t.run(ctx => ctx.db.query('learnAdaptiveProviderBudgets')
      .withIndex('by_scope_and_periodStart', q => q.eq('scope', 'guardrail').eq('periodStart', 0)).unique())
    const beforeReservation = await waitForMastery(signal, guardrail())
    expect(beforeReservation).toMatchObject({ dispatches: 1, reservedMicroUsd: 4920, outstanding: 1, ambiguousOutcomes: 0, rollbackLatched: false })
    await waitForMastery(signal, first.t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, { userId: OWNER.tokenIdentifier }))
    for (let batch = 0; batch < 250; batch++) {
      const progress = await waitForMastery(signal, first.t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER.tokenIdentifier }))
      if (progress.state === 'running' && progress.phase === 'waitingExternal') break
    }
    // The database deletion phases have finished; real external cleanup is
    // outside this local fixture. The account tombstone denies its exports.
    await waitForMastery(signal, expect(first.t.query(internal.accountDeletion.getDeletionTombstone, { userId: OWNER.tokenIdentifier })).resolves.toMatchObject({ phase: 'waitingExternal' }))
    await waitForMastery(signal, expect(first.owner.query(api.dataExport.getUserDataPage, { collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).rejects.toThrow('Account deletion is in progress'))
    expect(await waitForMastery(signal, ownerBodies())).toEqual({ jobs: [], activities: [] })
    const retainedReservation = await waitForMastery(signal, guardrail())
    expect(retainedReservation).toEqual({ ...beforeReservation, ambiguousOutcomes: 1, rollbackLatched: true })
    expect(retainedReservation).not.toHaveProperty('userId')
    clock.mockReturnValue(Date.parse('2026-10-03T00:01:00.000Z'))
    await waitForMastery(signal, first.t.mutation(internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {}))
    expect(await waitForMastery(signal, guardrail())).toEqual(retainedReservation)
    await waitForMastery(signal, expect(second.owner.action(api.learnAdaptive.submitResponse, requests[1]!)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_guardrail_review', retryable: false }))
    reply(successfulProviderResponse())
    await waitForMastery(signal, expect(pending).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false }))
    expect(await waitForMastery(signal, guardrail())).toEqual(retainedReservation)
    expect(await waitForMastery(signal, ownerBodies())).toEqual({ jobs: [], activities: [] })
    await waitForMastery(signal, expect(second.owner.action(api.learnAdaptive.submitResponse, requests[1]!)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_guardrail_review', retryable: false }))
    await waitForMastery(signal, expect(second.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(second.owner)), collection: 'masteryAttempts', paginationOpts: { cursor: null, numItems: 8 } })).resolves.toMatchObject({ page: [] }))
    expect(provider).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['hourly quota', { maxDispatchesPerHour: 1 }, 'adaptive_product_hourly_quota'],
    ['daily quota', { maxDispatchesPerDay: 1 }, 'adaptive_product_daily_quota'],
    ['cost budget', { maxReservedMicroUsdPerDay: 4920 }, 'adaptive_product_cost_budget'],
  ])('reserves product %s across owners and reports bounded denial metadata', async (_label, caps, code) => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T23:59:00.000Z'))
    const provider = vi.fn(async () => successfulProviderResponse())
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => { Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); clock.mockRestore(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
    const first = await waitForMastery(signal, fixture())
    const second = await waitForMastery(signal, fixture({ runtime: first.t, identity: OTHER }))
    await waitForMastery(signal, configureSyntheticPilot([OWNER, OTHER], signal))
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, caps)
    for (const [index, setup] of [first, second].entries()) {
      await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
      const activityId = `product-budget-${index}`
      const activity = await waitForMastery(signal, addAdaptiveActivity(setup, activityId))
      const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args(`product-budget-key-${index}`, 80)
      await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
      const request = { threadId: activity.threadId, activityId, ...attempt }
      if (index === 0) {
        await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, request)).resolves.toMatchObject({ kind: 'accepted', status: 'completed' }))
      }
      else {
        await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, request)).resolves.toMatchObject({
          kind: 'blocked', code, retryable: false,
          admission: { version: 'adaptive-v2-provider-admission.v1', stage: 'provider_dispatch', productPolicyVersion: 'adaptive-v2-product-budget.utc-hour-day.v1', rollbackPolicyVersion: 'adaptive-v2-provider-rollback.v1', retryAfterMs: 60_000 },
        }))
        clock.mockReturnValue(Date.parse('2026-10-01T00:01:00.000Z'))
        await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, request)).resolves.toMatchObject({ kind: 'blocked', code: 'adaptive_product_guardrail_review', retryable: false }))
        await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'masteryAttempts', paginationOpts: { cursor: null, numItems: 8 } })).resolves.toMatchObject({ page: [] }))
        const exported = await waitForMastery(signal, setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
        expect(exported.page).toEqual([expect.objectContaining({ userId: OTHER.tokenIdentifier, providerAdmissionDenialCode: code })])
        expect(JSON.stringify(exported.page)).not.toContain(OWNER.tokenIdentifier)
      }
    }
    expect(provider).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['zero product controls', { productControls: ADAPTIVE_V2_PILOT_MANIFEST.productControls }, 'pilot_manifest_invalid'],
    ['unnamed rollback owner', { rollback: ADAPTIVE_V2_PILOT_MANIFEST.rollback }, 'pilot_manifest_invalid'],
    ['active rollback', { rollback: { ...ADAPTIVE_V2_PILOT_MANIFEST.rollback, ownerSubjectHash: `sha256:${'a'.repeat(64)}`, enabled: true } }, 'pilot_rollback_active'],
  ])('denies otherwise approved synthetic admission with %s', async (_label, override, code) => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const provider = vi.fn()
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => { Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original); vi.unstubAllEnvs(); vi.unstubAllGlobals() })
    const setup = await waitForMastery(signal, fixture())
    await waitForMastery(signal, configureSyntheticPilot([OWNER], signal))
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, override)
    await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    const activity = await waitForMastery(signal, addAdaptiveActivity(setup, 'unapproved-controls'))
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args('unapproved-controls-key', 80)
    await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'unapproved-controls', ...attempt })).resolves.toMatchObject({ kind: 'blocked', code, retryable: false }))
    await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } })).resolves.toMatchObject({ page: [] }))
    expect(provider).not.toHaveBeenCalled()
  })

  test.each([
    ['missing nested limits', { limits: null }],
    ['fractional dispatch count', { limits: { ...ADAPTIVE_V2_PILOT_MANIFEST.limits, maxProviderDispatchesPerWindow: 1.5 } }],
    ['unsupported provider', { allowedProviders: ['unknown-provider.v1'] }],
    ['unsupported policy', { policyVersion: 'unknown-policy.v1' }],
    ['missing product limits', { productControls: undefined }],
    ['non-finite product cost', { productControls: { ...ADAPTIVE_V2_PILOT_MANIFEST.productControls, maxReservedMicroUsdPerDay: Infinity } }],
    ['fractional product concurrency', { productControls: { ...ADAPTIVE_V2_PILOT_MANIFEST.productControls, maxConcurrent: 1.5 } }],
    ['unsupported retention', { retention: { ...ADAPTIVE_V2_PILOT_MANIFEST.retention, logs: 'retain_payloads' } }],
    ['wrong manifest pin', { version: 'unsupported-manifest.v1' }],
    ['malformed model policy', { modelPolicies: [null] }],
    ['missing rollback policy', { rollback: null }],
    ['unsupported owner identity', { rollback: { ...ADAPTIVE_V2_PILOT_MANIFEST.rollback, ownerIdentityVersion: 'subject.v1' } }],
  ])('returns a bounded denial before I/O for malformed activation: %s', async (_label, override) => {
    const signal = masteryTestSignal
    const setup = await waitForMastery(signal, fixture())
    const activity = await waitForMastery(signal, addAdaptiveActivity(setup, 'malformed-activation'))
    await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    const provider = vi.fn()
    vi.stubGlobal('fetch', provider)
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'version' in override ? override.version : original.version)
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args('malformed-config', 80)
    onTestFinished(() => {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original)
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    })
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, override)
    await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'malformed-activation', ...attempt }))
      .resolves.toMatchObject({ kind: 'blocked', code: 'pilot_manifest_invalid', retryable: false }))
    expect(provider).not.toHaveBeenCalled()
    await waitForMastery(signal, expect(setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
      .resolves.toMatchObject({ page: [], isDone: true }))
  })

  test('revalidates the active Blueprint pointer before reservation and provider dispatch', async () => {
    const beforeReservation = await fixture()
    await beforeReservation.t.run(ctx => ctx.db.patch(beforeReservation.ids.voidId, { activeBlueprintRevisionId: undefined }))
    const { scorerVerdict: _firstVerdict, ...missingPointerRequest } = beforeReservation.args('missing-pointer', 80)
    await expect(beforeReservation.t.mutation(internal.learnV2Mastery.beginMasteryScoring, missingPointerRequest)).rejects.toThrow(/active Blueprint pointer/i)

    const beforeDispatch = await fixture()
    const { scorerVerdict: _secondVerdict, ...dispatchRequest } = beforeDispatch.args('stale-before-dispatch', 80)
    const reservation = await beforeDispatch.t.mutation(internal.learnV2Mastery.beginMasteryScoring, dispatchRequest)
    expect(reservation.kind).toBe('acquired')
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    await beforeDispatch.t.run(ctx => ctx.db.patch(beforeDispatch.ids.voidId, { activeBlueprintRevisionId: undefined }))
    await expect(beforeDispatch.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: reservation.jobId,
      leaseToken: reservation.leaseToken,
    })).rejects.toThrow(/active Blueprint pointer/i)

    const beforeCommit = await fixture()
    await beforeCommit.t.run(ctx => ctx.db.patch(beforeCommit.ids.voidId, { activeBlueprintRevisionId: undefined }))
    await expect(beforeCommit.t.mutation(legacyMasteryAttempt, beforeCommit.args('stale-before-commit', 80))).rejects.toThrow(/active Blueprint pointer/i)
  })

  test('fails closed when scored evidence revisions drift before attempt commit', async () => {
    const setup = await fixture()
    const { scorerVerdict: _verdict, ...request } = setup.args('evidence-drift', 80)
    const reservation = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    expect(reservation.kind).toBe('acquired')
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    const input = await setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, request)
    expect(input.kind).toBe('score')
    if (input.kind !== 'score') throw new Error('Expected scoring input')
    await setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: reservation.jobId, leaseToken: reservation.leaseToken })
    await setup.t.run(ctx => ctx.db.patch(setup.ids.sourceId, { recordRevision: 2 }))
    await expect(setup.t.mutation(legacyMasteryAttempt, {
      ...setup.args('evidence-drift', 80),
      scoringJobId: reservation.jobId,
      scoringLeaseToken: reservation.leaseToken,
      scoredSourceSnapshotIds: input.sourceSnapshotIds,
      scoredContentRevisionPins: input.contentRevisionPins,
    })).rejects.toThrow(/evidence pins do not match/i)
  })

  test('leaves legacy unscoped mastery read-only and creates the scoped projection', async () => {
    const { t, ids, args } = await fixture()
    const legacyRecordId = await t.run(ctx => ctx.db.insert('masteryRecords', {
      userId: OWNER.tokenIdentifier,
      objectiveId: ids.objectiveId,
      state: 'guided',
      recordRevision: 7,
      updatedAt: 1,
    }))
    const result = await t.mutation(legacyMasteryAttempt, args('scoped-projection', 80))
    expect(result).toMatchObject({ state: 'independent', replayed: false })
    const rows = await t.run(async (ctx) => ({
      legacy: await ctx.db.get(legacyRecordId),
      attempt: await ctx.db.get(result.attemptId),
      scoped: await ctx.db.query('masteryRecords')
        .withIndex('by_userId_and_blueprintRevisionId', q => q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintIdRevision))
        .unique(),
    }))
    expect(rows.legacy).not.toHaveProperty('blueprintRevisionId')
    expect(rows.legacy).toMatchObject({ state: 'guided', recordRevision: 7 })
    expect(rows.attempt).toMatchObject({
      blueprintRevisionId: ids.blueprintIdRevision,
      objectiveId: ids.objectiveId,
      sessionContentId: ids.contentId,
      studyPlanRevisionId: ids.planRevisionId,
      activityContractVersion: 'learn-v2.mastery-attempt.v1',
      providerVersion: 'openrouter-via-cloudflare-ai-gateway.v1',
      rubricVersion: 'learn-v2.assessment.v1',
      scorerVersion: 'learn-v2.mastery-scorer.v1',
      scorerModel: 'test/mastery-model',
      verifierVersionsJson: JSON.stringify(['test.verifier.v1']),
      sessionRevision: 7,
      contentRevision: 11,
      planRevision: 1,
      planRecordRevision: 5,
      blueprintRecordRevision: 3,
    })
    expect(JSON.parse(rows.attempt!.contentRevisionPinsJson!)).toMatchObject([{ sourceSnapshotId: String(ids.sourceId), sourceRevisionNumber: 1, sourceRecordRevision: 1, sourceRevision: null, excerptLocator: 'paragraph:1', verifierVersion: 'test.verifier.v1' }])
    expect(rows.scoped).toMatchObject({ blueprintRevisionId: ids.blueprintIdRevision, objectiveId: ids.objectiveId, scopeKey: await masteryScopeKey(OWNER.tokenIdentifier, ids.blueprintIdRevision, ids.objectiveId), state: 'independent' })
  })

  test('replays a legacy mastery receipt after source purge digests its raw fingerprint', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const { t, ids, args } = await fixture({ state: 'guided' })
    const request = args('purged-legacy-replay', 80)
    const result = await t.mutation(legacyMasteryAttempt, request)
    const raw = JSON.stringify({ command: 'submitMasteryAttempt', studySessionId: String(request.studySessionId),
      expectedSessionRevision: request.expectedSessionRevision, expectedContentRevision: request.expectedContentRevision,
      expectedPlanRecordRevision: request.expectedPlanRecordRevision, expectedBlueprintRecordRevision: request.expectedBlueprintRecordRevision,
      response: request.response, confidence: request.confidence })
    await t.run(ctx => ctx.db.patch(result.attemptId!, { requestFingerprint: raw }))
    const source = (await t.run(ctx => ctx.db.get(ids.sourceId)))!
    await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: request.tokenIdentifier, sourceIdentityId: source.sourceIdentityId })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await t.run(ctx => ctx.db.get(result.attemptId!)))?.requestFingerprint).toMatch(/^sha256:/)
    await expect(t.mutation(legacyMasteryAttempt, request)).resolves.toMatchObject({ attemptId: result.attemptId, scorePercent: 80 })
    await expect(t.mutation(legacyMasteryAttempt, { ...request, response: 'Changed work' })).rejects.toThrow('Idempotency key was already used for a different request')
  })

  test('appends one scoped before-and-after transition history row and replays it', async () => {
    const { t, ids, args } = await fixture({ state: 'guided' })
    const first = await t.mutation(legacyMasteryAttempt, args('transition-history', 80))
    const replay = await t.mutation(legacyMasteryAttempt, args('transition-history', 80))
    const attempts = await t.run(ctx => ctx.db.query('masteryAttempts')
      .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintIdRevision).eq('objectiveId', ids.objectiveId))
      .take(2))

    expect(replay).toMatchObject({ attemptId: first.attemptId, replayed: true })
    expect(attempts).toHaveLength(1)
    expect(attempts[0]).toMatchObject({
      masteryStateBefore: 'guided',
      masteryStateAfter: 'independent',
      masteryTransitionReason: 'unassisted_pass_independent',
      masteryTransitionVersion: 'learn-v2.mastery-transition.v1',
      masteryRecordRevision: 5,
      attemptedAt: expect.any(Number),
    })
  })

  test('commits at most one deterministic mastery projection for concurrent same-scope commands', async () => {
    const setup = await fixture()
    const secondSessionId = await setup.t.run(async (ctx) => {
      const now = Date.now()
      const sessionId = await ctx.db.insert('studySessions', { userId: OWNER.tokenIdentifier, studyPlanRevisionId: setup.ids.planRevisionId, primaryObjectiveId: setup.ids.objectiveId, status: 'in_progress', revision: 7, scheduledStartAt: now + 1, timezone: 'America/Toronto', placementKind: 'learning' })
      const contentId = await ctx.db.insert('sessionContent', { userId: OWNER.tokenIdentifier, studySessionId: sessionId, studyPlanRevisionId: setup.ids.planRevisionId, blueprintRevisionId: setup.ids.blueprintIdRevision, objectiveId: setup.ids.objectiveId, revision: 11, status: 'published', assessmentRubricSnapshot: rubric, providerModel: 'test/mastery-model', publicSourceAuditStatus: 'web_tracked', publicSourceSnapshotIds: [setup.ids.sourceId], createdAt: now, publishedAt: now })
      await ctx.db.patch(sessionId, { startedSessionContentId: contentId, startedSessionContentRevision: 11 })
      await ctx.db.insert('sessionContentBlocks', { userId: OWNER.tokenIdentifier, sessionContentId: contentId, order: 1, kind: 'independent_application', content: 'Apply the evidence to another novel case.' })
      const excerpt = await ctx.db.query('learnSourceExcerpts').withIndex('by_userId_and_sourceSnapshotId', q => q.eq('userId', OWNER.tokenIdentifier).eq('sourceSnapshotId', setup.ids.sourceId)).unique()
      const claimId = await ctx.db.insert('sessionContentClaims', { userId: OWNER.tokenIdentifier, sessionContentId: contentId, order: 1, claim: 'The evidence supports another answer.', verifierVersion: 'test.verifier.v1', confidence: 0.9 })
      await ctx.db.insert('learnClaimSupports', { userId: OWNER.tokenIdentifier, sessionContentClaimId: claimId, sourceExcerptId: excerpt!._id, sourceSnapshotId: setup.ids.sourceId, entailment: 'entailed', verifierVersion: 'test.verifier.v1', confidence: 0.9, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
      return sessionId
    })
    const [first, second] = await Promise.allSettled([
      setup.t.mutation(legacyMasteryAttempt, setup.args('scope-race-a', 80)),
      setup.t.mutation(legacyMasteryAttempt, { ...setup.args('scope-race-b', 80), studySessionId: secondSessionId }),
    ])
    expect([first.status, second.status]).toEqual(['fulfilled', 'fulfilled'])
    const scopeKey = await masteryScopeKey(OWNER.tokenIdentifier, setup.ids.blueprintIdRevision, setup.ids.objectiveId)
    const records = await setup.t.run(ctx => ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeKey)).take(2))
    const history = await setup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', setup.ids.blueprintIdRevision).eq('objectiveId', setup.ids.objectiveId)).take(3))
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ blueprintRevisionId: setup.ids.blueprintIdRevision, objectiveId: setup.ids.objectiveId, scopeKey, recordRevision: 2 })
    expect(history.sort((a, b) => a.masteryRecordRevision! - b.masteryRecordRevision!)).toMatchObject([
      { masteryStateBefore: 'unseen', masteryStateAfter: 'independent', masteryRecordRevision: 1 },
      { masteryStateBefore: 'independent', masteryStateAfter: 'independent', masteryRecordRevision: 2 },
    ])
  })

  test('records monotonic server-observed hint/reveal use and denies another owner', async () => {
    const { t, owner, ids } = await fixture()
    expect((await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }))!.blocks.map(block => block.kind)).not.toContain('faded_example')
    const hint = await owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 7, kind: 'substantive_hint' })
    expect(hint).toMatchObject({ revision: 8, replayed: false, assistance: { content: 'Substantive hint.' } })
    expect((await owner.query(api.learnV2SessionContent.getSessionContent, { studySessionId: ids.sessionId }))!.blocks.map(block => block.kind)).toContain('faded_example')
    expect(await owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 8, kind: 'substantive_hint' })).toMatchObject({ revision: 8, replayed: true })
    await t.withIdentity(OTHER).mutation(api.users.upsertUser, {})
    await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: OTHER.tokenIdentifier, enabled: true })
    await expect(t.withIdentity(OTHER).mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 8, kind: 'answer_reveal' })).rejects.toThrow(/Study session not found|unavailable/)
    expect(await owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 8, kind: 'answer_reveal' })).toMatchObject({ revision: 9, replayed: false, assistance: { content: 'Revealed worked answer.' } })
  })

  test('serializes assistance against scoring so a pass cannot outrun its assistance cap', async () => {
    const setup = await fixture()
    const [assistance, scoring] = await Promise.allSettled([
      setup.owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: setup.ids.sessionId, expectedSessionRevision: 7, kind: 'substantive_hint' }),
      setup.t.mutation(legacyMasteryAttempt, setup.args('assistance-score-race', 100)),
    ])
    expect([assistance.status, scoring.status].filter(status => status === 'fulfilled')).toHaveLength(1)
    const state = await setup.t.run(async ctx => ({
      attempts: await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'assistance-score-race')).take(2),
      session: await ctx.db.get(setup.ids.sessionId),
    }))
    if (state.attempts.length === 1) {
      expect(state.attempts[0]).toMatchObject({ usedHint: false, masteryStateAfter: 'independent' })
      expect(state.session).toMatchObject({ status: 'completed' })
      expect(state.session?.substantiveHintUsedAt).toBeUndefined()
    }
    else {
      expect(state.session).toMatchObject({ status: 'in_progress', substantiveHintUsedAt: expect.any(Number) })
    }
  })

  test('does not let confidence or observational client fields raise mastery', async () => {
    const confidence = await fixture()
    await expect(confidence.t.mutation(legacyMasteryAttempt, { ...confidence.args('high-confidence-fail', 79), confidence: 5 })).resolves.toMatchObject({ state: 'needs_review' })

    const observations = await fixture()
    await expect(observations.t.mutation(legacyMasteryAttempt, {
      ...observations.args('observations-only', 100),
      timeOnPageMs: 60_000,
      clickCount: 12,
      contentViews: 5,
      planningRationale: 'I feel ready.',
      unverifiedKnowledge: 'claimed',
    } as never)).rejects.toThrow()
    expect(await observations.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'observations-only')).take(1))).toEqual([])
  })

  test('scores through the authenticated server action and replays before provider dispatch', async () => {
    const { owner, args } = await fixture()
    const internalArgs = args('public-submit', 80)
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = internalArgs
    const provider = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ id: 'score-1', model: 'test/mastery-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: verdict(80).criterionResults, misconceptionTags: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', provider)
    process.env.OPENROUTER_API_KEY = 'test-key'
    process.env.CF_ACCOUNT_ID = 'test-account'
    process.env.CLOUDFLARE_AI_GATEWAY_ID = 'test-gateway'
    onTestFinished(() => {
      delete process.env.OPENROUTER_API_KEY
      delete process.env.CF_ACCOUNT_ID
      delete process.env.CLOUDFLARE_AI_GATEWAY_ID
      vi.unstubAllGlobals()
    })
    await expect(owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).resolves.toMatchObject({ scorePercent: 80, state: 'independent', replayed: false })
    await expect(owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).resolves.toMatchObject({ scorePercent: 80, state: 'independent', replayed: true })
    expect(provider).toHaveBeenCalledTimes(1)
    const request = provider.mock.calls[0]![1] as RequestInit
    expect(request.headers).toMatchObject({ 'cf-aig-max-attempts': '1', 'cf-aig-collect-log-payload': 'false', 'cf-aig-skip-cache': 'true' })
    expect(JSON.parse(String(request.body))).toMatchObject({ max_tokens: 1_200, provider: { allow_fallbacks: false, zdr: true, data_collection: 'deny' } })
  })

  test('rejects provider prose before any attempt, mastery, or feedback commit', async () => {
    const setup = await fixture()
    const internalArgs = setup.args('provider-prose-rejected', 80)
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = internalArgs
    const provider = vi.fn(async () => new Response(JSON.stringify({
      id: 'unsafe-score', model: 'test/mastery-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: verdict(80).criterionResults.map(row => ({ ...row, rationale: 'Untrusted provider prose.' })), misconceptionTags: [], rationale: 'Root-level provider prose.' }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', provider)
    process.env.OPENROUTER_API_KEY = 'test-key'; process.env.CF_ACCOUNT_ID = 'test-account'; process.env.CLOUDFLARE_AI_GATEWAY_ID = 'test-gateway'
    onTestFinished(() => {
      delete process.env.OPENROUTER_API_KEY; delete process.env.CF_ACCOUNT_ID; delete process.env.CLOUDFLARE_AI_GATEWAY_ID
      vi.unstubAllGlobals()
    })
    await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).rejects.toThrow(/invalid output/i)
    const state = await setup.t.run(async ctx => ({
      attempts: await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', publicArgs.idempotencyKey)).take(2),
      records: await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2),
      activityFeedback: await ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2),
    }))
    expect(state).toEqual({ attempts: [], records: [], activityFeedback: [] })
    expect(provider).toHaveBeenCalledTimes(1)
  })

  test('replays a completed attempt carrying the exact legacy raw fingerprint without provider I/O', async () => {
    const { t, owner, args } = await fixture()
    const internalArgs = args('legacy-completed-attempt', 80)
    const recorded = await t.mutation(legacyMasteryAttempt, internalArgs)
    await t.run(ctx => ctx.db.patch(recorded.attemptId, {
      requestFingerprint: legacyFingerprint(internalArgs),
      criterionResultsJson: JSON.stringify(internalArgs.scorerVerdict.criterionResults.map(row => ({ ...row, rationale: 'Legacy provider prose must not replay.' }))),
      misconceptionTagsJson: JSON.stringify(['legacy-open-tag', 'evidence_mismatch']),
      feedbackTemplateVersion: undefined,
      misconceptionTaxonomyVersion: undefined,
    }))
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = internalArgs
    const provider = vi.fn()
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const replay = await owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(replay).toMatchObject({ status: 'completed', attemptId: recorded.attemptId, replayed: true, feedback: { templateVersion: 'learn-adaptive.feedback-templates.v1', taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1', criterionResults: [], misconceptionTags: ['evidence_mismatch'] } })
    expect(JSON.stringify(replay)).not.toContain('Legacy provider prose')
    expect(JSON.stringify(replay)).not.toContain('legacy-open-tag')
    expect(JSON.stringify(replay)).not.toContain('Core correctness.')
    expect(JSON.stringify(replay)).not.toContain('Boundary correctness.')
    expect(JSON.stringify(replay)).not.toContain('Complete correctness.')
    expect(provider).not.toHaveBeenCalled()
  })

  test('reacquires and backfills a legacy pre-dispatch job before any provider I/O', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _verdict, ...request } = args('legacy-pre-dispatch', 80)
    const first = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (first.kind !== 'acquired') throw new Error('Expected scoring lease')
    await t.run(ctx => ctx.db.patch(first.jobId, {
      status: 'queued', requestFingerprint: legacyFingerprint(request), leaseToken: undefined, leaseExpiresAt: undefined,
      inputDigest: undefined, providerVersion: undefined, providerPolicyVersion: undefined, providerRequestVersion: undefined,
      providerJobVersion: undefined, providerPayloadPolicyVersion: undefined, providerLogPolicyVersion: undefined,
      providerRetentionPolicyVersion: undefined, providerDeletionPolicyVersion: undefined, providerTimeoutPolicyVersion: undefined,
      providerQuotaPolicyVersion: undefined, providerPilotManifestVersion: undefined, providerRequestDigest: undefined,
      providerRequestBytes: undefined, providerMaxRequestBytes: undefined, providerMaxResponseBytes: undefined,
      providerMaxOutputTokens: undefined, providerTimeoutMs: undefined, providerCostCeilingUsd: undefined,
    }))
    const reacquired = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    expect(reacquired).toMatchObject({ kind: 'acquired', jobId: first.jobId })
    const migrated = await t.run(ctx => ctx.db.get(first.jobId))
    expect(migrated).toMatchObject({
      requestFingerprint: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      providerRequestVersion: ADAPTIVE_V2_PILOT_MANIFEST.requestVersion,
      providerQuotaPolicyVersion: ADAPTIVE_V2_PILOT_MANIFEST.quotaVersion,
      providerRequestDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      checkpoint: 'reserved',
    })
    expect(JSON.stringify(migrated)).not.toContain(request.response)
  })

  test('projects only a bounded adaptive admission result, never V2 mastery or feedback authority', () => {
    const mapped = toAdaptiveSubmissionAdmission({
      status: 'completed', attemptId: 'attempt-reference' as never, scorePercent: 100, state: 'independent', nextReviewAt: 123,
      feedback: { templateVersion: 'learn-adaptive.feedback-templates.v1', taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1', criterionResults: [{ key: 'secret', label: 'Secret', awarded: true, template: 'criterion_met', message: 'Secret: criterion met.' }], misconceptionTags: ['evidence_mismatch'], misconceptionFeedback: [{ tag: 'evidence_mismatch', template: 'evidence_insufficient', message: 'The available evidence is not sufficient to score this response.' }] }, replayed: false,
    })
    expect(mapped).toEqual({ kind: 'accepted', status: 'completed', attemptReference: 'attempt-reference', replayed: false })
    expect(JSON.stringify(mapped)).not.toMatch(/score|mastery|feedback|rationale|nextReview|receipt|revision/)
  })

  test('records the versioned minimized request ledger before provider I/O without raw payloads', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _verdict, ...request } = args('request-ledger', 80)
    const reservation = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    expect(reservation.kind).toBe('acquired')
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    const job = await t.run(ctx => ctx.db.get(reservation.jobId))
    expect(job).toMatchObject({
      providerRequestVersion: 'adaptive-v2-mastery-request.v1',
      providerVersion: 'openrouter-via-cloudflare-ai-gateway.v1',
      providerJobVersion: 'learn-v2.mastery-scoring-job.v1',
      providerPayloadPolicyVersion: 'learn-v2.mastery-minimized-payload.v1',
      providerLogPolicyVersion: 'metadata-only-no-payload.v1',
      providerRetentionPolicyVersion: 'zero_data_retention_requested',
      providerDeletionPolicyVersion: 'delete_with_v2_job_on_account_deletion',
      providerTimeoutMs: 90_000,
      providerMaxRequestBytes: 48_000,
      providerMaxResponseBytes: 32_000,
      providerMaxOutputTokens: 1_200,
      providerRequestDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      providerRequestBytes: expect.any(Number),
      checkpoint: 'reserved',
    })
    expect(JSON.stringify(job)).not.toContain(request.response)
    expect(JSON.stringify(job)).not.toContain('learnerResponse')
  })

  test('returns typed adaptive gate and pending-pilot outcomes without jobs, attempts, or provider I/O', async () => {
    const { t, owner, ids, args } = await fixture()
    const activity = await t.run(async (ctx) => {
      const support = await ctx.db.query('learnClaimSupports').withIndex('by_userId_and_sessionContentClaimId').take(1)
      const claim = await ctx.db.query('sessionContentClaims').withIndex('by_userId_and_sessionContentId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('sessionContentId', ids.contentId)).unique()
      if (!support[0] || !claim) throw new Error('Expected evidence fixture')
      const threadId = await ctx.db.insert('learningThreads', { userId: OWNER.tokenIdentifier, originalNeed: 'Practice safely', intent: 'master', availableTime: '15', authorityKind: 'v2_mission', learningVoidId: ids.voidId, sourceScope: { kind: 'none' }, evidenceState: 'ready', lifecycle: 'active', revision: 1, createdAt: 1, updatedAt: 1 })
      const activityDocumentId = await ctx.db.insert('learningThreadActivities', {
        userId: OWNER.tokenIdentifier, threadId, activityId: 'adaptive-scored-1', boundaryOrdinal: 1, planRevision: 1, activityClass: 'factual', status: 'submitted',
        planVersion: 'learn-adaptive.activity-plan.v1', replayVersion: 'learn-adaptive.activity-replay.v1', contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', validationVersion: 'learn-adaptive.primitive-validation.v1', sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1', fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
        intent: 'master', objectiveId: ids.objectiveId, purpose: 'Demonstrate mastery.', reasonCode: 'pilot_scoring', primitivePlan: [], requiredAction: { kind: 'submit_response', label: 'Submit' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'server_scored', responseFormat: 'short_text', passingScorePercent: 80 }, fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Saved', body: 'Try later.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' }, accessibilityMetadata: { heading: 'Practice', instructions: 'Answer.', focusTargetTestId: 'adaptive-scored', liveRegionMode: 'polite' }, learningVoidId: ids.voidId, blueprintRevisionId: ids.blueprintIdRevision, sessionContentId: ids.contentId,
        evidenceReferences: [{ claimId: claim._id, supportId: support[0]._id, sourceSnapshotId: ids.sourceId, sourceSnapshotRevision: 1, sourceRecordRevision: 1, sourceEffectiveStatus: 'user_accepted', verifierVersion: 'test.verifier.v1', integrityState: 'accepted' }], generationInputs: { sessionContentRevision: 11, sessionContentInputDigest: null, generatorVersion: null }, decisionInputs: { intentRevision: 1, routerVersion: 'v1', availableTime: '15', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(ids.sourceId), effectiveStatus: 'user_accepted', recordRevision: 1 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: 4 }, replacesActivityId: null, canonicalInputSnapshot: '{}', inputDigest: `sha256:${'a'.repeat(64)}`, createdAt: 1, updatedAt: 1,
      })
      await ctx.db.patch(threadId, { currentActivityId: activityDocumentId })
      return { threadId }
    })
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = args('adaptive-pilot-pending', 80)
    const provider = vi.fn()
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => {
      delete process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST
      vi.unstubAllGlobals()
    })
    await expect(owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'adaptive-scored-1', ...attempt }))
      .resolves.toMatchObject({ kind: 'denied', code: 'adaptive_gate_unavailable' })
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST = 'adaptive-v2-pilot.v1'
    await expect(owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'adaptive-scored-1', ...attempt }))
      .resolves.toMatchObject({ kind: 'blocked', code: 'pilot_manifest_not_approved' })
    expect(provider).not.toHaveBeenCalled()
    expect(await t.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', attempt.idempotencyKey)).unique())).toBeNull()
    expect(await t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', attempt.idempotencyKey)).unique())).toBeNull()

    const completed = args('adaptive-replay-after-revocation', 80)
    await t.mutation(legacyMasteryAttempt, completed)
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    const { tokenIdentifier: _completedToken, scorerVerdict: _completedVerdict, ...completedAttempt } = completed
    const revokedReplay = await owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'adaptive-scored-1', ...completedAttempt })
    expect(revokedReplay).toMatchObject({ kind: 'denied', code: 'adaptive_gate_unavailable' })
    expect(JSON.stringify(revokedReplay)).not.toMatch(/feedback|scorePercent|state|attemptReference/)
    expect(provider).not.toHaveBeenCalled()
  })

  test('admits only one concurrent provider dispatch and blocks ambiguous retries', async () => {
    const concurrent = await fixture()
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...publicArgs } = concurrent.args('concurrent', 80)
    let release!: (response: Response) => void
    const delayed = new Promise<Response>((resolve) => { release = resolve })
    const provider = vi.fn(() => delayed)
    vi.stubGlobal('fetch', provider)
    process.env.OPENROUTER_API_KEY = 'test-key'; process.env.CF_ACCOUNT_ID = 'test-account'; process.env.CLOUDFLARE_AI_GATEWAY_ID = 'test-gateway'
    onTestFinished(() => {
      delete process.env.OPENROUTER_API_KEY; delete process.env.CF_ACCOUNT_ID; delete process.env.CLOUDFLARE_AI_GATEWAY_ID
      vi.unstubAllGlobals()
    })
    const first = concurrent.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1))
    await expect(concurrent.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).resolves.toEqual({ status: 'in_progress', replayed: false })
    release(new Response(JSON.stringify({ id: 'score-concurrent', model: 'test/mastery-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: verdict(80).criterionResults, misconceptionTags: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200 }))
    await expect(first).resolves.toMatchObject({ status: 'completed', state: 'independent' })
    expect(provider).toHaveBeenCalledTimes(1)

    const ambiguous = await fixture()
    const { tokenIdentifier: _token2, scorerVerdict: _verdict2, ...ambiguousArgs } = ambiguous.args('ambiguous', 80)
    provider.mockImplementationOnce(async () => { throw new Error('connection ended after dispatch') })
    await expect(ambiguous.owner.action(api.learnV2Mastery.submitMasteryAttempt, ambiguousArgs)).rejects.toThrow(/connection ended/)
    await expect(ambiguous.owner.action(api.learnV2Mastery.submitMasteryAttempt, ambiguousArgs)).resolves.toMatchObject({ status: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false })
    expect(provider).toHaveBeenCalledTimes(2)
  })

  test('blocks a stalled adaptive provider at the 90-second deadline without redispatch or inferred mastery', async () => {
    const signal = masteryTestSignal
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-30T16:00:00.000Z'))
    const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    // Native AbortSignal.timeout can bypass fake timers. Instrument only the
    // clock boundary; the provider receives and rejects on a real abort signal.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((delay) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Provider deadline elapsed', 'TimeoutError')), delay)
      return controller.signal
    })
    let providerSignal: AbortSignal | null = null
    let dispatched!: () => void
    const dispatchObserved = new Promise<void>((resolve) => { dispatched = resolve })
    const provider = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      if (!init?.signal) throw new Error('Expected a provider deadline signal')
      providerSignal = init.signal
      init.signal.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      dispatched()
    }))
    vi.stubGlobal('fetch', provider)
    onTestFinished(() => {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
      vi.unstubAllEnvs()
      timeout.mockRestore()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    })
    const setup = await waitForMastery(signal, fixture())
    const activity = await waitForMastery(signal, addAdaptiveActivity(setup, 'adaptive-provider-timeout'))
    await waitForMastery(signal, setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true }))
    // Test-only approval configuration; all admission and quota policy code
    // remains real, and this test owns manifest cleanup.
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true,
      cohort: { ...originalManifest.cohort, subjectHashes: ['sha256:6457ca8dca6676a27a6948bfc1a2f01f6f8e3f7f204da3ff4deff782b6691c95'] },
      modelPolicies: [{ model: 'test/mastery-model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
      productControls: { ...originalManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
      rollback: { ...originalManifest.rollback, ownerSubjectHash: `sha256:${'c'.repeat(64)}` },
    })
    vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', 'adaptive-v2-pilot.v1')
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('CF_ACCOUNT_ID', 'test-account')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    const { tokenIdentifier: _token, scorerVerdict: _verdict, ...attempt } = setup.args('adaptive-provider-timeout-key', 80)
    await waitForMastery(signal, setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { submittedResponse: attempt.response, submittedConfidence: attempt.confidence })))
    const request = { threadId: activity.threadId, activityId: 'adaptive-provider-timeout', ...attempt }
    const exportPage = async (collection: 'learnActivityEvents' | 'masteryAttempts' | 'masteryRecords') => setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(setup.owner), collection, paginationOpts: { cursor: null, numItems: 8 } })
    let settled = false
    const submission = setup.owner.action(api.learnAdaptive.submitResponse, request).finally(() => { settled = true })
    await waitForMastery(signal, Promise.race([dispatchObserved, submission.then((result) => {
      throw new Error(`Expected stalled provider dispatch, received ${JSON.stringify(result)}`)
    })]))
    expect(timeout).toHaveBeenCalledExactlyOnceWith(90_000)
    expect(provider).toHaveBeenCalledTimes(1)
    const dispatchExport = await waitForMastery(signal, setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
    expect(dispatchExport.page).toEqual([expect.objectContaining({
      providerProductPolicyVersion: 'adaptive-v2-product-budget.utc-hour-day.v1',
      providerRollbackPolicyVersion: 'adaptive-v2-provider-rollback.v1',
      providerReservationAttempt: 1,
      providerReservedMicroUsd: 4920,
      providerReservationStatus: 'outstanding',
    })])
    expect(dispatchExport.page[0]).not.toHaveProperty('providerActualCostUsd')
    await waitForMastery(signal, vi.advanceTimersByTimeAsync(89_999))
    expect(providerSignal).toMatchObject({ aborted: false })
    expect(settled).toBe(false)
    await waitForMastery(signal, vi.advanceTimersByTimeAsync(1))
    expect(providerSignal).toMatchObject({ aborted: true, reason: { name: 'TimeoutError' } })
    await waitForMastery(signal, expect(submission).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false }))
    const ambiguousExport = await waitForMastery(signal, setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await waitForMastery(signal, authorizeExport(setup.owner)), collection: 'learnJobs', paginationOpts: { cursor: null, numItems: 8 } }))
    expect(ambiguousExport.page).toEqual([expect.objectContaining({ providerReservedMicroUsd: 4920, providerReservationStatus: 'ambiguous' })])
    const events = await waitForMastery(signal, exportPage('learnActivityEvents'))
    expect(events.isDone).toBe(true)
    expect(events.page).toEqual([
      expect.objectContaining({ threadId: activity.threadId, eventType: 'meaningful_response', eventVersion: 'meaningful_response.v1', metadata: { activityClass: 'factual', boundaryOrdinal: 1, planRevision: 1 } }),
      expect.objectContaining({ threadId: activity.threadId, eventType: 'provider_ambiguity', eventVersion: 'provider_ambiguity.v1', metadata: { providerStage: 'reconciliation' } }),
    ])
    for (const event of events.page) expect(event).not.toHaveProperty('dedupeKeyHash')
    expect(JSON.stringify(events.page)).not.toContain(attempt.response)
    expect(JSON.stringify(events.page)).not.toContain(attempt.idempotencyKey)
    for (let retry = 0; retry < 2; retry++) {
      await waitForMastery(signal, expect(setup.owner.action(api.learnAdaptive.submitResponse, request)).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false }))
    }
    expect(provider).toHaveBeenCalledTimes(1)
    expect(await waitForMastery(signal, exportPage('learnActivityEvents'))).toEqual(events)
    expect(await waitForMastery(signal, exportPage('masteryAttempts'))).toMatchObject({ page: [], isDone: true })
    expect(await waitForMastery(signal, exportPage('masteryRecords'))).toMatchObject({ page: [], isDone: true })
  })

  test('turns an expired post-dispatch lease into a reconciliation block', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _scorerVerdict, ...request } = args('crashed-dispatch', 80)
    const reservation = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    expect(reservation.kind).toBe('acquired')
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    await t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: reservation.jobId, leaseToken: reservation.leaseToken })
    await t.run(ctx => ctx.db.patch(reservation.jobId, { leaseExpiresAt: Date.now() - 1 }))
    await expect(t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false })
    await expect(t.run(ctx => ctx.db.get(reservation.jobId))).resolves.toMatchObject({ status: 'blocked', terminalReason: 'provider_outcome_requires_reconciliation' })
  })

  test('emits a bounded provider failure when linked work returns to the pre-dispatch queue', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-provider-failure')
    const { scorerVerdict: _verdict, ...request } = setup.args('adaptive-provider-failure-key', 80)
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken, outcome: 'not_dispatched' })
    const events = await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(4))
    expect(events).toEqual([expect.objectContaining({ eventType: 'provider_failure', eventVersion: 'provider_failure.v1', metadata: { providerStage: 'reservation' } })])
    expect(JSON.stringify(events)).not.toContain(request.response)
  })

  test('preserves a definitive provider response as outcome-stage failure telemetry', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-definitive-failure')
    const { scorerVerdict: _verdict, ...request } = setup.args('adaptive-definitive-failure-key', 80)
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.finishMasteryScoringFailure, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken, outcome: 'definitive_failure' })
    expect(await setup.t.run(ctx => ctx.db.get(acquired.jobId))).toMatchObject({ status: 'queued', terminalReason: 'provider_definitive_failure' })
    const events = await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(2))
    expect(events).toEqual([expect.objectContaining({ eventType: 'provider_failure', reasonCode: 'provider_definitive_failure', metadata: { providerStage: 'outcome' } })])
  })

  test('cron recovery requeues only expired pre-dispatch work and blocks ambiguous provider work', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _scorerVerdict, ...preDispatchRequest } = args('recovery-pre-dispatch', 80)
    const preDispatch = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, preDispatchRequest)
    if (preDispatch.kind !== 'acquired') throw new Error('Expected scoring lease')
    await t.run(ctx => ctx.db.patch(preDispatch.jobId, { leaseExpiresAt: Date.now() - 1 }))

    const { scorerVerdict: _scorerVerdict2, ...postDispatchRequest } = args('recovery-post-dispatch', 80)
    const postDispatch = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, postDispatchRequest)
    if (postDispatch.kind !== 'acquired') throw new Error('Expected scoring lease')
    await t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: postDispatch.jobId, leaseToken: postDispatch.leaseToken })
    await t.run(ctx => ctx.db.patch(postDispatch.jobId, { leaseExpiresAt: Date.now() - 1 }))

    const pass0 = await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})
    const pass1 = await t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, { statusIndex: 1 })
    expect(pass0).toEqual({ recovered: 1, blocked: 0 })
    expect(pass1).toEqual({ recovered: 0, blocked: 1 })
    await expect(t.run(ctx => ctx.db.get(preDispatch.jobId))).resolves.toMatchObject({ status: 'queued', terminalReason: 'provider_not_dispatched' })
    await expect(t.run(ctx => ctx.db.get(postDispatch.jobId))).resolves.toMatchObject({ status: 'blocked', terminalReason: 'provider_outcome_requires_reconciliation' })
  })

  test('atomically projects an ambiguous linked V2 job as reconciliation-needed without inventing learning state', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-reconciliation')
    const { scorerVerdict: _verdict, ...request } = setup.args('adaptive-reconciliation-key', 80)
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken })
    await setup.t.run(ctx => ctx.db.patch(acquired.jobId, { leaseExpiresAt: Date.now() - 1 }))

    const exportPage = async (collection: 'learnActivityEvents' | 'masteryAttempts' | 'masteryRecords') => setup.owner.query(api.dataExport.getUserDataPage, { authorizationId: await authorizeExport(setup.owner), collection, paginationOpts: { cursor: null, numItems: 8 } })
    const attemptsBeforeRecovery = await exportPage('masteryAttempts')
    const masteryBeforeRecovery = await exportPage('masteryRecords')
    expect(attemptsBeforeRecovery).toMatchObject({ page: [], isDone: true })
    expect(masteryBeforeRecovery).toMatchObject({ page: [], isDone: true })
    await expect(setup.t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})).resolves.toMatchObject({ blocked: 1 })
    const state = await setup.t.run(async ctx => ({
      job: await ctx.db.get(acquired.jobId),
      activity: await ctx.db.get(activity.activityDocumentId),
      attempts: await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', request.idempotencyKey)).take(2),
      records: await ctx.db.query('masteryRecords').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2),
      session: await ctx.db.get(setup.ids.sessionId),
    }))
    expect(state.job).toMatchObject({ status: 'blocked', terminalReason: 'provider_outcome_requires_reconciliation' })
    expect(state.activity).toMatchObject({ status: 'reconciling', scoringJobId: acquired.jobId, submittedResponse: request.response, reconciliationReason: 'provider_outcome_requires_reconciliation', recoveryFeedback: { templateVersion: 'learn-adaptive.feedback-templates.v1', template: 'provider_unavailable', message: 'Your response was saved. Scoring needs review, and no mastery change was made.' } })
    expect(state.attempts).toEqual([])
    expect(state.records).toEqual([])
    expect(state.session).toMatchObject({ status: 'in_progress', revision: 7 })
    expect(await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(8))).toEqual([
      expect.objectContaining({ eventType: 'provider_ambiguity', eventVersion: 'provider_ambiguity.v1', metadata: { providerStage: 'reconciliation' } }),
    ])
    const ambiguityExport = await exportPage('learnActivityEvents')
    expect(ambiguityExport.isDone).toBe(true)
    expect(ambiguityExport.page).toEqual([
      expect.objectContaining({ threadId: activity.threadId, eventType: 'provider_ambiguity', eventVersion: 'provider_ambiguity.v1', metadata: { providerStage: 'reconciliation' } }),
    ])
    expect(ambiguityExport.page[0]).not.toHaveProperty('dedupeKeyHash')
    expect(JSON.stringify(ambiguityExport.page)).not.toContain(request.response)
    expect(JSON.stringify(ambiguityExport.page)).not.toContain(request.idempotencyKey)
    await expect(setup.t.mutation(internal.learnV2Mastery.recoverExpiredMasteryScoringJobs, {})).resolves.toEqual({ recovered: 0, blocked: 0 })
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.ids.sessionId, { revision: 8 })
      await ctx.db.patch(activity.activityDocumentId, { status: 'ended' })
      await ctx.db.patch(activity.threadId, { currentActivityId: undefined })
    })
    await expect(setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)).resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false })
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({ status: 'ended', reconciliationReason: 'provider_outcome_requires_reconciliation' })
    expect(await setup.t.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', request.idempotencyKey)).take(2))).toHaveLength(1)
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST = 'expired-or-revoked-manifest'
    const { tokenIdentifier: _token, ...publicRequest } = request
    onTestFinished(() => { delete process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST })
    for (let retry = 0; retry < 2; retry++) {
      await expect(setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'adaptive-reconciliation', ...publicRequest }))
        .resolves.toMatchObject({ kind: 'blocked', code: 'provider_outcome_requires_reconciliation', retryable: false })
    }
    expect(await exportPage('learnActivityEvents')).toEqual(ambiguityExport)
    expect(await exportPage('masteryAttempts')).toEqual(attemptsBeforeRecovery)
    expect(await exportPage('masteryRecords')).toEqual(masteryBeforeRecovery)
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({ status: 'ended', reconciliationReason: 'provider_outcome_requires_reconciliation' })
  })

  test('commits one server-rendered feedback projection for a linked authoritative attempt and replays it', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-feedback')
    await setup.t.run(ctx => ctx.db.patch(activity.threadId, { unresolvedPoint: 'Check a second case independently.' }))
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: null })
    const command = setup.args('adaptive-feedback-key', 80)
    const { scorerVerdict: _verdict, ...request } = command
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    const input = await setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, request)
    if (input.kind !== 'score') throw new Error('Expected scoring input')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken })
    const result = await setup.t.mutation(legacyMasteryAttempt, {
      ...command,
      scorerVerdict: { ...command.scorerVerdict, misconceptionTags: ['missing_required_step'] },
      scoringJobId: acquired.jobId,
      scoringLeaseToken: acquired.leaseToken,
      providerResponseId: 'provider-response-private',
      scoredSourceSnapshotIds: input.sourceSnapshotIds,
      scoredContentRevisionPins: input.contentRevisionPins,
    })
    const expectedStoredProjection = projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: command.scorerVerdict.criterionResults,
      misconceptionTags: ['missing_required_step'],
    })
    expect(result.feedback).toMatchObject({
      templateVersion: 'learn-adaptive.feedback-templates.v1',
      taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
      misconceptionTags: ['missing_required_step'],
      criterionResults: [],
    })
    const state = await setup.t.run(async ctx => ({ activity: await ctx.db.get(activity.activityDocumentId), attempt: await ctx.db.get(result.attemptId) }))
    expect(state.activity).toMatchObject({ status: 'feedback', scoringJobId: acquired.jobId, masteryAttemptId: result.attemptId, feedbackProjection: expectedStoredProjection })
    expect(state.attempt).toMatchObject({ misconceptionTagsJson: JSON.stringify(['missing_required_step']), feedbackTemplateVersion: 'learn-adaptive.feedback-templates.v1', misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1', feedbackProjectionJson: JSON.stringify(expectedStoredProjection) })
    expect(JSON.parse(state.attempt!.criterionResultsJson!)).toEqual(command.scorerVerdict.criterionResults)
    expect(JSON.stringify(result.feedback)).not.toContain('Core correctness.')
    expect(JSON.stringify(result.feedback)).not.toContain('Boundary correctness.')
    expect(JSON.stringify(result.feedback)).not.toContain('Complete correctness.')
    expect(JSON.stringify(state)).not.toContain('provider-response-private')
    const committedEvents = await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(8))
    expect(committedEvents.map(event => event.eventType)).toEqual(['activity_completed', 'representative_pass'])
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({
      completion: { status: 'passed', basis: 'server_scored_representative_task', activityId: 'adaptive-feedback' },
      nextAction: { kind: 'recover', activityId: 'adaptive-feedback' },
    })
    expect(await setup.t.run(ctx => ctx.db.get(activity.threadId))).toMatchObject({
      unresolvedPoint: 'Check a second case independently.',
      nextAction: { kind: 'open_v2_mission', reasonCode: 'representative_pass', activityId: 'adaptive-feedback' },
    })
    const representative = committedEvents[1]!
    await setup.t.run(ctx => ctx.db.patch(representative._id, { dedupeKeyHash: `sha256:${'0'.repeat(64)}` }))
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: null })
    await setup.t.run(ctx => ctx.db.patch(representative._id, { dedupeKeyHash: representative.dedupeKeyHash }))
    await setup.t.run(ctx => ctx.db.patch(result.attemptId, { serverScorePercent: 20 }))
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: null })
    await setup.t.run(ctx => ctx.db.patch(result.attemptId, { serverScorePercent: 80 }))
    const swappedAttemptId = await setup.t.run(async (ctx) => {
      const { _id: _id, _creationTime: _creationTime, ...copy } = (await ctx.db.get(result.attemptId))!
      return await ctx.db.insert('masteryAttempts', { ...copy, idempotencyKey: 'swapped-representative-attempt' })
    })
    await setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { masteryAttemptId: swappedAttemptId }))
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: null })
    await setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, { masteryAttemptId: result.attemptId }))
    await setup.t.run(ctx => ctx.db.patch(acquired.jobId, { checkpoint: 'attempt:unrelated' }))
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: null })
    await setup.t.run(ctx => ctx.db.patch(acquired.jobId, { checkpoint: `attempt:${String(result.attemptId)}` }))
    expect(await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })).toMatchObject({ completion: { status: 'passed' } })
    expect(JSON.stringify(committedEvents)).not.toContain(request.response)
    expect(JSON.stringify(committedEvents)).not.toContain('provider-response-private')
    await setup.t.run(ctx => ctx.db.patch(activity.threadId, { currentActivityId: undefined }))
    expect(await setup.owner.query(api.learnAdaptive.getMemory, { threadId: activity.threadId })).toMatchObject({
      history: [{ activityId: 'adaptive-feedback', readOnly: true,
        attempt: { id: result.attemptId, scorePercent: 80 }, evidenceStatus: 'ready' }],
    })
    await setup.t.run(ctx => ctx.db.patch(representative._id, { dedupeKeyHash: `sha256:${'0'.repeat(64)}` }))
    expect(await setup.owner.query(api.learnAdaptive.getMemory, { threadId: activity.threadId })).toMatchObject({ history: [{ attempt: null }] })
    await setup.t.run(ctx => ctx.db.patch(representative._id, { dedupeKeyHash: representative.dedupeKeyHash }))
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(result.attemptId, { criterionResultsJson: JSON.stringify([{ key: 'tampered-legacy-field', awarded: false }]) })
      await ctx.db.patch(activity.activityDocumentId, { status: 'replaced' })
    })
    await expect(setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)).resolves.toMatchObject({ kind: 'replay', attemptId: result.attemptId, feedback: result.feedback })
    expect(await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(8))).toHaveLength(2)
    expect(await setup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', request.idempotencyKey)).take(2))).toHaveLength(1)
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST = 'expired-or-revoked-manifest'
    const { tokenIdentifier: _token, ...publicRequest } = request
    onTestFinished(() => { delete process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST })
    await expect(setup.owner.action(api.learnAdaptive.submitResponse, { threadId: activity.threadId, activityId: 'adaptive-feedback', ...publicRequest }))
      .resolves.toMatchObject({ kind: 'accepted', status: 'completed', attemptReference: String(result.attemptId), replayed: true })
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({ status: 'replaced', masteryAttemptId: result.attemptId })
  })

  test('emits delayed retention and remediation events only with linked authoritative attempts', async () => {
    const retainedSetup = await fixture({ placementKind: 'retained_review', state: 'independent', firstDate: '2026-03-01' })
    const retainedActivity = await addAdaptiveActivity(retainedSetup, 'adaptive-retained')
    const retainedCommand = retainedSetup.args('adaptive-retained-key', 80)
    const { scorerVerdict: _retainedVerdict, ...retainedRequest } = retainedCommand
    const retainedJob = await retainedSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, retainedRequest)
    if (retainedJob.kind !== 'acquired') throw new Error('Expected retained scoring lease')
    const retainedInput = await retainedSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, retainedRequest)
    if (retainedInput.kind !== 'score') throw new Error('Expected retained scoring input')
    await retainedSetup.t.run(async (ctx) => {
      await ctx.db.patch(retainedJob.jobId, { adaptiveThreadId: retainedActivity.threadId, adaptiveActivityId: retainedActivity.activityDocumentId })
      await ctx.db.patch(retainedActivity.activityDocumentId, { status: 'scoring', scoringJobId: retainedJob.jobId, submittedResponse: retainedRequest.response })
    })
    await retainedSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: retainedJob.jobId, leaseToken: retainedJob.leaseToken })
    await retainedSetup.t.mutation(legacyMasteryAttempt, { ...retainedCommand, scoringJobId: retainedJob.jobId, scoringLeaseToken: retainedJob.leaseToken, scoredSourceSnapshotIds: retainedInput.sourceSnapshotIds, scoredContentRevisionPins: retainedInput.contentRevisionPins })
    expect((await retainedSetup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', retainedActivity.threadId)).take(8))).map(event => event.eventType)).toEqual([
      'activity_completed', 'representative_pass', 'delayed_check_eligible', 'delayed_check_attempt', 'retained',
    ])

    const assistedSetup = await fixture({ placementKind: 'retained_review', state: 'independent', firstDate: '2026-03-01' })
    const assistedActivity = await addAdaptiveActivity(assistedSetup, 'adaptive-assisted-retained')
    await assistedSetup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await assistedSetup.owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: assistedSetup.ids.sessionId, expectedSessionRevision: 7, kind: 'substantive_hint' })
    const assistedCommand = { ...assistedSetup.args('adaptive-assisted-retained-key', 80), expectedSessionRevision: 8 }
    const { scorerVerdict: _assistedVerdict, ...assistedRequest } = assistedCommand
    const assistedJob = await assistedSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, assistedRequest)
    if (assistedJob.kind !== 'acquired') throw new Error('Expected assisted scoring lease')
    const assistedInput = await assistedSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, assistedRequest)
    if (assistedInput.kind !== 'score') throw new Error('Expected assisted scoring input')
    await assistedSetup.t.run(async (ctx) => {
      await ctx.db.patch(assistedJob.jobId, { adaptiveThreadId: assistedActivity.threadId, adaptiveActivityId: assistedActivity.activityDocumentId })
      await ctx.db.patch(assistedActivity.activityDocumentId, { status: 'scoring', scoringJobId: assistedJob.jobId, submittedResponse: assistedRequest.response })
    })
    await assistedSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: assistedJob.jobId, leaseToken: assistedJob.leaseToken })
    await assistedSetup.t.mutation(legacyMasteryAttempt, { ...assistedCommand, scoringJobId: assistedJob.jobId, scoringLeaseToken: assistedJob.leaseToken, scoredSourceSnapshotIds: assistedInput.sourceSnapshotIds, scoredContentRevisionPins: assistedInput.contentRevisionPins })
    const assistedEvents = await assistedSetup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', assistedActivity.threadId)).take(8))
    expect(assistedEvents.map(event => event.eventType)).toEqual(['assistance', 'activity_completed', 'representative_pass', 'delayed_check_attempt'])
    expect(assistedEvents.at(-1)).toMatchObject({ reasonCode: 'assisted_delayed_check_committed' })
    expect(await assistedSetup.t.run(ctx => ctx.db.get(assistedActivity.threadId))).toMatchObject({
      unresolvedPoint: expect.any(String), nextAction: { reasonCode: 'representative_pass' },
    })

    const remediationSetup = await fixture()
    const remediationActivity = await addAdaptiveActivity(remediationSetup, 'adaptive-remediation')
    const remediationCommand = remediationSetup.args('adaptive-remediation-key', 79)
    const { scorerVerdict: _remediationVerdict, ...remediationRequest } = remediationCommand
    const remediationJob = await remediationSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, remediationRequest)
    if (remediationJob.kind !== 'acquired') throw new Error('Expected remediation scoring lease')
    const remediationInput = await remediationSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, remediationRequest)
    if (remediationInput.kind !== 'score') throw new Error('Expected remediation scoring input')
    await remediationSetup.t.run(async (ctx) => {
      await ctx.db.patch(remediationJob.jobId, { adaptiveThreadId: remediationActivity.threadId, adaptiveActivityId: remediationActivity.activityDocumentId })
      await ctx.db.patch(remediationActivity.activityDocumentId, { status: 'scoring', scoringJobId: remediationJob.jobId, submittedResponse: remediationRequest.response })
    })
    await remediationSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: remediationJob.jobId, leaseToken: remediationJob.leaseToken })
    await remediationSetup.t.mutation(legacyMasteryAttempt, { ...remediationCommand, scoringJobId: remediationJob.jobId, scoringLeaseToken: remediationJob.leaseToken, scoredSourceSnapshotIds: remediationInput.sourceSnapshotIds, scoredContentRevisionPins: remediationInput.contentRevisionPins })
    expect((await remediationSetup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', remediationActivity.threadId)).take(8))).map(event => event.eventType)).toEqual([
      'activity_completed', 'representative_fail', 'remediation',
    ])
    await remediationSetup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    expect(await remediationSetup.owner.query(api.learnAdaptive.getThread, { threadId: remediationActivity.threadId })).toMatchObject({
      completion: { status: 'needs_practice', basis: 'server_scored_representative_task' },
      nextAction: { kind: 'recover', activityId: 'adaptive-remediation' },
    })
    expect(await remediationSetup.t.run(ctx => ctx.db.get(remediationActivity.threadId))).toMatchObject({
      unresolvedPoint: expect.any(String),
      nextAction: { kind: 'open_v2_mission', reasonCode: 'representative_fail', activityId: 'adaptive-remediation' },
    })
  })

  test('enforces a rolling provider-dispatch budget without charging an idempotent lease twice', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _scorerVerdict, ...request } = args('rate-budget', 80)
    const reservation = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    const now = Date.now()
    await t.run(async ctx => {
      for (let index = 0; index < LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches; index += 1) {
        await ctx.db.insert('learnMasteryScoringRateEvents', { userId: OWNER.tokenIdentifier, jobId: reservation.jobId, createdAt: now - 1, expiresAt: now + LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs })
      }
    })
    await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: reservation.jobId, leaseToken: reservation.leaseToken })).rejects.toThrow(/quota reached; retry after/)
    expect(await t.run(ctx => ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(20))).toHaveLength(LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches)

    await t.run(async ctx => {
      const events = await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(20)
      for (const event of events) await ctx.db.patch(event._id, { createdAt: now - LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs })
    })
    await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: reservation.jobId, leaseToken: reservation.leaseToken })).resolves.toBeNull()
    expect(await t.run(ctx => ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(20))).toHaveLength(LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches + 1)
  })

  test('retains dispatch events across hourly cleanup until the authoritative daily quota window ends', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _verdict, ...request } = args('daily-cleanup-boundary', 80)
    const reservation = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    const now = new Date('2026-10-01T00:00:00.000Z').getTime()
    await t.run(async ctx => {
      for (let index = 0; index < ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay; index += 1) {
        await ctx.db.insert('learnMasteryScoringRateEvents', {
          userId: OWNER.tokenIdentifier, jobId: reservation.jobId, createdAt: now,
          expiresAt: now + ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs,
        })
      }
    })
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    vi.setSystemTime(now + ADAPTIVE_V2_PILOT_MANIFEST.limits.quotaWindowMs + 1)
    await expect(t.mutation(internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {})).resolves.toEqual({ deleted: 0 })
    expect(await t.run(ctx => ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(25)))
      .toHaveLength(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay)
    vi.setSystemTime(now + ADAPTIVE_V2_PILOT_MANIFEST.limits.dailyQuotaWindowMs)
    await expect(t.mutation(internal.learnV2Mastery.cleanupExpiredMasteryScoringRateEvents, {})).resolves.toEqual({ deleted: ADAPTIVE_V2_PILOT_MANIFEST.limits.maxProviderDispatchesPerDay })
  })

  test('enforces the finite two-dispatch-attempt job cap before provider admission', async () => {
    const { t, args } = await fixture()
    const { scorerVerdict: _verdict, ...request } = args('dispatch-attempt-cap', 80)
    const reservation = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (reservation.kind !== 'acquired') throw new Error('Expected scoring lease')
    await t.run(ctx => ctx.db.patch(reservation.jobId, { attempts: 2 }))
    await expect(t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: reservation.jobId, leaseToken: reservation.leaseToken }))
      .rejects.toThrow(/dispatch attempt cap reached/)
    expect(await t.run(ctx => ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(1))).toEqual([])
  })

  test('releases a quota-denied pre-dispatch job for retry once the window expires', async () => {
    const { t, owner, args } = await fixture()
    const { scorerVerdict: _scorerVerdict, ...seedRequest } = args('quota-seed', 80)
    const seed = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, seedRequest)
    if (seed.kind !== 'acquired') throw new Error('Expected scoring lease')
    const now = Date.now()
    await t.run(async ctx => {
      for (let index = 0; index < LEARN_V2_MASTERY_SCORING_ADMISSION.maxProviderDispatches; index += 1) {
        await ctx.db.insert('learnMasteryScoringRateEvents', { userId: OWNER.tokenIdentifier, jobId: seed.jobId, createdAt: now - 1, expiresAt: now + LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs })
      }
    })
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _verdict, ...publicArgs } = args('quota-retry', 80)
    await expect(owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).rejects.toThrow(/quota reached; retry after/)
    const denied = await t.run(ctx => ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'quota-retry')).unique())
    expect(denied).toMatchObject({ status: 'queued', terminalReason: 'provider_not_dispatched' })

    await t.run(async ctx => {
      const events = await ctx.db.query('learnMasteryScoringRateEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(20)
      for (const event of events) await ctx.db.patch(event._id, { createdAt: now - LEARN_V2_MASTERY_SCORING_ADMISSION.windowMs })
    })
    const provider = vi.fn(async () => new Response(JSON.stringify({ id: 'quota-retry', model: 'test/mastery-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: verdict(80).criterionResults, misconceptionTags: [] }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200 }))
    vi.stubGlobal('fetch', provider)
    process.env.OPENROUTER_API_KEY = 'test-key'; process.env.CF_ACCOUNT_ID = 'test-account'; process.env.CLOUDFLARE_AI_GATEWAY_ID = 'test-gateway'
    onTestFinished(() => {
      delete process.env.OPENROUTER_API_KEY; delete process.env.CF_ACCOUNT_ID; delete process.env.CLOUDFLARE_AI_GATEWAY_ID
      vi.unstubAllGlobals()
    })
    await expect(owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)).resolves.toMatchObject({ status: 'completed', replayed: false })
    expect(provider).toHaveBeenCalledTimes(1)
  })

  test('enforces exact started content/session/active-plan pins and rejects purged evidence', async () => {
    const stale = await fixture()
    await stale.t.run(ctx => ctx.db.patch(stale.ids.planId, { activeRevisionId: undefined }))
    await expect(stale.t.mutation(legacyMasteryAttempt, stale.args('stale-plan'))).rejects.toThrow(/pin is no longer current/)
    const wrongContentRevision = await fixture()
    await expect(wrongContentRevision.t.mutation(legacyMasteryAttempt, { ...wrongContentRevision.args('stale-content'), expectedContentRevision: 10 })).rejects.toThrow(/revision conflict/)
    const purged = await fixture()
    await purged.t.run(ctx => ctx.db.patch(purged.ids.sourceId, { evidencePurgedAt: Date.now() }))
    await expect(purged.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'blocked', reason: 'content_evidence_unavailable' })
    await expect(purged.t.mutation(legacyMasteryAttempt, purged.args('purged-evidence'))).rejects.toThrow(/evidence is unavailable/)
  })

  test('allows same-day early starts, keeps future-day sessions scheduled, and requires the exact started-content id', async () => {
    const future = await fixture()
    const scheduledStartAt = Date.now() + 60_000
    await future.t.run(ctx => ctx.db.patch(future.ids.sessionId, { status: 'ready', scheduledStartAt, timezone: 'America/Toronto' }))
    await expect(future.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', nextScheduledAt: scheduledStartAt })
    await expect(future.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: future.ids.sessionId, expectedSessionRevision: 7, expectedContentRevision: 11, idempotencyKey: 'future-start' })).resolves.toMatchObject({ status: 'in_progress' })

    const futureDay = await fixture()
    const futureDayStart = Date.now() + 48 * 60 * 60_000
    await futureDay.t.run(ctx => ctx.db.patch(futureDay.ids.sessionId, { status: 'ready', scheduledStartAt: futureDayStart, timezone: 'America/Toronto' }))
    await expect(futureDay.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'empty', nextScheduledAt: futureDayStart })
    await expect(futureDay.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: futureDay.ids.sessionId, expectedSessionRevision: 7, expectedContentRevision: 11, idempotencyKey: 'future-day-start' })).rejects.toThrow(/not scheduled for today/)

    const mismatched = await fixture()
    await mismatched.t.run(ctx => ctx.db.patch(mismatched.ids.sessionId, { startedSessionContentId: undefined }))
    await expect(mismatched.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'blocked', reason: 'started_content_unavailable' })
  })

  test('does not project or start a ready session after its scheduled window', async () => {
    const expired = await fixture()
    const now = Date.now()
    await expired.t.run(ctx => ctx.db.patch(expired.ids.sessionId, { status: 'ready', scheduledStartAt: now - 120_000, scheduledEndAt: now - 60_000 }))
    await expect(expired.owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'empty' })
    await expect(expired.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: expired.ids.sessionId, expectedSessionRevision: 7, expectedContentRevision: 11, idempotencyKey: 'expired-start' })).rejects.toThrow(/window has expired/)
  })

  test('ignores bounded inactive history when selecting an active Today session', async () => {
    const { t, owner, ids } = await fixture()
    await t.run(async (ctx) => {
      for (let index = 0; index < 129; index += 1) {
        await ctx.db.insert('studySessions', {
          userId: OWNER.tokenIdentifier,
          studyPlanRevisionId: ids.planRevisionId,
          primaryObjectiveId: ids.objectiveId,
          status: index % 2 === 0 ? 'completed' : 'cancelled',
          revision: 1,
          scheduledStartAt: Date.now() - 1_000_000 - index,
        })
      }
    })

    await expect(owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({
      status: 'ready',
      sessionId: ids.sessionId,
    })
  })

  test('uses 79/80 boundary, persists remediation, and appends exactly one replay-safe attempt', async () => {
    const { t, owner, ids, args } = await fixture()
    await expect(owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ status: 'ready', sessionId: ids.sessionId, sessionRevision: 7, timezone: 'America/Toronto', content: { revision: 11 }, plan: { recordRevision: 5, blueprintRecordRevision: 3 } })
    const first = await t.mutation(legacyMasteryAttempt, args('same-key', 79))
    expect(first).toMatchObject({ scorePercent: 79, state: 'needs_review', replayed: false })
    expect(await t.mutation(legacyMasteryAttempt, args('same-key', 79))).toMatchObject({ attemptId: first.attemptId, replayed: true })
    expect(await t.mutation(legacyMasteryAttempt, args('same-key', 80))).toMatchObject({ attemptId: first.attemptId, scorePercent: 79, replayed: true })
    await expect(t.mutation(legacyMasteryAttempt, { ...args('same-key', 80), response: 'changed' })).rejects.toThrow(/different request/)
    const scopeKey = await masteryScopeKey(OWNER.tokenIdentifier, ids.blueprintIdRevision, ids.objectiveId)
    const rows = await t.run(async ctx => ({ attempts: await ctx.db.query('masteryAttempts').withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', ids.blueprintIdRevision).eq('objectiveId', ids.objectiveId)).take(3), record: await ctx.db.query('masteryRecords').withIndex('by_userId_and_scopeKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('scopeKey', scopeKey)).unique(), sessions: await ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', ids.planRevisionId)).take(4), jobs: await ctx.db.query('learnJobs').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', `mastery-followup:${first.attemptId}`)).unique(), calendar: await ctx.db.query('calendarProjections').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).take(2) }))
    expect(rows.attempts).toHaveLength(1)
    expect(rows.attempts[0]).toMatchObject({ studySessionId: ids.sessionId, sessionContentId: expect.any(String), studyPlanRevisionId: expect.any(String), blueprintRevisionId: expect.any(String), sessionRevision: 7, contentRevision: 11, planRecordRevision: 5, blueprintRecordRevision: 3, sourceSnapshotIdsJson: expect.stringContaining('learnSourceSnapshots') })
    expect(rows.record).toMatchObject({ state: 'needs_review', schedulingPriority: 'remediation', remediationAttemptId: first.attemptId, nextReviewAt: expect.any(Number) })
    expect(rows.sessions.filter(row => row._id !== ids.sessionId)).toMatchObject([{ placementKind: 'review', schedulingPriority: 'prerequisite_remediation' }])
    expect(rows.jobs).toMatchObject({ type: 'session_content_generation', dispatchSupportingSourceSnapshotIds: [ids.sourceId] })
    expect(rows.calendar).toEqual([])
    await expect(owner.query(api.learnV2Today.getToday, {})).resolves.toMatchObject({ sessionId: rows.sessions.find(row => row._id !== ids.sessionId)!._id })
    const boundary = await fixture()
    await expect(boundary.t.mutation(legacyMasteryAttempt, boundary.args('boundary', 80))).resolves.toMatchObject({ scorePercent: 80, state: 'independent' })
  })

  test('caps assisted passes without downgrading established independence', async () => {
    const { t, owner, ids, args } = await fixture({ state: 'independent', firstDate: '2026-03-01' })
    const activity = await addAdaptiveActivity({ t, owner, ids, args }, 'adaptive-assistance')
    await owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 7, kind: 'substantive_hint' })
    const result = await t.mutation(legacyMasteryAttempt, { ...args('assisted'), expectedSessionRevision: 8 })
    expect(result).toMatchObject({ scorePercent: 100, state: 'independent' })
    expect(await t.run(ctx => ctx.db.get(ids.sessionId))).toMatchObject({ substantiveHintUsedAt: expect.any(Number), status: 'completed' })
    expect(await t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(2))).toEqual([
      expect.objectContaining({ eventType: 'assistance', eventVersion: 'assistance.v1', metadata: expect.objectContaining({ assistanceLevel: 'hint' }) }),
    ])
  })

  test('keeps V2 assistance available without creating adaptive events after adaptive revocation', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-assistance-revoked')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: false })
    await expect(setup.owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: setup.ids.sessionId, expectedSessionRevision: 7, kind: 'substantive_hint' })).resolves.toMatchObject({ status: 'recorded', replayed: false })
    expect(await setup.t.run(ctx => ctx.db.get(setup.ids.sessionId))).toMatchObject({ substantiveHintUsedAt: expect.any(Number), revision: 8 })
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({ status: 'submitted' })
    expect(await setup.t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('threadId', activity.threadId)).take(1))).toEqual([])
  })

  test('caps an answer-revealed pass at guided and commits only controlled feedback', async () => {
    const { t, owner, ids, args } = await fixture()
    await owner.mutation(api.learnV2Mastery.recordAssistanceUse, { studySessionId: ids.sessionId, expectedSessionRevision: 7, kind: 'answer_reveal' })
    await expect(t.mutation(legacyMasteryAttempt, { ...args('unsafe-rationale'), expectedSessionRevision: 8, scorerVerdict: { ...verdict(100), criterionResults: verdict(100).criterionResults.map(row => ({ ...row, rationale: 'Provider prose.' })) } })).rejects.toThrow()
    await expect(t.mutation(legacyMasteryAttempt, { ...args('unsafe-tag'), expectedSessionRevision: 8, scorerVerdict: { ...verdict(100), misconceptionTags: ['explain-boundary'] } })).rejects.toThrow(/verdict is invalid/i)
    const command = { ...args('revealed'), expectedSessionRevision: 8, scorerVerdict: { ...verdict(100), misconceptionTags: ['evidence_mismatch'] } }
    const result = await t.mutation(legacyMasteryAttempt, command)
    expect(result).toMatchObject({ scorePercent: 100, state: 'guided', nextReviewAt: expect.any(Number), feedback: { templateVersion: 'learn-adaptive.feedback-templates.v1', taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1', misconceptionTags: ['evidence_mismatch'], criterionResults: [] } })
    expect(JSON.stringify(result)).not.toContain('Provider prose')
    expect(JSON.stringify(result.feedback)).not.toContain('Core correctness.')
    expect(await t.mutation(legacyMasteryAttempt, command)).toMatchObject({ replayed: true, feedback: { misconceptionTags: ['evidence_mismatch'], criterionResults: [] } })
    const sessions = await t.run(ctx => ctx.db.query('studySessions').withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('studyPlanRevisionId', ids.planRevisionId)).take(3))
    expect(sessions.filter(row => row._id !== ids.sessionId)).toHaveLength(1)
  })

  test('rejects day 6 and accepts retained day 7 across the DST boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-08T16:00:00.000Z')) // Toronto's first DST Sunday.
    onTestFinished(() => { vi.useRealTimers() })
    const day6 = await fixture({ placementKind: 'retained_review', state: 'independent', firstDate: '2026-03-02' })
    await expect(day6.t.mutation(legacyMasteryAttempt, day6.args('day-six'))).rejects.toThrow(/seven calendar days/)
    const day7 = await fixture({ placementKind: 'retained_review', state: 'independent', firstDate: '2026-03-01', sessionTimezone: 'Pacific/Auckland' })
    await expect(day7.t.mutation(legacyMasteryAttempt, day7.args('day-seven'))).resolves.toMatchObject({ state: 'retained' })
    const attempt = await day7.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_objectiveId_and_attemptedAt', q => q.eq('userId', OWNER.tokenIdentifier).eq('objectiveId', day7.ids.objectiveId)).unique())
    expect(attempt).toMatchObject({ attemptLocalDate: '2026-03-08', attemptTimezone: 'America/Toronto' })
  })

  test('rejects malformed timezone and independent-date pins before writing history', async () => {
    const invalidZone = await fixture({ sessionTimezone: 'Not/A_Zone' })
    await expect(invalidZone.t.mutation(legacyMasteryAttempt, invalidZone.args('invalid-zone'))).rejects.toThrow()
    expect(await invalidZone.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'invalid-zone')).take(1))).toEqual([])

    const invalidDate = await fixture({ placementKind: 'retained_review', state: 'independent', firstDate: '2026-02-30' })
    await expect(invalidDate.t.mutation(legacyMasteryAttempt, invalidDate.args('invalid-date'))).rejects.toThrow(/local date/i)
    const state = await invalidDate.t.run(async ctx => ({
      attempts: await ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', 'invalid-date')).take(1),
      record: await ctx.db.query('masteryRecords').withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q => q.eq('userId', OWNER.tokenIdentifier).eq('blueprintRevisionId', invalidDate.ids.blueprintIdRevision).eq('objectiveId', invalidDate.ids.objectiveId)).unique(),
    }))
    expect(state.attempts).toEqual([])
    expect(state.record).toMatchObject({ state: 'independent', recordRevision: 4 })
  })

  test('runs default-off R5 open-weight two-family cascade only when both routing and dual-family certification flags are enabled (#821)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const setup = await fixture()
    const { scorerVerdict: _verdict, ...request } = setup.args('r5-open-weight-cascade-live', 80)
    const { tokenIdentifier: _tokenIdentifier, ...publicRequest } = request
    const verdictJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `r5-gen-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: verdictJson } }],
        usage: { prompt_tokens: 160, completion_tokens: 40, total_tokens: 200, cost: 0.00018 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const result = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicRequest)
      expect(result).toMatchObject({ status: 'completed', scorePercent: 99, state: 'independent' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const dispatchedModels = fetchMock.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { model: string }).model)
      expect(dispatchedModels).toEqual(['qwen/qwen3-32b', 'deepseek/deepseek-v3.2'])
      if (result.status !== 'completed') throw new Error('expected completed R5 attempt')
      const [attemptRow, jobs] = await setup.t.run(async ctx => ([
        await ctx.db.get(result.attemptId),
        await ctx.db.query('learnJobs').collect(),
      ]))
      expect(attemptRow).toMatchObject({
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        scorerModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'r5-gen-deepseek/deepseek-v3.2',
        allEssentialCriteriaMet: true,
      })
      expect(jobs[0]).toMatchObject({
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        providerModel: 'qwen/qwen3-32b',
        providerGuardModel: 'deepseek/deepseek-v3.2',
        providerResponseId: 'r5-gen-qwen/qwen3-32b',
        guardResponseId: 'r5-gen-deepseek/deepseek-v3.2',
      })
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('omits all optional R5 provenance fields on off-mode legacy dispatches and persists R5 provenance without using content.providerModel (#826 req 1)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    // 1. Off-mode legacy dispatch omits every new optional R5 provenance field
    const offSetup = await fixture()
    const { scorerVerdict: _ov, ...offReq } = offSetup.args('r5-off-mode-omission', 100)
    const { tokenIdentifier: _ot, ...offPublic } = offReq
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(successfulProviderResponse())
    try {
      const offRes = await offSetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, offPublic)
      expect(offRes).toMatchObject({ status: 'completed', state: 'independent' })
      if (offRes.status !== 'completed') throw new Error('expected completed off-mode attempt')
      const [offAttempt, offJobs] = await offSetup.t.run(async ctx => ([
        await ctx.db.get(offRes.attemptId),
        await ctx.db.query('learnJobs').collect(),
      ]))
      for (const field of ['scorerEpoch', 'scorerGuardModel', 'guardResponseId', 'scorerTieBreakerModel', 'tieBreakerResponseId', 'allEssentialCriteriaMet'] as const) {
        expect(offAttempt).not.toHaveProperty(field)
      }
      for (const field of ['scorerEpoch', 'scorerVersion', 'providerGuardModel', 'guardResponseId', 'providerTieBreakerModel', 'tieBreakerResponseId', 'providerReservedCallCount'] as const) {
        expect(offJobs[0]).not.toHaveProperty(field)
      }

      // 2. Certified R5 on an R2-generated lesson records actual primary + guard models, NEVER content.providerModel
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      const r5Setup = await fixture()
      await r5Setup.t.run(async (ctx) => {
        await ctx.db.patch(r5Setup.ids.contentId, { providerModel: 'mistralai/mistral-small-2603', modelRoutingVersion: 'learn-model-routing.v1' })
      })
      const r5VerdictJson = JSON.stringify({
        criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
        misconceptionTags: ['missing_required_step'],
      })
      fetchMock.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string }
        return new Response(JSON.stringify({
          id: `r5-prov-${body.model}`,
          model: body.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: r5VerdictJson } }],
          usage: { prompt_tokens: 150, completion_tokens: 30, total_tokens: 180, cost: 0.00015 },
          openrouter_metadata: {
            requested: body.model,
            strategy: 'direct',
            attempt: 1,
            endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
            pipeline: [],
          },
        }), { status: 200 })
      })
      const { scorerVerdict: _rv, ...r5Req } = r5Setup.args('r5-prov-not-content-model', 100)
      const { tokenIdentifier: _rt, ...r5Public } = r5Req
      const r5Res = await r5Setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, r5Public)
      expect(r5Res).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })
      if (r5Res.status !== 'completed') throw new Error('expected completed R5 attempt')
      // Learn Standard #20 criterion-free learner feedback preserved under R5
      expect(r5Res.feedback?.criterionResults).toEqual([])
      const r5Attempt = await r5Setup.t.run(ctx => ctx.db.get(r5Res.attemptId))
      expect(r5Attempt?.scorerModel).toBe('qwen/qwen3-32b')
      expect(r5Attempt?.scorerModel).not.toBe('mistralai/mistral-small-2603')
      expect(r5Attempt?.scorerGuardModel).toBe('deepseek/deepseek-v3.2')
      expect(r5Attempt?.guardResponseId).toBe('r5-prov-deepseek/deepseek-v3.2')
      expect(r5Attempt?.scorerEpoch).toBe('learn-v2.open-weight-r5-cascade.v1')
      expect(r5Attempt?.scorerVersion).toBe('learn-v2.open-weight-mastery-cascade.v1')
      expect(r5Attempt?.allEssentialCriteriaMet).toBe(true)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('blocks passing mastery when an essential criterion fails despite score >= 80 and rejects tampered commit verdicts (#826 req 2)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const setup = await fixture()
    const essentialContract = {
      ...assessment,
      criteria: [
        { key: 'core', description: 'Core correctness.', weightPercent: 79, essential: true },
        { key: 'boundary', description: 'Essential boundary check.', weightPercent: 1, essential: true },
        { key: 'edge', description: 'Optional depth.', weightPercent: 20, essential: false },
      ],
    }
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.ids.objectiveId, { assessmentContract: essentialContract })
      await ctx.db.patch(setup.ids.contentId, { assessmentRubricSnapshot: JSON.stringify(essentialContract) })
    })

    // Both primary and guard agree on 99% score with essential 'boundary' NOT awarded
    const missedEssentialJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: true }],
      misconceptionTags: ['missing_required_step'],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `r5-ess-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: missedEssentialJson } }],
        usage: { prompt_tokens: 160, completion_tokens: 40, total_tokens: 200, cost: 0.00018 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const { scorerVerdict: _v, ...req } = setup.args('r5-essential-criterion-blocks-pass', 99)
      const { tokenIdentifier: _t, ...publicReq } = req
      const result = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicReq)
      expect(result).toMatchObject({ status: 'completed', scorePercent: 99, state: 'needs_review' })
      if (result.status !== 'completed') throw new Error('expected completed attempt')
      const [attempt, record] = await setup.t.run(async ctx => ([
        await ctx.db.get(result.attemptId),
        (await ctx.db.query('masteryRecords').collect())[0],
      ]))
      expect(attempt).toMatchObject({
        serverScorePercent: 99,
        allEssentialCriteriaMet: false,
        masteryStateAfter: 'needs_review',
        result: 'needs_review',
      })
      expect(record?.state).toBe('needs_review')
      expect(record?.schedulingPriority).toBe('remediation')

      // Direct commit attempt tampering allEssentialCriteriaMet:true / passed:true must be rejected fail-closed
      const tamperSetup = await fixture()
      await tamperSetup.t.run(async (ctx) => {
        await ctx.db.patch(tamperSetup.ids.objectiveId, { assessmentContract: essentialContract })
        await ctx.db.patch(tamperSetup.ids.contentId, { assessmentRubricSnapshot: JSON.stringify(essentialContract) })
      })
      const tamperReq = tamperSetup.args('r5-tamper-essential-pass', 99)
      const { scorerVerdict: _tv, ...beginArgs } = tamperReq
      const lease = await tamperSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, beginArgs)
      if (lease.kind !== 'acquired') throw new Error('expected acquired lease')
      const input = await tamperSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, { ...beginArgs, scoringJobId: lease.jobId })
      if (input.kind !== 'score') throw new Error('expected score input')
      await tamperSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
        tokenIdentifier: OWNER.tokenIdentifier,
        jobId: lease.jobId,
        leaseToken: lease.leaseToken,
      })
      await expect(tamperSetup.t.mutation(internal.learnV2Mastery.recordMasteryAttempt, {
        ...beginArgs,
        scoringJobId: lease.jobId,
        scoringLeaseToken: lease.leaseToken,
        providerResponseId: 'gen-primary-tamper',
        guardResponseId: 'gen-guard-tamper',
        scoredSourceSnapshotIds: input.sourceSnapshotIds,
        scoredContentRevisionPins: input.contentRevisionPins,
        scorerVerdict: {
          scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
          scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
          allEssentialCriteriaMet: true,
          passed: true,
          criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: true }],
          misconceptionTags: [],
          verifierVersions: input.verifierVersions,
        },
      })).rejects.toThrow(/Server scorer verdict is invalid/)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('routes R5 escalate_tie_break and invalid_verdict to clean retryable state and supports bounded 3rd-family tie-breaker (#826 req 3)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    // 1. Disagreement without tie-breaker -> clean retryable queued state (NOT permanent reconciliation block)
    const retrySetup = await fixture()
    const { scorerVerdict: _rv, ...retryReq } = retrySetup.args('r5-disagree-retryable', 100)
    const { tokenIdentifier: _rt, ...retryPublic } = retryReq
    let round = 0
    const makeR5Res = (id: string, model: string, content: string, finishReason = 'stop') => new Response(JSON.stringify({
      id,
      model,
      choices: [{ index: 0, finish_reason: finishReason, message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, cost: 0.0001 },
      openrouter_metadata: {
        requested: model,
        strategy: 'direct',
        attempt: 1,
        endpoints: { available: [{ provider: 'DeepInfra', model, selected: true }] },
        pipeline: [],
      },
    }), { status: 200 })

    const passContent = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const failContent = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: false }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: false }],
      misconceptionTags: ['missing_required_step'],
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      if (round === 0) {
        return makeR5Res(`disagree-${body.model}`, body.model, body.model === 'qwen/qwen3-32b' ? passContent : failContent)
      }
      return makeR5Res(`agree-retry-${body.model}`, body.model, passContent)
    })
    try {
      const first = await retrySetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, retryPublic)
      expect(first).toMatchObject({ status: 'blocked', code: 'r5_cascade_tie_break_required', retryable: true })
      const jobAfterDisagree = (await retrySetup.t.run(ctx => ctx.db.query('learnJobs').collect()))[0]
      expect(jobAfterDisagree?.status).toBe('queued')
      expect(jobAfterDisagree?.terminalReason).toBe('r5_cascade_tie_break_required')
      expect(jobAfterDisagree?.guardResponseId).toBe('disagree-deepseek/deepseek-v3.2')

      // Same idempotencyKey retries cleanly and commits!
      round = 1
      const retried = await retrySetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, retryPublic)
      expect(retried).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })

      // 2. invalid_verdict -> clean retryable queued state with r5_cascade_invalid_verdict
      const invalidSetup = await fixture()
      const { scorerVerdict: _iv, ...invalidReq } = invalidSetup.args('r5-invalid-retryable', 100)
      const { tokenIdentifier: _it, ...invalidPublic } = invalidReq
      fetchMock.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string }
        return makeR5Res(`invalid-${body.model}`, body.model, '{not-json', 'length')
      })
      const invalidRes = await invalidSetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, invalidPublic)
      expect(invalidRes).toMatchObject({ status: 'blocked', code: 'r5_cascade_invalid_verdict', retryable: true })
      const invalidJob = (await invalidSetup.t.run(ctx => ctx.db.query('learnJobs').collect()))[0]
      expect(invalidJob?.status).toBe('queued')
      expect(invalidJob?.terminalReason).toBe('r5_cascade_invalid_verdict')

      // 3. Bounded 3rd-family tie-breaker configured -> resolves disagreement in one attempt with tieBreaker provenance
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL', 'openai/gpt-4o-mini')
      const tbSetup = await fixture()
      const { scorerVerdict: _tbv, ...tbReq } = tbSetup.args('r5-bounded-tie-breaker', 100)
      const { tokenIdentifier: _tbt, ...tbPublic } = tbReq
      fetchMock.mockImplementation(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string }
        if (body.model === 'qwen/qwen3-32b') return makeR5Res('tb-primary', body.model, passContent)
        if (body.model === 'deepseek/deepseek-v3.2') return makeR5Res('tb-guard', body.model, failContent)
        return makeR5Res('tb-judge', body.model, failContent)
      })
      const tbRes = await tbSetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, tbPublic)
      expect(tbRes).toMatchObject({ status: 'completed', scorePercent: 0, state: 'needs_review' })
      if (tbRes.status !== 'completed') throw new Error('expected completed tie-broken attempt')
      const [tbAttempt, tbJobs] = await tbSetup.t.run(async ctx => ([
        await ctx.db.get(tbRes.attemptId),
        await ctx.db.query('learnJobs').collect(),
      ]))
      expect(tbAttempt).toMatchObject({
        scorerModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'tb-guard',
        scorerTieBreakerModel: 'openai/gpt-4o-mini',
        tieBreakerResponseId: 'tb-judge',
      })
      expect(tbJobs[0]).toMatchObject({
        providerTieBreakerModel: 'openai/gpt-4o-mini',
        tieBreakerResponseId: 'tb-judge',
      })
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('authorizes BOTH R5 cascade models in adaptive pilot admission and reserves/settles dual-call budgets (#826 reqs 4 & 6)', async () => {
    const signal = masteryTestSignal
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    onTestFinished(() => {
      Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, original)
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    })
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    vi.stubEnv('LEARN_ADAPTIVE_ENABLED', 'true')

    const setup = await fixture()
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await configureSyntheticPilot([OWNER], signal)
    const activity = await addAdaptiveActivity(setup, 'r5-adaptive-dual-admission')
    const { tokenIdentifier: _t, scorerVerdict: _v, ...baseReq } = setup.args('r5-pilot-dual-model-check', 100)
    await setup.t.run(async (ctx) => {
      // Content uses openai/gpt-4o-mini (approved in manifest), while R5 guard deepseek/deepseek-v3.2 is NOT approved!
      await ctx.db.patch(setup.ids.contentId, { providerModel: 'openai/gpt-4o-mini' })
      await ctx.db.patch(activity.activityDocumentId, { submittedResponse: baseReq.response, submittedConfidence: baseReq.confidence })
    })
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
      modelPolicies: [
        { model: 'openai/gpt-4o-mini', inputUsdPerMillionTokens: 0.15, outputUsdPerMillionTokens: 0.6 },
        { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
      ],
      productControls: { ...ADAPTIVE_V2_PILOT_MANIFEST.productControls, maxConcurrent: 2, maxDispatchesPerHour: 2, maxDispatchesPerDay: 4, maxReservedMicroUsdPerDay: 100_000 },
    })

    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const adaptiveAdmission = { threadId: activity.threadId, activityId: 'r5-adaptive-dual-admission', manifestVersion: ADAPTIVE_V2_PILOT_MANIFEST.version }
    const deniedMissingGuard = await submitMasteryAttemptForOwner(
      {
        runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => setup.t.query(ref, qArgs),
        runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => setup.t.mutation(ref, mArgs),
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0],
      OWNER.tokenIdentifier,
      baseReq,
      { adaptiveAdmission },
    )
    expect(deniedMissingGuard).toMatchObject({ status: 'blocked', code: 'pilot_model_denied' })
    expect(fetchMock).not.toHaveBeenCalled()

    // Now approve BOTH primary and guard, but cap maxConcurrent = 1 -> dual-call (2) must be blocked by concurrency cap!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, {
      modelPolicies: [
        { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
        { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
      ],
      productControls: { ...ADAPTIVE_V2_PILOT_MANIFEST.productControls, maxConcurrent: 1, maxDispatchesPerHour: 2, maxDispatchesPerDay: 4, maxReservedMicroUsdPerDay: 100_000 },
    })
    const deniedConcurrency = await submitMasteryAttemptForOwner(
      {
        runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => setup.t.query(ref, qArgs),
        runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => setup.t.mutation(ref, mArgs),
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0],
      OWNER.tokenIdentifier,
      { ...baseReq, idempotencyKey: 'r5-pilot-dual-concurrency-cap' },
      { adaptiveAdmission },
    )
    expect(deniedConcurrency).toMatchObject({ status: 'blocked', code: 'adaptive_product_concurrency_cap', retryable: true })
    expect(fetchMock).not.toHaveBeenCalled()

    // Raise maxConcurrent = 2 -> admits, reserves 2 dispatches + 2 outstanding + combined dual-model microUsd, dispatches exact authorized pair, and settles both slots back to 0!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, { maxConcurrent: 2, maxDispatchesPerHour: 2, maxDispatchesPerDay: 4, maxReservedMicroUsdPerDay: 100_000 })
    const passJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    let outstandingDuringFlight: number | undefined
    let dispatchesDuringFlight: number | undefined
    fetchMock.mockImplementation(async (_url, init) => {
      if (outstandingDuringFlight === undefined) {
        const budgets = await setup.t.run(ctx => ctx.db.query('learnAdaptiveProviderBudgets').collect())
        const guardrail = budgets.find(row => row.scope === 'guardrail')
        outstandingDuringFlight = guardrail?.outstanding
        dispatchesDuringFlight = guardrail?.dispatches
      }
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `pilot-r5-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    const completed = await submitMasteryAttemptForOwner(
      {
        runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => setup.t.query(ref, qArgs),
        runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => setup.t.mutation(ref, mArgs),
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0],
      OWNER.tokenIdentifier,
      { ...baseReq, idempotencyKey: 'r5-pilot-dual-concurrency-cap' },
      { adaptiveAdmission },
    )
    expect(completed).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })
    expect(outstandingDuringFlight).toBe(2)
    expect(dispatchesDuringFlight).toBe(2)
    const [budgetsAfter, rateEventsAfter, jobsAfter] = await setup.t.run(async ctx => ([
      await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      await ctx.db.query('learnMasteryScoringRateEvents').collect(),
      await ctx.db.query('learnJobs').collect(),
    ]))
    const guardrailAfter = budgetsAfter.find(row => row.scope === 'guardrail')
    const hourAfter = budgetsAfter.find(row => row.scope === 'hour')
    const expectedCombinedMicroUsd = Math.ceil(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes * 0.35 + ADAPTIVE_V2_PILOT_MANIFEST.limits.maxOutputTokens * 0.8)
      + Math.ceil(ADAPTIVE_V2_PILOT_MANIFEST.limits.maxRequestBytes * 0.4 + ADAPTIVE_V2_PILOT_MANIFEST.limits.maxOutputTokens * 1.0)
    expect(guardrailAfter?.outstanding).toBe(0)
    expect(guardrailAfter?.dispatches).toBe(2)
    expect(guardrailAfter?.reservedMicroUsd).toBe(expectedCombinedMicroUsd)
    expect(hourAfter?.dispatches).toBe(2)
    expect(rateEventsAfter).toHaveLength(2)
    expect(jobsAfter[0]?.providerReservedCallCount).toBe(2)
  })

  test('enforces both mid-flight flag-flip edge cases on legacy mastery scoring (#826 reqs 7 & 8)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    try {
      // Edge case #1 (Comment 2, item 1): routing flips false -> true AFTER markMasteryScoringDispatched on an
      // unmarked legacy lesson with non-allowlisted model -> enforces baseline allowlist fail-closed with 0 fetch calls!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      const flip1Setup = await fixture()
      await flip1Setup.t.run(async (ctx) => {
        await ctx.db.patch(flip1Setup.ids.contentId, { providerModel: 'meta-llama/llama-3.1-70b-instruct' })
      })
      const { scorerVerdict: _f1v, ...f1Req } = flip1Setup.args('r5-midflight-routing-enable-after-dispatch', 100)
      const { tokenIdentifier: _f1t, ...f1Public } = f1Req
      const flip1Ctx = {
        runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) =>
          flip1Setup.t.query(ref, qArgs),
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await flip1Setup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.markMasteryScoringDispatched)) {
            vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(flip1Ctx, OWNER.tokenIdentifier, f1Public))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).not.toHaveBeenCalled()
      const flip1Jobs = await flip1Setup.t.run(ctx => ctx.db.query('learnJobs').collect())
      expect(flip1Jobs[0]?.terminalReason).toBe('provider_not_dispatched')

      // Edge case #2 (Comment 2, item 2): R5 certification flips false -> true WHILE an already-dispatched
      // baseline openai/gpt-4o-mini scoring response is in flight -> records scorerModel from job's pinned providerModel!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
      const flip2Setup = await fixture()
      await flip2Setup.t.run(async (ctx) => {
        await ctx.db.patch(flip2Setup.ids.contentId, {
          providerModel: 'mistralai/mistral-small-2603',
          modelRoutingVersion: 'learn-model-routing.v1',
        })
      })
      fetchMock.mockImplementationOnce(async () => {
        vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
        return new Response(JSON.stringify({
          id: 'baseline-inflight-flip-gen',
          model: 'openai/gpt-4o-mini',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }], misconceptionTags: [] }) } }],
          usage: { prompt_tokens: 110, completion_tokens: 25, total_tokens: 135 },
        }), { status: 200 })
      })
      const { scorerVerdict: _f2v, ...f2Req } = flip2Setup.args('r5-midflight-cert-enable-inflight', 100)
      const { tokenIdentifier: _f2t, ...f2Public } = f2Req
      const flip2Res = await flip2Setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, f2Public)
      expect(flip2Res).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })
      if (flip2Res.status !== 'completed') throw new Error('expected completed baseline attempt')
      const flip2Attempt = await flip2Setup.t.run(ctx => ctx.db.get(flip2Res.attemptId))
      expect(flip2Attempt?.scorerModel).toBe('openai/gpt-4o-mini')
      expect(flip2Attempt?.scorerModel).not.toBe('mistralai/mistral-small-2603')
      expect(flip2Attempt?.scorerVersion).toBe('learn-v2.mastery-scorer.v1')
      expect(flip2Attempt).not.toHaveProperty('scorerEpoch')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('executes certified R5 dual-family epoch end-to-end through sealed Phase C/D scoring with essential-criterion enforcement and retryable disagreement (#826 req 5)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    capabilities.responses = true
    capabilities.scoring = true

    const { sealOpenWeightR5ScorerConfiguration } = await import('../server/utils/learn-open-weight-scorer')
    const { privacyDigest } = await import('./lib/learnV2ResponsePrivacy')
    const sealedR5 = await sealOpenWeightR5ScorerConfiguration()
    expect(sealedR5).not.toBeNull()

    const setup = await fixture()
    const essentialContract = {
      ...assessment,
      criteria: [
        { key: 'core', description: 'Core correctness.', weightPercent: 79, essential: true },
        { key: 'boundary', description: 'Essential boundary check.', weightPercent: 1, essential: true },
        { key: 'edge', description: 'Optional depth.', weightPercent: 20, essential: false },
      ],
    }
    const { submissionId, opportunityId } = await setup.t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(setup.ids.objectiveId, { assessmentContract: essentialContract })
      await ctx.db.patch(setup.ids.contentId, {
        assessmentRubricSnapshot: JSON.stringify(essentialContract),
        inputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
      })
      const supports = await ctx.db.query('learnClaimSupports').collect()
      const contractDigest = await privacyDigest(essentialContract)
      const promptDigest = await privacyDigest('Apply the evidence to a novel case.')
      const supportDigest = await privacyDigest(supports)
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseKey: 'sealed-r5-case',
        scenarioFingerprint: `sha256:${'a'.repeat(64)}`,
        solutionFingerprint: `sha256:${'b'.repeat(64)}`,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: setup.ids.planId,
          studyPlanRevisionId: setup.ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 5,
          studySessionId: setup.ids.sessionId,
          sessionRevision: 7,
          sessionContentId: setup.ids.contentId,
          contentRevision: 11,
          contentInputDigest: `sha256:${'a'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
        },
        evidenceStatus: 'available',
        delayedCheckId: 'sealed-r5-check',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedR5!.binding,
        phase: 'submitted_sealed',
        revision: 2,
        eligibilityPolicyVersion: 'learn-v2.session-application.v1',
        operationalEligibility: 'eligible',
        openAt: now - 1000,
        closeAt: now + 600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseId,
        assessmentOpportunityId: oppId,
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        studySessionId: setup.ids.sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: promptDigest,
        serverTime: now,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.assessment-disclosure.v1',
      })
      const payload = { kind: 'text' as const, text: 'Sealed learner response missing essential boundary.' }
      const payloadDigest = await privacyDigest(payload)
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: setup.ids.voidId,
        idempotencyKeyHash: `sha256:${'c'.repeat(64)}`,
        requestDigest: payloadDigest,
        commandVersion: 'learn-v2.responses.v1',
        target: { assessmentOpportunityId: oppId },
        result: { kind: 'rejected', reasonCode: 'placeholder' },
        expiresAt: now + 60_000,
      })
      const subId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: setup.ids.planId,
          studyPlanRevisionId: setup.ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 5,
          studySessionId: setup.ids.sessionId,
          sessionRevision: 7,
          sessionContentId: setup.ids.contentId,
          contentRevision: 11,
          contentInputDigest: `sha256:${'a'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
        },
        evidenceStatus: 'available',
        assessmentOpportunityId: oppId,
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedR5!.binding,
        deliveryGrantId: grantId,
        acceptedAt: now,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot: {
          policyVersion: 'learn-v2.assistance.v1',
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'server_default',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1',
          status: 'valid',
          measurementEligible: true,
          masteryEligible: true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'learn-v2.responses.v1',
        disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
        receiptId,
        responseContextVersion: 'learn-v2.response-context.v1',
        flow: 'today',
        measurementContext: { status: 'not_enrolled' },
        masteryAtAcceptance: {
          performanceTimezone: 'America/Toronto',
          opportunityRevision: 2,
          state: 'unseen',
          recordRevision: 0,
          firstIndependentLocalDate: null,
          firstIndependentTimezone: null,
        },
      })
      await ctx.db.insert('learnResponseBodies', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: setup.ids.voidId,
        submissionId: subId,
        payload,
        payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
        payloadDigest,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        submissionId: subId,
        aggregate: { learningVoidId: setup.ids.voidId },
        learningVoidId: setup.ids.voidId,
        evidenceStatus: 'available',
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: setup.ids.sourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: supportDigest,
        },
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        studyPlanRevisionId: setup.ids.planRevisionId,
        studySessionId: setup.ids.sessionId,
        assessmentOpportunityId: oppId,
        submissionId: subId,
        scoringBinding: sealedR5!.binding,
        type: 'sealed_response_scoring',
        status: 'queued',
        revision: 1,
        idempotencyKey: `sealed-r5-job:${subId}`,
        requestFingerprint: payloadDigest,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.patch(oppId, { submissionId: subId, scoringJobId: jobId, deliveryGrantId: grantId })
      return { submissionId: subId, opportunityId: oppId }
    })

    const passContent = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const missedEssentialContent = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: true }],
      misconceptionTags: ['missing_required_step'],
    })
    let sealedRound = 0
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      const content = sealedRound === 0
        ? (body.model === 'qwen/qwen3-32b' ? passContent : missedEssentialContent)
        : missedEssentialContent
      return new Response(JSON.stringify({
        id: `sealed-r5-r${sealedRound}-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 140, completion_tokens: 35, total_tokens: 175, cost: 0.00015 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      // Round 0: disagreement -> clean retryable_failure with r5_cascade_tie_break_required (NOT reconciliation_required!)
      const firstScore = await setup.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId,
        idempotencyKey: 'sealed-r5-score-round-0',
      })
      expect(firstScore).toMatchObject({
        status: 'retryable_failure',
        reasonCodes: ['r5_cascade_tie_break_required'],
      })

      // Round 1: agreement on 99% score with missed essential criterion -> commits needs_review + scored_fail + full R5 provenance!
      sealedRound = 1
      const secondScore = await setup.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId,
        idempotencyKey: 'sealed-r5-score-round-1',
      })
      expect(secondScore).toMatchObject({
        status: 'scored',
        result: {
          scorePercent: 99,
          feedbackCodes: ['needs_review'],
        },
      })
      const [oppAfter, attempts, executions] = await setup.t.run(async ctx => ([
        await ctx.db.get(opportunityId),
        await ctx.db.query('masteryAttempts').collect(),
        await ctx.db.query('learnScoringExecutions').collect(),
      ]))
      expect(oppAfter?.phase).toBe('scored_fail')
      expect(attempts[0]).toMatchObject({
        serverScorePercent: 99,
        masteryStateAfter: 'needs_review',
        result: 'needs_review',
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        scorerModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'sealed-r5-r1-deepseek/deepseek-v3.2',
        allEssentialCriteriaMet: false,
      })
      const validatedExec = executions.find(row => row.outcome === 'validated')
      expect(validatedExec).toMatchObject({
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        scorerPrimaryModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'sealed-r5-r1-deepseek/deepseek-v3.2',
        allEssentialCriteriaMet: false,
      })
      // Finding 1: sealed high-numeric failed-essential commit emits representative_fail.v2 (NOT representative_pass.v2),
      // fails isQualifyingReadinessAttempt, fails hasLaterResolvingOutcomeForOwner, and passes post-seal teaching validScore + lesson!
      const measurementEvents = await setup.t.run(ctx => ctx.db.query('learnActivityEvents').collect())
      expect(measurementEvents.some(e => e.eventType === 'representative_fail' && e.eventVersion === 'representative_fail.v2')).toBe(true)
      expect(measurementEvents.some(e => e.eventType === 'representative_pass')).toBe(false)

      const { isQualifyingReadinessAttempt } = await import('./lib/learnV2MasteryScope')
      expect(isQualifyingReadinessAttempt(attempts[0]!)).toBe(false)

      const { hasLaterResolvingOutcomeForOwner } = await import('./lib/learnV2LearnerBrief')
      const basisAttemptId = await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
        userId: OWNER.tokenIdentifier,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        kind: 'independent_application',
        attemptedAt: attempts[0]!.attemptedAt - 10_000,
        idempotencyKey: 'prior-failed-basis-for-brief-check',
        serverScorePercent: 40,
        usedHint: false,
        usedReveal: false,
        result: 'needs_review',
      }))
      expect(await setup.t.run(ctx => hasLaterResolvingOutcomeForOwner(
        ctx,
        OWNER.tokenIdentifier,
        setup.ids.blueprintIdRevision,
        setup.ids.objectiveId,
        basisAttemptId,
      ))).toBe(false)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('propagates high-numeric failed-essential R5 verdicts through adaptive completion and Phase D Canvas consistency gate (R1a Finding 1)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')

    const setup = await fixture()
    const essentialContract = {
      ...assessment,
      criteria: [
        { key: 'core', description: 'Core correctness.', weightPercent: 79, essential: true },
        { key: 'boundary', description: 'Essential boundary check.', weightPercent: 1, essential: true },
        { key: 'edge', description: 'Optional depth.', weightPercent: 20, essential: false },
      ],
    }
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(setup.ids.objectiveId, { assessmentContract: essentialContract })
      await ctx.db.patch(setup.ids.contentId, { assessmentRubricSnapshot: JSON.stringify(essentialContract) })
    })
    const activity = await addAdaptiveActivity(setup, 'r5-high-numeric-fail-adaptive')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await configureSyntheticPilot([OWNER], masteryTestSignal)
    const manifestVersion = process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies, [
      { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
      { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
    ])
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, {
      maxConcurrent: 2,
      maxDispatchesPerHour: 4,
      maxDispatchesPerDay: 8,
      maxReservedMicroUsdPerDay: 100_000,
    })

    const missedEssentialJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: false }, { key: 'edge', awarded: true }],
      misconceptionTags: ['missing_required_step'],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `adaptive-fail-ess-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: missedEssentialJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const { scorerVerdict: _v, tokenIdentifier: _t, ...baseReq } = setup.args('r5-adaptive-high-numeric-fail', 99)
      await setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, {
        status: 'submitted',
        submittedResponse: baseReq.response,
        submittedConfidence: baseReq.confidence,
      }))
      const completed = await submitMasteryAttemptForOwner(
        {
          runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => setup.t.query(ref, qArgs),
          runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => setup.t.mutation(ref, mArgs),
        } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0],
        OWNER.tokenIdentifier,
        baseReq,
        { adaptiveAdmission: { threadId: activity.threadId, activityId: 'r5-high-numeric-fail-adaptive', manifestVersion } },
      )
      expect(completed).toMatchObject({ status: 'completed', scorePercent: 99, state: 'needs_review' })
      // learnAdaptive.getThread -> representativeCompletion MUST recognize scorePercent=99 + allEssentialCriteriaMet=false as needs_practice!
      const threadState = await setup.owner.query(api.learnAdaptive.getThread, { threadId: activity.threadId })
      expect(threadState?.completion).toMatchObject({
        status: 'needs_practice',
        basis: 'server_scored_representative_task',
        activityId: 'r5-high-numeric-fail-adaptive',
      })
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('handles mid-flight R5 disable rollback on sealed Canvas without orphaning concurrency and preserves committed score reads (R1a Finding 2)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    capabilities.responses = true
    capabilities.scoring = true

    const { sealOpenWeightR5ScorerConfiguration } = await import('../server/utils/learn-open-weight-scorer')
    const { prepareSavedLearnModelScoring } = await import('./lib/learnV2MeasurementScoring')
    const { privacyDigest } = await import('./lib/learnV2ResponsePrivacy')
    const sealedR5 = await sealOpenWeightR5ScorerConfiguration()
    expect(sealedR5).not.toBeNull()

    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'sealed-canvas-r5-rollback')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await configureSyntheticPilot([OWNER], masteryTestSignal)
    const manifestVersion = process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies, [
      { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
      { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
    ])
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, {
      maxConcurrent: 2,
      maxDispatchesPerHour: 10,
      maxDispatchesPerDay: 20,
      maxReservedMicroUsdPerDay: 500_000,
    })

    const createSealedCanvasR5 = async (suffix: string) => {
      return await setup.t.run(async (ctx) => {
        const now = Date.now()
        const thread = (await ctx.db.get(activity.threadId))!
        const act = (await ctx.db.get(activity.activityDocumentId))!
        await ctx.db.patch(setup.ids.contentId, {
          inputDigest: `sha256:${'a'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
        })
        const supports = await ctx.db.query('learnClaimSupports').collect()
        const contractDigest = await privacyDigest(assessment)
        const promptDigest = await privacyDigest('Apply the evidence to a novel case.')
        const supportDigest = await privacyDigest(supports)
        const caseId = await ctx.db.insert('learnAssessmentCases', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          caseKey: `sealed-canvas-r5-case-${suffix}`,
          scenarioFingerprint: `sha256:${'a'.repeat(64)}`,
          solutionFingerprint: `sha256:${'b'.repeat(64)}`,
          identityPolicyVersion: 'learn-v2.case-identity.v1',
          usageClass: 'unknown',
        })
        const contextPins = {
          kind: 'session' as const,
          studyPlanId: setup.ids.planId,
          studyPlanRevisionId: setup.ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 5,
          studySessionId: setup.ids.sessionId,
          sessionRevision: 7,
          sessionContentId: setup.ids.contentId,
          contentRevision: 11,
          contentInputDigest: `sha256:${'a'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
          canvas: {
            threadId: thread._id,
            threadRevision: thread.revision,
            activityId: act._id,
            activityRevision: act.planRevision,
            planVersion: 'learn-adaptive.canvas-plan.v1',
            replayVersion: 'learn-adaptive.canvas-replay.v1',
            rendererVersion: 'learn-adaptive.canvas-renderer.v1',
            evaluationVersion: act.evaluationContract.version,
            pilotConfigurationVersion: manifestVersion,
          },
        }
        const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          scopeKind: 'v2',
          learningVoidId: setup.ids.voidId,
          blueprintRevisionId: setup.ids.blueprintIdRevision,
          objectiveId: setup.ids.objectiveId,
          blueprintRecordRevision: 3,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: contractDigest,
          depth: 'working',
          contextPins,
          evidenceStatus: 'available',
          delayedCheckId: `sealed-canvas-r5-check-${suffix}`,
          purpose: { kind: 'independent_application' },
          assessmentPins: {
            kind: 'session_application',
            caseId,
            promptDigest,
            rubricVersion: 'learn-v2.assessment.v1',
            rubricDigest: contractDigest,
            supportManifestDigest: supportDigest,
          },
          scoringBinding: sealedR5!.binding,
          phase: 'submitted_sealed',
          revision: 2,
          eligibilityPolicyVersion: 'learn-v2.session-application.v1',
          operationalEligibility: 'eligible',
          openAt: now - 1000,
          closeAt: now + 600_000,
          checkSequence: 0,
          originalSlot: true,
        })
        const grantId = await ctx.db.insert('learnAssessmentExposures', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          caseId,
          assessmentOpportunityId: oppId,
          learningVoidId: setup.ids.voidId,
          blueprintRevisionId: setup.ids.blueprintIdRevision,
          objectiveId: setup.ids.objectiveId,
          studySessionId: setup.ids.sessionId,
          purpose: 'practice',
          status: 'granted',
          projectionDigest: promptDigest,
          deliveryReceiptHash: promptDigest,
          serverTime: now,
          policyVersion: 'learn-v2.assessment-disclosure.v1',
          provenanceVersion: 'learn-v2.assessment-disclosure.v1',
        })
        const payload = { kind: 'text' as const, text: `Canvas sealed response ${suffix}` }
        const payloadDigest = await privacyDigest(payload)
        const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          learningVoidId: setup.ids.voidId,
          idempotencyKeyHash: `sha256:${suffix.padEnd(64, 'c').slice(0, 64)}`,
          requestDigest: payloadDigest,
          commandVersion: 'learn-v2.responses.v1',
          target: { assessmentOpportunityId: oppId },
          result: { kind: 'rejected', reasonCode: 'placeholder' },
          expiresAt: now + 60_000,
        })
        const subId = await ctx.db.insert('learnResponses', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          scopeKind: 'v2',
          learningVoidId: setup.ids.voidId,
          blueprintRevisionId: setup.ids.blueprintIdRevision,
          objectiveId: setup.ids.objectiveId,
          blueprintRecordRevision: 3,
          assessmentContractVersion: 'learn-v2.assessment.v1',
          assessmentContractDigest: contractDigest,
          depth: 'working',
          contextPins,
          evidenceStatus: 'available',
          assessmentOpportunityId: oppId,
          assessmentPins: {
            kind: 'session_application',
            caseId,
            promptDigest,
            rubricVersion: 'learn-v2.assessment.v1',
            rubricDigest: contractDigest,
            supportManifestDigest: supportDigest,
          },
          scoringBinding: sealedR5!.binding,
          deliveryGrantId: grantId,
          acceptedAt: now,
          payloadDigest,
          confidence: 4,
          assistanceSnapshot: {
            policyVersion: 'learn-v2.assistance.v1',
            state: 'unassisted',
            assistanceRevision: 0,
            substantiveHintUsedAt: null,
            answerRevealedAt: null,
            priorExposure: 'prospectively_unexposed',
            outsideHelp: 'not_reported',
            pasteObserved: false,
            focusLossObserved: false,
            instrumentationVersion: 'learn-v2.instrumentation.v1',
            instrumentationProvenance: 'server_default',
          },
          validitySnapshot: {
            policyVersion: 'learn-v2.validity.v1',
            status: 'valid',
            measurementEligible: true,
            masteryEligible: true,
            exclusionReasons: [],
          },
          bodyAvailability: 'available',
          currentEligibility: 'eligible',
          responseContractVersion: 'learn-v2.responses.v1',
          disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
          receiptId,
          responseContextVersion: 'learn-v2.response-context.v1',
          flow: 'canvas',
          measurementContext: { status: 'not_enrolled' },
          masteryAtAcceptance: {
            performanceTimezone: 'America/Toronto',
            opportunityRevision: 2,
            state: 'unseen',
            recordRevision: 0,
            firstIndependentLocalDate: null,
            firstIndependentTimezone: null,
          },
        })
        await ctx.db.insert('learnResponseBodies', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          learningVoidId: setup.ids.voidId,
          submissionId: subId,
          payload,
          payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
          payloadDigest,
        })
        await ctx.db.insert('learnResponseEvidenceLinks', {
          userId: OWNER.tokenIdentifier,
          storageVersion: 'learn-v2.measurement-storage.v1',
          createdAt: now,
          submissionId: subId,
          aggregate: { learningVoidId: setup.ids.voidId },
          learningVoidId: setup.ids.voidId,
          evidenceStatus: 'available',
          dependency: {
            kind: 'snapshot',
            sourceSnapshotId: setup.ids.sourceId,
            sourceSnapshotRevision: 1,
            sourceRecordRevision: 1,
            supportManifestDigest: supportDigest,
          },
        })
        const jobId = await ctx.db.insert('learnJobs', {
          userId: OWNER.tokenIdentifier,
          learningVoidId: setup.ids.voidId,
          blueprintRevisionId: setup.ids.blueprintIdRevision,
          studyPlanRevisionId: setup.ids.planRevisionId,
          studySessionId: setup.ids.sessionId,
          assessmentOpportunityId: oppId,
          submissionId: subId,
          scoringBinding: sealedR5!.binding,
          type: 'sealed_response_scoring',
          status: 'queued',
          revision: 1,
          idempotencyKey: `sealed-canvas-r5-job:${subId}`,
          requestFingerprint: payloadDigest,
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.patch(oppId, { submissionId: subId, scoringJobId: jobId, deliveryGrantId: grantId })
        return { submissionId: subId, opportunityId: oppId, jobId }
      })
    }

    // (a) Mid-flight R5 disable after registerSealedMasteryScoring: r5_scorer_disabled receipt settles cleanly to queued with ambiguous=false!
    const caseA = await createSealedCanvasR5('rollback-a')
    const resA = await setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseA.submissionId,
    })
    if (resA.kind !== 'acquired') throw new Error('expected acquired')
    const inputA = await setup.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseA.submissionId,
    })
    const { service: svcA, prepared: prepA } = await prepareSavedLearnModelScoring(inputA, {
      dispatchedAt: Date.now(),
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(resA.leaseToken),
    })
    const execIdA = await setup.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseA.submissionId,
      receiptJson: JSON.stringify(prepA.receipt),
    })
    // Flip R5 certification OFF mid-flight!
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    const disabledResult = await svcA.dispatch(prepA)
    expect(disabledResult.receipt.integrityResult).toBe('r5_scorer_disabled')
    const verifiedA = await setup.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
      tokenIdentifier: OWNER.tokenIdentifier,
      executionId: execIdA,
      resultJson: JSON.stringify(disabledResult),
    })
    expect(verifiedA).toBe(false)
    const [jobA, oppA, budgetsA] = await setup.t.run(async ctx => ([
      await ctx.db.get(caseA.jobId),
      await ctx.db.get(caseA.opportunityId),
      await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
    ]))
    expect(jobA?.status).toBe('queued')
    expect(jobA?.terminalReason).toBe('r5_scorer_disabled')
    expect(oppA?.phase).toBe('retryable_failure')
    const guardrailA = budgetsA.find(b => b.scope === 'guardrail')
    expect(guardrailA?.outstanding).toBe(0)
    expect(guardrailA?.ambiguousOutcomes).toBe(0)

    // (b) Mid-flight R5 disable during failSealedMasteryScoring (before register, when job has no pinned R5 models yet) does NOT crash!
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    const caseB = await createSealedCanvasR5('rollback-b')
    const resB = await setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseB.submissionId,
    })
    if (resB.kind !== 'acquired') throw new Error('expected acquired')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    await expect(setup.owner.mutation(internal.learnV2Mastery.failSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseB.submissionId,
      leaseToken: resB.leaseToken,
    })).resolves.toBeNull()
    expect((await setup.t.run(ctx => ctx.db.get(caseB.jobId)))?.status).toBe('queued')

    // (c) Fresh admission while R5 is disabled still fails closed!
    await expect(setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: caseB.submissionId,
    })).rejects.toThrow(/Adaptive scoring admission unavailable/)

    // (d) Committed sealed Canvas R5 score remains readable AFTER R5 flag is flipped back to false (Learn Standard #2)!
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    const caseC = await createSealedCanvasR5('committed-c')
    const passJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `canvas-commit-c-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const scoredC = await setup.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: caseC.submissionId,
        idempotencyKey: 'canvas-r5-commit-c',
      })
      expect(scoredC).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })

      // Flip R5 OFF and read back the committed score cleanly!
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      const readAfterRollback = await setup.owner.query(internal.learnV2Mastery.getMasterySubmissionScoringState, {
        version: 'learn-v2.public-api.v1',
        submissionId: caseC.submissionId,
        idempotencyKey: 'canvas-r5-read-after-rollback',
      })
      expect(readAfterRollback).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })

      // (e) Stage B R2 Finding #1 & #2: an already-dispatched in-flight sealed R5 call settles via
      //     recordMasteryScoringReceipt AFTER R5 toggles off, and a subsequent retry via
      //     beginSealedMasteryScoring / scoreMasterySubmission returns { kind: 'receipt' } and commits cleanly!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      const caseD = await createSealedCanvasR5('inflight-settle-and-retry-d')
      const resD = await setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: caseD.submissionId,
      })
      if (resD.kind !== 'acquired') throw new Error('expected acquired')
      const inputD = await setup.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: caseD.submissionId,
      })
      const { service: svcD, prepared: prepD } = await prepareSavedLearnModelScoring(inputD, {
        dispatchedAt: Date.now(),
        dispatchOrdinal: 1,
        leaseIdentityHash: await privacyDigest(resD.leaseToken),
      })
      const execIdD = await setup.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: caseD.submissionId,
        receiptJson: JSON.stringify(prepD.receipt),
      })
      const dispatchResultD = await svcD.dispatch(prepD)
      expect(dispatchResultD.receipt.outcome).toBe('validated')

      // Flip BOTH R5 flags OFF after provider dispatch completed, BEFORE recordMasteryScoringReceipt!
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')

      // Tampering with pinned job R5 fields must still fail closed even during rollback settlement.
      await setup.t.run(ctx => ctx.db.patch(caseD.jobId, { providerGuardModel: undefined }))
      await expect(setup.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        executionId: execIdD,
        resultJson: JSON.stringify(dispatchResultD),
      })).rejects.toThrow(/Learn bound scorer configuration unavailable/)
      await setup.t.run(ctx => ctx.db.patch(caseD.jobId, { providerGuardModel: 'deepseek/deepseek-v3.2' }))

      // Valid in-flight result verifies against pinned job fields and saves cleanly while R5 is OFF!
      const verifiedD = await setup.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        executionId: execIdD,
        resultJson: JSON.stringify(dispatchResultD),
      })
      expect(verifiedD).toBe(true)

      // Retry via beginSealedMasteryScoring returns { kind: 'receipt', executionId } while R5 is OFF!
      const retryReserveD = await setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: caseD.submissionId,
      })
      expect(retryReserveD).toEqual({ kind: 'receipt', executionId: execIdD })

      // Retry via scoreMasterySubmission commits the validated receipt and releases holds while R5 is OFF!
      const retryScoredD = await setup.owner.action(api.learnV2Mastery.scoreMasterySubmission, {
        version: 'learn-v2.public-api.v1',
        submissionId: caseD.submissionId,
        idempotencyKey: 'canvas-r5-retry-commit-after-rollback-d',
      })
      expect(retryScoredD).toMatchObject({ status: 'scored', result: { scorePercent: 100 } })
      const [jobD, oppD, budgetsD] = await setup.t.run(async ctx => ([
        await ctx.db.get(caseD.jobId),
        await ctx.db.get(caseD.opportunityId),
        await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      ]))
      expect(jobD?.status).toBe('succeeded')
      expect(oppD?.phase).toBe('scored_pass')
      expect(budgetsD.find(b => b.scope === 'guardrail')?.outstanding).toBe(0)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('preserves capability-off getMasteryScoringInput zero learnJobs read parity while pinning scoringJobId across mid-flight flag flips (#838 P2 #1)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')

    const passJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `parity-gen-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      }), { status: 200 })
    })
    try {
      // 1. Capabilities OFF on ordinary non-open-weight content: beginMasteryScoring omits pinJobForInput and
      // submitMasteryAttemptForOwner omits scoringJobId -> 0 learnJobs.by_id reads inside getMasteryScoringInput.
      const offSetup = await fixture()
      await offSetup.t.run(ctx => ctx.db.patch(offSetup.ids.contentId, { providerModel: 'openai/gpt-4o-mini' }))
      const { scorerVerdict: _ov, tokenIdentifier: _ot, ...offPublic } = offSetup.args('p2-off-mode-read-parity', 100)
      let acquiredResult: Record<string, unknown> | undefined
      let capturedInputArgs: Record<string, unknown> | undefined
      const offCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            capturedInputArgs = qArgs
          }
          return await offSetup.t.query(ref, qArgs)
        },
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await offSetup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.beginMasteryScoring)) {
            acquiredResult = out as Record<string, unknown>
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      const offResult = await submitMasteryAttemptForOwner(offCtx, OWNER.tokenIdentifier, offPublic)
      expect(offResult).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })
      expect(acquiredResult).toBeDefined()
      expect('pinJobForInput' in (acquiredResult ?? {})).toBe(false)
      expect(capturedInputArgs).toBeDefined()
      expect('scoringJobId' in (capturedInputArgs ?? {})).toBe(false)

      // 2. Mid-flight routing true -> false between beginMasteryScoring and getMasteryScoringInput:
      // beginMasteryScoring returns pinJobForInput: true so submitMasteryAttemptForOwner passes scoringJobId
      // and preserves the job's pinned approved baseline model (never reverting to unallowlisted content.providerModel).
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
      const tfSetup = await fixture()
      await tfSetup.t.run(ctx => ctx.db.patch(tfSetup.ids.contentId, { providerModel: 'meta-llama/llama-3.1-70b-instruct' }))
      const { scorerVerdict: _tfv, tokenIdentifier: _tft, ...tfPublic } = tfSetup.args('p2-midflight-true-to-false', 100)
      let tfInputArgs: Record<string, unknown> | undefined
      const tfModels: string[] = []
      fetchMock.mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { model: string }
        tfModels.push(body.model)
        return new Response(JSON.stringify({
          id: `tf-gen-${body.model}`,
          model: body.model,
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }), { status: 200 })
      })
      const tfCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            tfInputArgs = qArgs
          }
          return await tfSetup.t.query(ref, qArgs)
        },
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await tfSetup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.beginMasteryScoring)) {
            expect((out as Record<string, unknown>).pinJobForInput).toBe(true)
            vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      const tfRes = await submitMasteryAttemptForOwner(tfCtx, OWNER.tokenIdentifier, tfPublic)
      expect(tfRes).toMatchObject({ status: 'completed', scorePercent: 100, state: 'independent' })
      expect(tfInputArgs?.scoringJobId).toBeTruthy()
      expect(tfModels).toEqual(['openai/gpt-4o-mini'])

      // 3. Mid-flight routing false -> true between beginMasteryScoring and getMasteryScoringInput:
      // submitMasteryAttemptForOwner sees live routing enabled, passes scoringJobId, and fails closed with 0 fetch calls.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      const ftSetup = await fixture()
      await ftSetup.t.run(ctx => ctx.db.patch(ftSetup.ids.contentId, { providerModel: 'meta-llama/llama-3.1-70b-instruct' }))
      const { scorerVerdict: _ftv, tokenIdentifier: _ftt, ...ftPublic } = ftSetup.args('p2-midflight-false-to-true', 100)
      let ftInputArgs: Record<string, unknown> | undefined
      fetchMock.mockClear()
      const ftCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            ftInputArgs = qArgs
          }
          return await ftSetup.t.query(ref, qArgs)
        },
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await ftSetup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.beginMasteryScoring)) {
            expect('pinJobForInput' in (out as Record<string, unknown>)).toBe(false)
            vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(ftCtx, OWNER.tokenIdentifier, ftPublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(ftInputArgs?.scoringJobId).toBeTruthy()
      expect(fetchMock).not.toHaveBeenCalled()

      // 4. Mid-flight R5 certified true -> false between beginMasteryScoring and getMasteryScoringInput:
      // beginMasteryScoring pins pinJobForInput: true -> getMasteryScoringInput reads the R5 job and fails closed.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      const r5FlipSetup = await fixture()
      const { scorerVerdict: _rfv, tokenIdentifier: _rft, ...rfPublic } = r5FlipSetup.args('p2-midflight-r5-true-to-false', 100)
      let rfInputArgs: Record<string, unknown> | undefined
      const rfCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            rfInputArgs = qArgs
          }
          return await r5FlipSetup.t.query(ref, qArgs)
        },
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await r5FlipSetup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.beginMasteryScoring)) {
            expect((out as Record<string, unknown>).pinJobForInput).toBe(true)
            vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(rfCtx, OWNER.tokenIdentifier, rfPublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(rfInputArgs?.scoringJobId).toBeTruthy()
      expect(fetchMock).not.toHaveBeenCalled()
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('commits validated sealed Canvas R5 execution when R5 disables mid-flight and preserves lease on failSealedMasteryScoring (#838 P2 #2)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    capabilities.responses = true
    capabilities.scoring = true

    const { sealOpenWeightR5ScorerConfiguration } = await import('../server/utils/learn-open-weight-scorer')
    const { prepareSavedLearnModelScoring } = await import('./lib/learnV2MeasurementScoring')
    const { privacyDigest } = await import('./lib/learnV2ResponsePrivacy')
    const sealedR5 = await sealOpenWeightR5ScorerConfiguration()
    expect(sealedR5).not.toBeNull()

    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'sealed-canvas-r5-validated-commit')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await configureSyntheticPilot([OWNER], masteryTestSignal)
    const manifestVersion = process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies, [
      { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
      { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
    ])
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.productControls, {
      maxConcurrent: 2,
      maxDispatchesPerHour: 10,
      maxDispatchesPerDay: 20,
      maxReservedMicroUsdPerDay: 500_000,
    })

    const { submissionId, opportunityId, jobId } = await setup.t.run(async (ctx) => {
      const now = Date.now()
      const thread = (await ctx.db.get(activity.threadId))!
      const act = (await ctx.db.get(activity.activityDocumentId))!
      await ctx.db.patch(setup.ids.contentId, {
        inputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
      })
      const supports = await ctx.db.query('learnClaimSupports').collect()
      const contractDigest = await privacyDigest(assessment)
      const promptDigest = await privacyDigest('Apply the evidence to a novel case.')
      const supportDigest = await privacyDigest(supports)
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseKey: 'sealed-canvas-r5-validated-commit-case',
        scenarioFingerprint: `sha256:${'a'.repeat(64)}`,
        solutionFingerprint: `sha256:${'b'.repeat(64)}`,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const contextPins = {
        kind: 'session' as const,
        studyPlanId: setup.ids.planId,
        studyPlanRevisionId: setup.ids.planRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: setup.ids.sessionId,
        sessionRevision: 7,
        sessionContentId: setup.ids.contentId,
        contentRevision: 11,
        contentInputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
        canvas: {
          threadId: thread._id,
          threadRevision: thread.revision,
          activityId: act._id,
          activityRevision: act.planRevision,
          planVersion: 'learn-adaptive.canvas-plan.v1',
          replayVersion: 'learn-adaptive.canvas-replay.v1',
          rendererVersion: 'learn-adaptive.canvas-renderer.v1',
          evaluationVersion: act.evaluationContract.version,
          pilotConfigurationVersion: manifestVersion,
        },
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        evidenceStatus: 'available',
        delayedCheckId: 'sealed-canvas-r5-validated-commit-check',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedR5!.binding,
        phase: 'submitted_sealed',
        revision: 2,
        eligibilityPolicyVersion: 'learn-v2.session-application.v1',
        operationalEligibility: 'eligible',
        openAt: now - 1000,
        closeAt: now + 600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseId,
        assessmentOpportunityId: oppId,
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        studySessionId: setup.ids.sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: promptDigest,
        serverTime: now,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.assessment-disclosure.v1',
      })
      const payload = { kind: 'text' as const, text: 'Validated Canvas R5 response before disable.' }
      const payloadDigest = await privacyDigest(payload)
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: setup.ids.voidId,
        idempotencyKeyHash: `sha256:${'e'.repeat(64)}`,
        requestDigest: payloadDigest,
        commandVersion: 'learn-v2.responses.v1',
        target: { assessmentOpportunityId: oppId },
        result: { kind: 'rejected', reasonCode: 'placeholder' },
        expiresAt: now + 60_000,
      })
      const subId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        objectiveId: setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        evidenceStatus: 'available',
        assessmentOpportunityId: oppId,
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedR5!.binding,
        deliveryGrantId: grantId,
        acceptedAt: now,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot: {
          policyVersion: 'learn-v2.assistance.v1',
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'server_default',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1',
          status: 'valid',
          measurementEligible: true,
          masteryEligible: true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'learn-v2.responses.v1',
        disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
        receiptId,
        responseContextVersion: 'learn-v2.response-context.v1',
        flow: 'canvas',
        measurementContext: { status: 'not_enrolled' },
        masteryAtAcceptance: {
          performanceTimezone: 'America/Toronto',
          opportunityRevision: 2,
          state: 'unseen',
          recordRevision: 0,
          firstIndependentLocalDate: null,
          firstIndependentTimezone: null,
        },
      })
      await ctx.db.insert('learnResponseBodies', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: setup.ids.voidId,
        submissionId: subId,
        payload,
        payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
        payloadDigest,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        submissionId: subId,
        aggregate: { learningVoidId: setup.ids.voidId },
        learningVoidId: setup.ids.voidId,
        evidenceStatus: 'available',
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: setup.ids.sourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: supportDigest,
        },
      })
      const jId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: setup.ids.voidId,
        blueprintRevisionId: setup.ids.blueprintIdRevision,
        studyPlanRevisionId: setup.ids.planRevisionId,
        studySessionId: setup.ids.sessionId,
        assessmentOpportunityId: oppId,
        submissionId: subId,
        scoringBinding: sealedR5!.binding,
        type: 'sealed_response_scoring',
        status: 'queued',
        revision: 1,
        idempotencyKey: `sealed-canvas-r5-validated:${subId}`,
        requestFingerprint: payloadDigest,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.patch(oppId, { submissionId: subId, scoringJobId: jId, deliveryGrantId: grantId })
      return { submissionId: subId, opportunityId: oppId, jobId: jId }
    })

    const passJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `canvas-validated-disable-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const lease = await setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
      })
      if (lease.kind !== 'acquired') throw new Error('expected acquired')
      const input = await setup.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
      })
      const { service, prepared } = await prepareSavedLearnModelScoring(input, {
        dispatchedAt: Date.now(),
        dispatchOrdinal: 1,
        leaseIdentityHash: await privacyDigest(lease.leaseToken),
      })
      const executionId = await setup.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
        receiptJson: JSON.stringify(prepared.receipt),
      })
      const dispatchResult = await service.dispatch(prepared)
      const verified = await setup.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        executionId,
        resultJson: JSON.stringify(dispatchResult),
      })
      expect(verified).toBe(true)

      // Flip R5 certification OFF right between recordMasteryScoringReceipt and commitSealedMasteryAttempt!
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')

      // 1. Calling failSealedMasteryScoring with an uncommitted validated execution is a safe no-op:
      // lease stays intact, job remains running, opportunity is NOT reconciliation_required, budget is NOT ambiguous.
      await setup.owner.mutation(internal.learnV2Mastery.failSealedMasteryScoring, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
        leaseToken: lease.leaseToken,
      })
      const [jobAfterFail, oppAfterFail, budgetsAfterFail] = await setup.t.run(async ctx => ([
        await ctx.db.get(jobId),
        await ctx.db.get(opportunityId),
        await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      ]))
      expect(jobAfterFail?.status).toBe('running')
      expect(jobAfterFail?.leaseToken).toBe(lease.leaseToken)
      expect(oppAfterFail?.phase).toBe('scoring_pending')
      const guardrailAfterFail = budgetsAfterFail.find(b => b.scope === 'guardrail')
      expect(guardrailAfterFail?.outstanding).toBe(2)
      expect(guardrailAfterFail?.ambiguousOutcomes).toBe(0)

      // 2. Fail-closed provenance check STILL rejects tampered/missing R5 fields even while R5 flag is OFF.
      await setup.t.run(ctx => ctx.db.patch(executionId, { guardResponseId: undefined }))
      await expect(setup.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
        executionId,
      })).rejects.toThrow(/Learn verified receipt required/)
      await setup.t.run(ctx => ctx.db.patch(executionId, { guardResponseId: 'canvas-validated-disable-deepseek/deepseek-v3.2' }))

      // 3. Validated sealed Canvas R5 execution commits cleanly while R5 flag is OFF and releases concurrency holds!
      const attemptId = await setup.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId,
        executionId,
      })
      const [attempt, jobAfterCommit, oppAfterCommit, budgetsAfterCommit] = await setup.t.run(async ctx => ([
        await ctx.db.get(attemptId),
        await ctx.db.get(jobId),
        await ctx.db.get(opportunityId),
        await ctx.db.query('learnAdaptiveProviderBudgets').collect(),
      ]))
      expect(attempt).toMatchObject({
        serverScorePercent: 100,
        masteryStateAfter: 'independent',
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        scorerModel: 'qwen/qwen3-32b',
        scorerGuardModel: 'deepseek/deepseek-v3.2',
        guardResponseId: 'canvas-validated-disable-deepseek/deepseek-v3.2',
        allEssentialCriteriaMet: true,
      })
      expect(jobAfterCommit?.status).toBe('succeeded')
      expect(oppAfterCommit?.phase).toBe('scored_pass')
      expect(oppAfterCommit?.authoritativeAttemptId).toBe(attemptId)
      const guardrailAfterCommit = budgetsAfterCommit.find(b => b.scope === 'guardrail')
      expect(guardrailAfterCommit?.outstanding).toBe(0)
      expect(guardrailAfterCommit?.ambiguousOutcomes).toBe(0)
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('covers mid-flight routing true->false pin preservation, bounded_rubric R5 recovery, provenance cleanup, compat gating, missing provenance fail-closed, and downward verdict tampering (R1a Findings 4, 5, 6, 7, 8, 9)', async () => {
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    // --- Finding 4: mid-flight LEARN_OPEN_WEIGHT_ROUTING_ENABLED true -> false preserves pinned scoringJob.providerModel ---
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
    const f4Setup = await fixture()
    await f4Setup.t.run(ctx => ctx.db.patch(f4Setup.ids.contentId, {
      providerModel: 'meta-llama/llama-3.1-70b-instruct',
    }))
    const { scorerVerdict: _f4v, ...f4Req } = f4Setup.args('r1a-finding4-routing-flip', 100)
    const f4Lease = await f4Setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, f4Req)
    if (f4Lease.kind !== 'acquired') throw new Error('expected acquired lease')
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
    const f4Input = await f4Setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      ...f4Req,
      scoringJobId: f4Lease.jobId,
    })
    expect(f4Input).toMatchObject({ kind: 'score', model: 'openai/gpt-4o-mini' })

    // --- Finding 9: reject downward AND upward verdict flag tampering on R5 commits ---
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    const f9Setup = await fixture()
    const f9Command = f9Setup.args('r1a-finding9-downward-tamper', 100)
    const { scorerVerdict: _f9v, ...f9Req } = f9Command
    const f9Lease = await f9Setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, f9Req)
    if (f9Lease.kind !== 'acquired') throw new Error('expected acquired lease')
    const f9Input = await f9Setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, {
      ...f9Req,
      scoringJobId: f9Lease.jobId,
    })
    if (f9Input.kind !== 'score') throw new Error('expected scoring input')
    await f9Setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
      tokenIdentifier: OWNER.tokenIdentifier,
      jobId: f9Lease.jobId,
      leaseToken: f9Lease.leaseToken,
    })
    await expect(f9Setup.t.mutation(legacyMasteryAttempt, {
      ...f9Command,
      scorerVerdict: {
        ...f9Command.scorerVerdict,
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        allEssentialCriteriaMet: false,
        passed: true,
      },
      scoringJobId: f9Lease.jobId,
      scoringLeaseToken: f9Lease.leaseToken,
      providerResponseId: 'f9-primary',
      guardResponseId: 'f9-guard',
      scoredSourceSnapshotIds: f9Input.sourceSnapshotIds,
      scoredContentRevisionPins: f9Input.contentRevisionPins,
    })).rejects.toThrow(/Server scorer verdict is invalid/)

    await expect(f9Setup.t.mutation(legacyMasteryAttempt, {
      ...f9Command,
      scorerVerdict: {
        ...f9Command.scorerVerdict,
        scorerVersion: 'learn-v2.open-weight-mastery-cascade.v1',
        scorerEpoch: 'learn-v2.open-weight-r5-cascade.v1',
        allEssentialCriteriaMet: true,
        passed: false,
      },
      scoringJobId: f9Lease.jobId,
      scoringLeaseToken: f9Lease.leaseToken,
      providerResponseId: 'f9-primary',
      guardResponseId: 'f9-guard',
      scoredSourceSnapshotIds: f9Input.sourceSnapshotIds,
      scoredContentRevisionPins: f9Input.contentRevisionPins,
    })).rejects.toThrow(/Server scorer verdict is invalid/)

    // --- Finding 6 (legacy retry cleanup): stale responseIds cleared on re-lease & absent tieBreakerResponseId cleared on success ---
    await f9Setup.t.run(ctx => ctx.db.patch(f9Lease.jobId, {
      status: 'queued',
      leaseToken: undefined,
      leaseExpiresAt: undefined,
      providerResponseId: 'stale-primary-id',
      guardResponseId: 'stale-guard-id',
      tieBreakerResponseId: 'stale-tb-id',
    }))
    const f6RetryLease = await f9Setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, f9Req)
    if (f6RetryLease.kind !== 'acquired') throw new Error('expected re-leased job')
    const f6ReleasedJob = await f9Setup.t.run(ctx => ctx.db.get(f6RetryLease.jobId))
    expect(f6ReleasedJob?.providerResponseId).toBeUndefined()
    expect(f6ReleasedJob?.guardResponseId).toBeUndefined()
    expect(f6ReleasedJob?.tieBreakerResponseId).toBeUndefined()

    // --- Finding 6 (sealed tie-breaker NOT pre-written on execution) & Finding 8 (missing execution provenance fails closed) ---
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_TIE_BREAKER_MODEL', 'openai/gpt-4o-mini')
    capabilities.responses = true
    capabilities.scoring = true
    const { sealOpenWeightR5ScorerConfiguration } = await import('../server/utils/learn-open-weight-scorer')
    const { prepareSavedLearnModelScoring } = await import('./lib/learnV2MeasurementScoring')
    const { privacyDigest } = await import('./lib/learnV2ResponsePrivacy')
    const sealedWithTb = await sealOpenWeightR5ScorerConfiguration()
    expect(sealedWithTb?.pair.tieBreakerModel).toBe('openai/gpt-4o-mini')

    const f6Setup = await fixture()
    const { submissionId: f6SubId, jobId: f6JobId } = await f6Setup.t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.patch(f6Setup.ids.contentId, {
        inputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
      })
      const supports = await ctx.db.query('learnClaimSupports').collect()
      const contractDigest = await privacyDigest(assessment)
      const promptDigest = await privacyDigest('Apply the evidence to a novel case.')
      const supportDigest = await privacyDigest(supports)
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseKey: 'sealed-r5-f6-case',
        scenarioFingerprint: `sha256:${'a'.repeat(64)}`,
        solutionFingerprint: `sha256:${'b'.repeat(64)}`,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      const contextPins = {
        kind: 'session' as const,
        studyPlanId: f6Setup.ids.planId,
        studyPlanRevisionId: f6Setup.ids.planRevisionId,
        planRevision: 1,
        planRecordRevision: 5,
        studySessionId: f6Setup.ids.sessionId,
        sessionRevision: 7,
        sessionContentId: f6Setup.ids.contentId,
        contentRevision: 11,
        contentInputDigest: `sha256:${'a'.repeat(64)}`,
        generatorVersion: 'learn-v2.session-content.v1',
      }
      const oppId = await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: f6Setup.ids.voidId,
        blueprintRevisionId: f6Setup.ids.blueprintIdRevision,
        objectiveId: f6Setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        evidenceStatus: 'available',
        delayedCheckId: 'sealed-r5-f6-check',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedWithTb!.binding,
        phase: 'submitted_sealed',
        revision: 2,
        eligibilityPolicyVersion: 'learn-v2.session-application.v1',
        operationalEligibility: 'eligible',
        openAt: now - 1000,
        closeAt: now + 600_000,
        checkSequence: 0,
        originalSlot: true,
      })
      const grantId = await ctx.db.insert('learnAssessmentExposures', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseId,
        assessmentOpportunityId: oppId,
        learningVoidId: f6Setup.ids.voidId,
        blueprintRevisionId: f6Setup.ids.blueprintIdRevision,
        objectiveId: f6Setup.ids.objectiveId,
        studySessionId: f6Setup.ids.sessionId,
        purpose: 'practice',
        status: 'granted',
        projectionDigest: promptDigest,
        deliveryReceiptHash: promptDigest,
        serverTime: now,
        policyVersion: 'learn-v2.assessment-disclosure.v1',
        provenanceVersion: 'learn-v2.assessment-disclosure.v1',
      })
      const payload = { kind: 'text' as const, text: 'F6/F8 sealed response' }
      const payloadDigest = await privacyDigest(payload)
      const receiptId = await ctx.db.insert('learnResponseCommandReceipts', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: f6Setup.ids.voidId,
        idempotencyKeyHash: `sha256:${'d'.repeat(64)}`,
        requestDigest: payloadDigest,
        commandVersion: 'learn-v2.responses.v1',
        target: { assessmentOpportunityId: oppId },
        result: { kind: 'rejected', reasonCode: 'placeholder' },
        expiresAt: now + 60_000,
      })
      const subId = await ctx.db.insert('learnResponses', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: f6Setup.ids.voidId,
        blueprintRevisionId: f6Setup.ids.blueprintIdRevision,
        objectiveId: f6Setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins,
        evidenceStatus: 'available',
        assessmentOpportunityId: oppId,
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: supportDigest,
        },
        scoringBinding: sealedWithTb!.binding,
        deliveryGrantId: grantId,
        acceptedAt: now,
        payloadDigest,
        confidence: 4,
        assistanceSnapshot: {
          policyVersion: 'learn-v2.assistance.v1',
          state: 'unassisted',
          assistanceRevision: 0,
          substantiveHintUsedAt: null,
          answerRevealedAt: null,
          priorExposure: 'prospectively_unexposed',
          outsideHelp: 'not_reported',
          pasteObserved: false,
          focusLossObserved: false,
          instrumentationVersion: 'learn-v2.instrumentation.v1',
          instrumentationProvenance: 'server_default',
        },
        validitySnapshot: {
          policyVersion: 'learn-v2.validity.v1',
          status: 'valid',
          measurementEligible: true,
          masteryEligible: true,
          exclusionReasons: [],
        },
        bodyAvailability: 'available',
        currentEligibility: 'eligible',
        responseContractVersion: 'learn-v2.responses.v1',
        disclosurePolicyVersion: 'learn-v2.assessment-disclosure.v1',
        receiptId,
        responseContextVersion: 'learn-v2.response-context.v1',
        flow: 'today',
        measurementContext: { status: 'not_enrolled' },
        masteryAtAcceptance: {
          performanceTimezone: 'America/Toronto',
          opportunityRevision: 2,
          state: 'unseen',
          recordRevision: 0,
          firstIndependentLocalDate: null,
          firstIndependentTimezone: null,
        },
      })
      await ctx.db.insert('learnResponseBodies', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        learningVoidId: f6Setup.ids.voidId,
        submissionId: subId,
        payload,
        payloadBytes: new TextEncoder().encode(JSON.stringify(payload)).byteLength,
        payloadDigest,
      })
      await ctx.db.insert('learnResponseEvidenceLinks', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        submissionId: subId,
        aggregate: { learningVoidId: f6Setup.ids.voidId },
        learningVoidId: f6Setup.ids.voidId,
        evidenceStatus: 'available',
        dependency: {
          kind: 'snapshot',
          sourceSnapshotId: f6Setup.ids.sourceId,
          sourceSnapshotRevision: 1,
          sourceRecordRevision: 1,
          supportManifestDigest: supportDigest,
        },
      })
      const jobId = await ctx.db.insert('learnJobs', {
        userId: OWNER.tokenIdentifier,
        learningVoidId: f6Setup.ids.voidId,
        blueprintRevisionId: f6Setup.ids.blueprintIdRevision,
        studyPlanRevisionId: f6Setup.ids.planRevisionId,
        studySessionId: f6Setup.ids.sessionId,
        assessmentOpportunityId: oppId,
        submissionId: subId,
        scoringBinding: sealedWithTb!.binding,
        type: 'sealed_response_scoring',
        status: 'queued',
        revision: 1,
        idempotencyKey: `sealed-r5-f6-job:${subId}`,
        requestFingerprint: payloadDigest,
        attempts: 0,
        tieBreakerResponseId: 'stale-sealed-tb-id',
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.patch(oppId, { submissionId: subId, scoringJobId: jobId, deliveryGrantId: grantId })
      return { submissionId: subId, jobId }
    })

    const f6Lease = await f6Setup.owner.mutation(internal.learnV2Mastery.beginSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: f6SubId,
    })
    if (f6Lease.kind !== 'acquired') throw new Error('expected acquired')
    // Re-lease cleared stale tieBreakerResponseId on job
    expect((await f6Setup.t.run(ctx => ctx.db.get(f6JobId)))?.tieBreakerResponseId).toBeUndefined()
    const f6Input = await f6Setup.owner.query(internal.learnV2Mastery.getSealedMasteryScoringInput, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: f6SubId,
    })
    const { service: f6Svc, prepared: f6Prep } = await prepareSavedLearnModelScoring(f6Input, {
      dispatchedAt: Date.now(),
      dispatchOrdinal: 1,
      leaseIdentityHash: await privacyDigest(f6Lease.leaseToken),
    })
    const f6ExecId = await f6Setup.owner.mutation(internal.learnV2Mastery.registerSealedMasteryScoring, {
      tokenIdentifier: OWNER.tokenIdentifier,
      submissionId: f6SubId,
      receiptJson: JSON.stringify(f6Prep.receipt),
    })
    // Finding 6: saveLearnScoringExecution MUST NOT pre-write scorerTieBreakerModel before tie-breaker runs!
    expect((await f6Setup.t.run(ctx => ctx.db.get(f6ExecId)))?.scorerTieBreakerModel).toBeUndefined()

    const passJson = JSON.stringify({
      criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }],
      misconceptionTags: [],
    })
    const f6Fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string }
      return new Response(JSON.stringify({
        id: `f6-agree-${body.model}`,
        model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: passJson } }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0001 },
        openrouter_metadata: {
          requested: body.model,
          strategy: 'direct',
          attempt: 1,
          endpoints: { available: [{ provider: 'DeepInfra', model: body.model, selected: true }] },
          pipeline: [],
        },
      }), { status: 200 })
    })
    try {
      const f6Result = await f6Svc.dispatch(f6Prep)
      const f6Verified = await f6Setup.owner.mutation(internal.learnV2Mastery.recordMasteryScoringReceipt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        executionId: f6ExecId,
        resultJson: JSON.stringify(f6Result),
      })
      expect(f6Verified).toBe(true)
      const f6ExecAfter = await f6Setup.t.run(ctx => ctx.db.get(f6ExecId))
      expect(f6ExecAfter?.scorerTieBreakerModel).toBeUndefined()
      expect(f6ExecAfter?.tieBreakerResponseId).toBeUndefined()

      // Finding 8: missing execution guardResponseId fails closed on commitSealedMasteryAttempt!
      await f6Setup.t.run(ctx => ctx.db.patch(f6ExecId, { guardResponseId: undefined }))
      await expect(f6Setup.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: f6SubId,
        executionId: f6ExecId,
      })).rejects.toThrow(/Learn verified receipt required/)

      // Restore guardResponseId -> commits cleanly with ZERO false tie-breaker provenance!
      await f6Setup.t.run(ctx => ctx.db.patch(f6ExecId, { guardResponseId: 'f6-agree-deepseek/deepseek-v3.2' }))
      const f6AttemptId = await f6Setup.owner.mutation(internal.learnV2Mastery.commitSealedMasteryAttempt, {
        tokenIdentifier: OWNER.tokenIdentifier,
        submissionId: f6SubId,
        executionId: f6ExecId,
      })
      const f6Attempt = await f6Setup.t.run(ctx => ctx.db.get(f6AttemptId))
      expect(f6Attempt?.scorerTieBreakerModel).toBeUndefined()
      expect(f6Attempt?.tieBreakerResponseId).toBeUndefined()
      expect(f6Attempt?.guardResponseId).toBe('f6-agree-deepseek/deepseek-v3.2')
    }
    finally {
      f6Fetch.mockRestore()
    }

    // --- Finding 7: acceptCompatibilityResponse rejects R5 binding when R5 is OFF and deterministic binding when R5 is ON ---
    const f7Setup = await fixture()
    const f7Act = await addAdaptiveActivity(f7Setup, 'compat-r5-gate-f7')
    await f7Setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    await configureSyntheticPilot([OWNER], masteryTestSignal)
    const f7Manifest = process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST!
    Object.assign(ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies, [
      { model: 'qwen/qwen3-32b', inputUsdPerMillionTokens: 0.35, outputUsdPerMillionTokens: 0.8 },
      { model: 'deepseek/deepseek-v3.2', inputUsdPerMillionTokens: 0.4, outputUsdPerMillionTokens: 1.0 },
      { model: 'openai/gpt-4o-mini', inputUsdPerMillionTokens: 0.15, outputUsdPerMillionTokens: 0.6 },
    ])
    const f7OppId = await f7Setup.t.run(async (ctx) => {
      const now = Date.now()
      const thread = (await ctx.db.get(f7Act.threadId))!
      const act = (await ctx.db.get(f7Act.activityDocumentId))!
      const contractDigest = await privacyDigest(assessment)
      const promptDigest = await privacyDigest('Apply the evidence to a novel case.')
      const caseId = await ctx.db.insert('learnAssessmentCases', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        caseKey: 'compat-f7-case',
        scenarioFingerprint: `sha256:${'a'.repeat(64)}`,
        solutionFingerprint: `sha256:${'b'.repeat(64)}`,
        identityPolicyVersion: 'learn-v2.case-identity.v1',
        usageClass: 'unknown',
      })
      return await ctx.db.insert('learnAssessmentOpportunities', {
        userId: OWNER.tokenIdentifier,
        storageVersion: 'learn-v2.measurement-storage.v1',
        createdAt: now,
        scopeKind: 'v2',
        learningVoidId: f7Setup.ids.voidId,
        blueprintRevisionId: f7Setup.ids.blueprintIdRevision,
        objectiveId: f7Setup.ids.objectiveId,
        blueprintRecordRevision: 3,
        assessmentContractVersion: 'learn-v2.assessment.v1',
        assessmentContractDigest: contractDigest,
        depth: 'working',
        contextPins: {
          kind: 'session',
          studyPlanId: f7Setup.ids.planId,
          studyPlanRevisionId: f7Setup.ids.planRevisionId,
          planRevision: 1,
          planRecordRevision: 5,
          studySessionId: f7Setup.ids.sessionId,
          sessionRevision: 7,
          sessionContentId: f7Setup.ids.contentId,
          contentRevision: 11,
          contentInputDigest: `sha256:${'a'.repeat(64)}`,
          generatorVersion: 'learn-v2.session-content.v1',
          canvas: {
            threadId: thread._id,
            threadRevision: thread.revision,
            activityId: act._id,
            activityRevision: act.planRevision,
            planVersion: 'learn-adaptive.canvas-plan.v1',
            replayVersion: 'learn-adaptive.canvas-replay.v1',
            rendererVersion: 'learn-adaptive.canvas-renderer.v1',
            evaluationVersion: act.evaluationContract.version,
            pilotConfigurationVersion: f7Manifest,
          },
        },
        evidenceStatus: 'available',
        delayedCheckId: 'compat-f7-opp',
        purpose: { kind: 'independent_application' },
        assessmentPins: {
          kind: 'session_application',
          caseId,
          promptDigest,
          rubricVersion: 'learn-v2.assessment.v1',
          rubricDigest: contractDigest,
          supportManifestDigest: `sha256:${'e'.repeat(64)}`,
        },
        scoringBinding: sealedWithTb!.binding,
        phase: 'test_open',
        revision: 1,
        eligibilityPolicyVersion: 'learn-v2.session-application.v1',
        operationalEligibility: 'eligible',
        openAt: now - 1000,
        closeAt: now + 600_000,
        checkSequence: 0,
        originalSlot: true,
      })
    })
    const { scorerVerdict: _f7v, ...f7BaseReq } = f7Setup.args('compat-f7-req', 80)
    const f7CompatArgs = {
      ...f7BaseReq,
      adaptiveAdmission: { threadId: f7Act.threadId, activityId: 'compat-r5-gate-f7', manifestVersion: f7Manifest },
    }
    // R5 binding with R5 OFF -> MUST deny!
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    await expect(f7Setup.owner.mutation(internal.learnV2Mastery.acceptCompatibilityMasterySubmission, f7CompatArgs))
      .rejects.toThrow(/Adaptive scoring authority unavailable/)

    // Deterministic binding with R5 ON -> MUST deny!
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
    await f7Setup.t.run(ctx => ctx.db.patch(f7OppId, {
      scoringBinding: {
        kind: 'deterministic',
        engineVersion: 'learn-v2.deterministic-scorer.v1',
        thresholdVersion: 'learn-v2.mastery-threshold.v1',
        thresholdPercent: 80,
        transitionVersion: 'learn-v2.mastery-transition.v1',
      },
    }))
    await expect(f7Setup.owner.mutation(internal.learnV2Mastery.acceptCompatibilityMasterySubmission, f7CompatArgs))
      .rejects.toThrow(/Adaptive scoring authority unavailable/)

    // --- Finding 5: readLearnAssessmentScoringInput accepts sealed R5 bounded_rubric measurement item ---
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
    vi.stubEnv('CF_ACCOUNT_ID', 'test-account')
    vi.stubEnv('CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    const { readLearnAssessmentScoringInput } = await import('./lib/learnV2AssessmentScoringInput')
    const { seedMeasurementStorage } = await import('../tests/fixtures/learn-v2-measurement-storage')
    const f5T = convexTest(schema, modules)
    const f5Opp = await f5T.run(async (ctx) => {
      const seeded = await seedMeasurementStorage(ctx, OWNER.tokenIdentifier)
      const contract = {
        version: 'learn-v2.assessment.v1' as const,
        kind: 'bounded_rubric' as const,
        responseFormat: 'short_text' as const,
        instructions: 'Analyze the novel scenario carefully.',
        passingScorePercent: 80 as const,
        criteria: [{ key: 'core', description: 'Core concept', weightPercent: 100 }],
      }
      const contractDigest = await privacyDigest(contract)
      const prompt = 'Analyze the novel scenario carefully.'
      const declaredStimulus = 'Given: system state X transitions to Y.'
      const responseSpec = { kind: 'bounded_rubric' as const, version: contract.version, maxCodeUnits: 12000 as const }
      const promptDigest = await privacyDigest({ prompt, declaredStimulus, responseSpec })
      const payload = {
        kind: 'bounded_rubric' as const,
        keyInsufficientReason: 'Open-ended reasoning requires rubric evaluation.',
        criteria: [{ key: 'core', description: 'Core concept', weightPercent: 100 }],
      }
      const { measurementSupportPins } = await import('./lib/learnV2MeasurementEvidenceReads')
      const seededSpec = (await ctx.db.get(seeded.rows.learnMeasurementScoringSpecs))!
      const scoringSpecDigest = await privacyDigest({
        payload,
        referenceSolution: seededSpec.referenceSolution,
        derivation: seededSpec.derivation,
        scoringBinding: sealedWithTb!.binding,
      })
      const claims = await ctx.db.query('learnMeasurementClaims')
        .withIndex('by_userId_and_itemId_and_order', q => q.eq('userId', OWNER.tokenIdentifier).eq('itemId', seeded.rows.learnMeasurementItems))
        .collect()
      const manifest = []
      for (const claim of claims) {
        const claimDigest = await privacyDigest(claim.claim ?? '')
        await ctx.db.patch(claim._id, {
          assessmentContractVersion: contract.version,
          assessmentContractDigest: contractDigest,
          claimDigest,
        })
        const supports = await ctx.db.query('learnMeasurementSupports')
          .withIndex('by_userId_and_claimId', q => q.eq('userId', OWNER.tokenIdentifier).eq('claimId', claim._id))
          .collect()
        const pinnedSupports = []
        for (const support of supports) {
          const excerpt = (await ctx.db.get(support.sourceExcerptId))!
          const excerptDigest = await privacyDigest(excerpt.excerpt)
          const locatorDigest = await privacyDigest(excerpt.locator)
          await ctx.db.patch(support._id, {
            assessmentContractVersion: contract.version,
            assessmentContractDigest: contractDigest,
            excerptDigest,
            locatorDigest,
          })
          pinnedSupports.push(measurementSupportPins((await ctx.db.get(support._id))!))
        }
        manifest.push({ order: claim.order, part: claim.part, claim: claim.claim, claimDigest, revision: claim.revision, supports: pinnedSupports })
      }
      const supportManifestDigest = await privacyDigest(manifest)
      await ctx.db.patch(seeded.learningVoidId, { activeBlueprintRevisionId: seeded.scope.blueprintRevisionId })
      await ctx.db.patch(seeded.scope.blueprintRevisionId, { status: 'accepted', acceptedAt: 1_800_000_000_000 })
      await ctx.db.patch(seeded.scope.contextPins.studyPlanId, { activeRevisionId: seeded.scope.contextPins.studyPlanRevisionId })
      await ctx.db.patch(seeded.scope.contextPins.studyPlanRevisionId, {
        status: 'accepted',
        acceptedAt: 1_800_000_000_000,
        blueprintRevisionId: seeded.scope.blueprintRevisionId,
        blueprintRecordRevision: 1,
      })
      await ctx.db.patch(seeded.scope.objectiveId, { depth: 'working', assessmentContract: contract })
      await ctx.db.patch(seeded.rows.learnMeasurementValidations, {
        assessmentContractVersion: contract.version,
        assessmentContractDigest: contractDigest,
      })
      await ctx.db.patch(seeded.rows.learnMeasurementFamilies, {
        assessmentContractVersion: contract.version,
        assessmentContractDigest: contractDigest,
        status: 'provisional_equivalent',
      })
      await ctx.db.patch(seeded.rows.learnMeasurementScoringSpecs, {
        assessmentContractVersion: contract.version,
        assessmentContractDigest: contractDigest,
        digest: scoringSpecDigest,
        payload,
        scoringBinding: sealedWithTb!.binding,
      })
      await ctx.db.patch(seeded.rows.learnMeasurementItems, {
        assessmentContractVersion: contract.version,
        assessmentContractDigest: contractDigest,
        prompt,
        declaredStimulus,
        responseSpec,
        promptDigest,
        scoringSpecDigest,
        supportManifestDigest,
        status: 'published',
        evidenceStatus: 'available',
      })
      const itemPins = {
        ...seeded.itemPins,
        promptDigest,
        scoringSpecDigest,
        supportManifestDigest,
      }
      const assignment = (await ctx.db.get(seeded.rows.learnMeasurementAssignments))!
      if (assignment.status === 'admitted' && assignment.allocation.kind === 'three_case') {
        await ctx.db.patch(assignment._id, {
          assessmentContractVersion: contract.version,
          assessmentContractDigest: contractDigest,
          allocation: { ...assignment.allocation, cold: itemPins },
        })
      }
      await ctx.db.patch(seeded.rows.learnAssessmentOpportunities, {
        assessmentContractVersion: contract.version,
        assessmentContractDigest: contractDigest,
        assessmentPins: { kind: 'measurement', itemPins },
        scoringBinding: sealedWithTb!.binding,
      })
      return (await ctx.db.get(seeded.rows.learnAssessmentOpportunities))!
    })
    const f5Read = await f5T.run(ctx => readLearnAssessmentScoringInput(ctx, OWNER.tokenIdentifier, f5Opp, 'recovery', 'Learner response for bounded rubric'))
    expect(f5Read.scoringSpec?.kind).toBe('bounded_rubric')
    expect(f5Read.scoringInput.declaredStimulus).toBe('Given: system state X transitions to Y.')
    await expect(f5T.run(async (ctx) => {
      const badBinding = { ...sealedWithTb!.binding, scorerVersion: 'learn-v2.mastery-scorer.v1' }
      if (f5Opp.assessmentPins.kind !== 'measurement') throw new Error('expected measurement pins')
      const specRow = (await ctx.db.get(f5Opp.assessmentPins.itemPins.scoringSpecId))!
      const badSpecDigest = await privacyDigest({
        payload: specRow.payload,
        referenceSolution: specRow.referenceSolution,
        derivation: specRow.derivation,
        scoringBinding: badBinding,
      })
      await ctx.db.patch(f5Opp.assessmentPins.itemPins.scoringSpecId, { scoringBinding: badBinding, digest: badSpecDigest })
      await ctx.db.patch(f5Opp.assessmentPins.itemPins.itemId, { scoringSpecDigest: badSpecDigest })
      return await readLearnAssessmentScoringInput(ctx, OWNER.tokenIdentifier, {
        ...f5Opp,
        scoringBinding: badBinding,
        assessmentPins: {
          kind: 'measurement',
          itemPins: { ...f5Opp.assessmentPins.itemPins, scoringSpecDigest: badSpecDigest },
        },
      }, 'recovery', 'Learner response for bounded rubric')
    })).rejects.toThrow(/Learn declared stimulus scorer configuration required/)
  })

  test('never silently promotes an R2 open-weight content model to baseline R5 mastery scorer when routing is enabled and R5 certification is off (#820/#821)', async () => {
    vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
    vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
    vi.stubEnv('LEARN_V2_MASTERY_MODEL', '')
    vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
    vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
    vi.stubEnv('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'test-gateway')
    vi.stubEnv('NUXT_OPENROUTER_API_KEY', 'test-key')

    const setup = await fixture()
    // Simulate a lesson published by R2 open-weight content generation
    await setup.t.run(async (ctx) => {
      const contents = await ctx.db.query('sessionContent').collect()
      for (const content of contents) {
        await ctx.db.patch(content._id, { providerModel: 'mistralai/mistral-small-2603' })
      }
    })
    const { scorerVerdict: _verdict, ...request } = setup.args('r2-content-uncertified-r5-fail-closed', 80)
    const { tokenIdentifier: _tokenIdentifier, ...publicRequest } = request
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    try {
      // Without an explicit baseline scorer model configured, fails closed before any provider call
      await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicRequest))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).not.toHaveBeenCalled()

      // With LEARN_V2_MASTERY_MODEL configured, dispatches baseline scorer (never mistralai/mistral-small-2603)
      // and binds recorded scorerModel to the lease-stamped model even if env changes mid-flight
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
      fetchMock.mockImplementationOnce(async () => {
        vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'anthropic/claude-3.5-haiku')
        return new Response(JSON.stringify({
          id: 'baseline-gen-1',
          model: 'openai/gpt-4o-mini',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }], misconceptionTags: [] }) } }],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        }), { status: 200 })
      })
      const result = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, {
        ...publicRequest,
        idempotencyKey: 'r2-content-baseline-scorer-configured',
      })
      expect(result).toMatchObject({ status: 'completed', scorePercent: 100 })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { model: string }
      expect(body.model).toBe('openai/gpt-4o-mini')
      if (result.status !== 'completed') throw new Error('expected completed attempt')
      const recordedAttempt = await setup.t.run(ctx => ctx.db.get(result.attemptId))
      expect(recordedAttempt?.scorerModel).toBe('openai/gpt-4o-mini')

      // Emergency rollback (LEARN_OPEN_WEIGHT_ROUTING_ENABLED=false) on routed R2 content (stamped with modelRoutingVersion)
      // still fails closed without an approved baseline scorer.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', '')
      const rollbackSetup = await fixture()
      await rollbackSetup.t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent').collect()
        for (const content of contents) {
          await ctx.db.patch(content._id, {
            providerModel: 'mistralai/mistral-small-2603:nitro',
            modelRoutingVersion: 'learn-model-routing.v1',
          })
        }
      })
      const { scorerVerdict: _rv, ...rollbackReq } = rollbackSetup.args('r2-content-rollback-fail-closed', 80)
      const { tokenIdentifier: _rt, ...rollbackPublic } = rollbackReq
      await expect(rollbackSetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, rollbackPublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Ordinary legacy content (no modelRoutingVersion) with an open-weight providerModel keeps exact dev
      // scoring behavior with routing off even after LEARN_V2_SESSION_CONTENT_MODEL is cleared.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_V2_SESSION_CONTENT_MODEL', '')
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', '')
      const legacyLlamaSetup = await fixture()
      await legacyLlamaSetup.t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent').collect()
        for (const content of contents) {
          await ctx.db.patch(content._id, { providerModel: 'meta-llama/llama-3.1-70b-instruct' })
        }
      })
      fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({
        id: 'legacy-llama-gen-1',
        model: 'meta-llama/llama-3.1-70b-instruct',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key: 'core', awarded: true }, { key: 'boundary', awarded: true }, { key: 'edge', awarded: true }], misconceptionTags: [] }) } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      }), { status: 200 }))
      const { scorerVerdict: _lv, ...legacyLlamaReq } = legacyLlamaSetup.args('legacy-llama-off-parity', 80)
      const { tokenIdentifier: _lt, ...legacyLlamaPublic } = legacyLlamaReq
      const legacyLlamaRes = await legacyLlamaSetup.owner.action(api.learnV2Mastery.submitMasteryAttempt, legacyLlamaPublic)
      expect(legacyLlamaRes).toMatchObject({ status: 'completed', scorePercent: 100 })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const legacyLlamaBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { model: string }
      expect(legacyLlamaBody.model).toBe('meta-llama/llama-3.1-70b-instruct')

      // Mid-flight R5 certification flip in BOTH directions fails closed with zero provider calls.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
      const revokeSetup = await fixture()
      await revokeSetup.t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent').collect()
        for (const content of contents) {
          await ctx.db.patch(content._id, { providerModel: 'openai/gpt-4o-mini' })
        }
      })
      const { scorerVerdict: _r5v, ...revokeReq } = revokeSetup.args('r5-midflight-revoke-proprietary', 80)
      const { tokenIdentifier: _r5t, ...revokePublic } = revokeReq
      const revokeCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          const out = await revokeSetup.t.query(ref, qArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
          }
          return out
        },
        runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) =>
          revokeSetup.t.mutation(ref, mArgs),
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(revokeCtx, OWNER.tokenIdentifier, revokePublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const revokeJobs = await revokeSetup.t.run(ctx => ctx.db.query('learnJobs').collect())
      expect(revokeJobs.some(job => job.terminalReason === 'provider_not_dispatched')).toBe(true)

      // Reverse flip: enabling R5 certification AFTER markMasteryScoringDispatched on an admitted baseline
      // attempt also fails closed as not_dispatched with zero provider calls.
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      vi.stubEnv('LEARN_V2_MASTERY_MODEL', 'openai/gpt-4o-mini')
      const enableSetup = await fixture()
      await enableSetup.t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent').collect()
        for (const content of contents) {
          await ctx.db.patch(content._id, { providerModel: 'openai/gpt-4o-mini' })
        }
      })
      const { scorerVerdict: _e5v, ...enableReq } = enableSetup.args('r5-midflight-enable-after-dispatch', 80)
      const { tokenIdentifier: _e5t, ...enablePublic } = enableReq
      const enableCtx = {
        runQuery: (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) =>
          enableSetup.t.query(ref, qArgs),
        runMutation: async (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) => {
          const out = await enableSetup.t.mutation(ref, mArgs)
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.markMasteryScoringDispatched)) {
            vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
          }
          return out
        },
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(enableCtx, OWNER.tokenIdentifier, enablePublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const enableJobs = await enableSetup.t.run(ctx => ctx.db.query('learnJobs').collect())
      expect(enableJobs.some(job => job.terminalReason === 'provider_not_dispatched')).toBe(true)

      // Stage B R2 Finding #3: false -> true flag flip RIGHT across the getMasteryScoringInput query boundary
      // (after beginMasteryScoring ran with flags OFF so pinScoringJobId === false) fails closed with not_dispatched
      // and zero provider calls, AND retrying beginMasteryScoring refreshes drifted existing.providerModel!
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      const flipQuerySetup = await fixture()
      await flipQuerySetup.t.run(async (ctx) => {
        const contents = await ctx.db.query('sessionContent').collect()
        for (const content of contents) {
          await ctx.db.patch(content._id, { providerModel: 'openai/gpt-4o-mini' })
        }
      })
      const { scorerVerdict: _fqv, ...flipQueryReq } = flipQuerySetup.args('r5-false-to-true-query-boundary', 80)
      const { tokenIdentifier: _fqt, ...flipQueryPublic } = flipQueryReq
      const flipQueryCtx = {
        runQuery: async (ref: FunctionReference<'query', 'internal'>, qArgs: Record<string, unknown>) => {
          if (getFunctionName(ref) === getFunctionName(internal.learnV2Mastery.getMasteryScoringInput)) {
            expect(qArgs.scoringJobId).toBeUndefined()
            vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'true')
            vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'true')
          }
          return await flipQuerySetup.t.query(ref, qArgs)
        },
        runMutation: (ref: FunctionReference<'mutation', 'internal'>, mArgs: Record<string, unknown>) =>
          flipQuerySetup.t.mutation(ref, mArgs),
      } as unknown as Parameters<typeof submitMasteryAttemptForOwner>[0]
      await expect(submitMasteryAttemptForOwner(flipQueryCtx, OWNER.tokenIdentifier, flipQueryPublic))
        .rejects.toThrow(/Mastery scorer is unavailable/)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const flipQueryJobs = await flipQuerySetup.t.run(ctx => ctx.db.query('learnJobs').collect())
      expect(flipQueryJobs).toHaveLength(1)
      expect(flipQueryJobs[0]).toMatchObject({ status: 'queued', terminalReason: 'provider_not_dispatched' })

      // Verify beginMasteryScoring retry branch patches existing.providerModel when it drifts from retryScoringProviderModel
      vi.stubEnv('LEARN_OPEN_WEIGHT_ROUTING_ENABLED', 'false')
      vi.stubEnv('LEARN_OPEN_WEIGHT_R5_DUAL_FAMILY_CERTIFIED', 'false')
      await flipQuerySetup.t.run(ctx => ctx.db.patch(flipQueryJobs[0]!._id, { providerModel: 'anthropic/claude-3.5-haiku' }))
      const retryPatchLease = await flipQuerySetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, flipQueryReq)
      expect(retryPatchLease).toMatchObject({ kind: 'acquired', jobId: flipQueryJobs[0]!._id })
      const patchedJob = await flipQuerySetup.t.run(ctx => ctx.db.get(flipQueryJobs[0]!._id))
      expect(patchedJob?.providerModel).toBe('openai/gpt-4o-mini')
    }
    finally {
      fetchMock.mockRestore()
    }
  })

  test('strips rubric criterionResults from fresh submissions, idempotent replays, and legacy stored feedbackProjectionJson while capabilities are off (#833)', async () => {
    const setup = await fixture()
    const internalArgs = setup.args('strip-criteria-833', 80)
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = internalArgs
    const provider = vi.fn(async () => new Response(JSON.stringify({
      id: 'score-833',
      model: 'test/mastery-model',
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: JSON.stringify({
            criterionResults: verdict(80).criterionResults,
            misconceptionTags: ['missing_required_step'],
          }),
        },
      }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', provider)
    process.env.OPENROUTER_API_KEY = 'test-key'
    process.env.CF_ACCOUNT_ID = 'test-account'
    process.env.CLOUDFLARE_AI_GATEWAY_ID = 'test-gateway'
    onTestFinished(() => {
      delete process.env.OPENROUTER_API_KEY
      delete process.env.CF_ACCOUNT_ID
      delete process.env.CLOUDFLARE_AI_GATEWAY_ID
      vi.unstubAllGlobals()
    })

    const fresh = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(fresh).toMatchObject({
      status: 'completed',
      scorePercent: 80,
      state: 'independent',
      replayed: false,
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', message: expect.any(String) }],
      },
    })
    const freshSerialized = JSON.stringify(fresh)
    for (const forbidden of ['Core correctness.', 'Boundary correctness.', 'Complete correctness.', '"core"', '"boundary"', '"edge"', 'criterion_met', 'criterion_not_met']) {
      expect(freshSerialized).not.toContain(forbidden)
    }

    // Internal audit/scoring storage preserves pinned-dev feedbackProjectionJson, criterionResultsJson,
    // and rubricSnapshot verbatim while capabilities are off, while the learner response strips criterionResults.
    const storedAttempt = await setup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', publicArgs.idempotencyKey)).unique())
    expect(storedAttempt).not.toBeNull()
    expect(JSON.parse(storedAttempt!.criterionResultsJson!)).toEqual(verdict(80).criterionResults)
    expect(storedAttempt!.rubricSnapshot).toBe(rubric)
    expect(JSON.parse(storedAttempt!.feedbackProjectionJson!)).toEqual(projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: verdict(80).criterionResults,
      misconceptionTags: ['missing_required_step'],
    }))

    // Idempotent replay of the fresh attempt remains criterion-free with zero provider I/O.
    const replay = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(replay).toMatchObject({
      status: 'completed',
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', message: expect.any(String) }],
      },
    })
    expect(provider).toHaveBeenCalledTimes(1)

    // Historical stored feedbackProjectionJson containing legacy criterionResults MUST ALSO be redacted on replay.
    await setup.t.run(ctx => ctx.db.patch(storedAttempt!._id, {
      feedbackProjectionJson: JSON.stringify({
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [
          { key: 'core', label: 'Core correctness.', awarded: true, template: 'criterion_met', message: 'Core correctness.: criterion met.' },
          { key: 'edge', label: 'Complete correctness.', awarded: false, template: 'criterion_not_met', message: 'Complete correctness.: not yet demonstrated.' },
        ],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', template: 'missing_required_step', message: 'A required step is missing from the explanation.' }],
      }),
    }))
    const historicalReplay = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(historicalReplay).toMatchObject({
      status: 'completed',
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', message: expect.any(String) }],
      },
    })
    const historicalSerialized = JSON.stringify(historicalReplay)
    for (const forbidden of ['Core correctness.', 'Complete correctness.', '"core"', '"edge"', 'criterion_met', 'criterion_not_met']) {
      expect(historicalSerialized).not.toContain(forbidden)
    }
    expect(provider).toHaveBeenCalledTimes(1)

    // Treatment writer also stores pinned-dev feedbackProjectionJson internally while returning criterion-free feedback
    // on both fresh write and replay.
    const treatmentSetup = await fixture()
    const treatmentCommand = treatmentSetup.args('strip-criteria-treatment-833', 80)
    const { scorerVerdict: _treatmentVerdict, ...treatmentRequest } = treatmentCommand
    const treatmentAcquired = await treatmentSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, treatmentRequest)
    if (treatmentAcquired.kind !== 'acquired') throw new Error('Expected treatment scoring lease')
    const treatmentInput = await treatmentSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, treatmentRequest)
    if (treatmentInput.kind !== 'score') throw new Error('Expected treatment scoring input')
    await treatmentSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: treatmentAcquired.jobId, leaseToken: treatmentAcquired.leaseToken })
    const treatmentRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment' as const,
      epochId: 'epoch-833-test',
      digest: 'a'.repeat(64),
    } as const
    const treatmentGuard: InternalTeachingContinuationGuard = {
      resolveInternal: () => ({ allowed: true, patch: { teachingExecutionRef: treatmentRef } }),
      hasPilotScope: () => false,
    }
    await treatmentSetup.t.run(async (ctx) => {
      await ctx.db.patch(treatmentSetup.ids.voidId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.blueprintIdRevision, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.planId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.planRevisionId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.sessionId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.contentId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentAcquired.jobId, { teachingExecutionRef: treatmentRef })
    })
    const treatmentWriteArgs = {
      ...treatmentCommand,
      scorerVerdict: { ...treatmentCommand.scorerVerdict, misconceptionTags: ['missing_required_step'] },
      scoringJobId: treatmentAcquired.jobId,
      scoringLeaseToken: treatmentAcquired.leaseToken,
      scoredSourceSnapshotIds: treatmentInput.sourceSnapshotIds,
      scoredContentRevisionPins: treatmentInput.contentRevisionPins,
    }
    const treatmentFresh = await treatmentSetup.t.run(ctx => recordTreatmentMasteryAttemptInTx(ctx, treatmentWriteArgs, treatmentGuard))
    expect(treatmentFresh).toMatchObject({
      kind: 'recorded',
      scorePercent: 80,
      state: 'independent',
      replayed: false,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', message: expect.any(String) }],
      },
    })
    for (const forbidden of ['Core correctness.', 'Boundary correctness.', 'Complete correctness.', '"core"', '"boundary"', '"edge"', 'criterion_met', 'criterion_not_met']) {
      expect(JSON.stringify(treatmentFresh)).not.toContain(forbidden)
    }
    const treatmentStored = await treatmentSetup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', treatmentCommand.idempotencyKey)).unique())
    expect(treatmentStored).not.toBeNull()
    expect(JSON.parse(treatmentStored!.feedbackProjectionJson!)).toEqual(projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: verdict(80).criterionResults,
      misconceptionTags: ['missing_required_step'],
    }))
    // Restore running lease state to exercise treatment idempotent replay path directly.
    await treatmentSetup.t.run(ctx => ctx.db.patch(treatmentAcquired.jobId, { status: 'running', leaseToken: treatmentAcquired.leaseToken }))
    const treatmentReplay = await treatmentSetup.t.run(ctx => recordTreatmentMasteryAttemptInTx(ctx, treatmentWriteArgs, treatmentGuard))
    expect(treatmentReplay).toMatchObject({
      kind: 'recorded',
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', message: expect.any(String) }],
      },
    })
    for (const forbidden of ['Core correctness.', 'Boundary correctness.', 'Complete correctness.', '"core"', '"boundary"', '"edge"', 'criterion_met', 'criterion_not_met']) {
      expect(JSON.stringify(treatmentReplay)).not.toContain(forbidden)
    }
  })

  test('rejects a 161-character rubric criterion description before commit when capabilities are off (#833)', async () => {
    const longDescription = 'A'.repeat(161)
    const longAssessment = {
      ...assessment,
      criteria: [
        { key: 'core', description: longDescription, weightPercent: 79 },
        { key: 'boundary', description: 'Boundary correctness.', weightPercent: 1 },
        { key: 'edge', description: 'Complete correctness.', weightPercent: 20 },
      ],
    }

    // Legacy writer rejects before commit and writes no masteryAttempt row.
    const legacySetup = await fixture()
    await legacySetup.t.run(async (ctx) => {
      await ctx.db.patch(legacySetup.ids.objectiveId, { assessmentContract: longAssessment })
      await ctx.db.patch(legacySetup.ids.contentId, { assessmentRubricSnapshot: JSON.stringify(longAssessment) })
    })
    const legacyCommand = legacySetup.args('long-criterion-legacy-833', 80)
    const { scorerVerdict: _legacyVerdict, ...legacyRequest } = legacyCommand
    const legacyAcquired = await legacySetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, legacyRequest)
    if (legacyAcquired.kind !== 'acquired') throw new Error('Expected legacy scoring lease')
    const legacyInput = await legacySetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, legacyRequest)
    if (legacyInput.kind !== 'score') throw new Error('Expected legacy scoring input')
    await legacySetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: legacyAcquired.jobId, leaseToken: legacyAcquired.leaseToken })
    await expect(legacySetup.t.mutation(legacyMasteryAttempt, {
      ...legacyCommand,
      scoringJobId: legacyAcquired.jobId,
      scoringLeaseToken: legacyAcquired.leaseToken,
      scoredSourceSnapshotIds: legacyInput.sourceSnapshotIds,
      scoredContentRevisionPins: legacyInput.contentRevisionPins,
    })).rejects.toThrow('Pinned criterion label is invalid')
    expect(await legacySetup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', legacyCommand.idempotencyKey)).unique())).toBeNull()

    // Treatment writer also rejects before commit and writes no masteryAttempt row.
    const treatmentSetup = await fixture()
    const treatmentRef = {
      version: LEARN_TEACHING_EXECUTION_REF_VERSION,
      kind: 'treatment' as const,
      epochId: 'epoch-833-long-label',
      digest: 'b'.repeat(64),
    } as const
    const treatmentGuard: InternalTeachingContinuationGuard = {
      resolveInternal: () => ({ allowed: true, patch: { teachingExecutionRef: treatmentRef } }),
      hasPilotScope: () => false,
    }
    await treatmentSetup.t.run(async (ctx) => {
      await ctx.db.patch(treatmentSetup.ids.objectiveId, { assessmentContract: longAssessment })
      await ctx.db.patch(treatmentSetup.ids.contentId, { assessmentRubricSnapshot: JSON.stringify(longAssessment) })
    })
    const treatmentCommand = treatmentSetup.args('long-criterion-treatment-833', 80)
    const { scorerVerdict: _treatmentVerdict, ...treatmentRequest } = treatmentCommand
    const treatmentAcquired = await treatmentSetup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, treatmentRequest)
    if (treatmentAcquired.kind !== 'acquired') throw new Error('Expected treatment scoring lease')
    const treatmentInput = await treatmentSetup.t.query(internal.learnV2Mastery.getMasteryScoringInput, treatmentRequest)
    if (treatmentInput.kind !== 'score') throw new Error('Expected treatment scoring input')
    await treatmentSetup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: treatmentAcquired.jobId, leaseToken: treatmentAcquired.leaseToken })
    await treatmentSetup.t.run(async (ctx) => {
      await ctx.db.patch(treatmentSetup.ids.voidId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.blueprintIdRevision, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.planId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.planRevisionId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.sessionId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentSetup.ids.contentId, { teachingExecutionRef: treatmentRef })
      await ctx.db.patch(treatmentAcquired.jobId, { teachingExecutionRef: treatmentRef })
    })
    await expect(treatmentSetup.t.run(ctx => recordTreatmentMasteryAttemptInTx(ctx, {
      ...treatmentCommand,
      scoringJobId: treatmentAcquired.jobId,
      scoringLeaseToken: treatmentAcquired.leaseToken,
      scoredSourceSnapshotIds: treatmentInput.sourceSnapshotIds,
      scoredContentRevisionPins: treatmentInput.contentRevisionPins,
    }, treatmentGuard))).rejects.toThrow('Pinned criterion label is invalid')
    expect(await treatmentSetup.t.run(ctx => ctx.db.query('masteryAttempts').withIndex('by_userId_and_idempotencyKey', q => q.eq('userId', OWNER.tokenIdentifier).eq('idempotencyKey', treatmentCommand.idempotencyKey)).unique())).toBeNull()
  })

  test('replays malformed feedbackProjectionJson safely when responses capability is enabled while keeping off-mode validation (#833)', async () => {
    const setup = await fixture()
    const command = setup.args('malformed-projection-replay-833', 80)
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = command
    const attemptId = await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.ids.blueprintIdRevision,
      objectiveId: setup.ids.objectiveId,
      studySessionId: setup.ids.sessionId,
      sessionContentId: setup.ids.contentId,
      studyPlanRevisionId: setup.ids.planRevisionId,
      kind: 'independent_application',
      attemptedAt: Date.now(),
      idempotencyKey: publicArgs.idempotencyKey,
      requestFingerprint: legacyFingerprint(publicArgs),
      serverScorePercent: 80,
      result: 'independent',
      criterionResultsJson: JSON.stringify(verdict(80).criterionResults),
      misconceptionTagsJson: JSON.stringify(['evidence_mismatch']),
      rubricSnapshot: rubric,
      feedbackTemplateVersion: 'learn-adaptive.feedback-templates.v1',
      misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
      feedbackProjectionJson: JSON.stringify({
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: null,
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [],
      }),
    }))

    // Off-mode preserves exact feedback.invalid rejection.
    capabilities.responses = false
    await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs))
      .rejects.toThrow('Committed feedback projection is invalid')

    // Responses enabled preserves base fallback: returns committed score/state, criterionResults: [],
    // and controlled misconception feedback instead of throwing.
    capabilities.responses = true
    const replay = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(replay).toMatchObject({
      status: 'completed',
      attemptId,
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{
          tag: 'missing_required_step',
          template: 'response_incomplete',
          message: 'The response is incomplete. Add the missing required parts and try again.',
        }],
      },
    })

    // SyntaxError on feedbackProjectionJson under responses enabled falls back to misconceptionTagsJson.
    await setup.t.run(ctx => ctx.db.patch(attemptId, { feedbackProjectionJson: '{malformed-json' }))
    const syntaxFallbackReplay = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(syntaxFallbackReplay).toMatchObject({
      status: 'completed',
      attemptId,
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['evidence_mismatch'],
        misconceptionFeedback: [{
          tag: 'evidence_mismatch',
          template: 'evidence_insufficient',
          message: 'The available evidence is not sufficient to score this response.',
        }],
      },
    })
  })

  test('preserves off-mode learningThreadActivities.feedbackProjection write parity on adaptive replay repair while returning criterion-free learner feedback (#833)', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-replay-repair-833')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    const command = setup.args('adaptive-replay-repair-key-833', 80)
    const { scorerVerdict: _verdict, ...request } = command
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    const input = await setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, request)
    if (input.kind !== 'score') throw new Error('Expected scoring input')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken })
    const fresh = await setup.t.mutation(legacyMasteryAttempt, {
      ...command,
      scorerVerdict: { ...command.scorerVerdict, misconceptionTags: ['missing_required_step'] },
      scoringJobId: acquired.jobId,
      scoringLeaseToken: acquired.leaseToken,
      scoredSourceSnapshotIds: input.sourceSnapshotIds,
      scoredContentRevisionPins: input.contentRevisionPins,
    })
    const expectedStoredProjection = projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: command.scorerVerdict.criterionResults,
      misconceptionTags: ['missing_required_step'],
    })

    // Simulate an interrupted projection commit before replay repair.
    await setup.t.run(ctx => ctx.db.patch(activity.activityDocumentId, {
      status: 'scoring',
      masteryAttemptId: undefined,
      feedbackProjection: undefined,
    }))

    capabilities.responses = false
    const offReplay = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      ...request,
      adaptiveAdmission: { threadId: activity.threadId, activityId: 'adaptive-replay-repair-833', manifestVersion: 'v1' },
    })
    expect(offReplay).toMatchObject({
      kind: 'replay',
      attemptId: fresh.attemptId,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
        misconceptionFeedback: [{ tag: 'missing_required_step', template: 'response_incomplete', message: expect.any(String) }],
      },
    })
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({
      status: 'feedback',
      masteryAttemptId: fresh.attemptId,
      feedbackProjection: expectedStoredProjection,
    })

    // With responses capability enabled, replay repair stores criterion-free feedbackProjection.
    capabilities.responses = true
    const onReplay = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      ...request,
      adaptiveAdmission: { threadId: activity.threadId, activityId: 'adaptive-replay-repair-833', manifestVersion: 'v1' },
    })
    expect(onReplay).toMatchObject({
      kind: 'replay',
      attemptId: fresh.attemptId,
      feedback: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
      },
    })
    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({
      status: 'feedback',
      masteryAttemptId: fresh.attemptId,
      feedbackProjection: {
        criterionResults: [],
        misconceptionTags: ['missing_required_step'],
      },
    })
  })

  test('preserves base historical pre-template off-mode replay validation, fallback, and rejection parity (#833)', async () => {
    const setup = await fixture()
    capabilities.responses = false

    // (a) 161-character criterion description + stored evidence_mismatch -> empty misconceptionFeedback.
    const longDescCommand = setup.args('historical-161-char-desc-833', 80)
    const { tokenIdentifier: _t1, scorerVerdict: _v1, ...longDescPublicArgs } = longDescCommand
    const longRubric = JSON.stringify({
      ...assessment,
      criteria: [
        { key: 'core', description: 'A'.repeat(161), weightPercent: 79 },
        { key: 'boundary', description: 'Boundary correctness.', weightPercent: 1 },
        { key: 'edge', description: 'Complete correctness.', weightPercent: 20 },
      ],
    })
    const longDescAttemptId = await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.ids.blueprintIdRevision,
      objectiveId: setup.ids.objectiveId,
      studySessionId: setup.ids.sessionId,
      sessionContentId: setup.ids.contentId,
      studyPlanRevisionId: setup.ids.planRevisionId,
      kind: 'independent_application',
      attemptedAt: Date.now(),
      idempotencyKey: longDescPublicArgs.idempotencyKey,
      requestFingerprint: legacyFingerprint(longDescPublicArgs),
      serverScorePercent: 80,
      result: 'independent',
      criterionResultsJson: JSON.stringify(verdict(80).criterionResults),
      misconceptionTagsJson: JSON.stringify(['evidence_mismatch']),
      rubricSnapshot: longRubric,
    }))
    await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, longDescPublicArgs)).resolves.toMatchObject({
      status: 'completed',
      attemptId: longDescAttemptId,
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: [],
        misconceptionFeedback: [],
      },
    })

    // (b) valid rubric + absent criterionResultsJson + stored evidence_mismatch -> empty misconceptionFeedback.
    const absentCriteriaCommand = setup.args('historical-absent-criteria-833', 80)
    const { tokenIdentifier: _t2, scorerVerdict: _v2, ...absentCriteriaPublicArgs } = absentCriteriaCommand
    const absentCriteriaAttemptId = await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.ids.blueprintIdRevision,
      objectiveId: setup.ids.objectiveId,
      studySessionId: setup.ids.sessionId,
      sessionContentId: setup.ids.contentId,
      studyPlanRevisionId: setup.ids.planRevisionId,
      kind: 'independent_application',
      attemptedAt: Date.now(),
      idempotencyKey: absentCriteriaPublicArgs.idempotencyKey,
      requestFingerprint: legacyFingerprint(absentCriteriaPublicArgs),
      serverScorePercent: 80,
      result: 'independent',
      misconceptionTagsJson: JSON.stringify(['evidence_mismatch']),
      rubricSnapshot: rubric,
    }))
    await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, absentCriteriaPublicArgs)).resolves.toMatchObject({
      status: 'completed',
      attemptId: absentCriteriaAttemptId,
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: [],
        misconceptionFeedback: [],
      },
    })

    // (c) misconceptionTagsJson set to "{}" -> rejected identically to base.
    const objectTagsCommand = setup.args('historical-object-tags-833', 80)
    const { tokenIdentifier: _t3, scorerVerdict: _v3, ...objectTagsPublicArgs } = objectTagsCommand
    await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.ids.blueprintIdRevision,
      objectiveId: setup.ids.objectiveId,
      studySessionId: setup.ids.sessionId,
      sessionContentId: setup.ids.contentId,
      studyPlanRevisionId: setup.ids.planRevisionId,
      kind: 'independent_application',
      attemptedAt: Date.now(),
      idempotencyKey: objectTagsPublicArgs.idempotencyKey,
      requestFingerprint: legacyFingerprint(objectTagsPublicArgs),
      serverScorePercent: 80,
      result: 'independent',
      criterionResultsJson: JSON.stringify(verdict(80).criterionResults),
      misconceptionTagsJson: '{}',
      rubricSnapshot: rubric,
    }))
    await expect(setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, objectTagsPublicArgs))
      .rejects.toThrow(/filter is not a function/)
  })

  test('replays a version-stamped receipt with duplicate allowed misconceptionTags on Today submitMasteryAttempt in off-mode (#833)', async () => {
    const setup = await fixture()
    capabilities.responses = false
    const command = setup.args('duplicate-tags-today-replay-833', 80)
    const { tokenIdentifier: _tokenIdentifier, scorerVerdict: _scorerVerdict, ...publicArgs } = command
    const baseProjection = projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: verdict(80).criterionResults,
      misconceptionTags: ['missing_required_step'],
    })
    const expectedControlledEntry = projectControlledFeedback({
      criteria: [],
      outcomes: [],
      misconceptionTags: ['missing_required_step'],
    }).misconceptionFeedback[0]!
    const storedProjection = {
      templateVersion: baseProjection.templateVersion,
      taxonomyVersion: baseProjection.taxonomyVersion,
      criterionResults: baseProjection.criterionResults,
      misconceptionTags: ['missing_required_step', 'missing_required_step'] as const,
      misconceptionFeedback: [expectedControlledEntry, expectedControlledEntry],
    }
    const attemptId = await setup.t.run(ctx => ctx.db.insert('masteryAttempts', {
      userId: OWNER.tokenIdentifier,
      blueprintRevisionId: setup.ids.blueprintIdRevision,
      objectiveId: setup.ids.objectiveId,
      studySessionId: setup.ids.sessionId,
      sessionContentId: setup.ids.contentId,
      studyPlanRevisionId: setup.ids.planRevisionId,
      kind: 'independent_application',
      attemptedAt: Date.now(),
      idempotencyKey: publicArgs.idempotencyKey,
      requestFingerprint: legacyFingerprint(publicArgs),
      serverScorePercent: 80,
      result: 'independent',
      criterionResultsJson: JSON.stringify(verdict(80).criterionResults),
      misconceptionTagsJson: JSON.stringify(['missing_required_step', 'missing_required_step']),
      rubricSnapshot: rubric,
      feedbackTemplateVersion: 'learn-adaptive.feedback-templates.v1',
      misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
      feedbackProjectionJson: JSON.stringify(storedProjection),
    }))

    const replay = await setup.owner.action(api.learnV2Mastery.submitMasteryAttempt, publicArgs)
    expect(replay).toMatchObject({
      status: 'completed',
      attemptId,
      scorePercent: 80,
      state: 'independent',
      replayed: true,
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: ['missing_required_step', 'missing_required_step'],
        misconceptionFeedback: [expectedControlledEntry, expectedControlledEntry],
      },
    })
    expect(JSON.stringify(replay)).not.toContain('Core correctness.')
  })

  test('commits adaptive learnAdaptive.submitResponse replay repair from scoring to feedback for duplicate allowed misconceptionTags in off-mode (#833)', async () => {
    const setup = await fixture()
    const activity = await addAdaptiveActivity(setup, 'adaptive-duplicate-tags-repair-833')
    await setup.owner.mutation(internal.learnAdaptiveAccess.setCohortEntitlement, { enabled: true })
    capabilities.responses = false
    const command = setup.args('adaptive-duplicate-tags-repair-key-833', 80)
    const { scorerVerdict: _verdict, ...request } = command
    const { tokenIdentifier: _token, ...publicRequest } = request
    const acquired = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
    if (acquired.kind !== 'acquired') throw new Error('Expected scoring lease')
    const input = await setup.t.query(internal.learnV2Mastery.getMasteryScoringInput, request)
    if (input.kind !== 'score') throw new Error('Expected scoring input')
    await setup.t.run(async (ctx) => {
      await ctx.db.patch(acquired.jobId, { adaptiveThreadId: activity.threadId, adaptiveActivityId: activity.activityDocumentId })
      await ctx.db.patch(activity.activityDocumentId, { status: 'scoring', scoringJobId: acquired.jobId, submittedResponse: request.response })
    })
    await setup.t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, { tokenIdentifier: OWNER.tokenIdentifier, jobId: acquired.jobId, leaseToken: acquired.leaseToken })
    const fresh = await setup.t.mutation(legacyMasteryAttempt, {
      ...command,
      scorerVerdict: { ...command.scorerVerdict, misconceptionTags: ['missing_required_step'] },
      scoringJobId: acquired.jobId,
      scoringLeaseToken: acquired.leaseToken,
      scoredSourceSnapshotIds: input.sourceSnapshotIds,
      scoredContentRevisionPins: input.contentRevisionPins,
    })

    const baseProjection = projectControlledFeedback({
      criteria: assessment.criteria.map(row => ({ key: row.key, label: row.description })),
      outcomes: command.scorerVerdict.criterionResults,
      misconceptionTags: ['missing_required_step'],
    })
    const expectedControlledEntry = projectControlledFeedback({
      criteria: [],
      outcomes: [],
      misconceptionTags: ['missing_required_step'],
    }).misconceptionFeedback[0]!
    const duplicateStoredProjection = {
      templateVersion: baseProjection.templateVersion,
      taxonomyVersion: baseProjection.taxonomyVersion,
      criterionResults: baseProjection.criterionResults,
      misconceptionTags: ['missing_required_step', 'missing_required_step'],
      misconceptionFeedback: [expectedControlledEntry, expectedControlledEntry],
    }

    await setup.t.run(async (ctx) => {
      await ctx.db.patch(fresh.attemptId, {
        misconceptionTagsJson: JSON.stringify(['missing_required_step', 'missing_required_step']),
        feedbackProjectionJson: JSON.stringify(duplicateStoredProjection),
      })
      await ctx.db.patch(activity.activityDocumentId, {
        status: 'scoring',
        masteryAttemptId: undefined,
        feedbackProjection: undefined,
      })
    })

    await expect(setup.owner.action(api.learnAdaptive.submitResponse, {
      threadId: activity.threadId,
      activityId: 'adaptive-duplicate-tags-repair-833',
      ...publicRequest,
    })).resolves.toMatchObject({
      kind: 'accepted',
      status: 'completed',
      attemptReference: String(fresh.attemptId),
      replayed: true,
    })

    expect(await setup.t.run(ctx => ctx.db.get(activity.activityDocumentId))).toMatchObject({
      status: 'feedback',
      masteryAttemptId: fresh.attemptId,
      feedbackProjection: duplicateStoredProjection,
    })

    const adaptiveReplay = await setup.t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
      ...request,
      adaptiveAdmission: { threadId: activity.threadId, activityId: 'adaptive-duplicate-tags-repair-833', manifestVersion: 'v1' },
    })
    expect(adaptiveReplay).toMatchObject({
      kind: 'replay',
      attemptId: fresh.attemptId,
      scorePercent: 80,
      state: 'independent',
      feedback: {
        templateVersion: 'learn-adaptive.feedback-templates.v1',
        taxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        criterionResults: [],
        misconceptionTags: ['missing_required_step', 'missing_required_step'],
        misconceptionFeedback: [expectedControlledEntry, expectedControlledEntry],
      },
    })
  })
})


describe('Mastery fixture ownership', () => {
  test('aborted approval hashing cannot write the successor policy', async () => {
    const owner = new AbortController()
    const original = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)
    let release!: (value: ArrayBuffer) => void
    const pending = new Promise<ArrayBuffer>(resolve => { release = resolve })
    vi.spyOn(crypto.subtle, 'digest').mockReturnValueOnce(pending)
    const result = configureSyntheticPilot([OWNER], owner.signal)
    const expired = new Error('Expired Mastery query')
    owner.abort(expired)
    expect(ADAPTIVE_V2_PILOT_MANIFEST.rollback.enabled).toBe(false)
    release(new ArrayBuffer(32))
    await expect(result).rejects.toBe(expired)
    expect(ADAPTIVE_V2_PILOT_MANIFEST.rollback.enabled).toBe(false)
    expect(ADAPTIVE_V2_PILOT_MANIFEST).toEqual(original)
  })

  test('an unaborted query retains its native late error', () => {
    const signal = masteryTestSignal
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    onTestFinished(async () => {
      expect(signal.aborted).toBe(false)
      release()
      await expect(result).rejects.toEqual(new Error('Late successful Mastery query'))
      expect(signal.aborted).toBe(false)
    })
    const result = waitForMastery(signal, pending).then(() => {
      throw new Error('Late successful Mastery query')
    })
  })
})
