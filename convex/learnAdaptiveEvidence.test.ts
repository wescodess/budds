/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const ownerId = 'https://auth.example.com|adaptive-evidence-owner'
const otherId = 'https://auth.example.com|adaptive-evidence-other'
const originalLearnV2Flag = process.env.LEARN_V2_ENABLED

beforeAll(() => { process.env.LEARN_V2_ENABLED = 'true' })
afterAll(() => { if (originalLearnV2Flag === undefined) delete process.env.LEARN_V2_ENABLED; else process.env.LEARN_V2_ENABLED = originalLearnV2Flag })

async function fixture() {
  const t = convexTest(schema, modules)
  const ids = await t.run(async (ctx) => {
    const now = 1_800_000_000_000
    const ownerUserId = await ctx.db.insert('users', {
      tokenIdentifier: ownerId,
      name: ownerId,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
    })
    await ctx.db.insert('users', {
      tokenIdentifier: otherId,
      name: otherId,
      learnV2Entitlement: { enabled: true, updatedAt: now },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: now },
    })
    const folderId = await ctx.db.insert('folders', { userId: ownerId, name: 'Evidence sources', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId: ownerId, folderId, title: 'Photosynthesis', status: 'active', revision: 4, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId: ownerId, blueprintId, learningVoidId, revision: 2, recordRevision: 5, status: 'accepted', createdAt: now, updatedAt: now })
    await ctx.db.patch(learningVoidId, { activeBlueprintRevisionId: blueprintRevisionId })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId: ownerId, blueprintRevisionId, order: 0, title: 'Explain photosynthesis' })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId: ownerId, learningVoidId, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { userId: ownerId, studyPlanId, learningVoidId, revision: 1, status: 'active', blueprintRevisionId, blueprintRecordRevision: 5, createdAt: now })
    const studySessionId = await ctx.db.insert('studySessions', { userId: ownerId, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
    const sessionContentId = await ctx.db.insert('sessionContent', { userId: ownerId, studySessionId, studyPlanRevisionId, blueprintRevisionId, objectiveId, revision: 2, status: 'published', inputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1', createdAt: now, publishedAt: now })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId, origin: 'user_url', externalKey: 'source-1', canonicalUrl: 'https://private.example/source', privateLocator: 'https://private.example/source' })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ownerId, sourceIdentityId, learningVoidId, blueprintRevisionId, revision: 3, recordRevision: 7, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://private.example/source', contentHash: 'a'.repeat(64), createdAt: now })
    await ctx.db.patch(sessionContentId, { publicSourceAuditStatus: 'web_tracked', publicSourceSnapshotIds: [sourceSnapshotId] })
    const sourceExcerptId = await ctx.db.insert('learnSourceExcerpts', { userId: ownerId, sourceSnapshotId, locator: 'page:1', privateLocator: 'r2://private-excerpt', excerpt: 'Protected source passage.', rightsStatus: 'permitted' })
    const claimId = await ctx.db.insert('sessionContentClaims', { userId: ownerId, sessionContentId, order: 0, claim: 'Plants convert light energy.', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95 })
    const supportId = await ctx.db.insert('learnClaimSupports', { userId: ownerId, sessionContentClaimId: claimId, sourceExcerptId, sourceSnapshotId, entailment: 'entailed', verifierVersion: 'learn-v2.entailment.v2', confidence: 0.95, conflictStatus: 'clear', evidenceStatus: 'evidence_available' })
    const threadId = await ctx.db.insert('learningThreads', { userId: ownerId, originalNeed: 'Understand photosynthesis.', intent: 'understand', availableTime: '25', authorityKind: 'v2_mission', learningVoidId, sourceScope: { kind: 'folder', sourceId: String(folderId) }, evidenceState: 'ready', lifecycle: 'active', revision: 2, createdAt: now, updatedAt: now })
    const activityId = await ctx.db.insert('learningThreadActivities', {
      userId: ownerId,
      threadId,
      activityId: 'activity-evidence-1',
      boundaryOrdinal: 1,
      planRevision: 1,
      activityClass: 'factual',
      status: 'started',
      planVersion: 'learn-adaptive.activity-plan.v1',
      replayVersion: 'learn-adaptive.activity-replay.v1',
      contractVersion: 'learn-adaptive.activity-contract.v1',
      rendererVersion: 'learn-adaptive.renderer.v1',
      validationVersion: 'learn-adaptive.primitive-validation.v1',
      sequenceValidationVersion: 'learn-adaptive.primitive-sequence-validation.v1',
      fallbackVersion: 'learn-adaptive.text-card-fallback.v1',
      intent: 'understand',
      objectiveId,
      purpose: 'Explain accepted evidence.',
      reasonCode: 'accepted_evidence_explanation',
      primitivePlan: [{ contractVersion: 'learn-adaptive.activity-contract.v1', rendererVersion: 'learn-adaptive.renderer.v1', type: 'cited_explanation', action: 'continue', props: { heading: 'Photosynthesis', explanation: 'Plants convert light energy.', sourceRefs: [String(sourceSnapshotId)] }, testId: 'learn-primitive-cited-explanation' }],
      requiredAction: { kind: 'continue', label: 'Continue' },
      evaluationContract: { version: 'learn-adaptive.evaluation.v1', kind: 'acknowledgement', responseFormat: 'none', passingScorePercent: null },
      fallback: { version: 'learn-adaptive.text-card-fallback.v1', kind: 'text_card', title: 'Photosynthesis', body: 'Plants convert light energy.', primaryAction: { type: 'continue_safe', label: 'Continue' }, testId: 'learn-activity-fallback' },
      accessibilityMetadata: { heading: 'Photosynthesis', instructions: 'Read and continue.', focusTargetTestId: 'learn-primitive-cited-explanation', liveRegionMode: 'polite' },
      learningVoidId,
      blueprintRevisionId,
      sessionContentId,
      evidenceReferences: [{ claimId, supportId, sourceSnapshotId, sourceSnapshotRevision: 3, sourceRecordRevision: 7, sourceEffectiveStatus: 'user_accepted', verifierVersion: 'learn-v2.entailment.v2', integrityState: 'accepted' }],
      generationInputs: { sessionContentRevision: 2, sessionContentInputDigest: `sha256:${'a'.repeat(64)}`, generatorVersion: 'learn-v2.session-content.v1' },
      decisionInputs: { intentRevision: 1, routerVersion: 'learn-adaptive.router.v1', availableTime: '25', sourceState: 'ready', sourceInputs: [{ sourceSnapshotId: String(sourceSnapshotId), effectiveStatus: 'user_accepted', recordRevision: 7 }], priorActivityId: null, priorAttemptId: null, priorOutcome: null, assistance: 'none', confidence: null },
      replacesActivityId: null,
      canonicalInputSnapshot: '{}',
      inputDigest: `sha256:${'b'.repeat(64)}`,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.patch(threadId, { currentActivityId: activityId })
    await ctx.db.insert('learnActivityEvidenceLinks', { userId: ownerId, threadId, activityId, sourceSnapshotId, boundaryOrdinal: 1, createdAt: now })
    return { ownerUserId, folderId, learningVoidId, threadId, activityId, objectiveId, blueprintRevisionId, sessionContentId, sourceIdentityId, sourceSnapshotId, sourceExcerptId, claimId, supportId }
  })
  return { t, ids }
}

async function project(t: Awaited<ReturnType<typeof fixture>>['t']) {
  return await t.withIdentity({ tokenIdentifier: ownerId }).query(
    internal.learnAdaptiveEvidence.getActivityEvidence,
    { activityId: 'activity-evidence-1' },
  )
}

describe('Adaptive activity evidence projection', () => {
  test('public drawer read is bound to the owned thread and returns only safe projected fields', async () => {
    const { t, ids } = await fixture()
    const owner = t.withIdentity({ tokenIdentifier: ownerId })
    const other = t.withIdentity({ tokenIdentifier: otherId })
    const input = { threadId: ids.threadId, activityId: 'activity-evidence-1' }
    await expect(t.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, input)).rejects.toThrow('Adaptive Learn access denied')
    expect(await other.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, input)).toBeNull()
    expect(await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, { ...input, activityId: 'missing' })).toBeNull()
    const result = await owner.query(api.learnAdaptiveEvidence.getThreadActivityEvidence, input)
    expect(ids.ownerUserId).not.toBe(ownerId)
    expect(result).toMatchObject({ ownerId: ids.ownerUserId, threadId: ids.threadId, kind: 'factual', eligibility: 'eligible', integrityState: 'accepted', claims: [{ source: { origin: 'user_url', locator: 'page:1', sourceSnapshotRevision: 3 } }] })
    expect(JSON.stringify(result)).not.toMatch(/private|Protected source passage|r2:\/\//)
  })

  test('public drawer read cannot present retained accepted snapshots as eligible after the selected source is deleted', async () => {
    const { t, ids } = await fixture()
    await t.run(ctx => ctx.db.delete(ids.folderId))
    const result = await t.withIdentity({ tokenIdentifier: ownerId }).query(api.learnAdaptiveEvidence.getThreadActivityEvidence, { threadId: ids.threadId, activityId: 'activity-evidence-1' })
    expect(result).toMatchObject({ kind: 'factual', eligibility: 'blocked', integrityState: 'unavailable',
      claims: [] })
  })

  test.each(['deleted_folder', 'non_owned_document'] as const)('historical public evidence stays read-only but redacts support after %s source loss', async sourceLoss => {
    const { t, ids } = await fixture()
    await t.run(async ctx => {
      await ctx.db.patch(ids.activityId, { status: 'replaced' })
      await ctx.db.patch(ids.threadId, { currentActivityId: undefined })
      if (sourceLoss === 'deleted_folder') await ctx.db.delete(ids.folderId)
      else {
        const documentId = await ctx.db.insert('documents', { userId: ownerId, folderId: ids.folderId, filename: 'Photosynthesis.pdf', status: 'success', fileSize: 10 })
        await ctx.db.patch(ids.threadId, { sourceScope: { kind: 'document', sourceId: String(documentId) } })
        await ctx.db.patch(documentId, { userId: otherId })
      }
    })
    const result = await t.withIdentity({ tokenIdentifier: ownerId }).query(api.learnAdaptiveEvidence.getThreadActivityEvidence, { threadId: ids.threadId, activityId: 'activity-evidence-1' })
    expect(result).toMatchObject({ ownerId: ids.ownerUserId, threadId: ids.threadId, eligibility: 'historical', readOnly: true, integrityState: 'unavailable',
      claims: sourceLoss === 'deleted_folder' ? [] : [{ integrityState: 'unavailable', claimStatus: 'unknown', claimText: null, source: { locator: null } }] })
  })
  test('projects source purge into exactly-once bounded invalidation and gap events', async () => {
    const { t, ids } = await fixture()
    await t.run(ctx => ctx.db.patch(ids.threadId, { unresolvedPoint: 'Need to check the core explanation.' }))
    for (let batch = 0; batch < 8; batch++) {
      const result = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: ownerId, sourceIdentityId: ids.sourceIdentityId })
      if (!result.pending) break
    }
    const state = await t.run(async ctx => ({
      activity: await ctx.db.get(ids.activityId),
      thread: await ctx.db.get(ids.threadId),
      links: await ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId_and_activityId', q => q.eq('userId', ownerId).eq('activityId', ids.activityId)).collect(),
      events: await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', ownerId).eq('threadId', ids.threadId)).collect(),
    }))
    expect(state.activity).toMatchObject({ status: 'blocked' })
    expect(state.thread).toMatchObject({ evidenceState: 'invalidated' })
    expect(state.thread).toMatchObject({ unresolvedPoint: 'Need to check the core explanation.',
      nextAction: { kind: 'recover', reasonCode: 'source_invalidated' } })
    expect(state.links).toEqual([expect.objectContaining({ invalidatedAt: expect.any(Number) })])
    expect(state.events.map(event => event.eventType)).toEqual(['evidence_invalidation', 'evidence_gap'])
    expect(JSON.stringify(state.events)).not.toMatch(/private|locator|excerpt/i)
    await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: ownerId, sourceIdentityId: ids.sourceIdentityId })
    expect(await t.run(ctx => ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', ownerId).eq('threadId', ids.threadId)).collect())).toHaveLength(2)
  })

  test('drains two source links with distinct reasons without dedupe conflicts', async () => {
    const { t, ids } = await fixture()
    const second = await t.run(async (ctx) => {
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { userId: ownerId, learningVoidId: ids.learningVoidId, origin: 'user_url', externalKey: 'source-2', canonicalUrl: 'https://private.example/source-2' })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { userId: ownerId, sourceIdentityId, learningVoidId: ids.learningVoidId, blueprintRevisionId: ids.blueprintRevisionId, revision: 1, recordRevision: 1, status: 'user_accepted', effectiveStatus: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', privateLocator: 'https://private.example/source-2', contentHash: 'b'.repeat(64), createdAt: 1 })
      await ctx.db.insert('learnActivityEvidenceLinks', { userId: ownerId, threadId: ids.threadId, activityId: ids.activityId, sourceSnapshotId, boundaryOrdinal: 1, createdAt: 1 })
      return { sourceIdentityId }
    })
    for (const input of [
      { sourceIdentityId: ids.sourceIdentityId, reason: 'access_lost' as const },
      { sourceIdentityId: second.sourceIdentityId, reason: 'policy_denied' as const },
    ]) {
      for (let batch = 0; batch < 8; batch++) {
        const result = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, { userId: ownerId, ...input })
        if (!result.pending) break
      }
      if (input.sourceIdentityId === ids.sourceIdentityId) {
        await t.run(async (ctx) => {
          await ctx.db.patch(ids.activityId, { status: 'ended' })
          await ctx.db.patch(ids.threadId, { currentActivityId: undefined })
        })
      }
    }
    const state = await t.run(async ctx => ({
      links: await ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId_and_activityId', q => q.eq('userId', ownerId).eq('activityId', ids.activityId)).collect(),
      events: await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', ownerId).eq('threadId', ids.threadId)).collect(),
    }))
    expect(state.links).toHaveLength(2)
    expect(state.links.every(link => link.invalidatedAt !== undefined)).toBe(true)
    expect(state.events.map(event => [event.eventType, event.reasonCode, event.outcomeCode])).toEqual([
      ['evidence_invalidation', 'access_lost', 'blocked'],
      ['evidence_gap', 'required_support_unavailable', 'blocked'],
      ['evidence_invalidation', 'policy_denied', 'historical'],
      ['evidence_gap', 'required_support_unavailable', 'historical'],
    ])
  })

  test('projects invalidation before folder deletion removes the evidence graph', async () => {
    const { t, ids } = await fixture()
    for (let batch = 0; batch < 32; batch++) {
      await t.mutation(internal.learnV2Retention.deleteFolderFoundation, { userId: ownerId, folderId: ids.folderId })
      const link = await t.run(ctx => ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId_and_activityId', q => q.eq('userId', ownerId).eq('activityId', ids.activityId)).first())
      if (link?.invalidatedAt !== undefined) break
    }
    const state = await t.run(async ctx => ({
      activity: await ctx.db.get(ids.activityId),
      thread: await ctx.db.get(ids.threadId),
      link: await ctx.db.query('learnActivityEvidenceLinks').withIndex('by_userId_and_activityId', q => q.eq('userId', ownerId).eq('activityId', ids.activityId)).first(),
      events: await ctx.db.query('learnActivityEvents').withIndex('by_userId_and_threadId_and_occurredAt', q => q.eq('userId', ownerId).eq('threadId', ids.threadId)).collect(),
    }))
    expect(state.activity).toMatchObject({ status: 'blocked' })
    expect(state.thread).toMatchObject({ evidenceState: 'invalidated' })
    expect(state.link).toMatchObject({ invalidatedAt: expect.any(Number) })
    expect(state.events.map(event => event.eventType)).toEqual(['evidence_invalidation', 'evidence_gap'])
  })

  test('returns an authenticated accepted projection with conservative claim status and permitted source data', async () => {
    const { t } = await fixture()

    await expect(t.query(internal.learnAdaptiveEvidence.getActivityEvidence, { activityId: 'activity-evidence-1' }))
      .rejects.toThrow('Adaptive Learn access denied')
    expect(await t.withIdentity({ tokenIdentifier: otherId }).query(internal.learnAdaptiveEvidence.getActivityEvidence, { activityId: 'activity-evidence-1' }))
      .toBeNull()

    const result = await project(t)
    expect(result).toEqual({
      kind: 'factual',
      activityId: 'activity-evidence-1',
      eligibility: 'eligible',
      readOnly: false,
      integrityState: 'accepted',
      claims: [{
        claimId: expect.any(String),
        claimText: 'Plants convert light energy.',
        claimStatus: 'unknown',
        integrityState: 'accepted',
        source: { origin: 'user_url', locator: 'page:1', sourceSnapshotId: expect.any(String), sourceSnapshotRevision: 3, sourceRecordRevision: 7 },
      }],
    })
    expect(JSON.stringify(result)).not.toContain('private')
    expect(JSON.stringify(result)).not.toContain('Protected source passage')
  })

  test.each([
    'insufficient',
    'conflicting',
    'stale',
    'deleted',
    'unavailable',
  ] as const)('blocks current factual eligibility when evidence is %s', async (integrityState) => {
    const { t, ids } = await fixture()
    await t.run(async (ctx) => {
      if (integrityState === 'insufficient') await ctx.db.patch(ids.supportId, { entailment: 'not_evaluated' })
      else if (integrityState === 'conflicting') await ctx.db.patch(ids.supportId, { conflictStatus: 'unresolved' })
      else if (integrityState === 'stale') await ctx.db.patch(ids.sourceSnapshotId, { recordRevision: 8 })
      else if (integrityState === 'deleted') await ctx.db.patch(ids.sourceExcerptId, { locator: 'source-unavailable', privateLocator: undefined, excerpt: undefined, evidencePurgedAt: 123 })
      else await ctx.db.patch(ids.supportId, { evidenceStatus: 'evidence_unavailable' })
    })

    expect(await project(t)).toMatchObject({
      eligibility: 'blocked',
      readOnly: false,
      integrityState,
      claims: integrityState === 'unavailable' ? [] : [{ claimStatus: 'unknown', integrityState }],
    })
  })

  test('keeps historical attempt and activity rows unchanged after source purge', async () => {
    const { t, ids } = await fixture()
    const before = await t.run(async (ctx) => {
      const attemptId = await ctx.db.insert('masteryAttempts', { userId: ownerId, blueprintRevisionId: ids.blueprintRevisionId, objectiveId: ids.objectiveId, sessionContentId: ids.sessionContentId, attemptedAt: 100, idempotencyKey: 'historical-attempt', serverScorePercent: 90, result: 'pass' })
      await ctx.db.patch(ids.activityId, { status: 'replaced' })
      await ctx.db.patch(ids.threadId, { currentActivityId: undefined })
      await ctx.db.patch(ids.sourceIdentityId, { privateLocator: undefined, tombstonedAt: 123 })
      await ctx.db.patch(ids.sourceSnapshotId, { effectiveStatus: 'unavailable', privateLocator: undefined, evidencePurgedAt: 123 })
      await ctx.db.patch(ids.sourceExcerptId, { locator: 'source-unavailable', privateLocator: undefined, excerpt: undefined, evidencePurgedAt: 123 })
      await ctx.db.patch(ids.supportId, { evidenceStatus: 'evidence_unavailable' })
      return { attemptId, attempt: await ctx.db.get(attemptId), activity: await ctx.db.get(ids.activityId) }
    })

    expect(await project(t)).toMatchObject({
      eligibility: 'historical',
      readOnly: true,
      integrityState: 'unavailable',
      claims: [],
    })
    expect(await t.run(ctx => ctx.db.get(before.attemptId))).toEqual(before.attempt)
    expect(await t.run(ctx => ctx.db.get(ids.activityId))).toEqual(before.activity)
  })
})

vi.mock('../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})
