import { v } from 'convex/values'
import { learnV2AssessmentContractV2Validator } from '../../shared/learn-v2-mastery-ladder'

const LEARN_TEACHING_CONTRACT = 'learn-v2.teaching.v1' as const
const learnTeachingContractValidator = v.literal(LEARN_TEACHING_CONTRACT)
const LEARN_V2_PUBLIC_API_VERSION = 'learn-v2.public-api.v1' as const
const LEARN_V2_RESPONSE_CONTRACT_VERSION = 'learn-v2.responses.v1' as const
const LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION = 'learn-v2.assessment-disclosure.v1' as const
const LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION = 'learn-v2.assessment-capabilities.v1' as const
const ADAPTIVE_FEEDBACK_TEMPLATE_VERSION = 'learn-adaptive.feedback-templates.v1' as const
const ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION = 'learn-adaptive.misconception-taxonomy.v1' as const

const literals = <const T extends string>(values: readonly T[]) => v.union(...values.map(value => v.literal(value)))
const nullableNumber = v.union(v.number(), v.null())
const nullableString = v.union(v.string(), v.null())
const observation = v.union(v.boolean(), v.literal('unknown'))

const ADAPTIVE_MISCONCEPTION_TAGS = [
  'missing_required_step',
  'unsupported_claim',
  'confused_concepts',
  'incorrect_sequence',
  'scope_overgeneralization',
  'incomplete_transfer',
  'calculation_or_unit_error',
  'evidence_mismatch',
] as const

const LEARN_V2_ASSESSMENT_PHASES = [
  'preparing', 'ready', 'test_open', 'submitted_sealed', 'scoring_pending', 'scored_pass', 'scored_fail',
  'retryable_failure', 'reconciliation_required', 'invalid', 'cancelled', 'abandoned',
] as const

const LEARN_V2_RESPONSE_REJECTION_CODES = [
  'disabled', 'unavailable', 'invalid_payload', 'empty_response', 'payload_too_large',
  'stale_revision', 'idempotency_conflict', 'already_accepted', 'not_delivered',
  'evidence_unavailable', 'verification_incomplete', 'outside_window', 'pins_mismatch', 'unauthorized',
  'confidence_required', 'confidence_not_requested', 'source_scope_too_large',
  'item_evidence_limit', 'item_payload_limit', 'item_scoring_request_limit', 'provider_payload_unavailable',
] as const

const LEARN_V2_PUBLIC_FEEDBACK_CODES = ['pass', 'needs_review', 'assisted_result', 'excluded_result'] as const

