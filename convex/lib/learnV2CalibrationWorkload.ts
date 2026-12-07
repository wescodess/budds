import { z } from 'zod'
import {
  computeGenerationCommandIntentDigest,
  sha256LearnDigest,
  type LearnV2FollowUpReason,
  type LearnV2TeachingPurpose,
} from '../../shared/learn-v2-learner-brief'
import { LEARN_V2_MASTERY_THRESHOLD } from '../../shared/learn-v2-mastery'
import {
  LEARN_V2_COMPACT_WORKLOAD_BLOCK_REASONS,
  LEARN_V2_PREREQUISITE_LIMITS,
  type LearnCompactWorkloadBlockReason,
} from '../../shared/learn-v2-prerequisites'
import {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_MAX_ITEMS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
  deriveDelayedCheckBudgetMinutes,
  deriveObjectiveWorkload,
  findNextAvailableWindowV2,
  learnObjectiveSchedulePinV2Schema,
  projectSafeWorkloadSummary,
  studyPlanSchedulingInputV2Schema,
  type LearnCalibrationProof,
  type LearnObjectiveWorkloadResult,
  type LearnPublicWorkloadSummary,
  type LearnWorkloadTreatment,
  type ObjectiveWorkloadPinV2,
  type OccupiedIntervalV2,
  type StudyPlacementV2,
  type StudyPlanScheduleResultV2,
  type StudyPlanSchedulingInput,
  type StudyPlanSchedulingInputV2,
} from '../../shared/learn-v2-scheduling'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getLiveFolder, isFolderAncestryLive } from './folderAncestry'
import type {
  FollowUpPlacementCapacityDecision,
  FollowUpPlacementCapacityRequest,
  FollowUpWorkloadCapacityHook,
} from './learnV2ApplicationAuthority'
import { documentHasCurrentRevision, documentMatchesSnapshot } from './learnV2BackingSource'
import { readLearnDedicatedCheckCapacity } from './learnV2FixedChecks'
import {
  getScopedMasteryRecord,
  readScopedCalibrationRevocationState,
  readScopedMasteryProofStatus,
} from './learnV2MasteryScope'
import { hasStoredPilotScope, isRetiringPilot } from './learnV2PilotBoundary'
import { sourceBodyAvailable } from './learnV2ResponsePrivacy'
import { readReflowSchedulingSnapshot } from './learnV2SchedulingProjection'
import { readLearnSessionFromOriginal } from './learnV2SessionStates'
import type { LearnTeachingExecutionRef } from './learnV2TeachingEpochContract'
import { sameStoredTeachingRef } from './learnV2TeachingErrors'

type DatabaseCtx = QueryCtx | MutationCtx

const MAX_OBJECTIVES_SCAN = LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit
const MAX_PREREQUISITES_PER_OBJECTIVE_SCAN = LEARN_V2_PREREQUISITE_LIMITS.objectiveReadTakeLimit
const MAX_CALIBRATION_ATTEMPTS_SCAN = LEARN_V2_CALIBRATION_MAX_ITEMS + 2
const MAX_OBJECTIVE_SOURCES_SCAN = 9
const MAX_EVIDENCE_LINKS_SCAN = LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof + 1
const MAX_OBJECTIVE_SESSIONS_SCAN = 64
const MAX_OBLIGATIONS_SCAN = 65
const MAX_OCCUPIED_SESSIONS_SCAN = 200

const COMPACT_BLOCK_REASON_SET = new Set<string>(LEARN_V2_COMPACT_WORKLOAD_BLOCK_REASONS)

export type DerivedRetainedReviewAnchor = {
  independentLocalDate: string
  durationMinutes: number
  earliestUtcMs?: number
  latestEndUtcMs?: number
}

export type DerivedObjectiveCalibrationWorkload = {
  objective: Doc<'learnObjectives'>
  prerequisiteObjectiveIds: Id<'learnObjectives'>[]
  masteryRecord: Doc<'masteryRecords'> | null
  workload: LearnObjectiveWorkloadResult
  workloadPin: ObjectiveWorkloadPinV2
  supportingAttemptId: Id<'masteryAttempts'> | null
  supportingSubmissionId: Id<'learnResponses'> | null
  supportingAcceptedAtUtcMs: number | null
  completedLearningMinutesInBlueprint: number
  hasStartedOrdinaryLearning: boolean
  hasRevokingOutcome: boolean
  revokingAttemptId: Id<'masteryAttempts'> | null
  earnedRetainedReviewAnchor: DerivedRetainedReviewAnchor | null
  contingentDelayedObligation: { objectiveId: string, horizonDays: 7, durationMinutes: number } | null
  publicSummary: LearnPublicWorkloadSummary
}

export type BlueprintCalibrationWorkloadDerivation = {
  policyVersion: typeof LEARN_V2_CALIBRATION_WORKLOAD_VERSION
  learningVoidId: Id<'learningVoids'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  blueprintRecordRevision: number
  asOfUtcMs: number
  calibratedItemCount: number
  objectives: DerivedObjectiveCalibrationWorkload[]
  byObjectiveId: Map<string, DerivedObjectiveCalibrationWorkload>
  workloadPins: ObjectiveWorkloadPinV2[]
  workloadProofDigest: string
  retainedReviews: Array<{
    objectiveId: string
    independentLocalDate: string
    durationMinutes: number
    earliestUtcMs?: number
    latestEndUtcMs?: number
  }>
  contingentDelayedObligations: Array<{ objectiveId: string, horizonDays: 7, durationMinutes: number }>
}

export type CalibrationWorkloadCurrentResult =
  | {
    status: 'current'
    objectiveId: Id<'learnObjectives'>
    treatment: LearnWorkloadTreatment
    effectiveDurationMinutes: number
    originalEstimatedMinutes: number
    supportingAttemptId: Id<'masteryAttempts'> | null
    proofDigest: string | null
    expiresAtUtcMs: number | null
    revokingAttemptId: Id<'masteryAttempts'> | null
    workload: LearnObjectiveWorkloadResult
  }
  | {
    status: 'invalid'
    code: 'compact_workload_invalid'
    objectiveId: Id<'learnObjectives'>
    reasonCodes: LearnCompactWorkloadBlockReason[]
    revokingAttemptId: Id<'masteryAttempts'> | null
    workload: LearnObjectiveWorkloadResult
  }

export type AuthoritativeSessionWorkloadContract = {
  policyVersion: typeof LEARN_V2_CALIBRATION_WORKLOAD_VERSION
  studySessionId: Id<'studySessions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  primaryObjectiveId: Id<'learnObjectives'>
  treatment: LearnWorkloadTreatment
  effectiveDurationMinutes: number
  originalEstimatedMinutes: number
  supportingAttemptId: Id<'masteryAttempts'> | null
  proofDigest: string | null
  expiresAtUtcMs: number | null
  teachingPurpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  basisAttemptId: Id<'masteryAttempts'> | null
  validAtAsOf: boolean
  blockReasonCodes: LearnCompactWorkloadBlockReason[]
}

export type SessionGenerationQueueBindingInput = {
  studySessionId: Id<'studySessions'>
  blueprintRevisionId: Id<'learnBlueprintRevisions'>
  studyPlanRevisionId: Id<'studyPlanRevisions'>
  primaryObjectiveId: Id<'learnObjectives'>
  sessionRevision: number
  sourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[]
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workloadTreatment: LearnWorkloadTreatment
  effectiveDurationMinutes: number
  originalEstimatedMinutes: number
  workloadProofAttemptId?: Id<'masteryAttempts'> | null
  workloadProofDigest?: string | null
  workloadExpiresAt?: number | null
  basisAttemptId?: Id<'masteryAttempts'> | null
  originatingThreadId?: Id<'learningThreads'> | null
}

export type SessionGenerationQueueBinding = {
  workloadPolicyVersion: typeof LEARN_V2_CALIBRATION_WORKLOAD_VERSION
  commandIntentDigest: string
  workloadBindingDigest: string
  queueInputDigest: string
  purpose: LearnV2TeachingPurpose
  followUpReason: LearnV2FollowUpReason
  workloadTreatment: LearnWorkloadTreatment
  effectiveDurationMinutes: number
  originalEstimatedMinutes: number
  workloadProofAttemptId: Id<'masteryAttempts'> | null
  workloadProofDigest: string | null
  workloadExpiresAt: number | null
  basisAttemptId: Id<'masteryAttempts'> | null
}

export type StoredPlanSchedulingPreferences = {
  version: 'v1' | 'v2'
  preferences: Omit<StudyPlanSchedulingInput, 'nowUtcMs' | 'objectives' | 'retainedReviews'>
  previousWorkloadPinsByObjectiveId: Map<string, ObjectiveWorkloadPinV2>
  rawV1?: StudyPlanSchedulingInput
  rawV2?: StudyPlanSchedulingInputV2
}

type ValidatedRubricContract = {
  version: string
  passingScorePercent: number
  criteria: Array<{ key: string, weightPercent: number }>
  digest: string
}

function binaryIdCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function localDateAtUtcMs(instantMs: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instantMs)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(row => row.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

function toCompactBlockReasons(rawReasons: readonly string[]): LearnCompactWorkloadBlockReason[] {
  const mapped: LearnCompactWorkloadBlockReason[] = []
  for (const reason of rawReasons) {
    if (COMPACT_BLOCK_REASON_SET.has(reason)) {
      mapped.push(reason as LearnCompactWorkloadBlockReason)
    }
  }
  if (mapped.length === 0) {
    mapped.push('compact_workload_not_qualified')
  }
  return [...new Set(mapped)].sort()
}

function parseCurrentAssessmentContract(raw: unknown): ValidatedRubricContract | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (typeof record.version !== 'string' || !record.version.trim()) return null
  if (record.passingScorePercent !== LEARN_V2_MASTERY_THRESHOLD) return null
  if (!Array.isArray(record.criteria) || record.criteria.length === 0 || record.criteria.length > 8) return null
  const criteria: Array<{ key: string, weightPercent: number }> = []
  let totalWeight = 0
  const seenKeys = new Set<string>()
  for (const item of record.criteria) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const c = item as Record<string, unknown>
    if (typeof c.key !== 'string' || !c.key.trim() || seenKeys.has(c.key)) return null
    if (typeof c.weightPercent !== 'number' || !Number.isSafeInteger(c.weightPercent) || c.weightPercent <= 0) return null
    seenKeys.add(c.key)
    totalWeight += c.weightPercent
    criteria.push({ key: c.key, weightPercent: c.weightPercent })
  }
  if (totalWeight !== 100) return null
  return {
    version: record.version,
    passingScorePercent: record.passingScorePercent,
    criteria,
    digest: sha256LearnDigest(raw),
  }
}

function samePilotScope(a: { pilotScoped?: true }, b: { pilotScoped?: true }): boolean {
  return hasStoredPilotScope(a) === hasStoredPilotScope(b)
}

function matchesExpectedScope(
  doc: { pilotScoped?: true, teachingExecutionRef?: Doc<'learningVoids'>['teachingExecutionRef'] },
  learningVoid: Pick<Doc<'learningVoids'>, 'pilotScoped' | 'teachingExecutionRef'>,
  expectedTeachingRef?: LearnTeachingExecutionRef,
): boolean {
  if (!samePilotScope(doc, learningVoid)) return false
  const targetRef = expectedTeachingRef ?? learningVoid.teachingExecutionRef
  return sameStoredTeachingRef(doc.teachingExecutionRef, targetRef)
}

