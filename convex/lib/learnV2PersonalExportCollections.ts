import type { ADAPTIVE_LEARN_EXPORT_COLLECTIONS, LEARN_PROGRESSION_COLLECTIONS, LEARN_TEACHING_BRIEF_COLLECTIONS } from '../../shared/adaptive-learn-storage-manifest'
import type { LEARN_MEASUREMENT_COLLECTIONS } from '../../shared/learn-v2-measurement-storage-manifest'
import type { LEARN_PHASE_E_COLLECTIONS } from '../../shared/learn-phase-e-capabilities'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

type RegisteredCollection =
  | typeof ADAPTIVE_LEARN_EXPORT_COLLECTIONS[number]
  | typeof LEARN_MEASUREMENT_COLLECTIONS[number]
  | typeof LEARN_PROGRESSION_COLLECTIONS[number]
  | typeof LEARN_TEACHING_BRIEF_COLLECTIONS[number]
  | typeof LEARN_PHASE_E_COLLECTIONS[number]
type ContentKind = 'metadata' | 'content' | 'response_body' | 'legacy_response'

export const PILOT_EXPORT_FLAGS = {
  learnSeparationProofs: 'hasPilotProofs',
  learnPilotStimulusExposures: 'hasPilotStimulusHistory',
} as const satisfies Record<string, keyof Doc<'users'>>

export const PROGRESSION_EXPORT_FLAGS = {
  learnReadinessSnapshotSources: 'hasProgressionRecords',
  learnReadinessSnapshots: 'hasProgressionRecords',
  learnRevisionHandoffReceipts: 'hasProgressionRecords',
  learnProtectedWorkLinks: 'hasProgressionRecords',
  learnEarnedObligations: 'hasProgressionRecords',
  learnVoidReplacementGuards: 'hasProgressionRecords',
} as const satisfies Record<typeof LEARN_PROGRESSION_COLLECTIONS[number], keyof Doc<'users'>>

export const TEACHING_BRIEF_EXPORT_FLAGS = {
  learnLearnerBriefDependencies: 'hasTeachingBriefRecords',
  learnLearnerBriefSnapshots: 'hasTeachingBriefRecords',
} as const satisfies Record<typeof LEARN_TEACHING_BRIEF_COLLECTIONS[number], keyof Doc<'users'>>

export const PHASE_E_EXPORT_FLAGS = {
  // Learner Model (#474) — 4 tables
  learnLearnerModelEvents: 'hasLearnerModelRecords',
  learnLearnerModelPreferences: 'hasLearnerModelRecords',
  learnLearnerModelProjections: 'hasLearnerModelRecords',
  learnLearnerModelState: 'hasLearnerModelRecords',
  // Mastery Ladder (#476) — 4 tables
  learnMasteryLadderDependencies: 'hasMasteryLadderRecords',
  learnMasteryLadderAuditSlots: 'hasMasteryLadderRecords',
  learnMasteryLadderDecisions: 'hasMasteryLadderRecords',
  learnMasteryLadderRecords: 'hasMasteryLadderRecords',
  // FSRS-7 Review Clock (#475) — 3 tables
  learnReviewClockEvents: 'hasReviewClockRecords',
  learnReviewClocks: 'hasReviewClockRecords',
  learnReviewClockPolicies: 'hasReviewClockRecords',
  // Concept Identity (#473) — 7 tables
  learnConceptDependencies: 'hasConceptRecords',
  learnConceptObservationLinks: 'hasConceptRecords',
  learnConceptMappingEvents: 'hasConceptRecords',
  learnConceptMappings: 'hasConceptRecords',
  learnConceptCapabilities: 'hasConceptRecords',
  learnConceptRevisions: 'hasConceptRecords',
  learnConcepts: 'hasConceptRecords',
} as const satisfies Record<typeof LEARN_PHASE_E_COLLECTIONS[number], keyof Doc<'users'>>

export const PHASE_G_EXPORT_FLAGS = {
  phaseGSearchReservations: 'hasPhaseGSearchRecords',
} as const satisfies Record<'phaseGSearchReservations', keyof Doc<'users'>>

export const PHASE_G_FOLDERLESS_EXPORT_FLAGS = {
  phaseGFolderlessVoids: 'hasPhaseGFolderlessRecords',
  phaseGFolderlessSources: 'hasPhaseGFolderlessRecords',
} as const satisfies Record<'phaseGFolderlessVoids' | 'phaseGFolderlessSources', keyof Doc<'users'>>

