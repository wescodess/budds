import { createHash } from 'node:crypto'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { LEARN_TEACHING_CONTRACTS } from '../../../../convex/lib/learnV2TeachingEpochContract'
import { authorizeExport } from '../../../fixtures/learn-v2-personal-export'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, SITE } from '../../environment'
import type { Input } from '../../model'
import {
  learner,
  missingId,
  seedAttachedCanvas,
  seedBlueprintSourceReview,
  seedEntitledUser,
  seedLeasedBlueprintJob,
  seedOrdinaryCanvasGraph,
  seedPilotInventoryPageInput,
  seedPilotRoots,
  seedQueuedBlueprintJob,
  seedRunningBlueprintJob,
  seedStandaloneDiagnostic,
  seedStandaloneDraft,
  seedStartedCanvas,
  signedBetterAuthSession,
  userId,
  validBlueprintCandidate,
} from './fixtures'

const [CONTRACT] = LEARN_TEACHING_CONTRACTS

const missingSession = missingId('studySessions') as Id<'studySessions'>
const missingThread = missingId('learningThreads') as Id<'learningThreads'>
const missingVoid = missingId('learningVoids') as Id<'learningVoids'>
const missingResponse = missingId('learnResponses') as Id<'learnResponses'>

async function seedPilotClearFrontier(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId, walkId: 'd1-slice-3-walk', depth: 0, data: '{}', expiresAt: CLOCK + 86_400_000,
    })
  })
  return { args: { markerId, walkId: 'd1-slice-3-walk' } }
}

async function seedPilotRunBatch(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.patch(markerId, {
      retirement: { phase: 'discover', table: 0, cursor: null, found: false },
      retirementUpdatedAt: CLOCK,
    })
  })
  return { args: { markerId, userId } }
}

async function seedPilotResumeStale(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.patch(markerId, {
      retirement: { phase: 'discover', table: 0, cursor: null, found: false },
      retirementUpdatedAt: CLOCK - 10 * 60_000,
    })
  })
  return {}
}

async function seedDraftVoidAndBlueprint(t: Backend) {
  await seedEntitledUser(t)
  const owner = t.withIdentity(learner)
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 3 Lifecycle' })
  const createdVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId, title: 'Lifecycle Void', idempotencyKey: 's3_setup_lifecycle_void_01',
  })
  const createdBp = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: createdVoid._id, expectedVoidRevision: 1, idempotencyKey: 's3_setup_lifecycle_bp_01',
  })
  return { owner, folderId, learningVoidId: createdVoid._id, blueprintRevisionId: createdBp._id }
}

async function blueprintQueuedArgs(t: Backend): Promise<Input> {
  const { jobId, jobRevision } = await seedQueuedBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: jobRevision } }
}

async function blueprintLeasedArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision } = await seedLeasedBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision } }
}

async function blueprintBlockArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision } = await seedRunningBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision, reason: 'provider_unavailable' } }
}

async function blueprintDispatchStartedArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision, sourceSnapshotId } = await seedRunningBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision, supportingSourceSnapshotIds: [sourceSnapshotId] } }
}

async function blueprintTerminalizeArgs(t: Backend): Promise<Input> {
  const { jobId, jobRevision } = await seedQueuedBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: jobRevision, reason: 'source_set_changed' } }
}

async function blueprintResolveUnknownArgs(t: Backend): Promise<Input> {
  const { jobId, jobRevision } = await seedQueuedBlueprintJob(t)
  await t.run(ctx => ctx.db.patch(jobId, {
    status: 'blocked', terminalReason: 'provider_outcome_unknown', updatedAt: CLOCK,
  }))
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: jobRevision } }
}

async function blueprintExpiredJobArgs(t: Backend): Promise<Input> {
  const { jobId } = await seedLeasedBlueprintJob(t)
  await t.run(ctx => ctx.db.patch(jobId, { leaseExpiresAt: CLOCK - 1_000 }))
  return {}
}

