import {
  LEARN_V2_GENERATION_FRESHNESS_VERSION,
  LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  LEARN_V2_GENERATION_RECONCILIATION_VERSION,
  LEARN_V2_LEARNER_BRIEF_LIMITS,
  LEARN_V2_LEARNER_BRIEF_VERSION,
  buildLearnerBrief,
  computeFrozenGenerationInputDigest,
  computeGenerationCommandIntentDigest,
  evaluateLearnerBriefFreshness,
  sha256LearnDigest,
  type BuildLearnerBriefResult,
  type LearnV2FollowUpReason,
  type LearnV2TeachingPurpose,
} from '../../shared/learn-v2-learner-brief'
import { ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION } from '../../shared/adaptive-controlled-feedback'
import { LEARN_RICH_CONTENT_VERSION } from '../../shared/learn-rich-content'
import { LEARN_TEACHING_BRIEF_STORAGE_LIMITS } from '../../shared/learn-v2-teaching-storage-manifest'
import type { LearnWorkloadTreatment } from '../../shared/learn-v2-scheduling'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder } from './folderAncestry'
import { retainedSourceExcerpt, sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { getLearnSession, patchLearnSession } from './learnV2SessionStates'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './learnV2TeachingEpochFlag'
import { LEARN_TEACHING_ADMISSION_CONTROLS } from './learnV2TeachingEpochRegistry'
import {
  invalidateLearnerBriefDependenciesBatch,
  type LearnerBriefInvalidationTarget,
} from './learnV2LearnerBriefInvalidation'

export {
  invalidateLearnerBriefDependenciesBatch,
  type LearnerBriefInvalidationTarget,
}

type DatabaseCtx = MutationCtx | QueryCtx

export type PhaseDTeachingUnavailable = {
  status: 'unavailable'
  policyVersion: typeof LEARN_V2_LEARNER_BRIEF_VERSION
  reasonCode: 'phase_d_teaching_disabled'
}

// Authoritative default-off gate for Phase D teaching / Learner Brief capabilities.
// Matches D1's master kill-switch: phaseDAdmission gates ALL surfaces, and
// Canvas additionally requires phaseDCanvasAdmission.
export function isPhaseDTeachingEnabled(flow: 'today' | 'canvas' = 'today'): boolean {
  if (!HAS_APPROVED_LEARN_TEACHING_EPOCHS) return false
  if (LEARN_TEACHING_ADMISSION_CONTROLS.phaseDAdmission !== true) return false
  return flow === 'canvas'
    ? LEARN_TEACHING_ADMISSION_CONTROLS.phaseDCanvasAdmission === true
    : true
}

export function isAnyPhaseDTeachingEnabled(): boolean {
  return isPhaseDTeachingEnabled('today') || isPhaseDTeachingEnabled('canvas')
}

export function resolvePhaseDTeachingGate(flow: 'today' | 'canvas' = 'today'):
  | { status: 'enabled' }
  | PhaseDTeachingUnavailable {
  if (isPhaseDTeachingEnabled(flow)) return { status: 'enabled' }
  return {
    status: 'unavailable',
    policyVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
    reasonCode: 'phase_d_teaching_disabled',
  }
}

export function assertTeachingBriefEpochPinMatchesParent(
  pin: LearnTeachingExecutionRef | undefined,
  parentRef: LearnTeachingExecutionRef | undefined,
  label: string,
) {
  if (!pin && !parentRef) return
  if (!pin || !parentRef) {
    throw new Error(`${label} requires symmetric teachingEpochPin and parent teachingExecutionRef`)
  }
  if (
    pin.version !== parentRef.version
    || pin.kind !== parentRef.kind
    || pin.epochId !== parentRef.epochId
    || pin.digest !== parentRef.digest
  ) {
    throw new Error(`${label} teachingEpochPin does not match parent teachingExecutionRef`)
  }
}

async function markOwnerHasTeachingBriefRecords(ctx: MutationCtx, userId: string) {
  const user = await ctx.db.query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (user && !user.hasTeachingBriefRecords) {
    await ctx.db.patch(user._id, { hasTeachingBriefRecords: true })
  }
}

async function requireOwnedVoid(ctx: DatabaseCtx, userId: string, learningVoidId: Id<'learningVoids'>) {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) {
    throw new Error('Learning Void is not owned by the authenticated user')
  }
  return learningVoid
}

export function computeLearnerBriefExcerptDigest(
  excerpt: Pick<Doc<'learnSourceExcerpts'>, '_id' | 'locator' | 'excerpt'>,
): string {
  return sha256LearnDigest({
    excerptId: excerpt._id,
    locator: excerpt.locator,
    excerpt: excerpt.excerpt ?? null,
  })
}

export function computeLearnerBriefContentDigest(
  content: Pick<Doc<'sessionContent'>, '_id' | 'revision' | 'candidateDigest'>,
): string {
  return content.candidateDigest ?? sha256LearnDigest({
    sessionContentId: content._id,
    revision: content.revision,
  })
}

export function computeLearnerBriefPreferenceDigest(
  pref: Pick<Doc<'learningThreadPreferences'>, '_id' | 'key' | 'value'>,
): string {
  return sha256LearnDigest({
    preferenceId: pref._id,
    key: pref.key,
    value: pref.value,
  })
}

