import { createHash } from 'node:crypto'
import { api, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../../../shared/adaptive-v2-pilot-policy'
import { LEARN_V2_MASTERY_SCORER_VERSION } from '../../../../shared/learn-v2-mastery'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { learner, missingId, ordinaryCanvasGraph, ordinaryUser, userId } from './ps-fixtures'

async function entitledAdaptiveCanvas(t: Backend) {
  await ordinaryUser(t, learner)
  await t.run(async ctx => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!user) throw new Error('Ordinary user missing')
    await ctx.db.patch(user._id, {
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    })
  })
  return await ordinaryCanvasGraph(t, userId)
}

async function attachedAdaptiveCanvas(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  const attached = await t.withIdentity(learner).mutation(api.learnAdaptiveCanvas.attachReadySession, {
    studySessionId: graph.studySessionId,
    expectedSessionRevision: 2,
    idempotencyKey: 'parity_attach_canvas_01',
  })
  if (attached.kind !== 'attached') throw new Error('Expected ordinary Canvas attachment')
  return { ...graph, threadId: attached.threadId, activityId: attached.activityId }
}

async function startedAdaptiveCanvas(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  await t.withIdentity(learner).mutation(api.learnV2SessionContent.startStudySession, {
    studySessionId: attached.studySessionId,
    expectedSessionRevision: 2,
    expectedContentRevision: 1,
    idempotencyKey: 'parity_start_canvas_01',
  })
  return attached
}

async function seedLegacyObjectiveRetention(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  await t.run(async ctx => {
    await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: graph.blueprintRevisionId,
      objectiveId: graph.objectiveId,
      studySessionId: graph.studySessionId,
      sessionContentId: graph.sessionContentId,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      attemptedAt: CLOCK - 60_000,
      idempotencyKey: 'parity_legacy_attempt_01',
      response: 'Gravity pulls the apple toward Earth.',
      sourceSnapshotIdsJson: JSON.stringify([graph.sourceSnapshotId]),
      masteryStateAfter: 'learning',
    })
  })
  return {
    args: {
      userId,
      sourceSnapshotId: graph.sourceSnapshotId,
      objectiveId: graph.objectiveId,
    },
  } satisfies Input
}

async function seedLegacySourceRetention(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  return {
    args: {
      userId,
      sourceSnapshotId: graph.sourceSnapshotId,
    },
  } satisfies Input
}

async function seedContentCopiesRetention(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  return {
    args: {
      userId,
      sessionContentId: graph.sessionContentId,
    },
  } satisfies Input
}

async function seedScopedActivityRetention(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  return {
    args: {
      userId,
      source: { kind: 'folder', id: attached.folderId },
      threadId: attached.threadId,
    },
  } satisfies Input
}

async function seedAdaptiveCopiesRetention(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  return {
    args: {
      userId,
      threadId: attached.threadId,
      activityId: attached.activityId,
      phase: 'receipts',
    },
  } satisfies Input
}

async function seedFolderFoundationRetention(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  return {
    args: {
      userId,
      folderId: graph.folderId,
    },
  } satisfies Input
}

async function seedSourceEvidenceRetention(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  return {
    args: {
      userId,
      sourceIdentityId: graph.sourceIdentityId,
      reason: 'source_deleted',
    },
  } satisfies Input
}

async function seedDetachV2CanvasHistory(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  await t.run(async ctx => {
    await ctx.db.patch(attached.threadId, { deletionStartedAt: CLOCK - 1_000 })
  })
  return {
    args: {
      userId,
      threadId: attached.threadId,
      table: 'learnAssessmentOpportunities',
    },
  } satisfies Input
}

async function seedThreadDeletionJob(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  const initiated = await t.withIdentity(learner).mutation(api.learnAdaptive.requestThreadDeletion, {
    threadId: attached.threadId,
  })
  return {
    args: {
      jobId: initiated.jobId,
    },
  } satisfies Input
}

