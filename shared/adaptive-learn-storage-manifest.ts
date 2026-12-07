import { v } from 'convex/values'
import {
  ADAPTIVE_ACTIVITY_CONTRACT_VERSION,
  ADAPTIVE_ACTIVITY_FALLBACK_VERSION,
  ADAPTIVE_ACTIVITY_RENDERER_VERSION,
  ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION,
  ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION,
} from './learn-adaptive-activity-registry'
import { ADAPTIVE_ACTIVITY_PLAN_VERSION, ADAPTIVE_ACTIVITY_REPLAY_VERSION } from './learn-adaptive-activity-plan'
import { ADAPTIVE_OVERRIDE_VERSION, ADAPTIVE_REASON_TEXT_VERSION, adaptiveAvailableTimeValidator, adaptiveFixedNextPlanValidator, adaptiveOverrideOptionValidator } from './learn-adaptive-controls'
import { ADAPTIVE_OVERRIDE_APPLICATION_VERSION } from './learn-adaptive-override-application'
import { CLARIFICATION_TEMPLATE_VERSION, INITIAL_DECISION_VERSION } from './learn-adaptive-clarification'
import { ADAPTIVE_ROUTER_VERSION } from './learn-adaptive-router'
import {
  LEARN_PROGRESSION_STORAGE_MANIFEST as PROGRESSION_STORAGE_MANIFEST,
  LEARN_PROGRESSION_COLLECTIONS as PROGRESSION_COLLECTIONS,
  LEARN_PROGRESSION_STORAGE_VERSION as PROGRESSION_STORAGE_VERSION,
  LEARN_PROGRESSION_STORAGE_LIMITS as PROGRESSION_STORAGE_LIMITS,
  LEARN_V2_REVISION_REPLACEMENT_VERSION as REVISION_REPLACEMENT_VERSION,
  isLearnProgressionCollection as isProgressionCollection,
  learnProgressionIndexName as progressionIndexName,
  type LearnProgressionCollection,
} from './learn-v2-progression-storage-manifest'
import {
  LEARN_TEACHING_BRIEF_STORAGE_MANIFEST as TEACHING_BRIEF_STORAGE_MANIFEST,
  LEARN_TEACHING_BRIEF_COLLECTIONS as TEACHING_BRIEF_COLLECTIONS,
  LEARN_TEACHING_BRIEF_STORAGE_VERSION as TEACHING_BRIEF_STORAGE_VERSION,
  LEARN_TEACHING_BRIEF_STORAGE_LIMITS as TEACHING_BRIEF_STORAGE_LIMITS,
  isLearnTeachingBriefCollection as isTeachingBriefCollection,
  learnTeachingBriefIndexName as teachingBriefIndexName,
  type LearnTeachingBriefCollection,
} from './learn-v2-teaching-storage-manifest'

export const ADAPTIVE_LEARN_STORAGE_MANIFEST = [
  {
    table: 'learnAdaptiveExperimentAssignments',
    ownerIndex: 'by_userId',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreadContributions',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_createdAt',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreadPromotionProposals',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_createdAt',
    export: 'bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreadPreferences',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_key',
    export: 'bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreadArtifacts',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_updatedAt',
    export: 'redacted_bounded',
    accountDeletion: 'r2_then_delete',
  },
  {
    table: 'learnActivityOverrides',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_createdAt',
    export: 'bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learnActivityEvidenceLinks',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learnActivityDecisions',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_createdAt',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learnActivityEvents',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_occurredAt',
    maintenanceDiscoveryIndex: 'by_occurredAt',
    maintenanceOwnerTimeIndex: 'by_userId_and_occurredAt',
    retentionDays: 90,
    export: 'metadata_only_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learnActivityCommandReceipts',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreadActivities',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId_and_boundaryOrdinal',
    export: 'redacted_bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learnAdaptiveThreadDeletionJobs',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_threadId',
    export: 'bounded',
    accountDeletion: 'delete',
  },
  {
    table: 'learningThreads',
    ownerIndex: 'by_userId',
    parentIndex: 'by_userId_and_updatedAt',
    export: 'bounded',
    accountDeletion: 'delete',
  },
] as const

