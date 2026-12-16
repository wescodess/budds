import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { convexTest } from 'convex-test'
import { v } from 'convex/values'
import { expect, test, vi } from 'vitest'
import { mutation, query } from '../../convex/_generated/server'
import { LEARN_HELP_ADMISSION_VERSION } from '../../convex/lib/learnV2HelpContract'
import { buildServerProspectusTrackCatalog } from '../../convex/lib/learnM3StarterTrackProspectus'
import { LEARN_CONCEPT_MAPPING_POLICY_VERSION } from '../../shared/learn-concept-identity'
import { LEARN_V2_LEARNER_MODEL_VERSION } from '../../shared/learn-phase-e-capabilities'
import { LEARN_V2_MEASUREMENT_REPORT_VERSION } from '../../shared/learn-v2-measurement-report'
import { LEARN_M2_ICS_EXPORT_VERSION, LEARN_M2_ICS_MIME_TYPE, LEARN_M2_ICS_PRODID } from '../../shared/learn-m2-ics-export'
import { LEARN_M2_TRANSCRIPT_VERSION } from '../../shared/learn-m2-transcript-export'
import { LEARN_V2_PROOF_OF_LEARNING_VERSION } from '../../shared/learn-v2-proof-of-learning'
import { LEARN_PHASE_G_LEDGER_POLICY_VERSION, LEARN_PHASE_G_PROVENANCE_POLICY_VERSION, LEARN_PHASE_G_WATERFALL_POLICY_VERSION } from '../../shared/learn-phase-g-capabilities'
import { LEARN_M2_DAILY_LOOP_POLICY_VERSION, LEARN_M2_EXPANDING_MAPS_POLICY_VERSION, LEARN_M2_TUTOR_POLICY_VERSION } from '../../shared/learn-m2-capabilities'
import {
  LEARN_M3_HARNESS_POLICY_VERSION,
  LEARN_M3_STARTER_TRACK_POLICY_VERSION,
} from '../../shared/learn-m3-capabilities'
import { M3_BILLING_POLICY_VERSION } from '../../shared/learn-m3-billing'
import { LEARN_M4_MULTIMODAL_POLICY_VERSION } from '../../shared/learn-m4-multimodal-capabilities'
import { LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION, LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION } from '../../shared/learn-m4-phase-f-planner'
import { LEARN_M5_CAPSTONE_CONTRACT_VERSION } from '../../shared/learn-m5-capstones'
import { LEARN_M5_CREATOR_TRACK_POLICY_VERSION } from '../../shared/learn-m5-creator-tracks'
import { ALLOWED_T2_TEACHING_USES, T2_REQUIRED_LABEL } from '../../shared/learn-phase-g-discovery'
import schema from '../../convex/schema'
import {
  assertExactParity, invokeRegistration, measuredModules, observeParityCase, requireRegistrationEvidence,
  type Owner, type ParityAllowance,
} from '../../tests/fixtures/c4-off-parity/registration-parity'
import {
  affectedRegistrations, convexModules, getRegistrations, publicFunctions, type ScopeGolden,
} from '../../tests/fixtures/c4-off-parity/registration-parity-scope'
import {
  configureRegistrationDiscovery, runRegistrationCase,
} from '../../tests/fixtures/c4-off-parity/registration-parity-runner'

const mock = vi.hoisted(() => ({ owner: null as Owner | null }))
vi.mock('../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { enrollment: false, delivery: false, responses: false, scoring: false, reports: false, todayCanvasChecks: false } }
})
vi.mock('../../shared/learn-phase-e-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-e-capabilities')>()
  return { ...original, HAS_PHASE_E_CAPABILITIES: false, LEARN_PHASE_E_CAPABILITIES: { conceptIdentity: false, fsrsReviewClock: false, masteryLadder: false, learnerModel: false, learnerBriefModelContext: false, proofOfLearningUi: false } }
})
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
  return { ...original, HAS_PHASE_G_CAPABILITIES: false, LEARN_PHASE_G_CAPABILITIES: Object.fromEntries(Object.keys(original.LEARN_PHASE_G_CAPABILITIES).map(key => [key, false])) }
})
vi.mock('../../convex/lib/learnV2TeachingEpochRegistry', async importOriginal => {
  const original = await importOriginal<typeof import('../../convex/lib/learnV2TeachingEpochRegistry')>()
  return { ...original, APPROVED_LEARN_TEACHING_EPOCHS: [], PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS: [], FROZEN_LEARN_TEACHING_EPOCH_REGISTRY: original.buildLearnTeachingEpochRegistry([]), LEARN_TEACHING_ADMISSION_CONTROLS: { phaseDAdmission: false, phaseDCanvasAdmission: false, phaseEAdmission: false }, getFrozenLearnTeachingEpoch: () => null }
})
vi.mock('../../convex/lib/learnV2TeachingEpochFlag', () => ({ HAS_APPROVED_LEARN_TEACHING_EPOCHS: false }))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: Parameters<Owner['query']>) { return mock.owner!.query(...args) }
    mutation(...args: Parameters<Owner['mutation']>) { return mock.owner!.mutation(...args) }
    action(...args: Parameters<Owner['action']>) { return mock.owner!.action(...args) }
  },
}))

const pin = '89c4fee766a910c11f0f42dac067ff40b1a87aa2'
type Sample = Awaited<ReturnType<typeof runRegistrationCase>>
type Golden = { base: string, scope: ScopeGolden, cases: Record<string, Sample>, disabled: Record<string, Sample> }

const allowedCompactRange: Readonly<Record<string, string>> = {
  'learnV2Plans:reflowFutureIncomplete': 'learnAssessmentOpportunities.userIdLearningVoidIdStudyPlanIdWorkPlanPinIdContextKindPhase',
}

const pilotCompactIndexes: ReadonlySet<string> = new Set([
  'learnPilotFolderTombstones.by_userId_and_provisionedOnly',
  'learnPilotFolderTombstones.by_userId_and_creationKey',
  'learnPilotFolderTombstones.by_folderId',
  'learnPilotFolderTombstones.by_learningVoidId',
])

const accountDeletionCompactIndexes: ReadonlySet<string> = new Set([
  ...pilotCompactIndexes,
  'learnPilotStimulusExposures.by_userId',
  'learnSeparationProofs.by_userId',
])

