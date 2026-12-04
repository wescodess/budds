import { createHash } from 'node:crypto'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { learner, missingId, ordinaryCanvasGraph, ordinaryUser, userId } from './fixtures'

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
} satisfies Record<string, (t: Backend) => Promise<Input>>
