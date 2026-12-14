/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import schema from './schema'
import {
  LEARN_CONCEPT_MAPPING_POLICY_VERSION,
  LEARN_PHASE_E_CAPABILITIES,
  LEARN_PHASE_E_COLLECTIONS,
  LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
  LEARN_V2_FALSE_READINESS_METRIC_VERSION,
  LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
  LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
  LEARN_V2_LEARNER_MODEL_VERSION,
  LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
  LEARN_V2_SUPPORT_ESTIMATE_VERSION,
  type LearnPhaseECollection,
} from '../shared/learn-phase-e-capabilities'
import { LEARN_CONCEPT_STORAGE_MANIFEST } from '../shared/learn-concept-identity'
import { LEARN_REVIEW_CLOCK_STORAGE_MANIFEST } from '../shared/learn-review-clock'
import { LEARN_MASTERY_LADDER_STORAGE_MANIFEST } from '../shared/learn-v2-mastery-ladder'
import { LEARN_LEARNER_MODEL_STORAGE_MANIFEST } from '../shared/learn-v2-learner-model'
import { LEARN_V2_LEARNER_BRIEF_VERSION } from '../shared/learn-v2-learner-brief'
import {
  PERSONAL_EXPORT_COLLECTIONS,
  PERSONAL_EXPORT_CONTENT_COLLECTIONS,
  PHASE_E_EXPORT_FLAGS,
} from './lib/learnV2PersonalExportCollections'
import { PHASE_E_EXPORT_FIELDS } from './lib/learnPhaseEExport'
import { authorizeExport } from '../tests/fixtures/learn-v2-personal-export'
import { seedMeasurementStorage } from '../tests/fixtures/learn-v2-measurement-storage'

const modules = import.meta.glob('./**/*.ts')
const OWNER = { tokenIdentifier: 'https://owner.example|phase-e2-owner', name: 'Owner' }
const FOREIGN = { tokenIdentifier: 'https://foreign.example|phase-e2-foreign', name: 'Foreign' }
const NOW = 1_800_000_000_001

const DIGEST = (char: string) => `sha256:${char.repeat(64)}`
const CANARIES = {
  definitionDigest: DIGEST('1'),
  scoringDemandDigest: DIGEST('2'),
  demandDigest: DIGEST('3'),
  subjectDigest: DIGEST('4'),
  capabilityDemandDigest: DIGEST('5'),
  idempotencyKeyHash: DIGEST('6'),
  requestDigest: DIGEST('7'),
  weightsDigest: DIGEST('8'),
  validityDigest: DIGEST('9'),
  epochDigest: DIGEST('a'),
  assessmentDemandDigest: DIGEST('b'),
  inputDigest: DIGEST('c'),
  valueDigest: DIGEST('d'),
  modelSuggestionInputDigest: DIGEST('e'),
  modelSuggestionVersion: 'secret-model-suggestion-v99',
  epochId: 'secret-treatment-epoch-id-canary',
  canonicalEvidenceKey: 'secret-canonical-evidence-key-canary',
  heldOutMisconception: 'held-out-secret-misconception-canary',
} as const

const ALL_MANIFESTS = [
  ...LEARN_LEARNER_MODEL_STORAGE_MANIFEST,
  ...LEARN_MASTERY_LADDER_STORAGE_MANIFEST,
  ...LEARN_REVIEW_CLOCK_STORAGE_MANIFEST,
  ...LEARN_CONCEPT_STORAGE_MANIFEST,
] as const

const phaseECapabilities = vi.hoisted(() => ({
  conceptIdentity: false,
  fsrsReviewClock: false,
  masteryLadder: false,
  learnerModel: false,
  learnerBriefModelContext: false,
  proofOfLearningUi: false,
}))