async function seedExpiredMasteryScoringJob(t: Backend) {
  const graph = await entitledAdaptiveCanvas(t)
  await t.run(async ctx => {
    await ctx.db.insert('learnJobs', {
      userId,
      learningVoidId: graph.learningVoidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      studySessionId: graph.studySessionId,
      type: 'mastery_scoring',
      status: 'leased',
      revision: 1,
      idempotencyKey: 'parity_expired_mastery_job_01',
      leaseToken: 'parity-mastery-lease',
      leaseExpiresAt: CLOCK - 60_000,
      attempts: 1,
      createdAt: CLOCK - 120_000,
      updatedAt: CLOCK - 120_000,
    })
  })
  return { args: {} } satisfies Input
}

async function seedRecordedDocumentContribution(t: Backend) {
  const attached = await attachedAdaptiveCanvas(t)
  const documentId = await t.run(async ctx => await ctx.db.insert('documents', {
    userId,
    folderId: attached.folderId,
    filename: 'gravity-notes.txt',
    status: 'success',
    fileSize: 64,
  }))
  const inspected = await t.withIdentity(learner).query(api.learnAdaptive.inspectContributionSource, {
    source: { feature: 'documents', id: documentId },
  })
  if (inspected.status !== 'available' || !inspected.revision) {
    throw new Error('Expected ordinary contribution source to be available')
  }
  const recorded = await t.withIdentity(learner).mutation(api.learnAdaptive.recordContribution, {
    threadId: attached.threadId,
    source: { feature: 'documents', id: String(documentId), revision: inspected.revision },
    contributionKind: 'context',
    classification: 'synthesis',
    metadata: { role: 'background' },
    expectedRevision: 2,
    idempotencyKey: 'parity_seed_contrib_01',
  })
  if (recorded.kind !== 'recorded') throw new Error('Expected recorded contribution in fixture')
  return { ...attached, documentId, contributionId: recorded.contributionId, threadRevision: recorded.revision }
}

async function seedPurgeFolderDocumentSources(t: Backend): Promise<Input> {
  const { documentId } = await seedRecordedDocumentContribution(t)
  return { args: { userId, documentId } }
}

async function seedPurgeFolderManifestFolder(t: Backend): Promise<Input> {
  const graph = await entitledAdaptiveCanvas(t)
  await t.run(async ctx => {
    const manifestId = await ctx.db.insert('learnFolderSourceManifests', {
      userId,
      learningVoidId: graph.learningVoidId,
      blueprintRevisionId: graph.blueprintRevisionId,
      rootFolderId: graph.folderId,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 3,
      recordRevision: 1,
      status: 'frozen',
      coverage: 'complete',
      idempotencyKey: 'parity_manifest_01',
      requestFingerprint: `sha256:${'b'.repeat(64)}`,
      explicitDocumentIds: [],
      explicitDocumentCursor: 0,
      nextFolderOrder: 1,
      nextEntryOrder: 0,
      entryCount: 0,
      availableCount: 0,
      unavailableCount: 0,
      createdAt: CLOCK - 10_000,
      frozenAt: CLOCK - 5_000,
    })
    await ctx.db.insert('learnFolderSourceManifestFolders', {
      userId,
      manifestId,
      folderId: graph.folderId,
      name: 'Canvas sources',
      folderRevision: 'rev-1',
      depth: 0,
      order: 0,
      stage: 'complete',
      documentCount: 0,
    })
  })
  return { args: { userId, folderId: graph.folderId } }
}