const phaseValidator = literals(LEARN_V2_ASSESSMENT_PHASES)
const responseTargetValidator = v.union(
  v.object({ responseSlotId: v.id('learnResponseSlots') }),
  v.object({ assessmentOpportunityId: v.id('learnAssessmentOpportunities') }),
)
const slotResponseTargetValidator = v.object({ responseSlotId: v.id('learnResponseSlots') })
const responsePayloadValidator = v.union(
  v.object({ kind: v.literal('text'), text: v.string() }),
  v.object({ kind: v.literal('keyed'), keys: v.array(v.string()) }),
  v.object({ kind: v.literal('numeric'), value: v.number(), unit: v.string() }),
  v.object({ kind: v.literal('ordered'), entries: v.array(v.string()) }),
  v.object({ kind: v.literal('source_comparison'), sourceRef: v.string(), comparison: v.string() }),
)
const responseEntryValidator = v.object({
  target: responseTargetValidator,
  expectedRevision: v.number(),
  payload: responsePayloadValidator,
  confidence: v.optional(v.number()),
  instrumentation: v.optional(v.object({ pasteObserved: observation, focusLossObserved: observation, version: v.string() })),
})
const acceptResponseArgs = v.object({
  version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION),
  idempotencyKey: v.string(),
  response: responseEntryValidator,
})
const slotResponseEntryValidator = v.object({
  target: slotResponseTargetValidator,
  expectedRevision: v.number(),
  payload: responsePayloadValidator,
  confidence: v.optional(v.number()),
  instrumentation: v.optional(v.object({ pasteObserved: observation, focusLossObserved: observation, version: v.string() })),
})
const acceptSlotResponseArgs = v.object({
  version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION),
  idempotencyKey: v.string(),
  response: slotResponseEntryValidator,
})
const acceptMasterySubmissionArgs = v.object({
  submission: v.union(acceptResponseArgs, v.object({
    version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION),
    idempotencyKey: v.string(),
    teachBack: responseEntryValidator,
    application: responseEntryValidator,
  })),
})
const responseReceiptValidator = v.union(
  v.object({ kind: v.literal('rejected'), version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION), reasonCode: literals(LEARN_V2_RESPONSE_REJECTION_CODES) }),
  v.object({ kind: v.literal('retryable'), version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION), reasonCode: v.literal('verification_incomplete') }),
  v.object({
    kind: v.literal('accepted'),
    version: v.literal(LEARN_V2_RESPONSE_CONTRACT_VERSION),
    target: responseTargetValidator,
    submissionId: v.id('learnResponses'),
    acceptedAt: v.number(),
    revision: v.number(),
    phase: literals(['accepted', 'submitted_sealed']),
    bodyAvailability: v.literal('available'),
  }),
)
const unavailableValidator = v.object({
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  status: literals(['disabled', 'unavailable']),
  reasonCodes: v.array(v.string()),
})
const assistanceValidator = v.object({
  policyVersion: v.string(),
  state: literals(['unassisted', 'assisted', 'unknown']),
  assistanceRevision: v.number(),
  substantiveHintUsedAt: nullableNumber,
  answerRevealedAt: nullableNumber,
  priorExposure: literals(['known', 'unknown', 'prospectively_unexposed']),
  outsideHelp: literals(['reported', 'not_reported', 'unknown']),
  pasteObserved: observation,
  focusLossObserved: observation,
  instrumentationVersion: v.string(),
  instrumentationProvenance: v.string(),
})
const validityValidator = v.object({
  policyVersion: v.string(),
  status: literals(['valid', 'excluded', 'unknown']),
  measurementEligible: v.boolean(),
  masteryEligible: v.boolean(),
  exclusionReasons: v.array(v.string()),
})
const safeResultValidator = v.object({
  attemptId: v.id('masteryAttempts'),
  scorePercent: v.number(),
  thresholdPercent: v.literal(80),
  scoreCommittedAt: v.number(),
  feedbackCodes: v.array(literals(LEARN_V2_PUBLIC_FEEDBACK_CODES)),
})
const responseWorkValidator = v.object({
  version: v.literal(LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION),
  submissionId: v.id('learnResponses'),
  acceptedAt: v.number(),
  confidence: v.optional(v.number()),
  assistanceSnapshot: assistanceValidator,
  validitySnapshot: validityValidator,
  currentEligibility: literals(['eligible', 'excluded', 'unknown']),
  body: v.union(
    v.object({ bodyAvailability: v.literal('available'), payload: responsePayloadValidator }),
    v.object({ bodyAvailability: v.literal('unavailable'), reasonCode: v.literal('evidence_unavailable') }),
    v.object({ bodyAvailability: v.literal('purged'), reasonCode: v.literal('evidence_unavailable'), purgedAt: v.number() }),
  ),
  result: v.union(safeResultValidator, v.null()),
})
const responseStateValidator = v.union(unavailableValidator, v.object({
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  status: v.literal('available'),
  target: responseTargetValidator,
  revision: v.number(),
  state: literals(['open', 'accepted', 'terminal']),
  work: v.union(responseWorkValidator, v.null()),
}))
const terminalizeResponseArgs = {
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  target: responseTargetValidator,
  expectedRevision: v.number(),
  idempotencyKey: v.string(),
  reason: literals(['cancelled', 'abandoned']),
}
const terminalizeResponseValidator = v.union(unavailableValidator, v.object({
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  status: v.literal('terminal'),
  target: responseTargetValidator,
  revision: v.number(),
  reason: literals(['cancelled', 'abandoned']),
  terminalizedAt: v.number(),
}))
const assessmentReferenceArgs = {
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
}
const grantAssessmentDeliveryArgs = {
  ...assessmentReferenceArgs,
  expectedRevision: v.number(),
  idempotencyKey: v.string(),
}
const grantAssessmentDeliveryValidator = v.union(unavailableValidator, v.object({
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  status: v.literal('granted'),
  assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
  deliveryGrantId: v.id('learnAssessmentExposures'),
  revision: v.number(),
  phase: v.literal('test_open'),
}))
const assessmentIdentityValidator = v.union(
  v.object({ kind: v.literal('measurement'), itemId: v.id('learnMeasurementItems'), itemRevision: v.number(), promptDigest: v.string() }),
  v.object({ kind: v.literal('session_application'), sessionContentId: v.id('sessionContent'), contentRevision: v.number(), promptDigest: v.string() }),
  v.object({ kind: v.literal('calibration'), objectiveId: v.id('learnObjectives'), blueprintRevisionId: v.id('learnBlueprintRevisions'), promptDigest: v.string() }),
)
const assessmentDeliveryValidator = v.union(
  unavailableValidator,
  v.object({
    status: v.literal('delivered'),
    version: v.literal(LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION),
    assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
    deliveryGrantId: v.id('learnAssessmentExposures'),
    identity: assessmentIdentityValidator,
    phase: phaseValidator,
    prompt: v.string(),
    declaredStimulus: nullableString,
    instructions: v.string(),
    responseSpec: v.union(
      v.object({ kind: v.literal('keyed'), version: v.string(), maxSelections: v.number() }),
      v.object({ kind: v.literal('numeric'), version: v.string(), unit: v.string() }),
      v.object({ kind: v.literal('ordered'), version: v.string(), maxEntries: v.number() }),
      v.object({ kind: v.literal('bounded_rubric'), version: v.string(), maxCodeUnits: v.literal(12000) }),
    ),
    deliveredOptions: v.optional(v.array(v.object({ optionId: v.string(), text: v.string() }))),
  }),
  v.object({
    status: v.literal('unavailable'),
    version: v.literal(LEARN_V2_ASSESSMENT_DISCLOSURE_VERSION),
    reasonCode: literals(['not_delivered', 'disclosure_unknown', 'evidence_unavailable', 'unavailable']),
  }),
)
const assessmentStateValidator = v.union(unavailableValidator, v.object({
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  status: v.literal('available'),
  assessmentOpportunityId: v.id('learnAssessmentOpportunities'),
  revision: v.number(),
  phase: phaseValidator,
  submissionId: v.union(v.id('learnResponses'), v.null()),
  capabilities: v.object({
    version: v.literal(LEARN_V2_ASSESSMENT_CAPABILITIES_VERSION),
    status: literals(['disabled', 'unavailable', 'available']),
    canDeliver: v.boolean(),
    canSubmit: v.boolean(),
    canRequestAssistance: v.boolean(),
    canTeachSeparateCase: v.boolean(),
    canReadFeedback: v.boolean(),
    reasonCodes: v.array(v.string()),
  }),
}))
const scoreMasterySubmissionValidator = v.union(
  unavailableValidator,
  v.object({
    version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
    status: literals(['scoring_pending', 'retryable_failure', 'reconciliation_required', 'invalid']),
    submissionId: v.id('learnResponses'),
    reasonCodes: v.array(v.string()),
  }),
  v.object({
    version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
    status: v.literal('scored'),
    submissionId: v.id('learnResponses'),
    result: safeResultValidator,
  }),
)