const exportIndexSubstitutions = [
  ['folders.by_userId', 'folders.by_userId_and_pilotSpaceId'],
  ['learnAssessmentOpportunities.by_userId', 'learnAssessmentOpportunities.by_userId_and_pilotScoped'],
  ['learningThreads.by_userId', 'learningThreads.by_owner_pilot'],
  ['learningThreadActivities.by_userId', 'learningThreadActivities.by_owner_pilot'],
  ['learningThreadArtifacts.by_userId', 'learningThreadArtifacts.by_owner_pilot'],
  ['courseSections.by_userId', 'courseSections.by_owner_pilot'],
  ['learnObjectives.by_userId', 'learnObjectives.by_owner_pilot'],
  ['masteryAttempts.by_userId', 'masteryAttempts.by_owner_pilot'],
] as const

const pilotSavings: Readonly<Record<string, ParityAllowance['savings']>> = {
  'audioOverviews:deleteOverview': { bytes: -618, documents: -1, ranges: -1 },
  'learnV2Lifecycle:listLearningVoids': { bytes: -313, documents: -1, ranges: -1 },
}

const untouchedDevDisabledCases: Readonly<Record<string, Sample>> = Object.fromEntries(
  ['audioOverviewJobUploadActions:abortVerified', 'audioOverviewJobUploadActions:completeVerified'].map(name => [name, {
    outcome: { status: 'error', value: 'Legacy Audio Overview generation is disabled; use Audio Overview v2' },
    cost: { bytes: 0, documents: 0, ranges: 1, indexes: { 'learnPilotFolderTombstones.by_userId_and_provisionedOnly': 1 }, writes: 0, scheduled: 0 },
    documents: [],
    jobs: [],
  }]),
)

const conceptIdentityDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    version: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    status: 'disabled',
    reasonCodes: ['disabled'],
  },
}

const m2DailyLoopDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M2_DAILY_LOOP_POLICY_VERSION,
    reason: 'm2_daily_loop_disabled',
  },
}

const m2ExpandingMapsDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
    reason: 'm2_expanding_maps_disabled',
  },
}

const m2TutorDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M2_TUTOR_POLICY_VERSION,
    reason: 'm2_in_session_tutor_disabled',
  },
}

const m3HarnessDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_harness_disabled',
  },
}

const m3ByokVaultDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_byok_vault_disabled',
  },
}

const m3BillingDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: M3_BILLING_POLICY_VERSION,
    reason: 'm3_billing_disabled',
  },
}

const m3RemoteMcpDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M3_HARNESS_POLICY_VERSION,
    reason: 'm3_remote_mcp_disabled',
  },
}

const m3StarterTrackEnrollmentDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    policyVersion: LEARN_M3_STARTER_TRACK_POLICY_VERSION,
    reason: 'm3_starter_track_enrollment_disabled',
  },
}

const m4MultimodalMutationDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M4_MULTIMODAL_POLICY_VERSION,
    reason: 'multimodal_studio_disabled',
  },
}

const m4MultimodalQueryDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: null,
}

const m4PhaseFNextMoveDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M4_PHASE_F_PLANNER_POLICY_VERSION,
    reason: 'phase_f_next_move_planner_disabled',
  },
}

const m4PhaseFSequencingDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    analysisVersion: LEARN_M4_PHASE_F_EXPERIMENT_ANALYSIS_VERSION,
    reason: 'phase_f_milestone_sequencing_disabled',
  },
}

const m5AppliedCapstonesDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    reason: 'm5_applied_capstones_disabled',
  },
}

const m5BridgeLocalDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    awardsMastery: false,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    reason: 'm5_bridge_local_verification_disabled',
  },
}

const m5CompetenceLinksDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    reason: 'm5_verifiable_competence_links_disabled',
  },
}

const m5CreatorTracksDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
    reason: 'm5_creator_tracks_disabled',
  },
}

const m5CreatorTracksCommerceDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_M5_CREATOR_TRACK_POLICY_VERSION,
    reason: 'm5_paid_creator_commerce_disabled',
  },
}

const m5CompetenceVerifyHttp404Outcome: Sample['outcome'] = {
  status: 404,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    'pragma': 'no-cache',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
  },
  body: { statusCode: 404, stack: [] },
}

const m3RemoteMcpHttp404Outcome: Sample['outcome'] = {
  status: 404,
  headers: { 'content-type': 'application/json' },
  body: { statusCode: 404, stack: [] },
}

const m3RemoteMcpNoStoreHttp404Outcome: Sample['outcome'] = {
  status: 404,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    'pragma': 'no-cache',
    'vary': 'Origin, Authorization',
    'x-content-type-options': 'nosniff',
  },
  body: { statusCode: 404, stack: [] },
}

const m3BillingHttp404Outcome: Sample['outcome'] = {
  status: 404,
  headers: {
    'cache-control': 'no-store',
    'content-type': 'application/json',
    'pragma': 'no-cache',
    'vary': 'Origin, Cookie, Authorization',
    'x-content-type-options': 'nosniff',
  },
  body: { statusCode: 404, stack: [] },
}

const learnerModelControlsDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    version: LEARN_V2_LEARNER_MODEL_VERSION,
    status: 'disabled',
    reasonCodes: ['disabled'],
  },
}

const proofOfLearningDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    version: LEARN_V2_PROOF_OF_LEARNING_VERSION,
    status: 'disabled',
    reasonCodes: ['disabled'],
  },
}

const phaseGDiscoveryDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    enabled: false,
    recentReservations: [],
    policyVersion: LEARN_PHASE_G_LEDGER_POLICY_VERSION,
    allowLabelledT2Teaching: true,
    fallbackTier: 'T2',
    fallbackLabel: T2_REQUIRED_LABEL,
    canAwardMastery: false,
    allowedT2Uses: [...ALLOWED_T2_TEACHING_USES],
    reason: 'phase_g_disabled',
  },
}

const phaseGDiscoveryActionDisabledOutcome: Sample['outcome'] = {
  status: 'ok',
  value: {
    ok: false,
    enabled: false,
    policyVersion: LEARN_PHASE_G_WATERFALL_POLICY_VERSION,
    coverageMet: false,
    coverageThreshold: 3,
    verifiedCoverageCount: 0,
    candidates: [],
    executedLanes: [],
    allowLabelledT2Teaching: true,
    t2FallbackNotice: {
      tier: 'T2',
      label: T2_REQUIRED_LABEL,
      allowLabelledT2Teaching: true,
      canAwardMastery: false,
      allowedUses: [...ALLOWED_T2_TEACHING_USES],
      reason: 'phase_g_disabled',
      policyVersion: LEARN_PHASE_G_PROVENANCE_POLICY_VERSION,
    },
    t2OrientationBlock: null,
    reason: 'phase_g_disabled',
  },
}

