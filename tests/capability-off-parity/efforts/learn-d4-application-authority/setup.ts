import { createHash } from 'node:crypto'
import { api, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { LEARN_TEACHING_CONTRACTS } from '../../../../convex/lib/learnV2TeachingEpochContract'
import { authorizeExport } from '../../../fixtures/learn-v2-personal-export'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK, SITE } from '../../environment'
import type { Input } from '../../model'
import { accountDeletionSetup } from './account-deletion'
import { adaptiveAndRetentionSetup } from './adaptive-and-retention'
import { audioSetup } from './audio'
import { d2MissingSetup } from './d2-missing'
import { nitroRoutesSetup } from './nitro-routes'
import { workspaceAndCronsSetup } from './workspace-and-crons'
import casesJson from './cases.json'
import {
  ingestTextR2Put,
  learner,
  missingId,
  openRouterMasteryOutbound,
  planSchedulingInput,
  seedAcceptedPlan,
  seedActiveFolderDeletionJob,
  seedAttachedCanvas,
  seedBlueprintSourceReview,
  seedCalibrationFixture,
  seedConnectedCalendarFixture,
  seedDocFixture,
  seedEntitledUser,
  seedLeasedBlueprintJob,
  seedLeasedMasteryFixture,
  seedMapReviewFixture,
  seedOrdinaryCanvasGraph,
  seedPilotInventoryPageInput,
  seedPilotRoots,
  seedPlanBlueprint,
  seedPlanPreview,
  seedQueuedBlueprintJob,
  seedRetentionDocContributionFixture,
  seedRunningBlueprintJob,
  seedRunningSessionContentJob,
  seedSlice5Graph,
  seedSourceFixture,
  seedStandaloneDiagnostic,
  seedStartedCanvas,
  seedStartedMasteryFixture,
  sessionContentCandidateJson,
  sessionContentVerifierJson,
  signedBetterAuthSession,
  userId,
  validBlueprintCandidate,
} from './fixtures'

const [CONTRACT] = LEARN_TEACHING_CONTRACTS
const publicApiVersion = 'learn-v2.public-api.v1'
const responseContractVersion = 'learn-v2.responses.v1'
const scorerVersion = 'learn-v2.mastery-scorer.v1'

const missingSession = missingId('studySessions') as Id<'studySessions'>
const missingThread = missingId('learningThreads') as Id<'learningThreads'>
const missingVoid = missingId('learningVoids') as Id<'learningVoids'>
const missingBlueprintRevision = missingId('learnBlueprintRevisions') as Id<'learnBlueprintRevisions'>
const missingObjective = missingId('learnObjectives') as Id<'learnObjectives'>
const missingPlanRevision = missingId('studyPlanRevisions') as Id<'studyPlanRevisions'>
const missingResponse = missingId('learnResponses') as Id<'learnResponses'>
const missingExecution = missingId('learnScoringExecutions') as Id<'learnScoringExecutions'>
const missingOpportunity = missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>
const missingJob = missingId('learnJobs') as Id<'learnJobs'>
const missingSlot = missingId('learnResponseSlots') as Id<'learnResponseSlots'>
const missingDueWork = missingId('learnMeasurementDueWork') as Id<'learnMeasurementDueWork'>
const missingTodayAuthority = missingId('learnMeasurementTodayAuthorities') as Id<'learnMeasurementTodayAuthorities'>
const missingAttempt = missingId('masteryAttempts') as Id<'masteryAttempts'>
const missingViewerGrant = missingId('learnMeasurementReportViewerGrants') as Id<'learnMeasurementReportViewerGrants'>
const missingReportRun = missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>
const missingCalendarProposal = missingId('calendarReconciliationProposals') as Id<'calendarReconciliationProposals'>
const missingCalendarProjection = missingId('calendarProjections') as Id<'calendarProjections'>
const missingCalendarConnection = missingId('calendarConnections') as Id<'calendarConnections'>
const postSealTeachingVersion = 'learn-v2.post-seal-teaching.v1'
const reportQueryVersion = 'learn-v2.measurement-report-query.v1'

const masteryAcceptArgs = {
  tokenIdentifier: userId,
  submission: {
    version: responseContractVersion,
    idempotencyKey: 's4-mastery-accept',
    response: {
      target: { assessmentOpportunityId: missingOpportunity },
      expectedRevision: 1,
      payload: { kind: 'text', text: 'Gravity attracts masses.' },
    },
  },
}
const masteryCompatArgs = {
  tokenIdentifier: userId,
  studySessionId: missingSession,
  expectedSessionRevision: 1,
  expectedContentRevision: 1,
  expectedPlanRecordRevision: 1,
  expectedBlueprintRecordRevision: 1,
  response: 'Gravity attracts masses.',
  confidence: 3,
  idempotencyKey: 's4-mastery-compat',
}
const masteryStoredTodayArgs = { ...masteryCompatArgs, assessmentOpportunityId: missingOpportunity }

const assessmentGrantArgs = {
  version: publicApiVersion,
  assessmentOpportunityId: missingOpportunity,
  expectedRevision: 1,
  idempotencyKey: 's5-assessment-grant-01',
}
const assessmentRefArgs = {
  version: publicApiVersion,
  assessmentOpportunityId: missingOpportunity,
}
const assessmentDeliveryArgs = {
  ...assessmentRefArgs,
  idempotencyKey: 's5-assessment-delivery-01',
}
const slotResponseArgs = {
  version: responseContractVersion,
  idempotencyKey: 's5-response-accept-01',
  response: {
    target: { responseSlotId: missingSlot },
    expectedRevision: 1,
    payload: { kind: 'text' as const, text: 'Gravity attracts masses.' },
  },
}
const responseStateSlotArgs = {
  version: publicApiVersion,
  target: { responseSlotId: missingSlot },
}
const terminalizeSlotArgs = {
  ...responseStateSlotArgs,
  expectedRevision: 1,
  idempotencyKey: 's5-response-term-01',
  reason: 'cancelled' as const,
}
const dueWorkItemArgs = {
  userId,
  workId: missingDueWork,
  generation: 1,
}
const sealedScoringStateArgs = {
  version: publicApiVersion,
  submissionId: missingResponse,
  idempotencyKey: 's5-sealed-score-01',
}
const sealedScoringRefArgs = {
  tokenIdentifier: userId,
  submissionId: missingResponse,
}
const checkPresentationArgs = {
  assessmentOpportunityId: missingOpportunity,
  ledgerRevision: 1,
}
const reportRequestArgs = {
  version: reportQueryVersion,
  viewerGrantId: missingViewerGrant,
  idempotencyKey: 's5-report-request-01',
  enrollmentStartAt: CLOCK - 14 * 86_400_000,
  enrollmentEndAt: CLOCK - 86_400_000,
  cutoff: CLOCK,
}
const reportRunArgs = {
  reportRunId: missingReportRun,
}
const reportCommitBatchArgs = {
  reportRunId: missingReportRun,
  ownerIndex: 0,
  after: 0,
  next: 0,
  isDone: true,
  bytes: 0,
  sequence: 1,
  rows: [],
}
const offSchedulingInput = {
  version: 'learn-v2.schedule-input.v1' as const,
  timezone: 'UTC',
  startLocalDate: '2026-12-07',
  targetLocalDate: null,
  sessionMinutes: 25,
  minRestMinutes: 10,
  availability: [{ weekday: 1, start: '09:00', end: '11:00' }],
  blackoutDates: [],
  reviewIntervalsDays: [1, 3],
}
const offMapCandidate = {
  version: 'learn-v2.blueprint-candidate.v1' as const,
  generatorVersion: 's4-fixture.v1',
  milestones: [{ key: 'm-1', order: 0, title: 'Milestone 1' }],
  objectives: [{
    key: 'o-1',
    milestoneKey: 'm-1',
    order: 0,
    title: 'Objective 1',
    capability: 'Apply objective 1',
    estimatedMinutes: 25,
    coverage: 'gap' as const,
    gapReason: 'Fixture',
    sourceSnapshotIds: [],
    prerequisiteObjectiveKeys: [],
  }],
}
const s4ReserveProjectionArgs = {
  contract: CONTRACT,
  userId,
  studySessionId: missingSession,
  externalEventId: 'b00000000000000000002',
}
const s4TransitionProjectionArgs = {
  projectionId: missingCalendarProjection,
  userId,
  action: 'claim' as const,
  leaseToken: 'd1-slice5-s4-lease-01',
}
const s4RecordExternalChangeArgs = {
  calendarConnectionId: missingCalendarConnection,
  externalEventId: 'b00000000000000000001',
  kind: 'deleted' as const,
}
const s4ExpireProposalArgs = {
  userId,
  proposalId: missingCalendarProposal,
}
const s4TransitionSessionContentJobArgs = {
  action: 'lease' as const,
  tokenIdentifier: userId,
  jobId: missingJob,
  expectedRevision: 1,
}
const s4RecoverSessionContentJobArgs = {
  userId,
  jobId: missingJob,
}
const s4ExecuteSessionContentGenArgs = {
  tokenIdentifier: userId,
  jobId: missingJob,
  expectedRevision: 1,
}

const canvasAttachBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 's4_budget_attach_01' }
const canvasStartBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 's4_budget_start_01' }
const canvasDeliverBudgetArgs = { threadId: missingThread, idempotencyKey: 's4_budget_deliver_01' }
const canvasSubmitBudgetArgs = {
  threadId: missingThread, activityId: 's4_budget_activity_01', studySessionId: missingSession,
  expectedSessionRevision: 1, expectedRevision: 1, response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's4_budget_submit_01',
}
const canvasOutcomeArgs = { threadId: missingThread, activityId: 's4_outcome_activity_01', submissionId: missingResponse }
const journeyMissionBudgetArgs = { learningVoidId: missingVoid, idempotencyKey: 's4_budget_mission_01' }
const journeyCurrentBudgetArgs = { idempotencyKey: 's4_budget_current_01' }
const sessionStartBudgetArgs = { studySessionId: missingSession, expectedSessionRevision: 1, expectedContentRevision: 1, idempotencyKey: 's4_budget_study_start_01' }
const sessionDeliverBudgetArgs = { studySessionId: missingSession, idempotencyKey: 's4_budget_study_deliver_01' }

