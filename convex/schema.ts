import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import * as measurementStorage from './lib/learnV2MeasurementStorage'
import * as artifactLineage from './lib/learnV2ArtifactLineageContract'
import { messageHelpScope } from './lib/learnV2HelpContract'
import { learnDispatchRouteSnapshotValidator } from './lib/learnV2TeachingSlice4Validators'
import { adaptiveProviderJobFields, learnActivityCommandReceiptFields, learnActivityDecisionFields, learnActivityEvidenceLinkFields, learnActivityOverrideFields, learnAdaptiveThreadDeletionJobFields, learningThreadActivityFields, learningThreadArtifactFields, learningThreadContributionFields, learningThreadFields, learningThreadPreferenceFields } from '../shared/adaptive-learn-storage-manifest'
import { learnActivityEventFields } from '../shared/learn-adaptive-events'
import { adaptiveRoutingAnalysisPlanValidator } from '../shared/learn-adaptive-experiment'
import { learnAssistancePolicyVersionValidator } from '../shared/learn-v2-assistance'
import { masteryStateValidator, masteryTransitionReasonValidator } from '../shared/learn-v2-mastery'
import { masteryPriorInstructionPinValidator, masteryRemedialCauseValidator, masteryTransitionV2RecordValidator } from '../shared/learn-v2-mastery-v2'
import { learnEarnedObligationFields, learnProtectedWorkLinkFields, learnReadinessSnapshotFields, learnReadinessSnapshotSourceFields, learnRevisionHandoffReceiptFields, learnVoidReplacementGuardFields } from '../shared/learn-v2-progression-storage-manifest'
import {
  learnAssessmentEligibilityValidator,
  learnClaimEvidenceGroupValidator,
  learnClaimProvenanceTierValidator,
  learnFollowUpReasonValidator,
  learnFormativeStageStateValidator,
  learnLearnerBriefDependencyFields,
  learnLearnerBriefSnapshotFields,
  learnRetrievalStatusValidator,
  learnSessionContentVerificationReceiptValidator,
  learnSurfaceCaseRoleValidator,
  learnSurfaceReleaseBoundaryValidator,
  learnSurfaceRoleValidator,
  learnTeachingAvailabilityValidator,
  learnTeachingPurposeValidator,
} from '../shared/learn-v2-teaching-storage-manifest'
import { learnWorkloadTreatmentValidator } from '../shared/learn-v2-scheduling'
import {
  learnConceptCapabilityFields,
  learnConceptDependencyFields,
  learnConceptFields,
  learnConceptMappingEventFields,
  learnConceptMappingFields,
  learnConceptObservationLinkFields,
  learnConceptRevisionFields,
} from '../shared/learn-concept-identity'
import {
  learnReviewClockEngineValidator,
  learnReviewClockEventFields,
  learnReviewClockFields,
  learnReviewClockPolicyFields,
} from '../shared/learn-review-clock'
import {
  learnMasteryLadderAuditSlotFields,
  learnMasteryLadderDecisionFields,
  learnMasteryLadderDependencyFields,
  learnMasteryLadderRecordFields,
  learnV2AssessmentContractV2Validator,
} from '../shared/learn-v2-mastery-ladder'
import {
  learnLearnerModelEventFields,
  learnLearnerModelPreferenceFields,
  learnLearnerModelProjectionFields,
  learnLearnerModelStateFields,
} from '../shared/learn-v2-learner-model'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../shared/learn-m2-capabilities'
import {
  m2ProgressionDepthValidator,
  m2ProgressionStatusValidator,
} from '../shared/learn-m2-expanding-maps'
import {
  m2DailyEnergyModeValidator,
  m2DailyWindowValidator,
  m2HintTierValidator,
  m2MisconceptionStatusValidator,
  m2ResumePhaseValidator,
  m2SessionPhaseValidator,
  m2SubjectLifecycleValidator,
  m2SubjectPriorityValidator,
  m2TimerStateValidator,
} from '../shared/learn-m2-timetable'
import {
  m2DisclosedHintTierValidator,
  m2HintTierCodeValidator,
  m2ProvenanceTierValidator,
  m2T2TeachingUseValidator,
  m2TutorActionValidator,
} from '../shared/learn-m2-tutor'
import { QUIZ_RUBRIC_GRADE_VERSION, quizGradingCriterionValidator, quizCriterionResultValidator, quizGradeSourceValidator } from '../shared/quiz-grading'

const teachingExecutionRefField = v.optional(v.object({
  version: v.literal('learn-v2.teaching-execution.v1'),
  kind: v.literal('treatment'),
  epochId: v.string(),
  digest: v.string(),
}))