export function matchesExpectedObligationScope(
  doc: Pick<Doc<'learnEarnedObligations'>, 'teachingEpochPin'> & { pilotScoped?: true },
  learningVoid: Pick<Doc<'learningVoids'>, 'pilotScoped' | 'teachingExecutionRef'>,
  expectedTeachingRef?: LearnTeachingExecutionRef,
): boolean {
  if (!samePilotScope(doc, learningVoid)) return false
  const targetRef = expectedTeachingRef ?? learningVoid.teachingExecutionRef
  return sameStoredTeachingRef(doc.teachingEpochPin, targetRef)
}

type EvidenceMemo = {
  sources: Map<Id<'learnSourceSnapshots'>, { available: boolean, source: Doc<'learnSourceSnapshots'> | null }>
  documents: Map<Id<'documents'>, Doc<'documents'> | null>
  folders: Map<Id<'folders'>, boolean>
}

function createEvidenceMemo(): EvidenceMemo {
  return {
    sources: new Map(),
    documents: new Map(),
    folders: new Map(),
  }
}

async function isCachedFolderLive(
  ctx: DatabaseCtx,
  memo: EvidenceMemo,
  userId: string,
  folderId: Id<'folders'>,
): Promise<boolean> {
  const cached = memo.folders.get(folderId)
  if (cached !== undefined) return cached
  const folder = await ctx.db.get(folderId)
  const live = Boolean(folder && folder.userId === userId && await isFolderAncestryLive(ctx, userId, folder))
  memo.folders.set(folderId, live)
  return live
}

async function inspectLiveT0SourceSnapshot(
  ctx: DatabaseCtx,
  memo: EvidenceMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  sourceSnapshotId: Id<'learnSourceSnapshots'>,
): Promise<{ available: boolean, source: Doc<'learnSourceSnapshots'> | null }> {
  const cached = memo.sources.get(sourceSnapshotId)
  if (cached) return cached

  const source = await ctx.db.get(sourceSnapshotId)
  if (
    !source
    || source.userId !== userId
    || source.learningVoidId !== learningVoidId
    || source.evidencePurgedAt !== undefined
    || source.status !== 'user_accepted'
    || (source.effectiveStatus ?? source.status) !== 'user_accepted'
    || source.rightsStatus === 'prohibited'
    || source.conflictStatus !== 'clear'
  ) {
    const out = { available: false, source: source ?? null }
    memo.sources.set(sourceSnapshotId, out)
    return out
  }

  const identity = await ctx.db.get(source.sourceIdentityId)
  if (
    !identity
    || identity.userId !== userId
    || identity.learningVoidId !== learningVoidId
    || identity.tombstonedAt !== undefined
  ) {
    const out = { available: false, source }
    memo.sources.set(sourceSnapshotId, out)
    return out
  }

  if (identity.origin === 'folder_document' || identity.folderDocumentId !== undefined) {
    if (!identity.folderDocumentId) {
      const out = { available: false, source }
      memo.sources.set(sourceSnapshotId, out)
      return out
    }
    let doc = memo.documents.get(identity.folderDocumentId)
    if (doc === undefined) {
      doc = await ctx.db.get(identity.folderDocumentId)
      memo.documents.set(identity.folderDocumentId, doc)
    }
    const folderLive = doc ? await isCachedFolderLive(ctx, memo, userId, doc.folderId) : false
    if (
      !doc
      || doc.userId !== userId
      || doc.status !== 'success'
      || !folderLive
      || !documentMatchesSnapshot(doc, source)
    ) {
      const out = { available: false, source }
      memo.sources.set(sourceSnapshotId, out)
      return out
    }
  }

  if (!await sourceBodyAvailable(ctx, userId, source._id)) {
    const out = { available: false, source }
    memo.sources.set(sourceSnapshotId, out)
    return out
  }

  const out = { available: true, source }
  memo.sources.set(sourceSnapshotId, out)
  return out
}

async function areObjectiveT0SourcesCurrent(
  ctx: DatabaseCtx,
  memo: EvidenceMemo,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<boolean> {
  const links = await ctx.db.query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', objectiveId))
    .take(MAX_OBJECTIVE_SOURCES_SCAN)
  if (links.length > 8) return false
  const supporting = links.filter(link => link.coverage !== 'gap')
  if (supporting.length === 0) return false
  for (const link of supporting) {
    const live = await inspectLiveT0SourceSnapshot(ctx, memo, userId, learningVoidId, link.sourceSnapshotId)
    if (!live.available) return false
  }
  return true
}

async function verifyCalibrationEvidenceLinksCurrent(
  ctx: DatabaseCtx,
  memo: EvidenceMemo,
  userId: string,
  learningVoid: Pick<Doc<'learningVoids'>, '_id' | 'pilotScoped'>,
  responseId: Id<'learnResponses'>,
  attempt: Doc<'masteryAttempts'>,
): Promise<boolean> {
  const learningVoidId = learningVoid._id
  const links = await ctx.db.query('learnResponseEvidenceLinks')
    .withIndex('by_userId_and_submissionId', q =>
      q.eq('userId', userId).eq('submissionId', responseId))
    .take(MAX_EVIDENCE_LINKS_SCAN)
  if (links.length === 0 || links.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
    return false
  }

  let verified = false
  for (const link of links) {
    if (
      link.userId !== userId
      || link.learningVoidId !== learningVoidId
      || !samePilotScope(link, learningVoid)
      || link.evidenceStatus !== 'available'
      || link.invalidatedAt !== undefined
    ) {
      return false
    }
    const dep = link.dependency
    if (dep.kind === 'snapshot') {
      const live = await inspectLiveT0SourceSnapshot(ctx, memo, userId, learningVoidId, dep.sourceSnapshotId)
      if (
        !live.available
        || !live.source
        || live.source.revision !== dep.sourceSnapshotRevision
        || (live.source.recordRevision ?? 1) !== dep.sourceRecordRevision
      ) {
        return false
      }
      verified = true
    }
    else if (dep.kind === 'document') {
      let doc = memo.documents.get(dep.documentId)
      if (doc === undefined) {
        doc = await ctx.db.get(dep.documentId)
        memo.documents.set(dep.documentId, doc)
      }
      const folderLive = doc ? await isCachedFolderLive(ctx, memo, userId, doc.folderId) : false
      if (
        !doc
        || doc.userId !== userId
        || doc.status !== 'success'
        || !folderLive
        || !documentHasCurrentRevision(doc, dep.sourceRevision)
      ) {
        return false
      }
      verified = true
    }
    else {
      if (!await isCachedFolderLive(ctx, memo, userId, dep.folderId)) return false
      verified = true
    }
  }

  if (attempt.sourceSnapshotIdsJson !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(attempt.sourceSnapshotIdsJson)
    }
    catch {
      return false
    }
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > LEARN_V2_PREREQUISITE_LIMITS.maximumSourceSnapshotsPerProof) {
      return false
    }
    for (const rawId of parsed) {
      if (typeof rawId !== 'string') return false
      const normalized = ctx.db.normalizeId('learnSourceSnapshots', rawId)
      if (!normalized) return false
      const live = await inspectLiveT0SourceSnapshot(ctx, memo, userId, learningVoidId, normalized)
      if (!live.available) return false
    }
  }

  return verified
}

function isMeasurementCheckSession(session: Pick<Doc<'studySessions'>, 'assessmentPurpose'>): boolean {
  return session.assessmentPurpose === 'measurement_cold' || session.assessmentPurpose === 'measurement_delayed'
}

function isLearningEffortSession(
  session: Pick<Doc<'studySessions'>, 'placementKind' | 'teachingPurpose'>,
): boolean {
  if (session.placementKind === 'retained_review') return false
  return session.placementKind === undefined
    || session.placementKind === 'learning'
    || session.teachingPurpose === 'remediation'
}

async function readCompletedAndStartedLearningForObjective(
  ctx: DatabaseCtx,
  userId: string,
  learningVoid: Pick<Doc<'learningVoids'>, 'pilotScoped' | 'teachingExecutionRef'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
  planRevisionCache: Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>,
  expectedTeachingExecutionRef?: LearnTeachingExecutionRef,
  excludeStudySessionId?: Id<'studySessions'>,
): Promise<{
  completedLearningMinutesInBlueprint: number
  hasStartedOrdinaryLearning: boolean
}> {
  const [completedRaw, inProgressRaw] = await Promise.all([
    ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
        q.eq('userId', userId).eq('status', 'completed').eq('primaryObjectiveId', objectiveId))
      .take(MAX_OBJECTIVE_SESSIONS_SCAN + 1),
    ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
        q.eq('userId', userId).eq('status', 'in_progress').eq('primaryObjectiveId', objectiveId))
      .take(MAX_OBJECTIVE_SESSIONS_SCAN + 1),
  ])
  if (
    completedRaw.length > MAX_OBJECTIVE_SESSIONS_SCAN
    || inProgressRaw.length > MAX_OBJECTIVE_SESSIONS_SCAN
  ) {
    throw new Error('Objective session history exceeds bounded contract')
  }

  const seen = new Set<string>()
  let completedLearningMinutesInBlueprint = 0
  let hasStartedOrdinaryLearning = false

  for (const raw of [...completedRaw, ...inProgressRaw]) {
    const key = String(raw._id)
    if (seen.has(key)) continue
    seen.add(key)
    const session = await readLearnSessionFromOriginal(ctx, raw)
    if (!session || session.userId !== userId || session.primaryObjectiveId !== objectiveId) continue
    if (excludeStudySessionId !== undefined && session._id === excludeStudySessionId) continue
    if (!matchesExpectedScope(session, learningVoid, expectedTeachingExecutionRef)) continue
    if (isMeasurementCheckSession(session)) continue

    let planRev = planRevisionCache.get(session.studyPlanRevisionId)
    if (planRev === undefined) {
      planRev = await ctx.db.get(session.studyPlanRevisionId)
      planRevisionCache.set(session.studyPlanRevisionId, planRev)
    }
    if (
      !planRev
      || planRev.userId !== userId
      || planRev.blueprintRevisionId !== blueprintRevisionId
      || !matchesExpectedScope(planRev, learningVoid, expectedTeachingExecutionRef)
    ) {
      continue
    }

    // Count learning placements and routed remediation chunks in this blueprint,
    // excluding spaced reviews, retained checks, and measurement checks.
    if (!isLearningEffortSession(session)) continue

    if (session.status === 'in_progress' || session.status === 'completed') {
      hasStartedOrdinaryLearning = true
    }
    if (session.status === 'completed') {
      const duration = typeof session.effectiveDurationMinutes === 'number' && Number.isSafeInteger(session.effectiveDurationMinutes)
        ? Math.max(15, session.effectiveDurationMinutes)
        : session.scheduledEndAt !== undefined
          ? Math.max(15, Math.round((session.scheduledEndAt - session.scheduledStartAt) / 60_000))
          : 15
      completedLearningMinutesInBlueprint += duration
    }
  }

  return { completedLearningMinutesInBlueprint, hasStartedOrdinaryLearning }
}

