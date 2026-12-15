import { v } from 'convex/values'
import {
  isLearnM2ExpandingMapsEnabled,
  LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
  LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
} from '../shared/learn-m2-capabilities'
import { isLearnM3BillingEnabled } from '../shared/learn-m3-billing-capabilities'
import { assertSubjectEnrollmentQuotaInTx } from './learnM3Billing'
import {
  buildMaintenanceCadenceProposal,
  buildNextLevelSeedSpec,
  evaluateMissionCompletionReadiness,
  LEARN_M2_EXPANDING_MAPS_VERSION,
  M2_EXPANDING_MAPS_LIMITS,
  m2CarriedPrerequisiteSummaryValidator,
  m2ExpandingMapsDisabledValidator,
  m2InheritedMappingSummaryValidator,
  m2MaintenanceCadenceProposalValidator,
  m2NextLevelSeedSpecValidator,
  m2ParentPostAdvanceLifecycleValidator,
  m2ProgressionDepthValidator,
  m2ProgressionProfileDtoValidator,
  m2ProgressionStatusValidator,
  m2ReadinessSummaryValidator,
  m2SkippedCapabilitiesCountValidator,
  m2VerifiedCapabilitySummaryValidator,
  normalizeExpandingMapsIdempotencyKey,
  normalizeProgressionLevel,
  resolveCurrentProgressionDepth,
  sanitizeExpandingMapsText,
  validateMaintenanceCadenceDays,
  type M2CapabilityReadinessInput,
  type M2CarriedPrerequisiteSummary,
  type M2ExactApprovedConceptMappingInput,
  type M2ExcludedMappingReason,
  type M2MaintenanceClockInput,
  type M2ProgressionDepth,
  type M2ProgressionStatus,
} from '../shared/learn-m2-expanding-maps'
import { LEARN_CONCEPT_IDENTITY_LIMITS } from '../shared/learn-concept-identity'
import {
  M2_DEFAULT_ACTIVE_WEEKLY_MINUTES,
  M2_MAX_WEEKLY_MINUTES_CAP,
  M2_MIN_BLOCK_MINUTES,
  m2SubjectLifecycleValidator,
  type M2SubjectLifecycle,
} from '../shared/learn-m2-timetable'
import { LearnAccessError, LearnInputValidationError } from '../shared/learn-v2-errors'
import { sha256LearnDigest, sha256LearnHex } from '../shared/learn-v2-learner-brief'
import type { Doc, Id } from './_generated/dataModel'
import { getLiveFolder } from './lib/folderAncestry'
import {
  buildConceptTargetKey,
  inheritApprovedConceptMappingInTx,
  resolveApprovedConceptMappingInTx as resolveCanonicalExactConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { computeObjectiveSubjectDigest } from './lib/learnConceptLineage'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { computeClockRetrievabilityAt } from './lib/learnReviewClock'
import { requireLearnV2MutationAccess, requireLearnV2QueryAccess } from './lib/learnV2Access'
import { assertStoredOrdinaryScope, hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { mutation, query, type MutationCtx, type QueryCtx } from './lib/pilotSpaceFunctions'

const MAX_OBJECTIVES_SCAN = 128
const MAX_MAPPINGS_PER_OBJECTIVE = 32
const MAX_OBJECTIVE_SOURCES_SCAN = 16
const MAX_LADDER_DEPS_SCAN = 64
const MAX_CONCEPT_DEPS_SCAN = 64
const MAX_OPEN_DISPUTES_SCAN = 32
const MAX_SUBMISSION_LINKS_SCAN = 16
const MAX_V1_ATTEMPTS_SCAN = 64
const MAX_PINNED_ATTEMPT_SNAPSHOTS = 64
const MAX_LADDER_BASIS_ATTEMPTS_SCAN = 16
const V1_MASTERY_PASSING_SCORE_PERCENT = 80
const INTERNAL_SHA256_RE = /\bsha256:[0-9a-f]{64}\b/iu
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}]/u

type ReadCtx = QueryCtx | MutationCtx

function disabledResponse() {
  return {
    enabled: false as const,
    policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
    reason: 'm2_expanding_maps_disabled' as const,
  }
}

function assertValidNowUtcMs(value: number | undefined): number {
  const now = value ?? Date.now()
  if (!Number.isFinite(now) || now < 0) {
    throw new LearnInputValidationError('nowUtcMs must be a non-negative finite timestamp')
  }
  return Math.trunc(now)
}

function assertValidExpectedProfileRevision(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new LearnInputValidationError('expectedProfileRevision must be a non-negative integer')
  }
  return value
}

function assertValidCadenceDays(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  try {
    return validateMaintenanceCadenceDays(value)
  } catch (error) {
    throw new LearnInputValidationError(
      error instanceof Error ? error.message : 'Invalid maintenanceCadenceDays',
    )
  }
}

function assertValidMaintenanceWeeklyMinutes(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (
    !Number.isSafeInteger(value)
    || value < M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes
    || value > M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes
  ) {
    throw new LearnInputValidationError(
      `targetWeeklyMinutes for maintenance must be an integer between ${M2_EXPANDING_MAPS_LIMITS.minMaintenanceWeeklyMinutes} and ${M2_EXPANDING_MAPS_LIMITS.maxMaintenanceWeeklyMinutes}`,
    )
  }
  return value
}

function assertValidActiveWeeklyMinutes(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < M2_MIN_BLOCK_MINUTES || value > M2_MAX_WEEKLY_MINUTES_CAP) {
    throw new LearnInputValidationError(
      `targetWeeklyMinutes must be an integer between ${M2_MIN_BLOCK_MINUTES} and ${M2_MAX_WEEKLY_MINUTES_CAP}`,
    )
  }
  return value
}

function assertValidOptionalNextTitle(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (CONTROL_CHARS_RE.test(value)) {
    throw new LearnInputValidationError('nextTitle contains prohibited control or format characters')
  }
  const normalized = value.replace(/\s+/gu, ' ').trim()
  if (normalized.length === 0) {
    throw new LearnInputValidationError('nextTitle must not be blank')
  }
  if (normalized.length > M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits) {
    throw new LearnInputValidationError(
      `nextTitle must not exceed ${M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits} characters`,
    )
  }
  return normalized
}

function assertNoOwnerOrDigestLeak(value: unknown, ownerId: string, fieldName: string): void {
  const serialized = JSON.stringify(value)
  if (ownerId.length > 0 && serialized.includes(ownerId)) {
    throw new LearnInputValidationError(`Expanding Maps blocked owner identifier leak in ${fieldName}`)
  }
  if (INTERNAL_SHA256_RE.test(serialized)) {
    throw new LearnInputValidationError(`Expanding Maps blocked internal digest leak in ${fieldName}`)
  }
}

/**
 * Fail-closed pre-bootstrap owner verification and atomic `users.hasM2DailyLoopRecords = true`
 * stamp so rollback personal export and account deletion drain every M2 portfolio record (`G-05`).
 */
export async function markOwnerHasM2DailyLoopRecordsOrFailInTx(
  ctx: MutationCtx,
  userId: string,
): Promise<Doc<'users'>> {
  const ownerRow = await ctx.db
    .query('users')
    .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
    .unique()
  if (!ownerRow) {
    throw new LearnAccessError('Owner user record is required for M2 writes')
  }
  if (ownerRow.hasM2DailyLoopRecords !== true) {
    await ctx.db.patch(ownerRow._id, { hasM2DailyLoopRecords: true })
  }
  return ownerRow
}

function defaultLifecycleFromVoidStatus(status: Doc<'learningVoids'>['status']): M2SubjectLifecycle {
  if (status === 'archived') return 'archived'
  if (status === 'paused') return 'paused'
  return 'active'
}

function projectProgressionProfileDto(row: Doc<'learnSubjectPortfolioProfiles'>) {
  return {
    learningVoidId: String(row.learningVoidId),
    lifecycle: row.lifecycle,
    priority: row.priority,
    targetWeeklyMinutes: row.targetWeeklyMinutes ?? null,
    progressionLevel: row.progressionLevel ?? 1,
    progressionStatus: row.progressionStatus
      ?? (row.advancedToLearningVoidId
        ? 'advanced' as const
        : row.lifecycle === 'maintenance'
          ? 'maintenance' as const
          : 'in_progress' as const),
    parentLearningVoidId: row.parentLearningVoidId ? String(row.parentLearningVoidId) : null,
    advancedToLearningVoidId: row.advancedToLearningVoidId ? String(row.advancedToLearningVoidId) : null,
    maintenanceCadenceDays: row.maintenanceCadenceDays ?? null,
    targetDepth: row.targetDepth ?? null,
    carriedConceptKeys: row.carriedConceptKeys ? [...row.carriedConceptKeys] : [],
    revision: row.revision,
    updatedAt: row.updatedAt,
  }
}

function isSnapshotLiveForOwner(
  snapshot: Doc<'learnSourceSnapshots'> | null,
  identity: Doc<'learnSourceIdentities'> | null,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
): boolean {
  if (!snapshot || snapshot.userId !== userId || snapshot.learningVoidId !== learningVoidId) return false
  if (snapshot.evidencePurgedAt !== undefined) return false
  if (snapshot.conflictStatus !== 'clear') return false
  if (snapshot.rightsStatus === 'prohibited') return false
  const effectiveStatus = snapshot.effectiveStatus ?? snapshot.status
  if (snapshot.status !== 'user_accepted' || effectiveStatus !== 'user_accepted') return false
  if (!identity || identity.userId !== userId || identity.tombstonedAt !== undefined) return false
  return true
}

function isSnapshotWithdrawnOrProhibited(
  snapshot: Doc<'learnSourceSnapshots'> | null,
  identity: Doc<'learnSourceIdentities'> | null,
  userId: string,
): boolean {
  if (!snapshot || snapshot.userId !== userId) return true
  if (snapshot.evidencePurgedAt !== undefined) return true
  if (snapshot.rightsStatus === 'prohibited') return true
  const effectiveStatus = snapshot.effectiveStatus ?? snapshot.status
  if (
    snapshot.status === 'unavailable'
    || effectiveStatus === 'unavailable'
    || snapshot.status === 'rejected'
    || effectiveStatus === 'rejected'
  ) {
    return true
  }
  if (!identity || identity.userId !== userId || identity.tombstonedAt !== undefined) return true
  return false
}

async function isSourceSnapshotCleanLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
): Promise<{ readonly live: boolean, readonly withdrawn: boolean }> {
  const snapshot = await ctx.db.get(snapshotId)
  const identity = snapshot?.sourceIdentityId ? await ctx.db.get(snapshot.sourceIdentityId) : null
  const canonicallyWithdrawn = snapshot !== null
    && snapshot.rightsStatus === 'permitted'
    && await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, { learningVoid, forceCanonicalCheck: true })
  if (canonicallyWithdrawn || isSnapshotWithdrawnOrProhibited(snapshot, identity, userId)) {
    return { live: false, withdrawn: true }
  }
  const live = isSnapshotLiveForOwner(snapshot, identity, userId, learningVoid._id)
  return { live, withdrawn: !live }
}

function parsePinnedSourceSnapshotIds(
  ctx: ReadCtx,
  rawJson: string | undefined,
): { readonly ok: true, readonly ids: Id<'learnSourceSnapshots'>[] } | { readonly ok: false } {
  if (rawJson === undefined) {
    return { ok: true, ids: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false }
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_PINNED_ATTEMPT_SNAPSHOTS) {
    return { ok: false }
  }
  const ids: Id<'learnSourceSnapshots'>[] = []
  const seen = new Set<string>()
  for (const item of parsed) {
    if (typeof item !== 'string') return { ok: false }
    const normalized = ctx.db.normalizeId('learnSourceSnapshots', item)
    if (!normalized) return { ok: false }
    const key = String(normalized)
    if (!seen.has(key)) {
      seen.add(key)
      ids.push(normalized)
    }
  }
  return { ok: true, ids }
}

/**
 * Unified canonical live rights, withdrawal, and invalidation check (`G-01`).
 * Verifies BOTH legacy `sourceSnapshotIdsJson` AND bounded owner-scoped
 * `learnResponseEvidenceLinks` for every qualifying `submissionId` regardless
 * of capability flags, plus ladder, concept/mapping, and objective source
 * dependencies. Fails closed on any withdrawn, purged, invalidated, or
 * overflowed lineage link so withdrawn proofs NEVER carry forward to Level N+1.
 */
async function isCapabilitySourceLineageLiveInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
  ladderRecord: Doc<'learnMasteryLadderRecords'> | null,
  conceptId: Id<'learnConcepts'> | null,
  mappingId: Id<'learnConceptMappings'> | null,
  extraSourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[] = [],
  extraSubmissionIds: readonly Id<'learnResponses'>[] = [],
): Promise<boolean> {
  const checkedSnapshots = new Set<string>()
  const verifySnapshotLive = async (snapshotId: Id<'learnSourceSnapshots'>): Promise<boolean> => {
    const key = String(snapshotId)
    if (checkedSnapshots.has(key)) return true
    const state = await isSourceSnapshotCleanLiveInTx(ctx, userId, learningVoid, snapshotId)
    if (!state.live || state.withdrawn) return false
    checkedSnapshots.add(key)
    return true
  }

  const verifyExcerptLive = async (excerptId: Id<'learnSourceExcerpts'>): Promise<boolean> => {
    const excerpt = await ctx.db.get(excerptId)
    if (!excerpt || excerpt.userId !== userId || hasStoredPilotScope(excerpt)) return false
    if (excerpt.evidencePurgedAt !== undefined || excerpt.rightsStatus === 'prohibited') return false
    return await verifySnapshotLive(excerpt.sourceSnapshotId)
  }

  for (const snapshotId of extraSourceSnapshotIds) {
    if (!(await verifySnapshotLive(snapshotId))) return false
  }

  // Always check bounded owner-scoped `learnResponseEvidenceLinks` for every
  // qualifying submission regardless of capability flags (`G-01`).
  const submissionIdsToVerify = [
    ...new Set<Id<'learnResponses'>>([
      ...extraSubmissionIds,
      ...(ladderRecord ? ladderRecord.independentBasis.map(ref => ref.submissionId) : []),
      ...(ladderRecord ? ladderRecord.retainedBasis.map(ref => ref.submissionId) : []),
    ]),
  ]
  if (submissionIdsToVerify.length > MAX_LADDER_BASIS_ATTEMPTS_SCAN) {
    return false
  }
  for (const submissionId of submissionIdsToVerify) {
    const evidenceLinks = await ctx.db
      .query('learnResponseEvidenceLinks')
      .withIndex('by_userId_and_submissionId', q =>
        q.eq('userId', userId).eq('submissionId', submissionId),
      )
      .take(MAX_PINNED_ATTEMPT_SNAPSHOTS + 1)

    if (evidenceLinks.length > MAX_PINNED_ATTEMPT_SNAPSHOTS) {
      return false
    }
    for (const link of evidenceLinks) {
      if (link.userId !== userId) continue
      if (link.invalidatedAt !== undefined || link.evidenceStatus !== 'available') {
        return false
      }
      if (link.dependency.kind === 'snapshot') {
        if (!(await verifySnapshotLive(link.dependency.sourceSnapshotId))) return false
      } else if (link.dependency.kind === 'folder') {
        if ((await getLiveFolder(ctx, userId, link.dependency.folderId)) === null) return false
      } else if (link.dependency.kind === 'document') {
        const doc = await ctx.db.get(link.dependency.documentId)
        if (!doc || doc.userId !== userId || hasStoredPilotScope(doc)) return false
        if ((await getLiveFolder(ctx, userId, doc.folderId)) === null) return false
      }
    }
  }

  if (ladderRecord) {
    const ladderDeps = await ctx.db
      .query('learnMasteryLadderDependencies')
      .withIndex('by_userId_and_ladderRecordId', q =>
        q.eq('userId', userId).eq('ladderRecordId', ladderRecord._id),
      )
      .take(MAX_LADDER_DEPS_SCAN + 1)

    if (ladderDeps.length > MAX_LADDER_DEPS_SCAN) {
      return false
    }
    for (const dep of ladderDeps) {
      if (dep.invalidatedAt !== undefined) return false
      if (dep.dependencyKind === 'source_snapshot' && dep.sourceSnapshotId) {
        if (!(await verifySnapshotLive(dep.sourceSnapshotId))) return false
      } else if (dep.dependencyKind === 'source_excerpt' && dep.sourceExcerptId) {
        if (!(await verifyExcerptLive(dep.sourceExcerptId))) return false
      }
    }

    const basisAttemptIds = [
      ...new Set([
        ...ladderRecord.independentBasis.map(ref => ref.attemptId),
        ...ladderRecord.retainedBasis.map(ref => ref.attemptId),
      ]),
    ]
    if (basisAttemptIds.length > MAX_LADDER_BASIS_ATTEMPTS_SCAN) {
      return false
    }
    for (const attemptId of basisAttemptIds) {
      const attempt = await ctx.db.get(attemptId)
      if (!attempt || attempt.userId !== userId || hasStoredPilotScope(attempt)) continue
      const parsedPins = parsePinnedSourceSnapshotIds(ctx, attempt.sourceSnapshotIdsJson)
      if (!parsedPins.ok) return false
      for (const snapshotId of parsedPins.ids) {
        if (!(await verifySnapshotLive(snapshotId))) return false
      }
    }
  }

  if (mappingId) {
    const mappingDeps = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_mappingId', q =>
        q.eq('userId', userId).eq('mappingId', mappingId),
      )
      .take(MAX_CONCEPT_DEPS_SCAN + 1)

    if (mappingDeps.length > MAX_CONCEPT_DEPS_SCAN) {
      return false
    }
    for (const dep of mappingDeps) {
      if (dep.dependencyKind !== 'source_snapshot' && dep.dependencyKind !== 'source_excerpt') continue
      if (dep.invalidatedAt !== undefined) return false
      if (dep.dependencyKind === 'source_snapshot' && dep.sourceSnapshotId) {
        if (!(await verifySnapshotLive(dep.sourceSnapshotId))) return false
      } else if (dep.dependencyKind === 'source_excerpt' && dep.sourceExcerptId) {
        if (!(await verifyExcerptLive(dep.sourceExcerptId))) return false
      }
    }
  }

  if (conceptId) {
    const conceptDeps = await ctx.db
      .query('learnConceptDependencies')
      .withIndex('by_userId_and_conceptId', q =>
        q.eq('userId', userId).eq('conceptId', conceptId),
      )
      .take(MAX_CONCEPT_DEPS_SCAN + 1)

    if (conceptDeps.length > MAX_CONCEPT_DEPS_SCAN) {
      return false
    }
    for (const dep of conceptDeps) {
      if (dep.dependencyKind !== 'source_snapshot' && dep.dependencyKind !== 'source_excerpt') continue
      if (dep.invalidatedAt !== undefined) return false
      if (dep.dependencyKind === 'source_snapshot' && dep.sourceSnapshotId) {
        if (!(await verifySnapshotLive(dep.sourceSnapshotId))) return false
      } else if (dep.dependencyKind === 'source_excerpt' && dep.sourceExcerptId) {
        if (!(await verifyExcerptLive(dep.sourceExcerptId))) return false
      }
    }
  }

  const objectiveSources = await ctx.db
    .query('learnObjectiveSources')
    .withIndex('by_userId_and_objectiveId_and_sourceSnapshotId', q =>
      q.eq('userId', userId).eq('objectiveId', objectiveId),
    )
    .take(MAX_OBJECTIVE_SOURCES_SCAN + 1)

  if (objectiveSources.length > MAX_OBJECTIVE_SOURCES_SCAN) {
    return false
  }
  const supportingLinks = objectiveSources.filter(link => link.coverage !== 'gap')
  for (const link of supportingLinks) {
    if (!(await verifySnapshotLive(link.sourceSnapshotId))) {
      return false
    }
  }

  return true
}