vi.mock('../shared/learn-phase-e-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-phase-e-capabilities')>()
  return {
    ...actual,
    LEARN_PHASE_E_CAPABILITIES: {
      get conceptIdentity() { return phaseECapabilities.conceptIdentity },
      get fsrsReviewClock() { return phaseECapabilities.fsrsReviewClock },
      get masteryLadder() { return phaseECapabilities.masteryLadder },
      get learnerModel() { return phaseECapabilities.learnerModel },
      get learnerBriefModelContext() { return phaseECapabilities.learnerBriefModelContext },
      get proofOfLearningUi() { return phaseECapabilities.proofOfLearningUi },
    },
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('LEARN_V2_ENABLED', 'false')
  Object.assign(phaseECapabilities, {
    conceptIdentity: false,
    fsrsReviewClock: false,
    masteryLadder: false,
    learnerModel: false,
    learnerBriefModelContext: false,
    proofOfLearningUi: false,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function seedFullPhaseEGraph(
  ctx: MutationCtx,
  userId: string,
  options: {
    setUserFlags?: boolean
    setVoidFlags?: boolean
    extraBatchRows?: number
    secondVoid?: boolean
  } = {},
) {
  const setUserFlags = options.setUserFlags ?? true
  const setVoidFlags = options.setVoidFlags ?? true
  const extraBatchRows = options.extraBatchRows ?? 0

  const base = await seedMeasurementStorage(ctx, userId)
  const { folderId, learningVoidId, sourceSnapshotId, sourceExcerptId, scope, rows } = base
  const sourceIdentityId = (await ctx.db.get(sourceSnapshotId))!.sourceIdentityId

  const existingUser = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  const userDocId = existingUser
    ? existingUser._id
    : await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Phase E Learner' })

  if (setUserFlags) {
    await ctx.db.patch(userDocId, {
      hasConceptRecords: true,
      hasReviewClockRecords: true,
      hasMasteryLadderRecords: true,
      hasLearnerModelRecords: true,
      hasTeachingBriefRecords: true,
    })
  }
  if (setVoidFlags) {
    await ctx.db.patch(learningVoidId, {
      hasConceptRecords: true,
      hasMasteryLadderRecords: true,
      hasTeachingBriefRecords: true,
    })
  }

  const attemptId = await ctx.db.insert('masteryAttempts', {
    userId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    attemptedAt: NOW - 1_000,
    idempotencyKey: `phase-e-attempt-${userId}`,
    serverScorePercent: 90,
    result: 'passed',
  })

  // Concept Identity (7 tables)
  const conceptId = await ctx.db.insert('learnConcepts', {
    userId,
    conceptKey: `concept:${userId}:photosynthesis`,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    status: 'active',
    currentRevision: 1,
    label: 'Photosynthesis',
    aliases: ['Light Reactions'],
    canonicalDefinition: 'Converting light energy into chemical energy.',
    disambiguators: ['Not cellular respiration'],
    inclusions: ['Calvin cycle'],
    exclusions: ['Fermentation'],
    definitionDigest: CANARIES.definitionDigest,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const conceptRevisionId = await ctx.db.insert('learnConceptRevisions', {
    userId,
    conceptId,
    revision: 1,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    changeKind: 'created',
    label: 'Photosynthesis',
    aliases: ['Light Reactions'],
    canonicalDefinition: 'Converting light energy into chemical energy.',
    disambiguators: ['Not cellular respiration'],
    inclusions: ['Calvin cycle'],
    exclusions: ['Fermentation'],
    definitionDigest: CANARIES.definitionDigest,
    createdAt: NOW,
  })
  const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
    userId,
    conceptId,
    capabilityKey: `cap:${userId}:explain`,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    operation: 'Explain electron transport',
    coverageSummary: 'Light-dependent reactions',
    exclusions: ['C4 pathways'],
    depth: 'working',
    assumptionsContext: 'Introductory biology',
    transferDemand: 'near',
    permittedSupport: 'unassisted',
    responseRequirement: 'Short structured explanation',
    scoringDemandDigest: CANARIES.scoringDemandDigest,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    criterionKeys: ['light-input', 'atp-output'],
    demandDigest: CANARIES.demandDigest,
    createdAt: NOW,
  })
  const mappingId = await ctx.db.insert('learnConceptMappings', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    subjectKind: 'blueprint_objective',
    subjectKey: `objective:${scope.objectiveId}`,
    subjectRevision: 1,
    subjectDigest: CANARIES.subjectDigest,
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    conceptId,
    conceptRevision: 1,
    capabilityId,
    capabilityDemandDigest: CANARIES.capabilityDemandDigest,
    relation: 'exact',
    state: 'approved',
    authority: 'learner_approval',
    mappingRevision: 1,
    mappingEpoch: 1,
    coveredCriterionKeys: ['light-input', 'atp-output'],
    equivalenceBasis: 'Matches owner concept scope',
    modelSuggestion: {
      modelVersion: CANARIES.modelSuggestionVersion,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      inputDigest: CANARIES.modelSuggestionInputDigest,
      definitionDigest: CANARIES.definitionDigest,
      demandDigest: CANARIES.demandDigest,
      confidence: 0.91,
    },
    lastEventSequence: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const mappingEventId = await ctx.db.insert('learnConceptMappingEvents', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    mappingId,
    conceptId,
    capabilityId,
    learningVoidId,
    sequence: 1,
    eventKind: 'approved',
    actor: 'owner',
    authority: 'learner_approval',
    previousState: 'suggested',
    nextState: 'approved',
    relation: 'exact',
    reasonCode: 'owner_confirmed',
    subjectKey: `objective:${scope.objectiveId}`,
    subjectRevision: 1,
    subjectDigest: CANARIES.subjectDigest,
    conceptRevision: 1,
    capabilityDemandDigest: CANARIES.capabilityDemandDigest,
    idempotencyKeyHash: CANARIES.idempotencyKeyHash,
    requestDigest: CANARIES.requestDigest,
    createdAt: NOW,
  })
  const targetKey = `${conceptId}:${capabilityId}`
  const obsNormalId = await ctx.db.insert('learnConceptObservationLinks', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    targetKey,
    conceptId,
    conceptRevision: 1,
    capabilityId,
    capabilityDemandDigest: CANARIES.capabilityDemandDigest,
    mappingId,
    mappingRevision: 1,
    mappingEpoch: 1,
    useKind: 'knowledge',
    status: 'admitted',
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    submissionId: rows.learnResponses,
    scoringExecutionId: rows.learnScoringExecutions,
    attemptId,
    caseId: rows.learnAssessmentCases,
    componentKey: 'comp-1',
    componentRosterSize: 1,
    passed: true,
    usedSubstantiveHelp: false,
    confidenceRating: 4,
    misconceptionTags: ['visible-owner-tag'],
    heldOutMeasurement: false,
    knowledgeResetEpoch: 0,
    supportResetEpoch: 0,
    acceptedAt: NOW - 500,
    availableAt: NOW - 400,
    createdAt: NOW,
  })
  const obsHeldOutId = await ctx.db.insert('learnConceptObservationLinks', {
    userId,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    targetKey,
    conceptId,
    conceptRevision: 1,
    capabilityId,
    capabilityDemandDigest: CANARIES.capabilityDemandDigest,
    mappingId,
    mappingRevision: 1,
    mappingEpoch: 1,
    useKind: 'knowledge',
    status: 'admitted',
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    submissionId: rows.learnResponses,
    scoringExecutionId: rows.learnScoringExecutions,
    attemptId,
    caseId: rows.learnAssessmentCases,
    componentKey: 'comp-held-out',
    componentRosterSize: 1,
    passed: false,
    usedSubstantiveHelp: true,
    confidenceRating: 2,
    misconceptionTags: [CANARIES.heldOutMisconception],
    heldOutMeasurement: true,
    knowledgeResetEpoch: 0,
    supportResetEpoch: 0,
    acceptedAt: NOW - 300,
    availableAt: NOW - 200,
    createdAt: NOW,
  })
  const conceptDepSnapshotId = await ctx.db.insert('learnConceptDependencies', {
    userId,
    conceptId,
    mappingId,
    observationLinkId: obsNormalId,
    learningVoidId,
    dependencyKind: 'source_snapshot',
    sourceSnapshotId,
    pinnedRevision: 1,
    createdAt: NOW,
  })
  const conceptDepExcerptId = await ctx.db.insert('learnConceptDependencies', {
    userId,
    conceptId,
    mappingId,
    observationLinkId: obsNormalId,
    learningVoidId,
    dependencyKind: 'source_excerpt',
    sourceExcerptId,
    pinnedRevision: 1,
    createdAt: NOW,
  })
  const conceptDepSubmissionId = await ctx.db.insert('learnConceptDependencies', {
    userId,
    conceptId,
    mappingId,
    observationLinkId: obsNormalId,
    learningVoidId,
    dependencyKind: 'submission',
    submissionId: rows.learnResponses,
    pinnedRevision: 1,
    createdAt: NOW,
  })

  // FSRS-7 Review Clock (3 tables) + FSRS-linked reviewItem
  const reviewClockPolicyId = await ctx.db.insert('learnReviewClockPolicies', {
    userId,
    policyKey: `fsrs7:${userId}:default`,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    libraryPin: 'ts-fsrs@6.0.0',
    algorithm: 'FSRS-7',
    weightsVersion: 'fsrs7.defaults.v1',
    weights: Array.from({ length: 34 }, (_, i) => Number((0.1 * (i + 1)).toFixed(2))),
    weightsDigest: CANARIES.weightsDigest,
    ratingAdapterVersion: 'fsrs7.rating.v1',
    timePolicyVersion: 'fsrs7.time.v1',
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableFuzz: false,
    fractionalDays: true,
    enableShortTerm: false,
    learningSteps: [],
    relearningSteps: [],
    graduatingInterval: 1,
    allowModelOverride: true,
    createdAt: NOW,
  })
  const reviewClockId = await ctx.db.insert('learnReviewClocks', {
    userId,
    policyId: reviewClockPolicyId,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    targetKind: 'concept_capability',
    targetKey,
    targetRevision: 1,
    evidenceKind: 'concept_assessment',
    conceptId,
    capabilityId,
    clockRevision: 1,
    resetEpoch: 0,
    initializationProvenance: 'prospective_new',
    pinnedTimezone: 'UTC',
    stability: 4.5,
    stabilityFast: 2.1,
    difficulty: 5.0,
    state: 'review',
    scheduleStatus: 'scheduled',
    lastReviewAtUtcMs: NOW - 86_400_000,
    dueAtUtcMs: NOW + 86_400_000,
    projectedDueLocalDate: '2026-12-09',
    reps: 1,
    lapses: 0,
    scheduledDays: 2,
    step: null,
    lastEventSequence: 1,
    lastCanonicalEvidenceKey: CANARIES.canonicalEvidenceKey,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const snapshot = {
    stability: 4.5,
    stabilityFast: 2.1,
    difficulty: 5.0,
    state: 'review' as const,
    scheduleStatus: 'scheduled' as const,
    lastReviewAtUtcMs: NOW - 86_400_000,
    dueAtUtcMs: NOW + 86_400_000,
    reps: 1,
    lapses: 0,
    scheduledDays: 2,
    step: null,
  }
  const reviewClockEventId = await ctx.db.insert('learnReviewClockEvents', {
    userId,
    clockId: reviewClockId,
    policyId: reviewClockPolicyId,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    evidenceKind: 'concept_assessment',
    sequence: 1,
    status: 'applied',
    canonicalEvidenceKey: CANARIES.canonicalEvidenceKey,
    submissionId: rows.learnResponses,
    attemptId,
    mappedGrade: 3,
    timeBasis: 'sealed_server_accepted_at',
    performedAtUtcMs: NOW - 86_400_000,
    committedAtUtcMs: NOW - 86_400_000,
    elapsedDays: 0,
    scheduledDays: 2,
    preSnapshot: { ...snapshot, reps: 0, stability: null, stabilityFast: null, difficulty: null, state: 'new', scheduleStatus: 'new', lastReviewAtUtcMs: null, dueAtUtcMs: null, scheduledDays: 0 },
    postSnapshot: snapshot,
    validityDigest: CANARIES.validityDigest,
    createdAt: NOW,
  })

  // Mastery Ladder (4 tables)
  const teachingEpochPin = {
    version: 'learn-v2.teaching-execution.v1' as const,
    kind: 'treatment' as const,
    epochId: CANARIES.epochId,
    digest: CANARIES.epochDigest,
  }
  const scopeKey = `${scope.blueprintRevisionId}:${scope.objectiveId}`
  const ladderRecordId = await ctx.db.insert('learnMasteryLadderRecords', {
    userId,
    scopeKey,
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    assessmentVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rung: 'independent',
    liveReadiness: true,
    evidenceAvailability: 'available',
    proofSequenceEpoch: 1,
    recordRevision: 1,
    lastDecisionSequence: 1,
    independentBasis: [{
      submissionId: rows.learnResponses,
      attemptId,
      caseId: rows.learnAssessmentCases,
      acceptedAtUtcMs: NOW - 500,
      scoreCommittedAtUtcMs: NOW - 400,
      sequence: 1,
    }],
    independentAttainedAtUtcMs: NOW - 400,
    retainedBasis: [],
    lastVerifiedResultAtUtcMs: NOW - 400,
    teachingEpochPin,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const ladderDecisionId = await ctx.db.insert('learnMasteryLadderDecisions', {
    userId,
    ladderRecordId,
    scopeKey,
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    sequence: 1,
    proofSequenceEpoch: 1,
    decisionKind: 'independent_attained',
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    rungBefore: 'practising',
    rungAfter: 'independent',
    liveReadinessAfter: true,
    reasonCode: 'three_unseen_passes',
    submissionId: rows.learnResponses,
    attemptId,
    caseId: rows.learnAssessmentCases,
    assessmentOpportunityId: rows.learnAssessmentOpportunities,
    acceptedAtUtcMs: NOW - 500,
    scoreCommittedAtUtcMs: NOW - 400,
    teachingEpochPin,
    createdAt: NOW,
  })
  const ladderAuditSlotId = await ctx.db.insert('learnMasteryLadderAuditSlots', {
    userId,
    ladderRecordId,
    scopeKey,
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    objectiveId: scope.objectiveId,
    epochId: CANARIES.epochId,
    epochDigest: CANARIES.epochDigest,
    reportVersion: LEARN_V2_MASTERY_LADDER_REPORT_VERSION,
    metricVersion: LEARN_V2_FALSE_READINESS_METRIC_VERSION,
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
    transitionPolicyVersion: LEARN_V2_MASTERY_LADDER_TRANSITION_VERSION,
    firstIndependentAttainedAtUtcMs: NOW - 400,
    independentBasisAttemptIds: [attemptId],
    firstCheckOpportunityId: rows.learnAssessmentOpportunities,
    plannedWindowOpenAtUtcMs: NOW + 7 * 86_400_000,
    plannedWindowCloseAtUtcMs: NOW + 14 * 86_400_000,
    status: 'planned',
    flow: 'today',
    assessmentDemandDigest: CANARIES.assessmentDemandDigest,
    scorerVersion: 'scorer.v1',
    familyValidityStatus: 'valid',
    createdAt: NOW,
    updatedAt: NOW,
  })
  const ladderDepSnapshotId = await ctx.db.insert('learnMasteryLadderDependencies', {
    userId,
    ladderRecordId,
    learningVoidId,
    dependencyKind: 'source_snapshot',
    sourceSnapshotId,
    caseId: rows.learnAssessmentCases,
    submissionId: rows.learnResponses,
    attemptId,
    pinnedRevision: 1,
    createdAt: NOW,
  })
  const ladderDepExcerptId = await ctx.db.insert('learnMasteryLadderDependencies', {
    userId,
    ladderRecordId,
    learningVoidId,
    dependencyKind: 'source_excerpt',
    sourceExcerptId,
    pinnedRevision: 1,
    createdAt: NOW,
  })

  // Learner Model (4 tables)
  const modelStateId = await ctx.db.insert('learnLearnerModelState', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    enabled: true,
    useEpoch: 1,
    knowledgeResetEpoch: 0,
    supportResetEpoch: 0,
    invalidationEpoch: 1,
    appliedInvalidationEpoch: 1,
    stateRevision: 1,
    lastEventSequence: 1,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const modelProjectionId = await ctx.db.insert('learnLearnerModelProjections', {
    userId,
    targetKey,
    conceptId,
    capabilityId,
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    supportPolicyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    appliedUseEpoch: 1,
    appliedKnowledgeResetEpoch: 0,
    appliedSupportResetEpoch: 0,
    appliedInvalidationEpoch: 1,
    inputRevision: 1,
    inputDigest: CANARIES.inputDigest,
    asOfUtcMs: NOW,
    knowledgeUncertainty: 'ready',
    knowledgeDirection: 'more_passes',
    knowledgePositiveWeightUnits: 6720,
    knowledgeNegativeWeightUnits: 0,
    knowledgeFreshWeightUnits: 6720,
    knowledgePosteriorMean: 0.75,
    knowledgePosteriorDispersion: 0.15,
    knowledgeGroupCount: 2,
    knowledgeDistinctCaseCount: 2,
    knowledgeFreshDistinctCaseCount: 2,
    knowledgeLatestAcceptedAtUtcMs: NOW - 500,
    knowledgeReasonCode: 'ready',
    supportAvailability: 'sparse',
    supportObservationCount: 1,
    supportHelpObservationCount: 1,
    supportHelpUsedCount: 0,
    supportHelpActionable: false,
    supportErrorObservationCount: 1,
    supportErrorCount: 0,
    supportErrorActionable: false,
    supportConfidencePairCount: 1,
    supportRecurringMisconceptionTags: [],
    supportActionableReasonCodes: [],
    openDisputeCount: 0,
    stale: false,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const modelPreferenceId = await ctx.db.insert('learnLearnerModelPreferences', {
    userId,
    policyVersion: LEARN_V2_EXPLICIT_PREFERENCES_VERSION,
    key: 'pace',
    state: 'active',
    revision: 1,
    paceValue: 'shorter_steps',
    valueDigest: CANARIES.valueDigest,
    createdAt: NOW,
    updatedAt: NOW,
  })
  const modelEventId = await ctx.db.insert('learnLearnerModelEvents', {
    userId,
    policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    sequence: 1,
    eventKind: 'preference_set',
    actor: 'owner',
    reasonCode: 'owner_saved_pace',
    preferenceKey: 'pace',
    disputedObservationLinkId: obsNormalId,
    idempotencyKeyHash: CANARIES.idempotencyKeyHash,
    requestDigest: CANARIES.requestDigest,
    createdAt: NOW,
  })

  // Optional extra batch rows (>8) to prove multi-batch bounded deletion.
  for (let i = 0; i < extraBatchRows; i++) {
    await ctx.db.insert('learnConceptDependencies', {
      userId,
      conceptId,
      mappingId,
      learningVoidId,
      dependencyKind: 'objective',
      objectiveId: scope.objectiveId,
      pinnedRevision: i + 2,
      createdAt: NOW + i,
    })
    await ctx.db.insert('learnMasteryLadderDependencies', {
      userId,
      ladderRecordId,
      learningVoidId,
      dependencyKind: 'attempt',
      attemptId,
      pinnedRevision: i + 2,
      createdAt: NOW + i,
    })
    await ctx.db.insert('learnLearnerModelEvents', {
      userId,
      policyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
      sequence: i + 2,
      eventKind: 'preference_set',
      actor: 'owner',
      reasonCode: `extra_event_${i}`,
      createdAt: NOW + i,
    })
  }
  if (extraBatchRows > 0) {
    await ctx.db.patch(modelStateId, { lastEventSequence: 1 + extraBatchRows })
  }

  // Optional second Void referencing the same owner concept + frozen model-context Brief.
  let secondVoid: {
    folderId: Id<'folders'>
    learningVoidId: Id<'learningVoids'>
    mappingId: Id<'learnConceptMappings'>
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
  } | null = null

  if (options.secondVoid) {
    const folderB = await ctx.db.insert('folders', { userId, name: 'Surviving Folder', documentCount: 0 })
    const voidB = await ctx.db.insert('learningVoids', {
      userId,
      folderId: folderB,
      title: 'Surviving Void',
      status: 'active',
      revision: 1,
      hasConceptRecords: true,
      hasTeachingBriefRecords: true,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const mappingB = await ctx.db.insert('learnConceptMappings', {
      userId,
      policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
      subjectKind: 'blueprint_objective',
      subjectKey: `objective:voidB:${voidB}`,
      subjectRevision: 1,
      subjectDigest: CANARIES.subjectDigest,
      learningVoidId: voidB,
      conceptId,
      conceptRevision: 1,
      capabilityId,
      capabilityDemandDigest: CANARIES.capabilityDemandDigest,
      relation: 'exact',
      state: 'approved',
      authority: 'learner_approval',
      mappingRevision: 1,
      mappingEpoch: 1,
      coveredCriterionKeys: ['light-input'],
      equivalenceBasis: 'Shared concept in surviving Void',
      lastEventSequence: 1,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const briefSnapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
      userId,
      learningVoidId: voidB,
      blueprintRevisionId: scope.blueprintRevisionId,
      blueprintRecordRevision: 1,
      studyPlanRevisionId: scope.contextPins.studyPlanRevisionId,
      studySessionId: scope.contextPins.studySessionId,
      primaryObjectiveId: scope.objectiveId,
      version: LEARN_V2_LEARNER_BRIEF_VERSION,
      asOfUtcMs: NOW,
      recentWindowCutoffUtcMs: NOW - 86_400_000,
      purpose: 'continuing_lesson',
      followUpReason: 'continuation',
      workload: 'standard',
      effectiveScheduledMinutes: 25,
      retrievalStatus: 'not_applicable_no_prior_teaching',
      retrievalMarker: 'no_prior_target',
      staleContext: false,
      measurementContextWithheld: false,
      catalogRevision: 1,
      historyCoverageWatermark: 'wm-1',
      selectedPins: {
        sourceSnapshotPins: [],
        observationSubmissionIds: [],
        priorContentPins: [],
        preferencePins: [],
        omissions: [],
      },
      policyVersions: {
        briefVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
        generationPayloadVersion: 'learn-v2.generation-payload.v1',
        freshnessVersion: 'learn-v2.brief-freshness.v1',
        reconciliationVersion: 'learn-v2.brief-reconciliation.v1',
        misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
        richContentVersion: 'learn.rich-content.v1',
      },
      commandIntentDigest: DIGEST('f'),
      briefDigest: DIGEST('f'),
      executionInputDigest: DIGEST('f'),
      status: 'frozen',
      modelContextVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
      modelContextDigest: DIGEST('f'),
      modelContextExpiryAt: NOW + 86_400_000,
      modelContextReasonCode: 'included',
      createdAt: NOW,
      updatedAt: NOW,
    })
    secondVoid = { folderId: folderB, learningVoidId: voidB, mappingId: mappingB, briefSnapshotId }
  }

  return {
    scope,
    userDocId,
    folderId,
    learningVoidId,
    sourceIdentityId,
    sourceSnapshotId,
    sourceExcerptId,
    submissionId: rows.learnResponses,
    caseId: rows.learnAssessmentCases,
    exposureId: rows.learnAssessmentExposures,
    scoringExecutionId: rows.learnScoringExecutions,
    conceptId,
    conceptRevisionId,
    capabilityId,
    mappingId,
    mappingEventId,
    obsNormalId,
    obsHeldOutId,
    conceptDepSnapshotId,
    conceptDepExcerptId,
    conceptDepSubmissionId,
    reviewClockPolicyId,
    reviewClockId,
    reviewClockEventId,
    ladderRecordId,
    ladderDecisionId,
    ladderAuditSlotId,
    ladderDepSnapshotId,
    ladderDepExcerptId,
    modelStateId,
    modelProjectionId,
    modelPreferenceId,
    modelEventId,
    secondVoid,
  }
}

test('all 18 Phase E tables are registered in export policy and presence flags with strict allowlists', async () => {
  expect(LEARN_PHASE_E_COLLECTIONS).toHaveLength(18)
  expect(ALL_MANIFESTS).toHaveLength(18)
  expect(Object.keys(PHASE_E_EXPORT_FLAGS).sort()).toEqual([...LEARN_PHASE_E_COLLECTIONS].sort())
  expect(Object.keys(PHASE_E_EXPORT_FIELDS).sort()).toEqual([...LEARN_PHASE_E_COLLECTIONS].sort())

  for (const collection of LEARN_PHASE_E_COLLECTIONS) {
    expect(PERSONAL_EXPORT_COLLECTIONS, collection).toContain(collection)
    // Must stay outside content inventory digest so ordinary export performs 0 extra reads.
    expect(PERSONAL_EXPORT_CONTENT_COLLECTIONS, collection).not.toContain(collection)
  }

  // Every manifest withheldField must be strictly absent from PHASE_E_EXPORT_FIELDS.
  for (const entry of ALL_MANIFESTS) {
    const allowed = new Set<string>(PHASE_E_EXPORT_FIELDS[entry.table])
    for (const withheld of entry.withheldFields) {
      expect(allowed.has(withheld), `${entry.table}.${withheld} must be withheld`).toBe(false)
    }
    expect(allowed.has('userId'), `${entry.table}.userId must be omitted`).toBe(false)
  }

  // All Phase E capability flags are enabled for M1 Closed-Beta cutover (#817).
  const actualPhaseE = await vi.importActual<typeof import('../shared/learn-phase-e-capabilities')>(
    '../shared/learn-phase-e-capabilities',
  )
  expect(actualPhaseE.HAS_PHASE_E_CAPABILITIES).toBe(true)
  expect(Object.values(actualPhaseE.LEARN_PHASE_E_CAPABILITIES).every(Boolean)).toBe(true)
})

test('exports field-allowlisted owner data across all 18 Phase E tables with flags off and zero leaked secrets or foreign rows', async () => {
  const t = convexTest(schema, modules)
  const ownerGraph = await t.run(ctx => seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier))
  const foreignGraph = await t.run(ctx => seedFullPhaseEGraph(ctx, FOREIGN.tokenIdentifier))

  const owner = t.withIdentity(OWNER)
  const foreign = t.withIdentity(FOREIGN)

  // Even with all LEARN_PHASE_E_CAPABILITIES === false, owner with presence flags keeps export rights.
  const meta = await owner.query(api.dataExport.getExportMetadata, {})
  expect(meta.phaseECollections).toBeDefined()
  expect(new Set(meta.phaseECollections)).toEqual(new Set(LEARN_PHASE_E_COLLECTIONS))

  const ownerAuthId = await authorizeExport(owner)
  const foreignAuthId = await authorizeExport(foreign)

  // Foreign caller cannot reuse owner's export authorization on any Phase E collection.
  for (const collection of LEARN_PHASE_E_COLLECTIONS) {
    await expect(
      foreign.query(api.dataExport.getUserDataPage, {
        collection,
        authorizationId: ownerAuthId,
        paginationOpts: { cursor: null, numItems: 8 },
      }),
    ).rejects.toThrow('Export authorization unavailable')
  }

  // Export every one of the 18 Phase E tables and verify allowlist + zero leaks + owner isolation.
  const exportedByCollection = new Map<LearnPhaseECollection, Array<Record<string, unknown>>>()
  for (const collection of LEARN_PHASE_E_COLLECTIONS) {
    const page = await owner.query(api.dataExport.getUserDataPage, {
      collection,
      authorizationId: ownerAuthId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(page.isDone, collection).toBe(true)
    expect(page.page.length, `${collection} should export owner rows`).toBeGreaterThan(0)
    exportedByCollection.set(collection, page.page as Array<Record<string, unknown>>)

    const serialized = JSON.stringify(page.page)
    for (const [canaryName, canaryValue] of Object.entries(CANARIES)) {
      expect(serialized, `${collection} leaked ${canaryName}`).not.toContain(canaryValue)
    }
    // Never leak internal scoringExecutionId, caseId, sourceSnapshotId, sourceExcerptId, or foreign IDs.
    expect(serialized, `${collection} leaked scoringExecutionId`).not.toContain(ownerGraph.scoringExecutionId)
    expect(serialized, `${collection} leaked caseId`).not.toContain(ownerGraph.caseId)
    expect(serialized, `${collection} leaked sourceSnapshotId`).not.toContain(ownerGraph.sourceSnapshotId)
    expect(serialized, `${collection} leaked sourceExcerptId`).not.toContain(ownerGraph.sourceExcerptId)
    expect(serialized, `${collection} leaked foreign conceptId`).not.toContain(foreignGraph.conceptId)
    expect(serialized, `${collection} leaked foreign ladderRecordId`).not.toContain(foreignGraph.ladderRecordId)
  }

  // Verify held-out observation link withholds heldOutMeasurement and held-out outcome/feature fields,
  // while non-held-out observation link exports permitted owner metadata.
  const obsRows = exportedByCollection.get('learnConceptObservationLinks')!
  const normalObs = obsRows.find(r => r._id === ownerGraph.obsNormalId)!
  const heldOutObs = obsRows.find(r => r._id === ownerGraph.obsHeldOutId)!
  expect(normalObs).toMatchObject({ passed: true, confidenceRating: 4, misconceptionTags: ['visible-owner-tag'] })
  expect(normalObs).not.toHaveProperty('heldOutMeasurement')
  expect(normalObs).not.toHaveProperty('scoringExecutionId')
  expect(normalObs).not.toHaveProperty('caseId')
  expect(normalObs).not.toHaveProperty('capabilityDemandDigest')

  expect(heldOutObs).toBeDefined()
  expect(heldOutObs).not.toHaveProperty('heldOutMeasurement')
  expect(heldOutObs).not.toHaveProperty('passed')
  expect(heldOutObs).not.toHaveProperty('usedSubstantiveHelp')
  expect(heldOutObs).not.toHaveProperty('confidenceRating')
  expect(heldOutObs).not.toHaveProperty('misconceptionTags')

  // Verify Mastery Ladder record strips nested caseId from independentBasis and omits teachingEpochPin.
  const ladderRows = exportedByCollection.get('learnMasteryLadderRecords')!
  expect(ladderRows[0]).not.toHaveProperty('teachingEpochPin')
  const basis = ladderRows[0]?.independentBasis as Array<Record<string, unknown>>
  expect(basis).toHaveLength(1)
  expect(basis[0]).not.toHaveProperty('caseId')
  expect(basis[0]).toMatchObject({ submissionId: ownerGraph.submissionId, sequence: 1 })

  // Verify foreign owner only sees their own rows when using their own authorization.
  const foreignConceptPage = await foreign.query(api.dataExport.getUserDataPage, {
    collection: 'learnConcepts',
    authorizationId: foreignAuthId,
    paginationOpts: { cursor: null, numItems: 8 },
  })
  expect(foreignConceptPage.page.map((r: Record<string, unknown>) => r._id)).toEqual([foreignGraph.conceptId])
})

test('ordinary user with unset or false presence flags emits 0 extra metadata keys and performs 0 extra reads', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const userId = 'https://ordinary.example|zero-read-parity'
  const owner = t.withIdentity({ tokenIdentifier: userId, name: 'Ordinary' })

  const { userDocId, folderId, sourceIdentityId } = await t.run(async (ctx) => {
    const userDocId = await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Ordinary' })
    const folderId = await ctx.db.insert('folders', { userId, name: 'Ordinary Folder', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId,
      title: 'Ordinary Void',
      status: 'active',
      revision: 1,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', {
      userId,
      learningVoidId,
      origin: 'folder_document',
      externalKey: 'ordinary-doc',
    })
    await ctx.db.insert('learnSourceSnapshots', {
      userId,
      learningVoidId,
      sourceIdentityId,
      revision: 1,
      recordRevision: 1,
      status: 'user_accepted',
      effectiveStatus: 'user_accepted',
      rightsStatus: 'permitted',
      createdAt: NOW,
    })
    return { userDocId, folderId, sourceIdentityId }
  })

  // 1. Metadata has 0 extra keys when flags are absent.
  const metaAbsent = await owner.query(api.dataExport.getExportMetadata, {})
  expect(Object.keys(metaAbsent).sort()).toEqual(['user', 'userId'])
  expect(metaAbsent).not.toHaveProperty('phaseECollections')

  // 2. Metadata still has 0 extra keys when flags are explicitly false.
  await t.run(ctx => ctx.db.patch(userDocId, {
    hasConceptRecords: false,
    hasReviewClockRecords: false,
    hasMasteryLadderRecords: false,
    hasLearnerModelRecords: false,
  }))
  const metaFalse = await owner.query(api.dataExport.getExportMetadata, {})
  expect(Object.keys(metaFalse).sort()).toEqual(['user', 'userId'])

  // 3. Domain-scoped flag emits ONLY that domain's collections.
  await t.run(ctx => ctx.db.patch(userDocId, { hasReviewClockRecords: true }))
  const metaReviewOnly = await owner.query(api.dataExport.getExportMetadata, {})
  expect(metaReviewOnly.phaseECollections).toEqual([
    'learnReviewClockEvents',
    'learnReviewClocks',
    'learnReviewClockPolicies',
  ])
  await t.run(ctx => ctx.db.patch(userDocId, { hasReviewClockRecords: undefined }))

  // 4. Ordinary source purge & folder deletion execute cleanly with zero Phase E presence flags.
  const purgeRes = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
    userId,
    sourceIdentityId,
  })
  expect(purgeRes).toEqual({ pending: true })

  const deleteRes = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
    userId,
    folderId,
  })
  expect(deleteRes.hasMore).toBe(true)
})

test('account deletion removes 100% of owner Phase E rows across all 18 tables in bounded batches without touching foreign owners', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const ownerGraph = await t.run(ctx => seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { extraBatchRows: 12 }))
  await t.run(ctx => seedFullPhaseEGraph(ctx, FOREIGN.tokenIdentifier))

  // Link an FSRS-7 reviewItem to owner's reviewClock to verify reviewItems child-first cleanup.
  await t.run(async (ctx) => {
    const courseId = await ctx.db.insert('courses', {
      userId: OWNER.tokenIdentifier,
      folderId: ownerGraph.folderId,
      title: 'Test Course',
      status: 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections: [],
      completedSectionCount: 0,
      totalSectionCount: 1,
      webSearchEnabled: false,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const sectionId = await ctx.db.insert('courseSections', {
      userId: OWNER.tokenIdentifier,
      courseId,
      order: 0,
      title: 'Section 1',
      knowledgeType: 'conceptual',
      status: 'ready',
      contentBlocks: [],
      masteryLevel: 'learning',
    })
    await ctx.db.insert('reviewItems', {
      userId: OWNER.tokenIdentifier,
      courseId,
      sectionId,
      prompt: 'Explain photosynthesis',
      answer: 'Light energy to chemical energy',
      easeFactor: 2.5,
      interval: 1,
      repetitions: 1,
      nextReviewDate: '2026-12-09',
      flagged: false,
      reviewEngine: 'fsrs7',
      reviewClockId: ownerGraph.reviewClockId,
      dueAtUtcMs: NOW + 86_400_000,
      createdAt: NOW,
    })
  })

  await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: OWNER.tokenIdentifier })

  let state: string = 'running'
  for (let step = 0; step < 120; step++) {
    const res = await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER.tokenIdentifier })
    state = res.state
    if (state === 'complete' || state === 'inactive') break
    // Drain pendingCleanup markers for non-external test environment.
    if (res.phase === 'waitingExternal') {
      await t.run(async (ctx) => {
        const pending = await ctx.db.query('pendingCleanup').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
        for (const row of pending) await ctx.db.delete(row._id)
      })
    }
  }
  expect(['complete', 'inactive']).toContain(state)

  await t.run(async (ctx) => {
    const job = await ctx.db
      .query('accountDeletionJobs')
      .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
      .unique()
    expect(job?.status).toBe('complete')
    expect(job?.phase).toBe('complete')

    // 0 orphan rows remain across all 18 Phase E tables for OWNER.
    for (const table of LEARN_PHASE_E_COLLECTIONS) {
      const remaining = await ctx.db
        .query(table)
        .withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier))
        .collect()
      expect(remaining, `${table} must be completely empty for deleted owner`).toEqual([])
    }
    // 100% of FOREIGN owner's 18 Phase E tables remain intact.
    for (const table of LEARN_PHASE_E_COLLECTIONS) {
      const foreignRows = await ctx.db
        .query(table)
        .withIndex('by_userId', q => q.eq('userId', FOREIGN.tokenIdentifier))
        .collect()
      expect(foreignRows.length, `${table} must remain intact for foreign owner`).toBeGreaterThan(0)
    }
  })
})

test('Void deletion removes Void-scoped Phase E rows in bounded batches, invalidates projections and Briefs, preserves shared owner concepts, and never clears exposure tombstones (ADR-0007)', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(ctx => seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { extraBatchRows: 10, secondVoid: true }))

  for (let step = 0; step < 60; step++) {
    const res = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
      userId: OWNER.tokenIdentifier,
      folderId: g.folderId,
    })
    if (!res.hasMore) break
  }

  await t.run(async (ctx) => {
    // Deleted Void is gone along with all its Void-scoped Mastery Ladder & Concept rows.
    expect(await ctx.db.get(g.learningVoidId)).toBeNull()
    for (const table of ['learnMasteryLadderDependencies', 'learnMasteryLadderAuditSlots', 'learnMasteryLadderDecisions', 'learnMasteryLadderRecords'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', g.learningVoidId)).collect()
      expect(rows, `${table} for deleted Void`).toEqual([])
    }
    for (const table of ['learnConceptDependencies', 'learnConceptObservationLinks', 'learnConceptMappingEvents', 'learnConceptMappings'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_userId_and_learningVoidId', q => q.eq('userId', OWNER.tokenIdentifier).eq('learningVoidId', g.learningVoidId)).collect()
      expect(rows, `${table} for deleted Void`).toEqual([])
    }

    // Owner-level concepts, revisions, capabilities, review clocks, and surviving Void's mapping are preserved!
    expect(await ctx.db.get(g.conceptId)).not.toBeNull()
    expect(await ctx.db.get(g.conceptRevisionId)).not.toBeNull()
    expect(await ctx.db.get(g.capabilityId)).not.toBeNull()
    expect(await ctx.db.get(g.reviewClockPolicyId)).not.toBeNull()
    expect(await ctx.db.get(g.reviewClockId)).not.toBeNull()
    expect(await ctx.db.get(g.secondVoid!.mappingId)).not.toBeNull()

    // Affected Learner Model projection is marked stale & owner invalidationEpoch advanced synchronously.
    const projection = await ctx.db.get(g.modelProjectionId)
    expect(projection?.stale).toBe(true)
    const state = await ctx.db.get(g.modelStateId)
    expect(state!.invalidationEpoch).toBeGreaterThan(1)
    const invalidationEvents = await ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('eventKind', 'invalidation_epoch_advanced'))
      .collect()
    expect(invalidationEvents.length).toBeGreaterThan(0)

    // Cross-Void frozen model-context Learner Brief is invalidated.
    const survivingBrief = await ctx.db.get(g.secondVoid!.briefSnapshotId)
    expect(survivingBrief?.status).toBe('invalidated')
    expect(survivingBrief?.invalidationReason).toBe('source_dependency_purged')

    // Exposure tombstones & cases are NEVER cleared on Void deletion (ADR-0007).
    expect(await ctx.db.get(g.exposureId)).not.toBeNull()
    expect(await ctx.db.get(g.caseId)).not.toBeNull()
  })
})