async function blueprintCommitCandidateArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision, sourceSnapshotId } = await seedRunningBlueprintJob(t)
  return {
    args: {
      tokenIdentifier: userId,
      jobId,
      leaseToken,
      expectedJobRevision: jobRevision,
      candidate: validBlueprintCandidate(sourceSnapshotId),
    },
  }
}

async function blueprintFailArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision } = await seedRunningBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision, reason: 'provider_unavailable' } }
}

const canvasAttachBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 's3_budget_attach_01' }
const canvasStartBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 's3_budget_start_01' }
const canvasDeliverBudgetArgs = { threadId: missingThread, idempotencyKey: 's3_budget_deliver_01' }
const canvasSubmitBudgetArgs = {
  threadId: missingThread, activityId: 's3_budget_activity_01', studySessionId: missingSession,
  expectedSessionRevision: 1, expectedRevision: 1, response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's3_budget_submit_01',
}
const canvasOutcomeArgs = { threadId: missingThread, activityId: 's3_outcome_activity_01', submissionId: missingResponse }
const journeyMissionBudgetArgs = { learningVoidId: missingVoid, idempotencyKey: 's3_budget_mission_01' }
const journeyCurrentBudgetArgs = { idempotencyKey: 's3_budget_current_01' }
const sessionStartBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 's3_budget_study_start_01' }
const sessionDeliverBudgetArgs = { studySessionId: missingSession, idempotencyKey: 's3_budget_study_deliver_01' }