async function requireScopedMasteryAttempt(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  attemptId: Id<'masteryAttempts'>,
  label: string,
) {
  const attempt = await ctx.db.get(attemptId)
  if (!attempt || attempt.userId !== userId) {
    throw new Error(`${label} mastery attempt is not owned by the authenticated user`)
  }
  if (attempt.blueprintRevisionId) {
    const bp = await ctx.db.get(attempt.blueprintRevisionId)
    if (!bp || bp.userId !== userId || bp.learningVoidId !== learningVoidId) {
      throw new Error(`${label} mastery attempt does not belong to the scoped Learning Void`)
    }
    return attempt
  }
  const objective = await ctx.db.get(attempt.objectiveId)
  if (!objective || objective.userId !== userId) {
    throw new Error(`${label} mastery attempt objective is not owned by the authenticated user`)
  }
  const bp = await ctx.db.get(objective.blueprintRevisionId)
  if (!bp || bp.userId !== userId || bp.learningVoidId !== learningVoidId) {
    throw new Error(`${label} mastery attempt does not belong to the scoped Learning Void`)
  }
  return attempt
}

async function requireScopedResponse(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  originatingThread: Doc<'learningThreads'> | null,
  submissionId: Id<'learnResponses'>,
  label: string,
) {
  const response = await ctx.db.get(submissionId)
  if (!response || response.userId !== userId) {
    throw new Error(`${label} response dependency is not owned by the authenticated user`)
  }
  if (response.scopeKind === 'v2') {
    if (response.learningVoidId !== learningVoidId) {
      throw new Error(`${label} response dependency does not belong to the scoped Learning Void`)
    }
  }
  else {
    if (!originatingThread || response.threadId !== originatingThread._id) {
      throw new Error(`${label} standalone response dependency does not belong to the scoped originating thread`)
    }
  }
  return response
}