const pilotOnlyDisabledOutcomes: Readonly<Record<string, Sample['outcome']>> = {
  'Convex POST /learn-m3/billing/bridge': {
    status: 404,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
    body: { error: 'not_found', error_description: 'Not found' },
  },
  'Convex POST /learn-m3/byok/bridge': {
    status: 404,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
    body: { error: 'not_found', error_description: 'Not found' },
  },
  'Convex POST /learn-m3/mcp/bridge': {
    status: 404,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
    },
    body: { error: 'not_found', error_description: 'Not found' },
  },
  'GET /.well-known/oauth-authorization-server': m3RemoteMcpHttp404Outcome,
  'GET /.well-known/oauth-protected-resource': m3RemoteMcpHttp404Outcome,
  'GET /api/learn/v2/competence/verify': m5CompetenceVerifyHttp404Outcome,
  'GET /api/mcp/oauth/authorize': m3RemoteMcpNoStoreHttp404Outcome,
  'POST /api/learn/m3/billing/checkout': m3BillingHttp404Outcome,
  'POST /api/learn/m3/billing/portal': m3BillingHttp404Outcome,
  'POST /api/learn/m3/billing/webhooks/stripe': m3BillingHttp404Outcome,
  'POST /api/learn/m3/byok/credentials': m3RemoteMcpHttp404Outcome,
  'POST /api/learn/m3/byok/credentials/revoke': m3RemoteMcpHttp404Outcome,
  'POST /api/learn/m3/byok/openrouter/callback': m3RemoteMcpHttp404Outcome,
  'POST /api/learn/m3/byok/openrouter/start': m3RemoteMcpHttp404Outcome,
  'POST /api/learn/tutor': {
    status: 404,
    headers: { 'content-type': 'application/json' },
    body: { statusCode: 404, stack: [] },
  },
  'POST /api/mcp/oauth/authorize': m3RemoteMcpHttp404Outcome,
  'POST /api/mcp/oauth/register': m3RemoteMcpHttp404Outcome,
  'POST /api/mcp/oauth/revoke': m3RemoteMcpHttp404Outcome,
  'POST /api/mcp/oauth/token': m3RemoteMcpHttp404Outcome,
  'POST /api/mcp/v1': m3RemoteMcpHttp404Outcome,
  'learnConcepts:approveConceptMapping': conceptIdentityDisabledOutcome,
  'learnConcepts:correctConceptMapping': conceptIdentityDisabledOutcome,
  'learnConcepts:createConcept': conceptIdentityDisabledOutcome,
  'learnConcepts:disputeConceptMapping': conceptIdentityDisabledOutcome,
  'learnConcepts:getConceptMappingsForSubject': conceptIdentityDisabledOutcome,
  'learnConcepts:listOwnerConcepts': conceptIdentityDisabledOutcome,
  'learnConcepts:proposeConceptMapping': conceptIdentityDisabledOutcome,
  'learnConcepts:rejectConceptMapping': conceptIdentityDisabledOutcome,
  'learnConcepts:renameConcept': conceptIdentityDisabledOutcome,
  'learnConcepts:revokeConceptMapping': conceptIdentityDisabledOutcome,
  'learnM2DailyLoop:computeCrossSubjectTimetable': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:endSessionPartially': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:getLearnerWeeklyBudget': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:getMisconceptionRegister': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:getSessionWorkingState': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:getWeeklyReviewSummary': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:listSubjectPortfolio': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:previewSubjectFeasibility': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:reflowCrossSubjectMissedSessions': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:saveSessionWorkingState': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:selectDailyEnergyMode': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:updateMisconceptionStatus': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:upsertLearnerWeeklyBudget': m2DailyLoopDisabledOutcome,
  'learnM2DailyLoop:upsertSubjectPortfolioSettings': m2DailyLoopDisabledOutcome,
  'learnM2ExpandingMaps:advanceMissionToNextLevel': m2ExpandingMapsDisabledOutcome,
  'learnM2ExpandingMaps:getMissionProgressionProposal': m2ExpandingMapsDisabledOutcome,
  'learnM2ExpandingMaps:moveMissionToMaintenance': m2ExpandingMapsDisabledOutcome,
  'learnM2Tutor:getSessionTutorContext': m2TutorDisabledOutcome,
  'learnM2Tutor:recordTutorInteraction': m2TutorDisabledOutcome,
  'learnM2Tutor:requestFreshIndependentProblem': m2TutorDisabledOutcome,
  'learnM3Billing:evaluateStudioCapabilityEntitlement': m3BillingDisabledOutcome,
  'learnM3Billing:finalizeHostedTutorTurnReservation': m3BillingDisabledOutcome,
  'learnM3Billing:getEffectiveBillingEntitlement': m3BillingDisabledOutcome,
  'learnM3Billing:getHostedTutorQuotaStatus': m3BillingDisabledOutcome,
  'learnM3Billing:reserveHostedTutorTurn': m3BillingDisabledOutcome,
  'learnM3Billing:resolveAuthenticatedBillingActor': m3BillingDisabledOutcome,
  'learnM3Byok:getByokVaultSummary': m3ByokVaultDisabledOutcome,
  'learnM3Byok:resolveAuthenticatedByokActor': m3ByokVaultDisabledOutcome,
  'learnM3Byok:revokeByokCredential': m3ByokVaultDisabledOutcome,
  'learnM3Byok:updateByokPreferences': m3ByokVaultDisabledOutcome,
  'learnM3HarnessFoundation:getHarnessCredentialMetadata': m3HarnessDisabledOutcome,
  'learnM3HarnessFoundation:getHarnessPreferences': m3HarnessDisabledOutcome,
  'learnM3HarnessFoundation:listHarnessCredentialMetadata': m3HarnessDisabledOutcome,
  'learnM3HarnessFoundation:updateHarnessPreferences': m3HarnessDisabledOutcome,
  'learnM3OAuth:createHarnessOAuthAuthorization': m3RemoteMcpDisabledOutcome,
  'learnM3OAuth:getHarnessOAuthConsentContext': m3RemoteMcpDisabledOutcome,
  'learnM3OAuth:listHarnessOAuthGrants': m3RemoteMcpDisabledOutcome,
  'learnM3OAuth:revokeHarnessOAuthGrant': m3RemoteMcpDisabledOutcome,
  'learnM3StarterTracks:enrollInStarterTrack': m3StarterTrackEnrollmentDisabledOutcome,
  'learnM4MultimodalStudio:getMultimodalStudioState': m4MultimodalQueryDisabledOutcome,
  'learnM4MultimodalStudio:recordMaintenanceDrillRating': m4MultimodalMutationDisabledOutcome,
  'learnM4MultimodalStudio:recordOralTeachBackFeedback': m4MultimodalMutationDisabledOutcome,
  'learnM4MultimodalStudio:upsertConceptLabCacheEntry': m4MultimodalMutationDisabledOutcome,
  'learnM4MultimodalStudio:upsertMultimodalArtifact': m4MultimodalMutationDisabledOutcome,
  'learnM4PhaseFPlanner:assignMilestoneSequencing': m4PhaseFSequencingDisabledOutcome,
  'learnM4PhaseFPlanner:evaluateOrAdvanceNextMoveDecision': m4PhaseFNextMoveDisabledOutcome,
  'learnM4PhaseFPlanner:freezeNextMoveDecision': m4PhaseFNextMoveDisabledOutcome,
  'learnM4PhaseFPlanner:getPhaseFPlannerState': m4MultimodalQueryDisabledOutcome,
  'learnM4PhaseFPlanner:recordDeliveredExposure': m4PhaseFSequencingDisabledOutcome,
  'learnM5Capstones:attachCapstoneDeliverable': m5AppliedCapstonesDisabledOutcome,
  'learnM5Capstones:awardCapstoneFromSealedDefense': m5AppliedCapstonesDisabledOutcome,
  'learnM5Capstones:getCapstoneWorkspaceState': m4MultimodalQueryDisabledOutcome,
  'learnM5Capstones:issueCompetenceLink': m5CompetenceLinksDisabledOutcome,
  'learnM5Capstones:listOwnerCompetenceLinks': m4MultimodalQueryDisabledOutcome,
  'learnM5Capstones:openSealedDefenseHandoff': m5AppliedCapstonesDisabledOutcome,
  'learnM5Capstones:recordBridgeLocalReceipt': m5BridgeLocalDisabledOutcome,
  'learnM5Capstones:revokeCompetenceLink': m5CompetenceLinksDisabledOutcome,
  'learnM5Capstones:verifyCompetenceLink': m4MultimodalQueryDisabledOutcome,
  'learnM5CreatorTracks:configureCreatorTrackProduct': m5CreatorTracksCommerceDisabledOutcome,
  'learnM5CreatorTracks:enrollInPublishedTrack': m5CreatorTracksDisabledOutcome,
  'learnM5CreatorTracks:forkPublishedCreatorTrack': m5CreatorTracksDisabledOutcome,
  'learnM5CreatorTracks:getCreatorTrackStudioState': m4MultimodalQueryDisabledOutcome,
  'learnM5CreatorTracks:getOwnerTrackAssessmentPackage': m4MultimodalQueryDisabledOutcome,
  'learnM5CreatorTracks:getPublishedCreatorTrack': m4MultimodalQueryDisabledOutcome,
  'learnM5CreatorTracks:listPublishedCreatorTracks': m4MultimodalQueryDisabledOutcome,
  'learnM5CreatorTracks:publishCreatorTrackDraft': m5CreatorTracksDisabledOutcome,
  'learnM5CreatorTracks:recordCreatorTrackPurchaseEntitlement': m5CreatorTracksCommerceDisabledOutcome,
  'learnM5CreatorTracks:saveCreatorTrackDraft': m5CreatorTracksDisabledOutcome,
  'learnM5CreatorTracks:transitionCreatorTrackEntitlement': m5CreatorTracksCommerceDisabledOutcome,
  'learnM5CreatorTracks:upsertPrivateTrackAssessmentPackage': m5CreatorTracksDisabledOutcome,
  'learnPhaseGDiscoveryAction:discoverSources': phaseGDiscoveryActionDisabledOutcome,
  'learnPhaseGEmptyKb:createOrResumeFolderlessVoid': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      voidId: null,
      created: false,
      revision: null,
      workspace: null,
    },
  },
  'learnPhaseGEmptyKb:getFolderlessVoidWorkspace': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      workspace: null,
    },
  },
  'learnPhaseGEmptyKb:promoteDiscoveredSourceToT0': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      promoted: false,
      workspace: null,
    },
  },
  'learnPhaseGEmptyKb:saveFolderlessReflection': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      saved: false,
      workspace: null,
    },
  },
  'learnPhaseGEmptyKb:undoDiscoveredSourcePromotion': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      undone: false,
      workspace: null,
    },
  },
  'learnPhaseGEmptyKb:updateFolderlessVoidIntent': {
    status: 'ok',
    value: {
      enabled: false,
      reason: 'phase_g_disabled',
      voidId: null,
      revision: null,
      workspace: null,
    },
  },
  'learnPhaseGSearch:getOwnerDiscoveryStatus': phaseGDiscoveryDisabledOutcome,
  'learnV2Assistance:authorizeFileChat': { status: 'error', value: 'Teaching input is unavailable' },
  'learnV2HowYoureLearning:getConceptProofDetail': proofOfLearningDisabledOutcome,
  'learnV2HowYoureLearning:getHowYoureLearningIndex': proofOfLearningDisabledOutcome,
  'learnV2HowYoureLearning:getPreferencesAndControlsView': proofOfLearningDisabledOutcome,
  'learnV2HowYoureLearning:getSupportObservationsView': proofOfLearningDisabledOutcome,
  'learnV2HowYoureLearning:requestFreshConceptCheck': proofOfLearningDisabledOutcome,
  'learnV2LearnerModelControls:clearKnowledgeEstimates': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:clearPreference': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:clearSupportObservations': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:disablePreference': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:getLearnerModelProjections': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:getLearnerModelState': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:openEvidenceDispute': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:setPersonalizationEnabled': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:setPreference': learnerModelControlsDisabledOutcome,
  'learnV2LearnerModelControls:withdrawEvidenceDispute': learnerModelControlsDisabledOutcome,
  'learnV2Mastery:deliverOpportunityAssistance': { status: 'ok', value: { status: 'unavailable', version: 'learn-v2.assistance-delivery.v1', reasonCode: 'phase_d_progression_disabled' } },
  'learnV2Mastery:getIndependentApplicationPrompt': { status: 'ok', value: { status: 'unavailable', studySessionId: expect.any(String), reasonCode: 'phase_d_progression_disabled' } },
  'learnV2Mastery:openIndependentApplication': { status: 'ok', value: { status: 'unavailable', version: 'learn-v2.open-independent-application.v1', studySessionId: expect.any(String), code: 'phase_d_progression_disabled', reasonCodes: ['phase_d_progression_disabled'] } },
  'learnV2Mastery:terminalizeOpportunityAuthority': { status: 'ok', value: { status: 'unavailable', assessmentOpportunityId: expect.any(String), reasonCode: 'phase_d_progression_disabled' } },
  'learnV2MasteryLadderReports:getMasteryLadderReport': { status: 'ok', value: { version: 'learn-v2.mastery-ladder-report.v1', status: 'disabled', reasonCodes: ['phase_e_mastery_ladder_disabled'] } },
  'learnV2PilotRetirement:deleteVoid': { status: 'error', value: 'Learning Void is unavailable' },
  'learnV2PilotSpaces:assertRouteTarget': { status: 'ok', value: null },
  'learnV2PilotSpaces:get': { status: 'ok', value: null },
  'learnV2Responses:deliverFormativeFeedback': { status: 'ok', value: { status: 'unavailable', version: 'learn-v2.formative-feedback.v1', responseSlotId: expect.any(String), reasonCode: 'phase_d_teaching_disabled' } },
  'learnV2Responses:getFormativeFeedback': { status: 'ok', value: { status: 'unavailable', version: 'learn-v2.formative-feedback.v1', responseSlotId: expect.any(String), reasonCode: 'phase_d_teaching_disabled', retainedWork: null } },
  'learnV2Responses:getFormativeStageState': { status: 'ok', value: { status: 'unavailable', version: 'learn-v2.formative-practice.v1', studySessionId: expect.any(String), reasonCode: 'phase_d_teaching_disabled' } },
  'learnV2Teaching:acceptBlueprintMap': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:acceptMasterySubmission': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:acceptPlanPreview': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:acceptResponse': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:admitHelp': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:applyOverride': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:attachReadySession': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:authorizeAssistance': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:authorizePostSealPractice': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:completeCalibration': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:configureBlueprintIntent': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:continueDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:createBlueprintDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:createLearningVoid': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:createPlanPreview': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:createThreadDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:deliverFormativeFeedback': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:deliverHelp': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:deliverOpportunityAssistance': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:editPlanPreview': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:enrollMeasurementProspect': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:forkBlueprintDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getAssessment': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getAssessmentState': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getBlueprintGenerationJob': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getBlueprintMap': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getBlueprintRevision': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getCalibrationState': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getCanvas': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getDiagnosticCanvas': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getFormativeFeedback': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getFormativeStageState': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getIndependentApplicationPrompt': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getInitialDecision': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getLearningVoid': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getMission': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getPlanPreview': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getPostSealCitationSource': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getPostSealTeaching': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getResponseState': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getSessionCandidate': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getSessionContent': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getThread': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getThreadDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:getToday': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:grantAssessmentDelivery': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:listCalendarProjections': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:listCalendarProposals': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:listHub': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:markExpiredSessionsMissed': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:markStudySessionMissed': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:openIndependentApplication': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:openPostSealPractice': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:prepareInitialDecision': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:projectSession': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:publishPostSealFeedback': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:recordAssistanceUse': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:recordDiagnosticRendered': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:recordMeaningfulActivityStarted': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:reflowFutureIncomplete': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:rejectCalendarProposal': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:replaceDraftMap': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:resolveClarification': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:retrySessionContentGeneration': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:scoreMasterySubmission': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:setIntent': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:startBlueprintGeneration': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:startStudySession': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:submitCalibrationAttempt': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:submitDiagnosticResponse': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:submitMasteryAttempt': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:terminalizeOpportunityAuthority': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:terminalizeResponse': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:transitionBlueprintRevision': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:transitionLearningVoid': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:updateLearningVoidDraft': { status: 'ok', value: { status: 'unavailable' } },
  'learnV2Teaching:upgradeLegacyCourse': { status: 'ok', value: { status: 'unavailable' } },
}