async function hasOpenKnowledgeDisputeInTx(
  ctx: ReadCtx,
  userId: string,
  targetKey: string | null,
  globalOpenDisputesRaw: readonly Doc<'learnLearnerModelEvents'>[],
  basisSubmissionIds?: ReadonlySet<string>,
): Promise<boolean> {
  if (globalOpenDisputesRaw.length > MAX_OPEN_DISPUTES_SCAN) {
    return true
  }

  if (targetKey !== null) {
    const targetEvents = await ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', targetKey),
      )
      .take(MAX_OPEN_DISPUTES_SCAN + 1)

    if (targetEvents.length > MAX_OPEN_DISPUTES_SCAN) {
      return true
    }
    if (targetEvents.some((event) => {
      const layer = event.disputeLayer ?? 'both'
      return layer === 'knowledge' || layer === 'both'
    })) {
      return true
    }
  }

  for (const event of globalOpenDisputesRaw) {
    const layer = event.disputeLayer ?? 'both'
    if (layer !== 'knowledge' && layer !== 'both') continue
    if (!event.disputedSubmissionId) continue

    if (basisSubmissionIds?.has(String(event.disputedSubmissionId))) {
      return true
    }
    if (targetKey === null) continue

    const linksRaw = await ctx.db
      .query('learnConceptObservationLinks')
      .withIndex('by_userId_and_submissionId_and_componentKey', q =>
        q.eq('userId', userId).eq('submissionId', event.disputedSubmissionId!),
      )
      .take(MAX_SUBMISSION_LINKS_SCAN + 1)

    if (linksRaw.length > MAX_SUBMISSION_LINKS_SCAN) {
      return true
    }
    if (linksRaw.some(link =>
      link.targetKey === targetKey
      && link.status !== 'invalidated'
      && link.status !== 'withdrawn',
    )) {
      return true
    }
  }

  return false
}

async function resolveV1ProofEvidenceInTx(
  ctx: ReadCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  objectiveId: Id<'learnObjectives'>,
): Promise<{
  readonly independentAttainedAt: number | null
  readonly retainedAttainedAt: number | null
  readonly sawRevocationBoundary: boolean
  readonly basisSubmissionIds: ReadonlySet<string>
  readonly basisSubmissionIdList: readonly Id<'learnResponses'>[]
  readonly pinnedSourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[]
  readonly evidencePinsValid: boolean
  readonly coverageComplete: boolean
}> {
  const attemptsRaw = await ctx.db
    .query('masteryAttempts')
    .withIndex('by_userId_blueprintRevisionId_objectiveId_attemptedAt', q =>
      q.eq('userId', userId)
        .eq('blueprintRevisionId', blueprintRevisionId)
        .eq('objectiveId', objectiveId),
    )
    .order('desc')
    .take(MAX_V1_ATTEMPTS_SCAN + 1)

  const truncated = attemptsRaw.length > MAX_V1_ATTEMPTS_SCAN
  const attempts = truncated ? attemptsRaw.slice(0, MAX_V1_ATTEMPTS_SCAN) : attemptsRaw

  let independentAttainedAt: number | null = null
  let retainedAttainedAt: number | null = null
  let sawRevocationBoundary = false
  let evidencePinsValid = true
  const basisSubmissionIds = new Set<string>()
  const basisSubmissionIdMap = new Map<string, Id<'learnResponses'>>()
  const pinnedSourceSnapshots = new Map<string, Id<'learnSourceSnapshots'>>()

  for (const attempt of attempts) {
    if (attempt.userId !== userId || hasStoredPilotScope(attempt)) continue
    if (attempt.masteryStateAfter === 'needs_review') {
      sawRevocationBoundary = true
      break
    }

    const isUnassisted = attempt.usedHint !== true
      && attempt.usedReveal !== true
      && (attempt.assistanceSnapshot === undefined || attempt.assistanceSnapshot.state === 'unassisted')
    const passedCriteria = attempt.serverScorePercent !== undefined
      && attempt.serverScorePercent >= V1_MASTERY_PASSING_SCORE_PERCENT
      && attempt.allEssentialCriteriaMet !== false
    if (!isUnassisted || !passedCriteria) continue

    const isIndependentOrRetainedOutcome = attempt.masteryStateAfter === 'independent'
      || attempt.masteryStateAfter === 'retained'
    if (isIndependentOrRetainedOutcome) {
      if (attempt.submissionId !== undefined) {
        const subKey = String(attempt.submissionId)
        basisSubmissionIds.add(subKey)
        if (!basisSubmissionIdMap.has(subKey)) {
          basisSubmissionIdMap.set(subKey, attempt.submissionId)
        }
      }
      const parsedPins = parsePinnedSourceSnapshotIds(ctx, attempt.sourceSnapshotIdsJson)
      if (!parsedPins.ok) {
        evidencePinsValid = false
      } else {
        for (const snapshotId of parsedPins.ids) {
          const key = String(snapshotId)
          if (!pinnedSourceSnapshots.has(key)) {
            if (pinnedSourceSnapshots.size >= MAX_PINNED_ATTEMPT_SNAPSHOTS) {
              evidencePinsValid = false
              break
            }
            pinnedSourceSnapshots.set(key, snapshotId)
          }
        }
      }
    }

    const candidateTs = attempt.acceptedAt ?? attempt.attemptedAt
    const isQualifyingIndependentTransition = attempt.masteryStateAfter === 'independent'
      && (
        attempt.masteryTransitionReason === 'unassisted_pass_independent'
        || (
          attempt.masteryTransitionReason === undefined
          && (attempt.kind === 'independent_application' || attempt.kind === undefined)
        )
      )
    if (isQualifyingIndependentTransition && Number.isFinite(candidateTs) && candidateTs >= 0) {
      independentAttainedAt = candidateTs
    }

    const isDelayedCheckKind = attempt.kind === 'retained_transfer' || attempt.kind === 'measurement_delayed'
    const isQualifyingRetainedTransition = attempt.masteryStateAfter === 'retained'
      && attempt.masteryTransitionReason === 'eligible_delayed_pass_retained'
    if (isDelayedCheckKind && isQualifyingRetainedTransition && Number.isFinite(candidateTs) && candidateTs >= 0) {
      retainedAttainedAt = candidateTs
    }
  }

  const coverageComplete = !truncated || sawRevocationBoundary
  return {
    independentAttainedAt: coverageComplete ? independentAttainedAt : null,
    retainedAttainedAt: coverageComplete ? retainedAttainedAt : null,
    sawRevocationBoundary,
    basisSubmissionIds,
    basisSubmissionIdList: [...basisSubmissionIdMap.values()],
    pinnedSourceSnapshotIds: [...pinnedSourceSnapshots.values()],
    evidencePinsValid,
    coverageComplete,
  }
}

interface ResolvedExactCarryMapping {
  readonly mapping: Doc<'learnConceptMappings'>
  readonly concept: Doc<'learnConcepts'>
  readonly capability: Doc<'learnConceptCapabilities'>
  readonly targetKey: string
  readonly definitionUnchanged: boolean
  readonly demandUnchanged: boolean
}

/**
 * Resolves an unambiguous canonical exact-equivalence Concept Identity mapping
 * for an objective using compound-indexed approved lookup FIRST (`G-08`) so >N
 * historical revoked/rejected mappings on `objective:<id>` never exhaust
 * `.take(N)` caps, while also detecting non-exact, ambiguous, or changed-demand
 * mappings fail-closed.
 */