test('source and excerpt purge invalidates Phase E concept/ladder/model dependencies and advances invalidationEpoch without recovering prose or clearing exposure tombstones', async () => {
  phaseECapabilities.conceptIdentity = true
  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(ctx => seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { secondVoid: true }))

  // Ensure the excerpt starts with protected text.
  await t.run(ctx => ctx.db.patch(g.sourceExcerptId, { excerpt: 'PROTECTED-PROSE-NEVER-RECOVERED' }))

  let pending = true
  for (let step = 0; step < 25 && pending; step++) {
    const res = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: g.sourceIdentityId,
      reason: 'access_lost',
    })
    pending = res.pending
  }
  expect(pending).toBe(false)

  await t.run(async (ctx) => {
    // Excerpt prose is purged and never recovered.
    const excerpt = await ctx.db.get(g.sourceExcerptId)
    expect(excerpt?.excerpt).toBeUndefined()
    expect(excerpt?.evidencePurgedAt).toBeDefined()

    // Both snapshot and excerpt concept dependencies + dependent observation link are invalidated.
    const depSnap = await ctx.db.get(g.conceptDepSnapshotId)
    const depExcerpt = await ctx.db.get(g.conceptDepExcerptId)
    expect(depSnap?.invalidatedAt).toBeDefined()
    expect(depSnap?.invalidationReason).toBe('access_lost')
    expect(depExcerpt?.invalidatedAt).toBeDefined()
    expect(depExcerpt?.invalidationReason).toBe('access_lost')

    const obs = await ctx.db.get(g.obsNormalId)
    expect(obs?.status).toBe('invalidated')
    expect(obs?.invalidatedAt).toBeDefined()

    // Dependent Mastery Ladder dependencies and record are invalidated (liveReadiness cleared).
    const ladderDepSnap = await ctx.db.get(g.ladderDepSnapshotId)
    const ladderDepExcerpt = await ctx.db.get(g.ladderDepExcerptId)
    expect(ladderDepSnap?.invalidatedAt).toBeDefined()
    expect(ladderDepExcerpt?.invalidatedAt).toBeDefined()
    const ladder = await ctx.db.get(g.ladderRecordId)
    expect(ladder?.evidenceAvailability).toBe('evidence_unavailable')
    expect(ladder?.liveReadiness).toBe(false)
    expect(ladder?.availabilityReasonCode).toBe('access_lost')

    // Dependent FSRS-7 review clock event is retracted without deleting ledger history.
    const clockEvent = await ctx.db.get(g.reviewClockEventId)
    expect(clockEvent?.status).toBe('retracted')
    expect(clockEvent?.retractionReason).toBe('access_lost')

    // Learner Model projection marked stale, invalidationEpoch advanced synchronously, Brief invalidated.
    const projection = await ctx.db.get(g.modelProjectionId)
    expect(projection?.stale).toBe(true)
    const state = await ctx.db.get(g.modelStateId)
    expect(state!.invalidationEpoch).toBeGreaterThan(1)
    const brief = await ctx.db.get(g.secondVoid!.briefSnapshotId)
    expect(brief?.status).toBe('invalidated')

    // Case exposure tombstones are NEVER cleared (ADR-0007).
    expect(await ctx.db.get(g.exposureId)).not.toBeNull()
    expect(await ctx.db.get(g.caseId)).not.toBeNull()
  })
})