const addedReadOnlyExportOutcomes: Readonly<Record<string, Sample['outcome']>> = {
  'learnM2Exports:exportStudyScheduleIcs': {
    status: 'ok',
    value: {
      version: LEARN_M2_ICS_EXPORT_VERSION,
      filename: 'budds-study-schedule.ics',
      mimeType: LEARN_M2_ICS_MIME_TYPE,
      eventCount: 1,
      icsContent: expect.stringContaining(`PRODID:${LEARN_M2_ICS_PRODID}`),
    },
  },
  'learnM2Exports:exportVerifiedAcademicTranscript': {
    status: 'ok',
    value: {
      filenameBase: 'budds-verified-transcript',
      markdown: expect.stringContaining('No server-verified Independent or Retained capabilities'),
      printableHtml: expect.stringContaining('<!DOCTYPE html>'),
      transcript: {
        transcriptVersion: LEARN_M2_TRANSCRIPT_VERSION,
        generatedAt: '2027-01-15T08:00:00.001Z',
        generatedAtUtcMs: 1_800_000_000_001,
        subjects: [],
        summary: {
          totalSubjects: 0,
          totalVerifiedCapabilities: 0,
          independentCount: 0,
          retainedCount: 0,
        },
      },
    },
  },
}

const addedReadOnlyPublicCatalogOutcomes: Readonly<Record<string, Sample['outcome']>> = {
  'learnM3StarterTracks:getPublicStarterTrackCatalog': {
    status: 'ok',
    value: {
      tracks: buildServerProspectusTrackCatalog(),
      checkedAt: 1_800_000_000_001,
    },
  },
}