async function requireScopedBlueprintRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  label: string,
) {
  const revision = await ctx.db.get(blueprintRevisionId)
  if (!revision || revision.userId !== userId || revision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} blueprint revision does not belong to the owned Learning Void`)
  }
  return revision
}

async function requireScopedStudyPlanRevision(
  ctx: DatabaseCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  studyPlanRevisionId: Id<'studyPlanRevisions'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  label: string,
) {
  const planRevision = await ctx.db.get(studyPlanRevisionId)
  if (!planRevision || planRevision.userId !== userId || planRevision.learningVoidId !== learningVoidId) {
    throw new Error(`${label} study plan revision does not belong to the owned Learning Void`)
  }
  if (planRevision.blueprintRevisionId !== undefined && planRevision.blueprintRevisionId !== blueprintRevisionId) {
    throw new Error(`${label} study plan revision does not belong to the scoped blueprint revision`)
  }
  return planRevision
}

export type LearnerBriefOwnerReadArgs = {
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  originatingThreadId?: Id<'learningThreads'>
  originatingActivityId?: Id<'learningThreadActivities'>
}

export type LearnerBriefOwnerInputs = {
  learningVoid: Doc<'learningVoids'>
  blueprintRevision: Doc<'learnBlueprintRevisions'>
  studyPlanRevision: Doc<'studyPlanRevisions'>
  studySession: Doc<'studySessions'>
  primaryObjective: Doc<'learnObjectives'>
  retrievalLinks: Doc<'studySessionRetrievalObjectives'>[]
  retrievalLinksOverflow: boolean
  acceptedSources: Array<{
    snapshot: Doc<'learnSourceSnapshots'>
    excerpt: Doc<'learnSourceExcerpts'>
    excerptDigest: string
  }>
  sourcesOverflow: boolean
  originatingThread: Doc<'learningThreads'> | null
  originatingActivity: Doc<'learningThreadActivities'> | null
  activePreferences: Doc<'learningThreadPreferences'>[]
  priorContents: Array<{
    content: Doc<'sessionContent'>
    contentDigest: string
  }>
}

/**
 * Bounded indexed owner-scoped read of all inputs needed to assemble a Learner Brief.
 * Zero `.collect()` calls; every read uses an explicit index + overflow sentinel.
 */
export async function readLearnerBriefInputsForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: LearnerBriefOwnerReadArgs,
): Promise<LearnerBriefOwnerInputs> {
  const learningVoid = await requireOwnedVoid(ctx, userId, args.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    userId,
    learningVoid._id,
    args.blueprintRevisionId,
    'Learner Brief',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    userId,
    learningVoid._id,
    args.studyPlanRevisionId,
    blueprintRevision._id,
    'Learner Brief',
  )
  const studySession = await getLearnSession(ctx, args.studySessionId)
  if (!studySession || studySession.userId !== userId || studySession.studyPlanRevisionId !== studyPlanRevision._id) {
    throw new Error('Learner Brief study session does not belong to the scoped study plan revision')
  }
  const primaryObjective = await ctx.db.get(studySession.primaryObjectiveId)
  if (
    !primaryObjective
    || primaryObjective.userId !== userId
    || primaryObjective.blueprintRevisionId !== blueprintRevision._id
  ) {
    throw new Error('Learner Brief primary objective does not belong to the scoped blueprint revision')
  }

  // Bounded retrieval links with overflow sentinel (limit 16 + 1)
  const rawRetrievalLinks = await ctx.db.query('studySessionRetrievalObjectives')
    .withIndex('by_userId_and_studySessionId_and_order', q => q
      .eq('userId', userId)
      .eq('studySessionId', studySession._id))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead + 1)
  const retrievalLinksOverflow = rawRetrievalLinks.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead
  const retrievalLinks = retrievalLinksOverflow
    ? rawRetrievalLinks.slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxRetrievalLinksRead)
    : rawRetrievalLinks

  // Bounded accepted source snapshots for the blueprint revision (64 + 1 overflow sentinel)
  const rawSnapshots = await ctx.db.query('learnSourceSnapshots')
    .withIndex('by_userId_and_blueprintRevisionId_and_effectiveStatus', q => q
      .eq('userId', userId)
      .eq('blueprintRevisionId', blueprintRevision._id)
      .eq('effectiveStatus', 'user_accepted'))
    .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources + 1)
  const sourcesOverflow = rawSnapshots.length > LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources
  const snapshots = sourcesOverflow ? rawSnapshots.slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxSources) : rawSnapshots

  const acceptedSources: LearnerBriefOwnerInputs['acceptedSources'] = []
  for (const snapshot of snapshots) {
    const excerpt = await retainedSourceExcerpt(ctx, userId, snapshot._id)
    if (!excerpt) continue
    const excerptDigest = computeLearnerBriefExcerptDigest(excerpt)
    acceptedSources.push({ snapshot, excerpt, excerptDigest })
  }

  // Single pinned originating Canvas thread & at most 3 preferences
  let originatingThread: Doc<'learningThreads'> | null = null
  let originatingActivity: Doc<'learningThreadActivities'> | null = null
  let activePreferences: Doc<'learningThreadPreferences'>[] = []
  if (args.originatingThreadId) {
    const thread = await ctx.db.get(args.originatingThreadId)
    if (!thread || thread.userId !== userId) {
      throw new Error('Learner Brief originating thread is not owned by the authenticated user')
    }
    if (thread.learningVoidId && thread.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief originating thread does not belong to the scoped Learning Void')
    }
    originatingThread = thread
    const prefs = await ctx.db.query('learningThreadPreferences')
      .withIndex('by_userId_and_threadId_and_key', q => q.eq('userId', userId).eq('threadId', thread._id))
      .take(LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences + 1)
    activePreferences = prefs
      .filter(pref => pref.state === 'active' && pref.value !== null)
      .slice(0, LEARN_V2_LEARNER_BRIEF_LIMITS.maxPreferences)
  }
  if (args.originatingActivityId) {
    if (!originatingThread) {
      throw new Error('Learner Brief originatingActivityId requires a pinned originatingThreadId')
    }
    const activity = await ctx.db.get(args.originatingActivityId)
    if (!activity || activity.userId !== userId || activity.threadId !== originatingThread._id) {
      throw new Error('Learner Brief originating activity does not belong to the scoped originating thread')
    }
    originatingActivity = activity
  }

  // Bounded prior published session contents on the same session (up to 4)
  const priorContentRows = await ctx.db.query('sessionContent')
    .withIndex('by_userId_and_studySessionId_and_revision', q => q
      .eq('userId', userId)
      .eq('studySessionId', studySession._id))
    .order('desc')
    .take(4)
  const priorContents = priorContentRows
    .filter(row => row.status === 'published' || row.status === 'superseded')
    .map(content => ({
      content,
      contentDigest: computeLearnerBriefContentDigest(content),
    }))

  return {
    learningVoid,
    blueprintRevision,
    studyPlanRevision,
    studySession,
    primaryObjective,
    retrievalLinks,
    retrievalLinksOverflow,
    acceptedSources,
    sourcesOverflow,
    originatingThread,
    originatingActivity,
    activePreferences,
    priorContents,
  }
}

export type RecordLearnerBriefSnapshotInput = {
  userId: string
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  studySessionId: Id<'studySessions'>
  primaryObjectiveId: Id<'learnObjectives'>
  generationJobId?: Id<'learnJobs'>
  sessionContentId?: Id<'sessionContent'>
  asOfUtcMs: number
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workload: LearnWorkloadTreatment
  effectiveScheduledMinutes: number
  calibrationProofAttemptId?: Id<'masteryAttempts'>
  calibrationPolicyVersion?: string
  retrievalStatus: 'selected' | 'not_applicable_no_prior_teaching' | 'retrieval_target_unknown' | 'retrieval_evidence_unavailable'
  retrievalObjectiveId?: Id<'learnObjectives'>
  retrievalPriorExposureId?: Id<'learnAssessmentExposures'>
  retrievalMarker?: 'no_prior_target' | 'entry_recall'
  basisAttemptId?: Id<'masteryAttempts'>
  basisSubmissionId?: Id<'learnResponses'>
  remediationRepairStrategy?: 'trace_steps' | 'contrast_cases' | 'link_evidence' | 'worked_transfer' | 'reteach_failed_criterion'
  staleContext: boolean
  measurementContextWithheld: boolean
  originatingThreadId?: Id<'learningThreads'>
  originatingThreadRevision?: number
  originatingActivityId?: Id<'learningThreadActivities'>
  catalogRevision: number
  historyCoverageWatermark: string
  selectedPins: Doc<'learnLearnerBriefSnapshots'>['selectedPins']
  commandIntentDigest: string
  briefDigest: string
  executionInputDigest: string
  providerRequestDigest?: string
  teachingEpochPin?: LearnTeachingExecutionRef
  now: number
}

/**
 * Persist a non-prose Learner Brief snapshot and its normalized reverse-invalidation
 * dependencies, enforcing ownership, cross-entity scope, dependency ceiling,
 * symmetric treatment-epoch pins, and presence-flag updates.
 */
export async function recordLearnerBriefSnapshot(
  ctx: MutationCtx,
  input: RecordLearnerBriefSnapshotInput,
): Promise<{ briefSnapshotId: Id<'learnLearnerBriefSnapshots'>, dependencyCount: number }> {
  const learningVoid = await requireOwnedVoid(ctx, input.userId, input.learningVoidId)
  const blueprintRevision = await requireScopedBlueprintRevision(
    ctx,
    input.userId,
    learningVoid._id,
    input.blueprintRevisionId,
    'Learner Brief snapshot',
  )
  const studyPlanRevision = await requireScopedStudyPlanRevision(
    ctx,
    input.userId,
    learningVoid._id,
    input.studyPlanRevisionId,
    blueprintRevision._id,
    'Learner Brief snapshot',
  )
  const studySession = await getLearnSession(ctx, input.studySessionId)
  if (
    !studySession
    || studySession.userId !== input.userId
    || studySession.studyPlanRevisionId !== studyPlanRevision._id
    || studySession.primaryObjectiveId !== input.primaryObjectiveId
  ) {
    throw new Error('Learner Brief snapshot study session does not match scoped plan revision or primary objective')
  }

  // Enforce symmetric teachingEpochPin across all parent authorities
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, learningVoid.teachingExecutionRef, 'Learner Brief void')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, blueprintRevision.teachingExecutionRef, 'Learner Brief blueprintRevision')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, studyPlanRevision.teachingExecutionRef, 'Learner Brief studyPlanRevision')
  assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, studySession.teachingExecutionRef, 'Learner Brief studySession')

  let generationJob: Doc<'learnJobs'> | null = null
  if (input.generationJobId) {
    generationJob = await ctx.db.get(input.generationJobId)
    if (
      !generationJob
      || generationJob.userId !== input.userId
      || generationJob.learningVoidId !== learningVoid._id
      || generationJob.studySessionId !== studySession._id
      || (generationJob.blueprintRevisionId !== undefined && generationJob.blueprintRevisionId !== blueprintRevision._id)
    ) {
      throw new Error('Learner Brief generation job does not belong to the scoped study session and blueprint revision')
    }
    assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, generationJob.teachingExecutionRef, 'Learner Brief generationJob')
  }

  let originatingThread: Doc<'learningThreads'> | null = null
  if (input.originatingThreadId) {
    originatingThread = await ctx.db.get(input.originatingThreadId)
    if (!originatingThread || originatingThread.userId !== input.userId) {
      throw new Error('Learner Brief originating thread is not owned by the authenticated user')
    }
    if (originatingThread.learningVoidId && originatingThread.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief originating thread does not belong to the scoped Learning Void')
    }
    assertTeachingBriefEpochPinMatchesParent(input.teachingEpochPin, originatingThread.teachingExecutionRef, 'Learner Brief originatingThread')
  }

  if (!originatingThread && input.selectedPins.preferencePins.length > 0) {
    throw new Error('Learner Brief preference pins require a pinned originatingThreadId')
  }
  if (input.originatingActivityId) {
    if (!originatingThread) {
      throw new Error('Learner Brief originatingActivityId requires a pinned originatingThreadId')
    }
    const activity = await ctx.db.get(input.originatingActivityId)
    if (!activity || activity.userId !== input.userId || activity.threadId !== originatingThread._id) {
      throw new Error('Learner Brief originating activity does not belong to the scoped originating thread')
    }
  }
  if (input.sessionContentId) {
    const content = await ctx.db.get(input.sessionContentId)
    if (!content || content.userId !== input.userId || content.studySessionId !== studySession._id || content.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief sessionContentId does not belong to the scoped study session')
    }
  }
  if (input.retrievalStatus === 'selected') {
    if (!input.retrievalObjectiveId || !input.retrievalPriorExposureId) {
      throw new Error('Learner Brief with selected retrievalStatus requires both retrievalObjectiveId and retrievalPriorExposureId')
    }
  }
  else {
    if (input.retrievalPriorExposureId !== undefined) {
      throw new Error('Learner Brief with non-selected retrievalStatus cannot pin retrievalPriorExposureId')
    }
    if (
      (input.retrievalStatus === 'not_applicable_no_prior_teaching' || input.retrievalStatus === 'retrieval_target_unknown')
      && input.retrievalObjectiveId !== undefined
    ) {
      throw new Error(`Learner Brief with retrievalStatus ${input.retrievalStatus} cannot pin retrievalObjectiveId`)
    }
  }
  if (input.retrievalObjectiveId) {
    const retrievalObjective = await ctx.db.get(input.retrievalObjectiveId)
    if (!retrievalObjective || retrievalObjective.userId !== input.userId || retrievalObjective.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief retrievalObjectiveId does not belong to the scoped blueprint revision')
    }
  }
  if (input.retrievalPriorExposureId) {
    const exposure = await ctx.db.get(input.retrievalPriorExposureId)
    if (!exposure || exposure.userId !== input.userId) {
      throw new Error('Learner Brief retrievalPriorExposureId is not owned by the authenticated user')
    }
    if (exposure.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief retrievalPriorExposureId does not belong to the scoped Learning Void')
    }
    if (input.retrievalObjectiveId === undefined || exposure.objectiveId !== input.retrievalObjectiveId) {
      throw new Error('Learner Brief retrievalPriorExposureId does not match retrievalObjectiveId')
    }
    if (exposure.policyVersion === 'learn-v2.personal-export.v1') {
      throw new Error('Learner Brief retrievalPriorExposureId cannot reference a personal export exposure record')
    }
    if (exposure.purpose !== 'teaching' && exposure.purpose !== 'practice') {
      throw new Error('Learner Brief retrievalPriorExposureId must reference a teaching or practice prior exposure')
    }
    if (exposure.status !== 'granted' && exposure.status !== 'acknowledged' && exposure.status !== 'known') {
      throw new Error('Learner Brief retrievalPriorExposureId must reference an admitted prior exposure')
    }
  }
  if (input.basisAttemptId) {
    await requireScopedMasteryAttempt(ctx, input.userId, learningVoid._id, input.basisAttemptId, 'Learner Brief basisAttemptId')
  }
  if (input.calibrationProofAttemptId) {
    await requireScopedMasteryAttempt(ctx, input.userId, learningVoid._id, input.calibrationProofAttemptId, 'Learner Brief calibrationProofAttemptId')
  }

  // Deduplicate dependencies before cardinality check and writes.
  const uniqueSourceSnapshots = new Map<Id<'learnSourceSnapshots'>, { pin: typeof input.selectedPins.sourceSnapshotPins[number], snapshot: Doc<'learnSourceSnapshots'> }>()
  const uniqueSourceExcerpts = new Map<Id<'learnSourceExcerpts'>, { pin: typeof input.selectedPins.sourceSnapshotPins[number], snapshot: Doc<'learnSourceSnapshots'>, excerpt: Doc<'learnSourceExcerpts'> }>()
  for (const pin of input.selectedPins.sourceSnapshotPins) {
    const [snapshot, excerpt] = await Promise.all([ctx.db.get(pin.sourceSnapshotId), ctx.db.get(pin.excerptId)])
    if (!snapshot || snapshot.userId !== input.userId || snapshot.learningVoidId !== learningVoid._id || snapshot.blueprintRevisionId !== blueprintRevision._id) {
      throw new Error('Learner Brief source snapshot dependency does not belong to the scoped Learning Void and blueprint revision')
    }
    if (!excerpt || excerpt.userId !== input.userId || excerpt.sourceSnapshotId !== snapshot._id) {
      throw new Error('Learner Brief source excerpt dependency does not match its source snapshot')
    }
    if (!uniqueSourceSnapshots.has(snapshot._id)) {
      uniqueSourceSnapshots.set(snapshot._id, { pin, snapshot })
    }
    if (!uniqueSourceExcerpts.has(excerpt._id)) {
      uniqueSourceExcerpts.set(excerpt._id, { pin, snapshot, excerpt })
    }
  }

  // Always track basisSubmissionId alongside observationSubmissionIds in reverse dependencies.
  const uniqueResponses = new Map<Id<'learnResponses'>, Doc<'learnResponses'>>()
  const allSubmissionIds: Id<'learnResponses'>[] = [
    ...input.selectedPins.observationSubmissionIds,
    ...(input.basisSubmissionId ? [input.basisSubmissionId] : []),
  ]
  for (const submissionId of allSubmissionIds) {
    if (uniqueResponses.has(submissionId)) continue
    const response = await requireScopedResponse(ctx, input.userId, learningVoid._id, originatingThread, submissionId, 'Learner Brief')
    uniqueResponses.set(response._id, response)
  }

  const uniqueContents = new Map<Id<'sessionContent'>, { pin: typeof input.selectedPins.priorContentPins[number], content: Doc<'sessionContent'> }>()
  for (const pin of input.selectedPins.priorContentPins) {
    if (uniqueContents.has(pin.sessionContentId)) continue
    const content = await ctx.db.get(pin.sessionContentId)
    if (!content || content.userId !== input.userId) {
      throw new Error('Learner Brief prior sessionContent dependency is not owned by the authenticated user')
    }
    const contentSession = await ctx.db.get(content.studySessionId)
    const contentPlanRev = contentSession ? await ctx.db.get(contentSession.studyPlanRevisionId) : null
    if (!contentSession || contentSession.userId !== input.userId || !contentPlanRev || contentPlanRev.userId !== input.userId || contentPlanRev.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief prior sessionContent dependency does not belong to the scoped Learning Void')
    }
    if (content.blueprintRevisionId) {
      const contentBlueprint = await ctx.db.get(content.blueprintRevisionId)
      if (!contentBlueprint || contentBlueprint.userId !== input.userId || contentBlueprint.learningVoidId !== learningVoid._id) {
        throw new Error('Learner Brief prior sessionContent dependency blueprint does not belong to the scoped Learning Void')
      }
    }
    uniqueContents.set(content._id, { pin, content })
  }

  const uniquePreferences = new Map<Id<'learningThreadPreferences'>, { pin: typeof input.selectedPins.preferencePins[number], pref: Doc<'learningThreadPreferences'> }>()
  for (const pin of input.selectedPins.preferencePins) {
    if (uniquePreferences.has(pin.preferenceId)) continue
    const pref = await ctx.db.get(pin.preferenceId)
    if (!pref || pref.userId !== input.userId || !originatingThread || pref.threadId !== originatingThread._id) {
      throw new Error('Learner Brief preference dependency does not belong to the scoped originating thread')
    }
    uniquePreferences.set(pref._id, { pin, pref })
  }

  // Verify deduplicated dependency cardinality fits ceiling before any writes.
  const totalDeps = uniqueSourceSnapshots.size
    + uniqueSourceExcerpts.size
    + uniqueResponses.size
    + uniqueContents.size
    + (originatingThread ? 1 : 0)
    + uniquePreferences.size
  if (totalDeps > LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief) {
    throw new Error(`Learner Brief exceeds max dependency ceiling of ${LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief}`)
  }

  const briefSnapshotId = await ctx.db.insert('learnLearnerBriefSnapshots', {
    userId: input.userId,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprintRevision._id,
    blueprintRecordRevision: blueprintRevision.recordRevision,
    studyPlanRevisionId: studyPlanRevision._id,
    studySessionId: studySession._id,
    primaryObjectiveId: input.primaryObjectiveId,
    generationJobId: input.generationJobId,
    sessionContentId: input.sessionContentId,
    version: LEARN_V2_LEARNER_BRIEF_VERSION,
    asOfUtcMs: input.asOfUtcMs,
    recentWindowCutoffUtcMs: Math.max(0, input.asOfUtcMs - LEARN_V2_LEARNER_BRIEF_LIMITS.recentWindowMs),
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    workload: input.workload,
    effectiveScheduledMinutes: input.effectiveScheduledMinutes,
    calibrationProofAttemptId: input.calibrationProofAttemptId,
    calibrationPolicyVersion: input.calibrationPolicyVersion,
    retrievalStatus: input.retrievalStatus,
    retrievalObjectiveId: input.retrievalObjectiveId,
    retrievalPriorExposureId: input.retrievalPriorExposureId,
    retrievalMarker: input.retrievalMarker,
    basisAttemptId: input.basisAttemptId,
    basisSubmissionId: input.basisSubmissionId,
    remediationRepairStrategy: input.remediationRepairStrategy,
    staleContext: input.staleContext,
    measurementContextWithheld: input.measurementContextWithheld,
    originatingThreadId: input.originatingThreadId,
    originatingThreadRevision: input.originatingThreadRevision,
    originatingActivityId: input.originatingActivityId,
    catalogRevision: input.catalogRevision,
    historyCoverageWatermark: input.historyCoverageWatermark,
    selectedPins: input.selectedPins,
    policyVersions: {
      briefVersion: LEARN_V2_LEARNER_BRIEF_VERSION,
      generationPayloadVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
      freshnessVersion: LEARN_V2_GENERATION_FRESHNESS_VERSION,
      reconciliationVersion: LEARN_V2_GENERATION_RECONCILIATION_VERSION,
      misconceptionTaxonomyVersion: ADAPTIVE_MISCONCEPTION_TAXONOMY_VERSION,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
    },
    commandIntentDigest: input.commandIntentDigest,
    briefDigest: input.briefDigest,
    executionInputDigest: input.executionInputDigest,
    providerRequestDigest: input.providerRequestDigest,
    status: 'frozen',
    teachingEpochPin: input.teachingEpochPin,
    createdAt: input.now,
    updatedAt: input.now,
  })

  let dependencyCount = 0
  // Insert normalized deduplicated reverse dependencies and mark presence flags on parents
  for (const { pin, snapshot } of uniqueSourceSnapshots.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'source_snapshot',
      sourceSnapshotId: snapshot._id,
      pinnedRevision: pin.sourceRecordRevision,
      createdAt: input.now,
    })
    dependencyCount++
    if (!snapshot.hasLearnerBriefDependencies) {
      await ctx.db.patch(snapshot._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, snapshot, excerpt } of uniqueSourceExcerpts.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'source_excerpt',
      sourceSnapshotId: snapshot._id,
      sourceExcerptId: excerpt._id,
      pinnedRevision: pin.sourceSnapshotRevision,
      pinnedDigest: pin.excerptDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!excerpt.hasLearnerBriefDependencies) {
      await ctx.db.patch(excerpt._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const response of uniqueResponses.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'response',
      submissionId: response._id,
      pinnedRevision: 1,
      pinnedDigest: response.payloadDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!response.hasLearnerBriefDependencies) {
      await ctx.db.patch(response._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, content } of uniqueContents.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'session_content',
      sessionContentId: content._id,
      pinnedRevision: pin.contentRevision,
      pinnedDigest: pin.contentDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!content.hasLearnerBriefDependencies) {
      await ctx.db.patch(content._id, { hasLearnerBriefDependencies: true })
    }
  }

  if (originatingThread) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'thread',
      threadId: originatingThread._id,
      pinnedRevision: input.originatingThreadRevision ?? originatingThread.revision,
      createdAt: input.now,
    })
    dependencyCount++
    if (!originatingThread.hasLearnerBriefDependencies) {
      await ctx.db.patch(originatingThread._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const { pin, pref } of uniquePreferences.values()) {
    await ctx.db.insert('learnLearnerBriefDependencies', {
      userId: input.userId,
      learningVoidId: learningVoid._id,
      briefSnapshotId,
      studySessionId: studySession._id,
      generationJobId: input.generationJobId,
      dependencyKind: 'preference',
      preferenceId: pref._id,
      pinnedRevision: pin.revision,
      pinnedDigest: pin.valueDigest,
      createdAt: input.now,
    })
    dependencyCount++
    if (!pref.hasLearnerBriefDependencies) {
      await ctx.db.patch(pref._id, { hasLearnerBriefDependencies: true })
    }
  }

  // Mark owner and Void presence flags for zero-cost baseline parity
  if (!learningVoid.hasTeachingBriefRecords) {
    await ctx.db.patch(learningVoid._id, { hasTeachingBriefRecords: true })
  }
  await markOwnerHasTeachingBriefRecords(ctx, input.userId)

  // Supersede any prior frozen Brief pinned on this session before switching activeBriefSnapshotId
  if (studySession.activeBriefSnapshotId && studySession.activeBriefSnapshotId !== briefSnapshotId) {
    const priorBrief = await ctx.db.get(studySession.activeBriefSnapshotId)
    if (priorBrief && priorBrief.userId === input.userId && priorBrief.status === 'frozen') {
      await ctx.db.patch(priorBrief._id, {
        status: 'superseded',
        updatedAt: input.now,
      })
    }
  }

  // Pin activeBriefSnapshotId on session and generation job
  await patchLearnSession(ctx, studySession._id, { activeBriefSnapshotId: briefSnapshotId })
  if (generationJob) {
    await ctx.db.patch(generationJob._id, {
      briefSnapshotId,
      commandIntentDigest: input.commandIntentDigest,
    })
  }

  return { briefSnapshotId, dependencyCount }
}

export function deriveFrozenBriefSnapshotInput(
  userId: string,
  built: Extract<BuildLearnerBriefResult, { ok: true }>,
  snapshot: Omit<RecordLearnerBriefSnapshotInput, 'userId' | 'briefDigest' | 'commandIntentDigest' | 'executionInputDigest'>,
  executionPins: Omit<Parameters<typeof computeFrozenGenerationInputDigest>[0], 'briefDigest' | 'payloadPolicyVersion'>,
): RecordLearnerBriefSnapshotInput {
  const derivedRetrievalMarker = built.brief.retrievalTarget.status === 'not_applicable_no_prior_teaching'
    ? built.brief.retrievalTarget.marker
    : undefined
  const derivedCalibrationProofAttemptId = built.brief.workload.calibrationProof.status === 'valid_compact'
    ? snapshot.calibrationProofAttemptId
    : undefined

  const commandIntentDigest = computeGenerationCommandIntentDigest({
    studySessionId: snapshot.studySessionId,
    blueprintRevisionId: snapshot.blueprintRevisionId,
    studyPlanRevisionId: snapshot.studyPlanRevisionId,
    primaryObjectiveId: snapshot.primaryObjectiveId,
    purpose: built.brief.purpose,
    followUpReason: built.brief.followUpReason,
    basisAttemptId: snapshot.basisAttemptId ?? null,
    originatingThreadId: snapshot.originatingThreadId ?? null,
  })
  const executionInputDigest = computeFrozenGenerationInputDigest({
    ...executionPins,
    briefDigest: built.digest,
    payloadPolicyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  })

  return {
    ...snapshot,
    userId,
    asOfUtcMs: built.brief.asOfUtcMs,
    purpose: built.brief.purpose,
    followUpReason: built.brief.followUpReason,
    workload: built.brief.workload.treatment,
    effectiveScheduledMinutes: built.brief.workload.effectiveScheduledMinutes,
    calibrationProofAttemptId: derivedCalibrationProofAttemptId,
    retrievalStatus: built.brief.retrievalTarget.status,
    retrievalMarker: derivedRetrievalMarker,
    remediationRepairStrategy: built.brief.remediationDirective?.repairStrategy,
    staleContext: built.brief.remediationDirective?.staleContext ?? false,
    measurementContextWithheld: built.brief.remediationDirective?.measurementContextWithheld ?? false,
    selectedPins: {
      ...snapshot.selectedPins,
      omissions: built.brief.omissions.slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxOmissions),
    },
    commandIntentDigest,
    briefDigest: built.digest,
    executionInputDigest,
  }
}

/**
 * Default-off gated entrypoint for freezing a Learner Brief for a generation job.
 */
export async function freezeLearnerBriefForJob(
  ctx: MutationCtx,
  userId: string,
  args: {
    flow: 'today' | 'canvas'
    briefBuildInput: Parameters<typeof buildLearnerBrief>[0]
    snapshot: Omit<RecordLearnerBriefSnapshotInput, 'userId' | 'briefDigest' | 'commandIntentDigest' | 'executionInputDigest'>
    executionPins: Omit<Parameters<typeof computeFrozenGenerationInputDigest>[0], 'briefDigest' | 'payloadPolicyVersion'>
  },
): Promise<
  | PhaseDTeachingUnavailable
  | {
    status: 'failed'
    reasonCode: Extract<BuildLearnerBriefResult, { ok: false }>['errorCode']
    message: string
  }
  | {
    status: 'frozen'
    briefSnapshotId: Id<'learnLearnerBriefSnapshots'>
    dependencyCount: number
    built: Extract<BuildLearnerBriefResult, { ok: true }>
  }
> {
  const gate = resolvePhaseDTeachingGate(args.flow)
  if (gate.status !== 'enabled') return gate

  const built = buildLearnerBrief(args.briefBuildInput)
  if (!built.ok) {
    return {
      status: 'failed',
      reasonCode: built.errorCode,
      message: built.message,
    }
  }

  const recorded = await recordLearnerBriefSnapshot(
    ctx,
    deriveFrozenBriefSnapshotInput(userId, built, args.snapshot, args.executionPins),
  )
  return {
    status: 'frozen',
    briefSnapshotId: recorded.briefSnapshotId,
    dependencyCount: recorded.dependencyCount,
    built,
  }
}

/**
 * Verify that a previously frozen Learner Brief snapshot is still current at dispatch
 * or commit without rebuilding the Brief.
 */
export async function assertLearnerBriefCurrent(
  ctx: DatabaseCtx,
  userId: string,
  briefSnapshotId: Id<'learnLearnerBriefSnapshots'>,
  current: {
    catalogRevision: number
    historyCoverageWatermark: string
    remediationResolved?: boolean
  },
) {
  const snapshot = await ctx.db.get(briefSnapshotId)
  if (!snapshot || snapshot.userId !== userId) {
    throw new Error('Learner Brief snapshot is not owned by the authenticated user')
  }

  const [learningVoid, blueprintRevision, studyPlanRevision, studySession] = await Promise.all([
    ctx.db.get(snapshot.learningVoidId),
    ctx.db.get(snapshot.blueprintRevisionId),
    ctx.db.get(snapshot.studyPlanRevisionId),
    getLearnSession(ctx, snapshot.studySessionId),
  ])

  const liveVoidFolder = learningVoid && learningVoid.userId === userId
    ? await getLiveFolder(ctx, userId, learningVoid.folderId)
    : null

  const authorityChanged = !learningVoid
    || learningVoid.userId !== userId
    || learningVoid.status === 'archived'
    || learningVoid.status === 'failed'
    || !liveVoidFolder
    || !blueprintRevision
    || blueprintRevision.userId !== userId
    || blueprintRevision.learningVoidId !== snapshot.learningVoidId
    || blueprintRevision.status === 'superseded'
    || blueprintRevision.recordRevision !== snapshot.blueprintRecordRevision
    || !studyPlanRevision
    || studyPlanRevision.userId !== userId
    || studyPlanRevision.learningVoidId !== snapshot.learningVoidId
    || studyPlanRevision.status === 'superseded'
    || !studySession
    || studySession.userId !== userId
    || studySession.studyPlanRevisionId !== snapshot.studyPlanRevisionId
    || studySession.primaryObjectiveId !== snapshot.primaryObjectiveId
    || (studySession.activeBriefSnapshotId !== undefined && studySession.activeBriefSnapshotId !== snapshot._id)
    || studySession.status === 'cancelled'
    || studySession.status === 'missed'

  const deps = await ctx.db.query('learnLearnerBriefDependencies')
    .withIndex('by_userId_and_briefSnapshotId', q => q.eq('userId', userId).eq('briefSnapshotId', snapshot._id))
    .take(LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief + 1)

  const dependencies: Array<{
    dependencyKind: Doc<'learnLearnerBriefDependencies'>['dependencyKind']
    invalidated: boolean
    purged: boolean
    revisionMatches: boolean
    digestMatches: boolean
  }> = []

  for (const dep of deps.slice(0, LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief)) {
    if (dep.invalidatedAt !== undefined) {
      const purged = dep.invalidationReason === 'source_dependency_purged'
        || dep.invalidationReason === 'response_dependency_purged'
        || dep.invalidationReason === 'thread_dependency_deleted'
      dependencies.push({
        dependencyKind: dep.dependencyKind,
        invalidated: true,
        purged,
        revisionMatches: false,
        digestMatches: false,
      })
      continue
    }

    let purged = false
    let revisionMatches = true
    let digestMatches = true
    switch (dep.dependencyKind) {
      case 'source_snapshot': {
        const row = dep.sourceSnapshotId ? await ctx.db.get(dep.sourceSnapshotId) : null
        const available = row && await sourceBodyAvailable(ctx, userId, row._id)
        if (!row || !available || row.rightsStatus !== 'permitted') {
          purged = true
        }
        else if ((row.recordRevision ?? 1) !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'source_excerpt': {
        const row = dep.sourceExcerptId ? await ctx.db.get(dep.sourceExcerptId) : null
        const retained = row && row.userId === userId ? await retainedSourceExcerpt(ctx, userId, row.sourceSnapshotId) : null
        if (!row || !retained || retained._id !== row._id) {
          purged = true
        }
        else if (dep.pinnedDigest && computeLearnerBriefExcerptDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'response': {
        const row = dep.submissionId ? await ctx.db.get(dep.submissionId) : null
        if (!row || row.userId !== userId || row.bodyAvailability === 'purged' || row.evidenceStatus !== 'available') {
          purged = true
        }
        else if (dep.pinnedDigest && row.payloadDigest !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'session_content': {
        const row = dep.sessionContentId ? await ctx.db.get(dep.sessionContentId) : null
        if (!row || row.userId !== userId || (row.status !== 'published' && row.status !== 'superseded') || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && computeLearnerBriefContentDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
      case 'thread': {
        const row = dep.threadId ? await ctx.db.get(dep.threadId) : null
        if (!row || row.userId !== userId || row.deletionStartedAt !== undefined || row.lifecycle === 'ended' || row.lifecycle === 'rollback') {
          purged = true
        }
        else if (row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'preference': {
        const row = dep.preferenceId ? await ctx.db.get(dep.preferenceId) : null
        if (!row || row.userId !== userId || row.state !== 'active' || row.value === null || !row.value.trim() || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        else if (dep.pinnedDigest && computeLearnerBriefPreferenceDigest(row) !== dep.pinnedDigest) {
          digestMatches = false
        }
        break
      }
    }
    dependencies.push({
      dependencyKind: dep.dependencyKind,
      invalidated: false,
      purged,
      revisionMatches,
      digestMatches,
    })
  }

  const mappedStatus = snapshot.status === 'consumed'
    ? 'published' as const
    : snapshot.status === 'superseded'
      ? 'stale' as const
      : snapshot.status

  return evaluateLearnerBriefFreshness({
    snapshotStatus: mappedStatus,
    purpose: snapshot.purpose,
    frozenCatalogRevision: snapshot.catalogRevision,
    currentCatalogRevision: current.catalogRevision,
    frozenHistoryWatermark: snapshot.historyCoverageWatermark,
    currentHistoryWatermark: current.historyCoverageWatermark,
    authorityCurrent: !authorityChanged,
    remediationResolvedLater: current.remediationResolved ?? false,
    dependencyCount: deps.length,
    maxDependencies: LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief,
    dependencies,
  })
}
