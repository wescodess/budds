import { v } from 'convex/values'
import {
  buildStudyScheduleIcs,
  buildStudyScheduleIcsFilename,
  LEARN_M2_ICS_EXPORT_VERSION,
  LEARN_M2_ICS_MAX_SESSIONS,
  LEARN_M2_ICS_MIME_TYPE,
  studyScheduleIcsExportResponseValidator,
  type IcsSessionPurposeLabel,
  type StudyScheduleIcsEventInput,
} from '../shared/learn-m2-ics-export'
import {
  buildVerifiedAcademicTranscript,
  sanitizeTranscriptText,
  verifiedAcademicTranscriptExportValidator,
  type BuildTranscriptCapabilityInput,
  type BuildTranscriptSubjectInput,
} from '../shared/learn-m2-transcript-export'
import { LearnAccessError, LearnInputValidationError } from '../shared/learn-v2-errors'
import type { Doc, Id } from './_generated/dataModel'
import { requireAuth } from './lib/auth'
import { getLiveFolder } from './lib/folderAncestry'
import {
  buildConceptTargetKey,
  resolveApprovedConceptMappingInTx as resolveCanonicalExactConceptMappingInTx,
} from './lib/learnConceptIdentity'
import { isDownstreamPublicSourceWithdrawn } from './lib/learnPhaseGDownstreamAuthority'
import { hasStoredPilotScope } from './lib/learnV2PilotBoundary'
import { readLearnSessionFromOriginal } from './lib/learnV2SessionStates'
import { query, type QueryCtx } from './lib/pilotSpaceFunctions'

const DEFAULT_ICS_LIMIT = 100
const MAX_ACTIVE_PLANS_PER_VOID = 8
const MAX_TRANSCRIPT_VOIDS = 64
const MAX_LADDER_RECORDS_PER_VOID = 128
const MAX_MASTERY_RECORDS_PER_BLUEPRINT = 128
const MAX_MAPPINGS_PER_OBJECTIVE = 8
const MAX_OBJECTIVE_SOURCES_SCAN = 16
const MAX_LADDER_DEPS_SCAN = 64
const MAX_CONCEPT_DEPS_SCAN = 64
const MAX_OPEN_DISPUTES_SCAN = 32
const MAX_SUBMISSION_LINKS_SCAN = 16
const MAX_V1_ATTEMPTS_SCAN = 64
const MAX_PINNED_ATTEMPT_SNAPSHOTS = 64
const MAX_LADDER_BASIS_ATTEMPTS_SCAN = 16
const MAX_ICS_STATUS_SCAN = 1_000
const V1_MASTERY_PASSING_SCORE_PERCENT = 80
const MAX_ICS_CALENDAR_NAME_CODE_UNITS = 120
const DEFAULT_SESSION_DURATION_MINUTES = 30
const INTERNAL_SHA256_RE = /\bsha256:[0-9a-f]{64}\b/iu

const EXPORTABLE_SESSION_STATUSES = new Set<Doc<'studySessions'>['status']>([
  'planned',
  'ready',
  'in_progress',
])

const EXPORTABLE_SESSION_STATUS_LIST = ['planned', 'ready', 'in_progress'] as const

function validateIcsExportArgs(args: {
  fromUtcMs?: number
  toUtcMs?: number
  limit?: number
}): {
  readonly fromUtcMs: number | undefined
  readonly toUtcMs: number | undefined
  readonly limit: number
} {
  const limit = args.limit ?? DEFAULT_ICS_LIMIT
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEARN_M2_ICS_MAX_SESSIONS) {
    throw new LearnInputValidationError(
      `limit must be an integer between 1 and ${LEARN_M2_ICS_MAX_SESSIONS}`,
    )
  }
  if (args.fromUtcMs !== undefined && (!Number.isFinite(args.fromUtcMs) || args.fromUtcMs < 0)) {
    throw new LearnInputValidationError('fromUtcMs must be a non-negative finite timestamp')
  }
  if (args.toUtcMs !== undefined && (!Number.isFinite(args.toUtcMs) || args.toUtcMs < 0)) {
    throw new LearnInputValidationError('toUtcMs must be a non-negative finite timestamp')
  }
  if (args.fromUtcMs !== undefined && args.toUtcMs !== undefined && args.fromUtcMs > args.toUtcMs) {
    throw new LearnInputValidationError('fromUtcMs must be less than or equal to toUtcMs')
  }
  return {
    fromUtcMs: args.fromUtcMs !== undefined ? Math.trunc(args.fromUtcMs) : undefined,
    toUtcMs: args.toUtcMs !== undefined ? Math.trunc(args.toUtcMs) : undefined,
    limit,
  }
}