export const M2_DAILY_LOOP_EXPORT_FLAGS = {
  learnSessionTutorTurns: 'hasM2DailyLoopRecords',
  learnSessionWorkingState: 'hasM2DailyLoopRecords',
  learnSubjectPortfolioProfiles: 'hasM2DailyLoopRecords',
  learnWeeklyAvailabilityProfiles: 'hasM2DailyLoopRecords',
  learnMisconceptionResolutions: 'hasM2DailyLoopRecords',
} as const satisfies Record<
  'learnSessionTutorTurns' | 'learnSessionWorkingState' | 'learnSubjectPortfolioProfiles' | 'learnWeeklyAvailabilityProfiles' | 'learnMisconceptionResolutions',
  keyof Doc<'users'>
>

export const M4_MULTIMODAL_EXPORT_FLAGS = {
  learnM4MultimodalArtifacts: 'hasLearnM4MultimodalRecords',
  learnM4MaintenanceDrillStates: 'hasLearnM4MultimodalRecords',
  learnM4ConceptLabCache: 'hasLearnM4MultimodalRecords',
} as const satisfies Record<
  'learnM4MultimodalArtifacts' | 'learnM4MaintenanceDrillStates' | 'learnM4ConceptLabCache',
  keyof Doc<'users'>
>

export const LEARN_M4_PHASE_F_STORAGE_VERSION = 'learn-v2.m4-phase-f-storage.v1' as const
export const LEARN_M4_PHASE_F_OWNER_COLLECTIONS = Object.freeze([
  'learnM4PhaseFDeliveredExposures',
  'learnM4PhaseFMilestoneAssignments',
  'learnM4PhaseFNextMoveDecisions',
] as const)
export type LearnM4PhaseFOwnerCollection = typeof LEARN_M4_PHASE_F_OWNER_COLLECTIONS[number]
export const M4_PHASE_F_EXPORT_FLAGS = {
  learnM4PhaseFNextMoveDecisions: 'hasLearnM4PhaseFRecords',
  learnM4PhaseFMilestoneAssignments: 'hasLearnM4PhaseFRecords',
  learnM4PhaseFDeliveredExposures: 'hasLearnM4PhaseFRecords',
} as const satisfies Record<LearnM4PhaseFOwnerCollection, keyof Doc<'users'>>
export const isLearnM4PhaseFCollection = (table: string): table is LearnM4PhaseFOwnerCollection => Object.hasOwn(M4_PHASE_F_EXPORT_FLAGS, table)

export const LEARN_M5_CAPSTONE_STORAGE_VERSION = 'learn-v2.m5-capstones-storage.v1' as const
export const LEARN_M5_CAPSTONE_OWNER_COLLECTIONS = Object.freeze([
  'learnM5CompetenceLinks',
  'learnM5CapstoneAwards',
  'learnM5CapstoneLocalReceipts',
  'learnM5CapstoneArtifacts',
] as const)
export type LearnM5CapstoneOwnerCollection = typeof LEARN_M5_CAPSTONE_OWNER_COLLECTIONS[number]
export const M5_CAPSTONE_EXPORT_FLAGS = {
  learnM5CapstoneArtifacts: 'hasM5CapstoneRecords',
  learnM5CapstoneLocalReceipts: 'hasM5CapstoneRecords',
  learnM5CapstoneAwards: 'hasM5CapstoneRecords',
  learnM5CompetenceLinks: 'hasM5CapstoneRecords',
} as const satisfies Record<LearnM5CapstoneOwnerCollection, keyof Doc<'users'>>
export const isLearnM5CapstoneCollection = (table: string): table is LearnM5CapstoneOwnerCollection => Object.hasOwn(M5_CAPSTONE_EXPORT_FLAGS, table)

