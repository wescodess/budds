/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'
import { withOrdinaryTeachingSources } from '../tests/fixtures/ordinary-teaching-source'
import { backoffMs } from './accountDeletion'
import { tokenIdentifierForAuthUser } from './auth'
import { LEARN_TEACHING_MEMBERSHIP_VERSION } from './lib/learnV2TeachingEpochContract'
import { composeAdaptiveActivityPlan } from '../shared/learn-adaptive-activity-plan'
import { unwrapTeachingMutationResult } from '../shared/learn-v2-teaching-mutation'

const modules = import.meta.glob('./**/*.ts')

const TEST_IDENTITY = {
  tokenIdentifier: 'https://auth.example.com|user_123',
  name: 'Test User',
  email: 'test@example.com',
}

const OTHER_IDENTITY = {
  tokenIdentifier: 'https://auth.example.com|user_456',
  name: 'Other User',
  email: 'other@example.com',
}

const CF_ENV = {
  CF_ACCOUNT_ID: 'test-account-id',
  CLOUDFLARE_AI_SEARCH_INSTANCE: 'test-instance',
  CLOUDFLARE_AI_SEARCH_TOKEN: 'test-token',
  R2_BUCKET_NAME: 'test-bucket',
  R2_ENDPOINT: 'https://test.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'test-key',
  R2_SECRET_ACCESS_KEY: 'test-secret',
}

async function advanceDeletionToExternalCleanup(
  t: ReturnType<typeof convexTest>,
  userId: string,
) {
  for (let batch = 0; batch < 250; batch++) {
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    const state = (await t.query(internal.accountDeletion.getDeletionTombstone, { userId }))?.phase
    if (state === 'waitingExternal' || state === 'complete') return state
  }
  throw new Error('Account deletion did not reach external cleanup within the test batch bound')
}

async function finishDatabaseDeletion(t: ReturnType<typeof convexTest>, userId: string) {
  await advanceDeletionToExternalCleanup(t, userId)
  await t.action(internal.accountDeletion.drainPendingCleanup, { userId })
  await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
}

async function seedUserData(
  t: ReturnType<typeof convexTest>,
  asUser: ReturnType<ReturnType<typeof convexTest>['withIdentity']>,
  identity: typeof TEST_IDENTITY,
) {
  const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Notes' })

  const storageId1 = await t.run(async (ctx) => {
    return await ctx.storage.store(new Blob(['pdf-bytes'], { type: 'application/pdf' }))
  })
  const storageId2 = await t.run(async (ctx) => {
    return await ctx.storage.store(new Blob(['pdf-bytes'], { type: 'application/pdf' }))
  })

  const docSuccessId = await t.run(async (ctx) => {
    return await ctx.db.insert('documents', {
      userId: identity.tokenIdentifier,
      folderId,
      filename: 'indexed.pdf',
      fileId: storageId1,
      status: 'success',
      fileSize: 1024,
      r2Key: `${identity.tokenIdentifier}/key-1.txt`,
    })
  })

  const docProcessingId = await t.run(async (ctx) => {
    return await ctx.db.insert('documents', {
      userId: identity.tokenIdentifier,
      folderId,
      filename: 'pending.pdf',
      fileId: storageId2,
      status: 'processing',
      fileSize: 512,
    })
  })

  const convoId = await asUser.mutation(api.conversations.createConversation, {
    folderId,
    title: 'Test convo',
  })

  await asUser.mutation(api.messages.appendMessage, {
    conversationId: convoId,
    role: 'user',
    content: 'Hi',
  })
  await t.run(ctx=>ctx.db.insert('messages',{userId:identity.tokenIdentifier,conversationId:convoId,role:'assistant',content:'Hello',model:'legacy-model'}))

  return { folderId, docSuccessId, docProcessingId, convoId }
}