async function seedSourceForReview(t: Backend, status: 'evaluated' | 'candidate', url = 'https://source.parity.invalid/review') {
  await ordinaryUser(t, learner)
  await t.run(async ctx => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!user) throw new Error('Ordinary user missing')
    await ctx.db.patch(user._id, { learnV2Entitlement: { enabled: true, updatedAt: CLOCK } })
  })
  return await t.run(async ctx => {
    const folderId = await ctx.db.insert('folders', { userId, name: 'Source review folder', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Review Sources',
      status: 'source_review',
      revision: 2,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: CLOCK })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId,
      learningVoidId,
      revision: 1,
      recordRevision: 1,
      status: 'source_review',
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'user_url',
      externalKey: 'parity-review-source-key',
      canonicalUrl: url,
      publicLocator: `${new URL(url).origin}/`,
      privateLocator: url,
    })
    const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', {
      userId,
      sourceIdentityId,
      learningVoidId,
      blueprintRevisionId,
      revision: 1,
      recordRevision: 1,
      status,
      effectiveStatus: status,
      publicLocator: `${new URL(url).origin}/`,
      privateLocator: url,
      ...(status === 'evaluated'
        ? { rightsStatus: 'permitted' as const, conflictStatus: 'clear' as const, fetchedAt: CLOCK - 5_000, evaluatedAt: CLOCK - 2_000 }
        : {}),
      createdAt: CLOCK - 10_000,
      updatedAt: CLOCK - 2_000,
    })
    if (status === 'evaluated') {
      await ctx.db.insert('learnSourceExcerpts', {
        userId,
        sourceSnapshotId,
        locator: `${new URL(url).origin}/`,
        excerpt: 'Gravity attracts masses proportional to their mass.',
        rightsStatus: 'permitted',
      })
    }
    return { folderId, learningVoidId, blueprintRevisionId, sourceIdentityId, sourceSnapshotId }
  })
}

const MASTERY_RESPONSE = 'Gravity pulls the apple toward Earth.'

async function seedBeginMasteryScoring(t: Backend): Promise<Input> {
  const started = await startedAdaptiveCanvas(t)
  return {
    args: {
      tokenIdentifier: userId,
      studySessionId: started.studySessionId,
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response: MASTERY_RESPONSE,
      confidence: 4,
      idempotencyKey: 'parity_begin_mastery_01',
    },
  }
}

async function seedLeasedMasteryScoringJob(t: Backend) {
  const started = await startedAdaptiveCanvas(t)
  const request = {
    tokenIdentifier: userId,
    studySessionId: started.studySessionId,
    expectedSessionRevision: 3,
    expectedContentRevision: 1,
    expectedPlanRecordRevision: 5,
    expectedBlueprintRecordRevision: 3,
    response: MASTERY_RESPONSE,
    confidence: 4,
    idempotencyKey: 'parity_mastery_job_01',
  }
  const acquired = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, request)
  if (acquired.kind !== 'acquired') throw new Error(`Expected mastery scoring job to acquire, got ${acquired.kind}`)
  return { started, request, jobId: acquired.jobId, leaseToken: acquired.leaseToken }
}

async function seedMarkMasteryScoringDispatched(t: Backend): Promise<Input> {
  const { jobId, leaseToken } = await seedLeasedMasteryScoringJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken } }
}

async function seedFinishMasteryScoringFailure(t: Backend): Promise<Input> {
  const { jobId, leaseToken } = await seedLeasedMasteryScoringJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, outcome: 'not_dispatched' } }
}

async function seedRecordMasteryAttempt(t: Backend): Promise<Input> {
  const { request, jobId, leaseToken } = await seedLeasedMasteryScoringJob(t)
  const input = await t.query(internal.learnV2Mastery.getMasteryScoringInput, request)
  if (input.kind !== 'score') throw new Error(`Expected mastery scoring input, got ${input.kind}`)
  await t.mutation(internal.learnV2Mastery.markMasteryScoringDispatched, {
    tokenIdentifier: userId,
    jobId,
    leaseToken,
  })
  return {
    args: {
      ...request,
      scoringJobId: jobId,
      scoringLeaseToken: leaseToken,
      providerResponseId: 'gen-mastery-parity-1',
      scoredSourceSnapshotIds: input.sourceSnapshotIds,
      scoredContentRevisionPins: input.contentRevisionPins,
      scorerVerdict: {
        scorerVersion: LEARN_V2_MASTERY_SCORER_VERSION,
        criterionResults: [{ key: 'accuracy', awarded: true }],
        misconceptionTags: [],
        verifierVersions: input.verifierVersions,
      },
    },
  }
}