export type BlueprintCompletedSessionCoverage = {
  completedLearningByObjective: Array<{
    objectiveId: string
    completedMinutes: number
    latestEndUtcMs: number
  }>
  completedReviewKeys: string[]
  completedRetainedObjectiveIds: string[]
}

/**
 * Bounded blueprint-scoped completed session coverage across prior plan revisions
 * (excluding excludePlanRevisionId to avoid double counting with the active plan's
 * existingSessions during reflow). Enforces symmetric pilot and teaching-epoch scope.
 */
export async function readBlueprintCompletedSessionCoverageForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objectiveIds: readonly Id<'learnObjectives'>[]
    excludePlanRevisionId?: Id<'studyPlanRevisions'>
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
  },
): Promise<BlueprintCompletedSessionCoverage> {
  const { learningVoid, blueprint, objectiveIds, excludePlanRevisionId, expectedTeachingExecutionRef } = args
  if (
    learningVoid.userId !== userId
    || blueprint.userId !== userId
    || blueprint.learningVoidId !== learningVoid._id
    || objectiveIds.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives
  ) {
    throw new Error('Completed session coverage scope is invalid')
  }

  const planRevisionCache = new Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>()
  const learningMinutesByObj = new Map<string, number>()
  const learningLatestEndByObj = new Map<string, number>()
  const completedReviewKeys = new Set<string>()
  const completedRetainedObjectiveIds = new Set<string>()

  for (const objectiveId of objectiveIds) {
    const completedRaw = await ctx.db.query('studySessions')
      .withIndex('by_userId_and_status_and_primaryObjectiveId', q =>
        q.eq('userId', userId).eq('status', 'completed').eq('primaryObjectiveId', objectiveId))
      .take(MAX_OBJECTIVE_SESSIONS_SCAN + 1)
    if (completedRaw.length > MAX_OBJECTIVE_SESSIONS_SCAN) {
      throw new Error('Objective session history exceeds bounded contract')
    }

    for (const raw of completedRaw) {
      const session = await readLearnSessionFromOriginal(ctx, raw)
      if (!session || session.userId !== userId || session.primaryObjectiveId !== objectiveId) continue
      if (session.status !== 'completed') continue
      if (excludePlanRevisionId !== undefined && session.studyPlanRevisionId === excludePlanRevisionId) continue
      if (!matchesExpectedScope(session, learningVoid, expectedTeachingExecutionRef)) continue
      if (isMeasurementCheckSession(session)) continue

      let planRev = planRevisionCache.get(session.studyPlanRevisionId)
      if (planRev === undefined) {
        planRev = await ctx.db.get(session.studyPlanRevisionId)
        planRevisionCache.set(session.studyPlanRevisionId, planRev)
      }
      if (
        !planRev
        || planRev.userId !== userId
        || planRev.blueprintRevisionId !== blueprint._id
        || !matchesExpectedScope(planRev, learningVoid, expectedTeachingExecutionRef)
      ) {
        continue
      }

      const objKey = String(objectiveId)
      if (isLearningEffortSession(session)) {
        const duration = typeof session.effectiveDurationMinutes === 'number' && Number.isSafeInteger(session.effectiveDurationMinutes)
          ? Math.max(15, session.effectiveDurationMinutes)
          : session.scheduledEndAt !== undefined
            ? Math.max(15, Math.round((session.scheduledEndAt - session.scheduledStartAt) / 60_000))
            : 15
        const endAt = session.scheduledEndAt ?? (session.scheduledStartAt + duration * 60_000)
        learningMinutesByObj.set(objKey, (learningMinutesByObj.get(objKey) ?? 0) + duration)
        const prevEnd = learningLatestEndByObj.get(objKey) ?? Number.NEGATIVE_INFINITY
        if (endAt > prevEnd) {
          learningLatestEndByObj.set(objKey, endAt)
        }
      }
      else if (session.placementKind === 'review' && session.placementId) {
        const match = /:(\d+)$/.exec(session.placementId)
        if (match) {
          completedReviewKeys.add(`${objKey}:${match[1]}`)
        }
      }
      else if (session.placementKind === 'retained_review') {
        completedRetainedObjectiveIds.add(objKey)
      }
    }
  }

  const completedLearningByObjective = [...learningMinutesByObj.entries()]
    .sort(([a], [b]) => binaryIdCompare(a, b))
    .map(([objectiveId, completedMinutes]) => ({
      objectiveId,
      completedMinutes: Math.min(4800, completedMinutes),
      latestEndUtcMs: learningLatestEndByObj.get(objectiveId)!,
    }))

  return {
    completedLearningByObjective,
    completedReviewKeys: [...completedReviewKeys].sort(),
    completedRetainedObjectiveIds: [...completedRetainedObjectiveIds].sort(),
  }
}

/**
 * Authoritative owner-scoped derivation of Phase D7 calibration workload pins,
 * restored remediation budgets, earned retained-check anchors, and contingent delayed
 * capacity reservations across a Blueprint revision.
 *
 * Bounded reads only (zero .collect()), symmetric pilot/epoch isolation, never mutates
 * learnObjectives.estimatedMinutes, and never grants discount from deprioritized hints,
 * confidence, assisted/partial/79%/legacy-unknown calibration attempts.
 */
export async function deriveCalibrationWorkloadForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    preferredSessionMinutes: number
    timezone: string
    asOfUtcMs: number
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
    excludeStudySessionId?: Id<'studySessions'>
  },
): Promise<BlueprintCalibrationWorkloadDerivation> {
  const { learningVoid, blueprint, preferredSessionMinutes, timezone, asOfUtcMs } = args
  if (
    learningVoid.userId !== userId
    || blueprint.userId !== userId
    || blueprint.learningVoidId !== learningVoid._id
  ) {
    throw new Error('Calibration workload derivation scope is not owned by the authenticated user')
  }

  const liveFolder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  const retiringPilot = hasStoredPilotScope(learningVoid)
    && await isRetiringPilot(ctx, { learningVoidId: learningVoid._id }, userId)
  const scopeActive = Boolean(
    liveFolder
    && !retiringPilot
    && learningVoid.status !== 'archived'
    && learningVoid.status !== 'failed'
    && learningVoid.activeBlueprintRevisionId === blueprint._id
    && (blueprint.status === 'accepted' || blueprint.status === 'active')
    && matchesExpectedScope(blueprint, learningVoid, args.expectedTeachingExecutionRef),
  )

  const [rawObjectives, rawCalibrationAttempts, unmaterializedObligations, materializedObligations] = await Promise.all([
    ctx.db.query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id))
      .take(MAX_OBJECTIVES_SCAN),
    ctx.db.query('masteryAttempts')
      .withIndex('by_userId_and_blueprintRevisionId_and_kind', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('kind', 'calibration'))
      .take(MAX_CALIBRATION_ATTEMPTS_SCAN),
    ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('status', 'earned_unmaterialized'))
      .take(MAX_OBLIGATIONS_SCAN),
    ctx.db.query('learnEarnedObligations')
      .withIndex('by_userId_and_blueprintRevisionId_and_status', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('status', 'materialized'))
      .take(MAX_OBLIGATIONS_SCAN),
  ])

  if (rawObjectives.length === 0 || rawObjectives.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives) {
    throw new Error('Blueprint objectives are outside the bounded plan contract')
  }
  if (unmaterializedObligations.length > 64 || materializedObligations.length > 64) {
    throw new Error('Earned obligation tracking exceeds bounded contract')
  }

  // Filter calibration attempts symmetrically by pilot & teaching epoch scope.
  const scopedCalAttempts = rawCalibrationAttempts.filter(attempt =>
    matchesExpectedScope(attempt, learningVoid, args.expectedTeachingExecutionRef),
  )
  const calibrationOverflowed = rawCalibrationAttempts.length > LEARN_V2_CALIBRATION_MAX_ITEMS
  const distinctCalibratedObjectives = new Set(scopedCalAttempts.map(attempt => String(attempt.objectiveId)))
  const calibratedItemCount = calibrationOverflowed
    ? LEARN_V2_CALIBRATION_MAX_ITEMS + 1
    : distinctCalibratedObjectives.size

  const calAttemptsByObjective = new Map<string, Doc<'masteryAttempts'>[]>()
  for (const attempt of scopedCalAttempts) {
    const key = String(attempt.objectiveId)
    const list = calAttemptsByObjective.get(key) ?? []
    list.push(attempt)
    calAttemptsByObjective.set(key, list)
  }

  // Active earned retained_check obligations indexed by objectiveId (real firstIndependentLocalDate only),
  // enforcing symmetric pilot and teaching-epoch scope. Skip obligations already materialized onto
  // non-retained_review sessions (legacy D6 shells) so we don't synthesize duplicate retained placements.
  const retainedObligationByObjective = new Map<string, Doc<'learnEarnedObligations'>>()
  for (const obligation of [...unmaterializedObligations, ...materializedObligations]) {
    if (
      obligation.learningVoidId !== learningVoid._id
      || obligation.obligationKind !== 'retained_check'
      || !obligation.firstIndependentLocalDate
      || !matchesExpectedObligationScope(obligation, learningVoid, args.expectedTeachingExecutionRef)
    ) {
      continue
    }
    if (obligation.status === 'materialized' && obligation.studySessionId !== undefined) {
      const boundSession = await ctx.db.get(obligation.studySessionId)
      if (boundSession && boundSession.placementKind !== 'retained_review') {
        continue
      }
    }
    const key = String(obligation.objectiveId)
    if (!retainedObligationByObjective.has(key)) {
      retainedObligationByObjective.set(key, obligation)
    }
  }

  const evidenceMemo = createEvidenceMemo()
  const planRevisionCache = new Map<Id<'studyPlanRevisions'>, Doc<'studyPlanRevisions'> | null>()
  const derivedObjectives: DerivedObjectiveCalibrationWorkload[] = []
  const byObjectiveId = new Map<string, DerivedObjectiveCalibrationWorkload>()
  const workloadPins: ObjectiveWorkloadPinV2[] = []
  const retainedReviews: Array<{ objectiveId: string, independentLocalDate: string, durationMinutes: number }> = []
  const contingentDelayedObligations: Array<{ objectiveId: string, horizonDays: 7, durationMinutes: number }> = []

  const clampedPreferred = Math.min(60, Math.max(15, Math.trunc(preferredSessionMinutes)))

  for (const objective of rawObjectives) {
    const [prerequisites, masteryScope, revocation, proofStatus, learningProgress] = await Promise.all([
      ctx.db.query('learnObjectivePrerequisites')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', userId).eq('blueprintRevisionId', blueprint._id).eq('objectiveId', objective._id))
        .take(MAX_PREREQUISITES_PER_OBJECTIVE_SCAN),
      getScopedMasteryRecord(ctx, userId, blueprint._id, objective._id),
      readScopedCalibrationRevocationState(ctx, userId, blueprint._id, objective._id),
      readScopedMasteryProofStatus(ctx, userId, blueprint._id, objective._id),
      readCompletedAndStartedLearningForObjective(
        ctx,
        userId,
        learningVoid,
        blueprint._id,
        objective._id,
        planRevisionCache,
        args.expectedTeachingExecutionRef,
        args.excludeStudySessionId,
      ),
    ])

    if (prerequisites.length > LEARN_V2_PREREQUISITE_LIMITS.maximumObjectives) {
      throw new Error('Objective prerequisite set is outside the bounded plan contract')
    }

    const masteryRecord = masteryScope.record
    const currentContract = parseCurrentAssessmentContract(objective.assessmentContract)
    const objectiveT0Current = scopeActive
      && currentContract !== null
      && await areObjectiveT0SourcesCurrent(ctx, evidenceMemo, userId, learningVoid._id, objective._id)

    const hasProvenIndependentOrRetained = Boolean(
      proofStatus.satisfied
      && proofStatus.record
      && (proofStatus.record.state === 'independent' || proofStatus.record.state === 'retained')
      && proofStatus.proofAttempt
      && matchesExpectedScope(proofStatus.proofAttempt, learningVoid, args.expectedTeachingExecutionRef),
    )

    // Detect revoking outcomes: failed application, eligible delayed failure, or assisted compact outcome
    // (including guided transition from provisionally_known).
    let assistedCompactRevoked = false
    let revokingAttemptId: Id<'masteryAttempts'> | null = revocation.triggeringAttempt?._id ?? masteryRecord?.remediationAttemptId ?? null
    if (!hasProvenIndependentOrRetained && masteryRecord && !revocation.revoked) {
      if (masteryRecord.state === 'needs_review' || masteryRecord.remediationAttemptId !== undefined) {
        assistedCompactRevoked = true
        revokingAttemptId = masteryRecord.remediationAttemptId ?? masteryRecord.lastAttemptId ?? null
      }
      else if (masteryRecord.state === 'guided' && masteryRecord.lastAttemptId !== undefined) {
        const lastAttempt = await ctx.db.get(masteryRecord.lastAttemptId)
        if (
          lastAttempt
          && lastAttempt.userId === userId
          && lastAttempt.blueprintRevisionId === blueprint._id
          && lastAttempt.objectiveId === objective._id
          && lastAttempt.kind === 'independent_application'
          && lastAttempt.masteryStateBefore === 'provisionally_known'
          && matchesExpectedScope(lastAttempt, learningVoid, args.expectedTeachingExecutionRef)
        ) {
          assistedCompactRevoked = true
          revokingAttemptId = lastAttempt._id
        }
      }
    }

    const hasRevokingOutcome = !hasProvenIndependentOrRetained && (revocation.revoked || assistedCompactRevoked)

    // Inspect objective-specific calibration proof strictly from canonical saved/scored records.
    const objCalAttempts = (calAttemptsByObjective.get(String(objective._id)) ?? [])
      .slice()
      .sort((a, b) => b.attemptedAt - a.attemptedAt || binaryIdCompare(String(a._id), String(b._id)))
    const latestCalAttempt = objCalAttempts[0] ?? null

    let calibrationProof: LearnCalibrationProof | null = null
    let supportingSubmissionId: Id<'learnResponses'> | null = null
    let supportingAcceptedAtUtcMs: number | null = null

    if (latestCalAttempt) {
      const rawResponse = latestCalAttempt.submissionId ? await ctx.db.get(latestCalAttempt.submissionId) : null
      const response = rawResponse
        && rawResponse.userId === userId
        && rawResponse.scopeKind === 'v2'
        && 'assessmentPins' in rawResponse
        && rawResponse.learningVoidId === learningVoid._id
        && rawResponse.blueprintRevisionId === blueprint._id
        && rawResponse.objectiveId === objective._id
        && rawResponse.contextPins.kind === 'calibration'
        && matchesExpectedScope(rawResponse, learningVoid, args.expectedTeachingExecutionRef)
        ? rawResponse
        : null
      const hasAuthoritativeResponse = response !== null

      let opportunityValid = false
      let resolvedOppId: Id<'learnAssessmentOpportunities'> | undefined
      if (response) {
        const attemptOppId = latestCalAttempt.assessmentOpportunityId
        const responseOppId = response.assessmentOpportunityId
        if (attemptOppId !== undefined && responseOppId !== undefined && attemptOppId !== responseOppId) {
          opportunityValid = false
        }
        else {
          const oppId = attemptOppId ?? responseOppId
          if (oppId !== undefined) {
            resolvedOppId = oppId
            const opp = await ctx.db.get(oppId)
            opportunityValid = Boolean(
              opp
              && opp.userId === userId
              && opp.learningVoidId === learningVoid._id
              && opp.blueprintRevisionId === blueprint._id
              && opp.objectiveId === objective._id
              && opp.purpose.kind === 'calibration'
              && opp.submissionId === response._id
              && opp.phase === 'scored_pass'
              && opp.operationalEligibility === 'eligible'
              && opp.authoritativeAttemptId === latestCalAttempt._id
              && opp.evidenceStatus === 'available'
              && opp.invalidatedAt === undefined
              && matchesExpectedScope(opp, learningVoid, args.expectedTeachingExecutionRef),
            )
          }
        }
      }

      let executionValid = false
      if (response && resolvedOppId !== undefined && latestCalAttempt.scoringExecutionId !== undefined) {
        const execution = await ctx.db.get(latestCalAttempt.scoringExecutionId)
        executionValid = Boolean(
          execution
          && execution.userId === userId
          && execution.submissionId === response._id
          && execution.assessmentOpportunityId === resolvedOppId
          && execution.authoritativeAttemptId === latestCalAttempt._id
          && execution.outcome === 'validated'
          && execution.evidenceStatus === 'available'
          && execution.invalidatedAt === undefined
          && matchesExpectedScope(execution, learningVoid, args.expectedTeachingExecutionRef),
        )
      }

      let assisted: boolean | 'unknown' = 'unknown'
      let priorExposure: 'unexposed' | 'exposed' | 'unknown' = 'unknown'
      let validityStatus: 'valid' | 'excluded' | 'unknown' = 'unknown'
      let acceptedT0EvidenceCurrent = false
      let rubricMatchesCurrent = false
      let coversAssessmentContract = false

      if (response) {
        supportingSubmissionId = response._id
        supportingAcceptedAtUtcMs = response.acceptedAt

        const responseAssisted = response.assistanceSnapshot.state === 'assisted'
          || response.assistanceSnapshot.substantiveHintUsedAt !== null
          || response.assistanceSnapshot.answerRevealedAt !== null
        const attemptAssisted = latestCalAttempt.usedHint === true
          || latestCalAttempt.usedReveal === true
          || latestCalAttempt.assistanceSnapshot?.state === 'assisted'
          || (latestCalAttempt.assistanceSnapshot !== undefined
            && (latestCalAttempt.assistanceSnapshot.substantiveHintUsedAt !== null
              || latestCalAttempt.assistanceSnapshot.answerRevealedAt !== null))
        const responseUnassisted = response.assistanceSnapshot.state === 'unassisted'
          && response.assistanceSnapshot.substantiveHintUsedAt === null
          && response.assistanceSnapshot.answerRevealedAt === null
        const attemptUnassisted = latestCalAttempt.usedHint === false
          && latestCalAttempt.usedReveal === false
          && (latestCalAttempt.assistanceSnapshot === undefined
            || (latestCalAttempt.assistanceSnapshot.state === 'unassisted'
              && latestCalAttempt.assistanceSnapshot.substantiveHintUsedAt === null
              && latestCalAttempt.assistanceSnapshot.answerRevealedAt === null))

        assisted = responseAssisted || attemptAssisted
          ? true
          : responseUnassisted && attemptUnassisted
            ? false
            : 'unknown'

        const respExposure = response.assistanceSnapshot.priorExposure
        const attExposure = latestCalAttempt.assistanceSnapshot?.priorExposure ?? 'prospectively_unexposed'
        priorExposure = respExposure === 'known' || attExposure === 'known'
          ? 'exposed'
          : respExposure === 'prospectively_unexposed' && attExposure === 'prospectively_unexposed'
            ? 'unexposed'
            : 'unknown'

        const responseExcluded = response.evidenceStatus !== 'available'
          || response.invalidatedAt !== undefined
          || response.currentEligibility !== 'eligible'
          || response.validitySnapshot.status === 'excluded'
          || !response.validitySnapshot.masteryEligible
        const attemptExcluded = latestCalAttempt.validitySnapshot !== undefined
          && (latestCalAttempt.validitySnapshot.status === 'excluded' || !latestCalAttempt.validitySnapshot.masteryEligible)
        const responseValid = !responseExcluded && response.validitySnapshot.status === 'valid'
        const attemptValid = !attemptExcluded
          && (latestCalAttempt.validitySnapshot === undefined || latestCalAttempt.validitySnapshot.status === 'valid')

        validityStatus = responseExcluded || attemptExcluded || !opportunityValid || !executionValid
          ? 'excluded'
          : responseValid && attemptValid
            ? 'valid'
            : 'unknown'

        const blueprintRecordCurrent = response.blueprintRecordRevision === blueprint.recordRevision
          && (latestCalAttempt.blueprintRecordRevision === undefined
            || latestCalAttempt.blueprintRecordRevision === blueprint.recordRevision)

        if (currentContract) {
          let snapshotMatches = true
          if (latestCalAttempt.rubricSnapshot !== undefined) {
            try {
              snapshotMatches = sha256LearnDigest(JSON.parse(latestCalAttempt.rubricSnapshot)) === currentContract.digest
            }
            catch {
              snapshotMatches = false
            }
          }
          const versionMatches = response.assessmentContractVersion === currentContract.version
            && (latestCalAttempt.rubricVersion === undefined || latestCalAttempt.rubricVersion === currentContract.version)
          const responseDigestMatches = response.assessmentContractDigest === currentContract.digest
          const pinsDigestMatches = response.assessmentPins.kind === 'calibration'
            && response.assessmentPins.assessmentContractDigest === currentContract.digest
            && response.assessmentPins.assessmentContractVersion === currentContract.version
          rubricMatchesCurrent = blueprintRecordCurrent && versionMatches && responseDigestMatches && pinsDigestMatches && snapshotMatches
          coversAssessmentContract = rubricMatchesCurrent
        }

        const responseEvidenceLinksCurrent = await verifyCalibrationEvidenceLinksCurrent(
          ctx,
          evidenceMemo,
          userId,
          learningVoid,
          response._id,
          latestCalAttempt,
        )
        acceptedT0EvidenceCurrent = objectiveT0Current && responseEvidenceLinksCurrent
      }

      const acceptedAt = supportingAcceptedAtUtcMs ?? latestCalAttempt.attemptedAt
      const scorePercent = typeof latestCalAttempt.serverScorePercent === 'number'
        ? latestCalAttempt.serverScorePercent
        : 0
      const serverScored = typeof latestCalAttempt.serverScorePercent === 'number'
        && hasAuthoritativeResponse
        && executionValid
        && opportunityValid

      const proofDigest = sha256LearnDigest({
        attemptId: latestCalAttempt._id,
        submissionId: supportingSubmissionId,
        blueprintRevisionId: blueprint._id,
        blueprintRecordRevision: blueprint.recordRevision,
        objectiveId: objective._id,
        scorePercent,
        acceptedAt,
        assessmentContractDigest: currentContract?.digest ?? null,
      })

      calibrationProof = {
        attemptId: String(latestCalAttempt._id),
        blueprintRevisionId: String(blueprint._id),
        objectiveId: String(objective._id),
        proofDigest,
        completedCalibrationItemCount: calibratedItemCount,
        scorePercent,
        serverScored,
        coversAssessmentContract,
        assisted,
        priorExposure,
        validityStatus,
        acceptedT0EvidenceCurrent,
        rubricMatchesCurrent,
        acceptedAtUtcMs: acceptedAt,
      }
    }

    const storedEstimateMinutes = objective.estimatedMinutes !== undefined
      ? Math.min(480, Math.max(15, Math.trunc(objective.estimatedMinutes)))
      : null
    const schedulingPriorityHint = masteryRecord?.schedulingPriority === 'deprioritized'
      ? 'deprioritized' as const
      : masteryRecord?.schedulingPriority === 'remediation'
        ? 'remediation' as const
        : 'normal' as const

    const workload = deriveObjectiveWorkload({
      objectiveId: String(objective._id),
      blueprintRevisionId: String(blueprint._id),
      storedEstimateMinutes,
      preferredSessionMinutes: clampedPreferred,
      asOfUtcMs,
      masteryState: masteryRecord?.state ?? 'unseen',
      schedulingPriorityHint,
      hasProvenIndependentOrRetained,
      hasStartedOrdinaryLearning: learningProgress.hasStartedOrdinaryLearning,
      completedLearningMinutesInBlueprint: learningProgress.completedLearningMinutesInBlueprint,
      hasRevokingOutcome,
      calibrationProof,
    })

    const prerequisiteIds = prerequisites
      .map(row => String(row.prerequisiteObjectiveId))
      .sort(binaryIdCompare)

    const workloadPin: ObjectiveWorkloadPinV2 = learnObjectiveSchedulePinV2Schema.parse({
      id: String(objective._id),
      order: objective.order,
      originalEstimatedMinutes: workload.originalEstimatedMinutes,
      effectiveMinutes: workload.effectiveMinutes,
      treatment: workload.treatment,
      supersededByMastery: workload.supersededByMastery,
      supportingAttemptId: workload.supportingAttemptId,
      proofDigest: workload.proofDigest,
      expiresAtUtcMs: workload.expiresAtUtcMs,
      workloadPolicyVersion: workload.policyVersion,
      prerequisiteIds,
      priority: workload.priority,
      delayedCheckDurationMinutes: workload.delayedCheckDurationMinutes,
    })

    // Earned retained review anchor comes ONLY from a verified real first Independent pass
    // (or active earned retained_check obligation), NEVER from calibration!
    let earnedRetainedReviewAnchor: DerivedRetainedReviewAnchor | null = null
    const activeRetainedObligation = retainedObligationByObjective.get(String(objective._id))
    if (activeRetainedObligation?.firstIndependentLocalDate) {
      earnedRetainedReviewAnchor = {
        independentLocalDate: activeRetainedObligation.firstIndependentLocalDate,
        durationMinutes: workload.delayedCheckDurationMinutes,
        ...(activeRetainedObligation.openAt !== undefined ? { earliestUtcMs: activeRetainedObligation.openAt } : {}),
        ...(activeRetainedObligation.closeAt !== undefined ? { latestEndUtcMs: activeRetainedObligation.closeAt } : {}),
      }
    }
    else if (
      hasProvenIndependentOrRetained
      && masteryRecord?.state === 'independent'
      && (masteryRecord.firstIndependentLocalDate !== undefined || masteryRecord.firstIndependentPassAt !== undefined)
    ) {
      const anchorDate = masteryRecord.firstIndependentLocalDate
        ?? localDateAtUtcMs(
          masteryRecord.firstIndependentPassAt!,
          masteryRecord.firstIndependentTimezone ?? timezone,
        )
      earnedRetainedReviewAnchor = {
        independentLocalDate: anchorDate,
        durationMinutes: workload.delayedCheckDurationMinutes,
      }
    }

    if (earnedRetainedReviewAnchor) {
      retainedReviews.push({
        objectiveId: String(objective._id),
        independentLocalDate: earnedRetainedReviewAnchor.independentLocalDate,
        durationMinutes: earnedRetainedReviewAnchor.durationMinutes,
        ...(earnedRetainedReviewAnchor.earliestUtcMs !== undefined ? { earliestUtcMs: earnedRetainedReviewAnchor.earliestUtcMs } : {}),
        ...(earnedRetainedReviewAnchor.latestEndUtcMs !== undefined ? { latestEndUtcMs: earnedRetainedReviewAnchor.latestEndUtcMs } : {}),
      })
    }

    const contingentDelayedObligation = !earnedRetainedReviewAnchor && !workload.supersededByMastery
      ? {
          objectiveId: String(objective._id),
          horizonDays: 7 as const,
          durationMinutes: workload.delayedCheckDurationMinutes,
        }
      : null
    if (contingentDelayedObligation) {
      contingentDelayedObligations.push(contingentDelayedObligation)
    }

    const entry: DerivedObjectiveCalibrationWorkload = {
      objective,
      prerequisiteObjectiveIds: prerequisites.map(row => row.prerequisiteObjectiveId),
      masteryRecord,
      workload,
      workloadPin,
      supportingAttemptId: workload.treatment === 'calibration_compact' && latestCalAttempt ? latestCalAttempt._id : null,
      supportingSubmissionId: workload.treatment === 'calibration_compact' ? supportingSubmissionId : null,
      supportingAcceptedAtUtcMs: workload.treatment === 'calibration_compact' ? supportingAcceptedAtUtcMs : null,
      completedLearningMinutesInBlueprint: learningProgress.completedLearningMinutesInBlueprint,
      hasStartedOrdinaryLearning: learningProgress.hasStartedOrdinaryLearning,
      hasRevokingOutcome,
      revokingAttemptId: hasRevokingOutcome ? revokingAttemptId : null,
      earnedRetainedReviewAnchor,
      contingentDelayedObligation,
      publicSummary: projectSafeWorkloadSummary({ workload, status: 'feasible' }),
    }

    derivedObjectives.push(entry)
    byObjectiveId.set(String(objective._id), entry)
    workloadPins.push(workloadPin)
  }

  retainedReviews.sort((a, b) => a.independentLocalDate.localeCompare(b.independentLocalDate) || a.objectiveId.localeCompare(b.objectiveId))
  contingentDelayedObligations.sort((a, b) => a.objectiveId.localeCompare(b.objectiveId))

  return {
    policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    learningVoidId: learningVoid._id,
    blueprintRevisionId: blueprint._id,
    blueprintRecordRevision: blueprint.recordRevision,
    asOfUtcMs,
    calibratedItemCount,
    objectives: derivedObjectives,
    byObjectiveId,
    workloadPins,
    workloadProofDigest: computeWorkloadPinsDigest(workloadPins),
    retainedReviews,
    contingentDelayedObligations,
  }
}

