/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accountDeletion from "../accountDeletion.js";
import type * as archiveMultiChat from "../archiveMultiChat.js";
import type * as audioOverviewInterjections from "../audioOverviewInterjections.js";
import type * as audioOverviewInterjectionsV2 from "../audioOverviewInterjectionsV2.js";
import type * as audioOverviewJobUploadActions from "../audioOverviewJobUploadActions.js";
import type * as audioOverviewJobs from "../audioOverviewJobs.js";
import type * as audioOverviewRooms from "../audioOverviewRooms.js";
import type * as audioOverviewUploadActions from "../audioOverviewUploadActions.js";
import type * as audioOverviewUploads from "../audioOverviewUploads.js";
import type * as audioOverviewV2 from "../audioOverviewV2.js";
import type * as audioOverviews from "../audioOverviews.js";
import type * as auth from "../auth.js";
import type * as calendarConnections from "../calendarConnections.js";
import type * as calendarEventCleanup from "../calendarEventCleanup.js";
import type * as calendarEvents from "../calendarEvents.js";
import type * as contentFlags from "../contentFlags.js";
import type * as conversations from "../conversations.js";
import type * as courseDeletion from "../courseDeletion.js";
import type * as courseSections from "../courseSections.js";
import type * as courseSourceDocs from "../courseSourceDocs.js";
import type * as courses from "../courses.js";
import type * as crons from "../crons.js";
import type * as dataExport from "../dataExport.js";
import type * as documentActions from "../documentActions.js";
import type * as documentImports from "../documentImports.js";
import type * as documents from "../documents.js";
import type * as flashcardRooms from "../flashcardRooms.js";
import type * as folderIcons from "../folderIcons.js";
import type * as folderPalette from "../folderPalette.js";
import type * as folders from "../folders.js";
import type * as http from "../http.js";
import type * as learnAdaptive from "../learnAdaptive.js";
import type * as learnAdaptiveAccess from "../learnAdaptiveAccess.js";
import type * as learnAdaptiveActivities from "../learnAdaptiveActivities.js";
import type * as learnAdaptiveCanvas from "../learnAdaptiveCanvas.js";
import type * as learnAdaptiveCommands from "../learnAdaptiveCommands.js";
import type * as learnAdaptiveContributionRetention from "../learnAdaptiveContributionRetention.js";
import type * as learnActivityEventRetention from "../learnActivityEventRetention.js";
import type * as learnAdaptiveClarifications from "../learnAdaptiveClarifications.js";
import type * as learnAdaptiveDrafts from "../learnAdaptiveDrafts.js";
import type * as learnAdaptiveEvidence from "../learnAdaptiveEvidence.js";
import type * as learnAdaptiveExperiment from "../learnAdaptiveExperiment.js";
import type * as learnAdaptiveRecovery from "../learnAdaptiveRecovery.js";
import type * as learnAdaptiveRouting from "../learnAdaptiveRouting.js";
import type * as learnConcepts from "../learnConcepts.js";
import type * as learnM2DailyLoop from "../learnM2DailyLoop.js";
import type * as learnM2ExpandingMaps from "../learnM2ExpandingMaps.js";
import type * as learnM2Exports from "../learnM2Exports.js";
import type * as learnM2Tutor from "../learnM2Tutor.js";
import type * as learnM3Billing from "../learnM3Billing.js";
import type * as learnM3Byok from "../learnM3Byok.js";
import type * as learnM3HarnessFoundation from "../learnM3HarnessFoundation.js";
import type * as learnM3McpTools from "../learnM3McpTools.js";
import type * as learnM3OAuth from "../learnM3OAuth.js";
import type * as learnM3StarterTracks from "../learnM3StarterTracks.js";
import type * as learnM4MultimodalStudio from "../learnM4MultimodalStudio.js";
import type * as learnM4PhaseFPlanner from "../learnM4PhaseFPlanner.js";
import type * as learnM5Capstones from "../learnM5Capstones.js";
import type * as learnM5CreatorTracks from "../learnM5CreatorTracks.js";
import type * as learnPhaseGDiscoveryAction from "../learnPhaseGDiscoveryAction.js";
import type * as learnPhaseGEmptyKb from "../learnPhaseGEmptyKb.js";
import type * as learnPhaseGSearch from "../learnPhaseGSearch.js";
import type * as learnProfile from "../learnProfile.js";
import type * as learnV2Assessments from "../learnV2Assessments.js";
import type * as learnV2ArtifactLineage from "../learnV2ArtifactLineage.js";
import type * as learnV2Assistance from "../learnV2Assistance.js";
import type * as learnV2MeasurementInventory from "../learnV2MeasurementInventory.js";
import type * as learnV2MeasurementReports from "../learnV2MeasurementReports.js";
import type * as learnV2Responses from "../learnV2Responses.js";
import type * as learnV2Access from "../learnV2Access.js";
import type * as learnV2Blueprints from "../learnV2Blueprints.js";
import type * as learnV2Calendar from "../learnV2Calendar.js";
import type * as learnV2CalendarReconciliation from "../learnV2CalendarReconciliation.js";
import type * as learnV2FolderManifests from "../learnV2FolderManifests.js";
import type * as learnV2HowYoureLearning from "../learnV2HowYoureLearning.js";
import type * as learnV2Journey from "../learnV2Journey.js";
import type * as learnV2LearnerModelControls from "../learnV2LearnerModelControls.js";
import type * as learnV2LearnerModelEval from "../learnV2LearnerModelEval.js";
import type * as learnV2Lifecycle from "../learnV2Lifecycle.js";
import type * as learnV2MapCalibration from "../learnV2MapCalibration.js";
import type * as learnV2Mastery from "../learnV2Mastery.js";
import type * as learnV2MasteryLadderReports from "../learnV2MasteryLadderReports.js";
import type * as learnV2PilotRetirement from "../learnV2PilotRetirement.js";
import type * as learnV2PilotSpaces from "../learnV2PilotSpaces.js";
import type * as learnV2Plans from "../learnV2Plans.js";
import type * as learnV2PostSealTeaching from "../learnV2PostSealTeaching.js";
import type * as learnV2Retention from "../learnV2Retention.js";
import type * as learnV2Search from "../learnV2Search.js";
import type * as learnV2SearchActions from "../learnV2SearchActions.js";
import type * as learnV2SessionContent from "../learnV2SessionContent.js";
import type * as learnV2SourceActions from "../learnV2SourceActions.js";
import type * as learnV2Sources from "../learnV2Sources.js";
import type * as learnV2Teaching from "../learnV2Teaching.js";
import type * as learnV2TeachingMembership from "../learnV2TeachingMembership.js";
import type * as learnV2Today from "../learnV2Today.js";
import type * as learnV2Upgrade from "../learnV2Upgrade.js";
import type * as lib_accountDeletionTombstone from "../lib/accountDeletionTombstone.js";
import type * as lib_adaptiveClaimProjection from "../lib/adaptiveClaimProjection.js";
import type * as lib_adaptiveLearnAccess from "../lib/adaptiveLearnAccess.js";
import type * as lib_audioOverviewLegacyBoundary from "../lib/audioOverviewLegacyBoundary.js";
import type * as lib_audioOverviewOrchestrationAuth from "../lib/audioOverviewOrchestrationAuth.js";
import type * as lib_audioOverviewPolicy from "../lib/audioOverviewPolicy.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_calendarTokenRuntime from "../lib/calendarTokenRuntime.js";
import type * as lib_dates from "../lib/dates.js";
import type * as lib_learnAdaptiveEvents from "../lib/learnAdaptiveEvents.js";
import type * as lib_learnV2Access from "../lib/learnV2Access.js";
import type * as lib_learnV2BlueprintAuthority from "../lib/learnV2BlueprintAuthority.js";
import type * as lib_learnV2BlueprintClone from "../lib/learnV2BlueprintClone.js";
import type * as lib_learnV2E2e from "../lib/learnV2E2e.js";
import type * as lib_learnV2MasteryScope from "../lib/learnV2MasteryScope.js";
import type * as lib_learnV2SourceSanitization from "../lib/learnV2SourceSanitization.js";
import type * as lib_masteryStateMachine from "../lib/masteryStateMachine.js";
import type * as lib_quizAnswerAssessment from "../lib/quizAnswerAssessment.js";
import type * as lib_quizGrading from "../lib/quizGrading.js";
import type * as lib_quizGradingLimits from "../lib/quizGradingLimits.js";
import type * as lib_sm2 from "../lib/sm2.js";
import type * as lib_streak from "../lib/streak.js";
import type * as messages from "../messages.js";
import type * as migrations from "../migrations.js";
import type * as quizAnswerAssessments from "../quizAnswerAssessments.js";
import type * as quizGrading from "../quizGrading.js";
import type * as quizzes from "../quizzes.js";
import type * as rateLimits from "../rateLimits.js";
import type * as reviewItems from "../reviewItems.js";
import type * as sourceExtractors from "../sourceExtractors.js";
import type * as tasks from "../tasks.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accountDeletion: typeof accountDeletion;
  archiveMultiChat: typeof archiveMultiChat;
  audioOverviewInterjections: typeof audioOverviewInterjections;
  audioOverviewInterjectionsV2: typeof audioOverviewInterjectionsV2;
  audioOverviewJobUploadActions: typeof audioOverviewJobUploadActions;
  audioOverviewJobs: typeof audioOverviewJobs;
  audioOverviewRooms: typeof audioOverviewRooms;
  audioOverviewUploadActions: typeof audioOverviewUploadActions;
  audioOverviewUploads: typeof audioOverviewUploads;
  audioOverviewV2: typeof audioOverviewV2;
  audioOverviews: typeof audioOverviews;
  auth: typeof auth;
  calendarConnections: typeof calendarConnections;
  calendarEventCleanup: typeof calendarEventCleanup;
  calendarEvents: typeof calendarEvents;
  contentFlags: typeof contentFlags;
  conversations: typeof conversations;
  courseDeletion: typeof courseDeletion;
  courseSections: typeof courseSections;
  courseSourceDocs: typeof courseSourceDocs;
  courses: typeof courses;
  crons: typeof crons;
  dataExport: typeof dataExport;
  documentActions: typeof documentActions;
  documentImports: typeof documentImports;
  documents: typeof documents;
  flashcardRooms: typeof flashcardRooms;
  folderIcons: typeof folderIcons;
  folderPalette: typeof folderPalette;
  folders: typeof folders;
  http: typeof http;
  learnAdaptive: typeof learnAdaptive;
  learnAdaptiveAccess: typeof learnAdaptiveAccess;
  learnAdaptiveActivities: typeof learnAdaptiveActivities;
  learnAdaptiveCanvas: typeof learnAdaptiveCanvas;
  learnAdaptiveCommands: typeof learnAdaptiveCommands;
  learnAdaptiveContributionRetention: typeof learnAdaptiveContributionRetention;
  learnActivityEventRetention: typeof learnActivityEventRetention;
  learnAdaptiveClarifications: typeof learnAdaptiveClarifications;
  learnAdaptiveDrafts: typeof learnAdaptiveDrafts;
  learnAdaptiveEvidence: typeof learnAdaptiveEvidence;
  learnAdaptiveExperiment: typeof learnAdaptiveExperiment;
  learnAdaptiveRecovery: typeof learnAdaptiveRecovery;
  learnAdaptiveRouting: typeof learnAdaptiveRouting;
  learnConcepts: typeof learnConcepts;
  learnM2DailyLoop: typeof learnM2DailyLoop;
  learnM2ExpandingMaps: typeof learnM2ExpandingMaps;
  learnM2Exports: typeof learnM2Exports;
  learnM2Tutor: typeof learnM2Tutor;
  learnM3Billing: typeof learnM3Billing;
  learnM3Byok: typeof learnM3Byok;
  learnM3HarnessFoundation: typeof learnM3HarnessFoundation;
  learnM3McpTools: typeof learnM3McpTools;
  learnM3OAuth: typeof learnM3OAuth;
  learnM3StarterTracks: typeof learnM3StarterTracks;
  learnM4MultimodalStudio: typeof learnM4MultimodalStudio;
  learnM4PhaseFPlanner: typeof learnM4PhaseFPlanner;
  learnM5Capstones: typeof learnM5Capstones;
  learnM5CreatorTracks: typeof learnM5CreatorTracks;
  learnPhaseGDiscoveryAction: typeof learnPhaseGDiscoveryAction;
  learnPhaseGEmptyKb: typeof learnPhaseGEmptyKb;
  learnPhaseGSearch: typeof learnPhaseGSearch;
  learnProfile: typeof learnProfile;
  learnV2Assessments: typeof learnV2Assessments;
  learnV2ArtifactLineage: typeof learnV2ArtifactLineage;
  learnV2Assistance: typeof learnV2Assistance;
  learnV2MeasurementInventory: typeof learnV2MeasurementInventory;
  learnV2MeasurementReports: typeof learnV2MeasurementReports;
  learnV2Responses: typeof learnV2Responses;
  learnV2Access: typeof learnV2Access;
  learnV2Blueprints: typeof learnV2Blueprints;
  learnV2Calendar: typeof learnV2Calendar;
  learnV2CalendarReconciliation: typeof learnV2CalendarReconciliation;
  learnV2FolderManifests: typeof learnV2FolderManifests;
  learnV2HowYoureLearning: typeof learnV2HowYoureLearning;
  learnV2Journey: typeof learnV2Journey;
  learnV2LearnerModelControls: typeof learnV2LearnerModelControls;
  learnV2LearnerModelEval: typeof learnV2LearnerModelEval;
  learnV2Lifecycle: typeof learnV2Lifecycle;
  learnV2MapCalibration: typeof learnV2MapCalibration;
  learnV2Mastery: typeof learnV2Mastery;
  learnV2MasteryLadderReports: typeof learnV2MasteryLadderReports;
  learnV2PilotRetirement: typeof learnV2PilotRetirement;
  learnV2PilotSpaces: typeof learnV2PilotSpaces;
  learnV2Plans: typeof learnV2Plans;
  learnV2PostSealTeaching: typeof learnV2PostSealTeaching;
  learnV2Retention: typeof learnV2Retention;
  learnV2Search: typeof learnV2Search;
  learnV2SearchActions: typeof learnV2SearchActions;
  learnV2SessionContent: typeof learnV2SessionContent;
  learnV2SourceActions: typeof learnV2SourceActions;
  learnV2Sources: typeof learnV2Sources;
  learnV2Teaching: typeof learnV2Teaching;
  learnV2TeachingMembership: typeof learnV2TeachingMembership;
  learnV2Today: typeof learnV2Today;
  learnV2Upgrade: typeof learnV2Upgrade;
  "lib/accountDeletionTombstone": typeof lib_accountDeletionTombstone;
  "lib/adaptiveClaimProjection": typeof lib_adaptiveClaimProjection;
  "lib/adaptiveLearnAccess": typeof lib_adaptiveLearnAccess;
  "lib/audioOverviewLegacyBoundary": typeof lib_audioOverviewLegacyBoundary;
  "lib/audioOverviewOrchestrationAuth": typeof lib_audioOverviewOrchestrationAuth;
  "lib/audioOverviewPolicy": typeof lib_audioOverviewPolicy;
  "lib/auth": typeof lib_auth;
  "lib/calendarTokenRuntime": typeof lib_calendarTokenRuntime;
  "lib/dates": typeof lib_dates;
  "lib/learnAdaptiveEvents": typeof lib_learnAdaptiveEvents;
  "lib/learnV2Access": typeof lib_learnV2Access;
  "lib/learnV2BlueprintAuthority": typeof lib_learnV2BlueprintAuthority;
  "lib/learnV2BlueprintClone": typeof lib_learnV2BlueprintClone;
  "lib/learnV2E2e": typeof lib_learnV2E2e;
  "lib/learnV2MasteryScope": typeof lib_learnV2MasteryScope;
  "lib/learnV2SourceSanitization": typeof lib_learnV2SourceSanitization;
  "lib/masteryStateMachine": typeof lib_masteryStateMachine;
  "lib/quizAnswerAssessment": typeof lib_quizAnswerAssessment;
  "lib/quizGrading": typeof lib_quizGrading;
  "lib/quizGradingLimits": typeof lib_quizGradingLimits;
  "lib/sm2": typeof lib_sm2;
  "lib/streak": typeof lib_streak;
  messages: typeof messages;
  migrations: typeof migrations;
  quizAnswerAssessments: typeof quizAnswerAssessments;
  quizGrading: typeof quizGrading;
  quizzes: typeof quizzes;
  rateLimits: typeof rateLimits;
  reviewItems: typeof reviewItems;
  sourceExtractors: typeof sourceExtractors;
  tasks: typeof tasks;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
};