export const LEARN_M5_CREATOR_TRACK_STORAGE_VERSION = 'learn-v2.m5-creator-tracks-storage.v1' as const
export const LEARN_M5_CREATOR_TRACK_OWNER_COLLECTIONS = Object.freeze([
  'learnM5CreatorTrackDrafts',
  'learnM5CreatorTrackEnrollments',
  'learnM5CreatorTrackProducts',
  'learnM5CreatorTrackEntitlements',
  'learnM5CreatorTrackSettlements',
] as const)
export type LearnM5CreatorTrackOwnerCollection = typeof LEARN_M5_CREATOR_TRACK_OWNER_COLLECTIONS[number]
export const M5_CREATOR_TRACK_EXPORT_FLAGS = {
  learnM5CreatorTrackDrafts: 'hasM5CreatorTrackRecords',
  learnM5CreatorTrackEnrollments: 'hasM5CreatorTrackRecords',
  learnM5CreatorTrackProducts: 'hasM5CreatorTrackRecords',
  learnM5CreatorTrackEntitlements: 'hasM5CreatorTrackRecords',
  learnM5CreatorTrackSettlements: 'hasM5CreatorTrackRecords',
} as const satisfies Record<LearnM5CreatorTrackOwnerCollection, keyof Doc<'users'>>
export const isLearnM5CreatorTrackCollection = (table: string): table is LearnM5CreatorTrackOwnerCollection => Object.hasOwn(M5_CREATOR_TRACK_EXPORT_FLAGS, table)

export async function setPilotExportFlag(ctx: Pick<MutationCtx, 'db'>, userId: string, collection: keyof typeof PILOT_EXPORT_FLAGS, present: true | undefined) {
  const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
  const field = PILOT_EXPORT_FLAGS[collection]
  if (user && user[field] !== present) await ctx.db.patch(user._id, { [field]: present })
}

