import { v } from 'convex/values'
import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import { LEARN_V2_FORMATIVE_PRACTICE_VERSION } from '../../shared/learn-v2-formative'
import { LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION } from '../../shared/learn-v2-session-content'
import { learnWorkloadTreatmentValidator } from '../../shared/learn-v2-scheduling'
import { LEARN_V2_TEACHING_API_VERSION } from '../../shared/learn-v2-teaching-api'
import {
  learnClaimEvidenceGroupValidator,
  learnClaimProvenanceTierValidator,
  learnRetrievalStatusValidator,
  learnSurfaceCaseRoleValidator,
  learnSurfaceReleaseBoundaryValidator,
  learnSurfaceRoleValidator,
  learnTeachingPurposeValidator,
} from '../../shared/learn-v2-teaching-storage-manifest'

const learnRichContentSegmentValidator = v.union(
  v.object({
    kind: v.literal('markdown'),
    source: v.string(),
    claimOrders: v.array(v.number()),
  }),
  v.object({
    kind: v.literal('mermaid'),
    source: v.string(),
    description: v.string(),
    claimOrders: v.array(v.number()),
  }),
)

const learnRichContentBodyValidator = v.object({
  version: v.literal(LEARN_RICH_CONTENT_VERSION),
  segments: v.array(learnRichContentSegmentValidator),
})

const learnPublicT1AttributionValidator = v.object({
  canonicalLocator: v.string(),
  attributionLabel: v.string(),
})

const learnPublicComparisonGuideValidator = v.object({
  feedbackMode: v.literal('reference_comparison'),
  evaluationStatus: v.literal('not_evaluated'),
  essentialPoints: v.array(v.string()),
})

const learnPublicFadedPracticePromptValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
})

const learnPublicFadedPracticeGuideValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
  finalStepSummary: v.string(),
})

const learnFormativeStageDeliveryEntryValidator = v.object({
  status: v.union(
    v.literal('not_applicable'),
    v.literal('pending_delivery'),
    v.literal('delivered_awaiting_response'),
    v.literal('response_accepted_guide_released'),
    v.literal('awaiting_application_seal'),
    v.literal('blocked_unknown_target'),
    v.literal('withheld_test_open'),
  ),
  responseSlotId: v.optional(v.id('learnResponseSlots')),
  submissionId: v.optional(v.id('learnResponses')),
  guideReleasedAt: v.optional(v.number()),
  guideDeliveryExposureId: v.optional(v.id('learnAssessmentExposures')),
})

const learnSessionStageDeliveryStateValidator = v.object({
  version: v.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
  currentStage: v.union(
    v.literal('retrieval'),
    v.literal('prediction'),
    v.literal('explanation'),
    v.literal('worked_example'),
    v.literal('practice'),
    v.literal('independent_application'),
    v.literal('teach_back'),
    v.literal('completed'),
  ),
  retrievalApplicability: learnRetrievalStatusValidator,
  activeTestOpen: v.boolean(),
  applicationSealed: v.boolean(),
  applicationSubmissionId: v.optional(v.id('learnResponses')),
  stages: v.object({
    retrieval: learnFormativeStageDeliveryEntryValidator,
    prediction: learnFormativeStageDeliveryEntryValidator,
    practice: learnFormativeStageDeliveryEntryValidator,
    teach_back: learnFormativeStageDeliveryEntryValidator,
  }),
})