async function resolveExactApprovedConceptForObjectiveInTx(
  ctx: ReadCtx,
  userId: string,
  objectiveId: Id<'learnObjectives'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
): Promise<{
  readonly resolved: ResolvedExactCarryMapping | null
  readonly excludedReason: M2ExcludedMappingReason | null
}> {
  const canonicalSubjectKey = `objective:${objectiveId}`

  // 1. Compound-indexed lookup on `(userId, subjectKey, state='approved')` FIRST
  //    so historical revoked/rejected rows never exhaust a bounded objective scan (`G-08`).
  const [canonicalResolution, objectiveMappingsRaw] = await Promise.all([
    resolveCanonicalExactConceptMappingInTx(ctx, userId, { subjectKey: canonicalSubjectKey }),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_objectiveId', q =>
        q.eq('userId', userId).eq('objectiveId', objectiveId),
      )
      .take(MAX_MAPPINGS_PER_OBJECTIVE + 1),
  ])

  const objectiveScanOverflow = objectiveMappingsRaw.length > MAX_MAPPINGS_PER_OBJECTIVE
  const sampledMappings = objectiveScanOverflow
    ? objectiveMappingsRaw.slice(0, MAX_MAPPINGS_PER_OBJECTIVE)
    : objectiveMappingsRaw

  const hasNonCanonicalSampledKey = sampledMappings.some(
    row => row.subjectKind === 'blueprint_objective' && row.subjectKey !== canonicalSubjectKey,
  )
  if (objectiveScanOverflow && hasNonCanonicalSampledKey) {
    return { resolved: null, excludedReason: 'ambiguous' }
  }

  const candidateSubjectKeys = new Set<string>([canonicalSubjectKey])
  let sawNonExactApproved = false
  let sawNonApproved = false

  for (const row of sampledMappings) {
    if (row.userId !== userId || row.subjectKind !== 'blueprint_objective') continue
    if (row.blueprintRevisionId !== undefined && row.blueprintRevisionId !== blueprintRevisionId) continue
    if (row.state === 'approved') {
      if (row.relation !== 'exact') {
        sawNonExactApproved = true
      } else {
        candidateSubjectKeys.add(row.subjectKey)
      }
    } else {
      sawNonApproved = true
    }
  }

  // Also check if canonical subjectKey has an approved non-exact mapping.
  if (!sawNonExactApproved) {
    const canonicalApprovedRows = await ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_subjectKey_and_state', q =>
        q.eq('userId', userId).eq('subjectKey', canonicalSubjectKey).eq('state', 'approved'),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxCapabilityLinksPerSubject + 1)
    if (canonicalApprovedRows.some(row => row.relation !== 'exact')) {
      sawNonExactApproved = true
    }
  }

  const exactEntries: ResolvedExactCarryMapping[] = []
  const seenMappingIds = new Set<string>()

  for (const subjectKey of candidateSubjectKeys) {
    const resolution = subjectKey === canonicalSubjectKey
      ? canonicalResolution
      : await resolveCanonicalExactConceptMappingInTx(ctx, userId, { subjectKey })

    if (resolution.status === 'ambiguous') {
      return { resolved: null, excludedReason: 'ambiguous' }
    }
    if (resolution.status !== 'resolved') continue

    const { mapping, concept, capability } = resolution
    if (seenMappingIds.has(String(mapping._id))) continue
    if (
      mapping.relation !== 'exact'
      || mapping.state !== 'approved'
      || mapping.subjectKind !== 'blueprint_objective'
      || mapping.objectiveId !== objectiveId
      || (mapping.blueprintRevisionId !== undefined && mapping.blueprintRevisionId !== blueprintRevisionId)
    ) {
      continue
    }

    // Verify exact preconditions required by `inheritApprovedConceptMappingInTx`:
    // pinned concept revision definitionDigest unchanged, demandDigest unchanged,
    // and full criterion coverage for exact equivalence.
    const pinnedRevision = await ctx.db
      .query('learnConceptRevisions')
      .withIndex('by_userId_and_conceptId_and_revision', q =>
        q.eq('userId', userId).eq('conceptId', concept._id).eq('revision', mapping.conceptRevision),
      )
      .unique()

    const definitionUnchanged = pinnedRevision !== null
      && pinnedRevision.definitionDigest === concept.definitionDigest
    const coveredSet = new Set(mapping.coveredCriterionKeys)
    const criteriaCovered = capability.criterionKeys.every(key => coveredSet.has(key))
    const demandUnchanged = capability.demandDigest === mapping.capabilityDemandDigest && criteriaCovered

    seenMappingIds.add(String(mapping._id))
    exactEntries.push({
      mapping,
      concept,
      capability,
      targetKey: buildConceptTargetKey(concept._id, capability._id),
      definitionUnchanged,
      demandUnchanged,
    })
  }

  if (exactEntries.length > 1) {
    return { resolved: null, excludedReason: 'ambiguous' }
  }
  if (exactEntries.length === 1) {
    const only = exactEntries[0]!
    if (!only.definitionUnchanged || !only.demandUnchanged) {
      return { resolved: only, excludedReason: 'definition_or_demand_changed' }
    }
    return { resolved: only, excludedReason: null }
  }

  if (sawNonExactApproved) {
    return { resolved: null, excludedReason: 'non_exact_relation' }
  }
  if (sawNonApproved) {
    return { resolved: null, excludedReason: 'not_approved' }
  }
  return { resolved: null, excludedReason: 'no_mapping' }
}

interface EvaluatedObjectiveSnapshot {
  readonly objective: Doc<'learnObjectives'>
  readonly readinessInput: M2CapabilityReadinessInput
  readonly resolvedMapping: ResolvedExactCarryMapping | null
  readonly clockInput: M2MaintenanceClockInput | null
}

interface LiveMissionProgressionSnapshot {
  readonly learningVoid: Doc<'learningVoids'>
  readonly existingProfile: Doc<'learnSubjectPortfolioProfiles'> | null
  readonly activeBlueprint: Doc<'learnBlueprintRevisions'> | null
  readonly currentLevel: number
  readonly currentLifecycle: M2SubjectLifecycle
  readonly currentDepth: M2ProgressionDepth
  readonly totalObjectiveCount: number
  readonly evaluatedObjectives: readonly EvaluatedObjectiveSnapshot[]
  readonly evaluatedByObjectiveId: ReadonlyMap<string, EvaluatedObjectiveSnapshot>
  readonly readinessResult: ReturnType<typeof evaluateMissionCompletionReadiness>
  readonly maintenanceProposal: ReturnType<typeof buildMaintenanceCadenceProposal>
  readonly nextLevelProposal: ReturnType<typeof buildNextLevelSeedSpec>
}

