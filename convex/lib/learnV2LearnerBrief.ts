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
    if (snapshot.evidencePurgedAt !== undefined || snapshot.conflictStatus === 'unresolved') continue
    const excerpt = await ctx.db.query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q => q
        .eq('userId', userId)
        .eq('sourceSnapshotId', snapshot._id)
        .eq('evidencePurgedAt', undefined))
      .first()
    if (!excerpt || excerpt.rightsStatus === 'prohibited') continue
    const excerptDigest = sha256LearnDigest({
      excerptId: excerpt._id,
      locator: excerpt.locator,
      excerpt: excerpt.excerpt ?? null,
    })
    acceptedSources.push({ snapshot, excerpt, excerptDigest })
  }

  // Single pinned originating Canvas thread & at most 3 preferences
  let originatingThread: Doc<'learningThreads'> | null = null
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
      contentDigest: content.candidateDigest ?? sha256LearnDigest({ sessionContentId: content._id, revision: content.revision }),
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
    if (!generationJob || generationJob.userId !== input.userId || generationJob.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief generation job does not belong to the scoped Learning Void')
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

  // Verify dependency cardinality fits ceiling before any writes
  const totalDeps = input.selectedPins.sourceSnapshotPins.length * 2
    + input.selectedPins.observationSubmissionIds.length
    + input.selectedPins.priorContentPins.length
    + (originatingThread ? 1 : 0)
    + input.selectedPins.preferencePins.length
  if (totalDeps > LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief) {
    throw new Error(`Learner Brief exceeds max dependency ceiling of ${LEARN_TEACHING_BRIEF_STORAGE_LIMITS.maxDependenciesPerBrief}`)
  }

  // Validate all owned dependency targets before inserting
  const verifiedSnapshots: Array<{ pin: typeof input.selectedPins.sourceSnapshotPins[number], snapshot: Doc<'learnSourceSnapshots'>, excerpt: Doc<'learnSourceExcerpts'> }> = []
  for (const pin of input.selectedPins.sourceSnapshotPins) {
    const [snapshot, excerpt] = await Promise.all([ctx.db.get(pin.sourceSnapshotId), ctx.db.get(pin.excerptId)])
    if (!snapshot || snapshot.userId !== input.userId || snapshot.learningVoidId !== learningVoid._id) {
      throw new Error('Learner Brief source snapshot dependency does not belong to the scoped Learning Void')
    }
    if (!excerpt || excerpt.userId !== input.userId || excerpt.sourceSnapshotId !== snapshot._id) {
      throw new Error('Learner Brief source excerpt dependency does not match its source snapshot')
    }
    verifiedSnapshots.push({ pin, snapshot, excerpt })
  }

  const verifiedResponses: Doc<'learnResponses'>[] = []
  for (const submissionId of input.selectedPins.observationSubmissionIds) {
    const response = await ctx.db.get(submissionId)
    if (!response || response.userId !== input.userId) {
      throw new Error('Learner Brief response dependency is not owned by the authenticated user')
    }
    verifiedResponses.push(response)
  }

  const verifiedContents: Array<{ pin: typeof input.selectedPins.priorContentPins[number], content: Doc<'sessionContent'> }> = []
  for (const pin of input.selectedPins.priorContentPins) {
    const content = await ctx.db.get(pin.sessionContentId)
    if (!content || content.userId !== input.userId) {
      throw new Error('Learner Brief prior sessionContent dependency is not owned by the authenticated user')
    }
    verifiedContents.push({ pin, content })
  }

  const verifiedPreferences: Array<{ pin: typeof input.selectedPins.preferencePins[number], pref: Doc<'learningThreadPreferences'> }> = []
  for (const pin of input.selectedPins.preferencePins) {
    const pref = await ctx.db.get(pin.preferenceId)
    if (!pref || pref.userId !== input.userId || (originatingThread && pref.threadId !== originatingThread._id)) {
      throw new Error('Learner Brief preference dependency does not belong to the scoped originating thread')
    }
    verifiedPreferences.push({ pin, pref })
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
  // Insert normalized reverse dependencies and mark presence flags on parents
  for (const { pin, snapshot, excerpt } of verifiedSnapshots) {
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
    dependencyCount += 2
    if (!snapshot.hasLearnerBriefDependencies) {
      await ctx.db.patch(snapshot._id, { hasLearnerBriefDependencies: true })
    }
    if (!excerpt.hasLearnerBriefDependencies) {
      await ctx.db.patch(excerpt._id, { hasLearnerBriefDependencies: true })
    }
  }

  for (const response of verifiedResponses) {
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

  for (const { pin, content } of verifiedContents) {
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

  for (const { pin, pref } of verifiedPreferences) {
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
  const commandIntentDigest = computeGenerationCommandIntentDigest({
    studySessionId: args.snapshot.studySessionId,
    blueprintRevisionId: args.snapshot.blueprintRevisionId,
    studyPlanRevisionId: args.snapshot.studyPlanRevisionId,
    primaryObjectiveId: args.snapshot.primaryObjectiveId,
    purpose: args.snapshot.purpose,
    followUpReason: args.snapshot.followUpReason,
    basisAttemptId: args.snapshot.basisAttemptId ?? null,
    originatingThreadId: args.snapshot.originatingThreadId ?? null,
  })
  const executionInputDigest = computeFrozenGenerationInputDigest({
    ...args.executionPins,
    briefDigest: built.digest,
    payloadPolicyVersion: LEARN_V2_GENERATION_PAYLOAD_POLICY_VERSION,
  })

  const recorded = await recordLearnerBriefSnapshot(ctx, {
    ...args.snapshot,
    userId,
    commandIntentDigest,
    briefDigest: built.digest,
    executionInputDigest,
  })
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

  const authorityChanged = !learningVoid
    || learningVoid.userId !== userId
    || !blueprintRevision
    || blueprintRevision.userId !== userId
    || blueprintRevision.recordRevision !== snapshot.blueprintRecordRevision
    || !studyPlanRevision
    || studyPlanRevision.userId !== userId
    || !studySession
    || studySession.userId !== userId
    || studySession.primaryObjectiveId !== snapshot.primaryObjectiveId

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
        if (!row || row.userId !== userId || row.evidencePurgedAt !== undefined || row.effectiveStatus !== 'user_accepted') {
          purged = true
        }
        else if ((row.recordRevision ?? 0) !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'source_excerpt': {
        const row = dep.sourceExcerptId ? await ctx.db.get(dep.sourceExcerptId) : null
        if (!row || row.userId !== userId || row.evidencePurgedAt !== undefined) {
          purged = true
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
        if (!row || row.userId !== userId || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
        }
        break
      }
      case 'thread': {
        const row = dep.threadId ? await ctx.db.get(dep.threadId) : null
        if (!row || row.userId !== userId || row.deletionStartedAt !== undefined) {
          purged = true
        }
        break
      }
      case 'preference': {
        const row = dep.preferenceId ? await ctx.db.get(dep.preferenceId) : null
        if (!row || row.userId !== userId || row.state !== 'active' || row.revision !== dep.pinnedRevision) {
          revisionMatches = false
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