// One inventory for both export paths. Content includes saved work, source
// downloads, free-form descriptions, prompts, feedback, transcripts and caches.
// A row in a content collection is conservatively possible support even when
// its optional body is absent, so later updates cannot escape an earlier grant.
// Metadata projections expose only names/joins, closed state, timing or counts.
export const PERSONAL_EXPORT_COLLECTION_POLICY = {
  learnPostSealTeachingSources: 'metadata',
  learnPostSealPracticeBindings: 'metadata',
  learnPostSealHelpReceipts: 'metadata',
  learnPostSealSourceLinks: 'metadata',
  learningThreadContributions: 'metadata',
  learningThreads: 'content',
  learningThreadActivities: 'content',
  learningThreadArtifacts: 'content',
  learnActivityEvidenceLinks: 'metadata',
  learnActivityDecisions: 'metadata',
  learnActivityEvents: 'metadata',
  learnActivityCommandReceipts: 'metadata',
  learnAdaptiveThreadDeletionJobs: 'metadata',
  learnActivityOverrides: 'metadata',
  learningThreadPreferences: 'content',
  learningThreadPromotionProposals: 'metadata',
  learnAdaptiveExperimentAssignments: 'metadata',
  // #516 lineage exports contain only closed states and timing metadata.
  learnArtifactLineages: 'metadata',
  learnArtifactLineageOrigins: 'metadata',
  learnArtifactCaseBindings: 'metadata',
  learnArtifactValidations: 'metadata',
  learnSeparationProofs: 'metadata',
  learnPilotStimulusExposures: 'metadata',
  learnArtifactSourceLinks: 'metadata',
  learnMeasurementReportCells: 'metadata',
  learnMeasurementReportRows: 'metadata',
  learnMeasurementReportRuns: 'metadata',
  learnMeasurementReportViewerGrants: 'metadata',
  learnResponseBodies: 'response_body',
  learnResponseEvidenceLinks: 'metadata',
  learnResponseIntegrityEvents: 'metadata',
  learnResponseCommandReceipts: 'metadata',
  learnScoringExecutions: 'metadata',
  learnResponses: 'metadata',
  learnResponseSlots: 'metadata',
  learnAssessmentOpportunities: 'metadata',
  learnMeasurementAssignments: 'metadata',
  learnMeasurementSupports: 'metadata',
  learnMeasurementClaims: 'metadata',
  learnMeasurementScoringSpecs: 'metadata',
  learnMeasurementItems: 'metadata',
  learnMeasurementFamilies: 'metadata',
  learnMeasurementValidations: 'metadata',
  learnMeasurementReportFacts: 'metadata',
  learnMeasurementSourceWatermarks: 'metadata',
  learnMeasurementDueWork: 'metadata',
  learnMeasurementTodayLedgers: 'metadata',
  learnMeasurementTodayAuthorities: 'metadata',
  learnMeasurementTodayWindowEvents: 'metadata',
  learnAssessmentExposures: 'metadata',
  learnAssessmentCases: 'metadata',
  learnAssessmentCatalogs: 'metadata',
  folders: 'content',
  documents: 'content',
  conversations: 'metadata',
  messages: 'content',
  quizzes: 'content',
  quizQuestions: 'content',
  quizAttempts: 'content',
  quizAnswerAssessments: 'content',
  flashcardSets: 'content',
  flashcards: 'content',
  flashcardRooms: 'metadata',
  flashcardRoomCards: 'content',
  flashcardRoomVersions: 'content',
  flashcardVersionCards: 'content',
  courses: 'content',
  courseSections: 'content',
  learnProfile: 'metadata',
  tasks: 'content',
  reviewItems: 'content',
  reviewSessions: 'metadata',
  calendarConnections: 'metadata',
  calendarEvents: 'content',
  audioOverviewJobs: 'content',
  audioOverviewSourceManifests: 'metadata',
  audioOverviewSourceManifestEntries: 'metadata',
  audioOverviewOutlines: 'content',
  audioOverviewLearningObjectives: 'content',
  audioOverviewOutlineSources: 'metadata',
  audioOverviewClaimLedgers: 'metadata',
  audioOverviewClaims: 'content',
  audioOverviewClaimSources: 'metadata',
  audioOverviewEpisodes: 'content',
  audioOverviewScenes: 'content',
  audioOverviewUtterances: 'content',
  audioOverviewUtteranceSources: 'metadata',
  audioOverviewUtteranceClaims: 'metadata',
  audioOverviewAudioArtifacts: 'metadata',
  audioOverviewSceneQualityGates: 'content',
  audioOverviewAlignments: 'content',
  audioOverviewAlignmentSegments: 'content',
  audioOverviewJobTurns: 'content',
  audioOverviews: 'content',
  audioOverviewInterjections: 'content',
  audioOverviewInterjectionsV2: 'content',
  audioOverviewInterjectionUtterances: 'content',
  audioOverviewInterjectionSources: 'metadata',
  learningVoids: 'metadata',
  learnBlueprints: 'metadata',
  learnBlueprintRevisions: 'metadata',
  learnMilestones: 'metadata',
  learnObjectives: 'content',
  learnObjectivePrerequisites: 'metadata',
  learnSourceIdentities: 'metadata',
  learnSourceSnapshots: 'metadata',
  learnFolderSourceManifests: 'metadata',
  learnFolderSourceManifestFolders: 'metadata',
  learnFolderSourceManifestEntries: 'metadata',
  learnSourceExcerpts: 'metadata',
  learnObjectiveSources: 'metadata',
  learnClaimSupports: 'metadata',
  masteryAttempts: 'legacy_response',
  masteryRecords: 'metadata',
  studyPlans: 'metadata',
  studyPlanRevisions: 'metadata',
  studySessions: 'metadata',
  studySessionRetrievalObjectives: 'metadata',
  sessionContent: 'metadata',
  sessionContentBlocks: 'metadata',
  sessionContentClaims: 'metadata',
  calendarProjections: 'metadata',
  reminderPolicies: 'metadata',
  searchQuotaBuckets: 'metadata',
  searchReservations: 'metadata',
  learnJobs: 'metadata',
  learnLifecycleReceipts: 'metadata',
  learnPlanCommandReceipts: 'metadata',
  learnPlanAuditEvents: 'metadata',
  learnSourceFetchLeases: 'metadata',
  learnSourceFetchRateEvents: 'metadata',
  learnSourceCommandReceipts: 'metadata',
  learnMasteryScoringRateEvents: 'metadata',
  calendarReconciliationProposals: 'metadata',
  calendarWebhookReceipts: 'metadata',
  calendarWatchChannels: 'metadata',
  learnReadinessSnapshotSources: 'metadata',
  learnReadinessSnapshots: 'metadata',
  learnRevisionHandoffReceipts: 'metadata',
  learnProtectedWorkLinks: 'metadata',
  learnEarnedObligations: 'metadata',
  learnVoidReplacementGuards: 'metadata',
  learnLearnerBriefDependencies: 'metadata',
  learnLearnerBriefSnapshots: 'metadata',
  learnLearnerModelEvents: 'metadata',
  learnLearnerModelPreferences: 'metadata',
  learnLearnerModelProjections: 'metadata',
  learnLearnerModelState: 'metadata',
  learnMasteryLadderDependencies: 'metadata',
  learnMasteryLadderAuditSlots: 'metadata',
  learnMasteryLadderDecisions: 'metadata',
  learnMasteryLadderRecords: 'metadata',
  learnReviewClockEvents: 'metadata',
  learnReviewClocks: 'metadata',
  learnReviewClockPolicies: 'metadata',
  learnConceptDependencies: 'metadata',
  learnConceptObservationLinks: 'metadata',
  learnConceptMappingEvents: 'metadata',
  learnConceptMappings: 'metadata',
  learnConceptCapabilities: 'metadata',
  learnConceptRevisions: 'metadata',
  learnConcepts: 'metadata',
  phaseGSearchReservations: 'metadata',
  phaseGFolderlessVoids: 'metadata',
  phaseGFolderlessSources: 'metadata',
  learnSessionTutorTurns: 'metadata',
  learnSessionWorkingState: 'metadata',
  learnSubjectPortfolioProfiles: 'metadata',
  learnWeeklyAvailabilityProfiles: 'metadata',
  learnMisconceptionResolutions: 'metadata',
  learnM4MultimodalArtifacts: 'metadata',
  learnM4MaintenanceDrillStates: 'metadata',
  learnM4ConceptLabCache: 'metadata',
  learnM4PhaseFNextMoveDecisions: 'metadata',
  learnM4PhaseFMilestoneAssignments: 'metadata',
  learnM4PhaseFDeliveredExposures: 'metadata',
  learnM5CapstoneArtifacts: 'metadata',
  learnM5CapstoneLocalReceipts: 'metadata',
  learnM5CapstoneAwards: 'metadata',
  learnM5CompetenceLinks: 'metadata',
  learnM5CreatorTrackDrafts: 'metadata',
  learnM5CreatorTrackEnrollments: 'metadata',
  learnM5CreatorTrackProducts: 'metadata',
  learnM5CreatorTrackEntitlements: 'metadata',
  learnM5CreatorTrackSettlements: 'metadata',
} as const satisfies Record<RegisteredCollection, ContentKind> & Record<string, ContentKind>