export const setup = {
  // 9 PR-only versioned learnV2Teaching endpoints (authenticated, disabled while capabilities off).
  'teaching-create-learning-void-off': async (t: Backend): Promise<Input> => {
    const { folderId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, folderId, title: 'D1 Void', idempotencyKey: 'd1-slice3-key-0001' } }
  },
  'teaching-upgrade-legacy-course-off': async (t: Backend): Promise<Input> => {
    const { folderId } = await seedOrdinaryCanvasGraph(t)
    const courseId = await t.run(ctx => ctx.db.insert('courses', {
      userId, folderId, title: 'Legacy Course', sourceType: 'folder', sourceConfidence: { docCount: 0, webPercent: 0 },
      pace: 'steady', outlineSections: [{ title: 'Intro', description: 'Basics', knowledgeType: 'factual', order: 1 }],
      completedSectionCount: 0, totalSectionCount: 1, webSearchEnabled: false, status: 'ready', createdAt: CLOCK, updatedAt: CLOCK,
    }))
    return { identity: learner, args: { contract: CONTRACT, legacyCourseId: courseId, idempotencyKey: 'd1-slice3-key-0002' } }
  },
  'teaching-create-blueprint-draft-off': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, learningVoidId, expectedVoidRevision: 1, idempotencyKey: 'd1-slice3-key-0003' } }
  },
  'teaching-fork-blueprint-draft-off': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, blueprintRevisionId, expectedRecordRevision: 1, expectedVoidRevision: 1, idempotencyKey: 'd1-slice3-key-0004' } }
  },
  'teaching-create-thread-draft-off': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, need: 'Understand friction', intent: 'understand', availableTime: '15',
        sourceScope: { kind: 'none' }, idempotencyKey: 'd1-slice3-key-0005',
      },
    }
  },
  'teaching-attach-ready-session-off': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, studySessionId, expectedSessionRevision: 2, idempotencyKey: 'd1-slice3-key-0006' } }
  },
  'teaching-get-learning-void-off': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, learningVoidId } }
  },
  'teaching-get-blueprint-revision-off': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { contract: CONTRACT, blueprintRevisionId } }
  },
  'teaching-get-thread-draft-off': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedStandaloneDraft(t)
    return { identity: learner, args: { contract: CONTRACT, threadId } }
  },

  // Pilot retirement (affected via additive schema.ts).
  'pilot-retirement-clear-frontier': seedPilotClearFrontier,
  'scheduled-pilot-retirement-clear-frontier': seedPilotClearFrontier,
  'pilot-retirement-inventory-page': seedPilotInventoryPageInput,
  'scheduled-pilot-retirement-inventory-page': seedPilotInventoryPageInput,
  'pilot-retirement-run-batch': seedPilotRunBatch,
  'scheduled-pilot-retirement-run-batch': seedPilotRunBatch,
  'pilot-retirement-resume-stale': seedPilotResumeStale,
  'scheduled-pilot-retirement-resume-stale': seedPilotResumeStale,
  'cron-pilot-retirement-resume-stale': seedPilotResumeStale,
  'pilot-retirement-delete-void': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedPilotRoots(t)
    return { identity: learner, args: { learningVoidId } }
  },

  // Data export + Nitro GET /api/export/me.
  'data-export-get-user-data-page': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: { collection: 'learningVoids', paginationOpts: { cursor: null, numItems: 8 }, authorizationId },
    }
  },
  'nitro-export-me': async (t: Backend): Promise<Input> => {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    await seedOrdinaryCanvasGraph(t, ownerId)
    return {
      identity,
      request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } },
    }
  },

  // Learn V2 Lifecycle.
  'lifecycle-create-void': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Create Void Folder' })
    return { identity: learner, args: { folderId, title: 'Ordinary Void', idempotencyKey: 's3_create_void_01' } }
  },
  'lifecycle-update-void-draft': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedDraftVoidAndBlueprint(t)
    return { identity: learner, args: { learningVoidId, title: 'Renamed Void', expectedRevision: 2, idempotencyKey: 's3_update_void_01' } }
  },
  'lifecycle-transition-void': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedDraftVoidAndBlueprint(t)
    return { identity: learner, args: { learningVoidId, status: 'archived', expectedRevision: 2, idempotencyKey: 'd1-slice3-key-0010' } }
  },
  'lifecycle-create-blueprint-draft': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const owner = t.withIdentity(learner)
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Create BP Folder' })
    const createdVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
      folderId, title: 'BP Void', idempotencyKey: 's3_setup_bp_void_01',
    })
    return { identity: learner, args: { learningVoidId: createdVoid._id, expectedVoidRevision: 1, idempotencyKey: 's3_create_bp_01' } }
  },
  'lifecycle-fork-blueprint-draft': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedDraftVoidAndBlueprint(t)
    return {
      identity: learner,
      args: { blueprintRevisionId, expectedRecordRevision: 1, expectedVoidRevision: 2, idempotencyKey: 's3_fork_bp_01' },
    }
  },
  'lifecycle-transition-blueprint': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedDraftVoidAndBlueprint(t)
    return {
      identity: learner,
      args: { blueprintRevisionId, status: 'source_review', expectedRecordRevision: 1, idempotencyKey: 's3_trans_bp_01' },
    }
  },
  'lifecycle-get-void': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { learningVoidId } }
  },
  'lifecycle-list-voids': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { paginationOpts: { cursor: null, numItems: 8 } } }
  },
  'lifecycle-get-blueprint': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { blueprintRevisionId } }
  },

  // Learn V2 Upgrade.
  'upgrade-legacy-course': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Upgrade Folder' })
    const legacyCourseId = await t.run(ctx => ctx.db.insert('courses', {
      userId, folderId, title: 'Classic Mechanics', sourceType: 'folder', sourceConfidence: { docCount: 0, webPercent: 0 },
      pace: 'steady', outlineSections: [{ title: 'Intro', description: 'Basics', knowledgeType: 'factual', order: 1 }],
      completedSectionCount: 0, totalSectionCount: 1, webSearchEnabled: false, status: 'ready', createdAt: CLOCK, updatedAt: CLOCK,
    }))
    return { identity: learner, args: { legacyCourseId, idempotencyKey: 's3_upgrade_legacy_01' } }
  },

  // Today.
  'today-get-today': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: {} }
  },
  'today-get-check-pointers': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { pointerVersion: 'learn-v2.today-check-pointer.v2' } }
  },

  // Journey.
  'journey-list-hub': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: {} }
  },
  'journey-get-mission': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { learningVoidId } }
  },
  'journey-get-current-mission': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: {} }
  },
  'journey-get-session-candidate': async (t: Backend): Promise<Input> => {
    const { learningVoidId, studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { learningVoidId, studySessionId } }
  },
  'journey-get-mission-delivery': async (t: Backend): Promise<Input> => {
    const { learningVoidId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { learningVoidId, idempotencyKey: 'd1-slice3-key-0011' } }
  },
  'journey-get-current-mission-delivery': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { idempotencyKey: 's3_current_mission_delivery_01' } }
  },
  'journey-deliver-mission-within-budget': async (): Promise<Input> => ({ args: journeyMissionBudgetArgs }),
  'scheduled-journey-deliver-mission-within-budget': async (): Promise<Input> => ({ args: journeyMissionBudgetArgs }),
  'journey-deliver-current-mission-within-budget': async (): Promise<Input> => ({ args: journeyCurrentBudgetArgs }),
  'scheduled-journey-deliver-current-mission-within-budget': async (): Promise<Input> => ({ args: journeyCurrentBudgetArgs }),

  // Session Content.
  'session-get-content': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId } }
  },
  'session-start-study': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return {
      identity: learner,
      args: { studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 's3_start_study_01', entryPoint: 'today' },
    }
  },
  'session-record-meaningful-activity': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedStartedCanvas(t)
    return { identity: learner, args: { studySessionId, expectedContentRevision: 1 } }
  },
  'session-retry-content-generation': async (t: Backend): Promise<Input> => {
    const graph = await seedOrdinaryCanvasGraph(t)
    await t.run(async (ctx) => {
      await ctx.db.patch(graph.studySessionId, { status: 'generation_failed' })
      await ctx.db.insert('learnJobs', {
        userId,
        learningVoidId: graph.learningVoidId,
        blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.studyPlanRevisionId,
        studySessionId: graph.studySessionId,
        type: 'session_content_generation',
        status: 'failed',
        revision: 1,
        idempotencyKey: 'd1-slice3-key-0014',
        requestFingerprint: 'd1-slice3-retry-prior',
        dispatchSupportingSourceSnapshotIds: [graph.sourceSnapshotId],
        attempts: 1,
        createdAt: CLOCK - 10_000,
        updatedAt: CLOCK - 5_000,
      })
    })
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'd1-slice3-key-0015' } }
  },
  'session-get-content-delivery': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId, idempotencyKey: 's3_session_delivery_01' } }
  },
  'session-start-study-within-budget': async (): Promise<Input> => ({ args: sessionStartBudgetArgs }),
  'scheduled-session-start-study-within-budget': async (): Promise<Input> => ({ args: sessionStartBudgetArgs }),
  'session-deliver-study-within-budget': async (): Promise<Input> => ({ args: sessionDeliverBudgetArgs }),
  'scheduled-session-deliver-study-within-budget': async (): Promise<Input> => ({ args: sessionDeliverBudgetArgs }),

  // Adaptive Drafts & Adaptive core.
  'adaptive-create-thread-draft': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: { need: 'Learn optics', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, idempotencyKey: 's3_create_draft_01' },
    }
  },
  'adaptive-get-thread-draft': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedStandaloneDraft(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-get-artifact-canvas': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-get-artifact-canvas-delivery': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId, idempotencyKey: 's3_artifact_delivery_01' } }
  },
  'adaptive-get-memory': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-get-reflection-canvas': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-get-reflection-canvas-delivery': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId, idempotencyKey: 'd1-slice3-key-0012' } }
  },
  'adaptive-get-thread': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-list-promotion-proposals': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-list-resume-candidates': async (t: Backend): Promise<Input> => {
    await seedAttachedCanvas(t)
    return { identity: learner, args: {} }
  },
  'adaptive-list-thread-artifacts': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-list-thread-contributions': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId, paginationOpts: { cursor: null, numItems: 8 } } }
  },
  'adaptive-list-thread-history': async (t: Backend): Promise<Input> => {
    await seedAttachedCanvas(t)
    return { identity: learner, args: { cursor: null } }
  },
  'adaptive-record-contribution': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    const documentId = await t.run(ctx => ctx.db.insert('documents', {
      userId, folderId: attached.folderId, filename: 's3-gravity.txt', status: 'success', fileSize: 64,
    }))
    const inspected = await t.withIdentity(learner).query(api.learnAdaptive.inspectContributionSource, {
      source: { feature: 'documents', id: documentId },
    })
    if (inspected.status !== 'available' || !inspected.revision) throw new Error('Expected available contribution source')
    return {
      identity: learner,
      args: {
        threadId: attached.threadId,
        source: { feature: 'documents', id: String(documentId), revision: inspected.revision },
        contributionKind: 'context',
        classification: 'synthesis',
        metadata: { role: 'background' },
        expectedRevision: 2,
        idempotencyKey: 'd1-slice3-key-0013',
      },
    }
  },
  'adaptive-apply-override': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.recordDiagnosticRendered, {
      threadId: diag.threadId, activityId: diag.activityId,
    })
    return {
      identity: learner,
      args: {
        threadId: diag.threadId,
        activityId: diag.activityId,
        option: 'time_25',
        expectedRevision: diag.revision,
        idempotencyKey: 's3_apply_override_01',
      },
    }
  },
  'adaptive-submit-response': async (t: Backend): Promise<Input> => {
    const started = await seedStartedCanvas(t)
    const response = 'Earth attracts the apple because gravity pulls masses together.'
    const idempotencyKey = 's3_adaptive_submit_response_01'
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
    await t.run(async (ctx) => {
      const activity = await ctx.db.query('learningThreadActivities')
        .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', started.activityId)).unique()
      if (!activity) throw new Error('Expected adaptive activity')
      const jobId = await ctx.db.insert('learnJobs', {
        userId, learningVoidId: started.learningVoidId, blueprintRevisionId: started.blueprintRevisionId,
        studyPlanRevisionId: started.studyPlanRevisionId, studySessionId: started.studySessionId,
        adaptiveThreadId: started.threadId, adaptiveActivityId: activity._id,
        type: 'mastery_scoring', status: 'running', revision: 1, idempotencyKey, requestFingerprint,
        leaseToken: 's3-adaptive-submit-lease', leaseExpiresAt: CLOCK - 60_000, attempts: 1,
        createdAt: CLOCK - 120_000, updatedAt: CLOCK - 120_000,
      })
      await ctx.db.patch(activity._id, {
        status: 'scoring', scoringJobId: jobId, submittedResponse: response, submittedConfidence: 4, updatedAt: CLOCK - 60_000,
      })
    })
    return {
      identity: learner,
      args: {
        threadId: started.threadId, activityId: started.activityId, studySessionId: started.studySessionId,
        expectedSessionRevision: 3, expectedContentRevision: 1, expectedPlanRecordRevision: 5, expectedBlueprintRecordRevision: 3,
        response, confidence: 4, idempotencyKey,
      },
    }
  },
  'adaptive-activities-replay-plan': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { activityId: attached.activityId } }
  },
  'adaptive-clarifications-get-initial': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedStandaloneDraft(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-evidence-get-activity': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { activityId: attached.activityId } }
  },
  'adaptive-evidence-get-thread-activity': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, activityId: attached.activityId } }
  },
  'adaptive-evidence-get-thread-activity-delivery': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, activityId: attached.activityId, idempotencyKey: 'd1-slice3-key-0016' } }
  },
  'adaptive-experiment-assign': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  'adaptive-experiment-get-my-status': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  'adaptive-experiment-get-guardrail-status': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  'adaptive-recovery-get-diagnostic': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    return { identity: learner, args: { threadId: diag.threadId } }
  },
  'adaptive-recovery-record-rendered': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    return { identity: learner, args: { threadId: diag.threadId, activityId: diag.activityId } }
  },
  'adaptive-routing-decide-next': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.recordDiagnosticRendered, {
      threadId: diag.threadId, activityId: diag.activityId,
    })
    const submitted = await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.submitDiagnosticResponse, {
      threadId: diag.threadId, activityId: diag.activityId, expectedRevision: diag.revision,
      response: 'Energy is conserved in closed systems.', idempotencyKey: 's3_setup_submit_diag_01',
    })
    if (submitted.kind !== 'ok') throw new Error(`Expected submitDiagnosticResponse ok, got ${submitted.kind}`)
    return {
      identity: learner,
      args: { threadId: diag.threadId, expectedRevision: submitted.revision, idempotencyKey: 's3_decide_next_01' },
    }
  },
  'adaptive-routing-replay-decision': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.recordDiagnosticRendered, {
      threadId: diag.threadId, activityId: diag.activityId,
    })
    const submitted = await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.submitDiagnosticResponse, {
      threadId: diag.threadId, activityId: diag.activityId, expectedRevision: diag.revision,
      response: 'Energy is conserved in closed systems.', idempotencyKey: 's3_setup_submit_diag_02',
    })
    if (submitted.kind !== 'ok') throw new Error(`Expected submitDiagnosticResponse ok, got ${submitted.kind}`)
    const decided = await t.withIdentity(learner).mutation(api.learnAdaptiveRouting.decideNextActivity, {
      threadId: diag.threadId, expectedRevision: submitted.revision, idempotencyKey: 's3_setup_decide_next_02',
    })
    if (decided.kind !== 'ok') throw new Error(`Expected decideNextActivity ok, got ${decided.kind}`)
    return { identity: learner, args: { decisionId: decided.value.decisionId as Id<'learnActivityDecisions'> } }
  },

  // Canvas.
  'canvas-get-canvas': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  'canvas-list-due-checks': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: {} }
  },
  'canvas-submission-authority-refusal': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, activityId: attached.activityId, submissionId: missingResponse } }
  },
  'canvas-attach-ready-session': async (t: Backend): Promise<Input> => {
    const graph = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 's3_attach_canvas_01' } }
  },
  'canvas-prepare-session': async (t: Backend): Promise<Input> => {
    const graph = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 's3_prepare_canvas_01' } }
  },
  'canvas-start-session': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return {
      identity: learner,
      args: { studySessionId: attached.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 's3_start_canvas_01' },
    }
  },
  'canvas-submit-response': async (t: Backend): Promise<Input> => {
    const started = await seedStartedCanvas(t)
    return {
      identity: learner,
      args: {
        threadId: started.threadId, activityId: started.activityId, studySessionId: started.studySessionId,
        expectedSessionRevision: 3, expectedRevision: started.threadRevision, response: 'Earth attracts the apple because gravity pulls masses together.',
        confidence: 4, idempotencyKey: 's3_submit_canvas_01',
      },
    }
  },
  'canvas-report-render-failure': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return {
      identity: learner,
      args: { threadId: attached.threadId, activityId: attached.activityId, expectedPlanRevision: 1, reasonCode: 'renderer_unavailable' },
    }
  },
  'canvas-get-delivery': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, idempotencyKey: 's3_canvas_delivery_01' } }
  },
  'canvas-attach-within-budget': async (): Promise<Input> => ({ args: canvasAttachBudgetArgs }),
  'scheduled-canvas-attach-within-budget': async (): Promise<Input> => ({ args: canvasAttachBudgetArgs }),
  'canvas-deliver-within-budget': async (): Promise<Input> => ({ args: canvasDeliverBudgetArgs }),
  'scheduled-canvas-deliver-within-budget': async (): Promise<Input> => ({ args: canvasDeliverBudgetArgs }),
  'canvas-prepare-within-budget': async (): Promise<Input> => ({ args: canvasAttachBudgetArgs }),
  'scheduled-canvas-prepare-within-budget': async (): Promise<Input> => ({ args: canvasAttachBudgetArgs }),
  'canvas-start-within-budget': async (): Promise<Input> => ({ args: canvasStartBudgetArgs }),
  'scheduled-canvas-start-within-budget': async (): Promise<Input> => ({ args: canvasStartBudgetArgs }),
  'canvas-submit-within-budget': async (): Promise<Input> => ({ args: canvasSubmitBudgetArgs }),
  'scheduled-canvas-submit-within-budget': async (): Promise<Input> => ({ args: canvasSubmitBudgetArgs }),
  'canvas-record-submission-outcome': async (): Promise<Input> => ({ identity: learner, args: canvasOutcomeArgs }),
  'scheduled-canvas-record-submission-outcome': async (): Promise<Input> => ({ args: canvasOutcomeArgs }),

  // Blueprints.
  'blueprints-configure-intent': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedDraftVoidAndBlueprint(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId, expectedBlueprintRecordRevision: 1, desiredOutcome: 'Master thermodynamics',
        mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only', targetLocalDate: null,
        sessionMinutes: 25, idempotencyKey: 's3_bp_intent_01',
      },
    }
  },
  'blueprints-start-generation': async (t: Backend): Promise<Input> => {
    const bp = await seedBlueprintSourceReview(t)
    return {
      identity: learner,
      args: {
        learningVoidId: bp.learningVoidId, blueprintRevisionId: bp.blueprintRevisionId,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, idempotencyKey: 's3_bp_start_01',
      },
    }
  },
  'blueprints-lease-generation': blueprintQueuedArgs,
  'scheduled-blueprints-lease-generation': blueprintQueuedArgs,
  'blueprints-begin-generation': blueprintLeasedArgs,
  'scheduled-blueprints-begin-generation': blueprintLeasedArgs,
  'blueprints-block-generation': blueprintBlockArgs,
  'scheduled-blueprints-block-generation': blueprintBlockArgs,
  'blueprints-mark-dispatch-started': blueprintDispatchStartedArgs,
  'scheduled-blueprints-mark-dispatch-started': blueprintDispatchStartedArgs,
  'blueprints-terminalize-generation': blueprintTerminalizeArgs,
  'scheduled-blueprints-terminalize-generation': blueprintTerminalizeArgs,
  'blueprints-resolve-provider-unknown': blueprintResolveUnknownArgs,
  'scheduled-blueprints-resolve-provider-unknown': blueprintResolveUnknownArgs,
  'blueprints-recover-expired-jobs': blueprintExpiredJobArgs,
  'scheduled-blueprints-recover-expired-jobs': blueprintExpiredJobArgs,
  'cron-recover-expired-blueprint-jobs': blueprintExpiredJobArgs,
  'blueprints-get-generation-input': async (t: Backend): Promise<Input> => {
    const { jobId, leaseToken, jobRevision } = await seedRunningBlueprintJob(t)
    return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision } }
  },
  'blueprints-execute-generation': blueprintQueuedArgs,
  'scheduled-blueprints-execute-generation': blueprintQueuedArgs,
  'blueprints-commit-candidate': blueprintCommitCandidateArgs,
  'scheduled-blueprints-commit-candidate': blueprintCommitCandidateArgs,
  'blueprints-fail-generation': blueprintFailArgs,
  'scheduled-blueprints-fail-generation': blueprintFailArgs,
  'blueprints-get-generation-job': async (t: Backend): Promise<Input> => {
    const { jobId } = await seedQueuedBlueprintJob(t)
    return { identity: learner, args: { jobId } }
  },
  'blueprints-get-map': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { blueprintRevisionId } }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
