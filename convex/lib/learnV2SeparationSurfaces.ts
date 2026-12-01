import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import type { LearnArtifactReference } from '../../shared/learn-v2-artifact-lineage'
import type { QueryCtx } from '../_generated/server'
import { EQUAL_GROUPS_LOSS_RENDERER, EQUAL_GROUPS_RENDERER } from './learnV2EqualGroupsPack'

export const LEARN_SEPARATION_SURFACES = {
  quiz: 'covered',
  lesson: 'covered',
  post_seal_teaching: 'covered',
  post_seal_citation: 'covered',
  empty_quiz: 'withheld',
  quiz_model: 'withheld',
  quiz_grading_prose: 'withheld',
  quiz_snapshot: 'withheld',
  source_review: 'withheld',
  blueprint_map: 'withheld',
  flashcards: 'withheld',
  audio_overview: 'withheld',
  course: 'withheld',
  chat_and_retrieval: 'withheld',
  adaptive_teaching: 'withheld',
} as const

type Surface = keyof typeof LEARN_SEPARATION_SURFACES
type ArtifactKind = LearnArtifactReference['artifact']['kind']
export const LEARN_SEPARATION_ARTIFACT_SURFACES = {
  quiz_question: 'quiz',
  session_block: 'lesson',
  section_block: 'course',
  flashcard_version: 'flashcards',
  audio_overview: 'audio_overview',
  audio_interjection: 'audio_overview',
  audio_interjection_v2: 'audio_overview',
  learner_artifact: 'adaptive_teaching',
} as const satisfies Record<Exclude<ArtifactKind, 'document' | 'document_chunk' | 'measurement_item' | 'scoring_spec'>, Surface>

export const LEARN_SEPARATION_TEACHING_OPERATIONS = {
  'quizzes.getWithQuestions': 'quiz',
  'quizzes.listByFolder': 'quiz',
  'quizzes.getAttemptResults': 'quiz',
  'quizzes.updateQuiz': 'quiz',
  'quizzes.updateQuestion': 'quiz',
  'quizzes.startAttempt': 'quiz',
  'quizzes.submitAnswer': 'quiz',
  'quizzes.submitAllAnswers': 'quiz',
  'quizzes.submitAttempt': 'quiz',
  'quizAnswerAssessments.listPendingForAttempt': 'quiz_snapshot',
  'quizAnswerAssessments.listPendingForShadowAttempt': 'quiz_snapshot',
  'learnV2SessionContent.getSessionContent': 'lesson',
  'learnV2Mastery.recordAssistanceUse': 'lesson',
  'learnV2Assessments.getPostSealTeaching': 'post_seal_teaching',
  'learnV2PostSealTeaching.openPractice': 'post_seal_teaching',
  'learnV2PostSealTeaching.publishFeedback': 'post_seal_teaching',
  'learnV2Assistance.authorizePracticeAssistance': 'post_seal_teaching',
  'learnV2PostSealTeaching.getPostSealCitationSource': 'post_seal_citation',
  'flashcardRooms.getRoom': 'flashcards',
  'flashcardRooms.listRoomsByFolder': 'flashcards',
  'flashcardRooms.getRoomVersion': 'flashcards',
  'flashcardRooms.listRoomVersions': 'flashcards',
  'reviewItems.listDueForUser': 'flashcards',
  'reviewItems.listDueWithContext': 'flashcards',
  'reviewItems.listBySection': 'flashcards',
  'audioOverviews.getCourseScopedOverview': 'audio_overview',
  'audioOverviews.getInterjectionMetadata': 'audio_overview',
  'audioOverviews.listByFolder': 'audio_overview',
  'audioOverviews.listByRoom': 'audio_overview',
  'audioOverviews.getWithTurns': 'audio_overview',
  'audioOverviews.getTurnUrls': 'audio_overview',
  'audioOverviews.getByShareToken': 'audio_overview',
  'audioOverviews.getTurnUrlsByShareToken': 'audio_overview',
  'audioOverviewV2.getPlaybackForOwner': 'audio_overview',
  'audioOverviewV2.getPlaybackByShareToken': 'audio_overview',
  'audioOverviewV2.resolveMediaForOwner': 'audio_overview',
  'audioOverviewV2.resolveMediaByShareToken': 'audio_overview',
  'audioOverviewInterjections.listByOverview': 'audio_overview',
  'audioOverviewInterjections.getTurnUrls': 'audio_overview',
  'audioOverviewInterjectionsV2.getForOwner': 'audio_overview',
  'audioOverviewInterjectionsV2.resolveMediaForOwner': 'audio_overview',
  'audioOverviewJobs.getAlignmentContext': 'audio_overview',
  'audioOverviewJobs.getStepContext': 'audio_overview',
  'audioOverviewV2.getForWorkflow': 'audio_overview',
  'audioOverviewV2.listAlignmentSegments': 'audio_overview',
  'courses.get': 'course',
  'courses.listByUser': 'course',
  'courses.listByFolder': 'course',
  'courseSections.get': 'course',
  'courseSections.getNextSection': 'course',
  'courseSections.getOfflineCachePayload': 'course',
  'courseSections.listByCourse': 'course',
  'learnV2Journey.getMission': 'source_review',
  'learnV2Journey.getCurrentMission': 'source_review',
  'learnV2Sources.listSourceReview': 'source_review',
  'learnV2Sources.getSource': 'source_review',
  'learnV2Sources.listSources': 'source_review',
  'learnV2Blueprints.getBlueprintMap': 'blueprint_map',
  'learnV2Today.getToday': 'blueprint_map',
  'learnV2Assistance.admitHelp': 'chat_and_retrieval',
  'learnV2Assistance.deliverHelp': 'chat_and_retrieval',
  'messages.listByConversation': 'chat_and_retrieval',
  'messages.replayByConversation': 'chat_and_retrieval',
  'learnAdaptive.getArtifactCanvas': 'adaptive_teaching',
  'learnAdaptive.getReflectionCanvas': 'adaptive_teaching',
  'learnAdaptiveCanvas.getCanvas': 'adaptive_teaching',
  'learnAdaptive.getMemory': 'adaptive_teaching',
  'learnAdaptive.getThread': 'adaptive_teaching',
  'learnAdaptive.listThreadArtifacts': 'adaptive_teaching',
  'learnAdaptiveEvidence.getThreadActivityEvidence': 'adaptive_teaching',
} as const satisfies Record<string, Surface>