test('response purge invalidates submission-linked Phase E dependencies and advances owner invalidationEpoch', async () => {
  phaseECapabilities.learnerModel = true
  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(ctx => seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier))

  // First call invalidates Phase E submission dependencies synchronously and reschedules.
  await t.mutation(internal.learnV2Retention.purgeResponseCopies, {
    userId: OWNER.tokenIdentifier,
    submissionId: g.submissionId,
  })

  await t.run(async (ctx) => {
    const depSub = await ctx.db.get(g.conceptDepSubmissionId)
    expect(depSub?.invalidatedAt).toBeDefined()
    expect(depSub?.invalidationReason).toBe('response_dependency_purged')
    const obs = await ctx.db.get(g.obsNormalId)
    expect(obs?.status).toBe('invalidated')
    const state = await ctx.db.get(g.modelStateId)
    expect(state!.invalidationEpoch).toBeGreaterThan(1)
    const clockEvent = await ctx.db.get(g.reviewClockEventId)
    expect(clockEvent?.status).toBe('retracted')
    // Exposure tombstones never cleared.
    expect(await ctx.db.get(g.exposureId)).not.toBeNull()
  })
})

async function insertFrozenBrief(
  ctx: MutationCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  scope: {
    blueprintRevisionId: Id<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    contextPins: {
      studyPlanRevisionId: Id<'studyPlanRevisions'>
      studySessionId: Id<'studySessions'>
    }
  },
  index: number,
  withModelContext: boolean,
) {
  return await ctx.db.insert('learnLearnerBriefSnapshots', {
    userId,
    learningVoidId,
    blueprintRevisionId: scope.blueprintRevisionId,
    blueprintRecordRevision: 1,
    studyPlanRevisionId: scope.contextPins.studyPlanRevisionId,
    studySessionId: scope.contextPins.studySessionId,
    primaryObjectiveId: scope.objectiveId,
    version: LEARN_V2_LEARNER_BRIEF_VERSION,
    asOfUtcMs: NOW + index,
    recentWindowCutoffUtcMs: NOW - 86_400_000,
    purpose: 'continuing_lesson',
    followUpReason: 'continuation',
    workload: 'standard',
    effectiveScheduledMinutes: 25,
    retrievalStatus: 'not_applicable_no_prior_teaching',
    retrievalMarker: 'no_prior_target',
    staleContext: false,
    measurementContextWithheld: false,
    catalogRevision: 1,
    historyCoverageWatermark: `wm-extra-${index}`,
    selectedPins: {
      sourceSnapshotPins: [],
      observationSubmissionIds: [],
      priorContentPins: [],
      preferencePins: [],
      omissions: [],
    },
    policyVersions: {
      briefVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
      generationPayloadVersion: 'learn-v2.generation-payload.v1',
      freshnessVersion: 'learn-v2.brief-freshness.v1',
      reconciliationVersion: 'learn-v2.brief-reconciliation.v1',
      misconceptionTaxonomyVersion: 'learn-adaptive.misconception-taxonomy.v1',
      richContentVersion: 'learn.rich-content.v1',
    },
    commandIntentDigest: DIGEST('f'),
    briefDigest: DIGEST('f'),
    executionInputDigest: DIGEST('f'),
    status: 'frozen',
    ...(withModelContext
      ? {
          modelContextVersion: LEARN_V2_LEARNER_BRIEF_MODEL_CONTEXT_VERSION,
          modelContextDigest: DIGEST('f'),
          modelContextExpiryAt: NOW + 86_400_000,
          modelContextReasonCode: 'included' as const,
        }
      : {}),
    createdAt: NOW + index,
    updatedAt: NOW + index,
  })
}