// Anonymous product accounting is intentionally outside owner export/deletion.
// Hour/day aggregates expire after their UTC window plus one day; the single
// safety row persists so deletion, rollover, and lease expiry cannot reset it.
export const ADAPTIVE_PROVIDER_OPERATIONAL_STORAGE_MANIFEST = {
  table: 'learnAdaptiveProviderBudgets',
  windowIndex: 'by_scope_and_periodStart',
  retentionIndex: 'by_expiresAt',
  windowRetentionMs: 86_400_000,
  safetyRows: 1,
  accountDeletion: 'preserve_anonymous_totals',
  export: 'none',
} as const

export const adaptiveProviderJobFields = {
  providerProductPolicyVersion: v.optional(v.string()),
  providerRollbackPolicyVersion: v.optional(v.string()),
  providerReservationAttempt: v.optional(v.number()),
  providerReservedMicroUsd: v.optional(v.number()),
  providerReservationStatus: v.optional(v.union(v.literal('outstanding'), v.literal('settled'), v.literal('ambiguous'))),
  providerAdmissionCountedAttempt: v.optional(v.number()),
  providerBudgetDeniedAttempt: v.optional(v.number()),
  providerAdmissionDenialCode: v.optional(v.string()),
  providerAdmissionDeniedAt: v.optional(v.number()),
}

export const ADAPTIVE_LEARN_ACCOUNT_DELETE_ORDER = ADAPTIVE_LEARN_STORAGE_MANIFEST.map(entry => entry.table)
export const ADAPTIVE_LEARN_EXPORT_COLLECTIONS = ['learningThreadContributions', 'learningThreads', 'learningThreadActivities', 'learningThreadArtifacts', 'learnActivityEvidenceLinks', 'learnActivityDecisions', 'learnActivityEvents', 'learnActivityCommandReceipts', 'learnAdaptiveThreadDeletionJobs', 'learnActivityOverrides', 'learningThreadPreferences', 'learningThreadPromotionProposals', 'learnAdaptiveExperimentAssignments'] as const

export const learningThreadContributionFields = {
  userId: v.string(), threadId: v.id('learningThreads'),
  sourceFeature: v.union(v.literal('chat'), v.literal('quiz'), v.literal('flashcards'), v.literal('podcast'), v.literal('documents')),
  sourceIdentity: v.string(), sourceRevision: v.string(),
  contributionKind: v.union(v.literal('context'), v.literal('question'), v.literal('result'), v.literal('artifact'), v.literal('source')),
  provenanceVersion: v.literal('learn-adaptive.contribution.v1'), provenanceKey: v.string(),
  classification: v.union(v.literal('accepted_evidence'), v.literal('synthesis'), v.literal('inference'), v.literal('unknown'), v.literal('non_factual')),
  evidenceSnapshotId: v.optional(v.id('learnSourceSnapshots')),
  idempotencyKeyHash: v.string(), requestFingerprint: v.string(),
  metadata: v.object({ role: v.optional(v.union(v.literal('background'), v.literal('practice'), v.literal('review'))) }),
  sourceStatus: v.union(v.literal('available'), v.literal('source_unavailable')),
  createdAt: v.number(),
}
export const ADAPTIVE_ACTIVITY_STORAGE_REGISTRY = [
  { type: 'cited_explanation', allowedActions: ['continue', 'inspect_source', 'ask_for_example'], testId: 'learn-primitive-cited-explanation', inputProps: ['heading', 'explanation', 'sourceRefs'], storedProps: ['heading', 'explanation', 'sourceRefs'] },
  { type: 'diagnostic_prompt', allowedActions: ['submit_response'], testId: 'learn-primitive-diagnostic-prompt', inputProps: ['prompt', 'responseFormat', 'assistance'], storedProps: ['prompt', 'responseFormat', 'assistance'] },
  { type: 'worked_example', allowedActions: ['reveal_example', 'continue'], testId: 'learn-primitive-worked-example', inputProps: ['heading', 'problem', 'steps', 'guidedConsequence', 'sourceRefs'], storedProps: ['heading', 'problem', 'steps', 'guidedConsequence', 'sourceRefs'] },
  { type: 'independent_application', allowedActions: ['submit_response', 'save_draft'], testId: 'learn-primitive-independent-application', inputProps: ['prompt', 'responseFormat', 'draftPersistence'], storedProps: ['prompt', 'responseFormat', 'draftPersistence'] },
  { type: 'source_comparison', allowedActions: ['choose_source', 'submit_comparison'], testId: 'learn-primitive-source-comparison', inputProps: ['prompt', 'sources'], storedProps: ['prompt', 'sources'] },
  { type: 'artifact_workspace', allowedActions: ['save_artifact', 'apply_artifact', 'share_artifact'], testId: 'learn-primitive-artifact-workspace', inputProps: ['prompt', 'artifactKind', 'starterText'], storedProps: ['prompt', 'artifactKind', 'starterText'] },
  { type: 'reflection_next_move', allowedActions: ['accept_next_move', 'override_next_move', 'end_thread'], testId: 'learn-primitive-reflection-next-move', inputProps: ['feedback', 'nextMove', 'allowedDecisions'], storedProps: ['feedback', 'nextMove', 'allowedDecisions'] },
] as const