export function computeWorkloadPinsDigest(workloadPins: readonly ObjectiveWorkloadPinV2[]): string {
  const ordered = [...workloadPins].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  return sha256LearnDigest({
    version: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    workloadPins: ordered,
  })
}

export function buildV2SchedulingInputFromDerivation(
  derivation: BlueprintCalibrationWorkloadDerivation,
  preferences: Omit<StudyPlanSchedulingInput, 'nowUtcMs' | 'objectives' | 'retainedReviews'>,
  nowUtcMs: number,
  extraRetainedReviews: ReadonlyArray<{
    objectiveId: string
    independentLocalDate: string
    durationMinutes?: number
    earliestUtcMs?: number
    latestEndUtcMs?: number
  }> = [],
): StudyPlanSchedulingInputV2 {
  const retainedByObj = new Map<string, {
    objectiveId: string
    independentLocalDate: string
    durationMinutes: number
    earliestUtcMs?: number
    latestEndUtcMs?: number
  }>()
  for (const row of derivation.retainedReviews) {
    retainedByObj.set(row.objectiveId, { ...row })
  }
  for (const row of extraRetainedReviews) {
    const existing = retainedByObj.get(row.objectiveId)
    if (!existing) {
      const derivedObj = derivation.byObjectiveId.get(row.objectiveId)
      if (!derivedObj) continue
      retainedByObj.set(row.objectiveId, {
        objectiveId: row.objectiveId,
        independentLocalDate: row.independentLocalDate,
        durationMinutes: row.durationMinutes ?? derivedObj.workload.delayedCheckDurationMinutes,
        ...(row.earliestUtcMs !== undefined ? { earliestUtcMs: row.earliestUtcMs } : {}),
        ...(row.latestEndUtcMs !== undefined ? { latestEndUtcMs: row.latestEndUtcMs } : {}),
      })
    }
    else {
      if (row.earliestUtcMs !== undefined) {
        existing.earliestUtcMs = existing.earliestUtcMs !== undefined
          ? Math.max(existing.earliestUtcMs, row.earliestUtcMs)
          : row.earliestUtcMs
      }
      if (row.latestEndUtcMs !== undefined) {
        existing.latestEndUtcMs = existing.latestEndUtcMs !== undefined
          ? Math.min(existing.latestEndUtcMs, row.latestEndUtcMs)
          : row.latestEndUtcMs
      }
    }
  }
  const retainedReviews = [...retainedByObj.values()].sort(
    (a, b) => a.independentLocalDate.localeCompare(b.independentLocalDate) || a.objectiveId.localeCompare(b.objectiveId),
  )

  return studyPlanSchedulingInputV2Schema.parse({
    version: LEARN_V2_SCHEDULE_INPUT_V2_VERSION,
    nowUtcMs,
    timezone: preferences.timezone,
    startLocalDate: preferences.startLocalDate,
    targetLocalDate: preferences.targetLocalDate,
    sessionMinutes: preferences.sessionMinutes,
    minRestMinutes: preferences.minRestMinutes,
    availability: preferences.availability,
    blackoutDates: preferences.blackoutDates,
    reviewIntervalsDays: preferences.reviewIntervalsDays,
    objectives: derivation.workloadPins,
    retainedReviews,
    contingentDelayedObligations: derivation.contingentDelayedObligations,
  })
}