export const slice5UnavailableValidator = v.object({ status: v.literal('unavailable') })

export function slice5ClosedOutcome<T extends ReturnType<typeof v.object>>(payload: T) {
  return v.union(slice5UnavailableValidator, payload)
}

const controlledFeedbackValidator = v.object({
  templateVersion: v.literal(ADAPTIVE_FEEDBACK_TEMPLATE_VERSION),
  taxonomyVersion: v.literal(ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION),
  criterionResults: v.array(v.object({
    key: v.string(),
    label: v.string(),
    awarded: v.boolean(),
    template: v.union(v.literal('criterion_met'), v.literal('criterion_not_met')),
    message: v.string(),
  })),
  misconceptionTags: v.array(v.union(...ADAPTIVE_MISCONCEPTION_TAGS.map(tag => v.literal(tag)))),
  misconceptionFeedback: v.array(v.object({
    tag: v.union(...ADAPTIVE_MISCONCEPTION_TAGS.map(tag => v.literal(tag))),
    template: v.union(v.literal('evidence_insufficient'), v.literal('response_incomplete')),
    message: v.string(),
  })),
})

export const treatmentAssistanceResultValidator = v.union(
  v.object({
    status: v.literal('recorded'),
    revision: v.number(),
    replayed: v.boolean(),
    assistance: v.object({
      kind: v.union(v.literal('substantive_hint'), v.literal('answer_reveal')),
      content: v.string(),
    }),
  }),
  v.object({
    status: v.literal('denied'),
    revision: v.number(),
    reasonCode: v.literal('unavailable'),
  }),
  v.object({
    admission: v.object({
      version: v.literal('learn-v2.help-admission.v1'),
      status: v.literal('denied'),
      reasonCode: v.union(v.literal('test_open'), v.literal('disclosure_unknown'), v.literal('unavailable')),
    }),
    value: v.null(),
  }),
)