async function insertExtraClockEvent(
  ctx: MutationCtx,
  userId: string,
  clockId: Id<'learnReviewClocks'>,
  policyId: Id<'learnReviewClockPolicies'>,
  submissionId: Id<'learnResponses'>,
  sequence: number,
  status: 'applied' | 'retracted',
) {
  const snap = {
    stability: 4.5,
    stabilityFast: 2.1,
    difficulty: 5.0,
    state: 'review' as const,
    scheduleStatus: 'scheduled' as const,
    lastReviewAtUtcMs: NOW - 86_400_000,
    dueAtUtcMs: NOW + 86_400_000,
    reps: sequence,
    lapses: 0,
    scheduledDays: 2,
    step: null,
  }
  return await ctx.db.insert('learnReviewClockEvents', {
    userId,
    clockId,
    policyId,
    policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
    evidenceKind: 'concept_assessment',
    sequence,
    status,
    ...(status === 'retracted'
      ? { retractedAtUtcMs: NOW - 5_000, retractionReason: 'already_retracted_before_purge' }
      : {}),
    canonicalEvidenceKey: `${CANARIES.canonicalEvidenceKey}:${sequence}`,
    submissionId,
    mappedGrade: 3,
    timeBasis: 'sealed_server_accepted_at',
    performedAtUtcMs: NOW - 86_400_000,
    committedAtUtcMs: NOW - 86_400_000,
    elapsedDays: 0,
    scheduledDays: 2,
    preSnapshot: snap,
    postSnapshot: snap,
    validityDigest: CANARIES.validityDigest,
    createdAt: NOW + sequence,
  })
}