const legacyMasteryAttemptFields = { userId: v.string(), pilotScoped: v.optional(v.literal(true)), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.id('learnObjectives'), studySessionId: v.optional(v.id('studySessions')), sessionContentId: v.optional(v.id('sessionContent')), studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')), kind: v.optional(v.union(v.literal('calibration'), v.literal('independent_application'), v.literal('retained_transfer'))), activityContractVersion: v.optional(v.string()), providerVersion: v.optional(v.string()), attemptedAt: v.number(), attemptLocalDate: v.optional(v.string()), attemptTimezone: v.optional(v.string()), idempotencyKey: v.string(), requestFingerprint: v.optional(v.string()), serverScorePercent: v.optional(v.number()), response: v.optional(v.string()), criterionResultsJson: v.optional(v.string()), misconceptionTagsJson: v.optional(v.string()), feedbackTemplateVersion: v.optional(v.literal('learn-adaptive.feedback-templates.v1')), misconceptionTaxonomyVersion: v.optional(v.literal('learn-adaptive.misconception-taxonomy.v1')), feedbackProjectionJson: v.optional(v.string()), usedHint: v.optional(v.boolean()), usedReveal: v.optional(v.boolean()), confidence: v.optional(v.number()), rubricVersion: v.optional(v.string()), rubricSnapshot: v.optional(v.string()), scorerVersion: v.optional(v.string()), scorerEpoch: v.optional(v.string()), scorerModel: v.optional(v.string()), scorerGuardModel: v.optional(v.string()), guardResponseId: v.optional(v.string()), scorerTieBreakerModel: v.optional(v.string()), tieBreakerResponseId: v.optional(v.string()), allEssentialCriteriaMet: v.optional(v.boolean()), verifierVersionsJson: v.optional(v.string()), sourceSnapshotIdsJson: v.optional(v.string()), contentRevisionPinsJson: v.optional(v.string()), sessionRevision: v.optional(v.number()), contentRevision: v.optional(v.number()), planRevision: v.optional(v.number()), planRecordRevision: v.optional(v.number()), blueprintRecordRevision: v.optional(v.number()), masteryStateBefore: v.optional(masteryStateValidator), masteryStateAfter: v.optional(masteryStateValidator), masteryTransitionReason: v.optional(masteryTransitionReasonValidator), masteryTransitionVersion: v.optional(v.literal('learn-v2.mastery-transition.v1')), masteryTransitionV2: v.optional(masteryTransitionV2RecordValidator), masteryRecordRevision: v.optional(v.number()), remedialCause: v.optional(masteryRemedialCauseValidator), priorInstructionPin: v.optional(masteryPriorInstructionPinValidator), assistancePolicyVersion: v.optional(learnAssistancePolicyVersionValidator), result: v.optional(v.string()), teachingExecutionRef: teachingExecutionRefField }

const studySessionFields = { ...measurementStorage.optionalAssessmentReferenceFields, userId: v.string(), pilotScoped: v.optional(v.literal(true)), workPlanPinId: v.optional(v.id('learnPlanWorkPins')), studyPlanRevisionId: v.id('studyPlanRevisions'), carriedPlanRevisionId: v.optional(v.id('studyPlanRevisions')), canvasColdCheckId: v.optional(v.id('learnAssessmentOpportunities')), primaryObjectiveId: v.id('learnObjectives'), placementId: v.optional(v.string()), status: v.union(v.literal('planned'), v.literal('ready'), v.literal('in_progress'), v.literal('completed'), v.literal('missed'), v.literal('cancelled'), v.literal('blocked'), v.literal('generation_failed'), v.literal('needs_reschedule')), revision: v.number(), scheduledStartAt: v.number(), scheduledEndAt: v.optional(v.number()), timezone: v.optional(v.string()), offsetMinutes: v.optional(v.number()), placementKind: v.optional(v.union(v.literal('learning'), v.literal('review'), v.literal('retained_review'))), schedulingPriority: v.optional(v.string()), schedulerVersion: v.optional(v.string()), effectiveDurationMinutes: v.optional(v.number()), originalEstimatedMinutes: v.optional(v.number()), workloadTreatment: v.optional(learnWorkloadTreatmentValidator), workloadProofAttemptId: v.optional(v.id('masteryAttempts')), workloadExpiresAt: v.optional(v.number()), readinessSnapshotId: v.optional(v.id('learnReadinessSnapshots')), teachingPurpose: v.optional(learnTeachingPurposeValidator), followUpReason: v.optional(learnFollowUpReasonValidator), basisAttemptId: v.optional(v.id('masteryAttempts')), activeBriefSnapshotId: v.optional(v.id('learnLearnerBriefSnapshots')), formativeStageState: v.optional(learnFormativeStageStateValidator), startedSessionContentId: v.optional(v.id('sessionContent')), startedSessionContentRevision: v.optional(v.number()), substantiveHintUsedAt: v.optional(v.number()), answerRevealedAt: v.optional(v.number()), assistanceRevision: v.optional(v.number()), missedAt: v.optional(v.number()), auditReasonCode: v.optional(v.string()) }

export default defineSchema({
  users: defineTable({
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    audioOverviewQuota: v.optional(v.object({
      date: v.string(),
      count: v.number(),
    })),
    audioOverviewInterjectionQuota: v.optional(v.object({
      date: v.string(),
      count: v.number(),
    })),
    learnV2Entitlement: v.optional(v.object({
      enabled: v.boolean(),
      updatedAt: v.number(),
    })),
    learnAdaptiveExperienceEntitlement: v.optional(v.object({
      enabled: v.boolean(),
      updatedAt: v.number(),
    })),
    learnTodayCheckSurfaceVersion: v.optional(v.string()),
    hasPilotCanvasChecks: v.optional(v.literal(true)),
    hasPilotAuthority: v.optional(v.literal(true)),
    pilotLearningVoidId: v.optional(v.id('learningVoids')),
    hasRetiringPilot: v.optional(v.literal(true)),
    hasPilotProofs: v.optional(v.literal(true)),
    hasPilotStimulusHistory: v.optional(v.literal(true)),
    hasPilotContentIds: v.optional(v.literal(true)),
    hasProgressionRecords: v.optional(v.literal(true)),
    hasTeachingBriefRecords: v.optional(v.literal(true)),
    hasConceptRecords: v.optional(v.boolean()),
    hasReviewClockRecords: v.optional(v.boolean()),
    hasMasteryLadderRecords: v.optional(v.boolean()),
    hasLearnerModelRecords: v.optional(v.boolean()),
    hasPhaseGSearchRecords: v.optional(v.boolean()),
    hasPhaseGFolderlessRecords: v.optional(v.boolean()),
    hasM2DailyLoopRecords: v.optional(v.boolean()),
    hasM3HarnessRecords: v.optional(v.boolean()),
    hasM3BillingRecords: v.optional(v.boolean()),
    hasLearnM4MultimodalRecords: v.optional(v.boolean()),
    hasLearnM4PhaseFRecords: v.optional(v.boolean()),
    hasM5CapstoneRecords: v.optional(v.boolean()),
    hasM5CreatorTrackRecords: v.optional(v.boolean()),
    phaseGDownstreamAuditPending: v.optional(v.literal(true)),
    hasTodayAdmissions: v.optional(v.literal(true)),
    activeTodayAdmissions: v.optional(v.array(v.object({
      opportunityId: v.id('learnAssessmentOpportunities'), studySessionId: v.id('studySessions'),
      canvasThreadId: v.optional(v.id('learningThreads')), openAt: v.number(), closeAt: v.number(),
    }))),
    learnTeachingMembership: v.optional(v.object({
      version: v.literal('learn-v2.teaching-membership.v1'),
      arm: v.union(v.literal('baseline'), v.literal('treatment')),
      epochId: v.string(),
      digest: v.string(),
      boundAt: v.number(),
    })),
  }).index('by_tokenIdentifier', ['tokenIdentifier'])
    .index('by_tokenIdentifier_and_hasTodayAdmissions', ['tokenIdentifier', 'hasTodayAdmissions'])
    .index('by_phaseGDownstreamAuditPending', ['phaseGDownstreamAuditPending']),

  learnPilotFolderTombstones: defineTable({
    folderId: v.id('folders'),
    userId: v.optional(v.string()),
    learningVoidId: v.optional(v.id('learningVoids')),
    objectiveId: v.optional(v.id('learnObjectives')),
    creationKey: v.optional(v.string()),
    provisionedOnly: v.optional(v.literal(true)),
    evidenceWithdrawnAt: v.optional(v.number()),
    noveltyVerificationDeadline: v.optional(v.number()),
    evidenceWithdrawal: v.optional(v.object({
      cursor: v.union(v.string(), v.null()),
      updatedAt: v.number(),
    })),
    retirement: v.optional(v.object({
      phase: v.union(v.literal('discover'), v.literal('delete'), v.literal('verify'), v.literal('finish')),
      table: v.number(),
      cursor: v.union(v.string(), v.null()),
      found: v.boolean(),
      memberAfter: v.optional(v.string()),
    })),
    retirementUpdatedAt: v.optional(v.number()),
  }).index('by_folderId', ['folderId'])
    .index('by_learningVoidId', ['learningVoidId'])
    .index('by_userId_and_creationKey', ['userId', 'creationKey'])
    .index('by_userId_and_provisionedOnly', ['userId', 'provisionedOnly'])
    .index('by_evidenceWithdrawal_updatedAt', ['evidenceWithdrawal.updatedAt'])
    .index('by_retirementUpdatedAt', ['retirementUpdatedAt']),

  learnPilotRetirementRows: defineTable({
    markerId: v.id('learnPilotFolderTombstones'),
    table: v.string(),
    rowId: v.string(),
    deleted: v.boolean(),
    cursor: v.optional(v.string()),
  }).index('by_markerId_and_rowId', ['markerId', 'rowId'])
    .index('by_markerId_and_table_and_rowId', ['markerId', 'table', 'rowId'])
    .index('by_markerId_and_deleted', ['markerId', 'deleted'])
    .index('by_table', ['table'])
    .index('by_rowId', ['rowId']),

  learnPilotInventoryFrontiers: defineTable({
    markerId: v.id('learnPilotFolderTombstones'), walkId: v.string(), depth: v.number(),
    targetKey: v.optional(v.string()), previousId: v.optional(v.id('learnPilotInventoryFrontiers')),
    ancestorFilter: v.optional(v.bytes()), expiresAt: v.optional(v.number()), data: v.string(),
  }).index('by_markerId_and_walkId_and_depth', ['markerId', 'walkId', 'depth'])
    .index('by_markerId_and_walkId_and_targetKey', ['markerId', 'walkId', 'targetKey']),

  learnPilotInventoryWalkOwners: defineTable({
    userId: v.string(), markerId: v.id('learnPilotFolderTombstones'), walkId: v.string(),
  }).index('by_userId', ['userId']).index('by_markerId_and_walkId_and_userId', ['markerId', 'walkId', 'userId']),

  learnPilotContentIds: defineTable({
    userId: v.string(),
    rowId: v.string(),
  }).index('by_rowId', ['rowId'])
    .index('by_userId_and_rowId', ['userId', 'rowId'])
    .index('by_userId', ['userId']),

  learnPilotAccessLosses: defineTable({
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    entitlement: v.union(v.literal('learn_v2'), v.literal('canvas')),
    revokedAt: v.number(),
    restoredAt: v.optional(v.number()),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_entitlement_and_revokedAt', ['userId', 'learningVoidId', 'entitlement', 'revokedAt']),

  learnPilotCanvasManifestEvents: defineTable({
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    effectiveAt: v.number(),
    authority: v.union(v.null(), v.object({ version: v.string(), startsAt: v.number(), endsAt: v.number(), models: v.array(v.string()) })),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_effectiveAt', ['userId', 'learningVoidId', 'effectiveAt']),

  learnPilotStimulusExposures: defineTable({
    userId: v.string(),
    stimulusHash: v.string(),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_stimulusHash', ['userId', 'stimulusHash']),

  folders: defineTable({
    userId: v.string(),
    pilotSpaceId: v.optional(v.id('learningVoids')),
    name: v.string(),
    parentId: v.optional(v.id('folders')),
    documentCount: v.number(),
    updatedAt: v.optional(v.number()),
    description: v.optional(v.string()),
    color: v.optional(v.string()),
    icon: v.optional(v.string()),
    preferredMainPane: v.optional(v.union(v.literal('chat'), v.literal('podcast'))),
    referenceScope: v.optional(v.object({
      folderIds: v.optional(v.array(v.id('folders'))),
      fileIds: v.optional(v.array(v.id('documents'))),
    })),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_parentId', ['userId', 'parentId'])
    .index('by_userId_and_parentId_and_pilotSpaceId', ['userId', 'parentId', 'pilotSpaceId'])
    .index('by_userId_and_pilotSpaceId', ['userId', 'pilotSpaceId']),

  documents: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    filename: v.string(),
    fileId: v.optional(v.id('_storage')),
    status: v.union(v.literal('processing'), v.literal('indexing'), v.literal('success'), v.literal('failed')),
    fileSize: v.number(),
    failureReason: v.optional(v.string()),
    indexJobId: v.optional(v.string()),
    r2Key: v.optional(v.string()),
    sourceType: v.optional(v.union(v.literal('file'), v.literal('website'), v.literal('youtube'))),
    sourceUrl: v.optional(v.string()),
    mimeType: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    sourceRevision: v.optional(v.string()),
    taskId: v.optional(v.id('tasks')),
    hasTodayAuthorities: v.optional(v.literal(true)),
    indexingStartedAt: v.optional(v.number()),
  })
    .index('by_userId', ['userId'])
    .index('by_folderId', ['folderId'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId_and_folderId_and_status', ['userId', 'folderId', 'status'])
    .index('by_status', ['status']),

  conversations: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    title: v.string(),
    archivedAt: v.optional(v.number()),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_pilotScoped', ['userId', 'pilotScoped'])
    .index('by_userId_and_folderId', ['userId', 'folderId']),

  audioOverviewRooms: defineTable({
    userId: v.string(),
    folderId: v.id('folders'),
    conversationId: v.optional(v.id('conversations')),
    legacyImport: v.optional(v.boolean()),
    title: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId_and_conversationId', ['userId', 'conversationId']),

  messages: defineTable({
    helpScope: v.optional(v.object(messageHelpScope)),
    conversationId: v.id('conversations'),
    userId: v.string(),
    role: v.union(v.literal('user'), v.literal('assistant')),
    content: v.string(),
    sources: v.optional(
      v.array(
        v.object({
          content: v.string(),
          score: v.number(),
          filename: v.string(),
        }),
      ),
    ),
    model: v.optional(v.string()),
    interjectionContext: v.optional(v.object({
      overviewId: v.id('audioOverviews'),
      turnIndex: v.number(),
      timeMs: v.number(),
      quotedText: v.string(),
      sourceFilename: v.optional(v.string()),
      interjectionId: v.optional(v.id('audioOverviewInterjections')),
    })),
  })
    .index('by_conversationId', ['conversationId'])
    .index('by_userId', ['userId']),

  quizzes: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    title: v.string(),
    status: v.union(v.literal('generating'), v.literal('ready'), v.literal('failed')),
    failureReason: v.optional(v.string()),
    model: v.optional(v.string()),
    score: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    description: v.optional(v.string()),
    creationMethod: v.optional(v.union(v.literal('manual'), v.literal('auto_generated'))),
    difficulty: v.optional(v.string()),
    language: v.optional(v.string()),
    questionCount: v.optional(v.number()),
    latestAttemptStatus: v.optional(v.union(v.literal('in_progress'), v.literal('completed'), v.literal('abandoned'))),
    courseScoped: v.optional(v.boolean()),
    courseId: v.optional(v.id('courses')),
    deletedAt: v.optional(v.number()),
  })
    .index('by_userId', ['userId'])
    .index('by_folderId', ['folderId'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId_and_folderId_and_courseScoped_and_deletedAt', ['userId', 'folderId', 'courseScoped', 'deletedAt']),

  quizQuestions: defineTable({
    quizId: v.id('quizzes'),
    userId: v.string(),
    order: v.number(),
    question: v.string(),
    type: v.union(
      v.literal('multiple-choice'),
      v.literal('free-response'),
      v.literal('true_false'),
      v.literal('fill_in_the_blank'),
    ),
    options: v.optional(v.array(v.string())),
    correctAnswer: v.string(),
    gradingCriteria: v.optional(v.array(quizGradingCriterionValidator)),
    explanation: v.optional(v.string()),
    sourceDocumentId: v.optional(v.id('documents')),
    sourceChunkContent: v.optional(v.string()),
    sourceFilename: v.optional(v.string()),
    flagged: v.optional(v.boolean()),
    correctedAnswer: v.optional(v.string()),
    correctedExplanation: v.optional(v.string()),
    flaggedAt: v.optional(v.number()),
  })
    .index('by_quizId', ['quizId'])
    .index('by_userId', ['userId']),

  flashcardSets: defineTable({
    userId: v.string(),
    folderId: v.id('folders'),
    title: v.string(),
    status: v.union(v.literal('generating'), v.literal('ready'), v.literal('failed')),
    failureReason: v.optional(v.string()),
    model: v.optional(v.string()),
    cardCount: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_folderId', ['folderId'])
    .index('by_userId_and_folderId', ['userId', 'folderId']),

  flashcards: defineTable({
    setId: v.id('flashcardSets'),
    userId: v.string(),
    order: v.number(),
    front: v.string(),
    back: v.string(),
    sourceDocumentId: v.optional(v.id('documents')),
    sourceChunkContent: v.string(),
    sourceFilename: v.string(),
  })
    .index('by_setId', ['setId'])
    .index('by_userId', ['userId']),

  flashcardRooms: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    title: v.string(),
    updatedAt: v.number(),
    cardCount: v.optional(v.number()),
    currentCardCount: v.optional(v.number()),
    activeVersionId: v.optional(v.id('flashcardRoomVersions')),
    migratedFromSetId: v.optional(v.id('flashcardSets')),
    legacySetId: v.optional(v.id('flashcardSets')),
    legacyCreatedAt: v.optional(v.number()),
    courseScoped: v.optional(v.boolean()),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_migratedFromSetId', ['migratedFromSetId']),

  flashcardRoomCards: defineTable({
    roomId: v.id('flashcardRooms'),
    userId: v.string(),
    displayOrder: v.number(),
    term: v.string(),
    definition: v.string(),
    metadata: v.optional(
      v.object({
        source: v.optional(
          v.object({
            documentId: v.optional(v.id('documents')),
            filename: v.string(),
            chunkContent: v.string(),
          }),
        ),
        model: v.optional(v.string()),
        origin: v.optional(v.string()),
      }),
    ),
    sourceDocumentId: v.optional(v.id('documents')),
    sourceChunkContent: v.optional(v.string()),
    sourceFilename: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
    flagged: v.optional(v.boolean()),
    correctedDefinition: v.optional(v.string()),
    flaggedAt: v.optional(v.number()),
  })
    .index('by_roomId', ['roomId'])
    .index('by_roomId_and_displayOrder', ['roomId', 'displayOrder'])
    .index('by_userId', ['userId']),

  flashcardRoomVersions: defineTable({
    roomId: v.id('flashcardRooms'),
    userId: v.string(),
    title: v.string(),
    origin: v.string(),
    prompt: v.optional(v.string()),
    requestedCardCount: v.optional(v.number()),
    cardCount: v.optional(v.number()),
    model: v.optional(v.string()),
    createdAt: v.optional(v.number()),
  })
    .index('by_roomId', ['roomId'])
    .index('by_userId', ['userId']),

  flashcardVersionCards: defineTable({
    versionId: v.id('flashcardRoomVersions'),
    roomId: v.id('flashcardRooms'),
    userId: v.string(),
    displayOrder: v.number(),
    term: v.string(),
    definition: v.string(),
    metadata: v.optional(
      v.object({
        source: v.optional(
          v.object({
            documentId: v.optional(v.id('documents')),
            filename: v.string(),
            chunkContent: v.string(),
          }),
        ),
        model: v.optional(v.string()),
        origin: v.optional(v.string()),
      }),
    ),
    sourceDocumentId: v.optional(v.id('documents')),
    sourceChunkContent: v.optional(v.string()),
    sourceFilename: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
  })
    .index('by_versionId', ['versionId'])
    .index('by_roomId', ['roomId'])
    .index('by_userId', ['userId']),

  quizAttempts: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    quizId: v.id('quizzes'),
    answers: v.optional(v.array(
      v.object({
        questionId: v.id('quizQuestions'),
        response: v.string(),
        isCorrect: v.boolean(),
      }),
    )),
    score: v.number(),
    total: v.number(),
    completedAt: v.optional(v.number()),
    status: v.optional(v.union(v.literal('in_progress'), v.literal('completed'), v.literal('abandoned'))),
    gradingStatus: v.optional(v.union(v.literal('grading'), v.literal('settled'))),
    gradingNeedsAttention: v.optional(v.boolean()),
    gradingQuestionIds: v.optional(v.array(v.id('quizQuestions'))),
    gradingAdmittedAt: v.optional(v.number()),
    gradingNotBefore: v.optional(v.number()),
    gradingWakeAt: v.optional(v.number()),
    settingsSnapshot: v.optional(v.object({
      shuffleQuestions: v.boolean(),
      showAllQuestions: v.boolean(),
      immediateFeedback: v.boolean(),
    })),
    currentQuestionIndex: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    questionOrder: v.optional(v.array(v.id('quizQuestions'))),
  })
    .index('by_userId', ['userId'])
    .index('by_quizId', ['quizId'])
    .index('by_userId_and_quizId', ['userId', 'quizId'])
    .index('by_quizId_and_status', ['quizId', 'status'])
    .index('by_quizId_and_status_and_completedAt', ['quizId', 'status', 'completedAt']),

  attemptAnswers: defineTable({
    attemptId: v.id('quizAttempts'),
    questionId: v.id('quizQuestions'),
    userAnswer: v.string(),
    isCorrect: v.boolean(),
    feedback: v.optional(v.string()),
    answeredAt: v.number(),
  })
    .index('by_attemptId', ['attemptId'])
    .index('by_attemptId_and_questionId', ['attemptId', 'questionId'])
    .index('by_questionId', ['questionId']),

  quizAnswerAssessments: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    attemptId: v.id('quizAttempts'),
    attemptAnswerId: v.id('attemptAnswers'),
    questionId: v.id('quizQuestions'),
    kind: v.literal('quiz.free_response_assessment.v1'),
    contractVersion: v.optional(v.string()),
    snapshotVersion: v.optional(v.string()),
    languageSnapshot: v.optional(v.string()),
    inputDigest: v.optional(v.string()),
    claimId: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    leaseExpiresAt: v.optional(v.number()),
    dispatchedAt: v.optional(v.number()),
    attemptCount: v.optional(v.number()),
    manualRetryCount: v.optional(v.number()),
    manualRetryPending: v.optional(v.boolean()),
    nextAttemptAt: v.optional(v.number()),
    status: v.union(v.literal('pending'), v.literal('available'), v.literal('unavailable')),
    questionSnapshot: v.object({
      scopeVersion: v.optional(v.literal('quiz.source-scope.v1')),
      sourceDocumentId: v.optional(v.id('documents')),
      question: v.string(),
      questionType: v.union(v.literal('free-response'), v.literal('fill_in_the_blank')),
      expectedAnswer: v.string(),
      evidenceExcerpt: v.string(),
      sourceFilename: v.optional(v.string()),
      explanation: v.optional(v.string()),
    }),
    learnerAnswerSnapshot: v.string(),
    deterministicIsCorrect: v.boolean(),
    rubricVersion: v.union(v.literal('quiz.free_response_assessment.v1'), v.literal(QUIZ_RUBRIC_GRADE_VERSION)),
    rubricSnapshot: v.array(v.object({ label: v.string(), description: v.string() })),
    criteriaSnapshot: v.optional(v.array(quizGradingCriterionValidator)),
    criterionResults: v.optional(v.array(quizCriterionResultValidator)),
    credit: v.optional(v.number()),
    gradeSource: v.optional(quizGradeSourceValidator),
    feedback: v.optional(v.string()),
    selfAssessedAt: v.optional(v.number()),
    label: v.optional(v.union(
      v.literal('fully_correct'),
      v.literal('partially_correct'),
      v.literal('incorrect'),
      v.literal('uncertain'),
    )),
    confidence: v.optional(v.number()),
    probabilities: v.optional(v.object({
      fullyCorrect: v.number(),
      partiallyCorrect: v.number(),
      incorrect: v.number(),
      uncertain: v.number(),
    })),
    provider: v.optional(v.string()),
    modelRevision: v.optional(v.string()),
    shadowStatus: v.optional(v.union(v.literal('available'), v.literal('unavailable'))),
    shadowInputDigest: v.optional(v.string()),
    shadowClaimId: v.optional(v.string()),
    shadowClaimedAt: v.optional(v.number()),
    shadowLeaseExpiresAt: v.optional(v.number()),
    shadowEvaluatedAt: v.optional(v.number()),
    shadowProvider: v.optional(v.string()),
    shadowModelRevision: v.optional(v.string()),
    shadowLabel: v.optional(v.union(
      v.literal('fully_correct'),
      v.literal('partially_correct'),
      v.literal('incorrect'),
      v.literal('uncertain'),
    )),
    shadowConfidence: v.optional(v.number()),
    shadowReviewRequired: v.optional(v.boolean()),
    shadowProbabilities: v.optional(v.object({
      fullyCorrect: v.number(),
      partiallyCorrect: v.number(),
      incorrect: v.number(),
      uncertain: v.number(),
    })),
    shadowUnavailableReason: v.optional(v.string()),
    unavailableReason: v.optional(v.union(
      v.literal('disabled'),
      v.literal('unconfigured'),
      v.literal('timeout'),
      v.literal('unavailable'),
      v.literal('malformed'),
      v.literal('over_budget'),
      v.literal('unsupported_language'),
      v.literal('unknown_language'),
      v.literal('missing_evidence'),
      v.literal('oversized_evidence'),
    )),
    retryable: v.optional(v.boolean()),
    requestedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_attemptId', ['attemptId'])
    .index('by_attemptAnswerId', ['attemptAnswerId'])
    .index('by_attemptId_and_rubricVersion_and_status', ['attemptId', 'rubricVersion', 'status'])
    .index('by_userId_and_attemptId', ['userId', 'attemptId'])
    .index('by_user_attempt_status_shadow_deterministic', ['userId', 'attemptId', 'status', 'shadowStatus', 'deterministicIsCorrect'])
    .index('by_userId_and_attemptId_and_status_and_nextAttemptAt', ['userId', 'attemptId', 'status', 'nextAttemptAt']),

  tasks: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.optional(v.id('folders')),
    type: v.string(),
    status: v.string(),
    title: v.string(),
    progress: v.optional(v.string()),
    metadata: v.optional(v.any()),
    result: v.optional(v.any()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    audioOverviewRequest: v.optional(v.object({
      roomId: v.optional(v.id('audioOverviewRooms')),
      scope: v.union(
        v.object({ mode: v.literal('folder') }),
        v.object({
          mode: v.literal('explicit'),
          documentIds: v.array(v.id('documents')),
        }),
      ),
      documents: v.array(v.object({
        documentId: v.id('documents'),
        folderId: v.id('folders'),
        filename: v.string(),
        r2Key: v.optional(v.string()),
        fileSize: v.optional(v.number()),
        mimeType: v.optional(v.string()),
        contentHash: v.optional(v.string()),
        sourceRevision: v.optional(v.string()),
      })),
      preferences: v.object({
        lengthMinutes: v.union(v.literal(5), v.literal(10), v.literal(20)),
        complexity: v.union(v.literal('beginner'), v.literal('expert')),
      }),
      voiceProfile: v.object({
        hostA: v.union(
          v.literal('asteria'), v.literal('luna'), v.literal('stella'),
          v.literal('athena'), v.literal('hera'), v.literal('orion'),
          v.literal('arcas'), v.literal('perseus'), v.literal('angus'),
          v.literal('orpheus'), v.literal('helios'), v.literal('zeus'),
        ),
        hostB: v.union(
          v.literal('asteria'), v.literal('luna'), v.literal('stella'),
          v.literal('athena'), v.literal('hera'), v.literal('orion'),
          v.literal('arcas'), v.literal('perseus'), v.literal('angus'),
          v.literal('orpheus'), v.literal('helios'), v.literal('zeus'),
        ),
      }),
      hostNames: v.optional(v.object({
        hostA: v.string(),
        hostB: v.string(),
      })),
      model: v.optional(v.string()),
      quotaDate: v.string(),
    })),
  })
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_type_and_status', ['userId', 'type', 'status'])
    .index('by_folderId', ['folderId'])
    .index('by_status', ['status'])
    .index('by_completedAt', ['completedAt']),

  audioOverviewJobs: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    taskId: v.id('tasks'),
    folderId: v.id('folders'),
    roomId: v.optional(v.id('audioOverviewRooms')),
    idempotencyKey: v.string(),
    capabilityHash: v.string(),
    status: v.union(
      v.literal('accepted'),
      v.literal('running'),
      v.literal('completed'),
      v.literal('failed'),
      v.literal('cancelled'),
    ),
    stage: v.union(
      v.literal('accepted'),
      v.literal('preparing'),
      v.literal('synthesizing'),
      v.literal('finalizing'),
      v.literal('complete'),
      v.literal('failed'),
      v.literal('cancelled'),
    ),
    title: v.optional(v.string()),
    model: v.optional(v.string()),
    ttsEngine: v.optional(v.union(v.literal('aura-1'), v.literal('dia'))),
    sourceDocumentIds: v.optional(v.array(v.id('documents'))),
    scriptAttemptId: v.optional(v.string()),
    scriptAttemptStartedAt: v.optional(v.number()),
    scriptAttemptsStarted: v.optional(v.number()),
    totalTurns: v.optional(v.number()),
    completedTurns: v.number(),
    budgetReservedMicrousd: v.optional(v.number()),
    budgetDebitedMicrousd: v.optional(v.number()),
    budgetDebitKeys: v.optional(v.array(v.string())),
    estimatedCostMicrousd: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_status_and_updatedAt', ['status', 'updatedAt']),

  audioOverviewSourceManifests: defineTable({
    jobId: v.id('audioOverviewJobs'),
    taskId: v.id('tasks'),
    userId: v.string(),
    folderId: v.id('folders'),
    schemaVersion: v.literal(2),
    revision: v.string(),
    contentHash: v.string(),
    planFingerprint: v.string(),
    entryCount: v.number(),
    frozenAt: v.number(),
  })
    .index('by_jobId', ['jobId'])
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId']),

  audioOverviewSourceManifestEntries: defineTable({
    manifestId: v.id('audioOverviewSourceManifests'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    sourceId: v.string(),
    documentId: v.id('documents'),
    revision: v.string(),
    contentHash: v.string(),
    displayReference: v.string(),
    objectKey: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_manifestId_and_order', ['manifestId', 'order'])
    .index('by_jobId', ['jobId'])
    .index('by_documentId', ['documentId'])
    .index('by_userId', ['userId']),

  audioOverviewOutlines: defineTable({
    jobId: v.id('audioOverviewJobs'),
    taskId: v.id('tasks'),
    userId: v.string(),
    narrativeArc: v.string(),
    learningObjectiveCount: v.number(),
    createdAt: v.number(),
  })
    .index('by_jobId', ['jobId'])
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId']),

  audioOverviewLearningObjectives: defineTable({
    outlineId: v.id('audioOverviewOutlines'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    text: v.string(),
    createdAt: v.number(),
  })
    .index('by_outlineId_and_order', ['outlineId', 'order'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewOutlineSources: defineTable({
    outlineId: v.id('audioOverviewOutlines'),
    manifestEntryId: v.id('audioOverviewSourceManifestEntries'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    createdAt: v.number(),
  })
    .index('by_outlineId_and_order', ['outlineId', 'order'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewClaimLedgers: defineTable({
    jobId: v.id('audioOverviewJobs'),
    taskId: v.id('tasks'),
    userId: v.string(),
    claimCount: v.number(),
    supportedClaimCount: v.number(),
    createdAt: v.number(),
  })
    .index('by_jobId', ['jobId'])
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId']),

  audioOverviewClaims: defineTable({
    ledgerId: v.id('audioOverviewClaimLedgers'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    claimId: v.string(),
    text: v.string(),
    status: v.union(v.literal('supported'), v.literal('unsupported')),
    verificationVersion: v.optional(v.literal('claim-entailment.v1')),
    verificationModel: v.optional(v.string()),
    entailmentDecision: v.optional(v.literal('entailed')),
    entailmentReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_ledgerId_and_order', ['ledgerId', 'order'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewClaimSources: defineTable({
    ledgerId: v.id('audioOverviewClaimLedgers'),
    claimRecordId: v.id('audioOverviewClaims'),
    manifestEntryId: v.id('audioOverviewSourceManifestEntries'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    createdAt: v.number(),
  })
    .index('by_claimRecordId_and_manifestEntryId', ['claimRecordId', 'manifestEntryId'])
    .index('by_ledgerId', ['ledgerId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewEpisodes: defineTable({
    jobId: v.id('audioOverviewJobs'),
    taskId: v.id('tasks'),
    userId: v.string(),
    folderId: v.id('folders'),
    roomId: v.optional(v.id('audioOverviewRooms')),
    sourceManifestId: v.id('audioOverviewSourceManifests'),
    outlineId: v.id('audioOverviewOutlines'),
    claimLedgerId: v.id('audioOverviewClaimLedgers'),
    schemaVersion: v.literal(2),
    title: v.string(),
    model: v.string(),
    audioProfileId: v.string(),
    audioProfileVersion: v.string(),
    renderer: v.string(),
    hostAVoice: v.string(),
    hostBVoice: v.string(),
    hostAName: v.optional(v.string()),
    hostBName: v.optional(v.string()),
    requestedLengthMinutes: v.union(v.literal(5), v.literal(10), v.literal(20)),
    complexity: v.union(v.literal('beginner'), v.literal('expert')),
    status: v.union(
      v.literal('planning'),
      v.literal('rendering'),
      v.literal('ready'),
      v.literal('failed'),
      v.literal('deleting'),
    ),
    sceneCount: v.number(),
    utteranceCount: v.number(),
    totalDurationMs: v.optional(v.number()),
    finalArtifactId: v.optional(v.id('audioOverviewAudioArtifacts')),
    alignmentId: v.optional(v.id('audioOverviewAlignments')),
    compatibilityOverviewId: v.optional(v.id('audioOverviews')),
    failureReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    publishedAt: v.optional(v.number()),
  })
    .index('by_jobId', ['jobId'])
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId_and_roomId', ['userId', 'roomId']),

  audioOverviewScenes: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    title: v.string(),
    narrativePurpose: v.string(),
    targetDurationMs: v.number(),
    status: v.union(
      v.literal('pending'),
      v.literal('rendering'),
      v.literal('ready'),
      v.literal('failed'),
    ),
    currentAttempt: v.number(),
    durationMs: v.optional(v.number()),
    audioArtifactId: v.optional(v.id('audioOverviewAudioArtifacts')),
    updatedAt: v.number(),
  })
    .index('by_episodeId_and_order', ['episodeId', 'order'])
    .index('by_jobId_and_order', ['jobId', 'order'])
    .index('by_userId', ['userId']),

  audioOverviewUtterances: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    sceneId: v.id('audioOverviewScenes'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    order: v.number(),
    sceneOrder: v.number(),
    speaker: v.union(v.literal('host_a'), v.literal('host_b')),
    text: v.string(),
    emotionalIntent: v.string(),
    deliveryIntent: v.string(),
    pauseAfterMs: v.optional(v.number()),
    verificationUtteranceId: v.optional(v.string()),
    verificationVersion: v.optional(v.literal('claim-entailment.v1')),
    verificationModel: v.optional(v.string()),
    entailmentDecision: v.optional(v.literal('entailed')),
    entailmentReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_episodeId_and_order', ['episodeId', 'order'])
    .index('by_sceneId_and_sceneOrder', ['sceneId', 'sceneOrder'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewUtteranceSources: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    utteranceId: v.id('audioOverviewUtterances'),
    manifestEntryId: v.id('audioOverviewSourceManifestEntries'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    createdAt: v.number(),
  })
    .index('by_utteranceId_and_manifestEntryId', ['utteranceId', 'manifestEntryId'])
    .index('by_episodeId', ['episodeId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewUtteranceClaims: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    utteranceId: v.id('audioOverviewUtterances'),
    claimRecordId: v.id('audioOverviewClaims'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    createdAt: v.number(),
  })
    .index('by_utteranceId_and_claimRecordId', ['utteranceId', 'claimRecordId'])
    .index('by_episodeId', ['episodeId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewAudioArtifacts: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    sceneId: v.optional(v.id('audioOverviewScenes')),
    interjectionId: v.optional(v.id('audioOverviewInterjectionsV2')),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    kind: v.union(v.literal('scene'), v.literal('final'), v.literal('interjection')),
    status: v.union(
      v.literal('staged'),
      v.literal('rejected'),
      v.literal('published'),
      v.literal('deleting'),
      v.literal('deleted'),
    ),
    storageProvider: v.literal('r2'),
    objectKey: v.string(),
    etag: v.optional(v.string()),
    checksumSha256: v.string(),
    byteLength: v.number(),
    contentType: v.string(),
    container: v.union(v.literal('pcm'), v.literal('wav')),
    sampleRateHz: v.literal(24000),
    channelCount: v.literal(1),
    bitsPerSample: v.literal(16),
    durationMs: v.number(),
    rendererRequestId: v.optional(v.string()),
    createdAt: v.number(),
    publishedAt: v.optional(v.number()),
  })
    .index('by_episodeId_and_kind', ['episodeId', 'kind'])
    .index('by_sceneId', ['sceneId'])
    .index('by_interjectionId', ['interjectionId'])
    .index('by_jobId_and_objectKey', ['jobId', 'objectKey'])
    .index('by_userId', ['userId']),

  audioOverviewSceneQualityGates: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    sceneId: v.id('audioOverviewScenes'),
    artifactId: v.id('audioOverviewAudioArtifacts'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    attempt: v.number(),
    passed: v.boolean(),
    claimsSupported: v.boolean(),
    // These two booleans verify the immutable script/profile contract only.
    // Mono PCM + text-only ASR cannot truthfully prove acoustic voice count or
    // voice identity, so those release-level checks remain explicitly unmeasured.
    scriptedSpeakerPairValid: v.boolean(),
    audioProfileMatches: v.boolean(),
    speakerCountEvidence: v.literal('not_measured'),
    speakerConsistencyEvidence: v.literal('not_measured'),
    durationWithinTolerance: v.boolean(),
    silenceWithinTolerance: v.boolean(),
    clippingWithinTolerance: v.boolean(),
    truncationFree: v.boolean(),
    tempoWithinTolerance: v.boolean(),
    directionsNotSpoken: v.boolean(),
    transcriptDivergence: v.optional(v.number()),
    transcriptDivergenceThreshold: v.optional(v.number()),
    failureCode: v.optional(v.string()),
    failureMessage: v.optional(v.string()),
    evaluatedAt: v.number(),
  })
    .index('by_sceneId_and_attempt', ['sceneId', 'attempt'])
    .index('by_episodeId', ['episodeId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewAlignments: defineTable({
    episodeId: v.id('audioOverviewEpisodes'),
    artifactId: v.id('audioOverviewAudioArtifacts'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    status: v.union(v.literal('pending'), v.literal('ready'), v.literal('failed')),
    aligner: v.optional(v.string()),
    alignerVersion: v.optional(v.string()),
    segmentCount: v.number(),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_episodeId', ['episodeId'])
    .index('by_artifactId', ['artifactId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId_and_status', ['userId', 'status']),

  audioOverviewAlignmentSegments: defineTable({
    alignmentId: v.id('audioOverviewAlignments'),
    episodeId: v.id('audioOverviewEpisodes'),
    utteranceId: v.id('audioOverviewUtterances'),
    sceneId: v.id('audioOverviewScenes'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    wordIndex: v.number(),
    word: v.string(),
    startMs: v.number(),
    endMs: v.number(),
    confidence: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_alignmentId_and_utteranceId_and_wordIndex', ['alignmentId', 'utteranceId', 'wordIndex'])
    .index('by_episodeId', ['episodeId'])
    .index('by_jobId', ['jobId'])
    .index('by_userId', ['userId']),

  audioOverviewJobTurns: defineTable({
    jobId: v.id('audioOverviewJobs'),
    taskId: v.id('tasks'),
    userId: v.string(),
    order: v.number(),
    speaker: v.union(v.literal('host_a'), v.literal('host_b')),
    text: v.string(),
    synthesisText: v.optional(v.string()),
    synthesisAttemptId: v.optional(v.string()),
    synthesisAttemptStartedAt: v.optional(v.number()),
    status: v.union(v.literal('pending'), v.literal('ready')),
    sourceIndex: v.optional(v.number()),
    audioFileId: v.optional(v.id('_storage')),
    uploadClaimId: v.optional(v.id('audioOverviewUploadClaims')),
    durationMs: v.optional(v.number()),
    wordTimings: v.optional(v.array(
      v.object({
        word: v.string(),
        start: v.number(),
        end: v.number(),
      }),
    )),
    updatedAt: v.number(),
  })
    .index('by_jobId_and_order', ['jobId', 'order'])
    .index('by_taskId', ['taskId'])
    .index('by_userId', ['userId']),

  audioOverviews: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    roomId: v.optional(v.id('audioOverviewRooms')),
    taskId: v.optional(v.id('tasks')),
    episodeId: v.optional(v.id('audioOverviewEpisodes')),
    finalArtifactId: v.optional(v.id('audioOverviewAudioArtifacts')),
    title: v.string(),
    status: v.union(
      v.literal('generating'),
      v.literal('ready'),
      v.literal('failed'),
      v.literal('deleting'),
    ),
    failureReason: v.optional(v.string()),
    model: v.optional(v.string()),
    turns: v.array(
      v.object({
        speaker: v.union(v.literal('host_a'), v.literal('host_b')),
        text: v.string(),
        audioFileId: v.id('_storage'),
        durationMs: v.number(),
        sourceIndex: v.optional(v.number()),
        wordTimings: v.optional(v.array(
          v.object({
            word: v.string(),
            start: v.number(),
            end: v.number(),
          }),
        )),
      }),
    ),
    voiceProfile: v.object({
      hostA: v.string(),
      hostB: v.string(),
    }),
    hostNames: v.optional(v.object({
      hostA: v.string(),
      hostB: v.string(),
    })),
    preferences: v.optional(
      v.object({
        lengthMinutes: v.number(),
        complexity: v.union(v.literal('beginner'), v.literal('expert')),
      }),
    ),
    totalDurationMs: v.number(),
    sourceDocumentIds: v.optional(v.array(v.id('documents'))),
    shareToken: v.optional(v.string()),
    publishedAt: v.optional(v.number()),
    scopeDocIds: v.optional(v.array(v.id('documents'))),
    courseScoped: v.optional(v.boolean()),
  })
    .index('by_userId', ['userId'])
    .index('by_folderId', ['folderId'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_userId_and_roomId', ['userId', 'roomId'])
    .index('by_taskId', ['taskId'])
    .index('by_episodeId', ['episodeId'])
    .index('by_shareToken', ['shareToken']),

  audioOverviewUploadClaims: defineTable({
    userId: v.string(),
    taskId: v.optional(v.id('tasks')),
    nonce: v.string(),
    expectedSha256: v.optional(v.string()),
    expectedSize: v.optional(v.number()),
    begunAt: v.optional(v.number()),
    uploadAttempts: v.optional(v.number()),
    storageId: v.optional(v.id('_storage')),
    abortingStorageId: v.optional(v.id('_storage')),
    consumedAt: v.optional(v.number()),
    jobTurnId: v.optional(v.id('audioOverviewJobTurns')),
    expiresAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_taskId', ['taskId'])
    .index('by_jobTurnId', ['jobTurnId'])
    .index('by_storageId', ['storageId'])
    .index('by_expiresAt', ['expiresAt']),

  audioOverviewInterjections: defineTable({
    taskId: v.optional(v.id('tasks')),
    audioOverviewId: v.id('audioOverviews'),
    userId: v.string(),
    insertedAfterTurnIndex: v.number(),
    question: v.string(),
    model: v.optional(v.string()),
    chatMessageId: v.optional(v.id('messages')),
    answerTurns: v.array(
      v.object({
        speaker: v.union(v.literal('host_a'), v.literal('host_b')),
        text: v.string(),
        audioFileId: v.id('_storage'),
        durationMs: v.number(),
        sourceIndex: v.optional(v.number()),
        wordTimings: v.optional(v.array(
          v.object({
            word: v.string(),
            start: v.number(),
            end: v.number(),
          }),
        )),
      }),
    ),
  })
    .index('by_audioOverview', ['audioOverviewId'])
    .index('by_userId', ['userId']),

  audioOverviewInterjectionsV2: defineTable({
    pilotScoped: v.optional(v.literal(true)),
    audioOverviewId: v.id('audioOverviews'),
    episodeId: v.id('audioOverviewEpisodes'),
    sourceManifestId: v.id('audioOverviewSourceManifests'),
    jobId: v.id('audioOverviewJobs'),
    userId: v.string(),
    idempotencyKey: v.string(),
    insertedAfterTurnIndex: v.number(),
    question: v.string(),
    model: v.string(),
    audioProfileId: v.string(),
    audioProfileVersion: v.string(),
    renderer: v.string(),
    hostAVoice: v.string(),
    hostBVoice: v.string(),
    status: v.union(
      v.literal('reserved'),
      v.literal('scripting'),
      v.literal('rendering'),
      v.literal('ready'),
      v.literal('failed'),
      v.literal('cancelled'),
      v.literal('deleting'),
    ),
    utteranceCount: v.number(),
    quotaDate: v.optional(v.string()),
    budgetReservedMicrousd: v.optional(v.number()),
    estimatedCostMicrousd: v.optional(v.number()),
    scriptingClaimedAt: v.optional(v.number()),
    renderAttemptedAt: v.optional(v.number()),
    artifactId: v.optional(v.id('audioOverviewAudioArtifacts')),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_audioOverviewId_and_createdAt', ['audioOverviewId', 'createdAt'])
    .index('by_episodeId', ['episodeId'])
    .index('by_userId_and_audioOverviewId_and_idempotencyKey', ['userId', 'audioOverviewId', 'idempotencyKey'])
    .index('by_userId_and_quotaDate', ['userId', 'quotaDate'])
    .index('by_userId', ['userId']),

  audioOverviewInterjectionUtterances: defineTable({
    interjectionId: v.id('audioOverviewInterjectionsV2'),
    episodeId: v.id('audioOverviewEpisodes'),
    userId: v.string(),
    order: v.number(),
    speaker: v.union(v.literal('host_a'), v.literal('host_b')),
    text: v.string(),
    claimId: v.optional(v.string()),
    claimText: v.optional(v.string()),
    evidenceQuotes: v.optional(v.array(v.object({ sourceId: v.string(), quote: v.string() }))),
    verificationUtteranceId: v.optional(v.string()),
    verificationVersion: v.optional(v.literal('claim-entailment.v1')),
    verificationModel: v.optional(v.string()),
    entailmentDecision: v.optional(v.literal('entailed')),
    entailmentReason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_interjectionId_and_order', ['interjectionId', 'order'])
    .index('by_episodeId', ['episodeId'])
    .index('by_userId', ['userId']),

  audioOverviewInterjectionSources: defineTable({
    interjectionId: v.id('audioOverviewInterjectionsV2'),
    utteranceId: v.id('audioOverviewInterjectionUtterances'),
    manifestEntryId: v.id('audioOverviewSourceManifestEntries'),
    episodeId: v.id('audioOverviewEpisodes'),
    userId: v.string(),
    createdAt: v.number(),
  })
    .index('by_interjectionId', ['interjectionId'])
    .index('by_utteranceId_and_manifestEntryId', ['utteranceId', 'manifestEntryId'])
    .index('by_episodeId', ['episodeId'])
    .index('by_userId', ['userId']),

  courses: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    folderId: v.id('folders'),
    title: v.string(),
    status: v.union(v.literal('generating'), v.literal('ready'), v.literal('failed'), v.literal('deleting')),
    sourceType: v.union(v.literal('folder'), v.literal('web-only')),
    sourceConfidence: v.object({
      docCount: v.number(),
      webPercent: v.number(),
    }),
    pace: v.union(v.literal('intensive'), v.literal('steady'), v.literal('relaxed')),
    outlineSections: v.array(v.object({
      title: v.string(),
      description: v.string(),
      knowledgeType: v.string(),
      order: v.number(),
    })),
    completedSectionCount: v.number(),
    totalSectionCount: v.number(),
    taskId: v.optional(v.id('tasks')),
    webSearchEnabled: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_pilotScoped', ['userId', 'pilotScoped'])
    .index('by_userId_and_folderId', ['userId', 'folderId'])
    .index('by_folderId', ['folderId']),

  courseSections: defineTable({
    courseId: v.id('courses'),
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    order: v.number(),
    title: v.string(),
    knowledgeType: v.union(
      v.literal('factual'),
      v.literal('conceptual'),
      v.literal('procedural'),
      v.literal('mixed'),
    ),
    status: v.union(
      v.literal('locked'),
      v.literal('generating'),
      v.literal('ready'),
      v.literal('completed'),
      v.literal('failed'),
    ),
    contentBlocks: v.array(v.object({
      type: v.union(
        v.literal('text'),
        v.literal('quiz'),
        v.literal('flashcard'),
        v.literal('audio'),
      ),
      entityId: v.optional(v.string()),
      entityType: v.optional(v.union(
        v.literal('quiz'),
        v.literal('flashcard'),
        v.literal('audio'),
      )),
      content: v.optional(v.string()),
      order: v.number(),
    })),
    failureNotice: v.optional(v.string()),
    practiceScore: v.optional(v.number()),
    masteryLevel: v.union(
      v.literal('new'),
      v.literal('learning'),
      v.literal('reviewing'),
      v.literal('mastered'),
    ),
    consecutiveReviewPasses: v.optional(v.number()),
    reviewHistory: v.optional(v.array(v.object({
      score: v.number(),
      quizCorrect: v.number(),
      quizTotal: v.number(),
      at: v.number(),
    }))),
    completedAt: v.optional(v.number()),
    offlineAvailable: v.optional(v.boolean()),
    taskId: v.optional(v.id('tasks')),
  })
    .index('by_courseId', ['courseId'])
    .index('by_courseId_and_order', ['courseId', 'order'])
    .index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId', ['userId']),

  courseSourceDocs: defineTable({
    courseId: v.id('courses'),
    documentId: v.optional(v.id('documents')),
    folderId: v.optional(v.id('folders')),
    userId: v.string(),
  })
    .index('by_courseId', ['courseId'])
    .index('by_userId', ['userId']),

  reviewItems: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    courseId: v.id('courses'),
    sectionId: v.id('courseSections'),
    flashcardRoomCardId: v.optional(v.id('flashcardRoomCards')),
    sourceVersionId: v.optional(v.id('flashcardRoomVersions')),
    prompt: v.string(),
    answer: v.string(),
    easeFactor: v.number(),
    interval: v.number(),
    repetitions: v.number(),
    nextReviewDate: v.string(),
    lastReviewQuality: v.optional(v.number()),
    lastReviewedAt: v.optional(v.number()),
    lastReviewIdempotencyKey: v.optional(v.string()),
    flagged: v.boolean(),
    correctedAnswer: v.optional(v.string()),
    reviewEngine: v.optional(learnReviewClockEngineValidator),
    reviewClockId: v.optional(v.id('learnReviewClocks')),
    dueAtUtcMs: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_nextReviewDate', ['userId', 'nextReviewDate'])
    .index('by_userId_and_pilotScoped_and_nextReviewDate', ['userId', 'pilotScoped', 'nextReviewDate'])
    .index('by_userId_and_reviewEngine_and_dueAtUtcMs', ['userId', 'reviewEngine', 'dueAtUtcMs'])
    .index('by_courseId', ['courseId'])
    .index('by_sectionId', ['sectionId'])
    .index('by_flashcardRoomCardId', ['flashcardRoomCardId']),

  learnProfile: defineTable({
    userId: v.string(),
    streakCurrent: v.number(),
    streakLastDate: v.optional(v.string()),
    streakFreezeAvailable: v.boolean(),
    streakFreezeUsedAt: v.optional(v.string()),
    dailyReviewCap: v.number(),
    timezone: v.optional(v.string()),
  })
    .index('by_userId', ['userId']),

  reviewSessions: defineTable({
    userId: v.string(),
    date: v.string(),
    itemsReviewed: v.number(),
    itemsCorrect: v.number(),
    durationMs: v.number(),
    mode: v.optional(v.union(v.literal('full'), v.literal('quick'))),
    idempotencyKey: v.optional(v.string()),
    completedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_date', ['userId', 'date'])
    .index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']),

  calendarConnections: defineTable({
    userId: v.string(),
    provider: v.literal('google'),
    accessToken: v.string(),
    refreshToken: v.string(),
    expiresAt: v.number(),
    timezone: v.string(),
    status: v.union(v.literal('connected'), v.literal('disconnecting'), v.literal('disconnected')),
    connectedAt: v.number(),
    disconnectLeaseToken: v.optional(v.string()),
    disconnectLeaseExpiresAt: v.optional(v.number()),
    disconnectAttempts: v.optional(v.number()),
    disconnectDeletedCount: v.optional(v.number()),
    disconnectLastError: v.optional(v.string()),
    disconnectUpdatedAt: v.optional(v.number()),
    disconnectRevokeStartedAt: v.optional(v.number()),
    // V2 calendar projection has a deliberately separate consent contract.
    // V1 users retain their existing calendar.events grant unchanged.
    grantedScopes: v.optional(v.array(v.string())),
    learnV2ConsentVersion: v.optional(v.literal(1)),
    calendarSlotWatermark: v.optional(v.number()),
    // V2 reconciliation state. Tokens and channel secrets stay server-only.
    learnV2SyncToken: v.optional(v.string()),
    learnV2SyncPageToken: v.optional(v.string()),
    learnV2SyncFullResync: v.optional(v.boolean()),
    learnV2SyncQueryVersion: v.optional(v.literal(1)),
    learnV2WatchChannelId: v.optional(v.string()),
    learnV2WatchResourceId: v.optional(v.string()),
    learnV2WatchTokenHash: v.optional(v.string()),
    learnV2WatchExpiresAt: v.optional(v.number()),
    learnV2WatchLeaseToken: v.optional(v.string()),
    learnV2WatchLeaseExpiresAt: v.optional(v.number()),
    learnV2AttentionRequiredAt: v.optional(v.number()),
    learnV2AttentionReason: v.optional(v.union(v.literal('token_expired'), v.literal('revoked'), v.literal('scope_lost'))),
    preferences: v.optional(v.object({
      morningStart: v.string(),
      eveningEnd: v.string(),
      sessionMinutes: v.number(),
      preferredDays: v.array(v.string()),
    })),
  })
    .index('by_userId', ['userId'])
    .index('by_status', ['status'])
    .index('by_learnV2WatchChannelId', ['learnV2WatchChannelId'])
    .index('by_learnV2WatchExpiresAt', ['learnV2WatchExpiresAt']),

  calendarEvents: defineTable({
    userId: v.string(),
    calendarConnectionId: v.id('calendarConnections'),
    calendarEventId: v.string(),
    courseId: v.id('courses'),
    scheduledAt: v.number(),
    sessionType: v.union(v.literal('new-content'), v.literal('review'), v.literal('audio-only')),
    status: v.union(v.literal('scheduled'), v.literal('completed'), v.literal('missed'), v.literal('rescheduled')),
    description: v.optional(v.string()),
  })
    .index('by_userId', ['userId'])
    .index('by_courseId', ['courseId'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_userId_and_status_and_scheduledAt', ['userId', 'status', 'scheduledAt'])
    .index('by_calendarConnectionId_and_calendarEventId', ['calendarConnectionId', 'calendarEventId']),

  calendarEventCleanupJobs: defineTable({
    userId: v.string(),
    calendarConnectionId: v.id('calendarConnections'),
    calendarEventId: v.string(),
    courseId: v.id('courses'),
    reason: v.union(v.literal('sync-create'), v.literal('missed-reschedule')),
    operationKey: v.optional(v.string()),
    status: v.union(
      v.literal('pending'),
      v.literal('deleting'),
      v.literal('managed'),
      v.literal('resolved'),
      v.literal('dead_letter'),
    ),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    leaseExpiresAt: v.optional(v.number()),
    lastAttemptAt: v.optional(v.number()),
    lastHttpStatus: v.optional(v.number()),
    lastError: v.optional(v.string()),
    resolution: v.optional(v.union(v.literal('deleted'), v.literal('already_absent'))),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index('by_userId', ['userId'])
    .index('by_status_and_nextAttemptAt', ['status', 'nextAttemptAt'])
    .index('by_status_and_leaseExpiresAt', ['status', 'leaseExpiresAt'])
    .index('by_calendarConnectionId_and_status', ['calendarConnectionId', 'status'])
    .index('by_calendarConnectionId_and_calendarEventId', ['calendarConnectionId', 'calendarEventId'])
    .index('by_calendarConnectionId_and_operationKey', ['calendarConnectionId', 'operationKey'])
    .index('by_calendarConnectionId_and_courseId_and_reason', ['calendarConnectionId', 'courseId', 'reason'])
    .index('by_courseId_and_status', ['courseId', 'status'])
    .index('by_status_and_completedAt', ['status', 'completedAt']),

  courseDeletionJobs: defineTable({
    userId: v.string(),
    pilotScoped: v.optional(v.literal(true)),
    courseId: v.id('courses'),
    status: v.literal('active'),
    phase: v.union(
      v.literal('settleCalendarCleanup'),
      v.literal('providerEvents'),
      v.literal('calendarCleanupJobs'),
      v.literal('sections'),
      v.literal('courseSourceDocs'),
      v.literal('reviewItems'),
      v.literal('finalize'),
    ),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_courseId', ['courseId'])
    .index('by_userId', ['userId'])
    .index('by_status_and_updatedAt', ['status', 'updatedAt']),

  folderDeletionJobs: defineTable({
    userId: v.string(),
    rootFolderId: v.id('folders'),
    status: v.literal('active'),
    generation: v.number(),
    reportRevokedAt: v.optional(v.union(v.number(), v.null())),
    anyCleanupEnqueued: v.boolean(),
    deletedFolders: v.number(),
    deletedDocuments: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_rootFolderId', ['rootFolderId'])
    .index('by_status_and_updatedAt', ['status', 'updatedAt']),

  folderDeletionQueue: defineTable({
    jobId: v.id('folderDeletionJobs'),
    userId: v.string(),
    folderId: v.id('folders'),
    stage: v.union(
      v.literal('discover'),
      v.literal('documents'),
      v.literal('audioRooms'),
      v.literal('cleanup'),
    ),
    skipCleanup: v.optional(v.boolean()),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_jobId_and_stage', ['jobId', 'stage'])
    .index('by_jobId_and_folderId', ['jobId', 'folderId']),

  rateLimitBuckets: defineTable({
    key: v.string(),
    userId: v.string(),
    route: v.string(),
    count: v.number(),
    windowStartedAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_key', ['key'])
    .index('by_userId', ['userId'])
    .index('by_expiresAt', ['expiresAt']),

  pendingCleanup: defineTable({
    userId: v.string(),
    pilotRetirementId: v.optional(v.id('learnPilotFolderTombstones')),
    documentId: v.string(),
    ordinaryDocument: v.optional(v.literal(true)),
    r2Key: v.optional(v.string()),
    audioArtifactId: v.optional(v.id('audioOverviewAudioArtifacts')),
    learningThreadArtifactId: v.optional(v.id('learningThreadArtifacts')),
    fileId: v.optional(v.id('_storage')),
    kind: v.union(v.literal('ai-search'), v.literal('r2'), v.literal('convex-storage')),
    attempts: v.number(),
    lastAttemptAt: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    scanPage: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_lastAttemptAt', ['userId', 'lastAttemptAt'])
    .index('by_userId_and_attempts_and_nextAttemptAt', ['userId', 'attempts', 'nextAttemptAt'])
    .index('by_audioArtifactId', ['audioArtifactId'])
    .index('by_learningThreadArtifactId', ['learningThreadArtifactId'])
    .index('by_fileId', ['fileId'])
    .index('by_pilotRetirementId', ['pilotRetirementId'])
    .index('by_r2Key', ['r2Key'])
    .index('by_lastAttemptAt', ['lastAttemptAt'])
    .index('by_kind_and_attempts', ['kind', 'attempts'])
    .index('by_kind_and_attempts_and_nextAttemptAt', ['kind', 'attempts', 'nextAttemptAt']),

  // Learn Anything V2 is deliberately additive. These records do not share
  // mutable V1 course/session shapes and are unreachable until the V2 gate.
  learningThreads: defineTable({ ...learningThreadFields, pilotScoped: v.optional(v.literal(true)), hasTodayAuthorities: v.optional(v.literal(true)),
    canvasLifecycleBinding: v.optional(v.object({ activityId: v.id('learningThreadActivities'), revision: v.number(), boundRevision: v.number() })),
    workPlanPinId: v.optional(v.id('learnPlanWorkPins')),
    teachingExecutionRef: teachingExecutionRefField })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_learningVoidId_and_authorityKind', ['userId', 'learningVoidId', 'authorityKind'])
    .index('by_userId_and_lifecycle_and_updatedAt', ['userId', 'lifecycle', 'updatedAt'])
    .index('by_userId_and_updatedAt', ['userId', 'updatedAt'])
    .index('by_userId_and_evidenceState_and_updatedAt', ['userId', 'evidenceState', 'updatedAt'])
    .index('by_owner_pilot_updatedAt', ['userId', 'pilotScoped', 'updatedAt'])
    .index('by_owner_pilot_evidenceState_updatedAt', ['userId', 'pilotScoped', 'evidenceState', 'updatedAt']),
  learningThreadContributions: defineTable(learningThreadContributionFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_threadId_and_createdAt', ['userId', 'threadId', 'createdAt'])
    .index('by_userId_and_provenanceKey', ['userId', 'provenanceKey'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_evidenceSnapshotId', ['userId', 'evidenceSnapshotId'])
    .index('by_userId_and_sourceFeature_and_sourceIdentity_and_sourceStatus', ['userId', 'sourceFeature', 'sourceIdentity', 'sourceStatus']),
  learningThreadActivities: defineTable({ ...learningThreadActivityFields, pilotScoped: v.optional(v.literal(true)), teachingExecutionRef: teachingExecutionRefField })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_attribution_contributionId', ['userId', 'attribution.contributionId'])
    .index('by_userId_and_threadId_and_boundaryOrdinal', ['userId', 'threadId', 'boundaryOrdinal'])
    .index('by_userId_and_activityId', ['userId', 'activityId'])
    .index('by_userId_and_sessionContentId_and_updatedAt', ['userId', 'sessionContentId', 'updatedAt'])
    .index('by_userId_and_status_and_updatedAt', ['userId', 'status', 'updatedAt'])
    .index('by_userId_and_objectiveId_and_updatedAt', ['userId', 'objectiveId', 'updatedAt'])
    .index('by_owner_pilot_status_updatedAt', ['userId', 'pilotScoped', 'status', 'updatedAt'])
    .index('by_owner_pilot_objective_updatedAt', ['userId', 'pilotScoped', 'objectiveId', 'updatedAt']),

  learningThreadArtifacts: defineTable({ ...learningThreadArtifactFields, pilotScoped: v.optional(v.literal(true)) })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_threadId_and_updatedAt', ['userId', 'threadId', 'updatedAt'])
    .index('by_userId_and_threadId_and_status_and_updatedAt', ['userId', 'threadId', 'status', 'updatedAt'])
    .index('by_userId_and_activityId_and_updatedAt', ['userId', 'activityId', 'updatedAt'])
    .index('by_userId_and_status_and_updatedAt', ['userId', 'status', 'updatedAt']),

  learnActivityOverrides: defineTable(learnActivityOverrideFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_threadId_and_createdAt', ['userId', 'threadId', 'createdAt'])
    .index('by_userId_and_activityId_and_createdAt', ['userId', 'activityId', 'createdAt'])
    .index('by_userId_and_activityId_and_selectedRevision', ['userId', 'activityId', 'selectedRevision']),

  learnActivityEvidenceLinks: defineTable({ ...learnActivityEvidenceLinkFields, pilotScoped: v.optional(v.literal(true)) })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_userId_and_threadId_and_invalidatedAt', ['userId', 'threadId', 'invalidatedAt'])
    .index('by_userId_and_activityId', ['userId', 'activityId'])
    .index('by_userId_and_activityId_and_invalidatedAt', ['userId', 'activityId', 'invalidatedAt'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt']),

  learnActivityDecisions: defineTable({ ...learnActivityDecisionFields, pilotScoped: v.optional(v.literal(true)) })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_threadId_and_createdAt', ['userId', 'threadId', 'createdAt'])
    .index('by_userId_and_threadId_and_boundaryOrdinal', ['userId', 'threadId', 'boundaryOrdinal'])
    .index('by_userId_and_activityId_and_createdAt', ['userId', 'activityId', 'createdAt'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash']),

  learnAdaptiveExperimentPlans: defineTable({
    version: v.literal('adaptive-routing-analysis.v1'),
    plan: adaptiveRoutingAnalysisPlanValidator,
    digest: v.string(),
    frozenAt: v.number(),
  }).index('by_version', ['version']),
  learnAdaptiveExperimentApprovals: defineTable({
    planId: v.id('learnAdaptiveExperimentPlans'),
    productAnalyticsReference: v.string(),
    productReference: v.string(),
    qaReference: v.string(),
    engineeringReference: v.string(),
    approvedAt: v.number(),
  }).index('by_planId', ['planId']),
  learnAdaptiveExperimentAssignments: defineTable({
    userId: v.string(),
    planId: v.id('learnAdaptiveExperimentPlans'),
    analysisVersion: v.literal('adaptive-routing-analysis.v1'),
    cohort: v.union(v.literal('adaptive'), v.literal('fixed')),
    eligibility: v.literal('eligible'),
    eligibilityVersion: v.literal('learn-adaptive.experiment-eligibility.v1'),
    assignmentUnit: v.literal('authenticated_learner'),
    contractVersion: v.literal('learn-adaptive.experiment-assignment.v1'),
    assignedAt: v.number(),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_analysisVersion', ['userId', 'analysisVersion']),
  learnAdaptiveExperimentGuardrailEvaluations: defineTable({
    planId: v.id('learnAdaptiveExperimentPlans'),
    snapshotKey: v.string(),
    snapshotDigest: v.string(),
    evidenceDigest: v.string(),
    snapshotSourceVersion: v.string(),
    status: v.union(v.literal('non_qualifying'), v.literal('insufficient_evidence'), v.literal('guardrails_passed')),
    rollbackTrigger: v.boolean(),
    reasons: v.array(v.union(v.literal('accessibility_degradation'), v.literal('recovery_degradation'))),
    evaluatedAt: v.number(),
  }).index('by_planId_and_snapshotKey', ['planId', 'snapshotKey'])
    .index('by_planId_and_evaluatedAt', ['planId', 'evaluatedAt']),
  learnAdaptiveExperimentRollbacks: defineTable({
    planId: v.id('learnAdaptiveExperimentPlans'),
    triggerEvaluationId: v.id('learnAdaptiveExperimentGuardrailEvaluations'),
    signalVersion: v.literal('learn-adaptive.experiment-rollback-signal.v1'),
    action: v.literal('disable_adaptive_exposure'),
    cohort: v.literal('adaptive'),
    delivery: v.literal('pending'),
    reasons: v.array(v.union(v.literal('accessibility_degradation'), v.literal('recovery_degradation'))),
    triggeredAt: v.number(),
  }).index('by_planId', ['planId']),

  learnActivityEvents: defineTable(v.union(
    v.object({ ...learnActivityEventFields, pilotScoped: v.optional(v.literal(true)) }),
    v.object({
      ...learnActivityEventFields, pilotScoped: v.optional(v.literal(true)),
      threadId: v.optional(v.id('learningThreads')),
      taxonomyVersion: v.literal('learn-v2.measurement-events.v1'),
      eventType: v.union(v.literal('delayed_check_eligible'), v.literal('delayed_check_attempt'), v.literal('representative_pass'), v.literal('representative_fail'), v.literal('retained')),
      eventVersion: v.union(v.literal('delayed_check_eligible.v2'), v.literal('delayed_check_attempt.v2'), v.literal('representative_pass.v2'), v.literal('representative_fail.v2'), v.literal('retained.v2')),
      learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), objectiveId: v.id('learnObjectives'),
      assessmentOpportunityId: v.id('learnAssessmentOpportunities'), submissionId: v.optional(v.id('learnResponses')),
      attemptId: v.optional(v.id('masteryAttempts')), horizonDays: v.optional(v.union(v.literal(7), v.literal(30))),
      measurementEligible: v.boolean(), masteryEligible: v.boolean(),
    }),
  ))
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_occurredAt', ['occurredAt'])
    .index('by_userId_and_occurredAt', ['userId', 'occurredAt'])
    .index('by_userId_and_threadId_and_occurredAt', ['userId', 'threadId', 'occurredAt'])
    .index('by_userId_and_eventType_and_occurredAt', ['userId', 'eventType', 'occurredAt'])
    .index('by_userId_and_activityId_and_eventType_and_occurredAt', ['userId', 'activityId', 'eventType', 'occurredAt'])
    .index('by_userId_and_dedupeKeyHash', ['userId', 'dedupeKeyHash'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId']),

  learnActivityCommandReceipts: defineTable({ ...learnActivityCommandReceiptFields, pilotScoped: v.optional(v.literal(true)), teachingExecutionRef: teachingExecutionRefField })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_redactionStatus_and_resultExpiresAt', ['redactionStatus', 'resultExpiresAt']),

  learnAdaptiveThreadDeletionJobs: defineTable({ ...learnAdaptiveThreadDeletionJobFields, pilotScoped: v.optional(v.literal(true)) })
    .index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learningThreadPreferences: defineTable(learningThreadPreferenceFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_threadId_and_key', ['userId', 'threadId', 'key']),
  learningThreadPromotionProposals: defineTable({
    userId: v.string(), threadId: v.id('learningThreads'),
    kind: v.union(v.literal('review'), v.literal('mastery')),
    basis: v.union(v.literal('useful_artifact'), v.literal('representative_performance')),
    proposalVersion: v.literal('learn-adaptive.promotion-proposal.v1'),
    threadRevision: v.number(), activityId: v.id('learningThreadActivities'),
    activityPlanRevision: v.number(),
    artifactId: v.optional(v.id('learningThreadArtifacts')),
    artifactRevision: v.optional(v.number()),
    attemptId: v.optional(v.id('masteryAttempts')),
    representativeOutcome: v.optional(v.union(v.literal('passed'), v.literal('needs_practice'))),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    objectiveId: v.optional(v.id('learnObjectives')),
    sessionContentId: v.optional(v.id('sessionContent')),
    createdAt: v.number(),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_threadId_and_createdAt', ['userId', 'threadId', 'createdAt']),
  learningVoids: defineTable({ userId: v.string(), pilotScoped: v.optional(v.literal(true)), pilotCatalogRevision: v.optional(v.number()), folderId: v.id('folders'), pilotPack: v.optional(v.string()), pilotObjectiveId: v.optional(v.id('learnObjectives')), pilotCreationKey: v.optional(v.string()), title: v.string(), status: v.union(v.literal('draft'), v.literal('sourcing'), v.literal('source_review'), v.literal('map_review'), v.literal('calibration'), v.literal('plan_review'), v.literal('scheduled'), v.literal('active'), v.literal('completed'), v.literal('paused'), v.literal('needs_attention'), v.literal('failed'), v.literal('archived')), revision: v.number(), activeBlueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), hasTodayAuthorities: v.optional(v.literal(true)), hasWorkPlanPins: v.optional(v.literal(true)), hasProgressionRecords: v.optional(v.literal(true)), hasTeachingBriefRecords: v.optional(v.literal(true)), hasConceptRecords: v.optional(v.boolean()), hasMasteryLadderRecords: v.optional(v.boolean()), phaseGDownstreamAuditPending: v.optional(v.literal(true)), replacementGuardRevision: v.optional(v.number()), lastIdempotencyKey: v.optional(v.string()), legacyCourseId: v.optional(v.id('courses')), legacyUpgradeIdempotencyKey: v.optional(v.string()), legacyUpgradeRequestFingerprint: v.optional(v.string()), legacySourcePolicy: v.optional(v.union(v.literal('folder_only'), v.literal('folder_plus_web'), v.literal('web_only'))), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number(), updatedAt: v.number() }).index('by_userId', ['userId']).index('by_userId_and_folderId', ['userId', 'folderId']).index('by_userId_and_status', ['userId', 'status']).index('by_userId_and_legacyCourseId', ['userId', 'legacyCourseId']).index('by_userId_and_legacyUpgradeIdempotencyKey', ['userId', 'legacyUpgradeIdempotencyKey']).index('by_userId_and_pilotCreationKey', ['userId', 'pilotCreationKey']).index('by_userId_and_pilotPack', ['userId', 'pilotPack']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_phaseGDownstreamAuditPending', ['phaseGDownstreamAuditPending']),
  learnBlueprints: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), revision: v.number(), createdAt: v.number() }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnBlueprintRevisions: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), blueprintId: v.id('learnBlueprints'), learningVoidId: v.id('learningVoids'), revision: v.number(), recordRevision: v.number(), status: v.union(v.literal('draft'), v.literal('source_review'), v.literal('map_review'), v.literal('accepted'), v.literal('active'), v.literal('superseded')), intentVersion: v.optional(v.literal('learn-v2.blueprint-intent.v1')), desiredOutcome: v.optional(v.string()), mode: v.optional(v.union(v.literal('understand'), v.literal('prepare'), v.literal('apply'))), desiredDepth: v.optional(v.union(v.literal('overview'), v.literal('working'), v.literal('deep'))), sourcePolicy: v.optional(v.union(v.literal('folder_only'), v.literal('folder_plus_web'), v.literal('web_only'))), targetLocalDate: v.optional(v.string()), sessionMinutes: v.optional(v.number()), generationInputDigest: v.optional(v.string()), generationSupportingSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))), generatorVersion: v.optional(v.string()), generationProvider: v.optional(v.literal('openrouter_via_cloudflare_ai_gateway')), generationModel: v.optional(v.string()), generationRequestId: v.optional(v.string()), generatedAt: v.optional(v.number()), acceptedAt: v.optional(v.number()), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number(), updatedAt: v.number() }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_blueprintId_and_revision', ['userId', 'blueprintId', 'revision']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status']),
  learnMilestones: defineTable({ userId: v.string(), blueprintRevisionId: v.id('learnBlueprintRevisions'), stableKey: v.optional(v.string()), order: v.number(), title: v.string(), description: v.optional(v.string()) }).index('by_userId', ['userId']).index('by_userId_and_blueprintRevisionId_and_order', ['userId', 'blueprintRevisionId', 'order']),
  learnObjectives: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), blueprintRevisionId: v.id('learnBlueprintRevisions'), stableKey: v.optional(v.string()), sourceClonedFromObjectiveId: v.optional(v.id('learnObjectives')), milestoneId: v.optional(v.id('learnMilestones')), order: v.number(), title: v.string(), capability: v.optional(v.string()), estimatedMinutes: v.optional(v.number()), depth: v.optional(v.union(v.literal('foundational'), v.literal('working'), v.literal('advanced'))), coverage: v.optional(v.union(v.literal('strong'), v.literal('partial'), v.literal('gap'))), gapReason: v.optional(v.string()), assessmentContract: v.optional(v.union(v.string(), v.object({ version: v.literal('learn-v2.assessment.v1'), kind: v.union(v.literal('machine_checkable'), v.literal('bounded_rubric')), responseFormat: v.union(v.literal('short_text'), v.literal('structured')), instructions: v.string(), passingScorePercent: v.literal(80), criteria: v.array(v.object({ key: v.string(), description: v.string(), weightPercent: v.number(), essential: v.optional(v.boolean()) })) }), learnV2AssessmentContractV2Validator)) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_blueprintRevisionId_and_order', ['userId', 'blueprintRevisionId', 'order']).index('by_userId_and_milestoneId_and_order', ['userId', 'milestoneId', 'order']),
  learnObjectivePrerequisites: defineTable({ userId: v.string(), blueprintRevisionId: v.id('learnBlueprintRevisions'), objectiveId: v.id('learnObjectives'), prerequisiteObjectiveId: v.id('learnObjectives') }).index('by_userId', ['userId']).index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId']).index('by_userId_and_prerequisiteObjectiveId', ['userId', 'prerequisiteObjectiveId']),
  learnSourceIdentities: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), origin: v.union(v.literal('folder_document'), v.literal('user_url'), v.literal('open_database'), v.literal('general_web_search')), externalKey: v.string(), canonicalUrl: v.optional(v.string()), publicLocator: v.optional(v.string()), privateLocator: v.optional(v.string()), folderDocumentId: v.optional(v.id('documents')), title: v.optional(v.string()), tombstonedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_origin_and_externalKey', ['userId', 'origin', 'externalKey']).index('by_userId_and_learningVoidId_and_origin_and_externalKey', ['userId', 'learningVoidId', 'origin', 'externalKey']).index('by_userId_and_folderDocumentId', ['userId', 'folderDocumentId']).index('by_userId_and_learningVoidId_and_folderDocumentId', ['userId', 'learningVoidId', 'folderDocumentId']).index('by_canonicalUrl', ['canonicalUrl']),
  learnSourceSnapshots: defineTable({ publicAccess: v.optional(v.object({
    submitted: v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }),
    fetched: v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }),
    hops: v.optional(v.array(v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }))),
    rightsMetadataHash: v.optional(v.string()),
    backfilled: v.optional(v.literal(true)),
  })), publicRightsKey: v.optional(v.string()), publicRightsRevision: v.optional(v.number()), hasRedirectHops: v.optional(v.literal(true)), rightsKeysIndexed: v.optional(v.literal(true)), pilotScoped: v.optional(v.literal(true)), userId: v.string(), sourceIdentityId: v.id('learnSourceIdentities'), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), folderManifestId: v.optional(v.id('learnFolderSourceManifests')), revision: v.number(), recordRevision: v.optional(v.number()), status: v.union(v.literal('candidate'), v.literal('fetched'), v.literal('evaluated'), v.literal('user_accepted'), v.literal('rejected'), v.literal('unavailable')), effectiveStatus: v.optional(v.union(v.literal('candidate'), v.literal('fetched'), v.literal('evaluated'), v.literal('user_accepted'), v.literal('rejected'), v.literal('unavailable'))), contentHash: v.optional(v.string()), sourceRevision: v.optional(v.string()), objectKey: v.optional(v.string()), folderId: v.optional(v.id('folders')), folderRevision: v.optional(v.string()), filename: v.optional(v.string()), publicLocator: v.optional(v.string()), privateLocator: v.optional(v.string()), contentType: v.optional(v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf'))), wireBytes: v.optional(v.number()), decodedBytes: v.optional(v.number()), rightsStatus: v.optional(v.union(v.literal('permitted'), v.literal('unknown'), v.literal('prohibited'))), rightsProvenance: v.optional(v.union(v.literal('noarchive'), v.literal('link_license'), v.literal('html_license'), v.literal('none'))), rightsPolicyVersion: v.optional(v.string()), fetchPolicyVersion: v.optional(v.string()), conflictStatus: v.optional(v.union(v.literal('clear'), v.literal('unresolved'))), trustClassification: v.optional(v.literal('untrusted_source_data')), unavailableReason: v.optional(v.string()), hasReadinessSnapshots: v.optional(v.literal(true)), hasLearnerBriefDependencies: v.optional(v.literal(true)), hasPhaseEDependencies: v.optional(v.literal(true)), fetchedAt: v.optional(v.number()), evaluatedAt: v.optional(v.number()), acceptedAt: v.optional(v.number()), rejectedAt: v.optional(v.number()), evidencePurgedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_sourceIdentityId_and_revision', ['userId', 'sourceIdentityId', 'revision']).index('by_userId_and_sourceIdentityId_and_evidencePurgedAt', ['userId', 'sourceIdentityId', 'evidencePurgedAt']).index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status']).index('by_userId_and_learningVoidId_and_effectiveStatus', ['userId', 'learningVoidId', 'effectiveStatus']).index('by_userId_and_voidId_and_effective_and_purgedAt', ['userId', 'learningVoidId', 'effectiveStatus', 'evidencePurgedAt']).index('by_userId_and_voidId_and_effective_and_status_and_purgedAt', ['userId', 'learningVoidId', 'effectiveStatus', 'status', 'evidencePurgedAt']).index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId']).index('by_userId_and_blueprintRevisionId_and_status', ['userId', 'blueprintRevisionId', 'status']).index('by_userId_and_blueprintRevisionId_and_effectiveStatus', ['userId', 'blueprintRevisionId', 'effectiveStatus']).index('by_userId_and_blueprintRevisionId_and_effectiveStatus_and_status', ['userId', 'blueprintRevisionId', 'effectiveStatus', 'status']).index('by_userId_and_folderManifestId', ['userId', 'folderManifestId']).index('by_publicRightsKey_and_rightsStatus_and_publicRightsRevision', ['publicRightsKey', 'rightsStatus', 'publicRightsRevision']).index('by_hasRedirectHops_and_rightsStatus_and_evidencePurgedAt', ['hasRedirectHops', 'rightsStatus', 'evidencePurgedAt']).index('by_rightsStatus_and_privateLocator', ['rightsStatus', 'privateLocator']).index('by_rightsKeysIndexed_and_rightsStatus', ['rightsKeysIndexed', 'rightsStatus']),
  learnSourceExcerpts: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), sourceSnapshotId: v.id('learnSourceSnapshots'), locator: v.string(), privateLocator: v.optional(v.string()), excerpt: v.optional(v.string()), rightsStatus: v.union(v.literal('permitted'), v.literal('unknown'), v.literal('prohibited')), trustClassification: v.optional(v.literal('untrusted_source_data')), publicRightsTracked: v.optional(v.literal(true)), hasLearnerBriefDependencies: v.optional(v.literal(true)), hasPhaseEDependencies: v.optional(v.literal(true)), evidencePurgedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_sourceSnapshotId', ['userId', 'sourceSnapshotId']).index('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', ['userId', 'sourceSnapshotId', 'evidencePurgedAt']),
  learnSourceFetchLeases: defineTable({ observationVersion: v.optional(v.number()), withdrawalRecordedAt: v.optional(v.number()), permitBridge: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), sourceSnapshotId: v.id('learnSourceSnapshots'), idempotencyKeyHash: v.string(), requestFingerprint: v.string(), leaseToken: v.string(), expiresAt: v.number(), createdAt: v.number() }).index('by_userId', ['userId']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_expiresAt', ['userId', 'expiresAt']).index('by_expiresAt', ['expiresAt']).index('by_userId_and_sourceSnapshotId_and_expiresAt', ['userId', 'sourceSnapshotId', 'expiresAt']).index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash']),
  learnSourceFetchRateEvents: defineTable({ userId: v.string(), learningVoidId: v.id('learningVoids'), sourceSnapshotId: v.id('learnSourceSnapshots'), createdAt: v.number(), expiresAt: v.number() }).index('by_userId', ['userId']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_sourceSnapshotId', ['userId', 'sourceSnapshotId']).index('by_userId_and_createdAt', ['userId', 'createdAt']).index('by_userId_and_expiresAt', ['userId', 'expiresAt']).index('by_expiresAt', ['expiresAt']),
  learnSourceCommandReceipts: defineTable({ userId: v.string(), learningVoidId: v.id('learningVoids'), sourceSnapshotId: v.id('learnSourceSnapshots'), idempotencyKeyHash: v.string(), command: v.string(), requestFingerprint: v.string(), response: v.string(), createdAt: v.number() }).index('by_userId', ['userId']).index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash']).index('by_userId_and_sourceSnapshotId', ['userId', 'sourceSnapshotId']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnObjectiveSources: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), objectiveId: v.id('learnObjectives'), sourceSnapshotId: v.id('learnSourceSnapshots'), coverage: v.union(v.literal('strong'), v.literal('partial'), v.literal('gap')) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_objectiveId_and_sourceSnapshotId', ['userId', 'objectiveId', 'sourceSnapshotId']).index('by_userId_and_sourceSnapshotId', ['userId', 'sourceSnapshotId']),
  learnClaimSupports: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), sessionContentClaimId: v.id('sessionContentClaims'), sourceExcerptId: v.id('learnSourceExcerpts'), sourceSnapshotId: v.optional(v.id('learnSourceSnapshots')), entailment: v.union(v.literal('entailed'), v.literal('not_entailed'), v.literal('not_evaluated')), verifierVersion: v.optional(v.string()), confidence: v.optional(v.number()), conflictStatus: v.union(v.literal('clear'), v.literal('unresolved')), evidenceStatus: v.optional(v.union(v.literal('evidence_available'), v.literal('evidence_unavailable'))) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_sessionContentClaimId', ['userId', 'sessionContentClaimId']).index('by_userId_and_sourceExcerptId', ['userId', 'sourceExcerptId']).index('by_userId_and_sourceExcerptId_and_evidenceStatus', ['userId', 'sourceExcerptId', 'evidenceStatus']),
  masteryAttempts: defineTable(v.union(
    v.object({ ...legacyMasteryAttemptFields, ...measurementStorage.optionalMeasurementLegacyFields }),
    v.object({ ...legacyMasteryAttemptFields, ...measurementStorage.optionalMeasurementLegacyFields, kind: v.literal('measurement_cold'), blueprintRevisionId: v.id('learnBlueprintRevisions'), serverScorePercent: v.number(), measurementStorage: measurementStorage.measurementAttemptPins, submissionId: v.id('learnResponses'), assessmentOpportunityId: v.id('learnAssessmentOpportunities') }),
    v.object({ ...legacyMasteryAttemptFields, ...measurementStorage.optionalMeasurementLegacyFields, kind: v.literal('measurement_delayed'), blueprintRevisionId: v.id('learnBlueprintRevisions'), serverScorePercent: v.number(), horizonDays: v.union(v.literal(7), v.literal(30)), measurementStorage: measurementStorage.measurementAttemptPins, submissionId: v.id('learnResponses'), assessmentOpportunityId: v.id('learnAssessmentOpportunities') }),
  )).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId']).index('by_userId_and_blueprintRevisionId_and_kind', ['userId', 'blueprintRevisionId', 'kind']).index('by_userId_blueprintRevisionId_objectiveId_attemptedAt', ['userId', 'blueprintRevisionId', 'objectiveId', 'attemptedAt']).index('by_userId_and_objectiveId_and_attemptedAt', ['userId', 'objectiveId', 'attemptedAt']).index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']).index('by_userId_and_submissionId', ['userId', 'submissionId']).index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId']).index('by_userId_and_firstCheckClaim_claimKey_and_checkSequence', ['userId', 'firstCheckClaim.claimKey', 'checkSequence']),
  // One row is written immediately before a scorer-provider dispatch. This is
  // deliberately separate from jobs: retries retain a single job but provider
  // attempts must be bounded over time.
  learnMasteryScoringRateEvents: defineTable({ userId: v.string(), jobId: v.id('learnJobs'), createdAt: v.number(), expiresAt: v.number() }).index('by_userId', ['userId']).index('by_userId_and_createdAt', ['userId', 'createdAt']).index('by_expiresAt', ['expiresAt']),
  learnAdaptiveProviderBudgets: defineTable({
    scope: v.union(v.literal('hour'), v.literal('day'), v.literal('guardrail')),
    periodStart: v.number(), policyVersion: v.string(), rollbackVersion: v.string(),
    dispatches: v.number(), reservedMicroUsd: v.number(), outstanding: v.number(),
    eligibleStarts: v.number(), ambiguousOutcomes: v.number(), budgetDenials: v.number(),
    rollbackLatched: v.boolean(), expiresAt: v.optional(v.number()), updatedAt: v.number(),
  }).index('by_scope_and_periodStart', ['scope', 'periodStart']).index('by_expiresAt', ['expiresAt']),
  masteryRecords: defineTable({ userId: v.string(), pilotScoped: v.optional(v.literal(true)), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.id('learnObjectives'), scopeKey: v.optional(v.string()), state: masteryStateValidator, schedulingPriority: v.optional(v.union(v.literal('remediation'), v.literal('standard'), v.literal('deprioritized'))), recordRevision: v.optional(v.number()), firstIndependentPassAt: v.optional(v.number()), firstIndependentLocalDate: v.optional(v.string()), firstIndependentTimezone: v.optional(v.string()), lastAttemptAt: v.optional(v.number()), lastAttemptId: v.optional(v.id('masteryAttempts')), readinessAttemptId: v.optional(v.id('masteryAttempts')), remediationAttemptId: v.optional(v.id('masteryAttempts')), remedialCause: v.optional(masteryRemedialCauseValidator), priorInstructionPin: v.optional(masteryPriorInstructionPinValidator), nextReviewAt: v.optional(v.number()), updatedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_scopeKey', ['userId', 'scopeKey']).index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId']).index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId']).index('by_userId_and_objectiveId', ['userId', 'objectiveId']).index('by_userId_and_nextReviewAt', ['userId', 'nextReviewAt']).index('by_userId_and_state_and_updatedAt', ['userId', 'state', 'updatedAt']).index('by_owner_pilot_state_updatedAt', ['userId', 'pilotScoped', 'state', 'updatedAt']),
  studyPlans: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), revision: v.number(),
    activeRevisionId: v.optional(v.id('studyPlanRevisions')), createdAt: v.number(), updatedAt: v.optional(v.number()),
    hasCanvasContinuations: v.optional(v.literal(true)),
    hasCarriedApplications: v.optional(v.boolean()),
    hasWorkPlanPins: v.optional(v.literal(true)),
    legacyCarriesConverted: v.optional(v.literal(true)),
    legacyCarryConversion: v.optional(v.object({
      headRevisionId: v.id('studyPlanRevisions'), cursor: v.union(v.string(), v.null()), pending: v.array(v.id('learnAssessmentOpportunities')),
      applicationIndex: v.optional(v.literal(true)), sessionWorkIndex: v.optional(v.literal(true)), awaitingPage: v.optional(v.literal(true)),
      verified: v.optional(v.literal(true)),
    })),
    reflowAuthority: v.optional(v.object({
      headRevisionId: v.id('studyPlanRevisions'), blueprintRevisionId: v.id('learnBlueprintRevisions'), blueprintRecordRevision: v.number(),
      ancestors: v.array(v.object({ id: v.id('studyPlanRevisions'), revision: v.number(), acceptedRecordRevision: v.number() })),
      legacyParentRevisionId: v.optional(v.id('studyPlanRevisions')),
    })),
    teachingExecutionRef: teachingExecutionRefField,
  }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_activeRevisionId', ['userId', 'activeRevisionId']),
  studyPlanRevisions: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), studyPlanId: v.id('studyPlans'), learningVoidId: v.id('learningVoids'), revision: v.number(), recordRevision: v.optional(v.number()), status: v.union(v.literal('draft'), v.literal('accepted'), v.literal('active'), v.literal('superseded')), parentRevisionId: v.optional(v.id('studyPlanRevisions')), changeReason: v.optional(v.union(v.literal('availability_changed'), v.literal('deadline_changed'), v.literal('session_length_changed'), v.literal('future_incomplete_reflow'))), progressionChangeReason: v.optional(v.union(v.literal('blueprint_replacement'), v.literal('calibration_workload_changed'))), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), blueprintRecordRevision: v.optional(v.number()), schedulerVersion: v.optional(v.string()), workloadPolicyVersion: v.optional(v.string()), workloadProofDigest: v.optional(v.string()), replacementGuardRevision: v.optional(v.number()), timezone: v.optional(v.string()), inputSnapshot: v.optional(v.string()), resultSnapshot: v.optional(v.string()), feasibility: v.optional(v.union(v.literal('feasible'), v.literal('infeasible'))), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number(), acceptedAt: v.optional(v.number()), updatedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_studyPlanId_and_revision', ['userId', 'studyPlanId', 'revision']).index('by_userId_and_studyPlanId_and_status_and_revision', ['userId', 'studyPlanId', 'status', 'revision']).index('by_userId_and_studyPlanId_and_feasibility_and_revision', ['userId', 'studyPlanId', 'feasibility', 'revision']).index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status']),
  learnPlanWorkPins: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), studyPlanId: v.id('studyPlans'),
    studyPlanRevisionId: v.id('studyPlanRevisions'), planRevision: v.number(), planRecordRevision: v.number(),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')), studySessionId: v.optional(v.id('studySessions')),
    threadId: v.optional(v.id('learningThreads')), fixed: v.optional(v.boolean()), releasedAt: v.optional(v.number()), releaseDeadline: v.optional(v.number()),
    sourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    legacyCarry: v.optional(v.object({
      coldPlan: v.optional(v.object({ id: v.id('studyPlanRevisions'), revision: v.number(), acceptedRecordRevision: v.number() })),
      todayClose: v.optional(v.literal(true)),
    })),
    teachingExecutionRef: teachingExecutionRefField,
  }).index('by_userId_and_studyPlanRevisionId_and_releasedAt', ['userId', 'studyPlanRevisionId', 'releasedAt'])
    .index('by_userId_and_learningVoidId_and_releasedAt', ['userId', 'learningVoidId', 'releasedAt'])
    .index('by_userId_and_studyPlanId_and_releasedAt_and_fixed', ['userId', 'studyPlanId', 'releasedAt', 'fixed'])
    .index('by_userId_and_releasedAt_and_fixed', ['userId', 'releasedAt', 'fixed']),
  studySessions: defineTable({ ...studySessionFields, hasCompactState: v.optional(v.literal(true)), teachingExecutionRef: teachingExecutionRefField }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', ['userId', 'studyPlanRevisionId', 'scheduledStartAt']).index('by_userId_and_status_and_scheduledStartAt', ['userId', 'status', 'scheduledStartAt']).index('by_userId_and_status_and_primaryObjectiveId', ['userId', 'status', 'primaryObjectiveId']).index('by_owner_status_pilot_scheduledStartAt', ['userId', 'status', 'pilotScoped', 'scheduledStartAt']).index('by_owner_status_pilot_schedulerVersion', ['userId', 'status', 'pilotScoped', 'schedulerVersion']).index('by_userId_and_status_and_schedulerVersion_and_primaryObjectiveId', ['userId', 'status', 'schedulerVersion', 'primaryObjectiveId']).index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId']).index('by_userId_and_studyPlanRevisionId_and_assessmentPurpose', ['userId', 'studyPlanRevisionId', 'assessmentPurpose']).index('by_userId_and_studyPlanRevisionId_and_schedulerVersion', ['userId', 'studyPlanRevisionId', 'schedulerVersion']).index('by_userId_and_status_and_schedulerVersion', ['userId', 'status', 'schedulerVersion']).index('by_userId_and_carriedPlanRevisionId_and_canvasColdCheckId', ['userId', 'carriedPlanRevisionId', 'canvasColdCheckId'])
    .index('by_userId_status_carriedPlanRevisionId_schedulerVersion', ['userId', 'status', 'carriedPlanRevisionId', 'schedulerVersion'])
    .index('by_userId_hasCompactState_studyPlanRevisionId_scheduledStartAt', ['userId', 'hasCompactState', 'studyPlanRevisionId', 'scheduledStartAt'])
    .index('by_userId_and_hasCompactState_and_status_and_scheduledStartAt', ['userId', 'hasCompactState', 'status', 'scheduledStartAt'])
    .index('by_userId_and_hasCompactState_and_schedulerVersion', ['userId', 'hasCompactState', 'schedulerVersion'])
    .index('by_owner_pilot_hasCompactState_schedulerVersion', ['userId', 'pilotScoped', 'hasCompactState', 'schedulerVersion'])
    .index('by_userId_hasCompactState_studyPlanRevisionId_schedulerVersion', ['userId', 'hasCompactState', 'studyPlanRevisionId', 'schedulerVersion'])
    .index('userIdHasCompactStateStatusCarriedPlanRevisionIdSchedulerVersion', ['userId', 'hasCompactState', 'status', 'carriedPlanRevisionId', 'schedulerVersion'])
    .index('ownerPilotHasCompactStatusCarriedSchedulerVersion', ['userId', 'pilotScoped', 'hasCompactState', 'status', 'carriedPlanRevisionId', 'schedulerVersion'])
    .index('by_userId_and_hasCompactState_and_status_and_schedulerVersion', ['userId', 'hasCompactState', 'status', 'schedulerVersion'])
    .index('by_owner_pilot_hasCompactState_status_schedulerVersion', ['userId', 'pilotScoped', 'hasCompactState', 'status', 'schedulerVersion'])
    .index('by_userId_status_assessmentPurpose_carriedPlanRevisionId', ['userId', 'status', 'assessmentPurpose', 'carriedPlanRevisionId'])
    .index('by_userId_and_hasCompactState_and_carriedPlanRevisionId', ['userId', 'hasCompactState', 'carriedPlanRevisionId']),
  learnSessionStates: defineTable({ ...studySessionFields, teachingExecutionRef: teachingExecutionRefField, sessionId: v.id('studySessions'), sessionCreatedAt: v.number(), fixed: v.boolean() })
    .index('by_userId', ['userId'])
    .index('by_sessionId', ['sessionId'])
    .index('by_userId_and_fixed', ['userId', 'fixed'])
    .index('by_userId_and_studyPlanRevisionId_and_fixed', ['userId', 'studyPlanRevisionId', 'fixed'])
    .index('by_userId_and_carriedPlanRevisionId', ['userId', 'carriedPlanRevisionId'])
    .index('by_userId_and_status_and_fixed_and_carriedPlanRevisionId', ['userId', 'status', 'fixed', 'carriedPlanRevisionId'])
    .index('by_owner_pilot_status_fixed_carriedPlanRevisionId', ['userId', 'pilotScoped', 'status', 'fixed', 'carriedPlanRevisionId'])
    .index('by_userId_and_status_and_scheduledStartAt', ['userId', 'status', 'scheduledStartAt']),
  learnPlanCommandReceipts: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), idempotencyKey: v.string(), command: v.string(), requestFingerprint: v.string(), response: v.string(), publicSourceAuditStatus: v.optional(v.union(v.literal('web_tracked'), v.literal('not_web'))), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number() }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_command_and_publicSourceAuditStatus', ['command', 'publicSourceAuditStatus']),
  learnPlanAuditEvents: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')), studySessionId: v.optional(v.id('studySessions')), reasonCode: v.string(), details: v.string(), createdAt: v.number() }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_studyPlanRevisionId', ['userId', 'studyPlanRevisionId']),
  studySessionRetrievalObjectives: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), studySessionId: v.id('studySessions'), objectiveId: v.id('learnObjectives'), order: v.number(), selectionMode: v.optional(v.union(v.literal('prior_exposure'), v.literal('prerequisite_review'), v.literal('legacy'))), priorDeliveryExposureId: v.optional(v.id('learnAssessmentExposures')), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_studySessionId_and_order', ['userId', 'studySessionId', 'order']),
  sessionContent: defineTable({ ...measurementStorage.optionalAssessmentReferenceFields, pilotSpaceId: v.optional(v.id('learningVoids')), userId: v.string(), studySessionId: v.id('studySessions'), studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), objectiveId: v.optional(v.id('learnObjectives')), revision: v.number(), status: v.union(v.literal('draft'), v.literal('ready'), v.literal('published'), v.literal('superseded')), contentVersion: v.optional(v.union(v.literal('learn-v2.session-content.v1'), v.literal('learn-v2.session-content.v2'))), proseCoverageVersion: v.optional(v.literal('learn-v2.prose-coverage.v1')), richContentVersion: v.optional(v.literal('learn.rich-content.v1')), briefSnapshotId: v.optional(v.id('learnLearnerBriefSnapshots')), surfaceManifestDigest: v.optional(v.string()), verifierRequestDigest: v.optional(v.string()), verificationReceipt: v.optional(learnSessionContentVerificationReceiptValidator), remediationManifestJson: v.optional(v.string()), teachingAvailability: v.optional(learnTeachingAvailabilityValidator), assessmentEligibility: v.optional(learnAssessmentEligibilityValidator), retrievalApplicability: v.optional(learnRetrievalStatusValidator), hasLearnerBriefDependencies: v.optional(v.literal(true)), publicSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))), publicSourceAuditStatus: v.optional(v.union(v.literal('web_tracked'), v.literal('folder_only'), v.literal('incomplete_lineage'))), inputDigest: v.optional(v.string()), candidateDigest: v.optional(v.string()), providerModel: v.optional(v.string()), modelRoutingVersion: v.optional(v.string()), providerRequestId: v.optional(v.string()), assessmentRubricSnapshot: v.optional(v.string()), generatorVersion: v.optional(v.string()), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number(), publishedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_userId_and_pilotSpaceId', ['userId', 'pilotSpaceId']).index('by_userId_and_pilotSpaceId_and_assessmentPurpose', ['userId', 'pilotSpaceId', 'assessmentPurpose']).index('by_userId_and_studySessionId_and_revision', ['userId', 'studySessionId', 'revision']).index('by_userId_and_status', ['userId', 'status']).index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId']).index('by_status_and_publicSourceAuditStatus', ['status', 'publicSourceAuditStatus']),
  sessionContentBlocks: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), sessionContentId: v.id('sessionContent'), order: v.number(), kind: v.string(), content: v.optional(v.string()), claimOrdersJson: v.optional(v.string()), surfaceId: v.optional(v.string()), surfaceRole: v.optional(learnSurfaceRoleValidator), surfacePath: v.optional(v.string()), targetObjectiveId: v.optional(v.id('learnObjectives')), caseRole: v.optional(learnSurfaceCaseRoleValidator), caseAlias: v.optional(v.string()), releaseBoundary: v.optional(learnSurfaceReleaseBoundaryValidator), provenanceTier: v.optional(learnClaimProvenanceTierValidator), richBodyJson: v.optional(v.string()), canonicalTextDigest: v.optional(v.string()), bindingManifestJson: v.optional(v.string()), fadedPracticeJson: v.optional(v.string()), feedbackMode: v.optional(v.literal('reference_comparison')), evaluationStatus: v.optional(v.literal('not_evaluated')) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_sessionContentId_and_order', ['userId', 'sessionContentId', 'order']),
  sessionContentClaims: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), sessionContentId: v.id('sessionContent'), order: v.number(), claim: v.string(), verifierVersion: v.optional(v.string()), confidence: v.optional(v.number()), provenanceTier: v.optional(learnClaimProvenanceTierValidator), evidenceGroup: v.optional(learnClaimEvidenceGroupValidator), targetObjectiveId: v.optional(v.id('learnObjectives')), t1AttributionDigest: v.optional(v.string()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_sessionContentId_and_order', ['userId', 'sessionContentId', 'order']),
  // V2-only provider projection ledger. External values and opaque private
  // metadata never leave server-owned functions or redacted export.
  calendarProjections: defineTable({
    userId: v.string(),
    calendarConnectionId: v.optional(v.id('calendarConnections')),
    studySessionId: v.id('studySessions'),
    studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')),
    pinnedPlanRevision: v.optional(v.number()),
    pinnedSessionRevision: v.optional(v.number()),
    provider: v.optional(v.literal('google')),
    externalEventId: v.optional(v.string()),
    status: v.union(v.literal('pending_projection'), v.literal('reserving'), v.literal('creating'), v.literal('projected'), v.literal('failed'), v.literal('reconciliation_needed'), v.literal('disconnecting')),
    privateMetadata: v.optional(v.string()),
    providerEtag: v.optional(v.string()),
    providerVersion: v.optional(v.string()),
    createdAt: v.optional(v.number()),
    updatedAt: v.optional(v.number()),
    providerCreateLeaseToken: v.optional(v.string()),
    providerCreateLeaseExpiresAt: v.optional(v.number()),
    providerCreateSettleAfter: v.optional(v.number()),
    projectedAt: v.optional(v.number()),
    lastProviderUpdatedAt: v.optional(v.number()),
  }).index('by_userId', ['userId']).index('by_userId_and_studySessionId', ['userId', 'studySessionId']).index('by_userId_and_provider_and_externalEventId', ['userId', 'provider', 'externalEventId']).index('by_calendarConnectionId', ['calendarConnectionId']).index('by_calendarConnectionId_and_status', ['calendarConnectionId', 'status']).index('by_connectionId_and_status_and_createLeaseExpiresAt', ['calendarConnectionId', 'status', 'providerCreateLeaseExpiresAt']).index('by_calendarConnectionId_and_status_and_providerCreateSettleAfter', ['calendarConnectionId', 'status', 'providerCreateSettleAfter']),
  // A proposal is intentionally not a plan revision. Provider changes are a
  // hint for the owner to resolve; Budds remains authoritative until then.
  calendarReconciliationProposals: defineTable({
    userId: v.string(), calendarConnectionId: v.id('calendarConnections'), projectionId: v.id('calendarProjections'),
    kind: v.union(v.literal('moved'), v.literal('deleted'), v.literal('conflict')), status: v.union(v.literal('open'), v.literal('rejected'), v.literal('expired')),
    expectedPlanRecordRevision: v.number(), expectedSessionRevision: v.number(), providerUpdatedAt: v.optional(v.number()),
    proposedStartAt: v.optional(v.number()), proposedEndAt: v.optional(v.number()),
    expiresAt: v.number(), resolvedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(),
  }).index('by_userId', ['userId']).index('by_userId_and_status', ['userId', 'status']).index('by_userId_and_status_and_expiresAt', ['userId', 'status', 'expiresAt']).index('by_calendarConnectionId', ['calendarConnectionId']).index('by_projectionId_and_status', ['projectionId', 'status']).index('by_status_and_expiresAt', ['status', 'expiresAt']),
  calendarWebhookReceipts: defineTable({
    userId: v.string(), calendarConnectionId: v.id('calendarConnections'), channelId: v.string(), messageNumber: v.string(), messageNumberOrder: v.string(), receivedAt: v.number(),
  }).index('by_userId', ['userId']).index('by_calendarConnectionId', ['calendarConnectionId']).index('by_calendarConnectionId_and_channelId_and_messageNumber', ['calendarConnectionId', 'channelId', 'messageNumber']).index('by_calendarConnectionId_and_channelId_and_messageNumberOrder', ['calendarConnectionId', 'channelId', 'messageNumberOrder']).index('by_receivedAt', ['receivedAt']),
  calendarWatchChannels: defineTable({
    userId: v.string(), calendarConnectionId: v.id('calendarConnections'), channelId: v.string(), resourceId: v.string(), tokenHash: v.string(), expiresAt: v.number(),
    status: v.union(v.literal('current'), v.literal('pending_stop'), v.literal('stopped')), createdAt: v.number(), updatedAt: v.number(),
  }).index('by_userId', ['userId']).index('by_status', ['status']).index('by_calendarConnectionId', ['calendarConnectionId']).index('by_calendarConnectionId_and_status', ['calendarConnectionId', 'status']).index('by_calendarConnectionId_and_channelId', ['calendarConnectionId', 'channelId']),
  reminderPolicies: defineTable({ userId: v.string(), learningVoidId: v.id('learningVoids'), timezone: v.string(), channel: v.string() }).index('by_userId', ['userId']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  searchQuotaBuckets: defineTable({
    userId: v.string(),
    learningVoidId: v.optional(v.id('learningVoids')),
    provider: v.literal('tavily_free'),
    scopeKind: v.union(v.literal('product_month'), v.literal('product_day'), v.literal('user_day'), v.literal('learning_void_broad')),
    scopeKey: v.string(),
    periodKey: v.string(),
    limit: v.number(),
    providerUsageBaseline: v.optional(v.number()),
    reservedCredits: v.number(),
    consumedCredits: v.number(),
    revision: v.number(),
    reconciliationStatus: v.union(v.literal('matched'), v.literal('review_required')),
    circuitReason: v.optional(v.union(v.literal('usage_policy'), v.literal('usage_drift'), v.literal('dispatch_uncertain'))),
    circuitReservationId: v.optional(v.id('searchReservations')),
    providerReportedUsage: v.optional(v.number()),
    providerReportedUsageObservedAt: v.optional(v.number()),
    lastReconciledAt: v.optional(v.number()),
    activeDispatchReservationId: v.optional(v.id('searchReservations')),
    activeDispatchLeaseExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_userId', ['userId'])
    .index('by_provider_and_scopeKind_and_scopeKey_and_periodKey', ['provider', 'scopeKind', 'scopeKey', 'periodKey'])
    .index('by_userId_and_provider_and_periodKey', ['userId', 'provider', 'periodKey'])
    .index('by_userId_and_learningVoidId_and_periodKey', ['userId', 'learningVoidId', 'periodKey'])
    .index('by_provider_and_reconciliationStatus_and_periodKey', ['provider', 'reconciliationStatus', 'periodKey']),
  searchReservations: defineTable({
    userId: v.string(),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    expectedVoidRevision: v.number(),
    expectedBlueprintRecordRevision: v.number(),
    voidScopeKey: v.string(),
    provider: v.literal('tavily_free'),
    searchClass: v.literal('broad'),
    status: v.union(v.literal('reserved'), v.literal('consumed'), v.literal('released')),
    dispatchState: v.union(v.literal('not_started'), v.literal('started')),
    reconciliationRequired: v.boolean(),
    productMonthBucketId: v.id('searchQuotaBuckets'),
    productDayBucketId: v.id('searchQuotaBuckets'),
    userDayBucketId: v.id('searchQuotaBuckets'),
    learningVoidBucketId: v.id('searchQuotaBuckets'),
    productMonthPeriodKey: v.string(),
    productDayPeriodKey: v.string(),
    userDayPeriodKey: v.string(),
    learningVoidPeriodKey: v.literal('lifetime'),
    expectedCredits: v.literal(1),
    idempotencyKeyHash: v.optional(v.string()),
    requestFingerprint: v.optional(v.string()),
    queryDigest: v.optional(v.string()),
    executionTokenHash: v.string(),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
    dispatchedAt: v.optional(v.number()),
    settledAt: v.optional(v.number()),
    outcomeCode: v.optional(v.string()),
    providerRequestIdHash: v.optional(v.string()),
    reconciliationKeyHash: v.optional(v.string()),
    reconciliationRequestFingerprint: v.optional(v.string()),
    providerUsageBeforeDispatch: v.optional(v.number()),
    ownerDeletedAt: v.optional(v.number()),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_status_and_dispatchState', ['userId', 'status', 'dispatchState'])
    .index('by_provider_and_status_and_dispatchState_and_expiresAt', ['provider', 'status', 'dispatchState', 'expiresAt'])
    .index('by_provider_and_reconciliationRequired_and_updatedAt', ['provider', 'reconciliationRequired', 'updatedAt']),
  learnJobs: defineTable({ pilotScoped: v.optional(v.literal(true)), ...measurementStorage.optionalMeasurementJobFields, ...adaptiveProviderJobFields, userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), studyPlanRevisionId: v.optional(v.id('studyPlanRevisions')), studySessionId: v.optional(v.id('studySessions')), adaptiveThreadId: v.optional(v.id('learningThreads')), adaptiveActivityId: v.optional(v.id('learningThreadActivities')), type: v.string(), status: v.union(v.literal('queued'), v.literal('leased'), v.literal('running'), v.literal('awaiting_approval'), v.literal('blocked'), v.literal('succeeded'), v.literal('failed'), v.literal('cancelled')), revision: v.number(), idempotencyKey: v.string(), requestFingerprint: v.optional(v.string()), inputDigest: v.optional(v.string()), candidateDigest: v.optional(v.string()), expectedVoidRevision: v.optional(v.number()), expectedBlueprintRecordRevision: v.optional(v.number()), expectedSessionRevision: v.optional(v.number()), attempts: v.optional(v.number()), providerEnabled: v.optional(v.boolean()), providerVersion: v.optional(v.string()), providerModel: v.optional(v.string()), providerPolicyVersion: v.optional(v.string()), providerRequestVersion: v.optional(v.string()), providerJobVersion: v.optional(v.string()), providerPayloadPolicyVersion: v.optional(v.string()), providerLogPolicyVersion: v.optional(v.string()), providerRetentionPolicyVersion: v.optional(v.string()), providerDeletionPolicyVersion: v.optional(v.string()), providerTimeoutPolicyVersion: v.optional(v.string()), providerQuotaPolicyVersion: v.optional(v.string()), providerPilotManifestVersion: v.optional(v.string()), providerRequestDigest: v.optional(v.string()), providerRequestBytes: v.optional(v.number()), providerMaxRequestBytes: v.optional(v.number()), providerMaxResponseBytes: v.optional(v.number()), providerMaxOutputTokens: v.optional(v.number()), providerTimeoutMs: v.optional(v.number()), providerCostCeilingUsd: v.optional(v.number()), providerResponseId: v.optional(v.string()), providerResponseModel: v.optional(v.string()), heldOutApplicationRequestDigest: v.optional(v.string()), heldOutApplicationResponseId: v.optional(v.string()), heldOutApplicationResponseModel: v.optional(v.string()), modelRoutingVersion: v.optional(v.string()), dispatchRouteSnapshot: v.optional(learnDispatchRouteSnapshotValidator), scorerEpoch: v.optional(v.string()), scorerVersion: v.optional(v.string()), providerGuardModel: v.optional(v.string()), guardResponseId: v.optional(v.string()), providerTieBreakerModel: v.optional(v.string()), tieBreakerResponseId: v.optional(v.string()), providerReservedCallCount: v.optional(v.number()), dispatchSupportingSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))), publicSourceAuditStatus: v.optional(v.union(v.literal('web_tracked'), v.literal('not_web'))), followUpJobId: v.optional(v.id('learnJobs')), fallbackScheduledId: v.optional(v.id('_scheduled_functions')), leaseToken: v.optional(v.string()), leaseExpiresAt: v.optional(v.number()), checkpoint: v.optional(v.string()), terminalReason: v.optional(v.string()), briefSnapshotId: v.optional(v.id('learnLearnerBriefSnapshots')), commandIntentDigest: v.optional(v.string()), verifierRequestDigest: v.optional(v.string()), verifierModel: v.optional(v.string()), verifierObservedModel: v.optional(v.string()), verifierResponseId: v.optional(v.string()), reconciliationState: v.optional(v.union(v.literal('not_required'), v.literal('required'), v.literal('reconciled_no_candidate'), v.literal('reconciled_candidate'))), reconciliationRequestDigest: v.optional(v.string()), reconciliationRecordDigest: v.optional(v.string()), teachingExecutionRef: teachingExecutionRefField, createdAt: v.optional(v.number()), updatedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']).index('by_userId_and_status_and_leaseExpiresAt', ['userId', 'status', 'leaseExpiresAt']).index('by_status_and_leaseExpiresAt', ['status', 'leaseExpiresAt']).index('by_type_and_status_and_leaseExpiresAt', ['type', 'status', 'leaseExpiresAt']).index('by_userId_and_learningVoidId_and_type', ['userId', 'learningVoidId', 'type']).index('by_userId_and_blueprintRevisionId_and_type_and_status', ['userId', 'blueprintRevisionId', 'type', 'status']).index('by_userId_and_blueprintId_and_type_and_status_and_terminalReason', ['userId', 'blueprintRevisionId', 'type', 'status', 'terminalReason']).index('by_userId_and_studySessionId_and_type_and_status', ['userId', 'studySessionId', 'type', 'status']).index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId']).index('by_status_and_publicSourceAuditStatus', ['status', 'publicSourceAuditStatus']),
  // Exact-once lifecycle responses survive later transitions; it is included
  // in redacted owner export and account deletion like every V2 table.
  learnLifecycleReceipts: defineTable({ pilotScoped: v.optional(v.literal(true)), userId: v.string(), learningVoidId: v.id('learningVoids'), idempotencyKey: v.string(), command: v.string(), requestFingerprint: v.string(), revision: v.number(), status: v.optional(v.union(v.literal('draft'), v.literal('sourcing'), v.literal('source_review'), v.literal('map_review'), v.literal('calibration'), v.literal('plan_review'), v.literal('scheduled'), v.literal('active'), v.literal('completed'), v.literal('paused'), v.literal('needs_attention'), v.literal('failed'), v.literal('archived'), v.literal('accepted'), v.literal('superseded'))), blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')), blueprintRevisionOrdinal: v.optional(v.number()), blueprintRecordRevision: v.optional(v.number()), teachingExecutionRef: teachingExecutionRefField, createdAt: v.number() }).index('by_userId', ['userId']).index('by_owner_pilot', ['userId', 'pilotScoped']).index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  // Folder manifests freeze owner-authorized V1 document revisions for one
  // editable Blueprint revision. Queue cursors keep traversal transactional.
  learnFolderSourceManifests: defineTable({ userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), rootFolderId: v.id('folders'), expectedVoidRevision: v.number(), expectedBlueprintRecordRevision: v.number(), recordRevision: v.number(), status: v.union(v.literal('capturing'), v.literal('frozen'), v.literal('failed')), coverage: v.union(v.literal('empty'), v.literal('gap'), v.literal('partial'), v.literal('complete')), failureReason: v.optional(v.string()), idempotencyKey: v.string(), requestFingerprint: v.string(), explicitDocumentIds: v.array(v.id('documents')), explicitDocumentCursor: v.number(), nextFolderOrder: v.number(), nextEntryOrder: v.number(), entryCount: v.number(), availableCount: v.number(), unavailableCount: v.number(), createdAt: v.number(), frozenAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_userId_and_idempotencyKey', ['userId', 'idempotencyKey']).index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']).index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId']),
  learnFolderSourceManifestFolders: defineTable({ userId: v.string(), manifestId: v.id('learnFolderSourceManifests'), folderId: v.optional(v.id('folders')), parentFolderId: v.optional(v.id('folders')), name: v.optional(v.string()), folderRevision: v.string(), depth: v.number(), order: v.number(), stage: v.union(v.literal('children'), v.literal('documents'), v.literal('complete')), childCursor: v.optional(v.string()), documentCursor: v.optional(v.string()), documentCount: v.number(), evidencePurgedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_userId_and_manifestId_and_folderId', ['userId', 'manifestId', 'folderId']).index('by_userId_and_manifestId_and_stage_and_order', ['userId', 'manifestId', 'stage', 'order']).index('by_userId_and_manifestId_and_order', ['userId', 'manifestId', 'order']).index('by_userId_and_folderId_and_evidencePurgedAt', ['userId', 'folderId', 'evidencePurgedAt']),
  learnFolderSourceManifestEntries: defineTable({ userId: v.string(), manifestId: v.id('learnFolderSourceManifests'), order: v.number(), documentId: v.optional(v.id('documents')), folderId: v.optional(v.id('folders')), folderRevision: v.string(), sourceIdentityId: v.id('learnSourceIdentities'), sourceSnapshotId: v.id('learnSourceSnapshots'), contentHash: v.optional(v.string()), documentRevision: v.optional(v.string()), availability: v.union(v.literal('available'), v.literal('unavailable')), unavailableReason: v.optional(v.union(v.literal('processing'), v.literal('failed'), v.literal('missing_object_key'), v.literal('invalid_content_hash'), v.literal('invalid_source_revision'), v.literal('source_deleted'), v.literal('access_lost'), v.literal('policy_denied'))), evidencePurgedAt: v.optional(v.number()) }).index('by_userId', ['userId']).index('by_userId_and_manifestId_and_order', ['userId', 'manifestId', 'order']).index('by_userId_and_manifestId_and_documentId', ['userId', 'manifestId', 'documentId']).index('by_userId_and_sourceIdentityId_and_evidencePurgedAt', ['userId', 'sourceIdentityId', 'evidencePurgedAt']),

  accountDeletionJobs: defineTable({
    pilotRetirementPending: v.optional(v.boolean()),
    userId: v.string(),
    status: v.union(v.literal('active'), v.literal('complete')),
    phase: v.union(
      v.literal('documents'),
      v.literal('messages'),
      v.literal('conversations'),
      v.literal('attemptAnswers'),
      v.literal('quizAttempts'),
      v.literal('quizQuestions'),
      v.literal('quizzes'),
      v.literal('flashcards'),
      v.literal('flashcardSets'),
      v.literal('flashcardRoomCards'),
      v.literal('flashcardVersionCards'),
      v.literal('flashcardRoomVersions'),
      v.literal('flashcardRooms'),
      v.literal('learnProfile'),
      v.literal('reviewItems'),
      v.literal('reviewSessions'),
      v.literal('calendarEvents'),
      v.literal('calendarCleanupJobs'),
      v.literal('calendarConnections'),
      v.literal('courseSourceDocs'),
      v.literal('courseSections'),
      v.literal('courseDeletionJobs'),
      v.literal('courses'),
      v.literal('learnV2'),
      v.literal('audioMetadata'),
      v.literal('audioJobTurns'),
      v.literal('audioJobs'),
      v.literal('audioRooms'),
      v.literal('rateLimitBuckets'),
      v.literal('tasks'),
      v.literal('folders'),
      v.literal('user'),
      v.literal('waitingExternal'),
      v.literal('complete'),
    ),
    activeParentId: v.optional(v.string()),
    startedAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
  })
    .index('by_userId', ['userId'])
    .index('by_updatedAt', ['updatedAt'])
    .index('by_status_and_updatedAt', ['status', 'updatedAt']),

  // Inactive Phase C storage. Current players retain their legacy contracts.
  learnMeasurementReportCells: defineTable(measurementStorage.reportCellFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_reportRunId_and_sequence', ['userId', 'reportRunId', 'sequence'])
    .index('by_reportRunId_and_sequence', ['reportRunId', 'sequence'])
    .index('by_userId_and_reportRunId_and_cellKey', ['userId', 'reportRunId', 'cellKey']),
  learnMeasurementReportRows: defineTable(measurementStorage.reportRowFields)
    .index('by_userId_and_invalidatedAt', ['userId', 'invalidatedAt'])
    .index('by_userId_and_invalidatedAt_and_createdAt', ['userId', 'invalidatedAt', 'createdAt'])
    .index('by_userId', ['userId'])
    .index('by_reportRunId_and_sequence', ['reportRunId', 'sequence'])
    .index('by_userId_and_reportRunId_and_sequence', ['userId', 'reportRunId', 'sequence'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_assignmentId_and_horizonDays', ['userId', 'assignmentId', 'horizonDays']),
  learnMeasurementReportAccessAudits: defineTable({
    userId: v.string(), reportRunId: v.union(v.id('learnMeasurementReportRuns'), v.null()),
    action: v.union(v.literal('request'), v.literal('refresh'), v.literal('manifest'), v.literal('page'), v.literal('export'), v.literal('download')),
    status: v.union(v.literal('requested'), v.literal('disabled'), v.literal('unavailable'), v.literal('building'), v.literal('failed'), v.literal('stale'), v.literal('sealed'), v.literal('read'), v.literal('aggregate_page')),
    createdAt: v.number(),
  }).index('by_userId', ['userId']).index('by_userId_and_createdAt', ['userId', 'createdAt']).index('by_createdAt', ['createdAt']),
  learnMeasurementReportRuns: defineTable(measurementStorage.reportRunFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_status_and_createdAt', ['userId', 'status', 'createdAt'])
    .index('by_userId_and_epoch_and_cutoff', ['userId', 'epoch', 'cutoff'])
    .index('by_userId_and_cohortVersion_and_epoch_and_createdAt', ['userId', 'cohortVersion', 'epoch', 'createdAt'])
    .index('by_userId_cohort_epoch_approvalDigest_status_range_code_cutoff', ['userId', 'cohortVersion', 'epoch', 'approvalDigest', 'status', 'enrollmentStartAt', 'enrollmentEndAt', 'codeVersion', 'cutoff'])
    .index('by_userId_cohort_epoch_approvalDigest_status_progressDeadlineAt', ['userId', 'cohortVersion', 'epoch', 'approvalDigest', 'status', 'progressDeadlineAt']),
  learnMeasurementReportViewerGrants: defineTable(measurementStorage.reportViewerGrantFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_cohortVersion_and_epoch', ['userId', 'cohortVersion', 'epoch'])
    .index('by_userId_and_status_and_expiresAt', ['userId', 'status', 'expiresAt'])
    .index('by_userId_and_cohortVersion_and_epoch_and_status_and_expiresAt', ['userId', 'cohortVersion', 'epoch', 'status', 'expiresAt'])
    .index('by_expiresAt', ['expiresAt']),
  learnPostSealSourceLinks: defineTable(measurementStorage.postSealSourceLinkFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_target_teachingSourceId', ['userId', 'target.teachingSourceId'])
    .index('by_userId_and_target_practiceBindingId', ['userId', 'target.practiceBindingId'])
    .index('by_userId_and_target_helpReceiptId', ['userId', 'target.helpReceiptId'])
    .index('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_dependency_sourceExcerptId_and_invalidatedAt', ['userId', 'dependency.sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_dependency_documentId_and_invalidatedAt', ['userId', 'dependency.documentId', 'invalidatedAt'])
    .index('by_userId_and_dependency_folderId_and_invalidatedAt', ['userId', 'dependency.folderId', 'invalidatedAt']),
  learnPostSealHelpReceipts: defineTable(measurementStorage.postSealHelpReceiptFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_responseSlotId_and_assistanceSequence', ['userId', 'responseSlotId', 'assistanceSequence'])
    .index('by_userId_and_practiceBindingId', ['userId', 'practiceBindingId'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_authorizationId', ['userId', 'authorizationId']),
  learnPostSealPracticeBindings: defineTable(measurementStorage.postSealPracticeBindingFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_responseSlotId', ['userId', 'responseSlotId'])
    .index('by_userId_and_practiceCaseId', ['userId', 'practiceCaseId']),
  learnPostSealTeachingSources: defineTable(measurementStorage.postSealTeachingSourceValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_attemptId', ['userId', 'attemptId']),
  learnResponseBodies: defineTable(measurementStorage.responseBodyValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learnResponseEvidenceLinks: defineTable(measurementStorage.responseEvidenceLinkFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_dependency_documentId_and_invalidatedAt', ['userId', 'dependency.documentId', 'invalidatedAt'])
    .index('by_userId_and_dependency_folderId_and_invalidatedAt', ['userId', 'dependency.folderId', 'invalidatedAt']),
  learnResponseIntegrityEvents: defineTable(measurementStorage.responseIntegrityFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_submissionId_and_sequence', ['userId', 'submissionId', 'sequence'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learnResponseCommandReceipts: defineTable(measurementStorage.responseReceiptValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_pilotScoped', ['userId', 'pilotScoped'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_expiresAt', ['expiresAt'])
    .index('by_result_kind_and_expiresAt', ['result.kind', 'expiresAt'])
    .index('by_userId_and_result_kind_and_expiresAt', ['userId', 'result.kind', 'expiresAt']),
  learnScoringExecutions: defineTable(measurementStorage.scoringExecutionFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_jobId_and_dispatchOrdinal', ['userId', 'jobId', 'dispatchOrdinal'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnResponses: defineTable(measurementStorage.responseValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_flow_and_assessmentPins_kind_and_acceptedAt', ['userId', 'flow', 'assessmentPins.kind', 'acceptedAt'])
    .index('by_owner_flow_assessmentKind_pilotScoped_acceptedAt', ['userId', 'flow', 'assessmentPins.kind', 'pilotScoped', 'acceptedAt'])
    .index('by_userId_and_contextPins_canvas_threadId_and_acceptedAt', ['userId', 'contextPins.canvas.threadId', 'acceptedAt'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_responseSlotId', ['userId', 'responseSlotId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_contextPins_studySessionId', ['userId', 'contextPins.studySessionId'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learnResponseSlots: defineTable(measurementStorage.responseSlotValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_activityId', ['userId', 'activityId'])
    .index('by_userId_and_contextPins_canvas_activityId', ['userId', 'contextPins.canvas.activityId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_contextPins_studySessionId', ['userId', 'contextPins.studySessionId'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_userId_and_slotKey', ['userId', 'slotKey']),
  learnAssessmentOpportunities: defineTable(measurementStorage.assessmentOpportunityFields)
    .index('by_userId_and_pilotScoped', ['userId', 'pilotScoped'])
    .index('by_userId_and_pilotDeliverySessionId', ['userId', 'pilotDeliverySessionId'])
    .index('userIdLearningVoidIdStudyPlanIdWorkPlanPinIdContextKindPhase', ['userId', 'learningVoidId', 'contextPins.studyPlanId', 'workPlanPinId', 'contextPins.kind', 'phase'])
    .index('byUserIdTodayAdmissionPlanVersionKindPhaseCloseAtDelayedCheckId', ['userId', 'todayAdmission', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'])
    .index('by_userId_and_todayAdmission_and_closeAt_and_delayedCheckId', ['userId', 'todayAdmission', 'closeAt', 'delayedCheckId'])
    .index('by_userId_and_todayAdmission_and_openAt', ['userId', 'todayAdmission', 'openAt'])
    .index('by_userId_todayAdmission_phase_purpose_kind_closeAt', ['userId', 'todayAdmission', 'phase', 'purpose.kind', 'closeAt'])
    .index('by_userId_canvasPlan_purpose_phase_closeAt_delayedCheckId', ['userId', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'])
    .index('by_owner_pilot_canvasPlan_purpose_phase_closeAt_delayedCheckId', ['userId', 'pilotScoped', 'contextPins.canvas.planVersion', 'purpose.kind', 'phase', 'closeAt', 'delayedCheckId'])
    .index('by_userId_and_objectiveId_and_firstSlotEpoch_and_openAt', ['userId', 'objectiveId', 'firstSlotEpoch', 'openAt'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_phase', ['userId', 'phase'])
    .index('by_userId_and_contextPins_canvas_activityId', ['userId', 'contextPins.canvas.activityId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_contextPins_studySessionId', ['userId', 'contextPins.studySessionId'])
    .index('by_userId_and_assignmentId_and_horizonDays', ['userId', 'assignmentId', 'horizonDays'])
    .index('by_userId_and_delayedCheckId', ['userId', 'delayedCheckId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_phase_and_dueAt', ['phase', 'dueAt'])
    .index('by_phase_and_openAt', ['phase', 'openAt'])
    .index('by_phase_and_closeAt', ['phase', 'closeAt'])
    .index('by_userId_and_phase_and_openAt', ['userId', 'phase', 'openAt'])
    .index('by_userId_and_phase_and_openAt_and_delayedCheckId', ['userId', 'phase', 'openAt', 'delayedCheckId'])
    .index('by_owner_pilot_cancelled_phase_openAt_delayedCheckId', ['userId', 'pilotScoped', 'pilotLearnerCancelledAt', 'phase', 'openAt', 'delayedCheckId'])
    .index('byTodayAdmissionWorkPlanPinIdPhaseContextKindPurposeKindCloseAt',
      ['todayAdmission', 'workPlanPinId', 'phase', 'contextPins.kind', 'purpose.kind', 'closeAt'])
    .index('by_userId_and_phase_and_closeAt', ['userId', 'phase', 'closeAt'])
    .index('by_owner_pilot_phase_closeAt', ['userId', 'pilotScoped', 'phase', 'closeAt'])
    .index('by_userId_phase_pilotLearnerCancelledAt_closeAt', ['userId', 'phase', 'pilotLearnerCancelledAt', 'closeAt'])
    .index('by_userId_pilotScoped_phase_pilotLearnerCancelledAt_closeAt', ['userId', 'pilotScoped', 'phase', 'pilotLearnerCancelledAt', 'closeAt'])
    .index('by_userId_and_firstCheckClaim_claimKey_and_checkSequence', ['userId', 'firstCheckClaim.claimKey', 'checkSequence']),
  learnMeasurementTodayLedgers: defineTable(measurementStorage.todayAdmissionLedgerFields)
    .index('by_userId', ['userId']),
  learnMeasurementTodayAuthorities: defineTable(measurementStorage.todayAuthorityFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementTodayWindowEvents: defineTable(measurementStorage.todayWindowEventValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_opportunityId_and_eventKey', ['userId', 'opportunityId', 'eventKey'])
    .index('by_userId_and_opportunityId_and_kind_and_effectiveAt', ['userId', 'opportunityId', 'kind', 'effectiveAt']),
  learnMeasurementTodayAvailability: defineTable({ startedAt: v.number(), endedAt: v.optional(v.number()), operatorPaused: v.optional(v.literal(true)),
    resumedAfterShutdown: v.optional(v.literal(true)) }).index('by_endedAt', ['endedAt']),
  learnMeasurementTodayAvailabilityEnds: defineTable({ generationId: v.id('learnMeasurementTodayAvailability'), effectiveAt: v.number() })
    .index('by_generationId', ['generationId']).index('by_effectiveAt', ['effectiveAt']),
  learnMeasurementTodayCoverage: defineTable({ startedAt: v.number(), endsAt: v.number(), allGatesOn: v.boolean(),
    protocolDigest: v.optional(v.string()), canvasGateDigest: v.optional(v.string()), surface: v.optional(v.literal('canvas')), canvasSubject: v.optional(v.string()),
    rollbackGenerationId: v.optional(v.id('learnMeasurementTodayAvailability')) })
    .index('by_startedAt', ['startedAt']).index('by_endsAt', ['endsAt']).index('by_surface_and_startedAt', ['surface', 'startedAt'])
    .index('by_rollbackGenerationId_and_endsAt', ['rollbackGenerationId', 'endsAt'])
    .index('by_surface_and_canvasSubject_and_startedAt', ['surface', 'canvasSubject', 'startedAt'])
    .index('by_surface_and_canvasSubject_and_endsAt', ['surface', 'canvasSubject', 'endsAt'])
    .index('by_surface_and_canvasSubject_and_allGatesOn_and_endsAt', ['surface', 'canvasSubject', 'allGatesOn', 'endsAt']),
  learnMeasurementTodayCoverageState: defineTable({ key: v.literal('canvas_subjects'), subjects: v.array(v.string()) }).index('by_key', ['key']),
  learnMeasurementAssignments: defineTable(measurementStorage.measurementAssignmentValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_flow_and_entryPoint_and_status', ['userId', 'flow', 'entryPoint', 'status'])
    .index('by_userId_and_assignmentKey', ['userId', 'assignmentKey'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_epoch_and_createdAt', ['userId', 'epoch', 'createdAt'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId']),
  learnMeasurementSupports: defineTable(measurementStorage.measurementSupportFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_claimId', ['userId', 'claimId'])
    .index('by_userId_and_itemId', ['userId', 'itemId'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_sourceExcerptId_and_invalidatedAt', ['userId', 'sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementClaims: defineTable(measurementStorage.measurementClaimFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_itemId_and_order', ['userId', 'itemId', 'order'])
    .index('by_userId_and_scoringSpecId', ['userId', 'scoringSpecId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementScoringSpecs: defineTable(measurementStorage.measurementScoringSpecValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_itemId_and_revision', ['userId', 'itemId', 'revision'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementItems: defineTable(measurementStorage.measurementItemValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_familyId_and_familyRevision_and_formLabel', ['userId', 'familyId', 'familyRevision', 'formLabel'])
    .index('by_userId_and_itemKey_and_revision', ['userId', 'itemKey', 'revision'])
    .index('by_userId_and_caseId', ['userId', 'caseId'])
    .index('by_userId_and_caseId_and_status', ['userId', 'caseId', 'status'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementFamilies: defineTable(measurementStorage.measurementFamilyValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_familyKey_and_revision', ['userId', 'familyKey', 'revision'])
    .index('by_userId_and_pilotSpaceId_and_familyKey_and_revision', ['userId', 'pilotSpaceId', 'familyKey', 'revision'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId']),
  learnMeasurementValidations: defineTable(measurementStorage.measurementValidationFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_subject_caseId', ['userId', 'subject.caseId'])
    .index('by_userId_and_subject_itemId', ['userId', 'subject.itemId'])
    .index('by_userId_and_subject_familyId', ['userId', 'subject.familyId'])
    .index('by_userId_and_subject_scoringSpecId', ['userId', 'subject.scoringSpecId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnMeasurementReportFacts: defineTable(measurementStorage.reportFactFields)
    .index('by_userId_and_retiredThrough_and_sequence', ['userId', 'retiredThrough', 'sequence'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_sequence', ['userId', 'sequence'])
    .index('by_userId_and_fact_kind_and_sequence', ['userId', 'fact.kind', 'sequence'])
    .index('by_userId_and_epoch_and_sequence', ['userId', 'epoch', 'sequence'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_fact_assignmentId', ['userId', 'fact.assignmentId'])
    .index('by_userId_and_fact_assessmentOpportunityId', ['userId', 'fact.assessmentOpportunityId'])
    .index('by_userId_and_fact_submissionId', ['userId', 'fact.submissionId'])
    .index('by_fact_claimKey', ['fact.claimKey'])
    .index('by_fact_basisAttemptId', ['fact.basisAttemptId'])
    .index('by_userId_and_fact_objectiveId_and_fact_stratum_epoch', ['userId', 'fact.objectiveId', 'fact.stratum.epoch'])
    .index('by_fact_firstCheckOpportunityId', ['fact.firstCheckOpportunityId'])
    .index('by_fact_firstSlot_firstCheckOpportunityId', ['fact.firstSlot.firstCheckOpportunityId'])
    .index('by_fact_slot_firstCheckOpportunityId', ['fact.slot.firstCheckOpportunityId'])
    .index('by_userId_and_fact_kind', ['userId', 'fact.kind'])
    .index('by_userId_and_fact_claimKey_and_fact_claimSequence', ['userId', 'fact.claimKey', 'fact.claimSequence']),
  learnMeasurementSourceWatermarks: defineTable(measurementStorage.reportWatermarkFields)
    .index('by_createdAt', ['createdAt'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_sequence', ['userId', 'sequence']),
  learnMeasurementDueWorkCursors: defineTable({
    key: v.literal('delayed_checks'), through: v.union(v.number(), v.null()),
    leaseId: v.union(v.string(), v.null()), leaseExpiresAt: v.number(), updatedAt: v.number(),
  }).index('by_key', ['key']),
  learnMeasurementDueWork: defineTable({
    userId: v.string(), storageVersion: v.literal('learn-v2.measurement-storage.v1'), createdAt: v.number(), updatedAt: v.number(),
    pilotScoped: v.optional(v.literal(true)),
    learningVoidId: v.optional(v.id('learningVoids')), assignmentId: v.optional(v.id('learnMeasurementAssignments')),
    assessmentOpportunityId: v.optional(v.id('learnAssessmentOpportunities')), key: v.string(),
    kind: v.union(v.literal('owner'), v.literal('assignment'), v.literal('open'), v.literal('close'), v.literal('today_authority'), v.literal('today_close'), v.literal('today_retry'), v.literal('today_dependency'), v.literal('plan_pin_release')),
    state: v.union(v.literal('scheduled'), v.literal('pending'), v.literal('parked'), v.literal('terminal'), v.literal('observed'), v.literal('maintenance')),
    workPlanPinId: v.optional(v.id('learnPlanWorkPins')),
    dueAt: v.number(), nextAttemptAt: v.number(), attempts: v.number(), generation: v.number(),
    domainChecks: v.optional(v.number()), recoveryAttempts: v.optional(v.number()), inFlight: v.optional(v.boolean()),
    incompleteChecks: v.optional(v.number()),
    todayVerificationExhausted: v.optional(v.literal(true)),
    todayAuthorityChange: v.optional(v.object({ keys: v.array(v.string()), except: v.optional(v.id('learnAssessmentOpportunities')),
      scoped: v.optional(v.literal(true)) })),
    todayAuthorityId: v.optional(v.id('learnMeasurementTodayAuthorities')),
    indexingDocumentId: v.optional(v.id('documents')),
    invalidatedFamilyId: v.optional(v.id('learnMeasurementFamilies')),
    todayDeliveryInterrupted: v.optional(v.literal(true)),
    duringRollback: v.optional(v.literal(true)),
    previousScheduledFunctionId: v.optional(v.id('_scheduled_functions')),
    scheduledFunctionId: v.optional(v.id('_scheduled_functions')), reasonCode: v.optional(v.literal('retries_exhausted')),
    windowFaultAt: v.optional(v.number()),
    lastDispatchedAt: v.optional(v.number()), lastDispatchedGeneration: v.optional(v.number()),
    lastDispatchedFunctionId: v.optional(v.id('_scheduled_functions')),
    lastProcessedAt: v.optional(v.number()), lastProcessedGeneration: v.optional(v.number()),
    undeliveredDispatchAt: v.optional(v.number()),
    cursor: v.optional(v.string()), through: v.optional(v.number()), expectedSequence: v.optional(v.number()), coverageComplete: v.optional(v.boolean()),
    teachingExecutionRef: teachingExecutionRefField,
  }).index('by_userId', ['userId'])
    .index('by_owner_pilot', ['userId', 'pilotScoped'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_key', ['userId', 'key'])
    .index('by_userId_and_kind_and_dueAt', ['userId', 'kind', 'dueAt'])
    .index('by_userId_and_todayAuthorityId_and_dueAt', ['userId', 'todayAuthorityId', 'dueAt'])
    .index('by_userId_and_indexingDocumentId_and_dueAt', ['userId', 'indexingDocumentId', 'dueAt'])
    .index('by_userId_and_invalidatedFamilyId_and_dueAt', ['userId', 'invalidatedFamilyId', 'dueAt'])
    .index('by_kind_and_dueAt', ['kind', 'dueAt'])
    .index('by_kind_and_nextAttemptAt', ['kind', 'nextAttemptAt'])
    .index('by_kind_and_inFlight', ['kind', 'inFlight'])
    .index('by_kind_and_inFlight_and_dueAt', ['kind', 'inFlight', 'dueAt'])
    .index('by_duringRollback_and_nextAttemptAt', ['duringRollback', 'nextAttemptAt'])
    .index('by_duringRollback_and_inFlight', ['duringRollback', 'inFlight'])
    .index('by_userId_and_state_and_dueAt', ['userId', 'state', 'dueAt'])
    .index('by_state_and_nextAttemptAt', ['state', 'nextAttemptAt'])
    .index('by_nextAttemptAt', ['nextAttemptAt'])
    .index('by_inFlight', ['inFlight']),
  learnAssessmentExposures: defineTable(measurementStorage.assessmentExposureValidator)
    .index('by_userId_and_caseId_and_status_and_assessmentOpportunityId', ['userId', 'caseId', 'status', 'assessmentOpportunityId'])
    .index('by_userId', ['userId'])
    .index('by_userId_and_stimulusHash_and_caseId', ['userId', 'stimulusHash', 'caseId'])
    .index('by_userId_and_stimulusHash_and_serverTime', ['userId', 'stimulusHash', 'serverTime'])
    .index('by_userId_and_assignmentId_and_purpose_and_status_and_serverTime', ['userId', 'assignmentId', 'purpose', 'status', 'serverTime'])
    .index('by_userId_and_practiceHelp_responseSlotId', ['userId', 'practiceHelp.responseSlotId'])
    .index('by_userId_and_practiceHelp_practiceBindingId', ['userId', 'practiceHelp.practiceBindingId'])
    .index('by_userId_and_caseId_and_serverTime', ['userId', 'caseId', 'serverTime'])
    .index('by_userId_and_caseId_and_status', ['userId', 'caseId', 'status'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_deliveryReceiptHash', ['userId', 'deliveryReceiptHash'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status'])
    .index('by_userId_and_assessmentOpportunityId_and_status', ['userId', 'assessmentOpportunityId', 'status'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learnArtifactSourceLinks: defineTable(artifactLineage.artifactSourceLinkFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_lineageId', ['userId', 'lineageId'])
    .index('by_userId_and_dependency_sourceSnapshotId_and_invalidatedAt', ['userId', 'dependency.sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_dependency_sourceExcerptId_and_invalidatedAt', ['userId', 'dependency.sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_dependency_documentId_and_invalidatedAt', ['userId', 'dependency.documentId', 'invalidatedAt'])
    .index('by_userId_and_dependency_folderId_and_invalidatedAt', ['userId', 'dependency.folderId', 'invalidatedAt']),
  learnArtifactCaseBindings: defineTable(artifactLineage.artifactCaseBindingFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_lineageId', ['userId', 'lineageId'])
    .index('by_userId_and_caseId', ['userId', 'caseId']),
  learnArtifactLineageOrigins: defineTable(artifactLineage.artifactOriginFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_lineageId', ['userId', 'lineageId'])
    .index('by_userId_and_originLineageId', ['userId', 'originLineageId']),
  learnArtifactValidations: defineTable(artifactLineage.artifactValidationStorageFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_lineageId', ['userId', 'lineageId']),
  learnSeparationProofs: defineTable({
    userId: v.string(), storageVersion: v.literal('learn-v2.measurement-storage.v1'), createdAt: v.number(),
    pilotSpaceId: v.id('learningVoids'), decision: v.literal('pass'), coverage: v.literal('complete'),
    withdrawnAt: v.optional(v.number()),
    withdrawal: v.optional(v.object({ cursor: v.union(v.string(), v.null()), updatedAt: v.number() })),
    policy: v.object({ policyVersion: v.string(), extractorVersion: v.string(), thresholdVersion: v.string(),
      packVersion: v.string(), teachingRendererVersion: v.string() }),
    teaching: v.object({ lineageId: v.id('learnArtifactLineages'), artifactId: v.string(), artifactRevision: v.string(),
      payloadDigest: v.string(), lineageManifestDigest: v.string(), teachingInventoryDigest: v.string(), sourceManifestDigest: v.string() }),
    check: v.object({ caseId: v.id('learnAssessmentCases'), familyId: v.id('learnMeasurementFamilies'), familyRevision: v.number(),
      itemId: v.id('learnMeasurementItems'), itemRevision: v.number(), scoringSpecId: v.id('learnMeasurementScoringSpecs'), scoringSpecRevision: v.number(),
      publicationValidationId: v.optional(v.id('learnMeasurementValidations')),
      promptDigest: v.string(), scoringDigest: v.string(), supportManifestDigest: v.string(), sourceDigest: v.string(), rendererVersion: v.string() }),
    inventory: v.object({ digest: v.string(), lineages: v.array(v.id('learnArtifactLineages')), items: v.array(v.id('learnMeasurementItems')) }),
    catalogRevision: v.number(), instrumentationEpoch: v.string(), historyBasisVersion: v.string(), coverageWatermark: v.string(),
  }).index('by_userId', ['userId'])
    .index('by_userId_and_pilotSpaceId_and_withdrawnAt', ['userId', 'pilotSpaceId', 'withdrawnAt'])
    .index('by_withdrawal_updatedAt', ['withdrawal.updatedAt'])
    .index('by_userId_and_teaching_lineageId_and_check_itemId', ['userId', 'teaching.lineageId', 'check.itemId']),
  learnArtifactLineages: defineTable(artifactLineage.artifactLineageFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_pilotSpaceId_and_classification', ['userId', 'pilotSpaceId', 'classification'])
    .index('by_artifact_kind_and_artifact_id_and_nextId', ['artifact.kind', 'artifact.id', 'nextId'])
    .index('by_userId_and_artifact_kind_and_artifact_id_and_key_and_revision', ['userId', 'artifact.kind', 'artifact.id', 'key', 'revision'])
    .index('by_artifact_kind_and_artifact_id_and_key_and_revision_and_nextId', ['artifact.kind', 'artifact.id', 'key', 'revision', 'nextId']),
  learnAssessmentCases: defineTable(measurementStorage.assessmentCaseValidator)
    .index('by_userId', ['userId'])
    .index('by_userId_and_pilotSpaceId', ['userId', 'pilotSpaceId'])
    .index('by_userId_and_pilotSpaceId_and_usageClass', ['userId', 'pilotSpaceId', 'usageClass'])
    .index('by_userId_and_pilotSpaceId_and_reservedAt', ['userId', 'pilotSpaceId', 'reservedAt'])
    .index('by_userId_and_usageClass', ['userId', 'usageClass'])
    .index('by_userId_and_reservedAt', ['userId', 'reservedAt'])
    .index('by_userId_and_caseKey', ['userId', 'caseKey'])
    .index('by_userId_and_scenarioFingerprint', ['userId', 'scenarioFingerprint'])
    .index('by_userId_and_scenarioFingerprint_and_solutionFingerprint', ['userId', 'scenarioFingerprint', 'solutionFingerprint'])
    .index('by_userId_and_pilotSpaceId_and_scenarioFingerprint', ['userId', 'pilotSpaceId', 'scenarioFingerprint'])
    .index('by_userId_and_pilotSpaceId_and_solutionFingerprint', ['userId', 'pilotSpaceId', 'solutionFingerprint'])
    .index('by_userId_pilotSpaceId_scenarioFingerprint_solutionFingerprint', ['userId', 'pilotSpaceId', 'scenarioFingerprint', 'solutionFingerprint'])
    .index('by_userId_and_solutionFingerprint', ['userId', 'solutionFingerprint']),
  learnAssessmentCatalogs: defineTable(measurementStorage.assessmentCatalogFields)
    .index('by_userId', ['userId']),
  // Phase D progression, bounded readiness snapshots, and per-Void revision replacement guard storage.
  learnVoidReplacementGuards: defineTable(learnVoidReplacementGuardFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnProtectedWorkLinks: defineTable(learnProtectedWorkLinkFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status'])
    .index('by_userId_and_studySessionId', ['userId', 'studySessionId'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId']),
  learnEarnedObligations: defineTable(learnEarnedObligationFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_learningVoidId_and_status', ['userId', 'learningVoidId', 'status'])
    .index('by_userId_and_blueprintRevisionId_and_status', ['userId', 'blueprintRevisionId', 'status'])
    .index('by_userId_and_assessmentOpportunityId', ['userId', 'assessmentOpportunityId'])
    .index('by_userId_and_assignmentId', ['userId', 'assignmentId']),
  learnReadinessSnapshots: defineTable(learnReadinessSnapshotFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_studySessionId', ['userId', 'studySessionId'])
    .index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId']),
  learnReadinessSnapshotSources: defineTable(learnReadinessSnapshotSourceFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_snapshotId', ['userId', 'snapshotId'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt']),
  learnRevisionHandoffReceipts: defineTable(learnRevisionHandoffReceiptFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash']),
  // Phase D non-prose Learner Brief snapshot and reverse-invalidation dependency storage.
  learnLearnerBriefSnapshots: defineTable(learnLearnerBriefSnapshotFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_studySessionId', ['userId', 'studySessionId'])
    .index('by_userId_and_generationJobId', ['userId', 'generationJobId'])
    .index('by_userId_and_sessionContentId', ['userId', 'sessionContentId'])
    .index('by_userId_and_briefDigest', ['userId', 'briefDigest'])
    .index('by_userId_and_status', ['userId', 'status']),
  learnLearnerBriefDependencies: defineTable(learnLearnerBriefDependencyFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_briefSnapshotId', ['userId', 'briefSnapshotId'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_sourceExcerptId_and_invalidatedAt', ['userId', 'sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_submissionId_and_invalidatedAt', ['userId', 'submissionId', 'invalidatedAt'])
    .index('by_userId_and_sessionContentId_and_invalidatedAt', ['userId', 'sessionContentId', 'invalidatedAt'])
    .index('by_userId_and_threadId_and_invalidatedAt', ['userId', 'threadId', 'invalidatedAt'])
    .index('by_userId_and_preferenceId_and_invalidatedAt', ['userId', 'preferenceId', 'invalidatedAt'])
    .index('by_userId_and_conceptMappingId_and_invalidatedAt', ['userId', 'conceptMappingId', 'invalidatedAt'])
    .index('by_userId_and_modelProjectionId_and_invalidatedAt', ['userId', 'modelProjectionId', 'invalidatedAt'])
    .index('by_userId_and_modelPreferenceId_and_invalidatedAt', ['userId', 'modelPreferenceId', 'invalidatedAt']),
  // Phase E Concept Identity, Capability Contracts & versioned mapping authority (#473).
  learnConcepts: defineTable(learnConceptFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_conceptKey', ['userId', 'conceptKey'])
    .index('by_userId_and_status_and_updatedAt', ['userId', 'status', 'updatedAt']),
  learnConceptRevisions: defineTable(learnConceptRevisionFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_conceptId_and_revision', ['userId', 'conceptId', 'revision']),
  learnConceptCapabilities: defineTable(learnConceptCapabilityFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_conceptId_and_demandDigest', ['userId', 'conceptId', 'demandDigest'])
    .index('by_userId_and_conceptId_and_depth', ['userId', 'conceptId', 'depth'])
    .index('by_userId_and_capabilityKey', ['userId', 'capabilityKey']),
  learnConceptMappings: defineTable(learnConceptMappingFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_subjectKey', ['userId', 'subjectKey'])
    .index('by_userId_and_subjectKey_and_state', ['userId', 'subjectKey', 'state'])
    .index('by_userId_and_conceptId_and_capabilityId_and_state', ['userId', 'conceptId', 'capabilityId', 'state'])
    .index('by_userId_and_objectiveId', ['userId', 'objectiveId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_blueprintRevisionId', ['userId', 'blueprintRevisionId'])
    .index('by_userId_and_threadId', ['userId', 'threadId']),
  learnConceptMappingEvents: defineTable(learnConceptMappingEventFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_mappingId_and_sequence', ['userId', 'mappingId', 'sequence'])
    .index('by_userId_and_conceptId_and_createdAt', ['userId', 'conceptId', 'createdAt'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),
  learnConceptObservationLinks: defineTable(learnConceptObservationLinkFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_targetKey_and_useKind_and_status_and_acceptedAt', ['userId', 'targetKey', 'useKind', 'status', 'acceptedAt'])
    .index('by_userId_and_targetKey_and_acceptedAt', ['userId', 'targetKey', 'acceptedAt'])
    .index('by_userId_and_targetKey_and_caseId', ['userId', 'targetKey', 'caseId'])
    .index('by_userId_and_mappingId', ['userId', 'mappingId'])
    .index('by_userId_and_submissionId_and_componentKey', ['userId', 'submissionId', 'componentKey'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_threadId', ['userId', 'threadId'])
    .index('by_userId_and_caseId', ['userId', 'caseId']),
  learnConceptDependencies: defineTable(learnConceptDependencyFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_conceptId', ['userId', 'conceptId'])
    .index('by_userId_and_mappingId', ['userId', 'mappingId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_sourceExcerptId_and_invalidatedAt', ['userId', 'sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_submissionId_and_invalidatedAt', ['userId', 'submissionId', 'invalidatedAt'])
    .index('by_userId_and_threadId_and_invalidatedAt', ['userId', 'threadId', 'invalidatedAt']),
  // Phase E FSRS-7 Review Clock ledger & policies (#475).
  learnReviewClockPolicies: defineTable(learnReviewClockPolicyFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_policyKey', ['userId', 'policyKey'])
    .index('by_userId_and_policyVersion_and_weightsDigest', ['userId', 'policyVersion', 'weightsDigest']),
  learnReviewClocks: defineTable(learnReviewClockFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_targetKey_and_evidenceKind', ['userId', 'targetKey', 'evidenceKind'])
    .index('by_userId_and_evidenceKind_and_scheduleStatus_and_dueAtUtcMs', ['userId', 'evidenceKind', 'scheduleStatus', 'dueAtUtcMs'])
    .index('by_userId_and_reviewItemId', ['userId', 'reviewItemId'])
    .index('by_userId_and_conceptId_and_capabilityId', ['userId', 'conceptId', 'capabilityId'])
    .index('by_userId_and_policyId', ['userId', 'policyId']),
  learnReviewClockEvents: defineTable(learnReviewClockEventFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_clockId_and_sequence', ['userId', 'clockId', 'sequence'])
    .index('by_userId_and_clockId_and_canonicalEvidenceKey', ['userId', 'clockId', 'canonicalEvidenceKey'])
    .index('by_userId_and_clockId_and_status_and_retractedAtUtcMs', ['userId', 'clockId', 'status', 'retractedAtUtcMs'])
    .index('by_userId_and_evidenceKind_and_performedAtUtcMs', ['userId', 'evidenceKind', 'performedAtUtcMs'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_reviewItemId', ['userId', 'reviewItemId']),
  // Phase E Mastery Ladder records, decisions, audit slots & reverse dependencies (#476).
  learnMasteryLadderRecords: defineTable(learnMasteryLadderRecordFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_scopeKey', ['userId', 'scopeKey'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId'])
    .index('by_userId_and_learningVoidId_and_rung', ['userId', 'learningVoidId', 'rung']),
  learnMasteryLadderDecisions: defineTable(learnMasteryLadderDecisionFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_ladderRecordId_and_sequence', ['userId', 'ladderRecordId', 'sequence'])
    .index('by_userId_and_scopeKey_and_sequence', ['userId', 'scopeKey', 'sequence'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_submissionId', ['userId', 'submissionId'])
    .index('by_userId_and_caseId', ['userId', 'caseId']),
  learnMasteryLadderAuditSlots: defineTable(learnMasteryLadderAuditSlotFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_ladderRecordId', ['userId', 'ladderRecordId'])
    .index('by_userId_and_scopeKey', ['userId', 'scopeKey'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId'])
    .index('by_userId_and_epochId_and_status', ['userId', 'epochId', 'status'])
    .index('by_userId_and_firstCheckOpportunityId', ['userId', 'firstCheckOpportunityId']),
  learnMasteryLadderDependencies: defineTable(learnMasteryLadderDependencyFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_ladderRecordId', ['userId', 'ladderRecordId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_sourceSnapshotId_and_invalidatedAt', ['userId', 'sourceSnapshotId', 'invalidatedAt'])
    .index('by_userId_and_sourceExcerptId_and_invalidatedAt', ['userId', 'sourceExcerptId', 'invalidatedAt'])
    .index('by_userId_and_caseId_and_invalidatedAt', ['userId', 'caseId', 'invalidatedAt'])
    .index('by_userId_and_submissionId_and_invalidatedAt', ['userId', 'submissionId', 'invalidatedAt']),
  // Phase E 3-Layer Learner Model state, projections, preferences & events (#474).
  learnLearnerModelState: defineTable(learnLearnerModelStateFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_enabled', ['userId', 'enabled']),
  learnLearnerModelProjections: defineTable(learnLearnerModelProjectionFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_targetKey', ['userId', 'targetKey'])
    .index('by_userId_and_conceptId_and_capabilityId', ['userId', 'conceptId', 'capabilityId'])
    .index('by_userId_and_knowledgeUncertainty', ['userId', 'knowledgeUncertainty'])
    .index('by_userId_and_appliedInvalidationEpoch', ['userId', 'appliedInvalidationEpoch']),
  learnLearnerModelPreferences: defineTable(learnLearnerModelPreferenceFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_key', ['userId', 'key'])
    .index('by_userId_and_state', ['userId', 'state']),
  learnLearnerModelEvents: defineTable(learnLearnerModelEventFields)
    .index('by_userId', ['userId'])
    .index('by_userId_and_sequence', ['userId', 'sequence'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_eventKind_and_createdAt', ['userId', 'eventKind', 'createdAt'])
    .index('by_userId_and_disputeStatus_and_targetKey', ['userId', 'disputeStatus', 'targetKey'])
    .index('by_userId_and_disputedSubmissionId', ['userId', 'disputedSubmissionId']),

  // Phase G budgeted discovery waterfall & USD 25/mo shared reservation ledger (#482, #830, ADR-0011, ADR-0014).
  phaseGProviderProfiles: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    profileVersion: v.string(),
    approvalStatus: v.union(v.literal('pending'), v.literal('approved'), v.literal('revoked')),
    approvedBy: v.optional(v.string()),
    approvedAt: v.optional(v.number()),
    billingMode: v.union(v.literal('free'), v.literal('paid')),
    windowKind: v.union(v.literal('utc_month'), v.literal('rolling_days'), v.literal('billing_cycle')),
    windowStartsAt: v.number(),
    windowEndsAt: v.number(),
    providerWindowKey: v.string(),
    maxRequestsPerWindow: v.number(),
    maxSpendMicroUsdPerWindow: v.number(),
    maxChargeMicroUsdPerRequest: v.number(),
    costHeadroomMicroUsd: v.number(),
    maxConcurrentDispatches: v.number(),
    rateLimitRequests: v.number(),
    rateLimitWindowMs: v.number(),
    requireDispatchLease: v.boolean(),
    verifiedNoChargeHttpStatuses: v.optional(v.array(v.number())),
    credentialRef: v.optional(v.string()),
    endpointOrigin: v.optional(v.string()),
    supersededByProfileId: v.optional(v.id('phaseGProviderProfiles')),
    enabled: v.boolean(),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_provider_and_approvalStatus_and_enabled', ['provider', 'approvalStatus', 'enabled'])
    .index('by_provider_and_approvalStatus_and_enabled_and_windowEndsAt', ['provider', 'approvalStatus', 'enabled', 'windowEndsAt'])
    .index('by_provider_and_providerAccountKey_and_profileVersion', ['provider', 'providerAccountKey', 'profileVersion']),
  phaseGProviderAccountStates: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    activeDispatchReservationId: v.optional(v.string()),
    activeDispatchLeaseExpiresAt: v.optional(v.number()),
    cooldownUntil: v.optional(v.number()),
    cooldownReason: v.optional(v.string()),
    status: v.union(v.literal('active'), v.literal('review_required')),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_provider_and_providerAccountKey', ['provider', 'providerAccountKey'])
    .index('by_provider_and_status', ['provider', 'status']),
  phaseGProviderDispatchLeases: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    reservationId: v.string(),
    acquiredAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_provider_and_providerAccountKey_and_expiresAt', ['provider', 'providerAccountKey', 'expiresAt'])
    .index('by_reservationId', ['reservationId'])
    .index('by_expiresAt', ['expiresAt']),
  phaseGSearchBudgetPeriods: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    productMonthKey: v.string(),
    ceilingMicroUsd: v.number(),
    reservedMicroUsd: v.number(),
    consumedMicroUsd: v.number(),
    unresolvedHoldCount: v.number(),
    ledgerStatus: v.union(v.literal('active'), v.literal('paused'), v.literal('kill_switched')),
    pauseReason: v.optional(v.string()),
    earlyAlertThresholdRatio: v.optional(v.number()),
    nearCapAlertThresholdRatio: v.optional(v.number()),
    alertRecipients: v.optional(v.array(v.string())),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_productMonthKey', ['productMonthKey'])
    .index('by_ledgerStatus_and_productMonthKey', ['ledgerStatus', 'productMonthKey']),
  phaseGSearchProviderWindows: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    providerWindowKey: v.string(),
    windowStartsAt: v.number(),
    windowEndsAt: v.number(),
    maxRequests: v.number(),
    maxSpendMicroUsd: v.number(),
    reservedRequests: v.number(),
    consumedRequests: v.number(),
    reservedMicroUsd: v.number(),
    consumedMicroUsd: v.number(),
    unresolvedHoldCount: v.number(),
    status: v.union(v.literal('active'), v.literal('paused'), v.literal('review_required')),
    profileId: v.optional(v.id('phaseGProviderProfiles')),
    profileVersion: v.optional(v.string()),
    costHeadroomMicroUsd: v.optional(v.number()),
    activeDispatchCount: v.optional(v.number()),
    activeDispatchReservationId: v.optional(v.string()),
    activeDispatchLeaseExpiresAt: v.optional(v.number()),
    cooldownUntil: v.optional(v.number()),
    cooldownReason: v.optional(v.string()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_provider_and_providerAccountKey_and_providerWindowKey', ['provider', 'providerAccountKey', 'providerWindowKey'])
    .index('by_provider_and_status', ['provider', 'status']),
  phaseGSearchBillingEvidenceReceipts: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    evidenceIdHash: v.string(),
    reservationId: v.string(),
    reconciliationKeyHash: v.string(),
    productMonthKey: v.string(),
    billedProductMonthKey: v.string(),
    confirmedChargeMicroUsd: v.number(),
    bindingKind: v.optional(v.union(v.literal('provider_request_id'), v.literal('exclusive_interval'))),
    providerRequestIdHash: v.optional(v.string()),
    observedIntervalStartAt: v.optional(v.number()),
    observedIntervalEndAt: v.optional(v.number()),
    consumedAt: v.number(),
  })
    .index('by_evidenceIdHash', ['evidenceIdHash'])
    .index('by_provider_and_providerAccountKey_and_evidenceIdHash', ['provider', 'providerAccountKey', 'evidenceIdHash'])
    .index('by_reservationId', ['reservationId']),
  phaseGSearchRateEvents: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    reservationId: v.string(),
    dispatchedAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_provider_and_providerAccountKey_and_dispatchedAt', ['provider', 'providerAccountKey', 'dispatchedAt'])
    .index('by_expiresAt', ['expiresAt']),
  phaseGSearchAlerts: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    dedupeKey: v.string(),
    productMonthKey: v.string(),
    provider: v.optional(v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    )),
    providerAccountKey: v.optional(v.string()),
    severity: v.union(v.literal('early'), v.literal('near_cap'), v.literal('hard_stop'), v.literal('anomaly')),
    alertCode: v.string(),
    exposureMicroUsd: v.optional(v.number()),
    ceilingMicroUsd: v.optional(v.number()),
    recipients: v.optional(v.array(v.string())),
    occurrenceCount: v.number(),
    firstEmittedAt: v.number(),
    lastEmittedAt: v.number(),
  })
    .index('by_dedupeKey', ['dedupeKey'])
    .index('by_productMonthKey_and_severity', ['productMonthKey', 'severity']),
  phaseGSharedPublicSources: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    canonicalUrl: v.string(),
    normalizedPathKey: v.optional(v.string()),
    authorityPathKey: v.optional(v.string()),
    publicLocator: v.string(),
    title: v.string(),
    publisher: v.optional(v.string()),
    attribution: v.string(),
    license: v.optional(v.string()),
    licenseUrl: v.optional(v.string()),
    rightsStatus: v.union(v.literal('permitted'), v.literal('prohibited')),
    rightsProvenance: v.union(
      v.literal('link_license'),
      v.literal('html_license'),
      v.literal('noarchive'),
      v.literal('robots_denied'),
      v.literal('rights_unknown'),
    ),
    rightsWithdrawnAt: v.optional(v.number()),
    rightsRevision: v.optional(v.number()),
    rightsMetadataHash: v.optional(v.string()),
    rightsGrants: v.optional(v.array(v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }))),
    hasRedirectHops: v.optional(v.literal(true)),
    sweepPending: v.optional(v.boolean()),
    observationVersion: v.optional(v.number()),
    contentHash: v.string(),
    contentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
    verifiedExcerpt: v.string(),
    topicTokens: v.array(v.string()),
    searchText: v.optional(v.string()),
    doi: v.optional(v.string()),
    citationUrls: v.optional(v.array(v.string())),
    verifiedAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_canonicalUrl', ['canonicalUrl'])
    .index('by_normalizedPathKey_and_rightsStatus', ['normalizedPathKey', 'rightsStatus'])
    .index('by_expiresAt', ['expiresAt'])
    .index('by_observationVersion', ['observationVersion'])
    .index('by_rightsStatus_and_expiresAt', ['rightsStatus', 'expiresAt'])
    .index('by_hasRedirectHops_and_rightsStatus', ['hasRedirectHops', 'rightsStatus'])
    .searchIndex('search_shared_public_sources', {
      searchField: 'searchText',
      filterFields: ['rightsStatus'],
    }),
  phaseGSnapshotRightsKeys: defineTable({
    userId: v.string(),
    sourceSnapshotId: v.id('learnSourceSnapshots'),
    rightsKey: v.string(),
    rightsStatus: v.union(v.literal('permitted'), v.literal('prohibited'), v.literal('unknown')),
    createdAt: v.number(),
  })
    .index('by_rightsKey_and_rightsStatus', ['rightsKey', 'rightsStatus'])
    .index('by_sourceSnapshotId', ['sourceSnapshotId'])
    .index('by_userId', ['userId']),
  phaseGFolderlessVoids: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    userId: v.string(),
    clientDraftKey: v.optional(v.string()),
    title: v.string(),
    familiarity: v.union(
      v.literal('First time seeing this'),
      v.literal('Heard the terms'),
      v.literal('Applying in class'),
    ),
    focus: v.string(),
    stage: v.union(
      v.literal('empty'),
      v.literal('discovery'),
      v.literal('lesson'),
      v.literal('not-measurable'),
      v.literal('recovery'),
    ),
    intentRevision: v.optional(v.number()),
    lastDiscoveryIntentRevision: v.optional(v.number()),
    exploratoryReflection: v.optional(v.string()),
    reflectionUpdatedAt: v.optional(v.number()),
    status: v.union(v.literal('active'), v.literal('archived')),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_userId_and_clientDraftKey', ['userId', 'clientDraftKey']),
  phaseGFolderlessSources: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    userId: v.string(),
    folderlessVoidId: v.id('phaseGFolderlessVoids'),
    sourceKey: v.string(),
    publicSourceId: v.optional(v.string()),
    canonicalUrl: v.optional(v.string()),
    representationKey: v.optional(v.string()),
    rightsRevision: v.optional(v.number()),
    rightsKey: v.optional(v.string()),
    rightsGrants: v.optional(v.array(v.object({ key: v.string(), revision: v.number(), pathOnly: v.optional(v.literal(true)) }))),
    hasRedirectHops: v.optional(v.literal(true)),
    intentRevision: v.optional(v.number()),
    tier: v.union(v.literal('T0'), v.literal('T1')),
    originalTier: v.union(v.literal('T0'), v.literal('T1')),
    title: v.string(),
    displayHost: v.string(),
    publicLocator: v.string(),
    attribution: v.string(),
    publisher: v.optional(v.string()),
    license: v.optional(v.string()),
    licenseUrl: v.optional(v.string()),
    rightsStatus: v.union(v.literal('permitted'), v.literal('unknown'), v.literal('prohibited')),
    rightsProvenance: v.optional(v.union(v.literal('link_license'), v.literal('html_license'), v.literal('none'))),
    verifiedContentHash: v.string(),
    verifiedContentType: v.union(v.literal('text/html'), v.literal('text/plain'), v.literal('application/pdf')),
    verifiedExcerpt: v.string(),
    hasEntailmentVerifiedT0Block: v.boolean(),
    verifiedTeachingBlockId: v.optional(v.string()),
    verifiedBlockAt: v.optional(v.number()),
    promotedAt: v.optional(v.number()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_folderlessVoidId', ['userId', 'folderlessVoidId'])
    .index('by_userId_and_folderlessVoidId_and_sourceKey', ['userId', 'folderlessVoidId', 'sourceKey'])
    .index('by_userId_and_folderlessVoidId_and_publicSourceId', ['userId', 'folderlessVoidId', 'publicSourceId'])
    .index('by_userId_and_folderlessVoidId_and_canonicalUrl', ['userId', 'folderlessVoidId', 'canonicalUrl'])
    .index('by_userId_and_canonicalUrl', ['userId', 'canonicalUrl'])
    .index('by_userId_and_canonicalUrl_and_rightsStatus', ['userId', 'canonicalUrl', 'rightsStatus'])
    .index('by_rightsKey_and_rightsStatus_and_rightsRevision', ['rightsKey', 'rightsStatus', 'rightsRevision'])
    .index('by_hasRedirectHops_and_rightsStatus', ['hasRedirectHops', 'rightsStatus']),
  phaseGSearchReservations: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    userId: v.string(),
    ownerDeletedAt: v.optional(v.number()),
    teachingScopeKind: v.optional(v.union(v.literal('blueprint'), v.literal('folderless_first_lesson'))),
    learningVoidId: v.optional(v.id('learningVoids')),
    blueprintRevisionId: v.optional(v.id('learnBlueprintRevisions')),
    folderlessVoidId: v.optional(v.id('phaseGFolderlessVoids')),
    expectedVoidRevision: v.optional(v.number()),
    expectedBlueprintRecordRevision: v.optional(v.number()),
    voidScopeKey: v.optional(v.string()),
    discoveryRunKey: v.optional(v.string()),
    productDayKey: v.optional(v.string()),
    lane: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    provider: v.union(
      v.literal('curated_oer_catalog'),
      v.literal('shared_public_source'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
    ),
    providerAccountKey: v.string(),
    providerProfileId: v.optional(v.id('phaseGProviderProfiles')),
    providerProfileVersion: v.optional(v.string()),
    providerProfileRevision: v.optional(v.number()),
    providerCredentialRef: v.optional(v.string()),
    providerEndpointOrigin: v.optional(v.string()),
    budgetPeriodId: v.id('phaseGSearchBudgetPeriods'),
    providerWindowId: v.id('phaseGSearchProviderWindows'),
    productMonthKey: v.string(),
    providerWindowKey: v.string(),
    providerWindowEndsAt: v.number(),
    plausibleChargeMonthKeys: v.optional(v.array(v.string())),
    rolloverCarryoverUntilMonthKey: v.optional(v.string()),
    maxChargeMicroUsd: v.number(),
    estimatedChargeMicroUsd: v.optional(v.number()),
    heldMicroUsd: v.number(),
    settledMicroUsd: v.number(),
    billingAttributionStatus: v.optional(v.union(
      v.literal('not_applicable'),
      v.literal('estimated_pending_rollover_reconciliation'),
      v.literal('verified'),
    )),
    rolloverCarryoverMicroUsd: v.optional(v.number()),
    billedProductMonthKey: v.optional(v.string()),
    billingEvidenceReceiptId: v.optional(v.id('phaseGSearchBillingEvidenceReceipts')),
    status: v.union(
      v.literal('reserved'),
      v.literal('dispatched'),
      v.literal('settled_charged'),
      v.literal('settled_no_charge'),
      v.literal('ambiguous_hold'),
      v.literal('released_undispatched'),
    ),
    dispatchState: v.union(v.literal('not_started'), v.literal('permit_sealed'), v.literal('dispatched')),
    reconciliationRequired: v.boolean(),
    quarantinedByExpiry: v.optional(v.boolean()),
    permitNonceHash: v.string(),
    permitUsedAt: v.optional(v.number()),
    idempotencyKeyHash: v.optional(v.string()),
    requestFingerprint: v.optional(v.string()),
    queryDigest: v.optional(v.string()),
    queryFingerprint: v.optional(v.string()),
    queryFingerprintExpiresAt: v.optional(v.number()),
    providerRequestIdHash: v.optional(v.string()),
    settlementIdempotencyKeyHash: v.optional(v.string()),
    settlementOutcomeDigest: v.optional(v.string()),
    settlementReceiptVersion: v.optional(v.number()),
    reconciliationKeyHash: v.optional(v.string()),
    reconciliationEvidenceDigest: v.optional(v.string()),
    reconciliationReceiptVersion: v.optional(v.number()),
    outcomeCode: v.optional(v.string()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
    dispatchedAt: v.optional(v.number()),
    settledAt: v.optional(v.number()),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_idempotencyKeyHash', ['userId', 'idempotencyKeyHash'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_userId_and_provider_and_productDayKey', ['userId', 'provider', 'productDayKey'])
    .index('by_userId_and_voidScopeKey_and_provider', ['userId', 'voidScopeKey', 'provider'])
    .index('by_userId_and_discoveryRunKey_and_provider', ['userId', 'discoveryRunKey', 'provider'])
    .index('by_status_and_dispatchState_and_expiresAt', ['status', 'dispatchState', 'expiresAt'])
    .index('by_provider_and_status_and_dispatchState_and_expiresAt', ['provider', 'status', 'dispatchState', 'expiresAt'])
    .index('by_productMonthKey_and_status', ['productMonthKey', 'status'])
    .index('by_provider_and_reconciliationRequired_and_updatedAt', ['provider', 'reconciliationRequired', 'updatedAt'])
    .index('by_reconciliationRequired_and_providerWindowEndsAt', ['reconciliationRequired', 'providerWindowEndsAt'])
    .index('by_reconciliationRequired_and_rolloverCarryoverUntilMonthKey', ['reconciliationRequired', 'rolloverCarryoverUntilMonthKey'])
    .index('by_providerWindowId_and_status', ['providerWindowId', 'status'])
    .index('by_provider_and_providerAccountKey_and_dispatchedAt', ['provider', 'providerAccountKey', 'dispatchedAt'])
    .index('by_billingAttributionStatus_and_providerWindowEndsAt', ['billingAttributionStatus', 'providerWindowEndsAt'])
    .index('by_billingAttributionStatus_and_rolloverCarryoverUntilMonthKey', ['billingAttributionStatus', 'rolloverCarryoverUntilMonthKey'])
    .index('by_queryFingerprintExpiresAt', ['queryFingerprintExpiresAt']),
  phaseGSearchLaneCounters: defineTable({
    storageVersion: v.literal('learn-v2.phase-g-storage.v1'),
    productMonthKey: v.string(),
    lane: v.union(
      v.literal('existing_accepted'),
      v.literal('shared_public_source'),
      v.literal('curated_oer_catalog'),
      v.literal('nominated_url'),
      v.literal('citation_hop'),
      v.literal('open_database_wikimedia'),
      v.literal('open_database_crossref'),
      v.literal('free_web_search'),
      v.literal('web_exa_lite'),
      v.literal('publisher_safe_fetch'),
      v.literal('exhausted_t2_fallback'),
    ),
    attemptCount: v.number(),
    hitCount: v.number(),
    zeroResultCount: v.number(),
    errorCount: v.number(),
    deniedCount: v.number(),
    totalChargedMicroUsd: v.number(),
    updatedAt: v.number(),
  })
    .index('by_productMonthKey_and_lane', ['productMonthKey', 'lane']),

  // Milestone M2 Personal University Daily Loop & In-Session Tutor Backend (strictly additive).
  learnSessionWorkingState: defineTable({
    storageVersion: v.literal(LEARN_M2_DAILY_LOOP_STORAGE_VERSION),
    userId: v.string(),
    studySessionId: v.id('studySessions'),
    learningVoidId: v.id('learningVoids'),
    phase: m2SessionPhaseValidator,
    resumePhase: v.optional(m2ResumePhaseValidator),
    draftText: v.string(),
    draftRevision: v.number(),
    activeStudySeconds: v.number(),
    activeStudyMinutes: v.number(),
    hintTierUsed: m2HintTierValidator,
    assistedHelpUsed: v.boolean(),
    timerState: m2TimerStateValidator,
    lastSavedAt: v.number(),
    endedPartiallyAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_studySessionId', ['userId', 'studySessionId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_lastSavedAt', ['userId', 'lastSavedAt']),

  learnSubjectPortfolioProfiles: defineTable({
    storageVersion: v.literal(LEARN_M2_DAILY_LOOP_STORAGE_VERSION),
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    lifecycle: m2SubjectLifecycleValidator,
    priority: m2SubjectPriorityValidator,
    targetWeeklyMinutes: v.optional(v.number()),
    progressionLevel: v.optional(v.number()),
    parentLearningVoidId: v.optional(v.id('learningVoids')),
    progressionStatus: v.optional(m2ProgressionStatusValidator),
    maintenanceCadenceDays: v.optional(v.number()),
    advancedToLearningVoidId: v.optional(v.id('learningVoids')),
    advanceIdempotencyKey: v.optional(v.string()),
    advanceRequestDigest: v.optional(v.string()),
    targetDepth: v.optional(m2ProgressionDepthValidator),
    carriedConceptKeys: v.optional(v.array(v.string())),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId'])
    .index('by_userId_and_lifecycle', ['userId', 'lifecycle'])
    .index('by_userId_and_parentLearningVoidId', ['userId', 'parentLearningVoidId']),

  learnWeeklyAvailabilityProfiles: defineTable({
    storageVersion: v.literal(LEARN_M2_DAILY_LOOP_STORAGE_VERSION),
    userId: v.string(),
    timezone: v.string(),
    weeklyMinutesCap: v.number(),
    dailyWindows: v.array(m2DailyWindowValidator),
    minRestMinutes: v.number(),
    preferredEnergyMode: v.optional(m2DailyEnergyModeValidator),
    dailyEnergySelection: v.optional(v.object({
      localDate: v.string(),
      mode: m2DailyEnergyModeValidator,
      selectedAt: v.number(),
    })),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId']),

  learnMisconceptionResolutions: defineTable({
    storageVersion: v.literal(LEARN_M2_DAILY_LOOP_STORAGE_VERSION),
    userId: v.string(),
    tag: v.string(),
    objectiveId: v.optional(v.id('learnObjectives')),
    learningVoidId: v.optional(v.id('learningVoids')),
    conceptKey: v.optional(v.string()),
    resolutionKey: v.string(),
    status: m2MisconceptionStatusValidator,
    resolvedAt: v.optional(v.number()),
    learnerNote: v.optional(v.string()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_resolutionKey', ['userId', 'resolutionKey'])
    .index('by_userId_and_status', ['userId', 'status'])
    .index('by_userId_and_objectiveId', ['userId', 'objectiveId']),

  learnSessionTutorTurns: defineTable({
    storageVersion: v.literal(LEARN_M2_DAILY_LOOP_STORAGE_VERSION),
    userId: v.string(),
    studySessionId: v.id('studySessions'),
    learningVoidId: v.id('learningVoids'),
    objectiveId: v.id('learnObjectives'),
    stepKey: v.string(),
    attemptCycle: v.number(),
    turnSequence: v.number(),
    action: m2TutorActionValidator,
    hintTierDisclosed: v.optional(m2DisclosedHintTierValidator),
    hintTierCode: v.optional(m2HintTierCodeValidator),
    currentHintTierAfter: m2HintTierValidator,
    assistedAttemptContaminated: v.boolean(),
    provenanceTier: m2ProvenanceTierValidator,
    provenanceLabel: v.string(),
    t2TeachingUse: v.optional(m2T2TeachingUseValidator),
    awardsMastery: v.literal(false),
    learnerPrompt: v.optional(v.string()),
    tutorResponse: v.string(),
    mermaidSource: v.optional(v.string()),
    mermaidDescription: v.optional(v.string()),
    citedSourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    pinnedSourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    submissionId: v.optional(v.id('learnResponses')),
    inheritedSubmissionIds: v.optional(v.array(v.id('learnResponses'))),
    freshProblemHandoffToken: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_studySessionId', ['userId', 'studySessionId'])
    .index('by_userId_and_studySessionId_and_turnSequence', ['userId', 'studySessionId', 'turnSequence'])
    .index('by_userId_and_studySessionId_and_stepKey_and_turnSequence', ['userId', 'studySessionId', 'stepKey', 'turnSequence'])
    .index('by_userId_and_learningVoidId', ['userId', 'learningVoidId']),

  // Milestone M3 Remote MCP, BYOK/OpenRouter & Harness Preferences Foundation (strictly additive).
  learnM3HarnessPreferences: defineTable({
    userId: v.id('users'),
    activeLane: v.union(
      v.literal('web_open_weight'),
      v.literal('budds_bridge'),
      v.literal('remote_mcp'),
      v.literal('byok_openrouter'),
    ),
    strictZeroDataRetention: v.boolean(),
    fallbackToOpenWeight: v.boolean(),
    generation: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId']),

  learnM3HarnessCredentials: defineTable({
    userId: v.id('users'),
    keyId: v.string(),
    provider: v.union(
      v.literal('openrouter'),
      v.literal('openai'),
      v.literal('anthropic'),
      v.literal('gemini'),
    ),
    connectionSource: v.union(
      v.literal('openrouter_pkce'),
      v.literal('direct_api_key'),
    ),
    status: v.union(
      v.literal('active'),
      v.literal('rotating'),
      v.literal('revoked'),
    ),
    envelopeVersion: v.number(),
    keyVersion: v.string(),
    ciphertext: v.string(),
    nonce: v.string(),
    aadDigest: v.string(),
    maskedSuffix: v.string(),
    generation: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    revokedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_provider_status', ['userId', 'provider', 'status'])
    .index('by_user_key_id', ['userId', 'keyId']),

  learnM3OAuthClients: defineTable({
    clientId: v.string(),
    profile: v.union(
      v.literal('chatgpt'),
      v.literal('claude'),
      v.literal('budds_bridge'),
    ),
    displayName: v.string(),
    allowedRedirectUris: v.array(v.string()),
    allowedScopes: v.array(v.string()),
    status: v.union(
      v.literal('active'),
      v.literal('suspended'),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_client_id', ['clientId']),

  learnM3OAuthTransactions: defineTable({
    userId: v.id('users'),
    kind: v.union(
      v.literal('mcp_authorize'),
      v.literal('openrouter_pkce'),
    ),
    stateDigest: v.string(),
    codeDigest: v.optional(v.string()),
    clientId: v.optional(v.string()),
    redirectUri: v.string(),
    resource: v.optional(v.string()),
    codeChallenge: v.optional(v.string()),
    encryptedVerifier: v.optional(v.string()),
    verifierNonce: v.optional(v.string()),
    verifierKeyVersion: v.optional(v.string()),
    sessionBindingDigest: v.string(),
    requestedScopes: v.array(v.string()),
    connectionGeneration: v.number(),
    status: v.union(
      v.literal('pending'),
      v.literal('consumed'),
      v.literal('cancelled'),
      v.literal('expired'),
    ),
    expiresAt: v.number(),
    createdAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_state_digest', ['stateDigest'])
    .index('by_code_digest', ['codeDigest'])
    .index('by_expires_at', ['expiresAt']),

  learnM3OAuthGrants: defineTable({
    userId: v.id('users'),
    grantId: v.string(),
    clientId: v.string(),
    lane: v.union(
      v.literal('remote_mcp'),
      v.literal('budds_bridge'),
    ),
    audience: v.string(),
    scopes: v.array(v.string()),
    generation: v.number(),
    status: v.union(
      v.literal('active'),
      v.literal('revoked'),
    ),
    deviceLabel: v.optional(v.string()),
    lastUsedAt: v.optional(v.number()),
    reflowPreviewRevision: v.optional(v.number()),
    expiresAt: v.number(),
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
    revocationReason: v.optional(v.string()),
  })
    .index('by_user', ['userId'])
    .index('by_grant_id', ['grantId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_expires_at', ['expiresAt']),

  learnM3OAuthTokens: defineTable({
    userId: v.id('users'),
    grantId: v.string(),
    tokenKind: v.union(
      v.literal('access'),
      v.literal('refresh'),
    ),
    tokenDigest: v.string(),
    familyId: v.string(),
    parentTokenDigest: v.optional(v.string()),
    generation: v.number(),
    status: v.union(
      v.literal('active'),
      v.literal('rotated'),
      v.literal('revoked'),
    ),
    expiresAt: v.number(),
    createdAt: v.number(),
    consumedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_token_digest', ['tokenDigest'])
    .index('by_grant_id', ['grantId'])
    .index('by_family_id', ['familyId'])
    .index('by_expires_at', ['expiresAt']),

  learnM3HarnessApprovals: defineTable({
    userId: v.id('users'),
    grantId: v.string(),
    kind: v.union(
      v.literal('subject_confirmation'),
      v.literal('reflow_preview'),
    ),
    approvalDigest: v.string(),
    previewRevision: v.optional(v.number()),
    lane: v.union(
      v.literal('web_open_weight'),
      v.literal('budds_bridge'),
      v.literal('remote_mcp'),
      v.literal('byok_openrouter'),
    ),
    action: v.string(),
    canonicalPayloadDigest: v.string(),
    status: v.union(
      v.literal('pending'),
      v.literal('learner_approved'),
      v.literal('consumed'),
      v.literal('expired'),
      v.literal('revoked'),
    ),
    expiresAt: v.number(),
    createdAt: v.number(),
    approvedAt: v.optional(v.number()),
    consumedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_approval_digest', ['approvalDigest'])
    .index('by_user_grant_kind', ['userId', 'grantId', 'kind'])
    .index('by_expires_at', ['expiresAt']),

  learnM3HarnessReceipts: defineTable({
    userId: v.id('users'),
    grantId: v.string(),
    tool: v.string(),
    idempotencyKey: v.string(),
    requestDigest: v.string(),
    responseSummaryJson: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_owner_grant_tool_key', ['userId', 'grantId', 'tool', 'idempotencyKey'])
    .index('by_expires_at', ['expiresAt']),

  // Milestone M3 Billing Vault & Entitlement Authority (strictly additive).
  learnM3BillingCustomers: defineTable({
    userId: v.id('users'),
    provider: v.union(
      v.literal('stripe'),
      v.literal('polar'),
    ),
    providerCustomerId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_provider', ['userId', 'provider'])
    .index('by_provider_customer_id', ['provider', 'providerCustomerId']),

  learnM3BillingSubscriptions: defineTable({
    userId: v.id('users'),
    provider: v.union(
      v.literal('stripe'),
      v.literal('polar'),
    ),
    providerCustomerId: v.string(),
    providerSubscriptionId: v.string(),
    planTier: v.union(
      v.literal('harness_pro'),
      v.literal('studio'),
    ),
    billingInterval: v.union(
      v.literal('monthly'),
      v.literal('annual'),
    ),
    status: v.union(
      v.literal('free_default'),
      v.literal('active'),
      v.literal('trialing'),
      v.literal('canceled_at_period_end'),
      v.literal('canceled_immediately'),
      v.literal('past_due'),
      v.literal('unpaid'),
      v.literal('incomplete_expired'),
      v.literal('refunded'),
      v.literal('chargeback_revoked'),
    ),
    currentPeriodStartMs: v.optional(v.number()),
    currentPeriodEndMs: v.optional(v.number()),
    cancelAtPeriodEnd: v.boolean(),
    revokedAt: v.optional(v.number()),
    gracePeriodEndsAtMs: v.optional(v.number()),
    lastEventCreatedMs: v.number(),
    lastProviderEventId: v.string(),
    generation: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_provider', ['userId', 'provider'])
    .index('by_provider_subscription_id', ['provider', 'providerSubscriptionId']),

  learnM3BillingWebhookEvents: defineTable({
    userId: v.optional(v.id('users')),
    provider: v.union(
      v.literal('stripe'),
      v.literal('polar'),
    ),
    providerEventId: v.string(),
    eventType: v.union(
      v.literal('checkout.completed'),
      v.literal('subscription.created'),
      v.literal('subscription.updated'),
      v.literal('subscription.deleted'),
      v.literal('charge.refunded'),
      v.literal('charge.disputed'),
      v.literal('invoice.payment_failed'),
    ),
    eventCreatedMs: v.number(),
    payloadDigest: v.string(),
    outcome: v.union(
      v.literal('applied'),
      v.literal('ignored_stale'),
      v.literal('ignored_unmatched'),
    ),
    processedAt: v.number(),
  })
    .index('by_provider_event_id', ['provider', 'providerEventId'])
    .index('by_user', ['userId'])
    .index('by_processed_at', ['processedAt']),

  learnM3BillingHostedTutorReservations: defineTable({
    userId: v.id('users'),
    utcDayKey: v.string(),
    reservationKey: v.string(),
    status: v.union(
      v.literal('reserved'),
      v.literal('consumed'),
      v.literal('released'),
    ),
    outcomeReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    finalizedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_day_status', ['userId', 'utcDayKey', 'status'])
    .index('by_user_reservation_key', ['userId', 'reservationKey']),

  // Milestone M4-05B Multimodal Studio Void Persistence & Concept Micro-Lab Cache (strictly additive).
  learnM4MultimodalArtifacts: defineTable({
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    objectiveId: v.optional(v.id('learnObjectives')),
    storageVersion: v.literal('learn-v2.m4-multimodal-storage.v1'),
    contractVersion: v.literal('learn-v2.m4-multimodal.v1'),
    artifactKind: v.union(v.literal('audio_milestone_lecture'), v.literal('active_viewing_video'), v.literal('oral_teach_back_prompt'), v.literal('oral_teach_back_feedback')),
    artifactKey: v.string(),
    promptId: v.optional(v.string()),
    conceptIds: v.array(v.string()),
    provenanceTier: v.union(v.literal('T0'), v.literal('T1'), v.literal('T2')),
    rightsDependent: v.boolean(),
    sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({
      canonicalUrl: v.string(),
      pathRightsRevision: v.union(v.number(), v.null()),
      representationRightsRevision: v.union(v.number(), v.null()),
    }))),
    targetDurationMinutes: v.optional(v.number()),
    quotaPeriodKey: v.optional(v.string()),
    payloadJson: v.string(),
    awardsMastery: v.literal(false),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_learningVoidId_and_artifactKind_and_artifactKey', ['userId', 'learningVoidId', 'artifactKind', 'artifactKey'])
    .index('by_userId_and_artifactKind_and_quotaPeriodKey', ['userId', 'artifactKind', 'quotaPeriodKey']),

  learnM4MaintenanceDrillStates: defineTable({
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    objectiveId: v.id('learnObjectives'),
    storageVersion: v.literal('learn-v2.m4-multimodal-storage.v1'),
    contractVersion: v.literal('learn-v2.m4-multimodal.v1'),
    cardId: v.string(),
    conceptId: v.string(),
    conceptLabel: v.optional(v.string()),
    prompt: v.string(),
    explanation: v.optional(v.string()),
    estimatedSeconds: v.number(),
    dueAtMs: v.number(),
    stabilityDays: v.number(),
    easeFactor: v.number(),
    repetitions: v.number(),
    intervalDays: v.number(),
    lastQuality: v.optional(v.number()),
    lastReviewedAtMs: v.optional(v.number()),
    provenanceTier: v.union(v.literal('T0'), v.literal('T1'), v.literal('T2')),
    rightsDependent: v.boolean(),
    sourceDependenciesJson: v.string(),
    sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({
      canonicalUrl: v.string(),
      pathRightsRevision: v.union(v.number(), v.null()),
      representationRightsRevision: v.union(v.number(), v.null()),
    }))),
    awardsMastery: v.literal(false),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId_and_cardId', ['userId', 'blueprintRevisionId', 'objectiveId', 'cardId']),

  learnM4ConceptLabCache: defineTable({
    userId: v.string(),
    learningVoidId: v.id('learningVoids'),
    blueprintRevisionId: v.id('learnBlueprintRevisions'),
    storageVersion: v.literal('learn-v2.m4-multimodal-storage.v1'),
    contractVersion: v.literal('learn-v2.m4-multimodal.v1'),
    cacheKey: v.string(),
    conceptSlug: v.string(),
    engineKind: v.union(v.literal('curve_slider_plotter'), v.literal('algorithm_stepper'), v.literal('probability_bayes_simulator')),
    schemaVersion: v.literal('learn-v2.m4-microlab.v1'),
    sourceDigest: v.string(),
    verifiedTrackSlug: v.optional(v.string()),
    provenanceTier: v.union(v.literal('T0'), v.literal('T1'), v.literal('T2')),
    rightsDependent: v.boolean(),
    sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({
      canonicalUrl: v.string(),
      pathRightsRevision: v.union(v.number(), v.null()),
      representationRightsRevision: v.union(v.number(), v.null()),
    }))),
    payloadJson: v.string(),
    awardsMastery: v.literal(false),
    cachedAtMs: v.number(),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_learningVoidId_and_cacheKey', ['userId', 'learningVoidId', 'cacheKey']),

  // Milestone M4-07B Phase F Next-Move Planner (ADR-0015) & Milestone-Bound Sequencing Experiment (ADR-0016) (strictly additive).
  learnM4PhaseFNextMoveDecisions: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), objectiveId: v.id('learnObjectives'),
    decisionKey: v.string(), policyVersion: v.string(), teachingEpochBinding: teachingExecutionRefField, snapshotDigest: v.string(),
    snapshotJson: v.string(), decisionJson: v.string(),
    plannedMove: v.union(v.literal('guided_explanation'), v.literal('worked_example'), v.literal('interactive_microlab'), v.literal('independent_practice'), v.literal('spaced_retrieval_check'), v.literal('remediation_targeted'), v.literal('held_out_transfer_check')),
    reasonCode: v.string(), workState: v.union(v.literal('unstarted'), v.literal('admitted'), v.literal('submitted')),
    originalActivityPinId: v.optional(v.string()), originalSubmissionPinId: v.optional(v.string()), replacesDecisionKey: v.optional(v.string()), supersededByDecisionKey: v.optional(v.string()), invalidatedReason: v.optional(v.string()),
    rightsDependent: v.boolean(), sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    idempotencyKey: v.string(), awardsMastery: v.literal(false), revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_learningVoidId_and_decisionKey', ['userId', 'learningVoidId', 'decisionKey'])
    .index('by_userId_and_learningVoidId_and_idempotencyKey', ['userId', 'learningVoidId', 'idempotencyKey']),

  learnM4PhaseFMilestoneAssignments: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'), milestoneId: v.id('learnMilestones'),
    milestoneRevisionId: v.string(), analysisVersion: v.string(), assignmentKey: v.string(), arm: v.union(v.literal('fixed'), v.literal('adaptive')),
    measurementObjectiveId: v.id('learnObjectives'), rootAssignmentKey: v.string(), parentMilestoneRevisionId: v.optional(v.string()),
    assignmentJson: v.string(), rightsDependent: v.boolean(), sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    awardsMastery: v.literal(false), revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_milestoneRevisionId_and_analysisVersion', ['userId', 'milestoneRevisionId', 'analysisVersion'])
    .index('by_userId_and_bpRevId_and_milestoneId_and_analysisVersion', ['userId', 'blueprintRevisionId', 'milestoneId', 'analysisVersion'])
    .index('by_userId_and_learningVoidId_and_assignmentKey', ['userId', 'learningVoidId', 'assignmentKey']),

  learnM4PhaseFDeliveredExposures: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
    milestoneRevisionId: v.string(), assignmentKey: v.string(), decisionKey: v.optional(v.string()), exposureKey: v.string(),
    exposureStatus: v.union(v.literal('delivered'), v.literal('partial'), v.literal('not_delivered'), v.literal('withdrawn_suppressed')),
    exposureJson: v.string(), rightsDependent: v.boolean(), sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    awardsMastery: v.literal(false), revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_learningVoidId_and_exposureKey', ['userId', 'learningVoidId', 'exposureKey'])
    .index('by_userId_and_assignmentKey', ['userId', 'assignmentKey']),

  // Milestone M5-01B Applied Capstones, Sealed Defense Bridge & Ed25519 Verifiable Competence Links (strictly additive).
  learnM5CapstoneArtifacts: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
    milestoneId: v.id('learnMilestones'), objectiveId: v.id('learnObjectives'),
    storageVersion: v.literal('learn-v2.m5-capstones-storage.v1'), contractVersion: v.literal('learn-v2.m5-capstones.v1'),
    capstoneId: v.string(), ownerKey: v.string(), mode: v.literal('apply'),
    lifecycleState: v.union(v.literal('artifact_attached'), v.literal('local_outcome_recorded'), v.literal('defense_pending'), v.literal('defense_scored'), v.literal('capstone_awarded')),
    kind: v.union(v.literal('github_repo'), v.literal('essay_writeup'), v.literal('case_study'), v.literal('incident_writeup'), v.literal('local_lab_run')),
    title: v.string(), summary: v.string(), artifactUrl: v.optional(v.string()),
    revisionPinKind: v.union(v.literal('git_commit_sha'), v.literal('content_sha256'), v.literal('snapshot_revision')),
    artifactRevision: v.string(), deliverableSha256: v.string(), attachedAtMs: v.number(),
    writeupMeta: v.optional(v.object({ filename: v.string(), wordCountLabel: v.string(), updatedAtLabel: v.string(), excerpt: v.string() })),
    approvedTestManifestDigest: v.optional(v.string()), assessmentRevision: v.number(),
    defenseHandoffOpenedAtMs: v.optional(v.number()),
    defenseOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
    defenseHandoffBinding: v.optional(v.object({
      capstoneId: v.string(),
      artifactRevision: v.string(),
      deliverableSha256: v.string(),
      assessmentRevision: v.number(),
      openedAtMs: v.number(),
    })),
    defenseSubmissionId: v.optional(v.id('learnResponses')),
    defenseAttemptId: v.optional(v.id('masteryAttempts')), defenseCaseId: v.optional(v.id('learnAssessmentCases')),
    capstoneAwardId: v.optional(v.id('learnM5CapstoneAwards')),
    rightsDependent: v.boolean(), sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_learningVoidId_and_capstoneId', ['userId', 'learningVoidId', 'capstoneId'])
    .index('by_userId_and_blueprintRevisionId_and_objectiveId', ['userId', 'blueprintRevisionId', 'objectiveId'])
    .index('by_userId_and_defenseOpportunityId', ['userId', 'defenseOpportunityId']),

  learnM5CapstoneLocalReceipts: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'), objectiveId: v.id('learnObjectives'),
    storageVersion: v.literal('learn-v2.m5-capstones-storage.v1'), contractVersion: v.literal('learn-v2.m5-capstones.v1'),
    lane: v.literal('budds_bridge'), capstoneId: v.string(), ownerKey: v.string(),
    artifactRevision: v.string(), approvedTestManifestDigest: v.string(), assessmentRevision: v.number(), idempotencyKey: v.string(),
    runner: v.union(v.literal('python'), v.literal('javascript'), v.literal('typescript'), v.literal('sql'), v.literal('git')),
    passedCount: v.number(), failedCount: v.number(), allLocalTestsPassed: v.boolean(), stdoutSha256: v.string(),
    diffStats: v.object({ filesChanged: v.number(), insertions: v.number(), deletions: v.number() }),
    executedAtMs: v.number(), signedAtMs: v.number(), expiresAtMs: v.number(), bridgeSignature: v.string(),
    workstationLabel: v.optional(v.string()), bridgeVersion: v.optional(v.string()), commandLabel: v.optional(v.string()),
    awardsMastery: v.literal(false), createdAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_capstoneArtifactId_and_idempotencyKey', ['userId', 'capstoneArtifactId', 'idempotencyKey'])
    .index('by_userId_and_capstoneArtifactId', ['userId', 'capstoneArtifactId']),

  learnM5CapstoneAwards: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
    milestoneId: v.id('learnMilestones'), objectiveId: v.id('learnObjectives'), capstoneArtifactId: v.id('learnM5CapstoneArtifacts'),
    storageVersion: v.literal('learn-v2.m5-capstones-storage.v1'), contractVersion: v.literal('learn-v2.m5-capstones.v1'),
    capstoneId: v.string(), ownerKey: v.string(), capabilityLabel: v.string(), milestoneTitle: v.string(),
    artifactRevision: v.string(), deliverableSha256: v.string(),
    defenseOpportunityId: v.optional(v.id('learnAssessmentOpportunities')),
    defenseSubmissionId: v.id('learnResponses'), defenseAttemptId: v.id('masteryAttempts'), defenseCaseId: v.id('learnAssessmentCases'),
    defenseSealedAtMs: v.number(), defenseScoredAtMs: v.number(), defenseScorePercent: v.number(), rubricCommitHash: v.string(),
    prerequisiteObjectiveIds: v.array(v.id('learnObjectives')), sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    evidenceCommitmentDigest: v.string(), awardedAtMs: v.number(), rightsDependent: v.boolean(),
    revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_capstoneArtifactId', ['userId', 'capstoneArtifactId'])
    .index('by_userId_and_defenseSubmissionId', ['userId', 'defenseSubmissionId'])
    .index('by_userId_and_defenseOpportunityId', ['userId', 'defenseOpportunityId']),

  // Server-controlled immutable approved public competence label catalog
  // (never writable by learner draft map editing; strictly excluded from learner data exports & pilot scopes).
  learnM5CompetenceApprovedLabels: defineTable({
    labelKey: v.string(),
    milestoneStableKey: v.string(),
    objectiveStableKey: v.string(),
    capabilityLabel: v.string(),
    milestoneTitle: v.string(),
    catalogSource: v.union(v.literal('starter_track_catalog'), v.literal('server_approved_catalog')),
    status: v.union(v.literal('approved'), v.literal('revoked')),
    approvedAtMs: v.number(),
    revokedAtMs: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_labelKey', ['labelKey'])
    .index('by_milestoneStableKey_and_objectiveStableKey', ['milestoneStableKey', 'objectiveStableKey']),

  // Server-controlled Ed25519 key registry (strictly excluded from learner data exports & pilot scopes).
  learnM5CompetenceSigningKeys: defineTable({
    keyId: v.string(), algorithm: v.literal('Ed25519'),
    status: v.union(v.literal('active'), v.literal('retired'), v.literal('revoked')),
    publicKeySpkiBase64Url: v.string(),
    publicKeyJwk: v.object({ kty: v.literal('OKP'), crv: v.literal('Ed25519'), x: v.string() }),
    wrappedPrivateKeyPkcs8Base64Url: v.optional(v.string()), wrappedPrivateKeyNonceBase64Url: v.optional(v.string()),
    keyWrapVersion: v.optional(v.literal('ed25519-wrap-v1')),
    activatedAtMs: v.number(), retiredAtMs: v.optional(v.number()), revokedAtMs: v.optional(v.number()),
    createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_keyId', ['keyId'])
    .index('by_status', ['status']),

  learnM5CompetenceLinks: defineTable({
    userId: v.string(), learningVoidId: v.id('learningVoids'), blueprintRevisionId: v.id('learnBlueprintRevisions'),
    milestoneId: v.id('learnMilestones'), objectiveId: v.id('learnObjectives'),
    capstoneArtifactId: v.id('learnM5CapstoneArtifacts'), capstoneAwardId: v.id('learnM5CapstoneAwards'),
    storageVersion: v.literal('learn-v2.m5-capstones-storage.v1'), schemaVersion: v.literal('budds.competence.v1'),
    policyVersion: v.literal('learn-v2.m5-capstones.v1'), credentialRef: v.string(), keyId: v.string(),
    capabilityLabel: v.string(), milestoneTitle: v.string(), evidenceCommitmentDigest: v.string(), signedEnvelopeJson: v.string(),
    learnerConsentRecordedAtMs: v.number(), awardedAtMs: v.number(), issuedAtMs: v.number(), expiresAtMs: v.number(),
    revocationState: v.union(v.literal('active'), v.literal('revoked')), previouslyRevokedOrWithdrawn: v.boolean(),
    revokedAtMs: v.optional(v.number()), revocationReason: v.optional(v.string()),
    defenseSubmissionId: v.id('learnResponses'), defenseAttemptId: v.id('masteryAttempts'),
    prerequisiteObjectiveIds: v.array(v.id('learnObjectives')), sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')),
    sourceCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({ canonicalUrl: v.string(), pathRightsRevision: v.union(v.number(), v.null()), representationRightsRevision: v.union(v.number(), v.null()) }))),
    rightsDependent: v.boolean(), revision: v.number(), createdAt: v.number(), updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_learningVoidId_and_blueprintRevisionId', ['userId', 'learningVoidId', 'blueprintRevisionId'])
    .index('by_userId_and_capstoneArtifactId', ['userId', 'capstoneArtifactId'])
    .index('by_userId_and_credentialRef', ['userId', 'credentialRef'])
    .index('by_credentialRef', ['credentialRef']),

  // Milestone M5-02B Creator & Community Track Publishing (`budds.track.v1`, strictly additive).
  // Physically isolated from private folders, personal documents, and Learn Standard #20 assessment tables.
  learnM5CreatorTrackDrafts: defineTable({
    userId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    draftId: v.string(),
    trackId: v.string(),
    ownerWorkspaceRef: v.string(),
    privateAuthorNotes: v.union(v.string(), v.null()),
    basePublishedRevisionNumber: v.union(v.number(), v.null()),
    manifestJson: v.string(),
    forkLineageJson: v.union(v.string(), v.null()),
    parentRevisionDocId: v.optional(v.id('learnM5CreatorTrackRevisions')),
    directSourceCanonicalUrls: v.array(v.string()),
    inheritedSourceCanonicalUrls: v.array(v.string()),
    ancestorTrackIds: v.array(v.string()),
    sourceAuthorityPins: v.optional(v.array(v.object({
      canonicalUrl: v.string(),
      pathRightsRevision: v.union(v.number(), v.null()),
      representationRightsRevision: v.union(v.number(), v.null()),
    }))),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_draftId', ['userId', 'draftId'])
    .index('by_userId_and_trackId', ['userId', 'trackId']),

  // Immutable published `budds.track.v1` public revisions. Preserved across account deletion so
  // other learners' enrollments and descendant forks remain auditable; `authorUserId` is server-only.
  learnM5CreatorTrackRevisions: defineTable({
    authorUserId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    schemaVersion: v.literal('budds.track.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    revisionId: v.string(),
    trackId: v.string(),
    slug: v.string(),
    revisionNumber: v.number(),
    isLatest: v.boolean(),
    discipline: v.union(
      v.literal('computer_science'),
      v.literal('software_engineering'),
      v.literal('data_and_math'),
      v.literal('economics'),
      v.literal('communication_and_reasoning'),
      v.literal('natural_sciences'),
      v.literal('humanities_and_design'),
    ),
    pricingModel: v.union(v.literal('free'), v.literal('paid')),
    status: v.union(v.literal('published'), v.literal('suppressed')),
    suppressedReason: v.union(
      v.literal('source_withdrawn'),
      v.literal('rights_hold'),
      v.literal('moderation_hold'),
      v.null(),
    ),
    canonicalDigest: v.string(),
    revisionJson: v.string(),
    parentTrackId: v.union(v.string(), v.null()),
    parentRevisionId: v.union(v.string(), v.null()),
    rootTrackId: v.string(),
    ancestorTrackIds: v.array(v.string()),
    forkDepth: v.number(),
    dependencyCanonicalUrls: v.array(v.string()),
    sourceAuthorityPins: v.array(v.object({
      canonicalUrl: v.string(),
      pathRightsRevision: v.union(v.number(), v.null()),
      representationRightsRevision: v.union(v.number(), v.null()),
    })),
    publishedAtMs: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_revisionId', ['revisionId'])
    .index('by_trackId_and_revisionNumber', ['trackId', 'revisionNumber'])
    .index('by_isLatest_and_publishedAtMs', ['isLatest', 'publishedAtMs'])
    .index('by_isLatest_and_discipline_and_publishedAtMs', ['isLatest', 'discipline', 'publishedAtMs'])
    .index('by_rootTrackId', ['rootTrackId'])
    .index('by_parentTrackId', ['parentTrackId'])
    .index('by_authorUserId', ['authorUserId']),

  // Independently authorized Learn Standard #20 assessment packages (strictly owner/authorized-only,
  // physically excluded from public `budds.track.v1` JSON, learner forks, and personal data exports).
  learnM5CreatorTrackAssessments: defineTable({
    userId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    assessmentPackageId: v.string(),
    trackId: v.string(),
    revisionNumber: v.number(),
    status: v.union(v.literal('draft'), v.literal('authorized'), v.literal('revoked')),
    heldOutItemCount: v.number(),
    heldOutPromptsJson: v.string(),
    rubricCommitHash: v.string(),
    authorizedAtMs: v.union(v.number(), v.null()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_trackId', ['userId', 'trackId'])
    .index('by_userId_and_assessmentPackageId', ['userId', 'assessmentPackageId'])
    .index('by_trackId', ['trackId']),

  // Owner-scoped learner track enrollments pinned to an immutable published revision.
  learnM5CreatorTrackEnrollments: defineTable({
    userId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    enrollmentId: v.string(),
    trackId: v.string(),
    revisionId: v.string(),
    revisionDocId: v.id('learnM5CreatorTrackRevisions'),
    revisionNumber: v.number(),
    pricingModel: v.union(v.literal('free'), v.literal('paid')),
    entitlementId: v.union(v.string(), v.null()),
    status: v.union(v.literal('active'), v.literal('paused_withdrawn'), v.literal('unenrolled')),
    enrolledAtMs: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_trackId', ['userId', 'trackId'])
    .index('by_userId_and_status', ['userId', 'status']),

  // Separate creator commerce product records (never required for free public tracks).
  learnM5CreatorTrackProducts: defineTable({
    userId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    productId: v.string(),
    trackId: v.string(),
    currency: v.literal('USD'),
    priceCents: v.number(),
    status: v.union(v.literal('active'), v.literal('paused'), v.literal('archived')),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_trackId', ['trackId'])
    .index('by_productId', ['productId']),

  // Separate buyer purchase entitlement records with deterministic idempotency keys & strict transitions.
  learnM5CreatorTrackEntitlements: defineTable({
    userId: v.string(),
    creatorUserId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    entitlementId: v.string(),
    productId: v.string(),
    trackId: v.string(),
    idempotencyKey: v.string(),
    serverConfirmed: v.boolean(),
    status: v.union(
      v.literal('active'),
      v.literal('pending'),
      v.literal('refunded'),
      v.literal('revoked'),
      v.literal('disputed'),
      v.literal('cancelled'),
    ),
    priceCents: v.number(),
    currency: v.literal('USD'),
    confirmedAtMs: v.number(),
    refundedAtMs: v.union(v.number(), v.null()),
    expiresAtMs: v.union(v.number(), v.null()),
    revision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_trackId', ['userId', 'trackId'])
    .index('by_userId_and_entitlementId', ['userId', 'entitlementId'])
    .index('by_idempotencyKey', ['idempotencyKey'])
    .index('by_entitlementId', ['entitlementId']),

  // Separate creator settlement ledger entries tied deterministically to entitlement events.
  learnM5CreatorTrackSettlements: defineTable({
    userId: v.string(),
    storageVersion: v.literal('learn-v2.m5-creator-tracks-storage.v1'),
    policyVersion: v.literal('learn-v2.m5-creator-tracks.v1'),
    settlementId: v.string(),
    entitlementId: v.string(),
    productId: v.string(),
    trackId: v.string(),
    idempotencyKey: v.string(),
    entryKind: v.union(
      v.literal('sale_credit'),
      v.literal('refund_debit'),
      v.literal('revocation_debit'),
      v.literal('payout_hold'),
    ),
    grossCents: v.number(),
    platformFeeCents: v.number(),
    creatorNetCents: v.number(),
    currency: v.literal('USD'),
    status: v.union(v.literal('pending'), v.literal('settled'), v.literal('reversed')),
    recordedAtMs: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_userId_and_trackId', ['userId', 'trackId'])
    .index('by_entitlementId', ['entitlementId'])
    .index('by_idempotencyKey', ['idempotencyKey']),
})
