import { v, type Infer } from 'convex/values'
import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import {
  LEARN_V2_FORMATIVE_FEEDBACK_VERSION,
  LEARN_V2_FORMATIVE_PRACTICE_VERSION,
} from '../../shared/learn-v2-formative'
import {
  learnClaimEvidenceGroupValidator,
  learnClaimProvenanceTierValidator,
  learnCompactFormativeStageStatusValidator,
  learnFormativeStageNameValidator,
  learnRetrievalStatusValidator,
  learnSurfaceCaseRoleValidator,
  learnSurfaceReleaseBoundaryValidator,
  learnSurfaceRoleValidator,
} from '../../shared/learn-v2-teaching-storage-manifest'

export const guideSurfaceRoleValidator = v.union(
  v.literal('retrieval_guide'),
  v.literal('prediction_guide'),
  v.literal('practice_guide'),
  v.literal('teach_back_guide'),
)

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

export const comparisonGuideValidator = v.object({
  feedbackMode: v.literal('reference_comparison'),
  evaluationStatus: v.literal('not_evaluated'),
  essentialPoints: v.array(v.string()),
})

export const fadedPracticePromptValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
})

export const fadedPracticeGuideValidator = v.object({
  totalSteps: v.number(),
  suppliedStepCount: v.number(),
  omittedStepIndexes: v.array(v.number()),
  finalStepSummary: v.string(),
})

export const safeGuideClaimValidator = v.object({
  order: v.number(),
  claim: v.string(),
  provenanceTier: learnClaimProvenanceTierValidator,
  evidenceGroup: learnClaimEvidenceGroupValidator,
  targetObjectiveId: v.id('learnObjectives'),
  sourceCount: v.number(),
})

export const retainedWorkValidator = v.object({
  submissionId: v.id('learnResponses'),
  acceptedAt: v.number(),
  bodyAvailability: v.union(v.literal('available'), v.literal('purged'), v.literal('unavailable')),
  submittedText: v.optional(v.string()),
})