const learningIntentValidator = v.union(v.literal('understand'), v.literal('prepare'), v.literal('build'), v.literal('master'), v.literal('refresh'), v.literal('explore'))
const availableTimeValidator = v.union(v.literal('15'), v.literal('25'), v.literal('45'), v.literal('60'), v.literal('no_limit'))
const evidenceStateValidator = v.union(v.literal('none'), v.literal('preparing'), v.literal('ready'), v.literal('blocked'), v.literal('stale'), v.literal('invalidated'), v.literal('unavailable'))
const outcomeProvenanceValidator = v.union(v.literal('explicit'), v.literal('need_fallback'), v.literal('clarification'))
const initialContinuationValidator = v.union(v.literal('ready_v2'), v.literal('standalone_non_factual'), v.literal('preparing_non_factual'), v.literal('evidence_recovery'))
const initialDecisionInputValidator = v.object({
  intent: learningIntentValidator,
  availableTime: availableTimeValidator,
  authorityKind: v.union(v.literal('standalone'), v.literal('v2_mission')),
  sourceKind: v.union(v.literal('none'), v.literal('folder'), v.literal('document'), v.literal('url'), v.literal('pasted')),
  evidenceState: evidenceStateValidator,
  outcomeProvenance: outcomeProvenanceValidator,
  threadRevision: v.number(),
})

const citedExplanationProps = v.object({ heading: v.string(), explanation: v.string(), sourceRefs: v.array(v.string()) })
const diagnosticPromptProps = v.object({ prompt: v.string(), responseFormat: v.union(v.literal('short_text'), v.literal('long_text')), assistance: v.union(v.literal('none'), v.literal('hint_available')) })
const workedExampleProps = v.object({ heading: v.string(), problem: v.string(), steps: v.array(v.string()), guidedConsequence: v.string(), sourceRefs: v.array(v.string()) })
const independentApplicationProps = v.object({ prompt: v.string(), responseFormat: v.union(v.literal('short_text'), v.literal('long_text'), v.literal('structured')), draftPersistence: v.boolean() })
const sourceComparisonInputProps = v.object({ prompt: v.string(), sources: v.array(v.object({ sourceRef: v.string(), label: v.string(), summary: v.string() })) })
const sourceComparisonStoredProps = v.object({ prompt: v.string(), sources: v.array(v.object({ sourceRef: v.string(), label: v.string(), summary: v.string(), integrityState: v.union(v.literal('accepted'), v.literal('conflict'), v.literal('gap'), v.literal('stale'), v.literal('unavailable')) })) })
const artifactWorkspaceProps = v.object({ prompt: v.string(), artifactKind: v.union(v.literal('note'), v.literal('plan'), v.literal('draft'), v.literal('answer'), v.literal('other')), starterText: v.string() })
const reflectionNextMoveProps = v.object({ feedback: v.string(), nextMove: v.string(), allowedDecisions: v.array(v.union(v.literal('accept'), v.literal('override'), v.literal('end'))) })