async function loadLiveMissionProgressionSnapshotInTx(
  ctx: ReadCtx,
  userId: string,
  learningVoidId: Id<'learningVoids'>,
  nowUtcMs: number,
  options: {
    readonly overrideCadenceDays?: number
    readonly nextTitleOverride?: string
  } = {},
): Promise<LiveMissionProgressionSnapshot> {
  const learningVoid = await ctx.db.get(learningVoidId)
  if (!learningVoid || learningVoid.userId !== userId) {
    throw new LearnAccessError('Learning Void not found for authenticated owner')
  }
  assertStoredOrdinaryScope(learningVoid)

  const folder = await getLiveFolder(ctx, userId, learningVoid.folderId)
  if (!folder || hasStoredPilotScope(folder)) {
    throw new LearnAccessError('Learning Void folder is not active')
  }

  const [existingProfile, activeBlueprintRaw, globalOpenDisputesRaw] = await Promise.all([
    ctx.db
      .query('learnSubjectPortfolioProfiles')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', learningVoid._id),
      )
      .unique(),
    learningVoid.activeBlueprintRevisionId !== undefined
      ? ctx.db.get(learningVoid.activeBlueprintRevisionId)
      : Promise.resolve(null),
    ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
      )
      .take(MAX_OPEN_DISPUTES_SCAN + 1),
  ])

  const activeBlueprint = activeBlueprintRaw
    && activeBlueprintRaw.userId === userId
    && activeBlueprintRaw.learningVoidId === learningVoid._id
    && !hasStoredPilotScope(activeBlueprintRaw)
    ? activeBlueprintRaw
    : null

  const currentLevel = normalizeProgressionLevel(existingProfile?.progressionLevel)
  const currentLifecycle: M2SubjectLifecycle = existingProfile?.lifecycle
    ?? defaultLifecycleFromVoidStatus(learningVoid.status)

  let objectives: Doc<'learnObjectives'>[] = []
  let objectivesOverflow = false
  if (activeBlueprint) {
    const rawObjectives = await ctx.db
      .query('learnObjectives')
      .withIndex('by_userId_and_blueprintRevisionId_and_order', q =>
        q.eq('userId', userId).eq('blueprintRevisionId', activeBlueprint._id),
      )
      .take(MAX_OBJECTIVES_SCAN + 1)
    objectivesOverflow = rawObjectives.length > MAX_OBJECTIVES_SCAN
    objectives = (objectivesOverflow ? rawObjectives.slice(0, MAX_OBJECTIVES_SCAN) : rawObjectives)
      .filter(obj => obj.userId === userId && !hasStoredPilotScope(obj))
  }

  const evaluatedObjectives: EvaluatedObjectiveSnapshot[] = []
  const evaluatedByObjectiveId = new Map<string, EvaluatedObjectiveSnapshot>()
  const maintenanceClockInputs: M2MaintenanceClockInput[] = []

  if (activeBlueprint && !objectivesOverflow) {
    for (const objective of objectives) {
      // Exact indexed lookup on Phase E Mastery Ladder FIRST (`G-08`), so a
      // revoked or non-qualifying ladder row beyond any void-level scan cap can
      // NEVER slip through to v1 `masteryRecords` fallback.
      const ladderRows = await ctx.db
        .query('learnMasteryLadderRecords')
        .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
          q.eq('userId', userId)
            .eq('blueprintRevisionId', activeBlueprint._id)
            .eq('objectiveId', objective._id),
        )
        .take(2)

      let proofTier: 'independent' | 'retained' | 'not_verified' = 'not_verified'
      let verificationSource: 'mastery_ladder_v2' | 'mastery_record_v1' | 'none' = 'none'
      let independentVerifiedAtUtcMs: number | null = null
      let retainedVerifiedAtUtcMs: number | null = null
      let authoritativeLadder: Doc<'learnMasteryLadderRecords'> | null = null
      let basisSubmissionIds = new Set<string>()
      let extraSubmissionIds: readonly Id<'learnResponses'>[] = []
      let extraSourceSnapshotIds: readonly Id<'learnSourceSnapshots'>[] = []
      let fallbackNextReviewAtUtcMs: number | null = null

      if (ladderRows.length === 1) {
        const record = ladderRows[0]!
        authoritativeLadder = record
        const qualifies = record.userId === userId
          && (record.rung === 'independent' || record.rung === 'retained')
          && record.liveReadiness === true
          && record.evidenceAvailability === 'available'
          && record.revokedAtUtcMs === undefined
          && (record.rung !== 'independent' || record.independentAttainedAtUtcMs !== undefined)
          && (record.rung !== 'retained' || record.retainedAttainedAtUtcMs !== undefined)

        if (qualifies) {
          proofTier = record.rung as 'independent' | 'retained'
          verificationSource = 'mastery_ladder_v2'
          independentVerifiedAtUtcMs = record.independentAttainedAtUtcMs ?? null
          retainedVerifiedAtUtcMs = record.rung === 'retained'
            ? (record.retainedAttainedAtUtcMs ?? null)
            : null
          basisSubmissionIds = new Set<string>([
            ...record.independentBasis.map(ref => String(ref.submissionId)),
            ...record.retainedBasis.map(ref => String(ref.submissionId)),
          ])
        }
      } else if (ladderRows.length === 0) {
        // Exact indexed v1 fallback ONLY when no Phase E ladder row exists for this objective.
        const masteryRows = await ctx.db
          .query('masteryRecords')
          .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
            q.eq('userId', userId)
              .eq('blueprintRevisionId', activeBlueprint._id)
              .eq('objectiveId', objective._id),
          )
          .take(2)

        const mRow = masteryRows.length === 1 ? masteryRows[0]! : null
        if (
          mRow
          && mRow.userId === userId
          && !hasStoredPilotScope(mRow)
          && (mRow.state === 'independent' || mRow.state === 'retained')
        ) {
          fallbackNextReviewAtUtcMs = mRow.nextReviewAt ?? null
          const v1Evidence = await resolveV1ProofEvidenceInTx(ctx, userId, activeBlueprint._id, objective._id)
          if (v1Evidence.coverageComplete && v1Evidence.evidencePinsValid) {
            const independentAt = v1Evidence.sawRevocationBoundary
              ? v1Evidence.independentAttainedAt
              : (v1Evidence.independentAttainedAt ?? mRow.firstIndependentPassAt ?? null)
            const retainedAt = mRow.state === 'retained' ? v1Evidence.retainedAttainedAt : null

            const independentValid = mRow.state !== 'independent' || independentAt !== null
            const postRevValid = !v1Evidence.sawRevocationBoundary || independentAt !== null
            const retainedValid = mRow.state !== 'retained' || retainedAt !== null

            if (independentValid && postRevValid && retainedValid) {
              proofTier = mRow.state
              verificationSource = 'mastery_record_v1'
              independentVerifiedAtUtcMs = independentAt
              retainedVerifiedAtUtcMs = retainedAt
              basisSubmissionIds = new Set(v1Evidence.basisSubmissionIds)
              extraSubmissionIds = v1Evidence.basisSubmissionIdList
              extraSourceSnapshotIds = v1Evidence.pinnedSourceSnapshotIds
            }
          }
        }
      }

      let resolvedMapping: ResolvedExactCarryMapping | null = null
      let excludedReason: M2ExcludedMappingReason | null = proofTier === 'not_verified' ? 'not_verified' : null
      let hasOpenKnowledgeDispute = false
      let sourceLineageLive = true

      if (proofTier !== 'not_verified') {
        const conceptLookup = await resolveExactApprovedConceptForObjectiveInTx(
          ctx,
          userId,
          objective._id,
          activeBlueprint._id,
        )
        resolvedMapping = conceptLookup.resolved
        excludedReason = conceptLookup.excludedReason

        hasOpenKnowledgeDispute = await hasOpenKnowledgeDisputeInTx(
          ctx,
          userId,
          resolvedMapping?.targetKey ?? null,
          globalOpenDisputesRaw,
          basisSubmissionIds,
        )
        if (hasOpenKnowledgeDispute) {
          excludedReason = 'open_knowledge_dispute'
        }

        sourceLineageLive = await isCapabilitySourceLineageLiveInTx(
          ctx,
          userId,
          learningVoid,
          objective._id,
          authoritativeLadder,
          resolvedMapping?.concept._id ?? null,
          resolvedMapping?.mapping._id ?? null,
          extraSourceSnapshotIds,
          extraSubmissionIds,
        )
        if (!sourceLineageLive) {
          excludedReason = 'source_lineage_withdrawn'
        }
      }

      let clockInput: M2MaintenanceClockInput | null = null
      if (proofTier !== 'not_verified' && sourceLineageLive && !hasOpenKnowledgeDispute) {
        let clockDoc: Doc<'learnReviewClocks'> | null = null
        if (resolvedMapping) {
          clockDoc = await ctx.db
            .query('learnReviewClocks')
            .withIndex('by_userId_and_targetKey_and_evidenceKind', q =>
              q.eq('userId', userId)
                .eq('targetKey', resolvedMapping!.targetKey)
                .eq('evidenceKind', 'concept_assessment'),
            )
            .unique()
        }
        if (clockDoc === null && authoritativeLadder !== null && fallbackNextReviewAtUtcMs === null) {
          const companionMastery = await ctx.db
            .query('masteryRecords')
            .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
              q.eq('userId', userId)
                .eq('blueprintRevisionId', activeBlueprint._id)
                .eq('objectiveId', objective._id),
            )
            .first()
          if (companionMastery && companionMastery.userId === userId && !hasStoredPilotScope(companionMastery)) {
            fallbackNextReviewAtUtcMs = companionMastery.nextReviewAt ?? null
          }
        }
        clockInput = {
          proofTier,
          scheduleStatus: clockDoc?.scheduleStatus ?? null,
          stabilityDays: clockDoc?.stability ?? null,
          scheduledDays: clockDoc?.scheduledDays ?? null,
          dueAtUtcMs: clockDoc?.dueAtUtcMs ?? null,
          retrievability: clockDoc ? computeClockRetrievabilityAt(clockDoc, nowUtcMs) : null,
          fallbackNextReviewAtUtcMs,
        }
        maintenanceClockInputs.push(clockInput)
      }

      const exactConceptMappingInput: M2ExactApprovedConceptMappingInput | null = resolvedMapping
        ? {
            mappingId: String(resolvedMapping.mapping._id),
            conceptId: String(resolvedMapping.concept._id),
            conceptKey: resolvedMapping.concept.conceptKey,
            conceptLabel: resolvedMapping.concept.label,
            capabilityId: String(resolvedMapping.capability._id),
            capabilityKey: resolvedMapping.capability.capabilityKey,
            capabilityOperation: resolvedMapping.capability.operation,
            relation: resolvedMapping.mapping.relation,
            state: resolvedMapping.mapping.state,
            conceptActive: resolvedMapping.concept.status === 'active',
            definitionUnchanged: resolvedMapping.definitionUnchanged,
            demandUnchanged: resolvedMapping.demandUnchanged,
          }
        : null

      const readinessInput: M2CapabilityReadinessInput = {
        objectiveId: String(objective._id),
        objectiveTitle: objective.title,
        objectiveDepth: objective.depth,
        proofTier,
        verificationSource,
        independentVerifiedAtUtcMs,
        retainedVerifiedAtUtcMs,
        sourceLineageLive,
        hasOpenKnowledgeDispute,
        exactConceptMapping: exactConceptMappingInput,
        excludedMappingReason: excludedReason,
      }

      const snapshot: EvaluatedObjectiveSnapshot = {
        objective,
        readinessInput,
        resolvedMapping,
        clockInput,
      }
      evaluatedObjectives.push(snapshot)
      evaluatedByObjectiveId.set(String(objective._id), snapshot)
    }
  }

  const maintenanceProposal = buildMaintenanceCadenceProposal({
    nowUtcMs,
    capabilities: maintenanceClockInputs,
    overrideCadenceDays: options.overrideCadenceDays,
  })

  const totalObjectiveCount = objectivesOverflow ? 0 : objectives.length
  const readinessResult = evaluateMissionCompletionReadiness({
    voidStatus: learningVoid.status,
    currentLifecycle,
    currentLevel,
    alreadyAdvancedToLearningVoidId: existingProfile?.advancedToLearningVoidId
      ? String(existingProfile.advancedToLearningVoidId)
      : null,
    totalObjectiveCount,
    capabilities: evaluatedObjectives.map(e => e.readinessInput),
    dueRecallCount: maintenanceProposal.dueRecallSummary.dueNowCount,
  })

  const currentDepth = resolveCurrentProgressionDepth({
    storedTargetDepth: existingProfile?.targetDepth ?? null,
    blueprintDesiredDepth: activeBlueprint?.desiredDepth ?? null,
    objectiveDepths: objectives.map(o => o.depth),
    currentLevel,
  })

  const nextLevelProposal = buildNextLevelSeedSpec({
    parentLearningVoidId: String(learningVoid._id),
    parentTitle: learningVoid.title,
    currentLevel,
    currentDepth,
    carriedPrerequisites: readinessResult.carriedPrerequisites,
    parentTargetWeeklyMinutes: existingProfile?.targetWeeklyMinutes ?? null,
    titleOverride: options.nextTitleOverride,
  })

  return {
    learningVoid,
    existingProfile,
    activeBlueprint,
    currentLevel,
    currentLifecycle,
    currentDepth,
    totalObjectiveCount,
    evaluatedObjectives,
    evaluatedByObjectiveId,
    readinessResult,
    maintenanceProposal,
    nextLevelProposal,
  }
}