function mapSessionPurposeLabel(session: Doc<'studySessions'>): IcsSessionPurposeLabel {
  if (session.assessmentPurpose === 'retained_transfer' || session.placementKind === 'retained_review') {
    return 'Retained transfer check'
  }
  if (session.assessmentPurpose === 'independent_application') {
    return 'Independent application'
  }
  if (session.assessmentPurpose === 'calibration') {
    return 'Calibration check'
  }
  if (session.teachingPurpose === 'remediation') {
    return 'Prerequisite review'
  }
  if (session.placementKind === 'review' || session.teachingPurpose === 'review') {
    return 'Review session'
  }
  return 'Study session'
}

function resolveSessionEndAt(session: Doc<'studySessions'>): number {
  const durationMinutes = session.effectiveDurationMinutes
    ?? session.originalEstimatedMinutes
    ?? DEFAULT_SESSION_DURATION_MINUTES
  const fallbackEnd = session.scheduledStartAt + Math.max(1, durationMinutes) * 60_000
  if (session.scheduledEndAt !== undefined && session.scheduledEndAt > session.scheduledStartAt) {
    return session.scheduledEndAt
  }
  return fallbackEnd
}

function assertNoOwnerOrDigestLeak(value: string, ownerId: string, fieldName: string): void {
  if (ownerId.length > 0 && value.includes(ownerId)) {
    throw new LearnInputValidationError(`Export blocked owner identifier leak in ${fieldName}`)
  }
  if (INTERNAL_SHA256_RE.test(value)) {
    throw new LearnInputValidationError(`Export blocked internal digest leak in ${fieldName}`)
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
  ctx: QueryCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  snapshotId: Id<'learnSourceSnapshots'>,
): Promise<{ readonly live: boolean, readonly withdrawn: boolean }> {
  const snapshot = await ctx.db.get(snapshotId)
  const identity = snapshot?.sourceIdentityId ? await ctx.db.get(snapshot.sourceIdentityId) : null
  const canonicallyWithdrawn = snapshot !== null
    && snapshot.rightsStatus === 'permitted'
    && await isDownstreamPublicSourceWithdrawn(ctx, snapshot, identity, { learningVoid })
  if (canonicallyWithdrawn || isSnapshotWithdrawnOrProhibited(snapshot, identity, userId)) {
    return { live: false, withdrawn: true }
  }
  const live = isSnapshotLiveForOwner(snapshot, identity, userId, learningVoid._id)
  return { live, withdrawn: !live }
}

function parsePinnedSourceSnapshotIds(
  ctx: QueryCtx,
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
 * Live rights, withdrawal, and invalidation check (`G-01`) for a verified
 * transcript capability. Fails closed if any pinned ladder/concept/attempt
 * source dependency is invalidated/withdrawn or if the objective's backing
 * sources have been withdrawn/prohibited/purged.
 */
async function isCapabilitySourceLineageLiveInTx(
  ctx: QueryCtx,
  userId: string,
  learningVoid: Doc<'learningVoids'>,
  objectiveId: Id<'learnObjectives'>,
  ladderRecord: Doc<'learnMasteryLadderRecords'> | null,
  conceptId: Id<'learnConcepts'> | null,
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

  for (const snapshotId of extraSourceSnapshotIds) {
    if (!(await verifySnapshotLive(snapshotId))) return false
  }

  // Validate bounded owner-scoped `learnResponseEvidenceLinks` for every
  // qualifying submission regardless of capability flags (Learn Standard #2).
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
      if (
        (dep.dependencyKind === 'source_snapshot' || dep.dependencyKind === 'source_excerpt')
        && dep.sourceSnapshotId
      ) {
        if (!(await verifySnapshotLive(dep.sourceSnapshotId))) return false
      }
    }

    // Also validate any `sourceSnapshotIdsJson` pinned on the ladder's qualifying basis attempts.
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
      if (dep.sourceSnapshotId) {
        if (!(await verifySnapshotLive(dep.sourceSnapshotId))) return false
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
  if (supportingLinks.length > 0) {
    let liveCount = 0
    for (const link of supportingLinks) {
      if (!(await verifySnapshotLive(link.sourceSnapshotId))) {
        return false
      }
      liveCount += 1
    }
    if (liveCount === 0) {
      return false
    }
  }

  return true
}

async function hasOpenKnowledgeDisputeInTx(
  ctx: QueryCtx,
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

    // Bounded submission-scoped dispute resolution matching learnV2ProofOfLearning.ts.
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

/**
 * Derives immutable v1 proof metadata strictly from qualifying unassisted
 * attempts (never mutable `lastAttemptAt` / `updatedAt` and never reading
 * learner response text, rubrics, or `criterionResultsJson`). Fails closed
 * (`coverageComplete: false`) if the bounded scan hits its cap without seeing
 * a revocation boundary, so retained dates never drift and submission-scoped
 * disputes beyond the scan cap are never missed.
 */
async function resolveV1ProofEvidenceInTx(
  ctx: QueryCtx,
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
    // Stop scanning across a prior revocation boundary so older passes (and
    // historical pre-revocation dates/submissions) before a `needs_review`
    // transition are never reused.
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

/**
 * Resolves ONLY an unambiguous canonical exact-equivalence concept mapping
 * (`relation === 'exact'`, verified `demandDigest`, active concept) via the
 * authoritative resolver in `learnConceptIdentity.ts`. Non-exact (`related`,
 * `narrower`, `broader`, `overlaps`), ambiguous, or mismatched-demand mappings
 * return `null` so the transcript preserves objective-level attribution.
 */
async function resolveApprovedConceptMappingInTx(
  ctx: QueryCtx,
  userId: string,
  objectiveId: Id<'learnObjectives'>,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
): Promise<{
  readonly concept: Doc<'learnConcepts'>
  readonly capability: Doc<'learnConceptCapabilities'>
  readonly targetKey: string
} | null> {
  const mappings = await ctx.db
    .query('learnConceptMappings')
    .withIndex('by_userId_and_objectiveId', q =>
      q.eq('userId', userId).eq('objectiveId', objectiveId),
    )
    .take(MAX_MAPPINGS_PER_OBJECTIVE + 1)

  if (mappings.length > MAX_MAPPINGS_PER_OBJECTIVE) {
    return null
  }

  const subjectKeys = new Set<string>()
  for (const mapping of mappings) {
    if (mapping.state !== 'approved') continue
    if (mapping.subjectKind !== 'blueprint_objective') continue
    if (mapping.blueprintRevisionId !== undefined && mapping.blueprintRevisionId !== blueprintRevisionId) continue
    subjectKeys.add(mapping.subjectKey)
  }

  if (subjectKeys.size === 0) {
    return null
  }

  const resolvedEntries: Array<{
    readonly concept: Doc<'learnConcepts'>
    readonly capability: Doc<'learnConceptCapabilities'>
    readonly targetKey: string
  }> = []

  for (const subjectKey of subjectKeys) {
    const resolution = await resolveCanonicalExactConceptMappingInTx(ctx, userId, { subjectKey })
    if (resolution.status === 'ambiguous') {
      return null
    }
    if (resolution.status !== 'resolved') {
      continue
    }
    if (
      resolution.mapping.objectiveId !== objectiveId
      || (
        resolution.mapping.blueprintRevisionId !== undefined
        && resolution.mapping.blueprintRevisionId !== blueprintRevisionId
      )
    ) {
      continue
    }
    resolvedEntries.push({
      concept: resolution.concept,
      capability: resolution.capability,
      targetKey: resolution.targetKey,
    })
  }

  if (resolvedEntries.length !== 1) {
    return null
  }

  const only = resolvedEntries[0]!
  return {
    concept: only.concept,
    capability: only.capability,
    targetKey: buildConceptTargetKey(only.concept._id, only.capability._id),
  }
}

/**
 * Exports the authenticated learner's scheduled study sessions as a standards-compliant
 * RFC 5545 `.ics` calendar file. Strictly owner-scoped and allowlist-projected (schedule
 * metadata only; zero private source excerpts, learner drafts, or assessment content).
 */
export const exportStudyScheduleIcs = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
    fromUtcMs: v.optional(v.number()),
    toUtcMs: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  returns: studyScheduleIcsExportResponseValidator,
  handler: async (ctx, args) => {
    // Cheap pre-DB short-circuit on malformed bounds/limits (G-02).
    const validated = validateIcsExportArgs(args)
    const userId = await requireAuth(ctx)

    const folderLiveCache = new Map<string, boolean>()
    const isFolderLive = async (folderId: Id<'folders'>): Promise<boolean> => {
      const key = String(folderId)
      const cached = folderLiveCache.get(key)
      if (cached !== undefined) return cached
      const live = (await getLiveFolder(ctx, userId, folderId)) !== null
      folderLiveCache.set(key, live)
      return live
    }

    const sessionById = new Map<string, {
      session: Doc<'studySessions'>
      voidTitle: string
    }>()
    let subjectFilterTitle: string | undefined

    if (args.learningVoidId !== undefined) {
      const learningVoid = await ctx.db.get(args.learningVoidId)
      if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) {
        throw new LearnAccessError('Learning Void not found for authenticated owner')
      }
      if (!(await isFolderLive(learningVoid.folderId))) {
        throw new LearnAccessError('Learning Void folder is not active')
      }
      subjectFilterTitle = sanitizeTranscriptText(learningVoid.title, 'Study Schedule', 200)

      if (learningVoid.status !== 'archived') {
        const planRevisionIds = new Set<Id<'studyPlanRevisions'>>()
        const [plans, activeRevs, acceptedRevs] = await Promise.all([
          ctx.db
            .query('studyPlans')
            .withIndex('by_userId_and_learningVoidId', q =>
              q.eq('userId', userId).eq('learningVoidId', learningVoid._id),
            )
            .take(4),
          ctx.db
            .query('studyPlanRevisions')
            .withIndex('by_userId_and_learningVoidId_and_status', q =>
              q.eq('userId', userId).eq('learningVoidId', learningVoid._id).eq('status', 'active'),
            )
            .take(MAX_ACTIVE_PLANS_PER_VOID),
          ctx.db
            .query('studyPlanRevisions')
            .withIndex('by_userId_and_learningVoidId_and_status', q =>
              q.eq('userId', userId).eq('learningVoidId', learningVoid._id).eq('status', 'accepted'),
            )
            .take(MAX_ACTIVE_PLANS_PER_VOID),
        ])

        for (const rev of [...activeRevs, ...acceptedRevs]) {
          if (!hasStoredPilotScope(rev)) {
            planRevisionIds.add(rev._id)
          }
        }
        for (const plan of plans) {
          if (hasStoredPilotScope(plan) || !plan.activeRevisionId) continue
          if (planRevisionIds.has(plan.activeRevisionId)) continue
          const rev = await ctx.db.get(plan.activeRevisionId)
          if (
            rev
            && rev.userId === userId
            && rev.learningVoidId === learningVoid._id
            && !hasStoredPilotScope(rev)
            && (rev.status === 'active' || rev.status === 'accepted')
          ) {
            planRevisionIds.add(rev._id)
          }
        }

        if (planRevisionIds.size > 0) {
          // Query by status index so completed/cancelled/missed sessions are
          // excluded at the index level BEFORE applying `validated.limit`.
          for (const status of EXPORTABLE_SESSION_STATUS_LIST) {
            const statusQuery = ctx.db
              .query('studySessions')
              .withIndex('by_owner_status_pilot_scheduledStartAt', (q) => {
                const base = q.eq('userId', userId).eq('status', status).eq('pilotScoped', undefined)
                if (validated.fromUtcMs !== undefined && validated.toUtcMs !== undefined) {
                  return base.gte('scheduledStartAt', validated.fromUtcMs).lte('scheduledStartAt', validated.toUtcMs)
                }
                if (validated.fromUtcMs !== undefined) {
                  return base.gte('scheduledStartAt', validated.fromUtcMs)
                }
                if (validated.toUtcMs !== undefined) {
                  return base.lte('scheduledStartAt', validated.toUtcMs)
                }
                return base
              })

            let scanned = 0
            let matchedInStatus = 0
            for await (const rawRow of statusQuery) {
              if (++scanned > MAX_ICS_STATUS_SCAN) break
              if (!planRevisionIds.has(rawRow.studyPlanRevisionId)) continue
              const session = await readLearnSessionFromOriginal(ctx, rawRow)
              if (
                !session
                || session.userId !== userId
                || hasStoredPilotScope(session)
                || !planRevisionIds.has(session.studyPlanRevisionId)
                || !EXPORTABLE_SESSION_STATUSES.has(session.status)
              ) {
                continue
              }
              if (validated.fromUtcMs !== undefined && session.scheduledStartAt < validated.fromUtcMs) continue
              if (validated.toUtcMs !== undefined && session.scheduledStartAt > validated.toUtcMs) continue
              sessionById.set(String(session._id), {
                session,
                voidTitle: subjectFilterTitle,
              })
              if (++matchedInStatus >= validated.limit) break
            }
          }
        }
      }
    } else {
      const planCache = new Map<string, Doc<'studyPlanRevisions'> | null>()
      const voidCache = new Map<string, Doc<'learningVoids'> | null>()

      const statusBatches = await Promise.all(
        EXPORTABLE_SESSION_STATUS_LIST.map(status =>
          ctx.db
            .query('studySessions')
            .withIndex('by_owner_status_pilot_scheduledStartAt', (q) => {
              const base = q.eq('userId', userId).eq('status', status).eq('pilotScoped', undefined)
              if (validated.fromUtcMs !== undefined && validated.toUtcMs !== undefined) {
                return base.gte('scheduledStartAt', validated.fromUtcMs).lte('scheduledStartAt', validated.toUtcMs)
              }
              if (validated.fromUtcMs !== undefined) {
                return base.gte('scheduledStartAt', validated.fromUtcMs)
              }
              if (validated.toUtcMs !== undefined) {
                return base.lte('scheduledStartAt', validated.toUtcMs)
              }
              return base
            })
            .take(validated.limit),
        ),
      )

      for (const batch of statusBatches) {
        for (const rawRow of batch) {
          const session = await readLearnSessionFromOriginal(ctx, rawRow)
          if (
            !session
            || session.userId !== userId
            || hasStoredPilotScope(session)
            || !EXPORTABLE_SESSION_STATUSES.has(session.status)
          ) {
            continue
          }
          if (validated.fromUtcMs !== undefined && session.scheduledStartAt < validated.fromUtcMs) continue
          if (validated.toUtcMs !== undefined && session.scheduledStartAt > validated.toUtcMs) continue

          const planKey = String(session.studyPlanRevisionId)
          let plan = planCache.get(planKey)
          if (plan === undefined) {
            plan = await ctx.db.get(session.studyPlanRevisionId)
            planCache.set(planKey, plan)
          }
          if (
            !plan
            || plan.userId !== userId
            || hasStoredPilotScope(plan)
            || (plan.status !== 'active' && plan.status !== 'accepted')
          ) {
            continue
          }

          const voidKey = String(plan.learningVoidId)
          let learningVoid = voidCache.get(voidKey)
          if (learningVoid === undefined) {
            learningVoid = await ctx.db.get(plan.learningVoidId)
            voidCache.set(voidKey, learningVoid)
          }
          if (
            !learningVoid
            || learningVoid.userId !== userId
            || hasStoredPilotScope(learningVoid)
            || learningVoid.status === 'archived'
          ) {
            continue
          }
          if (!(await isFolderLive(learningVoid.folderId))) {
            continue
          }

          sessionById.set(String(session._id), {
            session,
            voidTitle: sanitizeTranscriptText(learningVoid.title, 'Study Session', 200),
          })
        }
      }
    }

    const sortedEntries = [...sessionById.values()]
      .sort((left, right) =>
        left.session.scheduledStartAt - right.session.scheduledStartAt
        || (String(left.session._id) < String(right.session._id) ? -1 : 1),
      )
      .slice(0, validated.limit)

    const events: StudyScheduleIcsEventInput[] = sortedEntries.map(({ session, voidTitle }) => {
      const scheduledEndAt = resolveSessionEndAt(session)
      const durationMinutes = Math.max(1, Math.round((scheduledEndAt - session.scheduledStartAt) / 60_000))
      return {
        id: String(session._id),
        subjectTitle: voidTitle,
        scheduledStartAt: session.scheduledStartAt,
        scheduledEndAt,
        purposeLabel: mapSessionPurposeLabel(session),
        durationMinutes,
      }
    })

    const calendarName = subjectFilterTitle
      ? sanitizeTranscriptText(`Budds — ${subjectFilterTitle}`, 'Budds Study Schedule', MAX_ICS_CALENDAR_NAME_CODE_UNITS)
      : 'Budds Study Schedule'

    const icsContent = buildStudyScheduleIcs(events, {
      generatedAtUtcMs: Date.now(),
      calendarName,
    })

    assertNoOwnerOrDigestLeak(icsContent, userId, 'icsContent')

    return {
      version: LEARN_M2_ICS_EXPORT_VERSION,
      filename: buildStudyScheduleIcsFilename(subjectFilterTitle),
      mimeType: LEARN_M2_ICS_MIME_TYPE,
      eventCount: events.length,
      icsContent,
    }
  },
})

/**
 * Exports a portable Verified Academic Transcript built strictly from Budds'
 * server-verified Mastery Ladder, Concept Identity, and Mastery Record ledgers.
 * Enforces owner isolation, live rights/withdrawal/dispute checks, and zero
 * private-source / Learn #20 leakage across DTO, Markdown, and printable HTML.
 */
export const exportVerifiedAcademicTranscript = query({
  args: {
    learningVoidId: v.optional(v.id('learningVoids')),
  },
  returns: verifiedAcademicTranscriptExportValidator,
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)

    const folderLiveCache = new Map<string, boolean>()
    const isFolderLive = async (folderId: Id<'folders'>): Promise<boolean> => {
      const key = String(folderId)
      const cached = folderLiveCache.get(key)
      if (cached !== undefined) return cached
      const live = (await getLiveFolder(ctx, userId, folderId)) !== null
      folderLiveCache.set(key, live)
      return live
    }

    const targetVoids: Doc<'learningVoids'>[] = []
    let subjectFilterTitle: string | undefined

    if (args.learningVoidId !== undefined) {
      const learningVoid = await ctx.db.get(args.learningVoidId)
      if (!learningVoid || learningVoid.userId !== userId || hasStoredPilotScope(learningVoid)) {
        throw new LearnAccessError('Learning Void not found for authenticated owner')
      }
      if (!(await isFolderLive(learningVoid.folderId))) {
        throw new LearnAccessError('Learning Void folder is not active')
      }
      targetVoids.push(learningVoid)
      subjectFilterTitle = sanitizeTranscriptText(learningVoid.title, 'Verified Transcript', 200)
    } else {
      const ownedVoids = await ctx.db
        .query('learningVoids')
        .withIndex('by_owner_pilot', q => q.eq('userId', userId).eq('pilotScoped', undefined))
        .take(MAX_TRANSCRIPT_VOIDS)

      for (const learningVoid of ownedVoids) {
        if (hasStoredPilotScope(learningVoid)) continue
        if (!(await isFolderLive(learningVoid.folderId))) continue
        targetVoids.push(learningVoid)
      }
    }

    const globalOpenDisputesRaw = await ctx.db
      .query('learnLearnerModelEvents')
      .withIndex('by_userId_and_disputeStatus_and_targetKey', q =>
        q.eq('userId', userId).eq('disputeStatus', 'open').eq('targetKey', undefined),
      )
      .take(MAX_OPEN_DISPUTES_SCAN + 1)

    const subjectInputs: BuildTranscriptSubjectInput[] = []

    for (const learningVoid of targetVoids) {
      const capabilities: BuildTranscriptCapabilityInput[] = []
      const coveredObjectiveIds = new Set<string>()

      // 1. Primary authority: Phase E server-verified Mastery Ladder records.
      const ladderRecords = await ctx.db
        .query('learnMasteryLadderRecords')
        .withIndex('by_userId_and_learningVoidId', q =>
          q.eq('userId', userId).eq('learningVoidId', learningVoid._id),
        )
        .take(MAX_LADDER_RECORDS_PER_VOID)

      for (const record of ladderRecords) {
        if (record.userId !== userId) continue
        coveredObjectiveIds.add(String(record.objectiveId))

        // Only server-verified Independent or Retained live readiness records qualify.
        if (record.rung !== 'independent' && record.rung !== 'retained') continue
        if (!record.liveReadiness) continue
        if (record.evidenceAvailability !== 'available') continue
        if (record.revokedAtUtcMs !== undefined) continue

        if (record.rung === 'independent' && record.independentAttainedAtUtcMs === undefined) continue
        if (record.rung === 'retained' && record.retainedAttainedAtUtcMs === undefined) continue

        const objective = await ctx.db.get(record.objectiveId)
        if (
          !objective
          || objective.userId !== userId
          || hasStoredPilotScope(objective)
          || objective.blueprintRevisionId !== record.blueprintRevisionId
        ) {
          continue
        }

        const mapped = await resolveApprovedConceptMappingInTx(
          ctx,
          userId,
          objective._id,
          record.blueprintRevisionId,
        )

        const basisSubmissionIds = new Set<string>([
          ...record.independentBasis.map(ref => String(ref.submissionId)),
          ...record.retainedBasis.map(ref => String(ref.submissionId)),
        ])
        if (await hasOpenKnowledgeDisputeInTx(ctx, userId, mapped?.targetKey ?? null, globalOpenDisputesRaw, basisSubmissionIds)) {
          continue
        }

        const lineageLive = await isCapabilitySourceLineageLiveInTx(
          ctx,
          userId,
          learningVoid,
          objective._id,
          record,
          mapped?.concept._id ?? null,
        )
        if (!lineageLive) continue

        capabilities.push({
          conceptKey: mapped?.concept.conceptKey
            ?? (objective.stableKey ? `objective:${objective.stableKey}` : `objective:${String(objective._id)}`),
          conceptTitle: mapped?.concept.label ?? objective.title,
          capabilityKey: mapped?.capability.capabilityKey ?? 'verified-objective',
          capabilityTitle: mapped?.capability.operation ?? objective.capability ?? objective.title,
          objectiveTitle: objective.title,
          proofTier: record.rung,
          verificationSource: 'mastery_ladder_v2',
          independentVerifiedAtUtcMs: record.independentAttainedAtUtcMs ?? null,
          retainedVerifiedAtUtcMs: record.rung === 'retained'
            ? (record.retainedAttainedAtUtcMs ?? null)
            : null,
          independentPassCount: record.independentBasis.length,
          retainedPassCount: record.rung === 'retained' ? record.retainedBasis.length : 0,
        })
      }

      // 2. Secondary fallback: v1 Mastery Records for active blueprint objectives
      // that do not yet have a Phase E Mastery Ladder record.
      if (learningVoid.activeBlueprintRevisionId !== undefined) {
        const blueprintRevisionId = learningVoid.activeBlueprintRevisionId
        const masteryRows = await ctx.db
          .query('masteryRecords')
          .withIndex('by_userId_and_blueprintRevisionId', q =>
            q.eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId),
          )
          .take(MAX_MASTERY_RECORDS_PER_BLUEPRINT)

        for (const mRow of masteryRows) {
          if (mRow.userId !== userId || hasStoredPilotScope(mRow)) continue
          if (coveredObjectiveIds.has(String(mRow.objectiveId))) continue

          // Non-verified or assisted-only states (`unseen`, `learning`, `guided`,
          // `provisionally_known`, `needs_review`, `blocked`) are NEVER promoted.
          if (mRow.state !== 'independent' && mRow.state !== 'retained') continue

          // Exact indexed ladder lookup so a revoked/non-qualifying ladder record
          // beyond the 128-row void scan cap can NEVER slip through v1 fallback.
          const authoritativeLadder = await ctx.db
            .query('learnMasteryLadderRecords')
            .withIndex('by_userId_and_blueprintRevisionId_and_objectiveId', q =>
              q.eq('userId', userId)
                .eq('blueprintRevisionId', blueprintRevisionId)
                .eq('objectiveId', mRow.objectiveId),
            )
            .first()
          if (authoritativeLadder !== null) continue

          // Derive v1 proof timestamps, basis submission IDs, and pinned attempt
          // source snapshots strictly from qualifying post-revocation unassisted
          // attempts; fail closed on incomplete history or malformed evidence pins.
          const v1Evidence = await resolveV1ProofEvidenceInTx(ctx, userId, blueprintRevisionId, mRow.objectiveId)
          if (!v1Evidence.coverageComplete || !v1Evidence.evidencePinsValid) continue

          // After a `needs_review` revocation, NEVER reuse pre-revocation
          // `firstIndependentPassAt` — require the post-revocation qualifying pass
          // so its timestamp and submission-dispute coverage stay aligned.
          const independentAt = v1Evidence.sawRevocationBoundary
            ? v1Evidence.independentAttainedAt
            : (v1Evidence.independentAttainedAt ?? mRow.firstIndependentPassAt ?? null)
          if (mRow.state === 'independent' && independentAt === null) continue
          if (v1Evidence.sawRevocationBoundary && independentAt === null) continue

          const retainedAt = mRow.state === 'retained' ? v1Evidence.retainedAttainedAt : null
          if (mRow.state === 'retained' && retainedAt === null) continue

          const objective = await ctx.db.get(mRow.objectiveId)
          if (
            !objective
            || objective.userId !== userId
            || hasStoredPilotScope(objective)
            || objective.blueprintRevisionId !== blueprintRevisionId
          ) {
            continue
          }

          const mapped = await resolveApprovedConceptMappingInTx(
            ctx,
            userId,
            objective._id,
            blueprintRevisionId,
          )

          if (await hasOpenKnowledgeDisputeInTx(
            ctx,
            userId,
            mapped?.targetKey ?? null,
            globalOpenDisputesRaw,
            v1Evidence.basisSubmissionIds,
          )) {
            continue
          }

          const lineageLive = await isCapabilitySourceLineageLiveInTx(
            ctx,
            userId,
            learningVoid,
            objective._id,
            null,
            mapped?.concept._id ?? null,
            v1Evidence.pinnedSourceSnapshotIds,
            v1Evidence.basisSubmissionIdList,
          )
          if (!lineageLive) continue

          capabilities.push({
            conceptKey: mapped?.concept.conceptKey
              ?? (objective.stableKey ? `objective:${objective.stableKey}` : `objective:${String(objective._id)}`),
            conceptTitle: mapped?.concept.label ?? objective.title,
            capabilityKey: mapped?.capability.capabilityKey ?? 'verified-objective',
            capabilityTitle: mapped?.capability.operation ?? objective.capability ?? objective.title,
            objectiveTitle: objective.title,
            proofTier: mRow.state,
            verificationSource: 'mastery_record_v1',
            independentVerifiedAtUtcMs: independentAt,
            retainedVerifiedAtUtcMs: retainedAt,
            independentPassCount: independentAt !== null ? 1 : 0,
            retainedPassCount: mRow.state === 'retained' ? 1 : 0,
          })
        }
      }

      if (capabilities.length > 0) {
        subjectInputs.push({
          learningVoidId: String(learningVoid._id),
          subjectTitle: sanitizeTranscriptText(learningVoid.title, 'Untitled subject', 300),
          subjectStatus: learningVoid.status,
          capabilities,
        })
      }
    }

    const exported = buildVerifiedAcademicTranscript({
      generatedAtUtcMs: Date.now(),
      subjects: subjectInputs,
      subjectFilterTitle,
    })

    // Defense-in-depth disclosure check (G-03): never leak owner tokenIdentifier or internal digests.
    assertNoOwnerOrDigestLeak(JSON.stringify(exported.transcript), userId, 'transcript')
    assertNoOwnerOrDigestLeak(exported.markdown, userId, 'markdown')
    assertNoOwnerOrDigestLeak(exported.printableHtml, userId, 'printableHtml')

    return exported
  },
})