export const adaptiveActivityPrimitiveInputValidator = v.union(
  v.object({ type: v.literal('cited_explanation'), action: v.union(v.literal('continue'), v.literal('inspect_source'), v.literal('ask_for_example')), props: citedExplanationProps }),
  v.object({ type: v.literal('diagnostic_prompt'), action: v.literal('submit_response'), props: diagnosticPromptProps }),
  v.object({ type: v.literal('worked_example'), action: v.union(v.literal('reveal_example'), v.literal('continue')), props: workedExampleProps }),
  v.object({ type: v.literal('independent_application'), action: v.union(v.literal('submit_response'), v.literal('save_draft')), props: independentApplicationProps }),
  v.object({ type: v.literal('source_comparison'), action: v.union(v.literal('choose_source'), v.literal('submit_comparison')), props: sourceComparisonInputProps }),
  v.object({ type: v.literal('artifact_workspace'), action: v.union(v.literal('save_artifact'), v.literal('apply_artifact'), v.literal('share_artifact')), props: artifactWorkspaceProps }),
  v.object({ type: v.literal('reflection_next_move'), action: v.union(v.literal('accept_next_move'), v.literal('override_next_move'), v.literal('end_thread')), props: reflectionNextMoveProps }),
)

const storedPrimitiveFields = {
  contractVersion: v.literal(ADAPTIVE_ACTIVITY_CONTRACT_VERSION),
  rendererVersion: v.literal(ADAPTIVE_ACTIVITY_RENDERER_VERSION),
}

export const adaptiveActivityPrimitivePlanValidator = v.array(v.union(
  v.object({ ...storedPrimitiveFields, type: v.literal('cited_explanation'), action: v.union(v.literal('continue'), v.literal('inspect_source'), v.literal('ask_for_example')), props: citedExplanationProps, testId: v.literal('learn-primitive-cited-explanation') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('diagnostic_prompt'), action: v.literal('submit_response'), props: diagnosticPromptProps, testId: v.literal('learn-primitive-diagnostic-prompt') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('worked_example'), action: v.union(v.literal('reveal_example'), v.literal('continue')), props: workedExampleProps, testId: v.literal('learn-primitive-worked-example') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('independent_application'), action: v.union(v.literal('submit_response'), v.literal('save_draft')), props: independentApplicationProps, testId: v.literal('learn-primitive-independent-application') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('source_comparison'), action: v.union(v.literal('choose_source'), v.literal('submit_comparison')), props: sourceComparisonStoredProps, testId: v.literal('learn-primitive-source-comparison') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('artifact_workspace'), action: v.union(v.literal('save_artifact'), v.literal('apply_artifact'), v.literal('share_artifact')), props: artifactWorkspaceProps, testId: v.literal('learn-primitive-artifact-workspace') }),
  v.object({ ...storedPrimitiveFields, type: v.literal('reflection_next_move'), action: v.union(v.literal('accept_next_move'), v.literal('override_next_move'), v.literal('end_thread')), props: reflectionNextMoveProps, testId: v.literal('learn-primitive-reflection-next-move') }),
))

export const adaptiveRequiredActionValidator = v.object({ kind: v.string(), label: v.string() })
export const adaptiveEvaluationContractValidator = v.object({
  version: v.string(),
  kind: v.union(v.literal('acknowledgement'), v.literal('learner_response'), v.literal('server_scored')),
  responseFormat: v.union(v.literal('none'), v.literal('short_text'), v.literal('long_text'), v.literal('structured')),
  passingScorePercent: v.union(v.number(), v.null()),
})
export const adaptiveAccessibilityMetadataValidator = v.object({ heading: v.string(), instructions: v.string(), focusTargetTestId: v.string(), liveRegionMode: v.union(v.literal('off'), v.literal('polite'), v.literal('assertive')) })
export const adaptiveDecisionInputsValidator = v.object({
  intentRevision: v.number(),
  routerVersion: v.string(),
  availableTime: availableTimeValidator,
  sourceState: evidenceStateValidator,
  sourceInputs: v.array(v.object({ sourceSnapshotId: v.string(), effectiveStatus: v.literal('user_accepted'), recordRevision: v.number() })),
  priorActivityId: v.union(v.string(), v.null()),
  priorAttemptId: v.union(v.string(), v.null()),
  priorOutcome: v.union(v.string(), v.null()),
  assistance: v.union(v.literal('none'), v.literal('hint'), v.literal('reveal')),
  confidence: v.union(v.number(), v.null()),
})