async function seedPilotClearFrontier(t: Backend): Promise<Input> {
  const { markerId } = await seedPilotRoots(t)
  await t.run(async (ctx) => {
    await ctx.db.insert('learnPilotInventoryFrontiers', {
      markerId, walkId: 'd1-slice-4-walk', depth: 0, data: '{}', expiresAt: CLOCK + 86_400_000,
    })
  })
  return { args: { markerId, walkId: 'd1-slice-4-walk' } }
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
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Slice 4 Lifecycle' })
  const createdVoid = await owner.mutation(api.learnV2Lifecycle.createLearningVoid, {
    folderId, title: 'Lifecycle Void', idempotencyKey: 's4_setup_lifecycle_void_01',
  })
  const createdBp = await owner.mutation(api.learnV2Lifecycle.createBlueprintDraft, {
    learningVoidId: createdVoid._id, expectedVoidRevision: 1, idempotencyKey: 's4_setup_lifecycle_bp_01',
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
  await t.run(ctx => ctx.db.patch(jobId, { status: 'blocked', terminalReason: 'provider_outcome_unknown', updatedAt: CLOCK }))
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: jobRevision } }
}
async function blueprintExpiredJobArgs(t: Backend): Promise<Input> {
  const { jobId } = await seedLeasedBlueprintJob(t)
  await t.run(ctx => ctx.db.patch(jobId, { leaseExpiresAt: CLOCK - 1_000 }))
  return {}
}
async function blueprintCommitCandidateArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision, sourceSnapshotId } = await seedRunningBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedJobRevision: jobRevision, candidate: validBlueprintCandidate(sourceSnapshotId) } }
}
async function blueprintFailArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, jobRevision } = await seedRunningBlueprintJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision: jobRevision, reason: 'provider_unavailable' } }
}

async function queuedSessionJobArgs(t: Backend): Promise<Input> {
  const { jobId } = await seedAcceptedPlan(t)
  return { args: { tokenIdentifier: userId, jobId, expectedRevision: 1 } }
}
async function leasedSessionJobArgs(t: Backend): Promise<Input> {
  const { jobId } = await seedAcceptedPlan(t)
  const lease = await t.mutation(internal.learnV2SessionContent.leaseSessionContentGeneration, {
    tokenIdentifier: userId, jobId, expectedRevision: 1,
  })
  if (lease.kind !== 'leased') throw new Error('Expected session-content job to lease')
  return { args: { tokenIdentifier: userId, jobId, leaseToken: lease.leaseToken, expectedRevision: lease.revision } }
}
async function runningSessionJobArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return { args: { tokenIdentifier: userId, jobId, leaseToken, expectedRevision } }
}
async function runningSessionProviderRespArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return {
    args: {
      tokenIdentifier: userId, jobId, leaseToken, expectedRevision,
      providerResponseId: 'resp-s4-1', providerResponseModel: 'google/gemini-2.5-flash',
    },
  }
}
async function runningSessionCommitArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision, snapshotId, excerptId } = await seedRunningSessionContentJob(t)
  return {
    args: {
      tokenIdentifier: userId, jobId, leaseToken, expectedRevision,
      candidateJson: sessionContentCandidateJson(snapshotId),
      verifierDecisionsJson: sessionContentVerifierJson(snapshotId, excerptId),
    },
  }
}
async function runningSessionTerminalizeArgs(t: Backend): Promise<Input> {
  const { jobId, leaseToken, expectedRevision } = await seedRunningSessionContentJob(t)
  return {
    args: {
      tokenIdentifier: userId, jobId, leaseToken, expectedRevision,
      reason: 'Synthetic generation failure', sessionStatus: 'generation_failed',
    },
  }
}
async function expiredSessionContentJobArgs(t: Backend): Promise<Input> {
  const { jobId } = await seedAcceptedPlan(t)
  await t.run(ctx => ctx.db.patch(jobId, {
    status: 'leased', leaseToken: 's4-expired-sc-lease', leaseExpiresAt: CLOCK - 1_000, attempts: 1,
  }))
  return {}
}

async function calReserveArgs(t: Backend): Promise<Input> {
  const scope = await seedCalibrationFixture(t)
  return { args: scope.makeReserveArgs(scope.objectiveId, 's4-cal-reserve') }
}
async function calDispatchedArgs(t: Backend): Promise<Input> {
  const scope = await seedCalibrationFixture(t, { reserve: true })
  return { args: { tokenIdentifier: userId, jobId: scope.jobId!, leaseToken: scope.leaseToken!, expectedRevision: scope.revision! } }
}
async function calFinishFailureArgs(t: Backend): Promise<Input> {
  const scope = await seedCalibrationFixture(t, { reserve: true })
  return { args: { tokenIdentifier: userId, jobId: scope.jobId!, leaseToken: scope.leaseToken!, outcome: 'not_dispatched' as const } }
}
async function calRecordAttemptArgs(t: Backend): Promise<Input> {
  const scope = await seedCalibrationFixture(t, { dispatch: true })
  return { args: scope.makeRecordArgs(scope.objectiveId, 's4-cal-attempt', scope.jobId!, scope.leaseToken!) }
}

async function calendarReserveArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'none')
  return { args: { userId, studySessionId: scope.firstSession._id, externalEventId: 'b00000000000000000011' } }
}
async function calendarClaimArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'reserving')
  return { args: { projectionId: scope.projectionId!, userId, leaseToken: 's4-cal-lease' } }
}
async function calendarCreatingLeaseArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'creating')
  return { args: { projectionId: scope.projectionId!, userId, leaseToken: 's4-cal-lease' } }
}
async function calendarCommitArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'creating')
  return {
    args: {
      projectionId: scope.projectionId!, userId, leaseToken: 's4-cal-lease',
      providerEtag: '"etag-s4-1"', providerVersion: '2026-10-05T10:00:00Z',
    },
  }
}
async function calendarReconcileNeededArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'projected')
  return { args: { projectionId: scope.projectionId!, userId } }
}
async function calendarRecordExternalArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'projected')
  return {
    args: {
      calendarConnectionId: scope.connectionId, externalEventId: 'b00000000000000000010',
      kind: 'moved', providerUpdatedAt: CLOCK + 5_000,
      proposedStartAt: scope.firstSession.scheduledStartAt + 3_600_000,
      proposedEndAt: (scope.firstSession.scheduledEndAt ?? scope.firstSession.scheduledStartAt + 1_800_000) + 3_600_000,
    },
  }
}
async function calendarExpireProposalsArgs(t: Backend): Promise<Input> {
  await seedConnectedCalendarFixture(t, 'expired_proposal')
  return {}
}
async function calendarSyncConnectionArgs(t: Backend): Promise<Input> {
  const scope = await seedConnectedCalendarFixture(t, 'projected')
  return {
    args: { userId, calendarConnectionId: scope.connectionId },
    outbound: [{
      method: 'GET', urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
      status: 200, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ items: [], nextSyncToken: 's4-sync-token-1' }),
    }],
  }
}
async function calendarMaintainArgs(t: Backend): Promise<Input> {
  await seedConnectedCalendarFixture(t, 'projected')
  return { args: { cursor: null } }
}

async function masteryRecordAttemptArgs(t: Backend): Promise<Input> {
  const scope = await seedLeasedMasteryFixture(t)
  const scoringInput = await t.query(internal.learnV2Mastery.getMasteryScoringInput, { tokenIdentifier: userId, ...scope.baseArgs })
  return {
    args: {
      tokenIdentifier: userId, ...scope.baseArgs,
      scorerVerdict: {
        scorerVersion, criterionResults: [{ key: 'accuracy', awarded: true }],
        misconceptionTags: [], verifierVersions: scoringInput.verifierVersions,
      },
      scoringJobId: scope.jobId, scoringLeaseToken: scope.leaseToken,
      providerResponseId: 'gen-s4-direct',
      scoredSourceSnapshotIds: scoringInput.sourceSnapshotIds,
      scoredContentRevisionPins: scoringInput.contentRevisionPins,
    },
  }
}

async function masteryBeginScoringArgs(t: Backend): Promise<Input> {
  const scope = await seedStartedMasteryFixture(t)
  return { args: { tokenIdentifier: userId, ...scope.baseArgs } }
}

async function masteryMarkDispatchedArgs(t: Backend): Promise<Input> {
  const scope = await seedLeasedMasteryFixture(t, false)
  return { args: { tokenIdentifier: userId, jobId: scope.jobId, leaseToken: scope.leaseToken } }
}

async function masteryAuthorizeIoArgs(t: Backend): Promise<Input> {
  const scope = await seedStartedCanvas(t)
  const begun = await t.mutation(internal.learnV2Mastery.beginMasteryScoring, {
    tokenIdentifier: userId,
    studySessionId: scope.studySessionId,
    expectedSessionRevision: 3,
    expectedContentRevision: 1,
    expectedPlanRecordRevision: 5,
    expectedBlueprintRecordRevision: 3,
    response: 'Earth attracts the apple due to gravity.',
    confidence: 4,
    idempotencyKey: 's4-auth-io-0001',
  })
  if (begun.kind !== 'acquired') throw new Error(`Expected acquired mastery job, got ${begun.kind}`)
  await t.run(async (ctx) => {
    await ctx.db.patch(begun.jobId, { providerPilotManifestVersion: 'adaptive-v2-pilot.v1' })
    const activity = await ctx.db.query('learningThreadActivities')
      .withIndex('by_userId_and_activityId', q => q.eq('userId', userId).eq('activityId', scope.activityId))
      .unique()
    if (!activity) throw new Error('Expected adaptive activity row')
    await ctx.db.patch(activity._id, { status: 'submitted' })
  })
  return {
    args: {
      tokenIdentifier: userId,
      jobId: begun.jobId,
      leaseToken: begun.leaseToken,
      stage: 'provider_dispatch' as const,
      adaptiveAdmission: {
        threadId: scope.threadId,
        activityId: scope.activityId,
        manifestVersion: 'adaptive-v2-pilot.v1',
      },
    },
  }
}

async function masteryRecordPayloadArgs(t: Backend): Promise<Input> {
  const scope = await seedLeasedMasteryFixture(t, false)
  await t.run(ctx => ctx.db.patch(scope.jobId, { providerMaxRequestBytes: 48_000 }))
  return {
    args: {
      tokenIdentifier: userId, jobId: scope.jobId, leaseToken: scope.leaseToken,
      requestDigest: `sha256:${'a'.repeat(64)}`, requestBytes: 128,
    },
  }
}

async function masteryRecoverExpiredArgs(t: Backend): Promise<Input> {
  const scope = await seedLeasedMasteryFixture(t, false)
  await t.run(ctx => ctx.db.patch(scope.jobId, { leaseExpiresAt: CLOCK - 10_000 }))
  return { args: {} }
}

async function masteryFinishFailureArgs(t: Backend): Promise<Input> {
  const scope = await seedLeasedMasteryFixture(t, false)
  return { args: { tokenIdentifier: userId, jobId: scope.jobId, leaseToken: scope.leaseToken, outcome: 'not_dispatched' as const } }
}

async function retentionPurgeLegacySourceArgs(t: Backend): Promise<Input> {
  const scope = await seedSourceFixture(t, 'user_accepted')
  return { args: { userId, sourceSnapshotId: scope.sourceSnapshotId } }
}

async function retentionPurgeSourceEvidenceArgs(t: Backend): Promise<Input> {
  const scope = await seedSourceFixture(t, 'user_accepted')
  return { args: { userId, sourceIdentityId: scope.sourceIdentityId, reason: 'source_deleted' as const } }
}

async function retentionPurgeFolderDocSourcesArgs(t: Backend): Promise<Input> {
  const scope = await seedRetentionDocContributionFixture(t)
  return { args: { userId, documentId: scope.documentId } }
}