export const deliverFormativeFeedbackArgs = {
  version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
  idempotencyKey: v.string(),
  responseSlotId: v.id('learnResponseSlots'),
  expectedSlotRevision: v.number(),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const deliverFormativeFeedbackResultValidator = v.union(
  v.object({
    status: v.literal('granted'),
    receipt: v.object({
      version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
      stage: learnFormativeStageNameValidator,
      responseSlotId: v.id('learnResponseSlots'),
      submissionId: v.id('learnResponses'),
      guideSurfaceRole: guideSurfaceRoleValidator,
      guideDigest: v.string(),
      guideRevision: v.number(),
      feedbackMode: v.literal('reference_comparison'),
      evaluationStatus: v.literal('not_evaluated'),
      deliveryExposureId: v.id('learnAssessmentExposures'),
      releasedAt: v.number(),
    }),
    assistedOpportunityId: v.union(v.id('learnAssessmentOpportunities'), v.null()),
    assistanceDeliveryExposureId: v.union(v.id('learnAssessmentExposures'), v.null()),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('denied'),
    version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
    responseSlotId: v.id('learnResponseSlots'),
    reasonCode: v.union(
      v.literal('response_required_before_guide'),
      v.literal('application_not_sealed'),
      v.literal('guide_withheld_test_open'),
      v.literal('guide_pins_mismatch'),
      v.literal('retrieval_not_applicable'),
      v.literal('retrieval_target_unknown'),
      v.literal('retrieval_evidence_unavailable'),
      v.literal('stage_not_delivered'),
      v.literal('stale_stage_state'),
      v.literal('idempotency_conflict'),
      v.literal('unauthorized'),
    ),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
    responseSlotId: v.id('learnResponseSlots'),
    reasonCode: v.union(
      v.literal('phase_d_teaching_disabled'),
      v.literal('feedback_unavailable'),
      v.literal('evidence_unavailable'),
      v.literal('retrieval_evidence_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
  }),
)
export type DeliverFormativeFeedbackResult = Infer<typeof deliverFormativeFeedbackResultValidator>

export const getFormativeFeedbackArgs = {
  version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
  responseSlotId: v.id('learnResponseSlots'),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const getFormativeFeedbackResultValidator = v.union(
  v.object({
    status: v.literal('available'),
    version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
    stage: learnFormativeStageNameValidator,
    responseSlotId: v.id('learnResponseSlots'),
    submissionId: v.id('learnResponses'),
    deliveryExposureId: v.id('learnAssessmentExposures'),
    releasedAt: v.number(),
    feedbackMode: v.literal('reference_comparison'),
    evaluationStatus: v.literal('not_evaluated'),
    guide: v.object({
      surfaceId: v.string(),
      role: guideSurfaceRoleValidator,
      targetObjectiveId: v.id('learnObjectives'),
      caseRole: learnSurfaceCaseRoleValidator,
      provenanceTier: v.literal('T0_accepted_evidence'),
      provenanceLabel: v.literal('source_checked'),
      guideDigest: v.string(),
      guideRevision: v.number(),
      richContentVersion: v.literal(LEARN_RICH_CONTENT_VERSION),
      body: learnRichContentBodyValidator,
      plainText: v.string(),
      comparisonGuide: comparisonGuideValidator,
      fadedPracticeGuide: v.union(fadedPracticeGuideValidator, v.null()),
      claimOrders: v.array(v.number()),
    }),
    claims: v.array(safeGuideClaimValidator),
    retainedWork: retainedWorkValidator,
  }),
  v.object({
    status: v.literal('withheld'),
    version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
    responseSlotId: v.id('learnResponseSlots'),
    reasonCode: v.union(
      v.literal('response_required_before_guide'),
      v.literal('application_not_sealed'),
      v.literal('guide_withheld_test_open'),
      v.literal('stage_not_delivered'),
      v.literal('guide_pins_mismatch'),
      v.literal('retrieval_not_applicable'),
      v.literal('retrieval_target_unknown'),
      v.literal('unauthorized'),
    ),
    retainedWork: v.union(retainedWorkValidator, v.null()),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_FORMATIVE_FEEDBACK_VERSION),
    responseSlotId: v.id('learnResponseSlots'),
    reasonCode: v.union(
      v.literal('phase_d_teaching_disabled'),
      v.literal('feedback_unavailable'),
      v.literal('evidence_unavailable'),
      v.literal('retrieval_evidence_unavailable'),
      v.literal('legacy_session_frozen'),
    ),
    retainedWork: v.union(retainedWorkValidator, v.null()),
  }),
)
export type GetFormativeFeedbackResult = Infer<typeof getFormativeFeedbackResultValidator>

export const getFormativeStageStateArgs = {
  version: v.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
  studySessionId: v.id('studySessions'),
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const projectedFormativeSurfaceValidator = v.object({
  surfaceId: v.string(),
  role: learnSurfaceRoleValidator,
  targetObjectiveId: v.id('learnObjectives'),
  caseRole: learnSurfaceCaseRoleValidator,
  releaseBoundary: learnSurfaceReleaseBoundaryValidator,
  provenanceTier: learnClaimProvenanceTierValidator,
  provenanceLabel: v.union(v.literal('source_checked'), v.literal('fetched_attributed'), v.literal('not_source_checked')),
  richContentVersion: v.literal(LEARN_RICH_CONTENT_VERSION),
  body: learnRichContentBodyValidator,
  plainText: v.string(),
  claimOrders: v.array(v.number()),
  comparisonGuide: v.union(comparisonGuideValidator, v.null()),
  fadedPracticePrompt: v.union(fadedPracticePromptValidator, v.null()),
  fadedPracticeGuide: v.union(fadedPracticeGuideValidator, v.null()),
})

export const withheldFormativeSurfaceValidator = v.object({
  role: learnSurfaceRoleValidator,
  releaseBoundary: learnSurfaceReleaseBoundaryValidator,
  reasonCode: v.union(
    v.literal('test_open'),
    v.literal('not_delivered'),
    v.literal('retrieval_target_unknown'),
    v.literal('retrieval_evidence_unavailable'),
    v.literal('unavailable'),
  ),
})

export const projectedFormativeSlotSummaryValidator = v.object({
  stage: learnFormativeStageNameValidator,
  responseSlotId: v.id('learnResponseSlots'),
  revision: v.number(),
  status: v.union(v.literal('open'), v.literal('accepted'), v.literal('terminal')),
})

export const getFormativeStageStateResultValidator = v.union(
  v.object({
    status: v.literal('available'),
    version: v.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
    studySessionId: v.id('studySessions'),
    sessionContentId: v.id('sessionContent'),
    contentRevision: v.number(),
    retrievalApplicability: learnRetrievalStatusValidator,
    applicationReady: v.boolean(),
    applicationBlockingReasons: v.array(v.string()),
    applicationSealed: v.boolean(),
    activeTestOpen: v.boolean(),
    compactStageState: v.object({
      stage: v.union(
        v.literal('retrieval'),
        v.literal('prediction'),
        v.literal('explanation'),
        v.literal('worked_example'),
        v.literal('practice'),
        v.literal('independent_application'),
        v.literal('teach_back'),
        v.literal('completed'),
      ),
      sealed: v.boolean(),
      retrieval: learnCompactFormativeStageStatusValidator,
      prediction: learnCompactFormativeStageStatusValidator,
      practice: learnCompactFormativeStageStatusValidator,
      teachBack: learnCompactFormativeStageStatusValidator,
    }),
    formativeSlots: v.array(projectedFormativeSlotSummaryValidator),
    surfaces: v.array(projectedFormativeSurfaceValidator),
    withheldSurfaces: v.array(withheldFormativeSurfaceValidator),
    claims: v.array(safeGuideClaimValidator),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_FORMATIVE_PRACTICE_VERSION),
    studySessionId: v.id('studySessions'),
    reasonCode: v.union(
      v.literal('phase_d_teaching_disabled'),
      v.literal('legacy_session_frozen'),
      v.literal('evidence_unavailable'),
      v.literal('session_unavailable'),
    ),
  }),
)
export type GetFormativeStageStateResult = Infer<typeof getFormativeStageStateResultValidator>