const addedReadOnlyCalibrationOutcomes: Readonly<Record<string, Sample['outcome']>> = {
  'learnV2Journey:getCalibrationState': {
    status: 'ok',
    value: {
      learningVoid: {
        _id: expect.any(String),
        status: 'active',
        revision: 1,
      },
      currentBlueprint: {
        _id: expect.any(String),
        status: 'accepted',
        revision: 1,
        recordRevision: 3,
      },
      objectives: [
        {
          _id: expect.any(String),
          order: 0,
          title: 'Explain gravity',
          capability: 'Explain gravity',
          calibratable: true,
        },
      ],
      calibration: {
        attempts: [],
        completed: false,
      },
    },
  },
}

const helpAdmissionIndexSubstitutions = [
  ['accountDeletionJobs.by_userId', 'users.by_tokenIdentifier_and_hasTodayAdmissions'],
] as const

function parityAllowance(name: string): ParityAllowance {
  const compactIndexes = name === 'Convex POST /api/auth/*' ? accountDeletionCompactIndexes
    : allowedCompactRange[name] ? new Set([...pilotCompactIndexes, allowedCompactRange[name]]) : pilotCompactIndexes
  const indexSubstitutions = name === 'dataExport:authorizePersonalExport' || name === 'GET /api/export/me'
    ? exportIndexSubstitutions
    : name === 'learnV2Assistance:admitHelp' || name === 'learnV2Assistance:deliverHelp'
      ? helpAdmissionIndexSubstitutions : undefined
  return { compactIndexes, indexSubstitutions, savings: pilotSavings[name] }
}