export const recordAssistanceUseOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  result: treatmentAssistanceResultValidator,
}))

export const masteryAttemptPayloadValidator = v.union(
  v.object({
    status: v.literal('completed'),
    attemptId: v.id('masteryAttempts'),
    scorePercent: v.optional(v.number()),
    state: v.optional(v.string()),
    nextReviewAt: v.optional(v.union(v.number(), v.null())),
    feedback: v.optional(controlledFeedbackValidator),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('in_progress'),
    replayed: v.literal(false),
  }),
  v.object({
    status: v.union(v.literal('denied'), v.literal('blocked'), v.literal('invalid')),
    code: v.string(),
    message: v.string(),
    retryable: v.boolean(),
  }),
)

export const submitMasteryAttemptOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  attempt: masteryAttemptPayloadValidator,
}))

export const treatmentBeginMasteryScoringResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('replay'),
    attemptId: v.id('masteryAttempts'),
    scorePercent: v.optional(v.number()),
    state: v.optional(v.string()),
    nextReviewAt: v.union(v.number(), v.null()),
    feedback: controlledFeedbackValidator,
  }),
  v.object({ kind: v.literal('pending'), status: v.literal('in_progress') }),
  v.object({
    kind: v.literal('blocked'),
    code: v.string(),
    message: v.string(),
    retryable: v.boolean(),
  }),
  v.object({
    kind: v.literal('acquired'),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
  }),
)

export const treatmentMasteryScoringInputValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('replay'),
    attemptId: v.id('masteryAttempts'),
    scorePercent: v.optional(v.number()),
    state: v.optional(v.string()),
    nextReviewAt: v.union(v.number(), v.null()),
    feedback: controlledFeedbackValidator,
  }),
  v.object({
    kind: v.literal('score'),
    model: v.string(),
    openWeightR5Mode: v.optional(v.literal(true)),
    openWeightR5Pair: v.optional(v.object({
      epoch: v.string(),
      scorerVersion: v.string(),
      primaryModel: v.string(),
      guardModel: v.string(),
      tieBreakerModel: v.optional(v.string()),
    })),
    requireApprovedBaseline: v.optional(v.literal(true)),
    rubric: v.object({
      version: v.string(),
      kind: v.optional(v.union(v.literal('machine_checkable'), v.literal('bounded_rubric'))),
      responseFormat: v.optional(v.union(v.literal('short_text'), v.literal('structured'))),
      instructions: v.optional(v.string()),
      passingScorePercent: v.optional(v.number()),
      essentialCriterionKeys: v.optional(v.array(v.string())),
      criteria: v.array(v.object({
        key: v.string(),
        description: v.optional(v.string()),
        weightPercent: v.number(),
        essential: v.optional(v.boolean()),
      })),
    }),
    challenge: v.string(),
    evidence: v.array(v.object({
      alias: v.string(),
      claim: v.string(),
      excerpt: v.optional(v.string()),
      folderEvidence: v.optional(v.object({
        documentId: v.string(),
        contentHash: v.string(),
        sourceRevision: v.string(),
      })),
    })),
    sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    contentRevisionPins: v.array(v.object({
      claimId: v.string(),
      supportId: v.string(),
      sourceExcerptId: v.string(),
      sourceSnapshotId: v.string(),
      sourceRevisionNumber: v.number(),
      sourceRecordRevision: v.number(),
      sourceRevision: v.union(v.string(), v.null()),
      excerptLocator: v.string(),
      verifierVersion: v.string(),
    })),
    verifierVersions: v.array(v.string()),
  }),
)

export const treatmentMasteryJobTransitionResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({ kind: v.literal('ok') }),
  v.object({ kind: v.literal('allowed') }),
  v.object({ kind: v.literal('recorded') }),
  v.object({
    kind: v.union(v.literal('blocked'), v.literal('denied')),
    code: v.string(),
    retryable: v.boolean(),
    retryAfterMs: v.optional(v.number()),
  }),
)

export const treatmentRecordMasteryAttemptResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('recorded'),
    attemptId: v.id('masteryAttempts'),
    scorePercent: v.optional(v.number()),
    state: v.optional(v.string()),
    nextReviewAt: v.union(v.number(), v.null()),
    feedback: controlledFeedbackValidator,
    replayed: v.boolean(),
  }),
)

export const treatmentMasteryRecoveryResultValidator = v.object({
  status: v.union(v.literal('recovered'), v.literal('blocked'), v.literal('skipped')),
})

export const treatmentCalibrationOutcomePayloadValidator = v.union(
  v.object({
    status: v.literal('completed'),
    attemptId: v.id('masteryAttempts'),
    result: v.union(v.string(), v.null()),
    schedulingPriority: v.optional(v.union(v.literal('remediation'), v.literal('standard'), v.literal('deprioritized'))),
    replayed: v.boolean(),
  }),
  v.object({
    status: v.literal('in_progress'),
    replayed: v.literal(false),
  }),
)

export const submitCalibrationAttemptOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  attempt: treatmentCalibrationOutcomePayloadValidator,
}))

export const completeCalibrationOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  learningVoid: v.object({
    _id: v.id('learningVoids'),
    status: v.literal('plan_review'),
    revision: v.number(),
    activeBlueprintRevisionId: v.id('learnBlueprintRevisions'),
  }),
}))

export const treatmentCalibrationTransitionResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({ kind: v.literal('ok'), revision: v.optional(v.number()) }),
  v.object({
    kind: v.literal('replay'),
    attemptId: v.id('masteryAttempts'),
    result: v.optional(v.string()),
  }),
  v.object({
    kind: v.literal('pending'),
    status: v.union(v.literal('blocked'), v.literal('in_progress')),
  }),
  v.object({
    kind: v.literal('acquired'),
    jobId: v.id('learnJobs'),
    leaseToken: v.string(),
    revision: v.number(),
  }),
  v.object({
    kind: v.literal('recorded'),
    attemptId: v.id('masteryAttempts'),
    result: v.union(v.string(), v.null()),
    schedulingPriority: v.optional(v.union(v.literal('remediation'), v.literal('standard'), v.literal('deprioritized'))),
    replayed: v.boolean(),
  }),
)

export const treatmentCalibrationScoringInputValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('ready'),
    model: v.string(),
    objective: v.object({
      title: v.string(),
      capability: v.optional(v.string()),
      assessmentContract: v.union(
        v.object({
          version: v.literal('learn-v2.assessment.v1'),
          kind: v.union(v.literal('machine_checkable'), v.literal('bounded_rubric')),
          responseFormat: v.union(v.literal('short_text'), v.literal('structured')),
          instructions: v.string(),
          passingScorePercent: v.literal(80),
          criteria: v.array(v.object({
            key: v.string(),
            description: v.string(),
            weightPercent: v.number(),
          })),
        }),
        learnV2AssessmentContractV2Validator,
      ),
    }),
    evidence: v.array(v.object({
      alias: v.string(),
      locator: v.string(),
      excerpt: v.optional(v.string()),
      folderEvidence: v.optional(v.object({
        documentId: v.string(),
        contentHash: v.string(),
        sourceRevision: v.string(),
      })),
    })),
    sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    contentRevisionPins: v.array(v.object({
      sourceSnapshotId: v.string(),
      sourceExcerptId: v.string(),
      locator: v.string(),
      revision: v.number(),
      recordRevision: v.number(),
      sourceRevision: v.union(v.string(), v.null()),
      evidenceContentHash: v.string(),
    })),
    verifierVersions: v.array(v.string()),
    learnerResponse: v.string(),
  }),
)