async function seedAuthorizeMasteryScoringIo(t: Backend): Promise<Input> {
  const started = await startedAdaptiveCanvas(t)
  const manifestVersion = ADAPTIVE_V2_PILOT_MANIFEST.version
  const leaseToken = 'parity-authorize-io-lease'
  const jobId = await t.run(async ctx => {
    const activity = await ctx.db.query('learningThreadActivities')
      .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', started.activityId))
      .unique()
    if (!activity) throw new Error('Expected adaptive activity for authorizeMasteryScoringIo fixture')
    const id = await ctx.db.insert('learnJobs', {
      userId,
      learningVoidId: started.learningVoidId,
      blueprintRevisionId: started.blueprintRevisionId,
      studyPlanRevisionId: started.studyPlanRevisionId,
      studySessionId: started.studySessionId,
      adaptiveThreadId: started.threadId,
      adaptiveActivityId: activity._id,
      type: 'mastery_scoring',
      status: 'leased',
      revision: 1,
      idempotencyKey: 'parity_authorize_mastery_io_01',
      leaseToken,
      leaseExpiresAt: CLOCK + 60_000,
      providerPilotManifestVersion: manifestVersion,
      attempts: 0,
      createdAt: CLOCK,
      updatedAt: CLOCK,
    })
    await ctx.db.patch(activity._id, { status: 'scoring', scoringJobId: id, updatedAt: CLOCK })
    return id
  })
  return {
    args: {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      stage: 'provider_dispatch',
      adaptiveAdmission: {
        threadId: started.threadId,
        activityId: started.activityId,
        manifestVersion,
      },
    },
  }
}