type FolderLivenessReadDelta = Readonly<{ bytes: number, documents: number, ranges: number, indexes?: Readonly<Record<string, number>> }>

const SINGLE_ROOT_FOLDER_READ: FolderLivenessReadDelta = { bytes: 160, documents: 1, ranges: 1 }

// Exact read-cost deltas for V1 registrations where bounded folder-deletion
// ancestry verification (#634/#639) loads the owning folder row that dev at
// 89c4fee7 did not read. Outcome, writes, index traces, persisted changes,
// and scheduled jobs still require exact equality against 89c4fee7.
const folderLivenessReadDeltas: Readonly<Record<string, FolderLivenessReadDelta>> = {
  'GET /api/audio-overview/media/:artifactId': SINGLE_ROOT_FOLDER_READ,
  'GET /api/audio-overview/public/:token/media': SINGLE_ROOT_FOLDER_READ,
  'GET /api/export/me': { bytes: 0, documents: 0, ranges: 4, indexes: { 'folderDeletionJobs.by_userId': 4 } },
  'POST /api/audio-overview/generate': SINGLE_ROOT_FOLDER_READ,
  'POST /api/audio-overview/interject': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:create': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:getTurnUrls': { bytes: 778, documents: 2, ranges: 2 },
  'audioOverviewInterjections:getTurnUrlsDelivery': { bytes: 778, documents: 2, ranges: 2 },
  'audioOverviewInterjections:listByOverview': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewInterjections:listByOverviewDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewRooms:getForConversation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:getPlaybackForOwner': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:getPlaybackForOwnerDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareToken': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareTokenDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaByShareTokenPreparation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwner': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwnerDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviewV2:resolveMediaForOwnerPreparation': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getCourseScopedOverview': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getCourseScopedOverviewDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getInterjectionMetadata': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getTurnUrls': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getTurnUrlsDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getWithTurns': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:getWithTurnsDelivery': SINGLE_ROOT_FOLDER_READ,
  'audioOverviews:publishOverview': SINGLE_ROOT_FOLDER_READ,
  'conversations:getConversation': SINGLE_ROOT_FOLDER_READ,
  'conversations:getMostRecentForFolder': SINGLE_ROOT_FOLDER_READ,
  'documents:countsByFolder': SINGLE_ROOT_FOLDER_READ,
  'documents:listDocumentsByFolder': SINGLE_ROOT_FOLDER_READ,
  'folders:listChildFolders': SINGLE_ROOT_FOLDER_READ,
}

function withFolderLivenessDelta(name: string, expected: Sample): Sample {
  const delta = folderLivenessReadDeltas[name]
  if (!delta) return expected
  const indexes = delta.indexes ? { ...expected.cost.indexes } : expected.cost.indexes
  if (delta.indexes) {
    for (const [key, count] of Object.entries(delta.indexes)) indexes[key] = (indexes[key] ?? 0) + count
  }
  return {
    ...expected,
    cost: {
      ...expected.cost,
      bytes: expected.cost.bytes + delta.bytes,
      documents: expected.cost.documents + delta.documents,
      ranges: expected.cost.ranges + delta.ranges,
      indexes,
    },
  }
}

// Exact reviewed #656 delta for `learnV2Plans:reflowFutureIncomplete` when two
// initial session-content jobs are scheduled: both jobs are inserted before
// scheduling, job 1 links `followUpJobId` to job 2, job 2 stores its bounded
// 5-minute `fallbackScheduledId` (`fallback: true`), and those two learnJobs
// patches add +2 documentsRead (+2,012 bytesRead) and +2 writes with zero
// extra index ranges or scheduled jobs. Every other field, table row, and
// registration keeps exact equality against pinned 89c4fee7.
function withReviewed656ReflowChainingDelta(name: string, expected: Sample): Sample {
  if (name !== 'learnV2Plans:reflowFutureIncomplete') return expected
  const firstJobId = '00000000000000000010069learnJobs'
  const priorSecondJobId = '00000000000000000010071learnJobs'
  const chainedSecondJobId = '00000000000000000010070learnJobs'
  const priorFirstScheduledId = '000000010070_scheduled_functions'
  const chainedFirstScheduledId = '000000010071_scheduled_functions'
  const fallbackScheduledId = '000000010072_scheduled_functions'
  return {
    ...expected,
    cost: {
      ...expected.cost,
      bytes: expected.cost.bytes + 2_012,
      documents: expected.cost.documents + 2,
      writes: expected.cost.writes + 2,
    },
    documents: expected.documents.map(doc => {
      if (doc.table === 'learnJobs' && doc.id === firstJobId && 'inserted' in doc) {
        return { ...doc, inserted: { ...doc.inserted, followUpJobId: chainedSecondJobId } }
      }
      if (doc.table === 'learnJobs' && doc.id === priorSecondJobId && 'inserted' in doc) {
        return { ...doc, id: chainedSecondJobId, inserted: { ...doc.inserted, fallbackScheduledId } }
      }
      return doc
    }),
    jobs: expected.jobs.map(job => {
      if (job.id === priorFirstScheduledId) return { ...job, id: chainedFirstScheduledId }
      if (job.id === fallbackScheduledId && 'inserted' in job) {
        const inserted = job.inserted as { args: [Record<string, unknown>], scheduledTime: number } & Record<string, unknown>
        return {
          ...job,
          inserted: {
            ...inserted,
            args: [{ ...inserted.args[0], jobId: chainedSecondJobId, fallback: true }],
            scheduledTime: inserted.scheduledTime + 5 * 60_000,
          },
        }
      }
      return job
    }),
  }
}