async function buildReplayAdvanceResponseInTx(
  ctx: MutationCtx,
  userId: string,
  parentVoid: Doc<'learningVoids'>,
  parentProfile: Doc<'learnSubjectPortfolioProfiles'>,
  childLearningVoidId: Id<'learningVoids'>,
  snapshot: LiveMissionProgressionSnapshot,
) {
  const [childVoid, childProfile, childBlueprints, childMappingsRaw] = await Promise.all([
    ctx.db.get(childLearningVoidId),
    ctx.db
      .query('learnSubjectPortfolioProfiles')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', childLearningVoidId),
      )
      .unique(),
    ctx.db
      .query('learnBlueprints')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', childLearningVoidId),
      )
      .order('desc')
      .take(17),
    ctx.db
      .query('learnConceptMappings')
      .withIndex('by_userId_and_learningVoidId', q =>
        q.eq('userId', userId).eq('learningVoidId', childLearningVoidId),
      )
      .take(LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint + 1),
  ])

  if (!childVoid || childVoid.userId !== userId || hasStoredPilotScope(childVoid) || !childProfile) {
    throw new LearnInputValidationError('Previously advanced Level N+1 mission is no longer available')
  }

  const inheritedConceptMappings: Array<{
    mappingId: string
    sourceMappingId: string
    sourceObjectiveId: string
    targetObjectiveId: string
    conceptId: string
    conceptKey: string
    conceptLabel: string
    capabilityId: string
    capabilityKey: string
    capabilityOperation: string
  }> = []
  const replayCarriedPrereqs: M2CarriedPrerequisiteSummary[] = []

  const liveCarriedByPair = new Map<string, M2CarriedPrerequisiteSummary>()
  for (const prereq of snapshot.readinessResult.carriedPrerequisites) {
    liveCarriedByPair.set(
      `${prereq.sourceMappingId}|${prereq.sourceObjectiveId}|${prereq.conceptId}|${prereq.capabilityId}`,
      prereq,
    )
  }

  for (const mapping of childMappingsRaw.slice(0, LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint)) {
    if (
      mapping.userId !== userId
      || mapping.authority !== 'clone_inheritance'
      || mapping.state !== 'approved'
      || mapping.relation !== 'exact'
      || !mapping.cloneSourceMappingId
      || !mapping.cloneSourceObjectiveId
      || !mapping.objectiveId
    ) {
      continue
    }
    const livePrereq = liveCarriedByPair.get(
      `${String(mapping.cloneSourceMappingId)}|${String(mapping.cloneSourceObjectiveId)}|${String(mapping.conceptId)}|${String(mapping.capabilityId)}`,
    )
    if (!livePrereq) continue
    const [concept, capability] = await Promise.all([
      ctx.db.get(mapping.conceptId),
      ctx.db.get(mapping.capabilityId),
    ])
    if (!concept || concept.userId !== userId || !capability || capability.userId !== userId) continue
    const conceptLabel = sanitizeExpandingMapsText(concept.label, 'Verified Concept')
    const capabilityOperation = sanitizeExpandingMapsText(capability.operation, 'Apply concept', 200)
    inheritedConceptMappings.push({
      mappingId: String(mapping._id),
      sourceMappingId: String(mapping.cloneSourceMappingId),
      sourceObjectiveId: String(mapping.cloneSourceObjectiveId),
      targetObjectiveId: String(mapping.objectiveId),
      conceptId: String(concept._id),
      conceptKey: concept.conceptKey,
      conceptLabel,
      capabilityId: String(capability._id),
      capabilityKey: capability.capabilityKey,
      capabilityOperation,
    })
    replayCarriedPrereqs.push({
      conceptId: String(concept._id),
      conceptKey: concept.conceptKey,
      conceptLabel,
      capabilityId: String(capability._id),
      capabilityKey: capability.capabilityKey,
      capabilityOperation,
      proofTier: livePrereq.proofTier,
      sourceObjectiveId: String(mapping.cloneSourceObjectiveId),
      sourceMappingId: String(mapping.cloneSourceMappingId),
    })
  }

  inheritedConceptMappings.sort((a, b) =>
    a.conceptKey.localeCompare(b.conceptKey) || a.mappingId.localeCompare(b.mappingId),
  )

  const replaySpec = buildNextLevelSeedSpec({
    parentLearningVoidId: String(parentVoid._id),
    parentTitle: parentVoid.title,
    currentLevel: parentProfile.progressionLevel ?? snapshot.currentLevel,
    currentDepth: snapshot.currentDepth,
    carriedPrerequisites: replayCarriedPrereqs,
    parentTargetWeeklyMinutes: childProfile.targetWeeklyMinutes ?? parentProfile.targetWeeklyMinutes ?? null,
    titleOverride: childVoid.title,
  })

  let childBlueprintRevision: Doc<'learnBlueprintRevisions'> | null = null
  for (const blueprint of childBlueprints) {
    if (blueprint.userId !== userId || hasStoredPilotScope(blueprint)) continue
    const newest = await ctx.db
      .query('learnBlueprintRevisions')
      .withIndex('by_userId_and_blueprintId_and_revision', q =>
        q.eq('userId', userId).eq('blueprintId', blueprint._id),
      )
      .order('desc')
      .first()
    if (
      newest
      && newest.userId === userId
      && newest.learningVoidId === childLearningVoidId
      && !hasStoredPilotScope(newest)
      && newest.status !== 'superseded'
      && (
        !childBlueprintRevision
        || newest.revision > childBlueprintRevision.revision
        || (newest.revision === childBlueprintRevision.revision && newest.createdAt > childBlueprintRevision.createdAt)
      )
    ) {
      childBlueprintRevision = newest
    }
  }

  return {
    enabled: true as const,
    policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
    replayed: true,
    parentLearningVoidId: parentVoid._id,
    childLearningVoidId: childVoid._id,
    childBlueprintRevisionId: childBlueprintRevision?._id ?? null,
    parentProfile: projectProgressionProfileDto(parentProfile),
    childProfile: projectProgressionProfileDto(childProfile),
    nextLevelSpec: replaySpec,
    inheritedConceptMappings,
    skippedCapabilitiesCount: {
      withdrawn: snapshot.readinessResult.readiness.excludedWithdrawnCount,
      disputed: snapshot.readinessResult.readiness.excludedDisputedCount,
      nonExactOrUnmapped: snapshot.readinessResult.readiness.excludedNonExactCount,
    },
  }
}

const getMissionProgressionProposalReturnsValidator = v.union(
  m2ExpandingMapsDisabledValidator,
  v.object({
    enabled: v.literal(true),
    policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
    learningVoidId: v.id('learningVoids'),
    subjectTitle: v.string(),
    voidStatus: v.string(),
    currentLifecycle: m2SubjectLifecycleValidator,
    currentLevel: v.number(),
    currentDepth: m2ProgressionDepthValidator,
    progressionStatus: m2ProgressionStatusValidator,
    profileRevision: v.union(v.number(), v.null()),
    parentLearningVoidId: v.union(v.id('learningVoids'), v.null()),
    advancedToLearningVoidId: v.union(v.id('learningVoids'), v.null()),
    readiness: m2ReadinessSummaryValidator,
    verifiedCapabilities: v.array(m2VerifiedCapabilitySummaryValidator),
    carriedPrerequisites: v.array(m2CarriedPrerequisiteSummaryValidator),
    nextLevelProposal: m2NextLevelSeedSpecValidator,
    maintenanceProposal: m2MaintenanceCadenceProposalValidator,
  }),
)

const moveMissionToMaintenanceReturnsValidator = v.union(
  m2ExpandingMapsDisabledValidator,
  v.object({
    enabled: v.literal(true),
    policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
    learningVoidId: v.id('learningVoids'),
    profile: m2ProgressionProfileDtoValidator,
    maintenanceSchedule: m2MaintenanceCadenceProposalValidator,
  }),
)

const advanceMissionToNextLevelReturnsValidator = v.union(
  m2ExpandingMapsDisabledValidator,
  v.object({
    enabled: v.literal(true),
    policyVersion: v.literal(LEARN_M2_EXPANDING_MAPS_VERSION),
    replayed: v.boolean(),
    parentLearningVoidId: v.id('learningVoids'),
    childLearningVoidId: v.id('learningVoids'),
    childBlueprintRevisionId: v.union(v.id('learnBlueprintRevisions'), v.null()),
    parentProfile: m2ProgressionProfileDtoValidator,
    childProfile: m2ProgressionProfileDtoValidator,
    nextLevelSpec: m2NextLevelSeedSpecValidator,
    inheritedConceptMappings: v.array(m2InheritedMappingSummaryValidator),
    skippedCapabilitiesCount: m2SkippedCapabilitiesCountValidator,
  }),
)

/**
 * Evaluates live completion readiness for an owned Learning Void and returns
 * verified capabilities, exact approved Concept Identity prerequisites eligible
 * for carry-forward, the Level N+1 proposal, and FSRS-7 maintenance recall cadence.
 */
export const getMissionProgressionProposal = query({
  args: {
    learningVoidId: v.id('learningVoids'),
    nowUtcMs: v.optional(v.number()),
  },
  returns: getMissionProgressionProposalReturnsValidator,
  handler: async (ctx, args) => {
    if (!isLearnM2ExpandingMapsEnabled()) {
      return disabledResponse()
    }
    const userId = await requireLearnV2QueryAccess(ctx)
    const nowUtcMs = assertValidNowUtcMs(args.nowUtcMs)

    const snapshot = await loadLiveMissionProgressionSnapshotInTx(
      ctx,
      userId,
      args.learningVoidId,
      nowUtcMs,
    )

    const progressionStatus: M2ProgressionStatus = snapshot.existingProfile?.advancedToLearningVoidId
      ? 'advanced'
      : snapshot.existingProfile?.progressionStatus
        ?? (snapshot.currentLifecycle === 'maintenance'
          ? 'maintenance'
          : snapshot.readinessResult.readiness.eligibleForProgression
            ? 'ready_for_progression'
            : 'in_progress')

    const response = {
      enabled: true as const,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      learningVoidId: snapshot.learningVoid._id,
      subjectTitle: sanitizeExpandingMapsText(snapshot.learningVoid.title, 'Untitled Subject', M2_EXPANDING_MAPS_LIMITS.maxTitleCodeUnits),
      voidStatus: snapshot.learningVoid.status,
      currentLifecycle: snapshot.currentLifecycle,
      currentLevel: snapshot.currentLevel,
      currentDepth: snapshot.currentDepth,
      progressionStatus,
      profileRevision: snapshot.existingProfile?.revision ?? null,
      parentLearningVoidId: snapshot.existingProfile?.parentLearningVoidId ?? null,
      advancedToLearningVoidId: snapshot.existingProfile?.advancedToLearningVoidId ?? null,
      readiness: snapshot.readinessResult.readiness,
      verifiedCapabilities: [...snapshot.readinessResult.verifiedCapabilities],
      carriedPrerequisites: [...snapshot.readinessResult.carriedPrerequisites],
      nextLevelProposal: snapshot.nextLevelProposal,
      maintenanceProposal: snapshot.maintenanceProposal,
    }

    assertNoOwnerOrDigestLeak(response, userId, 'getMissionProgressionProposal')
    return response
  },
})

/**
 * Transitions a completed/eligible owned Learning Void into `maintenance`
 * lifecycle with an FSRS-7 periodic recall cadence, preserving all existing
 * mastery records, historical sessions, and FSRS-7 review clocks untouched.
 */