export const adaptiveAndRetentionSetup = {
  async 'adaptive-record-contribution'(t) {
    const attached = await attachedAdaptiveCanvas(t)
    const documentId = await t.run(async ctx => await ctx.db.insert('documents', {
      userId,
      folderId: attached.folderId,
      filename: 'gravity-notes.txt',
      status: 'success',
      fileSize: 64,
    }))
    const inspected = await t.withIdentity(learner).query(api.learnAdaptive.inspectContributionSource, {
      source: { feature: 'documents', id: documentId },
    })
    if (inspected.status !== 'available' || !inspected.revision) {
      throw new Error('Expected ordinary contribution source to be available')
    }
    return {
      identity: learner,
      args: {
        threadId: attached.threadId,
        source: { feature: 'documents', id: String(documentId), revision: inspected.revision },
        contributionKind: 'context',
        classification: 'synthesis',
        metadata: { role: 'background' },
        expectedRevision: 2,
        idempotencyKey: 'parity_contribution_01',
      },
    }
  },
  async 'adaptive-list-resume-candidates'(t) {
    await attachedAdaptiveCanvas(t)
    return { identity: learner, args: {} }
  },
  async 'adaptive-list-thread-history'(t) {
    await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { cursor: null } }
  },
  async 'adaptive-request-thread-deletion'(t) {
    const attached = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  async 'adaptive-submit-response'(t) {
    const started = await startedAdaptiveCanvas(t)
    const response = 'Earth attracts the apple because gravity pulls masses together.'
    const idempotencyKey = 'parity_adaptive_submit_response_01'
    const requestFingerprint = `sha256:${createHash('sha256').update(JSON.stringify({
      command: 'submitMasteryAttempt',
      studySessionId: String(started.studySessionId),
      expectedSessionRevision: 3,
      expectedContentRevision: 1,
      expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3,
      response,
      confidence: 4,
    })).digest('hex')}`
    await t.run(async ctx => {
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', started.activityId))
        .unique()
      if (!activity) throw new Error('Expected adaptive activity for submitResponse fixture')
      const jobId = await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: started.learningVoidId,
        blueprintRevisionId: started.blueprintRevisionId,
        studyPlanRevisionId: started.studyPlanRevisionId,
        studySessionId: started.studySessionId,
        adaptiveThreadId: started.threadId,
        adaptiveActivityId: activity._id,
        type: 'mastery_scoring',
        status: 'running',
        revision: 1,
        idempotencyKey,
        requestFingerprint,
        leaseToken: 'parity-adaptive-submit-lease',
        leaseExpiresAt: CLOCK - 60_000,
        attempts: 1,
        createdAt: CLOCK - 120_000,
        updatedAt: CLOCK - 120_000,
      })
      await ctx.db.patch(activity._id, {
        status: 'scoring',
        scoringJobId: jobId,
        submittedResponse: response,
        submittedConfidence: 4,
        updatedAt: CLOCK - 60_000,
      })
    })
    return {
      identity: learner,
      args: {
        threadId: started.threadId,
        activityId: started.activityId,
        studySessionId: started.studySessionId,
        expectedSessionRevision: 3,
        expectedContentRevision: 1,
        expectedPlanRecordRevision: 5,
        expectedBlueprintRecordRevision: 3,
        response,
        confidence: 4,
        idempotencyKey,
      },
    }
  },
  async 'adaptive-canvas-attach-ready-session'(t) {
    const graph = await entitledAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: graph.studySessionId,
        expectedSessionRevision: 2,
        idempotencyKey: 'parity_attach_canvas_direct_01',
      },
    }
  },
  async 'adaptive-canvas-get-canvas'(t) {
    const attached = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  async 'adaptive-canvas-submit-response'(t) {
    const started = await startedAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        threadId: started.threadId,
        activityId: started.activityId,
        studySessionId: started.studySessionId,
        expectedSessionRevision: 3,
        expectedRevision: 2,
        response: 'Earth attracts the apple because gravity pulls masses together.',
        confidence: 4,
        idempotencyKey: 'parity_submit_canvas_01',
      },
    }
  },
  async 'adaptive-canvas-list-due-checks'(t) {
    await entitledAdaptiveCanvas(t)
    return { identity: learner, args: {} }
  },
  async 'adaptive-canvas-submission-authority-refusal'(t) {
    const attached = await attachedAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        threadId: attached.threadId,
        activityId: attached.activityId,
        submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      },
    }
  },
  'adaptive-detach-v2-canvas-history': seedDetachV2CanvasHistory,
  'scheduled-adaptive-detach-v2-canvas-history': seedDetachV2CanvasHistory,
  'adaptive-run-thread-deletion-job': seedThreadDeletionJob,
  'scheduled-adaptive-run-thread-deletion-job': seedThreadDeletionJob,
  async 'adaptive-access-set-cohort-entitlement'(t) {
    await entitledAdaptiveCanvas(t)
    return { identity: learner, args: { enabled: false } }
  },
  async 'adaptive-activities-replay-plan'(t) {
    const attached = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { activityId: attached.activityId } }
  },
  async 'cron-purge-expired-adaptive-events'(t) {
    await attachedAdaptiveCanvas(t)
    await t.run(async ctx => {
      const events = await ctx.db.query('learnActivityEvents').withIndex('by_userId', q => q.eq('userId', userId)).collect()
      if (!events.length) throw new Error('Expected adaptive event from Canvas attachment')
      for (const event of events) {
        await ctx.db.patch(event._id, { occurredAt: CLOCK - 100 * 86_400_000 })
      }
    })
    return {}
  },
  'retention-purge-legacy-objective': seedLegacyObjectiveRetention,
  'scheduled-retention-purge-legacy-objective': seedLegacyObjectiveRetention,
  'retention-purge-legacy-source': seedLegacySourceRetention,
  'scheduled-retention-purge-legacy-source': seedLegacySourceRetention,
  'retention-purge-content-copies': seedContentCopiesRetention,
  'scheduled-retention-purge-content-copies': seedContentCopiesRetention,
  async 'retention-purge-response-copies-inert'(t) {
    await ordinaryUser(t, learner)
    return { args: { userId, submissionId: missingId('learnResponses') as Id<'learnResponses'> } }
  },
  async 'scheduled-retention-purge-response-copies-inert'(t) {
    await ordinaryUser(t, learner)
    return { args: { userId, submissionId: missingId('learnResponses') as Id<'learnResponses'> } }
  },
  'retention-purge-scoped-activity-copies': seedScopedActivityRetention,
  'scheduled-retention-purge-scoped-activity-copies': seedScopedActivityRetention,
  'retention-purge-adaptive-copies': seedAdaptiveCopiesRetention,
  'scheduled-retention-purge-adaptive-copies': seedAdaptiveCopiesRetention,
  'retention-delete-folder-foundation': seedFolderFoundationRetention,
  'scheduled-retention-delete-folder-foundation': seedFolderFoundationRetention,
  'retention-purge-source-evidence': seedSourceEvidenceRetention,
  'scheduled-retention-purge-source-evidence': seedSourceEvidenceRetention,
  async 'mastery-record-assistance-use'(t) {
    const started = await startedAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: started.studySessionId,
        expectedSessionRevision: 3,
        kind: 'substantive_hint',
      },
    }
  },
  'mastery-recover-expired-jobs': seedExpiredMasteryScoringJob,
  'scheduled-mastery-recover-expired-jobs': seedExpiredMasteryScoringJob,
  async 'cron-recover-expired-mastery-jobs'(t) {
    await seedExpiredMasteryScoringJob(t)
    return {}
  },
  async 'cron-cleanup-mastery-rate-events'(t) {
    const graph = await entitledAdaptiveCanvas(t)
    await t.run(async ctx => {
      const jobId = await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        studySessionId: graph.studySessionId,
        type: 'mastery_scoring',
        status: 'succeeded',
        revision: 1,
        idempotencyKey: 'parity_mastery_rate_job_01',
        createdAt: CLOCK - 86_400_000,
        updatedAt: CLOCK - 86_400_000,
      })
      await ctx.db.insert('learnMasteryScoringRateEvents', {
        userId,
        jobId,
        createdAt: CLOCK - 86_400_000,
        expiresAt: CLOCK - 1_000,
      })
    })
    return {}
  },
  async 'mastery-get-sealed-attempt-outcome'(t) {
    const graph = await entitledAdaptiveCanvas(t)
    const attemptId = await t.run(async ctx => await ctx.db.insert('masteryAttempts', {
      userId,
      blueprintRevisionId: graph.blueprintRevisionId,
      objectiveId: graph.objectiveId,
      studySessionId: graph.studySessionId,
      sessionContentId: graph.sessionContentId,
      studyPlanRevisionId: graph.studyPlanRevisionId,
      attemptedAt: CLOCK - 60_000,
      idempotencyKey: 'parity_sealed_outcome_attempt_01',
      masteryStateAfter: 'learning',
    }))
    return {
      identity: learner,
      args: { tokenIdentifier: userId, attemptId },
    }
  },
  async 'mastery-scoring-state-refusal'(t) {
    await entitledAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.public-api.v1',
        submissionId: missingId('learnResponses') as Id<'learnResponses'>,
        idempotencyKey: 'parity_scoring_state_refusal_01',
      },
    }
  },
  async 'mastery-sealed-scoring-input-refusal'(t) {
    await entitledAdaptiveCanvas(t)
    return {
      args: {
        tokenIdentifier: userId,
        submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      },
    }
  },
  async 'reports-read-source-page-refusal'(t) {
    await ordinaryUser(t, learner)
    return {
      args: {
        reportRunId: missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>,
        after: 0,
      },
    }
  },
  async 'reports-read-inventory-record-refusal'(t) {
    await ordinaryUser(t, learner)
    return {
      args: {
        reportRunId: missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>,
        ownerIndex: 0,
        factId: missingId('learnMeasurementReportFacts') as Id<'learnMeasurementReportFacts'>,
      },
    }
  },
  // Remaining retention
  'retention-purge-folder-document-sources': seedPurgeFolderDocumentSources,
  'scheduled-retention-purge-folder-document-sources': seedPurgeFolderDocumentSources,
  'retention-purge-folder-manifest-folder': seedPurgeFolderManifestFolder,
  'scheduled-retention-purge-folder-manifest-folder': seedPurgeFolderManifestFolder,
  // Remaining learnV2Sources & learnV2SourceActions
  async 'sources-accept-source'(t) {
    const { sourceSnapshotId } = await seedSourceForReview(t, 'evaluated')
    return {
      identity: learner,
      args: { sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity_accept_source_01' },
    }
  },
  async 'sources-reject-source'(t) {
    const { sourceSnapshotId } = await seedSourceForReview(t, 'evaluated')
    return {
      identity: learner,
      args: { sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity_reject_source_01' },
    }
  },
  async 'sources-mark-unavailable'(t) {
    const { sourceSnapshotId } = await seedSourceForReview(t, 'evaluated')
    return {
      identity: learner,
      args: {
        sourceSnapshotId,
        expectedRevision: 1,
        idempotencyKey: 'unavail-00000001',
        reason: 'source_deleted',
      },
    }
  },
  async 'source-actions-fetch-source'(t) {
    const { sourceSnapshotId } = await seedSourceForReview(t, 'candidate', 'http://insecure.parity.invalid/doc')
    return {
      identity: learner,
      args: { sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'parity_fetch_source_01' },
    }
  },
  async 'source-actions-fetch-and-prepare'(t) {
    const { sourceSnapshotId } = await seedSourceForReview(t, 'candidate', 'http://insecure.parity.invalid/doc')
    return {
      identity: learner,
      args: { sourceSnapshotId, expectedRevision: 1, idempotencyKey: 'prepare-00000001' },
    }
  },
  // Remaining learnV2Journey
  async 'journey-get-current-mission'(t) {
    await entitledAdaptiveCanvas(t)
    return { identity: learner, args: {} }
  },
  async 'journey-get-current-mission-delivery'(t) {
    await entitledAdaptiveCanvas(t)
    return { identity: learner, args: { idempotencyKey: 'parity_current_mission_del_01' } }
  },
  async 'journey-get-mission'(t) {
    const { learningVoidId } = await entitledAdaptiveCanvas(t)
    return { identity: learner, args: { learningVoidId } }
  },
  async 'journey-get-mission-delivery'(t) {
    const { learningVoidId } = await entitledAdaptiveCanvas(t)
    return {
      identity: learner,
      args: { learningVoidId, idempotencyKey: 'parity_get_mission_del_01' },
    }
  },
  // Remaining learnAdaptive, learnAdaptiveEvidence, learnAdaptiveCanvas, learnAdaptiveRouting
  async 'adaptive-get-thread'(t) {
    const { threadId } = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  async 'adaptive-get-memory'(t) {
    const { threadId } = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  async 'adaptive-apply-override'(t) {
    const { threadId, activityId } = await attachedAdaptiveCanvas(t)
    const expectedRevision = await t.run(async ctx => {
      const thread = await ctx.db.get(threadId)
      if (!thread) throw new Error('Expected adaptive thread')
      return thread.revision
    })
    return {
      identity: learner,
      args: {
        threadId,
        activityId,
        option: 'explain_differently',
        expectedRevision,
        idempotencyKey: 'parity_apply_override_01',
      },
    }
  },
  async 'adaptive-convert-contribution'(t) {
    const { threadId, contributionId, threadRevision } = await seedRecordedDocumentContribution(t)
    return {
      identity: learner,
      args: {
        threadId,
        contributionId,
        expectedRevision: threadRevision,
        idempotencyKey: 'parity_convert_contrib_01',
      },
    }
  },
  async 'adaptive-delete-artifact'(t) {
    const { threadId, activityId } = await attachedAdaptiveCanvas(t)
    const { artifactId, expectedRevision } = await t.run(async ctx => {
      const thread = await ctx.db.get(threadId)
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', activityId))
        .unique()
      if (!thread || !activity) throw new Error('Expected adaptive thread and activity')
      const artifactId = await ctx.db.insert('learningThreadArtifacts', {
        userId,
        threadId,
        activityId: activity._id,
        artifactKind: 'note',
        revision: 1,
        title: 'Gravity notes',
        summary: 'Mass attracts mass.',
        status: 'draft',
        createdAt: CLOCK,
        updatedAt: CLOCK,
      })
      return { artifactId, expectedRevision: thread.revision }
    })
    return {
      identity: learner,
      args: {
        threadId,
        artifactId,
        expectedRevision,
        idempotencyKey: 'parity_delete_artifact_01',
      },
    }
  },
  async 'adaptive-evidence-get-activity'(t) {
    const { activityId } = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { activityId } }
  },
  async 'adaptive-evidence-get-thread-activity'(t) {
    const { threadId, activityId } = await attachedAdaptiveCanvas(t)
    return { identity: learner, args: { threadId, activityId } }
  },
  async 'adaptive-evidence-get-thread-activity-delivery'(t) {
    const { threadId, activityId } = await attachedAdaptiveCanvas(t)
    return {
      identity: learner,
      args: { threadId, activityId, idempotencyKey: 'parity_thread_evidence_del_01' },
    }
  },
  async 'adaptive-canvas-report-render-failure'(t) {
    const { threadId, activityId } = await attachedAdaptiveCanvas(t)
    const expectedPlanRevision = await t.run(async ctx => {
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', activityId))
        .unique()
      if (!activity) throw new Error('Expected adaptive activity')
      return activity.planRevision
    })
    return {
      identity: learner,
      args: {
        threadId,
        activityId,
        expectedPlanRevision,
        reasonCode: 'invalid_props',
      },
    }
  },
  async 'adaptive-routing-decide-next'(t) {
    const { threadId } = await attachedAdaptiveCanvas(t)
    const expectedRevision = await t.run(async ctx => {
      const thread = await ctx.db.get(threadId)
      if (!thread) throw new Error('Expected adaptive thread')
      return thread.revision
    })
    return {
      identity: learner,
      args: {
        threadId,
        expectedRevision,
        idempotencyKey: 'parity_route_next_01',
      },
    }
  },
  // Remaining learnV2Mastery & learnV2MapCalibration
  'mastery-begin-scoring': seedBeginMasteryScoring,
  'scheduled-mastery-begin-scoring': seedBeginMasteryScoring,
  'mastery-get-scoring-input': seedBeginMasteryScoring,
  'mastery-mark-dispatched': seedMarkMasteryScoringDispatched,
  'scheduled-mastery-mark-dispatched': seedMarkMasteryScoringDispatched,
  'mastery-finish-failure': seedFinishMasteryScoringFailure,
  'scheduled-mastery-finish-failure': seedFinishMasteryScoringFailure,
  'mastery-record-attempt': seedRecordMasteryAttempt,
  'scheduled-mastery-record-attempt': seedRecordMasteryAttempt,
  async 'mastery-submit-attempt'(t) {
    const started = await startedAdaptiveCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: started.studySessionId,
        expectedSessionRevision: 3,
        expectedContentRevision: 1,
        expectedPlanRecordRevision: 5,
        expectedBlueprintRecordRevision: 3,
        response: MASTERY_RESPONSE,
        confidence: 4,
        idempotencyKey: 'parity_submit_mastery_01',
      },
      outbound: [
        {
          method: 'POST',
          url: 'https://gateway.ai.cloudflare.com/v1/ci-only-cf-account-000000000000/ci-only-ai-gateway/openrouter/v1/chat/completions',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: 'gen-mastery-parity-1',
            model: 'test/mastery-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    criterionResults: [{ key: 'accuracy', awarded: true }],
                    misconceptionTags: [],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        },
      ],
    }
  },
  'mastery-authorize-scoring-io': seedAuthorizeMasteryScoringIo,
  'scheduled-mastery-authorize-scoring-io': seedAuthorizeMasteryScoringIo,
  async 'calibration-submit-attempt'(t) {
    const graph = await entitledAdaptiveCanvas(t)
    await t.run(async ctx => {
      await ctx.db.patch(graph.learningVoidId, { status: 'calibration' })
    })
    return {
      identity: learner,
      args: {
        blueprintRevisionId: graph.blueprintRevisionId,
        objectiveId: graph.objectiveId,
        expectedBlueprintRecordRevision: 3,
        expectedVoidRevision: 1,
        response: MASTERY_RESPONSE,
        confidence: 4,
        idempotencyKey: 'parity_submit_calibration_01',
      },
      outbound: [
        {
          method: 'POST',
          url: 'https://gateway.ai.cloudflare.com/v1/ci-only-cf-account-000000000000/ci-only-ai-gateway/openrouter/v1/chat/completions',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: 'gen-calibration-parity-1',
            model: 'ci-only-calibration-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: JSON.stringify({
                    criterionResults: [{ key: 'accuracy', awarded: true, rationale: 'Matches evidence.' }],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }),
        },
      ],
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