async function insertExtraProjection(
  ctx: MutationCtx,
  userId: string,
  conceptId: Id<'learnConcepts'>,
  index: number,
  stale: boolean,
) {
  const capabilityId = await ctx.db.insert('learnConceptCapabilities', {
    userId,
    conceptId,
    capabilityKey: `cap:${userId}:extra:${index}`,
    policyVersion: LEARN_CONCEPT_MAPPING_POLICY_VERSION,
    operation: `Extra operation ${index}`,
    coverageSummary: 'Coverage',
    exclusions: [],
    depth: 'working',
    assumptionsContext: 'Biology',
    transferDemand: 'near',
    permittedSupport: 'unassisted',
    responseRequirement: 'Short explanation',
    scoringDemandDigest: CANARIES.scoringDemandDigest,
    assessmentContractVersion: LEARN_V2_ASSESSMENT_V2_VERSION,
    criterionKeys: ['light-input'],
    demandDigest: CANARIES.demandDigest,
    createdAt: NOW + index,
  })
  return await ctx.db.insert('learnLearnerModelProjections', {
    userId,
    targetKey: `${conceptId}:${capabilityId}`,
    conceptId,
    capabilityId,
    modelPolicyVersion: LEARN_V2_LEARNER_MODEL_VERSION,
    knowledgePolicyVersion: LEARN_V2_KNOWLEDGE_ESTIMATE_VERSION,
    supportPolicyVersion: LEARN_V2_SUPPORT_ESTIMATE_VERSION,
    appliedUseEpoch: 1,
    appliedKnowledgeResetEpoch: 0,
    appliedSupportResetEpoch: 0,
    appliedInvalidationEpoch: 1,
    inputRevision: 1,
    inputDigest: CANARIES.inputDigest,
    asOfUtcMs: NOW + index,
    knowledgeUncertainty: 'ready',
    knowledgeDirection: 'more_passes',
    knowledgePositiveWeightUnits: 6720,
    knowledgeNegativeWeightUnits: 0,
    knowledgeFreshWeightUnits: 6720,
    knowledgePosteriorMean: 0.75,
    knowledgePosteriorDispersion: 0.15,
    knowledgeGroupCount: 2,
    knowledgeDistinctCaseCount: 2,
    knowledgeFreshDistinctCaseCount: 2,
    knowledgeLatestAcceptedAtUtcMs: NOW - 500,
    knowledgeReasonCode: 'ready',
    supportAvailability: 'sparse',
    supportObservationCount: 1,
    supportHelpObservationCount: 1,
    supportHelpUsedCount: 0,
    supportHelpActionable: false,
    supportErrorObservationCount: 1,
    supportErrorCount: 0,
    supportErrorActionable: false,
    supportConfidencePairCount: 1,
    supportRecurringMisconceptionTags: [],
    supportActionableReasonCodes: [],
    openDisputeCount: 0,
    stale,
    createdAt: NOW + index,
    updatedAt: NOW + index,
  })
}

test('drains more than 8 applied review-clock events across bounded batches on both source and response purges', async () => {
  // 1. Source purge via concept dependency path with 13 applied + 2 already-retracted clock events.
  const t1 = convexTest({ schema, modules, transactionLimits: true })
  const g1 = await t1.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier)
    await ctx.db.patch(graph.sourceSnapshotId, { hasPhaseEDependencies: true })
    const preRetractedIds: Id<'learnReviewClockEvents'>[] = []
    for (let seq = 2; seq <= 3; seq++) {
      preRetractedIds.push(await insertExtraClockEvent(ctx, OWNER.tokenIdentifier, graph.reviewClockId, graph.reviewClockPolicyId, graph.submissionId, seq, 'retracted'))
    }
    const appliedIds: Id<'learnReviewClockEvents'>[] = [graph.reviewClockEventId]
    for (let seq = 4; seq <= 15; seq++) {
      appliedIds.push(await insertExtraClockEvent(ctx, OWNER.tokenIdentifier, graph.reviewClockId, graph.reviewClockPolicyId, graph.submissionId, seq, 'applied'))
    }
    return { ...graph, appliedIds, preRetractedIds }
  })

  let pending = true
  for (let step = 0; step < 30 && pending; step++) {
    const res = await t1.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: g1.sourceIdentityId,
      reason: 'access_lost',
    })
    pending = res.pending
  }
  expect(pending).toBe(false)

  await t1.run(async (ctx) => {
    for (const eventId of g1.appliedIds) {
      const event = await ctx.db.get(eventId)
      expect(event?.status).toBe('retracted')
      expect(event?.retractionReason).toBe('access_lost')
    }
    for (const eventId of g1.preRetractedIds) {
      const event = await ctx.db.get(eventId)
      expect(event?.status).toBe('retracted')
      expect(event?.retractionReason).toBe('already_retracted_before_purge')
    }
    const depSnap = await ctx.db.get(g1.conceptDepSnapshotId)
    expect(depSnap?.invalidatedAt).toBeDefined()
  })

  // 2. Direct response purge path (no concept/ladder deps) with 12 applied + 2 pre-retracted clock events.
  const t2 = convexTest({ schema, modules, transactionLimits: true })
  const g2 = await t2.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier)
    await ctx.db.delete(graph.conceptDepSubmissionId)
    await ctx.db.patch(graph.submissionId, { hasPhaseEDependencies: true })
    const appliedIds: Id<'learnReviewClockEvents'>[] = [graph.reviewClockEventId]
    for (let seq = 2; seq <= 3; seq++) {
      await insertExtraClockEvent(ctx, OWNER.tokenIdentifier, graph.reviewClockId, graph.reviewClockPolicyId, graph.submissionId, seq, 'retracted')
    }
    for (let seq = 4; seq <= 14; seq++) {
      appliedIds.push(await insertExtraClockEvent(ctx, OWNER.tokenIdentifier, graph.reviewClockId, graph.reviewClockPolicyId, graph.submissionId, seq, 'applied'))
    }
    return { ...graph, appliedIds }
  })

  for (let step = 0; step < 10; step++) {
    await t2.mutation(internal.learnV2Retention.purgeResponseCopies, {
      userId: OWNER.tokenIdentifier,
      submissionId: g2.submissionId,
    })
    const resp = await t2.run(ctx => ctx.db.get(g2.submissionId))
    if (resp?.bodyAvailability === 'purged') break
  }

  await t2.run(async (ctx) => {
    const resp = await ctx.db.get(g2.submissionId)
    expect(resp?.bodyAvailability).toBe('purged')
    for (const eventId of g2.appliedIds) {
      const event = await ctx.db.get(eventId)
      expect(event?.status).toBe('retracted')
      expect(event?.retractionReason).toBe('response_dependency_purged')
    }
  })
})