export const moveMissionToMaintenance = mutation({
  args: {
    learningVoidId: v.id('learningVoids'),
    maintenanceCadenceDays: v.optional(v.number()),
    targetWeeklyMinutes: v.optional(v.number()),
    expectedProfileRevision: v.optional(v.number()),
    nowUtcMs: v.optional(v.number()),
  },
  returns: moveMissionToMaintenanceReturnsValidator,
  handler: async (ctx, args) => {
    if (!isLearnM2ExpandingMapsEnabled()) {
      return disabledResponse()
    }
    const userId = await requireLearnV2MutationAccess(ctx)

    // Cheap pre-DB validation (`G-02`).
    const overrideCadenceDays = assertValidCadenceDays(args.maintenanceCadenceDays)
    const validatedTargetWeeklyMinutes = assertValidMaintenanceWeeklyMinutes(args.targetWeeklyMinutes)
    const expectedProfileRevision = assertValidExpectedProfileRevision(args.expectedProfileRevision)
    const nowUtcMs = assertValidNowUtcMs(args.nowUtcMs)

    const snapshot = await loadLiveMissionProgressionSnapshotInTx(
      ctx,
      userId,
      args.learningVoidId,
      nowUtcMs,
      { overrideCadenceDays },
    )

    if (!snapshot.readinessResult.readiness.eligibleForProgression) {
      throw new LearnInputValidationError(
        `Mission is not eligible to move to maintenance (${snapshot.readinessResult.readiness.blockingReason ?? 'incomplete_objectives'})`,
      )
    }

    const existing = snapshot.existingProfile
    const currentRevision = existing?.revision ?? 0
    if (expectedProfileRevision !== undefined && currentRevision !== expectedProfileRevision) {
      throw new LearnInputValidationError(
        `Optimistic portfolio profile revision conflict: expected ${expectedProfileRevision}, found ${currentRevision}`,
      )
    }

    // Fail-closed pre-bootstrap `users` verification + atomic M2 owner marker stamp (`G-05`).
    await markOwnerHasM2DailyLoopRecordsOrFailInTx(ctx, userId)

    const now = Date.now()
    const cadenceDays = snapshot.maintenanceProposal.recommendedCadenceDays
    const weeklyMinutes = validatedTargetWeeklyMinutes
      ?? snapshot.maintenanceProposal.recommendedWeeklyMaintenanceMinutes
    const nextProgressionStatus: M2ProgressionStatus = existing?.advancedToLearningVoidId
      ? 'advanced'
      : 'maintenance'

    let savedId: Id<'learnSubjectPortfolioProfiles'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        lifecycle: 'maintenance',
        progressionLevel: existing.progressionLevel ?? snapshot.currentLevel,
        progressionStatus: nextProgressionStatus,
        maintenanceCadenceDays: cadenceDays,
        targetWeeklyMinutes: weeklyMinutes,
        targetDepth: existing.targetDepth ?? snapshot.currentDepth,
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedId = existing._id
    } else {
      savedId = await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        learningVoidId: snapshot.learningVoid._id,
        lifecycle: 'maintenance',
        priority: 'medium',
        targetWeeklyMinutes: weeklyMinutes,
        progressionLevel: snapshot.currentLevel,
        progressionStatus: nextProgressionStatus,
        maintenanceCadenceDays: cadenceDays,
        targetDepth: snapshot.currentDepth,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }

    const saved = (await ctx.db.get(savedId))!
    const response = {
      enabled: true as const,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      learningVoidId: snapshot.learningVoid._id,
      profile: projectProgressionProfileDto(saved),
      maintenanceSchedule: snapshot.maintenanceProposal,
    }

    assertNoOwnerOrDigestLeak(response, userId, 'moveMissionToMaintenance')
    return response
  },
})

/**
 * Advances a completed/eligible owned Learning Void to Level N+1 idempotently:
 * - Never mutates or deletes the completed Level N void or its mastery proofs.
 * - Reuses the parent void's folder/owner scope cleanly.
 * - Carries verified exact Concept Identity proof forward via
 *   `inheritApprovedConceptMappingInTx`, fail-closed skipping disputed,
 *   revoked, non-exact (`related`), or canonically-withdrawn source-lineage proofs.
 * - Stamps `learnSubjectPortfolioProfiles` on both parent (`maintenance` or
 *   `archived`) and child (`active`, `progressionLevel: N + 1`, `parentLearningVoidId`).
 */