export const enrollMeasurementTargetValidator = v.union(
  v.object({
    kind: v.literal('session'),
    studySessionId: v.id('studySessions'),
  }),
  v.object({
    kind: v.literal('canvas'),
    threadId: v.id('learningThreads'),
    activityId: v.id('learningThreadActivities'),
  }),
)

export const enrollMeasurementProspectOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  enrollment: v.object({
    status: v.union(v.literal('admitted'), v.literal('excluded'), v.literal('unavailable')),
    reasonCode: v.optional(v.string()),
  }),
}))

export const grantAssessmentDeliveryArgsValidator = {
  contract: learnTeachingContractValidator,
  ...grantAssessmentDeliveryArgs,
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const grantAssessmentDeliveryOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  delivery: grantAssessmentDeliveryValidator,
}))

export const getAssessmentArgsValidator = {
  contract: learnTeachingContractValidator,
  ...assessmentReferenceArgs,
  flow: v.union(v.literal('today'), v.literal('canvas')),
}

export const getAssessmentOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  assessment: assessmentDeliveryValidator,
}))

export const getAssessmentStateOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  assessmentState: assessmentStateValidator,
}))

export const acceptResponseArgsValidator = {
  contract: learnTeachingContractValidator,
  submission: acceptSlotResponseArgs,
}

export const acceptResponseOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  receipt: responseReceiptValidator,
}))

export const getResponseStateArgsValidator = {
  contract: learnTeachingContractValidator,
  target: responseTargetValidator,
  submissionId: v.optional(v.id('learnResponses')),
}

export const getResponseStateOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  state: responseStateValidator,
}))

export const terminalizeResponseArgsValidator = {
  contract: learnTeachingContractValidator,
  ...terminalizeResponseArgs,
}

export const terminalizeResponseOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  result: terminalizeResponseValidator,
}))

export const acceptMasterySubmissionArgsValidator = {
  contract: learnTeachingContractValidator,
  submission: acceptMasterySubmissionArgs.fields.submission,
}

export const acceptMasterySubmissionOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  receipt: responseReceiptValidator,
}))

export const scoreMasterySubmissionArgsValidator = {
  contract: learnTeachingContractValidator,
  version: v.literal(LEARN_V2_PUBLIC_API_VERSION),
  submissionId: v.id('learnResponses'),
  idempotencyKey: v.string(),
}

export const scoreMasterySubmissionOutcomeValidator = slice5ClosedOutcome(v.object({
  status: v.literal('ok'),
  contract: learnTeachingContractValidator,
  scoring: scoreMasterySubmissionValidator,
}))

export const treatmentSealedScoringTransitionResultValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({ kind: v.literal('scored'), attemptId: v.id('masteryAttempts') }),
  v.object({ kind: v.literal('receipt'), executionId: v.id('learnScoringExecutions') }),
  v.object({ kind: v.literal('pending') }),
  v.object({ kind: v.literal('blocked'), reasonCode: v.string() }),
  v.object({ kind: v.literal('acquired'), leaseToken: v.string(), jobId: v.id('learnJobs') }),
  v.object({ kind: v.literal('registered'), executionId: v.id('learnScoringExecutions') }),
  v.object({ kind: v.literal('recorded'), verified: v.boolean() }),
  v.object({ kind: v.literal('committed'), attemptId: v.id('masteryAttempts') }),
  v.object({ kind: v.literal('failed') }),
)

export const treatmentSealedScoringInputValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('ready'),
    payloadJson: v.string(),
  }),
)

export const treatmentSealedScoringStateValidator = v.union(
  v.object({ kind: v.literal('unavailable') }),
  v.object({
    kind: v.literal('ok'),
    scoring: scoreMasterySubmissionValidator,
  }),
)

export const treatmentDueWorkRecoveryResultValidator = v.object({
  status: v.union(v.literal('released'), v.literal('rescheduled'), v.literal('skipped')),
})