test('invalidates all model-context frozen Briefs across 8 Phase D frozen Briefs and >8 Phase E frozen Briefs', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const seeded = await t.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { secondVoid: true })
    await ctx.db.patch(graph.sourceSnapshotId, { hasPhaseEDependencies: true })
    const phaseDBriefIds: Id<'learnLearnerBriefSnapshots'>[] = []
    for (let i = 0; i < 8; i++) {
      phaseDBriefIds.push(await insertFrozenBrief(ctx, OWNER.tokenIdentifier, graph.secondVoid!.learningVoidId, graph.scope, i, false))
    }
    const phaseEBriefIds: Id<'learnLearnerBriefSnapshots'>[] = [graph.secondVoid!.briefSnapshotId]
    for (let i = 8; i < 18; i++) {
      phaseEBriefIds.push(await insertFrozenBrief(ctx, OWNER.tokenIdentifier, graph.secondVoid!.learningVoidId, graph.scope, i, true))
    }
    return { ...graph, phaseDBriefIds, phaseEBriefIds }
  })

  let pending = true
  for (let step = 0; step < 30 && pending; step++) {
    const res = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: seeded.sourceIdentityId,
      reason: 'source_deleted',
    })
    pending = res.pending
  }
  expect(pending).toBe(false)

  await t.run(async (ctx) => {
    for (const briefId of seeded.phaseEBriefIds) {
      const brief = await ctx.db.get(briefId)
      expect(brief?.status).toBe('invalidated')
      expect(brief?.invalidationReason).toBe('source_dependency_purged')
    }
    for (const briefId of seeded.phaseDBriefIds) {
      const brief = await ctx.db.get(briefId)
      expect(brief?.status).toBe('frozen')
    }
  })
})

test('post-rollback source, excerpt, and response purges run with all Phase E flags rolled back off via hasPhaseEDependencies without leaking the flag in export', async () => {
  // All mocked LEARN_PHASE_E_CAPABILITIES remain false throughout this post-rollback test.
  expect(Object.values(LEARN_PHASE_E_CAPABILITIES).every(flag => !flag)).toBe(true)

  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { secondVoid: true })
    await ctx.db.patch(graph.sourceSnapshotId, { hasPhaseEDependencies: true })
    await ctx.db.patch(graph.sourceExcerptId, {
      hasPhaseEDependencies: true,
      excerpt: 'POST-ROLLBACK-PROTECTED-PROSE',
    })
    await ctx.db.patch(graph.submissionId, { hasPhaseEDependencies: true })
    return graph
  })

  // Verify Phase D flags are completely unset and export never exposes hasPhaseEDependencies.
  await t.run(async (ctx) => {
    const snap = await ctx.db.get(g.sourceSnapshotId)
    const excerpt = await ctx.db.get(g.sourceExcerptId)
    const resp = await ctx.db.get(g.submissionId)
    expect(snap?.hasLearnerBriefDependencies).toBeUndefined()
    expect(snap?.hasReadinessSnapshots).toBeUndefined()
    expect(excerpt?.hasLearnerBriefDependencies).toBeUndefined()
    expect(resp?.hasLearnerBriefDependencies).toBeUndefined()
  })

  const owner = t.withIdentity(OWNER)
  const authId = await authorizeExport(owner)
  for (const collection of ['learnSourceSnapshots', 'learnSourceExcerpts', 'learnResponses'] as const) {
    const page = await owner.query(api.dataExport.getUserDataPage, {
      collection,
      authorizationId: authId,
      paginationOpts: { cursor: null, numItems: 8 },
    })
    expect(page.page.length).toBeGreaterThan(0)
    for (const row of page.page) {
      expect(row).not.toHaveProperty('hasPhaseEDependencies')
      expect(row).not.toHaveProperty('hasLearnerBriefDependencies')
    }
  }

  // Source + excerpt purge works after rollback with all Phase E flags false.
  let pending = true
  for (let step = 0; step < 30 && pending; step++) {
    const res = await t.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: g.sourceIdentityId,
      reason: 'policy_denied',
    })
    pending = res.pending
  }
  expect(pending).toBe(false)

  await t.run(async (ctx) => {
    expect((await ctx.db.get(g.conceptDepSnapshotId))?.invalidatedAt).toBeDefined()
    expect((await ctx.db.get(g.conceptDepExcerptId))?.invalidatedAt).toBeDefined()
    expect((await ctx.db.get(g.ladderDepSnapshotId))?.invalidatedAt).toBeDefined()
    expect((await ctx.db.get(g.ladderDepExcerptId))?.invalidatedAt).toBeDefined()
    expect((await ctx.db.get(g.obsNormalId))?.status).toBe('invalidated')
    expect((await ctx.db.get(g.ladderRecordId))?.liveReadiness).toBe(false)
    expect((await ctx.db.get(g.modelProjectionId))?.stale).toBe(true)
    expect((await ctx.db.get(g.modelStateId))!.invalidationEpoch).toBeGreaterThan(1)
    expect((await ctx.db.get(g.reviewClockEventId))?.status).toBe('retracted')
    expect((await ctx.db.get(g.secondVoid!.briefSnapshotId))?.status).toBe('invalidated')
  })

  // Response purge also works after rollback with all Phase E flags false and Phase D flags unset.
  const tResp = convexTest({ schema, modules, transactionLimits: true })
  const gResp = await tResp.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { secondVoid: true })
    await ctx.db.patch(graph.submissionId, { hasPhaseEDependencies: true })
    return graph
  })

  for (let step = 0; step < 10; step++) {
    await tResp.mutation(internal.learnV2Retention.purgeResponseCopies, {
      userId: OWNER.tokenIdentifier,
      submissionId: gResp.submissionId,
    })
    const resp = await tResp.run(ctx => ctx.db.get(gResp.submissionId))
    if (resp?.bodyAvailability === 'purged') break
  }

  await tResp.run(async (ctx) => {
    expect((await ctx.db.get(gResp.conceptDepSubmissionId))?.invalidatedAt).toBeDefined()
    expect((await ctx.db.get(gResp.obsNormalId))?.status).toBe('invalidated')
    expect((await ctx.db.get(gResp.reviewClockEventId))?.status).toBe('retracted')
    expect((await ctx.db.get(gResp.modelProjectionId))?.stale).toBe(true)
    expect((await ctx.db.get(gResp.modelStateId))!.invalidationEpoch).toBeGreaterThan(1)
    expect((await ctx.db.get(gResp.secondVoid!.briefSnapshotId))?.status).toBe('invalidated')
  })
})

test('Void deletion with only hasMasteryLadderRecords advances invalidationEpoch and invalidates model-context frozen Briefs', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier, { secondVoid: true })
    await ctx.db.patch(graph.learningVoidId, {
      hasConceptRecords: undefined,
      hasMasteryLadderRecords: true,
    })
    const extraBriefIds: Id<'learnLearnerBriefSnapshots'>[] = [graph.secondVoid!.briefSnapshotId]
    for (let i = 0; i < 9; i++) {
      extraBriefIds.push(await insertFrozenBrief(ctx, OWNER.tokenIdentifier, graph.secondVoid!.learningVoidId, graph.scope, i, true))
    }
    return { ...graph, extraBriefIds }
  })

  for (let step = 0; step < 40; step++) {
    const res = await t.mutation(internal.learnV2Retention.deleteFolderFoundation, {
      userId: OWNER.tokenIdentifier,
      folderId: g.folderId,
    })
    if (!res.hasMore) break
  }

  await t.run(async (ctx) => {
    expect(await ctx.db.get(g.learningVoidId)).toBeNull()
    expect(await ctx.db.get(g.ladderRecordId)).toBeNull()
    const state = await ctx.db.get(g.modelStateId)
    expect(state!.invalidationEpoch).toBeGreaterThan(1)
    const invalidationEvents = await ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_eventKind_and_createdAt', q =>
        q.eq('userId', OWNER.tokenIdentifier).eq('eventKind', 'invalidation_epoch_advanced'))
      .collect()
    expect(invalidationEvents.some(e => e.reasonCode === 'void_deleted')).toBe(true)
    for (const briefId of g.extraBriefIds) {
      const brief = await ctx.db.get(briefId)
      expect(brief?.status).toBe('invalidated')
      expect(brief?.invalidationReason).toBe('source_dependency_purged')
    }
  })
})