async function docsRemoveFailedArgs(t: Backend): Promise<Input> {
  const scope = await seedDocFixture(t, 'failed')
  return { args: { id: scope.documentId } }
}

async function docActionsIngestDocArgs(t: Backend): Promise<Input> {
  const scope = await seedDocFixture(t, 'processing')
  return { args: { documentId: scope.documentId, userId, folderId: scope.folderId, filename: 'notes.md', sourceType: 'file' } }
}

async function docActionsIngestTextArgs(t: Backend): Promise<Input> {
  const scope = await seedDocFixture(t, 'processing')
  return {
    args: {
      documentId: scope.documentId, userId, folderId: scope.folderId, filename: 'notes.md',
      text: 'Gravity attracts masses toward each other.',
    },
    outbound: [ingestTextR2Put],
  }
}

async function foldersRunDeletionBatchArgs(t: Backend): Promise<Input> {
  const scope = await seedActiveFolderDeletionJob(t, CLOCK)
  return { args: { jobId: scope.jobId, generation: 1 } }
}

async function foldersResumeStaleArgs(t: Backend): Promise<Input> {
  await seedActiveFolderDeletionJob(t, CLOCK - 20 * 60_000)
  return { args: {} }
}

const allSetup: Record<string, (t: Backend) => Promise<Input>> = {
  ...accountDeletionSetup,
  ...adaptiveAndRetentionSetup,
  ...audioSetup,
  ...workspaceAndCronsSetup,
  ...nitroRoutesSetup,
  ...d2MissingSetup,
  // 25 + 8 = 33 new Slice 5 versioned learnV2Teaching endpoints (disabled while capabilities off).
  'teaching-record-assistance-use-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { identity: learner, args: { contract: CONTRACT, studySessionId: g.studySessionId, expectedSessionRevision: 1, kind: 'substantive_hint' } }
  },
  'teaching-record-assistance-use-subtransaction-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { contract: CONTRACT, studySessionId: g.studySessionId, expectedSessionRevision: 1, kind: 'substantive_hint' } }
  },
  'scheduled-teaching-record-assistance-use-subtransaction-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { contract: CONTRACT, studySessionId: g.studySessionId, expectedSessionRevision: 1, kind: 'substantive_hint' } }
  },
  'teaching-submit-mastery-attempt-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, studySessionId: g.studySessionId, expectedSessionRevision: 1,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-mastery-01',
      },
    }
  },
  'teaching-begin-treatment-mastery-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        contract: CONTRACT, tokenIdentifier: userId, studySessionId: g.studySessionId, expectedSessionRevision: 1,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-begin-01',
      },
    }
  },
  'scheduled-teaching-begin-treatment-mastery-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        contract: CONTRACT, tokenIdentifier: userId, studySessionId: g.studySessionId, expectedSessionRevision: 1,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-begin-02',
      },
    }
  },
  'teaching-get-treatment-mastery-scoring-input-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        tokenIdentifier: userId, jobId: g.jobId, leaseToken: 's5-off-lease-01',
        studySessionId: g.studySessionId, expectedSessionRevision: 1, expectedContentRevision: 1,
        expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-input-01',
      },
    }
  },
  'teaching-transition-treatment-mastery-scoring-job-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { action: 'authorize', tokenIdentifier: userId, jobId: g.jobId, leaseToken: 's5-off-lease-01', stage: 'provider_dispatch' } }
  },
  'scheduled-teaching-transition-treatment-mastery-scoring-job-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { action: 'authorize', tokenIdentifier: userId, jobId: g.jobId, leaseToken: 's5-off-lease-01', stage: 'provider_dispatch' } }
  },
  'teaching-record-treatment-mastery-attempt-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        tokenIdentifier: userId, studySessionId: g.studySessionId, expectedSessionRevision: 1,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-record-01',
        scorerVerdict: { scorerVersion: 'learn-v2.mastery-scorer.v1', criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [], verifierVersions: [] },
        scoringJobId: g.jobId, scoringLeaseToken: 's5-off-lease-01', scoredSourceSnapshotIds: [], scoredContentRevisionPins: [],
      },
    }
  },
  'scheduled-teaching-record-treatment-mastery-attempt-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        tokenIdentifier: userId, studySessionId: g.studySessionId, expectedSessionRevision: 1,
        expectedContentRevision: 1, expectedPlanRecordRevision: 1, expectedBlueprintRecordRevision: 1,
        response: 'Gravity attracts masses.', confidence: 3, idempotencyKey: 's5-off-record-02',
        scorerVerdict: { scorerVersion: 'learn-v2.mastery-scorer.v1', criterionResults: [{ key: 'accuracy', awarded: true }], misconceptionTags: [], verifierVersions: [] },
        scoringJobId: g.jobId, scoringLeaseToken: 's5-off-lease-01', scoredSourceSnapshotIds: [], scoredContentRevisionPins: [],
      },
    }
  },
  'teaching-recover-treatment-mastery-scoring-job-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { userId, jobId: g.jobId } }
  },
  'scheduled-teaching-recover-treatment-mastery-scoring-job-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { userId, jobId: g.jobId } }
  },
  'teaching-submit-calibration-attempt-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, blueprintRevisionId: g.blueprintRevisionId, objectiveId: g.objectiveId,
        expectedBlueprintRecordRevision: 1, expectedVoidRevision: 1,
        response: 'Velocity is displacement over time.', confidence: 3, idempotencyKey: 's5-off-cal-01',
      },
    }
  },
  'teaching-complete-calibration-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, blueprintRevisionId: g.blueprintRevisionId,
        expectedBlueprintRecordRevision: 1, expectedVoidRevision: 1, idempotencyKey: 's5-off-cal-done-01',
      },
    }
  },
  'teaching-transition-treatment-calibration-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        action: 'reserve', contract: CONTRACT, tokenIdentifier: userId,
        blueprintRevisionId: g.blueprintRevisionId, objectiveId: g.objectiveId,
        expectedBlueprintRecordRevision: 1, expectedVoidRevision: 1,
        response: 'Velocity is displacement over time.', confidence: 3, idempotencyKey: 's5-off-cal-tr-01',
      },
    }
  },
  'scheduled-teaching-transition-treatment-calibration-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        action: 'reserve', contract: CONTRACT, tokenIdentifier: userId,
        blueprintRevisionId: g.blueprintRevisionId, objectiveId: g.objectiveId,
        expectedBlueprintRecordRevision: 1, expectedVoidRevision: 1,
        response: 'Velocity is displacement over time.', confidence: 3, idempotencyKey: 's5-off-cal-tr-02',
      },
    }
  },
  'teaching-get-treatment-calibration-scoring-input-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      args: {
        tokenIdentifier: userId, jobId: g.jobId, leaseToken: 's5-off-lease-01',
        blueprintRevisionId: g.blueprintRevisionId, objectiveId: g.objectiveId,
        response: 'Velocity is displacement over time.',
      },
    }
  },
  'teaching-enroll-measurement-prospect-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { identity: learner, args: { contract: CONTRACT, target: { kind: 'session', studySessionId: g.studySessionId } } }
  },
  'teaching-grant-assessment-delivery-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, version: publicApiVersion, assessmentOpportunityId: g.opportunityId,
        expectedRevision: 1, idempotencyKey: 's5-off-grant-01', flow: 'today',
      },
    }
  },
  'teaching-get-assessment-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { identity: learner, args: { contract: CONTRACT, version: publicApiVersion, assessmentOpportunityId: g.opportunityId, flow: 'today' } }
  },
  'teaching-get-assessment-state-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { identity: learner, args: { contract: CONTRACT, version: publicApiVersion, assessmentOpportunityId: g.opportunityId, flow: 'today' } }
  },
  'teaching-accept-response-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT,
        submission: {
          version: responseContractVersion,
          idempotencyKey: 's5-off-resp-01',
          response: {
            target: { responseSlotId: g.responseSlotId },
            expectedRevision: 1,
            payload: { kind: 'text', text: 'Gravity attracts masses.' },
          },
        },
      },
    }
  },
  'teaching-get-response-state-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { identity: learner, args: { contract: CONTRACT, target: { assessmentOpportunityId: g.opportunityId } } }
  },
  'teaching-terminalize-response-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT, version: publicApiVersion, target: { responseSlotId: g.responseSlotId },
        expectedRevision: 1, reason: 'abandoned', idempotencyKey: 's5-off-term-01',
      },
    }
  },
  'teaching-accept-mastery-submission-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: {
        contract: CONTRACT,
        submission: {
          version: responseContractVersion,
          idempotencyKey: 's5-off-sub-01',
          response: {
            target: { assessmentOpportunityId: g.opportunityId },
            expectedRevision: 1,
            payload: { kind: 'text', text: 'Gravity attracts masses.' },
          },
        },
      },
    }
  },
  'teaching-score-mastery-submission-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return {
      identity: learner,
      args: { contract: CONTRACT, version: publicApiVersion, submissionId: g.submissionId, idempotencyKey: 's5-off-score-01' },
    }
  },
  'teaching-transition-treatment-sealed-mastery-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { action: 'begin', tokenIdentifier: userId, submissionId: g.submissionId } }
  },
  'scheduled-teaching-transition-treatment-sealed-mastery-scoring-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { action: 'begin', tokenIdentifier: userId, submissionId: g.submissionId } }
  },
  'teaching-get-treatment-sealed-mastery-scoring-input-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { tokenIdentifier: userId, submissionId: g.submissionId } }
  },
  'teaching-get-treatment-mastery-submission-scoring-state-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { tokenIdentifier: userId, submissionId: g.submissionId } }
  },
  'teaching-recover-treatment-due-work-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { userId, workId: g.workId } }
  },
  'scheduled-teaching-recover-treatment-due-work-off': async (t) => {
    const g = await seedSlice5Graph(t)
    return { args: { userId, workId: g.workId } }
  },

  // Pilot retirement.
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

  // Data export + Nitro export.
  'data-export-get-user-data-page': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: { collection: 'studyPlans', paginationOpts: { cursor: null, numItems: 8 }, authorizationId },
    }
  },
  'nitro-export-me': async (t: Backend): Promise<Input> => {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    await seedOrdinaryCanvasGraph(t, ownerId)
    return { identity, request: { method: 'GET', path: '/api/export/me', headers: { cookie, origin: SITE } } }
  },
  'nitro-rag-chat': async (t: Backend): Promise<Input> => {
    const { cookie, identity, userId: ownerId } = await signedBetterAuthSession(t)
    const { folderId } = await seedOrdinaryCanvasGraph(t, ownerId)
    return {
      identity,
      request: {
        method: 'POST',
        path: '/api/rag/chat',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' },
        body: JSON.stringify({
          query: 'Explain equal groups',
          model: 'openai/gpt-4o-mini',
          folderId,
          stream: false,
          scope: { folderIds: [folderId] },
        }),
      },
      outbound: [
        {
          method: 'POST',
          urlPrefix: 'https://api.cloudflare.com/client/v4/accounts/ci-only-cf-account-000000000000/autorag/rags/ci-only-ai-search/search',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ success: true, result: { search_query: 'Explain equal groups', data: [] } }),
        },
        {
          method: 'POST',
          urlPrefix: 'https://gateway.ai.cloudflare.com/',
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: 'gen-rag-parity-1',
            model: 'openai/gpt-4o-mini',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'No matching excerpts found.' } }],
            usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
          }),
        },
      ],
    }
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
    return { identity: learner, args: { learningVoidId, idempotencyKey: 'd1-slice4-journey-01' } }
  },
  'journey-get-current-mission-delivery': async (t: Backend): Promise<Input> => {
    await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { idempotencyKey: 'd1-slice4-journey-02' } }
  },
  'journey-deliver-mission-within-budget': async (): Promise<Input> => ({ args: journeyMissionBudgetArgs }),
  'scheduled-journey-deliver-mission-within-budget': async (): Promise<Input> => ({ args: journeyMissionBudgetArgs }),
  'journey-deliver-current-mission-within-budget': async (): Promise<Input> => ({ args: journeyCurrentBudgetArgs }),
  'scheduled-journey-deliver-current-mission-within-budget': async (): Promise<Input> => ({ args: journeyCurrentBudgetArgs }),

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
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 's4_attach_canvas_01' } }
  },
  'canvas-prepare-session': async (t: Backend): Promise<Input> => {
    const graph = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 's4_prepare_canvas_01' } }
  },
  'canvas-start-session': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { studySessionId: attached.studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 's4_start_canvas_01' } }
  },
  'canvas-submit-response': async (t: Backend): Promise<Input> => {
    const started = await seedStartedCanvas(t)
    return {
      identity: learner,
      args: {
        threadId: started.threadId, activityId: started.activityId, studySessionId: started.studySessionId,
        expectedSessionRevision: 3, expectedRevision: started.threadRevision,
        response: 'Earth attracts the apple because gravity pulls masses together.', confidence: 4, idempotencyKey: 's4_submit_canvas_01',
      },
    }
  },
  'canvas-report-render-failure': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, activityId: attached.activityId, expectedPlanRevision: 1, reasonCode: 'renderer_unavailable' } }
  },
  'canvas-get-delivery': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId, idempotencyKey: 's4_canvas_delivery_01' } }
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

  // Adaptive core / experiment / routing.
  'adaptive-get-memory': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-get-thread': async (t: Backend): Promise<Input> => {
    const { threadId } = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId } }
  },
  'adaptive-list-resume-candidates': async (t: Backend): Promise<Input> => {
    await seedAttachedCanvas(t)
    return { identity: learner, args: {} }
  },
  'adaptive-apply-override': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.recordDiagnosticRendered, {
      threadId: diag.threadId, activityId: diag.activityId,
    })
    return {
      identity: learner,
      args: { threadId: diag.threadId, activityId: diag.activityId, option: 'time_25', expectedRevision: diag.revision, idempotencyKey: 's4_apply_override_01' },
    }
  },
  'adaptive-end-thread': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    return {
      identity: learner,
      args: { threadId: diag.threadId, expectedRevision: diag.revision, idempotencyKey: 's5_end_thread_01' },
    }
  },
  'adaptive-submit-response': async (t: Backend): Promise<Input> => {
    const started = await seedStartedCanvas(t)
    const response = 'Earth attracts the apple because gravity pulls masses together.'
    const idempotencyKey = 's4_adaptive_submit_response_01'
    const requestFingerprint = `sha256:${createHash('sha256').update(JSON.stringify({
      command: 'submitMasteryAttempt', studySessionId: String(started.studySessionId),
      expectedSessionRevision: 3, expectedContentRevision: 1, expectedPlanRecordRevision: 5,
      expectedBlueprintRecordRevision: 3, response, confidence: 4,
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
        leaseToken: 's4-adaptive-submit-lease', leaseExpiresAt: CLOCK - 60_000, attempts: 1,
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
        expectedSessionRevision: 3, expectedContentRevision: 1, expectedPlanRecordRevision: 5,
        expectedBlueprintRecordRevision: 3, response, confidence: 4, idempotencyKey,
      },
    }
  },
  'adaptive-experiment-assign': async (t: Backend): Promise<Input> => {
    const attached = await seedAttachedCanvas(t)
    return { identity: learner, args: { threadId: attached.threadId } }
  },
  'adaptive-routing-decide-next': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.recordDiagnosticRendered, {
      threadId: diag.threadId, activityId: diag.activityId,
    })
    const submitted = await t.withIdentity(learner).mutation(api.learnAdaptiveRecovery.submitDiagnosticResponse, {
      threadId: diag.threadId, activityId: diag.activityId, expectedRevision: diag.revision,
      response: 'Energy is conserved in closed systems.', idempotencyKey: 's4_setup_submit_diag_01',
    })
    if (submitted.kind !== 'ok') throw new Error(`Expected submitDiagnosticResponse ok, got ${submitted.kind}`)
    return {
      identity: learner,
      args: { threadId: diag.threadId, expectedRevision: submitted.revision, idempotencyKey: 's4_decide_next_01' },
    }
  },

  // Blueprints.
  'blueprints-configure-intent': async (t: Backend): Promise<Input> => {
    const { blueprintRevisionId } = await seedDraftVoidAndBlueprint(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId, expectedBlueprintRecordRevision: 1, desiredOutcome: 'Master thermodynamics',
        mode: 'understand', desiredDepth: 'working', sourcePolicy: 'web_only', targetLocalDate: null,
        sessionMinutes: 25, idempotencyKey: 's4_bp_intent_01',
      },
    }
  },
  'blueprints-start-generation': async (t: Backend): Promise<Input> => {
    const bp = await seedBlueprintSourceReview(t)
    return {
      identity: learner,
      args: {
        learningVoidId: bp.learningVoidId, blueprintRevisionId: bp.blueprintRevisionId,
        expectedVoidRevision: 2, expectedBlueprintRecordRevision: 2, idempotencyKey: 's4_bp_start_01',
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

  // Plans.
  'plans-create-preview': async (t: Backend): Promise<Input> => {
    const scope = await seedPlanBlueprint(t)
    return {
      identity: learner,
      args: {
        learningVoidId: scope.learningVoidId, blueprintRevisionId: scope.blueprintRevisionId,
        expectedVoidRevision: 5, expectedBlueprintRecordRevision: 4, idempotencyKey: 's4-plan-create',
        schedulingInput: planSchedulingInput,
      },
    }
  },
  'plans-get-preview': async (t: Backend): Promise<Input> => {
    const scope = await seedPlanPreview(t)
    return { identity: learner, args: { studyPlanRevisionId: scope.studyPlanRevisionId } }
  },
  'plans-edit-preview': async (t: Backend): Promise<Input> => {
    const scope = await seedPlanPreview(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId, expectedPlanRecordRevision: 1, expectedVoidRevision: 5,
        expectedBlueprintRecordRevision: 4, changeReason: 'session_length_changed', idempotencyKey: 's4-plan-edit',
        schedulingInput: { ...planSchedulingInput, sessionMinutes: 45 },
      },
    }
  },
  'plans-accept-preview': async (t: Backend): Promise<Input> => {
    const scope = await seedPlanPreview(t)
    return {
      identity: learner,
      args: {
        studyPlanRevisionId: scope.studyPlanRevisionId, expectedVoidRevision: 5, expectedPlanRecordRevision: 1,
        idempotencyKey: 's4-plan-accept',
      },
    }
  },
  'plans-mark-expired-sessions-missed': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, { scheduledStartAt: CLOCK - 7_200_000, scheduledEndAt: CLOCK - 3_600_000 }))
    return { identity: learner, args: { learningVoidId: scope.learningVoidId, idempotencyKey: 's4-plan-bulk-missed' } }
  },
  'plans-mark-study-session-missed': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, { scheduledStartAt: CLOCK - 7_200_000, scheduledEndAt: CLOCK - 3_600_000 }))
    return {
      identity: learner,
      args: { studySessionId: scope.firstSession._id, expectedSessionRevision: scope.firstSession.revision, idempotencyKey: 's4-plan-single-missed' },
    }
  },
  'plans-reflow-future-incomplete': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    return {
      identity: learner,
      args: { studyPlanRevisionId: scope.studyPlanRevisionId, expectedPlanRecordRevision: 2, idempotencyKey: 's4-plan-reflow' },
    }
  },
  'plans-mark-expired-within-budget': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, { scheduledStartAt: CLOCK - 7_200_000, scheduledEndAt: CLOCK - 3_600_000 }))
    return { identity: learner, args: { learningVoidId: scope.learningVoidId, idempotencyKey: 's4-plan-expiry-budget' } }
  },
  'scheduled-plans-mark-expired-within-budget': async (): Promise<Input> => ({
    args: { learningVoidId: missingVoid, idempotencyKey: 's4-sched-plan-expiry-budget' },
  }),
  'plans-mark-session-missed-within-budget': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    await t.run(ctx => ctx.db.patch(scope.firstSession._id, { scheduledStartAt: CLOCK - 7_200_000, scheduledEndAt: CLOCK - 3_600_000 }))
    return {
      identity: learner,
      args: { studySessionId: scope.firstSession._id, expectedSessionRevision: scope.firstSession.revision, idempotencyKey: 's4-plan-missed-budget' },
    }
  },
  'scheduled-plans-mark-session-missed-within-budget': async (): Promise<Input> => ({
    args: { studySessionId: missingSession, expectedSessionRevision: 1, idempotencyKey: 's4-sched-plan-missed-budget' },
  }),
  'plans-reflow-within-budget': async (t: Backend): Promise<Input> => {
    const scope = await seedAcceptedPlan(t)
    return {
      identity: learner,
      args: { studyPlanRevisionId: scope.studyPlanRevisionId, expectedPlanRecordRevision: 2, idempotencyKey: 's4-plan-reflow-budget' },
    }
  },
  'scheduled-plans-reflow-within-budget': async (): Promise<Input> => ({
    args: { studyPlanRevisionId: missingPlanRevision, expectedPlanRecordRevision: 1, idempotencyKey: 's4-sched-plan-reflow-budget' },
  }),

  // Map calibration.
  'map-accept-blueprint': async (t: Backend): Promise<Input> => {
    const scope = await seedMapReviewFixture(t)
    return {
      identity: learner,
      args: { blueprintRevisionId: scope.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 's4-accept-map' },
    }
  },
  'map-replace-draft': async (t: Backend): Promise<Input> => {
    const scope = await seedMapReviewFixture(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId: scope.blueprintRevisionId, expectedRecordRevision: 2, expectedVoidRevision: 2, idempotencyKey: 's4-replace-map',
        candidate: {
          version: 'learn-v2.blueprint-candidate.v1', generatorVersion: 'learn-v2.map-edit.v1',
          milestones: [
            { key: 'm1', order: 0, title: 'Milestone 1' },
            { key: 'm2', order: 1, title: 'Milestone 2' },
            { key: 'm3', order: 2, title: 'Milestone 3' },
          ],
          objectives: [0, 1, 2, 3, 4, 5].map(o => ({
            key: `o${o + 1}`, milestoneKey: `m${Math.floor(o / 2) + 1}`, order: o,
            title: `Updated objective ${o + 1}`, capability: `Explain topic ${o + 1} clearly`,
            estimatedMinutes: 30, depth: 'working' as const, coverage: 'strong' as const,
            sourceSnapshotIds: [scope.sourceSnapshotId], prerequisiteObjectiveKeys: [],
          })),
        },
      },
    }
  },
  'cal-complete': async (t: Backend): Promise<Input> => {
    const scope = await seedCalibrationFixture(t, { recordAttempts: 3 })
    return {
      identity: learner,
      args: { blueprintRevisionId: scope.blueprintRevisionId, expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3, idempotencyKey: 's4-cal-complete' },
    }
  },
  'cal-get-scoring-input': async (t: Backend): Promise<Input> => {
    const scope = await seedCalibrationFixture(t, { dispatch: true })
    return {
      args: {
        tokenIdentifier: userId, jobId: scope.jobId!, leaseToken: scope.leaseToken!,
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.objectiveId,
        response: 'Gravity attracts masses proportionally.',
      },
    }
  },
  'cal-submit-attempt': async (t: Backend): Promise<Input> => {
    const scope = await seedCalibrationFixture(t)
    return {
      identity: learner,
      args: {
        blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.objectiveId,
        expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3,
        response: 'Gravity attracts masses proportionally.', confidence: 4, idempotencyKey: 's4-cal-submit-0001',
      },
      outbound: [{
        method: 'POST', urlPrefix: 'https://gateway.ai.cloudflare.com/', status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'gen-s4-cal-1', model: 'ci-only-calibration-model',
          choices: [{
            index: 0, finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify({ criterionResults: [{ key: 'accuracy', awarded: true, rationale: 'Matches the source evidence.' }] }) },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      }],
    }
  },
  'cal-reserve-scoring': calReserveArgs,
  'scheduled-cal-reserve-scoring': calReserveArgs,
  'cal-mark-dispatched': calDispatchedArgs,
  'scheduled-cal-mark-dispatched': calDispatchedArgs,
  'cal-finish-failure': calFinishFailureArgs,
  'scheduled-cal-finish-failure': calFinishFailureArgs,
  'cal-record-attempt': calRecordAttemptArgs,
  'scheduled-cal-record-attempt': calRecordAttemptArgs,
  'cal-accept-submission-inert': async (t: Backend): Promise<Input> => {
    const scope = await seedCalibrationFixture(t)
    return {
      identity: learner,
      args: {
        tokenIdentifier: userId, blueprintRevisionId: scope.blueprintRevisionId, objectiveId: scope.objectiveId,
        expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3,
        response: 'Gravity attracts masses proportionally.', confidence: 4, idempotencyKey: 's4-cal-accept-sub',
      },
    }
  },
  'scheduled-cal-accept-submission-inert': async (): Promise<Input> => ({
    args: {
      tokenIdentifier: userId, blueprintRevisionId: missingBlueprintRevision, objectiveId: missingObjective,
      expectedBlueprintRecordRevision: 3, expectedVoidRevision: 3,
      response: 'Gravity attracts masses proportionally.', confidence: 4, idempotencyKey: 's4-cal-accept-sub',
    },
  }),

  // Session content.
  'session-get-content': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId } }
  },
  'session-start-study': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return {
      identity: learner,
      args: { studySessionId, expectedSessionRevision: 2, expectedContentRevision: 1, idempotencyKey: 's4_start_study_01', entryPoint: 'today' },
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
        userId, learningVoidId: graph.learningVoidId, blueprintRevisionId: graph.blueprintRevisionId,
        studyPlanRevisionId: graph.studyPlanRevisionId, studySessionId: graph.studySessionId,
        type: 'session_content_generation', status: 'failed', revision: 1, idempotencyKey: 'd1-slice4-retry-prior',
        requestFingerprint: 'd1-slice4-retry-prior-fp', dispatchSupportingSourceSnapshotIds: [graph.sourceSnapshotId],
        attempts: 1, createdAt: CLOCK - 10_000, updatedAt: CLOCK - 5_000,
      })
    })
    return { identity: learner, args: { studySessionId: graph.studySessionId, expectedSessionRevision: 2, idempotencyKey: 'd1-slice4-retry-01' } }
  },
  'session-get-content-delivery': async (t: Backend): Promise<Input> => {
    const { studySessionId } = await seedOrdinaryCanvasGraph(t)
    return { identity: learner, args: { studySessionId, idempotencyKey: 's4_session_delivery_01' } }
  },
  'session-start-study-within-budget': async (): Promise<Input> => ({ args: sessionStartBudgetArgs }),
  'scheduled-session-start-study-within-budget': async (): Promise<Input> => ({ args: sessionStartBudgetArgs }),
  'session-deliver-study-within-budget': async (): Promise<Input> => ({ args: sessionDeliverBudgetArgs }),
  'scheduled-session-deliver-study-within-budget': async (): Promise<Input> => ({ args: sessionDeliverBudgetArgs }),
  'session-lease-generation': queuedSessionJobArgs,
  'scheduled-session-lease-generation': queuedSessionJobArgs,
  'session-begin-generation': leasedSessionJobArgs,
  'scheduled-session-begin-generation': leasedSessionJobArgs,
  'session-mark-dispatch-started': runningSessionJobArgs,
  'scheduled-session-mark-dispatch-started': runningSessionJobArgs,
  'session-record-provider-response': runningSessionProviderRespArgs,
  'scheduled-session-record-provider-response': runningSessionProviderRespArgs,
  'session-mark-verifier-started': runningSessionJobArgs,
  'scheduled-session-mark-verifier-started': runningSessionJobArgs,
  'session-commit-candidate': runningSessionCommitArgs,
  'scheduled-session-commit-candidate': runningSessionCommitArgs,
  'session-terminalize-generation': runningSessionTerminalizeArgs,
  'scheduled-session-terminalize-generation': runningSessionTerminalizeArgs,
  'session-get-generation-input': runningSessionJobArgs,
  'session-execute-generation': queuedSessionJobArgs,
  'scheduled-session-execute-generation': queuedSessionJobArgs,
  'session-recover-expired-jobs': expiredSessionContentJobArgs,
  'scheduled-session-recover-expired-jobs': expiredSessionContentJobArgs,
  'cron-recover-expired-session-content-jobs': expiredSessionContentJobArgs,

  // Calendar.
  'calendar-get-status': async (t: Backend): Promise<Input> => {
    await seedConnectedCalendarFixture(t, 'none')
    return { identity: learner, args: {} }
  },
  'calendar-list-projections': async (t: Backend): Promise<Input> => {
    await seedConnectedCalendarFixture(t, 'projected')
    return { identity: learner, args: {} }
  },
  'calendar-get-projection-input': async (t: Backend): Promise<Input> => {
    const scope = await seedConnectedCalendarFixture(t, 'none')
    return { args: { userId, studySessionId: scope.firstSession._id } }
  },
  'calendar-project-session': async (t: Backend): Promise<Input> => {
    const scope = await seedConnectedCalendarFixture(t, 'none')
    return {
      identity: learner,
      args: { studySessionId: scope.firstSession._id },
      outbound: [
        {
          method: 'POST', url: 'https://www.googleapis.com/calendar/v3/freeBusy', status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ calendars: { primary: { busy: [] } } }),
        },
        {
          method: 'POST', urlPrefix: 'https://www.googleapis.com/calendar/v3/calendars/primary/events', status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'b00000000000000000012', etag: '"etag-s4-2"' }),
        },
      ],
    }
  },
  'calendar-reserve-projection': calendarReserveArgs,
  'scheduled-calendar-reserve-projection': calendarReserveArgs,
  'calendar-claim-provider-create': calendarClaimArgs,
  'scheduled-calendar-claim-provider-create': calendarClaimArgs,
  'calendar-mark-ambiguous': calendarCreatingLeaseArgs,
  'scheduled-calendar-mark-ambiguous': calendarCreatingLeaseArgs,
  'calendar-commit-projection': calendarCommitArgs,
  'scheduled-calendar-commit-projection': calendarCommitArgs,
  'calendar-mark-failed': calendarCreatingLeaseArgs,
  'scheduled-calendar-mark-failed': calendarCreatingLeaseArgs,
  'calendar-mark-reconciliation-needed': calendarReconcileNeededArgs,
  'scheduled-calendar-mark-reconciliation-needed': calendarReconcileNeededArgs,

  // Calendar reconciliation.
  'calendar-reconcile-list-proposals': async (t: Backend): Promise<Input> => {
    await seedConnectedCalendarFixture(t, 'proposal')
    return { identity: learner, args: {} }
  },
  'calendar-reconcile-reject-proposal': async (t: Backend): Promise<Input> => {
    const scope = await seedConnectedCalendarFixture(t, 'proposal')
    return { identity: learner, args: { proposalId: scope.proposalId! } }
  },
  'calendar-reconcile-expire-proposals': calendarExpireProposalsArgs,
  'scheduled-calendar-reconcile-expire-proposals': calendarExpireProposalsArgs,
  'cron-calendar-reconcile-expire-proposals': calendarExpireProposalsArgs,
  'calendar-reconcile-record-external': calendarRecordExternalArgs,
  'scheduled-calendar-reconcile-record-external': calendarRecordExternalArgs,
  'calendar-reconcile-sync': calendarSyncConnectionArgs,
  'scheduled-calendar-reconcile-sync': calendarSyncConnectionArgs,
  'calendar-reconcile-maintain': calendarMaintainArgs,
  'scheduled-calendar-reconcile-maintain': calendarMaintainArgs,
  'cron-calendar-reconcile-maintain': async (t: Backend): Promise<Input> => {
    await seedConnectedCalendarFixture(t, 'projected')
    return {}
  },

  // Mastery (affected via executeSessionContentGeneration).
  'mastery-commit-sealed-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, submissionId: missingResponse, executionId: missingExecution },
  }),
  'scheduled-mastery-commit-sealed-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, submissionId: missingResponse, executionId: missingExecution },
  }),
  'mastery-record-attempt': masteryRecordAttemptArgs,
  'scheduled-mastery-record-attempt': masteryRecordAttemptArgs,
  'mastery-score-submission-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { version: publicApiVersion, submissionId: missingResponse, idempotencyKey: 's4-score-sub' } }
  },
  'mastery-submit-attempt': async (t: Backend): Promise<Input> => {
    const scope = await seedStartedMasteryFixture(t)
    return { identity: learner, args: scope.baseArgs, outbound: openRouterMasteryOutbound }
  },
  'mastery-record-assistance': async (t: Backend): Promise<Input> => {
    const scope = await seedStartedMasteryFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, expectedSessionRevision: 3, kind: 'substantive_hint' } }
  },
  'mastery-record-assistance-subtx-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { studySessionId: missingSession, expectedSessionRevision: 1, kind: 'substantive_hint' } }
  },
  'scheduled-mastery-record-assistance-subtx-inert': async (): Promise<Input> => ({
    args: { studySessionId: missingSession, expectedSessionRevision: 1, kind: 'substantive_hint' },
  }),
  'mastery-begin-scoring': masteryBeginScoringArgs,
  'scheduled-mastery-begin-scoring': masteryBeginScoringArgs,
  'mastery-mark-dispatched': masteryMarkDispatchedArgs,
  'scheduled-mastery-mark-dispatched': masteryMarkDispatchedArgs,
  'mastery-authorize-io-inert': masteryAuthorizeIoArgs,
  'scheduled-mastery-authorize-io-inert': masteryAuthorizeIoArgs,
  'mastery-record-payload': masteryRecordPayloadArgs,
  'scheduled-mastery-record-payload': masteryRecordPayloadArgs,
  'mastery-recover-expired': masteryRecoverExpiredArgs,
  'scheduled-mastery-recover-expired': masteryRecoverExpiredArgs,
  'cron-mastery-recover-expired': async (t: Backend): Promise<Input> => {
    const scope = await seedLeasedMasteryFixture(t, false)
    await t.run(ctx => ctx.db.patch(scope.jobId, { leaseExpiresAt: CLOCK - 10_000 }))
    return {}
  },
  'mastery-finish-failure': masteryFinishFailureArgs,
  'scheduled-mastery-finish-failure': masteryFinishFailureArgs,
  'mastery-get-scoring-input': async (t: Backend): Promise<Input> => {
    const scope = await seedStartedMasteryFixture(t)
    return { args: { tokenIdentifier: userId, ...scope.baseArgs } }
  },
  'mastery-accept-within-budget': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: masteryAcceptArgs }
  },
  'scheduled-mastery-accept-within-budget': async (): Promise<Input> => ({ args: masteryAcceptArgs }),
  'mastery-accept-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { submission: masteryAcceptArgs.submission } }
  },
  'mastery-register-sealed-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, submissionId: missingResponse, receiptJson: '{}' },
  }),
  'scheduled-mastery-register-sealed-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, submissionId: missingResponse, receiptJson: '{}' },
  }),
  'mastery-compat-within-budget': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: masteryCompatArgs }
  },
  'scheduled-mastery-compat-within-budget': async (): Promise<Input> => ({ args: masteryCompatArgs }),
  'mastery-accept-compat-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: masteryCompatArgs }
  },
  'scheduled-mastery-accept-compat-inert': async (): Promise<Input> => ({ args: masteryCompatArgs }),
  'mastery-stored-today-within-budget': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: masteryStoredTodayArgs }
  },
  'scheduled-mastery-stored-today-within-budget': async (): Promise<Input> => ({ args: masteryStoredTodayArgs }),
  'mastery-stored-today-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: masteryStoredTodayArgs }
  },
  'scheduled-mastery-stored-today-inert': async (): Promise<Input> => ({ args: masteryStoredTodayArgs }),

  // Retention, sources, documents, document actions/imports, and folders (affected via purgeDependentJob).
  'retention-purge-legacy-source': retentionPurgeLegacySourceArgs,
  'scheduled-retention-purge-legacy-source': retentionPurgeLegacySourceArgs,
  'retention-purge-source-evidence': retentionPurgeSourceEvidenceArgs,
  'scheduled-retention-purge-source-evidence': retentionPurgeSourceEvidenceArgs,
  'retention-purge-folder-doc-sources': retentionPurgeFolderDocSourcesArgs,
  'scheduled-retention-purge-folder-doc-sources': retentionPurgeFolderDocSourcesArgs,
  'sources-accept': async (t: Backend): Promise<Input> => {
    const scope = await seedSourceFixture(t, 'evaluated')
    return { identity: learner, args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 's4-accept-source' } }
  },
  'sources-reject': async (t: Backend): Promise<Input> => {
    const scope = await seedSourceFixture(t, 'evaluated')
    return { identity: learner, args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 's4-reject-source' } }
  },
  'sources-mark-unavailable': async (t: Backend): Promise<Input> => {
    const scope = await seedSourceFixture(t, 'user_accepted')
    return {
      identity: learner,
      args: { sourceSnapshotId: scope.sourceSnapshotId, expectedRevision: 1, idempotencyKey: 's4-unavailable-source', reason: 'source_deleted' },
    }
  },
  'docs-create': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 docs create' })
    const fileId = await t.run(ctx => ctx.storage.store(new Blob(['hello parity'], { type: 'text/plain' })))
    return { identity: learner, args: { folderId, filename: 'notes.txt', fileId, fileSize: 12 } }
  },
  'docs-create-source': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 docs source' })
    return { identity: learner, args: { folderId, filename: 'video', sourceType: 'youtube', sourceUrl: 'https://youtu.be/dQw4w9WgXcQ' } }
  },
  'docs-create-text': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 docs text' })
    return { identity: learner, args: { folderId, filename: 'notes.md', text: 'Gravity attracts masses.' } }
  },
  'docs-delete': async (t: Backend): Promise<Input> => {
    const scope = await seedDocFixture(t, 'success')
    return { identity: learner, args: { id: scope.documentId } }
  },
  'docs-remove-failed': docsRemoveFailedArgs,
  'scheduled-docs-remove-failed': docsRemoveFailedArgs,
  'doc-actions-ingest-doc': docActionsIngestDocArgs,
  'scheduled-doc-actions-ingest-doc': docActionsIngestDocArgs,
  'doc-actions-ingest-text': docActionsIngestTextArgs,
  'scheduled-doc-actions-ingest-text': docActionsIngestTextArgs,
  'doc-imports-youtube': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 import folder' })
    return { identity: learner, args: { folderId, url: 'https://youtu.be/dQw4w9WgXcQ' } }
  },
  'folders-delete': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const folderId = await t.withIdentity(learner).mutation(api.folders.createFolder, { name: 'Slice 4 delete folder' })
    return { identity: learner, args: { id: folderId } }
  },
  'folders-run-deletion-batch': foldersRunDeletionBatchArgs,
  'scheduled-folders-run-deletion-batch': foldersRunDeletionBatchArgs,
  'folders-resume-stale-deletion': foldersResumeStaleArgs,
  'scheduled-folders-resume-stale-deletion': foldersResumeStaleArgs,
  'cron-folders-resume-stale-deletion': async (t: Backend): Promise<Input> => {
    await seedActiveFolderDeletionJob(t, CLOCK - 20 * 60_000)
    return {}
  },

  // Convex HTTP (affected via learnV2CalendarReconciliation:syncConnection).
  'http-openid-config': async (): Promise<Input> => ({
    request: { method: 'GET', path: '/.well-known/openid-configuration' },
  }),
  'http-auth-get': async (t: Backend): Promise<Input> => {
    const { cookie } = await signedBetterAuthSession(t, 's4-http-get@parity.invalid', {
      sessionUpdatedAt: CLOCK - 2 * 86_400_000, verifyToken: false,
    })
    return { request: { method: 'GET', path: '/api/auth/get-session', headers: { cookie, origin: SITE } } }
  },
  'http-auth-post': async (t: Backend): Promise<Input> => {
    const { cookie } = await signedBetterAuthSession(t, 's4-http-post@parity.invalid')
    return {
      request: {
        method: 'POST', path: '/api/auth/delete-user',
        headers: { cookie, origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({}),
      },
    }
  },
  'http-calendar-webhook': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    const owner = t.withIdentity(learner)
    const calendarConnectionId = await owner.mutation(api.calendarConnections.upsertConnection, {
      provider: 'google', timezone: 'UTC', accessToken: 'fixture-token', refreshToken: 'fixture-refresh',
      expiresAt: CLOCK + 3_600_000, learnV2ConsentVersion: 1,
      grantedScopes: [
        'https://www.googleapis.com/auth/calendar.events.owned',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
      ],
    })
    const channelId = 's4-fixture-channel', resourceId = 's4-fixture-resource', channelMarker = 'channel-marker', leaseToken = 's4-fixture-lease'
    await t.mutation(internal.learnV2CalendarReconciliation.reserveSync, { calendarConnectionId, leaseToken })
    const committed = await t.mutation(internal.learnV2CalendarReconciliation.commitWatch, {
      calendarConnectionId, leaseToken, channelId, resourceId,
      tokenHash: createHash('sha256').update(channelMarker).digest('hex'), expiresAt: CLOCK + 60_000,
    })
    if (!committed) throw new Error('Expected live calendar watch')
    return {
      request: {
        method: 'POST', path: '/learn-v2/calendar/webhook',
        headers: {
          'x-goog-channel-id': channelId, 'x-goog-resource-id': resourceId, 'x-goog-channel-token': channelMarker,
          'x-goog-message-number': '1', 'x-goog-resource-state': 'exists',
        },
      },
    }
  },

  // Slice 5 non-blocked measurement, assessment, response, due-work, today, sealed-scoring, and Slice 4 query coverage.
  'assessments-feature-readiness': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: {} }
  },
  'assessments-grant-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentGrantArgs }
  },
  'scheduled-assessments-grant-within-budget-inert': async (): Promise<Input> => ({ args: assessmentGrantArgs }),
  'assessments-grant-delivery-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentGrantArgs }
  },
  'assessments-get-assessment': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentRefArgs }
  },
  'assessments-get-assessment-state': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentRefArgs }
  },
  'assessments-deliver-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  'scheduled-assessments-deliver-within-budget-inert': async (): Promise<Input> => ({ args: assessmentDeliveryArgs }),
  'assessments-get-delivery-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  'assessments-deliver-state-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  'scheduled-assessments-deliver-state-within-budget-inert': async (): Promise<Input> => ({ args: assessmentDeliveryArgs }),
  'assessments-get-state-delivery-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: assessmentDeliveryArgs }
  },
  'assessments-get-post-seal-teaching': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { version: postSealTeachingVersion, assessmentOpportunityId: missingOpportunity } }
  },

  'responses-accept-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: slotResponseArgs }
  },
  'scheduled-responses-accept-within-budget-inert': async (): Promise<Input> => ({ args: slotResponseArgs }),
  'responses-accept-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: slotResponseArgs }
  },
  'responses-get-state': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: responseStateSlotArgs }
  },
  'responses-terminalize-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: terminalizeSlotArgs }
  },
  'scheduled-responses-terminalize-within-budget-inert': async (): Promise<Input> => ({ args: terminalizeSlotArgs }),
  'responses-terminalize-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: terminalizeSlotArgs }
  },

  'measurement-enroll-prospect-inert': async (t: Backend): Promise<Input> => {
    const scope = await seedStartedMasteryFixture(t)
    return { identity: learner, args: { studySessionId: scope.studySessionId, entryPoint: 'today' } }
  },

  'due-work-close-legacy-inert': async (): Promise<Input> => ({ args: { opportunityId: missingOpportunity } }),
  'scheduled-due-work-close-legacy-inert': async (): Promise<Input> => ({ args: { opportunityId: missingOpportunity } }),
  'due-work-sweep-inert': async (): Promise<Input> => ({ args: {} }),
  'scheduled-due-work-sweep-inert': async (): Promise<Input> => ({ args: {} }),
  'cron-due-work-sweep-inert': async (): Promise<Input> => ({}),
  'due-work-continue-sweep-inert': async (): Promise<Input> => ({ args: { leaseId: 's5-lease', target: CLOCK } }),
  'scheduled-due-work-continue-sweep-inert': async (): Promise<Input> => ({ args: { leaseId: 's5-lease', target: CLOCK } }),
  'due-work-apply-today-authority-inert': async (): Promise<Input> => ({ args: { workId: missingDueWork } }),
  'scheduled-due-work-apply-today-authority-inert': async (): Promise<Input> => ({ args: { workId: missingDueWork } }),
  'due-work-retire-void-inert': async (): Promise<Input> => ({ args: { userId, learningVoidId: missingVoid, workId: missingDueWork } }),
  'scheduled-due-work-retire-void-inert': async (): Promise<Input> => ({ args: { userId, learningVoidId: missingVoid, workId: missingDueWork } }),
  'due-work-close-invalidated-today-inert': async (): Promise<Input> => ({
    args: { userId, opportunityId: missingOpportunity, authorityId: missingTodayAuthority },
  }),
  'scheduled-due-work-close-invalidated-today-inert': async (): Promise<Input> => ({
    args: { userId, opportunityId: missingOpportunity, authorityId: missingTodayAuthority },
  }),
  'due-work-process-inert': async (): Promise<Input> => ({ args: dueWorkItemArgs }),
  'scheduled-due-work-process-inert': async (): Promise<Input> => ({ args: dueWorkItemArgs }),
  'due-work-process-today-batch-inert': async (): Promise<Input> => ({ args: { items: [dueWorkItemArgs] } }),
  'scheduled-due-work-process-today-batch-inert': async (): Promise<Input> => ({ args: { items: [dueWorkItemArgs] } }),
  'due-work-apply-inert': async (): Promise<Input> => ({ args: dueWorkItemArgs }),
  'scheduled-due-work-apply-inert': async (): Promise<Input> => ({ args: dueWorkItemArgs }),
  'due-work-materialize-within-budget-inert': async (): Promise<Input> => ({ args: { userId, fromCron: true } }),
  'scheduled-due-work-materialize-within-budget-inert': async (): Promise<Input> => ({ args: { userId, fromCron: true } }),
  'due-work-materialize-inert': async (): Promise<Input> => ({ args: { userId, fromCron: true } }),
  'scheduled-due-work-materialize-inert': async (): Promise<Input> => ({ args: { userId, fromCron: true } }),
  'due-work-list-faults': async (): Promise<Input> => ({ args: { state: 'parked', limit: 10 } }),
  'due-work-requeue-inert': async (): Promise<Input> => ({ args: { workIds: [missingDueWork] } }),
  'scheduled-due-work-requeue-inert': async (): Promise<Input> => ({ args: { workIds: [missingDueWork] } }),

  'today-record-presentation-within-budget-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: checkPresentationArgs }
  },
  'scheduled-today-record-presentation-within-budget-inert': async (): Promise<Input> => ({ args: checkPresentationArgs }),
  'today-record-check-presentation-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: checkPresentationArgs }
  },

  'mastery-get-submission-scoring-state': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: sealedScoringStateArgs }
  },
  'mastery-begin-sealed-scoring-inert': async (): Promise<Input> => ({ args: sealedScoringRefArgs }),
  'scheduled-mastery-begin-sealed-scoring-inert': async (): Promise<Input> => ({ args: sealedScoringRefArgs }),
  'mastery-get-sealed-scoring-input': async (): Promise<Input> => ({ args: sealedScoringRefArgs }),
  'mastery-record-scoring-receipt-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, executionId: missingExecution, resultJson: '{}' },
  }),
  'scheduled-mastery-record-scoring-receipt-inert': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, executionId: missingExecution, resultJson: '{}' },
  }),
  'mastery-fail-sealed-scoring-inert': async (): Promise<Input> => ({
    args: { ...sealedScoringRefArgs, leaseToken: 's5-lease' },
  }),
  'scheduled-mastery-fail-sealed-scoring-inert': async (): Promise<Input> => ({
    args: { ...sealedScoringRefArgs, leaseToken: 's5-lease' },
  }),
  'mastery-get-sealed-attempt-outcome': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { tokenIdentifier: userId, attemptId: missingAttempt } }
  },

  // Slice 4 learnV2Teaching queries (read-only, non-writers).
  'teaching-s4-get-blueprint-generation-job-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT, jobId: missingJob },
  }),
  'teaching-s4-get-blueprint-map-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT, blueprintRevisionId: missingBlueprintRevision },
  }),
  'teaching-s4-get-plan-preview-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT, studyPlanRevisionId: missingPlanRevision },
  }),
  'teaching-s4-get-session-content-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT, studySessionId: missingSession },
  }),
  'teaching-s4-list-calendar-projections-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT },
  }),
  'teaching-s4-list-calendar-proposals-off': async (): Promise<Input> => ({
    identity: learner, args: { contract: CONTRACT },
  }),
  'teaching-s4-get-treatment-projection-input-off': async (): Promise<Input> => ({
    args: { contract: CONTRACT, userId, studySessionId: missingSession },
  }),
  'teaching-s4-get-treatment-session-content-input-off': async (): Promise<Input> => ({
    args: { tokenIdentifier: userId, jobId: missingJob, leaseToken: 's5-lease', expectedRevision: 1 },
  }),

  // Remaining measurement due-work and measurement reports inert cases.
  'due-work-continue-legacy-close-inert': async (): Promise<Input> => ({ args: { through: CLOCK, cursor: '0' } }),
  'scheduled-due-work-continue-legacy-close-inert': async (): Promise<Input> => ({ args: { through: CLOCK, cursor: '0' } }),
  'due-work-retry-admission-within-budget-inert': async (): Promise<Input> => ({ args: { userId } }),
  'scheduled-due-work-retry-admission-within-budget-inert': async (): Promise<Input> => ({ args: { userId } }),
  'due-work-retry-today-admission-inert': async (): Promise<Input> => ({ args: { userId } }),
  'scheduled-due-work-retry-today-admission-inert': async (): Promise<Input> => ({ args: { userId } }),

  'reports-request-report-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: reportRequestArgs }
  },
  'reports-begin-snapshot-inert': async (): Promise<Input> => ({ args: reportRequestArgs }),
  'scheduled-reports-begin-snapshot-inert': async (): Promise<Input> => ({ args: reportRequestArgs }),
  'reports-pin-owners-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'scheduled-reports-pin-owners-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'reports-read-build-state': async (): Promise<Input> => ({ args: reportRunArgs }),
  'reports-commit-build-batch-inert': async (): Promise<Input> => ({ args: reportCommitBatchArgs }),
  'scheduled-reports-commit-build-batch-inert': async (): Promise<Input> => ({ args: reportCommitBatchArgs }),
  'reports-build-batch-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'scheduled-reports-build-batch-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'reports-finalize-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'scheduled-reports-finalize-inert': async (): Promise<Input> => ({ args: reportRunArgs }),
  'reports-daily-refresh-inert': async (): Promise<Input> => ({ args: reportRequestArgs }),
  'scheduled-reports-daily-refresh-inert': async (): Promise<Input> => ({ args: reportRequestArgs }),

  // Post-seal teaching, assistance authorization, and adaptive promotion.
  'post-seal-get-citation-source': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {
        postSealReference: { version: postSealTeachingVersion, assessmentOpportunityId: missingOpportunity },
        sourceRef: 'src-1',
      },
    }
  },
  'post-seal-open-practice-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { version: postSealTeachingVersion, assessmentOpportunityId: missingOpportunity } }
  },
  'post-seal-publish-feedback-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return { identity: learner, args: { version: postSealTeachingVersion, assessmentOpportunityId: missingOpportunity } }
  },
  'post-seal-publish-teaching-inert': async (): Promise<Input> => ({ args: { submissionId: missingResponse } }),
  'scheduled-post-seal-publish-teaching-inert': async (): Promise<Input> => ({ args: { submissionId: missingResponse } }),
  'assistance-authorize-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {
        version: publicApiVersion,
        kind: 'hint',
        idempotencyKey: 's5-assist-auth-01',
      },
    }
  },
  'assistance-authorize-practice-inert': async (t: Backend): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {
        version: postSealTeachingVersion,
        assessmentOpportunityId: missingOpportunity,
        target: { responseSlotId: missingSlot },
        expectedRevision: 1,
        kind: 'hint',
        idempotencyKey: 's5-assist-prac-01',
      },
    }
  },
  'adaptive-request-promotion': async (t: Backend): Promise<Input> => {
    const diag = await seedStandaloneDiagnostic(t)
    const owner = t.withIdentity(learner)
    const saved = await owner.mutation(api.learnAdaptive.saveArtifact, {
      threadId: diag.threadId,
      activityId: diag.activityId,
      artifactKind: 'note',
      title: 'Gravity notes',
      summary: 'Gravity attracts masses.',
      status: 'saved',
      expectedRevision: diag.revision,
      idempotencyKey: 's5_setup_save_artifact_01',
    })
    if (saved.kind !== 'ok') throw new Error(`Expected saveArtifact ok, got ${saved.kind}`)
    return {
      identity: learner,
      args: {
        threadId: diag.threadId,
        kind: 'review',
        artifactId: saved.value.artifactId,
        expectedRevision: saved.revision,
        idempotencyKey: 's5_request_promotion_01',
      },
    }
  },

  // 28 Slice 4 learnV2Teaching base writers (statically read-only via empty APPROVED_LEARN_TEACHING_EPOCHS).
  'teaching-s4-configure-blueprint-intent-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      blueprintRevisionId: missingBlueprintRevision,
      expectedBlueprintRecordRevision: 1,
      desiredOutcome: 'Learn physics',
      mode: 'understand',
      desiredDepth: 'working',
      sourcePolicy: 'web_only',
      targetLocalDate: null,
      sessionMinutes: 25,
      idempotencyKey: 'd1-slice5-s4-key-0001',
    },
  }),
  'teaching-s4-start-blueprint-generation-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      learningVoidId: missingVoid,
      blueprintRevisionId: missingBlueprintRevision,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0002',
    },
  }),
  'teaching-s4-replace-draft-map-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      blueprintRevisionId: missingBlueprintRevision,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0003',
      candidate: offMapCandidate,
    },
  }),
  'teaching-s4-accept-blueprint-map-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      blueprintRevisionId: missingBlueprintRevision,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0004',
    },
  }),
  'teaching-s4-create-plan-preview-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      learningVoidId: missingVoid,
      blueprintRevisionId: missingBlueprintRevision,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0005',
      schedulingInput: offSchedulingInput,
    },
  }),
  'teaching-s4-edit-plan-preview-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studyPlanRevisionId: missingPlanRevision,
      expectedPlanRecordRevision: 1,
      expectedVoidRevision: 1,
      expectedBlueprintRecordRevision: 1,
      changeReason: 'availability_changed',
      idempotencyKey: 'd1-slice5-s4-key-0006',
      schedulingInput: offSchedulingInput,
    },
  }),
  'teaching-s4-accept-plan-preview-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studyPlanRevisionId: missingPlanRevision,
      expectedVoidRevision: 1,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0007',
    },
  }),
  'teaching-s4-mark-study-session-missed-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studySessionId: missingSession,
      expectedSessionRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0008',
    },
  }),
  'teaching-s4-mark-expired-sessions-missed-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      learningVoidId: missingVoid,
      idempotencyKey: 'd1-slice5-s4-key-0009',
    },
  }),
  'teaching-s4-reflow-future-incomplete-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studyPlanRevisionId: missingPlanRevision,
      expectedPlanRecordRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0010',
    },
  }),
  'teaching-s4-retry-session-content-generation-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studySessionId: missingSession,
      expectedSessionRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0011',
    },
  }),
  'teaching-s4-start-study-session-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studySessionId: missingSession,
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      idempotencyKey: 'd1-slice5-s4-key-0012',
    },
  }),
  'teaching-s4-reject-calendar-proposal-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      proposalId: missingCalendarProposal,
    },
  }),
  'teaching-s4-project-session-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studySessionId: missingSession,
    },
  }),
  'teaching-s4-reserve-treatment-projection-off': async (): Promise<Input> => ({ args: s4ReserveProjectionArgs }),
  'scheduled-teaching-s4-reserve-treatment-projection-off': async (): Promise<Input> => ({ args: s4ReserveProjectionArgs }),
  'teaching-s4-transition-treatment-projection-off': async (): Promise<Input> => ({ args: s4TransitionProjectionArgs }),
  'scheduled-teaching-s4-transition-treatment-projection-off': async (): Promise<Input> => ({ args: s4TransitionProjectionArgs }),
  'teaching-s4-record-treatment-external-change-off': async (): Promise<Input> => ({ args: s4RecordExternalChangeArgs }),
  'scheduled-teaching-s4-record-treatment-external-change-off': async (): Promise<Input> => ({ args: s4RecordExternalChangeArgs }),
  'teaching-s4-expire-treatment-proposal-off': async (): Promise<Input> => ({ args: s4ExpireProposalArgs }),
  'scheduled-teaching-s4-expire-treatment-proposal-off': async (): Promise<Input> => ({ args: s4ExpireProposalArgs }),
  'teaching-s4-transition-treatment-session-content-job-off': async (): Promise<Input> => ({ args: s4TransitionSessionContentJobArgs }),
  'scheduled-teaching-s4-transition-treatment-session-content-job-off': async (): Promise<Input> => ({ args: s4TransitionSessionContentJobArgs }),
  'teaching-s4-recover-treatment-session-content-job-off': async (): Promise<Input> => ({ args: s4RecoverSessionContentJobArgs }),
  'scheduled-teaching-s4-recover-treatment-session-content-job-off': async (): Promise<Input> => ({ args: s4RecoverSessionContentJobArgs }),
  'teaching-s4-execute-treatment-session-content-generation-off': async (): Promise<Input> => ({ args: s4ExecuteSessionContentGenArgs }),
  'scheduled-teaching-s4-execute-treatment-session-content-generation-off': async (): Promise<Input> => ({ args: s4ExecuteSessionContentGenArgs }),
  'teaching-s6-get-post-seal-teaching-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: postSealTeachingVersion,
      assessmentOpportunityId: missingOpportunity,
    },
  }),
  'teaching-s6-get-post-seal-citation-source-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      postSealReference: {
        version: postSealTeachingVersion,
        assessmentOpportunityId: missingOpportunity,
      },
      sourceRef: 'citation-1',
    },
  }),
  'teaching-s6-publish-post-seal-feedback-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: postSealTeachingVersion,
      assessmentOpportunityId: missingOpportunity,
    },
  }),
  'teaching-s6-open-post-seal-practice-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: postSealTeachingVersion,
      assessmentOpportunityId: missingOpportunity,
    },
  }),
  'teaching-s6-authorize-post-seal-practice-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: postSealTeachingVersion,
      assessmentOpportunityId: missingOpportunity,
      target: { responseSlotId: missingSlot },
      expectedRevision: 1,
      kind: 'hint',
      idempotencyKey: 'd1-slice6-practice-help-0001',
    },
  }),
  'teaching-s6-authorize-assistance-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: publicApiVersion,
      assessmentOpportunityId: missingOpportunity,
      kind: 'hint',
      idempotencyKey: 'd1-slice6-assistance-0001',
    },
  }),
  'teaching-s6-admit-help-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: 'learn-v2.help-admission.v1',
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: missingVoid }] },
      idempotencyKey: 'd1-slice6-admit-help-0001',
    },
  }),
  'teaching-s6-deliver-help-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      version: 'learn-v2.help-admission.v1',
      kind: 'chat',
      scope: { references: [{ kind: 'learning_void', id: missingVoid }] },
      idempotencyKey: 'd1-slice6-deliver-help-0001',
    },
  }),
  'teaching-s6-publish-treatment-post-seal-teaching-off': async (): Promise<Input> => ({
    args: {
      tokenIdentifier: userId,
      submissionId: missingResponse,
    },
  }),
  'scheduled-teaching-s6-publish-treatment-post-seal-teaching-off': async (): Promise<Input> => ({
    args: {
      tokenIdentifier: userId,
      submissionId: missingResponse,
    },
  }),
  'data-export-authorize-personal-export-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {},
    }
  },
  'data-export-get-response-receipt-page-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: {
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      },
    }
  },
  'data-export-get-attempt-answers-page-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: {
        attemptId: missingId('quizAttempts') as Id<'quizAttempts'>,
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      },
    }
  },
  'data-export-get-course-source-docs-page-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: {
        courseId: missingId('courses') as Id<'courses'>,
        paginationOpts: { cursor: null, numItems: 8 },
        authorizationId,
      },
    }
  },
  'data-export-get-document-download-url-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    const authorizationId = await authorizeExport(t.withIdentity(learner))
    return {
      identity: learner,
      args: {
        documentId: missingId('documents') as Id<'documents'>,
        authorizationId,
      },
    }
  },
  'pilot-spaces-assert-route-target-off': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {
        references: [{ kind: 'learning_void', id: missingVoid }],
      },
    }
  },
  'teaching-s3-create-learning-void-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      folderId: missingId('folders') as Id<'folders'>,
      title: 'Slice 3 Off Void',
      idempotencyKey: 'd1-slice6-s3-key-0001',
    },
  }),
  'teaching-s3-upgrade-legacy-course-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      legacyCourseId: missingId('courses') as Id<'courses'>,
      idempotencyKey: 'd1-slice6-s3-key-0002',
    },
  }),
  'teaching-s3-create-blueprint-draft-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      learningVoidId: missingVoid,
      expectedVoidRevision: 1,
      idempotencyKey: 'd1-slice6-s3-key-0003',
    },
  }),
  'teaching-s3-fork-blueprint-draft-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      blueprintRevisionId: missingBlueprintRevision,
      expectedRecordRevision: 1,
      expectedVoidRevision: 1,
      idempotencyKey: 'd1-slice6-s3-key-0004',
    },
  }),
  'teaching-s3-create-thread-draft-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      need: 'Slice 3 Off Draft',
      intent: 'understand',
      availableTime: '15',
      sourceScope: { kind: 'none' },
      idempotencyKey: 'd1-slice6-s3-key-0005',
    },
  }),
  'teaching-s3-attach-ready-session-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      studySessionId: missingSession,
      expectedSessionRevision: 1,
      idempotencyKey: 'd1-slice6-s3-key-0006',
    },
  }),
  'teaching-s3-get-learning-void-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      learningVoidId: missingVoid,
    },
  }),
  'teaching-s3-get-blueprint-revision-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      blueprintRevisionId: missingBlueprintRevision,
    },
  }),
  'teaching-s3-get-thread-draft-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      contract: CONTRACT,
      threadId: missingThread,
    },
  }),
  'd2-data-export-metadata': async (t): Promise<Input> => {
    await seedEntitledUser(t)
    return {
      identity: learner,
      args: {},
    }
  },
  'd4-open-independent-application-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      version: 'learn-v2.open-independent-application.v1',
      idempotencyKey: 'd4-open-off-1',
      studySessionId: '19999studySessions',
      expectedSessionRevision: 1,
      expectedContentRevision: 1,
      teachingEpisodeId: 'ep-off-1',
      candidateCaseRef: 'case-off-1',
      flow: 'today',
    },
  }),
  'd4-deliver-opportunity-assistance-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      version: 'learn-v2.assistance-delivery.v1',
      idempotencyKey: 'd4-assist-off-1',
      studySessionId: '19999studySessions',
      expectedSessionRevision: 1,
      supportKind: 'progressive_hint',
      flow: 'today',
    },
  }),
  'd4-get-independent-application-prompt-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      studySessionId: '19999studySessions',
      flow: 'today',
    },
  }),
  'd4-terminalize-opportunity-authority-off': async (): Promise<Input> => ({
    identity: learner,
    args: {
      assessmentOpportunityId: '19999learnAssessmentOpportunities',
      expectedRevision: 1,
      disposition: 'cancelled',
      reasonCode: 'parity_off_check',
      idempotencyKey: 'd4-term-off-1',
      flow: 'today',
    },
  }),
  'd4-cleanup-expired-mastery-scoring-rate-events': async (t): Promise<Input> => {
    await t.run(async (ctx) => {
      await ctx.db.insert('learnAdaptiveProviderBudgets', {
        scope: 'hour',
        periodStart: CLOCK - 2 * 3_600_000,
        policyVersion: 'adaptive-v2-pilot.v1',
        rollbackVersion: 'adaptive-v2-rollback.v1',
        dispatches: 1,
        reservedMicroUsd: 0,
        outstanding: 0,
        eligibleStarts: 1,
        ambiguousOutcomes: 0,
        budgetDenials: 0,
        rollbackLatched: false,
        expiresAt: CLOCK - 1_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return { args: {} }
  },
  'scheduled-d4-cleanup-expired-mastery-scoring-rate-events': async (t): Promise<Input> => {
    await t.run(async (ctx) => {
      await ctx.db.insert('learnAdaptiveProviderBudgets', {
        scope: 'hour',
        periodStart: CLOCK - 2 * 3_600_000,
        policyVersion: 'adaptive-v2-pilot.v1',
        rollbackVersion: 'adaptive-v2-rollback.v1',
        dispatches: 1,
        reservedMicroUsd: 0,
        outstanding: 0,
        eligibleStarts: 1,
        ambiguousOutcomes: 0,
        budgetDenials: 0,
        rollbackLatched: false,
        expiresAt: CLOCK - 1_000,
        updatedAt: CLOCK - 3_600_000,
      })
    })
    return { args: {} }
  },
}

export const setup: Record<string, (t: Backend) => Promise<Input>> = Object.fromEntries(
  casesJson.map((entry) => {
    const fn = allSetup[entry.id]
    if (!fn) throw new Error(`Missing setup handler for D4 parity case: ${entry.id}`)
    return [entry.id, fn] as const
  }),
)