// Exact reviewed #828 delta (Learn Standard #20): `getSessionContent` and
// `getSessionContentDelivery` replace the raw `sessionContent` object spread
// with an explicit learner-facing allowlist so `assessmentRubricSnapshot` is
// never returned to learners. Every other returned field, document write,
// scheduled job, and transaction cost remains identical to pinned 89c4fee7.
function withReviewed828RubricRedactionDelta(name: string, expected: Sample): Sample {
  if (name === 'learnV2SessionContent:getSessionContent' && expected.outcome.status === 'ok'
    && expected.outcome.value && typeof expected.outcome.value === 'object') {
    const { assessmentRubricSnapshot, ...rest } = expected.outcome.value as Record<string, unknown>
    expect(assessmentRubricSnapshot, `${name} pinned baseline should have contained leaked rubric`).toBeDefined()
    return { ...expected, outcome: { ...expected.outcome, value: rest } }
  }
  if (name === 'learnV2SessionContent:getSessionContentDelivery' && expected.outcome.status === 'ok'
    && expected.outcome.value && typeof expected.outcome.value === 'object') {
    const outer = expected.outcome.value as Record<string, unknown>
    if (outer.value && typeof outer.value === 'object') {
      const { assessmentRubricSnapshot, ...rest } = outer.value as Record<string, unknown>
      expect(assessmentRubricSnapshot, `${name} pinned baseline should have contained leaked rubric`).toBeDefined()
      return { ...expected, outcome: { ...expected.outcome, value: { ...outer, value: rest } } }
    }
  }
  return expected
}

function loadGolden() {
  return JSON.parse(readFileSync(new URL('../../tests/fixtures/c4-off-parity/c5-registration-dev-89c4fee7.json', import.meta.url), 'utf8')) as Golden
}

function assertDisabled(name: string, result: Sample) {
  if (name === 'learnV2Assessments:getAssessmentDelivery' || name === 'learnV2Assessments:getAssessmentStateDelivery') {
    expect(result.outcome, name).toStrictEqual({
      status: 'ok', value: { admission: { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }, value: null },
    })
  } else if (name === 'learnV2MeasurementReports:readReportView') {
    expect(result.outcome, name).toStrictEqual({
      status: 'ok', value: { version: LEARN_V2_MEASUREMENT_REPORT_VERSION, status: 'disabled' },
    })
  } else expect(result.outcome, name).toStrictEqual({ status: 'ok', value: { status: expect.stringMatching(/^(?:disabled|unavailable)$/u) } })
  expect(result.documents, name).toEqual([])
  expect(result.jobs, name).toEqual([])
  expect(result.cost.writes, name).toBe(0)
  expect(result.cost.scheduled, name).toBe(0)
  expect(result.cost.documents, name).toBeLessThanOrEqual(2)
  expect(result.cost.ranges, name).toBeLessThanOrEqual(8)
  expect(result.cost.bytes, name).toBeLessThanOrEqual(4096)
}

function assertExpectedPath(name: string, sample: Sample) {
  if (name === 'GET /api/export/me') expect(sample.outcome).toMatchObject({
    status: 200, body: { 'studySessions.json': expect.stringContaining('studyPlanRevisionId') },
  })
  if (name === 'Convex POST /api/auth/*') {
    expect(sample.outcome).toMatchObject({ status: 200, body: { success: true } })
    expect(sample.documents).toEqual(expect.arrayContaining([expect.objectContaining({
      table: 'studySessions', deleted: expect.any(Object),
    })]))
  }
  if (name === 'POST /api/e2e/session') {
    expect(sample.outcome).toMatchObject({ status: 200, body: { authenticated: true } })
    expect(sample.documents).toEqual(expect.arrayContaining([expect.objectContaining({
      table: 'betterAuth.session', inserted: expect.any(Object),
    })]))
  }
  if (name === 'learnV2Calendar:projectSession') expect(sample.outcome).toMatchObject({ status: 'ok', value: { kind: 'projected' } })
}