export function validatePinnedCompactWorkloadAgainstLive(
  pinned: Pick<ObjectiveWorkloadPinV2, 'id' | 'treatment' | 'effectiveMinutes' | 'supportingAttemptId' | 'proofDigest' | 'expiresAtUtcMs' | 'priority'>,
  live: DerivedObjectiveCalibrationWorkload | undefined,
  options: {
    asOfUtcMs: number
    plannedStartUtcMs?: number
  },
): { valid: true } | { valid: false, reasonCodes: LearnCompactWorkloadBlockReason[] } {
  if (!live) {
    return { valid: false, reasonCodes: ['calibration_scope_mismatch'] }
  }
  if (pinned.effectiveMinutes === 0 && !live.workload.supersededByMastery) {
    return { valid: false, reasonCodes: ['compact_workload_not_qualified'] }
  }
  if (
    live.hasRevokingOutcome
    && (pinned.priority !== 'prerequisite_remediation' || pinned.effectiveMinutes < live.workload.effectiveMinutes)
  ) {
    return { valid: false, reasonCodes: ['calibration_credit_revoked_restored'] }
  }
  if (pinned.treatment !== 'calibration_compact') {
    return { valid: true }
  }

  const reasons: string[] = []
  if (live.hasRevokingOutcome) {
    reasons.push('calibration_credit_revoked_restored')
  }
  if (live.workload.treatment !== 'calibration_compact') {
    reasons.push(...live.workload.reasonCodes)
  }
  if (pinned.effectiveMinutes !== LEARN_V2_CALIBRATION_COMPACT_MINUTES) {
    reasons.push('compact_workload_not_qualified')
  }
  if (pinned.expiresAtUtcMs === null) {
    reasons.push('calibration_proof_missing')
  }
  else {
    if (options.asOfUtcMs >= pinned.expiresAtUtcMs) {
      reasons.push('calibration_credit_expired')
    }
    if (options.plannedStartUtcMs !== undefined && options.plannedStartUtcMs >= pinned.expiresAtUtcMs) {
      reasons.push('calibration_credit_expired')
    }
  }
  if (live.workload.expiresAtUtcMs !== null && pinned.expiresAtUtcMs !== null && live.workload.expiresAtUtcMs !== pinned.expiresAtUtcMs) {
    reasons.push('calibration_proof_mismatch')
  }
  if (!pinned.supportingAttemptId || !live.workload.supportingAttemptId) {
    reasons.push('calibration_proof_missing')
  }
  else if (pinned.supportingAttemptId !== live.workload.supportingAttemptId) {
    reasons.push('calibration_proof_mismatch')
  }
  if (!pinned.proofDigest || !live.workload.proofDigest) {
    reasons.push('calibration_proof_missing')
  }
  else if (pinned.proofDigest !== live.workload.proofDigest) {
    reasons.push('calibration_proof_mismatch')
  }

  if (reasons.length > 0) {
    return { valid: false, reasonCodes: toCompactBlockReasons(reasons) }
  }
  return { valid: true }
}

/**
 * Shared authoritative revalidation seam for preview acceptance, startStudySession,
 * Canvas attachReadySession, and generation dispatch/commit.
 */
export async function assertCalibrationWorkloadCurrent(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprint: Doc<'learnBlueprintRevisions'>
    objectiveId: Id<'learnObjectives'>
    preferredSessionMinutes: number
    timezone: string
    asOfUtcMs: number
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
    pinnedSession?: Pick<
      Doc<'studySessions'>,
      '_id' | 'status' | 'placementKind' | 'scheduledStartAt' | 'scheduledEndAt' | 'effectiveDurationMinutes' | 'originalEstimatedMinutes' | 'workloadTreatment' | 'workloadProofAttemptId' | 'workloadExpiresAt'
    >
    pinnedWorkloadPin?: ObjectiveWorkloadPinV2
    checkScheduledStartExpiry?: boolean
  },
): Promise<CalibrationWorkloadCurrentResult> {
  const derivation = await deriveCalibrationWorkloadForOwner(ctx, userId, {
    learningVoid: args.learningVoid,
    blueprint: args.blueprint,
    preferredSessionMinutes: args.preferredSessionMinutes,
    timezone: args.timezone,
    asOfUtcMs: args.asOfUtcMs,
    expectedTeachingExecutionRef: args.expectedTeachingExecutionRef,
    excludeStudySessionId: args.pinnedSession?._id,
  })
  const live = derivation.byObjectiveId.get(String(args.objectiveId))
  if (!live) {
    const fallbackWorkload = deriveObjectiveWorkload({
      objectiveId: String(args.objectiveId),
      blueprintRevisionId: String(args.blueprint._id),
      storedEstimateMinutes: null,
      preferredSessionMinutes: Math.min(60, Math.max(15, Math.trunc(args.preferredSessionMinutes))),
      asOfUtcMs: args.asOfUtcMs,
      masteryState: 'unseen',
      calibrationProof: null,
    })
    return {
      status: 'invalid',
      code: 'compact_workload_invalid',
      objectiveId: args.objectiveId,
      reasonCodes: ['calibration_scope_mismatch'],
      revokingAttemptId: null,
      workload: fallbackWorkload,
    }
  }

  const liveRemediationBasisAttemptId = live.revokingAttemptId
    ?? live.masteryRecord?.remediationAttemptId
    ?? live.masteryRecord?.remedialCause?.attemptId
    ?? null

  if (args.pinnedWorkloadPin) {
    const pinCheck = validatePinnedCompactWorkloadAgainstLive(args.pinnedWorkloadPin, live, {
      asOfUtcMs: args.asOfUtcMs,
      plannedStartUtcMs: args.pinnedSession?.scheduledStartAt,
    })
    if (!pinCheck.valid) {
      return {
        status: 'invalid',
        code: 'compact_workload_invalid',
        objectiveId: args.objectiveId,
        reasonCodes: pinCheck.reasonCodes,
        revokingAttemptId: liveRemediationBasisAttemptId,
        workload: live.workload,
      }
    }
  }

  if (args.pinnedSession) {
    const sess = args.pinnedSession
    const claimsCompact = sess.workloadTreatment === 'calibration_compact'
      || sess.workloadProofAttemptId !== undefined
      || sess.workloadExpiresAt !== undefined
    if (claimsCompact) {
      const reasons: string[] = []
      if (sess.placementKind !== undefined && sess.placementKind !== 'learning') {
        reasons.push('compact_workload_not_qualified')
      }
      if (sess.workloadTreatment !== 'calibration_compact') {
        reasons.push('compact_workload_not_qualified')
      }
      if (live.hasRevokingOutcome) {
        reasons.push('calibration_credit_revoked_restored')
      }
      if (live.workload.treatment !== 'calibration_compact') {
        reasons.push(...live.workload.reasonCodes)
      }
      const effectiveDur = sess.effectiveDurationMinutes
        ?? (sess.scheduledEndAt !== undefined
          ? Math.round((sess.scheduledEndAt - sess.scheduledStartAt) / 60_000)
          : null)
      if (effectiveDur !== LEARN_V2_CALIBRATION_COMPACT_MINUTES) {
        reasons.push('compact_workload_not_qualified')
      }
      if (sess.workloadExpiresAt === undefined) {
        reasons.push('calibration_proof_missing')
      }
      else {
        if (args.asOfUtcMs >= sess.workloadExpiresAt) {
          reasons.push('calibration_credit_expired')
        }
        if ((args.checkScheduledStartExpiry ?? true) && sess.scheduledStartAt >= sess.workloadExpiresAt) {
          reasons.push('calibration_credit_expired')
        }
        if (live.workload.expiresAtUtcMs !== null && sess.workloadExpiresAt !== live.workload.expiresAtUtcMs) {
          reasons.push('calibration_proof_mismatch')
        }
      }
      if (sess.workloadProofAttemptId === undefined) {
        reasons.push('calibration_proof_missing')
      }
      else if (live.supportingAttemptId === null || sess.workloadProofAttemptId !== live.supportingAttemptId) {
        reasons.push('calibration_proof_mismatch')
      }
      if (reasons.length > 0) {
        return {
          status: 'invalid',
          code: 'compact_workload_invalid',
          objectiveId: args.objectiveId,
          reasonCodes: toCompactBlockReasons(reasons),
          revokingAttemptId: liveRemediationBasisAttemptId,
          workload: live.workload,
        }
      }
    }
  }

  const scheduledDuration = args.pinnedSession?.scheduledEndAt !== undefined
    && args.pinnedSession.scheduledEndAt > args.pinnedSession.scheduledStartAt
    ? Math.max(15, Math.round((args.pinnedSession.scheduledEndAt - args.pinnedSession.scheduledStartAt) / 60_000))
    : null
  const sessionPinnedStandard = args.pinnedSession !== undefined
    && args.pinnedSession.workloadTreatment !== 'calibration_compact'
  const effectiveTreatment: LearnWorkloadTreatment = sessionPinnedStandard
    ? 'standard'
    : live.workload.treatment

  const effectiveDurationMinutes = effectiveTreatment === 'calibration_compact'
    ? LEARN_V2_CALIBRATION_COMPACT_MINUTES
    : (args.pinnedSession?.effectiveDurationMinutes
      ?? scheduledDuration
      ?? Math.max(15, live.workload.originalEstimatedMinutes))

  return {
    status: 'current',
    objectiveId: args.objectiveId,
    treatment: effectiveTreatment,
    effectiveDurationMinutes,
    originalEstimatedMinutes: live.workload.originalEstimatedMinutes,
    supportingAttemptId: effectiveTreatment === 'calibration_compact' ? live.supportingAttemptId : null,
    proofDigest: effectiveTreatment === 'calibration_compact' ? live.workload.proofDigest : null,
    expiresAtUtcMs: effectiveTreatment === 'calibration_compact' ? live.workload.expiresAtUtcMs : null,
    revokingAttemptId: liveRemediationBasisAttemptId,
    workload: live.workload,
  }
}

/**
 * Authoritative D5 + D11 consumer seam providing effective duration, treatment,
 * proof pins, teaching purpose, follow-up reason, and live validity for a Study Session.
 */