export const adaptiveDecisionInputArgsValidator = v.object({
  routerVersion: v.string(),
  availableTime: availableTimeValidator,
  sourceState: evidenceStateValidator,
  priorActivityId: v.union(v.string(), v.null()),
  priorAttemptId: v.union(v.string(), v.null()),
  priorOutcome: v.union(v.string(), v.null()),
  assistance: v.union(v.literal('none'), v.literal('hint'), v.literal('reveal')),
  confidence: v.union(v.number(), v.null()),
})

export const learningThreadFields = {
  userId: v.string(),
  originalNeed: v.string(),
  outcome: v.optional(v.string()),
  outcomeProvenance: v.optional(outcomeProvenanceValidator),
  intent: learningIntentValidator,
  availableTime: availableTimeValidator,
  authorityKind: v.union(v.literal('standalone'), v.literal('v2_mission')),
  learningVoidId: v.optional(v.id('learningVoids')),
  sourceScope: v.union(
    v.object({ kind: v.literal('none') }),
    v.object({ kind: v.literal('folder'), sourceId: v.string() }),
    v.object({ kind: v.literal('document'), sourceId: v.string() }),
    v.object({ kind: v.literal('url'), urlHash: v.string() }),
    v.object({ kind: v.literal('pasted'), contentDigest: v.string(), byteCount: v.number() }),
  ),
  evidenceState: evidenceStateValidator,
  lifecycle: v.union(v.literal('draft'), v.literal('preparing'), v.literal('ready'), v.literal('active'), v.literal('paused'), v.literal('ended'), v.literal('blocked'), v.literal('rollback')),
  lifecycleBeforePause: v.optional(v.union(v.literal('draft'), v.literal('preparing'), v.literal('ready'), v.literal('active'), v.literal('blocked'))),
  lifecycleChangedAt: v.optional(v.number()),
  revision: v.number(),
  currentActivityId: v.optional(v.id('learningThreadActivities')),
  unresolvedPoint: v.optional(v.string()),
  nextAction: v.optional(v.object({ kind: v.string(), label: v.string(), reasonCode: v.string(), activityId: v.string() })),
  initialDecision: v.optional(v.object({
    decisionVersion: v.literal(INITIAL_DECISION_VERSION),
    templateVersion: v.literal(CLARIFICATION_TEMPLATE_VERSION),
    inputDigest: v.string(),
    inputSnapshot: initialDecisionInputValidator,
    status: v.union(v.literal('not_required'), v.literal('pending'), v.literal('answered'), v.literal('skipped')),
    reasonCode: v.union(v.literal('outcome_needed_for_first_move'), v.literal('declared_inputs_sufficient'), v.literal('evidence_requires_recovery')),
    continuationKind: initialContinuationValidator,
    questionKey: v.optional(v.literal('useful_outcome')),
    answer: v.optional(v.string()),
    preparedAt: v.number(),
    resolvedAt: v.optional(v.number()),
  })),
  deletionStartedAt: v.optional(v.number()),
  hasLearnerBriefDependencies: v.optional(v.literal(true)),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learningThreadActivityFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  attribution: v.optional(v.object({
    contributionId: v.string(),
    sourceFeature: learningThreadContributionFields.sourceFeature,
    classification: learningThreadContributionFields.classification,
    provenanceVersion: learningThreadContributionFields.provenanceVersion,
  })),
  activityId: v.string(),
  boundaryOrdinal: v.number(),
  planRevision: v.number(),
  activityClass: v.union(v.literal('factual'), v.literal('non_factual')),
  status: v.union(v.literal('eligible'), v.literal('started'), v.literal('submitted'), v.literal('scoring'), v.literal('feedback'), v.literal('blocked'), v.literal('reconciling'), v.literal('ended'), v.literal('replaced')),
  planVersion: v.literal(ADAPTIVE_ACTIVITY_PLAN_VERSION),
  replayVersion: v.literal(ADAPTIVE_ACTIVITY_REPLAY_VERSION),
  contractVersion: v.literal(ADAPTIVE_ACTIVITY_CONTRACT_VERSION),
  rendererVersion: v.literal(ADAPTIVE_ACTIVITY_RENDERER_VERSION),
  validationVersion: v.literal(ADAPTIVE_ACTIVITY_VALIDATION_ANALYTICS_VERSION),
  sequenceValidationVersion: v.literal(ADAPTIVE_ACTIVITY_SEQUENCE_VALIDATION_ANALYTICS_VERSION),
  fallbackVersion: v.literal(ADAPTIVE_ACTIVITY_FALLBACK_VERSION),
  intent: learningIntentValidator,
  objectiveId: v.union(v.id('learnObjectives'), v.null()),
  purpose: v.string(),
  reasonCode: v.string(),
  reasonText: v.optional(v.object({ version: v.literal(ADAPTIVE_REASON_TEXT_VERSION), purpose: v.string(), text: v.string() })),
  primitivePlan: adaptiveActivityPrimitivePlanValidator,
  requiredAction: adaptiveRequiredActionValidator,
  evaluationContract: adaptiveEvaluationContractValidator,
  fallback: v.object({ version: v.literal(ADAPTIVE_ACTIVITY_FALLBACK_VERSION), kind: v.literal('text_card'), title: v.string(), body: v.string(), primaryAction: v.object({ type: v.literal('continue_safe'), label: v.string() }), testId: v.literal('learn-activity-fallback') }),
  accessibilityMetadata: adaptiveAccessibilityMetadataValidator,
  learningVoidId: v.union(v.id('learningVoids'), v.null()),
  blueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
  sessionContentId: v.union(v.id('sessionContent'), v.null()),
  evidenceReferences: v.array(v.object({ claimId: v.id('sessionContentClaims'), supportId: v.id('learnClaimSupports'), sourceSnapshotId: v.id('learnSourceSnapshots'), sourceSnapshotRevision: v.number(), sourceRecordRevision: v.number(), sourceEffectiveStatus: v.literal('user_accepted'), verifierVersion: v.string(), integrityState: v.literal('accepted') })),
  generationInputs: v.object({ sessionContentRevision: v.union(v.number(), v.null()), sessionContentInputDigest: v.union(v.string(), v.null()), generatorVersion: v.union(v.string(), v.null()) }),
  decisionInputs: adaptiveDecisionInputsValidator,
  scoringJobId: v.optional(v.id('learnJobs')),
  masteryAttemptId: v.optional(v.id('masteryAttempts')),
  submittedResponse: v.optional(v.string()),
  submittedConfidence: v.optional(v.number()),
  reconciliationReason: v.optional(v.literal('provider_outcome_requires_reconciliation')),
  recoveryFeedback: v.optional(v.object({
    templateVersion: v.literal('learn-adaptive.feedback-templates.v1'),
    template: v.literal('provider_unavailable'),
    message: v.string(),
  })),
  feedbackProjection: v.optional(v.object({
    templateVersion: v.literal('learn-adaptive.feedback-templates.v1'),
    taxonomyVersion: v.literal('learn-adaptive.misconception-taxonomy.v1'),
    criterionResults: v.array(v.object({
      key: v.string(),
      label: v.string(),
      awarded: v.boolean(),
      template: v.union(v.literal('criterion_met'), v.literal('criterion_not_met')),
      message: v.string(),
    })),
    misconceptionTags: v.array(v.union(
      v.literal('missing_required_step'),
      v.literal('unsupported_claim'),
      v.literal('confused_concepts'),
      v.literal('incorrect_sequence'),
      v.literal('scope_overgeneralization'),
      v.literal('incomplete_transfer'),
      v.literal('calculation_or_unit_error'),
      v.literal('evidence_mismatch'),
    )),
    misconceptionFeedback: v.array(v.object({
      tag: v.union(
        v.literal('missing_required_step'),
        v.literal('unsupported_claim'),
        v.literal('confused_concepts'),
        v.literal('incorrect_sequence'),
        v.literal('scope_overgeneralization'),
        v.literal('incomplete_transfer'),
        v.literal('calculation_or_unit_error'),
        v.literal('evidence_mismatch'),
      ),
      template: v.union(v.literal('evidence_insufficient'), v.literal('response_incomplete')),
      message: v.string(),
    })),
  })),
  reflectionDecision: v.optional(v.object({
    version: v.literal('learn-adaptive.reflection-decision.v1'),
    outcome: v.union(v.literal('accepted'), v.literal('overridden'), v.literal('ended')),
    nextMove: v.string(),
    decisionRevision: v.number(),
    idempotencyKeyHash: v.string(),
    decidedAt: v.number(),
  })),
  replacesActivityId: v.union(v.string(), v.null()),
  canonicalInputSnapshot: v.string(),
  inputDigest: v.string(),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnActivityEvidenceLinkFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  activityId: v.id('learningThreadActivities'),
  sourceSnapshotId: v.id('learnSourceSnapshots'),
  boundaryOrdinal: v.number(),
  invalidatedAt: v.optional(v.number()),
  createdAt: v.number(),
}