test('every affected registration replays pinned capability-off evidence', { timeout: 900_000 }, async () => {
  const { scope, cases, disabled, base } = loadGolden()
  expect([scope.base, base]).toEqual([pin, pin])
  configureRegistrationDiscovery()
  await import('../../shared/learn-v2-measurement-storage-manifest')
  await import('../../shared/learn-phase-e-capabilities')
  await import('../../shared/learn-phase-g-capabilities')
  await import('../../convex/lib/learnV2TeachingEpochFlag')
  await import('../../convex/lib/learnV2TeachingEpochRegistry')
  const { files, registrations } = await getRegistrations()
  const affected = affectedRegistrations(files, registrations, scope)
  const dev = new Set(scope.registrations)
  const executed = new Set<string>()

  expect([...affected].filter(([, reaches]) => reaches).map(([name]) => name)).toEqual(expect.arrayContaining([
    'GET /api/export/me', 'learnV2Calendar:projectSession', 'Convex POST /api/auth/*', 'POST /api/e2e/session',
  ]))
  const expectedDisabled = new Set([
    ...Object.keys(disabled),
    ...Object.keys(pilotOnlyDisabledOutcomes),
    ...Object.keys(addedReadOnlyExportOutcomes),
    ...Object.keys(addedReadOnlyPublicCatalogOutcomes),
    ...Object.keys(addedReadOnlyCalibrationOutcomes),
  ])
  for (const registration of registrations) {
    const { name } = registration
    const hasDevPeer = dev.has(name)
    if (!affected.get(name) && hasDevPeer) continue
    const expected = hasDevPeer ? cases[name] ?? untouchedDevDisabledCases[name] : disabled[name]
    const pilotOnlyOutcome = !hasDevPeer && !expected ? pilotOnlyDisabledOutcomes[name] : undefined
    const readOnlyExportOutcome = !hasDevPeer && !expected ? addedReadOnlyExportOutcomes[name] : undefined
    const readOnlyPublicCatalogOutcome = !hasDevPeer && !expected ? addedReadOnlyPublicCatalogOutcomes[name] : undefined
    const readOnlyCalibrationOutcome = !hasDevPeer && !expected ? addedReadOnlyCalibrationOutcomes[name] : undefined
    if (!expected && !pilotOnlyOutcome && !readOnlyExportOutcome && !readOnlyPublicCatalogOutcome && !readOnlyCalibrationOutcome) continue
    const sample = await runRegistrationCase(registration, owner => { mock.owner = owner })
    assertExpectedPath(name, sample)
    if (pilotOnlyOutcome) {
      expect(sample.outcome, name).toStrictEqual(pilotOnlyOutcome)
      expect(sample.documents, name).toEqual([])
      expect(sample.jobs, name).toEqual([])
      expect(sample.cost.writes, name).toBe(0)
      expect(sample.cost.scheduled, name).toBe(0)
      expect(sample.cost.documents, name).toBeLessThanOrEqual(2)
      expect(sample.cost.ranges, name).toBeLessThanOrEqual(8)
      expect(sample.cost.bytes, name).toBeLessThanOrEqual(4096)
    } else if (readOnlyExportOutcome) {
      expect(sample.outcome, name).toStrictEqual(readOnlyExportOutcome)
      expect(sample.documents, name).toEqual([])
      expect(sample.jobs, name).toEqual([])
      expect(sample.cost.writes, name).toBe(0)
      expect(sample.cost.scheduled, name).toBe(0)
      expect(sample.cost.documents, name).toBeLessThanOrEqual(6)
      expect(sample.cost.ranges, name).toBeLessThanOrEqual(8)
      expect(sample.cost.bytes, name).toBeLessThanOrEqual(4096)
    } else if (readOnlyPublicCatalogOutcome) {
      expect(sample.outcome, name).toStrictEqual(readOnlyPublicCatalogOutcome)
      expect(sample.documents, name).toEqual([])
      expect(sample.jobs, name).toEqual([])
      expect(sample.cost.writes, name).toBe(0)
      expect(sample.cost.scheduled, name).toBe(0)
      expect(sample.cost.documents, name).toBe(0)
      expect(sample.cost.ranges, name).toBeLessThanOrEqual(45)
      expect(sample.cost.bytes, name).toBe(0)
    } else if (readOnlyCalibrationOutcome) {
      expect(sample.outcome, name).toStrictEqual(readOnlyCalibrationOutcome)
      expect(sample.documents, name).toEqual([])
      expect(sample.jobs, name).toEqual([])
      expect(sample.cost.writes, name).toBe(0)
      expect(sample.cost.scheduled, name).toBe(0)
      expect(sample.cost.documents, name).toBeLessThanOrEqual(24)
      expect(sample.cost.ranges, name).toBeLessThanOrEqual(24)
      expect(sample.cost.bytes, name).toBeLessThanOrEqual(16_384)
    } else {
      if (!hasDevPeer) assertDisabled(name, sample)
      const expectedSample = hasDevPeer
        ? withReviewed828RubricRedactionDelta(name, withReviewed656ReflowChainingDelta(name, withFolderLivenessDelta(name, expected!)))
        : expected!
      assertExactParity(name, sample, expectedSample, hasDevPeer ? parityAllowance(name) : undefined)
    }
    executed.add(name)
  }
  for (const name of Object.keys(folderLivenessReadDeltas)) {
    expect(executed.has(name), `Unused folder-liveness read delta: ${name}`).toBe(true)
  }
  requireRegistrationEvidence(affected, executed, new Set(), dev, expectedDisabled)
  expect([...executed].filter(name => dev.has(name)).sort()).toEqual([...Object.keys(cases), ...Object.keys(untouchedDevDisabledCases)].sort())
  expect([...executed].filter(name => !dev.has(name)).sort()).toEqual([...expectedDisabled].sort())
})

test('a disposition on a registration that reaches an affected table fails', async () => {
  const source = 'convex/paritySentinel.ts'
  const caller = 'server/api/sentinel.get.ts'
  const registered = query({ args: {}, handler: async ctx => await ctx.db.query('studySessions').first() })
  const registrations = await publicFunctions({ [source]: async () => ({ registered }) })
  const unchanged = 'api.paritySentinel.registered'
  const sources = { [source]: String(Reflect.get(registered, '_handler')), [caller]: unchanged }
  const baseline: ScopeGolden = {
    base: pin, sources: [[caller, createHash('sha256').update(unchanged).digest('hex')]],
    tables: [], registrations: ['paritySentinel:registered', 'GET /api/sentinel'],
  }
  const affected = affectedRegistrations(sources, [...registrations, { source: caller, name: 'GET /api/sentinel' }], baseline)
  const names = new Set(baseline.registrations)
  expect(() => requireRegistrationEvidence(affected, new Set(), names, names, new Set())).toThrow(
    'Disposition reaches changed code: GET /api/sentinel',
  )
})

test('a deleted executed parity case fails even with its golden still present', () => {
  const route = 'GET /api/export/me'
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set(), new Set(), new Set([route]), new Set()))
    .toThrow(`Missing executed parity case: ${route}`)
})

test('a new registration requires an executed pinned disabled case', () => {
  const route = 'learnV2Today:recordCheckPresentation'
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set([route]), new Set(), new Set(), new Set()))
    .toThrow(`Missing executed disabled case: ${route}`)
  expect(() => requireRegistrationEvidence(new Map([[route, true]]), new Set(), new Set(), new Set(), new Set([route])))
    .toThrow(`Missing executed disabled case: ${route}`)
})

async function writeFixture(field: 'name' | 'documentCount') {
  const write = mutation({
    args: { id: v.id('folders') },
    handler: async (ctx, { id }) => {
      await ctx.db.patch(id, field === 'name' ? { name: 'New value' } : { documentCount: 1 })
      return null
    },
  })
  const t = convexTest({ schema, modules: measuredModules({ ...convexModules, '../../../convex/parityWrite.ts': async () => ({ write }) }),
    transactionLimits: true })
  const id = await t.run(ctx => ctx.db.insert('folders', { userId: 'parity-owner', name: 'Original', documentCount: 0 }))
  return await observeParityCase(t, ['folders'], false, () => invokeRegistration(t.withIdentity({ tokenIdentifier: 'parity-owner' }),
    'mutation', 'parityWrite:write', { id }))
}

test('a write to a different field fails even when its write count matches', async () => {
  const golden = await writeFixture('name')
  const result = await writeFixture('documentCount')
  expect([golden.cost.writes, result.cost.writes]).toEqual([1, 1])
  expect(() => assertExactParity('write sentinel', result, golden)).toThrow('differs from its pinned')
})

test('removing a pinned field fails rather than loosening comparison', async () => {
  const result = await writeFixture('name')
  const incomplete = structuredClone(result)
  Reflect.deleteProperty(incomplete.cost, 'bytes')
  expect(() => assertExactParity('golden sentinel', result, incomplete)).toThrow('differs from its pinned')
})