test('accountDeletion reviewItems enforces at most 8 deletes per batch across ordinary and FSRS-linked items', async () => {
  const t = convexTest({ schema, modules, transactionLimits: true })
  const g = await t.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier)
    const courseId = await ctx.db.insert('courses', {
      userId: OWNER.tokenIdentifier,
      folderId: graph.folderId,
      title: 'Bounded Batch Course',
      status: 'ready',
      sourceType: 'folder',
      sourceConfidence: { docCount: 1, webPercent: 0 },
      pace: 'steady',
      outlineSections: [],
      completedSectionCount: 0,
      totalSectionCount: 1,
      webSearchEnabled: false,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const sectionId = await ctx.db.insert('courseSections', {
      userId: OWNER.tokenIdentifier,
      courseId,
      order: 0,
      title: 'Section 1',
      knowledgeType: 'conceptual',
      status: 'ready',
      contentBlocks: [],
      masteryLevel: 'learning',
    })

    // 3 ordinary SM-2 items (no reviewClockId).
    for (let i = 0; i < 3; i++) {
      await ctx.db.insert('reviewItems', {
        userId: OWNER.tokenIdentifier,
        courseId,
        sectionId,
        prompt: `SM-2 prompt ${i}`,
        answer: `Answer ${i}`,
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-12-09',
        flagged: false,
        createdAt: NOW + i,
      })
    }

    // 1 FSRS-linked item with 11 clock events (1 seeded + 10 extra) + 5 more FSRS-linked items with their own clocks.
    for (let seq = 2; seq <= 11; seq++) {
      await insertExtraClockEvent(ctx, OWNER.tokenIdentifier, graph.reviewClockId, graph.reviewClockPolicyId, graph.submissionId, seq, 'applied')
    }
    await ctx.db.insert('reviewItems', {
      userId: OWNER.tokenIdentifier,
      courseId,
      sectionId,
      prompt: 'FSRS heavy item',
      answer: 'Answer heavy',
      easeFactor: 2.5,
      interval: 1,
      repetitions: 1,
      nextReviewDate: '2026-12-09',
      flagged: false,
      reviewEngine: 'fsrs7',
      reviewClockId: graph.reviewClockId,
      dueAtUtcMs: NOW + 86_400_000,
      createdAt: NOW + 10,
    })

    for (let i = 0; i < 5; i++) {
      const clockId = await ctx.db.insert('learnReviewClocks', {
        userId: OWNER.tokenIdentifier,
        policyId: graph.reviewClockPolicyId,
        policyVersion: LEARN_REVIEW_CLOCK_FSRS7_POLICY_VERSION,
        targetKind: 'review_item',
        targetKey: `review_item:extra:${i}`,
        targetRevision: 1,
        evidenceKind: 'self_rated_recall',
        clockRevision: 1,
        resetEpoch: 0,
        initializationProvenance: 'prospective_new',
        pinnedTimezone: 'UTC',
        stability: 2.0,
        stabilityFast: 1.0,
        difficulty: 5.0,
        state: 'review',
        scheduleStatus: 'scheduled',
        lastReviewAtUtcMs: NOW - 86_400_000,
        dueAtUtcMs: NOW + 86_400_000,
        projectedDueLocalDate: '2026-12-09',
        reps: 1,
        lapses: 0,
        scheduledDays: 1,
        step: null,
        lastEventSequence: 0,
        createdAt: NOW + 20 + i,
        updatedAt: NOW + 20 + i,
      })
      await ctx.db.insert('reviewItems', {
        userId: OWNER.tokenIdentifier,
        courseId,
        sectionId,
        prompt: `FSRS item ${i}`,
        answer: `FSRS answer ${i}`,
        easeFactor: 2.5,
        interval: 1,
        repetitions: 1,
        nextReviewDate: '2026-12-09',
        flagged: false,
        reviewEngine: 'fsrs7',
        reviewClockId: clockId,
        dueAtUtcMs: NOW + 86_400_000,
        createdAt: NOW + 20 + i,
      })
    }
    return graph
  })

  await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId: OWNER.tokenIdentifier })

  const countReviewGraph = async () => await t.run(async (ctx) => {
    const items = await ctx.db.query('reviewItems').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
    const clocks = await ctx.db.query('learnReviewClocks').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
    const events = await ctx.db.query('learnReviewClockEvents').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
    return items.length + clocks.length + events.length
  })

  let prevCount = await countReviewGraph()
  let state: string = 'running'
  for (let step = 0; step < 120; step++) {
    const res = await t.mutation(internal.accountDeletion.runDeletionBatch, { userId: OWNER.tokenIdentifier })
    const nextCount = await countReviewGraph()
    const deletedThisBatch = prevCount - nextCount
    expect(deletedThisBatch).toBeLessThanOrEqual(8)
    prevCount = nextCount
    state = res.state
    if (state === 'complete' || state === 'inactive') break
    if (res.phase === 'waitingExternal') {
      await t.run(async (ctx) => {
        const pending = await ctx.db.query('pendingCleanup').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
        for (const row of pending) await ctx.db.delete(row._id)
      })
    }
  }
  expect(['complete', 'inactive']).toContain(state)
  expect(await countReviewGraph()).toBe(0)
  expect(g.reviewClockId).toBeDefined()
})

test('marks >8 non-stale Learner Model projections stale across bounded batches without starving on already-stale rows', async () => {
  // 1. Source purge path with 3 already-stale + 12 non-stale projections (13 total non-stale including seeded).
  const t1 = convexTest({ schema, modules, transactionLimits: true })
  const g1 = await t1.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier)
    await ctx.db.patch(graph.sourceSnapshotId, { hasPhaseEDependencies: true })
    for (let i = 0; i < 3; i++) {
      await insertExtraProjection(ctx, OWNER.tokenIdentifier, graph.conceptId, i, true)
    }
    const nonStaleIds: Id<'learnLearnerModelProjections'>[] = [graph.modelProjectionId]
    for (let i = 3; i < 15; i++) {
      nonStaleIds.push(await insertExtraProjection(ctx, OWNER.tokenIdentifier, graph.conceptId, i, false))
    }
    return { ...graph, nonStaleIds }
  })

  const countNonStale = async (testInstance: typeof t1) => await testInstance.run(async (ctx) => {
    const all = await ctx.db.query('learnLearnerModelProjections').withIndex('by_userId', q => q.eq('userId', OWNER.tokenIdentifier)).collect()
    return all.filter(p => !p.stale).length
  })

  let prevNonStale = await countNonStale(t1)
  let pending = true
  for (let step = 0; step < 30 && pending; step++) {
    const res = await t1.mutation(internal.learnV2Retention.purgeSourceEvidence, {
      userId: OWNER.tokenIdentifier,
      sourceIdentityId: g1.sourceIdentityId,
      reason: 'source_deleted',
    })
    const nextNonStale = await countNonStale(t1)
    expect(prevNonStale - nextNonStale).toBeLessThanOrEqual(8)
    prevNonStale = nextNonStale
    pending = res.pending
  }
  expect(pending).toBe(false)
  expect(await countNonStale(t1)).toBe(0)

  await t1.run(async (ctx) => {
    for (const id of g1.nonStaleIds) {
      expect((await ctx.db.get(id))?.stale).toBe(true)
    }
    expect((await ctx.db.get(g1.modelStateId))!.invalidationEpoch).toBeGreaterThan(1)
  })

  // 2. Void deletion path with 3 already-stale + 12 non-stale projections.
  const t2 = convexTest({ schema, modules, transactionLimits: true })
  const g2 = await t2.run(async (ctx) => {
    const graph = await seedFullPhaseEGraph(ctx, OWNER.tokenIdentifier)
    for (let i = 0; i < 3; i++) {
      await insertExtraProjection(ctx, OWNER.tokenIdentifier, graph.conceptId, i, true)
    }
    const nonStaleIds: Id<'learnLearnerModelProjections'>[] = [graph.modelProjectionId]
    for (let i = 3; i < 15; i++) {
      nonStaleIds.push(await insertExtraProjection(ctx, OWNER.tokenIdentifier, graph.conceptId, i, false))
    }
    return { ...graph, nonStaleIds }
  })

  let prevVoidNonStale = await countNonStale(t2)
  for (let step = 0; step < 40; step++) {
    const res = await t2.mutation(internal.learnV2Retention.deleteFolderFoundation, {
      userId: OWNER.tokenIdentifier,
      folderId: g2.folderId,
    })
    const nextVoidNonStale = await countNonStale(t2)
    expect(prevVoidNonStale - nextVoidNonStale).toBeLessThanOrEqual(8)
    prevVoidNonStale = nextVoidNonStale
    if (!res.hasMore) break
  }
  expect(await countNonStale(t2)).toBe(0)
  await t2.run(async (ctx) => {
    expect(await ctx.db.get(g2.learningVoidId)).toBeNull()
    for (const id of g2.nonStaleIds) {
      expect((await ctx.db.get(id))?.stale).toBe(true)
    }
    expect((await ctx.db.get(g2.modelStateId))!.invalidationEpoch).toBeGreaterThan(1)
  })
})