export async function resolveAuthoritativeSessionWorkloadForOwner(
  ctx: DatabaseCtx,
  userId: string,
  args: {
    learningVoid: Doc<'learningVoids'>
    blueprintRevision: Doc<'learnBlueprintRevisions'>
    studyPlanRevision: Doc<'studyPlanRevisions'>
    studySession: Doc<'studySessions'>
    primaryObjective: Doc<'learnObjectives'>
    asOfUtcMs: number
    expectedTeachingExecutionRef?: LearnTeachingExecutionRef
  },
): Promise<AuthoritativeSessionWorkloadContract> {
  const { studySession, primaryObjective, blueprintRevision, studyPlanRevision, learningVoid } = args
  const preferredSessionMinutes = Math.min(60, Math.max(15, blueprintRevision.sessionMinutes ?? 30))
  const timezone = studySession.timezone ?? studyPlanRevision.timezone ?? 'UTC'
  const originalEstimatedMinutes = Math.max(
    15,
    Math.min(480, Math.trunc(studySession.originalEstimatedMinutes ?? primaryObjective.estimatedMinutes ?? preferredSessionMinutes)),
  )

  const check = await assertCalibrationWorkloadCurrent(ctx, userId, {
    learningVoid,
    blueprint: blueprintRevision,
    objectiveId: primaryObjective._id,
    preferredSessionMinutes,
    timezone,
    asOfUtcMs: args.asOfUtcMs,
    expectedTeachingExecutionRef: args.expectedTeachingExecutionRef,
    pinnedSession: studySession,
  })

  const scheduledDuration = studySession.scheduledEndAt !== undefined && studySession.scheduledEndAt > studySession.scheduledStartAt
    ? Math.max(15, Math.round((studySession.scheduledEndAt - studySession.scheduledStartAt) / 60_000))
    : null
  const isReview = studySession.placementKind === 'review' || studySession.placementKind === 'retained_review'
  const treatment: LearnWorkloadTreatment = !isReview && check.status === 'current' && check.treatment === 'calibration_compact'
    ? 'calibration_compact'
    : 'standard'

  const effectiveDurationMinutes = studySession.placementKind === 'retained_review'
    ? (studySession.effectiveDurationMinutes ?? scheduledDuration ?? deriveDelayedCheckBudgetMinutes(primaryObjective.estimatedMinutes))
    : studySession.placementKind === 'review'
      ? (studySession.effectiveDurationMinutes ?? scheduledDuration ?? 15)
      : treatment === 'calibration_compact'
        ? LEARN_V2_CALIBRATION_COMPACT_MINUTES
        : (studySession.effectiveDurationMinutes ?? scheduledDuration ?? Math.min(60, originalEstimatedMinutes))

  const resolvedBasisAttemptId = studySession.basisAttemptId ?? check.revokingAttemptId ?? null
  const wantsRemediation = studySession.teachingPurpose === 'remediation'
    || (!isReview && (
      studySession.schedulingPriority === 'prerequisite_remediation'
      || check.workload.priority === 'prerequisite_remediation'
    ))
  const canRemediate = wantsRemediation && resolvedBasisAttemptId !== null
  const teachingPurpose: LearnV2TeachingPurpose = canRemediate
    ? 'remediation'
    : isReview
      ? (studySession.teachingPurpose && studySession.teachingPurpose !== 'remediation'
          ? studySession.teachingPurpose
          : 'review')
      : (studySession.teachingPurpose && studySession.teachingPurpose !== 'remediation'
          ? studySession.teachingPurpose
          : 'first_lesson')
  const followUpReason: LearnV2FollowUpReason = teachingPurpose === 'remediation'
    ? (studySession.followUpReason ?? 'scored_remediation')
    : teachingPurpose === 'review'
      ? (studySession.followUpReason && studySession.followUpReason !== 'scored_remediation' && studySession.followUpReason !== 'prerequisite_remediation'
          ? studySession.followUpReason
          : 'scheduled_review')
      : (studySession.followUpReason && studySession.followUpReason !== 'scored_remediation' && studySession.followUpReason !== 'prerequisite_remediation'
          ? studySession.followUpReason
          : teachingPurpose === 'continuing_lesson'
            ? 'continuation'
            : 'initial_sequence')

  return {
    policyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    studySessionId: studySession._id,
    studyPlanRevisionId: studyPlanRevision._id,
    blueprintRevisionId: blueprintRevision._id,
    primaryObjectiveId: primaryObjective._id,
    treatment,
    effectiveDurationMinutes,
    originalEstimatedMinutes,
    supportingAttemptId: check.status === 'current' && treatment === 'calibration_compact' ? check.supportingAttemptId : null,
    proofDigest: check.status === 'current' && treatment === 'calibration_compact' ? check.proofDigest : null,
    expiresAtUtcMs: check.status === 'current' && treatment === 'calibration_compact' ? check.expiresAtUtcMs : null,
    teachingPurpose,
    followUpReason,
    basisAttemptId: teachingPurpose === 'remediation' ? resolvedBasisAttemptId : (studySession.basisAttemptId ?? null),
    validAtAsOf: check.status === 'current',
    blockReasonCodes: check.status === 'invalid' ? check.reasonCodes : [],
  }
}

/**
 * Pure single queue-intent / final-generation binding seam shared between
 * plan job queueing (learnV2Plans.ts) and final Learner Brief / generation dispatch (D8/D11).
 */
export function buildSessionGenerationQueueBinding(
  input: SessionGenerationQueueBindingInput,
): SessionGenerationQueueBinding {
  if (input.purpose === 'remediation' && input.workloadTreatment === 'calibration_compact') {
    throw new Error('Remediation purpose cannot bind to calibration_compact workload')
  }
  const basisAttemptId = input.basisAttemptId ?? null
  if (input.purpose === 'remediation' && basisAttemptId === null) {
    throw new Error('Remediation purpose requires a non-null basisAttemptId')
  }
  const originatingThreadId = input.originatingThreadId ?? null
  const workloadProofAttemptId = input.workloadTreatment === 'calibration_compact'
    ? (input.workloadProofAttemptId ?? null)
    : null
  const workloadProofDigest = input.workloadTreatment === 'calibration_compact'
    ? (input.workloadProofDigest ?? null)
    : null
  const workloadExpiresAt = input.workloadTreatment === 'calibration_compact'
    ? (input.workloadExpiresAt ?? null)
    : null

  const commandIntentDigest = computeGenerationCommandIntentDigest({
    studySessionId: input.studySessionId,
    blueprintRevisionId: input.blueprintRevisionId,
    studyPlanRevisionId: input.studyPlanRevisionId,
    primaryObjectiveId: input.primaryObjectiveId,
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    basisAttemptId,
    originatingThreadId,
  })

  const workloadBindingDigest = sha256LearnDigest({
    workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    workloadTreatment: input.workloadTreatment,
    effectiveDurationMinutes: input.effectiveDurationMinutes,
    originalEstimatedMinutes: input.originalEstimatedMinutes,
    workloadProofAttemptId: workloadProofAttemptId ? String(workloadProofAttemptId) : null,
    workloadProofDigest,
    workloadExpiresAt,
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    basisAttemptId: basisAttemptId ? String(basisAttemptId) : null,
  })

  const queueInputDigest = sha256LearnDigest({
    planRevisionId: String(input.studyPlanRevisionId),
    sessionId: String(input.studySessionId),
    sessionRevision: input.sessionRevision,
    objectiveId: String(input.primaryObjectiveId),
    sourceIds: [...input.sourceSnapshotIds].map(String).sort(),
    commandIntentDigest,
    workloadBindingDigest,
  })

  return {
    workloadPolicyVersion: LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
    commandIntentDigest,
    workloadBindingDigest,
    queueInputDigest,
    purpose: input.purpose,
    followUpReason: input.followUpReason,
    workloadTreatment: input.workloadTreatment,
    effectiveDurationMinutes: input.effectiveDurationMinutes,
    originalEstimatedMinutes: input.originalEstimatedMinutes,
    workloadProofAttemptId,
    workloadProofDigest,
    workloadExpiresAt,
    basisAttemptId,
  }
}

export function verifySessionGenerationQueueBinding(
  queued: Pick<
    SessionGenerationQueueBinding,
    'commandIntentDigest' | 'workloadTreatment' | 'effectiveDurationMinutes' | 'workloadProofAttemptId' | 'workloadExpiresAt' | 'purpose' | 'followUpReason' | 'basisAttemptId'
  >,
  finalIntent: {
    commandIntentDigest: string
    workloadTreatment: LearnWorkloadTreatment
    effectiveDurationMinutes: number
    workloadProofAttemptId: Id<'masteryAttempts'> | null
    workloadExpiresAt: number | null
    purpose: LearnV2TeachingPurpose
    followUpReason: LearnV2FollowUpReason
    basisAttemptId: Id<'masteryAttempts'> | null
    asOfUtcMs: number
  },
): { valid: true } | { valid: false, reasonCodes: string[] } {
  const reasons: string[] = []
  if (queued.commandIntentDigest !== finalIntent.commandIntentDigest) reasons.push('command_intent_mismatch')
  if (queued.purpose !== finalIntent.purpose) reasons.push('teaching_purpose_mismatch')
  if (queued.followUpReason !== finalIntent.followUpReason) reasons.push('follow_up_reason_mismatch')
  if (queued.basisAttemptId !== finalIntent.basisAttemptId) reasons.push('basis_attempt_mismatch')
  if (queued.workloadTreatment !== finalIntent.workloadTreatment) reasons.push('workload_treatment_mismatch')
  if (queued.effectiveDurationMinutes !== finalIntent.effectiveDurationMinutes) reasons.push('effective_duration_mismatch')
  if (queued.workloadTreatment === 'calibration_compact' || finalIntent.workloadTreatment === 'calibration_compact') {
    if (queued.workloadProofAttemptId !== finalIntent.workloadProofAttemptId || finalIntent.workloadProofAttemptId === null) {
      reasons.push('calibration_proof_mismatch')
    }
    if (queued.workloadExpiresAt !== finalIntent.workloadExpiresAt || finalIntent.workloadExpiresAt === null) {
      reasons.push('calibration_proof_mismatch')
    }
    else if (finalIntent.asOfUtcMs >= finalIntent.workloadExpiresAt) {
      reasons.push('calibration_credit_expired')
    }
  }
  return reasons.length === 0 ? { valid: true } : { valid: false, reasonCodes: [...new Set(reasons)].sort() }
}

/**
 * Safely parses stored scheduling preferences from either a v1 or v2 inputSnapshot.
 */
export function readStoredPlanSchedulingPreferences(
  inputSnapshot: string | undefined,
): StoredPlanSchedulingPreferences | null {
  if (!inputSnapshot) return null
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(inputSnapshot)
  }
  catch {
    return null
  }
  if (!parsedJson || typeof parsedJson !== 'object') return null
  const record = parsedJson as Record<string, unknown>

  if (record.version === LEARN_V2_SCHEDULE_INPUT_V2_VERSION) {
    const parsedV2 = studyPlanSchedulingInputV2Schema.safeParse(parsedJson)
    if (!parsedV2.success) return null
    const data = parsedV2.data
    const previousWorkloadPinsByObjectiveId = new Map<string, ObjectiveWorkloadPinV2>()
    for (const pin of data.objectives) {
      previousWorkloadPinsByObjectiveId.set(pin.id, pin)
    }
    return {
      version: 'v2',
      preferences: {
        version: 'learn-v2.schedule-input.v1',
        timezone: data.timezone,
        startLocalDate: data.startLocalDate,
        targetLocalDate: data.targetLocalDate,
        sessionMinutes: data.sessionMinutes,
        minRestMinutes: data.minRestMinutes,
        availability: data.availability,
        blackoutDates: data.blackoutDates,
        reviewIntervalsDays: data.reviewIntervalsDays,
      },
      previousWorkloadPinsByObjectiveId,
      rawV2: data,
    }
  }

  const parsedV1 = readReflowSchedulingSnapshot(inputSnapshot)
  if (!parsedV1) return null
  return {
    version: 'v1',
    preferences: {
      version: 'learn-v2.schedule-input.v1',
      timezone: parsedV1.timezone,
      startLocalDate: parsedV1.startLocalDate,
      targetLocalDate: parsedV1.targetLocalDate,
      sessionMinutes: parsedV1.sessionMinutes,
      minRestMinutes: parsedV1.minRestMinutes,
      availability: parsedV1.availability,
      blackoutDates: parsedV1.blackoutDates,
      reviewIntervalsDays: parsedV1.reviewIntervalsDays,
    },
    previousWorkloadPinsByObjectiveId: new Map(),
    rawV1: parsedV1,
  }
}