export const learningThreadArtifactFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  activityId: v.id('learningThreadActivities'),
  artifactKind: v.union(v.literal('note'), v.literal('plan'), v.literal('draft'), v.literal('answer'), v.literal('other')),
  revision: v.number(),
  title: v.string(),
  summary: v.string(),
  r2ObjectKey: v.optional(v.string()),
  status: v.union(v.literal('draft'), v.literal('saved'), v.literal('deleted')),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learningThreadPreferenceFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  key: v.union(v.literal('representation'), v.literal('pace'), v.literal('practice_style')),
  value: v.union(v.string(), v.null()),
  state: v.union(v.literal('active'), v.literal('disabled')),
  revision: v.number(),
  hasLearnerBriefDependencies: v.optional(v.literal(true)),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const learnActivityOverrideFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  activityId: v.id('learningThreadActivities'),
  option: adaptiveOverrideOptionValidator,
  source: v.literal('learner'),
  version: v.literal(ADAPTIVE_OVERRIDE_VERSION),
  fixedNextPlan: adaptiveFixedNextPlanValidator,
  selectionAvailableTime: v.optional(adaptiveAvailableTimeValidator),
  boundaryOrdinal: v.number(),
  selectedRevision: v.optional(v.number()),
  consumedDecisionId: v.optional(v.id('learnActivityDecisions')),
  createdAt: v.number(),
}