export function separationSurfaceDisposition(surface: string | undefined) {
  return surface && Object.hasOwn(LEARN_SEPARATION_SURFACES, surface)
    ? LEARN_SEPARATION_SURFACES[surface as Surface] : 'withheld'
}

export function isCoveredSeparationOperation(operation: string) {
  const surface = (LEARN_SEPARATION_TEACHING_OPERATIONS as Readonly<Record<string, Surface | undefined>>)[operation]
  return separationSurfaceDisposition(surface) === 'covered'
}

export function isCoveredSeparationArtifact(kind: ArtifactKind) {
  const surface = (LEARN_SEPARATION_ARTIFACT_SURFACES as Partial<Record<ArtifactKind, Surface>>)[kind]
  return separationSurfaceDisposition(surface) === 'covered'
}

export async function hasReservedAssessmentCase({ db }: Pick<QueryCtx, 'db'>, userId: string) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return false
  return Boolean(await db.query('learnAssessmentCases').withIndex('by_userId_and_usageClass', q =>
    q.eq('userId', userId).eq('usageClass', 'measurement_reserved')).first()
    ?? await db.query('learnAssessmentCases').withIndex('by_userId_and_reservedAt', q =>
      q.eq('userId', userId).gt('reservedAt', undefined)).first())
}

export async function hasSeparationReservation(ctx: Pick<QueryCtx, 'db'>, userId: string) {
  if (!await hasReservedAssessmentCase(ctx, userId)) return false
  const packItems = (renderer: string) => ctx.db.query('learnMeasurementItems').withIndex('by_userId_and_generatorVersion', q =>
    q.eq('userId', userId).eq('generatorVersion', renderer)).first()
  // Keep the owner fence after a pack item is retired while its case is reserved.
  return Boolean(await packItems(EQUAL_GROUPS_RENDERER) ?? await packItems(EQUAL_GROUPS_LOSS_RENDERER))
}

export async function hasProspectiveSeparation(ctx: Pick<QueryCtx, 'db'>, userId: string) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return false
  if (await hasSeparationReservation(ctx, userId)) return true
  const catalogs = await ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).take(2)
  return catalogs.length > 1 || catalogs[0]?.measurementCapability?.enabled === true
}