describe('accountDeletion.deleteAccountCascade', () => {
  test('[P0] deletes Adaptive Learn activity children before thread parents in bounded batches', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const ids = await t.run(async (ctx) => {
      const now = Date.now()
      const threadId = await ctx.db.insert('learningThreads', {
        userId: TEST_IDENTITY.tokenIdentifier,
        originalNeed: 'Shape a learning goal.',
        intent: 'explore',
        availableTime: '15',
        authorityKind: 'standalone',
        sourceScope: { kind: 'none' },
        evidenceState: 'none',
        lifecycle: 'ready',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const plan = await composeAdaptiveActivityPlan({
        activityId: 'delete-activity', threadId: String(threadId), boundaryOrdinal: 1, planRevision: 1, activityClass: 'non_factual', intent: 'explore', objectiveId: null,
        purpose: 'Clarify the learning goal.', reasonCode: 'goal_shaping', primitiveSequence: [{ type: 'diagnostic_prompt', action: 'submit_response', props: { prompt: 'What do you want to learn?', responseFormat: 'short_text', assistance: 'none' } }],
        requiredAction: { kind: 'submit_response', label: 'Continue' }, evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'learner_response', responseFormat: 'short_text', passingScorePercent: null },
        accessibilityMetadata: { heading: 'Learning goal', instructions: 'Answer the prompt.', focusTargetTestId: 'learn-primitive-diagnostic-prompt', liveRegionMode: 'polite' },
        pins: { learningVoidId: null, blueprintRevisionId: null, objectiveId: null, sessionContentId: null }, evidenceReferences: [], generationInputs: { sessionContentRevision: null, sessionContentInputDigest: null, generatorVersion: null },
        decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '15', sourceState: 'none', sourceInputs: [], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      })
      const activityId = await ctx.db.insert('learningThreadActivities', {
        userId: TEST_IDENTITY.tokenIdentifier, threadId, activityId: plan.activityId, boundaryOrdinal: plan.boundaryOrdinal, planRevision: plan.planRevision, activityClass: plan.activityClass, status: 'eligible',
        planVersion: plan.planVersion, replayVersion: plan.replayVersion, contractVersion: plan.contractVersion, rendererVersion: plan.rendererVersion, validationVersion: plan.validationVersion, sequenceValidationVersion: plan.sequenceValidationVersion, fallbackVersion: plan.fallbackVersion,
        intent: plan.intent, objectiveId: null, purpose: plan.purpose, reasonCode: plan.reasonCode, primitivePlan: plan.primitivePlan, requiredAction: plan.requiredAction, evaluationContract: plan.evaluationContract, fallback: plan.fallback, accessibilityMetadata: plan.accessibilityMetadata,
        learningVoidId: null, blueprintRevisionId: null, sessionContentId: null, evidenceReferences: [], generationInputs: plan.generationInputs, decisionInputs: plan.decisionInputs, replacesActivityId: null,
        canonicalInputSnapshot: plan.canonicalInputSnapshot, inputDigest: plan.inputDigest, createdAt: now, updatedAt: now,
      })
      const receiptId = await ctx.db.insert('learnActivityCommandReceipts', {
        userId: TEST_IDENTITY.tokenIdentifier, threadId, idempotencyKeyHash: `sha256:${'a'.repeat(64)}`,
        requestFingerprint: `sha256:${'b'.repeat(64)}`, commandName: 'endThread', targetRevision: 1,
        resultKind: 'ok', resultReference: '{"kind":"ok"}', errorReference: null,
        createdAt: now, resultExpiresAt: now + 1, redactionStatus: 'pending',
      })
      const eventIds = []
      for (let index = 0; index < 9; index++) {
        eventIds.push(await ctx.db.insert('learnActivityEvents', {
          userId: TEST_IDENTITY.tokenIdentifier, threadId, activityId, eventType: 'activity_eligible', eventVersion: 'activity_eligible.v1', taxonomyVersion: 'learn-adaptive.activity-events.v1', occurredAt: now + index,
          sourceVersion: 'learn-adaptive.activity-plan.v1', contractVersion: 'learn-adaptive.activity-contract.v1', metadata: { activityClass: 'non_factual', boundaryOrdinal: index + 1, planRevision: 1 }, dedupeKeyHash: `sha256:${String(index + 1).repeat(64)}`,
        }))
      }
      const overrideId = await ctx.db.insert('learnActivityOverrides', {
        userId: TEST_IDENTITY.tokenIdentifier, threadId, activityId, option: 'time_45', source: 'learner',
        version: 'learn-adaptive.override.v1', fixedNextPlan: { version: 'learn-adaptive.fixed-next-plan.v1',
          inputOption: 'time_45', nextActivity: 'continue_with_time', availableTime: '45', difficulty: 'same',
          maxNewActivities: 1, authority: 'server_revalidate_at_boundary' }, boundaryOrdinal: 1, createdAt: now,
      })
      const threadDeletionJobId = await ctx.db.insert('learnAdaptiveThreadDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, threadId, phase: 'children', status: 'queued', attempts: 0, createdAt: now, updatedAt: now })
      await ctx.db.insert('accountDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now })
      return { threadId, activityId, eventIds, overrideId, receiptId, threadDeletionJobId }
    })

    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(ctx => ctx.db.get(ids.overrideId))).toBeNull()
    expect((await t.run(async ctx => Promise.all(ids.eventIds.map(eventId => ctx.db.get(eventId))))).filter(Boolean)).toHaveLength(9)
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    const afterFirstEventBatch = await t.run(async ctx => Promise.all(ids.eventIds.map(eventId => ctx.db.get(eventId))))
    expect(afterFirstEventBatch.filter(Boolean)).toHaveLength(1)
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(async ctx => Promise.all(ids.eventIds.map(eventId => ctx.db.get(eventId))))).toEqual(ids.eventIds.map(() => null))
    expect(await t.run(ctx => ctx.db.get(ids.receiptId))).not.toBeNull()
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(ctx => ctx.db.get(ids.receiptId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.activityId))).not.toBeNull()
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(ctx => ctx.db.get(ids.activityId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.threadId))).not.toBeNull()
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(ctx => ctx.db.get(ids.threadDeletionJobId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.threadId))).not.toBeNull()
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    expect(await t.run(ctx => ctx.db.get(ids.threadId))).toBeNull()
  })
  test('deletes owner search metadata without resetting global product usage', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const ids = await t.run(async (ctx) => {
      const now = Date.now()
      const folderId = await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, name: 'Search account deletion', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: TEST_IDENTITY.tokenIdentifier, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: TEST_IDENTITY.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
      const hash = async (value: string) => {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
        return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
      }
      const productMonthBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_month', scopeKey: 'global', periodKey: '2026-09', limit: 800, reservedCredits: 1, consumedCredits: 17, revision: 1, reconciliationStatus: 'review_required', circuitReason: 'dispatch_uncertain', createdAt: now, updatedAt: now })
      const productDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_day', scopeKey: 'global', periodKey: '2026-09-13', limit: 25, reservedCredits: 1, consumedCredits: 17, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const userDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, provider: 'tavily_free', scopeKind: 'user_day', scopeKey: await hash(`owner:${TEST_IDENTITY.tokenIdentifier}`), periodKey: '2026-09-13', limit: 4, reservedCredits: 1, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const voidScopeKey = await hash(`void:${String(learningVoidId)}`)
      const voidBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, provider: 'tavily_free', scopeKind: 'learning_void_broad', scopeKey: voidScopeKey, periodKey: 'lifetime', limit: 2, reservedCredits: 1, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const reservationId = await ctx.db.insert('searchReservations', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, voidScopeKey, provider: 'tavily_free', searchClass: 'broad', status: 'reserved', dispatchState: 'started', reconciliationRequired: true, productMonthBucketId, productDayBucketId, userDayBucketId, learningVoidBucketId: voidBucketId, productMonthPeriodKey: '2026-09', productDayPeriodKey: '2026-09-13', userDayPeriodKey: '2026-09-13', learningVoidPeriodKey: 'lifetime', expectedCredits: 1, idempotencyKeyHash: `sha256:${'b'.repeat(64)}`, requestFingerprint: `sha256:${'c'.repeat(64)}`, queryDigest: `sha256:${'d'.repeat(64)}`, executionTokenHash: await hash('deleted-owner-execution'), revision: 1, providerUsageBeforeDispatch: 17, createdAt: now, updatedAt: now, expiresAt: now + 60_000 })
      await ctx.db.patch(productMonthBucketId, { circuitReservationId: reservationId, activeDispatchReservationId: reservationId, activeDispatchLeaseExpiresAt: now + 30_000 })
      await ctx.db.insert('accountDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now })
      return { productMonthBucketId, productDayBucketId, userDayBucketId, voidBucketId, reservationId }
    })
    for (let batch = 0; batch < 8; batch++) {
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    }
    const rows = await t.run(async ctx => ({
      productMonthBucket: await ctx.db.get(ids.productMonthBucketId),
      productDayBucket: await ctx.db.get(ids.productDayBucketId),
      userDayBucket: await ctx.db.get(ids.userDayBucketId),
      voidBucket: await ctx.db.get(ids.voidBucketId),
      reservation: await ctx.db.get(ids.reservationId),
    }))
    expect(rows.productMonthBucket).toMatchObject({ reservedCredits: 1, consumedCredits: 17, userId: '__learn_v2_search_product__' })
    expect(rows.productDayBucket).toMatchObject({ reservedCredits: 1, consumedCredits: 17, userId: '__learn_v2_search_product__' })
    expect(rows.userDayBucket).toMatchObject({ reservedCredits: 1, userId: '__learn_v2_search_deleted__' })
    expect(rows.voidBucket).toMatchObject({ reservedCredits: 1, userId: '__learn_v2_search_deleted__' })
    expect(rows.reservation).toMatchObject({ userId: '__learn_v2_search_deleted__', status: 'reserved', dispatchState: 'started', revision: 1 })
    expect(rows.reservation?.learningVoidId).toBeUndefined()
    expect(rows.reservation?.blueprintRevisionId).toBeUndefined()
    expect(JSON.stringify(rows)).not.toContain(TEST_IDENTITY.tokenIdentifier)
    await expect(t.mutation(internal.learnV2Search.consume, {
      tokenIdentifier: TEST_IDENTITY.tokenIdentifier,
      reservationId: ids.reservationId,
      executionToken: 'deleted-owner-execution',
      expectedRevision: 1,
      providerRequestId: 'deleted-owner-settlement',
    })).resolves.toMatchObject({ status: 'consumed' })
    expect(await t.run(async ctx => ctx.db.get(ids.productMonthBucketId))).toMatchObject({ reservedCredits: 0, consumedCredits: 18, reconciliationStatus: 'matched' })
  })

  test('anonymizes a released circuit owner until drift reconciliation clears its circuit', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-14T12:00:00.000Z'))
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const ids = await t.run(async (ctx) => {
      const now = Date.now()
      const hash = async (value: string) => {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
        return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
      }
      const folderId = await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, name: 'Terminal search deletion', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: TEST_IDENTITY.tokenIdentifier, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: TEST_IDENTITY.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
      const productMonthBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_month', scopeKey: 'global', periodKey: '2026-09', limit: 800, providerUsageBaseline: 0, reservedCredits: 0, consumedCredits: 3, revision: 1, reconciliationStatus: 'review_required', circuitReason: 'usage_drift', providerReportedUsage: 5, providerReportedUsageObservedAt: now, createdAt: now, updatedAt: now })
      const productDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_day', scopeKey: 'global', periodKey: '2026-09-14', limit: 25, reservedCredits: 0, consumedCredits: 3, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const userDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, provider: 'tavily_free', scopeKind: 'user_day', scopeKey: await hash(`owner:${TEST_IDENTITY.tokenIdentifier}`), periodKey: '2026-09-14', limit: 4, reservedCredits: 0, consumedCredits: 1, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const voidScopeKey = await hash(`void:${String(learningVoidId)}`)
      const learningVoidBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, provider: 'tavily_free', scopeKind: 'learning_void_broad', scopeKey: voidScopeKey, periodKey: 'lifetime', limit: 2, reservedCredits: 0, consumedCredits: 1, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const reservationId = await ctx.db.insert('searchReservations', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, voidScopeKey, provider: 'tavily_free', searchClass: 'broad', status: 'released', dispatchState: 'not_started', reconciliationRequired: true, productMonthBucketId, productDayBucketId, userDayBucketId, learningVoidBucketId, productMonthPeriodKey: '2026-09', productDayPeriodKey: '2026-09-14', userDayPeriodKey: '2026-09-14', learningVoidPeriodKey: 'lifetime', expectedCredits: 1, idempotencyKeyHash: await hash('terminal-delete-key'), requestFingerprint: await hash('terminal-delete-request'), queryDigest: await hash('terminal-delete-query'), executionTokenHash: await hash('terminal-delete-execution'), revision: 1, createdAt: now, updatedAt: now, expiresAt: now, settledAt: now, outcomeCode: 'usage_drift' })
      await ctx.db.patch(productMonthBucketId, { circuitReservationId: reservationId })
      await ctx.db.insert('accountDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now })
      return { reservationId, productMonthBucketId, userDayBucketId, learningVoidBucketId }
    })
    for (let batch = 0; batch < 8; batch++) await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    const anonymized = await t.run(async ctx => ({
      reservation: await ctx.db.get(ids.reservationId),
      productMonth: await ctx.db.get(ids.productMonthBucketId),
      userDay: await ctx.db.get(ids.userDayBucketId),
      learningVoid: await ctx.db.get(ids.learningVoidBucketId),
    }))
    expect(anonymized.reservation).toMatchObject({ userId: '__learn_v2_search_deleted__', status: 'released', reconciliationRequired: true, revision: 1 })
    expect(anonymized.productMonth).toMatchObject({ circuitReason: 'usage_drift', circuitReservationId: ids.reservationId })
    expect(anonymized.userDay).toMatchObject({ userId: '__learn_v2_search_deleted__' })
    expect(anonymized.learningVoid).toMatchObject({ userId: '__learn_v2_search_deleted__' })
    expect(JSON.stringify(anonymized)).not.toContain(TEST_IDENTITY.tokenIdentifier)

    vi.advanceTimersByTime(60_001)
    await expect(t.mutation(internal.learnV2Search.reconcileFromUsageEvidence, {
      reservationId: ids.reservationId, expectedRevision: 1, idempotencyKey: 'deleted-terminal-reconcile', providerKeyUsage: 5,
    })).resolves.toMatchObject({ status: 'released', reconciliationRequired: false })
    expect(await t.run(ctx => ctx.db.get(ids.reservationId))).toMatchObject({
      userId: '__learn_v2_search_deleted__', status: 'released', reconciliationRequired: false, revision: 2,
    })
    await expect(t.mutation(internal.learnV2Search.reconcileFromUsageEvidence, {
      reservationId: ids.reservationId, expectedRevision: 1, idempotencyKey: 'deleted-terminal-reconcile', providerKeyUsage: 5,
    })).resolves.toMatchObject({ status: 'released', reconciliationRequired: false, revision: 2 })
    expect(await t.run(ctx => ctx.db.get(ids.productMonthBucketId))).toMatchObject({
      reconciliationStatus: 'matched', providerUsageBaseline: 2, providerReportedUsage: 5,
    })
  })

  test('releases every undispatched search claim before deleting owner metadata', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const ids = await t.run(async (ctx) => {
      const now = Date.now()
      const folderId = await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, name: 'Undispatched deletion', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: TEST_IDENTITY.tokenIdentifier, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: TEST_IDENTITY.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
      const hash = async (value: string) => {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
        return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
      }
      const productMonthBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_month', scopeKey: 'global', periodKey: '2026-09', limit: 800, reservedCredits: 1, consumedCredits: 3, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const productDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_day', scopeKey: 'global', periodKey: '2026-09-14', limit: 25, reservedCredits: 1, consumedCredits: 1, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const userDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, provider: 'tavily_free', scopeKind: 'user_day', scopeKey: await hash(`owner:${TEST_IDENTITY.tokenIdentifier}`), periodKey: '2026-09-14', limit: 4, reservedCredits: 1, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const voidScopeKey = await hash(`void:${String(learningVoidId)}`)
      const voidBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, provider: 'tavily_free', scopeKind: 'learning_void_broad', scopeKey: voidScopeKey, periodKey: 'lifetime', limit: 2, reservedCredits: 1, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
      const reservationId = await ctx.db.insert('searchReservations', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, voidScopeKey, provider: 'tavily_free', searchClass: 'broad', status: 'reserved', dispatchState: 'not_started', reconciliationRequired: false, productMonthBucketId, productDayBucketId, userDayBucketId, learningVoidBucketId: voidBucketId, productMonthPeriodKey: '2026-09', productDayPeriodKey: '2026-09-14', userDayPeriodKey: '2026-09-14', learningVoidPeriodKey: 'lifetime', expectedCredits: 1, idempotencyKeyHash: `sha256:${'1'.repeat(64)}`, requestFingerprint: `sha256:${'2'.repeat(64)}`, queryDigest: `sha256:${'3'.repeat(64)}`, executionTokenHash: `sha256:${'4'.repeat(64)}`, revision: 1, createdAt: now, updatedAt: now, expiresAt: now + 60_000 })
      await ctx.db.insert('accountDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now })
      return { productMonthBucketId, productDayBucketId, reservationId }
    })
    for (let batch = 0; batch < 4; batch++) {
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    }
    const rows = await t.run(async ctx => ({
      productMonth: await ctx.db.get(ids.productMonthBucketId),
      productDay: await ctx.db.get(ids.productDayBucketId),
      reservation: await ctx.db.get(ids.reservationId),
    }))
    expect(rows.reservation).toBeNull()
    expect(rows.productMonth).toMatchObject({ reservedCredits: 0, consumedCredits: 3 })
    expect(rows.productDay).toMatchObject({ reservedCredits: 0, consumedCredits: 1 })
  })

  test('releases multiple batches of undispatched claims before anonymizing a shared started claim', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const ids = await t.run(async (ctx) => {
      const now = Date.now()
      const hash = async (value: string) => {
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
        return `sha256:${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
      }
      const folderId = await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, name: 'Mixed search deletion', documentCount: 0 })
      const productMonthBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_month', scopeKey: 'global', periodKey: '2026-09', limit: 800, reservedCredits: 10, consumedCredits: 5, revision: 1, reconciliationStatus: 'review_required', circuitReason: 'dispatch_uncertain', createdAt: now, updatedAt: now })
      let startedId
      let startedProductDayBucketId
      let startedUserDayBucketId
      let startedVoidBucketId
      for (let index = 0; index < 9; index++) {
        const day = `2026-09-${String(index + 1).padStart(2, '0')}`
        const learningVoidId = await ctx.db.insert('learningVoids', { userId: TEST_IDENTITY.tokenIdentifier, folderId, title: `Void ${index}`, status: 'draft', revision: 1, createdAt: now, updatedAt: now })
        const blueprintId = await ctx.db.insert('learnBlueprints', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, revision: 1, createdAt: now })
        const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: TEST_IDENTITY.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
        const sharedWithStarted = index === 8
        const reservedCredits = sharedWithStarted ? 2 : 1
        const productDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: '__learn_v2_search_product__', provider: 'tavily_free', scopeKind: 'product_day', scopeKey: 'global', periodKey: day, limit: 25, reservedCredits, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
        const userDayBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, provider: 'tavily_free', scopeKind: 'user_day', scopeKey: await hash(`owner:${TEST_IDENTITY.tokenIdentifier}`), periodKey: day, limit: 4, reservedCredits, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
        const voidScopeKey = await hash(`void:${String(learningVoidId)}`)
        const learningVoidBucketId = await ctx.db.insert('searchQuotaBuckets', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, provider: 'tavily_free', scopeKind: 'learning_void_broad', scopeKey: voidScopeKey, periodKey: 'lifetime', limit: 2, reservedCredits, consumedCredits: 0, revision: 1, reconciliationStatus: 'matched', createdAt: now, updatedAt: now })
        const common = { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, voidScopeKey, provider: 'tavily_free' as const, searchClass: 'broad' as const, status: 'reserved' as const, productMonthBucketId, productDayBucketId, userDayBucketId, learningVoidBucketId, productMonthPeriodKey: '2026-09', productDayPeriodKey: day, userDayPeriodKey: day, learningVoidPeriodKey: 'lifetime' as const, expectedCredits: 1 as const, executionTokenHash: await hash('mixed-delete-token'), revision: 1, createdAt: now, updatedAt: now, expiresAt: now + 60_000 }
        await ctx.db.insert('searchReservations', { ...common, dispatchState: 'not_started', reconciliationRequired: false, idempotencyKeyHash: await hash(`undispatched-${index}`), requestFingerprint: await hash(`request-${index}`), queryDigest: await hash(`query-${index}`) })
        if (sharedWithStarted) {
          startedId = await ctx.db.insert('searchReservations', { ...common, dispatchState: 'started', reconciliationRequired: true, providerUsageBeforeDispatch: 5, idempotencyKeyHash: await hash('started'), requestFingerprint: await hash('started-request'), queryDigest: await hash('started-query') })
          startedProductDayBucketId = productDayBucketId
          startedUserDayBucketId = userDayBucketId
          startedVoidBucketId = learningVoidBucketId
        }
      }
      if (!startedId || !startedProductDayBucketId || !startedUserDayBucketId || !startedVoidBucketId) throw new Error('missing started fixture')
      await ctx.db.patch(productMonthBucketId, { circuitReservationId: startedId })
      await ctx.db.insert('accountDeletionJobs', { userId: TEST_IDENTITY.tokenIdentifier, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now })
      return { startedId, productMonthBucketId, startedProductDayBucketId, startedUserDayBucketId, startedVoidBucketId }
    })
    for (let batch = 0; batch < 8; batch++) await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })
    const stored = await t.run(async ctx => ({
      started: await ctx.db.get(ids.startedId),
      buckets: await Promise.all([ids.productMonthBucketId, ids.startedProductDayBucketId, ids.startedUserDayBucketId, ids.startedVoidBucketId].map(id => ctx.db.get(id))),
      ownerRows: await ctx.db.query('searchReservations').withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier)).take(20),
    }))
    expect(stored.ownerRows).toHaveLength(0)
    expect(stored.started).toMatchObject({ userId: '__learn_v2_search_deleted__', status: 'reserved', dispatchState: 'started', reconciliationRequired: true, revision: 1 })
    expect(stored.buckets.map(bucket => bucket?.reservedCredits)).toEqual([1, 1, 1, 1])
    expect(stored.buckets[0]).toMatchObject({ userId: '__learn_v2_search_product__', consumedCredits: 5 })
    expect(stored.buckets[1]).toMatchObject({ userId: '__learn_v2_search_product__', consumedCredits: 0 })
    expect(stored.buckets[2]).toMatchObject({ userId: '__learn_v2_search_deleted__' })
    expect(stored.buckets[3]).toMatchObject({ userId: '__learn_v2_search_deleted__' })
    expect(JSON.stringify(stored)).not.toContain(TEST_IDENTITY.tokenIdentifier)
  })

  let originalEnv: Record<string, string | undefined>

  beforeEach(() => {
    originalEnv = { ...process.env }
    Object.assign(process.env, CF_ENV)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/ai-search/')) {
        return Response.json({
          success: true,
          result: [],
          result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
        })
      }
      return new Response('', { status: 404 })
    }))
  })

  afterEach(() => {
    process.env = originalEnv
    vi.unstubAllGlobals()
  })

  test('[P0] deletes the V2 lifecycle foundation child-before-parent in bounded batches', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const ids = await t.run(async (ctx) => {
      const folderId = await ctx.db.insert('folders', { userId: TEST_IDENTITY.tokenIdentifier, name: 'V2', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId: TEST_IDENTITY.tokenIdentifier, folderId, title: 'V2', status: 'draft', revision: 1, createdAt: 1, updatedAt: 1 })
      const blueprintId = await ctx.db.insert('learnBlueprints', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, revision: 1, createdAt: 1 })
      const revisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: TEST_IDENTITY.tokenIdentifier, blueprintId, learningVoidId, revision: 1, recordRevision: 1, status: 'draft', createdAt: 1, updatedAt: 1 })
      const receiptId = await ctx.db.insert('learnLifecycleReceipts', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, idempotencyKey: 'v2-delete', command: 'create', requestFingerprint: 'v2-delete', revision: 1, createdAt: 1 })
      const documentId = await ctx.db.insert('documents', { userId: TEST_IDENTITY.tokenIdentifier, folderId, filename: 'delete.pdf', status: 'failed', fileSize: 1 })
      const identityId = await ctx.db.insert('learnSourceIdentities', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, origin: 'folder_document', externalKey: `document:${documentId}`, folderDocumentId: documentId })
      const manifestId = await ctx.db.insert('learnFolderSourceManifests', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId: revisionId, rootFolderId: folderId, expectedVoidRevision: 1, expectedBlueprintRecordRevision: 1, recordRevision: 2, status: 'frozen', coverage: 'gap', idempotencyKey: 'delete-manifest', requestFingerprint: 'delete-manifest', explicitDocumentIds: [documentId], explicitDocumentCursor: 1, nextFolderOrder: 1, nextEntryOrder: 1, entryCount: 1, availableCount: 0, unavailableCount: 1, createdAt: 1, frozenAt: 2 })
      const folderRevision = `sha256:${'a'.repeat(64)}`
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, blueprintRevisionId: revisionId, folderManifestId: manifestId, sourceIdentityId: identityId, revision: 1, status: 'unavailable', folderId, folderRevision, filename: 'delete.pdf', createdAt: 1 })
      const leaseId = await ctx.db.insert('learnSourceFetchLeases', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, sourceSnapshotId: snapshotId, idempotencyKeyHash: 'sha256:active-fetch', requestFingerprint: 'fingerprint', leaseToken: 'secret-token', expiresAt: Date.now() + 60_000, createdAt: 1 })
      const rateEventId = await ctx.db.insert('learnSourceFetchRateEvents', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, sourceSnapshotId: snapshotId, createdAt: 1, expiresAt: Date.now() + 60_000 })
      const sourceReceiptId = await ctx.db.insert('learnSourceCommandReceipts', { userId: TEST_IDENTITY.tokenIdentifier, learningVoidId, sourceSnapshotId: snapshotId, idempotencyKeyHash: 'sha256:source-receipt', command: 'fetch_source', requestFingerprint: 'fingerprint', response: '{}', createdAt: 1 })
      const learnJobId = await ctx.db.insert('learnJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        learningVoidId,
        blueprintRevisionId: revisionId,
        type: 'blueprint_generation',
        status: 'running',
        revision: 3,
        idempotencyKey: 'delete-blueprint-job',
        requestFingerprint: 'sha256:request',
        inputDigest: 'sha256:input',
        candidateDigest: 'sha256:candidate',
        providerRequestDigest: `sha256:${'b'.repeat(64)}`,
        providerRequestBytes: 321,
        providerRequestVersion: 'adaptive-v2-mastery-request.v1',
        providerLogPolicyVersion: 'metadata-only-no-payload.v1',
        providerRetentionPolicyVersion: 'zero_data_retention_requested',
        providerDeletionPolicyVersion: 'delete_with_v2_job_on_account_deletion',
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        attempts: 1,
        leaseToken: 'private-lease',
        leaseExpiresAt: Date.now() + 60_000,
        createdAt: 1,
        updatedAt: 1,
      })
      const masteryRateEventId = await ctx.db.insert('learnMasteryScoringRateEvents', { userId: TEST_IDENTITY.tokenIdentifier, jobId: learnJobId, createdAt: 1, expiresAt: Date.now() + 60_000 })
      const manifestFolderId = await ctx.db.insert('learnFolderSourceManifestFolders', { userId: TEST_IDENTITY.tokenIdentifier, manifestId, folderId, name: 'V2', folderRevision, depth: 0, order: 0, stage: 'complete', documentCount: 1 })
      const manifestEntryId = await ctx.db.insert('learnFolderSourceManifestEntries', { userId: TEST_IDENTITY.tokenIdentifier, manifestId, order: 0, documentId, folderId, folderRevision, sourceIdentityId: identityId, sourceSnapshotId: snapshotId, availability: 'unavailable', unavailableReason: 'failed' })
      return { learningVoidId, blueprintId, revisionId, receiptId, manifestId, manifestFolderId, manifestEntryId, snapshotId, identityId, leaseId, rateEventId, masteryRateEventId, sourceReceiptId, learnJobId }
    })
    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)
    expect(await t.run(ctx => ctx.db.get(ids.receiptId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.manifestEntryId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.manifestFolderId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.manifestId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.leaseId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.rateEventId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.masteryRateEventId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.sourceReceiptId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.learnJobId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.snapshotId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.identityId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.revisionId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.blueprintId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ids.learningVoidId))).toBeNull()
  })

  test('[P1] account deletion absorbs an active durable course-deletion job', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    await asUser.mutation(api.users.upsertUser, {})
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Deleting course' })
    const { courseId } = await asUser.mutation(api.courses.create, {
      title: 'Interrupted deletion',
      sourceType: 'web-only',
      folderId,
    })
    const courseDeletionJobId = await t.mutation(internal.courseDeletion.start, {
      courseId,
      userId: TEST_IDENTITY.tokenIdentifier,
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    expect(await t.run(ctx => ctx.db.get(courseDeletionJobId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(courseId))).toBeNull()
  })

  test('[P0] should remove all folders/documents/conversations/messages/users rows for the caller', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)

    await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: TEST_IDENTITY.tokenIdentifier,
        name: TEST_IDENTITY.name,
        email: TEST_IDENTITY.email,
      })
    })

    await seedUserData(t, asUser, TEST_IDENTITY)

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const counts = await t.run(async (ctx) => ({
      folders: (await ctx.db.query('folders').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      documents: (await ctx.db.query('documents').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      conversations: (await ctx.db.query('conversations').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      messages: (await ctx.db.query('messages').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      users: (await ctx.db.query('users').collect()).filter((r) => r.tokenIdentifier === TEST_IDENTITY.tokenIdentifier).length,
    }))

    expect(counts).toEqual({ folders: 0, documents: 0, conversations: 0, messages: 0, users: 0 })
  })

  test('[P0] should leave another user\'s data untouched', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)

    await seedUserData(t, asUserA, TEST_IDENTITY)
    await seedUserData(t, asUserB, OTHER_IDENTITY)

    await asUserA.mutation(internal.accountDeletion.deleteCurrentUser, {})

    const bFolders = await asUserB.query(api.folders.listAllFolders, {})
    expect(bFolders.length).toBeGreaterThan(0)

    const bConvos = await asUserB.query(api.conversations.listRecentForUser, {})
    expect(bConvos.length).toBeGreaterThan(0)

    const bRemainingMessages = await t.run(async (ctx) => {
      return (await ctx.db.query('messages').collect()).filter((r) => r.userId === OTHER_IDENTITY.tokenIdentifier)
    })
    expect(bRemainingMessages.length).toBeGreaterThan(0)
  })

  test('[P0] should enqueue pendingCleanup rows for each document needing external cleanup + bulk sentinel', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)

    await seedUserData(t, asUser, TEST_IDENTITY)

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: TEST_IDENTITY.tokenIdentifier })

    const rows = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .collect()
    })

    const r2Rows = rows.filter((r) => r.kind === 'r2')
    const aiPerDoc = rows.filter((r) => r.kind === 'ai-search' && r.documentId !== '__user_bulk__')
    const aiBulk = rows.filter((r) => r.kind === 'ai-search' && r.documentId === '__user_bulk__')

    expect(r2Rows.length).toBe(1) // only docSuccess has r2Key
    expect(aiPerDoc.length).toBe(1) // only docSuccess is status:'success'
    expect(aiPerDoc[0]?.r2Key).toBe(`${TEST_IDENTITY.tokenIdentifier}/key-1.txt`)
    expect(aiBulk.length).toBe(1)
    for (const r of rows) expect(r.attempts).toBe(0)
  })

  test('[P0] should reject unauthenticated caller', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    await expect(
      t.mutation(internal.accountDeletion.deleteCurrentUser, {}),
    ).rejects.toThrow()
  })

  test('[P0] should preserve Calendar credentials while provider-first disconnect runs', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    await asUser.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google',
      accessToken: 'encrypted-access-token',
      refreshToken: 'encrypted-refresh-token',
      expiresAt: Date.now() + 3_600_000,
      timezone: 'America/Toronto',
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    for (let batch = 0; batch < 50; batch++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, {
        userId: TEST_IDENTITY.tokenIdentifier,
      })
      if (state?.phase === 'calendarEvents') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, {
        userId: TEST_IDENTITY.tokenIdentifier,
      })
    }
    await t.mutation(internal.accountDeletion.runDeletionBatch, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })

    const state = await t.query(internal.accountDeletion.getDeletionTombstone, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })
    const evidence = await t.run(async (ctx) => ({
      connection: await ctx.db.query('calendarConnections')
        .withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .first(),
      scheduled: (await ctx.db.system.query('_scheduled_functions').collect())
        .map(row => row.name.replace('.', ':')),
    }))
    expect(state).toMatchObject({ active: true, phase: 'calendarEvents' })
    expect(evidence.connection).not.toBeNull()
    expect(evidence.scheduled).toContain('calendarEvents:startDisconnectForUser')
  })

  test('[P0] should delete all Convex file-storage blobs', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)

    const { docSuccessId, docProcessingId } = await seedUserData(t, asUser, TEST_IDENTITY)

    const beforeFileIds = await t.run(async (ctx) => {
      const a = await ctx.db.get(docSuccessId)
      const b = await ctx.db.get(docProcessingId)
      return [a?.fileId, b?.fileId]
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const afterExists = await t.run(async (ctx) => {
      return await Promise.all(
        beforeFileIds.map(async (fid) => (fid ? await ctx.db.system.get(fid) : null)),
      )
    })
    expect(afterExists[0]).toBeNull()
    expect(afterExists[1]).toBeNull()
  })

  test('[P0] should remove caller\'s quizzes + quizQuestions, leaving another user\'s untouched', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)

    const folderA = await asUserA.mutation(api.folders.createFolder, { name: 'Alice Quiz Folder' })
    const folderB = await asUserB.mutation(api.folders.createFolder, { name: 'Bob Quiz Folder' })

    const sharedQuestions = [
      {
        order: 0,
        question: 'Q1',
        type: 'free-response' as const,
        correctAnswer: 'A1',
        sourceChunkContent: 'chunk',
        sourceFilename: 'doc.pdf',
      },
      {
        order: 1,
        question: 'Q2',
        type: 'free-response' as const,
        correctAnswer: 'A2',
        sourceChunkContent: 'chunk',
        sourceFilename: 'doc.pdf',
      },
    ]

    await asUserA.mutation(api.quizzes.createWithQuestions, {
      folderId: folderA,
      title: 'Alice Quiz',
      questions: sharedQuestions,
    })
    const bResult = await asUserB.mutation(api.quizzes.createWithQuestions, {
      folderId: folderB,
      title: 'Bob Quiz',
      questions: sharedQuestions,
    })

    await asUserA.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const aQuizzes = await t.run(async (ctx) => {
      return (await ctx.db.query('quizzes').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    const aQuestions = await t.run(async (ctx) => {
      return (await ctx.db.query('quizQuestions').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    expect(aQuizzes).toHaveLength(0)
    expect(aQuestions).toHaveLength(0)

    const bQuizzes = await t.run(async (ctx) => {
      return (await ctx.db.query('quizzes').collect()).filter(
        (r) => r.userId === OTHER_IDENTITY.tokenIdentifier,
      )
    })
    const bQuestions = await t.run(async (ctx) => {
      return (await ctx.db.query('quizQuestions').collect()).filter(
        (r) => r.userId === OTHER_IDENTITY.tokenIdentifier,
      )
    })
    expect(bQuizzes.map((r) => r._id)).toContain(bResult.quizId)
    expect(bQuestions).toHaveLength(2)
  })

  test('[P0] should remove caller\'s quizAttempts, leaving another user\'s untouched (Story 6.2)', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)

    const folderA = await asUserA.mutation(api.folders.createFolder, { name: 'A folder' })
    const folderB = await asUserB.mutation(api.folders.createFolder, { name: 'B folder' })

    const questions = [
      {
        order: 0,
        question: 'Q?',
        type: 'free-response' as const,
        correctAnswer: 'A',
        sourceChunkContent: 'src',
        sourceFilename: 'f.pdf',
      },
    ]

    const aQuiz = await asUserA.mutation(api.quizzes.createWithQuestions, {
      folderId: folderA,
      title: 'A Quiz',
      questions,
    })
    const bQuiz = await asUserB.mutation(api.quizzes.createWithQuestions, {
      folderId: folderB,
      title: 'B Quiz',
      questions,
    })

    const aQuestions = await t.run(async (ctx) =>
      ctx.db.query('quizQuestions').withIndex('by_quizId', (q) => q.eq('quizId', aQuiz.quizId)).collect(),
    )
    const bQuestions = await t.run(async (ctx) =>
      ctx.db.query('quizQuestions').withIndex('by_quizId', (q) => q.eq('quizId', bQuiz.quizId)).collect(),
    )

    const aAttempt = unwrapTeachingMutationResult(await asUserA.mutation(api.quizzes.submitAttempt, {
      quizId: aQuiz.quizId,
      answers: [{ questionId: aQuestions[0]!._id, response: 'A' }],
    }))
    const bAttempt = unwrapTeachingMutationResult(await asUserB.mutation(api.quizzes.submitAttempt, {
      quizId: bQuiz.quizId,
      answers: [{ questionId: bQuestions[0]!._id, response: 'A' }],
    }))
    const { aAnswerId, bAnswerId } = await t.run(async (ctx) => ({
      aAnswerId: await ctx.db.insert('attemptAnswers', {
        attemptId: aAttempt.attemptId,
        questionId: aQuestions[0]!._id,
        userAnswer: 'A',
        isCorrect: true,
        answeredAt: Date.now(),
      }),
      bAnswerId: await ctx.db.insert('attemptAnswers', {
        attemptId: bAttempt.attemptId,
        questionId: bQuestions[0]!._id,
        userAnswer: 'A',
        isCorrect: true,
        answeredAt: Date.now(),
      }),
    }))
    const { aAssessmentId, bAssessmentId } = await t.run(async (ctx) => ({
      aAssessmentId: await ctx.db.insert('quizAnswerAssessments', {
        userId: TEST_IDENTITY.tokenIdentifier,
        attemptId: aAttempt.attemptId,
        attemptAnswerId: aAnswerId,
        questionId: aQuestions[0]!._id,
        kind: 'quiz.free_response_assessment.v1',
        status: 'pending',
        questionSnapshot: { question: 'Q?', questionType: 'free-response', expectedAnswer: 'A', evidenceExcerpt: 'src' },
        learnerAnswerSnapshot: 'A',
        deterministicIsCorrect: true,
        rubricVersion: 'quiz.free_response_assessment.v1',
        rubricSnapshot: [],
        requestedAt: Date.now(),
      }),
      bAssessmentId: await ctx.db.insert('quizAnswerAssessments', {
        userId: OTHER_IDENTITY.tokenIdentifier,
        attemptId: bAttempt.attemptId,
        attemptAnswerId: bAnswerId,
        questionId: bQuestions[0]!._id,
        kind: 'quiz.free_response_assessment.v1',
        status: 'pending',
        questionSnapshot: { question: 'Q?', questionType: 'free-response', expectedAnswer: 'A', evidenceExcerpt: 'src' },
        learnerAnswerSnapshot: 'A',
        deterministicIsCorrect: true,
        rubricVersion: 'quiz.free_response_assessment.v1',
        rubricSnapshot: [],
        requestedAt: Date.now(),
      }),
    }))

    await asUserA.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const aAttempts = await t.run(async (ctx) => {
      return (await ctx.db.query('quizAttempts').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    const bAttempts = await t.run(async (ctx) => {
      return (await ctx.db.query('quizAttempts').collect()).filter(
        (r) => r.userId === OTHER_IDENTITY.tokenIdentifier,
      )
    })

    expect(aAttempts).toHaveLength(0)
    expect(bAttempts).toHaveLength(1)
    expect(await t.run(ctx => ctx.db.get(aAnswerId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(bAnswerId))).not.toBeNull()
    expect(await t.run(ctx => ctx.db.get(aAssessmentId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(bAssessmentId))).not.toBeNull()
  })

  test('[P0] should remove caller rate-limit buckets while leaving another user\'s untouched', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))

    const { ownBucketId, otherBucketId } = await t.run(async (ctx) => ({
      ownBucketId: await ctx.db.insert('rateLimitBuckets', {
        key: `${TEST_IDENTITY.tokenIdentifier}::/api/rag/chat`,
        userId: TEST_IDENTITY.tokenIdentifier,
        route: '/api/rag/chat',
        count: 2,
        windowStartedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
      otherBucketId: await ctx.db.insert('rateLimitBuckets', {
        key: `${OTHER_IDENTITY.tokenIdentifier}::/api/rag/chat`,
        userId: OTHER_IDENTITY.tokenIdentifier,
        route: '/api/rag/chat',
        count: 1,
        windowStartedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      }),
    }))

    await t.withIdentity(TEST_IDENTITY).mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    expect(await t.run(ctx => ctx.db.get(ownBucketId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(otherBucketId))).not.toBeNull()
  })

  test('[P0] should remove every audio job turn beyond one batch and preserve another user\'s job', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)
    const folderA = await asUserA.mutation(api.folders.createFolder, { name: 'A audio' })
    const folderB = await asUserB.mutation(api.folders.createFolder, { name: 'B audio' })

    const { otherJobId, otherTurnId } = await t.run(async (ctx) => {
      const now = Date.now()
      const taskA = await ctx.db.insert('tasks', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId: folderA,
        type: 'audio-overview-generation',
        status: 'running',
        title: 'A job',
        createdAt: now,
        updatedAt: now,
      })
      const taskB = await ctx.db.insert('tasks', {
        userId: OTHER_IDENTITY.tokenIdentifier,
        folderId: folderB,
        type: 'audio-overview-generation',
        status: 'running',
        title: 'B job',
        createdAt: now,
        updatedAt: now,
      })
      const jobA = await ctx.db.insert('audioOverviewJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        taskId: taskA,
        folderId: folderA,
        idempotencyKey: 'account-delete-audio-a',
        capabilityHash: 'a'.repeat(64),
        status: 'running',
        stage: 'synthesizing',
        completedTurns: 0,
        createdAt: now,
        updatedAt: now,
      })
      const jobB = await ctx.db.insert('audioOverviewJobs', {
        userId: OTHER_IDENTITY.tokenIdentifier,
        taskId: taskB,
        folderId: folderB,
        idempotencyKey: 'account-delete-audio-b',
        capabilityHash: 'b'.repeat(64),
        status: 'running',
        stage: 'synthesizing',
        completedTurns: 0,
        createdAt: now,
        updatedAt: now,
      })

      for (let order = 0; order < 75; order++) {
        await ctx.db.insert('audioOverviewJobTurns', {
          jobId: jobA,
          taskId: taskA,
          userId: TEST_IDENTITY.tokenIdentifier,
          order,
          speaker: order % 2 === 0 ? 'host_a' : 'host_b',
          text: `Turn ${order}`,
          status: 'pending',
          updatedAt: now,
        })
      }
      const otherTurnId = await ctx.db.insert('audioOverviewJobTurns', {
        jobId: jobB,
        taskId: taskB,
        userId: OTHER_IDENTITY.tokenIdentifier,
        order: 0,
        speaker: 'host_a',
        text: 'Other user turn',
        status: 'pending',
        updatedAt: now,
      })
      return { otherJobId: jobB, otherTurnId }
    })

    await asUserA.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const ownRows = await t.run(async (ctx) => ({
      jobs: (await ctx.db.query('audioOverviewJobs').collect()).filter(
        row => row.userId === TEST_IDENTITY.tokenIdentifier,
      ),
      turns: (await ctx.db.query('audioOverviewJobTurns').collect()).filter(
        row => row.userId === TEST_IDENTITY.tokenIdentifier,
      ),
    }))
    expect(ownRows).toEqual({ jobs: [], turns: [] })
    expect(await t.run(ctx => ctx.db.get(otherJobId))).not.toBeNull()
    expect(await t.run(ctx => ctx.db.get(otherTurnId))).not.toBeNull()
  })

  test('[P0] should stage an in-progress v2 episode that has no compatibility overview', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Orphan v2 audio' })
    const episodeId = await t.run(async (ctx) => {
      const now = Date.now()
      const taskId = await ctx.db.insert('tasks', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId,
        type: 'audio-overview-generation',
        status: 'running',
        title: 'In-progress v2 audio',
        createdAt: now,
        updatedAt: now,
      })
      const jobId = await ctx.db.insert('audioOverviewJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        taskId,
        folderId,
        idempotencyKey: 'account-delete-orphan-v2',
        capabilityHash: 'c'.repeat(64),
        status: 'running',
        stage: 'preparing',
        completedTurns: 0,
        createdAt: now,
        updatedAt: now,
      })
      const sourceManifestId = await ctx.db.insert('audioOverviewSourceManifests', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId,
        schemaVersion: 2,
        revision: 'manifest-v1',
        contentHash: 'a'.repeat(64),
        planFingerprint: 'b'.repeat(64),
        entryCount: 0,
        frozenAt: now,
      })
      const outlineId = await ctx.db.insert('audioOverviewOutlines', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        narrativeArc: 'Pending generation',
        learningObjectiveCount: 0,
        createdAt: now,
      })
      const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        claimCount: 0,
        supportedClaimCount: 0,
        createdAt: now,
      })
      return await ctx.db.insert('audioOverviewEpisodes', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId,
        sourceManifestId,
        outlineId,
        claimLedgerId,
        schemaVersion: 2,
        title: 'In-progress episode',
        model: 'test-model',
        audioProfileId: 'test-profile',
        audioProfileVersion: '1',
        renderer: 'test-renderer',
        hostAVoice: 'host-a',
        hostBVoice: 'host-b',
        requestedLengthMinutes: 5,
        complexity: 'beginner',
        status: 'planning',
        sceneCount: 0,
        utteranceCount: 0,
        createdAt: now,
        updatedAt: now,
      })
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    const scheduled = await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query('_scheduled_functions').collect()
      return jobs.map(job => job.name.replace('.', ':'))
    })
    expect(scheduled).toContain('accountDeletion:stageUserEpisodesForDeletion')

    await t.mutation(internal.accountDeletion.stageUserEpisodesForDeletion, {
      userId: TEST_IDENTITY.tokenIdentifier,
      cursor: null,
    })
    const staged = await t.run(async (ctx) => {
      const episode = await ctx.db.get(episodeId)
      const overview = episode?.compatibilityOverviewId
        ? await ctx.db.get(episode.compatibilityOverviewId)
        : null
      return { episode, overview }
    })
    expect(staged.episode).toMatchObject({ status: 'deleting' })
    expect(staged.overview).toMatchObject({
      userId: TEST_IDENTITY.tokenIdentifier,
      episodeId,
      status: 'deleting',
      turns: [],
    })
  })

  test('[P0] stable episode pagination does not skip rows when staging mutates status', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Many episodes' })
    await t.run(async (ctx) => {
      const now = Date.now()
      const taskId = await ctx.db.insert('tasks', {
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId,
        type: 'audio-overview-generation',
        status: 'running',
        title: 'Many episodes',
        createdAt: now,
        updatedAt: now,
      })
      const jobId = await ctx.db.insert('audioOverviewJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        taskId,
        folderId,
        idempotencyKey: 'many-account-delete-episodes',
        capabilityHash: 'd'.repeat(64),
        status: 'running',
        stage: 'preparing',
        completedTurns: 0,
        createdAt: now,
        updatedAt: now,
      })
      const sourceManifestId = await ctx.db.insert('audioOverviewSourceManifests', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        folderId,
        schemaVersion: 2,
        revision: 'manifest-v1',
        contentHash: 'a'.repeat(64),
        planFingerprint: 'b'.repeat(64),
        entryCount: 0,
        frozenAt: now,
      })
      const outlineId = await ctx.db.insert('audioOverviewOutlines', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        narrativeArc: 'Pending generation',
        learningObjectiveCount: 0,
        createdAt: now,
      })
      const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', {
        jobId,
        taskId,
        userId: TEST_IDENTITY.tokenIdentifier,
        claimCount: 0,
        supportedClaimCount: 0,
        createdAt: now,
      })
      for (let index = 0; index < 31; index++) {
        await ctx.db.insert('audioOverviewEpisodes', {
          jobId,
          taskId,
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId,
          sourceManifestId,
          outlineId,
          claimLedgerId,
          schemaVersion: 2,
          title: `Episode ${index}`,
          model: 'test-model',
          audioProfileId: 'test-profile',
          audioProfileVersion: '1',
          renderer: 'test-renderer',
          hostAVoice: 'host-a',
          hostBVoice: 'host-b',
          requestedLengthMinutes: 5,
          complexity: 'beginner',
          status: 'planning',
          sceneCount: 0,
          utteranceCount: 0,
          createdAt: now + index,
          updatedAt: now + index,
        })
      }
    })

    let cursor: string | null = null
    do {
      const result: { staged: number, done: boolean, continueCursor: string | null }
        = await t.mutation(internal.accountDeletion.stageUserEpisodesForDeletion, {
          userId: TEST_IDENTITY.tokenIdentifier,
          cursor,
        })
      cursor = result.continueCursor
    } while (cursor !== null)

    const staged = await t.run(async (ctx) => await ctx.db
      .query('audioOverviewEpisodes')
      .withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
      .collect())
    expect(staged).toHaveLength(31)
    expect(staged.every(row => row.status === 'deleting' && row.compatibilityOverviewId)).toBe(true)
  })

  test('[P0] should remove caller\'s flashcardRooms + cards, leaving another user\'s untouched', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUserA = t.withIdentity(TEST_IDENTITY)
    const asUserB = t.withIdentity(OTHER_IDENTITY)

    const folderA = await asUserA.mutation(api.folders.createFolder, { name: 'A folder' })
    const folderB = await asUserB.mutation(api.folders.createFolder, { name: 'B folder' })

    const { roomId: aRoom } = await asUserA.mutation(api.flashcardRooms.createRoom, { folderId: folderA, title: 'A Room' })
    await asUserA.mutation(api.flashcardRooms.createCard, { roomId: aRoom, term: 'F1', definition: 'B1' })
    await asUserA.mutation(api.flashcardRooms.createCard, { roomId: aRoom, term: 'F2', definition: 'B2' })

    const { roomId: bRoom } = await asUserB.mutation(api.flashcardRooms.createRoom, { folderId: folderB, title: 'B Room' })
    await asUserB.mutation(api.flashcardRooms.createCard, { roomId: bRoom, term: 'F1', definition: 'B1' })
    await asUserB.mutation(api.flashcardRooms.createCard, { roomId: bRoom, term: 'F2', definition: 'B2' })

    await asUserA.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const aRooms = await t.run(async (ctx) => {
      return (await ctx.db.query('flashcardRooms').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    const aCards = await t.run(async (ctx) => {
      return (await ctx.db.query('flashcardRoomCards').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      )
    })
    expect(aRooms).toHaveLength(0)
    expect(aCards).toHaveLength(0)

    const bRooms = await t.run(async (ctx) => {
      return (await ctx.db.query('flashcardRooms').collect()).filter(
        (r) => r.userId === OTHER_IDENTITY.tokenIdentifier,
      )
    })
    const bCards = await t.run(async (ctx) => {
      return (await ctx.db.query('flashcardRoomCards').collect()).filter(
        (r) => r.userId === OTHER_IDENTITY.tokenIdentifier,
      )
    })
    expect(bRooms.map((r) => r._id)).toContain(bRoom)
    expect(bCards).toHaveLength(2)
  })

  test('[P0] cascade deletes rows from all four flashcardRoom* tables', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'FC' })
    const { roomId } = await asUser.mutation(api.flashcardRooms.createRoom, { folderId })
    await asUser.mutation(api.flashcardRooms.generateRoomCards, {
      roomId,
      origin: 'ai',
      title: 'Gen',
      cards: [
        { term: 'T', definition: 'D', metadata: { source: { filename: 'f.pdf', chunkContent: 'c' } } },
      ],
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const counts = await t.run(async (ctx) => ({
      rooms: (await ctx.db.query('flashcardRooms').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      roomCards: (await ctx.db.query('flashcardRoomCards').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      versions: (await ctx.db.query('flashcardRoomVersions').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
      versionCards: (await ctx.db.query('flashcardVersionCards').collect()).filter((r) => r.userId === TEST_IDENTITY.tokenIdentifier).length,
    }))
    expect(counts).toEqual({ rooms: 0, roomCards: 0, versions: 0, versionCards: 0 })
  })

  test('[P0] internal deleteAccountCascade accepts userId arg directly', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'FC' })
    await asUser.mutation(api.flashcardRooms.createRoom, { folderId })

    await t.mutation(internal.accountDeletion.deleteAccountCascade, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    const rooms = await t.run(async (ctx) =>
      (await ctx.db.query('flashcardRooms').collect()).filter(
        (r) => r.userId === TEST_IDENTITY.tokenIdentifier,
      ),
    )
    expect(rooms).toHaveLength(0)
  })

  test('[P0] completed tombstones reject stale authenticated reads and exports', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)

    const { folderId, convoId } = await seedUserData(t, asUser, TEST_IDENTITY)

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})
    await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

    await expect(asUser.query(api.folders.listAllFolders, {}))
      .rejects.toThrow('Account deletion is in progress')
    await expect(asUser.query(api.conversations.listRecentForUser, {}))
      .rejects.toThrow('Account deletion is in progress')
    await expect(asUser.query(api.documents.listDocumentsByFolder, { folderId }))
      .rejects.toThrow('Account deletion is in progress')
    await expect(asUser.query(api.conversations.getConversation, { id: convoId }))
      .rejects.toThrow('Account deletion is in progress')
    await expect(asUser.query(api.dataExport.getExportMetadata, {}))
      .rejects.toThrow('Account deletion is in progress')
  })
})

describe('accountDeletion.backoffMs', () => {
  test('[P1] grows exponentially and caps at 1h', () => {
    expect(backoffMs(0)).toBe(30_000)
    expect(backoffMs(1)).toBe(60_000)
    expect(backoffMs(2)).toBe(120_000)
    expect(backoffMs(3)).toBe(240_000)
    expect(backoffMs(10)).toBe(3_600_000)
    expect(backoffMs(20)).toBe(3_600_000)
  })
})

describe('account deletion identity and tombstone authority', () => {
  test('[P0] Better Auth user id maps to the Convex JWT token identifier', () => {
    expect(tokenIdentifierForAuthUser('better-auth-user', 'https://example.convex.site'))
      .toBe('https://example.convex.site|better-auth-user')
    expect(() => tokenIdentifierForAuthUser('bad|subject', 'https://example.convex.site'))
      .toThrow('Unable to derive')
  })

  test('[P0] stale authenticated writes are rejected by active and completed tombstones', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Before deletion' })
    const conversationId = await asUser.mutation(api.conversations.createConversation, {
      folderId,
      title: 'Before deletion',
    })

    await asUser.mutation(internal.accountDeletion.deleteCurrentUser, {})

    await expect(asUser.mutation(api.folders.createFolder, { name: 'After deletion' }))
      .rejects.toThrow('Account deletion is in progress')
    await expect(asUser.mutation(api.messages.appendMessage, {
      conversationId,
      role: 'user',
      content: 'After deletion',
    })).rejects.toThrow('Account deletion is in progress')
    await expect(asUser.mutation(api.users.upsertUser, {}))
      .rejects.toThrow('Account deletion is in progress')

    await t.run(async (ctx) => {
      const job = await ctx.db.query('accountDeletionJobs')
        .withIndex('by_userId', q => q.eq('userId', TEST_IDENTITY.tokenIdentifier))
        .unique()
      if (!job) throw new Error('Expected account deletion tombstone')
      await ctx.db.patch(job._id, {
        status: 'complete',
        phase: 'complete',
        updatedAt: Date.now(),
        completedAt: Date.now(),
      })
    })
    expect(await t.query(internal.accountDeletion.getDeletionTombstone, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })).toMatchObject({ active: false, phase: 'complete' })
    await expect(asUser.mutation(api.folders.createFolder, { name: 'After completion' }))
      .rejects.toThrow('Account deletion is in progress')
  })

  test('[P0] active audio cancellation is bounded and resumable', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const asUser = t.withIdentity(TEST_IDENTITY)
    const folderId = await asUser.mutation(api.folders.createFolder, { name: 'Cancellation' })
    await t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.insert('accountDeletionJobs', {
        userId: TEST_IDENTITY.tokenIdentifier,
        status: 'active',
        phase: 'documents',
        startedAt: now,
        updatedAt: now,
      })
      for (let index = 0; index < 21; index++) {
        const taskId = await ctx.db.insert('tasks', {
          userId: TEST_IDENTITY.tokenIdentifier,
          folderId,
          type: 'audio-overview-generation',
          status: 'running',
          title: `Job ${index}`,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.insert('audioOverviewJobs', {
          userId: TEST_IDENTITY.tokenIdentifier,
          taskId,
          folderId,
          idempotencyKey: `bounded-cancel-${index}`,
          capabilityHash: String(index).padStart(64, '0'),
          status: 'running',
          stage: 'synthesizing',
          completedTurns: 0,
          createdAt: now,
          updatedAt: now,
        })
      }
    })

    expect(await t.mutation(internal.accountDeletion.cancelActiveAudioJobs, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })).toEqual({ cancelled: 8, hasMore: true })
    expect(await t.mutation(internal.accountDeletion.cancelActiveAudioJobs, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })).toEqual({ cancelled: 8, hasMore: true })
    expect(await t.mutation(internal.accountDeletion.cancelActiveAudioJobs, {
      userId: TEST_IDENTITY.tokenIdentifier,
    })).toEqual({ cancelled: 5, hasMore: false })

    const active = await t.run(async (ctx) => await ctx.db
      .query('audioOverviewJobs')
      .withIndex('by_userId_and_status', q => q
        .eq('userId', TEST_IDENTITY.tokenIdentifier)
        .eq('status', 'running'))
      .collect())
    expect(active).toEqual([])
  })
})

describe('accountDeletion.drainPendingCleanup', () => {
  let originalEnv: Record<string, string | undefined>

  beforeEach(() => {
    originalEnv = { ...process.env }
    Object.assign(process.env, CF_ENV)
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    process.env = originalEnv
    vi.unstubAllGlobals()
  })

  test('[P0] should retain pendingCleanup when the AI Search Items list returns 404', { timeout: 30_000 }, async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier

    await t.run(async (ctx) => {
      await ctx.db.insert('pendingCleanup', {
        userId,
        documentId: 'doc-1',
        kind: 'ai-search',
        attempts: 0,
      })
    })

    ;(fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () =>
      new Response('', { status: 404 }),
    )

    await t.action(internal.accountDeletion.drainPendingCleanup, { userId })

    const rows = await t.run(async (ctx) => {
      return await ctx.db
        .query('pendingCleanup')
        .withIndex('by_userId', (q) => q.eq('userId', userId))
        .collect()
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ attempts: 1 })
    expect(rows[0]?.lastError).toContain('item list failed (404)')
  })

  test('[P0] paginates Items, deletes only exact owner/source matches, and verifies absence', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier
    const rowId = await t.run(async (ctx) => await ctx.db.insert('pendingCleanup', {
      userId,
      documentId: 'owned-doc',
      r2Key: 'owned/key.md',
      kind: 'ai-search',
      attempts: 0,
    }))
    const sourceId = `r2:${CF_ENV.R2_BUCKET_NAME}`
    const fetchFn = fetch as unknown as ReturnType<typeof vi.fn>
    fetchFn
      .mockResolvedValueOnce(Response.json({
        success: true,
        result: [{
          id: 'other-item',
          key: 'other/key.md',
          source_id: sourceId,
          status: 'completed',
          metadata: { userId, documentId: 'owned-doc' },
        }],
        result_info: { page: 1, per_page: 50, count: 50, total_count: 51 },
      }))
      .mockResolvedValueOnce(Response.json({
        success: true,
        result: [{
          id: 'owned-item',
          key: 'owned/key.md',
          source_id: sourceId,
          status: 'completed',
          metadata: { userId, documentId: 'owned-doc' },
        }],
        result_info: { page: 2, per_page: 50, count: 1, total_count: 51 },
      }))
      .mockResolvedValueOnce(Response.json({ success: true, result: { key: 'owned/key.md' } }))
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(Response.json({
        success: true,
        result: [],
        result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
      }))

    expect(await t.action(internal.accountDeletion.drainPendingCleanup, { userId }))
      .toEqual({ processed: 1, hasMore: true })
    expect(await t.run(ctx => ctx.db.get(rowId))).toMatchObject({ attempts: 0, scanPage: 1 })

    const urls = fetchFn.mock.calls.map(call => String(call[0]))
    expect(new URL(urls[0]!).searchParams.get('page')).toBe('1')
    expect(new URL(urls[1]!).searchParams.get('page')).toBe('2')
    expect(new URL(urls[1]!).searchParams.get('source')).toBe(sourceId)
    expect(new URL(urls[1]!).searchParams.get('key')).toBe('owned/key.md')
    expect(fetchFn.mock.calls[2]?.[1]).toMatchObject({ method: 'DELETE' })
    expect(urls[2]).toContain('/items/owned-item')
    expect(fetchFn.mock.calls[3]?.[1]?.method).toBeUndefined()
    expect(urls.some(url => url.includes('/items/other-item'))).toBe(false)

    expect(await t.action(internal.accountDeletion.drainPendingCleanup, { userId }))
      .toEqual({ processed: 1, hasMore: false })
    expect(await t.run(ctx => ctx.db.get(rowId))).toBeNull()
  })

  test('[P1] should increment attempts on 500', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier

    const rowId = await t.run(async (ctx) => {
      return await ctx.db.insert('pendingCleanup', {
        userId,
        documentId: 'doc-err',
        kind: 'ai-search',
        attempts: 0,
      })
    })

    ;(fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () =>
      new Response('boom', { status: 500 }),
    )

    await t.action(internal.accountDeletion.drainPendingCleanup, { userId })

    const row = await t.run(async (ctx) => ctx.db.get(rowId))
    expect(row?.attempts).toBe(1)
    expect(row?.lastError).toBeDefined()
  })

  test('[P0] skips cleanup rows until their persisted backoff is due', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier
    const futureId = await t.run(async (ctx) => await ctx.db.insert('pendingCleanup', {
      userId,
      documentId: 'future',
      kind: 'ai-search',
      attempts: 1,
      nextAttemptAt: Date.now() + 60_000,
    }))
    const dueId = await t.run(async (ctx) => await ctx.db.insert('pendingCleanup', {
      userId,
      documentId: 'due',
      kind: 'ai-search',
      attempts: 0,
    }))
    const fetchFn = fetch as unknown as ReturnType<typeof vi.fn>
    fetchFn.mockImplementation(async () => Response.json({
      success: true,
      result: [],
      result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
    }))

    await t.action(internal.accountDeletion.drainPendingCleanup, { userId })

    expect(await t.run(ctx => ctx.db.get(dueId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(futureId))).not.toBeNull()
    expect(fetchFn).toHaveBeenCalledOnce()
  })

  test('[P1] should retry and clear a dead-letter row when the rescue sweep invokes the drain', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier

    const rowId = await t.run(async (ctx) => {
      return await ctx.db.insert('pendingCleanup', {
        userId,
        documentId: 'doc-dead',
        kind: 'ai-search',
        attempts: 10,
      })
    })

    const fetchFn = fetch as unknown as ReturnType<typeof vi.fn>
    fetchFn.mockImplementation(async () => Response.json({
      success: true,
      result: [],
      result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
    }))

    await t.action(internal.accountDeletion.sweepPendingCleanup, {})

    const row = await t.run(async (ctx) => ctx.db.get(rowId))
    expect(row).toBeNull()
    expect(fetchFn).toHaveBeenCalledOnce()
  })

  test('[P0] terminal cleanup sweep reserves fair capacity for every provider', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    await t.run(async (ctx) => {
      for (const kind of ['ai-search', 'r2', 'convex-storage'] as const) {
        for (let index = 0; index < 12; index++) {
          await ctx.db.insert('pendingCleanup', {
            userId: `${TEST_IDENTITY.tokenIdentifier}-${kind}`,
            documentId: `${kind}-${index}`,
            kind,
            attempts: 10,
          })
        }
      }
    })

    const rows = await t.query(internal.accountDeletion.listPendingCleanupSweep, {
      now: Date.now(),
    })
    expect(rows).toHaveLength(25)
    expect(rows.filter(row => row.kind === 'ai-search')).toHaveLength(9)
    expect(rows.filter(row => row.kind === 'r2')).toHaveLength(8)
    expect(rows.filter(row => row.kind === 'convex-storage')).toHaveLength(8)
  })

  test.each(['baseline', 'treatment'] as const)(
    'account deletion tombstone blocks access immediately and removes %s learnTeachingMembership with the users row',
    async (arm) => {
      const t = withOrdinaryTeachingSources(convexTest(schema, modules))
      const asUser = t.withIdentity(TEST_IDENTITY)
      await asUser.mutation(api.users.upsertUser, {})
      await t.run(async (ctx) => {
        const user = (await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', TEST_IDENTITY.tokenIdentifier))
          .unique())!
        await ctx.db.patch(user._id, {
          learnTeachingMembership: {
            version: LEARN_TEACHING_MEMBERSHIP_VERSION,
            arm,
            epochId: `deletion.${arm}.v1`,
            digest: `sha256:${'d'.repeat(64)}`,
            boundAt: Date.now(),
          },
        })
      })

      await t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, {
        userId: TEST_IDENTITY.tokenIdentifier,
      })

      await expect(asUser.query(api.users.getUser, {})).rejects.toThrow('Account deletion is in progress')
      await expect(asUser.query(api.dataExport.getExportMetadata, {})).rejects.toThrow('Account deletion is in progress')
      expect(await t.query(internal.accountDeletion.getDeletionTombstone, {
        userId: TEST_IDENTITY.tokenIdentifier,
      })).toMatchObject({ active: true })

      const fetchFn = fetch as unknown as ReturnType<typeof vi.fn>
      fetchFn.mockImplementation(async () => Response.json({
        success: true,
        result: [],
        result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
      }))

      await finishDatabaseDeletion(t, TEST_IDENTITY.tokenIdentifier)

      const remaining = await t.run(ctx =>
        ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', TEST_IDENTITY.tokenIdentifier)).unique(),
      )
      expect(remaining).toBeNull()
      expect(await t.query(internal.accountDeletion.getDeletionTombstone, {
        userId: TEST_IDENTITY.tokenIdentifier,
      })).toMatchObject({ active: false, phase: 'complete' })
    },
  )

  test('[P0] deleteAccountCascade drains >1 batch of Phase G reservations, strips all owner links, and preserves unresolved aggregate holds (#822)', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const userId = TEST_IDENTITY.tokenIdentifier
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)

    const { periodId, windowId, unresolvedIds, deletedIds } = await t.run(async (ctx) => {
      await ctx.db.insert('users', {
        tokenIdentifier: userId,
        name: TEST_IDENTITY.name,
        hasPhaseGSearchRecords: true,
      })
      const folderId = await ctx.db.insert('folders', { userId, name: 'Phase G Deletion Folder', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId,
        folderId,
        title: 'Phase G Void',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const blueprintId = await ctx.db.insert('learnBlueprints', {
        userId,
        learningVoidId,
        revision: 1,
        createdAt: now,
      })
      const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId,
        learningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'source_review',
        sourcePolicy: 'folder_plus_web',
        createdAt: now,
        updatedAt: now,
      })

      // 4 undispatched reserved ($0.016) + 4 terminal settled ($0.016 consumed)
      // + 2 dispatched ($0.008 held) + 2 ambiguous_hold ($0.008 held) = 12 rows (> DELETE_BATCH_SIZE = 8!)
      const periodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: '2026-12',
        ceilingMicroUsd: 25_000_000,
        reservedMicroUsd: 8 * 4_000, // 4 reserved + 2 dispatched + 2 ambiguous_hold
        consumedMicroUsd: 4 * 4_000, // 4 settled_charged
        unresolvedHoldCount: 2,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const windowId = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        provider: 'web_exa_lite',
        providerAccountKey: 'default',
        providerWindowKey: '2026-12',
        windowStartsAt: Date.UTC(2026, 11, 1, 0, 0, 0),
        windowEndsAt: Date.UTC(2027, 0, 1, 0, 0, 0),
        maxRequests: 10_000,
        maxSpendMicroUsd: 25_000_000,
        reservedRequests: 8,
        consumedRequests: 4,
        reservedMicroUsd: 8 * 4_000,
        consumedMicroUsd: 4 * 4_000,
        unresolvedHoldCount: 2,
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })

      const makeBase = (idx: number) => ({
        storageVersion: 'learn-v2.phase-g-storage.v1' as const,
        userId,
        learningVoidId,
        blueprintRevisionId,
        expectedVoidRevision: 1,
        expectedBlueprintRecordRevision: 1,
        voidScopeKey: `sha256:${String(idx).padStart(64, 'a')}`,
        productDayKey: '2026-12-09',
        lane: 'web_exa_lite' as const,
        provider: 'web_exa_lite' as const,
        providerAccountKey: 'default',
        budgetPeriodId: periodId,
        providerWindowId: windowId,
        productMonthKey: '2026-12',
        providerWindowKey: '2026-12',
        providerWindowEndsAt: Date.UTC(2027, 0, 1, 0, 0, 0),
        maxChargeMicroUsd: 4_000,
        permitNonceHash: `sha256:${String(idx).padStart(64, 'b')}`,
        idempotencyKeyHash: `sha256:${String(idx).padStart(64, 'c')}`,
        requestFingerprint: `sha256:${String(idx).padStart(64, 'd')}`,
        queryDigest: `sha256:${String(idx).padStart(64, 'e')}`,
        revision: 1,
        createdAt: now + idx,
        updatedAt: now + idx,
        expiresAt: now + 300_000,
      })

      const deletedIds = []
      const unresolvedIds = []

      for (let idx = 0; idx < 4; idx++) {
        deletedIds.push(await ctx.db.insert('phaseGSearchReservations', {
          ...makeBase(idx),
          heldMicroUsd: 4_000,
          settledMicroUsd: 0,
          status: 'reserved',
          dispatchState: 'permit_sealed',
          reconciliationRequired: false,
        }))
      }
      for (let idx = 4; idx < 8; idx++) {
        deletedIds.push(await ctx.db.insert('phaseGSearchReservations', {
          ...makeBase(idx),
          heldMicroUsd: 0,
          settledMicroUsd: 4_000,
          status: 'settled_charged',
          dispatchState: 'dispatched',
          reconciliationRequired: false,
          permitUsedAt: now + idx,
          dispatchedAt: now + idx,
          settledAt: now + idx + 1,
        }))
      }
      for (let idx = 8; idx < 10; idx++) {
        unresolvedIds.push(await ctx.db.insert('phaseGSearchReservations', {
          ...makeBase(idx),
          heldMicroUsd: 4_000,
          settledMicroUsd: 0,
          status: 'dispatched',
          dispatchState: 'dispatched',
          reconciliationRequired: true,
          permitUsedAt: now + idx,
          dispatchedAt: now + idx,
        }))
      }
      for (let idx = 10; idx < 12; idx++) {
        unresolvedIds.push(await ctx.db.insert('phaseGSearchReservations', {
          ...makeBase(idx),
          heldMicroUsd: 4_000,
          settledMicroUsd: 0,
          status: 'ambiguous_hold',
          dispatchState: 'dispatched',
          reconciliationRequired: true,
          permitUsedAt: now + idx,
          dispatchedAt: now + idx,
        }))
      }

      return { periodId, windowId, unresolvedIds, deletedIds }
    })

    const fetchFn = fetch as unknown as ReturnType<typeof vi.fn>
    fetchFn.mockImplementation(async () => Response.json({
      success: true,
      result: [],
      result_info: { page: 1, per_page: 50, count: 0, total_count: 0 },
    }))

    await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId })

    // Track how many user-phase batches run to prove multi-batch draining (>1 batch for 12 rows).
    let userPhaseBatches = 0
    for (let step = 0; step < 60; step++) {
      const before = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
      if (before?.phase === 'user') userPhaseBatches++
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
      const after = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
      if (after?.phase === 'waitingExternal' || after?.phase === 'complete') break
    }
    expect(userPhaseBatches).toBeGreaterThanOrEqual(3)

    // Complete external cleanup so deletion reaches terminal complete state.
    await finishDatabaseDeletion(t, userId)

    // Zero reservations remain linked to the deleted owner, and user row is gone!
    const [remainingOwnerRows, remainingUser, periodAfter, windowAfter, survivingUnresolved, deletedCheck] = await t.run(async ctx => ([
      await ctx.db.query('phaseGSearchReservations').withIndex('by_userId', q => q.eq('userId', userId)).collect(),
      await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique(),
      await ctx.db.get(periodId),
      await ctx.db.get(windowId),
      await Promise.all(unresolvedIds.map(id => ctx.db.get(id))),
      await Promise.all(deletedIds.map(id => ctx.db.get(id))),
    ]))

    expect(remainingOwnerRows).toHaveLength(0)
    expect(remainingUser).toBeNull()
    expect(deletedCheck.every(row => row === null)).toBe(true)

    // All 4 unresolved holds (2 dispatched + 2 ambiguous_hold) survived anonymized with zero owner/scope/request links!
    for (const row of survivingUnresolved) {
      expect(row).not.toBeNull()
      expect(row?.userId).toBe('__learn_phase_g_deleted_owner__')
      expect(row?.learningVoidId).toBeUndefined()
      expect(row?.blueprintRevisionId).toBeUndefined()
      expect(row?.voidScopeKey).toBeUndefined()
      expect(row?.idempotencyKeyHash).toBeUndefined()
      expect(row?.requestFingerprint).toBeUndefined()
      expect(row?.queryDigest).toBeUndefined()
      expect(row?.ownerDeletedAt).toBeTypeOf('number')
      expect(row?.heldMicroUsd).toBe(4_000)
    }

    // Aggregate holds: 4 undispatched released (-16,000), 4 unresolved preserved (+16,000), 4 consumed preserved (+16,000)!
    expect(periodAfter).toMatchObject({
      reservedMicroUsd: 4 * 4_000,
      consumedMicroUsd: 4 * 4_000,
      unresolvedHoldCount: 2,
    })
    expect(windowAfter).toMatchObject({
      reservedRequests: 4,
      consumedRequests: 4,
      reservedMicroUsd: 4 * 4_000,
      consumedMicroUsd: 4 * 4_000,
      unresolvedHoldCount: 2,
    })

    // Anonymized holds remain reconcilable after full account deletion completes!
    const reconciled = await t.mutation(internal.learnPhaseGSearch.reconcileAmbiguousHold, {
      reservationId: unresolvedIds[3]!,
      reconciliationIdempotencyKey: 'e2e-post-delete-reconcile',
      billingEvidenceId: 'exa-stmt-e2e-post-delete-1',
      provider: 'web_exa_lite',
      providerAccountKey: 'default',
      providerWindowKey: '2026-12',
      productMonthKey: '2026-12',
      confirmedChargeMicroUsd: 4_000,
      evidenceSource: 'exa_monthly_statement',
      observedIntervalStartAt: now + 11,
      observedIntervalEndAt: now + 11,
      nowMs: now + 50_000,
    }) as Record<string, unknown>
    expect(reconciled).toMatchObject({ kind: 'reconciled', status: 'settled_charged', settledMicroUsd: 4_000 })
  })

  test('M3: account deletion off-mode cost is strictly <= 1 compact index range for owners with only hasPhaseGSearchRecords, and drains folderless work only when hasPhaseGFolderlessRecords === true', async () => {
    const t = withOrdinaryTeachingSources(convexTest(schema, modules))
    const now = Date.UTC(2026, 11, 9, 12, 0, 0)
    const searchOnlyUser = 'https://auth.example.com|m3-search-only-owner'
    const folderlessUser = 'https://auth.example.com|m3-folderless-owner'

    await t.run(async (ctx) => {
      // 1. Search-only owner (hasPhaseGSearchRecords: true, hasPhaseGFolderlessRecords unset)
      await ctx.db.insert('users', {
        tokenIdentifier: searchOnlyUser,
        name: 'Search Only Owner',
        hasPhaseGSearchRecords: true,
      })
      await ctx.db.insert('accountDeletionJobs', {
        userId: searchOnlyUser,
        status: 'active',
        phase: 'user',
        startedAt: now,
        updatedAt: now,
      })

      // 2. Folderless owner (hasPhaseGFolderlessRecords: true, hasPhaseGSearchRecords unset)
      await ctx.db.insert('users', {
        tokenIdentifier: folderlessUser,
        name: 'Folderless Owner',
        hasPhaseGFolderlessRecords: true,
      })
      const fvId = await ctx.db.insert('phaseGFolderlessVoids', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: folderlessUser,
        title: 'Folderless Delete Topic',
        familiarity: 'First time seeing this',
        focus: 'Cleanup check',
        stage: 'empty',
        status: 'active',
        revision: 1,
        intentRevision: 1,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('phaseGFolderlessSources', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: folderlessUser,
        folderlessVoidId: fvId,
        sourceKey: 'src-m3',
        publicSourceId: 'cand:0011223344556677',
        tier: 'T1',
        originalTier: 'T1',
        title: 'Folderless Source',
        displayHost: 'example.org',
        publicLocator: 'https://example.org/m3',
        canonicalUrl: 'https://example.org/m3',
        attribution: 'Example',
        rightsStatus: 'permitted',
        verifiedContentHash: 'h-m3',
        verifiedContentType: 'text/html',
        verifiedExcerpt: 'Excerpt',
        hasEntailmentVerifiedT0Block: false,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('accountDeletionJobs', {
        userId: folderlessUser,
        status: 'active',
        phase: 'user',
        startedAt: now,
        updatedAt: now,
      })
    })

    // Measure exact transaction metrics of user-phase batch for searchOnlyUser vs ordinary owner without flags!
    const ordinaryUser = 'https://auth.example.com|m3-ordinary-owner'
    await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: ordinaryUser, name: 'Ordinary Owner' })
      await ctx.db.insert('accountDeletionJobs', {
        userId: ordinaryUser,
        status: 'active',
        phase: 'user',
        startedAt: now,
        updatedAt: now,
      })
    })

    const [ordinaryMetrics, searchOnlyMetrics] = await Promise.all([
      t.mutation(async (ctx) => {
        await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId: ordinaryUser })
        return (await ctx.meta.getTransactionMetrics()).databaseQueries.used
      }),
      t.mutation(async (ctx) => {
        await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId: searchOnlyUser })
        return (await ctx.meta.getTransactionMetrics()).databaseQueries.used
      }),
    ])
    // Search-only owner adds AT MOST 1 index range over ordinary owner (never queries phaseGFolderlessVoids/Sources)!
    expect(searchOnlyMetrics - ordinaryMetrics).toBeLessThanOrEqual(1)

    // Folderless owner drains both phaseGFolderlessSources & phaseGFolderlessVoids even in default-off mode (rollback safety)!
    for (let i = 0; i < 6; i++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId: folderlessUser })
      if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: folderlessUser })
    }
    const remainingFolderless = await t.run(async ctx => ({
      voids: await ctx.db.query('phaseGFolderlessVoids').withIndex('by_userId', q => q.eq('userId', folderlessUser)).collect(),
      sources: await ctx.db.query('phaseGFolderlessSources').withIndex('by_userId', q => q.eq('userId', folderlessUser)).collect(),
    }))
    expect(remainingFolderless).toEqual({ voids: [], sources: [] })
  })

  test('#866 account deletion purges phaseGSnapshotRightsKeys for Phase G-tracked snapshots even when Phase G is off', async () => {
    const t = convexTest(schema, modules)
    const userId = 'https://auth.example.com|rights-keys-del-owner'
    const now = Date.now()
    const rightsKeyId = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Rights Keys Owner' })
      const folderId = await ctx.db.insert('folders', { userId, name: 'Folder', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId, learningVoidId, origin: 'user_url', externalKey: 'rights-key-ext',
        canonicalUrl: 'https://example.org/tracked-doc',
      })
      const snapshotId = await ctx.db.insert('learnSourceSnapshots', {
        userId, learningVoidId, sourceIdentityId: identityId, revision: 1, recordRevision: 1,
        status: 'fetched', effectiveStatus: 'fetched', rightsStatus: 'permitted',
        publicRightsKey: 'repr:sha256:tracked-doc', publicRightsRevision: 0, createdAt: now,
      })
      const rkId = await ctx.db.insert('phaseGSnapshotRightsKeys', {
        userId, sourceSnapshotId: snapshotId, rightsKey: 'repr:sha256:tracked-doc',
        rightsStatus: 'permitted', createdAt: now,
      })
      await ctx.db.insert('accountDeletionJobs', {
        userId, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now,
      })
      return rkId
    })
    for (let i = 0; i < 12; i++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
      if (!state || state.phase === 'waitingExternal' || state.phase === 'complete') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    }
    expect(await t.run(ctx => ctx.db.get(rightsKeyId))).toBeNull()
    expect(await t.run(ctx => ctx.db.query('phaseGSnapshotRightsKeys').withIndex('by_userId', q => q.eq('userId', userId)).collect())).toEqual([])
  })

  test('#866 R3b: account deletion issues 0 phaseGSnapshotRightsKeys queries for 8 publicRightsKey=local or denied snapshots while still deleting real web snapshot rights keys', async () => {
    const t = convexTest(schema, modules)
    const now = Date.now()
    const seedOwnerWithEightSnapshots = async (
      userId: string,
      marker?: { publicRightsKey: 'local' | 'denied', rightsKeysIndexed?: true },
    ) => {
      await t.run(async (ctx) => {
        await ctx.db.insert('users', { tokenIdentifier: userId, name: userId })
        const folderId = await ctx.db.insert('folders', { userId, name: 'Folder', documentCount: 0 })
        const learningVoidId = await ctx.db.insert('learningVoids', {
          userId, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now,
        })
        for (let i = 0; i < 8; i++) {
          const identityId = await ctx.db.insert('learnSourceIdentities', {
            userId, learningVoidId, origin: 'folder_document', externalKey: `local-ext-${i}`,
          })
          await ctx.db.insert('learnSourceSnapshots', {
            userId, learningVoidId, sourceIdentityId: identityId, revision: 1, recordRevision: 1,
            status: 'fetched', effectiveStatus: 'fetched', rightsStatus: 'permitted',
            ...(marker ?? {}),
            createdAt: now + i,
          })
        }
        await ctx.db.insert('accountDeletionJobs', {
          userId, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now,
        })
      })
    }

    const baseUser = 'https://auth.example.com|r3b-base-8'
    const localUser = 'https://auth.example.com|r3b-local-8'
    const deniedUser = 'https://auth.example.com|r3b-denied-8'
    await seedOwnerWithEightSnapshots(baseUser)
    await seedOwnerWithEightSnapshots(localUser, { publicRightsKey: 'local', rightsKeysIndexed: true })
    await seedOwnerWithEightSnapshots(deniedUser, { publicRightsKey: 'denied' })

    const measureLearnV2Drain = async (userId: string) => {
      let totalQueries = 0
      let totalRowsRead = 0
      let totalWrites = 0
      for (let i = 0; i < 20; i++) {
        const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
        if (!state || state.phase !== 'learnV2') break
        const metrics = await t.mutation(async (ctx) => {
          await ctx.runMutation(internal.accountDeletion.runDeletionBatch, { userId })
          const m = await ctx.meta.getTransactionMetrics()
          return {
            queries: m.databaseQueries.used,
            rowsRead: m.documentsRead.used,
            writes: m.documentsWritten.used,
          }
        })
        totalQueries += metrics.queries
        totalRowsRead += metrics.rowsRead
        totalWrites += metrics.writes
      }
      return { totalQueries, totalRowsRead, totalWrites }
    }

    const [baseMetrics, localMetrics, deniedMetrics] = await Promise.all([
      measureLearnV2Drain(baseUser),
      measureLearnV2Drain(localUser),
      measureLearnV2Drain(deniedUser),
    ])
    expect(localMetrics.totalQueries).toBe(baseMetrics.totalQueries)
    expect(localMetrics.totalRowsRead).toBe(baseMetrics.totalRowsRead)
    expect(localMetrics.totalWrites).toBe(baseMetrics.totalWrites)
    expect(deniedMetrics.totalQueries).toBe(baseMetrics.totalQueries)
    expect(deniedMetrics.totalRowsRead).toBe(baseMetrics.totalRowsRead)
    expect(deniedMetrics.totalWrites).toBe(baseMetrics.totalWrites)

    // Meanwhile, a web snapshot with real phaseGSnapshotRightsKeys still deletes all child rows cleanly.
    const webUser = 'https://auth.example.com|r3b-web-tracked'
    const webKeyIds = await t.run(async (ctx) => {
      await ctx.db.insert('users', { tokenIdentifier: webUser, name: 'Web Tracked' })
      const folderId = await ctx.db.insert('folders', { userId: webUser, name: 'Folder', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId: webUser, folderId, title: 'Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now,
      })
      const identityId = await ctx.db.insert('learnSourceIdentities', {
        userId: webUser, learningVoidId, origin: 'user_url', externalKey: 'web-ext',
        canonicalUrl: 'https://r3b.example.org/doc',
      })
      const snapId = await ctx.db.insert('learnSourceSnapshots', {
        userId: webUser, learningVoidId, sourceIdentityId: identityId, revision: 1, recordRevision: 1,
        status: 'fetched', effectiveStatus: 'fetched', rightsStatus: 'permitted',
        publicRightsKey: 'repr:sha256:r3b-web-doc', publicRightsRevision: 0, rightsKeysIndexed: true,
        createdAt: now,
      })
      const k1 = await ctx.db.insert('phaseGSnapshotRightsKeys', {
        userId: webUser, sourceSnapshotId: snapId, rightsKey: 'repr:sha256:r3b-web-doc',
        rightsStatus: 'permitted', createdAt: now,
      })
      const k2 = await ctx.db.insert('phaseGSnapshotRightsKeys', {
        userId: webUser, sourceSnapshotId: snapId, rightsKey: 'sha256:r3b-web-path',
        rightsStatus: 'permitted', createdAt: now,
      })
      await ctx.db.insert('accountDeletionJobs', {
        userId: webUser, status: 'active', phase: 'learnV2', startedAt: now, updatedAt: now,
      })
      return [k1, k2]
    })
    await measureLearnV2Drain(webUser)
    expect(await t.run(async ctx => Promise.all(webKeyIds.map(id => ctx.db.get(id))))).toEqual([null, null])
  })
})