const storedV2ScheduleResultSchema = z.object({
  version: z.literal(LEARN_V2_SCHEDULER_V2_VERSION),
  status: z.enum(['feasible', 'infeasible']),
  timezone: z.string(),
  placements: z.array(z.object({
    id: z.string(),
    kind: z.enum(['learning', 'review', 'retained_review', 'contingent_delayed_reservation']),
    obligationKind: z.enum(['learning', 'review', 'earned_retained_review', 'contingent_delayed_reservation']),
    grantsEligibility: z.boolean(),
    objectiveId: z.string(),
    startUtcMs: z.number(),
    endUtcMs: z.number(),
    localDate: z.string(),
    offsetMinutes: z.number(),
    priority: z.enum(['overdue_retained_review', 'prerequisite_remediation', 'due_review', 'new_learning', 'optional_enrichment']),
    adjustment: z.enum(['dst_gap_forward', 'dst_repeat_earlier_offset']).optional(),
    workloadTreatment: z.enum(['standard', 'calibration_compact']).optional(),
    originalEstimatedMinutes: z.number().optional(),
    effectiveMinutes: z.number().optional(),
    workloadExpiresAtUtcMs: z.number().nullable().optional(),
  })),
  bufferBlocks: z.array(z.object({
    localDate: z.string(),
    startUtcMs: z.number(),
    endUtcMs: z.number(),
    offsetMinutes: z.number(),
  })),
  earliestCompletionLocalDate: z.string().nullable(),
  capacity: z.object({
    requiredMinutes: z.number(),
    totalAvailableMinutes: z.number(),
    usableMinutesAfterBuffer: z.number(),
    reservedBufferMinutes: z.number(),
    unallocatedMinutes: z.number(),
  }),
  workloadPins: z.array(learnObjectiveSchedulePinV2Schema),
  droppedExpiredCompactObjectiveIds: z.array(z.string()),
  reconciledContingentObjectiveIds: z.array(z.string()),
  reasonCodes: z.array(z.string()),
  alternatives: z.array(z.discriminatedUnion('code', [
    z.object({ code: z.literal('extend_deadline'), earliestCompletionLocalDate: z.string() }),
    z.object({ code: z.literal('add_availability'), additionalMinutes: z.number(), weekday: z.number(), windowStart: z.string(), minutesPerOccurrence: z.number() }),
    z.object({ code: z.literal('shorten_sessions_increase_cadence'), sessionMinutes: z.number() }),
    z.object({ code: z.literal('reduce_depth'), minutesToRemove: z.number() }),
    z.object({ code: z.literal('remove_lower_priority_objectives'), objectiveIds: z.array(z.string()) }),
  ])),
})

export function parseStoredV2ScheduleResult(resultSnapshot: string | undefined): StudyPlanScheduleResultV2 | null {
  if (!resultSnapshot) return null
  try {
    const parsed = storedV2ScheduleResultSchema.safeParse(JSON.parse(resultSnapshot))
    return parsed.success ? parsed.data : null
  }
  catch {
    return null
  }
}

/**
 * Safe learner-facing projection of v2 plan snapshots that strips internal proof digests
 * and attempt identifiers while preserving safe effective durations, placements, and capacity.
 */
export function projectSafeV2PlanSnapshot(
  value: string | undefined,
  kind: 'input' | 'result',
): string | undefined {
  if (!value) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  }
  catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined

  if (kind === 'input') {
    const v2 = studyPlanSchedulingInputV2Schema.safeParse(parsed)
    if (!v2.success) return undefined
    const safeInput = {
      ...v2.data,
      objectives: v2.data.objectives.map(pin => ({
        id: pin.id,
        order: pin.order,
        originalEstimatedMinutes: pin.originalEstimatedMinutes,
        effectiveMinutes: pin.effectiveMinutes,
        treatment: pin.treatment,
        supersededByMastery: pin.supersededByMastery,
        expiresAtUtcMs: pin.expiresAtUtcMs,
        workloadPolicyVersion: pin.workloadPolicyVersion,
        prerequisiteIds: pin.prerequisiteIds,
        priority: pin.priority,
        ...(pin.delayedCheckDurationMinutes !== undefined ? { delayedCheckDurationMinutes: pin.delayedCheckDurationMinutes } : {}),
      })),
    }
    return JSON.stringify(safeInput)
  }

  const v2Result = storedV2ScheduleResultSchema.safeParse(parsed)
  if (v2Result.success) {
    const safeResult = {
      ...v2Result.data,
      workloadPins: v2Result.data.workloadPins.map(pin => ({
        id: pin.id,
        order: pin.order,
        originalEstimatedMinutes: pin.originalEstimatedMinutes,
        effectiveMinutes: pin.effectiveMinutes,
        treatment: pin.treatment,
        supersededByMastery: pin.supersededByMastery,
        expiresAtUtcMs: pin.expiresAtUtcMs,
        workloadPolicyVersion: pin.workloadPolicyVersion,
        prerequisiteIds: pin.prerequisiteIds,
        priority: pin.priority,
        ...(pin.delayedCheckDurationMinutes !== undefined ? { delayedCheckDurationMinutes: pin.delayedCheckDurationMinutes } : {}),
      })),
    }
    return JSON.stringify(safeResult)
  }

  const record = parsed as Record<string, unknown>
  if (record.version === 'learn-v2.session-reflow.v2' && record.status === 'feasible' && record.schedule) {
    const inner = storedV2ScheduleResultSchema.safeParse(record.schedule)
    if (!inner.success) return undefined
    const safePins = inner.data.workloadPins.map(pin => ({
      id: pin.id,
      order: pin.order,
      originalEstimatedMinutes: pin.originalEstimatedMinutes,
      effectiveMinutes: pin.effectiveMinutes,
      treatment: pin.treatment,
      supersededByMastery: pin.supersededByMastery,
      expiresAtUtcMs: pin.expiresAtUtcMs,
      workloadPolicyVersion: pin.workloadPolicyVersion,
      prerequisiteIds: pin.prerequisiteIds,
      priority: pin.priority,
      ...(pin.delayedCheckDurationMinutes !== undefined ? { delayedCheckDurationMinutes: pin.delayedCheckDurationMinutes } : {}),
    }))
    return JSON.stringify({
      version: record.version,
      status: record.status,
      schedule: { ...inner.data, workloadPins: safePins },
      retiredSessionIds: Array.isArray(record.retiredSessionIds) ? record.retiredSessionIds : [],
      preservedCompletedSessionIds: Array.isArray(record.preservedCompletedSessionIds) ? record.preservedCompletedSessionIds : [],
      retainedUnaffectedSessionIds: Array.isArray(record.retainedUnaffectedSessionIds) ? record.retainedUnaffectedSessionIds : [],
      workloadPins: safePins,
    })
  }

  return undefined
}

export function isV2CalibratedPlanRevision(
  plan: Pick<Doc<'studyPlanRevisions'>, 'schedulerVersion' | 'workloadPolicyVersion'>,
): boolean {
  return plan.schedulerVersion === LEARN_V2_SCHEDULER_V2_VERSION
    || plan.workloadPolicyVersion === LEARN_V2_CALIBRATION_WORKLOAD_VERSION
}

export function isMaterializableSessionPlacement(
  placement: StudyPlacementV2,
): placement is StudyPlacementV2 & { kind: 'learning' | 'review' | 'retained_review' } {
  return placement.kind === 'learning'
    || placement.kind === 'review'
    || placement.kind === 'retained_review'
}

export function didObjectiveWorkloadPinChange(
  previousPin: ObjectiveWorkloadPinV2 | undefined,
  nextPin: ObjectiveWorkloadPinV2,
): boolean {
  if (!previousPin) return false
  return previousPin.effectiveMinutes !== nextPin.effectiveMinutes
    || previousPin.treatment !== nextPin.treatment
    || previousPin.priority !== nextPin.priority
    || previousPin.supersededByMastery !== nextPin.supersededByMastery
    || previousPin.expiresAtUtcMs !== nextPin.expiresAtUtcMs
    || previousPin.supportingAttemptId !== nextPin.supportingAttemptId
    || previousPin.proofDigest !== nextPin.proofDigest
}

/**
 * Creates a FollowUpWorkloadCapacityHook backed by v2 IANA timezone, DST, blackout,
 * 15% buffer, and min-rest rules without mutating mastery hot files.
 */
export function createCalibratedFollowUpCapacityHook(): FollowUpWorkloadCapacityHook {
  return async (
    ctx: MutationCtx,
    request: FollowUpPlacementCapacityRequest,
  ): Promise<FollowUpPlacementCapacityDecision> => {
    if (request.plan.feasibility === 'infeasible') {
      return { feasible: false, reasonCodes: ['plan_infeasible'] }
    }
    if (request.kind === 'retained_review') {
      const dedicated = await readLearnDedicatedCheckCapacity(ctx, request.userId, request.plan, request.plan)
      if (dedicated !== 'available') {
        return { feasible: false, reasonCodes: ['retained_review_capacity_unmet'] }
      }
    }

    const stored = readStoredPlanSchedulingPreferences(request.plan.inputSnapshot)
    if (!stored) {
      return { feasible: false, reasonCodes: ['scheduling_preferences_unavailable'] }
    }

    const activeSessions = await ctx.db.query('studySessions')
      .withIndex('by_userId_and_studyPlanRevisionId_and_scheduledStartAt', q =>
        q.eq('userId', request.userId).eq('studyPlanRevisionId', request.plan._id))
      .take(MAX_OCCUPIED_SESSIONS_SCAN + 1)
    if (activeSessions.length > MAX_OCCUPIED_SESSIONS_SCAN) {
      return { feasible: false, reasonCodes: ['session_capacity_scan_overflow'] }
    }

    const occupiedIntervals: OccupiedIntervalV2[] = []
    for (const raw of activeSessions) {
      const sess = await readLearnSessionFromOriginal(ctx, raw)
      if (!sess || sess.userId !== request.userId) continue
      if (sess.status === 'cancelled' || sess.status === 'completed' || sess.status === 'missed') continue
      const endMs = sess.scheduledEndAt ?? (sess.scheduledStartAt + (sess.effectiveDurationMinutes ?? 30) * 60_000)
      if (endMs <= request.now) continue
      occupiedIntervals.push({
        id: String(sess._id),
        startUtcMs: sess.scheduledStartAt,
        endUtcMs: endMs,
      })
    }
    for (const [index, extra] of (request.additionalOccupied ?? []).entries()) {
      occupiedIntervals.push({
        id: `additional:${index}`,
        startUtcMs: extra.start,
        endUtcMs: extra.end,
      })
    }

    const startLocalDate = request.earliestLocalDate >= stored.preferences.startLocalDate
      ? request.earliestLocalDate
      : stored.preferences.startLocalDate
    if (stored.preferences.targetLocalDate !== null && startLocalDate > stored.preferences.targetLocalDate) {
      return { feasible: false, reasonCodes: ['deadline_exceeded'] }
    }

    const placed = findNextAvailableWindowV2({
      preferences: {
        ...stored.preferences,
        timezone: request.timezone || stored.preferences.timezone,
        startLocalDate,
      },
      nowUtcMs: request.now,
      earliestLocalDate: request.earliestLocalDate,
      earliestUtcMs: Math.max(request.now, request.earliestStartAt),
      durationMinutes: request.durationMinutes,
      occupiedIntervals,
    })

    if (!placed.feasible) {
      return { feasible: false, reasonCodes: placed.reasonCodes }
    }
    return {
      feasible: true,
      startUtcMs: placed.startUtcMs,
      endUtcMs: placed.endUtcMs,
      durationMinutes: request.durationMinutes,
      reasonCodes: ['capacity_available', 'buffer_reserved'],
    }
  }
}

export {
  LEARN_V2_CALIBRATION_COMPACT_MINUTES,
  LEARN_V2_CALIBRATION_CREDIT_TTL_MS,
  LEARN_V2_CALIBRATION_WORKLOAD_VERSION,
  LEARN_V2_SCHEDULER_V2_VERSION,
  LEARN_V2_SCHEDULER_VERSION,
  deriveDelayedCheckBudgetMinutes,
}