export type PersonalExportCollection = keyof typeof PERSONAL_EXPORT_COLLECTION_POLICY
const PILOT_TAGGED_EXPORT_TABLES = [
  'learningVoids', 'learnBlueprints', 'learnBlueprintRevisions', 'learnObjectives', 'learnSourceIdentities',
  'learnSourceSnapshots', 'learnSourceExcerpts', 'learnObjectiveSources', 'learnClaimSupports', 'studyPlans',
  'studyPlanRevisions', 'studySessions', 'studySessionRetrievalObjectives', 'sessionContentBlocks', 'sessionContentClaims',
  'learnJobs', 'learnLifecycleReceipts', 'learnPlanCommandReceipts', 'learnPlanAuditEvents', 'masteryAttempts', 'masteryRecords',
  'learningThreads', 'learningThreadActivities', 'learningThreadArtifacts', 'learnActivityEvidenceLinks', 'learnActivityDecisions',
  'learnActivityEvents', 'learnActivityCommandReceipts', 'learnAdaptiveThreadDeletionJobs',
  'learnMeasurementDueWork', 'courseSections',
] as const satisfies readonly PersonalExportCollection[]

const taggedExportTables = new Set<string>(PILOT_TAGGED_EXPORT_TABLES)
export function hasPilotExportTag(table: string): table is typeof PILOT_TAGGED_EXPORT_TABLES[number] {
  return taggedExportTables.has(table)
}

export function partitionsPilotExport(table: string) {
  return table === 'folders' || table === 'sessionContent' || hasPilotExportTag(table)
}

export type PersonalExportContentCollection = {
  [Table in PersonalExportCollection]: typeof PERSONAL_EXPORT_COLLECTION_POLICY[Table] extends 'metadata' ? never : Table
}[PersonalExportCollection]
export const PERSONAL_EXPORT_COLLECTIONS = Object.keys(PERSONAL_EXPORT_COLLECTION_POLICY) as PersonalExportCollection[]
export const PERSONAL_EXPORT_CONTENT_COLLECTIONS = PERSONAL_EXPORT_COLLECTIONS.filter(
  (table): table is PersonalExportContentCollection => PERSONAL_EXPORT_COLLECTION_POLICY[table] !== 'metadata',
)

// attemptAnswers are exported only through an owned quizAttempt. The parent
// also exports its legacy answers and is always counted as possible content.
// courseSourceDocs disclose only document/folder joins; documents own downloads.
export const PERSONAL_EXPORT_CHILD_CONTENT_PARENTS = { attemptAnswers: 'quizAttempts' } as const