export const learnTodayTeachingAvailableValidator = v.object({
  version: v.literal(LEARN_V2_TEACHING_API_VERSION),
  player: v.literal('today'),
  status: v.literal('available'),
  studySessionId: v.id('studySessions'),
  contentVersion: v.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  purpose: learnTeachingPurposeValidator,
  workload: learnWorkloadTreatmentValidator,
  teachingAvailability: v.union(v.literal('t0_backed'), v.literal('teaching_only_t1_t2')),
  assessmentEligibility: v.union(v.literal('eligible_t0'), v.literal('ineligible_no_t0')),
  objectiveMetadata: v.object({
    objectiveId: v.id('learnObjectives'),
    title: v.string(),
    capability: v.string(),
  }),
  scheduleMetadata: v.object({
    nextReviewAt: v.union(v.number(), v.null()),
    reviewState: v.union(v.literal('scheduled'), v.literal('not_scheduled'), v.literal('completed')),
  }),
  retrievalState: v.union(
    v.object({ status: v.literal('selected'), targetObjectiveId: v.id('learnObjectives') }),
    v.object({
      status: v.literal('not_applicable_no_prior_teaching'),
      briefMarker: v.union(v.literal('no_prior_target'), v.literal('entry_recall')),
    }),
    v.object({ status: v.literal('retrieval_target_unknown') }),
  ),
  stageState: learnSessionStageDeliveryStateValidator,
  surfaces: v.array(v.object({
    surfaceId: v.string(),
    role: learnSurfaceRoleValidator,
    path: v.string(),
    targetObjectiveId: v.id('learnObjectives'),
    caseRole: learnSurfaceCaseRoleValidator,
    releaseBoundary: learnSurfaceReleaseBoundaryValidator,
    provenanceTier: learnClaimProvenanceTierValidator,
    provenanceLabel: v.union(
      v.literal('source_checked'),
      v.literal('fetched_attributed'),
      v.literal('not_source_checked'),
    ),
    t1Attribution: v.union(learnPublicT1AttributionValidator, v.null()),
    richContentVersion: v.literal(LEARN_RICH_CONTENT_VERSION),
    body: learnRichContentBodyValidator,
    plainText: v.string(),
    claimOrders: v.array(v.number()),
    comparisonGuide: v.union(learnPublicComparisonGuideValidator, v.null()),
    fadedPracticePrompt: v.union(learnPublicFadedPracticePromptValidator, v.null()),
    fadedPracticeGuide: v.union(learnPublicFadedPracticeGuideValidator, v.null()),
  })),
  withheldSurfaces: v.array(v.object({
    role: learnSurfaceRoleValidator,
    releaseBoundary: learnSurfaceReleaseBoundaryValidator,
    reasonCode: v.union(
      v.literal('test_open'),
      v.literal('not_delivered'),
      v.literal('retrieval_target_unknown'),
      v.literal('retrieval_evidence_unavailable'),
      v.literal('unavailable'),
    ),
  })),
  claims: v.array(v.object({
    order: v.number(),
    claim: v.string(),
    provenanceTier: learnClaimProvenanceTierValidator,
    evidenceGroup: learnClaimEvidenceGroupValidator,
    targetObjectiveId: v.id('learnObjectives'),
    sourceCount: v.number(),
    t1Attribution: v.union(learnPublicT1AttributionValidator, v.null()),
  })),
})

const {
  player: _todayTeachingPlayer,
  studySessionId: _todayTeachingSessionId,
  ...sharedCanvasTeachingAvailableFields
} = learnTodayTeachingAvailableValidator.fields

export const learnCanvasTeachingAvailableValidator = v.object({
  ...sharedCanvasTeachingAvailableFields,
  player: v.literal('canvas'),
  threadId: v.id('learningThreads'),
  activityId: v.string(),
  rendererVersion: v.literal('learn-adaptive.renderer.rich.v1'),
})

export const learnV2JourneyPhaseDSummaryValidator = v.object({
  contentVersion: v.literal(LEARN_V2_PURPOSE_SESSION_CONTENT_VERSION),
  sessionContentId: v.id('sessionContent'),
  contentRevision: v.number(),
  purpose: learnTeachingPurposeValidator,
  workload: v.object({
    treatment: learnWorkloadTreatmentValidator,
    effectiveDurationMinutes: v.number(),
    originalEstimatedMinutes: v.number(),
  }),
  teachingAvailability: v.union(v.literal('t0_backed'), v.literal('teaching_only_t1_t2')),
  assessmentEligibility: v.union(v.literal('eligible_t0'), v.literal('ineligible_no_t0')),
  retrievalState: v.union(
    v.object({ status: v.literal('selected'), targetObjectiveId: v.id('learnObjectives') }),
    v.object({ status: v.literal('not_applicable_no_prior_teaching'), marker: v.string() }),
    v.object({ status: v.literal('retrieval_evidence_unavailable') }),
    v.object({ status: v.literal('retrieval_target_unknown') }),
  ),
  formativeStage: v.object({
    currentStage: v.string(),
    retrievalApplicability: learnRetrievalStatusValidator,
    applicationReady: v.boolean(),
    applicationBlockingReasons: v.array(v.string()),
    applicationSealed: v.boolean(),
    activeTestOpen: v.boolean(),
  }),
  releasedSurfaceRoles: v.array(learnSurfaceRoleValidator),
  withheldSurfaceRoles: v.array(learnSurfaceRoleValidator),
  teachingEpoch: v.union(v.object({ epochId: v.string(), digest: v.string() }), v.null()),
})