export const advanceMissionToNextLevel = mutation({
  args: {
    learningVoidId: v.id('learningVoids'),
    idempotencyKey: v.string(),
    parentLifecycleAfterAdvance: m2ParentPostAdvanceLifecycleValidator,
    nextTitle: v.optional(v.string()),
    targetWeeklyMinutes: v.optional(v.number()),
    maintenanceCadenceDays: v.optional(v.number()),
    expectedProfileRevision: v.optional(v.number()),
    nowUtcMs: v.optional(v.number()),
  },
  returns: advanceMissionToNextLevelReturnsValidator,
  handler: async (ctx, args) => {
    if (!isLearnM2ExpandingMapsEnabled()) {
      return disabledResponse()
    }
    const userId = await requireLearnV2MutationAccess(ctx)

    // Cheap pre-DB validation (`G-02`).
    let normalizedIdempotencyKey: string
    try {
      normalizedIdempotencyKey = normalizeExpandingMapsIdempotencyKey(args.idempotencyKey)
    } catch (error) {
      throw new LearnInputValidationError(error instanceof Error ? error.message : 'Invalid idempotencyKey')
    }
    const normalizedNextTitle = assertValidOptionalNextTitle(args.nextTitle)
    const validatedTargetWeeklyMinutes = assertValidActiveWeeklyMinutes(args.targetWeeklyMinutes)
    const overrideCadenceDays = assertValidCadenceDays(args.maintenanceCadenceDays)
    const expectedProfileRevision = assertValidExpectedProfileRevision(args.expectedProfileRevision)
    const nowUtcMs = assertValidNowUtcMs(args.nowUtcMs)

    const requestDigest = sha256LearnDigest({
      command: 'advanceMissionToNextLevel',
      learningVoidId: String(args.learningVoidId),
      parentLifecycleAfterAdvance: args.parentLifecycleAfterAdvance,
      nextTitle: normalizedNextTitle ?? null,
      targetWeeklyMinutes: validatedTargetWeeklyMinutes ?? null,
      maintenanceCadenceDays: overrideCadenceDays ?? null,
    })

    const snapshot = await loadLiveMissionProgressionSnapshotInTx(
      ctx,
      userId,
      args.learningVoidId,
      nowUtcMs,
      {
        overrideCadenceDays,
        nextTitleOverride: normalizedNextTitle,
      },
    )

    const existing = snapshot.existingProfile

    // Idempotency / double-click guard: never create duplicate Level N+1 voids.
    if (existing?.advancedToLearningVoidId !== undefined) {
      if (
        existing.advanceIdempotencyKey === normalizedIdempotencyKey
        && existing.advanceRequestDigest !== undefined
        && existing.advanceRequestDigest !== requestDigest
      ) {
        throw new LearnInputValidationError(
          'Idempotency key already used with different advanceMissionToNextLevel parameters',
        )
      }
      const replayResponse = await buildReplayAdvanceResponseInTx(
        ctx,
        userId,
        snapshot.learningVoid,
        existing,
        existing.advancedToLearningVoidId,
        snapshot,
      )
      assertNoOwnerOrDigestLeak(replayResponse, userId, 'advanceMissionToNextLevel.replay')
      return replayResponse
    }

    const existingChildren = await ctx.db
      .query('learnSubjectPortfolioProfiles')
      .withIndex('by_userId_and_parentLearningVoidId', q =>
        q.eq('userId', userId).eq('parentLearningVoidId', snapshot.learningVoid._id),
      )
      .take(2)
    if (existingChildren.length > 0 && existing) {
      const replayResponse = await buildReplayAdvanceResponseInTx(
        ctx,
        userId,
        snapshot.learningVoid,
        existing,
        existingChildren[0]!.learningVoidId,
        snapshot,
      )
      assertNoOwnerOrDigestLeak(replayResponse, userId, 'advanceMissionToNextLevel.replayChild')
      return replayResponse
    }

    if (!snapshot.readinessResult.readiness.eligibleForProgression) {
      throw new LearnInputValidationError(
        `Mission is not eligible to advance to the next level (${snapshot.readinessResult.readiness.blockingReason ?? 'incomplete_objectives'})`,
      )
    }
    if (snapshot.currentLevel >= M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel) {
      throw new LearnInputValidationError(
        `Mission has already reached the maximum progression level (${M2_EXPANDING_MAPS_LIMITS.maxProgressionLevel})`,
      )
    }

    const currentRevision = existing?.revision ?? 0
    if (expectedProfileRevision !== undefined && currentRevision !== expectedProfileRevision) {
      throw new LearnInputValidationError(
        `Optimistic portfolio profile revision conflict: expected ${expectedProfileRevision}, found ${currentRevision}`,
      )
    }

    // Authoritative subject + total portfolio admission check before creating the child Learning Void.
    // Excluding the parent void accounts for the parent transitioning to `maintenance` or `archived`
    // while still enforcing tier active-subject limits (when parent was already inactive) AND the
    // 64-row total portfolio ceiling (`creatingNewSubject: true`).
    if (isLearnM3BillingEnabled()) {
      await assertSubjectEnrollmentQuotaInTx(ctx, userId, {
        excludingLearningVoidId: snapshot.learningVoid._id,
        creatingNewSubject: true,
      })
    }

    // Fail-closed pre-bootstrap `users` verification + atomic M2 owner marker stamp (`G-05`).
    await markOwnerHasM2DailyLoopRecordsOrFailInTx(ctx, userId)

    const now = Date.now()
    const nextLevelSpec = snapshot.nextLevelProposal

    // 1. Create the Level N+1 Learning Void cleanly in the same folder/owner scope
    //    without mutating or deleting the completed Level N parent void.
    const childLearningVoidId = await ctx.db.insert('learningVoids', {
      userId,
      folderId: snapshot.learningVoid.folderId,
      title: nextLevelSpec.proposedTitle,
      status: 'draft',
      revision: 1,
      lastIdempotencyKey: normalizedIdempotencyKey,
      createdAt: now,
      updatedAt: now,
    })

    // 2. Carry forward verified, live, non-disputed, non-withdrawn exact Concept
    //    Identity mappings via canonical `inheritApprovedConceptMappingInTx`.
    const carriedCandidates = snapshot.readinessResult.carriedPrerequisites
      .slice(0, LEARN_CONCEPT_IDENTITY_LIMITS.maxObjectivesPerBlueprint)
      .flatMap((prereq) => {
        const evaluated = snapshot.evaluatedByObjectiveId.get(prereq.sourceObjectiveId)
        if (
          !evaluated
          || !evaluated.resolvedMapping
          || !evaluated.readinessInput.sourceLineageLive
          || evaluated.readinessInput.hasOpenKnowledgeDispute
          || evaluated.resolvedMapping.mapping.relation !== 'exact'
          || evaluated.resolvedMapping.mapping.state !== 'approved'
          || !evaluated.resolvedMapping.definitionUnchanged
          || !evaluated.resolvedMapping.demandUnchanged
        ) {
          return []
        }
        return [{ prereq, evaluated, resolved: evaluated.resolvedMapping }]
      })

    const inheritedConceptMappings: Array<{
      mappingId: string
      sourceMappingId: string
      sourceObjectiveId: string
      targetObjectiveId: string
      conceptId: string
      conceptKey: string
      conceptLabel: string
      capabilityId: string
      capabilityKey: string
      capabilityOperation: string
    }> = []

    const childBlueprintId = await ctx.db.insert('learnBlueprints', {
      userId,
      learningVoidId: childLearningVoidId,
      revision: carriedCandidates.length > 0 ? 2 : 1,
      createdAt: now,
    })

    if (carriedCandidates.length > 0) {
      // Revision 1 (superseded) anchors immutable carried prerequisite objectives and
      // approved clone-inheritance mappings separately from Revision 2 so the editable
      // generation draft remains empty for `learnV2Blueprints.startBlueprintGeneration`.
      const lineageBlueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
        userId,
        blueprintId: childBlueprintId,
        learningVoidId: childLearningVoidId,
        revision: 1,
        recordRevision: 1,
        status: 'superseded',
        desiredDepth: nextLevelSpec.blueprintDesiredDepth,
        ...(snapshot.activeBlueprint?.mode !== undefined ? { mode: snapshot.activeBlueprint.mode } : {}),
        ...(snapshot.activeBlueprint?.sourcePolicy !== undefined ? { sourcePolicy: snapshot.activeBlueprint.sourcePolicy } : {}),
        ...(snapshot.activeBlueprint?.sessionMinutes !== undefined ? { sessionMinutes: snapshot.activeBlueprint.sessionMinutes } : {}),
        createdAt: now,
        updatedAt: now,
      })

      for (let index = 0; index < carriedCandidates.length; index++) {
        const { prereq, evaluated, resolved } = carriedCandidates[index]!
        const sourceObjective = evaluated.objective

        // Preserve exact depth & sourceClonedFromObjectiveId required by
        // `inheritApprovedConceptMappingInTx`, while intentionally omitting
        // `assessmentContract` so zero prior rubrics/criteria are duplicated (Learn #20).
        const targetObjectiveId = await ctx.db.insert('learnObjectives', {
          userId,
          blueprintRevisionId: lineageBlueprintRevisionId,
          ...(sourceObjective.stableKey !== undefined ? { stableKey: sourceObjective.stableKey } : {}),
          sourceClonedFromObjectiveId: sourceObjective._id,
          order: index,
          title: sanitizeExpandingMapsText(sourceObjective.title, 'Carried prerequisite'),
          ...(sourceObjective.capability !== undefined ? { capability: sourceObjective.capability } : {}),
          ...(sourceObjective.depth !== undefined ? { depth: sourceObjective.depth } : {}),
        })

        const targetObjectiveDoc = (await ctx.db.get(targetObjectiveId))!
        const targetSubjectDigest = computeObjectiveSubjectDigest(targetObjectiveDoc)
        const inheritKey = `expand-map:${sha256LearnHex(
          `${userId}:${snapshot.learningVoid._id}:${childLearningVoidId}:${resolved.mapping._id}:${targetObjectiveId}`,
        ).slice(0, 48)}`

        const receipt = await inheritApprovedConceptMappingInTx(ctx, userId, {
          sourceMappingId: resolved.mapping._id,
          sourceObjectiveId: sourceObjective._id,
          targetObjectiveId,
          targetSubjectKey: `objective:${targetObjectiveId}`,
          targetSubjectRevision: 1,
          targetSubjectDigest,
          targetDemandDigest: resolved.capability.demandDigest,
          coveredCriterionKeys: resolved.mapping.coveredCriterionKeys,
          idempotencyKey: inheritKey,
          now,
        })

        inheritedConceptMappings.push({
          mappingId: String(receipt.mappingId),
          sourceMappingId: String(resolved.mapping._id),
          sourceObjectiveId: String(sourceObjective._id),
          targetObjectiveId: String(targetObjectiveId),
          conceptId: prereq.conceptId,
          conceptKey: prereq.conceptKey,
          conceptLabel: prereq.conceptLabel,
          capabilityId: prereq.capabilityId,
          capabilityKey: prereq.capabilityKey,
          capabilityOperation: prereq.capabilityOperation,
        })
      }
    }

    const childBlueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', {
      userId,
      blueprintId: childBlueprintId,
      learningVoidId: childLearningVoidId,
      revision: carriedCandidates.length > 0 ? 2 : 1,
      recordRevision: 1,
      status: 'draft',
      desiredDepth: nextLevelSpec.blueprintDesiredDepth,
      ...(snapshot.activeBlueprint?.mode !== undefined ? { mode: snapshot.activeBlueprint.mode } : {}),
      ...(snapshot.activeBlueprint?.sourcePolicy !== undefined ? { sourcePolicy: snapshot.activeBlueprint.sourcePolicy } : {}),
      ...(snapshot.activeBlueprint?.sessionMinutes !== undefined ? { sessionMinutes: snapshot.activeBlueprint.sessionMinutes } : {}),
      createdAt: now,
      updatedAt: now,
    })

    const carriedConceptKeys = [...new Set(inheritedConceptMappings.map(m => m.conceptKey))]

    // 3. Stamp parent `learnSubjectPortfolioProfiles` (`maintenance` or `archived`
    //    per explicit choice, `progressionStatus: 'advanced'`, `advancedToLearningVoidId`).
    const parentMaintenanceCadence = args.parentLifecycleAfterAdvance === 'maintenance'
      ? snapshot.maintenanceProposal.recommendedCadenceDays
      : existing?.maintenanceCadenceDays
    const parentTargetWeeklyMinutes = args.parentLifecycleAfterAdvance === 'maintenance'
      ? (existing?.targetWeeklyMinutes ?? snapshot.maintenanceProposal.recommendedWeeklyMaintenanceMinutes)
      : existing?.targetWeeklyMinutes

    let savedParentProfileId: Id<'learnSubjectPortfolioProfiles'>
    if (existing) {
      await ctx.db.patch(existing._id, {
        lifecycle: args.parentLifecycleAfterAdvance,
        progressionLevel: existing.progressionLevel ?? snapshot.currentLevel,
        progressionStatus: 'advanced',
        advancedToLearningVoidId: childLearningVoidId,
        advanceIdempotencyKey: normalizedIdempotencyKey,
        advanceRequestDigest: requestDigest,
        ...(parentMaintenanceCadence !== undefined ? { maintenanceCadenceDays: parentMaintenanceCadence } : {}),
        ...(parentTargetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: parentTargetWeeklyMinutes } : {}),
        targetDepth: existing.targetDepth ?? snapshot.currentDepth,
        revision: existing.revision + 1,
        updatedAt: now,
      })
      savedParentProfileId = existing._id
    } else {
      savedParentProfileId = await ctx.db.insert('learnSubjectPortfolioProfiles', {
        storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
        userId,
        learningVoidId: snapshot.learningVoid._id,
        lifecycle: args.parentLifecycleAfterAdvance,
        priority: 'medium',
        ...(parentTargetWeeklyMinutes !== undefined ? { targetWeeklyMinutes: parentTargetWeeklyMinutes } : {}),
        progressionLevel: snapshot.currentLevel,
        progressionStatus: 'advanced',
        ...(parentMaintenanceCadence !== undefined ? { maintenanceCadenceDays: parentMaintenanceCadence } : {}),
        advancedToLearningVoidId: childLearningVoidId,
        advanceIdempotencyKey: normalizedIdempotencyKey,
        advanceRequestDigest: requestDigest,
        targetDepth: snapshot.currentDepth,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
    }

    // 4. Stamp child `learnSubjectPortfolioProfiles` (`active`, `progressionLevel: N + 1`,
    //    `parentLearningVoidId`, `targetDepth`, `carriedConceptKeys`).
    const childWeeklyMinutes = validatedTargetWeeklyMinutes
      ?? nextLevelSpec.recommendedWeeklyMinutes
      ?? M2_DEFAULT_ACTIVE_WEEKLY_MINUTES
    const savedChildProfileId = await ctx.db.insert('learnSubjectPortfolioProfiles', {
      storageVersion: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
      userId,
      learningVoidId: childLearningVoidId,
      lifecycle: 'active',
      priority: existing?.priority ?? 'medium',
      targetWeeklyMinutes: childWeeklyMinutes,
      progressionLevel: nextLevelSpec.nextLevel,
      parentLearningVoidId: snapshot.learningVoid._id,
      progressionStatus: 'in_progress',
      targetDepth: nextLevelSpec.targetDepth,
      carriedConceptKeys,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })

    const [savedParentProfile, savedChildProfile] = await Promise.all([
      ctx.db.get(savedParentProfileId),
      ctx.db.get(savedChildProfileId),
    ])

    const response = {
      enabled: true as const,
      policyVersion: LEARN_M2_EXPANDING_MAPS_POLICY_VERSION,
      replayed: false,
      parentLearningVoidId: snapshot.learningVoid._id,
      childLearningVoidId,
      childBlueprintRevisionId,
      parentProfile: projectProgressionProfileDto(savedParentProfile!),
      childProfile: projectProgressionProfileDto(savedChildProfile!),
      nextLevelSpec,
      inheritedConceptMappings,
      skippedCapabilitiesCount: {
        withdrawn: snapshot.readinessResult.readiness.excludedWithdrawnCount,
        disputed: snapshot.readinessResult.readiness.excludedDisputedCount,
        nonExactOrUnmapped: snapshot.readinessResult.readiness.excludedNonExactCount,
      },
    }

    assertNoOwnerOrDigestLeak(response, userId, 'advanceMissionToNextLevel')
    return response
  },
})