export const learnActivityDecisionFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  activityId: v.string(),
  boundaryOrdinal: v.number(),
  routerVersion: v.literal(ADAPTIVE_ROUTER_VERSION),
  inputSnapshot: v.string(),
  inputDigest: v.string(),
  status: v.union(v.literal('recommended'), v.literal('blocked')),
  selectedActivity: v.union(v.object({ primitive: v.union(
    v.literal('cited_explanation'), v.literal('diagnostic_prompt'), v.literal('worked_example'),
    v.literal('independent_application'), v.literal('source_comparison'), v.literal('artifact_workspace'),
    v.literal('reflection_next_move')),
  activityClass: v.union(v.literal('factual'), v.literal('non_factual')) }), v.null()),
  reasonCode: v.string(),
  fallback: v.string(),
  overrideMetadata: v.string(),
  overrideApplication: v.optional(v.object({
    version: v.literal(ADAPTIVE_OVERRIDE_APPLICATION_VERSION),
    overrideId: v.id('learnActivityOverrides'),
    sourceActivityId: v.id('learningThreadActivities'),
    sourceActivityKey: v.string(),
    sourceBoundaryOrdinal: v.number(),
    option: adaptiveOverrideOptionValidator,
    planValid: v.optional(v.boolean()),
    outcome: v.union(v.literal('applied'), v.literal('fallback')),
    applicationReason: v.union(v.literal('applied'), v.literal('router_blocked'), v.literal('evidence_unavailable'),
      v.literal('insufficient_sources'), v.literal('policy_unavailable'), v.literal('plan_invalid')),
    effectiveAvailableTime: adaptiveAvailableTimeValidator,
    inputDigest: v.string(),
  })),
  targetRevision: v.number(),
  resultRevision: v.number(),
  idempotencyKeyHash: v.string(),
  createdAt: v.number(),
}

export const learnActivityCommandReceiptFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  idempotencyKeyHash: v.string(),
  requestFingerprint: v.string(),
  commandName: v.string(),
  targetRevision: v.number(),
  resultKind: v.union(v.literal('ok'), v.literal('conflict'), v.literal('denied'), v.literal('blocked'), v.literal('invalid')),
  resultReference: v.union(v.string(), v.null()),
  errorReference: v.union(v.string(), v.null()),
  createdAt: v.number(),
  resultExpiresAt: v.number(),
  redactionStatus: v.union(v.literal('pending'), v.literal('redacted')),
  resultRedactedAt: v.optional(v.number()),
}

export const learnAdaptiveThreadDeletionJobFields = {
  userId: v.string(),
  threadId: v.id('learningThreads'),
  phase: v.union(v.literal('children'), v.literal('receipts')),
  status: v.union(v.literal('queued'), v.literal('running'), v.literal('retrying'), v.literal('failed')),
  attempts: v.number(),
  terminalReason: v.optional(v.union(v.literal('authority_mismatch'), v.literal('batch_failed'))),
  createdAt: v.number(),
  updatedAt: v.number(),
}

export const commitAdaptiveActivityPlanValidator = v.object({
  threadId: v.id('learningThreads'),
  expectedRevision: v.number(),
  idempotencyKey: v.string(),
  activityId: v.string(),
  boundaryOrdinal: v.number(),
  planRevision: v.number(),
  activityClass: v.union(v.literal('factual'), v.literal('non_factual')),
  intent: learningIntentValidator,
  objectiveId: v.union(v.id('learnObjectives'), v.null()),
  purpose: v.string(),
  reasonCode: v.string(),
  primitiveSequence: v.array(adaptiveActivityPrimitiveInputValidator),
  requiredAction: adaptiveRequiredActionValidator,
  evaluationContract: adaptiveEvaluationContractValidator,
  accessibilityMetadata: adaptiveAccessibilityMetadataValidator,
  learningVoidId: v.union(v.id('learningVoids'), v.null()),
  blueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
  sessionContentId: v.union(v.id('sessionContent'), v.null()),
  evidenceReferences: v.array(v.object({ claimId: v.id('sessionContentClaims'), supportId: v.id('learnClaimSupports'), sourceSnapshotId: v.id('learnSourceSnapshots') })),
  decisionInputs: adaptiveDecisionInputArgsValidator,
  replacesActivityId: v.optional(v.string()),
})

// The shared response ledger owns standalone diagnostics as well as V2 work.
export { LEARN_MEASUREMENT_STORAGE_MANIFEST, LEARN_MEASUREMENT_COLLECTIONS } from './learn-v2-measurement-storage-manifest'
export const LEARN_PROGRESSION_STORAGE_MANIFEST = PROGRESSION_STORAGE_MANIFEST
export const LEARN_PROGRESSION_COLLECTIONS = PROGRESSION_COLLECTIONS
export const LEARN_PROGRESSION_STORAGE_VERSION = PROGRESSION_STORAGE_VERSION
export const LEARN_PROGRESSION_STORAGE_LIMITS = PROGRESSION_STORAGE_LIMITS
export const LEARN_V2_REVISION_REPLACEMENT_VERSION = REVISION_REPLACEMENT_VERSION
export const isLearnProgressionCollection = isProgressionCollection
export const learnProgressionIndexName = progressionIndexName
export type { LearnProgressionCollection }

export const LEARN_TEACHING_BRIEF_STORAGE_MANIFEST = TEACHING_BRIEF_STORAGE_MANIFEST
export const LEARN_TEACHING_BRIEF_COLLECTIONS = TEACHING_BRIEF_COLLECTIONS
export const LEARN_TEACHING_BRIEF_STORAGE_VERSION = TEACHING_BRIEF_STORAGE_VERSION
export const LEARN_TEACHING_BRIEF_STORAGE_LIMITS = TEACHING_BRIEF_STORAGE_LIMITS
export const isLearnTeachingBriefCollection = isTeachingBriefCollection
export const learnTeachingBriefIndexName = teachingBriefIndexName
export type { LearnTeachingBriefCollection }
